'use strict';
// Lead popup rewards: the coupon a shopper gets for leaving a number, the
// result of a spin, or what a scratch card reveals.
//
// - The winning wheel slice is always picked here, on the server, from the
//   merchant's weights. The storefront only animates to the slice it is told.
// - One reward per contact per popup while it is still valid: spinning again
//   returns the same prize instead of a new one.
// - reward_mode 'static' hands out the merchant's own code (reward_code).
//   reward_mode 'unique' makes a single-use code here and marks it
//   'shopify_pending'; the Shopify app (which holds the Admin API token)
//   creates the discount in Shopify and reports back (pending / markSynced).
// - A monthly budget caps unique codes; past it the static code is used if the
//   merchant set one, otherwise no code is issued and the result says so.

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS lead_rewards (
                id SERIAL PRIMARY KEY,
                store_id TEXT NOT NULL,
                profile_id INTEGER,
                game TEXT NOT NULL DEFAULT 'form',
                prize_index INTEGER,
                label TEXT,
                reward_type TEXT NOT NULL,
                reward_value NUMERIC(12,2) NOT NULL DEFAULT 0,
                min_order NUMERIC(12,2) NOT NULL DEFAULT 0,
                code TEXT,
                mode TEXT NOT NULL,
                status TEXT NOT NULL,
                expires_at TIMESTAMPTZ,
                shopify_synced_at TIMESTAMPTZ,
                shopify_error TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS lead_rewards_profile_idx ON lead_rewards (store_id, profile_id, created_at DESC)');
            await db.query("CREATE INDEX IF NOT EXISTS lead_rewards_pending_idx ON lead_rewards (store_id, status) WHERE status = 'shopify_pending'");
            await db.query('CREATE UNIQUE INDEX IF NOT EXISTS lead_rewards_code_uq ON lead_rewards (store_id, code) WHERE code IS NOT NULL AND mode = \'unique\'');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// Weighted pick. `rand` returns [0, 1); injectable for tests.
function pickPrize(prizes, rand = Math.random) {
    const list = Array.isArray(prizes) ? prizes : [];
    const total = list.reduce((s, p) => s + Math.max(0, Number(p.weight) || 0), 0);
    if (!list.length || total <= 0) return -1;
    let r = rand() * total;
    for (let i = 0; i < list.length; i++) {
        const w = Math.max(0, Number(list[i].weight) || 0);
        if (r < w) return i;
        r -= w;
    }
    return list.length - 1;
}

function makeCode(prefix, bytes = crypto.randomBytes) {
    const raw = bytes(8);
    let body = '';
    for (let i = 0; i < 8; i++) body += ALPHABET[raw[i] % ALPHABET.length];
    const p = String(prefix || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
    return (p ? p + '-' : '') + body;
}

function describe(type, value) {
    if (type === 'percent') return value + '% off';
    if (type === 'fixed') return '₹' + value + ' off';
    if (type === 'free_shipping') return 'Free shipping';
    if (type === 'gift') return 'Free gift';
    return '';
}

// What this popup gives: a wheel slice, or the popup's single reward.
function rewardFor(lead, rand) {
    if (lead.game === 'spin') {
        const idx = pickPrize(lead.prizes, rand);
        const p = idx >= 0 ? lead.prizes[idx] : null;
        if (!p) return null;
        return { prize_index: idx, label: p.label, type: p.type, value: Number(p.value) || 0 };
    }
    if (!lead.reward_type || lead.reward_type === 'none') return null;
    return { prize_index: null, label: describe(lead.reward_type, lead.reward_value), type: lead.reward_type, value: Number(lead.reward_value) || 0 };
}

async function issuedThisMonth(db, storeId) {
    const { rows } = await db.query(
        "SELECT COUNT(*)::int AS n FROM lead_rewards WHERE store_id = $1 AND mode = 'unique' AND created_at >= date_trunc('month', NOW())", [storeId]);
    return rows[0] ? rows[0].n : 0;
}

function present(row, extra) {
    return Object.assign({
        id: row.id, code: row.code, label: row.label, type: row.reward_type, value: Number(row.reward_value) || 0,
        prize_index: row.prize_index, expires_at: row.expires_at, pending_shopify: row.status === 'shopify_pending', reused: false,
    }, extra || {});
}

// Issues (or returns the existing) reward for this contact. `lead` is the
// normalised lead popup settings (popups.normalizeLead).
async function issue(db, storeId, lead, { profileId, rand, now = new Date() } = {}) {
    await ensureTables(db);
    if (profileId) {
        const { rows } = await db.query(
            `SELECT * FROM lead_rewards WHERE store_id = $1 AND profile_id = $2 AND game = $3 AND (expires_at IS NULL OR expires_at > $4)
             ORDER BY created_at DESC LIMIT 1`, [storeId, profileId, lead.game || 'form', now]);
        if (rows[0]) return present(rows[0], { reused: true });
    }
    const reward = rewardFor(lead, rand);
    if (!reward) return null;
    const expires = new Date(now.getTime() + (Number(lead.reward_expiry_days) || 7) * 86400000);
    let mode = lead.reward_mode === 'unique' ? 'unique' : 'static';
    let code = null, status = 'active', budgetExhausted = false;
    if (mode === 'unique') {
        if (await issuedThisMonth(db, storeId) >= (Number(lead.reward_monthly_budget) || 0)) {
            budgetExhausted = true;
            mode = 'static';
        }
    }
    if (mode === 'unique') {
        for (let attempt = 0; attempt < 5 && !code; attempt++) {
            const candidate = makeCode(lead.reward_prefix);
            const { rows } = await db.query("SELECT 1 FROM lead_rewards WHERE store_id = $1 AND code = $2 AND mode = 'unique'", [storeId, candidate]);
            if (!rows.length) code = candidate;
        }
        status = 'shopify_pending';
    } else {
        code = lead.reward_code || null;
        if (!code) status = 'no_code';
    }
    const { rows } = await db.query(
        `INSERT INTO lead_rewards (store_id, profile_id, game, prize_index, label, reward_type, reward_value, min_order, code, mode, status, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [storeId, profileId || null, lead.game || 'form', reward.prize_index, reward.label, reward.type, reward.value, Number(lead.reward_min_order) || 0, code, mode, status, expires]);
    return present(rows[0], { budget_exhausted: budgetExhausted });
}

// For the Shopify app: unique codes it still has to create in Shopify.
async function pending(db, storeId, limit = 50) {
    await ensureTables(db);
    const { rows } = await db.query(
        `SELECT id, code, reward_type, reward_value, min_order, expires_at, created_at FROM lead_rewards
         WHERE store_id = $1 AND status = 'shopify_pending' ORDER BY created_at LIMIT $2`, [storeId, Math.min(200, Math.max(1, Number(limit) || 50))]);
    return rows.map((r) => ({ id: r.id, code: r.code, type: r.reward_type, value: Number(r.reward_value) || 0, min_order: Number(r.min_order) || 0, expires_at: r.expires_at, created_at: r.created_at }));
}

// results: [{ id, ok, error? }]
async function markSynced(db, storeId, results) {
    await ensureTables(db);
    let n = 0;
    for (const r of Array.isArray(results) ? results.slice(0, 200) : []) {
        const id = parseInt(r && r.id, 10);
        if (!id) continue;
        if (r.ok) await db.query("UPDATE lead_rewards SET status = 'active', shopify_synced_at = NOW(), shopify_error = NULL WHERE id = $1 AND store_id = $2 AND status = 'shopify_pending'", [id, storeId]);
        else await db.query("UPDATE lead_rewards SET shopify_error = $3 WHERE id = $1 AND store_id = $2", [id, storeId, String(r.error || 'failed').slice(0, 300)]);
        n++;
    }
    return n;
}

async function redactProfile(db, profileId) {
    await ensureTables(db);
    await db.query('UPDATE lead_rewards SET profile_id = NULL WHERE profile_id = $1', [profileId]);
}

module.exports = { ensureTables, pickPrize, makeCode, rewardFor, describe, issue, pending, markSynced, redactProfile };
