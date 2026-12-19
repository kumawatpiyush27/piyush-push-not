'use strict';
// Who delivers the login codes of Retner Pass: one WhatsApp, one SMS and one email
// provider for the whole platform, set in the master admin. Secrets are sealed
// (secretbox.js) and never sent back to the browser.
const crypto = require('crypto');
const secretbox = require('./secretbox');

const KEY = 'pass:providers';
const TIMEOUT_MS = 10000;
const DEFAULT_TEXT = '{{otp}} is your verification code for {{brand}}. It is valid for {{minutes}} minutes.';

const f = (key, label, extra) => Object.assign({ key, label }, extra || {});
const CUSTOM = {
    label: 'Custom HTTP API',
    help: 'Any gateway with an HTTPS API. Placeholders: {{phone}} (digits with country code), {{phone_plus}}, {{email}}, {{otp}}, {{message}}, {{brand}}, {{minutes}}.',
    fields: [
        f('url', 'Request URL (https)', { required: true, placeholder: 'https://api.example.com/send?to={{phone}}' }),
        f('method', 'Method', { type: 'select', options: ['POST', 'GET'], default: 'POST' }),
        f('headers', 'Headers (JSON)', { secret: true, type: 'textarea', placeholder: '{"Authorization":"Bearer ..."}' }),
        f('content_type', 'Body type', { type: 'select', options: ['application/json', 'application/x-www-form-urlencoded'], default: 'application/json' }),
        f('body', 'Body', { type: 'textarea', placeholder: '{"to":"{{phone}}","text":"{{message}}"}' }),
        f('message', 'Message text', { type: 'textarea', default: DEFAULT_TEXT }),
    ],
};
const CHANNELS = {
    whatsapp: {
        label: 'WhatsApp',
        providers: {
            retner: {
                label: 'Retner (WhatsApp)',
                help: 'Sends the code from your Retner WhatsApp number. Needs an API key of that Retner account, an approved template of the Authentication category in it, and wallet balance.',
                fields: [
                    f('api_key', 'Retner API key', { secret: true, required: true, placeholder: 'sk_live_...' }),
                    f('template_name', 'Authentication template name', { required: true, default: 'shopper_login_otp' }),
                    f('language', 'Template language code', { default: 'en' }),
                    f('copy_button', 'Template has a copy-code button', { type: 'checkbox', default: true }),
                ],
            },
            meta_cloud: {
                label: 'WhatsApp Cloud API (Meta)',
                help: 'Needs an approved template of the Authentication category. The code is sent as its only variable.',
                fields: [
                    f('phone_number_id', 'Phone number ID', { required: true }),
                    f('access_token', 'Access token', { secret: true, required: true }),
                    f('template_name', 'Authentication template name', { required: true }),
                    f('language', 'Template language code', { default: 'en' }),
                    f('graph_version', 'Graph API version', { default: 'v22.0' }),
                    f('copy_button', 'Template has a copy-code button', { type: 'checkbox', default: true }),
                ],
            },
            custom: CUSTOM,
        },
    },
    sms: {
        label: 'SMS',
        providers: {
            trustsignal: {
                label: 'TrustSignal',
                help: 'The message text must match the DLT-approved template exactly.',
                fields: [
                    f('api_key', 'API key', { secret: true, required: true }),
                    f('sender_id', 'Sender ID (header)', { required: true }),
                    f('template_id', 'DLT template ID', { required: true }),
                    f('route', 'Route', { required: true, default: 'otp' }),
                    f('message', 'Message text', { type: 'textarea', default: DEFAULT_TEXT, required: true }),
                    f('base_url', 'API base URL', { default: 'https://sms.trustsignal.io' }),
                ],
            },
            msg91: {
                label: 'MSG91',
                help: 'Uses a Flow template. The variable name is the one inside ## ## in the template.',
                fields: [
                    f('authkey', 'Auth key', { secret: true, required: true }),
                    f('template_id', 'Flow template ID', { required: true }),
                    f('variable', 'Variable name for the code', { default: 'otp' }),
                ],
            },
            twilio: {
                label: 'Twilio',
                fields: [
                    f('account_sid', 'Account SID', { required: true }),
                    f('auth_token', 'Auth token', { secret: true, required: true }),
                    f('from', 'From number or Messaging Service SID', { required: true }),
                    f('message', 'Message text', { type: 'textarea', default: DEFAULT_TEXT }),
                ],
            },
            custom: CUSTOM,
        },
    },
    email: {
        label: 'Email',
        providers: {
            ses: {
                label: 'Amazon SES',
                fields: [
                    f('access_key_id', 'Access key ID', { required: true }),
                    f('secret_access_key', 'Secret access key', { secret: true, required: true }),
                    f('region', 'Region', { default: 'ap-south-1', required: true }),
                    f('from', 'From address (verified in SES)', { required: true, placeholder: 'login@yourdomain.com' }),
                    f('from_name', 'From name', { placeholder: 'Leave empty to use the store name' }),
                ],
            },
            resend: {
                label: 'Resend',
                fields: [
                    f('api_key', 'API key', { secret: true, required: true }),
                    f('from', 'From address', { required: true }),
                    f('from_name', 'From name'),
                ],
            },
            custom: CUSTOM,
        },
    },
};
// Only for local runs and tests: keeps the last messages in memory instead of sending.
const devAllowed = () => process.env.PASS_DEV_PROVIDER === '1' && process.env.NODE_ENV !== 'production';
const outbox = [];

