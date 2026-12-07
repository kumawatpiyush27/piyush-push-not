'use strict';
// Handlers for media.js (push_media: uploaded images, bytes stored as Binary).
const L = require('../lib');

module.exports = [
  ['SELECT id, mime FROM push_media WHERE id = $1', async ([id], ctx) => {
    const doc = await ctx.db.collection('push_media').findOne({ _id: String(id) }, { projection: { id: 1, mime: 1 } });
    return L.result(doc ? [L.row(doc, ['id', 'mime'])] : []);
  }],

  ['SELECT COUNT(*)::int AS n, COALESCE(SUM(size), 0)::bigint AS total FROM push_media WHERE store_id = $1', async ([storeId], ctx) => {
    const r = await ctx.db.collection('push_media').aggregate([
      { $match: { store_id: storeId } },
      { $group: { _id: null, n: { $sum: 1 }, total: { $sum: { $ifNull: ['$size', 0] } } } },
    ]).toArray();
    return L.result([{ n: r[0] ? r[0].n : 0, total: r[0] ? Number(r[0].total) : 0 }]);
  }],

  [`INSERT INTO push_media (id, store_id, mime, bytes, size, width, height, purpose) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
    async ([id, store_id, mime, bytes, size, width, height, purpose], ctx) => {
      const r = await L.insertIgnore(ctx, 'push_media', { id: String(id), store_id, mime, bytes, size, width, height, purpose });
      return L.affected(r ? 1 : 0);
    }],

  ['SELECT mime, bytes FROM push_media WHERE id = $1', async ([id], ctx) => {
    const doc = await ctx.db.collection('push_media').findOne({ _id: String(id) }, { projection: { mime: 1, bytes: 1 } });
    return L.result(doc ? [L.row(doc, ['mime', 'bytes'])] : []);
  }],

  ['SELECT id, mime, width, height, size, purpose, created_at FROM push_media WHERE store_id = $1 ORDER BY created_at DESC LIMIT $2', async ([storeId, limit], ctx) => {
    const docs = await ctx.db.collection('push_media').find({ store_id: storeId }, { projection: { bytes: 0 } }).sort({ created_at: -1 }).limit(L.toNum(limit)).toArray();
    return L.result(L.rows(docs, ['id', 'mime', 'width', 'height', 'size', 'purpose', 'created_at']));
  }],
];
