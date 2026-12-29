'use strict';
// Visitor insight scenarios (Visitors, Live activity, High intent, Identified users)
// shared by the Postgres and MongoDB test files.
// `env` gives: db, ageVisitor(store, vid, days).
const assert = require('node:assert/strict');
const crypto = require('crypto');
const visitors = require('../visitors');
const insights = require('../visitor-insights');

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const vid = () => crypto.randomUUID();
const ev = (type, props, extra) => Object.assign({ id: crypto.randomUUID(), type, ts: new Date().toISOString(), url: 'https://shop.example/products/strips', props: props || {} }, extra || {});
const viewed = (n) => ev('product_viewed', { product_id: String(n), title: 'Product ' + n, price: 499, image: 'https://cdn.example/p' + n + '.jpg' });
const cart = (n, value) => ev('added_to_cart', { product_id: String(n), title: 'Product ' + n, price: 499, quantity: 1, cart_value: value, currency: 'INR', item_count: 1 });

// Browsing happened two seconds before checkout, so "the last event" never depends on two events sharing a millisecond.
const earlier = (e) => Object.assign(e, { ts: new Date(Date.now() - 2000).toISOString() });

// One anonymous visitor who browsed, one shopper who carted and gave a phone at checkout.
async function seed(db, store) {
    const anon = vid(), known = vid();
    await visitors.ingest(db, store, { vid: anon, sid: 'a1', context: { referrer: 'https://www.google.com/search?q=strips' }, events: [ev('page_viewed'), ev('page_viewed'), viewed(1), cart(1, 499)] }, { userAgent: DESKTOP });
    await visitors.ingest(db, store, { vid: known, sid: 'k1', context: { utm_source: 'Meta', utm_campaign: 'diwali' }, events: [ev('page_viewed'), viewed(1), viewed(2), cart(2, 998)].map(earlier) }, { userAgent: IPHONE });
    const r = await visitors.ingest(db, store, { vid: known, sid: 'k1', events: [ev('checkout_started', { cart_value: 998, currency: 'INR', item_count: 1 }), ev('contact_entered', { phone: '9876533333', email: 'asha@example.com', first_name: 'Asha', last_name: 'Rao' })] }, { source: 'pixel', userAgent: IPHONE });
    assert.ok(r.profile_id, 'the checkout contact identified the shopper');
    return { anon, known, profileId: r.profile_id };
}

