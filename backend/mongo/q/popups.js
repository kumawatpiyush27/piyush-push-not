'use strict';
// Handlers for popups.js (stores.popup_settings).
const L = require('../lib');

module.exports = [
  ['SELECT popup_settings, logo_url FROM stores WHERE store_id = $1', async ([storeId], ctx) => {
    const doc = await ctx.db.collection('stores').findOne({ store_id: storeId }, { projection: { popup_settings: 1, logo_url: 1 } });
    return L.result(doc ? [L.row(doc, ['popup_settings', 'logo_url'])] : []);
  }],

  ['UPDATE stores SET popup_settings = $2::jsonb WHERE store_id = $1', async ([storeId, settings], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, { $set: { popup_settings: L.toJson(settings) } });
    return L.affected(r.matchedCount);
  }],

  // smart-popups.js: the smart popups' own events plus orders, oldest first.
  [`SELECT vid, type, props, ts FROM push_events WHERE store_id = $1 AND ts >= $2
    AND (type = 'order_placed' OR (type IN ('popup_shown', 'popup_closed', 'popup_submitted') AND props->>'popup' = 'smart'))
    ORDER BY ts ASC LIMIT 50000`,
    async ([storeId, since], ctx) => {
      const docs = await ctx.db.collection('push_events').find({
        store_id: storeId, ts: { $gte: L.toDate(since) },
        $or: [{ type: 'order_placed' }, { type: { $in: ['popup_shown', 'popup_closed', 'popup_submitted'] }, 'props.popup': 'smart' }],
      }).sort({ ts: 1 }).limit(50000).toArray();
      return L.result(L.rows(docs, ['vid', 'type', 'props', 'ts']));
    }],
];
