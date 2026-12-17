'use strict';
// Plan vs Shopify Billing sync on the MongoDB backend (local test database,
// mongodb://127.0.0.1:27099/retner_push_test). Uses the synthetic store
// __mtest_billing, removed at the end.
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongo = require('../mongo');
const entitlements = require('../entitlements');
const billingScenarios = require('./billing-scenarios');

const STORE = '__mtest_billing';
const db = mongo.createPool();
let mdb;

test.before(async () => { mdb = await mongo.getDb(); await mdb.collection('stores').deleteMany({ store_id: STORE }); });
test.after(async () => { await mdb.collection('stores').deleteMany({ store_id: STORE }); await db.end(); });

billingScenarios(test, {
  db, STORE,
  put: async (r) => {
    await mdb.collection('stores').deleteMany({ store_id: STORE });
    await mdb.collection('stores').insertOne(Object.assign({ store_id: STORE, store_name: 'Billing test', monthly_limit: 1000, created_at: new Date('2026-11-01T00:00:00Z'), trial_started_at: new Date('2026-11-01T00:00:00Z'), trial_ends_at: new Date('2026-11-08T00:00:00Z') }, r));
  },
  read: async () => {
    const d = await mdb.collection('stores').findOne({ store_id: STORE });
    return { plan_key: d.plan_key === undefined ? null : d.plan_key, monthly_limit: d.monthly_limit, plan_manual: d.plan_manual === undefined ? null : d.plan_manual, billing_subscription_id: d.billing_subscription_id === undefined ? null : d.billing_subscription_id, billing_status: d.billing_status === undefined ? null : d.billing_status };
  },
});

test('the dashboard sees the team-set plan and its mark', async () => {
  await mdb.collection('stores').deleteMany({ store_id: STORE });
  await mdb.collection('stores').insertOne({ store_id: STORE, store_name: 'Billing test', monthly_limit: 1000, created_at: new Date('2026-11-01T00:00:00Z'), trial_started_at: new Date('2026-11-01T00:00:00Z'), trial_ends_at: new Date('2026-11-08T00:00:00Z') });
  let ent = await entitlements.get(db, STORE);
  assert.equal(ent.plan.key, 'free');
  assert.equal(ent.plan.manual, false);
  assert.equal(ent.lead_popup_unlocked, false);
  await entitlements.setPlan(db, STORE, 'growth', { manual: true });
  await entitlements.syncBilling(db, STORE, { status: 'NONE', reason: 'uninstalled', force: true });
  ent = await entitlements.get(db, STORE);
  assert.equal(ent.plan.key, 'growth');
  assert.equal(ent.plan.manual, true);
  assert.equal(ent.usage.limit, 50000);
  assert.equal(ent.lead_popup_unlocked, true);
  assert.equal(ent.contacts_unlocked, true);
});
