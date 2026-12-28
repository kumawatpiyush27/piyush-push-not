'use strict';
// journey.js: the path of a visit, the page a visitor was identified on, the
// products by interest and which message fits. Pure, no database.
const test = require('node:test');
const assert = require('node:assert/strict');
const journey = require('../journey');
const personas = require('../personas');

const T0 = Date.parse('2026-12-20T10:00:00Z');
let n = 0;
const at = (min, type, props, path) => ({ type, props: props || {}, page_url: 'https://shop.example' + (path || '/'), ts: new Date(T0 + min * 60000 + (n++)).toISOString(), sid: 's1' });
const NOW = new Date(T0 + 3 * 3600e3);

// Home -> collection -> product (read reviews, added to cart) -> cart -> checkout.
const visit = () => [
    at(0, 'page_viewed', { page_type: 'home', path: '/', title: 'Fig Store' }, '/?utm_source=meta'),
    at(1, 'page_viewed', { page_type: 'collection', path: '/collections/bedsheets', title: 'Bedsheets – Fig Store' }, '/collections/bedsheets'),
    at(1, 'collection_viewed', { handle: 'bedsheets', title: 'Bedsheets – Fig Store' }, '/collections/bedsheets'),
    at(2, 'page_viewed', { page_type: 'product', path: '/products/cotton-sheet', title: 'Cotton Sheet – Fig Store' }, '/products/cotton-sheet'),
    at(2, 'product_viewed', { product_id: '77', title: 'Cotton Sheet', price: 1499 }, '/products/cotton-sheet?variant=1'),
    at(3, 'signal', { kind: 'reviews_read', product_id: '77' }, '/products/cotton-sheet'),
    at(4, 'page_engaged', { pv: 'p1', page_type: 'product', product_id: '77', active_ms: 95000, scroll_pct: 80 }, '/products/cotton-sheet'),
    at(4, 'added_to_cart', { product_id: '77', title: 'Cotton Sheet', quantity: 1, cart_value: 1499, currency: 'INR', item_count: 1 }, '/products/cotton-sheet'),
    at(5, 'page_viewed', { page_type: 'cart', path: '/cart', title: 'Your cart' }, '/cart'),
    at(6, 'checkout_started', { cart_value: 1499, currency: 'INR', item_count: 1 }, '/checkouts/cn/abc/information'),
    at(7, 'contact_entered', {}, '/checkouts/cn/abc/shipping'),
];

test('page types come from the address, with the script\'s page type as a fallback', () => {
    assert.equal(journey.typeOf('/'), 'home');
    assert.equal(journey.typeOf('/collections/all/products/x'), 'product');
    assert.equal(journey.typeOf('/collections/all'), 'collection');
    assert.equal(journey.typeOf('/search'), 'search');
    assert.equal(journey.typeOf('/checkouts/cn/abc/payment'), 'checkout');
    assert.equal(journey.typeOf('/policies/refund-policy'), 'policy');
    assert.equal(journey.typeOf('/pages/about'), 'page');
    assert.equal(journey.typeOf('/apps/push/account'), 'account');
    assert.equal(journey.typeOf('/weird', 'collection'), 'collection');
    assert.equal(journey.typeOf('/weird'), 'other');
    assert.equal(journey.locOf('https://shop.example/en-in/products/X?variant=2#top').path, '/products/x');
    assert.equal(journey.locOf('https://shop.example/collections/a/').path, '/collections/a');
});

test('a visit reads as entry page, exit page and the pages in between', () => {
    const j = journey.read(visit(), { now: NOW });
    assert.equal(j.entry.type, 'home'); assert.equal(j.entry.path, '/');
    assert.equal(j.exit.type, 'checkout');
    assert.deepEqual(j.steps.map((s) => s.type), ['home', 'collection', 'product', 'cart', 'checkout'], 'checkout addresses are one step');
    assert.equal(j.visit.pages, 5);
    assert.equal(j.steps[1].title, 'Bedsheets', 'the store name is cut off the page title');
    assert.equal(j.steps[2].title, 'Cotton Sheet'); assert.equal(j.steps[2].seconds, 95);
    assert.equal(j.steps[0].seconds, null, 'no time report for that page');
    assert.deepEqual(j.by_type, { home: 1, collection: 1, product: 1, cart: 1, checkout: 1 });
    assert.equal(j.top_product.product_id, '77'); assert.equal(j.top_product.level, 'high'); assert.equal(j.top_product.added_to_cart, true);
    assert.deepEqual(j.micro.map((m) => [m.kind, m.count, m.product_id]), [['reviews_read', 1, '77']]);
});

test('only the latest visit makes the path; products count across visits', () => {
    const old = [at(-3000, 'page_viewed', { page_type: 'product', path: '/products/pillow' }, '/products/pillow'), at(-3000, 'product_viewed', { product_id: '5', title: 'Pillow', price: 499 }, '/products/pillow')];
    const j = journey.read(old.concat(visit()), { now: NOW });
    assert.equal(j.entry.type, 'home');
    assert.deepEqual(j.products.map((p) => p.product_id), ['77', '5']);
    assert.equal(j.products[1].level, 'low');
    assert.equal(journey.read([], { now: NOW }), null);
});