const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
function defOf(channel, provider) {
    const c = CHANNELS[channel];
    if (provider === 'log' && devAllowed()) return { label: 'Log (local only)', fields: [] };
    return c && c.providers[provider] ? c.providers[provider] : null;
}

async function load(db) {
    const { rows } = await db.query('SELECT value, updated_at FROM push_system_state WHERE key = $1', [KEY]);
    let v = rows[0] ? rows[0].value : null;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
    return Object.assign({ whatsapp: null, sms: null, email: null, test: null }, v && typeof v === 'object' ? v : {});
}
async function store(db, cfg) {
    await db.query('INSERT INTO push_system_state (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()', [KEY, JSON.stringify(cfg)]);
}

// Plain values of one channel (secrets opened). Null when nothing usable is saved.
function resolved(cfg, channel) {
    const c = cfg && cfg[channel];
    const def = c && defOf(channel, c.provider);
    if (!def) return null;
    const values = {};
    for (const fd of def.fields) {
        let v = c.values ? c.values[fd.key] : undefined;
        if (fd.secret && v) v = secretbox.open(v);
        if (v === undefined || v === null || v === '') v = fd.default !== undefined ? fd.default : '';
        values[fd.key] = v;
    }
    const missing = def.fields.filter((fd) => fd.required && (values[fd.key] === '' || values[fd.key] === null)).map((fd) => fd.label);
    return { provider: c.provider, enabled: c.enabled !== false, values, missing, ready: c.enabled !== false && missing.length === 0 };
}
function status(cfg) {
    const out = {};
    for (const ch of Object.keys(CHANNELS)) { const r = resolved(cfg, ch); out[ch] = !!(r && r.ready); }
    // The reviewer test number needs no channel: it logs in with its fixed code and nothing is sent.
    out.test = !!(cfg && cfg.test && cfg.test.phone && cfg.test.code);
    // Login codes (OTP) are switched off: shoppers log in with just their number (see otpOn).
    out.open = !otpOn(cfg);
    return out;
}

// What the master admin may see: the catalogue of providers and the saved values, secrets hidden.
function adminView(cfg) {
    const channels = {};
    for (const ch of Object.keys(CHANNELS)) {
        const saved = cfg[ch] || {};
        const providers = Object.keys(CHANNELS[ch].providers).map((k) => Object.assign({ key: k }, CHANNELS[ch].providers[k]));
        if (devAllowed()) providers.push({ key: 'log', label: 'Log (local only)', fields: [] });
        const def = defOf(ch, saved.provider);
        const values = {};
        if (def) for (const fd of def.fields) {
            const v = saved.values ? saved.values[fd.key] : undefined;
            if (fd.secret) values[fd.key] = { secret: true, set: !!v };
            else values[fd.key] = v === undefined || v === null ? (fd.default !== undefined ? fd.default : '') : v;
        }
        const r = resolved(cfg, ch);
        channels[ch] = { label: CHANNELS[ch].label, provider: saved.provider || '', enabled: saved.enabled !== false, values, providers,
            ready: !!(r && r.ready), missing: r ? r.missing : [], last_test: saved.last_test || null };
    }
    const t = cfg.test || {};
    return { channels, test: { phone: t.phone || '', code_set: !!t.code }, daily_per_store: dailyLimit(cfg), otp_on: otpOn(cfg), no_code: !otpOn(cfg), updated_at: cfg.updated_at || null };
}

