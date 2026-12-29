'use strict';
// Outgoing webhooks: send identity and intent events to another platform
// (Retner WhatsApp/SMS/email, a CRM, anything with an HTTPS endpoint) so it can
// start its own journeys.
//
//   emit()        writes the event once to an outbox (webhook_events) and one
//                 delivery row per subscribed destination (webhook_deliveries)
//   deliverDue()  is called from the cron; it POSTs due deliveries, signs each
//                 body, retries with backoff and gives up after the last step
//
// Every request carries:
//   X-Retner-Event: <type>        X-Retner-Delivery: <delivery id>
//   X-Retner-Event-Id: <event id> (same across retries: use it to de-duplicate)
//   X-Retner-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + body)>
// Receivers should reject signatures older than 5 minutes.
//
// Phone and email leave Retner only if the destination has send_pii on AND the
// event already carries them (callers add them only when the shopper consented).

const crypto = require('crypto');

// Storefront event type -> the webhook that carries it live, one per event, for a
// known contact (live-events.js). order_placed, push_subscribed and push_clicked are not
// here: order.placed, push.subscribed and push.clicked already cover them, once each.
const LIVE_EVENTS = {
    page_viewed: 'page.viewed', product_viewed: 'product.viewed', collection_viewed: 'collection.viewed', searched: 'search.performed',
    added_to_cart: 'cart.item_added', removed_from_cart: 'cart.item_removed', cart_viewed: 'cart.viewed',
    checkout_started: 'checkout.started', contact_entered: 'checkout.contact_entered', address_entered: 'checkout.address_entered',
    payment_selected: 'checkout.payment_selected', checkout_closed: 'checkout.closed',
    popup_shown: 'popup.shown', popup_closed: 'popup.closed', popup_submitted: 'popup.submitted',
    push_prompted: 'push.prompted', customer_logged_in: 'customer.logged_in',
    page_engaged: 'page.engaged', signal: 'behaviour.detected',
};
const CUSTOM_EVENT = 'custom.event';   // a theme's own RetnerEvents.track('x') call
const LIVE_NAMES = Object.values(LIVE_EVENTS).concat(CUSTOM_EVENT);
const EVENTS = ['lead.captured', 'reward.claimed', 'lead.verified', 'consent.changed', 'browse.abandoned', 'cart.abandoned', 'checkout.abandoned', 'order.placed', 'push.subscribed', 'visitor.identified', 'visit.ended', 'persona.detected', 'push.clicked'].concat(LIVE_NAMES);
// Events that are only about messaging one contact: never sent once that contact
// can no longer be reached.
const needsContact = (type) => /^(checkout|cart|browse|visit|persona)\./.test(type) || type === 'push.clicked' || LIVE_NAMES.indexOf(type) !== -1;
const BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600, 86400]; // then 'dead'
const DISABLE_AFTER_FAILURES = 25;
const TIMEOUT_MS = 8000;

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS webhook_destinations (
                id SERIAL PRIMARY KEY,
                store_id TEXT NOT NULL,
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                secret TEXT NOT NULL,
                events TEXT[] NOT NULL DEFAULT '{}',
                send_pii BOOLEAN NOT NULL DEFAULT TRUE,
                preset TEXT NOT NULL DEFAULT 'custom',
                status TEXT NOT NULL DEFAULT 'active',
                consecutive_failures INTEGER NOT NULL DEFAULT 0,
                last_success_at TIMESTAMPTZ,
                last_failure_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS webhook_destinations_store_idx ON webhook_destinations (store_id)');
            // Set only on the destination that links the store to a Retner account (retner-link.js).
            await db.query('ALTER TABLE webhook_destinations ADD COLUMN IF NOT EXISTS retner_account_id TEXT');
            await db.query(`CREATE TABLE IF NOT EXISTS webhook_events (
                id TEXT PRIMARY KEY,
                store_id TEXT NOT NULL,
                type TEXT NOT NULL,
                payload JSONB NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS webhook_events_store_idx ON webhook_events (store_id, created_at DESC)');
            await db.query(`CREATE TABLE IF NOT EXISTS webhook_deliveries (
                id SERIAL PRIMARY KEY,
                event_id TEXT NOT NULL,
                destination_id INTEGER NOT NULL,
                store_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_http_status INTEGER,
                last_error TEXT,
                last_duration_ms INTEGER,
                delivered_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query("CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'pending'");
            await db.query('CREATE INDEX IF NOT EXISTS webhook_deliveries_dest_idx ON webhook_deliveries (destination_id, created_at DESC)');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// ------------------------------------------------------------ validation
// HTTPS only, and no obvious internal targets (basic SSRF guard; the fetch
// itself should also go through an egress proxy in production).
function validUrl(raw) {
    let u;
    try { u = new URL(String(raw || '').trim()); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return null;
    if (/^\[?(::1|fc|fd|fe80)/.test(h)) return null;
    if (h.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(h)) { if (privateIp(h.replace(/^\[|\]$/g, ''))) return null; }
    if (u.href.length > 500) return null;
    return u.href;
}

// A Retner account's own address ends in the account id. It belongs in the Retner card
// (retner-link.js), with Retner's key: a destination made here has a secret Retner refuses.
const RETNER_PATH = /^\/api\/retner-push\/webhook\/([0-9a-f]{24})$/;
function retnerAccountOf(href) {
    const m = RETNER_PATH.exec(new URL(href).pathname);
    return m ? m[1] : null;
}
const useRetnerCard = () => Object.assign(new Error('This is a Retner address. Paste it in the Retner box on this page, together with its secret key.'), { status: 400 });

// Private, loopback, link-local, carrier-grade NAT, multicast and reserved ranges.
function privateIp(ip) {
    const s = String(ip || '').toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return privateIp(mapped[1]);
    const hex = s.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);   // the URL parser's form of ::ffff:a.b.c.d
    if (hex) { const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16); return privateIp([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.')); }
    const m = s.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])];
        return a === 10 || a === 127 || a === 0 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
            || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0);
    }
    if (s.indexOf(':') === -1) return false;
    return s === '::' || s === '::1' || /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
}

// The name must not resolve to an internal address at send time (DNS can change
// after the URL was saved).
async function publicHost(url) {
    let host;
    try { host = new URL(url).hostname.replace(/^\[|\]$/g, ''); } catch { return false; }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.indexOf(':') !== -1) return !privateIp(host);
    try {
        const list = await require('dns').promises.lookup(host, { all: true, verbatim: true });
        return list.length > 0 && list.every((a) => !privateIp(a.address));
    } catch { return false; }
}
const cleanEvents = (list) => [...new Set((Array.isArray(list) ? list : []).filter((e) => EVENTS.indexOf(e) !== -1))];
const newSecret = () => 'whsec_' + crypto.randomBytes(24).toString('hex');
const mask = (s) => (s ? s.slice(0, 10) + '••••••' + s.slice(-4) : '');

