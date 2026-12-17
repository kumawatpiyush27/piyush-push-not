'use strict';
// The persona engine (personas.js) is pure: events in, estimate out.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../personas');

const T0 = Date.parse('2026-12-17T08:00:00Z');
const SHOP = 'https://shop.example';
// ev(type, props, minute, path, session)
const ev = (type, props, min, path, sid) => ({ type, props: props || {}, ts: new Date(T0 + (min || 0) * 60000).toISOString(), page_url: SHOP + (path || '/products/whey'), sid: sid || 's1' });
const page = (path, min, type, title, sid) => ev('page_viewed', { page_type: type || 'page', path, title }, min, path, sid);
const product = (id, min, sid, extra) => ev('product_viewed', Object.assign({ product_id: String(id), title: 'Product ' + id, price: 999 }, extra || {}), min, '/products/p' + id, sid);
const add = (id, min, value, extra) => ev('added_to_cart', Object.assign({ product_id: String(id), title: 'Product ' + id, quantity: 1, cart_value: value || 999, currency: 'INR', item_count: 1 }, extra || {}), min, '/products/p' + id);
const signal = (kind, min, props) => ev('signal', Object.assign({ kind }, props || {}), min);
const engaged = (min, props) => ev('page_engaged', Object.assign({ pv: 'pv' + min, page_type: 'product' }, props), min);
const run = (events, ctx) => P.analyze(events, Object.assign({ now: T0 + 6 * 3600000 }, ctx || {}));
const keys = (a) => a.personas.map((p) => p.key);
const get = (a, key) => a.personas.find((p) => p.key === key);

test('nothing in, nothing out', () => {
    const a = run([]);
    assert.equal(a.primary, null); assert.deepEqual(a.personas, []); assert.equal(a.left, false); assert.equal(a.metrics.events, 0);
    assert.equal(P.analyze(null).primary, null);
});

test('one short page view is a bounce', () => {
    const a = run([page('/', 0, 'home'), engaged(0, { pv: 'a', page_type: 'home', active_ms: 4000, scroll_pct: 10 })]);
    assert.equal(a.stage, 'bounced'); assert.equal(a.primary, 'bounced'); assert.equal(a.left, true);
    assert.match(get(a, 'bounced').reasons[0], /Left after 4s/);
    // One page read for a minute is not a bounce.
    const b = run([page('/', 0, 'home'), engaged(0, { pv: 'a', page_type: 'home', active_ms: 70000 })]);
    assert.equal(b.stage, 'browsing'); assert.equal(get(b, 'bounced'), undefined);
});

test('delivery worry: policy page, pincode check, left the cart', () => {
    const a = run([product(1, 0), add(1, 1), page('/policies/shipping-policy', 2, 'policy', 'Shipping policy – Shop'), signal('pincode_checked', 3, { product_id: '1' })]);
    assert.equal(a.stage, 'cart'); assert.equal(a.concern, 'shipping_concern'); assert.equal(get(a, 'shipping_concern').confidence, 'high');
    assert.deepEqual(get(a, 'shipping_concern').products.map((p) => p.product_id), ['1']);
    assert.equal(P.summaryOf(a), 'Left a cart · likely reason: Worried about delivery');
    assert.deepEqual(P.contactTags(a), ['persona:shipping_concern', 'left:cart']);
    assert.ok(a.tags.includes('left') && a.tags.includes('stage:cart') && a.tags.includes('concern:shipping_concern'));
});

test('trust: long read of the reviews without adding to cart', () => {
    const a = run([product(1, 0), engaged(1, { product_id: '1', active_ms: 80000, scroll_pct: 90, sections: { reviews: 42000 } }), signal('review_interaction', 1, { product_id: '1' }), page('/pages/about-us', 2, 'page', 'About us')]);
    assert.equal(a.concern, 'trust_seeker'); assert.equal(get(a, 'trust_seeker').confidence, 'high');
    assert.ok(get(a, 'trust_seeker').reasons.some((r) => /reviews of Product 1 for 42s/.test(r)));
    assert.equal(a.stage, 'product');
});

