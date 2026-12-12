'use strict';
// analytics.js on the Mongo backend, against the local test database
// (127.0.0.1:27099), on a store seeded by test/fixtures/mongo-seed.js.
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const mongo = require('../mongo');
const L = require('../mongo/lib');
const analytics = require('../analytics');
const seed = require('./fixtures/mongo-seed');

const db = mongo.createPool();
let storeId, raw;

before(async () => {
  raw = await mongo.getDb();
  // Seeded store (no dependency on a restored production export).
  storeId = '__seed_analytics';
  await seed.dropStore(raw, storeId);
  await seed.seedStore({ db: raw, nextId: (t) => mongo.nextId(raw, t) }, storeId);
  assert.ok(await raw.collection('push_carts').countDocuments({ store_id: storeId }) > 0, 'store has carts');
});
after(async () => { await seed.dropStore(raw, storeId); await db.end(); });

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

test('getAnalytics: series, totals, automations, campaigns, funnel', async () => {
  const a = await analytics.getAnalytics(db, storeId, { days: 30, tz: 'Asia/Kolkata' });
  assert.strictEqual(a.days, 30);
  assert.strictEqual(a.tz, 'Asia/Kolkata');
  assert.strictEqual(a.series.length, 30);
  const today = L.dayIn('Asia/Kolkata', new Date());
  assert.strictEqual(a.series[29].day, today);
  assert.strictEqual(a.series[0].day, L.shiftDay(today, -29));
  for (const r of a.series) {
    assert.match(r.day, /^\d{4}-\d{2}-\d{2}$/);
    for (const k of ['subscribers', 'sent', 'clicks', 'orders', 'revenue']) assert.ok(isNum(r[k]), `${k} is a number`);
  }
  for (const k of ['subscribers', 'sent', 'clicks', 'orders', 'revenue']) {
    assert.ok(isNum(a.totals[k].value) && isNum(a.totals[k].previous), k);
    assert.ok(a.totals[k].change === null || isNum(a.totals[k].change));
  }
  assert.ok(isNum(a.totals.ctr.value));
  assert.ok(isNum(a.subscribers.active) && isNum(a.subscribers.all_time));
  assert.ok(a.subscribers.active <= a.subscribers.all_time);
  assert.ok(Array.isArray(a.automations));
  for (const x of a.automations) { assert.ok(typeof x.key === 'string'); for (const k of ['sent', 'clicks', 'ctr', 'orders', 'revenue']) assert.ok(isNum(x[k]), k); }
  assert.ok(Array.isArray(a.campaigns) && a.campaigns.length <= 10);
  for (const c of a.campaigns) { assert.ok(isNum(c.sent) && isNum(c.clicks) && isNum(c.revenue) && isNum(c.ctr)); assert.ok(c.created_at instanceof Date); }
  const f = a.cartFunnel;
  for (const k of ['tracked', 'reminded', 'clicked', 'purchased', 'recovered', 'open_now', 'open_value', 'recovered_revenue', 'recovered_orders']) assert.ok(isNum(f[k]), k);
  assert.ok(f.reminded <= f.tracked && f.recovered <= f.purchased && f.open_now <= f.tracked);
});

test('getAnalytics: unknown time zone falls back to UTC; 7/90 day periods', async () => {
  const a = await analytics.getAnalytics(db, storeId, { days: 7, tz: 'Nope/Zone' });
  assert.strictEqual(a.tz, 'UTC');
  assert.strictEqual(a.series.length, 7);
  const b = await analytics.getAnalytics(db, storeId, { days: 90, tz: 'UTC' });
  assert.strictEqual(b.series.length, 90);
  const c = await analytics.getAnalytics(db, storeId, { days: 12 }); // not an allowed period → 30
  assert.strictEqual(c.days, 30);
});

test('series day counts match direct counts', async () => {
  const tz = 'Asia/Kolkata';
  const a = await analytics.getAnalytics(db, storeId, { days: 30, tz });
  // pick the day with the most activity to make the check meaningful
  const day = a.series.reduce((best, r) => (r.sent + r.subscribers > (best.sent + best.subscribers) ? r : best), a.series[0]);
  const start = L.startOfDay(tz, day.day), end = L.startOfDay(tz, L.shiftDay(day.day, 1));
  const subs = await raw.collection('subscriptions').countDocuments({ store_id: storeId, created_at: { $gte: start, $lt: end } });
  assert.strictEqual(day.subscribers, subs);
  const logSent = await raw.collection('push_automation_log').countDocuments({ store_id: storeId, status: 'sent', automation: { $ne: 'test' }, sent_at: { $gte: start, $lt: end } });
  const camp = await raw.collection('campaigns').aggregate([{ $match: { store_id: storeId, status: 'sent', created_at: { $gte: start, $lt: end } } }, { $group: { _id: null, s: { $sum: { $ifNull: ['$sent_count', 0] } } } }]).toArray();
  assert.strictEqual(day.sent, logSent + (camp[0] ? camp[0].s : 0));
  const orders = await raw.collection('push_orders').countDocuments({ store_id: storeId, attributed_automation: { $ne: null }, created_at: { $gte: start, $lt: end } });
  assert.strictEqual(day.orders, orders);
  const logClicks = await raw.collection('push_automation_log').countDocuments({ store_id: storeId, automation: { $ne: 'test' }, clicked_at: { $gte: start, $lt: end } });
  const campClicks = await raw.collection('push_campaign_clicks').countDocuments({ store_id: storeId, clicked_at: { $gte: start, $lt: end } });
  assert.strictEqual(day.clicks, logClicks + campClicks);
});

