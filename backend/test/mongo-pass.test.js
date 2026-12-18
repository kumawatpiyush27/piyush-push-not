'use strict';
// Retner Pass on the MongoDB backend (local test database): codes, sessions, the
// account profile, provider storage, privacy deletion. Store ids start with
// "__mtest_pass" and are removed afterwards; nothing is sent anywhere (the
// "log" provider keeps messages in memory).
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';
process.env.PASS_DEV_PROVIDER = '1';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-only-session-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const mongo = require('../mongo');
const pass = require('../pass');
const providers = require('../pass-providers');
const profiles = require('../profiles');
const visitors = require('../visitors');

const PREFIX = '__mtest_pass';
const S = (name) => `${PREFIX}_${name}`;
const pool = mongo.createPool();
let mdb, savedProviders;
let serial = 0;
const phoneNo = () => '+9198' + String(10000000 + Math.floor(Math.random() * 89999999)).slice(0, 8);
const lastCode = (to) => { const m = providers._outbox.filter((x) => x.to === to).pop(); return m ? m.code : null; };
const rejects = async (fn, status, re) => {
    let err = null;
    try { await fn(); } catch (e) { err = e; }
    assert.ok(err, 'expected an error');
    assert.equal(err.status, status, err.message);
    assert.equal(err.public, true);
    if (re) assert.match(err.message, re);
    return err;
};
const cool = (store, target, purpose = 'login') => mdb.collection('pass_otps').updateOne({ _id: [store, target, purpose].join('|') }, { $set: { last_sent_at: new Date(Date.now() - 60000) } });
const on = (store, extra) => pass.saveSettings(pool, store, Object.assign({ enabled: true, brand_name: 'Test Store' }, extra || {}));
async function login(store, phone, extra) {
    await pass.requestOtp(pool, store, { phone, ip: '203.0.113.' + (++serial % 250) });
    return pass.verifyLogin(pool, store, Object.assign({ phone, code: lastCode(profiles.normPhone(phone, 'IN')) }, extra || {}));
}

async function cleanup() {
    const d = await mongo.getDb();
    const re = { $regex: '^' + PREFIX };
    for (const c of ['pass_otps', 'pass_sessions', 'pass_events', 'pass_daily', 'push_profiles', 'push_profile_events', 'consent_events', 'push_visitors', 'push_events', 'push_identity_log', 'push_merge_log', 'webhook_events']) {
        await d.collection(c).deleteMany({ store_id: re });
    }
    await d.collection('push_system_state').deleteMany({ _id: { $regex: '^pass:(shopify:)?' + PREFIX } });
    await d.collection('rate_counters').deleteMany({ key: { $regex: '^pass:(ip|to|store|ev|qip|qto|qstore):' + PREFIX } });
}

test.before(async () => {
    mdb = await mongo.getDb();
    await cleanup();
    savedProviders = await mdb.collection('push_system_state').findOne({ _id: providers.KEY });
    await mdb.collection('push_system_state').deleteOne({ _id: providers.KEY });
    await providers.saveChannel(pool, 'sms', { provider: 'log' });
    await providers.saveChannel(pool, 'whatsapp', { provider: 'log' });
    await providers.saveChannel(pool, 'email', { provider: 'log' });
    await providers.saveLimits(pool, { otp_on: true });   // login codes are off by default; these tests are about codes
});
test.after(async () => {
    await cleanup();
    await mdb.collection('push_system_state').deleteOne({ _id: providers.KEY });
    if (savedProviders) await mdb.collection('push_system_state').insertOne(savedProviders);
    await pool.end();
});

