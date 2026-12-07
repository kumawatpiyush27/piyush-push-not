'use strict';
// Handlers for the SQL in analytics.js (dashboard analytics, cart list, event feed).
const L = require('../lib');

const SINCE = `((NOW() AT TIME ZONE $2)::date - ($3::int - 1))::timestamp AT TIME ZONE $2`;
const CART_SENT_JOIN = `LEFT JOIN (SELECT ref_id, COUNT(*)::int AS sent FROM push_automation_log WHERE store_id = $1 AND automation = 'abandoned_cart' AND status = 'sent' GROUP BY ref_id) r ON r.ref_id = c.id::text`;

const num = (v) => (v === null || v === undefined ? 0 : Number(L.fromDb(v)) || 0);

// Per-day aggregation over `coll` for docs matching `filter`, grouped by the
// day of `dateField` in `tz`; `sumExpr` (optional) adds a sum per day.
async function perDay(db, coll, filter, dateField, tz, sumExpr) {
  const group = { _id: { $dateToString: { format: '%Y-%m-%d', date: '$' + dateField, timezone: tz } }, n: { $sum: 1 } };
  if (sumExpr) group.s = { $sum: sumExpr };
  const rows = await db.collection(coll).aggregate([{ $match: filter }, { $group: group }]).toArray();
  const out = {};
  for (const r of rows) out[r._id] = { n: num(r.n), s: num(r.s) };
  return out;
}

// Count of 'sent' abandoned-cart reminders per cart id (as text), for a store.
async function sentPerCart(db, storeId) {
  const rows = await db.collection('push_automation_log').aggregate([
    { $match: { store_id: storeId, automation: 'abandoned_cart', status: 'sent' } },
    { $group: { _id: '$ref_id', sent: { $sum: 1 } } },
  ]).toArray();
  const m = new Map();
  for (const r of rows) if (r._id !== null && r._id !== undefined) m.set(String(r._id), num(r.sent));
  return m;
}

async function subsByEndpoint(db, endpoints) {
  const list = [...new Set(endpoints.filter(Boolean))];
  if (!list.length) return new Map();
  const docs = await db.collection('subscriptions').find({ endpoint: { $in: list } }, { projection: { endpoint: 1, id: 1, status: 1 } }).toArray();
  const m = new Map();
  for (const d of docs) if (!m.has(d.endpoint)) m.set(d.endpoint, d);
  return m;
}

const EVENT_LITERALS = ['subscribed', 'visit', 'product_view', 'cart', 'order', 'push_sent', 'push_clicked', 'campaign_sent', 'campaign_clicked'];

