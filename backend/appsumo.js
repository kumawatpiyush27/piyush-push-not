'use strict';
// AppSumo licensing (Licensing v2, https://docs.licensing.appsumo.com/).
//
//   POST /webhooks/appsumo   AppSumo tells us about a license: purchase, activate,
//                            upgrade, downgrade, deactivate, migrate (+ renewed,
//                            past_due: information only). Signed with the private key.
//   GET  /appsumo/redirect   Where the buyer lands after pressing "activate" on
//                            AppSumo (?code=...). We swap the code for the license
//                            key and show how to put it on a store.
//
// A license is put on a store by its owner: the key is entered on the Plan page of
// the store's own dashboard (redeem()). The store then gets the plan of the
// license's tier, marked as set by hand so Shopify billing syncs leave it alone.
// When the license is refunded or replaced the store goes back to Free, unless a
// Shopify subscription is on file.
//
// Keys live in the server config only: env APPSUMO_PRIVATE_KEY / APPSUMO_CLIENT_ID /
// APPSUMO_CLIENT_SECRET, or sealed (secretbox.js) in push_system_state through the
// master admin. They are never sent back to a browser.
const crypto = require('crypto');
const secretbox = require('./secretbox');
const plans = require('./plans');
const entitlements = require('./entitlements');

const CONFIG_KEY = 'appsumo:config';
const MAX_SKEW_MS = 5 * 60 * 1000;
const TOKEN_URL = 'https://appsumo.com/openid/token/';
const LICENSE_URL = 'https://appsumo.com/openid/license_key/';
const TIMEOUT_MS = 10000;
// tier → plan when nothing is saved in the master admin. Tiers above the last one use the last one.
const DEFAULT_TIERS = { 1: 'growth', 2: 'pro', 3: 'pro' };
// Order of events with the same created_at (AppSumo's rule): a deactivate wins over an activate.
const RANK = { purchase: 0, activate: 1, upgrade: 1, downgrade: 1, migrate: 1, deactivate: 2 };
const STATUS_AFTER = { purchase: 'inactive', activate: 'active', upgrade: 'active', downgrade: 'active', deactivate: 'deactivated' };   // migrate keeps the status
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const err = (status, message) => Object.assign(new Error(message), { status, public: true });
const cleanKey = (v) => { const k = String(v === undefined || v === null ? '' : v).trim().toLowerCase(); return KEY_RE.test(k) ? k : null; };
const intOf = (v) => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) < 1e15 ? Math.trunc(n) : null; };
const clip = (v, n) => (v === undefined || v === null ? null : String(v).slice(0, n));

// ------------------------------------------------------------ tables
let tablesReady = null;
function ensureTables(db) {
    if (!tablesReady) {
        tablesReady = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS appsumo_licenses (
                license_key TEXT PRIMARY KEY,
                status TEXT NOT NULL DEFAULT 'inactive',
                tier INTEGER,
                plan_name TEXT,
                unit_quantity INTEGER,
                prev_license_key TEXT,
                next_license_key TEXT,
                parent_license_key TEXT,
                store_id TEXT,
                linked_at TIMESTAMPTZ,
                last_event TEXT,
                last_event_at BIGINT,
                last_rank INTEGER,
                reason TEXT,
                test BOOLEAN NOT NULL DEFAULT FALSE,
                oauth_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS appsumo_licenses_store_idx ON appsumo_licenses (store_id)');
        })().catch((e) => { tablesReady = null; throw e; });
    }
    return tablesReady;
}