test('reviews_read alone counts until the page report arrives, and is not counted twice', () => {
    const early = run([product(1, 0), signal('reviews_read', 1, { product_id: '1', seconds: 10 })]);
    assert.equal(get(early, 'trust_seeker').score, 3);
    const both = run([product(1, 0), signal('reviews_read', 1, { product_id: '1', seconds: 10 }), engaged(2, { product_id: '1', active_ms: 30000, sections: { reviews: 10000 } })]);
    assert.equal(get(both, 'trust_seeker').score, 5);   // 3 for the time + 2 for not adding to cart
});

test('product doubt names the topic and the product', () => {
    const a = run([product(7, 0, 's1', { title: 'Ashwagandha Capsules' }), signal('info_opened', 1, { product_id: '7', topic: 'ingredients' }), signal('info_opened', 1, { product_id: '7', topic: 'ingredients' }),
        signal('info_opened', 2, { product_id: '7', topic: 'how_to_use' }), engaged(3, { product_id: '7', active_ms: 120000, sections: { ingredients: 50000 } }), ev('searched', { query: 'side effects of ashwagandha' }, 4, '/search')]);
    const p = get(a, 'product_doubt');
    assert.equal(a.concern, 'product_doubt'); assert.equal(p.topic, 'ingredients'); assert.equal(p.products[0].title, 'Ashwagandha Capsules');
    assert.ok(p.reasons.some((r) => /Opened ingredients on Ashwagandha Capsules/.test(r)) || p.reasons.some((r) => /Read ingredients of Ashwagandha Capsules/.test(r)));
    assert.equal(a.focus.product_id, '7');
});

test('price: coupon search, sale collection, coupon tried, cart trimmed', () => {
    const a = run([ev('searched', { query: 'Coupon code' }, 0, '/search'), ev('collection_viewed', { handle: 'sale-under-999' }, 1, '/collections/sale-under-999?sort_by=price-ascending'),
        product(1, 2), add(1, 3, 1998, { item_count: 2 }), ev('removed_from_cart', { product_id: '2', title: 'Product 2', quantity: 1, cart_value: 999, item_count: 1 }, 4), signal('coupon_tried', 5), ev('cart_viewed', {}, 5), ev('cart_viewed', {}, 6), ev('cart_viewed', {}, 7)]);
    assert.equal(a.concern, 'price_sensitive'); assert.equal(get(a, 'price_sensitive').confidence, 'high'); assert.equal(a.metrics.cart_value, 999);
});

test('size, option, payment, stock, help, not found', () => {
    assert.equal(run([product(1, 0), signal('size_chart_opened', 1, { product_id: '1' })]).concern, 'size_unsure');
    assert.equal(run([product(1, 0), signal('variant_switched', 1, { product_id: '1', option: 'Size', count: 4 })]).concern, 'size_unsure');
    assert.equal(run([product(1, 0), signal('variant_switched', 1, { product_id: '1', option: 'Flavour', count: 3 }), signal('variant_switched', 2, { product_id: '1', option: 'Flavour', count: 5 })]).concern, 'variant_undecided');
    assert.equal(run([product(1, 0), signal('variant_switched', 1, { product_id: '1', option: 'Flavour', count: 2 })]).concern, null);
    const pay = run([product(1, 0), add(1, 1), ev('checkout_started', {}, 2), ev('contact_entered', {}, 3), ev('address_entered', {}, 4), ev('payment_selected', {}, 5)]);
    assert.equal(pay.stage, 'payment'); assert.equal(pay.concern, 'payment_concern');
    const addr = run([product(1, 0), add(1, 1), ev('checkout_started', {}, 2), ev('address_entered', {}, 4)]);
    assert.equal(addr.stage, 'checkout'); assert.equal(addr.concern, 'shipping_concern');
    assert.equal(run([product(1, 0, 's1', { available: false })]).concern, 'stock_blocked');
    assert.equal(run([product(1, 0), signal('notify_me_clicked', 1, { product_id: '1' })]).concern, 'stock_blocked');
    assert.equal(run([page('/pages/contact', 0, 'page', 'Contact us'), signal('chat_opened', 1)]).concern, 'support_seeker');
    assert.equal(run([ev('searched', { query: 'blue kurta' }, 0, '/search'), ev('searched', { query: 'kurta blue cotton' }, 1, '/search'), ev('searched', { query: 'kurta' }, 2, '/search')]).concern, 'search_frustrated');
    assert.equal(run([ev('searched', { query: 'xyz' }, 0, '/search'), signal('search_no_results', 0, { query: 'xyz' })]).concern, 'search_frustrated');
    // A search that led to a product is not frustration.
    assert.equal(run([ev('searched', { query: 'kurta' }, 0, '/search'), product(1, 1), ev('searched', { query: 'shirt' }, 2, '/search'), product(2, 3)]).concern, null);
});

