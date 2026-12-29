'use strict';
// Smart popups (smart-popups.js): settings, the texts shoppers get, and the results tally.
const test = require('node:test');
const assert = require('node:assert/strict');
const sp = require('../smart-popups');
const popups = require('../popups');

const lead = popups.normalizeLead({});
const brand = popups.normalizeBrand({});

test('everything ships off', () => {
    const s = sp.normalize({});
    assert.equal(s.enabled, false);
    assert.equal(sp.CONCERNS.length, 14);
    for (const k of sp.CONCERNS) assert.equal(s.rules[k].enabled, false, k);
    assert.deepEqual(sp.storefront(s, lead, brand), { enabled: false });
    // The main switch alone serves nothing: no rule is on.
    assert.deepEqual(sp.storefront(sp.normalize({ enabled: true }), lead, brand), { enabled: false });
});

test('a partial save keeps the rest', () => {
    const a = sp.normalize({ enabled: true, facts: { delivery_days: '3–5' }, rules: { delivery: { enabled: true, title: 'Fast delivery' } } });
    const b = sp.normalize({ rules: { trust: { enabled: true } } }, a);
    assert.equal(b.enabled, true);
    assert.equal(b.facts.delivery_days, '3–5');
    assert.equal(b.rules.delivery.enabled, true);
    assert.equal(b.rules.delivery.title, 'Fast delivery');
    assert.equal(b.rules.trust.enabled, true);
    // Limits and junk
    const c = sp.normalize({ max_per_visit: 99, later_days: -4, rules: { delivery: { lines: ['a', '', 'b', 'c', 'd'], title: '' } } });
    assert.equal(c.max_per_visit, 5);
    assert.equal(c.later_days, 0);
    assert.deepEqual(c.rules.delivery.lines, ['a', 'b', 'c']);
    assert.equal(c.rules.delivery.title, sp.CATALOGUE.delivery.title);
});

test('a line whose fact is missing is left out, never shown empty', () => {
    const facts = sp.normalizeFacts({ delivery_days: '3–5', cod: true });
    assert.equal(sp.fill('Delivered in {delivery_days} days', facts), 'Delivered in 3–5 days');
    assert.equal(sp.fill('Free delivery above {free_shipping_above}', facts), null);
    assert.equal(sp.fill('{cod}', facts), 'Cash on delivery available');
    assert.equal(sp.fill('{free_exchange}', facts), null);
    assert.equal(sp.fill('Rated {rating} by {review_count} shoppers', sp.normalizeFacts({ rating: '4.8' })), null);
    assert.equal(sp.fill('{unknown_thing} here', facts), null);
    assert.equal(sp.fill('Plain text', facts), 'Plain text');
});

test('a popup with nothing to say is not served', () => {
    const s = sp.normalize({ enabled: true, rules: { delivery: { enabled: true }, trust: { enabled: true }, returns: { enabled: true }, payment: { enabled: true }, compare: { enabled: true }, discount: { enabled: true }, stock: { enabled: true } } });
    const out = sp.storefront(s, lead, brand);
    // No store facts: only the popups that do not depend on them.
    assert.deepEqual(Object.keys(out.rules).sort(), ['discount', 'stock']);
    assert.equal(sp.readiness('delivery', s.rules.delivery, s.facts).ready, false);
    assert.deepEqual(sp.readiness('returns', s.rules.returns, s.facts).missing, ['return_days', 'free_exchange']);

    const withFacts = sp.normalize({ facts: { delivery_days: '3–5', return_days: '7', rating: '4.8', review_count: '2,300', cod: true } }, s);
    const full = sp.storefront(withFacts, lead, brand);
    assert.equal(full.rules.delivery.a.title, 'Delivered in 3–5 days');
    assert.deepEqual(full.rules.delivery.a.lines, ['Cash on delivery available']);
    assert.equal(full.rules.returns.a.title, 'Easy 7-day returns');
    assert.equal(full.rules.returns.ask, false);
    // Trust: no customer count, so its fallback title; the rating line carries it.
    assert.equal(full.rules.trust.a.title, 'Shop with confidence');
    assert.deepEqual(full.rules.trust.a.lines, ['Rated 4.8 by 2,300 shoppers']);
    assert.deepEqual(full.rules.compare.a.lines, ['Rated 4.8 by 2,300 shoppers', 'Easy 7-day returns', 'Delivered in 3–5 days']);
    assert.equal(full.consent_text, lead.consent_text);
    assert.equal(full.max_per_visit, 2);
});