// ------------------------------------------------------------ config
let cache = null;   // { at, cfg }
const CACHE_MS = 30000;
async function loadConfig(db, fresh) {
    if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.cfg;
    await ensureTables(db);
    const { rows } = await db.query('SELECT value, updated_at FROM push_system_state WHERE key = $1', [CONFIG_KEY]);
    let v = rows[0] ? rows[0].value : null;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
    const cfg = v && typeof v === 'object' ? v : {};
    cache = { at: Date.now(), cfg };
    return cfg;
}
async function storeConfig(db, cfg) {
    await ensureTables(db);
    await db.query('INSERT INTO push_system_state (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()', [CONFIG_KEY, JSON.stringify(cfg)]);
    cache = null;
}
const ENV = { private_key: 'APPSUMO_PRIVATE_KEY', client_id: 'APPSUMO_CLIENT_ID', client_secret: 'APPSUMO_CLIENT_SECRET' };
// One secret in the clear, for use on the server: env first, then the sealed value.
function secretOf(cfg, name) {
    const fromEnv = String(process.env[ENV[name]] || '').trim();
    if (fromEnv) return fromEnv;
    const v = cfg && cfg[name];
    if (!v) return '';
    return (secretbox.isSealed(v) ? secretbox.open(v) : null) || '';
}
function sourceOf(cfg, name) {
    if (String(process.env[ENV[name]] || '').trim()) return 'env';
    return secretOf(cfg, name) ? 'saved' : null;
}
// The public address AppSumo was given. Fixed to the production host (not APP_URL): the redirect
// address sent with the code swap must match the saved one letter for letter.
function baseUrl() { return String(process.env.APPSUMO_PUBLIC_URL || 'https://push.retner.ai').replace(/\/+$/, ''); }
function redirectUrl(cfg) { return String(process.env.APPSUMO_REDIRECT_URL || (cfg && cfg.redirect_url) || baseUrl() + '/appsumo/redirect'); }
function webhookUrl() { return baseUrl() + '/webhooks/appsumo'; }

function tiersOf(cfg) {
    const out = {};
    const src = cfg && cfg.tiers && typeof cfg.tiers === 'object' ? cfg.tiers : DEFAULT_TIERS;
    for (const k of Object.keys(src)) {
        const n = intOf(k), p = plans.byKey(String(src[k]));
        if (n !== null && n >= 1 && n <= 50 && p && p.price > 0) out[n] = p.key;
    }
    return Object.keys(out).length ? out : Object.assign({}, DEFAULT_TIERS);
}
// The plan a tier gives: its own entry, else the nearest lower tier, else the lowest one.
function planForTier(cfg, tier) {
    const map = tiersOf(cfg), keys = Object.keys(map).map(Number).sort((a, b) => a - b);
    const t = intOf(tier) || keys[0];
    let pick = keys[0];
    for (const k of keys) if (k <= t) pick = k;
    return plans.byKey(map[pick]);
}

// What the master admin sees: which keys are set (never the keys), the addresses, the tier table.
async function adminView(db) {
    const cfg = await loadConfig(db, true);
    const { rows } = await db.query('SELECT * FROM appsumo_licenses ORDER BY updated_at DESC LIMIT 200');
    return {
        success: true,
        webhook_url: webhookUrl(), redirect_url: redirectUrl(cfg),
        keys: { private_key: sourceOf(cfg, 'private_key'), client_id: sourceOf(cfg, 'client_id'), client_secret: sourceOf(cfg, 'client_secret') },
        tiers: tiersOf(cfg),
        plans: plans.PLANS.filter((p) => p.price > 0).map((p) => ({ key: p.key, name: p.name })),
        licenses: rows.map((r) => Object.assign({}, r, { plan: r.tier === null || r.tier === undefined ? null : planForTier(cfg, r.tier).key })),
    };
}
// Body: { private_key?, client_id?, client_secret?, tiers? }. An empty key field keeps what is saved.
async function saveConfig(db, input) {
    const i = input || {}, cfg = Object.assign({}, await loadConfig(db, true));
    for (const name of Object.keys(ENV)) {
        const v = String(i[name] === undefined || i[name] === null ? '' : i[name]).trim();
        if (!v) continue;
        if (v.length > 500 || /\s/.test(v)) throw err(400, 'That does not look like a key: it has spaces or is too long.');
        cfg[name] = secretbox.seal(v);
    }
    if (i.tiers && typeof i.tiers === 'object') {
        const t = {};
        for (const k of Object.keys(i.tiers)) {
            const n = intOf(k), p = plans.byKey(String(i.tiers[k]));
            if (n === null || n < 1 || n > 50) continue;
            if (!p || !(p.price > 0)) throw err(400, 'Pick a paid plan for tier ' + n + '.');
            t[n] = p.key;
        }
        if (!Object.keys(t).length) throw err(400, 'Add at least one tier.');
        cfg.tiers = t;
    }
    await storeConfig(db, cfg);
    return adminView(db);
}

