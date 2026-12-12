'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const webhooks = require('../webhooks');
const { FakeDb } = require('./fake-db');

test('only public https URLs are accepted', () => {
    assert.ok(webhooks.validUrl('https://api.example.com/hooks/push'));
    for (const bad of ['http://api.example.com/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://10.1.2.3/x', 'https://192.168.0.5/x',
        'https://172.20.0.1/x', 'https://169.254.169.254/latest', 'https://user:pass@example.com/x', 'ftp://example.com', 'not a url', 'https://svc.internal/x']) {
        assert.equal(webhooks.validUrl(bad), null, bad);
    }
});

test('signatures verify, and stale or tampered ones fail', () => {
    const secret = 'whsec_test';
    const body = JSON.stringify({ a: 1 });
    const now = Date.now();
    const { header } = webhooks.sign(secret, body, Math.floor(now / 1000));
    assert.equal(webhooks.verify(secret, body, header, { now }), true);
    assert.equal(webhooks.verify(secret, body + ' ', header, { now }), false, 'tampered body');
    assert.equal(webhooks.verify('other', body, header, { now }), false, 'wrong secret');
    assert.equal(webhooks.verify(secret, body, header, { now: now + 10 * 60 * 1000 }), false, 'older than 5 minutes');
    assert.equal(webhooks.verify(secret, body, 'garbage', { now }), false);
});

test('stripPii removes contact details only', () => {
    const p = { id: 'e', data: { customer: { profile_id: 5, phone: '+919800000000', email: 'a@b.co', consent: { whatsapp: true } }, reward: { code: 'X' } } };
    const s = webhooks.stripPii(p);
    assert.equal(s.data.customer.phone, undefined);
    assert.equal(s.data.customer.email, undefined);
    assert.equal(s.data.customer.profile_id, 5);
    assert.equal(s.data.reward.code, 'X');
    assert.equal(p.data.customer.phone, '+919800000000', 'original untouched');
});

function deliveryDb({ attempts = 0, sendPii = true, destStatus = 'active', type = 'lead.captured', contact = { id: 1, phone: '+919811111111', whatsapp_consent: true, unsubscribed: {} } } = {}) {
    const state = { delivery: null, destFailures: 0, destStatus };
    const payload = { id: 'evt_1', type, data: { customer: { profile_id: 1, phone: '+919811111111' } } };
    const db = new FakeDb()
        .on(/^SELECT \* FROM push_profiles WHERE id/, () => (contact ? [contact] : []))
        .on(/^UPDATE webhook_deliveries SET next_attempt_at = \$1::timestamptz \+ INTERVAL '10 minutes'/, () => [{ id: 11, event_id: 'evt_1', destination_id: 3, store_id: 'glowbar', attempts }])
        .on(/^SELECT \* FROM webhook_destinations WHERE id/, () => [{ id: 3, url: 'https://hooks.example.com/r', secret: 'whsec_x', send_pii: sendPii, status: state.destStatus }])
        .on(/^SELECT payload FROM webhook_events/, () => [{ payload }])
        .on(/^UPDATE webhook_deliveries SET status = 'delivered'/, (p) => { state.delivery = { status: 'delivered', attempts: p[1], http: p[2] }; })
        .on(/^UPDATE webhook_destinations SET consecutive_failures = 0/, () => { state.destFailures = 0; })
        .on(/^UPDATE webhook_deliveries SET status = \$2/, (p) => { state.delivery = { status: p[1], attempts: p[2], http: p[3], error: p[4], next: p[6] }; })
        .on(/^UPDATE webhook_destinations SET consecutive_failures = consecutive_failures \+ 1/, () => { state.destFailures++; })
        .on(/^UPDATE webhook_deliveries SET status = 'cancelled'/, () => { state.delivery = { status: 'cancelled' }; })
        .on(/^UPDATE webhook_deliveries SET next_attempt_at = \$2::timestamptz \+ INTERVAL '1 hour'/, () => { state.delivery = { status: 'paused' }; });
    return { db, state };
}

test('a 2xx delivery is marked delivered and signed', async () => {
    const { db, state } = deliveryDb();
    let seen = null;
    const fetch = async (url, init) => { seen = { url, init }; return { status: 200 }; };
    const out = await webhooks.deliverDue(db, { fetch });
    assert.deepEqual(out, { sent: 1, failed: 0, dead: 0 });
    assert.equal(state.delivery.status, 'delivered');
    assert.equal(seen.init.headers['X-Retner-Event'], 'lead.captured');
    assert.equal(seen.init.headers['X-Retner-Event-Id'], 'evt_1');
    assert.equal(webhooks.verify('whsec_x', seen.init.body, seen.init.headers['X-Retner-Signature']), true);
    assert.match(seen.init.body, /\+919811111111/);
});

