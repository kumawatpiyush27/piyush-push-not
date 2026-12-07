'use strict';
// Handlers for rewards.js (lead_rewards).
const L = require('../lib');

module.exports = [
  ["SELECT COUNT(*)::int AS n FROM lead_rewards WHERE store_id = $1 AND mode = 'unique' AND created_at >= date_trunc('month', NOW())", async ([storeId], ctx) => {
    const now = ctx.now;
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); // database time zone is UTC
    const n = await ctx.db.collection('lead_rewards').countDocuments({ store_id: storeId, mode: 'unique', created_at: { $gte: monthStart } });
    return L.result([{ n }]);
  }],

  [`SELECT * FROM lead_rewards WHERE store_id = $1 AND profile_id = $2 AND game = $3 AND (expires_at IS NULL OR expires_at > $4) ORDER BY created_at DESC LIMIT 1`,
    async ([storeId, profileId, game, now], ctx) => {
      const docs = await ctx.db.collection('lead_rewards')
        .find({ store_id: storeId, profile_id: L.toNum(profileId), game: String(game), $or: [{ expires_at: null }, { expires_at: { $gt: L.toDate(now) } }] })
        .sort({ created_at: -1 }).limit(1).toArray();
      return L.result(L.rows(docs));
    }],

  ["SELECT 1 FROM lead_rewards WHERE store_id = $1 AND code = $2 AND mode = 'unique'", async ([storeId, code], ctx) => {
    const doc = await ctx.db.collection('lead_rewards').findOne({ store_id: storeId, code: String(code), mode: 'unique' }, { projection: { _id: 1 } });
    return L.result(doc ? [{ '?column?': 1 }] : []);
  }],

  [`INSERT INTO lead_rewards (store_id, profile_id, game, prize_index, label, reward_type, reward_value, min_order, code, mode, status, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
    async ([store_id, profile_id, game, prize_index, label, reward_type, reward_value, min_order, code, mode, status, expires_at], ctx) => {
      const row = await L.insert(ctx, 'lead_rewards', { store_id, profile_id, game, prize_index, label, reward_type, reward_value, min_order, code, mode, status, expires_at });
      return L.result([row]);
    }],

  [`SELECT id, code, reward_type, reward_value, min_order, expires_at, created_at FROM lead_rewards WHERE store_id = $1 AND status = 'shopify_pending' ORDER BY created_at LIMIT $2`,
    async ([storeId, limit], ctx) => {
      const docs = await ctx.db.collection('lead_rewards').find({ store_id: storeId, status: 'shopify_pending' }).sort({ created_at: 1 }).limit(L.toNum(limit)).toArray();
      return L.result(L.rows(docs, ['id', 'code', 'reward_type', 'reward_value', 'min_order', 'expires_at', 'created_at']));
    }],

  ["UPDATE lead_rewards SET status = 'active', shopify_synced_at = NOW(), shopify_error = NULL WHERE id = $1 AND store_id = $2 AND status = 'shopify_pending'", async ([id, storeId], ctx) => {
    const r = await ctx.db.collection('lead_rewards').updateOne({ _id: L.toNum(id), store_id: storeId, status: 'shopify_pending' }, { $set: { status: 'active', shopify_synced_at: new Date(), shopify_error: null } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE lead_rewards SET shopify_error = $3 WHERE id = $1 AND store_id = $2', async ([id, storeId, error], ctx) => {
    const r = await ctx.db.collection('lead_rewards').updateOne({ _id: L.toNum(id), store_id: storeId }, { $set: { shopify_error: error === null || error === undefined ? null : String(error) } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE lead_rewards SET profile_id = NULL WHERE profile_id = $1', async ([profileId], ctx) => {
    const r = await ctx.db.collection('lead_rewards').updateMany({ profile_id: L.toNum(profileId) }, { $set: { profile_id: null } });
    return L.affected(r.matchedCount);
  }],
];