// ------------------------------------------------------------ webhook
// hex(HMAC-SHA256(private key, timestamp + raw body)), compared in constant time.
function sign(privateKey, timestamp, rawBody) {
    return crypto.createHmac('sha256', String(privateKey)).update(String(timestamp)).update(rawBody).digest('hex');
}
function validSignature(privateKey, timestamp, signature, rawBody, now) {
    if (!privateKey || !rawBody) return false;
    const ts = String(timestamp || '');
    if (!/^\d{10,16}$/.test(ts)) return false;
    if (Math.abs((now || Date.now()) - Number(ts)) > MAX_SKEW_MS) return false;
    const got = String(signature || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(got)) return false;
    const want = sign(privateKey, ts, rawBody);
    return crypto.timingSafeEqual(Buffer.from(got, 'hex'), Buffer.from(want, 'hex'));
}

const getLicense = async (db, key) => (await db.query('SELECT * FROM appsumo_licenses WHERE license_key = $1', [key])).rows[0] || null;

// The plan of a store follows its active licenses (the highest tier wins). With none
// left the store goes back to Free, unless a Shopify subscription is on file.
async function syncStore(db, storeId) {
    const cfg = await loadConfig(db);
    const { rows } = await db.query('SELECT * FROM appsumo_licenses WHERE store_id = $1 ORDER BY linked_at DESC', [storeId]);
    const active = rows.filter((r) => r.status === 'active' && r.test !== true);
    if (active.length) {
        let best = null;
        for (const r of active) { const p = planForTier(cfg, r.tier); if (!best || plans.PLANS.indexOf(p) > plans.PLANS.indexOf(best)) best = p; }
        await entitlements.setPlan(db, storeId, best.key, { manual: true });
        return { plan: best.key };
    }
    await entitlements.ensureColumns(db);
    const cur = (await db.query('SELECT plan_key, billing_subscription_id, plan_manual FROM stores WHERE store_id = $1', [storeId])).rows[0];
    if (!cur) return { plan: null };
    if (cur.billing_subscription_id) return { plan: cur.plan_key, kept: 'shopify' };
    await entitlements.setPlan(db, storeId, 'free');
    return { plan: 'free' };
}

// Applies one verified event. Always safe to repeat: the same event twice changes
// nothing, and an event older than the last one applied to that license is skipped.
// Returns { event, applied, reason? }.
async function applyEvent(db, body) {
    const b = body && typeof body === 'object' ? body : {};
    const event = String(b.event || '').toLowerCase().slice(0, 40);
    const key = cleanKey(b.license_key);
    if (!(event in RANK)) return { event, applied: false, reason: 'information only' };   // renewed, past_due, anything new
    if (!key) throw err(400, 'license_key is missing');
    const at = intOf(b.created_at) !== null ? intOf(b.created_at) : intOf(b.event_timestamp);
    if (at === null) throw err(400, 'created_at is missing');
    const rank = RANK[event], test = b.test === true;
    const prev = cleanKey(b.prev_license_key);
    const replaces = prev && prev !== key ? prev : null;   // a subscription change keeps its key: nothing is replaced
    await ensureTables(db);
    await db.query('INSERT INTO appsumo_licenses (license_key, test) VALUES ($1, $2) ON CONFLICT (license_key) DO NOTHING', [key, test]);
    // AppSumo's checks replay the same fixed test keys run after run, and their timestamps need not
    // move forward between runs: a test license takes every test event in the order it arrives.
    if (test) await db.query('UPDATE appsumo_licenses SET last_event_at = NULL, last_rank = NULL WHERE license_key = $1 AND test = TRUE', [key]);
    const { rows } = await db.query(
        `UPDATE appsumo_licenses SET status = COALESCE($2, status), tier = COALESCE($3, tier), plan_name = COALESCE($4, plan_name), unit_quantity = COALESCE($5, unit_quantity),
            prev_license_key = COALESCE($6, prev_license_key), parent_license_key = COALESCE($7, parent_license_key), last_event = $8, last_event_at = $9, last_rank = $10, reason = $11, updated_at = NOW()
         WHERE license_key = $1 AND (last_event_at IS NULL OR last_event_at < $9 OR (last_event_at = $9 AND last_rank <= $10)) RETURNING *`,
        [key, STATUS_AFTER[event] || null, intOf(b.tier), clip(b.partner_plan_name, 200), intOf(b.unit_quantity), replaces, cleanKey(b.parent_license_key), event, at, rank,
            clip(b.extra && typeof b.extra === 'object' ? b.extra.reason : null, 300)]);
    let lic = rows[0];
    if (!lic) return { event, applied: false, reason: 'older than the last event applied' };
    const touched = new Set();
    if (replaces) {
        // The new key takes the old key's place: the old key is closed and the store it was on moves over.
        const old = await getLicense(db, replaces);
        if (old) {
            await db.query(`UPDATE appsumo_licenses SET next_license_key = $2, store_id = NULL, status = 'deactivated', updated_at = NOW() WHERE license_key = $1`, [replaces, key]);
            if (old.store_id) {
                touched.add(old.store_id);
                if (!lic.store_id) lic = (await link(db, key, old.store_id)) || lic;
            }
        }
    }
    if (lic.store_id) touched.add(lic.store_id);
    for (const storeId of touched) await syncStore(db, storeId);
    return { event, applied: true, license: lic };
}