test('getCarts: every status filter, limit and cursor', async () => {
  const all = await analytics.getCarts(db, storeId, { status: 'all', limit: 10 });
  assert.ok(all.length > 0 && all.length <= 10);
  for (let i = 1; i < all.length; i++) assert.ok(new Date(all[i - 1].updated_at) >= new Date(all[i].updated_at), 'sorted desc');
  for (const c of all) {
    assert.ok(isNum(c.id) && isNum(c.total) && isNum(c.reminders_sent));
    assert.ok(typeof c.outcome === 'string');
    assert.ok(Array.isArray(c.items) && c.items.length <= 3);
    assert.ok(typeof c.browser === 'string');
  }
  const open = await analytics.getCarts(db, storeId, { status: 'open', limit: 100 });
  for (const c of open) assert.ok(c.item_count > 0 && !['purchased', 'expired', 'empty', 'superseded'].includes(c.outcome) || c.outcome === 'unsubscribed');
  const reminded = await analytics.getCarts(db, storeId, { status: 'reminded', limit: 100 });
  assert.ok(reminded.length > 0, 'store has reminded carts');
  for (const c of reminded) assert.ok(c.reminders_sent > 0);
  const recovered = await analytics.getCarts(db, storeId, { status: 'recovered', limit: 100 });
  for (const c of recovered) { assert.ok(c.reminders_sent > 0); assert.strictEqual(c.outcome, 'recovered'); }
  // reminders_sent agrees with the log
  const sample = reminded[0];
  const n = await raw.collection('push_automation_log').countDocuments({ store_id: storeId, automation: 'abandoned_cart', status: 'sent', ref_id: String(sample.id) });
  assert.strictEqual(sample.reminders_sent, n);
  // cursor
  const page2 = await analytics.getCarts(db, storeId, { status: 'all', limit: 10, before: all[all.length - 1].updated_at });
  for (const c of page2) assert.ok(new Date(c.updated_at) < new Date(all[all.length - 1].updated_at));
  assert.ok(!page2.some((c) => all.some((a) => a.id === c.id)));
  // unknown status → all
  const unk = await analytics.getCarts(db, storeId, { status: 'nonsense', limit: 10 });
  assert.deepStrictEqual(unk.map((c) => c.id), all.map((c) => c.id));
});

test('getEvents: all types merged, sorted, limited, cursor', async () => {
  const all = await analytics.getEvents(db, storeId, { type: 'all', limit: 40 });
  assert.ok(all.length > 0 && all.length <= 40);
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].at >= all[i].at, 'sorted desc');
  const seen = new Set();
  for (const e of all) {
    assert.ok(e.at instanceof Date);
    assert.ok(analytics.EVENT_TYPES.includes(e.type));
    assert.ok(e.browser === null || typeof e.browser === 'string');
    assert.ok(e.detail === null || typeof e.detail === 'object');
    seen.add(e.type);
  }
  assert.ok(seen.size >= 2, 'several event types present');
  for (const t of analytics.EVENT_TYPES) {
    const list = await analytics.getEvents(db, storeId, { type: t, limit: 5 });
    assert.ok(list.length <= 5);
    for (const e of list) { assert.strictEqual(e.type, t); assert.ok(e.at instanceof Date); }
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].at >= list[i].at);
  }
  const ps = await analytics.getEvents(db, storeId, { type: 'push_sent', limit: 3 });
  for (const e of ps) { assert.ok(typeof e.title === 'string'); assert.ok(e.detail && 'status' in e.detail && 'step' in e.detail); }
  const cs = await analytics.getEvents(db, storeId, { type: 'subscribed', limit: 3 });
  for (const e of cs) { assert.ok(isNum(e.subscriber)); assert.strictEqual(e.title, null); assert.strictEqual(e.detail, null); }
  const ct = await analytics.getEvents(db, storeId, { type: 'cart', limit: 3 });
  for (const e of ct) assert.ok(e.detail && 'items' in e.detail && 'total' in e.detail && 'currency' in e.detail && 'status' in e.detail);
  // cursor: everything strictly before the last row of the first page
  const before = all[all.length - 1].at;
  const page2 = await analytics.getEvents(db, storeId, { type: 'all', limit: 40, before: before.toISOString() });
  for (const e of page2) assert.ok(e.at < before);
  const none = await analytics.getEvents(db, storeId, { type: 'not-a-type' });
  assert.deepStrictEqual(none, []);
});

test('getEvents: unknown store → empty; limit clamps to 200', async () => {
  assert.deepStrictEqual(await analytics.getEvents(db, '__no_such_store__', { type: 'all' }), []);
  const list = await analytics.getEvents(db, storeId, { type: 'all', limit: 9999 });
  assert.ok(list.length <= 200);
});