async function eventsOf(db, type, storeId, before, limit) {
  const sortLimit = (field) => ({ sort: { [field]: -1 }, limit });
  const ev = (at, subscriber, endpoint, title, detail) => ({ type, at: at === undefined ? null : at, subscriber: subscriber === undefined ? null : subscriber, endpoint: endpoint === undefined ? null : endpoint, title: title === undefined ? null : title, detail: detail === undefined ? null : detail });
  if (type === 'subscribed') {
    const docs = await db.collection('subscriptions').find({ store_id: storeId, created_at: { $lt: before } }, sortLimit('created_at')).toArray();
    return docs.map((s) => ev(s.created_at, s.id, s.endpoint, null, null));
  }
  if (type === 'visit') {
    const docs = await db.collection('subscriptions').find({ store_id: storeId, last_seen_at: { $lt: before } }, sortLimit('last_seen_at')).toArray();
    return docs.map((s) => ev(s.last_seen_at, s.id, s.endpoint, null, null));
  }
  if (type === 'product_view') {
    const docs = await db.collection('push_product_views').find({ store_id: storeId, viewed_at: { $lt: before } }, sortLimit('viewed_at')).toArray();
    const subs = await subsByEndpoint(db, docs.map((v) => v.endpoint));
    return docs.map((v) => { const p = v.product || {}; const s = subs.get(v.endpoint); return ev(v.viewed_at, s ? s.id : null, v.endpoint, p.title === undefined ? null : p.title, { views: num(v.view_count), image: p.image === undefined ? null : p.image }); });
  }
  if (type === 'cart') {
    const docs = await db.collection('push_carts').find({ store_id: storeId, updated_at: { $lt: before } }, sortLimit('updated_at')).toArray();
    const subs = await subsByEndpoint(db, docs.map((c) => c.endpoint));
    return docs.map((c) => { const s = subs.get(c.endpoint); const first = Array.isArray(c.items) && c.items[0] ? c.items[0] : {}; return ev(c.updated_at, s ? s.id : null, c.endpoint, first.product_title === undefined ? null : first.product_title, { items: num(c.item_count), total: num(c.total_price), currency: c.currency === undefined ? null : c.currency, status: c.status === undefined ? null : c.status }); });
  }
  if (type === 'order') {
    const docs = await db.collection('push_orders').find({ store_id: storeId, created_at: { $lt: before } }, sortLimit('created_at')).toArray();
    const subs = await subsByEndpoint(db, docs.map((o) => o.endpoint));
    return docs.map((o) => { const s = o.endpoint ? subs.get(o.endpoint) : null; return ev(o.created_at, s ? s.id : null, o.endpoint, null, { total: num(o.total_price), currency: o.currency === undefined ? null : o.currency, attributed: o.attributed_automation === undefined ? null : o.attributed_automation, items: Array.isArray(o.items) ? o.items.length : 0 }); });
  }
  if (type === 'push_sent') {
    const docs = await db.collection('push_automation_log').find({ store_id: storeId, sent_at: { $lt: before } }, sortLimit('sent_at')).toArray();
    const subs = await subsByEndpoint(db, docs.map((l) => l.endpoint));
    return docs.map((l) => { const s = l.endpoint ? subs.get(l.endpoint) : null; return ev(l.sent_at, s ? s.id : null, l.endpoint, l.automation, { status: l.status, step: l.step === undefined ? null : l.step }); });
  }
  if (type === 'push_clicked') {
    const docs = await db.collection('push_automation_log').find({ store_id: storeId, clicked_at: { $ne: null, $lt: before } }, sortLimit('clicked_at')).toArray();
    const subs = await subsByEndpoint(db, docs.map((l) => l.endpoint));
    return docs.map((l) => { const s = l.endpoint ? subs.get(l.endpoint) : null; return ev(l.clicked_at, s ? s.id : null, l.endpoint, l.automation, null); });
  }
  if (type === 'campaign_sent') {
    const docs = await db.collection('campaigns').find({ store_id: storeId, created_at: { $lt: before } }, sortLimit('created_at')).toArray();
    return docs.map((c) => ev(c.created_at, null, null, c.title, { sent: c.sent_count === undefined ? null : c.sent_count, status: c.status === undefined ? null : c.status }));
  }
  if (type === 'campaign_clicked') {
    const docs = await db.collection('push_campaign_clicks').find({ store_id: storeId, clicked_at: { $lt: before } }, sortLimit('clicked_at')).toArray();
    const ids = [...new Set(docs.map((k) => k.campaign_id).filter((v) => v !== null && v !== undefined))];
    const camps = ids.length ? await db.collection('campaigns').find({ _id: { $in: ids } }, { projection: { title: 1 } }).toArray() : [];
    const titles = new Map(camps.map((c) => [c._id, c.title]));
    return docs.map((k) => ev(k.clicked_at, null, null, titles.has(k.campaign_id) ? titles.get(k.campaign_id) : null, null));
  }
  return [];
}

