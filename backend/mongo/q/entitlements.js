'use strict';
// Handlers for the SQL in entitlements.js (stores: trial, plan, billing).
const L = require('../lib');

const ROW_COLS = ['store_id', 'monthly_limit', 'plan_key', 'trial_started_at', 'trial_ends_at', 'trial_extended_at', 'plan_prompts', 'created_at', 'billing_subscription_id', 'billing_status', 'billing_interval', 'billing_period_end', 'billing_test', 'plan_manual'];

module.exports = [
  // ensureColumns: ALTER TABLE stores ADD COLUMN IF NOT EXISTS … → no-op (matched by the generic DDL rule)

  [`SELECT ${ROW_COLS.join(', ')} FROM stores WHERE store_id = $1`, async ([storeId], ctx) => {
    const doc = await ctx.db.collection('stores').findOne({ store_id: storeId });
    return L.result(doc ? [L.row(doc, ROW_COLS)] : []);
  }],

  [`UPDATE stores SET trial_started_at = NOW(), trial_ends_at = NOW() + ($2 || ' days')::interval WHERE store_id = $1 AND trial_started_at IS NULL RETURNING ${ROW_COLS.join(', ')}`,
    async ([storeId, days], ctx) => {
      const now = new Date();
      const doc = await ctx.db.collection('stores').findOneAndUpdate(
        { store_id: storeId, trial_started_at: null },
        { $set: { trial_started_at: now, trial_ends_at: L.addDays(now, days) } },
        { returnDocument: 'after' });
      return L.result(doc ? [L.row(doc, ROW_COLS)] : []);
    }],

  [`UPDATE stores SET plan_prompts = COALESCE(plan_prompts, '{}'::jsonb) || $2::jsonb WHERE store_id = $1`, async ([storeId, patch], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId },
      [{ $set: { plan_prompts: { $mergeObjects: [{ $ifNull: ['$plan_prompts', {}] }, L.lit(L.toJson(patch) || {})] } } }]);
    return L.affected(r.matchedCount);
  }],

  // plan_manual is not in the exported schema (added 2026-12-17), so it is set as a plain boolean.
  ['UPDATE stores SET plan_key = $2, monthly_limit = $3, plan_manual = $4 WHERE store_id = $1', async ([storeId, planKey, limit, manual], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, { $set: Object.assign(L.setOf('stores', { plan_key: planKey, monthly_limit: limit }), { plan_manual: manual === true }) });
    return L.affected(r.matchedCount);
  }],

  ['SELECT plan_key, billing_subscription_id, plan_manual FROM stores WHERE store_id = $1', async ([storeId], ctx) => {
    const doc = await ctx.db.collection('stores').findOne({ store_id: storeId }, { projection: { plan_key: 1, billing_subscription_id: 1, plan_manual: 1 } });
    return L.result(doc ? [L.row(doc, ['plan_key', 'billing_subscription_id', 'plan_manual'])] : []);
  }],

  [`UPDATE stores SET billing_subscription_id = $2, billing_status = 'ACTIVE', billing_interval = COALESCE($3, billing_interval, 'monthly'), billing_period_end = COALESCE($4, billing_period_end), billing_test = COALESCE($5, billing_test), billing_updated_at = NOW() WHERE store_id = $1`,
    async ([storeId, subId, interval, periodEnd, test], ctx) => {
      const set = { billing_subscription_id: subId === undefined ? null : subId, billing_status: 'ACTIVE', billing_updated_at: new Date() };
      if (interval !== null && interval !== undefined) set.billing_interval = String(interval);
      if (periodEnd !== null && periodEnd !== undefined) set.billing_period_end = L.toDate(periodEnd);
      if (test !== null && test !== undefined) set.billing_test = !!test;
      const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, [
        { $set: Object.fromEntries(Object.entries(set).map(([k, v]) => [k, L.lit(v)])) },
        { $set: { billing_interval: { $ifNull: ['$billing_interval', 'monthly'] } } },
      ]);
      return L.affected(r.matchedCount);
    }],

  [`UPDATE stores SET billing_subscription_id = NULL, billing_status = $2, billing_interval = NULL, billing_period_end = NULL, billing_updated_at = NOW() WHERE store_id = $1`,
    async ([storeId, status], ctx) => {
      const r = await ctx.db.collection('stores').updateOne({ store_id: storeId },
        { $set: { billing_subscription_id: null, billing_status: status === undefined ? null : String(status), billing_interval: null, billing_period_end: null, billing_updated_at: new Date() } });
      return L.affected(r.matchedCount);
    }],
];
