'use strict';
// The link to a Retner account (retner-link.js) and the two events made for it
// (persona.detected, push.clicked). In-memory only: FakeDb and a stubbed fetch.
process.env.RETNER_PUSH_LINK_SECRET = 'test-link-secret';
process.env.LINK_SIGNING_SECRET = 'test-click-secret';
process.env.APP_URL = 'https://push.example.com';
delete process.env.RETNER_SHOPIFY_APP_URL;

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const webhooks = require('../webhooks');
const intent = require('../intent');
const profiles = require('../profiles');
const automations = require('../automations');
const personaStore = require('../persona-store');
const link = require('../retner-link');
const { FakeDb } = require('./fake-db');

const SHOP = 'glowbar', SECRET = process.env.RETNER_PUSH_LINK_SECRET;
const START = { request_id: 'req_1', shop: 'glowbar.myshopify.com', account: { id: 'acc_1', label: 'h•••@glowbar.com' }, webhook_url: 'https://app.retner.example/api/retner-push/webhook/acc_1', return_url: 'https://app.retner.example/integration/appstore?push=connected' };
const ASHA = { id: 7, store_id: SHOP, phone: '+919876543210', first_name: 'Asha', whatsapp_consent: true, sms_consent: false, email_consent: false, unsubscribed: {}, attributes: {}, tags: [], merged_into: null };

