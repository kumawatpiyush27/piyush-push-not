'use strict';
// Retner Pass: the parts that need no database (settings, provider form, templating, sealing).
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-only-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const pass = require('../pass');
const providers = require('../pass-providers');
const secretbox = require('../secretbox');

test('settings: unknown values fall back, text is clipped, channels are filtered', () => {
    const s = pass.cleanSettings({ enabled: 'true', accent: 'red', channels: ['email', 'sms', 'sms', 'fax'], country: 'in', after_login: 'elsewhere', session_days: 900, title: '', brand_name: 'x'.repeat(90) });
    assert.equal(s.enabled, true);
    assert.equal(s.accent, pass.DEFAULTS.accent);
    assert.deepEqual(s.channels, ['sms']);
    assert.equal(s.country, 'IN');
    assert.equal(s.after_login, 'account');
    assert.equal(s.session_days, 90);
    assert.equal(s.title, pass.DEFAULTS.title);
    assert.equal(s.brand_name.length, 40);
    assert.equal(s.daily_limit, undefined, 'the merchant cannot set how many codes the platform pays for');
});

test('settings: a partial save keeps the rest', () => {
    const base = pass.cleanSettings({ enabled: true, accent: '#FF5A36', channels: ['sms', 'whatsapp'] });
    const next = pass.cleanSettings({ replace_icon: false }, base);
    assert.equal(next.enabled, true);
    assert.equal(next.accent, '#ff5a36');
    assert.deepEqual(next.channels, ['sms', 'whatsapp']);
    assert.equal(next.replace_icon, false);
});

test('storefront config: login is on only when a code can really be sent', () => {
    const s = pass.cleanSettings({ enabled: true });
    assert.equal(pass.storefrontConfig(s, {}).enabled, false);
    const c = pass.storefrontConfig(s, { sms: true });
    assert.equal(c.enabled, true);
    assert.deepEqual(c.channels, ['sms']);
    assert.equal(c.consent.checked, false, 'the consent box starts unticked');
    assert.equal(pass.storefrontConfig(pass.cleanSettings({ enabled: true, consent_show: false }), { sms: true }).consent, null);
    // The account page offers "Add your email" only where a code can be emailed.
    assert.equal(pass.storefrontConfig(s, { sms: true }).email_code, false);
    assert.equal(pass.storefrontConfig(s, { sms: true, email: true }).email_code, undefined);
    assert.equal(pass.storefrontConfig(s).email_code, false);
    assert.equal(JSON.stringify(c).includes('session_days'), false);
});

test('secret box: round trip, and a changed value does not open', () => {
    const sealed = secretbox.seal('EAAG-secret-token');
    assert.ok(secretbox.isSealed(sealed));
    assert.equal(sealed.includes('EAAG'), false);
    assert.equal(secretbox.open(sealed), 'EAAG-secret-token');
    assert.equal(secretbox.open(sealed.slice(0, -3) + 'abc'), null);
    assert.equal(secretbox.open('plain'), null);
});

test('provider form: every provider has fields and the admin view never carries a secret', () => {
    for (const ch of Object.keys(providers.CHANNELS)) {
        for (const [key, def] of Object.entries(providers.CHANNELS[ch].providers)) {
            assert.ok(def.label && Array.isArray(def.fields) && def.fields.length, ch + ':' + key);
            for (const fd of def.fields) assert.ok(fd.key && fd.label, ch + ':' + key + ' field');
        }
    }
    const cfg = { whatsapp: { provider: 'meta_cloud', enabled: true, values: { phone_number_id: '123', access_token: secretbox.seal('tok_live_abc'), template_name: 'otp_login', language: 'en' } }, sms: null, email: null, test: null };
    const view = providers.adminView(cfg);
    assert.equal(view.channels.whatsapp.ready, true);
    assert.deepEqual(view.channels.whatsapp.values.access_token, { secret: true, set: true });
    assert.equal(JSON.stringify(view).includes('tok_live_abc'), false);
    assert.equal(view.channels.sms.ready, false);
    assert.equal(view.daily_per_store, providers.DAILY_DEFAULT);
    assert.equal(providers.resolved(cfg, 'whatsapp').values.access_token, 'tok_live_abc');
});

