'use strict';
// Handlers for persona-store.js (persona columns on push_visitors, persona tags on push_profiles).
const L = require('../lib');

const str = (v) => (v === null || v === undefined ? null : String(v));
const PICK_COLS = ['store_id', 'vid', 'profile_id', 'sessions', 'first_source', 'last_seen_at', 'persona_at', 'persona_final'];
const LIST_COLS = ['vid', 'profile_id', 'first_seen_at', 'last_seen_at', 'sessions', 'first_source', 'device', 'browser', 'os', 'identified_at', 'identified_by', 'persona', 'persona_tags', 'personas', 'persona_final'];
// "persona_at IS NULL OR persona_at < last_seen_at": never worked out, or events came after it.
const STALE = [{ persona_at: null }, { $expr: { $lt: ['$persona_at', '$last_seen_at'] } }];

module.exports = [
  ['SELECT type, props, page_url, ts, sid FROM push_events WHERE store_id = $1 AND vid = $2 AND ts >= $3 ORDER BY ts DESC LIMIT 400', async ([storeId, vid, since], ctx) => {
    const docs = await ctx.db.collection('push_events').find({ store_id: storeId, vid: str(vid), ts: { $gte: L.toDate(since) } }).sort({ ts: -1 }).limit(400).toArray();
    return L.result(L.rows(docs, ['type', 'props', 'page_url', 'ts', 'sid']));
  }],

  ['UPDATE push_visitors SET persona = $3, persona_tags = $4::text[], personas = $5, persona_at = NOW(), persona_final = $6 WHERE store_id = $1 AND vid = $2',
    async ([storeId, vid, persona, tags, analysis, final], ctx) => {
      const set = L.setOf('push_visitors', { persona, persona_tags: Array.isArray(tags) ? tags : [], personas: analysis, persona_final: final });
      set.persona_at = new Date();
      const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid) }, { $set: set });
      return L.affected(r.matchedCount);
    }],

  ['SELECT store_id, vid, profile_id, sessions, first_source, last_seen_at, persona_at, persona_final FROM push_visitors WHERE last_seen_at >= $1 AND (persona_at IS NULL OR persona_at < last_seen_at) ORDER BY last_seen_at DESC LIMIT $2',
    async ([idle, limit], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ last_seen_at: { $gte: L.toDate(idle) }, $or: STALE }).sort({ last_seen_at: -1 }).limit(L.toNum(limit) || 200).toArray();
      return L.result(L.rows(docs, PICK_COLS));
    }],

  ['SELECT store_id, vid, profile_id, sessions, first_source, last_seen_at, persona_at, persona_final FROM push_visitors WHERE last_seen_at < $1 AND last_seen_at >= $2 AND (persona_final IS NOT TRUE OR persona_at IS NULL OR persona_at < last_seen_at) ORDER BY last_seen_at DESC LIMIT $3',
    async ([idle, since, limit], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ last_seen_at: { $lt: L.toDate(idle), $gte: L.toDate(since) }, $or: [{ persona_final: { $ne: true } }].concat(STALE) })
        .sort({ last_seen_at: -1 }).limit(L.toNum(limit) || 200).toArray();
      return L.result(L.rows(docs, PICK_COLS));
    }],

  ['UPDATE push_profiles SET tags = $2::text[] WHERE id = $1', async ([id, tags], ctx) => {
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: L.toNum(id) }, { $set: { tags: (Array.isArray(tags) ? tags : []).map(String) } });
    return L.affected(r.matchedCount);
  }],

  ['SELECT vid, last_seen_at, persona, persona_tags, personas, persona_final, persona_at FROM push_visitors WHERE store_id = $1 AND vid = ANY($2::text[])', async ([storeId, vids], ctx) => {
    const list = (Array.isArray(vids) ? vids : []).map(str).filter(Boolean);
    if (!list.length) return L.result([]);
    const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, vid: { $in: list } }).toArray();
    return L.result(L.rows(docs, ['vid', 'last_seen_at', 'persona', 'persona_tags', 'personas', 'persona_final', 'persona_at']));
  }],

  ['SELECT persona, persona_tags, persona_final, identified_at FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 AND last_seen_at < $3 AND persona_at IS NOT NULL ORDER BY last_seen_at DESC LIMIT 20000',
    async ([storeId, since, until], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, last_seen_at: { $gte: L.toDate(since), $lt: L.toDate(until) }, persona_at: { $ne: null } },
        { projection: { persona: 1, persona_tags: 1, persona_final: 1, identified_at: 1 } }).sort({ last_seen_at: -1 }).limit(20000).toArray();
      return L.result(L.rows(docs, ['persona', 'persona_tags', 'persona_final', 'identified_at']));
    }],

  // The visitors behind the Personas page: everyone with a leading persona, or one tag.
  [/^SELECT vid, profile_id, first_seen_at, last_seen_at, sessions, first_source, device, browser, os, identified_at, identified_by, persona, persona_tags, personas, persona_final FROM push_visitors WHERE store_id = \$1 AND last_seen_at >= \$2 AND last_seen_at < \$3 AND (persona IS NOT NULL ORDER BY last_seen_at DESC LIMIT \$4 OFFSET \$5|\$4 = ANY\(persona_tags\) ORDER BY last_seen_at DESC LIMIT \$5 OFFSET \$6)$/,
    async (params, ctx, m) => {
      const byTag = m[1].charAt(0) === '$';
      const [storeId, since, until] = params;
      const filter = { store_id: storeId, last_seen_at: { $gte: L.toDate(since), $lt: L.toDate(until) } };
      if (byTag) filter.persona_tags = str(params[3]); else filter.persona = { $ne: null };
      const limit = L.toNum(params[byTag ? 4 : 3]) || 25, offset = L.toNum(params[byTag ? 5 : 4]) || 0;
      const docs = await ctx.db.collection('push_visitors').find(filter).sort({ last_seen_at: -1 }).skip(offset).limit(limit).toArray();
      return L.result(L.rows(docs, LIST_COLS));
    }],
];
