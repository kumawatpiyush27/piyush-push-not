'use strict';
// Retner Pass: shoppers log in on the storefront with a one-time code sent to their
// phone. A verified phone is a proven identity, so the browser's visitor history
// joins that contact, and the shopper gets a session for the account page
// (profile, addresses and orders; the Shopify side lives in the Shopify app).
//
// The code is the only proof of who is asking, so: codes are stored hashed, live
// 5 minutes, allow 5 tries, and sending is limited per number, per IP and per store.
//
// While the team keeps login codes (OTP) switched off, which is the default, login runs without a code
// (quickLogin): the typed number is saved as a lead and the browser remembers the shopper,
// but there is no session, so nothing about a contact, their orders or addresses is shown.
const crypto = require('crypto');
const profiles = require('./profiles');
const visitors = require('./visitors');
const providers = require('./pass-providers');
const rl = require('./rateLimit');

const OTP_TTL_MS = 5 * 60000;
const RESEND_MS = 30000;
const MAX_TRIES = 5;
const LOGIN_CHANNELS = ['whatsapp', 'sms'];
const EVENT_KEEP_DAYS = 400;

const Q_STATE_GET = 'SELECT value, updated_at FROM push_system_state WHERE key = $1';
const Q_STATE_PUT = 'INSERT INTO push_system_state (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()';
const Q_OTP_GET = 'SELECT code_hash, expires_at, attempts, last_sent_at, via, profile_id FROM pass_otps WHERE store_id = $1 AND target = $2 AND purpose = $3';
const Q_OTP_PUT = 'INSERT INTO pass_otps (store_id, target, purpose, code_hash, expires_at, attempts, last_sent_at, via, profile_id) VALUES ($1, $2, $3, $4, $5, 0, NOW(), $6, $7) ON CONFLICT (store_id, target, purpose) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, attempts = 0, last_sent_at = NOW(), via = EXCLUDED.via, profile_id = EXCLUDED.profile_id';
const Q_OTP_TRY = 'UPDATE pass_otps SET attempts = attempts + 1 WHERE store_id = $1 AND target = $2 AND purpose = $3 RETURNING attempts';
const Q_OTP_BURN = 'UPDATE pass_otps SET expires_at = NOW() WHERE store_id = $1 AND target = $2 AND purpose = $3';
const Q_OTP_PURGE = 'DELETE FROM pass_otps WHERE expires_at < $1';
const Q_SES_NEW = 'INSERT INTO pass_sessions (token_hash, store_id, profile_id, phone, vid, user_agent, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)';
const Q_SES_GET = 'SELECT token_hash, store_id, profile_id, phone, vid, customer_id, created_at, last_seen_at, expires_at FROM pass_sessions WHERE token_hash = $1 AND store_id = $2 AND revoked_at IS NULL AND expires_at > NOW()';
const Q_SES_TOUCH = 'UPDATE pass_sessions SET last_seen_at = NOW() WHERE token_hash = $1';
const Q_SES_REVOKE = 'UPDATE pass_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND store_id = $2';
const Q_SES_CUSTOMER = 'UPDATE pass_sessions SET customer_id = $3 WHERE token_hash = $1 AND store_id = $2';
const Q_SES_PURGE = 'DELETE FROM pass_sessions WHERE expires_at < $1';
const Q_SES_HISTORY = 'SELECT created_at, last_seen_at, expires_at, revoked_at, user_agent FROM pass_sessions WHERE store_id = $1 AND profile_id = $2 ORDER BY created_at DESC LIMIT 50';
const Q_EV_ADD = 'INSERT INTO pass_events (id, store_id, kind, via, profile_id, target_hash) VALUES ($1, $2, $3, $4, $5, $6)';
const Q_EV_HAS = 'SELECT 1 AS ok FROM pass_events WHERE store_id = $1 AND profile_id = $2 AND kind = $3 AND target_hash = $4 LIMIT 1';
const Q_EV_RANGE = 'SELECT kind, via, profile_id, at FROM pass_events WHERE store_id = $1 AND at >= $2 ORDER BY at DESC LIMIT 20000';
const Q_EV_PURGE = 'DELETE FROM pass_events WHERE at < $1';
// Counters with no personal data: how many shoppers saw the popup, per store and day.
const Q_DAY_ADD = 'INSERT INTO pass_daily (store_id, day, kind, n) VALUES ($1, $2, $3, 1) ON CONFLICT (store_id, day, kind) DO UPDATE SET n = pass_daily.n + 1';
const Q_DAY_RANGE = 'SELECT day, kind, n FROM pass_daily WHERE store_id = $1 AND day >= $2';
const Q_DAY_PURGE = 'DELETE FROM pass_daily WHERE day < $1';
// Shoppers whose login was used again at least 12 hours after they logged in.
const Q_SES_BACK = "SELECT DISTINCT profile_id FROM pass_sessions WHERE store_id = $1 AND last_seen_at >= $2 AND last_seen_at >= created_at + INTERVAL '12 hours' LIMIT 20000";
const Q_PROFILE = 'SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2';
const Q_STORE = 'SELECT store_name, logo_url, store_email, direct_prompt_enabled FROM stores WHERE store_id = $1';   // same statement as the settings page: name and logo saved from Shopify
const Q_NAME = 'UPDATE push_profiles SET first_name = $3, last_name = $4, updated_at = NOW() WHERE id = $1 AND store_id = $2';
const Q_EMAIL = 'UPDATE push_profiles SET email = $3, updated_at = NOW() WHERE id = $1 AND store_id = $2';

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS pass_otps (
                store_id TEXT NOT NULL, target TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0, last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), via TEXT, profile_id INTEGER,
                PRIMARY KEY (store_id, target, purpose))`);
            await db.query(`CREATE TABLE IF NOT EXISTS pass_sessions (
                token_hash TEXT PRIMARY KEY, store_id TEXT NOT NULL, profile_id INTEGER NOT NULL, phone TEXT, vid TEXT, user_agent TEXT, customer_id TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ)`);
            await db.query('CREATE INDEX IF NOT EXISTS pass_sessions_profile_idx ON pass_sessions (store_id, profile_id)');
            await db.query(`CREATE TABLE IF NOT EXISTS pass_events (
                id TEXT PRIMARY KEY, store_id TEXT NOT NULL, kind TEXT NOT NULL, via TEXT, profile_id INTEGER, target_hash TEXT, at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS pass_events_store_at_idx ON pass_events (store_id, at)');
            await db.query('CREATE INDEX IF NOT EXISTS pass_events_profile_idx ON pass_events (store_id, profile_id, kind)');
            await db.query('CREATE TABLE IF NOT EXISTS pass_daily (store_id TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (store_id, day, kind))');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

const fail = (status, message, extra) => Object.assign(new Error(message), { status, public: true }, extra || {});
const clip = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const secret = () => process.env.SESSION_SECRET || process.env.SHOPIFY_API_SECRET || '';
const codeHash = (storeId, target, purpose, code) => crypto.createHmac('sha256', secret()).update([storeId, target, purpose, code].join('|')).digest('hex');
const sameHash = (a, b) => { const x = Buffer.from(String(a), 'hex'), y = Buffer.from(String(b), 'hex'); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); };
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const maskPhone = (p) => (p ? p.slice(0, 3) + '•••••' + p.slice(-3) : '');
const maskEmail = (e) => { const [a, b] = String(e || '').split('@'); return a && b ? a.slice(0, 2) + '•••@' + b : ''; };
const jsonOf = (v) => { if (typeof v === 'string') { try { return JSON.parse(v); } catch (e) { return null; } } return v && typeof v === 'object' ? v : null; };

