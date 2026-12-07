'use strict';
// Handlers for intent.js (shopping-intent webhooks, webhook_intent_log).
const L = require('../lib');

async function intentRefs(ctx, storeId, kind, refs) {
  if (!refs.length) return new Set();
  const docs = await ctx.db.collection('webhook_intent_log').find({ store_id: storeId, kind, ref: { $in: refs } }, { projection: { ref: 1 } }).toArray();
  return new Set(docs.map((d) => d.ref));
}

module.exports = [
  ['INSERT INTO webhook_intent_log (store_id, kind, ref, profile_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING ref', async ([store_id, kind, ref, profile_id], ctx) => {
    const row = await L.insertIgnore(ctx, 'webhook_intent_log', { store_id, kind, ref: String(ref), profile_id });
    return L.result(row ? [{ ref: row.ref }] : []);
  }],

  ['SELECT * FROM push_profiles WHERE id = $1', async ([id], ctx) => {
    const doc = await ctx.db.collection('push_profiles').findOne({ _id: L.toNum(id) });
    return L.result(doc ? [L.row(doc)] : []);
  }],

  [`SELECT c.cart_token, c.item_count, c.total_price, c.currency, c.items, c.store_domain, c.updated_at, s.profile_id FROM push_carts c JOIN subscriptions s ON s.store_id = c.store_id AND s.endpoint = c.endpoint WHERE c.store_id = $1 AND c.status = 'active' AND c.item_count > 0 AND s.profile_id IS NOT NULL AND c.updated_at BETWEEN $2 AND $3 AND NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = c.store_id AND l.kind = 'cart' AND l.ref = c.cart_token) ORDER BY c.updated_at LIMIT $4`,
    async ([storeId, since, until, limit], ctx) => {
      const carts = await ctx.db.collection('push_carts')
        .find({ store_id: storeId, status: 'active', item_count: { $gt: 0 }, updated_at: { $gte: L.toDate(since), $lte: L.toDate(until) } })
        .sort({ updated_at: 1 }).toArray();
      if (!carts.length) return L.result([]);
      const subs = await ctx.db.collection('subscriptions').find({ store_id: storeId, endpoint: { $in: [...new Set(carts.map((c) => c.endpoint))] }, profile_id: { $ne: null } }, { projection: { endpoint: 1, profile_id: 1 } }).toArray();
      const profileOf = new Map(subs.map((s) => [s.endpoint, s.profile_id]));
      const done = await intentRefs(ctx, storeId, 'cart', carts.map((c) => c.cart_token));
      const out = [];
      for (const c of carts) {
        if (!profileOf.has(c.endpoint) || done.has(c.cart_token)) continue;
        out.push({ cart_token: c.cart_token, item_count: c.item_count, total_price: L.fromDb(c.total_price), currency: c.currency, items: c.items, store_domain: c.store_domain, updated_at: c.updated_at, profile_id: profileOf.get(c.endpoint) });
        if (out.length >= L.toNum(limit)) break;
      }
      return L.result(out);
    }],

  [`SELECT a.checkout_id, a.token, a.cart_url, a.email, a.updated_at, p.id AS profile_id FROM abandoned_checkouts a JOIN push_profiles p ON p.store_id = a.store_id AND p.email = LOWER(a.email) AND p.merged_into IS NULL WHERE a.store_id = $1 AND a.email IS NOT NULL AND a.updated_at BETWEEN $2 AND $3 AND (p.last_order_at IS NULL OR p.last_order_at < a.updated_at) AND NOT EXISTS (SELECT 1 FROM push_carts pc WHERE pc.cart_token = a.token AND pc.status = 'purchased') AND NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = a.store_id AND l.kind = 'checkout' AND l.ref = a.checkout_id) ORDER BY a.updated_at LIMIT $4`,
    async ([storeId, since, until, limit], ctx) => {
      const checkouts = await ctx.db.collection('abandoned_checkouts')
        .find({ store_id: storeId, email: { $ne: null }, updated_at: { $gte: L.toDate(since), $lte: L.toDate(until) } })
        .sort({ updated_at: 1 }).toArray();
      if (!checkouts.length) return L.result([]);
      const emails = [...new Set(checkouts.map((a) => String(a.email).toLowerCase()))];
      const profiles = await ctx.db.collection('push_profiles').find({ store_id: storeId, email: { $in: emails }, merged_into: null }, { projection: { email: 1, last_order_at: 1 } }).toArray();
      const byEmail = new Map(profiles.map((p) => [p.email, p]));
      const tokens = checkouts.map((a) => a.token).filter((t) => t !== null && t !== undefined);
      const purchased = new Set((await ctx.db.collection('push_carts').find({ cart_token: { $in: tokens }, status: 'purchased' }, { projection: { cart_token: 1 } }).toArray()).map((c) => c.cart_token));
      const done = await intentRefs(ctx, storeId, 'checkout', checkouts.map((a) => a.checkout_id));
      const out = [];
      for (const a of checkouts) {
        const p = byEmail.get(String(a.email).toLowerCase());
        if (!p) continue;
        if (p.last_order_at && !(p.last_order_at < a.updated_at)) continue;
        if (purchased.has(a.token) || done.has(a.checkout_id)) continue;
        out.push({ checkout_id: a.checkout_id, token: a.token, cart_url: a.cart_url, email: a.email, updated_at: a.updated_at, profile_id: p._id });
        if (out.length >= L.toNum(limit)) break;
      }
      return L.result(out);
    }],

  [`SELECT s.profile_id, TO_CHAR(MAX(v.viewed_at), 'YYYY-MM-DD') AS day, MAX(v.viewed_at) AS last_viewed, JSON_AGG(v.product ORDER BY v.viewed_at DESC) AS products FROM push_product_views v JOIN subscriptions s ON s.store_id = v.store_id AND s.endpoint = v.endpoint WHERE v.store_id = $1 AND s.profile_id IS NOT NULL AND v.viewed_at BETWEEN $2 AND $3 GROUP BY s.profile_id HAVING NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = $1 AND l.kind = 'browse' AND l.ref = s.profile_id || ':' || TO_CHAR(MAX(v.viewed_at), 'YYYY-MM-DD')) LIMIT $4`,
    async ([storeId, since, until, limit], ctx) => {
      const views = await ctx.db.collection('push_product_views')
        .find({ store_id: storeId, viewed_at: { $gte: L.toDate(since), $lte: L.toDate(until) } }, { projection: { endpoint: 1, product: 1, viewed_at: 1 } })
        .sort({ viewed_at: -1 }).toArray();
      if (!views.length) return L.result([]);
      const subs = await ctx.db.collection('subscriptions').find({ store_id: storeId, endpoint: { $in: [...new Set(views.map((v) => v.endpoint))] }, profile_id: { $ne: null } }, { projection: { endpoint: 1, profile_id: 1 } }).toArray();
      const profileOf = new Map(subs.map((s) => [s.endpoint, s.profile_id]));
      const groups = new Map();
      for (const v of views) {
        const pid = profileOf.get(v.endpoint);
        if (pid === undefined) continue;
        let g = groups.get(pid);
        if (!g) { g = { profile_id: pid, last_viewed: v.viewed_at, products: [] }; groups.set(pid, g); }
        g.products.push(v.product === undefined ? null : v.product); // views arrive newest first
      }
      const rows = [...groups.values()].map((g) => ({ ...g, day: L.dayIn('UTC', g.last_viewed) }));
      const done = await intentRefs(ctx, storeId, 'browse', rows.map((r) => `${r.profile_id}:${r.day}`));
      return L.result(rows.filter((r) => !done.has(`${r.profile_id}:${r.day}`)).slice(0, L.toNum(limit)).map((r) => ({ profile_id: r.profile_id, day: r.day, last_viewed: r.last_viewed, products: r.products })));
    }],

  [`SELECT store_id, ARRAY_AGG(DISTINCT e) AS events FROM webhook_destinations, UNNEST(events) e WHERE status = 'active' AND e = ANY($1) GROUP BY store_id`, async ([kinds], ctx) => {
    const list = Array.isArray(kinds) ? kinds.map(String) : [String(kinds)];
    const r = await ctx.db.collection('webhook_destinations').aggregate([
      { $match: { status: 'active', events: { $in: list } } },
      { $unwind: '$events' },
      { $match: { events: { $in: list } } },
      { $group: { _id: '$store_id', events: { $addToSet: '$events' } } },
      { $sort: { _id: 1 } },
    ]).toArray();
    return L.result(r.map((g) => ({ store_id: g._id, events: g.events.sort() })));
  }],

  ["SELECT 1 FROM webhook_destinations WHERE store_id = $1 AND status = 'active' AND 'push.subscribed' = ANY(events) LIMIT 1", async ([storeId], ctx) => {
    const doc = await ctx.db.collection('webhook_destinations').findOne({ store_id: storeId, status: 'active', events: 'push.subscribed' }, { projection: { _id: 1 } });
    return L.result(doc ? [{ '?column?': 1 }] : []);
  }],

  ['SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 LIMIT 1', async ([storeId, endpoint], ctx) => {
    const doc = await ctx.db.collection('subscriptions').findOne({ store_id: storeId, endpoint: String(endpoint) }, { projection: { profile_id: 1 } });
    return L.result(doc ? [{ profile_id: doc.profile_id === undefined ? null : doc.profile_id }] : []);
  }],
];
