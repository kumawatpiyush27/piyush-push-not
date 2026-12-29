'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeDb } = require('./fake-db');
const intent = require('../intent');

const P = {
    1: { id: 1, phone: '+919876543210', email: 'a@b.in', first_name: 'Riya', whatsapp_consent: true, sms_consent: false, email_consent: false, attributes: {} },
    2: { id: 2, phone: '+919800000000', whatsapp_consent: false, sms_consent: false, email_consent: false, attributes: {} },
};

function world({ events = ['cart.abandoned'], carts = [], claimed = new Set() } = {}) {
    const emitted = [];
    const db = new FakeDb()
        .on(/^SELECT store_id, ARRAY_AGG/, () => [{ store_id: 'glowbar', events }])
        .on(/FROM push_carts c JOIN subscriptions/, () => carts)
        .on(/FROM abandoned_checkouts a/, () => [])
        .on(/FROM push_product_views v/, () => [])
        .on(/FROM push_events/, () => [])
        .on(/FROM webhook_intent_log WHERE store_id = \$1 AND kind = 'checkout'/, () => [])
        .on(/^SELECT \* FROM push_profiles WHERE id/, ([id]) => (P[id] ? [P[id]] : []))
        .on(/^INSERT INTO webhook_intent_log/, ([s, k, ref]) => { const key = k + ':' + ref; if (claimed.has(key)) return []; claimed.add(key); return [{ ref }]; })
        .on(/^SELECT id FROM webhook_destinations/, () => [{ id: 3 }])
        .on(/^INSERT INTO webhook_events/, (p) => { emitted.push({ type: p[2], payload: JSON.parse(p[3]) }); return []; })
        .on(/^INSERT INTO webhook_deliveries/, () => []);
    return { db, emitted, claimed };
}

const cart = (token, profile_id) => ({ cart_token: token, item_count: 2, total_price: '1299.00', currency: 'INR', items: [{ title: 'Serum', quantity: 2, price: 649.5 }], store_domain: 'glowbar.com', updated_at: new Date(), profile_id });

test('customerOf shares contact details only for agreed channels', () => {
    const c = intent.customerOf(P[1]);
    assert.equal(c.phone, '+919876543210');
    assert.equal(c.email, undefined);
    assert.deepEqual(c.consent, { whatsapp: true, sms: false, email: false });
    assert.equal(intent.reachable(P[2]), false);
});

test('a lead carries the name of its own contact, and only what reads like a name', async () => {
    const named = (first_name) => ({ query: async () => ({ rows: [{ id: 5, first_name }] }) });
    const nameOf = (first_name, lead = { id: 5 }) => intent.leadFirstName(named(first_name), lead);
    for (const name of ['Asha', 'आशा', "D'Arcy Anne-Marie", 'Dr. Rao']) assert.equal(await nameOf(name), name);
    for (const text of ['evil.com', 'https://evil.example', 'Win 500', 'Call +91', 'x'.repeat(60), '', null]) assert.equal(await nameOf(text), '', String(text));
    assert.equal(await nameOf('Asha', { id: 5, weak: true }), '', 'the number belongs to another contact');
    const down = { query: async () => { throw new Error('database down'); } };
    assert.equal(await intent.leadFirstName(down, { id: 5 }), '', 'the lead itself must not fail');
});

test('an abandoned cart of a reachable contact is sent once', async () => {
    const w = world({ carts: [cart('tok1', 1)] });
    const s1 = await intent.run(w.db);
    assert.equal(s1.cart, 1);
    assert.equal(w.emitted[0].type, 'cart.abandoned');
    assert.equal(w.emitted[0].payload.data.cart.total, 1299);
    assert.equal(w.emitted[0].payload.data.customer.phone, '+919876543210');
    const s2 = await intent.run(w.db); // same cart again (e.g. overlapping cron)
    assert.equal(s2.cart, 0);
    assert.equal(w.emitted.length, 1);
});

test('contacts without any messaging consent are skipped', async () => {
    const w = world({ carts: [cart('tok2', 2)] });
    const s = await intent.run(w.db);
    assert.equal(s.cart, 0);
    assert.equal(s.skipped, 1);
    assert.equal(w.emitted.length, 0);
});

test('stores without a destination for an event are not scanned for it', async () => {
    const w = world({ events: ['browse.abandoned'], carts: [cart('tok3', 1)] });
    await intent.run(w.db);
    assert.ok(!w.db.log.some((q) => /FROM push_carts/.test(q.sql)));
});