test('the reward code is given only where asked and where the lead popup has one', () => {
    const s = sp.normalize({ enabled: true, rules: { discount: { enabled: true, give_code: true }, stock: { enabled: true } } });
    assert.equal(sp.storefront(s, lead, brand).rules.discount.code, true);
    assert.equal(sp.storefront(s, lead, brand).rules.stock.code, false);
    assert.equal(sp.storefront(s, popups.normalizeLead({ reward_type: 'none' }), brand).rules.discount.code, false);
    assert.equal(sp.storefront(s, popups.normalizeLead({ reward_code: '' }), brand).rules.discount.code, false);
});

test('a second text is served only when it differs', () => {
    const s = sp.normalize({ enabled: true, rules: { discount: { enabled: true, ab: true }, stock: { enabled: true, ab: true, title_b: 'Back soon', button_b: 'Tell me' } } });
    const out = sp.storefront(s, lead, brand);
    assert.equal(out.rules.discount.b, undefined);
    assert.equal(out.rules.stock.b.title, 'Back soon');
    assert.equal(out.rules.stock.b.button, 'Tell me');
    assert.deepEqual(out.rules.stock.b.lines, out.rules.stock.a.lines);
});

test('popup settings keep the smart part and hand the storefront only what it needs', () => {
    const m = popups.migrate({ v: 3, push: {}, lead: {}, smart: { enabled: true, rules: { stock: { enabled: true } } } });
    assert.equal(m.smart.enabled, true);
    assert.equal(m.smart.rules.stock.enabled, true);
    const sf = popups.storefrontConfig(m);
    assert.equal(sf.smart.enabled, true);
    assert.deepEqual(Object.keys(sf.smart.rules), ['stock']);
    assert.equal(sf.smart.facts, undefined);
    // Rows saved before smart popups existed.
    assert.equal(popups.migrate({ v: 3, push: {}, lead: {} }).smart.enabled, false);
    assert.deepEqual(popups.storefrontConfig(popups.migrate({ v: 2, push: {} })).smart, { enabled: false });
});

test('results: shown, numbers and the order that followed', () => {
    const t0 = Date.parse('2026-12-01T10:00:00Z'), at = (min) => new Date(t0 + min * 60000);
    const ev = (vid, type, min, props) => ({ vid, type, ts: at(min), props });
    const r = sp.tally([
        ev('v1', 'popup_shown', 0, { popup: 'smart', concern: 'delivery', variant: 'a' }),
        ev('v1', 'popup_submitted', 1, { popup: 'smart', concern: 'delivery', variant: 'a' }),
        ev('v1', 'order_placed', 30, {}),
        ev('v1', 'order_placed', 60, {}),                                                        // a second order is not counted again
        ev('v2', 'popup_shown', 5, JSON.stringify({ popup: 'smart', concern: 'discount', variant: 'b' })),   // props as text
        ev('v2', 'popup_closed', 6, { popup: 'smart', concern: 'discount', variant: 'b' }),
        ev('v3', 'order_placed', 7, {}),                                                         // never saw a popup
        ev('v4', 'popup_shown', 0, { popup: 'smart', concern: 'trust', variant: 'a' }),
        ev('v4', 'order_placed', 8 * 24 * 60, {}),                                               // too late to count
        ev('v5', 'popup_shown', 0, { popup: 'smart', concern: 'nonsense' }),
    ]);
    assert.deepEqual([r.by.delivery.shown, r.by.delivery.numbers, r.by.delivery.orders], [1, 1, 1]);
    assert.deepEqual([r.by.discount.shown, r.by.discount.closed, r.by.discount.b.shown, r.by.discount.a.shown], [1, 1, 1, 0]);
    assert.equal(r.by.trust.orders, 0);
    assert.deepEqual(r.total, { shown: 3, closed: 1, numbers: 1, orders: 1 });
});