// A small world in memory: destinations, the outbox, contacts, browsers, the send log.
function world(seed = {}) {
    const w = Object.assign({ dests: [], events: {}, deliveries: [], claims: new Set(), sessions: ['glowbar.myshopify.com'], profiles: [ASHA], subs: [], capped: [], log: [], campaigns: [], visitors: [], seq: 0 }, seed);
    const dest = (id, storeId) => w.dests.find((d) => d.id === Number(id) && (storeId === undefined || d.store_id === storeId));
    w.db = new FakeDb()
        .on(/^SELECT \* FROM webhook_destinations WHERE store_id = \$1 AND retner_account_id IS NOT NULL/, ([s]) => w.dests.filter((d) => d.store_id === s && d.retner_account_id).sort((a, b) => b.id - a.id).slice(0, 1))
        .on(/^INSERT INTO webhook_destinations \(store_id, name, url, secret, events, send_pii, preset, retner_account_id, retner_account_label\)/, ([s, url, secret, events, accId, accLabel]) => {
            const d = { id: ++w.seq, store_id: s, name: 'Retner', url, secret, events, send_pii: true, preset: 'retner', status: 'active', consecutive_failures: 0, last_success_at: null, last_failure_at: null, retner_account_id: accId, retner_account_label: accLabel };
            w.dests.push(d); return [d];
        })
        .on(/^SELECT \* FROM webhook_destinations WHERE id = \$1 AND store_id = \$2/, ([id, s]) => [dest(id, s)].filter(Boolean))
        .on(/^SELECT \* FROM webhook_destinations WHERE id = \$1$/, ([id]) => [dest(id)].filter(Boolean))
        .on(/^SELECT \* FROM webhook_destinations WHERE store_id = \$1 ORDER BY id/, ([s]) => w.dests.filter((d) => d.store_id === s))
        .on(/^SELECT id FROM webhook_destinations WHERE store_id = \$1 AND id = \$2/, ([s, id]) => [dest(id, s)].filter(Boolean))
        .on(/^SELECT id FROM webhook_destinations WHERE store_id = \$1 AND status = 'active' AND \$2 = ANY\(events\)/, ([s, type]) => w.dests.filter((d) => d.store_id === s && d.status === 'active' && d.events.includes(type)))
        .on(/^UPDATE webhook_deliveries SET status = 'cancelled' WHERE destination_id/, ([id]) => { w.deliveries.forEach((x) => { if (x.destination_id === Number(id) && x.status === 'pending') x.status = 'cancelled'; }); })
        .on(/^DELETE FROM webhook_destinations WHERE id = \$1 AND store_id = \$2/, ([id, s]) => { const d = dest(id, s); if (!d) return []; w.dests.splice(w.dests.indexOf(d), 1); return [{}]; })
        .on(/^INSERT INTO webhook_events/, ([id, , type, payload]) => { w.events[id] = { type, payload }; })
        .on(/^INSERT INTO webhook_deliveries/, ([eventId, destId, s]) => { w.deliveries.push({ id: w.deliveries.length + 1, event_id: eventId, destination_id: destId, store_id: s, attempts: 0, status: 'pending' }); })
        .on(/^UPDATE webhook_deliveries SET next_attempt_at = \$1::timestamptz \+ INTERVAL '10 minutes'/, ([, , s]) => {
            const due = w.deliveries.filter((x) => x.status === 'pending' && !x.claimed && (!s || x.store_id === s));
            due.forEach((x) => { x.claimed = true; });
            return due;
        })
        .on(/^SELECT payload FROM webhook_events WHERE id/, ([id]) => (w.events[id] ? [{ payload: w.events[id].payload }] : []))
        .on(/^UPDATE webhook_deliveries SET status = 'delivered'/, ([id]) => { w.deliveries.find((x) => x.id === id).status = 'delivered'; })
        .on(/^UPDATE webhook_destinations SET consecutive_failures = 0, last_success_at/, ([id]) => { dest(id).last_success_at = new Date(); })
        .on(/^UPDATE webhook_deliveries SET status = \$2/, ([id, status]) => { const x = w.deliveries.find((y) => y.id === id); x.status = status; x.claimed = false; })
        .on(/^UPDATE webhook_destinations SET consecutive_failures = consecutive_failures \+ 1/, ([id]) => { dest(id).consecutive_failures++; })
        .on(/^SELECT id FROM "Session" WHERE shop = \$1/, ([shop]) => { if (w.sessions === null) throw Object.assign(new Error('relation "Session" does not exist'), { code: '42P01' }); return w.sessions.includes(shop) ? [{ id: 'offline_' + shop }] : []; })
        .on(/^SELECT store_id, store_name, logo_url/, ([s]) => (w.noStore ? [] : [{ store_id: s, store_name: 'Glowbar' }]))
        .on(/^SELECT \* FROM push_profiles WHERE id = \$1/, ([id]) => w.profiles.filter((p) => p.id === Number(id)))
        .on(/^SELECT id, merged_into FROM push_profiles WHERE id = \$1/, ([id]) => w.profiles.filter((p) => p.id === Number(id)))
        .on(/^SELECT id FROM push_profiles WHERE store_id = \$1 AND phone = \$2 AND merged_into IS NULL/, ([s, phone]) => w.profiles.filter((p) => p.store_id === s && p.phone === phone))
        .on(/^SELECT endpoint, keys FROM subscriptions WHERE store_id = \$1 AND profile_id = \$2/, ([s, pid]) => w.subs.filter((x) => x.store_id === s && x.profile_id === pid && x.status !== 'expired'))
        .on(/^SELECT profile_id FROM subscriptions WHERE store_id = \$1 AND endpoint = \$2 LIMIT 1/, ([s, ep]) => w.subs.filter((x) => x.store_id === s && x.endpoint === ep))
        .on(/^SELECT store_id, profile_id FROM subscriptions WHERE id = \$1/, ([id]) => w.subs.filter((x) => x.id === Number(id)))
        .on(/^SELECT endpoint FROM push_automation_log WHERE endpoint = ANY/, () => w.capped.map((endpoint) => ({ endpoint })))
        .on(/^INSERT INTO push_automation_log/, ([s, automation, step, endpoint, refId]) => { const l = { id: 100 + w.log.length, store_id: s, automation, step, endpoint, ref_id: refId }; w.log.push(l); return [{ id: l.id }]; })
        .on(/^UPDATE push_automation_log SET status = \$2/, ([id, status]) => { w.log.find((l) => l.id === id).status = status; })
        .on(/^UPDATE subscriptions SET status = 'expired'/, () => [])
        .on(/^SELECT store_id, automation, ref_id, endpoint FROM push_automation_log WHERE id = \$1/, ([id]) => w.log.filter((l) => l.id === Number(id)))
        .on(/^SELECT store_id, title FROM campaigns WHERE id = \$1/, ([id]) => w.campaigns.filter((c) => c.id === Number(id)))
        .on(/^SELECT id, title FROM campaigns WHERE store_id = \$1 ORDER BY created_at DESC LIMIT 50/, ([s]) => w.campaigns.filter((c) => c.store_id === s))
        .on(/^SELECT last_seen_at, personas FROM push_visitors WHERE store_id = \$1 AND profile_id = \$2/, ([s, pid]) => w.visitors.filter((v) => v.store_id === s && v.profile_id === pid))
        .on(/^INSERT INTO webhook_intent_log/, ([s, kind, ref]) => { const k = s + '|' + kind + '|' + ref; if (w.claims.has(k)) return []; w.claims.add(k); return [{ ref }]; })
        .on(/^DELETE FROM webhook_intent_log WHERE store_id = \$1 AND kind = \$2 AND ref = \$3/, ([s, kind, ref]) => { w.claims.delete(s + '|' + kind + '|' + ref); });
    w.sent = () => Object.values(w.events).map((e) => JSON.parse(e.payload));
    w.link = (accountId = 'acc_1') => {
        const d = { id: ++w.seq, store_id: SHOP, name: 'Retner', url: START.webhook_url, secret: 'whsec_linked', events: link.EVENTS.slice(), send_pii: true, preset: 'retner', status: 'active', consecutive_failures: 0, last_success_at: null, last_failure_at: null, retner_account_id: accountId, retner_account_label: 'h•••@glowbar.com' };
        w.dests.push(d); return d;
    };
    return w;
}
// Retner's side of the wire: records every request, answers `status`.
function retner(status = 200) {
    const calls = [];
    const fetch = async (url, init) => { calls.push({ url, headers: init.headers, body: init.body }); return { status }; };
    return { calls, fetch };
}
const tokenOf = (openUrl) => new URL(openUrl).searchParams.get('retner_connect');
const rejects = (fn, status, message) => assert.rejects(fn, (e) => { assert.equal(e.status, status); if (message) assert.match(e.message, message); return true; });

// ------------------------------------------------------------ signatures
test('platform calls: only the shared secret, fresh and untampered, passes', () => {
    const body = JSON.stringify(START), now = Math.floor(Date.now() / 1000);
    assert.equal(link.platformSigned(body, webhooks.sign(SECRET, body, now).header), true);
    assert.equal(link.platformSigned(body + ' ', webhooks.sign(SECRET, body, now).header), false, 'tampered body');
    assert.equal(link.platformSigned(body, webhooks.sign('other-secret', body, now).header), false, 'wrong secret');
    assert.equal(link.platformSigned(body, webhooks.sign(SECRET, body, now - 600).header), false, 'older than 5 minutes');
    assert.equal(link.platformSigned(body, ''), false, 'no signature');
});

