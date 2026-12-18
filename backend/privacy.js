'use strict';
// Shopify customers/data_request: the shopper asked the store for the data held
// about them. Kept as a request the merchant sees, exports and marks done.
const profiles = require('./profiles');

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS privacy_requests (
                id SERIAL PRIMARY KEY, store_id TEXT NOT NULL, kind TEXT NOT NULL, customer_id TEXT, email TEXT, phone TEXT,
                orders JSONB NOT NULL DEFAULT '[]'::jsonb, status TEXT NOT NULL DEFAULT 'open',
                received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), done_at TIMESTAMPTZ)`);
            await db.query('CREATE INDEX IF NOT EXISTS privacy_requests_store_idx ON privacy_requests (store_id, received_at DESC)');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

const str = (v, n) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, n));

async function record(db, storeId, body) {
    await ensureTables(db);
    const c = (body && body.customer) || {};
    const orders = Array.isArray(body && body.orders_requested) ? body.orders_requested.slice(0, 200).map(String) : [];
    const { rows } = await db.query(
        `INSERT INTO privacy_requests (store_id, kind, customer_id, email, phone, orders) VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id`,
        [storeId, 'data_request', str(c.id, 40), profiles.normEmail(c.email), profiles.normPhone(c.phone, 'IN'), JSON.stringify(orders)]);
    return rows[0] ? rows[0].id : null;
}

async function list(db, storeId) {
    await ensureTables(db);
    const { rows } = await db.query(
        'SELECT id, kind, customer_id, email, phone, status, received_at, done_at FROM privacy_requests WHERE store_id = $1 ORDER BY received_at DESC LIMIT 200', [storeId]);
    return rows;
}

async function one(db, storeId, id) {
    await ensureTables(db);
    const { rows } = await db.query('SELECT * FROM privacy_requests WHERE store_id = $1 AND id = $2', [storeId, parseInt(id, 10) || 0]);
    if (!rows[0]) throw Object.assign(new Error('Request not found'), { status: 404 });
    return rows[0];
}

const BY_COL = {
    customer_id: 'SELECT id FROM push_profiles WHERE store_id = $1 AND customer_id = $2 AND merged_into IS NULL LIMIT 1',
    phone: 'SELECT id FROM push_profiles WHERE store_id = $1 AND phone = $2 AND merged_into IS NULL LIMIT 1',
    email: 'SELECT id FROM push_profiles WHERE store_id = $1 AND email = $2 AND merged_into IS NULL LIMIT 1',
};

// Everything held about the shopper named in the request (empty if no contact).
async function exportOf(db, storeId, id) {
    const r = await one(db, storeId, id);
    await profiles.ensureTables(db);
    let pid = null;
    for (const [col, v] of [['customer_id', r.customer_id], ['phone', r.phone], ['email', r.email]]) {
        if (pid || !v) continue;
        const { rows } = await db.query(BY_COL[col], [storeId, v]);
        if (rows[0]) pid = rows[0].id;
    }
    const data = pid ? await profiles.get(db, storeId, pid) : null;
    // Logins with a one-time code (Shopper login), when the store uses it.
    if (data) data.logins = await require('./pass').loginHistory(db, storeId, pid).catch(() => []);
    return { request: { id: r.id, received_at: r.received_at, customer_id: r.customer_id, email: r.email, phone: r.phone, orders: r.orders }, found: !!data, data };
}

async function done(db, storeId, id) {
    await one(db, storeId, id);
    await db.query("UPDATE privacy_requests SET status = 'done', done_at = NOW() WHERE store_id = $1 AND id = $2", [storeId, parseInt(id, 10) || 0]);
    return one(db, storeId, id);
}

module.exports = { ensureTables, record, list, exportOf, done };
