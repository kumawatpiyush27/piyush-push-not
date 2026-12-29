'use strict';
// Persona storage scenarios (persona-store.js) shared by the Postgres and MongoDB test files.
// `env` gives: db.
const assert = require('node:assert/strict');
const crypto = require('crypto');
const visitors = require('../visitors');
const store = require('../persona-store');
const webhooks = require('../webhooks');

const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const vid = () => crypto.randomUUID();
const ev = (type, props, url) => ({ id: crypto.randomUUID(), type, ts: new Date().toISOString(), url: 'https://shop.example' + (url || '/products/whey'), props: props || {} });
const LATER = () => new Date(Date.now() + 45 * 60000);   // the visit is over by then
const row = async (db, s, v) => (await db.query('SELECT * FROM push_visitors WHERE store_id = $1 AND vid = $2', [s, v])).rows[0];
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
// One second apart, the last one now: the order of the pages is then certain.
const spaced = (list) => list.map((e, i) => Object.assign(e, { ts: new Date(Date.now() - (list.length - 1 - i) * 1000).toISOString() }));

// Looked at a product, added it, read the shipping policy and checked the pincode.
const deliveryWorry = () => [ev('page_viewed', { page_type: 'product', path: '/products/whey' }), ev('product_viewed', { product_id: '11', title: 'Whey Protein', price: 1999 }),
    ev('added_to_cart', { product_id: '11', title: 'Whey Protein', quantity: 1, cart_value: 1999, currency: 'INR', item_count: 1 }),
    ev('page_viewed', { page_type: 'policy', path: '/policies/shipping-policy', title: 'Shipping policy' }, '/policies/shipping-policy'),
    ev('signal', { kind: 'pincode_checked', product_id: '11' }), ev('page_engaged', { pv: 'a1', page_type: 'product', product_id: '11', active_ms: 64000, scroll_pct: 70, sections: { shipping: 9000 } })];
const reviewReader = () => [ev('product_viewed', { product_id: '12', title: 'Ashwagandha', price: 499 }, '/products/ashwagandha'),
    ev('page_engaged', { pv: 'b1', page_type: 'product', product_id: '12', active_ms: 90000, scroll_pct: 95, sections: { reviews: 40000 } }, '/products/ashwagandha'), ev('signal', { kind: 'review_interaction', product_id: '12' }, '/products/ashwagandha')];

