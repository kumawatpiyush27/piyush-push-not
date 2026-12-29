'use strict';
// The link between one push store and one Retner account: the contract is
// docs/RETNER_PUSH_INTEGRATION.md (the same file lives in the Retner repo).
//
// The link is a webhook destination that carries the Retner account
// (retner_account_id). The merchant makes it by hand: Retner → Integrations →
// Retner Smart Push → Setup shows a webhook address and a secret key, and both are pasted here.
//   enable()  saves them and sends a signed test event at once. Retner checks the key
//             and that both sides have the same store; if it refuses, nothing is kept.
// After that Retner calls push with the same key (connection()): status, disconnect,
// sendPush, persona, campaigns.
//
// One store ↔ one Retner account. The address and the key cannot be changed from the
// webhook settings (isLinked): disconnect and connect again instead.
const webhooks = require('./webhooks');
const intent = require('./intent');
const profiles = require('./profiles');
const automations = require('./automations');

const EVENTS = ['lead.captured', 'persona.detected', 'browse.abandoned', 'cart.abandoned', 'push.clicked', 'consent.changed'];
const KEY_RE = /^whsec_[0-9a-f]{48}$/;   // what Retner makes (testmark2 retnerPushConnection.service.js)

const retnerUrl = () => (process.env.RETNER_APP_URL || 'https://app.retner.ai').replace(/\/$/, '');
const err = (status, message) => Object.assign(new Error(message), { status });
const handleOf = (shop) => { const h = String(shop || '').trim().toLowerCase().replace(/\.myshopify\.com$/, ''); return /^[a-z0-9][a-z0-9-]{0,80}$/.test(h) ? h : null; };
const httpUrl = (v) => { try { const u = new URL(String(v || '')); return /^https?:$/.test(u.protocol) && u.href.length <= 2000 ? u.href : null; } catch (e) { return null; } };
const jsonOf = (v) => { if (typeof v !== 'string') return v || null; try { return JSON.parse(v); } catch (e) { return null; } };

// ------------------------------------------------------------ the linked destination
async function linked(db, storeId) {
    await webhooks.ensureTables(db);
    const { rows } = await db.query('SELECT * FROM webhook_destinations WHERE store_id = $1 AND retner_account_id IS NOT NULL ORDER BY id DESC LIMIT 1', [storeId]);
    return rows[0] || null;
}

// Is this destination the linked Retner account? The webhook settings must leave it alone.
async function isLinked(db, storeId, id) {
    const d = await linked(db, storeId);
    return !!d && d.id === id;
}

// ------------------------------------------------------------ connect
// Retner's answer to the test event → what the merchant can do about it.
const REFUSED = {
    401: [400, 'The secret key is not right. Copy it again from Retner → Integrations → Retner Smart Push.'],
    404: [400, 'Retner does not know this address. Open Integrations → Retner Smart Push → Setup in Retner, then copy the address and the key again.'],
    409: [409, 'This Retner account is connected to another Shopify store. Use the Retner account of this store.'],
};
const NO_ANSWER = [502, 'Retner could not be reached. Try again in a minute.'];

// Body: { webhook_url, secret }, both copied from Retner. The destination is saved before
// the test event, so Retner can ask about the link as soon as it accepts it.
async function enable(db, storeId, input, { fetch: fetchImpl = globalThis.fetch } = {}) {
    const i = input || {};
    const url = webhooks.validUrl(i.webhook_url), account = url && webhooks.retnerAccountOf(url);
    const secret = String(i.secret || '').trim();
    if (!account) throw err(400, 'This is not a Retner webhook address. Copy it from Retner → Integrations → Retner Smart Push.');
    if (!KEY_RE.test(secret)) throw err(400, 'This is not a complete secret key. Copy it again from Retner: it starts with whsec_.');
    if (await linked(db, storeId)) throw err(409, 'This store is already connected to Retner. Disconnect it first.');
    const { rows } = await db.query(
        `INSERT INTO webhook_destinations (store_id, name, url, secret, events, send_pii, preset, retner_account_id) VALUES ($1, 'Retner', $2, $3, $4, TRUE, 'retner', $5) RETURNING *`,
        [storeId, url, secret, EVENTS, account]);
    const dest = rows[0];
    const answer = await webhooks.sendDirect(dest, 'webhook.test', { message: 'Connected to Retner' }, { fetch: fetchImpl });
    if (answer < 200 || answer >= 300) {
        await webhooks.remove(db, storeId, dest.id);
        throw err(...(REFUSED[answer] || NO_ANSWER));
    }
    await db.query('UPDATE webhook_destinations SET consecutive_failures = 0, last_success_at = NOW() WHERE id = $1', [dest.id]);
    return state(db, storeId);
}

// What the dashboard and the push app show.
async function state(db, storeId) {
    const d = await linked(db, storeId);
    return {
        success: true, connected: !!d, status: d ? d.status : null,
        last_success_at: d ? d.last_success_at : null, last_failure_at: d ? d.last_failure_at : null,
        get_retner_url: process.env.RETNER_SHOPIFY_APP_URL || null, retner_url: retnerUrl(),
    };
}

