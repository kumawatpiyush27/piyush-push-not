'use strict';
// Live storefront events as webhooks (live-events.js): what is sent, to whom, and what is not.
const test = require('node:test');
const assert = require('node:assert');
const webhooks = require('../webhooks');
const live = require('../live-events');

const profile = (o) => Object.assign({ id: 7, phone: '+919800000001', email: null, first_name: 'Asha', whatsapp_consent: true, sms_consent: false, email_consent: false, attributes: {} }, o);

// A database that knows only the three things forward() asks for.
function fakeDb({ destinations = [], profiles = {} } = {}) {
    const sent = [];
    return {
        sent,
        async query(sql, params) {
            if (/^CREATE|^ALTER/i.test(sql.trim())) return { rows: [] };
            if (/FROM webhook_destinations WHERE store_id = \$1 ORDER BY id/.test(sql)) return { rows: destinations.filter((d) => d.store_id === params[0]) };
            if (/SELECT id FROM webhook_destinations/.test(sql)) return { rows: destinations.filter((d) => d.store_id === params[0] && d.status === 'active' && d.events.indexOf(params[1]) !== -1).map((d) => ({ id: d.id })) };
            if (/FROM push_profiles WHERE id = \$1/.test(sql)) return { rows: profiles[params[0]] ? [profiles[params[0]]] : [] };
            if (/INSERT INTO webhook_events/.test(sql)) { sent.push(JSON.parse(params[3])); return { rows: [] }; }
            if (/INSERT INTO webhook_deliveries/.test(sql)) return { rows: [] };
            throw new Error('unexpected query: ' + sql.slice(0, 80));
        },
    };
}
const dest = (events, o) => Object.assign({ id: 1, store_id: 's1', name: 'Retner', url: 'https://example.com/h', secret: 'whsec_x', events, send_pii: true, preset: 'retner', status: 'active' }, o);
const VID = '11111111-1111-4111-8111-111111111111';
const batch = (events) => ({ vid: VID, sid: 'sess1', profileId: 7, source: 'script', events });
const ev = (type, props, url) => ({ id: type + '_1', type, props: props || {}, url: url || 'https://shop.example/products/whey', ts: new Date('2026-12-28T10:00:00Z') });

test('every storefront event type has a webhook name, except the three that already have one', () => {
    const visitors = require('../visitors');
    assert.ok(visitors);
    for (const name of Object.values(webhooks.LIVE_EVENTS)) assert.ok(webhooks.EVENTS.indexOf(name) !== -1, name);
    assert.strictEqual(live.nameOf('added_to_cart'), 'cart.item_added');
    assert.strictEqual(live.nameOf('signal'), 'behaviour.detected');
    assert.strictEqual(live.nameOf('custom_quiz_done'), 'custom.event');
    assert.strictEqual(live.nameOf('order_placed'), null);      // order.placed covers it
    assert.strictEqual(live.nameOf('push_subscribed'), null);   // push.subscribed covers it
    assert.strictEqual(live.nameOf('push_clicked'), null);      // push.clicked covers it (intent.js): one click, one event
    assert.ok(webhooks.EVENTS.includes('push.clicked'));
    assert.strictEqual(live.nameOf('nonsense'), null);
    assert.strictEqual(new Set(webhooks.EVENTS).size, webhooks.EVENTS.length, 'no event name twice');
});