// ------------------------------------------------------------ settings (per store)
const DEFAULTS = {
    enabled: false,
    replace_icon: false,         // take over the theme's account icon and links (the merchant turns it on)
    icon_style: 'retner',        // which icon is drawn there
    brand_name: '',
    accent: '#111827',
    title: 'Log in or sign up',
    subtitle: 'Enter your mobile number. We will send you a code.',
    channels: ['whatsapp', 'sms'],   // tried in this order
    country: 'IN',
    consent_show: true,
    consent_checked: false,
    consent_text: 'Send me offers and order updates on WhatsApp and SMS.',
    after_login: 'account',      // 'account' = open the account page, 'stay' = stay on the page
    session_days: 30,
    // The look of the popup (the storefront script and the dashboard preview draw these).
    design: 'classic',           // classic | glass | midnight | split | corner | offer | perks
    backdrop: 'blur',            // behind the popup: blur (frosted glass) | dim | clear
    logo_url: '',                // the merchant's own logo for the popup
    use_store_logo: true,        // no logo of their own: use the store's logo from Shopify
    image_url: '',               // the picture side of "split", the top of "banner"
    image_fit: 'cover',          // banner: cover = fills the top (edges may be cropped) | whole = the whole picture, nothing cropped
    side_title: 'Your account, one tap away',   // the headline of split, offer and perks
    side_text: 'Log in to track your orders and check out faster.',   // the line under the headline of "offer"
    perks: ['Track your orders', 'Save your addresses', 'Log in without a password'],
    button_text: 'Continue',
    ask_name: false,             // a name field above the number
    dial_show: 'code',           // the country list next to the number shows: code "+91" | country "IN" | both "+91 IN"
    policy_links: false,         // "T&C | Privacy" under the form (the store's own policy pages)
    welcome_back: false,         // greet a shopper who logged in on this device before: "Continue as +91 ......1209"
    welcome_title: 'Welcome back',
    welcome_guest: 'valued customer',   // used in place of the name when we do not know it: "Welcome back, valued customer"
    auto_show: false,            // open the popup by itself for shoppers who are not logged in
    auto_delay: 5,               // seconds after the page opens
    auto_days: 1,                // closed without logging in: show it again after this many days
    custom_html: '',             // the merchant's own HTML around the fields ({{form}})
    use_custom: true,            // false = the HTML stays saved, but a ready-made popup shows (the merchant picked one)
    custom_css: '',
};
const HEX = /^#[0-9a-f]{6}$/i;
const DESIGNS = ['classic', 'glass', 'midnight', 'split', 'corner', 'offer', 'perks', 'banner'];
const SIDE_DESIGNS = ['split', 'offer', 'perks'];   // these show the headline (and the benefits or the line under it)
const BACKDROPS = ['blur', 'dim', 'clear'];
// The account icon in the store header: 'retner' = person with the bolt, 'person' = a plain person outline.
const ICON_STYLES = ['retner', 'person'];
const DIAL_SHOW = ['code', 'country', 'both'];
const HTML_MAX = 6000, CSS_MAX = 6000;
// https picture links only (a link that starts with // is read as https).
function cleanUrl(v) {
    let u = String(v === null || v === undefined ? '' : v).trim();
    if (/^\/\/[^/]/.test(u)) u = 'https:' + u;
    return /^https:\/\/[^\s"'<>\\`]{4,480}$/i.test(u) ? u : '';
}
function cleanCss(v) {
    return String(v === null || v === undefined ? '' : v).replace(/\u0000/g, '').replace(/<\/?style[^>]*>/gi, '').replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, '(')
        .replace(/(javascript|vbscript)\s*:/gi, '').replace(/(behavior|-moz-binding)\s*:/gi, 'x:').trim().slice(0, CSS_MAX);
}
// A first pass only: the storefront script rebuilds the HTML from an allow-list of tags before it is shown
// (popSafeHtml in retner-pass.js). This keeps scripts and event handlers out of what is stored.
function cleanHtml(v) {
    let s = String(v === null || v === undefined ? '' : v).replace(/\u0000/g, '').slice(0, HTML_MAX * 3), before;
    for (let i = 0; i < 6 && s !== before; i++) {
        before = s;
        s = s.replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<(script|iframe|object|embed|template|noscript|textarea|select|svg|math|title|head)\b[\s\S]*?<\/\1\s*>/gi, '')
            .replace(/<\/?(script|iframe|frame|frameset|object|embed|applet|template|noscript|textarea|select|option|button|input|form|svg|math|link|meta|base|html|head|body|title)\b[^>]*>?/gi, '')
            .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]*)/gi, '')
            .replace(/(javascript|vbscript)\s*:/gi, '');
    }
    return s.trim().slice(0, HTML_MAX);
}
function cleanSettings(input, base) {
    const s = Object.assign({}, DEFAULTS, base || {}), i = input || {};
    const bool = (k) => { if (i[k] !== undefined) s[k] = i[k] === true || i[k] === 'true'; };
    ['enabled', 'replace_icon', 'consent_show', 'consent_checked', 'ask_name', 'policy_links', 'welcome_back', 'auto_show', 'use_store_logo', 'use_custom'].forEach(bool);
    const whole = (k, min, max) => { if (i[k] !== undefined) { const n = parseInt(i[k], 10); s[k] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : DEFAULTS[k]; } };
    whole('auto_delay', 0, 60); whole('auto_days', 1, 30);
    if (i.button_text !== undefined) s.button_text = clip(String(i.button_text), 24) || DEFAULTS.button_text;
    if (i.welcome_title !== undefined) s.welcome_title = clip(String(i.welcome_title), 40) || DEFAULTS.welcome_title;
    if (i.welcome_guest !== undefined) s.welcome_guest = clip(String(i.welcome_guest), 40);   // empty = only the heading
    if (i.side_text !== undefined) s.side_text = clip(String(i.side_text), 90);
    if (i.brand_name !== undefined) s.brand_name = clip(String(i.brand_name), 40);
    if (i.accent !== undefined && HEX.test(i.accent)) s.accent = i.accent.toLowerCase();
    if (i.title !== undefined) s.title = clip(String(i.title), 60) || DEFAULTS.title;
    if (i.subtitle !== undefined) s.subtitle = clip(String(i.subtitle), 140);
    if (i.consent_text !== undefined) s.consent_text = clip(String(i.consent_text), 200) || DEFAULTS.consent_text;
    if (Array.isArray(i.channels)) { const c = i.channels.filter((x, n, a) => LOGIN_CHANNELS.indexOf(x) !== -1 && a.indexOf(x) === n); if (c.length) s.channels = c; }
    if (i.country !== undefined && /^[A-Za-z]{2}$/.test(i.country)) s.country = i.country.toUpperCase();
    if (i.after_login !== undefined) s.after_login = i.after_login === 'stay' ? 'stay' : 'account';
    if (i.session_days !== undefined) s.session_days = Math.min(90, Math.max(1, parseInt(i.session_days, 10) || DEFAULTS.session_days));
    if (i.icon_style !== undefined && ICON_STYLES.indexOf(i.icon_style) !== -1) s.icon_style = i.icon_style;
    if (ICON_STYLES.indexOf(s.icon_style) === -1) s.icon_style = DEFAULTS.icon_style;
    if (i.design !== undefined && DESIGNS.indexOf(i.design) !== -1) s.design = i.design;
    if (i.backdrop !== undefined && BACKDROPS.indexOf(i.backdrop) !== -1) s.backdrop = i.backdrop;
    if (i.dial_show !== undefined && DIAL_SHOW.indexOf(i.dial_show) !== -1) s.dial_show = i.dial_show;
    if (i.logo_url !== undefined) s.logo_url = cleanUrl(i.logo_url);
    if (i.image_url !== undefined) s.image_url = cleanUrl(i.image_url);
    if (i.image_fit !== undefined) s.image_fit = i.image_fit === 'whole' ? 'whole' : 'cover';
    if (i.side_title !== undefined) s.side_title = clip(String(i.side_title), 60);
    if (Array.isArray(i.perks)) s.perks = i.perks.map((x) => clip(String(x === null || x === undefined ? '' : x), 60)).filter(Boolean).slice(0, 3);
    if (!Array.isArray(s.perks)) s.perks = DEFAULTS.perks.slice();
    if (i.custom_html !== undefined) s.custom_html = cleanHtml(i.custom_html);
    if (i.custom_css !== undefined) s.custom_css = cleanCss(i.custom_css);
    if (!s.custom_html) s.use_custom = true;   // nothing saved to switch off
    return s;
}
async function getSettings(db, storeId) {
    const { rows } = await db.query(Q_STATE_GET, ['pass:' + storeId]);
    return cleanSettings(rows[0] ? jsonOf(rows[0].value) : null);
}
async function saveSettings(db, storeId, input) {
    const next = cleanSettings(input, await getSettings(db, storeId));
    await db.query(Q_STATE_PUT, ['pass:' + storeId, JSON.stringify(next)]);
    return next;
}
// Which login channels can really deliver for this store right now.
function liveChannels(settings, live) { return settings.channels.filter((c) => live[c]); }
// Login can be shown on the store when a code can be sent, or when the Retner team has set the reviewer
// test number (then only that number can log in until a channel is connected).
// No channel yet, and the team allows it: shoppers log in with just their number.
function noCode(settings, live) { return !!(live && live.open); }
function canRun(settings, live) { return liveChannels(settings, live || {}).length > 0 || !!(live && (live.test || live.open)); }
// The store's name and logo as saved from Shopify, used where the merchant typed none.
async function storeInfo(db, storeId) {
    try { const { rows } = await db.query(Q_STORE, [storeId]); const r = rows[0] || {}; return { name: clip(String(r.store_name || ''), 40), logo: cleanUrl(r.logo_url || '') }; }
    catch (e) { return { name: '', logo: '' }; }
}
// What the storefront script may know.
function storefrontConfig(settings, live) {
    const channels = liveChannels(settings, live || {}), side = SIDE_DESIGNS.indexOf(settings.design) !== -1;
    return { enabled: !!settings.enabled && canRun(settings, live), replace_icon: !!settings.replace_icon, icon: settings.icon_style === 'person' ? 'person' : undefined, accent: settings.accent, title: settings.title, subtitle: settings.subtitle,
        channels, country: settings.country, consent: settings.consent_show ? { text: settings.consent_text, checked: !!settings.consent_checked } : null, after_login: settings.after_login,
        no_code: noCode(settings, live) || undefined, shop_logo: settings.use_store_logo === false ? false : undefined,
        // No email sender connected: a code cannot be emailed, so the account page does not offer "Add your email".
        email_code: live && live.email ? undefined : false,
        design: settings.design, backdrop: settings.backdrop, logo: settings.logo_url || undefined, image: settings.design === 'split' || settings.design === 'banner' ? settings.image_url || undefined : undefined,
        fit: settings.design === 'banner' && settings.image_url && settings.image_fit === 'whole' ? 'whole' : undefined,
        side_title: side ? settings.side_title : undefined, side_text: settings.design === 'offer' ? settings.side_text || undefined : undefined,
        perks: settings.design === 'split' || settings.design === 'perks' ? settings.perks : undefined,
        button: settings.button_text !== DEFAULTS.button_text ? settings.button_text : undefined, ask_name: settings.ask_name || undefined, policies: settings.policy_links || undefined,
        dial: settings.dial_show && settings.dial_show !== DEFAULTS.dial_show ? settings.dial_show : undefined,
        welcome: settings.welcome_back ? { title: settings.welcome_title, guest: settings.welcome_guest || undefined } : undefined,
        auto: settings.auto_show ? { delay: settings.auto_delay, days: settings.auto_days } : undefined,
        html: (settings.use_custom !== false && settings.custom_html) || undefined, css: settings.custom_css || undefined };
}
// Whether the Shopify app has been given access to customers and orders (it writes this key).
async function shopifyAccess(db, storeId) {
    const { rows } = await db.query(Q_STATE_GET, ['pass:shopify:' + storeId]);
    const v = rows[0] ? jsonOf(rows[0].value) : null;
    return { customers: !!(v && v.customers), orders: !!(v && v.orders), error: v && v.error ? String(v.error).slice(0, 200) : null, checked_at: rows[0] ? rows[0].updated_at : null };
}
async function setShopifyAccess(db, storeId, input) {
    const v = { customers: input.customers === true, orders: input.orders === true, error: input.error ? clip(String(input.error), 200) : null };
    await db.query(Q_STATE_PUT, ['pass:shopify:' + storeId, JSON.stringify(v)]);
    return v;
}