test('platform calls are refused while RETNER_PUSH_LINK_SECRET is missing', async () => {
    const body = '{}', w = world();
    const token = tokenOf((await link.connectStart(w.db, START)).open_url);
    delete process.env.RETNER_PUSH_LINK_SECRET;
    try {
        assert.equal(link.configured(), false);
        assert.equal(link.platformSigned(body, webhooks.sign('', body).header), false, 'an empty secret signs nothing');
        await rejects(() => link.preview(w.db, SHOP, token), 503);
        await rejects(() => link.confirm(w.db, SHOP, token, { fetch: retner(200).fetch }), 503);
        assert.equal(w.dests.length, 0);
    } finally { process.env.RETNER_PUSH_LINK_SECRET = SECRET; }
    assert.equal(link.configured(), true);
});

test('connection calls: the linked destination and its own secret, nothing else', async () => {
    const w = world();
    const d = w.link();
    const custom = { id: ++w.seq, store_id: SHOP, secret: 'whsec_custom', events: [], status: 'active', retner_account_id: null };
    w.dests.push(custom);
    const raw = '{}';
    const call = (over) => link.connection(w.db, Object.assign({ shop: 'glowbar.myshopify.com', destinationId: String(d.id), rawBody: raw, signature: webhooks.sign(d.secret, raw).header }, over));
    assert.equal((await call()).id, d.id);
    assert.equal(await call({ signature: webhooks.sign('whsec_wrong', raw).header }), null, 'wrong secret');
    assert.equal(await call({ rawBody: '{"phone":"1"}' }), null, 'body changed after signing');
    assert.equal(await call({ shop: 'otherstore.myshopify.com' }), null, 'another shop');
    assert.equal(await call({ destinationId: String(custom.id), signature: webhooks.sign(custom.secret, raw).header }), null, 'a merchant-made webhook is not a Retner connection');
    assert.equal(await call({ destinationId: '999' }), null, 'unknown destination');
    assert.deepEqual(link.status(d), { success: true, connected: true, status: 'active', events: link.EVENTS, last_success_at: null, last_failure_at: null });
});

// ------------------------------------------------------------ connect
test('connect start: not installed gives the App Store link, installed gives a link with a 10 minute token', async () => {
    const w = world({ sessions: [] });
    assert.deepEqual(await link.connectStart(w.db, START), { success: true, installed: false, install_url: 'https://apps.shopify.com/retner-smartpush-live' });

    w.sessions = ['glowbar.myshopify.com'];
    const r = await link.connectStart(w.db, START);
    assert.equal(r.installed, true);
    assert.match(r.open_url, /^https:\/\/admin\.shopify\.com\/store\/glowbar\/apps\/[0-9a-f]+\/app\/integrations\?retner_connect=/);
    const c = jwt.verify(tokenOf(r.open_url), SECRET, { algorithms: ['HS256'] });
    assert.deepEqual({ request_id: c.request_id, shop: c.shop, account: c.account, webhook_url: c.webhook_url, return_url: c.return_url }, START);
    assert.equal(c.exp - c.iat, 600);

    // No session table (the backend without the app's tables): the store row decides.
    w.sessions = null;
    assert.equal((await link.connectStart(w.db, START)).installed, true);
    w.noStore = true;
    assert.equal((await link.connectStart(w.db, START)).installed, false);
});

test('connect start: bad input is refused, and so is a store linked to another Retner account', async () => {
    const w = world();
    await rejects(() => link.connectStart(w.db, Object.assign({}, START, { shop: 'not a shop!' })), 400);
    await rejects(() => link.connectStart(w.db, Object.assign({}, START, { webhook_url: 'http://localhost:5000/hook' })), 400);
    await rejects(() => link.connectStart(w.db, Object.assign({}, START, { return_url: 'javascript:alert(1)' })), 400);
    w.link('acc_other');
    await rejects(() => link.connectStart(w.db, START), 409, /^linked_elsewhere$/);
    // The same account may start again (reconnect).
    w.dests[0].retner_account_id = 'acc_1';
    assert.equal((await link.connectStart(w.db, START)).installed, true);
});

test('preview: shows the account, and refuses a bad, expired or other-shop token', async () => {
    const w = world();
    const token = tokenOf((await link.connectStart(w.db, START)).open_url);
    assert.deepEqual(await link.preview(w.db, SHOP, token), { success: true, account_label: 'h•••@glowbar.com', shop: 'glowbar.myshopify.com', connected: false });
    await rejects(() => link.preview(w.db, 'otherstore', token), 403, /another store/);
    await rejects(() => link.preview(w.db, SHOP, token.slice(0, -3) + 'abc'), 400, /expired/);
    await rejects(() => link.preview(w.db, SHOP, jwt.sign(Object.assign({}, START), 'other-secret', { expiresIn: '10m' })), 400);
    await rejects(() => link.preview(w.db, SHOP, jwt.sign(Object.assign({}, START, { exp: Math.floor(Date.now() / 1000) - 5 }), SECRET)), 400, /expired/);
    w.link('acc_other');
    await rejects(() => link.preview(w.db, SHOP, token), 409, /another Retner account/);
});

