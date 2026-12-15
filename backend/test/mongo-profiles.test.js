'use strict';
// profiles.js on the MongoDB backend, against the local test database
// (mongodb://127.0.0.1:27099/retner_push_test, restored from the Neon export).
// Writes use the synthetic store __mtest_profiles and are removed at the end.
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongo = require('../mongo');
const profiles = require('../profiles');
const seed = require('./fixtures/mongo-seed');

const STORE = '__mtest_profiles';
const SEED = '__seed_profiles';
const EP = '__mtest_profiles_ep';
const db = mongo.createPool();
let mdb;

async function cleanup() {
  const d = await mongo.getDb();
  await d.collection('push_profiles').deleteMany({ store_id: STORE });
  await d.collection('push_profile_events').deleteMany({ store_id: STORE });
  await d.collection('consent_events').deleteMany({ store_id: STORE });
  await d.collection('subscriptions').deleteMany({ store_id: STORE });
  await d.collection('push_orders').deleteMany({ store_id: STORE });
  await d.collection('lead_rewards').deleteMany({ store_id: STORE });
}

test.before(async () => {
  mdb = await mongo.getDb(); await cleanup();
  await seed.dropStore(mdb, SEED);
  await seed.seedStore({ db: mdb, nextId: (t) => mongo.nextId(mdb, t) }, SEED);
});
test.after(async () => { await cleanup(); await seed.dropStore(mdb, SEED); await db.end(); });

test('resolve creates a profile with the full column shape', async () => {
  const r = await profiles.resolve(db, STORE, { phone: '9876543210', firstName: 'Asha', source: 'popup', country: 'IN' });
  assert.equal(typeof r.id, 'number');
  assert.equal(r.phone, '+919876543210');
  const doc = await mdb.collection('push_profiles').findOne({ _id: r.id });
  assert.equal(doc.store_id, STORE);
  assert.equal(doc.first_name, 'Asha');
  assert.equal(doc.orders_count, 0);
  assert.deepEqual(doc.tags, []);
  assert.deepEqual(doc.consent_source, {});
  assert.ok(doc.created_at instanceof Date);
  assert.equal(doc.merged_into, null);
  const ev = await mdb.collection('push_profile_events').find({ profile_id: r.id }).toArray();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].kind, 'created');
});

test('resolve again with the same phone returns the same profile and fills blanks', async () => {
  const a = await profiles.resolve(db, STORE, { phone: '+919876543210', email: 'asha@example.com', lastName: 'K', consent: { sms: true }, consentText: 'ok', source: 'popup' });
  const doc = await mdb.collection('push_profiles').findOne({ _id: a.id });
  assert.equal(doc.email, 'asha@example.com');
  assert.equal(doc.last_name, 'K');
  assert.equal(doc.first_name, 'Asha');
  assert.equal(doc.sms_consent, true);
  assert.equal(doc.whatsapp_consent, false);
  assert.equal(doc.consent_source.sms.source, 'popup');
});

test('fromLead records consent events, a lead event and the subscription link', async () => {
  await mdb.collection('subscriptions').insertOne({ _id: 99000001, id: 99000001, endpoint: EP, store_id: STORE, keys: {}, created_at: new Date(), status: null, profile_id: null, customer_id: null });
  const r = await profiles.fromLead(db, STORE, { phone: '9876500000', consent: true, consentChannels: ['whatsapp', 'sms'], consentText: 'I agree', noticeVersion: 'v1', preset: 'p', game: 'form', page: '/x', endpoint: EP, ip: '1.2.3.4', userAgent: 'ua' });
  assert.deepEqual(r.granted, ['whatsapp', 'sms']);
  const consents = await profiles.consentHistory(db, STORE, r.id);
  assert.equal(consents.length, 2);
  assert.equal(consents[0].status, 'granted');
  assert.equal(consents[0].purpose, 'marketing');
  assert.ok(consents[0].event_ts instanceof Date);
  const sub = await mdb.collection('subscriptions').findOne({ endpoint: EP });
  assert.equal(sub.profile_id, r.id);
  const events = await mdb.collection('push_profile_events').find({ profile_id: r.id }).toArray();
  assert.ok(events.some((e) => e.kind === 'lead'));
});

