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

  // smart-popups.js: every popup some visitors were shown, oldest first (the Personas page).
  [`SELECT vid, type, props, ts FROM push_events WHERE store_id = $1 AND vid = ANY($2::text[]) AND ts >= $3
    AND type IN ('popup_shown', 'popup_closed', 'popup_submitted') ORDER BY ts ASC LIMIT 5000`,
    async ([storeId, vids, since], ctx) => {
      const list = (Array.isArray(vids) ? vids : []).map((v) => (v === null || v === undefined ? null : String(v))).filter(Boolean);
      if (!list.length) return L.result([]);
      const docs = await ctx.db.collection('push_events').find({
        store_id: storeId, vid: { $in: list }, ts: { $gte: L.toDate(since) }, type: { $in: ['popup_shown', 'popup_closed', 'popup_submitted'] },
      }).sort({ ts: 1 }).limit(5000).toArray();
      return L.result(L.rows(docs, ['vid', 'type', 'props', 'ts']));
    }],
];
