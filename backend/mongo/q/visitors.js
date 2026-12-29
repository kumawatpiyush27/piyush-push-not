'use strict';
// Handlers for visitors.js (push_visitors, push_events, push_identity_log).
const L = require('../lib');

const num = (v) => (v === null || v === undefined ? null : L.toNum(v));
const str = (v) => (v === null || v === undefined ? null : String(v));
const EVENT_COLS = ['id', 'type', 'props', 'page_url', 'source', 'ts', 'vid'];
const VISITOR_COLS = ['vid', 'first_seen_at', 'last_seen_at', 'sessions', 'first_source', 'device', 'identified_at', 'identified_by'];
const INSIGHT_VISITOR_COLS = ['vid', 'profile_id', 'first_seen_at', 'last_seen_at', 'sessions', 'first_source', 'device', 'browser', 'os', 'identified_at', 'identified_by', 'identified_on'];
const PROFILE_COLS = ['id', 'first_name', 'last_name', 'phone', 'email', 'push_consent', 'sms_consent', 'whatsapp_consent', 'email_consent', 'orders_count', 'total_spent', 'currency', 'last_order_at', 'merged_into'];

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
  ['UPDATE push_visitors SET identified_on = $3 WHERE store_id = $1 AND vid = $2', async ([storeId, vid, on], ctx) => {
    const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid) }, { $set: L.setOf('push_visitors', { identified_on: on }) });
    return L.affected(r.matchedCount);
  }],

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

  // ------------------------------------------------------------ insights (visitor-insights.js)
  ['UPDATE push_visitors SET browser = $3, os = $4 WHERE store_id = $1 AND vid = $2 AND browser IS NULL', async ([storeId, vid, browser, os], ctx) => {
    const r = await ctx.db.collection('push_visitors').updateOne({ store_id: storeId, vid: str(vid), browser: null }, { $set: { browser: str(browser), os: str(os) } });
    return L.affected(r.matchedCount);
  }],

  ['SELECT id, first_name, last_name, phone, email, push_consent, sms_consent, whatsapp_consent, email_consent, orders_count, total_spent, currency, last_order_at, merged_into FROM push_profiles WHERE store_id = $1 AND id = ANY($2::int[])',
    async ([storeId, ids], ctx) => {
      const list = (Array.isArray(ids) ? ids : []).map(num).filter((n) => n !== null);
      if (!list.length) return L.result([]);
      const docs = await ctx.db.collection('push_profiles').find({ store_id: storeId, id: { $in: list } }).toArray();
      return L.result(L.rows(docs, PROFILE_COLS));
    }],

  // Events and unique visitors per day / type / user type. Visitors are either
  // identified or not, so the anonymous numbers are "everyone" minus "identified":
  // the same grouping runs once for all events and once for identified visitors.
  [`SELECT day, type, identified, COUNT(*)::int AS events, COUNT(DISTINCT vid)::int AS users FROM (
        SELECT to_char(e.ts AT TIME ZONE $4, 'YYYY-MM-DD') AS day, e.type AS type, (v.identified_at IS NOT NULL) AS identified, e.vid AS vid
        FROM push_events e LEFT JOIN push_visitors v ON v.store_id = e.store_id AND v.vid = e.vid
        WHERE e.store_id = $1 AND e.ts >= $2 AND e.ts < $3) x
     GROUP BY GROUPING SETS ((day, type, identified), (day, identified), (type, identified), (identified))`,
    async ([storeId, since, until, tz], ctx) => {
      const from = L.toDate(since), to = L.toDate(until);
      const zone = typeof tz === 'string' && L.validTz(tz) ? tz : 'UTC';
      // An event in the period means the visitor was seen in it (last_seen_at moves with every batch).
      const known = await ctx.db.collection('push_visitors').find(
        { store_id: storeId, identified_at: { $ne: null }, last_seen_at: { $gte: new Date(from.getTime() - 10 * L.MIN) } }, { projection: { _id: 0, vid: 1 } }).limit(50000).toArray();
      const one = { $cond: [{ $eq: [{ $ifNull: ['$_id.v', null] }, null] }, 0, 1] };   // COUNT(DISTINCT vid) skips NULL
      const sum = { events: { $sum: '$n' }, users: { $sum: one } };
      const run = async (extra) => {
        const out = await ctx.db.collection('push_events').aggregate([
          { $match: Object.assign({ store_id: storeId, ts: { $gte: from, $lt: to } }, extra) },
          { $group: { _id: { d: { $dateToString: { date: '$ts', format: '%Y-%m-%d', timezone: zone } }, t: '$type', v: '$vid' }, n: { $sum: 1 } } },
          { $facet: {
            dt: [{ $group: Object.assign({ _id: { d: '$_id.d', t: '$_id.t' } }, sum) }],
            d: [{ $group: { _id: { d: '$_id.d', v: '$_id.v' }, n: { $sum: '$n' } } }, { $group: Object.assign({ _id: { d: '$_id.d' } }, sum) }],
            t: [{ $group: { _id: { t: '$_id.t', v: '$_id.v' }, n: { $sum: '$n' } } }, { $group: Object.assign({ _id: { t: '$_id.t' } }, sum) }],
            a: [{ $group: { _id: { v: '$_id.v' }, n: { $sum: '$n' } } }, { $group: Object.assign({ _id: {} }, sum) }],
          } },
        ], { allowDiskUse: true }).toArray();
        const map = new Map();
        const f = out[0] || {};
        for (const k of ['dt', 'd', 't', 'a']) {
          for (const r of f[k] || []) map.set(JSON.stringify([r._id.d === undefined ? null : r._id.d, r._id.t === undefined ? null : r._id.t]), { events: r.events, users: r.users });
        }
        return map;
      };
      const all = await run({});
      const ident = known.length ? await run({ vid: { $in: known.map((k) => k.vid) } }) : new Map();
      const rows = [];
      for (const [key, total] of all) {
        const [day, type] = JSON.parse(key);
        const i = ident.get(key) || { events: 0, users: 0 };
        if (i.events > 0) rows.push({ day, type, identified: true, events: i.events, users: i.users });
        if (total.events - i.events > 0) rows.push({ day, type, identified: false, events: total.events - i.events, users: Math.max(0, total.users - i.users) });
      }
      return L.result(rows);
    }],

  [`SELECT COUNT(*)::int AS contacts, COUNT(p.phone)::int AS with_phone, COUNT(p.email)::int AS with_email,
                    COUNT(*) FILTER (WHERE p.push_consent OR p.sms_consent OR p.whatsapp_consent OR p.email_consent)::int AS consented,
                    COUNT(*) FILTER (WHERE p.whatsapp_consent)::int AS whatsapp, COUNT(*) FILTER (WHERE p.sms_consent)::int AS sms,
                    COUNT(*) FILTER (WHERE p.email_consent)::int AS email, COUNT(*) FILTER (WHERE p.push_consent)::int AS push
             FROM push_profiles p WHERE p.store_id = $1 AND p.merged_into IS NULL AND p.id IN (
                SELECT v.profile_id FROM push_visitors v WHERE v.store_id = $1 AND v.identified_at IS NOT NULL AND v.last_seen_at >= $2 AND v.first_seen_at < $3)`,
    async ([storeId, since, until], ctx) => {
      const ids = (await ctx.db.collection('push_visitors').distinct('profile_id',
        { store_id: storeId, identified_at: { $ne: null }, last_seen_at: { $gte: L.toDate(since) }, first_seen_at: { $lt: L.toDate(until) } })).filter((x) => x !== null && x !== undefined);
      const out = { contacts: 0, with_phone: 0, with_email: 0, consented: 0, whatsapp: 0, sms: 0, email: 0, push: 0 };
      if (!ids.length) return L.result([out]);
      const cur = ctx.db.collection('push_profiles').find({ store_id: storeId, merged_into: null, id: { $in: ids } },
        { projection: { _id: 0, phone: 1, email: 1, push_consent: 1, sms_consent: 1, whatsapp_consent: 1, email_consent: 1 } });
      for await (const p of cur) {
        out.contacts++;
        if (p.phone !== null && p.phone !== undefined) out.with_phone++;
        if (p.email !== null && p.email !== undefined) out.with_email++;
        if (p.push_consent || p.sms_consent || p.whatsapp_consent || p.email_consent) out.consented++;
        if (p.whatsapp_consent) out.whatsapp++;
        if (p.sms_consent) out.sms++;
        if (p.email_consent) out.email++;
        if (p.push_consent) out.push++;
      }
      return L.result([out]);
    }],

  ['SELECT identified_by, COUNT(*)::int AS n FROM push_visitors WHERE store_id = $1 AND identified_at >= $2 AND identified_at < $3 GROUP BY identified_by',
    async ([storeId, since, until], ctx) => {
      const out = await ctx.db.collection('push_visitors').aggregate([
        { $match: { store_id: storeId, identified_at: { $gte: L.toDate(since), $lt: L.toDate(until) } } },
        { $group: { _id: { $ifNull: ['$identified_by', null] }, n: { $sum: 1 } } },
      ]).toArray();
      return L.result(out.map((r) => ({ identified_by: r._id, n: r.n })));
    }],

  ['SELECT first_source, device FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 AND first_seen_at < $3 ORDER BY last_seen_at DESC LIMIT 20000',
    async ([storeId, since, until], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, last_seen_at: { $gte: L.toDate(since) }, first_seen_at: { $lt: L.toDate(until) } },
        { projection: { _id: 0, first_source: 1, device: 1 } }).sort({ last_seen_at: -1 }).limit(20000).toArray();
      return L.result(L.rows(docs, ['first_source', 'device']));
    }],

  ['SELECT vid, profile_id, first_seen_at, last_seen_at, sessions, first_source, device, browser, os, identified_at, identified_by, identified_on FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 ORDER BY last_seen_at DESC LIMIT $3',
    async ([storeId, since, limit], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, last_seen_at: { $gte: L.toDate(since) } }).sort({ last_seen_at: -1 }).limit(num(limit) || 100).toArray();
      return L.result(L.rows(docs, INSIGHT_VISITOR_COLS));
    }],

  ['SELECT COUNT(*)::int AS active, COUNT(identified_at)::int AS identified FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2', async ([storeId, since], ctx) => {
    const filter = { store_id: storeId, last_seen_at: { $gte: L.toDate(since) } };
    const [active, identified] = await Promise.all([
      ctx.db.collection('push_visitors').countDocuments(filter),
      ctx.db.collection('push_visitors').countDocuments(Object.assign({ identified_at: { $ne: null } }, filter)),
    ]);
    return L.result([{ active, identified }]);
  }],

  // The latest event of each visitor in the list.
  ['SELECT DISTINCT ON (vid) vid, type, props, page_url, ts FROM push_events WHERE store_id = $1 AND vid = ANY($2::text[]) ORDER BY vid, ts DESC', async ([storeId, vids], ctx) => {
    const list = (Array.isArray(vids) ? vids : []).map(str).filter(Boolean);
    if (!list.length) return L.result([]);
    const out = await ctx.db.collection('push_events').aggregate([
      { $match: { store_id: storeId, vid: { $in: list } } },
      { $sort: { vid: 1, ts: -1 } },
      { $group: { _id: '$vid', type: { $first: '$type' }, props: { $first: '$props' }, page_url: { $first: '$page_url' }, ts: { $first: '$ts' } } },
    ], { allowDiskUse: true }).toArray();
    return L.result(out.map((r) => ({ vid: r._id, type: r.type, props: r.props || {}, page_url: r.page_url === undefined ? null : r.page_url, ts: r.ts })));
  }],

  [`SELECT profile_id, vid, type, props, page_url, ts FROM push_events
         WHERE store_id = $1 AND profile_id IS NOT NULL AND ts >= $2 AND ts < $3
           AND type IN ('added_to_cart', 'removed_from_cart', 'checkout_started', 'contact_entered', 'address_entered', 'payment_selected', 'order_placed')
         ORDER BY ts DESC LIMIT 20000`,
    async ([storeId, since, until], ctx) => {
      const docs = await ctx.db.collection('push_events').find({
        store_id: storeId, profile_id: { $ne: null }, ts: { $gte: L.toDate(since), $lt: L.toDate(until) },
        type: { $in: ['added_to_cart', 'removed_from_cart', 'checkout_started', 'contact_entered', 'address_entered', 'payment_selected', 'order_placed'] },
      }).sort({ ts: -1 }).limit(20000).toArray();
      return L.result(L.rows(docs, ['profile_id', 'vid', 'type', 'props', 'page_url', 'ts']));
    }],

  ['SELECT vid, profile_id, first_seen_at, last_seen_at, sessions, first_source, device, browser, os, identified_at, identified_by, identified_on FROM push_visitors WHERE store_id = $1 AND identified_at >= $2 AND identified_at < $3 ORDER BY identified_at DESC LIMIT 20000',
    async ([storeId, since, until], ctx) => {
      const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, identified_at: { $gte: L.toDate(since), $lt: L.toDate(until) } }).sort({ identified_at: -1 }).limit(20000).toArray();
      return L.result(L.rows(docs, INSIGHT_VISITOR_COLS));
    }],

  // ------------------------------------------------------------ retention and redact
  // Events nobody was identified for; a known contact's events are kept.
  ['DELETE FROM push_events WHERE profile_id IS NULL AND received_at < $1', async ([before], ctx) => {
    const r = await ctx.db.collection('push_events').deleteMany({ profile_id: null, received_at: { $lt: L.toDate(before) } });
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
