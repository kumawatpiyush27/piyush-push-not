'use strict';
// Handlers for every SQL statement in automations.js (engine, dashboard, segments).
const L = require('../lib');

const sub = (s) => s; // marker for readability
const num = (v) => L.toNum(v);
const date = (v) => L.toDate(v);
const NOT_EXPIRED_S = { 's.status': { $ne: 'expired' } };

// Columns the ensureSchema check looks for (all exist after the copy).
const SCHEMA_ROWS = [
  ['push_carts', 'id'], ['push_product_views', 'id'], ['push_automation_log', 'id'], ['push_system_state', 'key'],
  ['subscriptions', 'last_seen_at'], ['subscriptions', 'winback_sent_at'], ['subscriptions', 'status'], ['subscriptions', 'expired_at'],
  ['stores', 'automation_settings'], ['push_orders', 'id'], ['push_products', 'product_id'], ['push_product_events', 'id'],
].map(([table_name, column_name]) => ({ table_name, column_name }));

// $lookup of the subscription a row's endpoint belongs to (JOIN subscriptions s ON s.endpoint = x.endpoint).
const lookupSub = (project) => [
  { $lookup: { from: 'subscriptions', localField: 'endpoint', foreignField: 'endpoint', as: 's', pipeline: [{ $project: project }] } },
  { $unwind: '$s' },
  { $match: NOT_EXPIRED_S },
];

// ------------------------------------------------------------ segments
// Maps a SEGMENTS[...].where fragment (normalised) to a Mongo filter on subscriptions.
async function segmentFilter(ctx, fragment, storeId) {
  const f = L.norm(fragment);
  const now = ctx.now;
  if (f === '') return {};
  if (f === `AND s.last_seen_at >= NOW() - INTERVAL '7 days'`) return { last_seen_at: { $gte: L.ago(7 * L.DAY, now) } };
  if (f === `AND s.last_seen_at >= NOW() - INTERVAL '30 days'`) return { last_seen_at: { $gte: L.ago(30 * L.DAY, now) } };
  if (f === `AND s.created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days'`) return { created_at: { $gte: L.ago(7 * L.DAY, now) } };
  if (f === `AND (s.last_seen_at IS NULL OR s.last_seen_at < NOW() - INTERVAL '30 days')`) return { $or: [{ last_seen_at: null }, { last_seen_at: { $lt: L.ago(30 * L.DAY, now) } }] };
  if (f === `AND EXISTS (SELECT 1 FROM push_carts c WHERE c.endpoint = s.endpoint AND c.updated_at >= NOW() - INTERVAL '30 days')`) {
    const eps = await ctx.db.collection('push_carts').distinct('endpoint', { store_id: storeId, updated_at: { $gte: L.ago(30 * L.DAY, now) } });
    return { endpoint: { $in: eps } };
  }
  if (f === `AND EXISTS (SELECT 1 FROM push_orders o WHERE o.endpoint = s.endpoint AND o.created_at >= NOW() - INTERVAL '30 days')`) {
    const eps = await ctx.db.collection('push_orders').distinct('endpoint', { store_id: storeId, created_at: { $gte: L.ago(30 * L.DAY, now) }, endpoint: { $ne: null } });
    return { endpoint: { $in: eps } };
  }
  const b = f.match(/^AND CASE WHEN .* END = '(\w+)'$/);
  if (b) return { $expr: { $eq: [L.BROWSER_EXPR, b[1]] } };
  throw new Error('mongo: unknown segment fragment: ' + f.slice(0, 120));
}