async function logEvent(db, storeId, kind, { via, profileId, target } = {}) {
    try { await db.query(Q_EV_ADD, [crypto.randomUUID(), storeId, kind, via || null, profileId || null, target ? sha(storeId + '|' + target).slice(0, 32) : null]); }
    catch (e) { console.error('Pass event error:', e.message); }
}

// The storefront script reports what cannot be seen from here: the popup was shown ("view"), the
// "Welcome back" screen was shown to a shopper who is not logged in ("wb_view"), and a shopper who
// logged in on that device before opened the store again on a later day ("return"). The script sends
// each of them once a day per device. Only a count is kept.
const COUNT_KINDS = ['view', 'wb_view', 'return'];
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
async function countEvent(db, storeId, input) {
    const kind = String((input && input.kind) || '');
    if (COUNT_KINDS.indexOf(kind) === -1) throw fail(400, 'Unknown event.');
    await ensureTables(db);
    const ip = clip(input.ip, 64);
    if (ip && !(await rl.allowShared(db, 'pass:ev:' + storeId + ':' + ip, { windowMs: 600000, max: 60 }))) return { ok: true, counted: false };
    await db.query(Q_DAY_ADD, [storeId, dayOf(input.now || Date.now()), kind]);
    // A logged-in shopper who came back: their login is marked as used again (see Q_SES_BACK).
    if (kind === 'return' && input.token) await sessionOf(db, storeId, input.token).catch(() => null);
    return { ok: true, counted: true };
}

