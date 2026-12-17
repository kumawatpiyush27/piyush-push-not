'use strict';
// Handlers for the SQL written inline in server.js (routes, stats, admin).
const L = require('../lib');

const BROWSER_SQL = `CASE WHEN endpoint ILIKE '%fcm.googleapis%' OR endpoint ILIKE '%android.googleapis%' THEN 'Chrome' WHEN endpoint ILIKE '%mozilla%' THEN 'Firefox' WHEN endpoint ILIKE '%apple%' THEN 'Safari' WHEN endpoint ILIKE '%windows.com%' THEN 'Edge' ELSE 'Other' END`;
const BROWSER_TITLE = { $switch: { branches: L.BROWSER_EXPR.$switch.branches.map((b) => ({ case: b.case, then: b.then[0].toUpperCase() + b.then.slice(1) })), default: 'Other' } };

async function storeRow(ctx, storeId, cols) {
  const doc = await ctx.db.collection('stores').findOne({ store_id: storeId });
  return L.result(doc ? [L.row(doc, cols)] : []);
}
async function updateStore(ctx, storeId, set) {
  const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, { $set: L.setOf('stores', set) });
  return L.affected(r.matchedCount);
}
const campaignSum = (field) => ({ $sum: { $ifNull: [`$${field}`, 0] } });