test('send_pii off strips the phone before sending', async () => {
    const { db } = deliveryDb({ sendPii: false });
    let body = null;
    await webhooks.deliverDue(db, { fetch: async (u, init) => { body = init.body; return { status: 204 }; } });
    assert.doesNotMatch(body, /\+919811111111/);
});

test('a failure is retried with backoff, and the last step gives up', async () => {
    const now = new Date('2026-12-07T10:00:00Z');
    const first = deliveryDb({ attempts: 0 });
    await webhooks.deliverDue(first.db, { fetch: async () => ({ status: 500 }), now });
    assert.equal(first.state.delivery.status, 'pending');
    assert.equal(first.state.delivery.attempts, 1);
    assert.equal(first.state.delivery.next.toISOString(), '2026-12-07T10:01:00.000Z', 'first retry after 60 s');
    assert.equal(first.state.destFailures, 1);

    const last = deliveryDb({ attempts: webhooks.BACKOFF_SECONDS.length });
    const out = await webhooks.deliverDue(last.db, { fetch: async () => { throw new Error('ECONNREFUSED'); }, now });
    assert.equal(last.state.delivery.status, 'dead');
    assert.equal(out.dead, 1);
    assert.match(last.state.delivery.error, /ECONNREFUSED/);
});

test('paused destinations wait, disabled ones are cancelled', async () => {
    const paused = deliveryDb({ destStatus: 'paused' });
    let called = false;
    await webhooks.deliverDue(paused.db, { fetch: async () => { called = true; return { status: 200 }; } });
    assert.equal(called, false);
    assert.equal(paused.state.delivery.status, 'paused');
    const disabled = deliveryDb({ destStatus: 'disabled' });
    await webhooks.deliverDue(disabled.db, { fetch: async () => ({ status: 200 }) });
    assert.equal(disabled.state.delivery.status, 'cancelled');
});

test('emit writes one outbox event and a delivery per subscribed destination', async () => {
    const writes = { events: 0, deliveries: 0 };
    const db = new FakeDb()
        .on(/^SELECT id FROM webhook_destinations WHERE store_id = \$1 AND status = 'active' AND \$2 = ANY\(events\)/, () => [{ id: 1 }, { id: 2 }])
        .on(/^INSERT INTO webhook_events/, (p) => { writes.events++; assert.equal(JSON.parse(p[3]).type, 'lead.captured'); })
        .on(/^INSERT INTO webhook_deliveries/, () => { writes.deliveries++; });
    const r = await webhooks.emit(db, 'glowbar', 'lead.captured', { customer: { profile_id: 1 } });
    assert.equal(r.deliveries, 2);
    assert.deepEqual(writes, { events: 1, deliveries: 2 });
    await assert.rejects(() => webhooks.emit(db, 'glowbar', 'made.up', {}));
});

test('a contact who withdrew after the event was queued: phone removed, intent event not sent', async () => {
    const withdrawn = { id: 1, phone: '+919811111111', whatsapp_consent: false, sms_consent: false, unsubscribed: { whatsapp: '2026-12-12' } };
    let seen = null;
    const fetch = async (url, init) => { seen = init; return { status: 200 }; };
    const lead = deliveryDb({ contact: withdrawn });
    await webhooks.deliverDue(lead.db, { fetch });
    assert.doesNotMatch(seen.body, /\+919811111111/, 'the phone is taken out');
    seen = null;
    const cart = deliveryDb({ type: 'checkout.abandoned', contact: withdrawn });
    await webhooks.deliverDue(cart.db, { fetch });
    assert.equal(seen, null, 'no recovery message for a withdrawn contact');
    assert.equal(cart.state.delivery.status, 'cancelled');
});

test('private and reserved addresses are refused, also behind IPv6 forms', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(webhooks.privateIp(ip), true, ip);
    for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.equal(webhooks.privateIp(ip), false, ip);
    assert.equal(webhooks.validUrl('https://[::1]/x'), null);
    assert.equal(webhooks.validUrl('https://[::ffff:a00:1]/x'), null);
});