test('identify links a customer id to the profile of the device', async () => {
  const r = await profiles.identify(db, STORE, { endpoint: EP, customerId: 'cust_42' });
  const doc = await mdb.collection('push_profiles').findOne({ _id: r.id });
  assert.equal(doc.customer_id, 'cust_42');
  assert.equal(doc.phone, '+919876500000');
});

test('resolve merges two profiles matched by phone and email (older id wins)', async () => {
  const a = await mdb.collection('push_profiles').findOne({ store_id: STORE, phone: '+919876543210' });
  const b = await mdb.collection('push_profiles').findOne({ store_id: STORE, phone: '+919876500000' });
  // Two different phones are two people and never merge; make `a` an email-only
  // profile of the same shopper (as left by a checkout) so the merge applies.
  await mdb.collection('push_profiles').updateOne({ _id: b._id }, { $set: { tags: ['vip'], orders_count: 3, total_spent: 250, whatsapp_consent: true } });
  await mdb.collection('push_profiles').updateOne({ _id: a._id }, { $set: { tags: ['early'], phone: null } });
  const r = await profiles.resolve(db, STORE, { phone: '+919876500000', email: 'asha@example.com', source: 'order' });
  const winner = Math.min(a._id, b._id), loser = Math.max(a._id, b._id);
  assert.equal(r.id, winner);
  const W = await mdb.collection('push_profiles').findOne({ _id: winner });
  const Lo = await mdb.collection('push_profiles').findOne({ _id: loser });
  assert.equal(Lo.merged_into, winner);
  assert.equal(Lo.phone, null);
  assert.equal(Lo.email, null);
  assert.equal(W.orders_count, 3);
  assert.equal(W.total_spent, 250);
  assert.equal(W.whatsapp_consent, true);
  assert.equal(W.sms_consent, true);
  assert.deepEqual([...W.tags].sort(), ['early', 'vip']);
  assert.equal(W.phone, '+919876500000');
  assert.equal(W.email, 'asha@example.com');
  assert.equal(W.last_order_at, null); // neither profile had an order
  assert.ok(W.consent_source.sms);
  assert.ok(W.consent_source.whatsapp);
  const sub = await mdb.collection('subscriptions').findOne({ endpoint: EP });
  assert.equal(sub.profile_id, winner);
  const merged = await mdb.collection('push_profile_events').findOne({ profile_id: winner, kind: 'merged' });
  assert.equal(merged.data.from, loser);
  // canonical() follows the merge
  const got = await profiles.get(db, STORE, loser);
  assert.equal(got.contact.id, winner);
});

test('fromOrder adds the order to the profile and links push_orders', async () => {
  await mdb.collection('push_orders').insertOne({ _id: 99000002, id: 99000002, store_id: STORE, order_id: '5001', endpoint: EP, total_price: 10, currency: 'INR', items: [], created_at: new Date(), profile_id: null, email: null, phone: null, customer_id: null, attributed_automation: null, thanked_at: null, source: null, checkout_token: null, cart_token: null, attributed_log_id: null });
  const r = await profiles.fromOrder(db, STORE, { id: 5001, total_price: '499.50', currency: 'INR', email: 'ASHA@example.com', customer: { id: 777, first_name: 'Asha' } });
  const doc = await mdb.collection('push_profiles').findOne({ _id: r.id });
  assert.equal(doc.orders_count, 4);
  assert.equal(doc.total_spent, 749.5);
  assert.equal(doc.currency, 'INR');
  assert.ok(doc.last_order_at > new Date(Date.now() - 60e3));
  const o = await mdb.collection('push_orders').findOne({ _id: 99000002 });
  assert.equal(o.profile_id, r.id);
  assert.equal(o.email, 'asha@example.com');
  assert.equal(o.customer_id, '777');
});