// ------------------------------------------------------------ sessions
function newToken() { return crypto.randomBytes(32).toString('base64url'); }
const TOKEN_RE = /^[A-Za-z0-9_-]{40,50}$/;

async function sessionOf(db, storeId, token) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    await ensureTables(db);
    const hash = sha(token);
    const { rows } = await db.query(Q_SES_GET, [hash, storeId]);
    const s = rows[0];
    if (!s) return null;
    // Contacts can be merged after the login: always answer for the surviving one.
    const profileId = await profiles.canonical(db, s.profile_id);
    if (Date.now() - new Date(s.last_seen_at).getTime() > 3600000) db.query(Q_SES_TOUCH, [hash]).catch(() => {});
    return { hash, storeId, profileId, phone: s.phone, vid: s.vid, customerId: s.customer_id || null, expiresAt: s.expires_at };
}
async function requireSession(db, storeId, token) {
    const s = await sessionOf(db, storeId, token);
    if (!s) throw fail(401, 'Please log in again.', { code: 'session' });
    return s;
}
async function logout(db, storeId, token) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return { ok: true };
    await ensureTables(db);
    await db.query(Q_SES_REVOKE, [sha(token), storeId]);
    return { ok: true };
}

async function profileRow(db, storeId, id) {
    const { rows } = await db.query(Q_PROFILE, [id, storeId]);
    return rows[0] || null;
}
async function emailVerified(db, storeId, profileId, email) {
    if (!email) return false;
    const { rows } = await db.query(Q_EV_HAS, [storeId, profileId, 'email_verified', sha(storeId + '|' + email).slice(0, 32)]);
    return rows.length > 0;
}
// What the account page shows about the shopper (their own data).
async function profileView(db, storeId, session) {
    const p = await profileRow(db, storeId, session.profileId);
    if (!p) throw fail(401, 'Please log in again.', { code: 'session' });
    return {
        first_name: p.first_name || '', last_name: p.last_name || '', name: [p.first_name, p.last_name].filter(Boolean).join(' '),
        phone: p.phone || session.phone || '', email: p.email || '', email_verified: await emailVerified(db, storeId, p.id, p.email),
        customer_id: p.customer_id || session.customerId || null,
    };
}

