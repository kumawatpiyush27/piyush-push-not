'use strict';
// Visitor and event scenarios shared by the Postgres and MongoDB test files.
// `env` gives: db, count(table, store), ageEvents(store, days), ageVisitor(store, vid, days), webhookPayloads(store).
const assert = require('node:assert/strict');
const crypto = require('crypto');
const visitors = require('../visitors');
const webhooks = require('../webhooks');
const profiles = require('../profiles');
const liveEvents = require('../live-events');

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const vid = () => crypto.randomUUID();
const ev = (type, props, extra) => Object.assign({ id: crypto.randomUUID(), type, ts: new Date().toISOString(), url: 'https://shop.example/products/strips', props: props || {} }, extra || {});
const viewed = (n) => ev('product_viewed', { product_id: String(n), title: 'Product ' + n, price: 499 });
const getProfile = async (db, store, id) => (await db.query('SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', [id, store])).rows[0];

module.exports = function scenarios(test, env, prefix) {
    const S = (name) => `${prefix}_${name}`;

    test('ingest stores a new visitor and its events; duplicates and unknown types are dropped', async () => {
        const { db } = env; const store = S('ingest'); const v = vid();
        const a = viewed(1);
        const r = await visitors.ingest(db, store, { vid: v, sid: 's1', context: { utm_source: 'meta', landing: '/products/strips' }, events: [a, ev('page_viewed'), ev('not_a_real_event')] }, { userAgent: UA });
        assert.equal(r.accepted, 2);
        assert.equal(r.new_visitor, true);
        const again = await visitors.ingest(db, store, { vid: v, sid: 's1', events: [a] }, { userAgent: UA });
        assert.equal(again.accepted, 0);
        assert.equal(await env.count('push_events', store), 2);
        const list = await visitors.anonymous(db, store);
        assert.equal(list.length, 1);
        assert.equal(list[0].first_source.utm_source, 'meta');
        assert.equal(list[0].device, 'mobile');
        const events = await visitors.visitorEvents(db, store, v);
        assert.ok(events.some((e) => e.id === a.id));
    });

    test('bots and bad visitor ids are ignored', async () => {
        const { db } = env; const store = S('bots');
        assert.equal((await visitors.ingest(db, store, { vid: vid(), events: [ev('page_viewed')] }, { userAgent: 'Googlebot/2.1' })).accepted, 0);
        assert.equal((await visitors.ingest(db, store, { vid: 'not-a-uuid', events: [ev('page_viewed')] }, { userAgent: UA })).error, 'bad_visitor');
        assert.equal(await env.count('push_visitors', store), 0);
    });

    test('a new session id counts a new session', async () => {
        const { db } = env; const store = S('sessions'); const v = vid();
        await visitors.ingest(db, store, { vid: v, sid: 'a', events: [ev('page_viewed')] }, { userAgent: UA });
        await visitors.ingest(db, store, { vid: v, sid: 'a', events: [ev('page_viewed')] }, { userAgent: UA });
        await visitors.ingest(db, store, { vid: v, sid: 'b', events: [ev('page_viewed')] }, { userAgent: UA });
        assert.equal(Number((await visitors.anonymous(db, store))[0].sessions), 2);
    });

    test('the storefront script cannot identify a visitor by itself', async () => {
        const { db } = env; const store = S('scriptid'); const v = vid();
        const r = await visitors.ingest(db, store, { vid: v, events: [ev('contact_entered', { phone: '9876511111' })] }, { source: 'script', userAgent: UA });
        assert.equal(r.profile_id, null);
        assert.equal(await env.count('push_profiles', store), 0);
    });

    test('checkout contact from the pixel identifies the visitor and carries the browse history', async () => {
        const { db } = env; const store = S('pixel'); const v = vid();
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['visitor.identified'] });
        await visitors.ingest(db, store, { vid: v, sid: 's', context: { utm_source: 'google' }, events: [viewed(11), viewed(12), ev('added_to_cart', { product_id: '12', cart_value: 998, currency: 'INR', item_count: 2 })] }, { userAgent: UA });
        const r = await visitors.ingest(db, store, { vid: v, sid: 's', events: [ev('contact_entered', { phone: '9876522222', email: 'Pixel@Example.com', checkout_token: 'ck1' })] }, { source: 'pixel', userAgent: UA });
        assert.ok(r.profile_id);
        const P = await getProfile(db, store, r.profile_id);
        assert.equal(P.phone, '+919876522222');
        assert.equal(P.email, 'pixel@example.com');
        const timeline = await visitors.timeline(db, store, r.profile_id);
        assert.equal(timeline.length, 4);
        assert.ok(timeline.every((e) => !e.props.phone && !e.props.email), 'contact details are not stored on events');
        const identity = await visitors.identityOf(db, store, r.profile_id);
        assert.equal(identity.visitors[0].identified_by, 'checkout_contact');
        assert.equal(identity.log[0].method, 'checkout_contact');
        const sent = await env.webhookPayloads(store);
        assert.equal(sent.length, 1);
        const payload = sent[0];
        assert.equal(payload.type, 'visitor.identified');
        assert.equal(payload.data.method, 'checkout_contact');
        assert.deepEqual(payload.data.viewed_products.map((p) => p.product_id).sort(), ['11', '12']);
        assert.equal(payload.data.cart.value, 998);
        assert.equal(payload.data.source.utm_source, 'google');
        assert.equal(payload.data.customer.phone, undefined, 'no consent given, so no phone in the webhook');
        // A second identification of the same visitor sends nothing new.
        await visitors.ingest(db, store, { vid: v, events: [ev('contact_entered', { phone: '9876522222' })] }, { source: 'pixel', userAgent: UA });
        assert.equal((await env.webhookPayloads(store)).length, 1);
    });

    test('a popup lead links the visitor through afterResolve', async () => {
        const { db } = env; const store = S('lead'); const v = vid();
        await visitors.ingest(db, store, { vid: v, events: [viewed(21)] }, { userAgent: UA });
        const lead = await profiles.fromLead(db, store, { phone: '9876533333', consent: true, consentChannels: ['whatsapp'], visitorProfileId: await visitors.profileOf(db, store, v) });
        const r = await visitors.afterResolve(db, store, v, lead.id, 'popup_lead');
        assert.equal(r.first, true);
        assert.equal(await visitors.profileOf(db, store, v), lead.id);
        assert.equal((await visitors.timeline(db, store, lead.id)).length, 1);
    });

    test('shared device: a second phone on the same visitor id gets its own profile and history stays put', async () => {
        const { db } = env; const store = S('sharedvid'); const v = vid();
        await visitors.ingest(db, store, { vid: v, events: [viewed(31)] }, { userAgent: UA });
        const a = await visitors.ingest(db, store, { vid: v, events: [ev('contact_entered', { phone: '9876544441' })] }, { source: 'pixel', userAgent: UA });
        await visitors.ingest(db, store, { vid: v, events: [viewed(32)] }, { userAgent: UA });
        const b = await visitors.ingest(db, store, { vid: v, events: [ev('contact_entered', { phone: '9876544442' })] }, { source: 'pixel', userAgent: UA });
        assert.notEqual(a.profile_id, b.profile_id);
        assert.equal((await getProfile(db, store, a.profile_id)).phone, '+919876544441');
        assert.equal((await getProfile(db, store, b.profile_id)).phone, '+919876544442');
        assert.equal(await visitors.profileOf(db, store, v), b.profile_id);
        const ta = await visitors.timeline(db, store, a.profile_id);
        assert.ok(ta.some((e) => e.type === 'product_viewed' && e.props.product_id === '31'));
        const log = (await visitors.identityOf(db, store, b.profile_id)).log;
        assert.equal(Number(log[0].from_profile), a.profile_id);
    });

    test("Shopify's client id re-links a visitor whose cookie was wiped", async () => {
        const { db } = env; const store = S('cid'); const v1 = vid(), v2 = vid();
        const a = await visitors.ingest(db, store, { vid: v1, cid: 'shopify-client-1', events: [ev('contact_entered', { phone: '9876555555' })] }, { source: 'pixel', userAgent: UA });
        const r = await visitors.ingest(db, store, { vid: v2, cid: 'shopify-client-1', events: [viewed(41)] }, { userAgent: UA });
        assert.equal(r.profile_id, a.profile_id);
        assert.ok((await visitors.timeline(db, store, a.profile_id)).some((e) => e.props.product_id === '41'));
        const linked = (await visitors.identityOf(db, store, a.profile_id)).visitors.find((x) => x.vid === v2);
        assert.equal(linked.identified_by, 'returning_browser');
        assert.ok(linked.identified_at, 'counted as identified, not anonymous');
        assert.ok(!(await visitors.anonymous(db, store)).some((x) => x.vid === v2));
    });

    test('custom events are kept; a missing User-Agent is a bot only for the storefront script', async () => {
        const { db } = env; const store = S('custom'); const v = vid();
        const r = await visitors.ingest(db, store, { vid: v, events: [ev('custom_wishlist_added', { product_id: '5' }), ev('custom_Bad Name'), ev('popup_shown', { popup: 'lead' })] }, { userAgent: UA });
        assert.equal(r.accepted, 2);
        assert.equal((await visitors.ingest(db, store, { vid: vid(), events: [viewed(1)] }, {})).bot, true);
        assert.equal((await visitors.ingest(db, store, { vid: vid(), events: [ev('checkout_started')] }, { source: 'pixel' })).accepted, 1);
    });

    test("Shopify's checkout webhook identifies the visitor through the cart attribute", async () => {
        const { db } = env; const store = S('ckhook'); const v = vid();
        await visitors.ingest(db, store, { vid: v, sid: 's', events: [viewed(21)] }, { userAgent: UA });
        // No visitor id or no contact: nothing happens.
        assert.equal(await visitors.fromCheckout(db, store, { token: 't0', email: 'x@example.com' }), null);
        assert.equal(await visitors.fromCheckout(db, store, { token: 't0', note_attributes: [{ name: '_rtnr_vid', value: v }] }), null);
        const r = await visitors.fromCheckout(db, store, { id: 9, token: 'tok_1', email: 'Hook@Example.com',
            shipping_address: { phone: '9876533333', country_code: 'IN', first_name: 'Ira' }, note_attributes: [{ name: '_rtnr_vid', value: v }] });
        assert.ok(r && r.id);
        const P = await getProfile(db, store, r.id);
        assert.equal(P.phone, '+919876533333');
        assert.equal(P.email, 'hook@example.com');
        assert.equal((await visitors.timeline(db, store, r.id)).length, 1, 'browse history joins the contact');
        const identity = await visitors.identityOf(db, store, r.id);
        assert.equal(identity.visitors[0].identified_by, 'checkout_contact');
    });

    test('order note attributes carry the visitor id', () => {
        const v = vid();
        assert.equal(visitors.vidOfOrder({ note_attributes: [{ name: 'gift', value: 'no' }, { name: '_rtnr_vid', value: v }] }), v);
        assert.equal(visitors.vidOfOrder({ note_attributes: [{ name: '_rtnr_vid', value: 'junk' }] }), null);
        assert.equal(visitors.vidOfOrder({}), null);
    });

    test('identification stats by method', async () => {
        const { db } = env; const store = S('stats');
        await visitors.ingest(db, store, { vid: vid(), events: [ev('page_viewed')] }, { userAgent: UA });
        await visitors.ingest(db, store, { vid: vid(), events: [ev('contact_entered', { phone: '9876566666' })] }, { source: 'pixel', userAgent: UA });
        const s = await visitors.stats(db, store, { days: 7 });
        assert.equal(s.visitors, 2);
        assert.equal(s.identified, 1);
        assert.equal(s.identified_pct, 50);
        assert.deepEqual(s.by_method, { checkout_contact: 1 });
    });

    test('purge drops old anonymous events and visitors; a known contact keeps its visitor and its events', async () => {
        const { db } = env; const store = S('purge'); const anon = vid(), known = vid();
        await visitors.ingest(db, store, { vid: anon, events: [ev('page_viewed')] }, { userAgent: UA });
        await visitors.ingest(db, store, { vid: known, events: [ev('contact_entered', { phone: '9876577777' })] }, { source: 'pixel', userAgent: UA });
        await env.ageEvents(store, 91);
        await env.ageVisitor(store, anon, 181);
        await env.ageVisitor(store, known, 181);
        await visitors.purge(db);
        assert.equal(await env.count('push_events', store), 1, 'only the identified contact\'s event is left');
        assert.equal((await visitors.visitorEvents(db, store, known)).length, 1);
        assert.equal((await visitors.visitorEvents(db, store, anon)).length, 0);
        assert.equal(await env.count('push_visitors', store), 1);
        assert.ok(await visitors.profileOf(db, store, known));
    });

    test('customer redact removes visitors, events and the identity log', async () => {
        const { db } = env; const store = S('redactv'); const v = vid();
        await visitors.ingest(db, store, { vid: v, events: [viewed(51), ev('contact_entered', { phone: '9876588888' })] }, { source: 'pixel', userAgent: UA });
        assert.equal(await profiles.redact(db, store, { phone: '9876588888' }), 1);
        assert.equal(await env.count('push_events', store), 0);
        assert.equal(await env.count('push_visitors', store), 0);
        assert.equal(await env.count('push_identity_log', store), 0);
    });
    test('a known contact\'s events go out live, one webhook each; an anonymous visitor\'s do not', async () => {
        const { db } = env; const store = S('live'); const v = vid();
        liveEvents.forget(store);
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['product.viewed', 'cart.item_added', 'behaviour.detected'] });
        // Still anonymous: stored, nothing sent.
        const a = await visitors.ingest(db, store, { vid: v, sid: 's', events: [viewed(21)] }, { userAgent: UA });
        assert.equal(a.live, 0);
        assert.equal((await env.webhookPayloads(store)).length, 0);
        // Gives the number with consent, then keeps shopping.
        const who = await visitors.identify(db, store, v, { phone: '9876533333', consent: { whatsapp: true }, consentText: 'Send me offers on WhatsApp.' }, 'popup_lead');
        const add = ev('added_to_cart', { product_id: '22', variant_id: '2201', title: 'Product 22', price: 499, quantity: 1, cart_token: 'c1', cart_value: 499, currency: 'INR', item_count: 1 });
        const b = await visitors.ingest(db, store, { vid: v, sid: 's', events: [viewed(22), add, ev('signal', { kind: 'size_chart_opened', product_id: '22' }), ev('page_viewed', { page_type: 'product' })] }, { userAgent: UA });
        assert.equal(b.accepted, 4);
        assert.equal(b.live, 3, 'page.viewed was not ticked');
        const sent = await env.webhookPayloads(store);
        assert.deepEqual(sent.map((p) => p.type).sort(), ['behaviour.detected', 'cart.item_added', 'product.viewed']);
        const cart = sent.find((p) => p.type === 'cart.item_added').data;
        assert.equal(cart.customer.profile_id, who.id);
        assert.equal(cart.customer.phone, '+919876533333');
        assert.equal(cart.visitor_id, v);
        assert.equal(cart.event.id, add.id);
        assert.equal(cart.event.name, 'added_to_cart');
        assert.equal(cart.product.id, '22');
        assert.equal(cart.cart.value, 499);
        assert.equal(cart.page.type, 'product');
        assert.equal(sent.find((p) => p.type === 'behaviour.detected').data.behaviour, 'size_chart_opened');
        // The same events delivered twice are not sent twice.
        const again = await visitors.ingest(db, store, { vid: v, sid: 's', events: [add] }, { userAgent: UA });
        assert.equal(again.live, 0);
        assert.equal((await env.webhookPayloads(store)).length, 3);
    });
};