test('confirm: saves the destination, tells Retner its id and secret, sends a signed first event', async () => {
    const w = world(), r = retner(200);
    const token = tokenOf((await link.connectStart(w.db, START)).open_url);
    assert.deepEqual(await link.confirm(w.db, SHOP, token, { fetch: r.fetch }), { success: true, return_url: START.return_url });

    assert.equal(w.dests.length, 1);
    const d = w.dests[0];
    assert.deepEqual({ name: d.name, preset: d.preset, send_pii: d.send_pii, url: d.url, events: d.events, account: d.retner_account_id, label: d.retner_account_label },
        { name: 'Retner', preset: 'retner', send_pii: true, url: START.webhook_url, events: ['lead.captured', 'persona.detected', 'browse.abandoned', 'cart.abandoned', 'push.clicked', 'consent.changed'], account: 'acc_1', label: 'h•••@glowbar.com' });
    assert.match(d.secret, /^whsec_[0-9a-f]{48}$/);

    const [complete, first] = r.calls;
    assert.equal(complete.url, 'https://app.retner.example/api/retner-push/connect/complete');
    assert.deepEqual(JSON.parse(complete.body), { request_id: 'req_1', shop: 'glowbar.myshopify.com', destination_id: d.id, secret: d.secret });
    assert.equal(webhooks.verify(SECRET, complete.body, complete.headers['X-Retner-Signature']), true, 'signed with the shared secret');
    assert.equal(first.url, START.webhook_url);
    assert.equal(first.headers['X-Retner-Event'], 'webhook.test');
    assert.equal(webhooks.verify(d.secret, first.body, first.headers['X-Retner-Signature']), true, 'signed with the connection key');
    assert.equal(JSON.parse(first.body).store.domain, 'glowbar.myshopify.com');
    assert.ok(d.last_success_at, 'the first event was delivered');

    // What the dashboard and the push app show; the merchant's own webhook list leaves it out.
    const s = await link.state(w.db, SHOP);
    assert.deepEqual({ connected: s.connected, account_label: s.account_label, status: s.status, get_retner_url: s.get_retner_url }, { connected: true, account_label: 'h•••@glowbar.com', status: 'active', get_retner_url: null });
    assert.deepEqual(await webhooks.list(w.db, SHOP), []);
});

test('confirm: when Retner refuses, the new destination is removed again', async () => {
    for (const [status, expected] of [[410, 410], [409, 409], [500, 502], [0, 502]]) {
        const w = world(), r = retner(status);
        const token = tokenOf((await link.connectStart(w.db, START)).open_url);
        await rejects(() => link.confirm(w.db, SHOP, token, { fetch: r.fetch }), expected);
        assert.equal(w.dests.length, 0, 'HTTP ' + status);
        assert.equal(r.calls.length, 1, 'no event is sent to a connection Retner did not accept');
    }
});

test('confirm: the same account connecting again replaces its destination, another account is refused', async () => {
    const w = world(), r = retner(200);
    const old = w.link('acc_1');
    const token = tokenOf((await link.connectStart(w.db, START)).open_url);
    assert.equal((await link.preview(w.db, SHOP, token)).connected, true);
    await link.confirm(w.db, SHOP, token, { fetch: r.fetch });
    assert.equal(w.dests.length, 1);
    assert.notEqual(w.dests[0].id, old.id);
    assert.notEqual(w.dests[0].secret, old.secret);

    // A failed reconnect keeps the connection that was working.
    const again = tokenOf((await link.connectStart(w.db, START)).open_url);
    const kept = w.dests[0].id;
    await rejects(() => link.confirm(w.db, SHOP, again, { fetch: retner(410).fetch }), 410);
    assert.deepEqual(w.dests.map((d) => d.id), [kept]);

    w.dests[0].retner_account_id = 'acc_other';
    await rejects(() => link.confirm(w.db, SHOP, again, { fetch: r.fetch }), 409, /another Retner account/);
    await rejects(() => link.confirm(w.db, 'otherstore', again, { fetch: r.fetch }), 403);
});

test('disconnect: Retner is told with a signed integration.disconnected, then the destination goes', async () => {
    const w = world(), r = retner(200);
    const d = w.link();
    assert.equal(await link.disconnect(w.db, SHOP, { fetch: r.fetch }), true);
    assert.equal(w.dests.length, 0);
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0].url, START.webhook_url);
    assert.equal(r.calls[0].headers['X-Retner-Event'], 'integration.disconnected');
    assert.equal(webhooks.verify(d.secret, r.calls[0].body, r.calls[0].headers['X-Retner-Signature']), true);
    assert.deepEqual(JSON.parse(r.calls[0].body).data, { reason: 'merchant' });
    assert.equal(await link.disconnect(w.db, SHOP, { fetch: r.fetch }), false, 'nothing left to end');

    // Retner unreachable: the link still ends. Asked by Retner itself: no call back.
    w.link();
    assert.equal(await link.disconnect(w.db, SHOP, { fetch: async () => { throw new Error('down'); } }), true);
    w.link();
    const quiet = retner(200);
    assert.equal(await link.disconnect(w.db, SHOP, { notify: false, fetch: quiet.fetch }), true);
    assert.equal(quiet.calls.length, 0);
    assert.equal(w.dests.length, 0);

    // Uninstall: the link ends at once, Retner is told without holding the caller up.
    w.link();
    let answer = null;
    const slow = [], slowFetch = (url, init) => { slow.push(init.headers['X-Retner-Event']); return new Promise((resolve) => { answer = () => resolve({ status: 200 }); }); };
    assert.equal(await link.disconnect(w.db, SHOP, { reason: 'uninstalled', wait: false, fetch: slowFetch }), true);
    assert.equal(w.dests.length, 0);
    assert.deepEqual(slow, ['integration.disconnected']);
    answer();
});