test('words in a search are not over-read', () => {
    assert.equal(get(run([ev('searched', { query: 'COD available?' }, 0, '/search')]), 'stock_blocked'), undefined);
    assert.equal(run([ev('searched', { query: 'COD available?' }, 0, '/search')]).concern, 'payment_concern');
    assert.equal(run([ev('searched', { query: 'whey protein' }, 0, '/search'), product(1, 1)]).concern, null);
});

test('a product whose name sounds like a policy or a gift is not read as one', () => {
    const a = run([page('/products/gift-box-return-pack', 0, 'product', 'Gift box'), product(1, 0, 's1', { title: 'Gift box' })]);
    assert.equal(a.concern, null); assert.equal(get(a, 'gift_shopper'), undefined); assert.equal(get(a, 'returns_concern'), undefined);
});

test('comparison: back and forth between two products', () => {
    const a = run([product(1, 0), product(2, 1), product(1, 2), product(3, 3), product(4, 4)]);
    assert.equal(a.style, 'comparison_shopper');
    assert.ok(get(a, 'comparison_shopper').reasons.some((r) => /back and forth between Product 1 and Product 2/.test(r)));
});

test('researcher: the same product on three visits, never carted', () => {
    const a = run([product(5, 0, 's1'), product(5, 200, 's2'), product(5, 300, 's3')]);
    assert.equal(a.style, 'researcher'); assert.equal(get(a, 'researcher').confidence, 'high'); assert.equal(a.metrics.sessions, 3);
});

test('window shopper: many quick looks, nothing deeper', () => {
    const events = [page('/', 0, 'home')];
    for (let i = 1; i <= 5; i++) { events.push(page('/products/p' + i, i, 'product')); events.push(product(i, i)); events.push(engaged(i, { pv: 'p' + i, product_id: String(i), active_ms: 5000 })); }
    const a = run(events);
    assert.equal(a.concern, null); assert.ok(keys(a).includes('window_shopper'));
});

test('ready buyer, bulk buyer, gift shopper, returning customer', () => {
    const fast = run([product(1, 0), add(1, 0.5), ev('checkout_started', { cart_value: 999 }, 2)]);
    assert.ok(keys(fast).includes('ready_buyer')); assert.equal(fast.stage, 'checkout');
    assert.ok(keys(run([product(1, 0), add(1, 5, 4995, { quantity: 5, item_count: 5 })])).includes('bulk_buyer'));
    assert.ok(keys(run([ev('searched', { query: 'birthday gift for her' }, 0, '/search'), ev('collection_viewed', { handle: 'gift-hampers' }, 1, '/collections/gift-hampers')])).includes('gift_shopper'));
    const loyal = run([product(1, 0)], { orders: 4 });
    assert.equal(loyal.style, 'loyal_customer'); assert.equal(get(loyal, 'loyal_customer').confidence, 'medium');
});

test('an order closes the journey; what comes later is a new one', () => {
    const bought = run([product(1, 0), page('/policies/shipping-policy', 1, 'policy'), add(1, 2), ev('checkout_started', {}, 3), ev('order_placed', { value: 999 }, 5), page('/thank-you', 6)]);
    assert.equal(bought.stage, 'ordered'); assert.equal(bought.ordered, true); assert.equal(bought.concern, null); assert.equal(bought.left, false);
    assert.deepEqual(P.contactTags(bought).filter((t) => /^left:/.test(t)), []);
    assert.equal(P.summaryOf(bought), 'Ordered');
    // Back two hours later, looking at returns: a new journey, and a customer.
    const again = run([product(1, 0), add(1, 2), ev('order_placed', {}, 5), page('/policies/refund-policy', 130, 'policy', 'Refund policy', 's2'), product(2, 131, 's2')]);
    assert.equal(again.ordered, false); assert.equal(again.stage, 'product'); assert.equal(again.concern, 'returns_concern'); assert.ok(keys(again).includes('loyal_customer'));
});