test('providers: secrets are stored sealed, an empty secret keeps the old one', async () => {
    await providers.saveChannel(pool, 'sms', { provider: 'twilio', values: { account_sid: 'AC123', auth_token: 'tw-secret-1', from: '+15005550006' } });
    const raw = JSON.stringify(await mdb.collection('push_system_state').findOne({ _id: providers.KEY }));
    assert.equal(raw.includes('tw-secret-1'), false, 'the token must not be readable in the database');
    await providers.saveChannel(pool, 'sms', { provider: 'twilio', values: { account_sid: 'AC999', auth_token: '', from: '+15005550006' } });
    const r = providers.resolved(await providers.load(pool), 'sms');
    assert.equal(r.values.account_sid, 'AC999');
    assert.equal(r.values.auth_token, 'tw-secret-1');
    await assert.rejects(() => providers.saveChannel(pool, 'sms', { provider: 'custom', values: { url: 'http://insecure.example.com/send' } }), /https/);
    await assert.rejects(() => providers.saveChannel(pool, 'fax', { provider: 'x' }), /Unknown channel/);
    await providers.saveChannel(pool, 'sms', { provider: 'log' });
});

test('settings are saved per store', async () => {
    const s = S('settings');
    assert.equal((await pass.getSettings(pool, s)).enabled, false);
    await pass.saveSettings(pool, s, { enabled: true, accent: '#ff5a36', title: 'Welcome back' });
    const got = await pass.getSettings(pool, s);
    assert.equal(got.enabled, true);
    assert.equal(got.accent, '#ff5a36');
    assert.equal(got.title, 'Welcome back');
    assert.equal((await pass.getSettings(pool, S('other'))).enabled, false);
});

test('a code is not sent when login is off or the number is not valid', async () => {
    const s = S('off');
    await rejects(() => pass.requestOtp(pool, s, { phone: '+919812345678' }), 403);
    await on(s);
    await rejects(() => pass.requestOtp(pool, s, { phone: '12' }), 400, /valid mobile/);
});