// ------------------------------------------------------------ send-push
const SUB = { id: 31, store_id: SHOP, profile_id: 7, endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'k', auth: 'a' }, status: 'active' };
function pusher(fail) {
    const sent = [];
    return { sent, webPush: { sendNotification: async (sub, body) => { if (fail) throw Object.assign(new Error('push service down'), { statusCode: 500 }); sent.push({ sub, payload: JSON.parse(body) }); } } };
}
const PUSH = { phone: '919876543210', title: 'Still thinking?', body: 'Your serum is waiting.', url: 'https://glowbar.com/products/serum', ref: { flow_id: 'f1', session_id: 's1', node_id: 'n1' } };

test('send-push: a contact with a browser gets the push, logged as a journey send with the ref', async () => {
    const w = world({ subs: [SUB] }), p = pusher(), d = w.link();
    assert.deepEqual(await link.sendPush({ db: w.db, webPush: p.webPush }, d, PUSH), { success: true, reachable: true, sent: 1 });
    assert.equal(p.sent.length, 1);
    assert.equal(p.sent[0].sub.endpoint, SUB.endpoint);
    assert.equal(p.sent[0].payload.title, 'Still thinking?');
    assert.deepEqual({ automation: w.log[0].automation, endpoint: w.log[0].endpoint, ref: JSON.parse(w.log[0].ref_id), status: w.log[0].status },
        { automation: 'retner_journey', endpoint: SUB.endpoint, ref: PUSH.ref, status: 'sent' });
    // The link in the push is the signed click link of that log row.
    const click = new URL(p.sent[0].payload.url);
    assert.equal(click.origin + click.pathname, 'https://push.example.com/n/c');
    assert.equal(automations.verifyAutomationClick(w.log[0].id, PUSH.url, click.searchParams.get('s')), true);
});

test('send-push: the phone is matched with or without "+", spaces or a leading 0', async () => {
    for (const phone of ['919876543210', '+919876543210', '+91 98765 43210', '09876543210', '9876543210']) {
        const w = world({ subs: [SUB] }), p = pusher();
        assert.equal((await link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), Object.assign({}, PUSH, { phone }))).sent, 1, phone);
    }
});

test('send-push: not reachable says why (no_contact, no_subscription, daily_cap, send_failed)', async () => {
    const miss = (reason) => ({ success: true, reachable: false, sent: 0, reason });
    let w = world({ subs: [SUB] }), p = pusher();
    assert.deepEqual(await link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), Object.assign({}, PUSH, { phone: '919811111111' })), miss('no_contact'));
    assert.deepEqual(await link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), Object.assign({}, PUSH, { phone: '' })), miss('no_contact'));

    w = world({ subs: [Object.assign({}, SUB, { status: 'expired' })] });
    assert.deepEqual(await link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), PUSH), miss('no_subscription'));

    w = world({ subs: [SUB], capped: [SUB.endpoint] });
    assert.deepEqual(await link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), PUSH), miss('daily_cap'));
    assert.equal(w.log.length, 0, 'a capped browser is not even logged');

    w = world({ subs: [SUB] });
    assert.deepEqual(await link.sendPush({ db: w.db, webPush: pusher(true).webPush }, w.link(), PUSH), miss('send_failed'));
    assert.equal(w.log[0].status, 'failed');
    assert.equal(p.sent.length, 0);

    await rejects(() => link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), Object.assign({}, PUSH, { url: 'javascript:alert(1)' })), 400);
    await rejects(() => link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), Object.assign({}, PUSH, { title: ' ' })), 400);
});