test('still on the store: not "left" yet; old behaviour is not read', () => {
    const live = P.analyze([product(1, 0), add(1, 1)], { now: T0 + 5 * 60000 });
    assert.equal(live.left, false); assert.ok(!live.tags.includes('left')); assert.deepEqual(P.contactTags(live).filter((t) => /^left:/.test(t)), []);
    const old = P.analyze([product(1, 0), signal('size_chart_opened', 1, { product_id: '1' })], { now: T0 + 40 * 86400000 });
    assert.equal(old.metrics.events, 0); assert.equal(old.primary, null);
});

test('page reports are cumulative per page view', () => {
    const a = run([product(1, 0), engaged(1, { pv: 'x', product_id: '1', active_ms: 20000, sections: { reviews: 5000 } }), engaged(2, { pv: 'x', product_id: '1', active_ms: 60000, sections: { reviews: 9000 } })]);
    assert.equal(a.metrics.active_seconds, 60); assert.ok(get(a, 'trust_seeker').reasons[0].includes('9s'));
});

test('unknown signals, bad rows and string props are tolerated', () => {
    const a = run([{ type: 'signal', props: '{"kind":"size_chart_opened","product_id":"1"}', ts: new Date(T0).toISOString() }, { type: 'signal', props: { kind: 'made_up' }, ts: new Date(T0).toISOString() }, { type: 'x' }, null, { type: 'page_viewed', ts: 'nope' }]);
    assert.equal(a.concern, 'size_unsure'); assert.equal(a.metrics.events, 2);
});

test('the strongest concern leads; every reported persona is in the catalogue', () => {
    const a = run([product(1, 0), signal('size_chart_opened', 1, { product_id: '1' }), page('/policies/shipping-policy', 2, 'policy'), signal('pincode_checked', 3, { product_id: '1' }), signal('shipping_info_opened', 3, { product_id: '1' })]);
    assert.equal(a.concern, 'shipping_concern'); assert.equal(a.primary, 'shipping_concern'); assert.ok(keys(a).includes('size_unsure'));
    for (const p of a.personas) { assert.ok(P.CATALOGUE[p.key]); assert.ok(p.score >= P.MIN_SCORE); assert.ok(p.reasons.length <= 4); }
    for (const k of Object.keys(P.CATALOGUE)) { assert.ok(P.GROUPS[P.CATALOGUE[k].group]); assert.ok(P.CATALOGUE[k].means && P.CATALOGUE[k].action && P.CATALOGUE[k].short); }
});

test('a visitor who is still there is not described as having left', () => {
    const now = T0 + 5 * 60000;
    const a = run([ev('checkout_started', { cart_value: 999, currency: 'INR', item_count: 1 }, 0, '/checkouts/x')], { now });
    assert.equal(a.stage, 'checkout'); assert.equal(a.left, false);
    assert.equal(P.summaryOf(a), 'In checkout'); assert.equal(P.stageLabel(a.stage, a.left), 'In checkout');
    const later = run([ev('checkout_started', { cart_value: 999, currency: 'INR', item_count: 1 }, 0, '/checkouts/x')]);
    assert.equal(later.left, true); assert.equal(P.summaryOf(later), 'Left at checkout'); assert.equal(P.stageLabel(later.stage, later.left), 'Left at checkout');
    for (const s of P.STAGES) assert.ok(P.STAGE_NOW[s] && P.STAGE_LABEL[s], s);
});

test('stopping at a step is only read after a pause', () => {
    const steps = [product(1, 0), add(1, 1), ev('checkout_started', { cart_value: 999 }, 2, '/checkouts/x'), ev('payment_selected', { cart_value: 999 }, 3, '/checkouts/x')];
    // One minute after choosing a payment method: still paying, no hesitation read.
    const fresh = run(steps, { now: T0 + 4 * 60000 });
    assert.equal(fresh.stage, 'payment'); assert.equal(get(fresh, 'payment_concern'), undefined); assert.equal(fresh.left, false);
    // Ten minutes later with no order: they stopped there (the visit itself is not over yet).
    const stuck = run(steps, { now: T0 + 13 * 60000 });
    assert.match(get(stuck, 'payment_concern').reasons[0], /did not finish/); assert.equal(stuck.left, false);
    // A visitor who landed a few seconds ago has not bounced.
    const landed = run([page('/', 0, 'home')], { now: T0 + 20000 });
    assert.equal(get(landed, 'bounced'), undefined); assert.equal(P.summaryOf(landed), 'Just arrived');
});