test('list, filters, search and counts', async () => {
  await profiles.resolve(db, STORE, { email: 'Bob@Example.com', firstName: 'Bob', lastName: 'Builder', source: 'popup' });
  const all = await profiles.list(db, STORE, { limit: 10 });
  assert.equal(all.contacts.length, 2); // merged loser is hidden
  assert.equal(all.counts.total, 2);
  assert.equal(all.counts.with_phone, 1);
  assert.equal(all.counts.with_email, 2);
  assert.equal(all.counts.buyers, 1);
  assert.equal(all.counts.whatsapp, 1);
  assert.equal(all.counts.leads_7d, 2);
  const first = all.contacts[0];
  assert.ok('devices' in first && 'subscriber_id' in first);
  const asha = all.contacts.find((c) => c.first_name === 'Asha');
  assert.equal(asha.devices, 1);
  assert.equal(asha.subscriber_id, 99000001);
  assert.equal(asha.email, 'asha@example.com');
  assert.ok(!('_id' in asha));
  assert.equal((await profiles.list(db, STORE, { filter: 'phone' })).contacts.length, 1);
  assert.equal((await profiles.list(db, STORE, { filter: 'buyers' })).contacts.length, 1);
  assert.equal((await profiles.list(db, STORE, { filter: 'whatsapp' })).contacts.length, 1);
  assert.equal((await profiles.list(db, STORE, { filter: 'contact' })).contacts.length, 2);
  assert.equal((await profiles.list(db, STORE, { q: 'bob buil' })).contacts.length, 1);
  assert.equal((await profiles.list(db, STORE, { q: 'ASHA@' })).contacts.length, 1);
  assert.equal((await profiles.list(db, STORE, { q: '98765000' })).contacts.length, 1);
  assert.equal((await profiles.list(db, STORE, { q: 'nobody' })).contacts.length, 0);
  const page2 = await profiles.list(db, STORE, { limit: 1, offset: 1 });
  assert.equal(page2.contacts.length, 1);
  assert.equal(page2.limit, 1);
  assert.equal(page2.offset, 1);
});

test('get returns contact, devices, events, orders and consents', async () => {
  const asha = await mdb.collection('push_profiles').findOne({ store_id: STORE, first_name: 'Asha', merged_into: null });
  const r = await profiles.get(db, STORE, String(asha._id));
  assert.equal(r.contact.id, asha._id);
  assert.equal(r.devices.length, 1);
  assert.equal(r.devices[0].status, 'active');
  assert.ok(r.events.length >= 3);
  assert.equal(r.orders.length, 1);
  assert.equal(r.orders[0].order_id, '5001');
  // Consent proof stays on the profile it was recorded for (merge() does not move it), as in Postgres.
  assert.equal(r.consents.length, 0);
  const loser = await mdb.collection('push_profiles').findOne({ store_id: STORE, merged_into: asha._id });
  assert.equal((await profiles.consentHistory(db, STORE, loser._id)).length, 2);
  await assert.rejects(() => profiles.get(db, STORE, 123456789), (e) => e.status === 404);
});

test('withdraw drops consents and records the withdrawal', async () => {
  // After the merge the surviving profile carries the phone profile's number (+919876500000).
  const r = await profiles.withdraw(db, STORE, { phone: '+919876500000', channels: ['whatsapp'], source: 'withdraw_page', text: 'Stop' });
  assert.equal(r.found, true);
  assert.deepEqual(r.withdrawn, ['whatsapp']);
  const doc = await mdb.collection('push_profiles').findOne({ _id: r.profile_id });
  assert.equal(doc.whatsapp_consent, false);
  assert.equal(doc.sms_consent, true);
  assert.equal(doc.unsubscribed.whatsapp.source, 'withdraw_page');
  const consents = await profiles.consentHistory(db, STORE, r.profile_id);
  assert.equal(consents[0].status, 'withdrawn');
  assert.equal(consents[0].channel, 'whatsapp');
  const none = await profiles.withdraw(db, STORE, { phone: '+911111111111', channels: ['sms'] });
  assert.equal(none.found, false);
});