// Codes one store may send in a day. The platform pays for every code, so the team sets this, not the merchant.
const DAILY_DEFAULT = 500;
function dailyLimit(cfg) {
    const n = parseInt(cfg && cfg.limits && cfg.limits.daily_per_store, 10);
    return n >= 10 && n <= 100000 ? n : DAILY_DEFAULT;
}
// One switch for every store, set by the Retner team: are shoppers asked for a login code (OTP)?
// Off (the default): the popup shows no code page, the number alone logs the shopper in. Such a login is not proof
// of the number, so it never opens orders or addresses. On: a code is sent, which needs a channel (or the test number).
// (limits.no_code is the older name of this switch, read only when otp_on was never saved.)
function otpOn(cfg) { const l = (cfg && cfg.limits) || {}; return l.otp_on === true || (l.otp_on === undefined && l.no_code === false); }
function noCode(cfg) { return !otpOn(cfg); }
async function saveLimits(db, input) {
    const i = input || {}, hasDaily = i.daily_per_store !== undefined, hasOpen = i.otp_on !== undefined || i.no_code !== undefined;
    const n = parseInt(i.daily_per_store, 10);
    if ((hasDaily || !hasOpen) && !(n >= 10 && n <= 100000)) throw Object.assign(new Error('The daily limit must be between 10 and 100,000 codes.'), { status: 400 });
    const cfg = await load(db);
    cfg.limits = Object.assign({}, cfg.limits);
    if (hasDaily) cfg.limits.daily_per_store = n;
    if (hasOpen) {
        cfg.limits.otp_on = i.otp_on !== undefined ? (i.otp_on === true || i.otp_on === 'true') : !(i.no_code === true || i.no_code === 'true');
        delete cfg.limits.no_code;
    }
    cfg.updated_at = new Date().toISOString();
    await store(db, cfg);
    return adminView(cfg);
}

// Saves one channel. A secret left empty keeps the stored one.
async function saveChannel(db, channel, input) {
    if (!CHANNELS[channel]) throw Object.assign(new Error('Unknown channel'), { status: 400 });
    const cfg = await load(db);
    const provider = clip(input && input.provider, 30);
    if (!provider) { cfg[channel] = null; cfg.updated_at = new Date().toISOString(); await store(db, cfg); return adminView(cfg); }
    const def = defOf(channel, provider);
    if (!def) throw Object.assign(new Error('Unknown provider'), { status: 400 });
    const before = cfg[channel] && cfg[channel].provider === provider ? cfg[channel].values || {} : {};
    const values = {};
    for (const fd of def.fields) {
        let v = input.values ? input.values[fd.key] : undefined;
        if (fd.type === 'checkbox') { values[fd.key] = v === true || v === 'true'; continue; }
        v = v === undefined || v === null ? '' : String(v).trim();
        if (fd.secret) { values[fd.key] = v ? secretbox.seal(clip(v, 4000)) : before[fd.key] || ''; continue; }
        if (fd.type === 'select' && fd.options.indexOf(v) === -1) v = fd.default || fd.options[0];
        values[fd.key] = clip(v, fd.type === 'textarea' ? 4000 : 500);
    }
    if (def === CUSTOM || def.fields === CUSTOM.fields) {
        const u = safeUrl(values.url.replace(/\{\{\w+\}\}/g, 'x'));
        if (!u) throw Object.assign(new Error('The request URL must be a public https address.'), { status: 400 });
        const h = values.headers ? secretbox.open(values.headers) : '';
        if (h) { try { const o = JSON.parse(h); if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('x'); } catch (e) { throw Object.assign(new Error('Headers must be a JSON object, for example {"Authorization":"Bearer ..."}'), { status: 400 }); } }
    }
    cfg[channel] = { provider, enabled: input.enabled !== false, values, last_test: null };
    cfg.updated_at = new Date().toISOString();
    await store(db, cfg);
    return adminView(cfg);
}
// The reviewer's number: its code is fixed and nothing is sent (Shopify app review needs this).
async function saveTest(db, input) {
    const cfg = await load(db);
    // "9876543210" is read as an Indian number and "919876543210" gets its plus sign.
    let phone = clip(input && input.phone, 20).replace(/[^\d+]/g, '');
    if (/^[6-9]\d{9}$/.test(phone)) phone = '+91' + phone;
    else if (/^\d{11,15}$/.test(phone)) phone = '+' + phone;
    const code = clip(input && input.code, 6).replace(/\D/g, '');
    if (!phone) cfg.test = null;
    else {
        if (!/^\+\d{8,15}$/.test(phone)) throw Object.assign(new Error('Enter the test number with country code, like +919999999999.'), { status: 400 });
        const keep = cfg.test && cfg.test.phone === phone ? cfg.test.code : '';
        if (!code && !keep) throw Object.assign(new Error('Enter a 6-digit code for the test number.'), { status: 400 });
        if (code && code.length !== 6) throw Object.assign(new Error('The test code must have 6 digits.'), { status: 400 });
        cfg.test = { phone, code: code ? secretbox.seal(code) : keep };
    }
    cfg.updated_at = new Date().toISOString();
    await store(db, cfg);
    return adminView(cfg);
}
function testCodeFor(cfg, phone) {
    const t = cfg && cfg.test;
    if (!t || !t.phone || !t.code || t.phone !== phone) return null;
    return secretbox.open(t.code);
}