// Puts a license on a store, only when it is on none. Returns the row, or null.
async function link(db, key, storeId) {
    const { rows } = await db.query(
        `UPDATE appsumo_licenses SET store_id = $2, linked_at = NOW(), updated_at = NOW() WHERE license_key = $1 AND store_id IS NULL AND status <> 'deactivated' AND test = FALSE RETURNING *`,
        [key, storeId]);
    return rows[0] || null;
}

// The whole webhook: { status, body } for the route. `raw` is the request body as received.
async function handleWebhook(db, { raw, timestamp, signature, now }) {
    let cfg;
    try { cfg = await loadConfig(db); } catch (e) { console.error('AppSumo webhook: config not readable:', e.message); return { status: 500, body: { success: false, error: 'Try again' } }; }
    const privateKey = secretOf(cfg, 'private_key');
    if (!privateKey) { console.error('AppSumo webhook: the private key is not set'); return { status: 401, body: { success: false, error: 'Not configured' } }; }
    if (!Buffer.isBuffer(raw) || !validSignature(privateKey, timestamp, signature, raw, now)) return { status: 401, body: { success: false, error: 'Bad signature' } };
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch (e) { return { status: 400, body: { success: false, error: 'Send valid JSON' } }; }
    try {
        const r = await applyEvent(db, body);
        return { status: 200, body: { success: true, event: r.event } };
    } catch (e) {
        if (e && e.public) return { status: e.status || 400, body: { success: false, error: e.message } };
        console.error('AppSumo webhook error:', e && e.message);
        return { status: 500, body: { success: false, error: 'Try again' } };   // AppSumo sends it again
    }
}

// ------------------------------------------------------------ the store's side
const maskKey = (k) => String(k).slice(0, 8) + '-…-' + String(k).slice(-4);
function publicLicense(cfg, r) {
    const p = planForTier(cfg, r.tier);
    return { license: maskKey(r.license_key), status: r.status, tier: r.tier, plan: p.key, plan_name: p.name, deal_plan: r.plan_name || null, linked_at: r.linked_at };
}
async function forStore(db, storeId) {
    await ensureTables(db);
    const cfg = await loadConfig(db);
    const { rows } = await db.query('SELECT * FROM appsumo_licenses WHERE store_id = $1 ORDER BY linked_at DESC', [storeId]);
    return { success: true, licenses: rows.map((r) => publicLicense(cfg, r)) };
}
// The store owner enters the license key on the Plan page.
async function redeem(db, storeId, input) {
    const key = cleanKey(input);
    if (!key) throw err(400, 'That is not a complete license key. Copy it again from AppSumo: it looks like 1a2b3c4d-1234-1234-1234-1a2b3c4d5e6f.');
    await ensureTables(db);
    const lic = await getLicense(db, key);
    if (!lic || lic.test === true) throw err(404, 'We do not know this license key. Check it, or press the activate button of Retner SmartPush on AppSumo once more and try again.');
    if (lic.status === 'deactivated') throw err(410, lic.next_license_key ? 'This license was replaced by a newer one. Use the new license key from AppSumo.' : 'This license is no longer active on AppSumo (refunded or cancelled).');
    if (lic.store_id && lic.store_id !== storeId) throw err(409, 'This license is already in use on another store. Write to us to move it.');
    if (lic.status !== 'active') throw err(409, 'This license is not activated yet. Press the activate button of Retner SmartPush on AppSumo, then try again.');
    if (!lic.store_id && !(await link(db, key, storeId))) throw err(409, 'This license could not be applied. Try again.');
    const r = await syncStore(db, storeId);
    const cfg = await loadConfig(db);
    return Object.assign({ plan: r.plan, plan_name: (plans.byKey(r.plan) || {}).name || r.plan }, await forStore(db, storeId), { applied: publicLicense(cfg, Object.assign({}, lic, { store_id: storeId })) });
}