module.exports = function scenarios(test, env, prefix) {
    const S = (name) => `${prefix}_${name}`;

    test('rangeOf: whole days in the time zone, clamped to today and to the retention', () => {
        const now = new Date('2026-12-17T10:00:00Z');
        const week = insights.rangeOf({ days: 7, tz: 'Asia/Kolkata' }, { now });
        assert.equal(week.from, '2026-12-11'); assert.equal(week.to, '2026-12-17'); assert.equal(week.days, 7);
        assert.equal(week.since.toISOString(), '2026-12-10T18:30:00.000Z');
        assert.equal(week.until.toISOString(), '2026-12-17T18:30:00.000Z');
        const custom = insights.rangeOf({ from: '2026-12-20', to: '2026-12-01', tz: 'UTC' }, { now });
        assert.equal(custom.from, '2026-12-01'); assert.equal(custom.to, '2026-12-17');
        assert.equal(insights.rangeOf({ days: 5000 }, { now }).days, 90);
        assert.equal(insights.rangeOf({ days: 'x', tz: 'Not/AZone' }, { now }).tz, 'UTC');
        assert.equal(insights.rangeOf({ days: 'all' }, { now, allowAll: true }).all, true);
        assert.equal(insights.rangeOf({ days: 'all' }, { now }).all, false);
    });

    test('ingest remembers the browser and operating system', async () => {
        const { db } = env; const store = S('client'); const v = vid();
        await visitors.ingest(db, store, { vid: v, events: [ev('page_viewed')] }, { userAgent: IPHONE });
        const row = (await db.query('SELECT * FROM push_visitors WHERE store_id = $1 AND vid = $2', [store, v])).rows[0];
        assert.equal(row.browser, 'Safari'); assert.equal(row.os, 'iOS'); assert.equal(row.device, 'mobile');
        // A later visit from another browser does not overwrite it.
        await visitors.ingest(db, store, { vid: v, events: [ev('page_viewed')] }, { userAgent: DESKTOP });
        assert.equal((await db.query('SELECT * FROM push_visitors WHERE store_id = $1 AND vid = $2', [store, v])).rows[0].browser, 'Safari');
    });

    test('overview: visitors, identified contacts and event metrics by type and user type', async () => {
        const { db } = env; const store = S('overview');
        await seed(db, store);
        const o = await insights.overview(db, store, { days: 7, tz: 'Asia/Kolkata', fresh: true });
        assert.equal(o.visitors, 2); assert.equal(o.identified, 1); assert.equal(o.anonymous, 1); assert.equal(o.identified_pct, 50);
        assert.equal(o.events, 10);
        assert.deepEqual(o.contacts, { total: 1, with_phone: 1, with_email: 1, consented: 0, whatsapp: 0, sms: 0, email: 0, push: 0 });
        assert.equal(o.newly_identified, 1); assert.deepEqual(o.by_method, { checkout_contact: 1 });
        assert.deepEqual(o.devices, { desktop: 1, mobile: 1 });
        assert.deepEqual(o.sources.map((s) => s.source).sort(), ['google.com', 'meta']);
        const pv = o.types.find((t) => t.type === 'product_viewed');
        assert.deepEqual(pv, { type: 'product_viewed', events: 3, users: 2, identified_events: 2, identified_users: 1, anonymous_events: 1, anonymous_users: 1 });
        const page = o.types.find((t) => t.type === 'page_viewed');
        assert.equal(page.events, 3); assert.equal(page.anonymous_events, 2);
        assert.equal(o.days.length, 7);
        const today = o.days.length - 1;
        assert.equal(o.series.all.identified.events[today], 6); assert.equal(o.series.all.identified.users[today], 1);
        assert.equal(o.series.all.anonymous.events[today], 4); assert.equal(o.series.all.anonymous.users[today], 1);
        assert.equal(o.series.product_viewed.identified.events[today], 2);
        assert.equal(o.series.all.anonymous.events.slice(0, today).reduce((a, b) => a + b, 0), 0);
        assert.equal(o.high_intent.users, 1); assert.equal(o.high_intent.cart_value, 998);
        // Cached for a moment: the same object comes back until `fresh`.
        assert.equal(await insights.overview(db, store, { days: 7, tz: 'Asia/Kolkata' }), o);
    });

    test('overview of a store with no visitors is all zeroes', async () => {
        const o = await insights.overview(env.db, S('empty'), { days: 30, fresh: true });
        assert.equal(o.visitors, 0); assert.equal(o.events, 0); assert.deepEqual(o.types, []); assert.equal(o.contacts.total, 0); assert.equal(o.high_intent.users, 0);
    });

    test('live: visitors seen in the window with their last event; older ones drop out', async () => {
        const { db } = env; const store = S('live');
        const { anon, known, profileId } = await seed(db, store);
        const l = await insights.live(db, store, { minutes: 30 });
        assert.equal(l.active, 2); assert.equal(l.identified, 1); assert.equal(l.anonymous, 1);
        const k = l.visitors.find((v) => v.vid === known), a = l.visitors.find((v) => v.vid === anon);
        assert.equal(k.identified, true); assert.equal(k.contact.id, profileId); assert.equal(k.contact.name, 'Asha Rao'); assert.equal(k.contact.phone, '+919876533333');
        assert.equal(k.browser, 'Safari'); assert.equal(k.os, 'iOS'); assert.equal(k.source, 'meta'); assert.equal(k.campaign, 'diwali'); assert.equal(k.identified_by, 'checkout_contact');
        assert.ok(['checkout_started', 'contact_entered'].includes(k.last_event.type));
        assert.equal(a.identified, false); assert.equal(a.contact, null); assert.equal(a.browser, 'Chrome'); assert.equal(a.os, 'Windows'); assert.equal(a.source, 'google.com');
        assert.ok(a.last_event && a.last_event.type);
        await env.ageVisitor(store, anon, 1);
        const later = await insights.live(db, store, { minutes: 30 });
        assert.equal(later.active, 1); assert.deepEqual(later.visitors.map((v) => v.vid), [known]);
        assert.equal((await insights.live(db, store, { minutes: 999 })).minutes, 30);
    });

    test('high intent: known contacts with an open cart, until they order', async () => {
        const { db } = env; const store = S('intent');
        const { known, profileId } = await seed(db, store);
        const h = await insights.highIntent(db, store, { days: 7 });
        assert.equal(h.total, 1, 'the anonymous cart is not listed');
        const u = h.users[0];
        assert.equal(u.id, profileId); assert.equal(u.name, 'Asha Rao'); assert.equal(u.stage, 'details');
        assert.equal(u.cart_value, 998); assert.equal(u.cart_currency, 'INR'); assert.equal(u.item_count, 1);
        assert.deepEqual(u.products.map((p) => p.title), ['Product 2']);
        assert.equal(h.cart_value, 998); assert.equal(h.currency, 'INR');
        const csv = insights.csv('high-intent', h.users).split('\n');
        assert.ok(csv[0].startsWith('contact_id,name,phone,email'));
        assert.ok(csv[1].includes('Asha Rao') && csv[1].includes('+919876533333') && csv[1].includes('details') && csv[1].includes('998'));
        // The order closes it.
        await visitors.ingest(db, store, { vid: known, sid: 'k1', events: [ev('order_placed', { order_id: '5001', value: 998, currency: 'INR' })] }, { source: 'pixel', userAgent: IPHONE });
        assert.equal((await insights.highIntent(db, store, { days: 7 })).total, 0);
        // A new cart after the order counts again, as a cart.
        await visitors.ingest(db, store, { vid: known, sid: 'k2', events: [cart(3, 1497)] }, { userAgent: IPHONE });
        const again = await insights.highIntent(db, store, { days: 7, sort: 'value' });
        assert.equal(again.total, 1); assert.equal(again.users[0].stage, 'cart'); assert.equal(again.users[0].cart_value, 1497);
    });

    test('high intent: an emptied cart is not listed', async () => {
        const { db } = env; const store = S('emptied');
        const { known } = await seed(db, store);
        await visitors.ingest(db, store, { vid: known, sid: 'k1', events: [ev('removed_from_cart', { product_id: '2', title: 'Product 2', quantity: 1, cart_value: 0, currency: 'INR', item_count: 0 })] }, { userAgent: IPHONE });
        assert.equal((await insights.highIntent(db, store, { days: 7 })).total, 0);
    });

    test('identified users: one row per contact, with how and where they were identified', async () => {
        const { db } = env; const store = S('identified');
        const { known, profileId } = await seed(db, store);
        // The same person on a second browser (same phone at checkout).
        const second = vid();
        await visitors.ingest(db, store, { vid: second, sid: 'd1', events: [ev('page_viewed')] }, { userAgent: DESKTOP });
        await visitors.ingest(db, store, { vid: second, sid: 'd1', events: [ev('contact_entered', { phone: '9876533333' })] }, { source: 'pixel', userAgent: DESKTOP });
        const r = await insights.identified(db, store, { days: 30 });
        assert.equal(r.total, 1); assert.equal(r.with_phone, 1); assert.equal(r.with_email, 1);
        const u = r.users[0];
        assert.equal(u.id, profileId); assert.equal(u.name, 'Asha Rao'); assert.equal(u.identified_by, 'checkout_contact');
        assert.equal(u.browsers, 2); assert.equal(u.sessions, 2); assert.equal(u.source, 'meta', 'the source of the first visit');
        assert.ok([known, second].includes(u.vid));
        // The page they were on when the phone arrived, and the report of pages for the period.
        assert.equal(u.identified_on.type, 'product'); assert.equal(u.identified_on.path, '/products/strips');
        assert.equal(r.pages.total, 1); assert.equal(r.pages.recorded, 1);
        assert.deepEqual(r.pages.by_type.map((p) => [p.type, p.contacts, p.share]), [['product', 1, 100]]);
        assert.equal(r.pages.top_pages[0].path, '/products/strips');
        const first = (await insights.live(db, store, { minutes: 30 })).visitors.find((v) => v.vid === known);
        assert.equal(first.identified_on.product.title, 'Product 2', 'the product of the page');
        assert.equal(first.identified_on.product_from, 'page');
        assert.equal((await insights.identified(db, store, { days: 'all' })).total, 1);
        assert.equal((await insights.identified(db, store, { days: 30, q: 'asha' })).total, 1);
        assert.equal((await insights.identified(db, store, { days: 30, q: 'nobody' })).total, 0);
        assert.equal((await insights.identified(db, store, { days: 30, q: '98765' })).total, 0, 'phone is not searchable while contacts are locked');
        assert.equal((await insights.identified(db, store, { days: 30, q: '98765', searchContact: true })).total, 1);
        const csv = insights.csv('identified', r.users).split('\n');
        assert.ok(csv[0].includes('identified_at,identified_by,identified_on_page,identified_on_title,identified_on_product,source'));
        assert.ok(csv[1].includes('Product page'));
        assert.ok(csv[1].includes('checkout_contact') && csv[1].includes('asha@example.com'));
    });

    test('csv cells cannot start a spreadsheet formula', () => {
        const line = insights.csv('identified', [{ id: 1, name: '=HYPERLINK("http://x")', phone: '+919876533333', email: 'a@b.co' }]).split('\n')[1];
        assert.ok(line.includes('"\'=HYPERLINK(""http://x"")"'));
        assert.ok(line.includes(',+919876533333,'), 'a phone number keeps its plus');
    });
};
