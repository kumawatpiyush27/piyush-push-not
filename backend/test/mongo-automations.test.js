'use strict';
// Runs automations.js against the Mongo backend (local mongod with the Neon
// backup restored: see scripts/restore-backup-to-mongo.js). Skips when the
// test database is not reachable.
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';
process.env.LINK_SIGNING_SECRET = process.env.LINK_SIGNING_SECRET || 'test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongo = require('../mongo');
const L = require('../mongo/lib');
const automations = require('../automations');

const STORE = '__mtest_automations';
const EP1 = 'https://fcm.googleapis.com/fcm/send/__mtest_ep1';
const EP2 = 'https://updates.push.services.mozilla.com/wpush/v2/__mtest_ep2';
const db = mongo.createPool();
let raw, ctx;

async function cleanup() {
  await raw.collection('stores').deleteMany({ store_id: STORE });
  await raw.collection('subscriptions').deleteMany({ store_id: STORE });
  await raw.collection('push_carts').deleteMany({ store_id: STORE });
  await raw.collection('push_product_views').deleteMany({ store_id: STORE });
  await raw.collection('push_automation_log').deleteMany({ store_id: STORE });
  await raw.collection('push_system_state').deleteMany({ _id: `last_run:${STORE}` });
  await raw.collection('campaigns').deleteMany({ store_id: STORE });
}

test.before(async () => {
  raw = await mongo.getDb();
  ctx = { db: raw, nextId: (t) => mongo.nextId(raw, t) };
  await cleanup();
});
test.after(async () => { await cleanup(); await db.end(); });

