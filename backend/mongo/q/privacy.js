'use strict';
// Handlers for privacy.js (privacy_requests).
const L = require('../lib');
const C = (ctx) => ctx.db.collection('privacy_requests');

module.exports = [
  [`INSERT INTO privacy_requests (store_id, kind, customer_id, email, phone, orders) VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id`,
    async ([store_id, kind, customer_id, email, phone, orders], ctx) => {
      const row = await L.insert(ctx, 'privacy_requests', { store_id, kind, customer_id, email, phone, orders: L.toJson(orders) || [], status: 'open', received_at: new Date(), done_at: null });
      return L.result([{ id: row.id }]);
    }],
  ['SELECT id, kind, customer_id, email, phone, status, received_at, done_at FROM privacy_requests WHERE store_id = $1 ORDER BY received_at DESC LIMIT 200', async ([storeId], ctx) => {
    const docs = await C(ctx).find({ store_id: storeId }).sort({ received_at: -1 }).limit(200).toArray();
    return L.result(L.rows(docs, ['id', 'kind', 'customer_id', 'email', 'phone', 'status', 'received_at', 'done_at']));
  }],
  ['SELECT * FROM privacy_requests WHERE store_id = $1 AND id = $2', async ([storeId, id], ctx) => {
    const doc = await C(ctx).findOne({ store_id: storeId, _id: L.toNum(id) });
    return L.result(doc ? [L.row(doc)] : []);
  }],
  ["UPDATE privacy_requests SET status = 'done', done_at = NOW() WHERE store_id = $1 AND id = $2", async ([storeId, id], ctx) => {
    const r = await C(ctx).updateOne({ store_id: storeId, _id: L.toNum(id) }, { $set: { status: 'done', done_at: new Date() } });
    return L.affected(r.matchedCount);
  }],
  ['DELETE FROM privacy_requests WHERE store_id = $1', async ([storeId], ctx) => {
    const r = await C(ctx).deleteMany({ store_id: storeId });
    return L.affected(r.deletedCount);
  }],
];