// Team actions from the master admin: take a license off its store, or put it on one.
async function unlink(db, input) {
    const key = cleanKey(input);
    if (!key) throw err(400, 'Pick a license.');
    const lic = await getLicense(db, key);
    if (!lic) throw err(404, 'License not found');
    await db.query('UPDATE appsumo_licenses SET store_id = NULL, linked_at = NULL, updated_at = NOW() WHERE license_key = $1', [key]);
    if (lic.store_id) await syncStore(db, lic.store_id);
    return adminView(db);
}
async function linkByTeam(db, input, storeId) {
    const key = cleanKey(input), store = String(storeId || '').trim().toLowerCase().replace(/\.myshopify\.com$/, '');
    if (!key || !store) throw err(400, 'Pick a license and a store.');
    const found = await db.query('SELECT 1 FROM stores WHERE store_id = $1', [store]);
    if (!found.rowCount) throw err(404, 'Store not found');
    const lic = await getLicense(db, key);
    if (!lic) throw err(404, 'License not found');
    if (lic.store_id && lic.store_id !== store) throw err(409, 'This license is on another store. Take it off that store first.');
    if (!lic.store_id && !(await link(db, key, store))) throw err(409, 'Only an active, real license can be put on a store.');
    await syncStore(db, store);
    return adminView(db);
}

// State of a test license (the ones AppSumo's checks send, `test: true`), so a
// conformance run can be compared with what was saved. Real licenses: null.
async function testState(db, input) {
    const key = cleanKey(input);
    if (!key) return null;
    await ensureTables(db);
    const lic = await getLicense(db, key);
    if (!lic || lic.test !== true) return null;
    return { license_key: lic.license_key, status: lic.status, tier: lic.tier, last_event: lic.last_event, last_event_at: lic.last_event_at === null || lic.last_event_at === undefined ? null : Number(lic.last_event_at), prev_license_key: lic.prev_license_key, next_license_key: lic.next_license_key, test: true };
}

