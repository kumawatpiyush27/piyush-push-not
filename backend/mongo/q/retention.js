'use strict';
// Handlers for retention.js (purges and merge repair).
const L = require('../lib');
const num = (v) => (v === null || v === undefined ? null : L.toNum(v));
const del = (coll, field) => async ([before], ctx) => {
  const r = await ctx.db.collection(coll).deleteMany({ [field]: { $lt: L.toDate(before) } });
  return L.affected(r.deletedCount);
};

module.exports = [
  ['DELETE FROM webhook_deliveries WHERE created_at < $1', del('webhook_deliveries', 'created_at')],
  ['DELETE FROM webhook_events WHERE created_at < $1', del('webhook_events', 'created_at')],
  ['DELETE FROM push_identity_log WHERE at < $1', del('push_identity_log', 'at')],
  ['DELETE FROM push_profile_events WHERE at < $1', del('push_profile_events', 'at')],
  ['DELETE FROM abandoned_checkouts WHERE updated_at < $1', del('abandoned_checkouts', 'updated_at')],
  ["DELETE FROM webhook_intent_log WHERE kind IN ('cart', 'checkout', 'browse', 'checkout_in', 'order', 'visit', 'persona', 'push_click') AND created_at < $1", async ([before], ctx) => {
    const r = await ctx.db.collection('webhook_intent_log').deleteMany({ kind: { $in: ['cart', 'checkout', 'browse', 'checkout_in', 'order', 'visit', 'persona', 'push_click'] }, created_at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],
  ['SELECT id, store_id, merged_into, customer_id, email, phone FROM push_profiles WHERE merged_into IS NOT NULL AND (phone IS NOT NULL OR email IS NOT NULL OR customer_id IS NOT NULL) LIMIT $1', async ([limit], ctx) => {
    const docs = await ctx.db.collection('push_profiles')
      .find({ merged_into: { $ne: null }, $or: [{ phone: { $type: 'string' } }, { email: { $type: 'string' } }, { customer_id: { $type: 'string' } }] })
      .limit(L.toNum(limit) || 100).toArray();
    return L.result(docs.map((d) => ({ id: num(d._id), store_id: d.store_id, merged_into: num(d.merged_into), customer_id: d.customer_id || null, email: d.email || null, phone: d.phone || null })));
  }],
  ['UPDATE push_profiles SET customer_id = COALESCE(customer_id, $2), email = COALESCE(email, $3), phone = COALESCE(phone, $4), updated_at = NOW() WHERE id = $1 AND merged_into IS NULL', async ([id, customerId, email, phone], ctx) => {
    const fill = (k, v) => (v === null || v === undefined ? { $ifNull: [`$${k}`, null] } : { $ifNull: [`$${k}`, L.lit(String(v))] });
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id), merged_into: null }, [{ $set: {
      customer_id: fill('customer_id', customerId), email: fill('email', email), phone: fill('phone', phone), updated_at: L.lit(new Date()) } }]);
    return L.affected(r.matchedCount);
  }],
];
