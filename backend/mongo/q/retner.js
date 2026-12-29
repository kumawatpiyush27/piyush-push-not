'use strict';
// Handlers for the SQL in retner-link.js (the link to a Retner account: a webhook
// destination with retner_account_id set, and the lookups Retner's calls need).
const L = require('../lib');

const DEST = 'webhook_destinations';
const num = (v) => L.toNum(v);

module.exports = [
  ['SELECT * FROM webhook_destinations WHERE store_id = $1 AND retner_account_id IS NOT NULL ORDER BY id DESC LIMIT 1', async ([storeId], ctx) => {
    // { $ne: null } also leaves out destinations saved before the column existed.
    const docs = await ctx.db.collection(DEST).find({ store_id: storeId, retner_account_id: { $ne: null } }).sort({ id: -1 }).limit(1).toArray();
    return L.result(L.rows(docs));
  }],

  [`INSERT INTO webhook_destinations (store_id, name, url, secret, events, send_pii, preset, retner_account_id) VALUES ($1, 'Retner', $2, $3, $4, TRUE, 'retner', $5) RETURNING *`,
    async ([store_id, url, secret, events, retner_account_id], ctx) => {
      const row = await L.insert(ctx, DEST, { store_id, name: 'Retner', url, secret, events: Array.isArray(events) ? events : [], send_pii: true, preset: 'retner', retner_account_id });
      return L.result([row]);
    }],

  [`SELECT endpoint, keys FROM subscriptions WHERE store_id = $1 AND profile_id = $2 AND status IS DISTINCT FROM 'expired'`, async ([storeId, pid], ctx) => {
    const docs = await ctx.db.collection('subscriptions').find({ store_id: storeId, profile_id: num(pid), ...L.NOT_EXPIRED }, { projection: { endpoint: 1, keys: 1 } }).toArray();
    return L.result(L.rows(docs, ['endpoint', 'keys']));
  }],

  ['SELECT personas FROM push_visitors WHERE store_id = $1 AND profile_id = $2 AND persona_at IS NOT NULL ORDER BY last_seen_at DESC LIMIT 1', async ([storeId, pid], ctx) => {
    const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, profile_id: num(pid), persona_at: { $ne: null } }, { projection: { personas: 1 } }).sort({ last_seen_at: -1 }).limit(1).toArray();
    return L.result(L.rows(docs, ['personas']));
  }],

  ['SELECT id, title FROM campaigns WHERE store_id = $1 ORDER BY created_at DESC LIMIT 50', async ([storeId], ctx) => {
    const docs = await ctx.db.collection('campaigns').find({ store_id: storeId }, { projection: { id: 1, title: 1 } }).sort({ created_at: -1 }).limit(50).toArray();
    return L.result(L.rows(docs, ['id', 'title']));
  }],
];