function publicDestination(d, showSecret) {
    return {
        id: d.id, name: d.name, url: d.url, events: d.events || [], send_pii: d.send_pii, preset: d.preset, status: d.status,
        consecutive_failures: d.consecutive_failures, last_success_at: d.last_success_at, last_failure_at: d.last_failure_at,
        secret: showSecret ? d.secret : mask(d.secret), created_at: d.created_at,
    };
}

// ------------------------------------------------------------ destinations
async function list(db, storeId) {
    await ensureTables(db);
    const { rows } = await db.query('SELECT * FROM webhook_destinations WHERE store_id = $1 ORDER BY id', [storeId]);
    // The linked Retner account has its own block (GET /my-store/retner); its URL and secret are not the merchant's to edit.
    return rows.filter((d) => !d.retner_account_id).map((d) => publicDestination(d, false));
}

async function create(db, storeId, input) {
    await ensureTables(db);
    const i = input || {};
    const href = validUrl(i.url);
    if (!href) throw Object.assign(new Error('Use a public https:// URL.'), { status: 400 });
    if (retnerAccountOf(href)) throw useRetnerCard();
    const events = cleanEvents(i.events);
    if (!events.length) throw Object.assign(new Error('Choose at least one event.'), { status: 400 });
    const { rows: cnt } = await db.query('SELECT COUNT(*)::int AS n FROM webhook_destinations WHERE store_id = $1', [storeId]);
    if (cnt[0].n >= 10) throw Object.assign(new Error('Up to 10 destinations per store.'), { status: 400 });
    const { rows } = await db.query(
        `INSERT INTO webhook_destinations (store_id, name, url, secret, events, send_pii, preset) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [storeId, String(i.name || 'Webhook').trim().slice(0, 60) || 'Webhook', href, newSecret(), events, i.send_pii !== false, ['retner', 'custom'].indexOf(i.preset) !== -1 ? i.preset : 'custom']);
    return publicDestination(rows[0], true); // the secret is shown once, on create
}

async function update(db, storeId, id, input) {
    await ensureTables(db);
    const i = input || {};
    const { rows: cur } = await db.query('SELECT * FROM webhook_destinations WHERE id = $1 AND store_id = $2', [id, storeId]);
    if (!cur[0]) throw Object.assign(new Error('Destination not found'), { status: 404 });
    const d = cur[0];
    const href = i.url !== undefined ? validUrl(i.url) : d.url;
    if (!href) throw Object.assign(new Error('Use a public https:// URL.'), { status: 400 });
    if (retnerAccountOf(href)) throw useRetnerCard();
    const events = i.events !== undefined ? cleanEvents(i.events) : d.events;
    if (!events.length) throw Object.assign(new Error('Choose at least one event.'), { status: 400 });
    const status = ['active', 'paused'].indexOf(i.status) !== -1 ? i.status : d.status;
    const { rows } = await db.query(
        `UPDATE webhook_destinations SET name = $3, url = $4, events = $5, send_pii = $6, status = $7,
            consecutive_failures = CASE WHEN $7 = 'active' AND status <> 'active' THEN 0 ELSE consecutive_failures END, updated_at = NOW()
         WHERE id = $1 AND store_id = $2 RETURNING *`,
        [id, storeId, i.name !== undefined ? (String(i.name).trim().slice(0, 60) || d.name) : d.name, href, events, i.send_pii !== undefined ? !!i.send_pii : d.send_pii, status]);
    return publicDestination(rows[0], false);
}

async function rotateSecret(db, storeId, id) {
    await ensureTables(db);
    const { rows } = await db.query('UPDATE webhook_destinations SET secret = $3, updated_at = NOW() WHERE id = $1 AND store_id = $2 RETURNING *', [id, storeId, newSecret()]);
    if (!rows[0]) throw Object.assign(new Error('Destination not found'), { status: 404 });
    return publicDestination(rows[0], true);
}

async function remove(db, storeId, id) {
    await ensureTables(db);
    await db.query("UPDATE webhook_deliveries SET status = 'cancelled' WHERE destination_id = $1 AND store_id = $2 AND status = 'pending'", [id, storeId]);
    const { rowCount } = await db.query('DELETE FROM webhook_destinations WHERE id = $1 AND store_id = $2', [id, storeId]);
    return rowCount > 0;
}

// ------------------------------------------------------------ emitting
function eventId() { return 'evt_' + Date.now().toString(36) + crypto.randomBytes(6).toString('hex'); }
const envelope = (storeId, type, data) => ({ id: eventId(), type, occurred_at: new Date().toISOString(), store: { id: storeId, domain: storeId + '.myshopify.com' }, data: data || {} });

// Deliver right after emit, without making the caller wait. Off unless the server
// sets webhooks.autoDeliver = true. One run per store at a time: events written
// while it runs get one more run after it. Whatever fails or is cut off (a
// serverless function frozen after its response) stays 'pending' and the cron sends
// it; a run next to the cron's is safe, deliverDue claims each row first.
const kicks = new Map();   // store id -> 'waiting' | 'running' | 'again'
function kick(db, storeId) {
    if (!module.exports.autoDeliver) return;
    if (kicks.has(storeId)) { if (kicks.get(storeId) === 'running') kicks.set(storeId, 'again'); return; }
    kicks.set(storeId, 'waiting');
    const timer = setTimeout(async () => {
        kicks.set(storeId, 'running');
        try { await deliverDue(db, { onlyStore: storeId, limit: 25 }); }
        catch (e) { console.error('Webhook kick error:', e.message); }
        const again = kicks.get(storeId) === 'again';
        kicks.delete(storeId);
        if (again) kick(db, storeId);
    }, 200);
    if (timer.unref) timer.unref();
}

// onlyDestinationId: send to one destination regardless of its event list (test sends).
async function emit(db, storeId, type, data, { onlyDestinationId } = {}) {
    await ensureTables(db);
    if (EVENTS.indexOf(type) === -1 && type !== 'webhook.test') throw new Error('Unknown webhook event ' + type);
    const payload = envelope(storeId, type, data);
    const id = payload.id;
    const params = [storeId];
    let where = "store_id = $1 AND status = 'active'";
    if (onlyDestinationId) { params.push(onlyDestinationId); where = 'store_id = $1 AND id = $2'; }
    else { params.push(type); where += ' AND $2 = ANY(events)'; }
    const { rows: dests } = await db.query(`SELECT id FROM webhook_destinations WHERE ${where}`, params);
    if (!dests.length) return { id, deliveries: 0 };
    await db.query('INSERT INTO webhook_events (id, store_id, type, payload) VALUES ($1, $2, $3, $4)', [id, storeId, type, JSON.stringify(payload)]);
    for (const d of dests) await db.query('INSERT INTO webhook_deliveries (event_id, destination_id, store_id) VALUES ($1, $2, $3)', [id, d.id, storeId]);
    kick(db, storeId);
    return { id, deliveries: dests.length };
}

// Drops phone/email from a payload for destinations that must not receive them.
// data.contact (consent.changed) is nothing but the phone/email, so it goes whole.
function stripPii(payload) {
    const p = JSON.parse(JSON.stringify(payload));
    const c = p.data && p.data.customer;
    if (c) { delete c.phone; delete c.email; delete c.first_name; delete c.last_name; }
    if (p.data) delete p.data.contact;
    return p;
}

function sign(secret, body, ts) {
    const t = ts || Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', secret).update(t + '.' + body).digest('hex');
    return { header: `t=${t},v1=${v1}`, t, v1 };
}

// For receivers (and the inbound consent endpoint): constant-time check with a replay window.
function verify(secret, body, header, { toleranceSec = 300, now = Date.now() } = {}) {
    const parts = {};
    String(header || '').split(',').forEach((kv) => { const [k, v] = kv.split('='); if (k && v) parts[k.trim()] = v.trim(); });
    const t = parseInt(parts.t, 10);
    if (!t || !parts.v1 || Math.abs(now / 1000 - t) > toleranceSec) return false;
    const expected = crypto.createHmac('sha256', secret).update(t + '.' + body).digest('hex');
    const a = Buffer.from(expected, 'hex'), b = Buffer.from(parts.v1, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ------------------------------------------------------------ delivery (cron)
// A contact who withdrew after the event was queued: their phone/email are
// taken out; an intent event left with no contact is not sent at all.
async function stillAllowed(db, payload) {
    const c = payload && payload.data && payload.data.customer;
    if (!c || !c.profile_id || (!c.phone && !c.email)) return true;
    const { rows } = await db.query('SELECT * FROM push_profiles WHERE id = $1', [c.profile_id]);
    const p = rows[0];
    if (!p) { delete c.phone; delete c.email; delete c.first_name; return !needsContact(payload.type); }
    let un = p.unsubscribed || {};
    if (typeof un === 'string') { try { un = JSON.parse(un) || {}; } catch (e) { un = {}; } }
    if (c.phone && !p.whatsapp_consent && !p.sms_consent && (un.whatsapp || un.sms)) delete c.phone;
    if (c.email && !p.email_consent && un.email) delete c.email;
    if (!c.phone && !c.email) { delete c.first_name; return !needsContact(payload.type); }
    return true;
}

async function deliverDue(db, { fetch: fetchImpl = globalThis.fetch, now = new Date(), limit = 100, onlyStore = null, concurrency = 8 } = {}) {
    await ensureTables(db);
    // Claim a batch so parallel cron runs do not send the same delivery twice.
    const { rows } = await db.query(
        `UPDATE webhook_deliveries SET next_attempt_at = $1::timestamptz + INTERVAL '10 minutes'
         WHERE id IN (SELECT id FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= $1 AND ($3::text IS NULL OR store_id = $3)
                      ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED)
         RETURNING id, event_id, destination_id, store_id, attempts`, [now, limit, onlyStore]);
    const out = { sent: 0, failed: 0, dead: 0 };
    if (!rows.length) return out;
    const realFetch = fetchImpl === globalThis.fetch;
    // The batch shares a few destinations and events: each is read once, not once per delivery.
    const { rows: dr } = await db.query('SELECT * FROM webhook_destinations WHERE id = ANY($1::int[])', [[...new Set(rows.map((r) => r.destination_id))]]);
    const { rows: er } = await db.query('SELECT id, payload FROM webhook_events WHERE id = ANY($1::text[])', [[...new Set(rows.map((r) => r.event_id))]]);
    const dests = new Map(dr.map((d) => [d.id, d])), events = new Map(er.map((e) => [e.id, e]));
    // Destination id -> its results in this batch, written once at the end:
    // ok = one got through, failed = failures since then, gone = how many of those were a 404.
    const tally = new Map();
    const one = async (dl) => {
        const dest = dests.get(dl.destination_id), ev = events.get(dl.event_id);
        if (!dest || !ev || dest.status === 'disabled') { await db.query("UPDATE webhook_deliveries SET status = 'cancelled' WHERE id = $1", [dl.id]); return; }
        if (dest.status === 'paused') { await db.query("UPDATE webhook_deliveries SET next_attempt_at = $2::timestamptz + INTERVAL '1 hour' WHERE id = $1", [dl.id, now]); return; }
        const payload = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : structuredClone(ev.payload);   // stillAllowed changes it, and the event can go to several destinations
        if (!(await stillAllowed(db, payload))) { await db.query("UPDATE webhook_deliveries SET status = 'cancelled' WHERE id = $1", [dl.id]); return; }
        const body = JSON.stringify(dest.send_pii ? payload : stripPii(payload));
        const sig = sign(dest.secret, body);
        const started = Date.now();
        let status = 0, error = null;
        try {
            if (realFetch && !(await publicHost(dest.url))) throw new Error('address not allowed');
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
            const res = await fetchImpl(dest.url, {
                method: 'POST', signal: ctrl.signal, redirect: 'manual',
                headers: { 'Content-Type': 'application/json', 'User-Agent': 'Retner-Webhooks/1.0', 'X-Retner-Event': payload.type, 'X-Retner-Event-Id': payload.id, 'X-Retner-Delivery': String(dl.id), 'X-Retner-Signature': sig.header },
                body,
            });
            clearTimeout(timer);
            status = res.status;
        } catch (e) { error = e && e.name === 'AbortError' ? 'timeout' : String((e && e.message) || e).slice(0, 200); }
        const ms = Date.now() - started;
        const attempts = dl.attempts + 1;
        const t = tally.get(dest.id) || { ok: false, failed: 0, gone: 0 };
        tally.set(dest.id, t);
        if (status >= 200 && status < 300) {
            Object.assign(t, { ok: true, failed: 0, gone: 0 });
            await db.query("UPDATE webhook_deliveries SET status = 'delivered', attempts = $2, last_http_status = $3, last_error = NULL, last_duration_ms = $4, delivered_at = NOW() WHERE id = $1", [dl.id, attempts, status, ms]);
            out.sent++;
        } else {
            t.failed++;
            if (status === 404) t.gone++;
            const dead = attempts > BACKOFF_SECONDS.length;
            const next = new Date(now.getTime() + (BACKOFF_SECONDS[Math.min(attempts - 1, BACKOFF_SECONDS.length - 1)] * 1000));
            await db.query('UPDATE webhook_deliveries SET status = $2, attempts = $3, last_http_status = $4, last_error = $5, last_duration_ms = $6, next_attempt_at = $7 WHERE id = $1',
                [dl.id, dead ? 'dead' : 'pending', attempts, status || null, error || ('HTTP ' + status), ms, next]);
            if (dead) out.dead++; else out.failed++;
        }
    };
    // A few at a time: one slow endpoint (10 s timeout) does not hold up the rest.
    let next = 0;
    const worker = async () => { while (next < rows.length) { const dl = rows[next++]; try { await one(dl); } catch (e) { console.error('Webhook delivery error:', e.message); } } };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, rows.length)) }, worker));
    for (const [id, t] of tally) {
        if (t.ok) await db.query('UPDATE webhook_destinations SET consecutive_failures = 0, last_success_at = NOW() WHERE id = $1', [id]);
        // A linked Retner account is not switched off while Retner is down: the merchant could not
        // switch it on again. Only Retner saying "no such connection" (404) ends it.
        if (t.failed) await db.query(
            `UPDATE webhook_destinations SET consecutive_failures = consecutive_failures + $3, last_failure_at = NOW(),
                status = CASE WHEN (retner_account_id IS NULL OR $4) AND consecutive_failures + $3 >= $2 THEN 'disabled' ELSE status END WHERE id = $1`,
            [id, DISABLE_AFTER_FAILURES, t.failed, t.gone === t.failed]);
    }
    return out;
}

// One signed POST to one destination, outside the outbox: no retry, no log row. For the
// first word to a new Retner link (webhook.test: its answer decides whether the link is
// kept) and the last word to one that is about to be deleted (integration.disconnected,
// where a queued delivery would be cancelled with it). Returns the HTTP status, 0 when
// there was no answer. Never throws.
async function sendDirect(dest, type, data, { fetch: fetchImpl = globalThis.fetch } = {}) {
    const payload = envelope(dest.store_id, type, data);
    const body = JSON.stringify(payload);
    try {
        if (fetchImpl === globalThis.fetch && !(await publicHost(dest.url))) return 0;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
        const res = await fetchImpl(dest.url, {
            method: 'POST', signal: ctrl.signal, redirect: 'manual',
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'Retner-Webhooks/1.0', 'X-Retner-Event': type, 'X-Retner-Event-Id': payload.id, 'X-Retner-Delivery': '0', 'X-Retner-Signature': sign(dest.secret, body).header },
            body,
        });
        clearTimeout(timer);
        return res.status;
    } catch (e) { return 0; }
}

// ------------------------------------------------------------ log and replay
async function deliveries(db, storeId, destinationId, limit = 50) {
    await ensureTables(db);
    const { rows } = await db.query(
        `SELECT d.id, d.event_id, e.type, d.status, d.attempts, d.last_http_status, d.last_error, d.last_duration_ms, d.next_attempt_at, d.delivered_at, d.created_at
         FROM webhook_deliveries d JOIN webhook_events e ON e.id = d.event_id
         WHERE d.store_id = $1 AND d.destination_id = $2 ORDER BY d.created_at DESC LIMIT $3`, [storeId, destinationId, Math.min(200, Math.max(1, Number(limit) || 50))]);
    return rows;
}

async function replay(db, storeId, deliveryId) {
    await ensureTables(db);
    const { rows } = await db.query(
        `UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = NOW() WHERE id = $1 AND store_id = $2 AND status IN ('dead', 'delivered', 'cancelled') RETURNING id`, [deliveryId, storeId]);
    return rows.length > 0;
}

module.exports = { EVENTS, LIVE_EVENTS, CUSTOM_EVENT, LIVE_NAMES, needsContact, BACKOFF_SECONDS, autoDeliver: false, ensureTables, validUrl, retnerAccountOf, privateIp, publicHost, list, create, update, rotateSecret, remove, emit, stripPii, sign, verify, deliverDue, sendDirect, newSecret, deliveries, replay };