test('pictures: https links only, five at most, kept by a partial save, sent to the store', () => {
    const saved = sp.normalize({ enabled: true, facts: { customers: '12,000+' }, rules: { trust: { enabled: true, image_fit: 'contain',
        images: ['https://cdn.example.com/a.jpg', 'http://plain.example.com/b.jpg', 'javascript:alert(1)', 'https://cdn.example.com/a.jpg', 'https://cdn.example.com/"x.png', 7, null,
            'https://cdn.example.com/b.png', 'https://cdn.example.com/c.webp', 'https://cdn.example.com/d.jpg', 'https://cdn.example.com/e.jpg', 'https://cdn.example.com/f.jpg'] } } }, null);
    assert.deepEqual(saved.rules.trust.images, ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.png', 'https://cdn.example.com/c.webp', 'https://cdn.example.com/d.jpg', 'https://cdn.example.com/e.jpg']);
    assert.equal(saved.rules.trust.images.length, sp.MAX_IMAGES);
    assert.equal(saved.rules.trust.image_fit, 'contain');
    assert.deepEqual(saved.rules.delivery.images, []);                       // no picture unless the merchant adds one
    assert.equal(saved.rules.delivery.image_fit, 'cover');
    // A save that does not mention the pictures keeps them; an empty list removes them.
    assert.equal(sp.normalize({ rules: { trust: { title: 'Loved by {customers}' } } }, saved).rules.trust.images.length, 5);
    assert.deepEqual(sp.normalize({ rules: { trust: { images: [] } } }, saved).rules.trust.images, []);
    assert.equal(sp.normalize({ rules: { trust: { image_fit: 'weird' } } }, saved).rules.trust.image_fit, 'cover');
    const sf = sp.storefront(saved, {}, {});
    assert.equal(sf.rules.trust.images.length, 5);
    assert.equal(sf.rules.trust.fit, 'contain');
    const plain = sp.storefront(sp.normalize({ enabled: true, rules: { stock: { enabled: true } } }, null), {}, {});
    assert.equal(plain.rules.stock.images, undefined);
    assert.equal(plain.rules.stock.fit, undefined);
});

test('every concern persona has a popup, and each popup says what sets it off', () => {
    const personas = require('../personas');
    for (const k of Object.keys(personas.CATALOGUE)) {
        if (personas.CATALOGUE[k].group !== 'concern') continue;
        assert.ok(sp.BY_PERSONA[k], 'no popup for ' + k);
    }
    assert.equal(sp.BY_PERSONA.product_doubt, 'info');
    assert.equal(sp.BY_PERSONA.comparison_shopper, 'compare');
    assert.equal(sp.BY_PERSONA.researcher, undefined);                      // how they shop: no popup of its own
    for (const c of sp.catalogue().concerns) { assert.ok(c.when.length > 20, c.key); assert.ok(c.flow && c.flow.length <= 26, c.key); }
    // The product information popup asks a question, so it can go live without any store fact.
    const sf = sp.storefront(sp.normalize({ enabled: true, rules: { info: { enabled: true } } }), lead, brand);
    assert.equal(sf.rules.info.a.title, 'Have a question about this product?');
    assert.equal(sf.rules.info.ask, true);
});

test('popups a visitor was shown: newest first, with what set them off and how it ended', () => {
    const at = (m) => new Date(Date.UTC(2026, 11, 29, 10, m)).toISOString();
    const rows = [
        { vid: 'v1', type: 'popup_shown', props: { popup: 'push' }, ts: at(0) },
        { vid: 'v1', type: 'popup_closed', props: { popup: 'push' }, ts: at(1) },
        { vid: 'v1', type: 'popup_shown', props: JSON.stringify({ popup: 'smart', concern: 'trust', trigger: 'reviews_read' }), ts: at(2) },
        { vid: 'v1', type: 'popup_submitted', props: { popup: 'smart', concern: 'trust' }, ts: at(3) },
        { vid: 'v1', type: 'popup_shown', props: { popup: 'smart', concern: 'compare', trigger: 'back_and_forth' }, ts: at(4) },
        { vid: 'v1', type: 'popup_closed', props: { popup: 'smart', concern: 'compare', via: 'ok' }, ts: at(5) },
        { vid: 'v2', type: 'popup_shown', props: { popup: 'smart', concern: 'delivery', trigger: 'unknown_new_trigger' }, ts: at(6) },
        { vid: 'v2', type: 'popup_shown', props: { popup: 'smart', concern: 'made_up' }, ts: at(7) },
        { vid: 'v3', type: 'popup_closed', props: { popup: 'smart', concern: 'trust', via: 'x' }, ts: at(8) },   // a close with nothing shown before it
    ];
    const by = sp.seenFrom(rows);
    const v1 = by.get('v1');
    assert.deepEqual(v1.map((x) => [x.popup, x.concern, x.result]), [['smart', 'compare', 'read'], ['smart', 'trust', 'submitted'], ['push', null, 'closed']]);
    assert.equal(v1[0].label, 'Comparing options');
    assert.equal(v1[0].why, 'went back and forth between products');
    assert.equal(v1[1].why, 'read the reviews');
    assert.equal(v1[2].label, 'Notification popup');
    assert.deepEqual(by.get('v2').map((x) => [x.concern, x.why, x.result]), [['delivery', null, null]]);
    assert.equal((by.get('v3') || []).length, 0);
    assert.equal(sp.seenFrom(null).size, 0);
    // Every trigger the storefront script sends has words for the dashboard.
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../shopify-public-app/retner-smart-push/extensions/push-notification-popup/assets/retner-smart.js'), 'utf8');
    const used = new Set();
    src.replace(/add\('[a-z_]+', [^,]+, '([a-z_]+)'\)/g, (m, t) => { used.add(t); return m; });
    src.replace(/give\('[a-z_]+', '[a-z_]+', \d, '([a-z_]+)'\)/g, (m, t) => { used.add(t); return m; });
    assert.ok(used.size >= 20, 'triggers found: ' + used.size);
    for (const t of used) assert.ok(sp.TRIGGERS[t], 'no words for trigger ' + t);
    for (const k of Object.keys(src.match(/var POINTS = \{[\s\S]*?\};/)[0].match(/[a-z_]+(?=: \[\[)/g).reduce((o, x) => { o[x] = 1; return o; }, {}))) assert.ok(sp.TRIGGERS[k], 'no words for signal ' + k);
});

test('coverage: which popup is live, off or waiting for store facts', () => {
    const c = sp.coverage(sp.normalize({ enabled: true, rules: { info: { enabled: true }, delivery: { enabled: true }, trust: { enabled: false } } }));
    assert.equal(c.enabled, true);
    assert.equal(c.popups.info.state, 'live');
    assert.equal(c.popups.delivery.state, 'needs_facts');                   // its texts need delivery days
    assert.equal(c.popups.trust.state, 'off');
    assert.equal(c.by_persona.trust_seeker, 'trust');
    assert.equal(sp.coverage(sp.normalize({ rules: { info: { enabled: true } } })).popups.info.state, 'paused');
    assert.equal(sp.coverage(null).enabled, false);
});
