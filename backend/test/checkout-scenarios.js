'use strict';
// Third-party checkout webhooks (checkouts.js), shared by the Postgres and MongoDB test files.
// `env` gives: db, count(table, store), webhookPayloads(store).
const assert = require('node:assert/strict');
const checkouts = require('../checkouts');
const profiles = require('../profiles');
const webhooks = require('../webhooks');
const intent = require('../intent');
const visitors = require('../visitors');
const crypto = require('crypto');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
let tick = 0;   // distinct times, so the order of events is the order they were made
const ev = (type, props) => ({ id: crypto.randomUUID(), type, ts: Date.now() - 60000 + (tick++ % 50000), url: 'https://brand.example/products/x', props: props || {} });
const browse = (db, store, vid, events) => visitors.ingest(db, store, { vid, sid: 's1', events }, { userAgent: UA });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const secretOf = (c) => c.path.split('/').pop();
const row = async (db, store, provider, id) => (await db.query('SELECT id, status, profile_id FROM external_checkouts WHERE store_id = $1 AND provider = $2 AND checkout_id = $3', [store, provider, id])).rows[0];
const getProfile = async (db, store, id) => (await db.query('SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', [id, store])).rows[0];

// Shapes taken from partner guides: GoKwik (nested customer/cart), Shopflo (flat, line_items).
const gokwik = (over) => Object.assign({ event_name: 'abandoned_cart', request_id: 'gk_1', checkout_url: 'https://shop.example/checkout/gk_1',
    data: { customer: { phone: '+91 98766 00001', email: 'Asha@Example.com', full_name: 'Asha Rao', whatsapp_opt_in: true },
        cart: { total_price: 1449, currency: 'INR', items: [{ product_name: 'Whitening strips', quantity: 1, price: 1449, image_url: 'https://cdn.example/s.jpg', product_id: 7965 }] } } }, over || {});
const shopflo = (over) => Object.assign({ event_name: 'checkout_abandoned', checkout_id: 'sf_1', cart_token: 'ct_1', abandoned_checkout_url: 'https://checkout.shopflo.co/sf_1',
    email: null, phone: '9876600002', total_price: '598.00', currency: 'INR', line_items: [{ title: 'Gel', quantity: 2, price: '299.00', variant_id: 111, id: 999 }] }, over || {});

