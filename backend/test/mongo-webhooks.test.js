'use strict';
// webhooks.js against the Mongo backend (needs the local mongod with the restored data).
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const mongo = require('../mongo');
const webhooks = require('../webhooks');

const STORE = '__mtest_webhooks';
const db = mongo.createPool();

async function cleanup() {
  const d = await mongo.getDb();
  for (const c of ['webhook_destinations', 'webhook_events', 'webhook_deliveries']) await d.collection(c).deleteMany({ store_id: STORE });
}
after(async () => { await cleanup(); await db.end(); });

test('webhooks end to end on Mongo', async () => {
  await cleanup();
  const created = await webhooks.create(db, STORE, { name: 'CRM', url: 'https://example.com/hook', events: ['lead.captured', 'order.placed'] });
  assert.ok(created.id > 0);
  assert.match(created.secret, /^whsec_[0-9a-f]{48}$/);
  assert.deepEqual(created.events, ['lead.captured', 'order.placed']);
  assert.equal(created.send_pii, true);
  assert.equal(created.status, 'active');

  const list = await webhooks.list(db, STORE);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, created.id);
  assert.ok(list[0].secret.includes('••••••'), 'secret masked in list');

  const paused = await webhooks.update(db, STORE, created.id, { status: 'paused' });
  assert.equal(paused.status, 'paused');
  const d = await mongo.getDb();
  await d.collection('webhook_destinations').updateOne({ _id: created.id }, { $set: { consecutive_failures: 7 } });
  const active = await webhooks.update(db, STORE, created.id, { status: 'active', name: 'CRM 2' });
  assert.equal(active.status, 'active');
  assert.equal(active.name, 'CRM 2');
  assert.equal(active.consecutive_failures, 0, 'paused→active resets failures');

  const rotated = await webhooks.rotateSecret(db, STORE, created.id);
  assert.notEqual(rotated.secret, created.secret);
  assert.match(rotated.secret, /^whsec_/);
  await assert.rejects(webhooks.rotateSecret(db, STORE, 999999999), /not found/);

  // emit: only destinations subscribed to the event get a delivery
  const none = await webhooks.emit(db, STORE, 'push.subscribed', { x: 1 });
  assert.equal(none.deliveries, 0);
  const ev = await webhooks.emit(db, STORE, 'lead.captured', { customer: { profile_id: 1, phone: '+911234567890', consent: { whatsapp: true } } });
  assert.equal(ev.deliveries, 1);
  const stored = await d.collection('webhook_events').findOne({ _id: ev.id });
  assert.equal(stored.type, 'lead.captured');
  assert.equal(typeof stored.payload, 'object');
  assert.equal(stored.payload.id, ev.id);
  const dl = await d.collection('webhook_deliveries').findOne({ event_id: ev.id });
  assert.equal(dl.status, 'pending');
  assert.equal(dl.attempts, 0);
  assert.ok(dl.next_attempt_at instanceof Date);

  // deliverDue: first call → 200, second → network error
  let calls = 0;
  const fetchOk = async (url, init) => { calls++; assert.equal(url, 'https://example.com/hook'); assert.equal(init.headers['X-Retner-Event'], 'lead.captured'); return { status: 200 }; };
  const r1 = await webhooks.deliverDue(db, { fetch: fetchOk, limit: 10, onlyStore: STORE });
  assert.deepEqual(r1, { sent: 1, failed: 0, dead: 0 });
  assert.equal(calls, 1);
  const delivered = await d.collection('webhook_deliveries').findOne({ _id: dl.id });
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.attempts, 1);
  assert.equal(delivered.last_http_status, 200);
  assert.ok(delivered.delivered_at instanceof Date);
  const dest1 = await d.collection('webhook_destinations').findOne({ _id: created.id });
  assert.ok(dest1.last_success_at instanceof Date);

  const ev2 = await webhooks.emit(db, STORE, 'order.placed', { order: { id: '1' } });
  const now = new Date();
  const fetchFail = async () => { throw new Error('ECONNRESET'); };
  const r2 = await webhooks.deliverDue(db, { fetch: fetchFail, now, limit: 10, onlyStore: STORE });
  assert.deepEqual(r2, { sent: 0, failed: 1, dead: 0 });
  const failed = await d.collection('webhook_deliveries').findOne({ event_id: ev2.id });
  assert.equal(failed.status, 'pending');
  assert.equal(failed.attempts, 1);
  assert.equal(failed.last_error, 'ECONNRESET');
  assert.equal(failed.next_attempt_at.getTime(), now.getTime() + 60e3, 'first backoff is 60s');
  const dest2 = await d.collection('webhook_destinations').findOne({ _id: created.id });
  assert.equal(dest2.consecutive_failures, 1);
  assert.equal(dest2.status, 'active');
  assert.ok(dest2.last_failure_at instanceof Date);

  // Not due again yet
  const r3 = await webhooks.deliverDue(db, { fetch: fetchOk, now, limit: 10, onlyStore: STORE });
  assert.deepEqual(r3, { sent: 0, failed: 0, dead: 0 });

  // Disable after the threshold
  await d.collection('webhook_destinations').updateOne({ _id: created.id }, { $set: { consecutive_failures: webhooks.BACKOFF_SECONDS.length + 18 } });
  const later = new Date(now.getTime() + 120e3);
  const r4 = await webhooks.deliverDue(db, { fetch: fetchFail, now: later, limit: 10, onlyStore: STORE });
  assert.deepEqual(r4, { sent: 0, failed: 1, dead: 0 });
  const dest3 = await d.collection('webhook_destinations').findOne({ _id: created.id });
  assert.equal(dest3.consecutive_failures, webhooks.BACKOFF_SECONDS.length + 19);
  assert.equal(dest3.status, 'disabled');
  await d.collection('webhook_destinations').updateOne({ _id: created.id }, { $set: { status: 'active', consecutive_failures: 0 } });

  // A linked Retner account: an outage never switches it off, "no such connection" (404) does
  const linked = { retner_account_id: 'acc_1', consecutive_failures: 60, status: 'active' };
  const due = () => d.collection('webhook_deliveries').updateOne({ event_id: ev2.id }, { $set: { status: 'pending', attempts: 1, next_attempt_at: later } });
  for (const [status, expected] of [[503, 'active'], [404, 'disabled']]) {
    await d.collection('webhook_destinations').updateOne({ _id: created.id }, { $set: linked });
    await due();
    await webhooks.deliverDue(db, { fetch: async () => ({ status }), now: later, limit: 10, onlyStore: STORE });
    const dest = await d.collection('webhook_destinations').findOne({ _id: created.id });
    assert.equal(dest.status, expected, 'HTTP ' + status);
    assert.equal(dest.consecutive_failures, 61);
  }
  await d.collection('webhook_destinations').updateOne({ _id: created.id }, { $set: { status: 'active', consecutive_failures: 0, retner_account_id: null } });

  const log = await webhooks.deliveries(db, STORE, created.id, 10);
  assert.equal(log.length, 2);
  assert.equal(log[0].event_id, ev2.id, 'newest first');
  assert.equal(log[0].type, 'order.placed');
  assert.equal(log[1].type, 'lead.captured');
  assert.equal(log[1].status, 'delivered');
  assert.deepEqual(Object.keys(log[0]).sort(), ['attempts', 'created_at', 'delivered_at', 'event_id', 'id', 'last_duration_ms', 'last_error', 'last_http_status', 'next_attempt_at', 'status', 'type'].sort());

  // replay: delivered → pending; pending → false
  assert.equal(await webhooks.replay(db, STORE, dl.id), true);
  assert.equal(await webhooks.replay(db, STORE, dl.id), false);
  const replayed = await d.collection('webhook_deliveries').findOne({ _id: dl.id });
  assert.equal(replayed.status, 'pending');

  // test send to a single destination regardless of its event list
  const t = await webhooks.emit(db, STORE, 'webhook.test', { message: 'hi' }, { onlyDestinationId: created.id });
  assert.equal(t.deliveries, 1);

  // paused destination: delivery pushed out an hour
  await webhooks.update(db, STORE, created.id, { status: 'paused' });
  const r5 = await webhooks.deliverDue(db, { fetch: fetchOk, now: later, limit: 10, onlyStore: STORE });
  assert.deepEqual(r5, { sent: 0, failed: 0, dead: 0 });
  const pushed = await d.collection('webhook_deliveries').find({ store_id: STORE, status: 'pending' }).toArray();
  // the replayed one and the test send were due: pushed out; ev2's is still in its 5-minute backoff
  const pushedOut = pushed.filter((p) => p.next_attempt_at.getTime() === later.getTime() + 3600e3);
  assert.equal(pushedOut.length, 2);
  assert.equal(pushed.length, 3);

  // remove cancels pending deliveries and deletes the destination
  assert.equal(await webhooks.remove(db, STORE, created.id), true);
  assert.equal(await webhooks.remove(db, STORE, created.id), false);
  assert.equal((await webhooks.list(db, STORE)).length, 0);
  const cancelled = await d.collection('webhook_deliveries').find({ store_id: STORE, status: 'cancelled' }).toArray();
  assert.equal(cancelled.length, pushed.length);

  // limit of 10 destinations
  for (let i = 0; i < 10; i++) await webhooks.create(db, STORE, { name: 'd' + i, url: 'https://example.com/' + i, events: ['order.placed'] });
  await assert.rejects(webhooks.create(db, STORE, { name: 'x', url: 'https://example.com/x', events: ['order.placed'] }), /Up to 10/);
});
