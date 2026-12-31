'use strict';
// AppSumo licensing on the MongoDB backend (local test database,
// mongodb://127.0.0.1:27099/retner_push_test). License keys of this run start
// with "bbbbbbbb-0000-4000-8000-" and the stores with "__mtest_sumo"; both are
// removed afterwards, and the saved AppSumo config is put back.
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-only-session-secret';

const test = require('node:test');
const mongo = require('../mongo');
const scenarios = require('./appsumo-scenarios');

const PREFIX = 'bbbbbbbb-0000-4000-8000-';
const STORE = '__mtest_sumo_a', OTHER = '__mtest_sumo_b';
const db = mongo.createPool();
let mdb;
const mine = { _id: { $regex: '^' + PREFIX } };
const cleanup = async () => {
  await mdb.collection('appsumo_licenses').deleteMany(mine);
  await mdb.collection('stores').deleteMany({ store_id: { $in: [STORE, OTHER] } });
};

test.before(async () => { mdb = await mongo.getDb(); await cleanup(); });
test.after(async () => { await cleanup(); await db.end(); });

scenarios(test, {
  db, STORE, OTHER,
  key: (n) => PREFIX + String(n).padStart(12, '0'),
  putStore: async (id, row) => {
    await mdb.collection('stores').deleteMany({ store_id: id });
    await mdb.collection('stores').insertOne(Object.assign({ store_id: id, store_name: 'AppSumo test', plan_key: null, monthly_limit: 1000, plan_manual: null, billing_subscription_id: null, created_at: new Date() }, row));
  },
  readStore: async (id) => {
    const d = await mdb.collection('stores').findOne({ store_id: id });
    return { plan_key: d.plan_key === undefined ? null : d.plan_key, monthly_limit: d.monthly_limit, plan_manual: d.plan_manual === undefined ? null : d.plan_manual };
  },
  offStores: async () => { await mdb.collection('appsumo_licenses').updateMany(mine, { $set: { store_id: null, linked_at: null } }); },
  license: async (k) => { const d = await mdb.collection('appsumo_licenses').findOne({ _id: k }); if (d) delete d._id; return d; },
  config: {
    save: async () => mdb.collection('push_system_state').findOne({ _id: 'appsumo:config' }),
    restore: async (doc) => { if (doc) await mdb.collection('push_system_state').replaceOne({ _id: 'appsumo:config' }, doc, { upsert: true }); else await mdb.collection('push_system_state').deleteOne({ _id: 'appsumo:config' }); },
    raw: async () => mdb.collection('push_system_state').findOne({ _id: 'appsumo:config' }),
  },
});
