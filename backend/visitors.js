'use strict';
// Anonymous visitors and storefront events.
//
// Every browser gets a visitor id (`_rtnr_vid`, a UUID made by the storefront
// script). Events are stored against it before we know who the shopper is. When
// the shopper is identified (popup lead, checkout contact, login, order), the
// visitor is linked to their profile, its earlier anonymous events are attached
// to that profile, the link is written to push_identity_log, and a
// `visitor.identified` webhook tells Retner what they looked at.
//
// Tables: push_visitors, push_events (anonymous events expire after 90 days,
// a known contact's events are kept), push_identity_log.
const crypto = require('crypto');
const profiles = require('./profiles');
const webhooks = require('./webhooks');
const liveEvents = require('./live-events');

// Events of a visitor nobody identified are deleted after this long. Once a
// visitor is a known contact their events are kept (see purge).
const EVENT_RETENTION_DAYS = 90;
const ANON_RETENTION_DAYS = 180;
const MAX_BATCH = 50;
const MAX_PROPS_BYTES = 8 * 1024;

// The standard event set. Anything else is dropped at the collector.
const EVENT_TYPES = [
    'page_viewed', 'product_viewed', 'collection_viewed', 'searched',
    'added_to_cart', 'removed_from_cart', 'cart_viewed',
    'checkout_started', 'contact_entered', 'address_entered', 'payment_selected', 'order_placed', 'checkout_closed',
    'popup_shown', 'popup_closed', 'popup_submitted',
    'push_prompted', 'push_subscribed', 'push_clicked',
    'customer_logged_in',
    // Micro-behaviour from the storefront script, read by personas.js: one report per
    // page view (time, scroll, time per section) and single moments (props.kind).
    'page_engaged', 'signal',
];
// Sources that may identify a shopper. The proxy-signed storefront script may
// not: a visitor could otherwise claim any phone number. Identification from
// the storefront goes through the lead popup (consent flow) or login instead.
const TRUSTED_SOURCES = ['pixel', 'server'];
const METHODS = ['popup_lead', 'whatsapp_optin', 'checkout_contact', 'customer_login', 'otp_login', 'order', 'push_link', 'returning_browser'];

// Theme or merchant events: RetnerEvents.track('wishlist_added') arrives as "custom_wishlist_added".
const RE_CUSTOM = /^custom_[a-z0-9_]{1,40}$/;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RE_BOT = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|pingdom|monitor|curl|wget|python-requests|axios|node-fetch|go-http/i;

const clampStr = (v, n) => (v == null ? null : String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) || null);
const validVid = (v) => typeof v === 'string' && RE_UUID.test(v);
const isBot = (ua) => !ua || RE_BOT.test(String(ua));

const CHECKOUT_STEP_TYPES = ['checkout_started', 'contact_entered', 'address_entered', 'payment_selected', 'order_placed', 'checkout_closed'];