test('loadStore / countSegments / activeSubscriptions on real data', async () => {
  const [top] = await raw.collection('subscriptions').aggregate([{ $match: { store_id: { $ne: null } } }, { $group: { _id: '$store_id', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 1 }]).toArray();
  const storeId = top._id;
  const store = await automations.loadStore(db, storeId);
  assert.ok(store && store.store_id === storeId);
  assert.equal(store._id, undefined);

  const segs = await automations.countSegments(db, storeId);
  assert.equal(segs.length, Object.keys(automations.SEGMENTS).length);
  const all = segs.find((s) => s.key === 'all');
  assert.ok(Number.isInteger(all.count) && all.count > 0);
  const browsers = ['chrome', 'safari', 'firefox', 'edge'].reduce((n, k) => n + segs.find((s) => s.key === k).count, 0);
  assert.ok(browsers <= all.count);

  for (const key of Object.keys(automations.SEGMENTS)) {
    const subs = await automations.activeSubscriptions(db, storeId, key);
    assert.ok(Array.isArray(subs));
    assert.equal(subs.length, segs.find((s) => s.key === key).count, `segment ${key} count matches`);
    if (subs.length) { assert.ok(subs[0].endpoint); assert.equal(subs[0]._id, undefined); }
  }
  await assert.rejects(() => automations.activeSubscriptions(db, storeId, 'nope'), /Unknown segment/);
});

test('getDashboard on a real store', async () => {
  const [top] = await raw.collection('push_automation_log').aggregate([{ $group: { _id: '$store_id', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 1 }]).toArray();
  const data = await automations.getDashboard(db, top._id);
  assert.ok(data && data.automations && data.health && data.stats);
  assert.ok(typeof data.health.subscribers === 'number');
  assert.ok(typeof data.stats.welcome.sent === 'number');
  assert.ok(typeof data.currency === 'string');
  // pg-side cross-check: sent count per automation equals a direct count
  for (const [k, v] of Object.entries(data.stats)) {
    if (k === 'welcome') continue;
    const n = await raw.collection('push_automation_log').countDocuments({ store_id: top._id, automation: k, status: 'sent', sent_at: { $gte: new Date(Date.now() - 30 * 864e5) } });
    assert.equal(v.sent, n, `stats.${k}.sent`);
  }
});

test('saveAutomation + runAutomations on a synthetic store', async () => {
  const now = new Date();
  await L.insert(ctx, 'stores', { store_id: STORE, store_name: 'Test store', password: 'x', welcome_enabled: true, welcome_title: 'Hi {store_name}', welcome_body: 'Welcome' });

  const cart = await automations.saveAutomation(db, STORE, 'abandoned_cart', {
    enabled: true,
    steps: [{ enabled: true, delay_minutes: 60, title: 'Left {product_name}', body: 'Cart {cart_total}', button: 'Go' }],
  });
  assert.equal(cart.ok, true, JSON.stringify(cart.errors));
  const browse = await automations.saveAutomation(db, STORE, 'browse_abandonment', { enabled: true, delay_minutes: 120, title: 'Still {product_name}?', body: 'Look again', button: 'View' });
  assert.equal(browse.ok, true, JSON.stringify(browse.errors));
  const bad = await automations.saveAutomation(db, STORE, 'abandoned_cart', { enabled: true, steps: [{ enabled: true, delay_minutes: 1, title: 'x', body: 'y' }] });
  assert.equal(bad.ok, false);

  const stored = await raw.collection('stores').findOne({ store_id: STORE });
  assert.equal(typeof stored.automation_settings, 'object');
  assert.equal(stored.automation_settings.abandoned_cart.enabled, true);
  assert.equal(stored.abandoned_enabled, true);
  assert.equal(automations.normalizeSettings(stored).browse_abandonment.delay_minutes, 120);

  const keys = { p256dh: 'k', auth: 'a' };
  await L.insert(ctx, 'subscriptions', { endpoint: EP1, keys, store_id: STORE, store_domain: 'mtest.myshopify.com', created_at: new Date(now - 10 * 60e3) });
  await L.insert(ctx, 'subscriptions', { endpoint: EP2, keys, store_id: STORE, store_domain: 'mtest.myshopify.com', created_at: new Date(now - 3 * 3600e3) });
  await L.insert(ctx, 'push_carts', { store_id: STORE, endpoint: EP1, cart_token: '__mtest_cart', store_domain: 'mtest.myshopify.com', item_count: 1, total_price: 499, currency: 'INR', items: [{ product_title: 'Shoe', title: 'Shoe', image: '', quantity: 1 }], updated_at: new Date(now - 2 * 3600e3), created_at: new Date(now - 2 * 3600e3) });
  await L.insert(ctx, 'push_product_views', { store_id: STORE, endpoint: EP2, product_id: '__mtest_p1', store_domain: 'mtest.myshopify.com', product: { title: 'Shoe', url: '/products/shoe', image: '' }, viewed_at: new Date(now - 3 * 3600e3) });

  const sent = [];
  const webPush = { sendNotification: async (s, body) => { sent.push({ endpoint: s.endpoint, payload: JSON.parse(body) }); } };
  const summary = await automations.runAutomations({ db, webPush, onlyStore: STORE, budget: 50 });
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.welcome, 2, 'welcome catch-up for both subscribers');
  assert.equal(summary.abandoned, 1);
  assert.equal(summary.browse, 1);
  assert.equal(summary.stores, 1);
  assert.equal(sent.length, 4);

  const logs = await raw.collection('push_automation_log').find({ store_id: STORE }).toArray();
  assert.equal(logs.length, 4);
  assert.ok(logs.every((l) => l.status === 'sent' && typeof l.id === 'number' && l.sent_at instanceof Date));
  const cartRow = await raw.collection('push_carts').findOne({ store_id: STORE });
  assert.equal(cartRow.steps_sent, 1);
  assert.ok(cartRow.last_sent_at instanceof Date);
  const view = await raw.collection('push_product_views').findOne({ store_id: STORE });
  assert.ok(view.notified_at instanceof Date);
  const store2 = await raw.collection('stores').findOne({ store_id: STORE });
  assert.equal(store2.welcome_sent_count, 2);
  const state = await raw.collection('push_system_state').findOne({ _id: `last_run:${STORE}` });
  assert.ok(state && state.value && state.value.welcome === 2);

  // Second run: nothing new to send (welcome delivered, cart step 1 sent, view notified).
  const again = await automations.runAutomations({ db, webPush, onlyStore: STORE, budget: 50 });
  assert.deepEqual(again.errors, []);
  assert.equal(again.welcome + again.abandoned + again.browse, 0);

  // Dashboard on the synthetic store
  const dash = await automations.getDashboard(db, STORE);
  assert.equal(dash.stats.abandoned_cart.sent, 1);
  assert.equal(dash.stats.welcome.sent, 2);
  assert.equal(dash.stats.welcome.sent_all_time, 2);
  assert.equal(dash.health.subscribers, 2);
  assert.equal(dash.health.open_carts, 1);
  assert.equal(dash.health.product_views_7d, 1);
  assert.equal(dash.currency, 'INR');

  // Click on the cart reminder marks the log and the cart.
  const cartLog = logs.find((l) => l.automation === 'abandoned_cart');
  const click = await automations.recordClick(db, cartLog.id);
  assert.equal(click.automation, 'abandoned_cart');
  assert.equal(click.ref_id, String(cartRow.id));
  const cartAfter = await raw.collection('push_carts').findOne({ _id: cartRow._id });
  assert.ok(cartAfter.clicked_at instanceof Date);
  const logAfter = await raw.collection('push_automation_log').findOne({ _id: cartLog._id });
  assert.ok(logAfter.clicked_at instanceof Date);
  const dash2 = await automations.getDashboard(db, STORE);
  assert.equal(dash2.stats.abandoned_cart.clicks, 1);
});

test('scheduled campaign claim and send', async () => {
  const now = new Date();
  await L.insert(ctx, 'campaigns', { store_id: STORE, title: 'Sale', message: 'Now', url: 'https://mtest.myshopify.com/', status: 'scheduled', type: 'regular', scheduled_at: new Date(now - 60e3), segment: 'all', sent_count: 0 });
  await L.insert(ctx, 'campaigns', { store_id: STORE, title: 'Old', message: 'Late', status: 'scheduled', type: 'regular', scheduled_at: new Date(now - 30 * 3600e3), segment: 'all', sent_count: 0 });
  const sent = [];
  const webPush = { sendNotification: async (s) => { sent.push(s.endpoint); } };
  const summary = await automations.runAutomations({ db, webPush, onlyStore: STORE, budget: 50 });
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.missedCampaigns, 1);
  assert.equal(summary.scheduledCampaigns, 1);
  assert.equal(summary.campaignPushes, 2);
  const camps = await raw.collection('campaigns').find({ store_id: STORE }).toArray();
  assert.deepEqual(camps.map((c) => c.status).sort(), ['missed', 'sent']);
  assert.equal(camps.find((c) => c.title === 'Sale').sent_count, 2);
});

test('expired push endpoint is marked and excluded', async () => {
  const webPush = { sendNotification: async () => { const e = new Error('gone'); e.statusCode = 410; throw e; } };
  const r = await automations.sendPush(db, webPush, { endpoint: EP2, keys: {} }, { title: 't' }, automations.vapidOptions({}));
  assert.equal(r.expired, true);
  const s = await raw.collection('subscriptions').findOne({ endpoint: EP2 });
  assert.equal(s.status, 'expired');
  assert.ok(s.expired_at instanceof Date);
  const active = await automations.activeSubscriptions(db, STORE, 'all');
  assert.deepEqual(active.map((x) => x.endpoint), [EP1]);
});