// ------------------------------------------------------------ sending
function safeUrl(text) {
    let u;
    try { u = new URL(text); } catch (e) { return null; }
    const h = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || !h.includes('.') || h === 'localhost' || /\.(local|internal|localhost)$/.test(h)) return null;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || h.startsWith('[')) return null;   // no IP literals
    return u;
}
function fill(template, vars, encode) {
    return String(template || '').replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? encode(String(vars[k])) : m));
}
const asIs = (s) => s;
const jsonSafe = (s) => JSON.stringify(s).slice(1, -1);

async function http(url, init) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try {
        const res = await fetch(url, Object.assign({}, init, { signal: ac.signal, redirect: 'error' }));
        const text = await res.text().catch(() => '');
        return { ok: res.ok, status: res.status, text: text.slice(0, 600) };
    } catch (e) {
        return { ok: false, status: 0, text: e.name === 'AbortError' ? 'The provider did not answer in time.' : String(e.message || e).slice(0, 200) };
    } finally { clearTimeout(timer); }
}
const result = (provider, r, okWhen) => {
    const ok = r.ok && (!okWhen || okWhen(r));
    return ok ? { ok: true, provider } : { ok: false, provider, status: r.status, error: (r.status ? 'HTTP ' + r.status + ': ' : '') + r.text };
};
const jsonOf = (text) => { try { return JSON.parse(text); } catch (e) { return null; } };

function varsOf(msg, v) {
    const digits = String(msg.to || '').replace(/\D/g, '');
    const base = { otp: msg.code, brand: msg.brand || 'our store', minutes: String(msg.minutes || 5), phone: digits, phone_plus: '+' + digits, email: msg.email || '' };
    base.message = fill(v && v.message ? v.message : DEFAULT_TEXT, base, asIs);
    return base;
}

// AWS Signature Version 4 (used for Amazon SES; no SDK in this backend).
function sigv4({ method, host, path, query = '', region, service, body = '', contentType, accessKey, secretKey, now = new Date() }) {
    const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const day = amz.slice(0, 8);
    const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
    const hmac = (k, s) => crypto.createHmac('sha256', k).update(s, 'utf8').digest();
    const headers = 'content-type:' + contentType + '\nhost:' + host + '\nx-amz-date:' + amz + '\n';
    const signed = 'content-type;host;x-amz-date';
    const canonical = [method, path, query, headers, signed, sha(body)].join('\n');
    const scope = [day, region, service, 'aws4_request'].join('/');
    const toSign = ['AWS4-HMAC-SHA256', amz, scope, sha(canonical)].join('\n');
    const k = hmac(hmac(hmac(hmac('AWS4' + secretKey, day), region), service), 'aws4_request');
    const signature = crypto.createHmac('sha256', k).update(toSign, 'utf8').digest('hex');
    return { 'Content-Type': contentType, 'X-Amz-Date': amz, Authorization: 'AWS4-HMAC-SHA256 Credential=' + accessKey + '/' + scope + ', SignedHeaders=' + signed + ', Signature=' + signature, signature };
}

