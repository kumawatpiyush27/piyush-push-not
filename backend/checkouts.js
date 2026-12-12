'use strict';
// Third-party checkouts (GoKwik, Shopflo, FlexyPe, Shiprocket Checkout, SuperMoney/Breeze,
// any other): the merchant picks their checkout in the dashboard, gets a webhook URL
// with a secret, and pastes it in that checkout's dashboard. Each payload is
//   1. logged as received (last 30 days, for the setup screen and debugging),
//   2. read into one shape (normalize) — known key names per field, or the
//      merchant's own field mapping,
//   3. de-duplicated, turned into a contact (phone/email arrive server to server,
//      so they identify), and stored in external_checkouts.
// Abandoned checkouts then go out as checkout.abandoned (intent.js) unless an order
// for the same phone, email or cart arrives first (markOrdered, from the order webhook).
const crypto = require('crypto');
const profiles = require('./profiles');
const intent = require('./intent');
const visitors = require('./visitors');

// Setup steps come from each checkout's public docs and partner guides (Dec 2026).
const PROVIDERS = {
    gokwik: { name: 'GoKwik', steps: 'Send this URL to your GoKwik account manager (or GoKwik support) and ask them to turn on the abandoned cart webhook for your store.' },
    shopflo: { name: 'Shopflo', steps: 'Shopflo dashboard → Settings → Integrations → Abandoned Cart Webhook. Paste the URL and save.' },
    flexype: { name: 'FlexyPe', steps: 'FlexyPe dashboard → Integrations → Webhooks. Paste the URL. If it asks for a key, paste the key below; FlexyPe sends it in the X-Flexype-Authorization header.' },
    fastrr: { name: 'Shiprocket Checkout (Fastrr)', steps: 'Shiprocket Checkout panel → Settings → Webhooks → Add webhook. Paste the URL and pick the abandoned cart event.' },
    breeze: { name: 'SuperMoney / Breeze', steps: 'Ask SuperMoney (Breeze) support to send abandoned cart events for your store to this URL.' },
    custom: { name: 'Other checkout', steps: 'Paste this URL wherever your checkout lets you add an abandoned cart webhook. If our reading of the fields is off, set them under Field mapping.' },
};
const FIELDS = ['event', 'checkout_id', 'cart_token', 'phone', 'email', 'first_name', 'last_name', 'total', 'currency', 'recovery_url', 'coupon', 'items', 'whatsapp_consent'];
const LOG_RETENTION_DAYS = 30;
const CHECKOUT_RETENTION_DAYS = 90;
const MAX_LOG_BYTES = 32 * 1024;

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = (async () => {
            await profiles.ensureTables(db);
            await intent.ensureTables(db);
            await db.query(`CREATE TABLE IF NOT EXISTS checkout_connectors (
                store_id TEXT NOT NULL, provider TEXT NOT NULL, secret TEXT NOT NULL,
                mapping JSONB NOT NULL DEFAULT '{}'::jsonb, status TEXT NOT NULL DEFAULT 'active',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_event_at TIMESTAMPTZ, events_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT, last_error_at TIMESTAMPTZ,
                PRIMARY KEY (store_id, provider))`);
            await db.query("ALTER TABLE checkout_connectors ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'consented'");
            await db.query('ALTER TABLE checkout_connectors ADD COLUMN IF NOT EXISTS audience_ack_at TIMESTAMPTZ');
            await db.query('CREATE UNIQUE INDEX IF NOT EXISTS checkout_connectors_secret_uq ON checkout_connectors (secret)');
            await db.query(`CREATE TABLE IF NOT EXISTS external_checkouts (
                id SERIAL PRIMARY KEY, store_id TEXT NOT NULL, provider TEXT NOT NULL, checkout_id TEXT NOT NULL,
                status TEXT NOT NULL, profile_id INTEGER, phone TEXT, email TEXT, name TEXT,
                total NUMERIC(12,2), currency TEXT, items JSONB NOT NULL DEFAULT '[]'::jsonb, coupon TEXT, recovery_url TEXT, cart_token TEXT,
                first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), abandoned_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (store_id, provider, checkout_id))`);
            await db.query('CREATE INDEX IF NOT EXISTS external_checkouts_abandoned_idx ON external_checkouts (store_id, status, abandoned_at)');
            // The Shopify order that closed the checkout (recovered revenue).
            await db.query('ALTER TABLE external_checkouts ADD COLUMN IF NOT EXISTS order_id TEXT');
            await db.query('ALTER TABLE external_checkouts ADD COLUMN IF NOT EXISTS order_total NUMERIC(12,2)');
            await db.query(`CREATE TABLE IF NOT EXISTS checkout_webhook_log (
                id BIGSERIAL PRIMARY KEY, store_id TEXT NOT NULL, provider TEXT NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                event TEXT, checkout_id TEXT, phone TEXT, email TEXT, total NUMERIC(12,2), result TEXT NOT NULL, payload JSONB)`);
            await db.query('CREATE INDEX IF NOT EXISTS checkout_webhook_log_idx ON checkout_webhook_log (store_id, provider, received_at DESC)');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// ------------------------------------------------------------ Shopify's own checkout
// checkouts/create|update webhook (signed by Shopify). The contact is resolved
// here, once, and kept on the row: phone-only checkouts count too, and the
// recovery query does not have to guess by email.
let shopifyReady = null;
function ensureShopifyTable(db) {
    if (!shopifyReady) {
        shopifyReady = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS abandoned_checkouts (
                id SERIAL PRIMARY KEY, store_id TEXT, checkout_id TEXT UNIQUE, token TEXT, cart_url TEXT, email TEXT, updated_at TIMESTAMP,
                reminder_1_sent BOOLEAN DEFAULT FALSE, reminder_2_sent BOOLEAN DEFAULT FALSE, reminder_3_sent BOOLEAN DEFAULT FALSE)`);
            await db.query('ALTER TABLE abandoned_checkouts ADD COLUMN IF NOT EXISTS phone TEXT');
            await db.query('ALTER TABLE abandoned_checkouts ADD COLUMN IF NOT EXISTS profile_id INTEGER');
        })().catch((e) => { shopifyReady = null; throw e; });
    }
    return shopifyReady;
}

async function fromShopify(db, storeId, c) {
    if (!storeId || !c) return null;
    // Some checkouts (draft orders, headless) carry only a token.
    const checkoutId = c.id !== undefined && c.id !== null ? String(c.id) : (c.token ? String(c.token) : null);
    if (!checkoutId) return null;
    await ensureShopifyTable(db);
    const cu = c.customer || {}, sa = c.shipping_address || {}, ba = c.billing_address || {};
    const country = sa.country_code || ba.country_code || null;
    const phone = profiles.normPhone(c.phone || sa.phone || ba.phone || cu.phone || null, country);
    const email = profiles.normEmail(c.email || cu.email || null);
    let profileId = null;
    if (phone || email) {
        // A visitor id on the cart links the browsing too; otherwise just the contact.
        const v = await visitors.fromCheckout(db, storeId, c).catch((e) => { console.error('Visitor identify (checkout) failed:', e.message); return null; });
        const r = v || await profiles.resolve(db, storeId, { phone, email, country,
            firstName: cu.first_name || sa.first_name || ba.first_name || null, lastName: cu.last_name || sa.last_name || ba.last_name || null, source: 'checkout' });
        profileId = r && r.id ? r.id : null;
    }
    await db.query(
        `INSERT INTO abandoned_checkouts (store_id, checkout_id, token, cart_url, email, phone, profile_id, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (checkout_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, cart_url = COALESCE(EXCLUDED.cart_url, abandoned_checkouts.cart_url),
           email = COALESCE(EXCLUDED.email, abandoned_checkouts.email), phone = COALESCE(EXCLUDED.phone, abandoned_checkouts.phone),
           profile_id = COALESCE(EXCLUDED.profile_id, abandoned_checkouts.profile_id), token = COALESCE(EXCLUDED.token, abandoned_checkouts.token)`,
        [storeId, checkoutId, cartToken(c.cart_token) || cartToken(c.token), c.abandoned_checkout_url || null, email, phone, profileId, c.updated_at ? new Date(c.updated_at) : new Date()]);
    // A paid checkout is never "abandoned": take its recovery slot now so the
    // intent run skips it even when the order webhook is late or lost.
    if (c.completed_at) {
        await db.query('INSERT INTO webhook_intent_log (store_id, kind, ref, profile_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING ref',
            [storeId, 'checkout', checkoutId, profileId]).catch((e) => console.error('Checkout complete mark failed:', e.message));
    }
    return { profile_id: profileId };
}

// ------------------------------------------------------------ reading payloads
// Key names seen across checkout providers, in priority order. Generic names
// (id, name, url, …) only count near the top of the payload, so a product's id
// inside line items is never read as the checkout id.
const KEYS = {
    // Not `type` or `status`: too many payloads use them for other things (map them if needed).
    event: ['event_name', 'eventname', 'event_type', 'eventtype', 'event', 'topic'],
    checkout_id: ['checkout_id', 'checkoutid', 'request_id', 'requestid', 'abandoned_checkout_id', 'cart_id', 'cartid', 'checkout_token', 'session_id', 'sessionid', 'id', 'token'],
    cart_token: ['cart_token', 'carttoken', 'shopify_cart_token'],
    phone: ['phone', 'phone_number', 'phonenumber', 'mobile', 'mobile_number', 'mobilenumber', 'phone_num', 'customer_phone', 'billing_phone', 'shipping_phone', 'contact'],
    email: ['email', 'customer_email', 'email_id', 'emailid', 'contact_email'],
    first_name: ['first_name', 'firstname', 'full_name', 'fullname', 'customer_name', 'name'],
    last_name: ['last_name', 'lastname'],
    total: ['total_price', 'totalprice', 'cart_total', 'carttotal', 'cart_value', 'cartvalue', 'total_amount', 'totalamount', 'grand_total', 'amount', 'total', 'subtotal_price', 'value'],
    currency: ['currency', 'currency_code', 'presentment_currency'],
    recovery_url: ['abandoned_checkout_url', 'abc_url', 'abcurl', 'checkout_url', 'checkouturl', 'recovery_url', 'recoveryurl', 'cart_url', 'carturl', 'url', 'link'],
    coupon: ['coupon_code', 'couponcode', 'discount_code', 'discountcode', 'promo_code', 'promocode', 'coupon'],
    items: ['line_items', 'lineitems', 'cart_items', 'cartitems', 'items', 'products'],
    whatsapp_consent: ['whatsapp_opt_in', 'whatsappoptin', 'whatsapp_optin', 'whatsapp_consent', 'wa_opt_in', 'marketing_consent', 'marketingconsent'],
};
const GENERIC = new Set(['id', 'token', 'name', 'url', 'link', 'type', 'status', 'value', 'amount', 'total', 'contact', 'event', 'topic']);
const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');

// Value at a dotted path ("customer.phone", "line_items.0.title").
function at(obj, path) {
    let cur = obj;
    for (const part of String(path).split('.')) {
        if (cur === null || cur === undefined) return undefined;
        cur = cur[/^\d+$/.test(part) && Array.isArray(cur) ? Number(part) : part];
    }
    return cur;
}

// The shopper's own objects are searched first for contact fields, and the
// store's objects never: a payload often carries the merchant's phone or email too.
const CONTACT_FIELDS = new Set(['phone', 'email', 'first_name', 'last_name']);
const SHOPPER_KEYS = ['customer', 'user', 'buyer', 'customer_details', 'customerdetails', 'user_details', 'userdetails', 'shipping_address', 'shippingaddress', 'billing_address', 'billingaddress', 'address'];
const STORE_KEYS = new Set(['shop', 'store', 'merchant', 'seller', 'brand', 'company', 'business', 'owner', 'support', 'sender']);
function findContact(obj, names) {
    for (const k of Object.keys(obj || {})) {
        const v = obj[k];
        if (SHOPPER_KEYS.indexOf(norm(k)) !== -1 || SHOPPER_KEYS.indexOf(k) !== -1) {
            if (v && typeof v === 'object' && !Array.isArray(v)) { const r = find(v, names); if (r !== undefined) return r; }
        } else if (v && typeof v === 'object' && !Array.isArray(v) && !STORE_KEYS.has(norm(k))) {
            // One level down (e.g. {data: {customer: {...}}}).
            for (const k2 of Object.keys(v)) {
                const v2 = v[k2];
                if (SHOPPER_KEYS.indexOf(norm(k2)) !== -1 && v2 && typeof v2 === 'object' && !Array.isArray(v2)) { const r = find(v2, names); if (r !== undefined) return r; }
            }
        }
    }
    return find(obj, names, false, STORE_KEYS);
}

// First value for any of `names`, breadth first; arrays are not entered (they hold items).
function find(obj, names, wantArray, skip) {
    for (const name of names) {
        const target = norm(name), maxDepth = GENERIC.has(name) ? 1 : 4;
        let level = [obj];
        for (let depth = 0; depth <= maxDepth && level.length; depth++) {
            const next = [];
            for (const o of level) {
                for (const k of Object.keys(o)) {
                    const v = o[k];
                    if (norm(k) === target) {
                        if (wantArray ? Array.isArray(v) && v.length : v !== null && v !== undefined && v !== '' && typeof v !== 'object') return v;
                    }
                    if (v && typeof v === 'object' && !Array.isArray(v) && !(skip && skip.has(norm(k)))) next.push(v);
                }
            }
            level = next;
        }
    }
    return undefined;
}

function kindOf(v) {
    const s = String(v || '').toLowerCase();
    if (/^(test|ping|verify|verification|webhook[._ ]?test)/.test(s)) return 'test';
    // Other events some checkouts send to the same URL: not a checkout step.
    if (/ship|deliver|refund|cancel|return|fulfil|review|page_?view|product_?view|wishlist/.test(s)) return 'ignored';
    if (/abandon|drop/.test(s)) return 'abandoned';
    if (/order|complete|success|placed|paid|purchase|converted/.test(s)) return 'completed';
    if (/mobile|phone|contact|address|login|otp|pin/.test(s)) return 'contact_entered';
    if (/start|click|initiat|creat|open/.test(s)) return 'started';
    return 'abandoned';   // these are abandoned cart webhooks unless they say otherwise
}

const num = (v) => { const n = parseFloat(String(v === undefined || v === null ? '' : v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };
const str = (v, n) => (v === undefined || v === null || v === '' ? null : String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) || null);

function item(i) {
    if (!i || typeof i !== 'object') return null;
    const f = (names) => find(i, names);
    return {
        title: str(f(['title', 'product_title', 'producttitle', 'product_name', 'productname', 'name']), 120),
        quantity: num(f(['quantity', 'qty'])) || 1,
        price: num(f(['final_price', 'finalprice', 'price', 'unit_price', 'unitprice', 'line_price'])),
        image: str(f(['image', 'image_url', 'imageurl', 'img', 'featured_image', 'src']), 500),
        product_id: str(f(['product_id', 'productid']), 40),
        variant_id: str(f(['variant_id', 'variantid']), 40),
        url: str(f(['url', 'product_url', 'producturl']), 500),
    };
}

// First code of a coupons list ([{code}], ["CODE"]).
function couponOf(list) {
    const c = Array.isArray(list) ? list[0] : null;
    if (!c) return null;
    if (typeof c === 'string') return c;
    return typeof c === 'object' ? (c.code || c.coupon_code || c.title || c.name || null) : null;
}

// One shape for every provider. `mapping` (field → dotted path) overrides the guesses.
function normalize(body, mapping) {
    const b = body && typeof body === 'object' ? body : {};
    const m = mapping || {};
    const get = (field, wantArray) => (m[field] ? at(b, m[field]) : CONTACT_FIELDS.has(field) ? findContact(b, KEYS[field]) : find(b, KEYS[field], wantArray, STORE_KEYS));
    const items = get('items', true);
    const consent = get('whatsapp_consent');
    const out = {
        event: kindOf(get('event')),
        checkout_id: str(get('checkout_id'), 120),
        cart_token: cartToken(get('cart_token')),
        phone: str(get('phone'), 30),
        email: str(get('email'), 200),
        first_name: str(get('first_name'), 80),
        last_name: str(get('last_name'), 80),
        total: num(get('total')),
        currency: str(get('currency'), 8),
        recovery_url: /^https?:\/\//i.test(String(get('recovery_url') || '')) ? str(get('recovery_url'), 1000) : null,
        coupon: str(get('coupon') || couponOf(m.coupon ? null : find(b, ['coupons', 'discount_codes', 'discountcodes', 'discounts'], true, STORE_KEYS)), 60),
        items: (Array.isArray(items) ? items : []).slice(0, 20).map(item).filter(Boolean),
        whatsapp_consent: consent === true || /^(true|yes|1|opted_in|granted)$/i.test(String(consent || '')),
    };
    // A test ping from the checkout's dashboard.
    if (b.test === true || b.is_test === true) out.event = 'test';
    // No cart total in the payload: the sum of its lines.
    if (out.total === null && out.items.length && out.items.every((i) => i.price !== null)) out.total = Math.round(out.items.reduce((t, i) => t + i.price * (i.quantity || 1), 0) * 100) / 100;
    // "Full name" in one field: keep the first word as the first name.
    if (out.first_name && !out.last_name && /\s/.test(out.first_name)) {
        const [first, ...rest] = out.first_name.split(/\s+/);
        out.first_name = first; out.last_name = rest.join(' ') || null;
    }
    if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(out.email)) out.email = null;
    if (!out.checkout_id) {
        // No id in the payload: one checkout per contact per cart value per day.
        const day = new Date().toISOString().slice(0, 10);
        out.checkout_id = 'h_' + crypto.createHash('sha256').update([out.phone, out.email, out.cart_token, out.total, day].join('|')).digest('hex').slice(0, 24);
    }
    return out;
}

// ------------------------------------------------------------ connectors (dashboard)
const newSecret = () => 'ck_' + crypto.randomBytes(24).toString('hex');
const isProvider = (p) => Object.prototype.hasOwnProperty.call(PROVIDERS, p);
// Other names a provider goes by (URLs and storefront events).
const ALIASES = { shiprocket: 'fastrr', shiprocket_checkout: 'fastrr', supermoney: 'breeze', simpl: 'custom' };
const providerId = (p) => (ALIASES[String(p || '').toLowerCase()] || String(p || '').toLowerCase());
const badProvider = () => Object.assign(new Error('Unknown checkout'), { status: 400 });

// Who gets checkout.abandoned for this checkout. The merchant decides:
//   consented - only contacts who agreed to messages (including an opt-in ticked at checkout)
//   everyone  - every contact who left a phone or email; the consent flags travel with it
//   off       - none; checkouts are only recorded (the provider runs its own recovery)
const AUDIENCES = ['consented', 'everyone', 'off'];
function audienceOf(c) { return c && AUDIENCES.includes(c.audience) ? c.audience : 'consented'; }

function publicConnector(c) {
    return {
        provider: c.provider, name: PROVIDERS[c.provider] ? PROVIDERS[c.provider].name : c.provider, steps: PROVIDERS[c.provider] ? PROVIDERS[c.provider].steps : '',
        path: `/hooks/checkout/${c.provider}/${c.secret}`, key: c.secret, mapping: c.mapping || {}, status: c.status, audience: audienceOf(c), audience_ack_at: c.audience_ack_at || null,
        created_at: c.created_at, last_event_at: c.last_event_at, events_count: Number(c.events_count) || 0, last_error: c.last_error, last_error_at: c.last_error_at,
    };
}

async function list(db, storeId, { now = Date.now() } = {}) {
    await ensureTables(db);
    const { rows } = await db.query('SELECT * FROM checkout_connectors WHERE store_id = $1 ORDER BY created_at', [storeId]);
    const out = rows.map(publicConnector);
    if (!out.length) return out;
    // Checks shown on each connector card.
    const dests = await require('./webhooks').list(db, storeId).catch(() => []);
    const destination = dests.some((d) => d.status === 'active' && (d.events || []).indexOf('checkout.abandoned') !== -1);
    const { rows: seen } = await db.query(
        `SELECT provider, status, updated_at, abandoned_at FROM external_checkouts WHERE store_id = $1 AND checkout_id LIKE 'sf:%' AND updated_at >= $2 ORDER BY updated_at DESC LIMIT 5000`,
        [storeId, new Date(now - 7 * 86400000)]);
    const t = (v) => (v ? new Date(v).getTime() : null);
    for (const c of out) {
        const mine = seen.filter((r) => r.provider === c.provider);
        const last = t(c.last_event_at), since = last || t(c.created_at);
        // Abandoned in the browser 2+ hours ago, after the provider's last webhook:
        // the provider should have reported it by now.
        const missed = mine.filter((r) => r.status === 'abandoned' && t(r.abandoned_at) > since && t(r.abandoned_at) < now - 2 * 3600e3).length;
        const silent = c.status !== 'paused' && ((!last && now - t(c.created_at) > 86400e3) || missed >= 3);
        c.checks = { destination, first_event: !!last, browser_seen_at: mine[0] ? mine[0].updated_at : null, missed, silent };
    }
    return out;
}

// Per checkout, the last `days` days: abandoned, messaged by us, and bought
// after our message (with the order amount). A provider with a connected
// webhook is counted from its webhook; one without, from the browser data layer.
async function report(db, storeId, { days = 30, now = Date.now() } = {}) {
    await ensureTables(db);
    const d = Math.min(365, Math.max(1, Number(days) || 30));
    const since = new Date(now - d * 86400000);
    const { rows: conns } = await db.query('SELECT * FROM checkout_connectors WHERE store_id = $1 ORDER BY created_at', [storeId]);
    const connected = new Set(conns.map((c) => c.provider));
    const { rows } = await db.query(
        'SELECT provider, checkout_id, status, order_total, currency FROM external_checkouts WHERE store_id = $1 AND abandoned_at >= $2 ORDER BY abandoned_at DESC LIMIT 20000',
        [storeId, since]);
    let sent = new Set();
    try {
        const { rows: log } = await db.query("SELECT ref FROM webhook_intent_log WHERE store_id = $1 AND kind = 'checkout' AND created_at >= $2", [storeId, since]);
        sent = new Set(log.map((r) => r.ref));
    } catch (e) { if (e.code !== '42P01') throw e; }
    // A provider whose webhook reported checkouts in the window is counted from
    // those (also after it was disconnected); the browser copies would double it.
    const viaWebhook = new Set(connected);
    for (const r of rows) if (!isBrowserCheckout(r.checkout_id)) viaWebhook.add(r.provider);
    const by = {};
    for (const r of rows) {
        if (!PROVIDERS[r.provider]) continue;
        if (isBrowserCheckout(r.checkout_id) === viaWebhook.has(r.provider)) continue;
        const p = by[r.provider] || (by[r.provider] = { provider: r.provider, name: PROVIDERS[r.provider].name, source: viaWebhook.has(r.provider) ? 'webhook' : 'browser',
            abandoned: 0, messaged: 0, recovered: 0, recovered_after_message: 0, revenue: 0, currency: null });
        const messaged = sent.has(`${r.provider}:${r.checkout_id}`);
        p.abandoned++;
        if (messaged) p.messaged++;
        if (r.status === 'recovered') {
            p.recovered++;
            if (messaged) { p.recovered_after_message++; p.revenue += Number(r.order_total) || 0; p.currency = p.currency || r.currency; }
        }
    }
    const providers = Object.values(by).map((p) => Object.assign(p, { revenue: Math.round(p.revenue * 100) / 100 }));
    return { days: d, providers };
}

async function connect(db, storeId, provider) {
    if (!isProvider(provider)) throw badProvider();
    await ensureTables(db);
    await db.query('INSERT INTO checkout_connectors (store_id, provider, secret) VALUES ($1, $2, $3) ON CONFLICT (store_id, provider) DO NOTHING', [storeId, provider, newSecret()]);
    return one(db, storeId, provider);
}

async function one(db, storeId, provider) {
    const { rows } = await db.query('SELECT * FROM checkout_connectors WHERE store_id = $1 AND provider = $2', [storeId, provider]);
    if (!rows[0]) throw Object.assign(new Error('This checkout is not connected'), { status: 404 });
    return publicConnector(rows[0]);
}

async function update(db, storeId, provider, { mapping, status, audience, acknowledged } = {}) {
    if (!isProvider(provider)) throw badProvider();
    await ensureTables(db);
    await one(db, storeId, provider);
    if (mapping !== undefined) {
        const clean = {};
        for (const f of FIELDS) {
            const v = mapping && mapping[f];
            if (typeof v === 'string' && v.trim()) {
                if (!/^[A-Za-z0-9_\-$]+(\.[A-Za-z0-9_\-$]+){0,9}$/.test(v.trim())) throw Object.assign(new Error(`“${v}” is not a field path. Use dots, for example customer.phone`), { status: 400 });
                clean[f] = v.trim();
            }
        }
        await db.query('UPDATE checkout_connectors SET mapping = $3::jsonb WHERE store_id = $1 AND provider = $2', [storeId, provider, JSON.stringify(clean)]);
    }
    if (status === 'active' || status === 'paused') await db.query('UPDATE checkout_connectors SET status = $3 WHERE store_id = $1 AND provider = $2', [storeId, provider, status]);
    if (audience !== undefined) {
        if (!AUDIENCES.includes(audience)) throw Object.assign(new Error('Choose who gets abandoned checkout messages'), { status: 400 });
        // Messaging shoppers who never opted in is the merchant's call under their
        // own lawful basis: it needs an explicit acknowledgement, kept with a time.
        if (audience === 'everyone' && acknowledged !== true) {
            throw Object.assign(new Error('Confirm that you have permission to message shoppers who did not opt in'), { status: 400, code: 'ack_required' });
        }
        await db.query('UPDATE checkout_connectors SET audience = $3, audience_ack_at = $4 WHERE store_id = $1 AND provider = $2',
            [storeId, provider, audience, audience === 'everyone' ? new Date() : null]);
    }
    return one(db, storeId, provider);
}

async function rotate(db, storeId, provider) {
    if (!isProvider(provider)) throw badProvider();
    await ensureTables(db);
    await one(db, storeId, provider);
    await db.query('UPDATE checkout_connectors SET secret = $3 WHERE store_id = $1 AND provider = $2', [storeId, provider, newSecret()]);
    return one(db, storeId, provider);
}

async function disconnect(db, storeId, provider) {
    if (!isProvider(provider)) throw badProvider();
    await ensureTables(db);
    const r = await db.query('DELETE FROM checkout_connectors WHERE store_id = $1 AND provider = $2', [storeId, provider]);
    return (r.rowCount || 0) > 0;
}

// Recent payloads for the setup screen, with what we read from each.
async function log(db, storeId, provider, { limit = 20 } = {}) {
    await ensureTables(db);
    const { rows } = await db.query(
        'SELECT id, received_at, event, checkout_id, phone, email, total, result, payload FROM checkout_webhook_log WHERE store_id = $1 AND provider = $2 ORDER BY received_at DESC LIMIT $3',
        [storeId, provider, Math.min(50, Math.max(1, Number(limit) || 20))]);
    return rows.map((r) => Object.assign({}, r, { payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }));
}

// ------------------------------------------------------------ receiving
function capped(body) {
    const s = JSON.stringify(body === undefined ? null : body);
    return s.length <= MAX_LOG_BYTES ? s : JSON.stringify({ truncated: true, size: s.length, head: s.slice(0, MAX_LOG_BYTES - 200) });
}

// POST /hooks/checkout/:provider/:secret. Returns { status, result }.
// The storefront visitor behind a third-party checkout: `_rtnr_vid` when the
// provider passes the cart attributes through (Shopflo's note_attributes, GoKwik's
// cart object, …), otherwise the cart token the storefront script reported.
function findVid(body, depth = 0) {
    if (!body || typeof body !== 'object' || depth > 5) return null;
    const ok = (v) => (visitors.validVid(String(v || '')) ? String(v) : null);
    if (Array.isArray(body)) {
        for (const x of body.slice(0, 50)) {
            if (x && typeof x === 'object' && (x.name === '_rtnr_vid' || x.key === '_rtnr_vid') && ok(x.value)) return ok(x.value);
            const v = findVid(x, depth + 1); if (v) return v;
        }
        return null;
    }
    if (ok(body._rtnr_vid)) return ok(body._rtnr_vid);
    for (const k of Object.keys(body).slice(0, 100)) {
        const v = body[k] && typeof body[k] === 'object' ? findVid(body[k], depth + 1) : null;
        if (v) return v;
    }
    return null;
}
async function visitorOf(db, storeId, body, cartToken) {
    const v = findVid(body);
    if (v) return v;
    if (!cartToken) return null;
    try {
        const { rows } = await db.query(
            `SELECT vid FROM push_events WHERE store_id = $1 AND type IN ('added_to_cart', 'checkout_started') AND props->>'cart_token' = $2 ORDER BY ts DESC LIMIT 1`,
            [storeId, String(cartToken)]);
        return rows[0] ? rows[0].vid : null;
    } catch (e) { if (e.code === '42P01') return null; throw e; }
}

async function receive(db, providerIn, secret, body) {
    const provider = providerId(providerIn);
    if (!isProvider(provider) || !/^ck_[0-9a-f]{48}$/.test(String(secret || ''))) return { status: 404 };
    await ensureTables(db);
    const { rows } = await db.query('SELECT * FROM checkout_connectors WHERE secret = $1 AND provider = $2', [secret, provider]);
    const c = rows[0];
    if (!c) return { status: 404 };
    const storeId = c.store_id;
    const n = normalize(body, c.mapping);
    const phone = profiles.normPhone(n.phone, 'IN');
    const email = profiles.normEmail(n.email);
    const record = async (result, error) => {
        await db.query('INSERT INTO checkout_webhook_log (store_id, provider, event, checkout_id, phone, email, total, result, payload) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
            [storeId, provider, n.event, n.checkout_id, phone, email, n.total, result, capped(body)]);
        await db.query('UPDATE checkout_connectors SET last_event_at = NOW(), events_count = events_count + 1, last_error = $3, last_error_at = CASE WHEN $3::text IS NULL THEN last_error_at ELSE NOW() END WHERE store_id = $1 AND provider = $2',
            [storeId, provider, error || null]);
        return { status: 200, result, event: n.event };
    };
    if (c.status === 'paused') return record('paused');
    // Test pings and non-checkout events are logged, never counted as problems.
    if (n.event === 'test') return record('test');
    if (n.event === 'ignored') return record('ignored');
    if (!body || typeof body !== 'object' || Array.isArray(body)) return record('bad_payload', 'The last payload was not a JSON object.');
    if (!phone && !email) return record('no_contact', 'No phone or email found in the last payload. Check Field mapping.');
    if (!(await intent.claim(db, storeId, 'checkout_in', `${provider}:${n.checkout_id}:${n.event}`))) return record('duplicate');
    try {
        // The browser on this cart, if the storefront linked it (weak signal, like any device).
        let endpoint = null;
        if (n.cart_token) {
            const { rows: s } = await db.query('SELECT endpoint FROM subscriptions WHERE store_id = $1 AND cart_token = $2 LIMIT 1', [storeId, n.cart_token]);
            endpoint = s[0] ? s[0].endpoint : null;
        }
        const name = PROVIDERS[provider].name;
        // No cart token or visitor id in the payload (FlexyPe): the anonymous
        // visitor whose checkout showed this phone in the browser.
        const vid = (await visitorOf(db, storeId, body, n.cart_token)) || (phone ? await visitors.visitorByHint(db, storeId, phone) : null);
        const visitorProfileId = vid ? await visitors.profileOf(db, storeId, vid) : null;
        const p = await profiles.resolve(db, storeId, {
            phone, email, firstName: n.first_name, lastName: n.last_name, endpoint, visitorProfileId, source: provider, country: 'IN',
            consent: n.whatsapp_consent && phone ? { whatsapp: true } : null, consentText: n.whatsapp_consent ? `WhatsApp opt-in at ${name} checkout` : null,
        });
        const { rows: ex } = await db.query('SELECT id, status, profile_id FROM external_checkouts WHERE store_id = $1 AND provider = $2 AND checkout_id = $3', [storeId, provider, n.checkout_id]);
        const prev = ex[0] ? ex[0].status : null;
        const done = prev === 'completed' || prev === 'recovered';
        const status = done ? prev : n.event === 'completed' ? (prev === 'abandoned' ? 'recovered' : 'completed') : n.event === 'abandoned' ? 'abandoned' : (prev || 'started');
        const vals = [storeId, provider, n.checkout_id, status, p.id, phone, email, [n.first_name, n.last_name].filter(Boolean).join(' ') || null,
            n.total, n.currency, JSON.stringify(n.items), n.coupon, n.recovery_url, n.cart_token,
            n.event === 'abandoned' && !done ? new Date() : null, status === 'completed' || status === 'recovered' ? new Date() : null];
        if (!ex[0]) {
            await db.query(`INSERT INTO external_checkouts (store_id, provider, checkout_id, status, profile_id, phone, email, name, total, currency, items, coupon, recovery_url, cart_token, abandoned_at, completed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`, vals);
        } else {
            await db.query(`UPDATE external_checkouts SET status = $4, profile_id = $5, phone = COALESCE($6, phone), email = COALESCE($7, email), name = COALESCE($8, name),
                total = COALESCE($9, total), currency = COALESCE($10, currency), items = CASE WHEN $11::jsonb = '[]'::jsonb THEN items ELSE $11::jsonb END, coupon = COALESCE($12, coupon),
                recovery_url = COALESCE($13, recovery_url), cart_token = COALESCE($14, cart_token), abandoned_at = COALESCE(abandoned_at, $15), completed_at = COALESCE(completed_at, $16), updated_at = NOW()
                WHERE store_id = $1 AND provider = $2 AND checkout_id = $3`, vals);
        }
        // What the order closed at (provider "completed"), for recovered revenue.
        if ((status === 'completed' || status === 'recovered') && n.total !== null) {
            await db.query('UPDATE external_checkouts SET order_total = COALESCE(order_total, $4) WHERE store_id = $1 AND provider = $2 AND checkout_id = $3', [storeId, provider, n.checkout_id, n.total]);
        }
        // An opt-in ticked at the checkout goes into the consent proof too.
        if (n.whatsapp_consent && phone) {
            await profiles.recordConsent(db, storeId, { profileId: p.id, phone, email, channels: ['whatsapp'], status: 'granted', source: provider, text: `WhatsApp opt-in at ${name} checkout` })
                .catch((e) => console.error('Checkout consent proof failed:', e.message));
        }
        // Server-to-server and authenticated by the secret URL: identifies the visitor.
        if (vid) await visitors.afterResolve(db, storeId, vid, p.id, 'checkout_contact', `${provider}:${n.checkout_id}`).catch((e) => console.error('Visitor link (checkout) failed:', e.message));
        if (n.event === 'abandoned' && !done) {
            await db.query('INSERT INTO push_profile_events (store_id, profile_id, kind, data) VALUES ($1, $2, $3, $4)',
                [storeId, p.id, 'checkout_abandoned', JSON.stringify({ provider, checkout_id: n.checkout_id, total: n.total, currency: n.currency, items: n.items.length })]);
        }
        return record(status);
    } catch (e) {
        await intent.release(db, storeId, 'checkout_in', `${provider}:${n.checkout_id}:${n.event}`).catch(() => {});
        throw e;
    }
}

// ------------------------------------------------------------ from the storefront data layer
// GoKwik, Shopflo, FlexyPe, Shiprocket and Breeze run inside the store's pages
// and announce their steps there (postMessage / Shopify.analytics). The
// storefront script relays them as checkout events with `provider`. Anyone can
// fake a browser event, so this row never creates or merges a contact:
//  - it belongs to the visitor's contact (trusted link) or to the existing
//    contact that already owns the phone, else to no one;
//  - it is recovered only for providers without a connected webhook, and only
//    to contacts who already agreed to messages (intent.js);
//  - the phone itself is not stored, only a hash on the visitor (visitors.setHint).
// The row id is "sf:<cart token>" so it never collides with the provider's own ids.
const BROWSER_PREFIX = 'sf:';
// Shopify cart tokens arrive as "abc", "abc?key=..." or "c1-abc..." depending on
// the source; keep the part before "?" so both sides of a checkout match.
function cartToken(v) {
    const t = str(v, 200);
    if (!t) return null;
    const out = t.split('?')[0].trim();
    return out ? out.slice(0, 120) : null;
}

// The browser's cart link is never trusted: the store's own cart page is used.
function storeCartUrl(storeId) {
    return /^[a-z0-9_][a-z0-9_-]{0,60}$/.test(String(storeId || '')) ? `https://${storeId}.myshopify.com/cart` : null;
}

async function fromStorefront(db, storeId, vid, type, props, visitorProfileId) {
    const provider = props && isProvider(providerId(props.provider)) ? providerId(props.provider) : null;
    if (!provider || visitors.CHECKOUT_STEP_TYPES.indexOf(type) === -1) return null;
    await ensureTables(db);
    const token = cartToken(props.cart_token);
    const checkoutId = BROWSER_PREFIX + (token || vid);
    const phone = profiles.normPhone(props.phone, 'IN');
    if (phone) await visitors.setHint(db, storeId, vid, phone);
    const { rows: ex } = await db.query('SELECT id, status, profile_id FROM external_checkouts WHERE store_id = $1 AND provider = $2 AND checkout_id = $3', [storeId, provider, checkoutId]);
    // The contact comes only from the visitor's trusted link (signed-in customer,
    // order, popup lead). A phone typed in the browser stays a hint: anyone can
    // type someone else's number, so it never picks the contact to message.
    const pid = visitorProfileId || (ex[0] ? ex[0].profile_id : null);
    const prev = ex[0] ? ex[0].status : null;
    const done = prev === 'completed' || prev === 'recovered';
    // No "abandoned" here: a closed checkout may be reopened. intent.js marks a
    // browser checkout abandoned once it has been quiet for 30 minutes.
    // A browser "order placed" only stops the reminders. It is never counted as a
    // recovery: anyone can send it. markOrdered (signed Shopify order webhook)
    // turns it into 'recovered' when the checkout had been abandoned first.
    const status = done ? prev : type === 'order_placed' ? 'completed' : 'started';
    const total = Number.isFinite(Number(props.cart_value)) && props.cart_value !== null ? Number(props.cart_value) : null;
    const vals = [storeId, provider, checkoutId, status, pid, null, null, null, total, str(props.currency, 10), '[]', null, storeCartUrl(storeId), token,
        null, status === 'completed' || status === 'recovered' ? new Date() : null];
    if (!ex[0]) {
        await db.query(`INSERT INTO external_checkouts (store_id, provider, checkout_id, status, profile_id, phone, email, name, total, currency, items, coupon, recovery_url, cart_token, abandoned_at, completed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`, vals);
    } else {
        await db.query(`UPDATE external_checkouts SET status = $4, profile_id = $5, phone = COALESCE($6, phone), email = COALESCE($7, email), name = COALESCE($8, name),
                total = COALESCE($9, total), currency = COALESCE($10, currency), items = CASE WHEN $11::jsonb = '[]'::jsonb THEN items ELSE $11::jsonb END, coupon = COALESCE($12, coupon),
                recovery_url = COALESCE($13, recovery_url), cart_token = COALESCE($14, cart_token), abandoned_at = COALESCE(abandoned_at, $15), completed_at = COALESCE(completed_at, $16), updated_at = NOW()
                WHERE store_id = $1 AND provider = $2 AND checkout_id = $3`, vals);
    }
    return { provider, checkout_id: checkoutId, status, profile_id: pid };
}

// Browser checkouts quiet for `idleMin` minutes without an order are abandoned
// (the time of the last step is the abandon time).
async function abandonIdle(db, storeId, until) {
    try {
        const r = await db.query(`UPDATE external_checkouts SET status = 'abandoned', abandoned_at = updated_at
              WHERE store_id = $1 AND status = 'started' AND checkout_id LIKE 'sf:%' AND updated_at < $2`, [storeId, until]);
        return r.rowCount || 0;
    } catch (e) { if (e.code === '42P01') return 0; throw e; }
}
const isBrowserCheckout = (id) => String(id || '').startsWith(BROWSER_PREFIX);

// Shopify order webhook: the shopper bought, so stop recovering their open checkouts.
async function markOrdered(db, storeId, { phone, email, cartToken, orderId, total } = {}) {
    await ensureTables(db);
    const ph = profiles.normPhone(phone, 'IN'), em = profiles.normEmail(email), ct = str(cartToken, 120);
    if (!ph && !em && !ct) return 0;
    const since = new Date(Date.now() - 7 * 86400000);
    const r = await db.query(
        `UPDATE external_checkouts SET status = CASE WHEN status = 'abandoned' OR (status = 'completed' AND abandoned_at IS NOT NULL) THEN 'recovered' ELSE 'completed' END,
                completed_at = COALESCE(completed_at, NOW()), updated_at = NOW(), order_id = COALESCE(order_id, $6), order_total = COALESCE(order_total, $7)
          WHERE store_id = $1 AND (status IN ('started', 'abandoned') OR (status = 'completed' AND checkout_id LIKE 'sf:%' AND order_id IS NULL)) AND first_seen_at >= $5
            AND ((phone IS NOT NULL AND phone = $2) OR (email IS NOT NULL AND email = $3) OR (cart_token IS NOT NULL AND cart_token = $4))`,
        [storeId, ph, em, ct, since, str(orderId, 60), Number.isFinite(Number(total)) && total !== null && total !== '' ? Number(total) : null]);
    return r.rowCount || 0;
}

async function purge(db, { now = new Date() } = {}) {
    await ensureTables(db);
    const a = await db.query('DELETE FROM checkout_webhook_log WHERE received_at < $1', [new Date(now.getTime() - LOG_RETENTION_DAYS * 86400000)]);
    const b = await db.query('DELETE FROM external_checkouts WHERE updated_at < $1', [new Date(now.getTime() - CHECKOUT_RETENTION_DAYS * 86400000)]);
    return { log: a.rowCount || 0, checkouts: b.rowCount || 0 };
}

module.exports = { PROVIDERS, FIELDS, AUDIENCES, audienceOf, ensureTables, fromShopify, fromStorefront, report, abandonIdle, isBrowserCheckout, normalize, list, connect, update, rotate, disconnect, log, receive, markOrdered, purge };
