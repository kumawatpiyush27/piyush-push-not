'use strict';
// Shopping-intent webhooks: browse.abandoned, cart.abandoned, checkout.abandoned.
// Runs from the cron. Only identified contacts who agreed to at least one
// messaging channel (WhatsApp, SMS or email) are sent; each cart, checkout or
// browsing day is sent once (webhook_intent_log), even if two crons overlap.
const webhooks = require('./webhooks');
const personas = require('./personas');

const KINDS = { cart: 'cart.abandoned', checkout: 'checkout.abandoned', browse: 'browse.abandoned' };
const IDLE_MIN = 30;       // quiet this long before it counts as abandoned
const LOOKBACK_H = 48;     // never send intent older than this

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = db.query(`CREATE TABLE IF NOT EXISTS webhook_intent_log (
            store_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
            profile_id INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (store_id, kind, ref))`)
            .then(() => db.query('CREATE INDEX IF NOT EXISTS webhook_intent_log_time_idx ON webhook_intent_log (store_id, kind, created_at)'))
            .catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// The customer block every webhook carries: contact details only for channels agreed to.
// With all=true (a checkout whose merchant chose "everyone") the contact details
// travel even without consent; the consent flags say which channels were agreed.
function customerOf(p, all = false) {
    const consent = { whatsapp: !!p.whatsapp_consent, sms: !!p.sms_consent, email: !!p.email_consent };
    const c = { profile_id: p.id, consent, verified: !!(p.attributes && p.attributes.verified_at) };
    // 'everyone' audience still leaves out a channel the shopper said no to.
    const un = unsubscribedOf(p);
    if (p.phone && (consent.whatsapp || consent.sms || (all && !(un.whatsapp || un.sms)))) c.phone = p.phone;
    if (p.email && (consent.email || (all && !un.email))) c.email = p.email;
    if (p.first_name && (c.phone || c.email)) c.first_name = p.first_name;
    return c;
}
// The contact's first name for the lead event, or '' when there is none to send. A storefront request
// can carry any text as a name and it ends up in a message, so links, digits and symbols do not go out.
async function leadFirstName(db, lead) {
    if (lead.weak) return '';   // the number belongs to another contact
    const p = await profileById(db, lead.id).catch(() => null);
    const name = String((p && p.first_name) || '').trim();
    return /^\p{L}([\p{L}\p{M} '’-]|\.(?= |$)){0,39}$/u.test(name) ? name : '';
}
function unsubscribedOf(p) {
    const u = p && p.unsubscribed;
    if (!u) return {};
    if (typeof u === 'string') { try { return JSON.parse(u) || {}; } catch (e) { return {}; } }
    return u;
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

// Gives a claimed ref back (the work it guarded failed and may be retried).
async function release(db, storeId, kind, ref) {
    await db.query('DELETE FROM webhook_intent_log WHERE store_id = $1 AND kind = $2 AND ref = $3', [storeId, kind, String(ref)]);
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
          ORDER BY c.updated_at DESC LIMIT $4`, [storeId, since, until, limit]);
    return rows;
}

// Shopify's own checkouts with a contact (resolved when the webhook arrived).
async function checkouts(db, storeId, since, until, limit) {
    try {
        const { rows } = await db.query(
            `SELECT a.checkout_id, a.token, a.cart_url, a.updated_at, a.profile_id
               FROM abandoned_checkouts a
              WHERE a.store_id = $1 AND a.profile_id IS NOT NULL AND a.updated_at BETWEEN $2 AND $3
                AND NOT EXISTS (SELECT 1 FROM push_carts pc WHERE pc.cart_token = a.token AND pc.status = 'purchased')
                AND NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = a.store_id AND l.kind = 'checkout' AND l.ref = a.checkout_id)
              ORDER BY a.updated_at DESC LIMIT $4`, [storeId, since, until, limit]);
        return rows;
    } catch (e) { if (e.code === '42P01' || e.code === '42703') return []; throw e; }   // table or new columns not there yet
}

// Abandoned checkouts reported by third-party checkouts (checkouts.js). The
// checkout already waited before calling it abandoned, so no extra idle time.
async function externalCheckouts(db, storeId, since, limit) {
    try {
        const { rows } = await db.query(
            `SELECT x.provider, x.checkout_id, x.profile_id, x.total, x.currency, x.items, x.coupon, x.recovery_url, x.abandoned_at, x.first_seen_at
               FROM external_checkouts x
              WHERE x.store_id = $1 AND x.status = 'abandoned' AND x.profile_id IS NOT NULL AND x.abandoned_at >= $2
                AND NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = x.store_id AND l.kind = 'checkout' AND l.ref = x.provider || ':' || x.checkout_id)
              ORDER BY x.abandoned_at DESC LIMIT $3`, [storeId, since, limit]);
        return rows;
    } catch (e) { if (e.code === '42P01') return []; throw e; }   // no checkout connected on this install yet
}

// provider -> who gets checkout.abandoned, as the merchant set it on the connector.
async function checkoutAudiences(db, storeId) {
    const { audienceOf } = require('./checkouts');   // lazy: checkouts.js requires this file
    try {
        const { rows } = await db.query('SELECT * FROM checkout_connectors WHERE store_id = $1 ORDER BY created_at', [storeId]);
        return Object.fromEntries(rows.map((c) => [c.provider, audienceOf(c)]));
    } catch (e) { if (e.code === '42P01') return {}; throw e; }
}

// ------------------------------------------------------------ from storefront events
// Cart and browse intent of every identified visitor (push_events with a
// profile), not only push subscribers. One read per store per run.
const EVENT_LIMIT = 5000;
async function storefrontEvents(db, storeId, since, limit) {
    try {
        const { rows } = await db.query(
            `SELECT profile_id, type, props, page_url, ts FROM push_events
              WHERE store_id = $1 AND profile_id IS NOT NULL AND ts >= $2
                AND type IN ('added_to_cart', 'removed_from_cart', 'product_viewed', 'order_placed')
              ORDER BY ts DESC LIMIT $3`, [storeId, since, limit]);
        // Newest first so a busy store keeps its latest carts; replayed oldest first.
        return rows.reverse().map((r) => Object.assign({}, r, { props: typeof r.props === 'string' ? JSON.parse(r.props) : (r.props || {}) }));
    } catch (e) { if (e.code === '42P01') return []; throw e; }
}

// The latest cart of each contact, rebuilt from its add/remove events. It counts
// once it has been quiet until `until`, still has items and no order followed.
function cartsFromEvents(events, until) {
    const byProfile = new Map();
    for (const e of events) {
        const pid = e.profile_id;
        if (e.type === 'order_placed') { byProfile.set(pid, { ordered: new Date(e.ts) }); continue; }
        if (e.type !== 'added_to_cart' && e.type !== 'removed_from_cart') continue;
        const p = e.props, token = p.cart_token;
        if (!token) continue;
        let c = byProfile.get(pid);
        if (!c || c.token !== token) c = { token, lines: new Map() };
        const key = String(p.variant_id || p.product_id || p.title || '');
        const line = c.lines.get(key) || { title: p.title, product_id: p.product_id, variant_id: p.variant_id, price: p.price, quantity: 0, url: e.page_url };
        line.quantity += (e.type === 'added_to_cart' ? 1 : -1) * (Number(p.quantity) || 1);
        if (line.quantity > 0) c.lines.set(key, line); else c.lines.delete(key);
        c.last = new Date(e.ts); c.value = p.cart_value; c.currency = p.currency; c.item_count = p.item_count;
        byProfile.set(pid, c);
    }
    const out = [];
    for (const [pid, c] of byProfile) {
        if (!c.token || c.last > until || !(Number(c.item_count) > 0) || !c.lines.size) continue;
        out.push({ profile_id: pid, token: c.token, cart: { token: c.token, item_count: Number(c.item_count), total: Number(c.value) || 0, currency: c.currency || null,
            items: items([...c.lines.values()]), url: null, updated_at: c.last } });
    }
    return out;
}

// Products a contact viewed in a day and did not add to the cart, once quiet until `until`.
function browsesFromEvents(events, until) {
    const days = new Map();
    for (const e of events) {
        const day = new Date(e.ts).toISOString().slice(0, 10), key = e.profile_id + ':' + day;
        const d = days.get(key) || { profile_id: e.profile_id, day, views: [], carted: false, last: null };
        if (e.type === 'product_viewed' && e.props.product_id) { d.views.push(Object.assign({ url: e.page_url }, e.props)); d.last = new Date(e.ts); }
        if (e.type === 'added_to_cart' || e.type === 'order_placed') d.carted = true;
        days.set(key, d);
    }
    const out = [];
    for (const d of days.values()) {
        if (!d.views.length || d.carted || d.last > until) continue;
        const seen = new Set(), products = [];
        for (const v of d.views.reverse()) if (!seen.has(String(v.product_id))) { seen.add(String(v.product_id)); products.push(v); }
        out.push({ profile_id: d.profile_id, day: d.day, last_viewed: d.last, products });
    }
    return out;
}

async function recentCheckoutContacts(db, storeId, since) {
    const { rows } = await db.query("SELECT DISTINCT profile_id FROM webhook_intent_log WHERE store_id = $1 AND kind = 'checkout' AND profile_id IS NOT NULL AND created_at >= $2", [storeId, since]);
    return rows.map((r) => r.profile_id);
}

// One browse event per contact per day, with the products viewed (newest first).
async function browses(db, storeId, since, until, limit) {
    let rows;
    try {
        ({ rows } = await db.query(
        `SELECT s.profile_id, TO_CHAR(MAX(v.viewed_at), 'YYYY-MM-DD') AS day, MAX(v.viewed_at) AS last_viewed,
                JSON_AGG(v.product ORDER BY v.viewed_at DESC) AS products
           FROM push_product_views v JOIN subscriptions s ON s.store_id = v.store_id AND s.endpoint = v.endpoint
          WHERE v.store_id = $1 AND s.profile_id IS NOT NULL AND v.viewed_at BETWEEN $2 AND $3
          GROUP BY s.profile_id
         HAVING NOT EXISTS (SELECT 1 FROM webhook_intent_log l WHERE l.store_id = $1 AND l.kind = 'browse'
                              AND l.ref = s.profile_id || ':' || TO_CHAR(MAX(v.viewed_at), 'YYYY-MM-DD'))
          LIMIT $4`, [storeId, since, until, limit]));
    } catch (e) { if (e.code === '42P01') return []; throw e; }   // no push product views on this install
    return rows;
}

async function run(db, { now = new Date(), limit = 200, idleMin = IDLE_MIN, lookbackH = LOOKBACK_H, concurrency = 8, deadlineMs = 240000 } = {}) {
    const startedAt = Date.now();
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

    // Several stores at a time, starting at a different store each run, and
    // stopping before the cron's time limit (the rest go next run).
    const offset = stores.length ? Math.floor(now.getTime() / 60000) % stores.length : 0;
    const order = stores.slice(offset).concat(stores.slice(0, offset));
    let nextStore = 0;
    summary.stores = 0; summary.deferred = 0;
    const oneStore = async (s) => {
        const want = new Set(s.events);
        const send = async (kind, ref, profileId, data, all = false) => {
            const p = await profile(profileId);
            const customer = p ? customerOf(p, all) : null;
            if (!(reachable(p) || (customer && (customer.phone || customer.email)))) { summary.skipped++; return false; }
            if (!(await claim(db, s.store_id, kind, ref, p.id))) return false;
            // A failed emit gives the slot back so the next run retries it.
            try { await webhooks.emit(db, s.store_id, KINDS[kind], Object.assign({ customer }, data)); }
            catch (e) { await release(db, s.store_id, kind, ref).catch(() => {}); throw e; }
            summary[kind]++;
            return true;
        };
        // Contacts who got a checkout message in the lookback: no cart message on top.
        const hadCheckout = new Set();
        const ordered = (p, since) => !!(p && p.last_order_at && new Date(p.last_order_at) >= new Date(since));
        try {
            if (want.has(KINDS.checkout)) {
                for (const a of await checkouts(db, s.store_id, since, until, limit)) {
                    const p = await profile(a.profile_id);
                    if (ordered(p, a.updated_at)) { summary.skipped++; continue; }
                    await send('checkout', a.checkout_id, a.profile_id, { checkout: { id: a.checkout_id, url: a.cart_url, updated_at: a.updated_at } });
                }
                const audience = await checkoutAudiences(db, s.store_id);
                const { abandonIdle, isBrowserCheckout } = require('./checkouts');
                await abandonIdle(db, s.store_id, until);
                for (const x of await externalCheckouts(db, s.store_id, since, limit)) {
                    // Seen only in the browser data layer: the provider's webhook, when
                    // connected, reports the same checkout with a trusted contact.
                    const browser = isBrowserCheckout(x.checkout_id);
                    if (browser && audience[x.provider]) continue;
                    const who = browser ? 'consented' : (audience[x.provider] || 'consented');
                    if (who === 'off') continue;   // merchant lets the provider handle recovery
                    const p = await profile(x.profile_id);
                    // Any order since this checkout began: the provider may report the
                    // abandoned session after the shopper paid in another one.
                    if (ordered(p, x.first_seen_at || x.abandoned_at)) { summary.skipped++; continue; }
                    await send('checkout', `${x.provider}:${x.checkout_id}`, x.profile_id, { checkout: {
                        id: x.checkout_id, provider: x.provider, url: x.recovery_url, total: x.total === null || x.total === undefined ? null : Number(x.total), currency: x.currency,
                        items: items(typeof x.items === 'string' ? JSON.parse(x.items) : x.items), coupon: x.coupon, updated_at: x.abandoned_at } }, who === 'everyone');
                }
                for (const id of await recentCheckoutContacts(db, s.store_id, since)) { const p = await profile(id); if (p) hadCheckout.add(p.id); }
            }
            const ev = (want.has(KINDS.cart) || want.has(KINDS.browse)) ? await storefrontEvents(db, s.store_id, since, EVENT_LIMIT) : [];
            if (want.has(KINDS.cart)) {
                const cartSend = async (pid, ref, cart) => {
                    const p = await profile(pid);
                    if (!p || hadCheckout.has(p.id) || ordered(p, cart.updated_at)) { summary.skipped++; return; }
                    await send('cart', ref, pid, { cart });
                };
                // Push subscribers' carts (storefront push script).
                for (const c of await carts(db, s.store_id, since, until, limit)) {
                    await cartSend(c.profile_id, c.cart_token, {
                        token: c.cart_token, item_count: c.item_count, total: Number(c.total_price) || 0, currency: c.currency,
                        items: items(c.items), url: c.store_domain ? `https://${c.store_domain}/cart` : null, updated_at: c.updated_at });
                }
                // Every identified visitor's cart, from storefront events.
                for (const c of cartsFromEvents(ev, until)) await cartSend(c.profile_id, c.token, c.cart);
            }
            if (want.has(KINDS.browse)) {
                for (const b of await browses(db, s.store_id, since, until, limit)) {
                    await send('browse', `${b.profile_id}:${b.day}`, b.profile_id, { browse: { last_viewed_at: b.last_viewed, products: items((b.products || []).filter(Boolean), 3) } });
                }
                for (const b of browsesFromEvents(ev, until)) {
                    const p = await profile(b.profile_id);
                    if (!p || ordered(p, b.last_viewed)) { summary.skipped++; continue; }
                    await send('browse', `${b.profile_id}:${b.day}`, b.profile_id, { browse: { last_viewed_at: b.last_viewed, products: items(b.products, 3) } });
                }
            }
        } catch (e) { summary.errors.push(`${s.store_id}: ${e.message}`); }
    };
    const worker = async () => {
        while (nextStore < order.length) {
            if (Date.now() - startedAt > deadlineMs) { summary.deferred = order.length - nextStore; nextStore = order.length; return; }
            const s = order[nextStore++];
            await oneStore(s);
            summary.stores++;
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, order.length)) }, worker));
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