module.exports = [
  // ---- order webhook / carts
  [`UPDATE push_carts SET status = 'purchased' WHERE cart_token = $1 AND status = 'active'`, async ([token], ctx) => {
    const r = await ctx.db.collection('push_carts').updateMany({ cart_token: String(token), status: 'active' }, { $set: { status: 'purchased' } });
    return L.affected(r.matchedCount);
  }],
  ['SELECT endpoint FROM push_carts WHERE cart_token = $1 ORDER BY updated_at DESC LIMIT 1', async ([token], ctx) => {
    const docs = await ctx.db.collection('push_carts').find({ cart_token: String(token) }, { projection: { endpoint: 1 } }).sort({ updated_at: -1 }).limit(1).toArray();
    return L.result(L.rows(docs, ['endpoint']));
  }],
  ['SELECT endpoint FROM subscriptions WHERE store_id = $1 AND cart_token = $2 LIMIT 1', async ([storeId, token], ctx) => {
    const doc = await ctx.db.collection('subscriptions').findOne({ store_id: storeId, cart_token: String(token) }, { projection: { endpoint: 1 } });
    return L.result(doc ? [L.row(doc, ['endpoint'])] : []);
  }],
  ['UPDATE campaigns SET revenue = revenue + $1 WHERE id = $2 AND store_id = $3', async ([amount, id, storeId], ctx) => {
    const r = await ctx.db.collection('campaigns').updateOne({ _id: L.toNum(id), store_id: storeId }, [{ $set: { revenue: { $add: [{ $ifNull: ['$revenue', 0] }, L.lit(L.toNum(amount) || 0)] } } }]);
    return L.affected(r.matchedCount);
  }],
  ['UPDATE subscriptions SET cart_token = $1, customer_id = COALESCE($2, customer_id), last_seen_at = NOW() WHERE endpoint = $3', async ([token, customerId, endpoint], ctx) => {
    const set = { cart_token: String(token), last_seen_at: new Date() };
    if (customerId !== null && customerId !== undefined) set.customer_id = String(customerId);
    const r = await ctx.db.collection('subscriptions').updateMany({ endpoint: String(endpoint) }, { $set: set });
    return L.affected(r.matchedCount);
  }],

  // ---- storefront config / login / settings
  ['SELECT direct_prompt_enabled FROM stores WHERE store_id = $1', async ([storeId], ctx) => storeRow(ctx, storeId, ['direct_prompt_enabled'])],
  ['SELECT store_id, store_name, password FROM stores WHERE store_id = $1', async ([storeId], ctx) => storeRow(ctx, storeId, ['store_id', 'store_name', 'password'])],
  ['UPDATE stores SET password = $2 WHERE store_id = $1', async ([storeId, password], ctx) => updateStore(ctx, storeId, { password })],
  ['SELECT store_name, logo_url, store_email, direct_prompt_enabled FROM stores WHERE store_id = $1', async ([storeId], ctx) => storeRow(ctx, storeId, ['store_name', 'logo_url', 'store_email', 'direct_prompt_enabled'])],
  ['UPDATE stores SET store_name = $1, logo_url = $2, store_email = $3, direct_prompt_enabled = $4 WHERE store_id = $5', async ([store_name, logo_url, store_email, direct_prompt_enabled, storeId], ctx) =>
    updateStore(ctx, storeId, { store_name, logo_url, store_email, direct_prompt_enabled })],
  ['UPDATE stores SET welcome_click_count = COALESCE(welcome_click_count, 0) + 1 WHERE store_id = $1', async ([storeId], ctx) => {
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, [{ $set: { welcome_click_count: { $add: [{ $ifNull: ['$welcome_click_count', 0] }, 1] } } }]);
    return L.affected(r.matchedCount);
  }],
  ['SELECT endpoint, keys, store_domain FROM subscriptions WHERE endpoint = $1 AND store_id = $2', async ([endpoint, storeId], ctx) => {
    const docs = await ctx.db.collection('subscriptions').find({ endpoint: String(endpoint), store_id: storeId }).toArray();
    return L.result(L.rows(docs, ['endpoint', 'keys', 'store_domain']));
  }],

  // ---- campaign clicks
  ['UPDATE campaigns SET clicks = COALESCE(clicks, 0) + 1 WHERE id = $1', async ([id], ctx) => {
    const r = await ctx.db.collection('campaigns').updateOne({ _id: L.toNum(id) }, [{ $set: { clicks: { $add: [{ $ifNull: ['$clicks', 0] }, 1] } } }]);
    return L.affected(r.matchedCount);
  }],
  ['INSERT INTO push_campaign_clicks (campaign_id, store_id) SELECT id, store_id FROM campaigns WHERE id = $1', async ([id], ctx) => {
    const camp = await ctx.db.collection('campaigns').findOne({ _id: L.toNum(id) }, { projection: { id: 1, store_id: 1 } });
    if (!camp) return L.affected(0);
    await L.insert(ctx, 'push_campaign_clicks', { campaign_id: camp.id, store_id: camp.store_id });
    return L.affected(1);
  }],

  // ---- SSO first open: create the store row, keep an existing name/password
  [`INSERT INTO stores (store_id, store_name, password) VALUES ($1, $1, $2) ON CONFLICT (store_id) DO UPDATE SET store_id = EXCLUDED.store_id RETURNING store_name`, async ([storeId, password], ctx) => {
    const coll = ctx.db.collection('stores');
    const existing = await coll.findOne({ store_id: storeId }, { projection: { store_name: 1 } });
    if (existing) return L.result([{ store_name: existing.store_name === undefined ? null : existing.store_name }]);
    try {
      const row = await L.insert(ctx, 'stores', { store_id: storeId, store_name: storeId, password });
      return L.result([{ store_name: row.store_name }]);
    } catch (e) {
      if (!e || e.code !== 11000) throw e;
      const again = await coll.findOne({ store_id: storeId }, { projection: { store_name: 1 } });
      return L.result(again ? [{ store_name: again.store_name }] : []);
    }
  }],

  // ---- stats
  ['SELECT COUNT(*) FROM subscriptions WHERE store_id = $1', async ([storeId], ctx) => {
    return L.result([{ count: await ctx.db.collection('subscriptions').countDocuments({ store_id: storeId }) }]);
  }],
  ['SELECT COUNT(*) AS total_campaigns, SUM(sent_count) AS total_impressions, SUM(revenue) AS total_revenue, SUM(clicks) AS total_clicks FROM campaigns WHERE store_id = $1', async ([storeId], ctx) => {
    const r = await ctx.db.collection('campaigns').aggregate([{ $match: { store_id: storeId } },
      { $group: { _id: null, total_campaigns: { $sum: 1 }, total_impressions: campaignSum('sent_count'), total_revenue: campaignSum('revenue'), total_clicks: campaignSum('clicks') } }]).toArray();
    const g = r[0];
    return L.result([g ? { total_campaigns: g.total_campaigns, total_impressions: g.total_impressions, total_revenue: g.total_revenue, total_clicks: g.total_clicks }
      : { total_campaigns: 0, total_impressions: null, total_revenue: null, total_clicks: null }]);
  }],
  ['SELECT COUNT(*) AS total_campaigns, SUM(sent_count) AS total_impressions FROM campaigns WHERE store_id = $1', async ([storeId], ctx) => {
    const r = await ctx.db.collection('campaigns').aggregate([{ $match: { store_id: storeId } }, { $group: { _id: null, total_campaigns: { $sum: 1 }, total_impressions: campaignSum('sent_count') } }]).toArray();
    return L.result([r[0] ? { total_campaigns: r[0].total_campaigns, total_impressions: r[0].total_impressions } : { total_campaigns: 0, total_impressions: null }]);
  }],
  [/^SELECT \* FROM campaigns WHERE store_id = \$1 ORDER BY created_at DESC LIMIT (\d+)$/, async ([storeId], ctx, m) => {
    const docs = await ctx.db.collection('campaigns').find({ store_id: storeId }).sort({ created_at: -1, _id: -1 }).limit(Number(m[1])).toArray();
    return L.result(L.rows(docs));
  }],

  // ---- subscribers page
  [`SELECT id, created_at AS "createdAt", last_seen_at AS "lastSeen", COALESCE(status, 'active') AS status, ${BROWSER_SQL} AS browser FROM subscriptions WHERE store_id = $1 ORDER BY created_at DESC NULLS LAST LIMIT 500`, async ([storeId], ctx) => {
    const docs = await ctx.db.collection('subscriptions').find({ store_id: storeId }, { projection: { id: 1, created_at: 1, last_seen_at: 1, status: 1, endpoint: 1 } }).sort({ created_at: -1 }).limit(500).toArray();
    // pg puts NULL created_at last; Mongo sorts nulls first on a descending sort.
    docs.sort((a, b) => (a.created_at ? 0 : 1) - (b.created_at ? 0 : 1));
    return L.result(docs.map((d) => ({ id: d.id, createdAt: d.created_at || null, lastSeen: d.last_seen_at || null, status: d.status || 'active', browser: L.browserOf(d.endpoint) })));
  }],
  [`SELECT COUNT(*)::int AS all_time, COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired')::int AS active, COUNT(*) FILTER (WHERE status = 'expired')::int AS expired, COUNT(*) FILTER (WHERE created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days')::int AS gain_7d, COUNT(*) FILTER (WHERE created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '14 days' AND created_at < (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days')::int AS gain_prev_7d, COUNT(*) FILTER (WHERE last_seen_at >= NOW() - INTERVAL '7 days' AND status IS DISTINCT FROM 'expired')::int AS active_7d, COUNT(*) FILTER (WHERE last_seen_at >= NOW() - INTERVAL '30 days' AND status IS DISTINCT FROM 'expired')::int AS active_30d, COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${BROWSER_SQL} = 'Chrome')::int AS chrome, COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${BROWSER_SQL} = 'Firefox')::int AS firefox, COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${BROWSER_SQL} = 'Safari')::int AS apple, COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${BROWSER_SQL} = 'Edge')::int AS edge, COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${BROWSER_SQL} = 'Other')::int AS other, (SELECT COUNT(DISTINCT endpoint) FROM push_carts WHERE store_id = $1 AND updated_at >= NOW() - INTERVAL '30 days')::int AS carts_30d, (SELECT COUNT(DISTINCT endpoint) FROM push_orders WHERE store_id = $1 AND created_at >= NOW() - INTERVAL '30 days')::int AS buyers_30d FROM subscriptions WHERE store_id = $1`,
    async ([storeId], ctx) => {
      const now = ctx.now, d7 = L.ago(7 * L.DAY, now), d14 = L.ago(14 * L.DAY, now), d30 = L.ago(30 * L.DAY, now);
      const cnt = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });
      const notExpired = { $ne: ['$status', 'expired'] };
      const seenSince = (d) => ({ $and: [{ $ne: ['$last_seen_at', null] }, { $gte: ['$last_seen_at', d] }] });
      const createdSince = (d) => ({ $and: [{ $ne: ['$created_at', null] }, { $gte: ['$created_at', d] }] });
      const browserIs = (b) => ({ $and: [notExpired, { $eq: [BROWSER_TITLE, b] }] });
      const r = await ctx.db.collection('subscriptions').aggregate([
        { $match: { store_id: storeId } },
        { $group: {
          _id: null, all_time: { $sum: 1 }, active: cnt(notExpired), expired: cnt({ $eq: ['$status', 'expired'] }),
          gain_7d: cnt(createdSince(d7)), gain_prev_7d: cnt({ $and: [createdSince(d14), { $lt: ['$created_at', d7] }] }),
          active_7d: cnt({ $and: [seenSince(d7), notExpired] }), active_30d: cnt({ $and: [seenSince(d30), notExpired] }),
          chrome: cnt(browserIs('Chrome')), firefox: cnt(browserIs('Firefox')), apple: cnt(browserIs('Safari')), edge: cnt(browserIs('Edge')), other: cnt(browserIs('Other')),
        } },
      ]).toArray();
      const g = r[0] || { all_time: 0, active: 0, expired: 0, gain_7d: 0, gain_prev_7d: 0, active_7d: 0, active_30d: 0, chrome: 0, firefox: 0, apple: 0, edge: 0, other: 0 };
      delete g._id;
      g.carts_30d = (await ctx.db.collection('push_carts').distinct('endpoint', { store_id: storeId, updated_at: { $gte: d30 } })).filter((e) => e !== null).length;
      g.buyers_30d = (await ctx.db.collection('push_orders').distinct('endpoint', { store_id: storeId, created_at: { $gte: d30 } })).filter((e) => e !== null).length;
      return L.result([g]);
    }],

  // ---- plan requests
  [`SELECT id, plan, note, created_at FROM plan_requests WHERE store_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`, async ([storeId], ctx) => {
    const docs = await ctx.db.collection('plan_requests').find({ store_id: storeId, status: 'pending' }).sort({ created_at: -1 }).limit(1).toArray();
    return L.result(L.rows(docs, ['id', 'plan', 'note', 'created_at']));
  }],
  ['UPDATE plan_requests SET plan = $1, note = $2, created_at = NOW() WHERE id = $3', async ([plan, note, id], ctx) => {
    const r = await ctx.db.collection('plan_requests').updateOne({ _id: L.toNum(id) }, { $set: { plan: String(plan), note: note === null || note === undefined ? null : String(note), created_at: new Date() } });
    return L.affected(r.matchedCount);
  }],
  ['INSERT INTO plan_requests (store_id, plan, note) VALUES ($1, $2, $3)', async ([store_id, plan, note], ctx) => {
    await L.insert(ctx, 'plan_requests', { store_id, plan, note });
    return L.affected(1);
  }],
  [`UPDATE plan_requests SET status = 'dismissed', resolved_at = NOW() WHERE store_id = $1 AND status = 'pending'`, async ([storeId], ctx) => {
    const r = await ctx.db.collection('plan_requests').updateMany({ store_id: storeId, status: 'pending' }, { $set: { status: 'dismissed', resolved_at: new Date() } });
    return L.affected(r.matchedCount);
  }],
  [`SELECT r.id, r.store_id, r.plan, r.note, r.created_at, s.store_name, s.store_email, s.monthly_limit FROM plan_requests r LEFT JOIN stores s ON s.store_id = r.store_id WHERE r.status = 'pending' ORDER BY r.created_at DESC LIMIT 200`, async (_, ctx) => {
    const reqs = await ctx.db.collection('plan_requests').find({ status: 'pending' }).sort({ created_at: -1 }).limit(200).toArray();
    const stores = await ctx.db.collection('stores').find({ store_id: { $in: [...new Set(reqs.map((r) => r.store_id))] } }, { projection: { store_id: 1, store_name: 1, store_email: 1, monthly_limit: 1 } }).toArray();
    const byId = new Map(stores.map((s) => [s.store_id, s]));
    return L.result(reqs.map((r) => { const s = byId.get(r.store_id) || {}; return { id: r.id, store_id: r.store_id, plan: r.plan, note: r.note, created_at: r.created_at, store_name: s.store_name ?? null, store_email: s.store_email ?? null, monthly_limit: s.monthly_limit ?? null }; }));
  }],
  [`SELECT store_id, plan FROM plan_requests WHERE id = $1 AND status = 'pending'`, async ([id], ctx) => {
    const doc = await ctx.db.collection('plan_requests').findOne({ _id: L.toNum(id), status: 'pending' });
    return L.result(doc ? [L.row(doc, ['store_id', 'plan'])] : []);
  }],
  [`UPDATE plan_requests SET status = $2, resolved_at = NOW() WHERE id = $1`, async ([id, status], ctx) => {
    const r = await ctx.db.collection('plan_requests').updateOne({ _id: L.toNum(id) }, { $set: { status: String(status), resolved_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  // ---- inbound consent
  ['SELECT secret FROM webhook_destinations WHERE id = $1 AND store_id = $2', async ([id, storeId], ctx) => {
    const doc = await ctx.db.collection('webhook_destinations').findOne({ _id: L.toNum(id), store_id: storeId }, { projection: { secret: 1 } });
    return L.result(doc ? [L.row(doc, ['secret'])] : []);
  }],
  [`UPDATE push_profiles SET attributes = attributes || jsonb_build_object('verified_at', NOW()::text, 'verified_via', $2::text), updated_at = NOW() WHERE id = $1`, async ([id, via], ctx) => {
    const now = new Date();
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: L.toNum(id) },
      [{ $set: { attributes: { $mergeObjects: [{ $ifNull: ['$attributes', {}] }, L.lit({ verified_at: now.toISOString(), verified_via: via === null || via === undefined ? null : String(via) })] }, updated_at: now } }]);
    return L.affected(r.matchedCount);
  }],

  // ---- checkouts webhook
  ['SELECT store_id FROM subscriptions WHERE store_domain = $1 LIMIT 1', async ([domain], ctx) => {
    const doc = await ctx.db.collection('subscriptions').findOne({ store_domain: String(domain) }, { projection: { store_id: 1 } });
    return L.result(doc ? [L.row(doc, ['store_id'])] : []);
  }],
  [`INSERT INTO abandoned_checkouts (store_id, checkout_id, token, cart_url, email, phone, profile_id, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (checkout_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, cart_url = COALESCE(EXCLUDED.cart_url, abandoned_checkouts.cart_url), email = COALESCE(EXCLUDED.email, abandoned_checkouts.email), phone = COALESCE(EXCLUDED.phone, abandoned_checkouts.phone), profile_id = COALESCE(EXCLUDED.profile_id, abandoned_checkouts.profile_id), token = COALESCE(EXCLUDED.token, abandoned_checkouts.token)`,
    async ([store_id, checkout_id, token, cart_url, email, phone, profile_id, updated_at], ctx) => {
      const coll = ctx.db.collection('abandoned_checkouts');
      const set = { updated_at: L.toDate(updated_at) };
      for (const [k, v] of Object.entries({ cart_url, email, phone, token })) if (v !== null && v !== undefined) set[k] = String(v);
      if (profile_id !== null && profile_id !== undefined) set.profile_id = L.toNum(profile_id);
      const r = await coll.updateOne({ checkout_id: String(checkout_id) }, { $set: set });
      if (r.matchedCount) return L.affected(1);
      const doc = { store_id, checkout_id: String(checkout_id), token: token === undefined ? null : token, cart_url: cart_url === undefined ? null : cart_url, email: email === undefined ? null : email,
        phone: phone === undefined ? null : phone, profile_id: profile_id === null || profile_id === undefined ? null : L.toNum(profile_id), updated_at: L.toDate(updated_at),
        reminder_1_sent: false, reminder_2_sent: false, reminder_3_sent: false };
      try { await L.insert(ctx, 'abandoned_checkouts', doc); return L.affected(1); }
      catch (e) { if (!e || e.code !== 11000) throw e; await coll.updateOne({ checkout_id: String(checkout_id) }, { $set: set }); return L.affected(1); }
    }],

  // ---- campaigns
  [`INSERT INTO campaigns (store_id, title, message, url, image, icon, status, type, scheduled_at, expiry_at, buttons, segment, sent_count, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, NOW()) RETURNING *`,
    async ([store_id, title, message, url, image, icon, status, type, scheduled_at, expiry_at, buttons, segment], ctx) => {
      const row = await L.insert(ctx, 'campaigns', { store_id, title, message, url, image, icon, status, type, scheduled_at, expiry_at, buttons, segment, sent_count: 0, created_at: new Date() });
      return L.result([row]);
    }],
  [`UPDATE campaigns SET status = 'cancelled' WHERE id = $1 AND store_id = $2 AND status = 'scheduled' RETURNING id`, async ([id, storeId], ctx) => {
    const doc = await ctx.db.collection('campaigns').findOneAndUpdate({ _id: L.toNum(id), store_id: storeId, status: 'scheduled' }, { $set: { status: 'cancelled' } }, { returnDocument: 'after' });
    return L.result(doc ? [{ id: doc.id }] : []);
  }],

  // ---- super admin
  [`SELECT id, store_id, store_name, created_at, store_email, monthly_limit, plan_key, trial_started_at, trial_ends_at, trial_extended_at, plan_prompts, billing_subscription_id, billing_status, billing_interval, billing_period_end, billing_test, plan_manual FROM stores ORDER BY created_at DESC`, async (_, ctx) => {
    const docs = await ctx.db.collection('stores').find({}).sort({ created_at: -1 }).toArray();
    return L.result(L.rows(docs, ['id', 'store_id', 'store_name', 'created_at', 'store_email', 'monthly_limit', 'plan_key', 'trial_started_at', 'trial_ends_at', 'trial_extended_at', 'plan_prompts', 'billing_subscription_id', 'billing_status', 'billing_interval', 'billing_period_end', 'billing_test', 'plan_manual']));
  }],
  ['SELECT 1 FROM stores WHERE store_id = $1', async ([storeId], ctx) => {
    const doc = await ctx.db.collection('stores').findOne({ store_id: storeId }, { projection: { _id: 1 } });
    return L.result(doc ? [{ '?column?': 1 }] : []);
  }],
  ['UPDATE stores SET monthly_limit = $2 WHERE store_id = $1', async ([storeId, limit], ctx) => updateStore(ctx, storeId, { monthly_limit: limit })],
  ['UPDATE stores SET monthly_limit = $1 WHERE store_id = $2', async ([limit, storeId], ctx) => updateStore(ctx, storeId, { monthly_limit: limit })],
  [`UPDATE stores SET trial_started_at = COALESCE(trial_started_at, NOW()), trial_ends_at = NOW() WHERE store_id = $1`, async ([storeId], ctx) => {
    const now = new Date();
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, [{ $set: { trial_started_at: { $ifNull: ['$trial_started_at', L.lit(now)] }, trial_ends_at: L.lit(now) } }]);
    return L.affected(r.matchedCount);
  }],
  [`UPDATE stores SET trial_started_at = COALESCE(trial_started_at, NOW()), trial_ends_at = GREATEST(COALESCE(trial_ends_at, NOW()), NOW()) + ($2 || ' days')::interval, trial_extended_at = NOW() WHERE store_id = $1`, async ([storeId, days], ctx) => {
    const now = new Date();
    const ms = Number(days) * L.DAY;
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, [{ $set: {
      trial_started_at: { $ifNull: ['$trial_started_at', L.lit(now)] },
      trial_ends_at: { $add: [{ $max: [{ $ifNull: ['$trial_ends_at', L.lit(now)] }, L.lit(now)] }, ms] },
      trial_extended_at: L.lit(now),
    } }]);
    return L.affected(r.matchedCount);
  }],
  [`UPDATE stores SET trial_started_at = NOW(), trial_ends_at = NOW() + ($2 || ' days')::interval, trial_extended_at = NULL, plan_prompts = COALESCE(plan_prompts, '{}'::jsonb) - 'trial_ended_seen_at' - 'limit_seen_period' WHERE store_id = $1`, async ([storeId, days], ctx) => {
    const now = new Date();
    const r = await ctx.db.collection('stores').updateOne({ store_id: storeId }, [
      { $set: { trial_started_at: L.lit(now), trial_ends_at: L.lit(L.addDays(now, days)), trial_extended_at: null, plan_prompts: { $ifNull: ['$plan_prompts', {}] } } },
      { $unset: ['plan_prompts.trial_ended_seen_at', 'plan_prompts.limit_seen_period'] },
    ]);
    return L.affected(r.matchedCount);
  }],
  ['DELETE FROM campaigns WHERE store_id = $1', async ([storeId], ctx) => L.affected((await ctx.db.collection('campaigns').deleteMany({ store_id: storeId })).deletedCount)],
  ['DELETE FROM subscriptions WHERE store_id = $1', async ([storeId], ctx) => L.affected((await ctx.db.collection('subscriptions').deleteMany({ store_id: storeId })).deletedCount)],
  ['DELETE FROM stores WHERE store_id = $1', async ([storeId], ctx) => L.affected((await ctx.db.collection('stores').deleteMany({ store_id: storeId })).deletedCount)],
  [`SELECT key, value, updated_at FROM push_system_state ORDER BY updated_at DESC LIMIT 20`, async (_, ctx) => {
    const docs = await ctx.db.collection('push_system_state').find({}).sort({ updated_at: -1 }).limit(20).toArray();
    return L.result(L.rows(docs, ['key', 'value', 'updated_at']));
  }],
  [`SELECT store_id, status, COUNT(*)::int AS n FROM push_carts GROUP BY store_id, status ORDER BY store_id`, async (_, ctx) => {
    const r = await ctx.db.collection('push_carts').aggregate([{ $group: { _id: { store_id: '$store_id', status: '$status' }, n: { $sum: 1 } } }, { $sort: { '_id.store_id': 1, '_id.status': 1 } }]).toArray();
    return L.result(r.map((g) => ({ store_id: g._id.store_id, status: g._id.status, n: g.n })));
  }],
];
