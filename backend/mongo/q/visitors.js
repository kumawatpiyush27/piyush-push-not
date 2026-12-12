'use strict';
// Handlers for visitors.js (push_visitors, push_events, push_identity_log).
const L = require('../lib');

const num = (v) => (v === null || v === undefined ? null : L.toNum(v));
const str = (v) => (v === null || v === undefined ? null : String(v));
const EVENT_COLS = ['id', 'type', 'props', 'page_url', 'source', 'ts', 'vid'];
const VISITOR_COLS = ['vid', 'first_seen_at', 'last_seen_at', 'sessions', 'first_source', 'device', 'identified_at', 'identified_by'];

// Not identified: no profile, or only a push-subscription link.
const ANON = { identified_at: null, $or: [{ profile_id: null }, { identified_by: 'push_link' }] };

async function insertVisitor(ctx, values) {
  return L.insertIgnore(ctx, 'push_visitors', values, { store_id: values.store_id, vid: values.vid });
}

module.exports = [
  // ------------------------------------------------------------ browser checkout phone hint
  ['UPDATE push_visitors SET contact_hint = $3 WHERE store_id = $1 AND vid = $2', async ([storeId, vid, hint], ctx) => {
    const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid) }, { $set: { contact_hint: str(hint) } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE push_visitors SET contact_hint = NULL WHERE store_id = $1 AND contact_hint = $2', async ([storeId, hint], ctx) => {
    const r = await ctx.db.collection('push_visitors').updateMany({ store_id: storeId, contact_hint: str(hint) }, { $set: { contact_hint: null } });
    return L.affected(r.matchedCount);
  }],
  ['SELECT vid FROM push_visitors WHERE store_id = $1 AND contact_hint = $2 AND profile_id IS NULL AND last_seen_at >= $3 ORDER BY last_seen_at DESC LIMIT 1', async ([storeId, hint, since], ctx) => {
    const doc = await ctx.db.collection('push_visitors').find({ store_id: storeId, contact_hint: str(hint), profile_id: null, last_seen_at: { $gte: L.toDate(since) } }, { projection: { vid: 1 } })
      .sort({ last_seen_at: -1 }).limit(1).next();
    return L.result(doc ? [{ vid: doc.vid }] : []);
  }],

  // ------------------------------------------------------------ visitors
  ['SELECT * FROM push_visitors WHERE store_id = $1 AND vid = $2', async ([storeId, vid], ctx) => {
    const doc = await ctx.db.collection('push_visitors').findOne({ store_id: storeId, vid: str(vid) });
    return L.result(doc ? [L.row(doc)] : []);
  }],

  ['INSERT INTO push_visitors (store_id, vid) VALUES ($1, $2) ON CONFLICT (store_id, vid) DO NOTHING', async ([storeId, vid], ctx) => {
    const row = await insertVisitor(ctx, { store_id: storeId, vid: str(vid) });
    return L.affected(row ? 1 : 0);
  }],

  [`INSERT INTO push_visitors (store_id, vid, shopify_client_id, first_source, device, last_session) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (store_id, vid) DO NOTHING RETURNING vid`,
    async ([storeId, vid, cid, source, device, sid], ctx) => {
      const row = await insertVisitor(ctx, { store_id: storeId, vid: str(vid), shopify_client_id: str(cid), first_source: L.toJson(source) || {}, device: str(device), last_session: str(sid) });
      return L.result(row ? [{ vid: row.vid }] : []);
    }],

  [`UPDATE push_visitors SET last_seen_at = NOW(), shopify_client_id = COALESCE(shopify_client_id, $3),
                sessions = sessions + CASE WHEN $4::text IS NOT NULL AND last_session IS DISTINCT FROM $4::text THEN 1 ELSE 0 END,
                last_session = COALESCE($4::text, last_session) WHERE store_id = $1 AND vid = $2`,
    async ([storeId, vid, cid, sid], ctx) => {
      const s = str(sid);
      const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid) }, [{
        $set: {
          last_seen_at: L.lit(new Date()),
          shopify_client_id: { $ifNull: ['$shopify_client_id', L.lit(str(cid))] },
          sessions: s === null ? { $ifNull: ['$sessions', 1] }
            : { $add: [{ $ifNull: ['$sessions', 1] }, { $cond: [{ $ne: [{ $ifNull: ['$last_session', null] }, L.lit(s)] }, 1, 0] }] },
          last_session: s === null ? '$last_session' : L.lit(s),
        },
      }]);
      return L.affected(r.matchedCount);
    }],

  ['SELECT profile_id FROM push_visitors WHERE store_id = $1 AND shopify_client_id = $2 AND profile_id IS NOT NULL AND vid <> $3 ORDER BY last_seen_at DESC LIMIT 1',
    async ([storeId, cid, vid], ctx) => {
      const doc = await ctx.db.collection('push_visitors').find({ store_id: storeId, shopify_client_id: str(cid), profile_id: { $ne: null }, vid: { $ne: str(vid) } })
        .sort({ last_seen_at: -1 }).limit(1).next();
      return L.result(doc ? [{ profile_id: doc.profile_id }] : []);
    }],

  ['UPDATE push_visitors SET profile_id = $3 WHERE store_id = $1 AND vid = $2', async ([storeId, vid, pid], ctx) => {
    const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid) }, { $set: { profile_id: num(pid) } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE push_visitors SET profile_id = $3, identified_by = $4, last_seen_at = NOW() WHERE store_id = $1 AND vid = $2', async ([storeId, vid, pid, method], ctx) => {
    const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid) },
      { $set: { profile_id: num(pid), identified_by: str(method), last_seen_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE push_visitors SET profile_id = $3, identified_by = $4, identified_at = NOW(), last_seen_at = NOW() WHERE store_id = $1 AND vid = $2 AND identified_at IS NULL RETURNING vid',
    async ([storeId, vid, pid, method], ctx) => {
      const now = new Date();
      const r = await ctx.db.collection('push_visitors').findOneAndUpdate({ store_id: storeId, vid: str(vid), identified_at: null },
        { $set: { profile_id: num(pid), identified_by: str(method), identified_at: now, last_seen_at: now } }, { returnDocument: 'after', includeResultMetadata: false });
      const doc = r && r.ok !== undefined && 'value' in r ? r.value : r;
      return L.result(doc ? [{ vid: doc.vid }] : []);
    }],
  [`UPDATE push_visitors SET profile_id = $3, identified_by = CASE WHEN identified_at IS NULL THEN $4 ELSE identified_by END, identified_at = COALESCE(identified_at, NOW()), last_seen_at = NOW() WHERE store_id = $1 AND vid = $2`,
    async ([storeId, vid, pid, method], ctx) => {
      const now = new Date();
      const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid) }, [{
        $set: {
          profile_id: L.lit(num(pid)),
          identified_by: { $cond: [{ $eq: [{ $ifNull: ['$identified_at', null] }, null] }, L.lit(str(method)), '$identified_by'] },
          identified_at: { $ifNull: ['$identified_at', L.lit(now)] },
          last_seen_at: L.lit(now),
        },
      }]);
      return L.affected(r.matchedCount);
    }],

  // ------------------------------------------------------------ events
  [`INSERT INTO push_events (id, store_id, vid, sid, profile_id, type, props, page_url, source, ts) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (id) DO NOTHING RETURNING id`,
    async ([id, storeId, vid, sid, pid, type, props, url, source, ts], ctx) => {
      const row = await L.insertIgnore(ctx, 'push_events', {
        id: str(id), store_id: storeId, vid: str(vid), sid: str(sid), profile_id: num(pid), type, props: L.toJson(props) || {}, page_url: str(url), source, ts: L.toDate(ts),
      });
      return L.result(row ? [{ id: row.id }] : []);
    }],

  ['UPDATE push_events SET profile_id = $3 WHERE store_id = $1 AND vid = $2 AND profile_id IS NULL', async ([storeId, vid, pid], ctx) => {
    const r = await ctx.db.collection('push_events').updateMany({ store_id: storeId, vid: str(vid), profile_id: null }, { $set: { profile_id: num(pid) } });
    return L.affected(r.matchedCount);
  }],

  [`SELECT type, props, page_url, ts FROM push_events WHERE store_id = $1 AND vid = $2 AND type IN ('product_viewed', 'added_to_cart', 'checkout_started') ORDER BY ts DESC LIMIT 50`,
    async ([storeId, vid], ctx) => {
      const docs = await ctx.db.collection('push_events').find({ store_id: storeId, vid: str(vid), type: { $in: ['product_viewed', 'added_to_cart', 'checkout_started'] } })
        .sort({ ts: -1 }).limit(50).toArray();
      return L.result(L.rows(docs, ['type', 'props', 'page_url', 'ts']));
    }],

  [/^SELECT id, type, props, page_url, source, ts, vid FROM push_events WHERE store_id = \$1 AND profile_id = \$2( AND ts < \$4)? ORDER BY ts DESC LIMIT \$3$/,
    async ([storeId, pid, limit, before], ctx, m) => {
      const filter = { store_id: storeId, profile_id: num(pid) };
      if (m[1]) filter.ts = { $lt: L.toDate(before) };
      const docs = await ctx.db.collection('push_events').find(filter).sort({ ts: -1 }).limit(num(limit) || 100).toArray();
      return L.result(L.rows(docs, EVENT_COLS));
    }],

  ['SELECT id, type, props, page_url, source, ts, vid FROM push_events WHERE store_id = $1 AND vid = $2 ORDER BY ts DESC LIMIT $3', async ([storeId, vid, limit], ctx) => {
    const docs = await ctx.db.collection('push_events').find({ store_id: storeId, vid: str(vid) }).sort({ ts: -1 }).limit(num(limit) || 100).toArray();
    return L.result(L.rows(docs, EVENT_COLS));
  }],

  // ------------------------------------------------------------ identity log
  ['INSERT INTO push_identity_log (store_id, vid, from_profile, to_profile, method, ref) VALUES ($1, $2, $3, $4, $5, $6)',
    async ([storeId, vid, from, to, method, ref], ctx) => {
      await L.insert(ctx, 'push_identity_log', { store_id: storeId, vid: str(vid), from_profile: num(from), to_profile: num(to), method, ref: str(ref) });
      return L.affected(1);
    }],

  // ------------------------------------------------------------ reading
  ['SELECT vid, first_seen_at, last_seen_at, sessions, first_source, device, identified_at, identified_by FROM push_visitors WHERE store_id = $1 AND profile_id = $2 ORDER BY last_seen_at DESC LIMIT 20',
    async ([storeId, pid], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, profile_id: num(pid) }).sort({ last_seen_at: -1 }).limit(20).toArray();
      return L.result(L.rows(docs, VISITOR_COLS));
    }],

  ['SELECT vid, from_profile, to_profile, method, ref, at FROM push_identity_log WHERE store_id = $1 AND (to_profile = $2 OR from_profile = $2) ORDER BY at DESC LIMIT 50',
    async ([storeId, pid], ctx) => {
      const p = num(pid);
      const docs = await ctx.db.collection('push_identity_log').find({ store_id: storeId, $or: [{ to_profile: p }, { from_profile: p }] }).sort({ at: -1 }).limit(50).toArray();
      return L.result(L.rows(docs, ['vid', 'from_profile', 'to_profile', 'method', 'ref', 'at']));
    }],

  [`SELECT vid, first_seen_at, last_seen_at, sessions, first_source, device FROM push_visitors
         WHERE store_id = $1 AND identified_at IS NULL AND (profile_id IS NULL OR identified_by = 'push_link') ORDER BY last_seen_at DESC LIMIT $2 OFFSET $3`,
    async ([storeId, limit, offset], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, ...ANON }).sort({ last_seen_at: -1 }).skip(num(offset) || 0).limit(num(limit) || 50).toArray();
      return L.result(L.rows(docs, ['vid', 'first_seen_at', 'last_seen_at', 'sessions', 'first_source', 'device']));
    }],

  ['SELECT identified_by, first_seen_at, identified_at FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 ORDER BY last_seen_at DESC LIMIT 20000',
    async ([storeId, since], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, last_seen_at: { $gte: L.toDate(since) } }, { projection: { identified_by: 1, first_seen_at: 1, identified_at: 1 } })
        .sort({ last_seen_at: -1 }).limit(20000).toArray();
      return L.result(L.rows(docs, ['identified_by', 'first_seen_at', 'identified_at']));
    }],

  // ------------------------------------------------------------ retention and redact
  ['DELETE FROM push_events WHERE received_at < $1', async ([before], ctx) => {
    const r = await ctx.db.collection('push_events').deleteMany({ received_at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],
  ["DELETE FROM push_visitors WHERE identified_at IS NULL AND (profile_id IS NULL OR identified_by = 'push_link') AND last_seen_at < $1", async ([before], ctx) => {
    const r = await ctx.db.collection('push_visitors').deleteMany({ ...ANON, last_seen_at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],
  [/^DELETE FROM (push_events|push_visitors) WHERE store_id = \$1 AND profile_id = \$2$/, async ([storeId, pid], ctx, m) => {
    const r = await ctx.db.collection(m[1]).deleteMany({ store_id: storeId, profile_id: num(pid) });
    return L.affected(r.deletedCount);
  }],
  ['DELETE FROM push_identity_log WHERE store_id = $1 AND (to_profile = $2 OR from_profile = $2)', async ([storeId, pid], ctx) => {
    const p = num(pid);
    const r = await ctx.db.collection('push_identity_log').deleteMany({ store_id: storeId, $or: [{ to_profile: p }, { from_profile: p }] });
    return L.affected(r.deletedCount);
  }],
];