module.exports = [
  // resolveTz
  ['SELECT 1 FROM pg_timezone_names WHERE name = $1', async ([tz]) => L.result(typeof tz === 'string' && L.validTz(tz) ? [{ '?column?': 1 }] : [])],

  // Daily series (current + previous period), one row per day in tz.
  [/^WITH d AS \( SELECT g::date AS day FROM generate_series\(\(NOW\(\) AT TIME ZONE \$2\)::date - \(\$3::int - 1\), \(NOW\(\) AT TIME ZONE \$2\)::date, INTERVAL '1 day'\) g \), since AS .* ORDER BY d\.day$/,
    async ([storeId, tz, span], ctx) => {
      const db = ctx.db;
      const days = Number(span);
      const now = ctx.now;
      const since = L.sinceDays(tz, days, now);
      const [subs, cs, asent, cc, aclk, o] = await Promise.all([
        perDay(db, 'subscriptions', { store_id: storeId, created_at: { $gte: since } }, 'created_at', tz),
        perDay(db, 'campaigns', { store_id: storeId, status: 'sent', created_at: { $gte: since } }, 'created_at', tz, { $ifNull: ['$sent_count', 0] }),
        perDay(db, 'push_automation_log', { store_id: storeId, status: 'sent', automation: { $ne: 'test' }, sent_at: { $gte: since } }, 'sent_at', tz),
        perDay(db, 'push_campaign_clicks', { store_id: storeId, clicked_at: { $gte: since } }, 'clicked_at', tz),
        perDay(db, 'push_automation_log', { store_id: storeId, automation: { $ne: 'test' }, clicked_at: { $gte: since } }, 'clicked_at', tz),
        perDay(db, 'push_orders', { store_id: storeId, attributed_automation: { $ne: null }, created_at: { $gte: since } }, 'created_at', tz, { $ifNull: ['$total_price', 0] }),
      ]);
      const today = L.dayIn(tz, now);
      const rows = [];
      for (let i = days - 1; i >= 0; i--) {
        const day = L.shiftDay(today, -i);
        const g = (m) => m[day] || { n: 0, s: 0 };
        rows.push({
          day,
          subscribers: g(subs).n,
          sent: Math.trunc(g(cs).s) + g(asent).n,
          clicks: g(cc).n + g(aclk).n,
          orders: g(o).n,
          revenue: g(o).s,
        });
      }
      return L.result(rows);
    }],

  // subscribers: active / all time
  [`SELECT COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired')::int AS active, COUNT(*)::int AS all_time FROM subscriptions WHERE store_id = $1`, async ([storeId], ctx) => {
    const coll = ctx.db.collection('subscriptions');
    const [active, all] = await Promise.all([coll.countDocuments({ store_id: storeId, ...L.NOT_EXPIRED }), coll.countDocuments({ store_id: storeId })]);
    return L.result([{ active, all_time: all }]);
  }],

  // per-automation sent / clicks in the period
  [`SELECT automation, COUNT(*) FILTER (WHERE status = 'sent')::int AS sent, COUNT(clicked_at)::int AS clicks FROM push_automation_log WHERE store_id = $1 AND automation <> 'test' AND sent_at >= ${SINCE} GROUP BY automation`,
    async ([storeId, tz, days], ctx) => {
      const rows = await ctx.db.collection('push_automation_log').aggregate([
        { $match: { store_id: storeId, automation: { $ne: 'test' }, sent_at: { $gte: L.sinceDays(tz, days, ctx.now) } } },
        { $group: { _id: '$automation', sent: { $sum: { $cond: [{ $eq: ['$status', 'sent'] }, 1, 0] } }, clicks: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$clicked_at', null] }, null] }, 1, 0] } } } },
      ]).toArray();
      return L.result(rows.map((r) => ({ automation: r._id, sent: num(r.sent), clicks: num(r.clicks) })));
    }],

  // per-automation orders / revenue in the period
  [`SELECT attributed_automation AS automation, COUNT(*)::int AS orders, COALESCE(SUM(total_price), 0)::float AS revenue FROM push_orders WHERE store_id = $1 AND attributed_automation IS NOT NULL AND created_at >= ${SINCE} GROUP BY attributed_automation`,
    async ([storeId, tz, days], ctx) => {
      const rows = await ctx.db.collection('push_orders').aggregate([
        { $match: { store_id: storeId, attributed_automation: { $ne: null }, created_at: { $gte: L.sinceDays(tz, days, ctx.now) } } },
        { $group: { _id: '$attributed_automation', orders: { $sum: 1 }, revenue: { $sum: { $ifNull: ['$total_price', 0] } } } },
      ]).toArray();
      return L.result(rows.map((r) => ({ automation: r._id, orders: num(r.orders), revenue: num(r.revenue) })));
    }],

  // campaigns in the period (latest 10)
  [`SELECT id, title, created_at, COALESCE(sent_count, 0)::int AS sent, COALESCE(clicks, 0)::int AS clicks, COALESCE(revenue, 0)::float AS revenue, status, type FROM campaigns WHERE store_id = $1 AND (created_at AT TIME ZONE 'UTC') >= ${SINCE} ORDER BY created_at DESC LIMIT 10`,
    async ([storeId, tz, days], ctx) => {
      const docs = await ctx.db.collection('campaigns').find({ store_id: storeId, created_at: { $gte: L.sinceDays(tz, days, ctx.now) } }).sort({ created_at: -1 }).limit(10).toArray();
      return L.result(docs.map((c) => ({ id: L.fromDb(c.id), title: c.title === undefined ? null : c.title, created_at: c.created_at === undefined ? null : c.created_at, sent: num(c.sent_count), clicks: num(c.clicks), revenue: num(c.revenue), status: c.status === undefined ? null : c.status, type: c.type === undefined ? null : c.type })));
    }],

  // cart recovery funnel
  [`SELECT COUNT(*)::int AS tracked, COUNT(*) FILTER (WHERE COALESCE(r.sent, 0) > 0)::int AS reminded, COUNT(*) FILTER (WHERE c.clicked_at IS NOT NULL)::int AS clicked, COUNT(*) FILTER (WHERE c.status = 'purchased')::int AS purchased, COUNT(*) FILTER (WHERE c.status = 'purchased' AND COALESCE(r.sent, 0) > 0)::int AS recovered, COUNT(*) FILTER (WHERE c.status = 'active' AND c.item_count > 0)::int AS open_now, COALESCE(SUM(c.total_price) FILTER (WHERE c.status = 'active' AND c.item_count > 0), 0)::float AS open_value FROM push_carts c ${CART_SENT_JOIN} WHERE c.store_id = $1 AND c.created_at >= ${SINCE}`,
    async ([storeId, tz, days], ctx) => {
      const [carts, sent] = await Promise.all([
        ctx.db.collection('push_carts').find({ store_id: storeId, created_at: { $gte: L.sinceDays(tz, days, ctx.now) } }, { projection: { id: 1, status: 1, clicked_at: 1, item_count: 1, total_price: 1 } }).toArray(),
        sentPerCart(ctx.db, storeId),
      ]);
      const f = { tracked: 0, reminded: 0, clicked: 0, purchased: 0, recovered: 0, open_now: 0, open_value: 0 };
      for (const c of carts) {
        const s = sent.get(String(L.fromDb(c.id))) || 0;
        const open = c.status === 'active' && num(c.item_count) > 0;
        f.tracked++;
        if (s > 0) f.reminded++;
        if (c.clicked_at !== null && c.clicked_at !== undefined) f.clicked++;
        if (c.status === 'purchased') { f.purchased++; if (s > 0) f.recovered++; }
        if (open) { f.open_now++; f.open_value += num(c.total_price); }
      }
      return L.result([f]);
    }],

  // recovered revenue (orders attributed to abandoned cart)
  [`SELECT COALESCE(SUM(total_price), 0)::float AS revenue, COUNT(*)::int AS orders FROM push_orders WHERE store_id = $1 AND attributed_automation = 'abandoned_cart' AND created_at >= ${SINCE}`,
    async ([storeId, tz, days], ctx) => {
      const rows = await ctx.db.collection('push_orders').aggregate([
        { $match: { store_id: storeId, attributed_automation: 'abandoned_cart', created_at: { $gte: L.sinceDays(tz, days, ctx.now) } } },
        { $group: { _id: null, revenue: { $sum: { $ifNull: ['$total_price', 0] } }, orders: { $sum: 1 } } },
      ]).toArray();
      return L.result([{ revenue: rows[0] ? num(rows[0].revenue) : 0, orders: rows[0] ? num(rows[0].orders) : 0 }]);
    }],

  // campaign revenue in the period
  [`SELECT COALESCE(SUM(revenue), 0)::float AS revenue FROM campaigns WHERE store_id = $1 AND (created_at AT TIME ZONE 'UTC') >= ${SINCE}`,
    async ([storeId, tz, days], ctx) => {
      const rows = await ctx.db.collection('campaigns').aggregate([
        { $match: { store_id: storeId, created_at: { $gte: L.sinceDays(tz, days, ctx.now) } } },
        { $group: { _id: null, revenue: { $sum: { $ifNull: ['$revenue', 0] } } } },
      ]).toArray();
      return L.result([{ revenue: rows[0] ? num(rows[0].revenue) : 0 }]);
    }],

  // getCarts list
  [new RegExp('^SELECT c\\.id, c\\.created_at, c\\.updated_at, c\\.item_count, c\\.total_price::float AS total, c\\.currency, c\\.items, c\\.steps_sent, COALESCE\\(r\\.sent, 0\\) AS reminders_sent, c\\.last_sent_at, c\\.clicked_at, c\\.status, c\\.endpoint, s\\.id AS subscriber, s\\.status AS sub_status FROM push_carts c LEFT JOIN subscriptions s ON s\\.endpoint = c\\.endpoint '
    + L.esc(CART_SENT_JOIN) + ' WHERE c\\.store_id = \\$1( AND c\\.status = \'active\' AND c\\.item_count > 0| AND c\\.status = \'purchased\' AND COALESCE\\(r\\.sent, 0\\) > 0| AND COALESCE\\(r\\.sent, 0\\) > 0)?( AND c\\.updated_at < \\$3)? ORDER BY c\\.updated_at DESC LIMIT \\$2$'),
    async ([storeId, limit, before], ctx, m) => {
      const where = m[1] || '', cursor = m[2] || '';
      const sent = await sentPerCart(ctx.db, storeId);
      const filter = { store_id: storeId };
      if (where.includes("c.status = 'active'")) { filter.status = 'active'; filter.item_count = { $gt: 0 }; }
      if (where.includes("c.status = 'purchased'")) filter.status = 'purchased';
      if (where.includes('COALESCE(r.sent, 0) > 0')) {
        const ids = [...sent.entries()].filter(([, n]) => n > 0).map(([id]) => Number(id)).filter(Number.isFinite);
        filter.id = { $in: ids };
      }
      if (cursor) filter.updated_at = { $lt: L.toDate(before) };
      const docs = await ctx.db.collection('push_carts').find(filter).sort({ updated_at: -1 }).limit(Number(limit)).toArray();
      const subs = await subsByEndpoint(ctx.db, docs.map((c) => c.endpoint));
      const rows = docs.map((c) => {
        const s = subs.get(c.endpoint);
        const id = L.fromDb(c.id);
        return {
          id, created_at: c.created_at, updated_at: c.updated_at, item_count: c.item_count === undefined ? null : c.item_count, total: num(c.total_price),
          currency: c.currency === undefined ? null : c.currency, items: c.items === undefined ? null : c.items, steps_sent: c.steps_sent === undefined ? null : c.steps_sent,
          reminders_sent: sent.get(String(id)) || 0, last_sent_at: c.last_sent_at === undefined ? null : c.last_sent_at, clicked_at: c.clicked_at === undefined ? null : c.clicked_at,
          status: c.status === undefined ? null : c.status, endpoint: c.endpoint === undefined ? null : c.endpoint,
          subscriber: s ? L.fromDb(s.id) : null, sub_status: s ? (s.status === undefined ? null : s.status) : null,
        };
      });
      return L.result(rows);
    }],

  ['SELECT automation_settings, abandoned_config FROM stores WHERE store_id = $1', async ([storeId], ctx) => {
    const doc = await ctx.db.collection('stores').findOne({ store_id: storeId }, { projection: { automation_settings: 1, abandoned_config: 1 } });
    return L.result(doc ? [L.row(doc, ['automation_settings', 'abandoned_config'])] : []);
  }],

  // getEvents: UNION ALL of per-type sub-selects
  // (`__EVENTS__` is the placeholder scripts/mongo-coverage.js uses for the sub-selects.)
  [/^SELECT \* FROM \((\(SELECT '(subscribed|visit|product_view|cart|order|push_sent|push_clicked|campaign_sent|campaign_clicked)'.*|__EVENTS__)\) AS e\(type, at, subscriber, endpoint, title, detail\) WHERE at IS NOT NULL ORDER BY at DESC LIMIT \$3$/,
    async ([storeId, before, limit], ctx) => {
      const types = EVENT_LITERALS.filter((t) => new RegExp(`\\(SELECT '${t}'(?: AS type)?,`).test(ctx.sql));
      const beforeDate = L.toDate(before);
      const n = Number(limit);
      const lists = await Promise.all(types.map((t) => eventsOf(ctx.db, t, storeId, beforeDate, n)));
      const all = [].concat(...lists).filter((e) => e.at instanceof Date);
      all.sort((a, b) => b.at - a.at);
      return L.result(all.slice(0, n));
    }],
];