test('provider status: a missing required field or a switched-off channel is not live', () => {
    const cfg = { whatsapp: { provider: 'meta_cloud', enabled: true, values: { phone_number_id: '123' } }, sms: { provider: 'twilio', enabled: false, values: {} }, email: null };
    const st = providers.status(cfg);
    assert.equal(st.whatsapp, false);
    assert.equal(st.sms, false);
    assert.equal(st.email, false);
    assert.ok(providers.resolved(cfg, 'whatsapp').missing.length > 0);
});

test('"Send test" sends a fresh random 6-digit code, not a fixed one', async () => {
    const cfg = { whatsapp: { provider: 'meta_cloud', enabled: true, values: { access_token: secretbox.seal('tok') } }, sms: null, email: null, test: null };
    const db = { query: async (sql) => (/^SELECT/.test(sql) ? { rows: [{ value: cfg }] } : { rows: [] }) };
    const real = global.fetch, seen = [];
    global.fetch = async (url, init) => { seen.push(JSON.parse(init.body).template.components[0].parameters[0].text); return { ok: true, status: 200, text: async () => '{}' }; };
    try {
        const codes = new Set();
        for (let i = 0; i < 6; i++) { const r = await providers.test(db, 'whatsapp', '+919812345678'); assert.equal(r.ok, true); assert.match(r.code, /^\d{6}$/); assert.equal(r.code, seen[i]); codes.add(r.code); }
        assert.ok(codes.size > 1);
    } finally { global.fetch = real; }
});

test('custom gateway: only public https addresses, placeholders are filled', () => {
    assert.ok(providers.safeUrl('https://api.example.com/send?x=1'));
    for (const bad of ['http://api.example.com/send', 'https://localhost/send', 'https://127.0.0.1/send', 'https://10.0.0.8/x', 'https://[::1]/x', 'https://box.internal/x', 'ftp://example.com', 'not a url']) {
        assert.equal(providers.safeUrl(bad), null, bad);
    }
    assert.equal(providers.fill('Code {{otp}} for {{brand}} ({{minutes}} min) {{unknown}}', { otp: '123456', brand: 'Acme', minutes: 5 }, (s) => s), 'Code 123456 for Acme (5 min) {{unknown}}');
    assert.equal(providers.fill('to={{phone}}', { phone: '91 99' }, encodeURIComponent), 'to=91%2099');
});