// ------------------------------------------------------------ handlers
module.exports = [
  // ensureSchema: every table/column the code checks exists after the copy.
  [/^SELECT table_name, column_name FROM information_schema\.columns WHERE table_schema = 'public' AND \( table_name IN \('push_carts'/,
    async () => L.result(SCHEMA_ROWS.map((r) => ({ ...r })))],

  [`UPDATE subscriptions SET status = 'expired', expired_at = NOW() WHERE endpoint = $1 AND status IS DISTINCT FROM 'expired'`, async ([endpoint], ctx) => {
    const r = await ctx.db.collection('subscriptions').updateMany({ endpoint, ...L.NOT_EXPIRED }, { $set: { status: 'expired', expired_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  [`INSERT INTO push_automation_log (store_id, automation, step, endpoint, ref_id, status) VALUES ($1,$2,$3,$4,$5,'pending') RETURNING id`, async ([storeId, automation, step, endpoint, refId], ctx) => {
    const r = await L.insert(ctx, 'push_automation_log', { store_id: storeId, automation, step, endpoint, ref_id: refId, status: 'pending' });
    return L.result([{ id: r.id }]);
  }],

  [`UPDATE push_automation_log SET status = $2, error = $3 WHERE id = $1`, async ([id, status, error], ctx) => {
    const r = await ctx.db.collection('push_automation_log').updateOne({ _id: num(id) }, { $set: { status: String(status), error: error === null || error === undefined ? null : String(error) } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE stores SET welcome_sent_count = COALESCE(welcome_sent_count, 0) + 1 WHERE store_id = $1', async ([storeId], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, [{ $set: { welcome_sent_count: { $add: [{ $ifNull: ['$welcome_sent_count', 0] }, 1] } } }]);
    return L.affected(r.matchedCount);
  }],

  // runWelcomeCatchup: stores with welcome on
  [/^SELECT store_id, store_name, logo_url, store_email, welcome_enabled, welcome_title, welcome_body FROM stores WHERE welcome_enabled = TRUE( AND store_id = \$1)?$/, async (params, ctx, m) => {
    const cols = ['store_id', 'store_name', 'logo_url', 'store_email', 'welcome_enabled', 'welcome_title', 'welcome_body'];
    const filter = { welcome_enabled: true };
    if (m[1]) filter.store_id = params[0];
    const docs = await ctx.db.collection('stores').find(filter).toArray();
    return L.result(L.rows(docs, cols));
  }],

  // runWelcomeCatchup: subscribers of the last 24h without a delivered welcome
  [/^SELECT s\.endpoint, s\.keys, s\.store_domain, s\.status FROM subscriptions s WHERE s\.store_id = \$1 AND s\.created_at >= \(NOW\(\) AT TIME ZONE 'UTC'\) - INTERVAL '24 hours' AND s\.created_at <= \(NOW\(\) AT TIME ZONE 'UTC'\) - INTERVAL '2 minutes' AND NOT EXISTS .* ORDER BY s\.created_at ASC LIMIT \$2$/,
    async ([storeId, limit], ctx) => {
      const now = ctx.now;
      const subs = await ctx.db.collection('subscriptions')
        .find({ store_id: storeId, created_at: { $gte: L.ago(24 * L.HOUR, now), $lte: L.ago(2 * L.MIN, now) } }, { projection: { endpoint: 1, keys: 1, store_domain: 1, status: 1, created_at: 1 } })
        .sort({ created_at: 1 }).toArray();
      if (!subs.length) return L.result([]);
      const logs = await ctx.db.collection('push_automation_log')
        .find({ endpoint: { $in: subs.map((s) => s.endpoint) }, automation: 'welcome' }, { projection: { endpoint: 1, status: 1, sent_at: 1 } }).toArray();
      const byEp = new Map();
      for (const l of logs) { if (!byEp.has(l.endpoint)) byEp.set(l.endpoint, []); byEp.get(l.endpoint).push(l); }
      const out = [];
      for (const s of subs) {
        const ls = byEp.get(s.endpoint) || [];
        const grace = new Date(new Date(s.created_at).getTime() + 2 * L.MIN);
        if (ls.some((l) => l.status === 'sent')) continue;
        if (ls.filter((l) => l.sent_at && l.sent_at > grace).length >= 2) continue;
        const notExpired = s.status !== 'expired';
        const earlyExpired = ls.some((l) => l.status === 'expired' && l.sent_at && l.sent_at < grace);
        if (!notExpired && !earlyExpired) continue;
        out.push(L.row(s, ['endpoint', 'keys', 'store_domain', 'status']));
        if (out.length >= num(limit)) break;
      }
      return L.result(out);
    }],

  [`UPDATE subscriptions SET status = NULL, expired_at = NULL WHERE endpoint = $1 AND status = 'expired'`, async ([endpoint], ctx) => {
    const r = await ctx.db.collection('subscriptions').updateMany({ endpoint, status: 'expired' }, { $set: { status: null, expired_at: null } });
    return L.affected(r.matchedCount);
  }],

  // cappedEndpoints
  [`SELECT endpoint FROM push_automation_log WHERE endpoint = ANY($1) AND status = 'sent' AND automation <> 'test' AND sent_at >= $2 GROUP BY endpoint HAVING COUNT(*) >= $3`, async ([endpoints, since, cap], ctx) => {
    const list = Array.isArray(endpoints) ? endpoints : [];
    if (!list.length) return L.result([]);
    const r = await ctx.db.collection('push_automation_log').aggregate([
      { $match: { endpoint: { $in: list }, status: 'sent', automation: { $ne: 'test' }, sent_at: { $gte: date(since) } } },
      { $group: { _id: '$endpoint', n: { $sum: 1 } } },
      { $match: { n: { $gte: num(cap) } } },
    ]).toArray();
    return L.result(r.map((x) => ({ endpoint: x._id })));
  }],

  // runAbandonedCart: due carts
  [`SELECT c.id, c.endpoint, c.cart_token, c.store_domain, c.item_count, c.total_price, c.currency, c.items, c.updated_at, c.steps_sent, s.keys, s.store_domain AS sub_domain FROM push_carts c JOIN subscriptions s ON s.endpoint = c.endpoint WHERE c.store_id = $1 AND c.status = 'active' AND c.item_count > 0 AND c.steps_sent < $2 AND c.updated_at <= $3 AND c.updated_at >= $4 AND s.status IS DISTINCT FROM 'expired' ORDER BY c.updated_at ASC LIMIT $5`,
    async ([storeId, steps, before, after, limit], ctx) => {
      const docs = await ctx.db.collection('push_carts').aggregate([
        { $match: { store_id: storeId, status: 'active', item_count: { $gt: 0 }, steps_sent: { $lt: num(steps) }, updated_at: { $lte: date(before), $gte: date(after) } } },
        { $sort: { updated_at: 1 } },
        ...lookupSub({ keys: 1, store_domain: 1, status: 1 }),
        { $limit: num(limit) },
      ]).toArray();
      return L.result(docs.map((c) => ({ id: c.id, endpoint: c.endpoint, cart_token: c.cart_token, store_domain: c.store_domain, item_count: c.item_count, total_price: L.fromDb(c.total_price), currency: c.currency, items: c.items, updated_at: c.updated_at, steps_sent: c.steps_sent, keys: c.s.keys, sub_domain: c.s.store_domain })));
    }],

  [`UPDATE push_carts SET steps_sent = $2, last_sent_at = $3 WHERE id = $1 AND steps_sent = $4 AND status = 'active' RETURNING id`, async ([id, steps, at, expected], ctx) => {
    const doc = await ctx.db.collection('push_carts').findOneAndUpdate({ _id: num(id), steps_sent: num(expected), status: 'active' }, { $set: { steps_sent: num(steps), last_sent_at: date(at) } }, { returnDocument: 'after' });
    return L.result(doc ? [{ id: doc.id }] : []);
  }],

  [`UPDATE push_carts SET steps_sent = $2 WHERE id = $1 AND steps_sent = $3`, async ([id, steps, expected], ctx) => {
    const r = await ctx.db.collection('push_carts').updateOne({ _id: num(id), steps_sent: num(expected) }, { $set: { steps_sent: num(steps) } });
    return L.affected(r.matchedCount);
  }],

  // runBrowseAbandonment: views due
  [`SELECT v.id, v.endpoint, v.product_id, v.product, v.store_domain, v.viewed_at, s.keys, s.store_domain AS sub_domain FROM push_product_views v JOIN subscriptions s ON s.endpoint = v.endpoint WHERE v.store_id = $1 AND v.notified_at IS NULL AND v.viewed_at <= $2 AND v.viewed_at >= $3 AND s.status IS DISTINCT FROM 'expired' AND NOT EXISTS (SELECT 1 FROM push_carts c WHERE c.endpoint = v.endpoint AND c.status = 'active' AND c.item_count > 0 AND c.updated_at >= $3) AND NOT EXISTS (SELECT 1 FROM push_automation_log l WHERE l.endpoint = v.endpoint AND l.automation = 'browse_abandonment' AND l.status = 'sent' AND l.sent_at >= $4) ORDER BY v.viewed_at DESC LIMIT $5`,
    async ([storeId, before, after, logSince, limit], ctx) => {
      const docs = await ctx.db.collection('push_product_views').aggregate([
        { $match: { store_id: storeId, notified_at: null, viewed_at: { $lte: date(before), $gte: date(after) } } },
        { $sort: { viewed_at: -1 } },
        ...lookupSub({ keys: 1, store_domain: 1, status: 1 }),
        { $lookup: { from: 'push_carts', let: { ep: '$endpoint' }, as: 'carts', pipeline: [{ $match: { $expr: { $eq: ['$endpoint', '$$ep'] }, status: 'active', item_count: { $gt: 0 }, updated_at: { $gte: date(after) } } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
        { $match: { carts: { $size: 0 } } },
        { $lookup: { from: 'push_automation_log', let: { ep: '$endpoint' }, as: 'logs', pipeline: [{ $match: { $expr: { $eq: ['$endpoint', '$$ep'] }, automation: 'browse_abandonment', status: 'sent', sent_at: { $gte: date(logSince) } } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
        { $match: { logs: { $size: 0 } } },
        { $limit: num(limit) },
      ]).toArray();
      return L.result(docs.map((v) => ({ id: v.id, endpoint: v.endpoint, product_id: v.product_id, product: v.product, store_domain: v.store_domain, viewed_at: v.viewed_at, keys: v.s.keys, sub_domain: v.s.store_domain })));
    }],

  [`UPDATE push_product_views SET notified_at = $2 WHERE endpoint = $1 AND store_id = $3 AND notified_at IS NULL AND viewed_at <= $2 RETURNING id`, async ([endpoint, at, storeId], ctx) => {
    const coll = ctx.db.collection('push_product_views');
    const filter = { endpoint, store_id: storeId, notified_at: null, viewed_at: { $lte: date(at) } };
    const ids = await coll.find(filter, { projection: { id: 1 } }).toArray();
    if (!ids.length) return L.result([]);
    await coll.updateMany({ ...filter, _id: { $in: ids.map((d) => d._id) } }, { $set: { notified_at: date(at) } });
    return L.result(ids.map((d) => ({ id: d.id })));
  }],

  // runWinback
  [`SELECT s.endpoint, s.keys, s.store_domain, s.last_seen_at FROM subscriptions s WHERE s.store_id = $1 AND s.status IS DISTINCT FROM 'expired' AND s.last_seen_at IS NOT NULL AND s.last_seen_at <= $2 AND s.last_seen_at >= $3 AND (s.winback_sent_at IS NULL OR s.winback_sent_at < s.last_seen_at) ORDER BY s.last_seen_at DESC LIMIT $4`,
    async ([storeId, before, after, limit], ctx) => {
      const docs = await ctx.db.collection('subscriptions').find({
        store_id: storeId, ...L.NOT_EXPIRED, last_seen_at: { $ne: null, $lte: date(before), $gte: date(after) },
        $or: [{ winback_sent_at: null }, { $expr: { $lt: ['$winback_sent_at', '$last_seen_at'] } }],
      }, { projection: { endpoint: 1, keys: 1, store_domain: 1, last_seen_at: 1 } }).sort({ last_seen_at: -1 }).limit(num(limit)).toArray();
      return L.result(L.rows(docs, ['endpoint', 'keys', 'store_domain', 'last_seen_at']));
    }],

  [`UPDATE subscriptions SET winback_sent_at = $2 WHERE endpoint = $1 AND (winback_sent_at IS NULL OR winback_sent_at < last_seen_at) RETURNING endpoint`, async ([endpoint, at], ctx) => {
    const doc = await ctx.db.collection('subscriptions').findOneAndUpdate(
      { endpoint, $or: [{ winback_sent_at: null }, { $expr: { $lt: ['$winback_sent_at', '$last_seen_at'] } }] },
      { $set: { winback_sent_at: date(at) } }, { returnDocument: 'after' });
    return L.result(doc ? [{ endpoint: doc.endpoint }] : []);
  }],

  // storeCurrency
  [`SELECT currency FROM ( SELECT currency, updated_at AS at FROM push_carts WHERE store_id = $1 AND currency IS NOT NULL UNION ALL SELECT currency, created_at AS at FROM push_orders WHERE store_id = $1 AND currency IS NOT NULL ) c ORDER BY at DESC LIMIT 1`, async ([storeId], ctx) => {
    const [c] = await ctx.db.collection('push_carts').find({ store_id: storeId, currency: { $ne: null } }, { projection: { currency: 1, updated_at: 1 } }).sort({ updated_at: -1 }).limit(1).toArray();
    const [o] = await ctx.db.collection('push_orders').find({ store_id: storeId, currency: { $ne: null } }, { projection: { currency: 1, created_at: 1 } }).sort({ created_at: -1 }).limit(1).toArray();
    const cands = [c && { currency: c.currency, at: c.updated_at }, o && { currency: o.currency, at: o.created_at }].filter(Boolean).sort((a, b) => new Date(b.at) - new Date(a.at));
    return L.result(cands.length ? [{ currency: cands[0].currency }] : []);
  }],

  // runOrderThankYou
  [`SELECT o.id, o.endpoint, o.total_price, o.currency, s.keys, s.store_domain FROM push_orders o JOIN subscriptions s ON s.endpoint = o.endpoint WHERE o.store_id = $1 AND o.thanked_at IS NULL AND o.endpoint IS NOT NULL AND o.created_at <= $2 AND o.created_at >= $3 AND s.status IS DISTINCT FROM 'expired' ORDER BY o.created_at ASC LIMIT $4`,
    async ([storeId, before, after, limit], ctx) => {
      const docs = await ctx.db.collection('push_orders').aggregate([
        { $match: { store_id: storeId, thanked_at: null, endpoint: { $ne: null }, created_at: { $lte: date(before), $gte: date(after) } } },
        { $sort: { created_at: 1 } },
        ...lookupSub({ keys: 1, store_domain: 1, status: 1 }),
        { $limit: num(limit) },
      ]).toArray();
      return L.result(docs.map((o) => ({ id: o.id, endpoint: o.endpoint, total_price: L.fromDb(o.total_price), currency: o.currency, keys: o.s.keys, store_domain: o.s.store_domain })));
    }],

  [`UPDATE push_orders SET thanked_at = $2 WHERE id = $1 AND thanked_at IS NULL RETURNING id`, async ([id, at], ctx) => {
    const doc = await ctx.db.collection('push_orders').findOneAndUpdate({ _id: num(id), thanked_at: null }, { $set: { thanked_at: date(at) } }, { returnDocument: 'after' });
    return L.result(doc ? [{ id: doc.id }] : []);
  }],

  // runProductChecks: watch recently viewed products
  [`INSERT INTO push_products (store_id, product_id, store_domain, title, image, url, next_check_at) SELECT DISTINCT ON (v.store_id, v.product_id) v.store_id, v.product_id, v.store_domain, v.product->>'title', v.product->>'image', v.product->>'url', $3 FROM push_product_views v WHERE v.store_id = ANY($1) AND v.viewed_at >= $2 ORDER BY v.store_id, v.product_id, v.viewed_at DESC ON CONFLICT (store_id, product_id) DO NOTHING`,
    async ([storeIds, since, nextCheck], ctx) => {
      const latest = await ctx.db.collection('push_product_views').aggregate([
        { $match: { store_id: { $in: Array.isArray(storeIds) ? storeIds : [] }, viewed_at: { $gte: date(since) } } },
        { $sort: { viewed_at: -1 } },
        { $group: { _id: { store_id: '$store_id', product_id: '$product_id' }, store_domain: { $first: '$store_domain' }, product: { $first: '$product' } } },
      ]).toArray();
      const text = (v) => (v === null || v === undefined ? null : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
      let n = 0;
      for (const v of latest) {
        const p = v.product && typeof v.product === 'object' ? v.product : {};
        const r = await L.insertIgnore(ctx, 'push_products', { store_id: v._id.store_id, product_id: v._id.product_id, store_domain: v.store_domain, title: text(p.title), image: text(p.image), url: text(p.url), next_check_at: date(nextCheck) });
        if (r) n++;
      }
      return L.affected(n);
    }],

  [`SELECT p.* FROM push_products p WHERE p.store_id = ANY($1) AND p.next_check_at <= $2 AND EXISTS (SELECT 1 FROM push_product_views v WHERE v.store_id = p.store_id AND v.product_id = p.product_id AND v.viewed_at >= $3) ORDER BY p.next_check_at ASC LIMIT $4`,
    async ([storeIds, due, since, limit], ctx) => {
      const docs = await ctx.db.collection('push_products').aggregate([
        { $match: { store_id: { $in: Array.isArray(storeIds) ? storeIds : [] }, next_check_at: { $lte: date(due) } } },
        { $sort: { next_check_at: 1 } },
        { $lookup: { from: 'push_product_views', let: { sid: '$store_id', pid: '$product_id' }, as: 'v', pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$store_id', '$$sid'] }, { $eq: ['$product_id', '$$pid'] }] }, viewed_at: { $gte: date(since) } } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
        { $match: { v: { $not: { $size: 0 } } } },
        { $limit: num(limit) },
        { $project: { v: 0 } },
      ]).toArray();
      return L.result(L.rows(docs));
    }],

  [`UPDATE push_products SET check_failures = check_failures + 1, last_error = $3, next_check_at = $4 WHERE store_id = $1 AND product_id = $2`, async ([storeId, productId, err, next], ctx) => {
    const r = await ctx.db.collection('push_products').updateOne({ store_id: storeId, product_id: String(productId) }, [{ $set: { check_failures: { $add: [{ $ifNull: ['$check_failures', 0] }, 1] }, last_error: L.lit(err === undefined ? null : err), next_check_at: L.lit(date(next)) } }]);
    return L.affected(r.matchedCount);
  }],

  [`INSERT INTO push_product_events (store_id, product_id, type, old_price, new_price) VALUES ($1, $2, 'price_drop', $3, $4)`, async ([storeId, productId, oldP, newP], ctx) => {
    await L.insert(ctx, 'push_product_events', { store_id: storeId, product_id: productId, type: 'price_drop', old_price: oldP, new_price: newP });
    return L.affected(1);
  }],

  [`INSERT INTO push_product_events (store_id, product_id, type, new_price, out_of_stock_since) VALUES ($1, $2, 'back_in_stock', $3, $4)`, async ([storeId, productId, newP, oos], ctx) => {
    await L.insert(ctx, 'push_product_events', { store_id: storeId, product_id: productId, type: 'back_in_stock', new_price: newP, out_of_stock_since: oos });
    return L.affected(1);
  }],

  [`UPDATE push_products SET handle = $3, title = $4, image = $5, url = $6, price = $7, compare_at_price = $8, available = $9, out_of_stock_since = CASE WHEN $9 THEN NULL ELSE COALESCE(out_of_stock_since, $10) END, first_checked_at = COALESCE(first_checked_at, $10), last_checked_at = $10, next_check_at = $11, check_failures = 0, last_error = NULL WHERE store_id = $1 AND product_id = $2`,
    async ([storeId, productId, handle, title, image, url, price, cmp, available, at, next], ctx) => {
      const t = date(at);
      const r = await ctx.db.collection('push_products').updateOne({ store_id: storeId, product_id: String(productId) }, [{
        $set: {
          handle: L.lit(handle ?? null), title: L.lit(title ?? null), image: L.lit(image ?? null), url: L.lit(url ?? null),
          price: L.lit(num(price)), compare_at_price: L.lit(num(cmp)), available: L.lit(L.toBool(available)),
          out_of_stock_since: available ? null : { $ifNull: ['$out_of_stock_since', L.lit(t)] },
          first_checked_at: { $ifNull: ['$first_checked_at', L.lit(t)] },
          last_checked_at: L.lit(t), next_check_at: L.lit(date(next)), check_failures: 0, last_error: null,
        },
      }]);
      return L.affected(r.matchedCount);
    }],

  // runProductEvents
  [`SELECT e.*, p.title, p.image, p.url, p.store_domain FROM push_product_events e JOIN push_products p ON p.store_id = e.store_id AND p.product_id = e.product_id WHERE e.store_id = $1 AND e.processed_at IS NULL ORDER BY e.created_at ASC LIMIT 20`, async ([storeId], ctx) => {
    const docs = await ctx.db.collection('push_product_events').aggregate([
      { $match: { store_id: storeId, processed_at: null } },
      { $sort: { created_at: 1 } },
      { $lookup: { from: 'push_products', let: { sid: '$store_id', pid: '$product_id' }, as: 'p', pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$store_id', '$$sid'] }, { $eq: ['$product_id', '$$pid'] }] } } }, { $project: { title: 1, image: 1, url: 1, store_domain: 1 } }] } },
      { $unwind: '$p' },
      { $limit: 20 },
    ]).toArray();
    return L.result(docs.map((e) => { const p = e.p; delete e.p; return { ...L.row(e), title: p.title, image: p.image, url: p.url, store_domain: p.store_domain }; }));
  }],

  [`UPDATE push_product_events SET processed_at = $2 WHERE id = $1 AND processed_at IS NULL RETURNING id`, async ([id, at], ctx) => {
    const doc = await ctx.db.collection('push_product_events').findOneAndUpdate({ _id: num(id), processed_at: null }, { $set: { processed_at: date(at) } }, { returnDocument: 'after' });
    return L.result(doc ? [{ id: doc.id }] : []);
  }],

  [`UPDATE push_product_events SET recipients = 0 WHERE id = $1`, async ([id], ctx) => {
    const r = await ctx.db.collection('push_product_events').updateOne({ _id: num(id) }, { $set: { recipients: 0 } });
    return L.affected(r.matchedCount);
  }],

  [`SELECT DISTINCT ON (v.endpoint) v.endpoint, s.keys, s.store_domain FROM push_product_views v JOIN subscriptions s ON s.endpoint = v.endpoint WHERE v.store_id = $1 AND v.product_id = $2 AND v.viewed_at >= $3 AND v.viewed_at <= $4 AND s.status IS DISTINCT FROM 'expired' AND NOT EXISTS ( SELECT 1 FROM push_automation_log l WHERE l.endpoint = v.endpoint AND l.automation = $5 AND l.ref_id = $2 AND l.status = 'sent' AND l.sent_at >= $6) AND NOT EXISTS ( SELECT 1 FROM push_orders o WHERE o.endpoint = v.endpoint AND o.store_id = v.store_id AND o.created_at >= v.viewed_at AND o.items @> jsonb_build_array(jsonb_build_object('product_id', $2::text))) ORDER BY v.endpoint, v.viewed_at DESC LIMIT $7`,
    async ([storeId, productId, after, before, automation, logSince, limit], ctx) => {
      const pid = String(productId);
      const docs = await ctx.db.collection('push_product_views').aggregate([
        { $match: { store_id: storeId, product_id: pid, viewed_at: { $gte: date(after), $lte: date(before) } } },
        { $sort: { endpoint: 1, viewed_at: -1 } },
        ...lookupSub({ keys: 1, store_domain: 1, status: 1 }),
        { $lookup: { from: 'push_automation_log', let: { ep: '$endpoint' }, as: 'logs', pipeline: [{ $match: { $expr: { $eq: ['$endpoint', '$$ep'] }, automation: String(automation), ref_id: pid, status: 'sent', sent_at: { $gte: date(logSince) } } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
        { $match: { logs: { $size: 0 } } },
        { $lookup: { from: 'push_orders', let: { ep: '$endpoint', sid: '$store_id', at: '$viewed_at' }, as: 'orders', pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$endpoint', '$$ep'] }, { $eq: ['$store_id', '$$sid'] }, { $gte: ['$created_at', '$$at'] }] }, items: { $elemMatch: { product_id: pid } } } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
        { $match: { orders: { $size: 0 } } },
        { $group: { _id: '$endpoint', keys: { $first: '$s.keys' }, store_domain: { $first: '$s.store_domain' } } },
        { $sort: { _id: 1 } },
        { $limit: num(limit) },
      ]).toArray();
      return L.result(docs.map((d) => ({ endpoint: d._id, keys: d.keys, store_domain: d.store_domain })));
    }],

  [`UPDATE push_product_events SET recipients = $2 WHERE id = $1`, async ([id, n], ctx) => {
    const r = await ctx.db.collection('push_product_events').updateOne({ _id: num(id) }, { $set: { recipients: num(n) } });
    return L.affected(r.matchedCount);
  }],

  // activeSubscriptions(storeId, segment)
  [/^SELECT s\.id, s\.endpoint, s\.keys FROM subscriptions s WHERE s\.store_id = \$1 AND s\.status IS DISTINCT FROM 'expired'(?: (.*))?$/, async ([storeId], ctx, m) => {
    const seg = await segmentFilter(ctx, m[1] || '', storeId);
    const docs = await ctx.db.collection('subscriptions').find({ $and: [{ store_id: storeId, ...L.NOT_EXPIRED }, seg] }, { projection: { id: 1, endpoint: 1, keys: 1 } }).toArray();
    return L.result(L.rows(docs, ['id', 'endpoint', 'keys']));
  }],

  // countSegments
  [/^SELECT (COUNT\(\*\) FILTER \(WHERE TRUE.*) FROM subscriptions s WHERE s\.store_id = \$1 AND s\.status IS DISTINCT FROM 'expired'$/, async ([storeId], ctx, m) => {
    const cols = [...m[1].matchAll(/COUNT\(\*\) FILTER \(WHERE TRUE ?(.*?)\)::int AS (c\d+)/g)];
    const base = { store_id: storeId, ...L.NOT_EXPIRED };
    const out = {};
    for (const [, frag, name] of cols) {
      const seg = await segmentFilter(ctx, frag, storeId);
      out[name] = await ctx.db.collection('subscriptions').countDocuments({ $and: [base, seg] });
    }
    return L.result([out]);
  }],

  [`UPDATE campaigns SET sent_count = $1, status = 'sent' WHERE id = $2`, async ([sent, id], ctx) => {
    const r = await ctx.db.collection('campaigns').updateOne({ _id: num(id) }, { $set: { sent_count: num(sent), status: 'sent' } });
    return L.affected(r.matchedCount);
  }],

  // runScheduledCampaigns
  [/^UPDATE campaigns SET status = 'missed' WHERE status = 'scheduled' AND scheduled_at < NOW\(\) - INTERVAL '24 hours'( AND store_id = \$1)?$/, async (params, ctx, m) => {
    const f = { status: 'scheduled', scheduled_at: { $lt: L.ago(24 * L.HOUR, ctx.now) } };
    if (m[1]) f.store_id = params[0];
    const r = await ctx.db.collection('campaigns').updateMany(f, { $set: { status: 'missed' } });
    return L.affected(r.matchedCount);
  }],

  [/^UPDATE campaigns SET status = 'expired' WHERE status = 'scheduled' AND expiry_at IS NOT NULL AND expiry_at <= NOW\(\)( AND store_id = \$1)?$/, async (params, ctx, m) => {
    const f = { status: 'scheduled', expiry_at: { $ne: null, $lte: ctx.now } };
    if (m[1]) f.store_id = params[0];
    const r = await ctx.db.collection('campaigns').updateMany(f, { $set: { status: 'expired' } });
    return L.affected(r.matchedCount);
  }],

  [/^UPDATE campaigns SET status = 'sending' WHERE id IN \( SELECT id FROM campaigns WHERE status = 'scheduled' AND scheduled_at <= NOW\(\)( AND store_id = \$1)? ORDER BY scheduled_at ASC LIMIT 5 FOR UPDATE SKIP LOCKED\) RETURNING \*$/, async (params, ctx, m) => {
    const f = { status: 'scheduled', scheduled_at: { $lte: ctx.now } };
    if (m[1]) f.store_id = params[0];
    const coll = ctx.db.collection('campaigns');
    const cands = await coll.find(f, { projection: { _id: 1 } }).sort({ scheduled_at: 1 }).limit(5).toArray();
    const out = [];
    for (const c of cands) {
      const doc = await coll.findOneAndUpdate({ _id: c._id, status: 'scheduled' }, { $set: { status: 'sending' } }, { returnDocument: 'after' });
      if (doc) out.push(L.row(doc));
    }
    return L.result(out);
  }],

  // loadStore
  [`SELECT store_id, store_name, logo_url, store_email, automation_settings, abandoned_enabled, abandoned_config, welcome_enabled, welcome_title, welcome_body FROM stores WHERE store_id = $1`, async ([storeId], ctx) => {
    const doc = await ctx.db.collection('stores').findOne({ store_id: storeId });
    return L.result(doc ? [L.row(doc, ['store_id', 'store_name', 'logo_url', 'store_email', 'automation_settings', 'abandoned_enabled', 'abandoned_config', 'welcome_enabled', 'welcome_title', 'welcome_body'])] : []);
  }],

  // runAutomations: stores with settings
  [/^SELECT store_id, store_name, logo_url, store_email, automation_settings, abandoned_config FROM stores WHERE automation_settings IS NOT NULL( AND store_id = \$1)?$/, async (params, ctx, m) => {
    const f = { automation_settings: { $ne: null } };
    if (m[1]) f.store_id = params[0];
    const docs = await ctx.db.collection('stores').find(f).toArray();
    return L.result(L.rows(docs, ['store_id', 'store_name', 'logo_url', 'store_email', 'automation_settings', 'abandoned_config']));
  }],

  [/^UPDATE push_carts SET status = 'expired' WHERE status = 'active' AND updated_at < \$1( AND store_id = \$2)?$/, async (params, ctx, m) => {
    const f = { status: 'active', updated_at: { $lt: date(params[0]) } };
    if (m[1]) f.store_id = params[1];
    const r = await ctx.db.collection('push_carts').updateMany(f, { $set: { status: 'expired' } });
    return L.affected(r.matchedCount);
  }],

  [`INSERT INTO push_system_state (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, async ([key, value], ctx) => {
    await ctx.db.collection('push_system_state').updateOne({ _id: String(key) }, { $set: { key: String(key), value: L.toJson(value), updated_at: new Date() } }, { upsert: true });
    return L.affected(1);
  }],

  // getDashboard
  [`SELECT automation, COUNT(*) FILTER (WHERE status = 'sent') AS sent, COUNT(clicked_at) AS clicks FROM push_automation_log WHERE store_id = $1 AND sent_at >= $2 AND automation <> 'test' GROUP BY automation`, async ([storeId, since], ctx) => {
    const r = await ctx.db.collection('push_automation_log').aggregate([
      { $match: { store_id: storeId, sent_at: { $gte: date(since) }, automation: { $ne: 'test' } } },
      { $group: { _id: '$automation', sent: { $sum: { $cond: [{ $eq: ['$status', 'sent'] }, 1, 0] } }, clicks: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$clicked_at', null] }, null] }, 1, 0] } } } },
    ]).toArray();
    return L.result(r.map((x) => ({ automation: x._id, sent: x.sent, clicks: x.clicks })));
  }],

  [`SELECT COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired') AS active, COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days') AS new_7d, COUNT(*) FILTER (WHERE last_seen_at >= NOW() - INTERVAL '24 hours') AS seen_24h FROM subscriptions WHERE store_id = $1`, async ([storeId], ctx) => {
    const c = ctx.db.collection('subscriptions');
    const [active, new_7d, seen_24h] = await Promise.all([
      c.countDocuments({ store_id: storeId, ...L.NOT_EXPIRED }),
      c.countDocuments({ store_id: storeId, created_at: { $gte: L.ago(7 * L.DAY, ctx.now) } }),
      c.countDocuments({ store_id: storeId, last_seen_at: { $gte: L.ago(24 * L.HOUR, ctx.now) } }),
    ]);
    return L.result([{ active, new_7d, seen_24h }]);
  }],

  [`SELECT (SELECT COUNT(*) FROM push_carts WHERE store_id = $1 AND updated_at >= NOW() - INTERVAL '7 days') AS carts_7d, (SELECT COUNT(*) FROM push_carts WHERE store_id = $1 AND status = 'active' AND item_count > 0 AND updated_at >= NOW() - INTERVAL '7 days') AS open_carts, (SELECT COUNT(*) FROM push_product_views WHERE store_id = $1 AND viewed_at >= NOW() - INTERVAL '7 days') AS views_7d`, async ([storeId], ctx) => {
    const since = L.ago(7 * L.DAY, ctx.now);
    const [carts_7d, open_carts, views_7d] = await Promise.all([
      ctx.db.collection('push_carts').countDocuments({ store_id: storeId, updated_at: { $gte: since } }),
      ctx.db.collection('push_carts').countDocuments({ store_id: storeId, status: 'active', item_count: { $gt: 0 }, updated_at: { $gte: since } }),
      ctx.db.collection('push_product_views').countDocuments({ store_id: storeId, viewed_at: { $gte: since } }),
    ]);
    return L.result([{ carts_7d, open_carts, views_7d }]);
  }],

  [`SELECT value, updated_at FROM push_system_state WHERE key = 'last_cron_run'`, async (params, ctx) => {
    const doc = await ctx.db.collection('push_system_state').findOne({ _id: 'last_cron_run' });
    return L.result(doc ? [{ value: doc.value, updated_at: doc.updated_at }] : []);
  }],

  [`SELECT welcome_sent_count, welcome_click_count FROM stores WHERE store_id = $1`, async ([storeId], ctx) => {
    const doc = await ctx.db.collection('stores').findOne({ store_id: storeId }, { projection: { welcome_sent_count: 1, welcome_click_count: 1 } });
    return L.result(doc ? [L.row(doc, ['welcome_sent_count', 'welcome_click_count'])] : []);
  }],

  [`SELECT attributed_automation AS automation, COUNT(*) AS orders, COALESCE(SUM(total_price), 0) AS revenue FROM push_orders WHERE store_id = $1 AND created_at >= $2 AND attributed_automation IS NOT NULL GROUP BY attributed_automation`, async ([storeId, since], ctx) => {
    const r = await ctx.db.collection('push_orders').aggregate([
      { $match: { store_id: storeId, created_at: { $gte: date(since) }, attributed_automation: { $ne: null } } },
      { $group: { _id: '$attributed_automation', orders: { $sum: 1 }, revenue: { $sum: { $ifNull: ['$total_price', 0] } } } },
    ]).toArray();
    return L.result(r.map((x) => ({ automation: x._id, orders: x.orders, revenue: L.fromDb(x.revenue) })));
  }],

  [`SELECT COUNT(*) AS n FROM push_orders WHERE store_id = $1 AND created_at >= NOW() - INTERVAL '7 days'`, async ([storeId], ctx) => {
    const n = await ctx.db.collection('push_orders').countDocuments({ store_id: storeId, created_at: { $gte: L.ago(7 * L.DAY, ctx.now) } });
    return L.result([{ n }]);
  }],

  [`SELECT value, updated_at FROM push_system_state WHERE key = $1`, async ([key], ctx) => {
    const doc = await ctx.db.collection('push_system_state').findOne({ _id: String(key) });
    return L.result(doc ? [{ value: doc.value, updated_at: doc.updated_at }] : []);
  }],

  [`SELECT COUNT(*) FILTER (WHERE last_checked_at >= NOW() - INTERVAL '2 days') AS watched, COUNT(*) FILTER (WHERE available = FALSE) AS sold_out FROM push_products WHERE store_id = $1`, async ([storeId], ctx) => {
    const c = ctx.db.collection('push_products');
    const [watched, sold_out] = await Promise.all([
      c.countDocuments({ store_id: storeId, last_checked_at: { $gte: L.ago(2 * L.DAY, ctx.now) } }),
      c.countDocuments({ store_id: storeId, available: false }),
    ]);
    return L.result([{ watched, sold_out }]);
  }],

  // saveAutomation
  [`UPDATE stores SET welcome_enabled = $2, welcome_title = $3, welcome_body = $4 WHERE store_id = $1`, async ([storeId, enabled, title, body], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, { $set: L.setOf('stores', { welcome_enabled: enabled, welcome_title: title, welcome_body: body }) });
    return L.affected(r.matchedCount);
  }],

  [`UPDATE stores SET automation_settings = $2 WHERE store_id = $1`, async ([storeId, settings], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, { $set: { automation_settings: L.toJson(settings) } });
    return L.affected(r.matchedCount);
  }],

  [`UPDATE stores SET abandoned_enabled = $2 WHERE store_id = $1`, async ([storeId, enabled], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, { $set: { abandoned_enabled: L.toBool(enabled) } });
    return L.affected(r.matchedCount);
  }],

  // recordClick
  [`UPDATE push_automation_log SET clicked_at = COALESCE(clicked_at, NOW()) WHERE id = $1 RETURNING automation, ref_id`, async ([id], ctx) => {
    const doc = await ctx.db.collection('push_automation_log').findOneAndUpdate({ _id: num(id) }, [{ $set: { clicked_at: { $ifNull: ['$clicked_at', L.lit(new Date())] } } }], { returnDocument: 'after' });
    return L.result(doc ? [{ automation: doc.automation, ref_id: doc.ref_id }] : []);
  }],

  [`UPDATE push_carts SET clicked_at = COALESCE(clicked_at, NOW()) WHERE id = $1`, async ([id], ctx) => {
    const r = await ctx.db.collection('push_carts').updateOne({ _id: num(id) }, [{ $set: { clicked_at: { $ifNull: ['$clicked_at', L.lit(new Date())] } } }]);
    return L.affected(r.matchedCount);
  }],
];
