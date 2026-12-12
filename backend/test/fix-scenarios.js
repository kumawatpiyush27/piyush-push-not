'use strict';
// Review fixes of 12 Dec 2026 (security, consent, correctness), shared by the
// Postgres and MongoDB test files. `env` gives: db, webhookPayloads(store).
const assert = require('node:assert/strict');
const crypto = require('crypto');
const profiles = require('../profiles');
const checkouts = require('../checkouts');
const webhooks = require('../webhooks');
const intent = require('../intent');
const visitors = require('../visitors');
const privacy = require('../privacy');
const retention = require('../retention');
const rateLimit = require('../rateLimit');

const get = async (db, store, id) => (await db.query('SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', [id, store])).rows[0];
const later = () => new Date(Date.now() + 60 * 60e3);

module.exports = function scenarios(test, env, prefix) {
    const S = (name) => `${prefix}_${name}`;

    test("popup: typing someone else's phone does not join this browser to their contact", async () => {
        const { db } = env; const store = S('weak');
        const owner = await profiles.resolve(db, store, { phone: '9876511001', country: 'IN', source: 'order' });
        const vid = crypto.randomUUID();
        const r = await profiles.fromLead(db, store, { phone: '9876511001', consent: true, consentChannels: ['whatsapp'], consentText: 'Send me offers', endpoint: 'https://fcm.googleapis.com/fcm/send/weak1' });
        assert.equal(r.weak, true);
        assert.equal(r.id, owner.id, 'the consent proof belongs to the number');
        assert.equal(await visitors.profileOf(db, store, vid), null);
        const { rows } = await db.query('SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 LIMIT 1', [store, 'https://fcm.googleapis.com/fcm/send/weak1']);
        assert.ok(!rows[0] || !rows[0].profile_id, 'the browser is not attached to the owner');
        // The owner's own linked browser is not weak.
        const again = await profiles.fromLead(db, store, { phone: '9876511001', consent: true, consentChannels: ['whatsapp'], consentText: 'x', visitorProfileId: owner.id });
        assert.equal(again.weak, false);
    });

    test('consent counts only for the email or phone it was given with', async () => {
        const { db } = env; const store = S('cid');
        const p = await profiles.resolve(db, store, { customerId: '5001', email: 'old@example.com', source: 'login' });
        await profiles.resolve(db, store, { customerId: '5001', email: 'new@example.com', consent: { email: true }, consentText: 'emails', source: 'popup' });
        const after = await get(db, store, p.id);
        assert.equal(after.email, 'old@example.com');
        assert.equal(after.email_consent, false, 'no consent for the old address');
        await profiles.resolve(db, store, { customerId: '5001', email: 'old@example.com', consent: { email: true }, consentText: 'emails', source: 'popup' });
        assert.equal((await get(db, store, p.id)).email_consent, true);
    });

    test('an order delivered twice counts once; a future date counts as now', async () => {
        const { db } = env; const store = S('ord');
        const order = { id: 9001, total_price: '300.00', currency: 'INR', created_at: '2099-01-01T00:00:00Z', phone: '9876511002', billing_address: { country_code: 'IN' } };
        const a = await profiles.fromOrder(db, store, order);
        await profiles.fromOrder(db, store, order);
        const p = await get(db, store, a.id);
        assert.equal(Number(p.orders_count), 1);
        assert.equal(Number(p.total_spent), 300);
        assert.ok(new Date(p.last_order_at).getTime() <= Date.now() + 60e3, 'not in 2099');
    });

    test('merging two buyers adds their orders up', async () => {
        const { db } = env; const store = S('sum');
        const a = await profiles.fromOrder(db, store, { id: 9101, total_price: '100', email: 'sum@example.com' });
        const b = await profiles.fromOrder(db, store, { id: 9102, total_price: '50', phone: '9876511003', billing_address: { country_code: 'IN' } });
        const m = await profiles.resolve(db, store, { email: 'sum@example.com', phone: '9876511003', country: 'IN', source: 'checkout' });
        assert.equal(m.id, Math.min(a.id, b.id));
        const p = await get(db, store, m.id);
        assert.equal(Number(p.orders_count), 2);
        assert.equal(Number(p.total_spent), 150);
        const loser = await get(db, store, Math.max(a.id, b.id));
        assert.equal(loser.phone, null, 'the merged contact gives up its identifiers');
        assert.equal(await retention.repairMerges(db), 0, 'nothing half done');
    });

    test('a withdrawal before the contact exists is applied when it is created', async () => {
        const { db } = env; const store = S('sup');
        const w = await profiles.withdraw(db, store, { phone: '9876511004', channels: ['whatsapp', 'sms'], source: 'whatsapp_stop' });
        assert.equal(w.found, false);
        assert.deepEqual(w.suppressed, ['whatsapp', 'sms']);
        const p = await profiles.resolve(db, store, { phone: '9876511004', country: 'IN', source: 'checkout' });
        const row = await get(db, store, p.id);
        const un = typeof row.unsubscribed === 'string' ? JSON.parse(row.unsubscribed) : row.unsubscribed;
        assert.ok(un.whatsapp && un.sms);
        const c = intent.customerOf(row, true);
        assert.equal(c.phone, undefined, "the 'everyone' audience leaves the phone out");
    });

    test("'everyone' checkout audience never sends a withdrawn channel", async () => {
        const { db } = env; const store = S('evw');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const c = await checkouts.connect(db, store, 'gokwik');
        await checkouts.update(db, store, 'gokwik', { audience: 'everyone', acknowledged: true });
        const secret = c.path.split('/').pop();
        await checkouts.receive(db, 'gokwik', secret, { event_name: 'abandoned_cart', request_id: 'ew1', data: { customer: { phone: '9876511005' }, cart: { total_price: 100 } } });
        await profiles.withdraw(db, store, { phone: '9876511005', channels: ['whatsapp', 'sms'], source: 'stop' });
        await intent.run(db, { now: later() });
        assert.equal((await env.webhookPayloads(store)).filter((p) => p.type === 'checkout.abandoned').length, 0);
    });

    test('checkout webhooks: test pings and other events are logged, not errors; shiprocket is fastrr', async () => {
        const { db } = env; const store = S('ping');
        const c = await checkouts.connect(db, store, 'fastrr');
        const secret = c.path.split('/').pop();
        assert.equal((await checkouts.receive(db, 'shiprocket', secret, { event: 'test', test: true })).result, 'test');
        assert.equal((await checkouts.receive(db, 'fastrr', secret, { event: 'order_shipped', phone: '9876511006' })).result, 'ignored');
        const [k] = await checkouts.list(db, store);
        assert.equal(k.last_error, null);
        assert.equal(k.events_count, 2);
        // FlexyPe-style: session id, coupons list, total from the lines.
        const n = checkouts.normalize({ event_type: 'CHECKOUT_ABANDONED', session_id: 'fx_9', coupons: [{ code: 'SAVE10' }], cart_items: [{ title: 'A', price: 100, quantity: 2 }] });
        assert.deepEqual([n.checkout_id, n.coupon, n.total], ['fx_9', 'SAVE10', 200]);
        assert.equal(checkouts.normalize({ abc_url: 'https://pay.example/abc', phone: '1' }).recovery_url, 'https://pay.example/abc');
        assert.equal(checkouts.normalize({ marketing_consent: true, phone: '1' }).whatsapp_consent, true);
        // Store fields never count as the checkout's.
        assert.equal(checkouts.normalize({ store: { currency: 'USD', total: 5 }, cart: { total: 9 } }).currency, null);
    });

    test('a checkout opt-in is kept in the consent proof', async () => {
        const { db } = env; const store = S('ckopt');
        const c = await checkouts.connect(db, store, 'gokwik');
        await checkouts.receive(db, 'gokwik', c.path.split('/').pop(), { event_name: 'abandoned_cart', request_id: 'co1', data: { customer: { phone: '9876511007', whatsapp_opt_in: true } } });
        const p = (await db.query('SELECT id FROM push_profiles WHERE store_id = $1 AND phone = $2 AND merged_into IS NULL LIMIT 1', [store, '+919876511007'])).rows[0];
        const proof = await profiles.consentHistory(db, store, p.id);
        assert.ok(proof.some((e) => e.channel === 'whatsapp' && e.status === 'granted' && e.source === 'gokwik'));
    });

    test('recovered revenue stays in the report after the checkout is disconnected', async () => {
        const { db } = env; const store = S('disc');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['checkout.abandoned'] });
        const c = await checkouts.connect(db, store, 'shopflo');
        await checkouts.receive(db, 'shopflo', c.path.split('/').pop(), { event_name: 'checkout_abandoned', checkout_id: 'd1', phone: '9876511008', total_price: '400' });
        await checkouts.disconnect(db, store, 'shopflo');
        const r = await checkouts.report(db, store, { days: 30 });
        const sf = r.providers.find((p) => p.provider === 'shopflo');
        assert.ok(sf && sf.abandoned === 1 && sf.source === 'webhook');
    });

    test('redact also removes webhook copies, intent claims and carts of the contact', async () => {
        const { db } = env; const store = S('red');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['lead.captured'] });
        const p = await profiles.resolve(db, store, { phone: '9876511009', country: 'IN', consent: { whatsapp: true }, consentText: 'x', source: 'popup' });
        await webhooks.emit(db, store, 'lead.captured', { customer: { profile_id: p.id, phone: '+919876511009' } });
        assert.equal((await env.webhookPayloads(store)).length, 1);
        await profiles.redact(db, store, { phone: '9876511009' });
        assert.equal((await env.webhookPayloads(store)).length, 0);
    });

    test('Shopify data requests are kept and exported for the merchant', async () => {
        const { db } = env; const store = S('dr');
        const p = await profiles.resolve(db, store, { customerId: '7001', email: 'dr@example.com', source: 'order' });
        const id = await privacy.record(db, store, { customer: { id: 7001, email: 'dr@example.com' }, orders_requested: [1, 2] });
        const list = await privacy.list(db, store);
        assert.equal(list.length, 1);
        assert.equal(list[0].status, 'open');
        const x = await privacy.exportOf(db, store, id);
        assert.equal(x.found, true);
        assert.equal(Number(x.data.contact.id), p.id);
        const d = await privacy.done(db, store, id);
        assert.equal(d.status, 'done');
        await assert.rejects(privacy.exportOf(db, S('other'), id), /not found/);
    });

    test('the shared rate limit counts across calls and resets per window', async () => {
        const { db } = env; const key = S('rl') + ':' + crypto.randomUUID();
        const now = Date.UTC(2026, 11, 12, 10, 0, 0);
        const results = [];
        for (let i = 0; i < 4; i++) results.push(await rateLimit.allowShared(db, key, { windowMs: 60000, max: 3, now }));
        assert.deepEqual(results, [true, true, true, false]);
        assert.equal(await rateLimit.allowShared(db, key, { windowMs: 60000, max: 3, now: now + 60000 }), true);
    });

    test('two identifications of one browser at once send visitor.identified once', async () => {
        const { db } = env; const store = S('twice');
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['visitor.identified'] });
        const p = await profiles.resolve(db, store, { customerId: '8001', source: 'login' });
        const vid = crypto.randomUUID();
        const r = await Promise.all([1, 2, 3].map(() => visitors.link(db, store, vid, p.id, 'customer_login')));
        assert.equal(r.filter((x) => x.first).length, 1);
    });
};