test('AWS request signing matches the documented example', () => {
    // "GET iam ListUsers" example from the AWS Signature Version 4 documentation.
    const r = providers.sigv4({ method: 'GET', host: 'iam.amazonaws.com', path: '/', query: 'Action=ListUsers&Version=2010-05-08', region: 'us-east-1', service: 'iam',
        contentType: 'application/x-www-form-urlencoded; charset=utf-8', accessKey: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', now: new Date('2015-08-30T12:36:00Z') });
    assert.match(JSON.stringify(r), /5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7/);
});

test('the reviewer number answers with its fixed code only for that number', () => {
    const cfg = { test: { phone: '+919999900000', code: secretbox.seal('246810') } };
    assert.equal(providers.testCodeFor(cfg, '+919999900000'), '246810');
    assert.equal(providers.testCodeFor(cfg, '+919999900001'), null);
    assert.equal(providers.testCodeFor({ test: null }, '+919999900000'), null);
});

test('daily limit: the saved number is used when it is sensible', () => {
    assert.equal(providers.dailyLimit({ limits: { daily_per_store: 1200 } }), 1200);
    assert.equal(providers.dailyLimit({ limits: { daily_per_store: 3 } }), providers.DAILY_DEFAULT);
    assert.equal(providers.dailyLimit({}), providers.DAILY_DEFAULT);
});

test('nothing is on by default: login and the account icon are both switched on by the merchant', () => {
    const base = pass.cleanSettings(null);
    assert.equal(base.enabled, false);
    assert.equal(base.replace_icon, false);
    const off = pass.storefrontConfig(base, { whatsapp: true, sms: true });
    assert.equal(off.enabled, false);
    assert.equal(off.replace_icon, false);
    const icon = pass.cleanSettings({ replace_icon: true }, base);
    assert.equal(icon.enabled, false);
    assert.equal(pass.storefrontConfig(icon, { whatsapp: true }).enabled, false);
    const both = pass.cleanSettings({ enabled: true }, icon);
    assert.equal(pass.storefrontConfig(both, { whatsapp: true }).replace_icon, true);
});

test('the reviewer test number makes login live even before a code channel is connected', () => {
    const on = pass.cleanSettings({ enabled: true });
    assert.equal(pass.storefrontConfig(on, {}).enabled, false);
    assert.equal(pass.storefrontConfig(on, { test: true }).enabled, true);
    assert.deepEqual(pass.storefrontConfig(on, { test: true }).channels, []);
    assert.equal(pass.storefrontConfig(pass.cleanSettings({ enabled: false }), { test: true, whatsapp: true }).enabled, false);
    assert.equal(providers.status({}).test, false);
    assert.equal(providers.status({ test: { phone: '+919000000001' } }).test, false);
    assert.equal(providers.status({ test: { phone: '+919000000001', code: 'sealed' } }).test, true);
});

// ------------------------------------------------------------ popup design settings
test('design settings: only known designs and backdrops, https pictures, short lines', () => {
    const pass = require('../pass');
    const base = pass.cleanSettings(null);
    assert.equal(base.design, 'classic');
    assert.equal(base.backdrop, 'blur');
    assert.equal(base.perks.length, 3);
    const s = pass.cleanSettings({ design: 'glass', backdrop: 'dim', logo_url: '//cdn.shopify.com/s/files/logo.png?v=1', image_url: 'http://plain.example/a.jpg', side_title: ' Hello ', perks: ['One', '', ' Two ', 'Three', 'Four'] });
    assert.equal(s.design, 'glass');
    assert.equal(s.backdrop, 'dim');
    assert.equal(s.logo_url, 'https://cdn.shopify.com/s/files/logo.png?v=1');
    assert.equal(s.image_url, '');
    assert.equal(s.side_title, 'Hello');
    assert.deepEqual(s.perks, ['One', 'Two', 'Three']);
    const kept = pass.cleanSettings({ design: 'neon', backdrop: 'rainbow' }, s);
    assert.equal(kept.design, 'glass');
    assert.equal(kept.backdrop, 'dim');
    assert.deepEqual(pass.cleanSettings({ perks: [] }, s).perks, []);
    for (const bad of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'https://x.example/a"b.png', 'https://x.example/a b.png', 'ftp://x.example/a.png'])
        assert.equal(pass.cleanUrl(bad), '', bad);
});

test('own HTML and CSS: scripts, handlers and frames never get stored', () => {
    const pass = require('../pass');
    const html = pass.cleanHtml('<div class="a" onclick="steal()"><scr<script>x</script>ipt>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">k</a>{{form}}<!-- note --><iframe src="https://x.example"></iframe><form action="/x"><input name="otp"></form><b>ok</b></div>');
    for (const bad of ['<script', 'onclick', 'onerror', 'javascript:', '<iframe', '<form', '<input', '<!--'])
        assert.equal(html.toLowerCase().includes(bad), false, bad + ' removed');
    assert.ok(html.includes('{{form}}') && html.includes('<b>ok</b>') && html.includes('class="a"'));
    assert.ok(pass.cleanHtml('x'.repeat(20000)).length <= 6000);
    const css = pass.cleanCss('@import url("https://x.example/a.css");.card{color:red;width:expression(alert(1));background:url(javascript:alert(1))}</style><script>');
    for (const bad of ['@import', 'expression(', 'javascript:', '</style'])
        assert.equal(css.toLowerCase().includes(bad), false, bad + ' removed');
    assert.ok(css.includes('.card{color:red'));
    const s = pass.cleanSettings({ custom_html: '<h2>Hi</h2>{{form}}', custom_css: '.btn{border-radius:99px}' });
    assert.equal(s.custom_html, '<h2>Hi</h2>{{form}}');
    assert.equal(pass.cleanSettings({ custom_html: '' }, s).custom_html, '');
});

test('banner: the picture fills the top unless the whole picture is asked for', () => {
    const pass = require('../pass');
    const live = { whatsapp: true };
    const base = pass.cleanSettings({ enabled: true, design: 'banner', image_url: 'https://x.example/a.jpg' });
    assert.equal(base.image_fit, 'cover');
    assert.equal(pass.storefrontConfig(base, live).fit, undefined);
    assert.equal(pass.storefrontConfig(pass.cleanSettings({ image_fit: 'whole' }, base), live).fit, 'whole');
    assert.equal(pass.cleanSettings({ image_fit: 'anything' }, base).image_fit, 'cover');
    assert.equal(pass.storefrontConfig(pass.cleanSettings({ image_fit: 'whole', image_url: '' }, base), live).fit, undefined, 'no picture, nothing to fit');
    assert.equal(pass.storefrontConfig(pass.cleanSettings({ image_fit: 'whole', design: 'split' }, base), live).fit, undefined, 'only banner');
});

test('a ready-made popup can be picked while the merchant\'s own HTML stays saved', () => {
    const pass = require('../pass');
    const live = { whatsapp: true };
    const on = pass.cleanSettings({ enabled: true, custom_html: '<b>x</b>{{form}}' });
    assert.equal(on.use_custom, true, 'on unless switched off: stores that saved HTML before keep it');
    assert.equal(pass.storefrontConfig(on, live).html, '<b>x</b>{{form}}');
    const off = pass.cleanSettings({ use_custom: false, design: 'banner' }, on);
    assert.equal(off.custom_html, '<b>x</b>{{form}}', 'the HTML is kept');
    assert.equal(pass.storefrontConfig(off, live).html, undefined, 'but the storefront gets the ready-made popup');
    assert.equal(pass.storefrontConfig(pass.cleanSettings({ use_custom: true }, off), live).html, '<b>x</b>{{form}}');
    assert.equal(pass.cleanSettings({ custom_html: '' }, off).use_custom, true, 'nothing saved, nothing to switch off');
});

test('the storefront gets the design, and the picture side only for the split design', () => {
    const pass = require('../pass');
    const live = { whatsapp: true };
    const classic = pass.storefrontConfig(pass.cleanSettings({ enabled: true, image_url: 'https://x.example/a.jpg', custom_html: '<b>x</b>{{form}}', custom_css: '.btn{color:red}' }), live);
    assert.equal(classic.design, 'classic');
    assert.equal(classic.backdrop, 'blur');
    assert.equal(classic.image, undefined);
    assert.equal(classic.perks, undefined);
    assert.equal(classic.html, '<b>x</b>{{form}}');
    assert.equal(classic.css, '.btn{color:red}');
    const split = pass.storefrontConfig(pass.cleanSettings({ enabled: true, design: 'split', image_url: 'https://x.example/a.jpg', logo_url: 'https://x.example/l.png' }), live);
    assert.equal(split.image, 'https://x.example/a.jpg');
    assert.equal(split.logo, 'https://x.example/l.png');
    assert.equal(split.perks.length, 3);
    const plain = pass.storefrontConfig(pass.cleanSettings({ enabled: true }), live);
    assert.equal('html' in JSON.parse(JSON.stringify(plain)), false);
});

test('the two ready-made popups: headline for both, the line under it only for offer, benefits only for perks', () => {
    const live = { whatsapp: true };
    const offer = pass.storefrontConfig(pass.cleanSettings({ enabled: true, design: 'offer', side_title: 'You have got 10% off', side_text: 'To claim, log in now' }), live);
    assert.equal(offer.design, 'offer');
    assert.equal(offer.side_title, 'You have got 10% off');
    assert.equal(offer.side_text, 'To claim, log in now');
    assert.equal(offer.perks, undefined);
    const perks = pass.storefrontConfig(pass.cleanSettings({ enabled: true, design: 'perks', perks: ['Free shipping', 'Easy returns'] }), live);
    assert.equal(perks.design, 'perks');
    assert.deepEqual(perks.perks, ['Free shipping', 'Easy returns']);
    assert.equal(perks.side_text, undefined);
    assert.equal(pass.cleanSettings({ design: 'nope' }).design, 'classic');
});

test('welcome back, opening by itself, the name field and policy links are all off until the merchant turns them on', () => {
    const live = { whatsapp: true };
    const d = pass.cleanSettings({ enabled: true });
    assert.deepEqual([d.welcome_back, d.auto_show, d.ask_name, d.policy_links], [false, false, false, false]);
    const off = JSON.parse(JSON.stringify(pass.storefrontConfig(d, live)));
    for (const k of ['welcome', 'auto', 'ask_name', 'policies', 'button']) assert.equal(k in off, false, k + ' is not sent when it is off');

    const s = pass.cleanSettings({ enabled: true, welcome_back: true, welcome_title: '  Hello again  ', auto_show: 'true', auto_delay: 999, auto_days: 0, ask_name: true, policy_links: true, button_text: 'Submit' });
    const on = pass.storefrontConfig(s, live);
    assert.deepEqual(JSON.parse(JSON.stringify(on.welcome)), { title: 'Hello again', guest: 'valued customer' }, 'without a name the shopper is greeted as a valued customer');
    assert.equal(pass.storefrontConfig(pass.cleanSettings({ welcome_guest: '  dear friend ' }, s), live).welcome.guest, 'dear friend');
    assert.equal('guest' in JSON.parse(JSON.stringify(pass.storefrontConfig(pass.cleanSettings({ welcome_guest: '' }, s), live).welcome)), false, 'the merchant can clear it');
    assert.deepEqual(on.auto, { delay: 60, days: 1 }, 'the wait and the days are kept in range');
    assert.equal(on.ask_name, true);
    assert.equal(on.policies, true);
    assert.equal(on.button, 'Submit');
    assert.equal(pass.cleanSettings({ button_text: '   ', welcome_title: '' }).button_text, 'Continue');
    assert.equal(pass.cleanSettings({ auto_delay: 'soon' }).auto_delay, 5);
});

test('the country list shows the dial code alone unless the merchant chooses the country letters or both', () => {
    const live = { whatsapp: true };
    const d = pass.cleanSettings({ enabled: true });
    assert.equal(d.dial_show, 'code', 'a store that never saved it gets "+91"');
    assert.equal('dial' in JSON.parse(JSON.stringify(pass.storefrontConfig(d, live))), false, 'the default is not sent');
    for (const v of ['country', 'both']) {
        const s = pass.cleanSettings({ dial_show: v }, d);
        assert.equal(s.dial_show, v);
        assert.equal(pass.storefrontConfig(s, live).dial, v);
    }
    const both = pass.cleanSettings({ dial_show: 'both' }, d);
    assert.equal(pass.cleanSettings({ dial_show: 'flag' }, both).dial_show, 'both', 'a value we do not know changes nothing');
    assert.equal(pass.cleanSettings({ dial_show: 'flag' }).dial_show, 'code');
    assert.equal(pass.cleanSettings({ title: 'Hi' }, both).dial_show, 'both', 'saving something else keeps it');
    assert.equal(pass.cleanSettings({ dial_show: 'code' }, both).dial_show, 'code', 'and it can be set back');
});

test('login codes are off until the team switches them on: the number alone logs the shopper in', () => {
    const providers = require('../pass-providers');
    const s = pass.cleanSettings({ enabled: true });
    assert.equal(providers.otpOn({}), false, 'off until the team turns it on');
    assert.equal(providers.otpOn({ limits: { otp_on: true } }), true);
    assert.equal(providers.otpOn({ limits: { no_code: false } }), true, 'the older name of the switch');
    assert.equal(providers.otpOn({ limits: { otp_on: false, no_code: false } }), false);
    assert.equal(providers.status({ limits: { otp_on: true } }).open, false);
    assert.equal(providers.status({}).open, true);
    const open = pass.storefrontConfig(s, { open: true });
    assert.equal(open.enabled, true);
    assert.equal(open.no_code, true);
    assert.deepEqual(open.channels, []);
    assert.equal(pass.storefrontConfig(s, { whatsapp: true, open: true }).no_code, true, 'a connected channel changes nothing while codes are off');
    const codes = JSON.parse(JSON.stringify(pass.storefrontConfig(s, { whatsapp: true, open: false })));
    assert.equal(codes.enabled, true);
    assert.equal('no_code' in codes, false, 'codes switched on: the popup asks for the code');
    assert.equal(pass.storefrontConfig(s, { open: false }).enabled, false, 'codes on and nothing connected: hidden');
    assert.equal(pass.noCode(s, { test: true, open: true }), true);
});

test('the store logo from Shopify is used unless the merchant turns it off', () => {
    assert.equal(pass.DEFAULTS.use_store_logo, true);
    const on = JSON.parse(JSON.stringify(pass.storefrontConfig(pass.cleanSettings({ enabled: true }), { whatsapp: true })));
    assert.equal('shop_logo' in on, false);
    const off = pass.storefrontConfig(pass.cleanSettings({ enabled: true, use_store_logo: false }), { whatsapp: true });
    assert.equal(off.shop_logo, false);
});

test('account orders: the order ids tied to the contact go to the app, cleaned, newest first; a DB error gives none', async () => {
    const pass = require('../pass');
    const seen = [];
    const db = { query: async (sql, args) => {
        seen.push(sql);
        if (/FROM push_profiles WHERE id = \$1 AND store_id = \$2/.test(sql)) return { rows: args[0] === 7 ? [{ id: 7, phone: '+919812345678' }] : [] };
        if (/FROM push_orders WHERE profile_id = \$1/.test(sql)) { assert.equal(args[0], 7); return { rows: [{ order_id: '6001' }, { order_id: 6002 }, { order_id: 'abc' }, { order_id: null }] }; }
        return { rows: [] };
    } };
    assert.deepEqual(await pass.orderIds(db, 's1', { profileId: 7 }), ['6001', '6002']);
    assert.deepEqual(await pass.orderIds(db, 's1', { profileId: 8 }), [], 'no such contact');
    assert.deepEqual(await pass.orderIds({ query: async () => { throw new Error('down'); } }, 's1', { profileId: 7 }), []);
    // the exact statement the Mongo layer already handles (the contact page uses it too)
    assert.ok(seen.includes('SELECT order_id, total_price, currency, created_at FROM push_orders WHERE profile_id = $1 ORDER BY created_at DESC LIMIT 20'));
});

test('header icon: the plain person outline is a choice, the Retner icon stays the default', () => {
    const base = pass.cleanSettings({}, null);
    assert.equal(base.icon_style, 'retner');
    assert.equal(pass.storefrontConfig(base, { whatsapp: true }).icon, undefined);
    const person = pass.cleanSettings({ icon_style: 'person' }, base);
    assert.equal(person.icon_style, 'person');
    assert.equal(pass.storefrontConfig(person, { whatsapp: true }).icon, 'person');
    assert.equal(pass.cleanSettings({ icon_style: '<svg onload=alert(1)>' }, person).icon_style, 'person', 'an unknown value changes nothing');
    assert.equal(pass.cleanSettings({}, { icon_style: 'nope' }).icon_style, 'retner', 'a bad saved value falls back');
    assert.equal(pass.cleanSettings({ icon_style: 'retner' }, person).icon_style, 'retner');
});