// Ends the link. `notify` tells Retner (best effort, one try, sent directly: a queued
// delivery would be cancelled together with the destination). `wait: false` does not
// hold the caller up for Retner's answer (the uninstall webhook has seconds to reply).
async function disconnect(db, storeId, { notify = true, wait = true, reason = 'merchant', fetch: fetchImpl = globalThis.fetch } = {}) {
    let ended = false;
    for (let i = 0; i < 3; i++) {   // more than one only if Enable was clicked twice at once
        const d = await linked(db, storeId);
        if (!d) break;
        const told = notify ? webhooks.sendDirect(d, 'integration.disconnected', { reason }, { fetch: fetchImpl }) : null;   // never rejects
        if (told && wait) await told;
        await webhooks.remove(db, storeId, d.id);
        ended = true;
    }
    return ended;
}

// ------------------------------------------------------------ connection calls (Retner → push)
// Signed with the connection's key: X-Retner-Shop, X-Retner-Signature. Returns the
// store's linked destination or null.
async function connection(db, { shop, rawBody, signature }) {
    const storeId = handleOf(shop);
    if (!storeId || !signature) return null;
    const d = await linked(db, storeId);
    if (!d || !webhooks.verify(d.secret, String(rawBody || ''), signature)) return null;
    return d;
}

const status = (d) => ({ success: true, status: d.status });

// Retner keeps phones as digits with the country code and no "+"; normPhone reads both.
async function contactByPhone(db, storeId, phone) {
    const p = profiles.normPhone(phone);
    if (!p) return null;
    const { rows } = await db.query('SELECT id FROM push_profiles WHERE store_id = $1 AND phone = $2 AND merged_into IS NULL LIMIT 1', [storeId, p]);
    return rows[0] ? rows[0].id : null;
}

// A push a Retner journey asked for, to every browser of the contact with that phone.
// It is logged like an automated push (automation 'retner_journey'): it counts in usage
// and in the daily cap, and its click comes back through /n/c with the journey's `ref`.
// Body: { phone, title, body, url, image?, ref? }.
const SEND_TIMEOUT_MS = 5000;   // Retner waits 8 s for the answer: a slow push service must not turn "sent" into "not reachable"
async function sendPush(ctx, dest, body, { now = new Date() } = {}) {
    const b = body || {}, db = ctx.db, storeId = dest.store_id;
    const title = String(b.title || '').trim(), url = httpUrl(b.url);
    if (!title || !url) throw err(400, 'title and a http(s) url are required');
    const refId = b.ref && typeof b.ref === 'object' ? JSON.stringify(b.ref) : null;
    if (refId && refId.length > 1000) throw err(400, 'ref is too long');
    const miss = (reason) => ({ success: true, reachable: false, sent: 0, reason });
    const profileId = await contactByPhone(db, storeId, b.phone);
    if (!profileId) return miss('no_contact');
    const { rows: subs } = await db.query(`SELECT endpoint, keys FROM subscriptions WHERE store_id = $1 AND profile_id = $2 AND status IS DISTINCT FROM 'expired'`, [storeId, profileId]);
    if (!subs.length) return miss('no_subscription');
    const capped = await automations.cappedEndpoints(db, subs.map((s) => s.endpoint), now);
    const open = subs.filter((s) => !capped.has(s.endpoint));
    if (!open.length) return miss('daily_cap');
    const store = (await automations.loadStore(db, storeId)) || { store_id: storeId };
    const send = (sub) => automations.sendAutomated(ctx, { store, automation: intent.JOURNEY, sub, refId, title, body: b.body, image: b.image, targetUrl: url, timeoutMs: SEND_TIMEOUT_MS })
        .catch((e) => { console.error('Journey push error:', storeId, e.message); return { ok: false }; });
    const results = await Promise.all(open.map(send));
    const sent = results.filter((r) => r.ok).length;
    return sent ? { success: true, reachable: true, sent } : miss('send_failed');
}

// The latest persona read of the contact with this phone (a journey's Split by persona).
async function persona(db, storeId, phone) {
    const profileId = await contactByPhone(db, storeId, phone);
    if (!profileId) return { success: true, found: false };
    let rows;
    try { ({ rows } = await db.query('SELECT personas FROM push_visitors WHERE store_id = $1 AND profile_id = $2 AND persona_at IS NOT NULL ORDER BY last_seen_at DESC LIMIT 1', [storeId, profileId])); }
    catch (e) { if (e.code !== '42P01' && e.code !== '42703') throw e; rows = []; }   // no visitor data on this install yet
    const a = rows[0] ? jsonOf(rows[0].personas) : null;
    if (!a || !a.metrics || !a.metrics.events) return { success: true, found: false };
    const keys = (a.personas || []).filter((p) => p.confidence !== 'low').map((p) => p.key);
    return { success: true, found: true, persona: { keys } };
}

async function campaigns(db, storeId) {
    const { rows } = await db.query('SELECT id, title FROM campaigns WHERE store_id = $1 ORDER BY created_at DESC LIMIT 50', [storeId]);
    return { success: true, campaigns: rows.map((c) => ({ id: c.id, name: c.title })) };
}

module.exports = { EVENTS, linked, isLinked, enable, state, disconnect, connection, status, sendPush, persona, campaigns };
