'use strict';
// Boots the real Express app on the MongoDB backend (local test database) and
// calls the HTTP routes the dashboards, storefront and webhooks use. Nothing
// external is contacted: no push is sent (campaigns are only scheduled, the cron
// is not run) and no Shopify/Remix call is made.
//
//   node scripts/mongo-smoke.js [mongodb-uri]      (default: local test db)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.argv[2] || 'mongodb://127.0.0.1:27099/retner_push_test';
delete process.env.DATABASE_URL; // the Postgres pool must never be touched here
process.env.NODE_ENV = 'production';
// Local-only fallbacks so the auth paths work without the production secrets.
for (const [k, v] of [['SESSION_SECRET', 'smoke-session-secret-0123456789'], ['SUPER_ADMIN_PASSWORD', 'smoke-super-password-123'], ['SHOPIFY_API_SECRET', 'smoke-shopify-secret'], ['CRON_SECRET', 'smoke-cron-secret']]) {
  if (!process.env[k] || process.env[k].length < 12) process.env[k] = v;
}
if (/mongodb\.net/.test(process.env.MONGODB_URI) && !process.argv.includes('--atlas')) { console.error('refusing an Atlas URI without --atlas'); process.exit(2); }
// Against Atlas the contacts routes of the real store are skipped: they run a
// 500-subscriber profile backfill (~2000 round trips), covered by the local run.
const skipHeavy = process.argv.includes('--atlas');

const crypto = require('crypto');
const app = require('../server');
const auth = require('../auth');
const automations = require('../automations');
const mongo = require('../mongo');

let base, failed = 0, passed = 0;
const ok = (name, cond, extra) => { if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); } };
async function call(method, path, { body, token, raw, headers } = {}) {
  const h = Object.assign({}, headers || {});
  if (token) h.Authorization = 'Bearer ' + token;
  let payload;
  if (raw !== undefined) { payload = raw; }
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}
const hmac = (body) => crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET || '').update(body).digest('base64');