// Shopify orders that this store's order webhooks tied to the same contact (the order carried their phone or email),
// newest first. The orders may sit on another Shopify customer (one known by email, with the phone only on the address).
// The app shows only those that really carry the phone or the email the shopper has proven.
async function orderIds(db, storeId, session) {
    try {
        const p = await profileRow(db, storeId, session.profileId);
        if (!p) return [];
        const { rows } = await db.query('SELECT order_id, total_price, currency, created_at FROM push_orders WHERE profile_id = $1 ORDER BY created_at DESC LIMIT 20', [p.id]);
        return rows.map((r) => String(r.order_id || '')).filter((id) => /^\d{1,20}$/.test(id));
    } catch (e) { console.error('Pass order ids:', e.message); return []; }
}

// ------------------------------------------------------------ codes
async function limits(db, storeId, target, ip, daily) {
    if (ip && !(await rl.allowShared(db, 'pass:ip:' + storeId + ':' + ip, { windowMs: 600000, max: 20 }))) return 'Too many tries from this network. Please wait a few minutes.';
    if (!(await rl.allowShared(db, 'pass:to:' + storeId + ':' + sha(target).slice(0, 24), { windowMs: 3600000, max: 5 }))) return 'Too many codes were sent to this number. Please try again in an hour.';
    if (!(await rl.allowShared(db, 'pass:store:' + storeId, { windowMs: 86400000, max: daily }))) return 'Login is busy right now. Please try again later.';
    return null;
}

