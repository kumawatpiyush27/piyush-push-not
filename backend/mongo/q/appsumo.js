'use strict';
// Handlers for the SQL in appsumo.js (appsumo_licenses: one document per AppSumo
// license, `_id` = license_key). The config row lives in push_system_state and
// uses the handlers that are already there (q/automations.js).
const L = require('../lib');

const T = 'appsumo_licenses';
const COLS = ['license_key', 'status', 'tier', 'plan_name', 'unit_quantity', 'prev_license_key', 'next_license_key', 'parent_license_key', 'store_id', 'linked_at',
  'last_event', 'last_event_at', 'last_rank', 'reason', 'test', 'oauth_at', 'created_at', 'updated_at'];
const one = (doc) => L.result(doc ? [L.row(doc, COLS)] : []);
const str = (v) => (v === null || v === undefined ? null : String(v));
const int = (v) => (v === null || v === undefined ? null : L.toNum(v));

module.exports = [
  ['SELECT * FROM appsumo_licenses ORDER BY updated_at DESC LIMIT 200', async (_, ctx) => {
    const docs = await ctx.db.collection(T).find({}).sort({ updated_at: -1 }).limit(200).toArray();
    return L.result(L.rows(docs, COLS));
  }],

  ['SELECT * FROM appsumo_licenses WHERE license_key = $1', async ([key], ctx) => one(await ctx.db.collection(T).findOne({ _id: String(key) }))],

  ['SELECT * FROM appsumo_licenses WHERE store_id = $1 ORDER BY linked_at DESC', async ([storeId], ctx) => {
    const docs = await ctx.db.collection(T).find({ store_id: String(storeId) }).sort({ linked_at: -1 }).toArray();
    return L.result(L.rows(docs, COLS));
  }],

  ['INSERT INTO appsumo_licenses (license_key, test) VALUES ($1, $2) ON CONFLICT (license_key) DO NOTHING', async ([key, test], ctx) => {
    const now = new Date(), doc = {};
    for (const c of COLS) doc[c] = null;
    Object.assign(doc, { license_key: String(key), status: 'inactive', test: test === true, created_at: now, updated_at: now });
    const r = await ctx.db.collection(T).updateOne({ _id: String(key) }, { $setOnInsert: doc }, { upsert: true });
    return L.affected(r.upsertedCount || 0);
  }],

  ['UPDATE appsumo_licenses SET last_event_at = NULL, last_rank = NULL WHERE license_key = $1 AND test = TRUE', async ([key], ctx) => {
    const r = await ctx.db.collection(T).updateOne({ _id: String(key), test: true }, { $set: { last_event_at: null, last_rank: null } });
    return L.affected(r.matchedCount);
  }],

  // One event: applied only when it is not older than the last one applied to this license.
  [`UPDATE appsumo_licenses SET status = COALESCE($2, status), tier = COALESCE($3, tier), plan_name = COALESCE($4, plan_name), unit_quantity = COALESCE($5, unit_quantity), prev_license_key = COALESCE($6, prev_license_key), parent_license_key = COALESCE($7, parent_license_key), last_event = $8, last_event_at = $9, last_rank = $10, reason = $11, updated_at = NOW() WHERE license_key = $1 AND (last_event_at IS NULL OR last_event_at < $9 OR (last_event_at = $9 AND last_rank <= $10)) RETURNING *`,
    async ([key, status, tier, planName, qty, prev, parent, event, at, rank, reason], ctx) => {
      const when = L.toNum(at), r = L.toNum(rank);
      const set = { last_event: str(event), last_event_at: when, last_rank: r, reason: str(reason), updated_at: new Date() };
      if (status !== null && status !== undefined) set.status = String(status);
      if (tier !== null && tier !== undefined) set.tier = int(tier);
      if (planName !== null && planName !== undefined) set.plan_name = String(planName);
      if (qty !== null && qty !== undefined) set.unit_quantity = int(qty);
      if (prev !== null && prev !== undefined) set.prev_license_key = String(prev);
      if (parent !== null && parent !== undefined) set.parent_license_key = String(parent);
      const doc = await ctx.db.collection(T).findOneAndUpdate(
        { _id: String(key), $or: [{ last_event_at: null }, { last_event_at: { $lt: when } }, { last_event_at: when, last_rank: { $lte: r } }] },
        { $set: set }, { returnDocument: 'after' });
      return one(doc);
    }],

  [`UPDATE appsumo_licenses SET next_license_key = $2, store_id = NULL, status = 'deactivated', updated_at = NOW() WHERE license_key = $1`, async ([key, next], ctx) => {
    const r = await ctx.db.collection(T).updateOne({ _id: String(key) }, { $set: { next_license_key: str(next), store_id: null, status: 'deactivated', updated_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  [`UPDATE appsumo_licenses SET store_id = $2, linked_at = NOW(), updated_at = NOW() WHERE license_key = $1 AND store_id IS NULL AND status <> 'deactivated' AND test = FALSE RETURNING *`,
    async ([key, storeId], ctx) => {
      const now = new Date();
      const doc = await ctx.db.collection(T).findOneAndUpdate(
        { _id: String(key), store_id: null, status: { $ne: 'deactivated' }, test: false },
        { $set: { store_id: String(storeId), linked_at: now, updated_at: now } }, { returnDocument: 'after' });
      return one(doc);
    }],

  ['UPDATE appsumo_licenses SET store_id = NULL, linked_at = NULL, updated_at = NOW() WHERE license_key = $1', async ([key], ctx) => {
    const r = await ctx.db.collection(T).updateOne({ _id: String(key) }, { $set: { store_id: null, linked_at: null, updated_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE appsumo_licenses SET oauth_at = NOW(), updated_at = NOW() WHERE license_key = $1', async ([key], ctx) => {
    const now = new Date();
    const r = await ctx.db.collection(T).updateOne({ _id: String(key) }, { $set: { oauth_at: now, updated_at: now } });
    return L.affected(r.matchedCount);
  }],
];