module.exports = function scenarios(test, env, prefix) {
    const S = (name) => `${prefix}_${name}`;

    test('the collector keeps page reports and signals', async () => {
        const { db } = env; const s = S('ingest'); const v = vid();
        const r = await visitors.ingest(db, s, { vid: v, sid: 's1', events: deliveryWorry() }, { userAgent: DESKTOP });
        assert.equal(r.accepted, 6);
        const { rows } = await db.query('SELECT id, type, props, page_url, source, ts, vid FROM push_events WHERE store_id = $1 AND vid = $2 ORDER BY ts DESC LIMIT $3', [s, v, 50]);
        const types = rows.map((e) => e.type);
        assert.ok(types.includes('signal') && types.includes('page_engaged'));
        assert.equal(json(rows.find((e) => e.type === 'signal').props).kind, 'pincode_checked');
    });

    test('a visitor is tagged while browsing and "left" is added when the visit ends', async () => {
        const { db } = env; const s = S('tag'); const v = vid();
        await visitors.ingest(db, s, { vid: v, sid: 's1', events: deliveryWorry() }, { userAgent: DESKTOP });
        const before = await row(db, s, v);
        assert.equal(before.persona || null, null);
        const live = await store.refresh(db, before);
        assert.equal(live.final, false); assert.equal(live.primary, 'shipping_concern');
        let saved = await row(db, s, v);
        assert.equal(saved.persona, 'shipping_concern'); assert.ok(saved.persona_at); assert.equal(saved.persona_final, false);
        assert.ok(saved.persona_tags.includes('stage:cart') && saved.persona_tags.includes('concern:shipping_concern') && !saved.persona_tags.includes('left'));
        assert.equal(json(saved.personas).personas[0].confidence, 'high');
        // 45 minutes later the cron finds the ended visit.
        const out = await store.run(db, { now: LATER(), limit: 5000 });
        assert.ok(out.analyzed >= 1 && out.finished >= 1); assert.equal(out.errors, 0);
        saved = await row(db, s, v);
        assert.equal(saved.persona_final, true); assert.ok(saved.persona_tags.includes('left'));
        // Nothing new happened: the next run leaves the visitor alone.
        const at = new Date(saved.persona_at).getTime();
        await store.run(db, { now: LATER(), limit: 5000 });
        assert.equal(new Date((await row(db, s, v)).persona_at).getTime(), at);
    });

    test('new events after a finished visit are read again', async () => {
        const { db } = env; const s = S('again'); const v = vid();
        await visitors.ingest(db, s, { vid: v, sid: 's1', events: reviewReader() }, { userAgent: DESKTOP });
        await store.run(db, { now: LATER(), limit: 5000 });
        let saved = await row(db, s, v);
        assert.equal(saved.persona, 'trust_seeker'); assert.equal(saved.persona_final, true);
        await new Promise((r) => setTimeout(r, 30));
        await visitors.ingest(db, s, { vid: v, sid: 's2', events: [ev('signal', { kind: 'size_chart_opened', product_id: '12' }, '/products/ashwagandha')] }, { userAgent: DESKTOP });
        const out = await store.run(db, { limit: 5000 });
        assert.ok(out.analyzed >= 1);
        saved = await row(db, s, v);
        assert.equal(saved.persona_final, false); assert.ok(saved.persona_tags.includes('size_unsure') && saved.persona_tags.includes('trust_seeker') && !saved.persona_tags.includes('left'));
    });

    test('a known contact gets persona tags; its other tags stay', async () => {
        const { db } = env; const s = S('contact'); const v = vid();
        await visitors.ingest(db, s, { vid: v, sid: 's1', events: deliveryWorry() }, { userAgent: DESKTOP });
        const r = await visitors.ingest(db, s, { vid: v, sid: 's1', events: [ev('checkout_started', { cart_value: 1999, currency: 'INR', item_count: 1 }), ev('contact_entered', { phone: '9876512345', first_name: 'Asha' })] }, { source: 'pixel' });
        assert.ok(r.profile_id);
        await db.query('UPDATE push_profiles SET tags = $2::text[] WHERE id = $1', [r.profile_id, ['vip', 'persona:bounced', 'left:product']]);
        // Still browsing: the contact is not touched.
        await store.refresh(db, await row(db, s, v));
        let tags = (await db.query('SELECT * FROM push_profiles WHERE id = $1', [r.profile_id])).rows[0].tags;
        assert.deepEqual([...tags].sort(), ['left:product', 'persona:bounced', 'vip']);
        const done = await store.refresh(db, await row(db, s, v), { now: LATER() });
        assert.equal(done.final, true); assert.equal(done.tagged, true);
        tags = (await db.query('SELECT * FROM push_profiles WHERE id = $1', [r.profile_id])).rows[0].tags;
        // Straight from product to checkout, so "ready to buy" is read next to the delivery worry.
        assert.deepEqual([...tags].sort(), ['left:checkout', 'persona:ready_buyer', 'persona:shipping_concern', 'vip']);
        // Same result again: no second write.
        assert.equal((await store.refresh(db, await row(db, s, v), { now: LATER() })).tagged, false);
    });

    test('visitor.identified and visit.ended carry the page, the path, the persona and the message that fits', async () => {
        const { db } = env; const s = S('visit'); const v = vid();
        const dest = await webhooks.create(db, s, { url: 'https://hooks.example.com/retner', events: ['visitor.identified', 'visit.ended'] });
        await visitors.ingest(db, s, { vid: v, sid: 's1', context: { utm_source: 'meta', landing: '/products/whey' }, events: spaced(deliveryWorry()) }, { userAgent: DESKTOP });
        // Gives the number in the login popup on the product page, with consent.
        const who = await visitors.identify(db, s, v, { phone: '9876512388', consent: { whatsapp: true }, consentText: 'Send me offers on WhatsApp.' }, 'otp_login');
        assert.equal(who.first, true);
        const saved = await row(db, s, v);
        const on = json(saved.identified_on);
        assert.equal(on.type, 'product', 'back on the product page after reading the shipping policy');
        assert.equal(on.path, '/products/whey'); assert.equal(on.product.title, 'Whey Protein'); assert.equal(on.product_from, 'page');
        // Still on the store: nothing is sent about the visit yet.
        assert.equal((await store.refresh(db, saved)).sent, false);
        const done = await store.refresh(db, await row(db, s, v), { now: LATER() });
        assert.equal(done.final, true); assert.equal(done.sent, true);
        assert.equal((await store.refresh(db, await row(db, s, v), { now: LATER() })).sent, false, 'once per visit');
        const sent = {};
        for (const d of await webhooks.deliveries(db, s, dest.id)) {
            const { rows } = await db.query('SELECT id, payload FROM webhook_events WHERE id = ANY($1::text[])', [[d.event_id]]);
            sent[d.type] = json(rows[0].payload).data;
        }
        assert.deepEqual(Object.keys(sent).sort(), ['visit.ended', 'visitor.identified']);
        const idn = sent['visitor.identified'];
        assert.equal(idn.method, 'otp_login'); assert.equal(idn.customer.phone.slice(-10), '9876512388');
        assert.equal(idn.identified_on.type, 'product'); assert.equal(idn.identified_on.product.product_id, '11');
        assert.equal(idn.journey.entry.type, 'product'); assert.equal(idn.journey.exit.type, 'product');
        assert.equal(idn.interest.top_product.title, 'Whey Protein'); assert.equal(idn.left, false);
        assert.equal(idn.source.utm_source, 'meta'); assert.equal(idn.viewed_products[0].title, 'Whey Protein');
        const end = sent['visit.ended'];
        assert.equal(end.visitor_id, v); assert.equal(end.customer.consent.whatsapp, true);
        assert.equal(end.stage, 'cart'); assert.equal(end.left, true); assert.equal(end.ordered, false);
        assert.equal(end.persona.key, 'shipping_concern'); assert.deepEqual(end.left_reason, { key: 'shipping_concern', label: 'Worried about delivery' });
        assert.equal(end.suggested_message.type, 'delivery_info'); assert.equal(end.suggested_message.product.title, 'Whey Protein');
        assert.ok(end.personas.some((p) => p.key === 'shipping_concern' && p.reasons.length));
        assert.deepEqual(end.journey.steps.map((x) => x.type), ['product', 'policy', 'product']);
        assert.equal(end.micro_behaviours[0].kind, 'pincode_checked'); assert.equal(end.identified_on.type, 'product');
        assert.equal(end.metrics.cart_value, 1999); assert.equal(end.source.utm_source, 'meta');
        // The saved estimate carries the path for the dashboard.
        const view = await store.forVisitor(db, s, v, { now: LATER() });
        assert.equal(view.journey.entry.path, '/products/whey'); assert.equal(view.message.type, 'delivery_info');
    });

    test('visit.ended is not sent for a contact who did not agree to messages, or without a destination asking for it', async () => {
        const { db } = env; const s = S('quiet'), s2 = S('nodest'); const v = vid(), v2 = vid();
        await webhooks.create(db, s, { url: 'https://hooks.example.com/retner', events: ['visit.ended'] });
        await visitors.ingest(db, s, { vid: v, sid: 's1', events: deliveryWorry() }, { userAgent: DESKTOP });
        await visitors.identify(db, s, v, { phone: '9876512377' }, 'checkout_contact');
        assert.equal((await store.refresh(db, await row(db, s, v), { now: LATER() })).sent, false);
        await visitors.ingest(db, s2, { vid: v2, sid: 's1', events: deliveryWorry() }, { userAgent: DESKTOP });
        await visitors.identify(db, s2, v2, { phone: '9876512366', consent: { whatsapp: true }, consentText: 'ok' }, 'otp_login');
        assert.equal((await store.refresh(db, await row(db, s2, v2), { now: LATER() })).sent, false);
    });

    test('an order ends the journey: no "left", no exit reason', async () => {
        const { db } = env; const s = S('order'); const v = vid();
        await visitors.ingest(db, s, { vid: v, sid: 's1', events: deliveryWorry().concat([ev('checkout_started', {}), ev('order_placed', { value: 1999, currency: 'INR' })]) }, { userAgent: DESKTOP });
        const done = await store.refresh(db, await row(db, s, v), { now: LATER() });
        assert.equal(done.final, true);
        const saved = await row(db, s, v);
        assert.ok(saved.persona_tags.includes('stage:ordered') && !saved.persona_tags.includes('left') && !saved.persona_tags.some((t) => /^concern:/.test(t)));
    });

    test('lists carry a short persona line; one visitor can be worked out fresh', async () => {
        const { db } = env; const s = S('attach'); const a = vid(), b = vid(), c = vid();
        await visitors.ingest(db, s, { vid: a, sid: 's1', events: deliveryWorry() }, { userAgent: DESKTOP });
        await visitors.ingest(db, s, { vid: b, sid: 's1', events: [ev('page_viewed', { page_type: 'home', path: '/' }, '/')] }, { userAgent: DESKTOP });
        await store.refresh(db, await row(db, s, a));
        const list = await store.attach(db, s, [{ vid: a }, { vid: b }, { vid: c }, { nothing: true }]);
        assert.equal(list[0].persona.primary, 'shipping_concern'); assert.equal(list[0].persona.left, false); assert.equal(list[0].persona.summary, 'Worried about delivery');
        assert.equal(list[0].persona.short, 'Delivery'); assert.match(list[0].persona.reason, /pincode|Shipping policy/);
        assert.equal(list[1].persona, null); assert.equal(list[2].persona, null);
        // Read 45 minutes later, the saved estimate reads as "left".
        const later = await store.attach(db, s, [{ vid: a }], { now: LATER().getTime() });
        assert.equal(later[0].persona.left, true); assert.equal(later[0].persona.summary, 'Left a cart · likely reason: Worried about delivery');
        const fresh = await store.forVisitor(db, s, a);
        assert.equal(fresh.concern, 'shipping_concern'); assert.ok(fresh.personas[0].means && fresh.personas[0].action); assert.equal(fresh.focus.title, 'Whey Protein');
        assert.equal(await store.forVisitor(db, s, 'not-a-vid'), null); assert.equal(await store.forVisitor(db, s, c), null);
    });

    test('the Personas page: counts, exit reasons and the visitors behind a persona', async () => {
        const { db } = env; const s = S('page');
        const worried = [vid(), vid()], reader = vid(), bouncer = vid(), buyer = vid();
        for (const v of worried) await visitors.ingest(db, s, { vid: v, sid: 's1', events: deliveryWorry() }, { userAgent: DESKTOP });
        await visitors.ingest(db, s, { vid: reader, sid: 's1', events: reviewReader() }, { userAgent: DESKTOP });
        await visitors.ingest(db, s, { vid: bouncer, sid: 's1', events: [ev('page_viewed', { page_type: 'home', path: '/' }, '/')] }, { userAgent: DESKTOP });
        await visitors.ingest(db, s, { vid: buyer, sid: 's1', events: deliveryWorry().concat([ev('order_placed', { value: 1999 })]) }, { userAgent: DESKTOP });
        const known = await visitors.ingest(db, s, { vid: reader, sid: 's1', events: [ev('contact_entered', { phone: '9876500011', first_name: 'Ravi' })] }, { source: 'pixel' });
        assert.ok(known.profile_id);
        for (const v of worried.concat([reader, bouncer, buyer])) await store.refresh(db, await row(db, s, v), { now: LATER() });
        // The page is read "later" too, so that the visits count as ended (the range is by last seen).
        const now = LATER();
        const all = await store.overview(db, s, { days: 7, tz: 'UTC', now });
        assert.equal(all.analyzed, 5); assert.equal(all.ordered, 1); assert.equal(all.left, 4); assert.equal(all.left_with_reason, 3); assert.equal(all.with_concern, 3);
        const by = Object.fromEntries(all.personas.map((p) => [p.key, p]));
        assert.equal(by.shipping_concern.visitors, 3); assert.equal(by.shipping_concern.left, 2); assert.equal(by.shipping_concern.leading, 2);
        assert.equal(by.trust_seeker.visitors, 1); assert.equal(by.trust_seeker.identified, 1); assert.equal(by.bounced.visitors, 1);
        assert.ok(by.shipping_concern.means && by.shipping_concern.action && by.shipping_concern.share === 60);
        assert.deepEqual(all.exit_reasons.map((r) => [r.key, r.visitors]), [['shipping_concern', 2], ['trust_seeker', 1], ['unknown', 1]]);
        assert.equal(all.stages.find((x) => x.key === 'cart').visitors, 2); assert.equal(all.stages.find((x) => x.key === 'ordered').visitors, 1);
        assert.equal(all.users.length, 5); assert.equal(all.total, 5); assert.equal(all.selected, null);
        const one = await store.overview(db, s, { days: 7, tz: 'UTC', now, persona: 'trust_seeker' });
        assert.equal(one.total, 1); assert.equal(one.users.length, 1); assert.equal(one.users[0].vid, reader);
        assert.equal(one.users[0].identified, true); assert.equal(one.users[0].contact.name, 'Ravi'); assert.equal(one.users[0].persona.left, true);
        assert.match(one.users[0].persona.summary, /likely reason: Needs proof to trust/);
        const left = await store.overview(db, s, { days: 7, tz: 'UTC', now, persona: 'left', limit: 2, offset: 0 });
        assert.equal(left.total, 4); assert.equal(left.users.length, 2);
        const page2 = await store.overview(db, s, { days: 7, tz: 'UTC', now, persona: 'left', limit: 2, offset: 2 });
        assert.equal(page2.users.length, 2); assert.ok(!left.users.some((u) => page2.users.some((x) => x.vid === u.vid)));
        assert.equal((await store.overview(db, s, { days: 7, tz: 'UTC', now, persona: 'concern:shipping_concern' })).users.length, 2);
        assert.equal((await store.overview(db, s, { days: 7, tz: 'UTC', now, persona: 'stage:ordered' })).users[0].vid, buyer);
        // Something that is not a persona is ignored, not passed to the query.
        assert.equal((await store.overview(db, s, { days: 7, tz: 'UTC', now, persona: '$where' })).selected, null);
    });
};