// input: { phone, country, channel?, ip } for a login; { email, token, ip } to verify an email.
async function requestOtp(db, storeId, input) {
    await ensureTables(db);
    const settings = await getSettings(db, storeId);
    if (!settings.enabled) throw fail(403, 'Login is not turned on for this store.');
    const purpose = input.email ? 'email' : 'login';
    let session = null;
    if (purpose === 'email') session = await requireSession(db, storeId, input.token);
    const target = purpose === 'email' ? profiles.normEmail(input.email) : profiles.normPhone(input.phone, clip(input.country, 2) || settings.country);
    if (!target) throw fail(400, purpose === 'email' ? 'Enter a valid email address.' : 'Enter a valid mobile number.');

    const { rows } = await db.query(Q_OTP_GET, [storeId, target, purpose]);
    const wait = rows[0] ? RESEND_MS - (Date.now() - new Date(rows[0].last_sent_at).getTime()) : 0;
    if (wait > 0) throw fail(429, 'Please wait a moment before asking for another code.', { retry_in: Math.ceil(wait / 1000) });
    const cfg = await providers.load(db);
    // Login codes are switched off for every store: the number alone logs the shopper in (quickLogin).
    if (purpose === 'login' && providers.status(cfg).open) throw fail(409, 'No code is needed to log in.', { code: 'no_code' });
    const limited = await limits(db, storeId, target, clip(input.ip, 64), providers.dailyLimit(cfg));
    if (limited) throw fail(429, limited, { retry_in: 600 });

    const live = providers.status(cfg);
    let order = purpose === 'email' ? (live.email ? ['email'] : []) : liveChannels(settings, live);
    if (purpose === 'login' && input.channel && order.indexOf(input.channel) > 0) order = [input.channel].concat(order.filter((c) => c !== input.channel));
    const fixed = purpose === 'login' ? providers.testCodeFor(cfg, target) : null;
    if (!order.length && !fixed) {
        await logEvent(db, storeId, 'otp_failed', { via: 'none', target });
        throw fail(503, purpose === 'email' ? 'Email codes cannot be sent right now.' : 'Login codes cannot be sent right now. Please try again later.');
    }
    const code = fixed || newCode();
    let via = fixed ? 'test' : null;
    for (const ch of fixed ? [] : order) {
        const r = await providers.send(db, ch, { to: target, code, brand: settings.brand_name || (await storeInfo(db, storeId)).name || storeId, minutes: OTP_TTL_MS / 60000 }, { cfg });
        if (r.ok) { via = ch; break; }
        console.error('Pass send failed:', storeId, ch, r.provider, r.error);
        await logEvent(db, storeId, 'otp_failed', { via: ch, target });
    }
    if (!via) throw fail(502, 'We could not send the code. Please try again in a minute.');
    await db.query(Q_OTP_PUT, [storeId, target, purpose, codeHash(storeId, target, purpose, code), new Date(Date.now() + OTP_TTL_MS), via, session ? session.profileId : null]);
    await logEvent(db, storeId, 'otp_sent', { via, target, profileId: session ? session.profileId : null });
    return { ok: true, via, to: purpose === 'email' ? maskEmail(target) : maskPhone(target), expires_in: OTP_TTL_MS / 1000, resend_in: RESEND_MS / 1000,
        other_channels: purpose === 'login' ? order.filter((c) => c !== via) : [] };
}

async function checkCode(db, storeId, target, purpose, code) {
    if (!/^\d{6}$/.test(String(code || ''))) throw fail(400, 'Enter the 6-digit code.');
    const { rows } = await db.query(Q_OTP_GET, [storeId, target, purpose]);
    const row = rows[0];
    if (!row || new Date(row.expires_at).getTime() <= Date.now()) throw fail(400, 'This code has expired. Ask for a new one.', { code: 'expired' });
    // Count the try first, so parallel guesses cannot share one attempt.
    const tried = await db.query(Q_OTP_TRY, [storeId, target, purpose]);
    const attempts = tried.rows[0] ? Number(tried.rows[0].attempts) : MAX_TRIES + 1;
    if (attempts > MAX_TRIES) { await db.query(Q_OTP_BURN, [storeId, target, purpose]); throw fail(429, 'Too many wrong tries. Ask for a new code.', { code: 'expired' }); }
    if (!sameHash(row.code_hash, codeHash(storeId, target, purpose, String(code)))) {
        throw fail(400, attempts >= MAX_TRIES ? 'That code is not right. Ask for a new one.' : 'That code is not right. Check it and try again.', { tries_left: Math.max(0, MAX_TRIES - attempts) });
    }
    await db.query(Q_OTP_BURN, [storeId, target, purpose]);   // a code works once
    return row;
}

// input: { phone, country, code, vid, consent, name, back, ip, userAgent, page }
async function verifyLogin(db, storeId, input) {
    await ensureTables(db);
    const settings = await getSettings(db, storeId);
    if (!settings.enabled) throw fail(403, 'Login is not turned on for this store.');
    const phone = profiles.normPhone(input.phone, clip(input.country, 2) || settings.country);
    if (!phone) throw fail(400, 'Enter a valid mobile number.');
    const row = await checkCode(db, storeId, phone, 'login', input.code);
    const agreed = !!settings.consent_show && (input.consent === true || input.consent === 'true');
    const ident = { phone, source: 'pass', country: settings.country };
    if (agreed) { ident.consent = { whatsapp: true, sms: true }; ident.consentText = settings.consent_text; }
    // The name typed in the popup fills a contact that has none (it never replaces a name).
    const typed = settings.ask_name ? clip(String(input.name || ''), 80).split(/\s+/).filter(Boolean) : [];
    if (typed.length) { ident.firstName = typed[0]; if (typed.length > 1) ident.lastName = typed.slice(1).join(' '); }
    const r = await visitors.identify(db, storeId, input.vid, ident, 'otp_login');
    if (agreed) {
        await profiles.recordConsent(db, storeId, { profileId: r.id, phone, channels: ['whatsapp', 'sms'], status: 'granted', source: 'pass', text: settings.consent_text,
            noticeVersion: 'pass:' + sha(settings.consent_text).slice(0, 12), page: input.page, ip: input.ip, userAgent: input.userAgent }).catch((e) => console.error('Pass consent error:', e.message));
    }
    const token = newToken();
    const expires = new Date(Date.now() + settings.session_days * 86400000);
    await db.query(Q_SES_NEW, [sha(token), storeId, r.id, phone, visitors.validVid(input.vid) ? input.vid : null, clip(input.userAgent, 300) || null, expires]);
    await logEvent(db, storeId, 'login', { via: row.via, profileId: r.id, target: phone });
    if (input.back === true) await logEvent(db, storeId, 'login_back', { via: row.via, profileId: r.id });   // from "Welcome back"
    const session = { profileId: r.id, phone, customerId: null };
    return { ok: true, token, expires_at: expires.toISOString(), profile: await profileView(db, storeId, session), consented: agreed, first_identified: !!r.first, after_login: settings.after_login };
}