// A phone seen only in the browser is spoofable: it is kept as a store-scoped
// hash on the visitor and used later to find the visitor when a trusted source
// (a provider webhook) brings the same phone.
const hintOf = profiles.hintOf;
async function setHint(db, storeId, vid, phone) {
    const h = hintOf(storeId, phone);
    if (h) await db.query('UPDATE push_visitors SET contact_hint = $3 WHERE store_id = $1 AND vid = $2', [storeId, vid, h]);
}
// The most recent anonymous visitor whose checkout showed this phone in the last 7 days.
async function visitorByHint(db, storeId, phone) {
    const h = hintOf(storeId, phone);
    if (!h) return null;
    await ensureTables(db);
    const { rows } = await db.query(
        'SELECT vid FROM push_visitors WHERE store_id = $1 AND contact_hint = $2 AND profile_id IS NULL AND last_seen_at >= $3 ORDER BY last_seen_at DESC LIMIT 1',
        [storeId, h, new Date(Date.now() - 7 * 86400000)]);
    return rows[0] ? rows[0].vid : null;
}

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = (async () => {
            await profiles.ensureTables(db);
            await db.query(`CREATE TABLE IF NOT EXISTS push_visitors (
                store_id TEXT NOT NULL,
                vid TEXT NOT NULL,
                profile_id INTEGER,
                shopify_client_id TEXT,
                first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                sessions INTEGER NOT NULL DEFAULT 1,
                last_session TEXT,
                first_source JSONB NOT NULL DEFAULT '{}'::jsonb,
                device TEXT,
                identified_at TIMESTAMPTZ,
                identified_by TEXT,
                PRIMARY KEY (store_id, vid))`);
            // Hash of a phone a third-party checkout showed in the browser (weak: never identifies alone).
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS contact_hint TEXT');
            // Browser and operating system, for the Live activity list (visitor-insights.js).
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS browser TEXT');
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS os TEXT');
            // The page (and product) the visitor was on when they gave a phone or email (journey.identifiedOn).
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS identified_on JSONB');
            await db.query('CREATE INDEX IF NOT EXISTS push_visitors_identified_idx ON push_visitors (store_id, identified_at) WHERE identified_at IS NOT NULL');
            await db.query('CREATE INDEX IF NOT EXISTS push_visitors_hint_idx ON push_visitors (store_id, contact_hint) WHERE contact_hint IS NOT NULL');
            await db.query('CREATE INDEX IF NOT EXISTS push_visitors_anon_idx ON push_visitors (last_seen_at) WHERE identified_at IS NULL');
            await db.query('CREATE INDEX IF NOT EXISTS push_visitors_profile_idx ON push_visitors (store_id, profile_id)');
            await db.query('CREATE INDEX IF NOT EXISTS push_visitors_client_idx ON push_visitors (store_id, shopify_client_id)');
            await db.query('CREATE INDEX IF NOT EXISTS push_visitors_seen_idx ON push_visitors (store_id, last_seen_at)');
            await db.query(`CREATE TABLE IF NOT EXISTS push_events (
                id TEXT PRIMARY KEY,
                store_id TEXT NOT NULL,
                vid TEXT,
                sid TEXT,
                profile_id INTEGER,
                type TEXT NOT NULL,
                props JSONB NOT NULL DEFAULT '{}'::jsonb,
                page_url TEXT,
                source TEXT NOT NULL,
                ts TIMESTAMPTZ NOT NULL,
                received_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS push_events_vid_idx ON push_events (store_id, vid, ts DESC)');
            await db.query('CREATE INDEX IF NOT EXISTS push_events_profile_idx ON push_events (store_id, profile_id, ts DESC)');
            await db.query('CREATE INDEX IF NOT EXISTS push_events_received_idx ON push_events (received_at)');
            await db.query('CREATE INDEX IF NOT EXISTS push_events_store_ts_idx ON push_events (store_id, ts)');
            await db.query(`CREATE TABLE IF NOT EXISTS push_identity_log (
                id BIGSERIAL PRIMARY KEY,
                store_id TEXT NOT NULL,
                vid TEXT,
                from_profile INTEGER,
                to_profile INTEGER NOT NULL,
                method TEXT NOT NULL,
                ref TEXT,
                at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS push_identity_log_profile_idx ON push_identity_log (store_id, to_profile, at DESC)');
            await db.query('CREATE INDEX IF NOT EXISTS push_identity_log_at_idx ON push_identity_log (store_id, at)');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// ------------------------------------------------------------ helpers
function deviceOf(ua) {
    const u = String(ua || '');
    if (/iPad|Tablet/i.test(u)) return 'tablet';
    if (/Mobi|Android|iPhone/i.test(u)) return 'mobile';
    return u ? 'desktop' : null;
}

// Browser and operating system from a User-Agent, as short names for lists.
// In-app browsers (Instagram, Facebook) are named as such: that is where the visit happened.
function clientOf(ua) {
    const u = String(ua || '');
    if (!u) return { browser: null, os: null };
    const os = /Windows/i.test(u) ? 'Windows' : /iPhone|iPad|iPod/i.test(u) ? 'iOS' : /Android/i.test(u) ? 'Android'
        : /Mac OS X|Macintosh/i.test(u) ? 'macOS' : /CrOS/i.test(u) ? 'ChromeOS' : /Linux/i.test(u) ? 'Linux' : 'Other';
    const browser = /Instagram/i.test(u) ? 'Instagram' : /FBAN|FBAV|FB_IAB/i.test(u) ? 'Facebook' : /Edg(e|A|iOS)?\//i.test(u) ? 'Edge'
        : /OPR\/|Opera/i.test(u) ? 'Opera' : /SamsungBrowser/i.test(u) ? 'Samsung Internet' : /UCBrowser/i.test(u) ? 'UC Browser'
        : /Firefox|FxiOS/i.test(u) ? 'Firefox' : /Chrome|CriOS/i.test(u) ? 'Chrome' : /Safari/i.test(u) ? 'Safari' : 'Other';
    return { browser, os };
}

// Client clocks are trusted to within 5 minutes; otherwise server time.
function clampTs(v, now) {
    const t = v ? new Date(v).getTime() : NaN;
    return Number.isFinite(t) && Math.abs(t - now) <= 5 * 60 * 1000 ? new Date(t) : new Date(now);
}

// Contact details anywhere in the props (also nested: customer.phone, …) are
// dropped; keys that Mongo would read as operators or paths ($x, a.b) too.
const PII_KEYS = /^(phone|mobile|email|e_mail|contact|whatsapp|address\d?|address_line\d?|first_name|last_name|full_name|name|zip|pincode|postal_code|otp|password|card|upi)$/i;
function cleanValue(v, depth) {
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.slice(0, 500);
    if (typeof v !== 'object' || depth > 3) return undefined;
    if (Array.isArray(v)) return v.slice(0, 20).map((x) => cleanValue(x, depth + 1)).filter((x) => x !== undefined);
    const out = {};
    for (const k of Object.keys(v).slice(0, 50)) {
        if (!k || k.charAt(0) === '$' || k.indexOf('.') !== -1 || (depth > 0 && PII_KEYS.test(k))) continue;
        const c = cleanValue(v[k], depth + 1);
        if (c !== undefined) out[k.slice(0, 60)] = c;
    }
    return out;
}
function cleanProps(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
    const out = cleanValue(p, 0);
    const json = JSON.stringify(out);
    return json.length <= MAX_PROPS_BYTES ? out : { truncated: true };
}

// Phone and email are used to identify, never stored in the event itself.
function withoutContact(props) {
    const p = Object.assign({}, props);
    delete p.phone; delete p.email;
    return p;
}

function sourceOf(ctx) {
    const s = ctx || {};
    const pick = (k) => clampStr(s[k], 200);
    const out = {};
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'referrer', 'landing']) { const v = pick(k); if (v) out[k] = v; }
    return out;
}

async function visitor(db, storeId, vid) {
    const { rows } = await db.query('SELECT * FROM push_visitors WHERE store_id = $1 AND vid = $2', [storeId, vid]);
    return rows[0] || null;
}

async function profileOf(db, storeId, vid) {
    if (!validVid(vid)) return null;
    await ensureTables(db);
    const v = await visitor(db, storeId, vid);
    return v && v.profile_id ? profiles.canonical(db, v.profile_id) : null;
}

// ------------------------------------------------------------ linking
const Q_EVENTS = 'SELECT id, type, props, page_url, source, ts, vid FROM push_events WHERE store_id = $1 AND vid = $2 ORDER BY ts DESC LIMIT $3';
const jsonOf = (v) => { if (typeof v !== 'string') return v || null; try { return JSON.parse(v); } catch (e) { return null; } };

// Where the visitor was when they were identified: the page of their latest
// event, and the product that page (or the visit so far) was about.
async function markPage(db, storeId, vid) {
    const { rows } = await db.query(Q_EVENTS, [storeId, vid, 80]);
    const on = require('./journey').identifiedOn(rows);
    if (!on) return null;
    await db.query('UPDATE push_visitors SET identified_on = $3 WHERE store_id = $1 AND vid = $2', [storeId, vid, JSON.stringify(on)]);
    return on;
}

// Links a visitor to a profile. Returns { linked, previous, first } where `first`
// is true the first time this visitor is identified.
async function link(db, storeId, vid, profileId, method, ref) {
    if (!validVid(vid) || !profileId) return { linked: false };
    await ensureTables(db);
    const m = METHODS.indexOf(method) !== -1 ? method : 'order';
    await db.query(
        `INSERT INTO push_visitors (store_id, vid) VALUES ($1, $2) ON CONFLICT (store_id, vid) DO NOTHING`, [storeId, vid]);
    const v = await visitor(db, storeId, vid);
    const previous = v && v.profile_id ? await profiles.canonical(db, v.profile_id) : null;
    // A push subscription on the same browser is a weak link: it attaches the
    // history to the subscriber but does not count as identified, and it never
    // replaces a link the visitor already has.
    const weak = m === 'push_link';
    let first = !weak && !(v && v.identified_at);
    if (weak && previous) return { linked: previous === profileId, previous, first: false };
    if (previous === profileId && !first) return { linked: true, previous, first: false };
    if (weak) {
        await db.query('UPDATE push_visitors SET profile_id = $3, identified_by = $4, last_seen_at = NOW() WHERE store_id = $1 AND vid = $2', [storeId, vid, profileId, m]);
    } else {
        // Only the request that actually sets identified_at counts as "first"
        // (two at once would both send visitor.identified otherwise).
        const { rows: won } = await db.query(
            'UPDATE push_visitors SET profile_id = $3, identified_by = $4, identified_at = NOW(), last_seen_at = NOW() WHERE store_id = $1 AND vid = $2 AND identified_at IS NULL RETURNING vid',
            [storeId, vid, profileId, m]);
        first = won.length > 0;
        if (first) await markPage(db, storeId, vid).catch((e) => console.error('Identified-on page:', e.message));
        if (!first) {
            await db.query(
                `UPDATE push_visitors SET profile_id = $3, identified_by = CASE WHEN identified_at IS NULL THEN $4 ELSE identified_by END, identified_at = COALESCE(identified_at, NOW()), last_seen_at = NOW() WHERE store_id = $1 AND vid = $2`,
                [storeId, vid, profileId, m]);
        }
    }
    // Anonymous history belongs to the person identified now. Events already
    // attached to someone else (a shared device) stay with them.
    await db.query('UPDATE push_events SET profile_id = $3 WHERE store_id = $1 AND vid = $2 AND profile_id IS NULL', [storeId, vid, profileId]);
    await db.query('INSERT INTO push_identity_log (store_id, vid, from_profile, to_profile, method, ref) VALUES ($1, $2, $3, $4, $5, $6)',
        [storeId, vid, previous, profileId, m, clampStr(ref, 80)]);
    return { linked: true, previous, first };
}

// What the shopper did before being identified, for the webhook.
async function summary(db, storeId, vid) {
    const v = await visitor(db, storeId, vid);
    const { rows } = await db.query(
        `SELECT type, props, page_url, ts FROM push_events WHERE store_id = $1 AND vid = $2 AND type IN ('product_viewed', 'added_to_cart', 'checkout_started') ORDER BY ts DESC LIMIT 50`,
        [storeId, vid]);
    const viewed = [], seen = new Set();
    let cart = null;
    for (const e of rows) {
        const p = e.props || {};
        if (e.type === 'product_viewed' && p.product_id && !seen.has(String(p.product_id)) && viewed.length < 10) {
            seen.add(String(p.product_id));
            viewed.push({ product_id: String(p.product_id), title: p.title || null, price: p.price !== undefined ? Number(p.price) : null, url: e.page_url || p.url || null, image: p.image || null, viewed_at: e.ts });
        }
        if (!cart && (e.type === 'added_to_cart' || e.type === 'checkout_started') && p.cart_value !== undefined) {
            cart = { value: Number(p.cart_value) || 0, currency: p.currency || null, item_count: p.item_count !== undefined ? Number(p.item_count) : null, at: e.ts };
        }
    }
    const first = v ? new Date(v.first_seen_at) : null;
    // The page they gave their details on, the path so far, what they cared about and what we read from it.
    let read = {};
    try {
        const journey = require('./journey'), personas = require('./personas');
        const all = (await db.query(Q_EVENTS, [storeId, vid, 200])).rows;
        const a = personas.analyze(all, { source: v ? jsonOf(v.first_source) || {} : {}, sessions: v ? v.sessions : 1 });
        a.journey = journey.read(all);
        read = journey.payload(a);
        delete read.metrics;
    } catch (e) { console.error('Visitor summary read:', e.message); }
    return Object.assign({
        identified_on: v ? jsonOf(v.identified_on) : null,
    }, read, {
        visitor_id: vid,
        first_seen_at: first ? first.toISOString() : null,
        minutes_to_identify: first ? Math.max(0, Math.round((Date.now() - first.getTime()) / 60000)) : null,
        sessions: v ? Number(v.sessions) || 1 : null,
        source: v ? v.first_source || {} : {},
        device: v ? v.device : null,
        viewed_products: viewed,
        cart,
    });
}

async function announce(db, storeId, vid, profileId, method) {
    const { rows } = await db.query('SELECT * FROM push_profiles WHERE id = $1', [profileId]);
    if (!rows[0]) return;
    const intent = require('./intent');
    await webhooks.emit(db, storeId, 'visitor.identified', Object.assign({ customer: intent.customerOf(rows[0]), method }, await summary(db, storeId, vid)));
}

// Identify a visitor from trusted contact details (checkout, login, order).
async function identify(db, storeId, vid, ident, method, ref) {
    await ensureTables(db);
    const visitorProfileId = validVid(vid) ? await profileOf(db, storeId, vid) : null;
    const r = await profiles.resolve(db, storeId, Object.assign({}, ident, { visitorProfileId, source: ident.source || method }));
    if (!validVid(vid)) return Object.assign({ first: false }, r);
    const l = await link(db, storeId, vid, r.id, method, ref);
    if (l.first) await announce(db, storeId, vid, r.id, method).catch((e) => console.error('visitor.identified webhook:', e.message));
    return Object.assign({ first: !!l.first }, r);
}

// After another flow already resolved the person (popup lead, order webhook).
async function afterResolve(db, storeId, vid, profileId, method, ref) {
    if (!validVid(vid) || !profileId) return { first: false };
    const l = await link(db, storeId, vid, profileId, method, ref);
    if (l.first) await announce(db, storeId, vid, profileId, method).catch((e) => console.error('visitor.identified webhook:', e.message));
    return { first: !!l.first };
}

// The visitor's browser has a push subscription: show the visitor's history on
// the subscriber's profile until they give a phone or email.
async function pushLink(db, storeId, vid, endpoint) {
    if (!validVid(vid) || !endpoint) return { linked: false };
    await ensureTables(db);
    const pid = await profiles.profileOfEndpoint(db, storeId, endpoint);
    return pid ? link(db, storeId, vid, pid, 'push_link') : { linked: false };
}

// `_rtnr_vid` from a Shopify order's note_attributes (set on the cart by the storefront script).
function vidOfOrder(order) {
    const list = (order && (order.note_attributes || order.attributes)) || [];
    const arr = Array.isArray(list) ? list : Object.keys(list).map((k) => ({ name: k, value: list[k] }));
    const hit = arr.find((a) => a && (a.name === '_rtnr_vid' || a.key === '_rtnr_vid'));
    const v = hit ? String(hit.value || '') : '';
    return validVid(v) ? v : null;
}

// A Shopify checkout (checkouts/create|update webhook, signed by Shopify) whose cart
// carries `_rtnr_vid`: its contact identifies that visitor. This is the trusted
// path for checkout contact details; the Web Pixel's copy is not sent.
async function fromCheckout(db, storeId, c) {
    const vid = vidOfOrder(c);
    if (!vid || !c) return null;
    const cu = c.customer || {}, sa = c.shipping_address || {}, ba = c.billing_address || {};
    const phone = c.phone || sa.phone || ba.phone || cu.phone || null;
    const email = c.email || cu.email || null;
    if (!phone && !email) return null;
    return identify(db, storeId, vid, { phone, email, country: sa.country_code || ba.country_code || null,
        firstName: cu.first_name || sa.first_name || ba.first_name || null, lastName: cu.last_name || sa.last_name || ba.last_name || null },
        'checkout_contact', String(c.token || c.id || ''));
}

// ------------------------------------------------------------ ingest
// body: { vid, sid, cid (Shopify client id), ua, context: {utm_*, referrer, landing}, events: [{ id, type, ts, url, props }] }
// source: 'script' (storefront, proxy-signed) | 'pixel' / 'server' (relayed by the Shopify app with its app token).
async function ingest(db, storeId, body, { source = 'script', userAgent, now = Date.now() } = {}) {
    const b = body || {};
    const vid = b.vid;
    if (!storeId || !validVid(vid)) return { accepted: 0, error: 'bad_visitor' };
    const ua = clampStr(b.ua || userAgent, 300);
    // Pixel and server sources may not pass a User-Agent; only the storefront script must.
    if (ua ? RE_BOT.test(ua) : TRUSTED_SOURCES.indexOf(source) === -1) return { accepted: 0, bot: true };
    const list = (Array.isArray(b.events) ? b.events : []).slice(0, MAX_BATCH);
    await ensureTables(db);

    const sid = clampStr(b.sid, 64);
    const cid = clampStr(b.cid, 100);
    // New visitor: record where they came from. Returning: count a new session.
    const ins = await db.query(
        `INSERT INTO push_visitors (store_id, vid, shopify_client_id, first_source, device, last_session) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (store_id, vid) DO NOTHING RETURNING vid`,
        [storeId, vid, cid, JSON.stringify(sourceOf(b.context)), deviceOf(ua), sid]);
    const isNew = ins.rows.length > 0;
    if (!isNew) {
        await db.query(
            `UPDATE push_visitors SET last_seen_at = NOW(), shopify_client_id = COALESCE(shopify_client_id, $3),
                sessions = sessions + CASE WHEN $4::text IS NOT NULL AND last_session IS DISTINCT FROM $4::text THEN 1 ELSE 0 END,
                last_session = COALESCE($4::text, last_session) WHERE store_id = $1 AND vid = $2`,
            [storeId, vid, cid, sid]);
    }
    let v = await visitor(db, storeId, vid);
    // Browser and OS, once per visitor (visitors from before this existed get them on their next visit).
    if (ua && !v.browser) {
        try {
            const c = clientOf(ua);
            await db.query('UPDATE push_visitors SET browser = $3, os = $4 WHERE store_id = $1 AND vid = $2 AND browser IS NULL', [storeId, vid, c.browser, c.os]);
        } catch (err) { console.error('Visitor browser update failed:', err.message); }
    }
    // Lost cookie (Safari wipes script cookies after 7 days): Shopify's own
    // visitor id finds the earlier visitor and its profile.
    if (!v.profile_id && cid) {
        const { rows } = await db.query(
            'SELECT profile_id FROM push_visitors WHERE store_id = $1 AND shopify_client_id = $2 AND profile_id IS NOT NULL AND vid <> $3 ORDER BY last_seen_at DESC LIMIT 1',
            [storeId, cid, vid]);
        if (rows[0]) {
            // Same Shopify browser as an identified visitor: identified now, like any other method.
            await db.query(
                `UPDATE push_visitors SET profile_id = $3, identified_by = CASE WHEN identified_at IS NULL THEN $4 ELSE identified_by END, identified_at = COALESCE(identified_at, NOW()), last_seen_at = NOW() WHERE store_id = $1 AND vid = $2`,
                [storeId, vid, rows[0].profile_id, 'returning_browser']);
            // Kept in the identity log like every other link (no visitor.identified
            // webhook: the contact is not new, only the cookie is).
            await db.query('INSERT INTO push_identity_log (store_id, vid, from_profile, to_profile, method, ref) VALUES ($1, $2, $3, $4, $5, $6)',
                [storeId, vid, null, rows[0].profile_id, 'returning_browser', clampStr(cid, 80)]);
            if (!v.identified_at) await markPage(db, storeId, vid).catch((e) => console.error('Identified-on page:', e.message));
            v = await visitor(db, storeId, vid);
        }
    }
    const profileId = v.profile_id ? await profiles.canonical(db, v.profile_id) : null;

    let accepted = 0;
    const fresh = [];   // newly stored events, for the live webhooks
    const toIdentify = [];
    const fromCheckoutScript = [];
    for (const e of list) {
        if (!e || (EVENT_TYPES.indexOf(e.type) === -1 && !RE_CUSTOM.test(String(e.type || '')))) continue;
        const id = typeof e.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(e.id) ? e.id : crypto.randomUUID();
        const props = cleanProps(e.props);
        const stored = withoutContact(props), url = clampStr(e.url, 500), ts = clampTs(e.ts, now);
        const r = await db.query(
            `INSERT INTO push_events (id, store_id, vid, sid, profile_id, type, props, page_url, source, ts) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (id) DO NOTHING RETURNING id`,
            [storeId + ':' + id, storeId, vid, sid, profileId, e.type, JSON.stringify(stored), url, source, ts]);
        if (!r.rows.length) continue;   // duplicate delivery
        accepted++;
        fresh.push({ id, type: e.type, props: stored, url, ts });
        // Third-party checkout steps read from the storefront data layer (GoKwik, Shopflo, …).
        if (source === 'script' && props.provider && CHECKOUT_STEP_TYPES.indexOf(e.type) !== -1) fromCheckoutScript.push({ type: e.type, props });
        if (TRUSTED_SOURCES.indexOf(source) === -1) continue;
        if (e.type === 'contact_entered' && (props.phone || props.email)) {
            toIdentify.push({ ident: { phone: props.phone, email: props.email, country: props.country, firstName: props.first_name, lastName: props.last_name }, method: 'checkout_contact', ref: props.checkout_token });
        } else if (e.type === 'customer_logged_in' && props.customer_id) {
            toIdentify.push({ ident: { customerId: String(props.customer_id) }, method: 'customer_login' });
        }
    }
    if (fromCheckoutScript.length) {
        const checkouts = require('./checkouts');   // lazy: checkouts.js requires this file
        for (const c of fromCheckoutScript) {
            try { await checkouts.fromStorefront(db, storeId, vid, c.type, c.props, profileId); }
            catch (err) { console.error('Storefront checkout failed:', err.message); }
        }
    }
    let identified = null;
    for (const t of toIdentify) {
        try { identified = await identify(db, storeId, vid, t.ident, t.method, t.ref); }
        catch (err) { console.error('Visitor identify failed:', err.message); }
    }
    // A known contact's events also go out one by one to the destinations that asked for them.
    let live = 0;
    if (profileId && fresh.length) {
        try { live = await liveEvents.forward(db, storeId, { vid, sid, profileId, source, events: fresh }, { now }); }
        catch (err) { console.error('Live events failed:', err.message); }
    }
    return { accepted, new_visitor: isNew, profile_id: identified ? identified.id : profileId, live };
}

// ------------------------------------------------------------ reading
// Event ids are stored as "<store>:<client id>"; callers see the client id.
const publicId = (r) => Object.assign({}, r, { id: String(r.id).split(':').slice(1).join(':') || r.id });

async function timeline(db, storeId, profileId, { limit = 100, before } = {}) {
    await ensureTables(db);
    const id = await profiles.canonical(db, profileId);
    const params = [storeId, id, Math.min(200, Math.max(1, Number(limit) || 100))];
    if (before) params.push(new Date(before));
    const { rows } = await db.query(before
        ? 'SELECT id, type, props, page_url, source, ts, vid FROM push_events WHERE store_id = $1 AND profile_id = $2 AND ts < $4 ORDER BY ts DESC LIMIT $3'
        : 'SELECT id, type, props, page_url, source, ts, vid FROM push_events WHERE store_id = $1 AND profile_id = $2 ORDER BY ts DESC LIMIT $3',
        params);
    return rows.map(publicId);
}

async function identityOf(db, storeId, profileId) {
    await ensureTables(db);
    const id = await profiles.canonical(db, profileId);
    const { rows: visitors } = await db.query(
        'SELECT vid, first_seen_at, last_seen_at, sessions, first_source, device, identified_at, identified_by FROM push_visitors WHERE store_id = $1 AND profile_id = $2 ORDER BY last_seen_at DESC LIMIT 20',
        [storeId, id]);
    const { rows: log } = await db.query(
        'SELECT vid, from_profile, to_profile, method, ref, at FROM push_identity_log WHERE store_id = $1 AND (to_profile = $2 OR from_profile = $2) ORDER BY at DESC LIMIT 50',
        [storeId, id]);
    return { visitors, log };
}

async function anonymous(db, storeId, { limit = 50, offset = 0 } = {}) {
    await ensureTables(db);
    const { rows } = await db.query(
        `SELECT vid, first_seen_at, last_seen_at, sessions, first_source, device FROM push_visitors
         WHERE store_id = $1 AND identified_at IS NULL AND (profile_id IS NULL OR identified_by = 'push_link') ORDER BY last_seen_at DESC LIMIT $2 OFFSET $3`,
        [storeId, Math.min(200, Math.max(1, Number(limit) || 50)), Math.max(0, Number(offset) || 0)]);
    return rows;
}

async function visitorEvents(db, storeId, vid, { limit = 100 } = {}) {
    if (!validVid(vid)) return [];
    await ensureTables(db);
    const { rows } = await db.query(
        Q_EVENTS, [storeId, vid, Math.min(200, Math.max(1, Number(limit) || 100))]);
    return rows.map(publicId);
}

// Identification card: visitors first seen in the window, how many were
// identified, by which method, and the median time it took.
async function stats(db, storeId, { days = 30 } = {}) {
    await ensureTables(db);
    const d = Math.min(365, Math.max(1, Number(days) || 30));
    const since = new Date(Date.now() - d * 86400000);
    const { rows } = await db.query(
        `SELECT identified_by, first_seen_at, identified_at FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 ORDER BY last_seen_at DESC LIMIT 20000`,
        [storeId, since]);
    const byMethod = {};
    const waits = [];
    let identified = 0;
    for (const r of rows) {
        if (!r.identified_at) continue;
        identified++;
        const m = r.identified_by || 'other';
        byMethod[m] = (byMethod[m] || 0) + 1;
        waits.push((new Date(r.identified_at) - new Date(r.first_seen_at)) / 60000);
    }
    waits.sort((a, b) => a - b);
    const median = waits.length ? Math.round(waits[Math.floor(waits.length / 2)]) : null;
    return {
        days: d, visitors: rows.length, identified, anonymous: rows.length - identified,
        identified_pct: rows.length ? Math.round((identified / rows.length) * 1000) / 10 : 0,
        by_method: byMethod, median_minutes_to_identify: median, capped: rows.length >= 20000,
    };
}

// ------------------------------------------------------------ retention
async function purge(db, { now = new Date() } = {}) {
    await ensureTables(db);
    const eventsBefore = new Date(now.getTime() - EVENT_RETENTION_DAYS * 86400000);
    const anonBefore = new Date(now.getTime() - ANON_RETENTION_DAYS * 86400000);
    // Only events nobody was identified for: a known contact's history is kept for as long as the contact is.
    const e = await db.query('DELETE FROM push_events WHERE profile_id IS NULL AND received_at < $1', [eventsBefore]);
    const v = await db.query("DELETE FROM push_visitors WHERE identified_at IS NULL AND (profile_id IS NULL OR identified_by = 'push_link') AND last_seen_at < $1", [anonBefore]);
    return { events: e.rowCount || 0, visitors: v.rowCount || 0 };
}

module.exports = {
    fromCheckout, hintOf, setHint, visitorByHint, CHECKOUT_STEP_TYPES,
    EVENT_TYPES, METHODS, TRUSTED_SOURCES, EVENT_RETENTION_DAYS, ANON_RETENTION_DAYS,
    ensureTables, validVid, isBot, clientOf, ingest, identify, afterResolve, pushLink, vidOfOrder, link, profileOf, summary,
    timeline, identityOf, anonymous, visitorEvents, stats, purge, markPage,
};
