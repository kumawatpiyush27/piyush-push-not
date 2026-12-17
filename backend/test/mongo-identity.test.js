'use strict';
// Identity scenarios on the MongoDB backend (local test database). Uses
// synthetic store ids starting with "__mtest_identity" and removes them after.
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';

const test = require('node:test');
const mongo = require('../mongo');
const scenarios = require('./identity-scenarios');
const visitorScenarios = require('./visitor-scenarios');
const mergeScenarios = require('./merge-scenarios');
const checkoutScenarios = require('./checkout-scenarios');
const fixScenarios = require('./fix-scenarios');
const insightScenarios = require('./insights-scenarios');
const personaScenarios = require('./persona-scenarios');

const PREFIX = '__mtest_identity';
const COLLECTIONS = ['push_profiles', 'push_profile_events', 'consent_events', 'subscriptions', 'push_orders', 'webhook_intent_log', 'abandoned_checkouts',
    'push_visitors', 'push_events', 'push_identity_log', 'push_merge_log', 'checkout_connectors', 'external_checkouts', 'checkout_webhook_log', 'webhook_destinations', 'webhook_events', 'webhook_deliveries', 'privacy_requests'];
const pool = mongo.createPool();
let mdb;
let nextId = 99100000;

async function cleanup() {
    const d = await mongo.getDb();
    for (const c of COLLECTIONS) await d.collection(c).deleteMany({ store_id: { $regex: '^' + PREFIX } });
}

const env = {
    db: pool,
    addSubscription: async (store, endpoint, profileId) => {
        const id = nextId++;
        await mdb.collection('subscriptions').insertOne({ _id: id, id, endpoint, store_id: store, keys: {}, created_at: new Date(), status: null, profile_id: profileId, customer_id: null });
    },
    addOrderRow: async (store, orderId, profileId, email, phone) => {
        const id = nextId++;
        await mdb.collection('push_orders').insertOne({ _id: id, id, store_id: store, order_id: orderId, profile_id: profileId, email, phone, customer_id: null, total_price: 0, created_at: new Date() });
    },
    orderPii: async (store, orderId) => {
        const r = await mdb.collection('push_orders').findOne({ store_id: store, order_id: orderId });
        return r && (r.email || r.phone || r.profile_id) ? r : null;
    },
    count: (table, store) => mdb.collection(table).countDocuments({ store_id: store }),
    webhookPayloads: async (store) => (await mdb.collection('webhook_events').find({ store_id: store }).toArray()).map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload)),
    ageEvents: (store, days) => mdb.collection('push_events').updateMany({ store_id: store }, { $set: { received_at: new Date(Date.now() - days * 86400000) } }),
    ageVisitor: (store, vid, days) => mdb.collection('push_visitors').updateMany({ store_id: store, vid }, { $set: { last_seen_at: new Date(Date.now() - days * 86400000) } }),
};

test.before(async () => { mdb = await mongo.getDb(); await cleanup(); });
test.after(async () => { await cleanup(); await pool.end(); });
scenarios(test, env, PREFIX);
visitorScenarios(test, env, PREFIX + 'v');
mergeScenarios(test, env, PREFIX + 'm');
checkoutScenarios(test, env, PREFIX + 'c');
fixScenarios(test, env, PREFIX + 'f');
insightScenarios(test, env, PREFIX + 'i');
personaScenarios(test, env, PREFIX + 'p');