const emailParts = (msg) => {
    const brand = msg.brand || 'our store', mins = msg.minutes || 5;
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return {
        subject: msg.code + ' is your ' + brand + ' verification code',
        text: 'Your verification code for ' + brand + ' is ' + msg.code + '. It is valid for ' + mins + ' minutes. If you did not ask for it, ignore this email.',
        html: '<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;color:#111;max-width:440px"><p>Your verification code for ' + esc(brand) + ':</p>'
            + '<p style="font-size:30px;font-weight:700;letter-spacing:6px;margin:16px 0">' + esc(msg.code) + '</p><p style="color:#555">It is valid for ' + mins
            + ' minutes. If you did not ask for it, ignore this email.</p></div>',
    };
};
const fromHeader = (v, msg) => { const name = String(v.from_name || msg.brand || '').replace(/["<>\r\n]/g, '').trim(); return name ? '"' + name + '" <' + v.from + '>' : v.from; };

// Retner's public API (app.retner.ai). The template is sent in Meta's own component format: the simple
// body_parameters / button_parameters format of that API does not know the button of an Authentication template.
const RETNER_SEND = 'https://app.retner.ai/api/v1/messages/send-template';

const SENDERS = {
    'whatsapp:retner': async (v, msg) => {
        const components = [{ type: 'body', parameters: [{ type: 'text', text: msg.code }] }];
        if (v.copy_button !== false && v.copy_button !== 'false') components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: msg.code }] });
        const r = await http(RETNER_SEND, {
            method: 'POST', headers: { Authorization: 'Bearer ' + String(v.api_key).replace(/^Bearer\s+/i, '').trim(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ template_name: v.template_name, to: String(msg.to).replace(/\D/g, ''), language_code: v.language || 'en', components }),
        });
        const j = jsonOf(r.text), e = j && j.error;
        if (r.ok && j && j.success === true) return { ok: true, provider: 'retner' };
        // Retner answers { success: false, error: { code, message } }: show that, it says what to fix.
        return { ok: false, provider: 'retner', status: r.status, error: e && e.message ? (e.code ? e.code + ': ' : '') + String(e.message).slice(0, 300) : (r.status ? 'HTTP ' + r.status + ': ' : '') + r.text };
    },
    'whatsapp:meta_cloud': async (v, msg) => {
        const components = [{ type: 'body', parameters: [{ type: 'text', text: msg.code }] }];
        if (v.copy_button !== false && v.copy_button !== 'false') components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: msg.code }] });
        const ver = /^v\d+\.\d+$/.test(v.graph_version) ? v.graph_version : 'v22.0';
        const r = await http('https://graph.facebook.com/' + ver + '/' + encodeURIComponent(v.phone_number_id) + '/messages', {
            method: 'POST', headers: { Authorization: 'Bearer ' + v.access_token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', to: String(msg.to).replace(/\D/g, ''), type: 'template',
                template: { name: v.template_name, language: { code: v.language || 'en' }, components } }),
        });
        return result('meta_cloud', r);
    },
    'sms:trustsignal': async (v, msg) => {
        const vars = varsOf(msg, v);
        const base = safeUrl(v.base_url || 'https://sms.trustsignal.io');
        if (!base) return { ok: false, provider: 'trustsignal', error: 'The API base URL must be a public https address.' };
        const r = await http(base.origin + '/v1/sms/countrycode?api_key=' + encodeURIComponent(v.api_key), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sender_id: v.sender_id, to: [vars.phone], route: v.route, message: vars.message, template_id: v.template_id }),
        });
        return result('trustsignal', r, (x) => { const j = jsonOf(x.text); return !j || j.success !== false; });
    },
    'sms:msg91': async (v, msg) => {
        const vars = varsOf(msg, v);
        const recipient = { mobiles: vars.phone }; recipient[v.variable || 'otp'] = msg.code;
        const r = await http('https://control.msg91.com/api/v5/flow/', {
            method: 'POST', headers: { authkey: v.authkey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ template_id: v.template_id, recipients: [recipient] }),
        });
        return result('msg91', r, (x) => { const j = jsonOf(x.text); return !j || j.type !== 'error'; });
    },
    'sms:twilio': async (v, msg) => {
        const vars = varsOf(msg, v);
        const form = new URLSearchParams({ To: vars.phone_plus, Body: vars.message });
        form.set(/^MG/i.test(v.from) ? 'MessagingServiceSid' : 'From', v.from);
        const r = await http('https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(v.account_sid) + '/Messages.json', {
            method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(v.account_sid + ':' + v.auth_token).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
        });
        return result('twilio', r);
    },
    'email:ses': async (v, msg) => {
        const p = emailParts(msg);
        const region = /^[a-z0-9-]{4,20}$/.test(v.region) ? v.region : 'ap-south-1';
        const host = 'email.' + region + '.amazonaws.com', path = '/v2/email/outbound-emails';
        const body = JSON.stringify({ FromEmailAddress: fromHeader(v, msg), Destination: { ToAddresses: [msg.to] },
            Content: { Simple: { Subject: { Data: p.subject, Charset: 'UTF-8' }, Body: { Text: { Data: p.text, Charset: 'UTF-8' }, Html: { Data: p.html, Charset: 'UTF-8' } } } } });
        const h = sigv4({ method: 'POST', host, path, region, service: 'ses', body, contentType: 'application/json', accessKey: v.access_key_id, secretKey: v.secret_access_key });
        delete h.signature;
        return result('ses', await http('https://' + host + path, { method: 'POST', headers: h, body }));
    },
    'email:resend': async (v, msg) => {
        const p = emailParts(msg);
        const r = await http('https://api.resend.com/emails', {
            method: 'POST', headers: { Authorization: 'Bearer ' + v.api_key, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: fromHeader(v, msg), to: [msg.to], subject: p.subject, text: p.text, html: p.html }),
        });
        return result('resend', r);
    },
};
async function sendCustom(v, msg) {
    const vars = varsOf(Object.assign({}, msg, { email: msg.email || (String(msg.to).includes('@') ? msg.to : '') }), v);
    const url = safeUrl(fill(v.url, vars, encodeURIComponent));
    if (!url) return { ok: false, provider: 'custom', error: 'The request URL must be a public https address.' };
    const headers = {};
    if (v.headers) { const o = jsonOf(v.headers); if (o && typeof o === 'object') for (const k of Object.keys(o)) headers[k] = String(o[k]); }
    const init = { method: v.method === 'GET' ? 'GET' : 'POST', headers };
    if (init.method === 'POST') {
        const type = v.content_type || 'application/json';
        headers['Content-Type'] = headers['Content-Type'] || type;
        init.body = fill(v.body, vars, type === 'application/json' ? jsonSafe : encodeURIComponent);
    }
    return result('custom', await http(url.toString(), init));
}

