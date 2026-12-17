'use strict';
// Per-store plan state: trial window, plan, monthly usage against the
// allowance in force, and which popups the dashboards should show.
// Columns are added on first use (additive; see sql/20261127_trial_plans.sql).
const plans = require('./plans');
const usage = require('./usage');

let columnsReady = null;
function ensureColumns(db) {
    if (!columnsReady) {
        columnsReady = db.query(`ALTER TABLE stores
            ADD COLUMN IF NOT EXISTS plan_key TEXT,
            ADD COLUMN IF NOT EXISTS trial_started_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS trial_extended_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS plan_prompts JSONB NOT NULL DEFAULT '{}'::jsonb,
            ADD COLUMN IF NOT EXISTS billing_subscription_id TEXT,
            ADD COLUMN IF NOT EXISTS billing_status TEXT,
            ADD COLUMN IF NOT EXISTS billing_interval TEXT,
            ADD COLUMN IF NOT EXISTS billing_period_end TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS billing_test BOOLEAN,
            ADD COLUMN IF NOT EXISTS billing_updated_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS plan_manual BOOLEAN`)
            .catch((e) => { columnsReady = null; throw e; });
    }
    return columnsReady;
}

const ROW_COLS = 'store_id, monthly_limit, plan_key, trial_started_at, trial_ends_at, trial_extended_at, plan_prompts, created_at, billing_subscription_id, billing_status, billing_interval, billing_period_end, billing_test, plan_manual';

// The store row with its trial started: the first read after this feature
// shipped starts the 7-day trial, so every store (old or new) gets it once.
async function loadRow(db, storeId) {
    await ensureColumns(db);
    const { rows } = await db.query(`SELECT ${ROW_COLS} FROM stores WHERE store_id = $1`, [storeId]);
    let row = rows[0];
    if (!row) return null;
    if (!row.trial_started_at) {
        const r = await db.query(
            `UPDATE stores SET trial_started_at = NOW(), trial_ends_at = NOW() + ($2 || ' days')::interval
             WHERE store_id = $1 AND trial_started_at IS NULL RETURNING ${ROW_COLS}`,
            [storeId, String(plans.TRIAL_DAYS)]
        );
        row = r.rows[0] || row;
    }
    return row;
}

async function get(db, storeId) {
    const row = await loadRow(db, storeId);
    if (!row) throw Object.assign(new Error('Store not found'), { status: 404 });
    const plan = plans.planForStore(row);
    const trial = plans.trialState(row);
    const limit = plans.effectiveLimit(row, plan, trial);
    const u = await usage.getUsage(db, storeId, limit);
    return plans.entitlements(row, u);
}

// Remember that a popup was shown/dismissed. limit_reached is per billing
// month, trial_ended and tour once.
async function dismissPrompt(db, storeId, key) {
    const row = await loadRow(db, storeId);
    if (!row) throw Object.assign(new Error('Store not found'), { status: 404 });
    let patch;
    if (key === 'trial_ended') patch = { trial_ended_seen_at: new Date().toISOString() };
    else if (key === 'tour') patch = { tour_done_at: new Date().toISOString() };
    else if (key === 'limit_reached') {
        const u = await usage.getUsage(db, storeId, 1);
        patch = { limit_seen_period: u.period_start ? new Date(u.period_start).toISOString().slice(0, 10) : 'unknown' };
    } else throw Object.assign(new Error('Unknown prompt'), { status: 400 });
    await db.query(`UPDATE stores SET plan_prompts = COALESCE(plan_prompts, '{}'::jsonb) || $2::jsonb WHERE store_id = $1`, [storeId, JSON.stringify(patch)]);
    return get(db, storeId);
}

// Puts a store on a plan (merchant's own choice after the trial, Shopify
// Billing, or the super admin); monthly_limit is kept in step for older readers.
// opts.manual: the team set it from the master admin. Such a plan stays until
// the team changes it (see syncBilling); every other caller clears the mark.
async function setPlan(db, storeId, planKey, opts) {
    const p = plans.byKey(planKey);
    if (!p) throw Object.assign(new Error('Unknown plan'), { status: 400 });
    await ensureColumns(db);
    await db.query('UPDATE stores SET plan_key = $2, monthly_limit = $3, plan_manual = $4 WHERE store_id = $1',
        [storeId, p.key, p.limit === null ? plans.UNLIMITED_SENTINEL : p.limit, !!(opts && opts.manual)]);
    return p;
}