(async () => {
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  const db = await mongo.getDb();
  const T = '__smoke_store';

  // A real store with data, for the read-only dashboard routes.
  const top = await db.collection('subscriptions').aggregate([{ $group: { _id: '$store_id', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 1 }]).toArray();
  const real = top[0]._id;
  console.log(`Mongo smoke against ${process.env.MONGODB_URI.replace(/\/\/.*@/, '//***@')}; real store: ${real}`);
  const token = auth.issueStoreToken(real);

  let r = await call('GET', '/');
  ok('GET /', r.status === 200 && r.json && r.json.status === 'running');
  r = await call('GET', `/apps/push/config?shop=${real}.myshopify.com`);
  ok('storefront config', r.status === 200 && r.json.success === true && typeof r.json.direct_prompt_enabled === 'boolean', r.text.slice(0, 100));
  r = await call('POST', '/store-login', { body: { storeId: real, password: 'definitely-wrong' } });
  ok('store-login wrong password → 401', r.status === 401);
  r = await call('GET', '/my-store/stats');
  ok('my-store without token → 401', r.status === 401);

  for (const path of ['/my-store/stats', '/my-store/campaigns', '/my-store/subscribers', '/my-store/segments', '/my-store/usage', '/my-store/plan', '/my-store/popup', '/my-store/entitlements',
    '/my-store/analytics?days=30&tz=Asia/Kolkata', '/my-store/carts?status=open', '/my-store/events?type=all', '/my-store/automations', '/my-store/webhooks', '/my-store/media', '/my-store/details',
    '/my-store/tips?surface=home&n=3', '/my-store/rewards/pending', '/my-store/contacts?limit=5', '/my-store/contacts.csv'].filter((p) => !(skipHeavy && p.includes('/contacts')))) {
    r = await call('GET', path, { token });
    const body = r.json || {};
    ok(`GET ${path}`, r.status === 200 && (path.endsWith('.csv') ? r.text.startsWith('contact_id') : body.success !== false && !body.error), `${r.status} ${r.text.slice(0, 160)}`);
  }
  r = await call('GET', '/my-store/stats', { token });
  ok('stats numbers', r.json && r.json.subscribers > 0 && typeof r.json.campaigns === 'number' && r.json.usage && typeof r.json.usage.used === 'number', JSON.stringify(r.json).slice(0, 200));
  r = await call('GET', '/my-store/subscribers', { token });
  ok('subscribers list + breakdown', r.json && r.json.subscribers.length > 0 && r.json.breakdown.all_time === r.json.total && r.json.subscribers[0].browser, JSON.stringify(r.json && r.json.breakdown));
  if (!skipHeavy) {
    r = await call('GET', '/my-store/contacts?limit=5', { token });
    const firstContact = r.json && r.json.contacts && r.json.contacts[0];
    ok('contacts page', !!firstContact && r.json.counts && typeof r.json.counts.total === 'number');
    if (firstContact) { r = await call('GET', `/my-store/contacts/${firstContact.id}`, { token }); ok('contact detail', r.status === 200 && r.json.contact && Array.isArray(r.json.devices) && Array.isArray(r.json.consents), r.text.slice(0, 160)); }
  }

  // Writes on a synthetic store.
  await db.collection('stores').deleteMany({ store_id: T });
  const sso = auth.issueStoreToken(T);
  r = await call('GET', '/my-store/details', { token: sso });
  ok('unknown store details → not found', r.json && r.json.success === false);
  // Create the store the way the SSO open does (same SQL as /store-admin).
  await db.collection('stores').deleteMany({ store_id: T });
  const pool = mongo.createPool();
  await pool.query(`INSERT INTO stores (store_id, store_name, password) VALUES ($1, $1, $2) ON CONFLICT (store_id) DO UPDATE SET store_id = EXCLUDED.store_id RETURNING store_name`, [T, auth.SSO_MANAGED]);
  r = await call('POST', '/my-store/update-settings', { token: sso, body: { storeName: 'Smoke Store', storeEmail: 'smoke@example.com', directPromptEnabled: true } });
  ok('update-settings', r.json && r.json.success === true, r.text);
  r = await call('GET', '/my-store/details', { token: sso });
  ok('details after update', r.json && r.json.store && r.json.store.store_name === 'Smoke Store' && r.json.store.direct_prompt_enabled === true, r.text);
  r = await call('POST', '/my-store/set-password', { token: sso, body: { password: 'SmokeTest#12345' } });
  ok('set-password', r.json && r.json.success === true, r.text);
  r = await call('POST', '/store-login', { body: { storeId: T, password: 'SmokeTest#12345' } });
  ok('store-login with the new password', r.status === 200 && r.json.success === true && r.json.store.token, r.text);
  r = await call('GET', '/my-store/entitlements', { token: sso });
  ok('entitlements starts the trial', r.json && r.json.entitlements && r.json.entitlements.trial && r.json.entitlements.trial.active === true, r.text.slice(0, 200));
  r = await call('POST', '/my-store/prompts/dismiss', { token: sso, body: { key: 'tour' } });
  ok('prompt dismiss', r.json && r.json.success === true && r.json.entitlements.prompts, r.text.slice(0, 200));
  r = await call('POST', '/my-store/automations', { token: sso, body: { automation: 'welcome', config: { enabled: true, title: 'Hi {store_name}', body: 'Welcome aboard' } } });
  ok('save welcome automation', r.json && r.json.success === true, r.text);
  r = await call('POST', '/my-store/automations', { token: sso, body: { automation: 'winback', config: { enabled: true, inactive_days: 30, title: 'Miss you', body: 'Come back', button: 'Shop', discount_code: '' } } });
  ok('save winback automation', r.json && r.json.success === true, r.text);
  r = await call('GET', '/my-store/automations', { token: sso });
  ok('automations dashboard', r.json && r.json.automations.welcome.enabled === true && r.json.automations.winback.enabled === true && r.json.health, r.text.slice(0, 200));
  r = await call('POST', '/my-store/popup', { token: sso, body: { push: { title: 'Smoke title' } } });
  ok('popup save', r.json && r.json.success === true && r.json.push.title === 'Smoke title', r.text.slice(0, 200));
  const later = new Date(Date.now() + 3600e3).toISOString();
  r = await call('POST', '/my-store/broadcast', { token: sso, body: { title: 'Scheduled smoke', message: 'never sent', url: 'https://example.com/x', schedule: 'later', scheduledAt: later } });
  ok('schedule a campaign', r.json && r.json.success === true && r.json.status === 'scheduled' && r.json.id, r.text);
  const campId = r.json && r.json.id;
  r = await call('GET', '/my-store/campaigns', { token: sso });
  ok('campaign listed', r.json && r.json.campaigns.some((c) => c.id === campId && c.status === 'scheduled'));
  r = await call('POST', `/my-store/campaigns/${campId}/cancel`, { token: sso });
  ok('cancel campaign', r.json && r.json.success === true, r.text);
  r = await call('POST', `/my-store/campaigns/${campId}/cancel`, { token: sso });
  ok('cancel again → 409', r.status === 409);
  r = await call('POST', '/my-store/upgrade-request', { token: sso, body: { plan: 'growth', note: 'smoke' } });
  ok('upgrade request', r.json && r.json.success === true && r.json.request && r.json.request.plan === 'growth', r.text.slice(0, 200));
  r = await call('POST', '/my-store/webhooks', { token: sso, body: { name: 'Smoke hook', url: 'https://example.com/hook', events: ['lead.captured'] } });
  ok('create webhook destination', r.json && r.json.success === true && r.json.destination.secret.startsWith('whsec_'), r.text.slice(0, 200));
  const destId = r.json && r.json.destination && r.json.destination.id;
  r = await call('DELETE', `/my-store/webhooks/${destId}`, { token: sso });
  ok('delete webhook destination', r.json && r.json.deleted === true, r.text);

  // Storefront + webhooks.
  const endpoint = 'https://fcm.googleapis.com/fcm/send/__smoke_' + crypto.randomBytes(6).toString('hex');
  r = await call('POST', '/subscribe', { body: { endpoint, keys: { p256dh: 'x', auth: 'y' }, storeId: T, storeDomain: `${T}.myshopify.com`, cartToken: 'smoke-cart-1' } });
  ok('legacy subscribe', r.json && r.json.success === true, r.text);
  r = await call('POST', '/apps/push/link-cart', { body: { endpoint, cartToken: 'smoke-cart-2', customerId: 42 } });
  ok('link-cart', r.json && r.json.success === true, r.text);
  const sub = await db.collection('subscriptions').findOne({ endpoint });
  ok('subscription stored with cart + customer', !!sub && sub.cart_token === 'smoke-cart-2' && sub.customer_id === '42' && sub.last_seen_at instanceof Date);
  r = await call('POST', '/my-store/identify', { token: sso, body: { endpoint, customer_id: '42' } });
  ok('identify creates a contact', r.json && r.json.success === true && r.json.contact_id, r.text);
  const checkoutBody = JSON.stringify({ id: 9001, updated_at: new Date().toISOString(), abandoned_checkout_url: 'https://example.com/c', email: 'smoke@example.com', cart_token: 'smoke-cart-2' });
  r = await call('POST', '/webhooks/shopify/checkouts', { raw: checkoutBody, headers: { 'Content-Type': 'application/json', 'X-Shopify-Hmac-Sha256': hmac(checkoutBody), 'X-Shopify-Shop-Domain': `${T}.myshopify.com` } });
  ok('checkout webhook', r.status === 200 && (await db.collection('abandoned_checkouts').countDocuments({ checkout_id: '9001', store_id: T })) === 1, r.text);
  const orderBody = JSON.stringify({ id: 9002, total_price: '150.00', currency: 'INR', email: 'smoke@example.com', cart_token: 'smoke-cart-2', line_items: [{ quantity: 1 }], customer: { id: 42, first_name: 'Smoke' } });
  r = await call('POST', '/webhooks/shopify/order', { raw: orderBody, headers: { 'Content-Type': 'application/json', 'X-Shopify-Hmac-Sha256': hmac(orderBody), 'X-Shopify-Shop-Domain': `${T}.myshopify.com` } });
  const prof = await db.collection('push_profiles').findOne({ store_id: T, customer_id: '42' });
  ok('order webhook → profile updated', r.status === 200 && prof && prof.orders_count === 1 && prof.email === 'smoke@example.com', r.text + ' ' + JSON.stringify(prof && { o: prof.orders_count, e: prof.email }));
  r = await call('POST', '/webhooks/shopify/order', { raw: orderBody, headers: { 'Content-Type': 'application/json', 'X-Shopify-Hmac-Sha256': 'bad' } });
  ok('order webhook bad HMAC → 400', r.status === 400);
  r = await call('GET', '/apps/push/withdraw?shop=x');
  ok('withdraw page unsigned → 401', r.status === 401);

  // Click tracking (signed links) and media.
  const camp = await db.collection('campaigns').findOne({ _id: campId });
  const clickUrl = automations.campaignClickUrl(campId, 'https://example.com/landing');
  r = await call('GET', clickUrl.replace(/^https?:\/\/[^/]+/, ''));
  // The route counts the click after redirecting (fire-and-forget): poll up to 5 s.
  let after, clickRows = 0;
  for (let i = 0; i < 25; i++) {
    await new Promise((res) => setTimeout(res, 200));
    after = await db.collection('campaigns').findOne({ _id: campId });
    clickRows = await db.collection('push_campaign_clicks').countDocuments({ campaign_id: campId });
    if (after && after.clicks === (camp.clicks || 0) + 1 && clickRows === 1) break;
  }
  ok('campaign click → redirect + counted', r.status === 302 && after.clicks === (camp.clicks || 0) + 1 && clickRows === 1, `${r.status} clicks=${after.clicks} rows=${clickRows}`);
  const media = await db.collection('push_media').findOne({});
  if (media) { r = await call('GET', `/m/${media.id}.${media.mime.split('/')[1].replace('jpeg', 'jpg')}`); ok('media served', r.status === 200 && r.headers.get('content-type') === media.mime && r.text.length > 100, `${r.status}`); }

  // Super admin.
  r = await call('POST', '/api/super/login', { body: { pass: process.env.SUPER_ADMIN_PASSWORD } });
  const su = r.json && r.json.token;
  ok('super login', !!su);
  if (su) {
    r = await call('GET', '/api/super/stores', { token: su });
    ok('super stores', r.json && r.json.stores.length >= 25 && r.json.stores.every((s) => s.usage && s.plan), r.text.slice(0, 200));
    r = await call('GET', '/api/super/plan-requests', { token: su });
    ok('super plan requests', r.json && r.json.requests.some((q) => q.store_id === T), r.text.slice(0, 200));
    const req = r.json.requests.find((q) => q.store_id === T);
    r = await call('POST', `/api/super/plan-requests/${req.id}/resolve`, { token: su, body: { limit: 60000 } });
    ok('resolve plan request', r.json && r.json.success === true, r.text);
    const st = await db.collection('stores').findOne({ store_id: T });
    ok('plan applied', st.plan_key === 'growth' && st.monthly_limit === 60000, JSON.stringify({ p: st.plan_key, l: st.monthly_limit }));
    r = await call('POST', '/api/super/trial', { token: su, body: { store_id: T, action: 'extend', days: 3 } });
    ok('trial extend', r.json && r.json.success === true, r.text);
    r = await call('GET', '/api/super/tips', { token: su });
    ok('super tips', r.json && r.json.tips.length >= 60);
    r = await call('GET', '/api/debug-data', { token: su });
    ok('debug data', r.json && Array.isArray(r.json.state) && Array.isArray(r.json.carts));
  }

  // Clean up the synthetic store (only __smoke_ data).
  for (const c of ['stores', 'campaigns', 'push_campaign_clicks', 'subscriptions', 'push_profiles', 'push_profile_events', 'consent_events', 'abandoned_checkouts', 'plan_requests', 'webhook_destinations', 'webhook_deliveries', 'webhook_events', 'push_orders', 'tip_events', 'lead_rewards', 'webhook_intent_log']) {
    await db.collection(c).deleteMany({ store_id: T });
  }
  await db.collection('subscriptions').deleteMany({ endpoint: { $regex: '^https://fcm.googleapis.com/fcm/send/__smoke_' } });
  await db.collection('push_system_state').deleteMany({ _id: { $regex: '__smoke_' } });

  server.close();
  await pool.end();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('SMOKE ERROR:', e); process.exit(1); });