// ------------------------------------------------------------ persona.detected, push.clicked
// Sent the moment they happen (not from run()). Claims of kind 'persona' and
// 'push_click' are kept 7 days (retention.js).
const JOURNEY = 'retner_journey';   // push_automation_log.automation of a push a Retner journey asked for (retner-link.js)

// True when an active destination asked for this event. Checked before a claim, so
// a store that connects later is not held back by claims nobody received.
async function wants(db, storeId, type) {
    await webhooks.ensureTables(db);
    const { rows } = await db.query("SELECT id FROM webhook_destinations WHERE store_id = $1 AND status = 'active' AND $2 = ANY(events)", [storeId, type]);
    return rows.length > 0;
}

// persona.detected: a visit has ended and the visitor is a contact who can be
// messaged. `a` is the result of personas.analyze(). Only personas read with
// medium or high confidence travel; once per contact and leading persona in 7 days.
async function personaDetected(db, storeId, profile, a) {
    if (!a || !reachable(profile)) return false;
    const strong = (a.personas || []).filter((p) => p.confidence !== 'low');
    if (!strong.length || !(await wants(db, storeId, 'persona.detected'))) return false;
    const lead = strong.find((p) => p.key === a.primary) || strong[0];
    const ref = profile.id + ':' + lead.key;
    await ensureTables(db);
    if (!(await claim(db, storeId, 'persona', ref, profile.id))) return false;
    const brief = (p) => ({ key: p.key, label: p.label, group: p.group, confidence: p.confidence });
    const persona = Object.assign(brief(lead), { stage: a.stage, stage_label: personas.stageLabel(a.stage, !!a.left), left: !!a.left, ordered: !!a.ordered, summary: personas.summaryOf(a) });
    try { await webhooks.emit(db, storeId, 'persona.detected', { customer: customerOf(profile), persona, personas: strong.map(brief), focus: a.focus || null }); }
    catch (e) { await release(db, storeId, 'persona', ref).catch(() => {}); throw e; }
    return true;
}

