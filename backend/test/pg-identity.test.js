'use strict';
// Identity scenarios on a real Postgres. Skipped unless PG_TEST_URL is set, and
// refused unless the database name contains "test" (the file drops tables).
//   PG_TEST_URL=postgres://postgres@127.0.0.1:55432/push_test npm test
const test = require('node:test');
const scenarios = require('./identity-scenarios');
const visitorScenarios = require('./visitor-scenarios');
const mergeScenarios = require('./merge-scenarios');
const checkoutScenarios = require('./checkout-scenarios');
const fixScenarios = require('./fix-scenarios');
const insightScenarios = require('./insights-scenarios');
const personaScenarios = require('./persona-scenarios');

const url = process.env.PG_TEST_URL;
let dbName = '';
try { dbName = url ? new URL(url).pathname.slice(1) : ''; } catch { dbName = ''; }
const enabled = !!url && /test/i.test(dbName);
if (url && !enabled) console.warn('PG_TEST_URL ignored: the database name must contain "test".');

const BASE = [
    `DROP TABLE IF EXISTS subscriptions, push_orders, push_profiles, push_profile_events, consent_events, webhook_intent_log, abandoned_checkouts,
        push_visitors, push_events, push_identity_log, push_merge_log, push_carts, checkout_connectors, external_checkouts, checkout_webhook_log, webhook_destinations, webhook_events, webhook_deliveries, privacy_requests, rate_counters CASCADE`,
    `CREATE TABLE subscriptions (id SERIAL PRIMARY KEY, endpoint TEXT UNIQUE, keys JSONB, store_id TEXT, cart_token TEXT, customer_id TEXT,
        status TEXT, last_seen_at TIMESTAMPTZ, created_at TIMESTAMP DEFAULT NOW())`,
    `CREATE TABLE push_orders (id BIGSERIAL PRIMARY KEY, store_id TEXT NOT NULL, order_id TEXT NOT NULL, endpoint TEXT, cart_token TEXT,
        total_price NUMERIC(12,2) NOT NULL DEFAULT 0, currency TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (store_id, order_id))`,
    'CREATE TABLE abandoned_checkouts (id SERIAL PRIMARY KEY, store_id TEXT, checkout_id TEXT UNIQUE, token TEXT, cart_url TEXT, email TEXT, updated_at TIMESTAMP, reminder_1_sent BOOLEAN DEFAULT FALSE, reminder_2_sent BOOLEAN DEFAULT FALSE, reminder_3_sent BOOLEAN DEFAULT FALSE)',
    `CREATE TABLE IF NOT EXISTS push_carts (id SERIAL PRIMARY KEY, store_id TEXT, endpoint TEXT, cart_token TEXT, status TEXT, item_count INTEGER, total_price NUMERIC, currency TEXT, items JSONB, store_domain TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`,
];

let pool;
const env = {
    get db() { return pool; },
    addSubscription: (store, endpoint, profileId) => pool.query('INSERT INTO subscriptions (endpoint, store_id, keys, profile_id) VALUES ($1, $2, $3, $4)', [endpoint, store, '{}', profileId]),
    addOrderRow: (store, orderId, profileId, email, phone) => pool.query('INSERT INTO push_orders (store_id, order_id, profile_id, email, phone) VALUES ($1, $2, $3, $4, $5)', [store, orderId, profileId, email, phone]),
    orderPii: async (store, orderId) => {
        const r = (await pool.query('SELECT email, phone, profile_id FROM push_orders WHERE store_id = $1 AND order_id = $2', [store, orderId])).rows[0];
        return r && (r.email || r.phone || r.profile_id) ? r : null;
    },
    count: async (table, store) => Number((await pool.query(`SELECT COUNT(*) AS n FROM ${table} WHERE store_id = $1`, [store])).rows[0].n),
    webhookPayloads: async (store) => (await pool.query('SELECT payload FROM webhook_events WHERE store_id = $1', [store])).rows.map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload)),
    ageEvents: (store, days) => pool.query(`UPDATE push_events SET received_at = NOW() - ($2 || ' days')::interval WHERE store_id = $1`, [store, String(days)]),
    ageVisitor: (store, vid, days) => pool.query(`UPDATE push_visitors SET last_seen_at = NOW() - ($3 || ' days')::interval WHERE store_id = $1 AND vid = $2`, [store, vid, String(days)]),
};

if (enabled) {
    const { Pool } = require('pg');
    test.before(async () => {
        pool = new Pool({ connectionString: url, max: 4 });
        for (const q of BASE) await pool.query(q);
        await require('../profiles').ensureTables(pool);
    });
    test.after(async () => { await pool.end(); });
    scenarios(test, env, 'pgt');
    visitorScenarios(test, env, 'pgv');
    mergeScenarios(test, env, 'pgm');
    checkoutScenarios(test, env, 'pgc');
    fixScenarios(test, env, 'pgf');
    insightScenarios(test, env, 'pgi');
    personaScenarios(test, env, 'pgp');
} else {
    test('postgres identity scenarios (set PG_TEST_URL to run)', { skip: true }, () => {});
}
