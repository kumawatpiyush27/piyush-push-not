'use strict';
// Shopping-intent webhooks: browse.abandoned, cart.abandoned, checkout.abandoned.
// Runs from the cron. Only identified contacts who agreed to at least one
// messaging channel (WhatsApp, SMS or email) are sent; each cart, checkout or
// browsing day is sent once (webhook_intent_log), even if two crons overlap.
const webhooks = require('./webhooks');

const KINDS = { cart: 'cart.abandoned', checkout: 'checkout.abandoned', browse: 'browse.abandoned' };
const IDLE_MIN = 30;       // quiet this long before it counts as abandoned
const LOOKBACK_H = 48;     // never send intent older than this

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = db.query(`CREATE TABLE IF NOT EXISTS webhook_intent_log (
            store_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
            profile_id INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (store_id, kind, ref))`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// The customer block every webhook carries: contact details only for channels agreed to.
function customerOf(p) {
    const consent = { whatsapp: !!p.whatsapp_consent, sms: !!p.sms_consent, email: !!p.email_consent };
    const c = { profile_id: p.id, consent, verified: !!(p.attributes && p.attributes.verified_at) };
    if (p.phone && (consent.whatsapp || consent.sms)) c.phone = p.phone;
    if (p.email && consent.email) c.email = p.email;
    if (p.first_name && (c.phone || c.email)) c.first_name = p.first_name;
    return c;
}
function reachable(p) { return !!(p && ((p.phone && (p.whatsapp_consent || p.sms_consent)) || (p.email && p.email_consent))); }

function items(list, max = 5) {
    return (Array.isArray(list) ? list : []).slice(0, max).map((i) => ({
        title: String(i.title || i.product_title || '').slice(0, 120) || undefined,
        quantity: Number(i.quantity) || 1,
        price: i.price !== undefined ? Number(i.price) : undefined,
        image: i.image || i.featured_image || undefined,
        url: i.url || undefined,
    }));
}

// Claims a ref; true only for the first caller.
async function claim(db, storeId, kind, ref, profileId) {
    const { rows } = await db.query(
        'INSERT INTO webhook_intent_log (store_id, kind, ref, profile_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING ref',
        [storeId, kind, String(ref), profileId || null]);
    return rows.length > 0;
}

async function profileById(db, id) {
    const { rows } = await db.query('SELECT * FROM push_profiles WHERE id = $1', [id]);
    const p = rows[0];
    if (p && p.merged_into) return profileById(db, p.merged_into);
    return p || null;
}

async function carts(db, storeId, since, until, limit) {
    const { rows } = await db.query(
        `SELECT c.cart_token, c.item_count, c.total_price, c.currency, c.items, c.store_domain, c.updated_at, s.profile_id
           FROM push_carts c JOIN subscriptions s ON s.store_id = c.store_id AND s.endpoint = c.endpoint
          WHERE c.store_id = $1 AND c.status = 'active' AND c.item_count > 0 AND s.profile_id IS NOT NULL
            AND c.updated_at BETWEEN $2 AND $3
            AND NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = c.store_id AND l.kind = 'cart' AND l.ref = c.cart_token)
          ORDER BY c.updated_at LIMIT $4`, [storeId, since, until, limit]);
    return rows;
}

async function checkouts(db, storeId, since, until, limit) {
    const { rows } = await db.query(
        `SELECT a.checkout_id, a.token, a.cart_url, a.email, a.updated_at, p.id AS profile_id
           FROM abandoned_checkouts a JOIN push_profiles p ON p.store_id = a.store_id AND p.email = LOWER(a.email) AND p.merged_into IS NULL
          WHERE a.store_id = $1 AND a.email IS NOT NULL AND a.updated_at BETWEEN $2 AND $3
            AND (p.last_order_at IS NULL OR p.last_order_at < a.updated_at)
            AND NOT EXISTS (SELECT 1 FROM push_carts pc WHERE pc.cart_token = a.token AND pc.status = 'purchased')
            AND NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = a.store_id AND l.kind = 'checkout' AND l.ref = a.checkout_id)
          ORDER BY a.updated_at LIMIT $4`, [storeId, since, until, limit]);
    return rows;
}

// One browse event per contact per day, with the products viewed (newest first).
async function browses(db, storeId, since, until, limit) {
    const { rows } = await db.query(
        `SELECT s.profile_id, TO_CHAR(MAX(v.viewed_at), 'YYYY-MM-DD') AS day, MAX(v.viewed_at) AS last_viewed,
                JSON_AGG(v.product ORDER BY v.viewed_at DESC) AS products
           FROM push_product_views v JOIN subscriptions s ON s.store_id = v.store_id AND s.endpoint = v.endpoint
          WHERE v.store_id = $1 AND s.profile_id IS NOT NULL AND v.viewed_at BETWEEN $2 AND $3
          GROUP BY s.profile_id
         HAVING NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = $1 AND l.kind = 'browse'
                              AND l.ref = s.profile_id || ':' || TO_CHAR(MAX(v.viewed_at), 'YYYY-MM-DD'))
          LIMIT $4`, [storeId, since, until, limit]);
    return rows;
}

async function run(db, { now = new Date(), limit = 200, idleMin = IDLE_MIN, lookbackH = LOOKBACK_H } = {}) {
    await webhooks.ensureTables(db);
    await ensureTables(db);
    const summary = { cart: 0, checkout: 0, browse: 0, skipped: 0, errors: [] };
    // Only stores with an active destination that asked for one of these events.
    const { rows: stores } = await db.query(
        `SELECT store_id, ARRAY_AGG(DISTINCT e) AS events FROM webhook_destinations, UNNEST(events) e
          WHERE status = 'active' AND e = ANY($1) GROUP BY store_id`, [Object.values(KINDS)]);
    const until = new Date(now.getTime() - idleMin * 60e3);
    const since = new Date(now.getTime() - lookbackH * 3600e3);
    const cache = new Map();
    const profile = async (id) => { if (!cache.has(id)) cache.set(id, await profileById(db, id)); return cache.get(id); };

    for (const s of stores) {
        const want = new Set(s.events);
        const send = async (kind, ref, profileId, data) => {
            const p = await profile(profileId);
            if (!reachable(p)) { summary.skipped++; return; }
            if (!(await claim(db, s.store_id, kind, ref, p.id))) return;
            await webhooks.emit(db, s.store_id, KINDS[kind], Object.assign({ customer: customerOf(p) }, data));
            summary[kind]++;
        };
        try {
            if (want.has(KINDS.cart)) {
                for (const c of await carts(db, s.store_id, since, until, limit)) {
                    await send('cart', c.cart_token, c.profile_id, { cart: {
                        token: c.cart_token, item_count: c.item_count, total: Number(c.total_price) || 0, currency: c.currency,
                        items: items(c.items), url: c.store_domain ? `https://${c.store_domain}/cart` : null, updated_at: c.updated_at } });
                }
            }
            if (want.has(KINDS.checkout)) {
                for (const a of await checkouts(db, s.store_id, since, until, limit)) {
                    await send('checkout', a.checkout_id, a.profile_id, { checkout: { id: a.checkout_id, url: a.cart_url, updated_at: a.updated_at } });
                }
            }
            if (want.has(KINDS.browse)) {
                for (const b of await browses(db, s.store_id, since, until, limit)) {
                    await send('browse', `${b.profile_id}:${b.day}`, b.profile_id, { browse: { last_viewed_at: b.last_viewed, products: items((b.products || []).filter(Boolean), 3) } });
                }
            }
        } catch (e) { summary.errors.push(`${s.store_id}: ${e.message}`); }
    }
    return summary;
}

// push.subscribed, once per browser. A contact block is added only if this
// browser already belongs to a contact who agreed to a messaging channel.
async function subscribed(db, storeId, endpoint) {
    await webhooks.ensureTables(db);
    await ensureTables(db);
    const { rows: d } = await db.query("SELECT 1 FROM webhook_destinations WHERE store_id = $1 AND status = 'active' AND 'push.subscribed' = ANY(events) LIMIT 1", [storeId]);
    if (!d.length) return false;
    const ref = require('crypto').createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 32);
    const { rows: s } = await db.query('SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 LIMIT 1', [storeId, endpoint]);
    const p = s[0] && s[0].profile_id ? await profileById(db, s[0].profile_id) : null;
    if (!(await claim(db, storeId, 'subscribe', ref, p ? p.id : null))) return false;
    const host = (() => { try { return new URL(endpoint).hostname; } catch (e) { return ''; } })();
    const browser = /google|fcm/.test(host) ? 'chrome' : /mozilla/.test(host) ? 'firefox' : /apple/.test(host) ? 'safari' : /windows|notify\.live/.test(host) ? 'edge' : 'other';
    const data = { subscriber: { id: ref, browser } };
    if (reachable(p)) data.customer = customerOf(p);
    await webhooks.emit(db, storeId, 'push.subscribed', data);
    return true;
}

module.exports = { run, subscribed, customerOf, reachable, KINDS, IDLE_MIN, LOOKBACK_H };