// push.clicked: the first click of a contact on one push. `refOf(profile)` names the push for that contact.
async function clicked(db, storeId, profileId, refOf, push) {
    const p = profileId ? await profileById(db, profileId) : null;
    if (!p || p.store_id !== storeId || !reachable(p)) return false;
    const ref = refOf(p);
    await ensureTables(db);
    if (!(await claim(db, storeId, 'push_click', ref, p.id))) return false;
    try { await webhooks.emit(db, storeId, 'push.clicked', { customer: customerOf(p), push }); }
    catch (e) { await release(db, storeId, 'push_click', ref).catch(() => {}); throw e; }
    return true;
}

// A click on an automated push, or on one a Retner journey sent: the /n/c link carries the log id.
async function automationClicked(db, logId, url) {
    const { rows } = await db.query('SELECT store_id, automation, ref_id, endpoint FROM push_automation_log WHERE id = $1', [logId]);
    const l = rows[0];
    if (!l || !l.endpoint || l.automation === 'test' || !(await wants(db, l.store_id, 'push.clicked'))) return false;
    const { rows: s } = await db.query('SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 LIMIT 1', [l.store_id, l.endpoint]);
    let push = { source: 'automation', automation: l.automation, url };
    if (l.automation === JOURNEY) {
        // ref_id holds the journey's own reference as JSON; it goes back unchanged.
        let ref = null;
        try { ref = JSON.parse(l.ref_id); } catch (e) { ref = null; }
        push = ref ? { source: 'journey', url, ref } : { source: 'journey', url };
    }
    return clicked(db, l.store_id, s[0] && s[0].profile_id, () => 'a:' + logId, push);
}

// A click on a campaign push. The link names the browser (subscription id), which
// ties the click to a contact; links sent before that carry none and only count.
async function campaignClicked(db, campaignId, subId, url) {
    const { rows: s } = await db.query('SELECT store_id, profile_id FROM subscriptions WHERE id = $1', [subId]);
    const sub = s[0];
    if (!sub || !sub.profile_id || !(await wants(db, sub.store_id, 'push.clicked'))) return false;
    const { rows: c } = await db.query('SELECT store_id, title FROM campaigns WHERE id = $1', [campaignId]);
    const camp = c[0];
    if (!camp || camp.store_id !== sub.store_id) return false;
    const push = { source: 'campaign', campaign_id: Number(campaignId), campaign_name: camp.title, title: camp.title, url };
    return clicked(db, sub.store_id, sub.profile_id, (p) => 'c:' + campaignId + ':' + p.id, push);
}

module.exports = { cartsFromEvents, browsesFromEvents, run, subscribed, ensureTables, claim, release, customerOf, leadFirstName, reachable, profileById, KINDS, IDLE_MIN, LOOKBACK_H, JOURNEY, personaDetected, automationClicked, campaignClicked };