// Login without a code. Only while the team keeps login codes (OTP) switched off.
// The number is typed, not proven, so this is a lead (the same rules as the lead popup: a number that
// already belongs to another contact does not join this browser to that contact) and it gives no
// session: nothing about a contact, their orders or addresses can be read with it.
// input: { phone, country, vid, consent, name, back, ip, userAgent, page }
async function quickLogin(db, storeId, input) {
    await ensureTables(db);
    const settings = await getSettings(db, storeId);
    if (!settings.enabled) throw fail(403, 'Login is not turned on for this store.');
    const phone = profiles.normPhone(input.phone, clip(input.country, 2) || settings.country);
    if (!phone) throw fail(400, 'Enter a valid mobile number.');
    const cfg = await providers.load(db);
    // Login codes were switched on a moment ago: a code is needed.
    if (!noCode(settings, providers.status(cfg))) throw fail(409, 'Please log in with a code.', { code: 'code_needed' });
    const ip = clip(input.ip, 64);
    const allowed = (!ip || await rl.allowShared(db, 'pass:qip:' + storeId + ':' + ip, { windowMs: 600000, max: 10 }))
        && (await rl.allowShared(db, 'pass:qto:' + storeId + ':' + sha(phone).slice(0, 24), { windowMs: 3600000, max: 5 }))
        && (await rl.allowShared(db, 'pass:qstore:' + storeId, { windowMs: 60000, max: 600 }));
    if (!allowed) throw fail(429, 'Too many tries. Please wait a few minutes.', { retry_in: 600 });
    const agreed = !!settings.consent_show && (input.consent === true || input.consent === 'true');
    const typed = settings.ask_name ? clip(String(input.name || ''), 80).split(/\s+/).filter(Boolean) : [];
    const vid = visitors.validVid(input.vid) ? input.vid : null;
    const r = await profiles.fromLead(db, storeId, {
        phone, name: typed[0], lastName: typed.length > 1 ? typed.slice(1).join(' ') : undefined, consent: agreed, consentText: settings.consent_text, consentChannels: ['whatsapp', 'sms'],
        noticeVersion: 'pass:' + sha(settings.consent_text).slice(0, 12), preset: 'pass', country: settings.country, page: input.page, ip: input.ip, userAgent: input.userAgent, source: 'pass',
        visitorProfileId: vid ? await visitors.profileOf(db, storeId, vid) : null,
    });
    if (vid) {
        await Promise.resolve(r.weak ? visitors.setHint(db, storeId, vid, r.phone) : visitors.afterResolve(db, storeId, vid, r.id, 'popup_lead'))
            .catch((e) => console.error('Pass quick login link error:', e.message));
    }
    await logEvent(db, storeId, 'login', { via: 'none', profileId: r.id, target: phone });
    if (input.back === true) await logEvent(db, storeId, 'login_back', { via: 'none', profileId: r.id });
    // Only what the shopper typed goes back: never the name or anything else of a contact that has this number.
    return { ok: true, quick: true, first_name: typed[0] || '', consented: r.granted.length > 0 };
}

// input: { token, email, code }: the shopper proves the email address is theirs.
async function verifyEmail(db, storeId, input) {
    await ensureTables(db);
    const session = await requireSession(db, storeId, input.token);
    const email = profiles.normEmail(input.email);
    if (!email) throw fail(400, 'Enter a valid email address.');
    await checkCode(db, storeId, email, 'email', input.code);
    // Both the phone and the email are proven now, so a contact that only had this email joins.
    const r = await profiles.resolve(db, storeId, { phone: session.phone, email, source: 'pass' });
    const p = await profileRow(db, storeId, r.id);
    if (p && p.email !== email) {
        try { await db.query(Q_EMAIL, [r.id, storeId, email]); }
        catch (e) { if (e.code === '23505' || e.code === 11000) throw fail(409, 'This email is already used by another account.'); throw e; }
    }
    await logEvent(db, storeId, 'email_verified', { via: 'email', profileId: r.id, target: email });
    return { ok: true, profile: await profileView(db, storeId, Object.assign({}, session, { profileId: r.id })) };
}

// input: { token, first_name, last_name }
async function updateName(db, storeId, input) {
    const session = await requireSession(db, storeId, input.token);
    const first = clip(String(input.first_name || ''), 80), last = clip(String(input.last_name || ''), 80);
    if (!first) throw fail(400, 'Enter your name.');
    await db.query(Q_NAME, [session.profileId, storeId, first, last || null]);
    return { ok: true, profile: await profileView(db, storeId, session) };
}