test('send, then log in: the code is stored hashed, works once, and the shopper gets a session', async () => {
    const s = S('login'); const phone = phoneNo();
    await on(s);
    const sent = await pass.requestOtp(pool, s, { phone, ip: '203.0.113.9' });
    assert.equal(sent.ok, true);
    assert.equal(sent.via, 'whatsapp');
    assert.deepEqual(sent.other_channels, ['sms']);
    assert.equal(sent.to.includes(phone.slice(4, 9)), false, 'the number is masked in the answer');
    const code = lastCode(phone);
    assert.match(code, /^\d{6}$/);
    const row = await mdb.collection('pass_otps').findOne({ store_id: s, target: phone });
    assert.equal(JSON.stringify(row).includes(code), false, 'the code itself is never stored');

    const r = await pass.verifyLogin(pool, s, { phone, code, userAgent: 'test' });
    assert.equal(r.ok, true);
    assert.match(r.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(r.profile.phone, phone);
    assert.equal(r.after_login, 'account');
    const ses = await mdb.collection('pass_sessions').findOne({ store_id: s });
    assert.notEqual(ses._id, r.token, 'only a hash of the token is stored');
    assert.equal((await pass.sessionOf(pool, s, r.token)).phone, phone);
    assert.equal(await pass.sessionOf(pool, S('other'), r.token), null, 'a token works only on its own store');
    assert.equal(await pass.sessionOf(pool, s, 'x'.repeat(43)), null);

    await rejects(() => pass.verifyLogin(pool, s, { phone, code }), 400, /expired/);
});

test('a local number is read with the store country, and the same person gets the same contact', async () => {
    const s = S('local'); await on(s);
    const a = await login(s, '9876501234');
    assert.equal(a.profile.phone, '+919876501234');
    await cool(s, '+919876501234');
    const b = await login(s, '+91 98765 01234');
    assert.equal(await mdb.collection('push_profiles').countDocuments({ store_id: s }), 1);
    assert.equal(b.profile.phone, '+919876501234');
});

test('asking again too soon waits; the chosen channel is tried first', async () => {
    const s = S('resend'); const phone = phoneNo(); await on(s);
    await pass.requestOtp(pool, s, { phone });
    const e = await rejects(() => pass.requestOtp(pool, s, { phone }), 429, /wait/);
    assert.ok(e.retry_in > 0 && e.retry_in <= 30);
    await cool(s, phone);
    const first = lastCode(phone);
    const again = await pass.requestOtp(pool, s, { phone, channel: 'sms' });
    assert.equal(again.via, 'sms');
    assert.deepEqual(again.other_channels, ['whatsapp']);
    // The earlier code no longer works once a new one is sent.
    if (first !== lastCode(phone)) await rejects(() => pass.verifyLogin(pool, s, { phone, code: first }), 400);
    await pass.verifyLogin(pool, s, { phone, code: lastCode(phone) });
});

test('wrong codes: five tries, then the code is dead even if the right one comes', async () => {
    const s = S('wrong'); const phone = phoneNo(); await on(s);
    await pass.requestOtp(pool, s, { phone });
    const code = lastCode(phone);
    const wrong = code === '000000' ? '111111' : '000000';
    const e1 = await rejects(() => pass.verifyLogin(pool, s, { phone, code: wrong }), 400, /not right/);
    assert.equal(e1.tries_left, 4);
    await rejects(() => pass.verifyLogin(pool, s, { phone, code: '12' }), 400, /6-digit/);
    for (let i = 0; i < 4; i++) await rejects(() => pass.verifyLogin(pool, s, { phone, code: wrong }), 400);
    await rejects(() => pass.verifyLogin(pool, s, { phone, code }), 429, /Too many wrong/);
    await rejects(() => pass.verifyLogin(pool, s, { phone, code }), 400, /expired/);
    assert.equal(await mdb.collection('pass_sessions').countDocuments({ store_id: s }), 0);
});

test('a code stops working after five minutes', async () => {
    const s = S('expiry'); const phone = phoneNo(); await on(s);
    await pass.requestOtp(pool, s, { phone });
    await mdb.collection('pass_otps').updateOne({ store_id: s, target: phone }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    const e = await rejects(() => pass.verifyLogin(pool, s, { phone, code: lastCode(phone) }), 400, /expired/);
    assert.equal(e.code, 'expired');
});

test('one number gets at most five codes an hour', async () => {
    const s = S('flood'); const phone = phoneNo(); await on(s);
    for (let i = 0; i < 5; i++) { await pass.requestOtp(pool, s, { phone }); await cool(s, phone); }
    await rejects(() => pass.requestOtp(pool, s, { phone }), 429, /Too many codes/);
});

test('the store stops sending at the platform daily limit', async () => {
    const s = S('daily'); await on(s);
    await providers.saveLimits(pool, { daily_per_store: 10 });
    try {
        for (let i = 0; i < 10; i++) await pass.requestOtp(pool, s, { phone: phoneNo() });
        await rejects(() => pass.requestOtp(pool, s, { phone: phoneNo() }), 429, /busy/);
    } finally { await providers.saveLimits(pool, { daily_per_store: providers.DAILY_DEFAULT }); }
});

test('no provider: the shopper is told, nothing is stored', async () => {
    const s = S('noprov'); const phone = phoneNo(); await on(s);
    const keep = await providers.load(pool);
    await providers.saveChannel(pool, 'sms', { provider: '' });
    await providers.saveChannel(pool, 'whatsapp', { provider: '' });
    try {
        await rejects(() => pass.requestOtp(pool, s, { phone }), 503, /cannot be sent/);
        assert.equal(await mdb.collection('pass_otps').countDocuments({ store_id: s }), 0);
    } finally {
        await providers.saveChannel(pool, 'sms', { provider: keep.sms.provider });
        await providers.saveChannel(pool, 'whatsapp', { provider: keep.whatsapp.provider });
    }
});

test('the reviewer number logs in with its fixed code and nothing is sent', async () => {
    const s = S('review'); await on(s);
    await providers.saveTest(pool, { phone: '+919000000001', code: '246810' });
    try {
        const before = providers._outbox.length;
        const sent = await pass.requestOtp(pool, s, { phone: '+919000000001' });
        assert.equal(sent.via, 'test');
        assert.equal(providers._outbox.length, before);
        const r = await pass.verifyLogin(pool, s, { phone: '+919000000001', code: '246810' });
        assert.equal(r.ok, true);
        await assert.rejects(() => providers.saveTest(pool, { phone: '98765', code: '123456' }), /country code/);
    } finally { await providers.saveTest(pool, { phone: '' }); }
});

test('login joins the browser visit to the contact and records consent only when ticked', async () => {
    const s = S('visit'); const phone = phoneNo(); const vid = crypto.randomUUID(); await on(s);
    await visitors.ingest(pool, s, { vid, sid: 's1', events: [{ id: crypto.randomUUID(), type: 'page_viewed', ts: new Date().toISOString(), url: 'https://shop.example/', props: { page_type: 'home' } }] },
        { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
    await pass.requestOtp(pool, s, { phone });
    const r = await pass.verifyLogin(pool, s, { phone, code: lastCode(phone), vid, consent: true, page: '/products/x', ip: '203.0.113.7', userAgent: 'test' });
    assert.equal(r.consented, true);
    assert.equal(r.first_identified, true);
    const v = await mdb.collection('push_visitors').findOne({ store_id: s, vid });
    const p = await mdb.collection('push_profiles').findOne({ store_id: s, phone });
    assert.equal(v.profile_id, p.id);
    assert.equal(v.identified_by, 'otp_login');
    const consent = await mdb.collection('consent_events').find({ store_id: s, profile_id: p.id }).toArray();
    assert.deepEqual(consent.map((c) => c.channel).sort(), ['sms', 'whatsapp']);
    assert.ok(consent.every((c) => c.status === 'granted' && c.source === 'pass'));

    const s2 = S('visit2'); const phone2 = phoneNo(); await on(s2);
    await pass.requestOtp(pool, s2, { phone: phone2 });
    const r2 = await pass.verifyLogin(pool, s2, { phone: phone2, code: lastCode(phone2), consent: false });
    assert.equal(r2.consented, false);
    assert.equal(await mdb.collection('consent_events').countDocuments({ store_id: s2 }), 0);
    // The box is hidden: a "true" from the browser means nothing.
    const s3 = S('visit3'); const phone3 = phoneNo(); await on(s3, { consent_show: false });
    await pass.requestOtp(pool, s3, { phone: phone3 });
    assert.equal((await pass.verifyLogin(pool, s3, { phone: phone3, code: lastCode(phone3), consent: true })).consented, false);
});

test('account: name, email proven by a code, Shopify customer link, log out', async () => {
    const s = S('account'); const phone = phoneNo(); await on(s);
    const { token } = await login(s, phone);
    await rejects(() => pass.updateName(pool, s, { token, first_name: '' }), 400);
    const named = await pass.updateName(pool, s, { token, first_name: 'Asha', last_name: 'Rao' });
    assert.equal(named.profile.name, 'Asha Rao');

    await rejects(() => pass.requestOtp(pool, s, { email: 'asha@example.com', token: 'bad' }), 401);
    await rejects(() => pass.requestOtp(pool, s, { email: 'not-an-email', token }), 400);
    const sent = await pass.requestOtp(pool, s, { email: 'Asha@Example.com', token });
    assert.equal(sent.via, 'email');
    assert.equal(sent.to.includes('asha@'), false);
    await rejects(() => pass.verifyEmail(pool, s, { token, email: 'asha@example.com', code: lastCode('asha@example.com') === '000000' ? '111111' : '000000' }), 400);
    const done = await pass.verifyEmail(pool, s, { token, email: 'asha@example.com', code: lastCode('asha@example.com') });
    assert.equal(done.profile.email, 'asha@example.com');
    assert.equal(done.profile.email_verified, true);

    await rejects(() => pass.linkCustomer(pool, s, { token, customer_id: 'gid://x' }), 400);
    await pass.linkCustomer(pool, s, { token, customer_id: '7001' });
    const ses = await pass.sessionOf(pool, s, token);
    assert.equal(ses.customerId, '7001');
    assert.equal((await pass.profileView(pool, s, ses)).customer_id, '7001');

    const before = await pass.loginHistory(pool, s, ses.profileId);
    assert.equal(before.length, 1);
    assert.equal(before[0].logged_out_at, null);
    assert.ok(before[0].logged_in_at instanceof Date);

    await pass.logout(pool, s, token);
    assert.equal(await pass.sessionOf(pool, s, token), null);
    await rejects(() => pass.updateName(pool, s, { token, first_name: 'X' }), 401);
    const after = await pass.loginHistory(pool, s, ses.profileId);
    assert.ok(after[0].logged_out_at instanceof Date);
    assert.deepEqual(await pass.loginHistory(pool, s, null), []);
});

test('an email that belonged to an older contact joins the logged-in person', async () => {
    const s = S('join'); const phone = phoneNo(); await on(s);
    const old = await profiles.resolve(pool, s, { email: 'old@example.com', source: 'order' });
    const { token, profile } = await login(s, phone);
    assert.equal(profile.email, '');
    await pass.requestOtp(pool, s, { email: 'old@example.com', token });
    const done = await pass.verifyEmail(pool, s, { token, email: 'old@example.com', code: lastCode('old@example.com') });
    assert.equal(done.profile.email, 'old@example.com');
    assert.equal(done.profile.phone, phone);
    const ses = await pass.sessionOf(pool, s, token);
    assert.equal(await profiles.canonical(pool, old.id), ses.profileId, 'both are one contact now');
    assert.equal(await mdb.collection('push_profiles').countDocuments({ store_id: s, merged_into: null }), 1);
});

test('numbers for the dashboard', async () => {
    const s = S('stats'); await on(s);
    const a = phoneNo(), b = phoneNo();
    await login(s, a); await cool(s, a); await login(s, a); await login(s, b);
    const st = await pass.stats(pool, s, { days: 7 });
    assert.equal(st.logins, 3);
    assert.equal(st.shoppers, 2);
    assert.equal(st.codes_sent, 3);
    assert.equal(st.by_channel.whatsapp, 3);
    assert.equal(st.daily.length, 7);
    assert.equal(st.daily[6].logins, 3);
    assert.equal((await pass.stats(pool, S('nobody'), {})).logins, 0);
});

test('who saw the popup, who logged in, who did not, and who came back', async () => {
    const s = S('funnel'); const a = phoneNo(), b = phoneNo();
    await on(s, { welcome_back: true });
    // Five shoppers saw the popup today, one of them the "Welcome back" screen; two logged in.
    for (let i = 0; i < 4; i++) assert.equal((await pass.countEvent(pool, s, { kind: 'view', ip: '198.51.100.' + i })).counted, true);
    await pass.countEvent(pool, s, { kind: 'wb_view', ip: '198.51.100.9' });
    const first = await login(s, a);
    await login(s, b, { back: true });
    await rejects(() => pass.countEvent(pool, s, { kind: 'drop table' }), 400);

    let st = await pass.stats(pool, s, { days: 30 });
    assert.equal(st.popup_views, 5);
    assert.equal(st.welcome_views, 1);
    assert.equal(st.logins, 2);
    assert.equal(st.not_logged_in, 3);
    assert.equal(st.back_logins, 1);
    assert.equal(st.returned, 1, 'the welcome back login is a shopper who came back');
    assert.equal(st.daily[st.daily.length - 1].views, 5);

    // The first shopper opens the store again the next day, still logged in.
    await mdb.collection('pass_sessions').updateMany({ store_id: s }, { $set: { created_at: new Date(Date.now() - 26 * 3600000), last_seen_at: new Date(Date.now() - 26 * 3600000) } });
    await pass.countEvent(pool, s, { kind: 'return', token: first.token, ip: '198.51.100.20' });
    await new Promise((done) => setTimeout(done, 200));   // the login is marked as used again in the background
    st = await pass.stats(pool, s, { days: 30 });
    assert.equal(st.return_visits, 1);
    assert.equal(st.returned, 2);
    const row = await mdb.collection('pass_daily').findOne({ store_id: s, kind: 'view' });
    assert.deepEqual(Object.keys(row).sort(), ['_id', 'day', 'kind', 'n', 'store_id'], 'only a count is kept');

    // One network cannot run the numbers up.
    let counted = 0;
    for (let i = 0; i < 70; i++) if ((await pass.countEvent(pool, s, { kind: 'view', ip: '198.51.100.77' })).counted) counted++;
    assert.equal(counted, 60);
});

test('the name typed in the popup is saved only when the merchant asks for it, and never replaces a name', async () => {
    const s = S('name'); const phone = phoneNo(), other = phoneNo();
    await on(s);
    let r = await login(s, phone, { name: 'Asha Rao' });
    assert.equal(r.profile.first_name, '', 'the name field is off');
    await on(s, { ask_name: true });
    r = await login(s, other, { name: '  Asha   Rao Kumar ' });
    assert.equal(r.profile.first_name, 'Asha');
    assert.equal(r.profile.last_name, 'Rao Kumar');
    await cool(s, other);
    r = await login(s, other, { name: 'Someone Else' });
    assert.equal(r.profile.first_name, 'Asha', 'a saved name stays');
});

test('the reviewer number can be typed without the plus sign or the country code', async () => {
    let v = await providers.saveTest(pool, { phone: '98765 43210', code: '112233' });
    assert.equal(v.test.phone, '+919876543210');
    v = await providers.saveTest(pool, { phone: '919876543211', code: '112233' });
    assert.equal(v.test.phone, '+919876543211');
    await providers.saveTest(pool, { phone: '' });
});

test('Shopify access state is kept per store', async () => {
    const s = S('shopify');
    assert.deepEqual(await pass.shopifyAccess(pool, s).then((x) => [x.customers, x.orders]), [false, false]);
    await pass.setShopifyAccess(pool, s, { customers: true, orders: false, error: 'Orders need approval' });
    const got = await pass.shopifyAccess(pool, s);
    assert.equal(got.customers, true);
    assert.equal(got.orders, false);
    assert.equal(got.error, 'Orders need approval');
});

test('a customer deletion request removes their sessions, login history and pending codes', async () => {
    const s = S('redact'); const phone = phoneNo(); const other = phoneNo(); await on(s);
    const { token } = await login(s, phone);
    const keep = await login(s, other);
    await cool(s, phone); await pass.requestOtp(pool, s, { phone });
    await profiles.redact(pool, s, { phone });
    assert.equal(await pass.sessionOf(pool, s, token), null);
    assert.equal(await mdb.collection('pass_otps').countDocuments({ store_id: s, target: phone }), 0);
    assert.equal(await mdb.collection('pass_events').countDocuments({ store_id: s, kind: 'login' }), 1, 'only the other shopper is left');
    assert.ok(await pass.sessionOf(pool, s, keep.token));
});

test('old codes, sessions and history are cleaned up', async () => {
    const s = S('purge'); const phone = phoneNo(); await on(s);
    const { token } = await login(s, phone);
    const far = Date.now() + 500 * 86400000;
    const r = await pass.purge(pool, { now: far });
    assert.ok(r.otps >= 1 && r.sessions >= 1 && r.events >= 1);
    assert.equal(await mdb.collection('pass_sessions').countDocuments({ store_id: s }), 0);
    assert.equal(await pass.sessionOf(pool, s, token), null);
});

// ---------------------------------------------------------------- login without a code
// Runs while the team keeps login codes (OTP) switched off. WhatsApp and SMS stay connected: the switch decides, not the channels.
async function withoutChannels(fn) {
    await providers.saveLimits(pool, { otp_on: false });
    try { await fn(); }
    finally { await providers.saveLimits(pool, { otp_on: true }); }
}

test('login codes off: the number alone logs the shopper in, is saved as a contact, and gives no session', async () => {
    const s = S('quick'), phone = phoneNo();
    await on(s, { ask_name: true });
    await withoutChannels(async () => {
        const live = providers.status(await providers.load(pool));
        assert.equal(pass.noCode(await pass.getSettings(pool, s), live), true);
        assert.equal(pass.storefrontConfig(await pass.getSettings(pool, s), live).enabled, true, 'the login shows on the store');
        assert.equal(pass.storefrontConfig(await pass.getSettings(pool, s), live).no_code, true);

        const r = await pass.quickLogin(pool, s, { phone, name: 'Meera Shah', consent: true, ip: '203.0.113.7', back: false });
        assert.deepEqual(Object.keys(r).sort(), ['consented', 'first_name', 'ok', 'quick'], 'no token and no profile in the answer');
        assert.equal(r.first_name, 'Meera');
        assert.equal(await mdb.collection('pass_sessions').countDocuments({ store_id: s }), 0, 'no session is created');
        const p = await mdb.collection('push_profiles').findOne({ store_id: s, phone });
        assert.equal([p.first_name, p.last_name, p.source].join('|'), 'Meera|Shah|pass');
        const st = await pass.stats(pool, s, { days: 1 });
        assert.equal(st.logins, 1);
        assert.equal(st.quick_logins, 1);
        assert.equal(st.codes_sent, 0);
    });
});

test('no code: a number that belongs to someone else gives away nothing about them and does not change them', async () => {
    const s = S('quickother'), phone = phoneNo();
    await on(s, { ask_name: true });
    const owner = await login(s, phone);   // the real owner, proven with a code while channels were on
    await pass.updateName(pool, s, { token: owner.token, first_name: 'Priya', last_name: 'Nair' });
    await withoutChannels(async () => {
        const vid = crypto.randomUUID();
        const r = await pass.quickLogin(pool, s, { phone, name: 'Someone Else', vid, ip: '203.0.113.9' });
        assert.equal(JSON.stringify(r).includes('Priya'), false, 'the owner\'s name is not sent back');
        assert.equal(r.first_name, 'Someone', 'only what was typed comes back');
        const p = await mdb.collection('push_profiles').findOne({ store_id: s, phone });
        assert.equal(p.first_name, 'Priya', 'the contact keeps its own name');
        assert.equal(await mdb.collection('pass_sessions').countDocuments({ store_id: s }), 1, 'only the owner\'s own session exists');
        assert.equal(await visitors.profileOf(pool, s, vid), null, 'that browser is not joined to the owner\'s contact');
    });
});

test('the team\'s switch decides: codes on means the code page for everyone, codes off means no code page for anyone', async () => {
    const s = S('quickgate'), phone = phoneNo();
    await on(s);
    const needCode = async () => { const e = await rejects(() => pass.quickLogin(pool, s, { phone, ip: '203.0.113.11' }), 409); assert.equal(e.code, 'code_needed'); };
    await needCode();   // login codes are on here
    await withoutChannels(async () => {
        assert.equal((await pass.quickLogin(pool, s, { phone, ip: '203.0.113.12' })).quick, true, 'channels are connected, codes are off: no code');
        const e = await rejects(() => pass.requestOtp(pool, s, { phone, ip: '203.0.113.13' }), 409);
        assert.equal(e.code, 'no_code', 'no code is sent while codes are off');
        await providers.saveTest(pool, { phone, code: '135790' });
        assert.equal((await pass.quickLogin(pool, s, { phone, ip: '203.0.113.14' })).quick, true, 'the reviewer number too');
        await providers.saveTest(pool, { phone: '' });
        await providers.saveLimits(pool, { no_code: false });   // the older name of the switch
        await needCode();
        const view = providers.adminView(await providers.load(pool));
        assert.equal(view.otp_on, true);
        assert.equal(view.daily_per_store, providers.DAILY_DEFAULT, 'the daily limit is untouched by the switch');
        await providers.saveLimits(pool, { otp_on: false });
        assert.equal((await pass.quickLogin(pool, s, { phone, ip: '203.0.113.15' })).quick, true);
    });
});

test('no code: one number can be tried five times an hour', async () => {
    const s = S('quicklimit'), phone = phoneNo();
    await on(s);
    await withoutChannels(async () => {
        for (let i = 0; i < 5; i++) await pass.quickLogin(pool, s, { phone, ip: '203.0.113.' + (20 + i) });
        await rejects(() => pass.quickLogin(pool, s, { phone, ip: '203.0.113.40' }), 429, /Too many tries/);
        await rejects(() => pass.quickLogin(pool, s, { phone: '12', ip: '203.0.113.41' }), 400, /valid mobile number/);
    });
});