test('identified on: the page at that moment, and its product or the last product seen', () => {
    const ev = visit();
    const onProduct = journey.identifiedOn(ev, new Date(T0 + 4.5 * 60000));
    assert.equal(onProduct.type, 'product'); assert.equal(onProduct.label, 'Product page'); assert.equal(onProduct.title, 'Cotton Sheet');
    assert.deepEqual(onProduct.product, { product_id: '77', title: 'Cotton Sheet', price: 1499, url: 'https://shop.example/products/cotton-sheet' });
    assert.equal(onProduct.product_from, 'page');
    const atCheckout = journey.identifiedOn(ev, new Date(T0 + 8 * 60000));
    assert.equal(atCheckout.type, 'checkout'); assert.equal(atCheckout.product.product_id, '77'); assert.equal(atCheckout.product_from, 'last_viewed');
    const onHome = journey.identifiedOn(ev, new Date(T0 + 0.5 * 60000));
    assert.equal(onHome.type, 'home'); assert.equal(onHome.product, null);
    assert.equal(journey.identifiedOn(ev).type, 'checkout', 'without a time: everything stored so far');
    assert.equal(journey.identifiedOn([]), null);
});

test('the suggested message follows the concern, else the step they stopped at', () => {
    const a = personas.analyze(visit(), { now: NOW });
    const m = journey.messageFor(a);
    assert.equal(a.stage, 'checkout');
    assert.ok(journey.MESSAGE_TYPES.includes(m.type));
    assert.equal(m.product.product_id, '77');
    if (!a.concern) { assert.equal(m.type, 'checkout_reminder'); assert.equal(m.based_on, 'stage'); }
    // A delivery worry wins over the step.
    const worried = visit().concat([at(8, 'signal', { kind: 'pincode_checked', product_id: '77' }, '/products/cotton-sheet'),
        at(9, 'page_viewed', { page_type: 'policy', path: '/policies/shipping-policy', title: 'Shipping policy' }, '/policies/shipping-policy'),
        at(9, 'signal', { kind: 'shipping_info_opened', product_id: '77' }, '/products/cotton-sheet')]);
    const w = personas.analyze(worried, { now: NOW });
    assert.equal(w.concern, 'shipping_concern');
    const wm = journey.messageFor(w);
    assert.equal(wm.type, 'delivery_info'); assert.equal(wm.based_on, 'concern'); assert.ok(wm.why.startsWith('Worried about delivery'));
    // Ordered: thank you, never a reminder.
    const bought = personas.analyze(visit().concat([at(10, 'order_placed', {}, '/checkouts/cn/abc/thank-you')]), { now: NOW });
    assert.equal(journey.messageFor(bought).type, 'thank_you');
    assert.equal(journey.messageFor(null), null);
});

test('the webhook block carries stage, personas with reasons, path, interest and micro-behaviour', () => {
    const ev = visit();
    const a = personas.analyze(ev, { now: NOW });
    a.journey = journey.read(ev, { now: NOW });
    const p = journey.payload(a);
    assert.equal(p.stage, 'checkout'); assert.equal(p.left, true); assert.equal(p.ordered, false);
    assert.equal(p.journey.entry.type, 'home'); assert.equal(p.journey.exit.type, 'checkout'); assert.equal(p.journey.steps.length, 5);
    assert.equal(p.interest.top_product.title, 'Cotton Sheet');
    assert.equal(p.micro_behaviours[0].kind, 'reviews_read');
    assert.ok(p.suggested_message && p.suggested_message.type);
    assert.ok(Array.isArray(p.personas));
    for (const x of p.personas) assert.ok(x.key && x.label && x.confidence && Array.isArray(x.reasons));
    assert.equal(p.metrics.cart_value, 1499);
    assert.ok(!JSON.stringify(p).includes('phone'), 'no contact details in the reading');
    assert.deepEqual(journey.payload(null), {});
});

test('page report: where a period\'s contacts were identified', () => {
    const r = journey.pageReport([
        { type: 'product', path: '/products/a', title: 'A' }, { type: 'product', path: '/products/a', title: 'A' }, { type: 'product', path: '/products/b', title: 'B' },
        { type: 'checkout', path: '/checkouts/cn/1/information', title: null }, { type: 'checkout', path: '/checkouts/cn/2/payment', title: null }, { type: 'home', path: '/', title: 'Home' }, null,
    ]);
    assert.equal(r.total, 7); assert.equal(r.recorded, 6);
    assert.deepEqual(r.by_type.map((x) => [x.type, x.contacts]), [['product', 3], ['checkout', 2], ['home', 1]]);
    assert.equal(r.by_type[0].share, 50);
    assert.deepEqual(r.top_pages.slice(0, 2).map((x) => [x.title, x.contacts]), [['A', 2], ['Checkout', 2]]);
    assert.deepEqual(journey.pageReport([]), { total: 0, recorded: 0, by_type: [], top_pages: [] });
});