// The Shopify app tells us which Shopify customer this login is (found or created by phone).
async function linkCustomer(db, storeId, input) {
    const session = await requireSession(db, storeId, input.token);
    const customerId = /^\d{1,20}$/.test(String(input.customer_id || '')) ? String(input.customer_id) : null;
    if (!customerId) throw fail(400, 'Bad customer id');
    await db.query(Q_SES_CUSTOMER, [session.hash, storeId, customerId]);
    // Name and email of that Shopify customer fill blanks on the contact (never overwrite).
    const ident = { phone: session.phone, customerId, source: 'pass' };
    const email = profiles.normEmail(input.email);
    if (email) ident.email = email;
    if (clip(input.first_name, 80)) { ident.firstName = clip(input.first_name, 80); ident.lastName = clip(input.last_name, 80) || undefined; }
    await profiles.resolve(db, storeId, ident).catch((e) => console.error('Pass customer link error:', e.message));
    return { ok: true };
}

// ------------------------------------------------------------ numbers for the dashboard
async function stats(db, storeId, { days = 30, now = Date.now() } = {}) {
    await ensureTables(db);
    const d = Math.min(90, Math.max(1, parseInt(days, 10) || 30));
    const since = new Date(now - d * 86400000);
    const { rows } = await db.query(Q_EV_RANGE, [storeId, since]);
    const out = { days: d, logins: 0, quick_logins: 0, shoppers: 0, codes_sent: 0, codes_failed: 0, emails_verified: 0, by_channel: {}, daily: [],
        popup_views: 0, welcome_views: 0, not_logged_in: 0, returned: 0, return_visits: 0, back_logins: 0 };
    const people = new Set(), perDay = new Map(), back = new Set(), viewsDay = new Map();
    for (const r of rows) {
        if (r.kind === 'login') {
            out.logins++; if (r.via === 'none') out.quick_logins++; if (r.profile_id) people.add(String(r.profile_id));
            const day = new Date(r.at).toISOString().slice(0, 10); perDay.set(day, (perDay.get(day) || 0) + 1);
        } else if (r.kind === 'otp_sent') { out.codes_sent++; out.by_channel[r.via || 'other'] = (out.by_channel[r.via || 'other'] || 0) + 1; }
        else if (r.kind === 'otp_failed') out.codes_failed++;
        else if (r.kind === 'email_verified') out.emails_verified++;
        else if (r.kind === 'login_back') { out.back_logins++; if (r.profile_id) back.add(String(r.profile_id)); }
    }
    out.shoppers = people.size;
    // What the storefront counted: the popup was shown, and shoppers who came back.
    const counted = await db.query(Q_DAY_RANGE, [storeId, dayOf(since.getTime())]);
    for (const r of counted.rows) {
        const n = Number(r.n) || 0;
        if (r.kind === 'view' || r.kind === 'wb_view') { out.popup_views += n; viewsDay.set(r.day, (viewsDay.get(r.day) || 0) + n); if (r.kind === 'wb_view') out.welcome_views += n; }
        else if (r.kind === 'return') out.return_visits += n;
    }
    const again = await db.query(Q_SES_BACK, [storeId, since]);
    for (const r of again.rows) if (r.profile_id) back.add(String(r.profile_id));
    out.returned = back.size;
    out.not_logged_in = Math.max(0, out.popup_views - out.logins);
    for (let i = d - 1; i >= 0; i--) { const day = dayOf(now - i * 86400000); out.daily.push({ day, logins: perDay.get(day) || 0, views: viewsDay.get(day) || 0 }); }
    return out;
}

async function purge(db, { now = Date.now() } = {}) {
    await ensureTables(db);
    const a = await db.query(Q_OTP_PURGE, [new Date(now - 86400000)]);
    const b = await db.query(Q_SES_PURGE, [new Date(now - 7 * 86400000)]);
    const c = await db.query(Q_EV_PURGE, [new Date(now - EVENT_KEEP_DAYS * 86400000)]);
    await db.query(Q_DAY_PURGE, [dayOf(now - EVENT_KEEP_DAYS * 86400000)]);
    return { otps: a.rowCount || 0, sessions: b.rowCount || 0, events: c.rowCount || 0 };
}

// The logins kept for one shopper (for the store's customer data requests).
async function loginHistory(db, storeId, profileId) {
    if (!profileId) return [];
    await ensureTables(db);
    const { rows } = await db.query(Q_SES_HISTORY, [storeId, profileId]);
    return rows.map((r) => ({ logged_in_at: r.created_at, last_seen_at: r.last_seen_at, expires_at: r.expires_at, logged_out_at: r.revoked_at || null, browser: r.user_agent || null }));
}

module.exports = { DEFAULTS, DESIGNS, BACKDROPS, ICON_STYLES, cleanUrl, cleanCss, cleanHtml, LOGIN_CHANNELS, OTP_TTL_MS, RESEND_MS, MAX_TRIES, ensureTables, getSettings, saveSettings, cleanSettings, storefrontConfig, liveChannels, canRun, shopifyAccess, setShopifyAccess,
    requestOtp, verifyLogin, quickLogin, noCode, storeInfo, verifyEmail, countEvent, COUNT_KINDS, updateName, linkCustomer, sessionOf, requireSession, logout, profileView, orderIds, loginHistory, stats, purge, _codeHash: codeHash };