// msg: { to (E.164 phone or email), code, brand, minutes }. Never throws.
async function send(db, channel, msg, opts = {}) {
    const cfg = opts.cfg || await load(db);
    const r = resolved(cfg, channel);
    if (!r || !r.ready) return { ok: false, provider: r ? r.provider : null, error: r && r.missing.length ? 'Missing: ' + r.missing.join(', ') : 'No ' + channel + ' provider is set up.', unconfigured: true };
    try {
        if (r.provider === 'log' && devAllowed()) { outbox.push({ channel, to: msg.to, code: msg.code, brand: msg.brand, at: Date.now() }); if (outbox.length > 50) outbox.shift(); console.log('[pass dev] ' + channel + ' code for ' + msg.to + ': ' + msg.code); return { ok: true, provider: 'log' }; }
        if (r.provider === 'custom') return await sendCustom(r.values, msg);
        const fn = SENDERS[channel + ':' + r.provider];
        if (!fn) return { ok: false, provider: r.provider, error: 'Unknown provider.' };
        return await fn(r.values, msg);
    } catch (e) {
        return { ok: false, provider: r.provider, error: String(e.message || e).slice(0, 200) };
    }
}
// "Send test" in the master admin: a real message with a sample code; the outcome is kept for the card.
async function test(db, channel, to) {
    const cfg = await load(db);
    const target = clip(to, 200).trim();
    if (channel === 'email' ? !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(target) : !/^\+\d{8,15}$/.test(target)) {
        throw Object.assign(new Error(channel === 'email' ? 'Enter an email address.' : 'Enter the number with country code, like +919999999999.'), { status: 400 });
    }
    const r = await send(db, channel, { to: target, code: '123456', brand: 'Retner Pass test', minutes: 5 }, { cfg });
    if (cfg[channel]) { cfg[channel].last_test = { ok: !!r.ok, at: new Date().toISOString(), error: r.ok ? null : clip(r.error, 300) }; await store(db, cfg); }
    return r;
}

module.exports = { KEY, CHANNELS, DEFAULT_TEXT, load, status, resolved, adminView, saveChannel, saveTest, saveLimits, dailyLimit, noCode, otpOn, DAILY_DEFAULT, testCodeFor, send, test, sigv4, safeUrl, fill, _outbox: outbox, _devAllowed: devAllowed };
