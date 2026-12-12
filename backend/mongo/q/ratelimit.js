'use strict';
// Handlers for rateLimit.js (rate_counters). Expired windows go by TTL index too.
const L = require('../lib');

module.exports = [
  ['INSERT INTO rate_counters (key, window_start, n) VALUES ($1, $2, 1) ON CONFLICT (key, window_start) DO UPDATE SET n = rate_counters.n + 1 RETURNING n', async ([key, start], ctx) => {
    const ws = L.toDate(start);
    const r = await ctx.db.collection('rate_counters').findOneAndUpdate(
      { _id: String(key) + '|' + ws.getTime() },
      { $inc: { n: 1 }, $setOnInsert: { key: String(key), window_start: ws } },
      { upsert: true, returnDocument: 'after', includeResultMetadata: false });
    const doc = r && r.value !== undefined && r.ok !== undefined ? r.value : r;
    return L.result([{ n: doc ? doc.n : 1 }]);
  }],
  ['DELETE FROM rate_counters WHERE window_start < $1', async ([before], ctx) => {
    const r = await ctx.db.collection('rate_counters').deleteMany({ window_start: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],
];