test('a known contact adding to cart is sent as cart.item_added with product, cart and page', async () => {
    live.forget();
    const db = fakeDb({ destinations: [dest(['cart.item_added', 'product.viewed'])], profiles: { 7: profile() } });
    const n = await live.forward(db, 's1', batch([
        ev('product_viewed', { product_id: '99', title: 'Whey Protein', price: 1499 }),
        ev('added_to_cart', { product_id: '99', variant_id: '501', title: 'Whey Protein', price: 1499, quantity: 2, cart_token: 'tok', cart_value: 2998, currency: 'INR', item_count: 2 }),
        ev('page_viewed', { page_type: 'product' }),   // not ticked
    ]));
    assert.strictEqual(n, 2);
    assert.deepStrictEqual(db.sent.map((p) => p.type), ['product.viewed', 'cart.item_added']);
    const d = db.sent[1].data;
    assert.strictEqual(d.customer.phone, '+919800000001');
    assert.strictEqual(d.customer.profile_id, 7);
    assert.strictEqual(d.visitor_id, VID);
    assert.strictEqual(d.session_id, 'sess1');
    assert.deepStrictEqual(d.event, { id: 'added_to_cart_1', name: 'added_to_cart', at: '2026-12-28T10:00:00.000Z', source: 'script' });
    assert.deepStrictEqual(d.page, { type: 'product', label: 'Product page', path: '/products/whey', url: 'https://shop.example/products/whey' });
    assert.deepStrictEqual(d.product, { id: '99', title: 'Whey Protein', variant_id: '501', price: 1499, quantity: 2 });
    assert.deepStrictEqual(d.cart, { token: 'tok', value: 2998, items: 2, currency: 'INR' });
    assert.strictEqual(d.properties.quantity, 2);
});

test('a micro behaviour and a search carry their own block', async () => {
    live.forget();
    const db = fakeDb({ destinations: [dest(['behaviour.detected', 'search.performed', 'custom.event'])], profiles: { 7: profile() } });
    await live.forward(db, 's1', batch([
        ev('signal', { kind: 'size_chart_opened', product_id: '99', title: 'Whey Protein' }),
        ev('searched', { query: 'creatine' }, 'https://shop.example/search?q=creatine'),
        ev('custom_quiz_done', { score: 4 }),
    ]));
    assert.deepStrictEqual(db.sent.map((p) => p.type), ['behaviour.detected', 'search.performed', 'custom.event']);
    assert.strictEqual(db.sent[0].data.behaviour, 'size_chart_opened');
    assert.strictEqual(db.sent[0].data.product.id, '99');
    assert.deepStrictEqual(db.sent[1].data.search, { query: 'creatine' });
    assert.strictEqual(db.sent[1].data.page.type, 'search');
    assert.strictEqual(db.sent[2].data.event.custom_name, 'quiz_done');
});

test('nothing is sent for an anonymous visitor, a contact without consent, or a store that ticked nothing', async () => {
    live.forget();
    let db = fakeDb({ destinations: [dest(['cart.item_added'])], profiles: { 7: profile() } });
    assert.strictEqual(await live.forward(db, 's1', Object.assign(batch([ev('added_to_cart')]), { profileId: null })), 0);

    live.forget();
    db = fakeDb({ destinations: [dest(['cart.item_added'])], profiles: { 7: profile({ whatsapp_consent: false }) } });
    assert.strictEqual(await live.forward(db, 's1', batch([ev('added_to_cart')])), 0);
    assert.strictEqual(db.sent.length, 0);

    live.forget();
    db = fakeDb({ destinations: [dest(['lead.captured'])], profiles: { 7: profile() } });
    assert.strictEqual(await live.forward(db, 's1', batch([ev('added_to_cart')])), 0);

    live.forget();
    db = fakeDb({ destinations: [dest(['cart.item_added'], { status: 'paused' })], profiles: { 7: profile() } });
    assert.strictEqual(await live.forward(db, 's1', batch([ev('added_to_cart')])), 0);
});

test('one visitor cannot flood a destination', async () => {
    live.forget();
    const db = fakeDb({ destinations: [dest(['page.viewed'])], profiles: { 7: profile() } });
    const many = Array.from({ length: live.CAP_PER_VISITOR + 30 }, (_, i) => Object.assign(ev('page_viewed'), { id: 'p' + i }));
    const other = '22222222-2222-4222-8222-222222222222';
    const n = await live.forward(db, 's1', Object.assign(batch(many), { vid: other }));
    assert.strictEqual(n, live.CAP_PER_VISITOR);
});

test('a live event is dropped at delivery once the contact can no longer be reached', () => {
    assert.strictEqual(webhooks.needsContact('product.viewed'), true);
    assert.strictEqual(webhooks.needsContact('cart.abandoned'), true);
    assert.strictEqual(webhooks.needsContact('visit.ended'), true);
    assert.strictEqual(webhooks.needsContact('lead.captured'), false);
    assert.strictEqual(webhooks.needsContact('consent.changed'), false);
});
