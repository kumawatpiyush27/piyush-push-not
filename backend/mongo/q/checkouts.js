'use strict';
// Handlers for checkouts.js (checkout_connectors, external_checkouts, checkout_webhook_log),
// the third-party checkout part of intent.js and the checkout deletes in profiles.redact.
const L = require('../lib');

const num = (v) => (v === null || v === undefined ? null : L.toNum(v));
const str = (v) => (v === null || v === undefined ? null : String(v));
const C = (ctx) => ctx.db.collection('checkout_connectors');
const X = (ctx) => ctx.db.collection('external_checkouts');
const LOG = (ctx) => ctx.db.collection('checkout_webhook_log');
const LOG_COLS = ['id', 'received_at', 'event', 'checkout_id', 'phone', 'email', 'total', 'result', 'payload'];
const EXT_COLS = ['provider', 'checkout_id', 'profile_id', 'total', 'currency', 'items', 'coupon', 'recovery_url', 'abandoned_at', 'first_seen_at'];

module.exports = [
  // ------------------------------------------------------------ connectors
  ['INSERT INTO checkout_connectors (store_id, provider, secret) VALUES ($1, $2, $3) ON CONFLICT (store_id, provider) DO NOTHING', async ([storeId, provider, secret], ctx) => {
    const row = await L.insertIgnore(ctx, 'checkout_connectors', { store_id: storeId, provider: str(provider), secret: str(secret) }, { store_id: storeId, provider: str(provider) });
    return L.affected(row ? 1 : 0);
  }],
  ['SELECT * FROM checkout_connectors WHERE store_id = $1 ORDER BY created_at', async ([storeId], ctx) => {
    return L.result(L.rows(await C(ctx).find({ store_id: storeId }).sort({ created_at: 1 }).toArray()));
  }],
  ['SELECT * FROM checkout_connectors WHERE store_id = $1 AND provider = $2', async ([storeId, provider], ctx) => {
    const doc = await C(ctx).findOne({ store_id: storeId, provider: str(provider) });
    return L.result(doc ? [L.row(doc)] : []);
  }],
  ['SELECT * FROM checkout_connectors WHERE secret = $1 AND provider = $2', async ([secret, provider], ctx) => {
    const doc = await C(ctx).findOne({ secret: str(secret), provider: str(provider) });
    return L.result(doc ? [L.row(doc)] : []);
  }],
  ['UPDATE checkout_connectors SET mapping = $3::jsonb WHERE store_id = $1 AND provider = $2', async ([storeId, provider, mapping], ctx) => {
    const r = await C(ctx).updateOne({ store_id: storeId, provider: str(provider) }, { $set: { mapping: L.toJson(mapping) || {} } });
    return L.affected(r.matchedCount);
  }],
  [/^UPDATE checkout_connectors SET (status|secret|audience) = \$3 WHERE store_id = \$1 AND provider = \$2$/, async ([storeId, provider, value], ctx, m) => {
    const r = await C(ctx).updateOne({ store_id: storeId, provider: str(provider) }, { $set: { [m[1]]: str(value) } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE checkout_connectors SET audience = $3, audience_ack_at = $4 WHERE store_id = $1 AND provider = $2', async ([storeId, provider, audience, ack], ctx) => {
    const r = await C(ctx).updateOne({ store_id: storeId, provider: str(provider) }, { $set: { audience: str(audience), audience_ack_at: ack ? L.toDate(ack) : null } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE external_checkouts SET order_total = COALESCE(order_total, $4) WHERE store_id = $1 AND provider = $2 AND checkout_id = $3', async ([storeId, provider, id, total], ctx) => {
    const coll = ctx.db.collection('external_checkouts');
    const r = await coll.updateOne({ store_id: storeId, provider: str(provider), checkout_id: str(id), order_total: null }, { $set: { order_total: L.toNum(total) } });
    if (r.matchedCount) return L.affected(1);
    return L.affected(await coll.countDocuments({ store_id: storeId, provider: str(provider), checkout_id: str(id) }));
  }],
  ['DELETE FROM checkout_connectors WHERE store_id = $1 AND provider = $2', async ([storeId, provider], ctx) => {
    const r = await C(ctx).deleteOne({ store_id: storeId, provider: str(provider) });
    return L.affected(r.deletedCount);
  }],
  ['UPDATE checkout_connectors SET last_event_at = NOW(), events_count = events_count + 1, last_error = $3, last_error_at = CASE WHEN $3::text IS NULL THEN last_error_at ELSE NOW() END WHERE store_id = $1 AND provider = $2',
    async ([storeId, provider, error], ctx) => {
      const now = new Date();
      const set = { last_event_at: now, last_error: str(error) };
      if (error) set.last_error_at = now;
      const r = await C(ctx).updateOne({ store_id: storeId, provider: str(provider) }, { $set: set, $inc: { events_count: 1 } });
      return L.affected(r.matchedCount);
    }],

  // ------------------------------------------------------------ log
  ['INSERT INTO checkout_webhook_log (store_id, provider, event, checkout_id, phone, email, total, result, payload) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
    async ([storeId, provider, event, checkoutId, phone, email, total, result, payload], ctx) => {
      await L.insert(ctx, 'checkout_webhook_log', { store_id: storeId, provider: str(provider), event: str(event), checkout_id: str(checkoutId), phone: str(phone), email: str(email), total, result: str(result), payload });
      return L.affected(1);
    }],
  ['SELECT id, received_at, event, checkout_id, phone, email, total, result, payload FROM checkout_webhook_log WHERE store_id = $1 AND provider = $2 ORDER BY received_at DESC LIMIT $3',
    async ([storeId, provider, limit], ctx) => {
      const docs = await LOG(ctx).find({ store_id: storeId, provider: str(provider) }).sort({ received_at: -1 }).limit(num(limit) || 20).toArray();
      return L.result(L.rows(docs, LOG_COLS));
    }],
  ['DELETE FROM checkout_webhook_log WHERE received_at < $1', async ([before], ctx) => {
    const r = await LOG(ctx).deleteMany({ received_at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],

  // ------------------------------------------------------------ checkouts
  ['SELECT id, status, profile_id FROM external_checkouts WHERE store_id = $1 AND provider = $2 AND checkout_id = $3', async ([storeId, provider, id], ctx) => {
    const doc = await X(ctx).findOne({ store_id: storeId, provider: str(provider), checkout_id: str(id) }, { projection: { id: 1, status: 1, profile_id: 1 } });
    return L.result(doc ? [L.row(doc, ['id', 'status', 'profile_id'])] : []);
  }],
  [`INSERT INTO external_checkouts (store_id, provider, checkout_id, status, profile_id, phone, email, name, total, currency, items, coupon, recovery_url, cart_token, abandoned_at, completed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    async ([storeId, provider, checkoutId, status, pid, phone, email, name, total, currency, items, coupon, url, cartToken, abandonedAt, completedAt], ctx) => {
      await L.insert(ctx, 'external_checkouts', { store_id: storeId, provider: str(provider), checkout_id: str(checkoutId), status: str(status), profile_id: num(pid),
        phone: str(phone), email: str(email), name: str(name), total, currency: str(currency), items: L.toJson(items) || [], coupon: str(coupon), recovery_url: str(url), cart_token: str(cartToken),
        abandoned_at: abandonedAt, completed_at: completedAt });
      return L.affected(1);
    }],
  [`UPDATE external_checkouts SET status = $4, profile_id = $5, phone = COALESCE($6, phone), email = COALESCE($7, email), name = COALESCE($8, name),
                total = COALESCE($9, total), currency = COALESCE($10, currency), items = CASE WHEN $11::jsonb = '[]'::jsonb THEN items ELSE $11::jsonb END, coupon = COALESCE($12, coupon),
                recovery_url = COALESCE($13, recovery_url), cart_token = COALESCE($14, cart_token), abandoned_at = COALESCE(abandoned_at, $15), completed_at = COALESCE(completed_at, $16), updated_at = NOW()
                WHERE store_id = $1 AND provider = $2 AND checkout_id = $3`,
    async ([storeId, provider, checkoutId, status, pid, phone, email, name, total, currency, items, coupon, url, cartToken, abandonedAt, completedAt], ctx) => {
      const keep = (field, v) => (v === null || v === undefined ? '$' + field : L.lit(v));
      const list = L.toJson(items) || [];
      const r = await X(ctx).updateOne({ store_id: storeId, provider: str(provider), checkout_id: str(checkoutId) }, [{ $set: {
        status: L.lit(str(status)), profile_id: L.lit(num(pid)), phone: keep('phone', str(phone)), email: keep('email', str(email)), name: keep('name', str(name)),
        total: keep('total', num(total)), currency: keep('currency', str(currency)), items: list.length ? L.lit(list) : '$items', coupon: keep('coupon', str(coupon)),
        recovery_url: keep('recovery_url', str(url)), cart_token: keep('cart_token', str(cartToken)),
        abandoned_at: { $ifNull: ['$abandoned_at', L.lit(abandonedAt ? L.toDate(abandonedAt) : null)] },
        completed_at: { $ifNull: ['$completed_at', L.lit(completedAt ? L.toDate(completedAt) : null)] },
        updated_at: L.lit(new Date()),
      } }]);
      return L.affected(r.matchedCount);
    }],
  [`UPDATE external_checkouts SET status = CASE WHEN status = 'abandoned' OR (status = 'completed' AND abandoned_at IS NOT NULL) THEN 'recovered' ELSE 'completed' END,
                completed_at = COALESCE(completed_at, NOW()), updated_at = NOW(), order_id = COALESCE(order_id, $6), order_total = COALESCE(order_total, $7)
          WHERE store_id = $1 AND (status IN ('started', 'abandoned') OR (status = 'completed' AND checkout_id LIKE 'sf:%' AND order_id IS NULL)) AND first_seen_at >= $5
            AND ((phone IS NOT NULL AND phone = $2) OR (email IS NOT NULL AND email = $3) OR (cart_token IS NOT NULL AND cart_token = $4))`,
    async ([storeId, phone, email, cartToken, since, orderId, total], ctx) => {
      const or = [];
      if (phone) or.push({ phone: str(phone) });
      if (email) or.push({ email: str(email) });
      if (cartToken) or.push({ cart_token: str(cartToken) });
      if (!or.length) return L.affected(0);
      const now = new Date();
      const r = await X(ctx).updateMany({ store_id: storeId, first_seen_at: { $gte: L.toDate(since) },
        $and: [{ $or: or }, { $or: [{ status: { $in: ['started', 'abandoned'] } }, { status: 'completed', checkout_id: /^sf:/, order_id: null }] }] }, [{ $set: {
        status: { $cond: [{ $or: [{ $eq: ['$status', 'abandoned'] }, { $and: [{ $eq: ['$status', 'completed'] }, { $ne: [{ $ifNull: ['$abandoned_at', null] }, null] }] }] }, 'recovered', 'completed'] },
        completed_at: { $ifNull: ['$completed_at', L.lit(now)] }, updated_at: L.lit(now),
        order_id: { $ifNull: ['$order_id', L.lit(str(orderId))] }, order_total: { $ifNull: ['$order_total', L.lit(total === null || total === undefined ? null : Number(total))] },
      } }]);
      return L.affected(r.matchedCount);
    }],
  // checkouts.list: browser checkouts of the last days (connector checks).
  [`SELECT provider, status, updated_at, abandoned_at FROM external_checkouts WHERE store_id = $1 AND checkout_id LIKE 'sf:%' AND updated_at >= $2 ORDER BY updated_at DESC LIMIT 5000`,
    async ([storeId, since], ctx) => {
      const docs = await X(ctx).find({ store_id: storeId, checkout_id: /^sf:/, updated_at: { $gte: L.toDate(since) } }, { projection: { provider: 1, status: 1, updated_at: 1, abandoned_at: 1 } })
        .sort({ updated_at: -1 }).limit(5000).toArray();
      return L.result(docs.map((d) => ({ provider: d.provider, status: d.status, updated_at: d.updated_at, abandoned_at: d.abandoned_at || null })));
    }],
  // checkouts.report
  ['SELECT provider, checkout_id, status, order_total, currency FROM external_checkouts WHERE store_id = $1 AND abandoned_at >= $2 ORDER BY abandoned_at DESC LIMIT 20000', async ([storeId, since], ctx) => {
    const docs = await X(ctx).find({ store_id: storeId, abandoned_at: { $gte: L.toDate(since) } }, { projection: { provider: 1, checkout_id: 1, status: 1, order_total: 1, currency: 1 } })
      .sort({ abandoned_at: -1 }).limit(20000).toArray();
    return L.result(docs.map((d) => ({ provider: d.provider, checkout_id: d.checkout_id, status: d.status, order_total: d.order_total === undefined ? null : d.order_total, currency: d.currency || null })));
  }],
  ["SELECT ref FROM webhook_intent_log WHERE store_id = $1 AND kind = 'checkout' AND created_at >= $2", async ([storeId, since], ctx) => {
    const docs = await ctx.db.collection('webhook_intent_log').find({ store_id: storeId, kind: 'checkout', created_at: { $gte: L.toDate(since) } }, { projection: { ref: 1 } }).toArray();
    return L.result(docs.map((d) => ({ ref: d.ref })));
  }],
  // checkouts.abandonIdle: browser checkouts (id "sf:…") quiet since `until`.
  [`UPDATE external_checkouts SET status = 'abandoned', abandoned_at = updated_at
              WHERE store_id = $1 AND status = 'started' AND checkout_id LIKE 'sf:%' AND updated_at < $2`, async ([storeId, until], ctx) => {
    const r = await X(ctx).updateMany({ store_id: storeId, status: 'started', checkout_id: /^sf:/, updated_at: { $lt: L.toDate(until) } },
      [{ $set: { status: 'abandoned', abandoned_at: '$updated_at' } }]);
    return L.affected(r.matchedCount);
  }],
  ['DELETE FROM external_checkouts WHERE updated_at < $1', async ([before], ctx) => {
    const r = await X(ctx).deleteMany({ updated_at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],

  // checkouts.visitorOf: the storefront visitor that reported this cart token.
  [`SELECT vid FROM push_events WHERE store_id = $1 AND type IN ('added_to_cart', 'checkout_started') AND props->>'cart_token' = $2 ORDER BY ts DESC LIMIT 1`,
    async ([storeId, token], ctx) => {
      const doc = await ctx.db.collection('push_events').find({ store_id: storeId, 'props.cart_token': String(token), type: { $in: ['added_to_cart', 'checkout_started'] } }, { projection: { vid: 1 } })
        .sort({ ts: -1 }).limit(1).next();
      return L.result(doc ? [{ vid: doc.vid }] : []);
    }],

  // intent.js: abandoned third-party checkouts not sent yet.
  [`SELECT x.provider, x.checkout_id, x.profile_id, x.total, x.currency, x.items, x.coupon, x.recovery_url, x.abandoned_at, x.first_seen_at
               FROM external_checkouts x
              WHERE x.store_id = $1 AND x.status = 'abandoned' AND x.profile_id IS NOT NULL AND x.abandoned_at >= $2
                AND NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = x.store_id AND l.kind = 'checkout' AND l.ref = x.provider || ':' || x.checkout_id)
              ORDER BY x.abandoned_at DESC LIMIT $3`,
    async ([storeId, since, limit], ctx) => {
      // Newest first, read in pages until `limit` unsent rows are found (already
      // sent rows never crowd out new ones).
      const want = num(limit) || 200, out = [];
      const cur = X(ctx).find({ store_id: storeId, status: 'abandoned', profile_id: { $ne: null }, abandoned_at: { $gte: L.toDate(since) } }).sort({ abandoned_at: -1 }).batchSize(500);
      let page = [];
      const flush = async () => {
        if (!page.length) return;
        const refs = page.map((d) => `${d.provider}:${d.checkout_id}`);
        const sent = new Set((await ctx.db.collection('webhook_intent_log').find({ store_id: storeId, kind: 'checkout', ref: { $in: refs } }, { projection: { ref: 1 } }).toArray()).map((d) => d.ref));
        for (const d of page) if (out.length < want && !sent.has(`${d.provider}:${d.checkout_id}`)) out.push(d);
        page = [];
      };
      for await (const d of cur) { page.push(d); if (page.length >= 500) { await flush(); if (out.length >= want) break; } }
      await flush();
      await cur.close().catch(() => {});
      return L.result(L.rows(out, EXT_COLS));
    }],

  // profiles.redact
  [/^DELETE FROM (external_checkouts|checkout_webhook_log) WHERE store_id = \$1 AND (profile_id|phone|email) = \$2$/, async ([storeId, value], ctx, m) => {
    const r = await ctx.db.collection(m[1]).deleteMany({ store_id: storeId, [m[2]]: m[2] === 'profile_id' ? num(value) : str(value) });
    return L.affected(r.deletedCount);
  }],
];