// ------------------------------------------------------------ OAuth redirect
async function http(fetchImpl, url, init) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
        const res = await fetchImpl(url, Object.assign({ signal: ctl.signal }, init || {}));
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
        return { status: res.status, json };
    } finally { clearTimeout(timer); }
}
// Swaps the code AppSumo put on the redirect for the buyer's license key.
// Returns { state: 'ok', license_key, status } or { state: 'not_configured' | 'bad_code' | 'unreachable' }.
async function exchange(db, code, { fetch: fetchImpl = globalThis.fetch } = {}) {
    const c = String(code || '');
    if (!/^[A-Za-z0-9._~-]{6,300}$/.test(c)) return { state: 'bad_code' };
    const cfg = await loadConfig(db);
    const clientId = secretOf(cfg, 'client_id'), clientSecret = secretOf(cfg, 'client_secret');
    if (!clientId || !clientSecret) { console.error('AppSumo redirect: client id / secret are not set'); return { state: 'not_configured' }; }
    try {
        const tok = await http(fetchImpl, TOKEN_URL, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code: c, redirect_uri: redirectUrl(cfg), grant_type: 'authorization_code' }),
        });
        const accessToken = tok.json && typeof tok.json.access_token === 'string' ? tok.json.access_token : '';
        if (tok.status < 200 || tok.status >= 300 || !accessToken) { console.error('AppSumo redirect: token swap refused, HTTP', tok.status); return { state: 'bad_code' }; }
        const got = await http(fetchImpl, LICENSE_URL + '?access_token=' + encodeURIComponent(accessToken), { method: 'GET', headers: { Accept: 'application/json' } });
        const key = cleanKey(got.json && got.json.license_key);
        if (got.status < 200 || got.status >= 300 || !key) { console.error('AppSumo redirect: license not readable, HTTP', got.status); return { state: 'bad_code' }; }
        // Only a license AppSumo already told us about (the activate event comes before this visit) is
        // stamped. No row is made here: licenses enter the table through signed events alone.
        await ensureTables(db);
        await db.query('UPDATE appsumo_licenses SET oauth_at = NOW(), updated_at = NOW() WHERE license_key = $1', [key]);
        const lic = await getLicense(db, key);
        return { state: 'ok', license_key: key, status: (lic && lic.status) || String(got.json.status || 'inactive'), test: !!(lic && lic.test === true), store_id: lic ? lic.store_id : null };
    } catch (e) {
        console.error('AppSumo redirect error:', e && e.message);
        return { state: 'unreachable' };
    }
}

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function listingUrl() { return String(process.env.APP_LISTING_URL || plans.reviewUrl().replace(/\/reviews\/?$/, '')); }
// The page the buyer sees. `result` is what exchange() returned, or null for a plain visit.
function page(result) {
    const r = result || null;
    let lead, box = '';
    if (r && r.state === 'ok') {
        lead = r.store_id ? 'This license is already on your store. Nothing more to do.' : 'Your AppSumo license is ready. Two steps put it on your Shopify store.';
        box = `<div class="key"><span>Your license key</span><code id="k">${esc(r.license_key)}</code><button type="button" id="copy">Copy</button></div>`;
    } else if (r && r.state === 'bad_code') lead = 'This link was already used or has expired. Open AppSumo → Products → Retner SmartPush and press the activate button again. If your license is already activated, your license key is on that AppSumo page: follow the two steps below.';
    else if (r && (r.state === 'not_configured' || r.state === 'unreachable')) lead = 'We could not read your license from AppSumo just now. Please try the activate button again in a few minutes. Your purchase is safe.';
    else lead = 'Bought Retner SmartPush on AppSumo? Press the activate button on your AppSumo product page, then follow the two steps below.';
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Retner SmartPush · AppSumo</title>
<style>
*{box-sizing:border-box}body{margin:0;font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background:#F6F4EF;color:#1C1C1C}
main{max-width:560px;margin:0 auto;padding:48px 20px}
.card{background:#fff;border:1px solid #E7E2D8;border-radius:16px;padding:28px}
img{height:28px;width:auto;display:block;margin-bottom:22px}
h1{font-size:24px;line-height:1.25;margin:0 0 10px}p{margin:0 0 16px;color:#4A4A4A}
.key{background:#F6F4EF;border:1px solid #E7E2D8;border-radius:12px;padding:14px;margin:0 0 20px;display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.key span{flex:1 0 100%;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#6B6B6B}
.key code{flex:1 1 220px;font:15px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
button{font:inherit;font-weight:600;border:0;border-radius:10px;background:#1C1C1C;color:#fff;padding:9px 16px;cursor:pointer}
ol{margin:0 0 18px;padding-left:20px}li{margin:0 0 10px}a{color:#1C1C1C;font-weight:600}
small{display:block;color:#6B6B6B;font-size:13px}
</style></head><body><main><div class="card">
<img src="/retner-wordmark.png" alt="Retner" width="112" height="28">
<h1>Retner SmartPush × AppSumo</h1>
<p>${esc(lead)}</p>
${box}
<ol>
<li>Install <a href="${esc(listingUrl())}" target="_blank" rel="noopener">Retner SmartPush</a> on your Shopify store (skip this if it is already installed).</li>
<li>Open the app in your Shopify admin, press <b>Go to Full Dashboard</b>, open <b>Plan &amp; billing</b>, and enter your license key under <b>AppSumo license</b>.</li>
</ol>
<small>Need help? Write to ${esc(plans.contactEmail())}.</small>
</div></main>
<script>(function(){var b=document.getElementById('copy'),k=document.getElementById('k');if(!b||!k)return;b.addEventListener('click',function(){var t=k.textContent;function done(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1600)}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(done,function(){})}else{var r=document.createRange();r.selectNodeContents(k);var s=getSelection();s.removeAllRanges();s.addRange(r);try{document.execCommand('copy');done()}catch(e){}}})})();</script>
</body></html>`;
}

module.exports = {
    ensureTables, loadConfig, saveConfig, adminView, secretOf, tiersOf, planForTier, webhookUrl, redirectUrl,
    sign, validSignature, applyEvent, handleWebhook, syncStore,
    forStore, redeem, unlink, linkByTeam, testState, exchange, page,
    DEFAULT_TIERS, MAX_SKEW_MS, _resetCache: () => { cache = null; },
};