// What Shopify Billing says about the store, from the app (approval return,
// APP_SUBSCRIPTIONS_UPDATE webhook, plan page visit, uninstall). ACTIVE with a
// known plan sets that plan; anything else about the current subscription
// drops to Free. Two cases are left alone:
//  - a plan the team set from the master admin (plan_manual): Shopify never
//    lowers it, only a higher plan approved in Shopify replaces it;
//  - a paid plan on a store that was never billed through Shopify (given by
//    hand before plan_manual existed): an uninstall or a stray webhook keeps
//    it, the merchant choosing Free still applies.
// Returns { changed, plan, ignored?, kept?, refused? }.
async function syncBilling(db, storeId, b) {
    await ensureColumns(db);
    const status = String((b && b.status) || 'NONE').toUpperCase();
    const { rows } = await db.query('SELECT plan_key, billing_subscription_id, plan_manual FROM stores WHERE store_id = $1', [storeId]);
    if (!rows[0]) throw Object.assign(new Error('Store not found'), { status: 404 });
    const cur = rows[0];
    const subId = (b && b.subscription_id) || null;
    const curPlan = plans.planForStore({ plan_key: cur.plan_key });
    const wasPaid = curPlan.price > 0;
    const manual = cur.plan_manual === true && wasPaid;
    if (status === 'ACTIVE' && b.plan && plans.byKey(b.plan) && plans.byKey(b.plan).price > 0) {
        // The charge is recorded either way; a plan set by the team is only replaced by an equal or higher one.
        const keep = manual && plans.PLANS.indexOf(curPlan) > plans.PLANS.indexOf(plans.byKey(b.plan));
        if (!keep) await setPlan(db, storeId, b.plan);
        // The webhook payload carries no `test` flag: keep what the approval return stored.
        await db.query(`UPDATE stores SET billing_subscription_id = $2, billing_status = 'ACTIVE', billing_interval = COALESCE($3, billing_interval, 'monthly'), billing_period_end = COALESCE($4, billing_period_end), billing_test = COALESCE($5, billing_test), billing_updated_at = NOW() WHERE store_id = $1`,
            [storeId, subId, b.interval ? (b.interval === 'yearly' ? 'yearly' : 'monthly') : null, b.current_period_end ? new Date(b.current_period_end) : null, b.test === undefined || b.test === null ? null : !!b.test]);
        return keep ? { changed: false, plan: cur.plan_key, kept: 'manual' } : { changed: cur.plan_key !== b.plan, plan: b.plan };
    }
    // Not active. Only act when it is about the subscription we know (or we know none / the app says there is none).
    const pickedFree = !!(b && b.force) && b.reason !== 'uninstalled'; // the merchant chose Free in the app
    const aboutCurrent = !subId || !cur.billing_subscription_id || subId === cur.billing_subscription_id || status === 'NONE';
    if (!aboutCurrent) return { changed: false, plan: cur.plan_key, ignored: true };
    const clearBilling = () => db.query(`UPDATE stores SET billing_subscription_id = NULL, billing_status = $2, billing_interval = NULL, billing_period_end = NULL, billing_updated_at = NOW() WHERE store_id = $1`, [storeId, status]);
    // Set by the team: the Shopify subscription (if there was one) is gone, the plan stays.
    if (manual) {
        if (cur.billing_subscription_id) await clearBilling();
        return { changed: false, plan: cur.plan_key, kept: 'manual', refused: pickedFree };
    }
    // Nothing was ever billed through Shopify and the merchant did not ask for Free:
    // whatever plan the store has was given by hand, so there is nothing to take back.
    if (!cur.billing_subscription_id && !pickedFree) return { changed: false, plan: cur.plan_key, ignored: true };
    if (wasPaid || pickedFree || (b && b.force)) await setPlan(db, storeId, 'free');
    await clearBilling();
    return { changed: wasPaid, plan: 'free' };
}

module.exports = { ensureColumns, loadRow, get, dismissPrompt, setPlan, syncBilling };