test('send-push: two browsers, one over the daily cap: the other still gets it', async () => {
    const second = Object.assign({}, SUB, { id: 32, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/xyz' });
    const w = world({ subs: [SUB, second], capped: [SUB.endpoint] }), p = pusher();
    assert.deepEqual(await link.sendPush({ db: w.db, webPush: p.webPush }, w.link(), PUSH), { success: true, reachable: true, sent: 1 });
    assert.equal(p.sent[0].sub.endpoint, second.endpoint);
});

// ------------------------------------------------------------ persona and campaigns
test('persona: the latest read of the contact, keys only at medium or high confidence', async () => {
    const analysis = { stage: 'cart', ordered: false, primary: 'price_sensitive', concern: 'price_sensitive', style: 'researcher', metrics: { events: 12 }, focus: { product_id: '9', title: 'Serum', url: 'https://glowbar.com/products/serum', price: 899 },
        personas: [{ key: 'price_sensitive', confidence: 'high' }, { key: 'researcher', confidence: 'medium' }, { key: 'gift_shopper', confidence: 'low' }] };
    const now = new Date('2026-12-28T12:00:00Z');
    const w = world({ visitors: [{ store_id: SHOP, profile_id: 7, last_seen_at: new Date('2026-12-28T10:00:00Z'), personas: JSON.stringify(analysis) }] });
    assert.deepEqual(await link.persona(w.db, SHOP, '919876543210', { now }), { success: true, found: true,
        persona: { primary: 'price_sensitive', concern: 'price_sensitive', style: 'researcher', stage: 'cart', left: true, ordered: false, keys: ['price_sensitive', 'researcher'], focus: analysis.focus } });
    // Still on the store: not "left" yet.
    w.visitors[0].last_seen_at = new Date('2026-12-28T11:50:00Z');
    assert.equal((await link.persona(w.db, SHOP, '919876543210', { now })).persona.left, false);
    assert.deepEqual(await link.persona(w.db, SHOP, '919811111111', { now }), { success: true, found: false }, 'no such contact');
    w.visitors = [];
    assert.deepEqual(await link.persona(w.db, SHOP, '919876543210', { now }), { success: true, found: false }, 'a contact nobody has read yet');
});

test('campaigns: id and name for the journey builder', async () => {
    const w = world({ campaigns: [{ id: 5, store_id: SHOP, title: 'Diwali sale' }, { id: 4, store_id: 'otherstore', title: 'Not ours' }] });
    assert.deepEqual(await link.campaigns(w.db, SHOP), { success: true, campaigns: [{ id: 5, name: 'Diwali sale' }] });
});

// ------------------------------------------------------------ persona.detected
const ANALYSIS = { stage: 'cart', left: true, ordered: false, primary: 'price_sensitive', concern: 'price_sensitive', style: null, focus: { product_id: '9', title: 'Serum', url: 'https://glowbar.com/products/serum', price: 899 }, metrics: { events: 9 },
    personas: [{ key: 'price_sensitive', label: 'Price sensitive', group: 'concern', confidence: 'high', reasons: ['x'] }, { key: 'researcher', label: 'Researcher', group: 'style', confidence: 'medium' }, { key: 'gift_shopper', label: 'Gift shopper', group: 'style', confidence: 'low' }] };

test('persona.detected: sent once per contact and leading persona, medium and high only', async () => {
    const w = world();
    w.link();
    assert.equal(await intent.personaDetected(w.db, SHOP, ASHA, ANALYSIS), true);
    const [e] = w.sent();
    assert.equal(e.type, 'persona.detected');
    assert.equal(e.data.customer.phone, '+919876543210');
    assert.deepEqual(e.data.persona, { key: 'price_sensitive', label: 'Price sensitive', group: 'concern', confidence: 'high', stage: 'cart', stage_label: e.data.persona.stage_label, left: true, ordered: false, summary: e.data.persona.summary });
    assert.equal(typeof e.data.persona.stage_label, 'string');
    assert.equal(typeof e.data.persona.summary, 'string');
    assert.deepEqual(e.data.personas, [{ key: 'price_sensitive', label: 'Price sensitive', group: 'concern', confidence: 'high' }, { key: 'researcher', label: 'Researcher', group: 'style', confidence: 'medium' }]);
    assert.deepEqual(e.data.focus, ANALYSIS.focus);

    // The next visit with the same leading persona: nothing. Another leading persona: sent.
    assert.equal(await intent.personaDetected(w.db, SHOP, ASHA, ANALYSIS), false);
    assert.equal(w.sent().length, 1);
    const other = Object.assign({}, ANALYSIS, { primary: 'researcher', concern: null, style: 'researcher', personas: [ANALYSIS.personas[1]] });
    assert.equal(await intent.personaDetected(w.db, SHOP, ASHA, other), true);
    assert.equal(w.sent().length, 2);
    // After the claim is gone (retention deletes it after 7 days) the persona is news again.
    w.claims.clear();
    assert.equal(await intent.personaDetected(w.db, SHOP, ASHA, ANALYSIS), true);
});

test('persona.detected: not for unreachable contacts, low-confidence reads or stores without a listener', async () => {
    const w = world();
    w.link();
    const silent = Object.assign({}, ASHA, { whatsapp_consent: false });
    assert.equal(await intent.personaDetected(w.db, SHOP, silent, ANALYSIS), false, 'no consent');
    assert.equal(await intent.personaDetected(w.db, SHOP, Object.assign({}, ASHA, { phone: null }), ANALYSIS), false, 'no phone');
    const weak = Object.assign({}, ANALYSIS, { personas: [ANALYSIS.personas[2]], primary: 'gift_shopper' });
    assert.equal(await intent.personaDetected(w.db, SHOP, ASHA, weak), false, 'low confidence only');
    // A low-confidence leader: the strongest medium/high read leads the event.
    const lowLead = Object.assign({}, ANALYSIS, { primary: 'gift_shopper' });
    assert.equal(await intent.personaDetected(w.db, SHOP, ASHA, lowLead), true);
    assert.equal(w.sent()[0].data.persona.key, 'price_sensitive');

    // Nobody listening: nothing is sent and no claim is used up, so connecting later is not held back.
    const lonely = world();
    assert.equal(await intent.personaDetected(lonely.db, SHOP, ASHA, ANALYSIS), false);
    assert.equal(lonely.claims.size, 0);
});

test('persona refresh: the event waits for the end of the visit', async () => {
    const calls = [], real = intent.personaDetected;
    intent.personaDetected = async (db, storeId, profile) => { calls.push([storeId, profile.id]); return true; };
    try {
        const now = new Date('2026-12-28T12:00:00Z');
        const run = (events) => {
            const db = new FakeDb()
                .on(/^SELECT type, props, page_url, ts, sid FROM push_events/, () => events)
                .on(/^SELECT id, merged_into FROM push_profiles WHERE id = \$1/, () => [ASHA])
                .on(/^SELECT \* FROM push_profiles WHERE id = \$1/, () => [ASHA])
                .on(/^UPDATE push_visitors SET persona = \$3/, () => [])
                .on(/^UPDATE push_profiles SET tags/, () => []);
            return personaStore.refresh(db, { store_id: SHOP, vid: 'v1', profile_id: 7, sessions: 1, first_source: {} }, { now });
        };
        const view = (minutesAgo) => ({ type: 'product_viewed', props: { product_id: '9', title: 'Serum' }, page_url: 'https://glowbar.com/products/serum', ts: new Date(now.getTime() - minutesAgo * 60000), sid: 's1' });
        assert.equal((await run([view(5)])).final, false);
        assert.equal(calls.length, 0, 'still browsing');
        assert.equal((await run([view(45)])).final, true);
        assert.deepEqual(calls, [[SHOP, 7]], 'quiet for 30 minutes');
        // An order makes the estimate final at once, but the visit is not over yet.
        const order = { type: 'order_placed', props: { order_id: '1' }, page_url: null, ts: new Date(now.getTime() - 60000), sid: 's1' };
        assert.equal((await run([view(10), order])).final, true);
        assert.equal(calls.length, 1);
    } finally { intent.personaDetected = real; }
});

// ------------------------------------------------------------ push.clicked
test('push.clicked: a campaign click is tied to the contact through the browser in the link', async () => {
    const w = world({ subs: [SUB], campaigns: [{ id: 5, store_id: SHOP, title: 'Diwali sale' }] });
    w.link();
    const target = 'https://glowbar.com/collections/sale?utm_source=push-retner';
    // The link a subscriber gets carries the browser and a signature of its own.
    const sent = new URL(automations.campaignClickUrl(5, target, SUB.id));
    assert.equal(sent.searchParams.get('b'), '31');
    assert.equal(automations.verifyCampaignClick('5', target, sent.searchParams.get('s')), true, 'the old check still passes');
    assert.equal(automations.verifyCampaignSub('5', 31, sent.searchParams.get('bs')), true);
    assert.equal(automations.verifyCampaignSub('5', 32, sent.searchParams.get('bs')), false, 'another browser');
    assert.equal(automations.verifyCampaignSub('6', 31, sent.searchParams.get('bs')), false, 'another campaign');
    assert.equal(new URL(automations.campaignClickUrl(5, target)).searchParams.get('b'), null, 'links without a browser still work');

    assert.equal(await intent.campaignClicked(w.db, 5, SUB.id, target), true);
    const [e] = w.sent();
    assert.equal(e.type, 'push.clicked');
    assert.equal(e.data.customer.profile_id, 7);
    assert.equal(e.data.customer.phone, '+919876543210');
    assert.deepEqual(e.data.push, { source: 'campaign', campaign_id: 5, campaign_name: 'Diwali sale', title: 'Diwali sale', url: target });
    // Only the first click of the contact on that campaign, also from a second browser.
    w.subs.push(Object.assign({}, SUB, { id: 32, endpoint: 'https://example.push/2' }));
    assert.equal(await intent.campaignClicked(w.db, 5, SUB.id, target), false);
    assert.equal(await intent.campaignClicked(w.db, 5, 32, target), false);
    assert.equal(w.sent().length, 1);
    // A browser of another store, or one that is nobody's contact, is not an event.
    w.subs.push({ id: 40, store_id: 'otherstore', profile_id: 7, endpoint: 'https://example.push/3' }, { id: 41, store_id: SHOP, profile_id: null, endpoint: 'https://example.push/4' });
    assert.equal(await intent.campaignClicked(w.db, 5, 40, target), false);
    assert.equal(await intent.campaignClicked(w.db, 5, 41, target), false);
});

test('push.clicked: an automation click names the automation', async () => {
    const w = world({ subs: [SUB], log: [{ id: 100, store_id: SHOP, automation: 'abandoned_cart', endpoint: SUB.endpoint, ref_id: '55' }, { id: 101, store_id: SHOP, automation: 'test', endpoint: SUB.endpoint, ref_id: null }] });
    w.link();
    assert.equal(await intent.automationClicked(w.db, 100, 'https://glowbar.com/cart'), true);
    assert.deepEqual(w.sent()[0].data.push, { source: 'automation', automation: 'abandoned_cart', url: 'https://glowbar.com/cart' });
    assert.equal(await intent.automationClicked(w.db, 100, 'https://glowbar.com/cart'), false, 'second click');
    assert.equal(await intent.automationClicked(w.db, 101, 'https://glowbar.com/'), false, 'a test push');
    assert.equal(await intent.automationClicked(w.db, 999, 'https://glowbar.com/'), false, 'unknown log row');
    assert.equal(w.sent().length, 1);
});

test('push.clicked: a journey send comes back with source "journey" and the ref unchanged', async () => {
    const w = world({ subs: [SUB] }), p = pusher(), d = w.link();
    await link.sendPush({ db: w.db, webPush: p.webPush }, d, PUSH);
    const click = new URL(p.sent[0].payload.url);
    assert.equal(await intent.automationClicked(w.db, Number(click.searchParams.get('l')), click.searchParams.get('u')), true);
    const [e] = w.sent();
    assert.equal(e.type, 'push.clicked');
    assert.deepEqual(e.data.push, { source: 'journey', url: PUSH.url, ref: { flow_id: 'f1', session_id: 's1', node_id: 'n1' } });
    assert.equal(e.data.customer.phone, '+919876543210');
});

test('push.clicked: only for contacts who can be messaged, and only when someone listens', async () => {
    const quiet = Object.assign({}, ASHA, { whatsapp_consent: false });
    let w = world({ subs: [SUB], profiles: [quiet], log: [{ id: 100, store_id: SHOP, automation: 'welcome', endpoint: SUB.endpoint, ref_id: null }] });
    w.link();
    assert.equal(await intent.automationClicked(w.db, 100, 'https://glowbar.com/'), false);
    assert.equal(w.claims.size, 0);

    w = world({ subs: [SUB], log: [{ id: 100, store_id: SHOP, automation: 'welcome', endpoint: SUB.endpoint, ref_id: null }] });
    assert.equal(await intent.automationClicked(w.db, 100, 'https://glowbar.com/'), false, 'no destination asked for push.clicked');
    assert.equal(w.claims.size, 0);
});

// ------------------------------------------------------------ consent.changed
test('consent.changed: withdraw gives the contact that withdrew, and send_pii off drops it', async () => {
    const row = { phone: '+919876543210', email: 'asha@example.com' };
    const db = () => new FakeDb()
        .on(/^SELECT id, merged_into FROM push_profiles WHERE id = \$1/, () => [{ id: 7, merged_into: null }])
        .on(/^SELECT id FROM push_profiles WHERE store_id = \$1 AND phone = \$2/, () => [{ id: 7 }])
        .on(/^SELECT phone, email FROM push_profiles WHERE id = \$1 AND store_id = \$2/, () => [row])
        .on(/^(INSERT|UPDATE) /, () => []);
    const whatsapp = await profiles.withdraw(db(), SHOP, { phone: '919876543210', channels: ['whatsapp'], source: 'whatsapp_stop' });
    assert.deepEqual({ found: whatsapp.found, profile_id: whatsapp.profile_id, contact: whatsapp.contact }, { found: true, profile_id: 7, contact: { phone: '+919876543210' } });
    assert.deepEqual((await profiles.withdraw(db(), SHOP, { phone: '919876543210', channels: ['email'] })).contact, { email: 'asha@example.com' }, 'only what withdrew');
    assert.deepEqual((await profiles.withdraw(db(), SHOP, { phone: '919876543210' })).contact, { phone: '+919876543210', email: 'asha@example.com' });

    // The event as the server emits it, to a destination with and without send_pii.
    const w = world();
    w.link();
    await webhooks.emit(w.db, SHOP, 'consent.changed', { customer: { profile_id: 7 }, status: 'withdrawn', channels: whatsapp.withdrawn, source: 'whatsapp_stop', contact: whatsapp.contact });
    const r = retner(200);
    await webhooks.deliverDue(w.db, { fetch: r.fetch });
    assert.deepEqual(JSON.parse(r.calls[0].body).data, { customer: { profile_id: 7 }, status: 'withdrawn', channels: ['whatsapp'], source: 'whatsapp_stop', contact: { phone: '+919876543210' } });

    const stripped = webhooks.stripPii(JSON.parse(r.calls[0].body));
    assert.equal(stripped.data.contact, undefined);
    assert.deepEqual(stripped.data, { customer: { profile_id: 7 }, status: 'withdrawn', channels: ['whatsapp'], source: 'whatsapp_stop' });
});

// ------------------------------------------------------------ delivery right after emit
test('emit delivers right away once the server turns autoDeliver on, and not before', async () => {
    const w = world();
    const d = w.link();
    d.url = 'https://93.184.216.34/hook';   // an IP literal: the address check needs no DNS
    const calls = [], realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => { calls.push({ url, event: init.headers['X-Retner-Event'] }); return { status: 200 }; };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
        await webhooks.emit(w.db, SHOP, 'lead.captured', { customer: { profile_id: 7 } });
        await wait(350);
        assert.equal(calls.length, 0, 'off by default: the cron delivers');

        webhooks.autoDeliver = true;
        await webhooks.emit(w.db, SHOP, 'lead.captured', { customer: { profile_id: 7 } });
        await webhooks.emit(w.db, SHOP, 'consent.changed', { customer: { profile_id: 7 }, status: 'withdrawn', channels: ['whatsapp'] });
        assert.equal(calls.length, 0, 'the caller does not wait for the delivery');
        await wait(450);
        assert.deepEqual(calls.map((c) => c.event).sort(), ['consent.changed', 'lead.captured', 'lead.captured'], 'one run takes everything that is due, earlier events too');
        assert.ok(w.deliveries.every((x) => x.status === 'delivered'));

        // An event written while a run is on the wire gets a run of its own right after it.
        calls.length = 0;
        let late = null;
        globalThis.fetch = async (url, init) => {
            calls.push({ url, event: init.headers['X-Retner-Event'] });
            if (!late) late = webhooks.emit(w.db, SHOP, 'push.clicked', { customer: { profile_id: 7 }, push: { source: 'campaign', url: 'https://glowbar.com/' } });
            await late;
            return { status: 200 };
        };
        await webhooks.emit(w.db, SHOP, 'lead.captured', { customer: { profile_id: 7 } });
        await wait(700);
        assert.deepEqual(calls.map((c) => c.event), ['lead.captured', 'push.clicked']);
    } finally { webhooks.autoDeliver = false; globalThis.fetch = realFetch; }
});
