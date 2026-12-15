'use strict';
// Identity scenarios shared by the Postgres and MongoDB test files. `env` gives:
//   db                        pool with .query(sql, params)
//   addSubscription(store, endpoint, profileId)
//   addOrderRow(store, orderId, profileId, email, phone)
//   count(table, store)       rows for the store
// Each test uses its own store id, so scenarios don't see each other.
const assert = require('node:assert/strict');
const profiles = require('../profiles');
const intent = require('../intent');

const get = async (db, store, id) => (await db.query('SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', [id, store])).rows[0];
const events = async (db, store, id) => (await db.query('SELECT kind, data, at FROM push_profile_events WHERE profile_id = $1 ORDER BY at DESC LIMIT 50', [id])).rows;
const deviceOf = async (db, store, ep) => (await db.query('SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 AND profile_id IS NOT NULL LIMIT 1', [store, ep])).rows[0];

module.exports = function scenarios(test, env, prefix) {
    const S = (name) => `${prefix}_${name}`;

    test('shared device: a second phone on the same browser gets its own profile', async () => {
        const { db } = env; const store = S('shared'); const ep = `https://fcm.googleapis.com/fcm/send/${store}`;
        const a = await profiles.fromLead(db, store, { phone: '9876500001', consent: true, consentChannels: ['whatsapp'], name: 'Asha' });
        await env.addSubscription(store, ep, a.id);
        const b = await profiles.fromLead(db, store, { endpoint: ep, phone: '9876500002', consent: true, consentChannels: ['whatsapp'], name: 'Ravi' });
        assert.notEqual(b.id, a.id);
        const A = await get(db, store, a.id), B = await get(db, store, b.id);
        assert.equal(A.phone, '+919876500001');
        assert.equal(A.merged_into, null);
        assert.equal(B.phone, '+919876500002');
        assert.equal(B.whatsapp_consent, true);
        assert.equal(Number((await deviceOf(db, store, ep)).profile_id), b.id);
        assert.ok((await events(db, store, a.id)).some((e) => e.kind === 'device_switch'));
        assert.ok((await events(db, store, b.id)).some((e) => e.kind === 'device_switch'));
    });

    test('shared device: consent given for one phone never lands on the other', async () => {
        const { db } = env; const store = S('consent'); const ep = `https://fcm.googleapis.com/fcm/send/${store}`;
        const a = await profiles.fromLead(db, store, { phone: '9876500011', consent: false });
        await env.addSubscription(store, ep, a.id);
        await profiles.fromLead(db, store, { endpoint: ep, phone: '9876500012', consent: true, consentChannels: ['whatsapp', 'sms'] });
        const A = await get(db, store, a.id);
        assert.equal(A.whatsapp_consent, false);
        assert.equal(A.sms_consent, false);
    });

    test('same person: a push-only browser profile is merged when the shopper leaves a phone', async () => {
        const { db } = env; const store = S('pushonly'); const ep = `https://fcm.googleapis.com/fcm/send/${store}`;
        const p = await profiles.resolve(db, store, { endpoint: ep, source: 'push' });
        await env.addSubscription(store, ep, p.id);
        await profiles.resolve(db, store, { endpoint: ep, source: 'push' });
        const lead = await profiles.fromLead(db, store, { endpoint: ep, phone: '9876500021', consent: true, consentChannels: ['whatsapp'] });
        assert.equal(lead.id, p.id);
        assert.equal((await get(db, store, p.id)).phone, '+919876500021');
    });

    test('a logged-in customer typing another phone does not move consent to the account', async () => {
        const { db } = env; const store = S('cust');
        const c = await profiles.resolve(db, store, { customerId: '9001', phone: '9876500031', source: 'order' });
        const r = await profiles.fromLead(db, store, { customerId: '9001', phone: '9876500032', consent: true, consentChannels: ['whatsapp'] });
        assert.notEqual(r.id, c.id);
        const C = await get(db, store, c.id), R = await get(db, store, r.id);
        assert.equal(C.customer_id, '9001');
        assert.equal(C.whatsapp_consent, false);
        assert.equal(R.customer_id, null);
        assert.equal(R.phone, '+919876500032');
    });

    test("an email that belongs to another person's profile stays there", async () => {
        const { db } = env; const store = S('email');
        const p = await profiles.resolve(db, store, { phone: '9876500041', email: 'family@example.com', source: 'order' });
        const r = await profiles.resolve(db, store, { phone: '9876500042', email: 'family@example.com', source: 'popup' });
        assert.notEqual(r.id, p.id);
        assert.equal((await get(db, store, p.id)).email, 'family@example.com');
        assert.equal((await get(db, store, r.id)).email, null);
    });

    test('phone and email profiles of one person merge', async () => {
        const { db } = env; const store = S('merge');
        const e = await profiles.resolve(db, store, { email: 'one@example.com', source: 'checkout' });
        const p = await profiles.resolve(db, store, { phone: '9876500051', source: 'popup' });
        const r = await profiles.resolve(db, store, { phone: '9876500051', email: 'one@example.com', source: 'order' });
        const keep = Math.min(e.id, p.id);
        assert.equal(r.id, keep);
        const K = await get(db, store, keep);
        assert.equal(K.phone, '+919876500051');
        assert.equal(K.email, 'one@example.com');
        assert.equal(K.last_order_at, null);
        assert.equal((await get(db, store, Math.max(e.id, p.id))).merged_into, keep);
    });

    test("fromOrder uses the order's time for last_order_at and never moves it back", async () => {
        const { db } = env; const store = S('orderdate');
        const newer = await profiles.fromOrder(db, store, { id: 1, total_price: '100', created_at: '2026-12-01T10:00:00Z', email: 'o@example.com' });
        assert.equal(new Date((await get(db, store, newer.id)).last_order_at).toISOString(), '2026-12-01T10:00:00.000Z');
        await profiles.fromOrder(db, store, { id: 2, total_price: '50', created_at: '2026-11-01T10:00:00Z', email: 'o@example.com' });
        const P = await get(db, store, newer.id);
        assert.equal(new Date(P.last_order_at).toISOString(), '2026-12-01T10:00:00.000Z');
        assert.equal(Number(P.orders_count), 2);
        assert.equal(Number(P.total_spent), 150);
    });

    test('an order is claimed once; a released claim can be taken again', async () => {
        const { db } = env; const store = S('claim');
        await intent.ensureTables(db);
        assert.equal(await intent.claim(db, store, 'order_webhook', '777'), true);
        assert.equal(await intent.claim(db, store, 'order_webhook', '777'), false);
        await intent.release(db, store, 'order_webhook', '777');
        assert.equal(await intent.claim(db, store, 'order_webhook', '777'), true);
    });

    test('customer redact clears the contact details kept on orders', async () => {
        const { db } = env; const store = S('redact');
        const p = await profiles.resolve(db, store, { phone: '9876500061', email: 'gone@example.com', source: 'order' });
        await env.addOrderRow(store, 'R1', p.id, 'gone@example.com', '+919876500061');
        assert.equal(await profiles.redact(db, store, { email: 'gone@example.com' }), 1);
        assert.equal(await get(db, store, p.id), undefined);
        assert.equal(await env.orderPii(store, 'R1'), null);
    });

    test('shop redact removes shopper data for that store only', async () => {
        const { db } = env; const store = S('shop'), other = S('shopother');
        await profiles.resolve(db, store, { phone: '9876500071', source: 'popup' });
        await profiles.resolve(db, other, { phone: '9876500071', source: 'popup' });
        await profiles.redactShop(db, store);
        assert.equal(await env.count('push_profiles', store), 0);
        assert.equal(await env.count('push_profile_events', store), 0);
        assert.equal(await env.count('push_profiles', other), 1);
    });
};
