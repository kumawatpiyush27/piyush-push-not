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
];