module.exports = function scenarios(test, env, prefix) {
    const S = (name) => `${prefix}_${name}`;

    test('normalize reads GoKwik- and Shopflo-shaped payloads', () => {
        const g = checkouts.normalize(gokwik());
        assert.equal(g.event, 'abandoned');
        assert.equal(g.checkout_id, 'gk_1');
        assert.equal(g.phone, '+91 98766 00001');
        assert.equal(g.email, 'Asha@Example.com');
        assert.equal(g.first_name, 'Asha');
        assert.equal(g.last_name, 'Rao');
        assert.equal(g.total, 1449);
        assert.equal(g.items[0].title, 'Whitening strips');
        assert.equal(g.recovery_url, 'https://shop.example/checkout/gk_1');
        assert.equal(g.whatsapp_consent, true);
        const s = checkouts.normalize(shopflo());
        assert.equal(s.checkout_id, 'sf_1', 'a line item id is never read as the checkout id');
        assert.equal(s.cart_token, 'ct_1');
        assert.equal(s.total, 598);
        assert.equal(s.items[0].quantity, 2);
        assert.equal(s.items[0].variant_id, '111');
        assert.equal(s.whatsapp_consent, false);
        assert.equal(checkouts.normalize({ event: 'order_completed', checkout_id: 'x' }).event, 'completed');
        assert.equal(checkouts.normalize({ event: 'checkout_started', checkout_id: 'x' }).event, 'started');
        assert.equal(checkouts.normalize({ x: { mob: '1' }, amt: '50' }, { phone: 'x.mob', total: 'amt' }).total, 50);
        // The shopper's phone, not the store's; `status` is not an event name.
        const m = checkouts.normalize({ event_name: 'abandoned_cart', shop: { phone: '1800111222', email: 'support@brand.example' }, data: { customer: { phone: '9876500009', email: 'a@b.co' } } });
        assert.deepEqual([m.phone, m.email], ['9876500009', 'a@b.co']);
        assert.equal(checkouts.normalize({ merchant: { phone: '1800' }, shipping_address: { phone: '98765 00011' } }).phone, '98765 00011');
        assert.equal(checkouts.normalize({ checkout_id: 'x', status: 'completed' }).event, 'abandoned');
    });

    test('connect gives one URL per checkout; rotate changes it; unknown checkouts are refused', async () => {
        const { db } = env; const store = S('connect');
        const a = await checkouts.connect(db, store, 'gokwik');
        assert.match(a.path, /^\/hooks\/checkout\/gokwik\/ck_[0-9a-f]{48}$/);
        assert.equal((await checkouts.connect(db, store, 'gokwik')).path, a.path);
        const r = await checkouts.rotate(db, store, 'gokwik');
        assert.notEqual(r.path, a.path);
        assert.equal((await checkouts.receive(db, 'gokwik', secretOf(a), gokwik())).status, 404, 'the old URL stops working');
        await assert.rejects(checkouts.connect(db, store, 'nope'), (e) => e.status === 400);
        assert.equal((await checkouts.list(db, store)).length, 1);
        assert.equal(await checkouts.disconnect(db, store, 'gokwik'), true);
        assert.equal((await checkouts.list(db, store)).length, 0);
    });

    test('an abandoned checkout creates the contact, the checkout and a log row; repeats are ignored', async () => {
        const { db } = env; const store = S('receive');
        const c = await checkouts.connect(db, store, 'gokwik');
        const r = await checkouts.receive(db, 'gokwik', secretOf(c), gokwik());
        assert.deepEqual([r.status, r.result], [200, 'abandoned']);
        const x = await row(db, store, 'gokwik', 'gk_1');
        assert.equal(x.status, 'abandoned');
        const p = await getProfile(db, store, x.profile_id);
        assert.equal(p.phone, '+919876600001');
        assert.equal(p.email, 'asha@example.com');
        assert.equal(p.first_name, 'Asha');
        assert.equal(p.whatsapp_consent, true);
        assert.equal((await checkouts.receive(db, 'gokwik', secretOf(c), gokwik())).result, 'duplicate');
        const log = await checkouts.log(db, store, 'gokwik');
        assert.deepEqual(log.map((l) => l.result), ['duplicate', 'abandoned']);
        assert.equal(log[1].payload.request_id, 'gk_1');
        const [conn] = await checkouts.list(db, store);
        assert.equal(conn.events_count, 2);
        assert.ok(conn.last_event_at);
        const ev = (await db.query('SELECT kind, data, at FROM push_profile_events WHERE profile_id = $1 ORDER BY at DESC LIMIT 50', [p.id])).rows;
        assert.ok(ev.some((e) => e.kind === 'checkout_abandoned'));
    });

    test('a payload without phone or email is logged with a hint; paused and unknown URLs', async () => {
        const { db } = env; const store = S('nocontact');
        const c = await checkouts.connect(db, store, 'custom');
        const r = await checkouts.receive(db, 'custom', secretOf(c), { cart: { amount: 10 } });
        assert.equal(r.result, 'no_contact');
        assert.match((await checkouts.list(db, store))[0].last_error, /Field mapping/);
        assert.equal(await env.count('external_checkouts', store), 0);
        // The merchant maps the field; the next payload goes through and clears the error.
        await checkouts.update(db, store, 'custom', { mapping: { phone: 'buyer.mob', total: 'cart.amount' } });
        const ok = await checkouts.receive(db, 'custom', secretOf(c), { buyer: { mob: '9876600003' }, cart: { amount: 10 } });
        assert.equal(ok.result, 'abandoned');
        assert.equal((await checkouts.list(db, store))[0].last_error, null);
        await assert.rejects(checkouts.update(db, store, 'custom', { mapping: { phone: 'a b' } }), (e) => e.status === 400);
        await checkouts.update(db, store, 'custom', { status: 'paused' });
        assert.equal((await checkouts.receive(db, 'custom', secretOf(c), { phone: '9876600004' })).result, 'paused');
        assert.equal((await checkouts.receive(db, 'custom', 'ck_' + '0'.repeat(48), { phone: '9876600004' })).status, 404);
        assert.equal((await checkouts.receive(db, 'shopflo', secretOf(c), { phone: '9876600004' })).status, 404, 'URL of another checkout');
    });

    test('a Shopify order for the same phone marks the checkout recovered; no recovery webhook', async () => {
        const { db } = env; const store = S('ordered');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const c = await checkouts.connect(db, store, 'shopflo');
        await checkouts.receive(db, 'shopflo', secretOf(c), shopflo({ whatsapp_opt_in: 'yes' }));
        assert.equal(await checkouts.markOrdered(db, store, { phone: '+91 98766 00002' }), 1);
        assert.equal((await row(db, store, 'shopflo', 'sf_1')).status, 'recovered');
        await intent.run(db);
        assert.equal((await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned').length, 0);
        // The checkout's own "order completed" event after abandonment also counts.
        await checkouts.receive(db, 'shopflo', secretOf(c), shopflo({ checkout_id: 'sf_2', cart_token: 'ct_2' }));
        await checkouts.receive(db, 'shopflo', secretOf(c), shopflo({ checkout_id: 'sf_2', cart_token: 'ct_2', event_name: 'order_completed' }));
        assert.equal((await row(db, store, 'shopflo', 'sf_2')).status, 'recovered');
    });

    test('an abandoned checkout of a contact who opted in goes out once as checkout.abandoned', async () => {
        const { db } = env; const store = S('intent');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const c = await checkouts.connect(db, store, 'gokwik');
        await checkouts.receive(db, 'gokwik', secretOf(c), gokwik({ request_id: 'gk_9' }));
        // Without consent: stays quiet.
        await checkouts.receive(db, 'gokwik', secretOf(c), gokwik({ request_id: 'gk_10', data: { customer: { phone: '9876600010' }, cart: { total_price: 10 } } }));
        const r1 = await intent.run(db);
        assert.deepEqual(r1.errors.filter((e) => e.startsWith(store)), []);
        await intent.run(db);
        const sent = (await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned');
        assert.equal(sent.length, 1);
        const ck = sent[0].data.checkout;
        assert.equal(ck.provider, 'gokwik');
        assert.equal(ck.id, 'gk_9');
        assert.equal(ck.url, 'https://shop.example/checkout/gk_1');
        assert.equal(ck.total, 1449);
        assert.equal(ck.items[0].title, 'Whitening strips');
        assert.equal(sent[0].data.customer.phone, '+919876600001');
    });

    test('the merchant chooses who gets checkout.abandoned: consented, everyone or off', async () => {
        const { db } = env; const store = S('aud');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const c = await checkouts.connect(db, store, 'gokwik');
        assert.equal(c.audience, 'consented', 'default');
        await assert.rejects(checkouts.update(db, store, 'gokwik', { audience: 'nobody' }), /Choose who/);
        const noConsent = (id, phone) => gokwik({ request_id: id, data: { customer: { phone }, cart: { total_price: 10 } } });
        const sent = async () => (await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned');

        // off: nothing goes out, not even for a contact who opted in.
        assert.equal((await checkouts.update(db, store, 'gokwik', { audience: 'off' })).audience, 'off');
        await checkouts.receive(db, 'gokwik', secretOf(c), gokwik({ request_id: 'gk_a1' }));
        await checkouts.receive(db, 'gokwik', secretOf(c), noConsent('gk_a2', '9876600020'));
        await intent.run(db);
        assert.equal((await sent()).length, 0);

        // everyone: both go out; the one without consent carries the phone and consent flags all false.
        await assert.rejects(checkouts.update(db, store, 'gokwik', { audience: 'everyone' }), /permission/, 'everyone needs an acknowledgement');
        const ack = await checkouts.update(db, store, 'gokwik', { audience: 'everyone', acknowledged: true });
        assert.ok(ack.audience_ack_at, 'the acknowledgement time is kept');
        await intent.run(db);
        const all = await sent();
        assert.equal(all.length, 2);
        const bare = all.find((p) => p.data.checkout.id === 'gk_a2');
        assert.equal(bare.data.customer.phone, '+919876600020');
        assert.deepEqual(bare.data.customer.consent, { whatsapp: false, sms: false, email: false });

        // consented: a new checkout without consent stays quiet.
        await checkouts.update(db, store, 'gokwik', { audience: 'consented' });
        await checkouts.receive(db, 'gokwik', secretOf(c), noConsent('gk_a3', '9876600021'));
        await intent.run(db);
        assert.equal((await sent()).length, 2);
        assert.equal((await checkouts.list(db, store))[0].audience, 'consented');
    });

    test('customer redact removes their checkouts and logged payloads', async () => {
        const { db } = env; const store = S('redactc');
        const c = await checkouts.connect(db, store, 'gokwik');
        await checkouts.receive(db, 'gokwik', secretOf(c), gokwik());
        await profiles.redact(db, store, { phone: '9876600001' });
        assert.equal(await env.count('external_checkouts', store), 0);
        assert.equal(await env.count('checkout_webhook_log', store), 0);
        assert.equal(await env.count('checkout_connectors', store), 1, 'the store setup stays');
    });

    // Shopify's own checkout (checkouts/create|update webhook).
    const shopifyCheckout = (over) => Object.assign({ id: 880001, token: 'sh_tok_1', cart_token: 'sh_cart_1', updated_at: new Date().toISOString(),
        abandoned_checkout_url: 'https://brand.example/checkouts/sh_tok_1/recover', email: null,
        shipping_address: { phone: '98765 70001', country_code: 'IN', first_name: 'Meera' } }, over || {});

    test("Shopify checkout with only a phone reaches the contact as checkout.abandoned", async () => {
        const { db } = env; const store = S('shopck');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        // The shopper agreed to WhatsApp earlier (popup); the checkout carries only a phone.
        await profiles.resolve(db, store, { phone: '9876570001', country: 'IN', consent: { whatsapp: true }, consentText: 'popup', source: 'popup' });
        const r = await checkouts.fromShopify(db, store, shopifyCheckout());
        assert.ok(r.profile_id, 'contact resolved when the webhook arrives');
        await checkouts.fromShopify(db, store, shopifyCheckout({ updated_at: new Date().toISOString() }));   // checkouts/update: same row
        assert.equal(await env.count('abandoned_checkouts', store), 1);
        // A checkout with no contact yet is stored but not sent.
        await checkouts.fromShopify(db, store, { id: 880002, token: 'sh_tok_2', updated_at: new Date().toISOString() });
        const later = new Date(Date.now() + 2 * 3600e3);
        const r1 = await intent.run(db, { now: later });
        assert.deepEqual(r1.errors.filter((e) => e.startsWith(store)), []);
        const sent = (await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned');
        assert.equal(sent.length, 1);
        assert.equal(sent[0].data.checkout.id, '880001');
        assert.equal(sent[0].data.customer.phone, '+919876570001');
    });

    test('Shopify checkout: no message when the contact ordered after it; redact removes it', async () => {
        const { db } = env; const store = S('shopck2');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        await profiles.resolve(db, store, { phone: '9876570002', country: 'IN', consent: { whatsapp: true }, consentText: 'popup', source: 'popup' });
        const r = await checkouts.fromShopify(db, store, shopifyCheckout({ id: 880003, token: 'sh_tok_3', shipping_address: { phone: '9876570002', country_code: 'IN' } }));
        await profiles.fromOrder(db, store, { id: 99001, phone: '9876570002', total_price: '499.00', created_at: new Date(Date.now() + 60e3).toISOString(), billing_address: { country_code: 'IN' } });
        await intent.run(db, { now: new Date(Date.now() + 2 * 3600e3) });
        assert.equal((await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned').length, 0);
        await profiles.redact(db, store, { phone: '9876570002' });
        assert.equal(await env.count('abandoned_checkouts', store), 0);
    });

    test('cart and browse recovery reach identified visitors who never subscribed to push', async () => {
        const { db } = env; const store = S('evrec');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['cart.abandoned', 'browse.abandoned'] });
        const lead = async (vid, phone) => {
            const p = await profiles.resolve(db, store, { phone, country: 'IN', consent: { whatsapp: true }, consentText: 'popup', source: 'popup' });
            await visitors.afterResolve(db, store, vid, p.id, 'popup_lead');
            return p;
        };
        // Visitor A: views, adds two strips, removes one, leaves a phone in the popup.
        const a = crypto.randomUUID();
        await browse(db, store, a, [ev('product_viewed', { product_id: '7', title: 'Strips' }),
            ev('added_to_cart', { product_id: '7', variant_id: '70', title: 'Strips', price: 899, quantity: 2, cart_token: 'ct_a', cart_value: 1798, currency: 'INR', item_count: 2 }),
            ev('removed_from_cart', { product_id: '7', variant_id: '70', title: 'Strips', quantity: 1, cart_token: 'ct_a', cart_value: 899, currency: 'INR', item_count: 1 })]);
        await lead(a, '9876580001');
        // Visitor B: only views products.
        const b = crypto.randomUUID();
        await browse(db, store, b, [ev('product_viewed', { product_id: '8', title: 'Gel' }), ev('product_viewed', { product_id: '9', title: 'Paste' })]);
        await lead(b, '9876580002');
        // Visitor C: added to cart, then ordered.
        const c = crypto.randomUUID();
        await browse(db, store, c, [ev('added_to_cart', { product_id: '7', title: 'Strips', quantity: 1, cart_token: 'ct_c', cart_value: 899, item_count: 1 }), ev('order_placed', { order_id: '1' })]);
        await lead(c, '9876580003');

        const r = await intent.run(db, { now: new Date(Date.now() + 2 * 3600e3) });
        assert.deepEqual(r.errors.filter((e) => e.startsWith(store)), []);
        await intent.run(db, { now: new Date(Date.now() + 2 * 3600e3) });   // a second run sends nothing new
        const sent = await env.webhookPayloads(store);
        const carts = sent.filter((p) => p.type === 'cart.abandoned');
        assert.equal(carts.length, 1, 'only A: C ordered');
        assert.equal(carts[0].data.customer.phone, '+919876580001');
        assert.equal(carts[0].data.cart.token, 'ct_a');
        assert.equal(carts[0].data.cart.total, 899);
        assert.deepEqual(carts[0].data.cart.items.map((i) => [i.title, i.quantity]), [['Strips', 1]]);
        const browses = sent.filter((p) => p.type === 'browse.abandoned');
        assert.equal(browses.length, 1, 'only B: A added to cart');
        assert.equal(browses[0].data.customer.phone, '+919876580002');
        assert.deepEqual(browses[0].data.browse.products.map((x) => x.title), ['Paste', 'Gel']);
    });

    test('a third-party checkout identifies the storefront visitor (cart token or _rtnr_vid)', async () => {
        const { db } = env; const store = S('ckvid');
        const v1 = crypto.randomUUID(), v2 = crypto.randomUUID();
        await browse(db, store, v1, [ev('product_viewed', { product_id: '7' }), ev('added_to_cart', { product_id: '7', quantity: 1, cart_token: 'ct_gk', cart_value: 899, item_count: 1 })]);
        await browse(db, store, v2, [ev('product_viewed', { product_id: '8' })]);
        const gk = await checkouts.connect(db, store, 'gokwik');
        await checkouts.receive(db, 'gokwik', secretOf(gk), gokwik({ request_id: 'gk_v1', data: { customer: { phone: '9876590001' }, cart: { cart_token: 'ct_gk', total_price: 899 } } }));
        const sf = await checkouts.connect(db, store, 'shopflo');
        await checkouts.receive(db, 'shopflo', secretOf(sf), shopflo({ checkout_id: 'sf_v2', cart_token: 'other', phone: '9876590002', note_attributes: [{ name: '_rtnr_vid', value: v2 }] }));
        for (const [v, phone] of [[v1, '+919876590001'], [v2, '+919876590002']]) {
            const pid = await visitors.profileOf(db, store, v);
            assert.ok(pid, 'visitor linked');
            assert.equal((await getProfile(db, store, pid)).phone, phone);
            const id = await visitors.identityOf(db, store, pid);
            assert.equal(id.visitors[0].identified_by, 'checkout_contact');
            assert.ok((await visitors.timeline(db, store, pid)).length >= 1, 'browsing joins the contact');
        }
    });

    test('no checkout message when the shopper paid in another session before the provider reported it', async () => {
        const { db } = env; const store = S('latepaid');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const c = await checkouts.connect(db, store, 'gokwik');
        const pay = (id, event) => gokwik({ request_id: id, event_name: event, data: { customer: { phone: '9876591111', whatsapp_opt_in: true }, cart: { total_price: 500 } }, checkout_id: 'gk_late' });
        await checkouts.receive(db, 'gokwik', secretOf(c), pay('r1', 'checkout_started'));
        await sleep(30);
        await profiles.fromOrder(db, store, { id: 99002, phone: '9876591111', total_price: '500.00', created_at: new Date().toISOString(), billing_address: { country_code: 'IN' } });
        await sleep(30);
        await checkouts.receive(db, 'gokwik', secretOf(c), pay('r2', 'abandoned_cart'));
        await intent.run(db);
        assert.equal((await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned').length, 0);
    });

    // ------------------------------------------------------------ storefront data layer
    const later = () => new Date(Date.now() + (intent.IDLE_MIN + 1) * 60e3);
    const step = (type, provider, extra) => ev(type, Object.assign({ provider }, extra || {}));

    test('browser-only checkout (no provider webhook): recovered for a consented contact, never creates or links one', async () => {
        const { db } = env; const store = S('dl');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const known = await profiles.resolve(db, store, { customerId: '880001', phone: '9876580001', country: 'IN', consent: { whatsapp: true }, consentText: 'popup', source: 'popup' });
        const v1 = crypto.randomUUID(), v2 = crypto.randomUUID(), v3 = crypto.randomUUID();
        // A stranger types the known shopper's number at checkout: no link, no message.
        await browse(db, store, v3, [step('checkout_started', 'gokwik', { cart_token: 'ct_b3', cart_url: 'https://evil.example/phish' }), step('contact_entered', 'gokwik', { cart_token: 'ct_b3', phone: '9876580001' })]);
        // The real shopper is signed in on v1 (trusted link).
        await visitors.identify(db, store, v1, { customerId: '880001' }, 'customer_login');
        await browse(db, store, v1, [
            ev('added_to_cart', { product_id: '7', quantity: 1, cart_token: 'ct_b1', cart_value: 799, item_count: 1 }),
            step('checkout_started', 'gokwik', { cart_token: 'ct_b1', cart_value: 799, currency: 'INR', cart_url: 'https://evil.example/phish' }),
            step('contact_entered', 'gokwik', { cart_token: 'ct_b1', phone: '+91 98765 80001' }),
            step('checkout_closed', 'gokwik', { cart_token: 'ct_b1', step: 'address' }),
        ]);
        await browse(db, store, v2, [step('checkout_started', 'gokwik', { cart_token: 'ct_b2' }), step('contact_entered', 'gokwik', { cart_token: 'ct_b2', phone: '9876580002' })]);

        assert.equal(await visitors.profileOf(db, store, v3), null, 'a phone from the browser does not identify the visitor');
        assert.equal(await visitors.profileOf(db, store, v2), null);
        assert.equal((await row(db, store, 'gokwik', 'sf:ct_b3')).profile_id, null, 'a typed phone never picks the contact');
        assert.equal((await row(db, store, 'gokwik', 'sf:ct_b1')).profile_id, known.id, 'joined to the signed-in contact');
        assert.equal((await row(db, store, 'gokwik', 'sf:ct_b2')).profile_id, null, 'no contact is created for an unknown phone');
        assert.equal((await row(db, store, 'gokwik', 'sf:ct_b1')).status, 'started', 'closing the checkout is not yet abandoning it');
        const tl = await visitors.visitorEvents(db, store, v1);
        assert.ok(tl.some((e) => e.type === 'checkout_closed'), 'the drop-off step is on the timeline');
        assert.ok(tl.every((e) => !(e.props || {}).phone), 'the phone is never stored on an event');

        await intent.run(db);
        assert.equal((await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned').length, 0, 'not before 30 quiet minutes');
        await intent.run(db, { now: later() });
        await intent.run(db, { now: later() });
        const sent = (await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned');
        assert.equal(sent.length, 1);
        assert.equal(sent[0].data.checkout.provider, 'gokwik');
        assert.equal(sent[0].data.checkout.total, 799);
        assert.equal(sent[0].data.customer.phone, '+919876580001');
        assert.equal(sent[0].data.checkout.url, `https://${store}.myshopify.com/cart`, 'the browser cart link is never used');
    });

    test('browser checkout: quiet once ordered or when the webhook is connected; the webhook finds the visitor by the phone it saw', async () => {
        const { db } = env; const store = S('dl2');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        await profiles.resolve(db, store, { phone: '9876580011', country: 'IN', consent: { whatsapp: true }, consentText: 'popup', source: 'popup' });
        // Ordered through the data layer.
        const v1 = crypto.randomUUID();
        await browse(db, store, v1, [step('contact_entered', 'shopflo', { cart_token: 'ct_o1', phone: '9876580011' }), step('order_placed', 'shopflo', { cart_token: 'ct_o1', order_id: '#1001' })]);
        assert.equal((await row(db, store, 'shopflo', 'sf:ct_o1')).status, 'completed');
        // FlexyPe is connected: its webhook speaks for the checkout, not the browser.
        const fx = await checkouts.connect(db, store, 'flexype');
        const v2 = crypto.randomUUID();
        await browse(db, store, v2, [step('contact_entered', 'flexype', { phone: '9876580011' })]);
        await intent.run(db, { now: later() });
        assert.equal((await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned').length, 0);
        // FlexyPe's webhook has no cart token: the phone the browser saw finds the anonymous visitor.
        const v3 = crypto.randomUUID();
        await browse(db, store, v3, [ev('product_viewed', { product_id: '9' }), step('contact_entered', 'flexype', { phone: '9876580012' })]);
        await checkouts.receive(db, 'flexype', secretOf(fx), shopflo({ checkout_id: 'fx_1', cart_token: null, phone: '9876580012' }));
        const pid = await visitors.profileOf(db, store, v3);
        assert.ok(pid, 'visitor linked by the trusted webhook');
        assert.equal((await getProfile(db, store, pid)).phone, '+919876580012');
        // Redact clears the browser hint of that phone.
        await profiles.redact(db, store, { phone: '9876580012' });
        assert.equal(await visitors.visitorByHint(db, store, '+919876580012'), null);
    });

    test('connector checks (destination, first event, silent) and recovered revenue per checkout', async () => {
        const { db } = env; const store = S('rev');
        const c = await checkouts.connect(db, store, 'gokwik');
        let [k] = await checkouts.list(db, store);
        assert.deepEqual([k.checks.destination, k.checks.first_event, k.checks.silent], [false, false, false]);
        [k] = await checkouts.list(db, store, { now: Date.now() + 25 * 3600e3 });
        assert.equal(k.checks.silent, true, 'connected a day ago, nothing received');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });

        // Webhook checkouts: one messaged and bought, one bought without a message (no consent).
        await checkouts.receive(db, 'gokwik', secretOf(c), gokwik({ request_id: 'gk_r1' }));
        await checkouts.receive(db, 'gokwik', secretOf(c), gokwik({ request_id: 'gk_r2', data: { customer: { phone: '9876570002' }, cart: { total_price: 300 } } }));
        await intent.run(db);
        await checkouts.markOrdered(db, store, { phone: '9876600001', orderId: '#1050', total: '1449.00' });
        await checkouts.markOrdered(db, store, { phone: '9876570002', orderId: '#1051', total: '300.00' });
        [k] = await checkouts.list(db, store);
        assert.deepEqual([k.checks.destination, k.checks.first_event, k.checks.silent], [true, true, false]);

        // Shopflo without a webhook: counted from the browser.
        await profiles.resolve(db, store, { customerId: '570003', phone: '9876570003', country: 'IN', consent: { whatsapp: true }, consentText: 'popup', source: 'popup' });
        const vr = crypto.randomUUID();
        await visitors.identify(db, store, vr, { customerId: '570003' }, 'customer_login');
        await browse(db, store, vr, [step('contact_entered', 'shopflo', { cart_token: 'ct_r3', phone: '9876570003', cart_value: 650 })]);
        await intent.run(db, { now: later() });
        await checkouts.markOrdered(db, store, { cartToken: 'ct_r3', orderId: '#1052', total: 650 });

        const r = await checkouts.report(db, store, { days: 30 });
        const gk = r.providers.find((p) => p.provider === 'gokwik'), sf = r.providers.find((p) => p.provider === 'shopflo');
        assert.deepEqual({ ...gk, name: undefined }, { provider: 'gokwik', name: undefined, source: 'webhook', abandoned: 2, messaged: 1, recovered: 2, recovered_after_message: 1, revenue: 1449, currency: 'INR' });
        assert.equal(sf.source, 'browser');
        assert.deepEqual([sf.abandoned, sf.messaged, sf.recovered_after_message, sf.revenue], [1, 1, 1, 650]);
    });

    test('browser "order placed" stops reminders but is not a recovery until the signed order webhook', async () => {
        const { db } = env; const store = S('ohint');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const v = crypto.randomUUID();
        await browse(db, store, v, [step('contact_entered', 'shopflo', { cart_token: 'ct_h1', cart_value: 900 })]);
        await intent.run(db, { now: later() });
        assert.equal((await row(db, store, 'shopflo', 'sf:ct_h1')).status, 'abandoned');
        // Anyone can send this from a browser: it only stops the reminders.
        await browse(db, store, v, [step('order_placed', 'shopflo', { cart_token: 'ct_h1', order_id: '#fake' })]);
        assert.equal((await row(db, store, 'shopflo', 'sf:ct_h1')).status, 'completed');
        let sf = (await checkouts.report(db, store, { days: 30 })).providers.find((p) => p.provider === 'shopflo');
        assert.equal(sf.recovered, 0, 'a browser event is never counted as recovered');
        // The signed Shopify order webhook confirms it.
        assert.equal(await checkouts.markOrdered(db, store, { cartToken: 'ct_h1', orderId: '#2001', total: 900 }), 1);
        assert.equal((await row(db, store, 'shopflo', 'sf:ct_h1')).status, 'recovered');
        sf = (await checkouts.report(db, store, { days: 30 })).providers.find((p) => p.provider === 'shopflo');
        assert.equal(sf.recovered, 1);
        // A second webhook for the same checkout changes nothing.
        assert.equal(await checkouts.markOrdered(db, store, { cartToken: 'ct_h1', orderId: '#2002', total: 1 }), 0);
    });
};