test('backfill gives every subscriber a profile', async () => {
  await mdb.collection('subscriptions').insertOne({ _id: 99000003, id: 99000003, endpoint: EP + '2', store_id: STORE, keys: {}, created_at: new Date(), status: null, profile_id: null, customer_id: 'cust_backfill' });
  const r = await profiles.backfill(db, STORE, 50);
  assert.equal(r.linked, 1);
  assert.equal(r.remaining, false);
  const sub = await mdb.collection('subscriptions').findOne({ endpoint: EP + '2' });
  assert.equal(typeof sub.profile_id, 'number');
  const p = await mdb.collection('push_profiles').findOne({ _id: sub.profile_id });
  assert.equal(p.customer_id, 'cust_backfill');
  assert.equal(p.source, 'push');
});

test('redact removes the profile and keeps consent proof without profile_id', async () => {
  const asha = await mdb.collection('push_profiles').findOne({ store_id: STORE, first_name: 'Asha', merged_into: null });
  await mdb.collection('lead_rewards').insertOne({ _id: 99000004, id: 99000004, store_id: STORE, profile_id: asha._id, game: 'form', reward_type: 'percent', reward_value: 10, min_order: 0, code: null, mode: 'static', status: 'no_code', expires_at: null, created_at: new Date() });
  const merged = await mdb.collection('push_profiles').find({ merged_into: asha._id }).toArray();
  const n = await profiles.redact(db, STORE, { email: 'asha@example.com' });
  assert.equal(n, 1 + merged.length); // profiles merged into her are her data too
  for (const m of merged) assert.equal(await mdb.collection('push_profiles').findOne({ _id: m._id }), null);
  assert.equal(await mdb.collection('push_profiles').findOne({ _id: asha._id }), null);
  assert.equal(await mdb.collection('push_profile_events').countDocuments({ profile_id: asha._id }), 0);
  const consents = await mdb.collection('consent_events').find({ store_id: STORE }).toArray();
  assert.ok(consents.length >= 3);
  assert.equal(consents.filter((c) => c.profile_id === asha._id).length, 0); // the withdrawal proof is unlinked
  assert.ok(consents.some((c) => c.status === 'withdrawn' && c.profile_id === null));
  for (const m of merged) assert.equal(consents.filter((c) => c.profile_id === m._id).length, 0); // and so is the merged-away profile's proof
  const sub = await mdb.collection('subscriptions').findOne({ endpoint: EP });
  assert.equal(sub.profile_id, null);
  const reward = await mdb.collection('lead_rewards').findOne({ _id: 99000004 });
  assert.equal(reward.profile_id, null);
});

test('read path on a seeded store', async () => {
  const top = { _id: SEED, n: await mdb.collection('push_profiles').countDocuments({ store_id: SEED, merged_into: null }) };
  const r = await profiles.list(db, top._id, { limit: 5 });
  assert.equal(r.contacts.length, 5);
  assert.equal(r.counts.total, top.n);
  for (let i = 1; i < r.contacts.length; i++) assert.ok(r.contacts[i - 1].last_seen_at >= r.contacts[i].last_seen_at);
  const one = await profiles.get(db, top._id, r.contacts[0].id);
  assert.equal(one.contact.id, r.contacts[0].id);
  assert.ok(Array.isArray(one.devices));
  assert.equal(one.devices.length, r.contacts[0].devices + one.devices.filter((d) => d.status === 'expired').length);
  const csv = profiles.csv(r.contacts);
  assert.ok(csv.split('\n').length === 6);
});
