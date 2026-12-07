'use strict';
// Handlers for subscriptionModel.js (legacy subscribe endpoints and scripts).
const L = require('../lib');

module.exports = [
  // Upsert by endpoint. cart_token/customer_id keep the stored value when the new one is null.
  [`INSERT INTO subscriptions ( endpoint, expiration_time, keys, store_id, store_name, store_domain, cart_token, customer_id ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (endpoint) DO UPDATE SET expiration_time = EXCLUDED.expiration_time, keys = EXCLUDED.keys, store_id = EXCLUDED.store_id, store_name = EXCLUDED.store_name, store_domain = EXCLUDED.store_domain, cart_token = COALESCE(EXCLUDED.cart_token, subscriptions.cart_token), customer_id = COALESCE(EXCLUDED.customer_id, subscriptions.customer_id) RETURNING *`,
    async ([endpoint, expiration_time, keys, store_id, store_name, store_domain, cart_token, customer_id], ctx) => {
      const coll = ctx.db.collection('subscriptions');
      const set = L.setOf('subscriptions', { expiration_time, keys, store_id, store_name, store_domain });
      if (cart_token !== null && cart_token !== undefined) set.cart_token = String(cart_token);
      if (customer_id !== null && customer_id !== undefined) set.customer_id = String(customer_id);
      const existing = await coll.findOne({ endpoint: String(endpoint) }, { projection: { _id: 1 } });
      if (existing) {
        const doc = await coll.findOneAndUpdate({ _id: existing._id }, { $set: set }, { returnDocument: 'after' });
        return L.result(doc ? [L.row(doc)] : []);
      }
      try {
        const row = await L.insert(ctx, 'subscriptions', { endpoint, expiration_time, keys, store_id, store_name, store_domain, cart_token, customer_id });
        return L.result([row]);
      } catch (e) {
        if (!e || e.code !== 11000) throw e;
        const doc = await coll.findOneAndUpdate({ endpoint: String(endpoint) }, { $set: set }, { returnDocument: 'after' });
        return L.result(doc ? [L.row(doc)] : []);
      }
    }],

  ['SELECT * FROM subscriptions', async (_, ctx) => {
    const docs = await ctx.db.collection('subscriptions').find({}).sort({ id: 1 }).toArray();
    return L.result(L.rows(docs));
  }],

  ['DELETE FROM subscriptions WHERE id = $1', async ([id], ctx) => {
    const r = await ctx.db.collection('subscriptions').deleteOne({ _id: L.toNum(id) });
    return L.affected(r.deletedCount);
  }],

  ['SELECT * FROM subscriptions WHERE store_id = $1', async ([storeId], ctx) => {
    const docs = await ctx.db.collection('subscriptions').find({ store_id: storeId }).sort({ id: 1 }).toArray();
    return L.result(L.rows(docs));
  }],

  // Only reachable from SubscriptionModel.deleteAll (unused in the server). Refused on purpose.
  ['DELETE FROM subscriptions', async () => { throw new Error('mongo: DELETE FROM subscriptions (all rows) is disabled'); }],
];
