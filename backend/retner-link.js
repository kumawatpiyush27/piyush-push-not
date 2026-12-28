'use strict';
// The link between one push store and one Retner account: the contract is
// docs/RETNER_PUSH_INTEGRATION.md (the same file lives in the Retner repo).
//
// The link is a webhook destination that carries the Retner account
// (retner_account_id, retner_account_label). It is made in three steps:
//   connectStart()  Retner asks (signed with RETNER_PUSH_LINK_SECRET) and gets a
//                   link into the push app in Shopify admin with a 10-minute token
//   preview()       the push app shows "Connect this store to Retner account …?"
//   confirm()       the merchant clicked Allow: the destination is created, Retner is
//                   told its id and secret, and a first signed event goes out
// After that Retner calls push with the destination's own secret (connection()):
// status, disconnect, sendPush, persona, campaigns.
//
// One store ↔ one Retner account; the shop in the token must be the store of the
// session, so a link made for one shop cannot be used in another.
const jwt = require('jsonwebtoken');
const webhooks = require('./webhooks');
const intent = require('./intent');
const profiles = require('./profiles');
const personas = require('./personas');
const automations = require('./automations');

const EVENTS = ['lead.captured', 'persona.detected', 'browse.abandoned', 'cart.abandoned', 'push.clicked', 'consent.changed'];
const INSTALL_URL = 'https://apps.shopify.com/retner-smartpush-live';
const TOKEN_TTL = '10m';
const CALL_TIMEOUT_MS = 8000;

const linkSecret = () => process.env.RETNER_PUSH_LINK_SECRET || '';
const retnerUrl = () => (process.env.RETNER_APP_URL || 'https://app.retner.ai').replace(/\/$/, '');
const clientId = () => process.env.SHOPIFY_API_KEY || process.env.SHOPIFY_CLIENT_ID || 'd5c35985fb2e26a210f931c4b6a92c87';   // as plans.billingUrl
const err = (status, message) => Object.assign(new Error(message), { status });
const handleOf = (shop) => { const h = String(shop || '').trim().toLowerCase().replace(/\.myshopify\.com$/, ''); return /^[a-z0-9][a-z0-9-]{0,80}$/.test(h) ? h : null; };
const httpUrl = (v) => { try { const u = new URL(String(v || '')); return /^https?:$/.test(u.protocol) && u.href.length <= 2000 ? u.href : null; } catch (e) { return null; } };
const jsonOf = (v) => { if (typeof v !== 'string') return v || null; try { return JSON.parse(v); } catch (e) { return null; } };

// ------------------------------------------------------------ platform calls
const configured = () => !!linkSecret();
// Calls made before a connection has its own key are signed with the shared secret.
const platformSigned = (rawBody, signature) => configured() && webhooks.verify(linkSecret(), String(rawBody || ''), signature);

async function platformCall(url, body, fetchImpl) {
    const raw = JSON.stringify(body);
    try {
        if (fetchImpl === globalThis.fetch && !(await webhooks.publicHost(url))) return { ok: false, status: 0 };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS);
        const res = await fetchImpl(url, {
            method: 'POST', signal: ctrl.signal, redirect: 'manual',
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'Retner-Push/1.0', 'X-Retner-Signature': webhooks.sign(linkSecret(), raw).header },
            body: raw,
        });
        clearTimeout(timer);
        return { ok: res.status >= 200 && res.status < 300, status: res.status };
    } catch (e) { return { ok: false, status: 0 }; }
}

// ------------------------------------------------------------ the linked destination
async function linked(db, storeId) {
    await webhooks.ensureTables(db);
    const { rows } = await db.query('SELECT * FROM webhook_destinations WHERE store_id = $1 AND retner_account_id IS NOT NULL ORDER BY id DESC LIMIT 1', [storeId]);
    return rows[0] || null;
}

// Is the push app installed on this shop? The Shopify app keeps its sessions in this
// database and deletes them in its uninstall webhook, so a session is the answer. A
// database without that table (the backend alone) falls back to the store row, which
// the app creates when the merchant first opens it.
async function installed(db, storeId) {
    try {
        const { rows } = await db.query('SELECT id FROM "Session" WHERE shop = $1 LIMIT 1', [storeId + '.myshopify.com']);
        return rows.length > 0;
    } catch (e) {
        if (e.code !== '42P01') throw e;
        return !!(await automations.loadStore(db, storeId));
    }
}

const ELSEWHERE = 'This store is already connected to another Retner account. Disconnect it first.';
const otherAccount = (dest, accountId) => !!dest && dest.retner_account_id !== String(accountId);

// ------------------------------------------------------------ connect
// Retner → push. Body: { request_id, shop, account: { id, label }, webhook_url, return_url }.
async function connectStart(db, body) {
    const b = body || {}, account = b.account || {};
    const storeId = handleOf(b.shop), hook = webhooks.validUrl(b.webhook_url), back = httpUrl(b.return_url);
    if (!storeId || !b.request_id || !account.id || !hook || !back) throw err(400, 'request_id, shop, account.id, a public https webhook_url and return_url are required');
    if (otherAccount(await linked(db, storeId), account.id)) throw err(409, 'linked_elsewhere');
    if (!(await installed(db, storeId))) return { success: true, installed: false, install_url: INSTALL_URL };
    const claims = { request_id: String(b.request_id), shop: storeId + '.myshopify.com', account: { id: String(account.id), label: String(account.label || '').slice(0, 120) }, webhook_url: hook, return_url: back };
    const token = jwt.sign(claims, linkSecret(), { algorithm: 'HS256', expiresIn: TOKEN_TTL });
    return { success: true, installed: true, open_url: `https://admin.shopify.com/store/${storeId}/apps/${clientId()}/app/integrations?retner_connect=${encodeURIComponent(token)}` };
}

function readToken(token, storeId) {
    if (!configured()) throw err(503, 'Connecting to Retner is not set up on this server yet.');
    let c;
    try { c = jwt.verify(String(token || ''), linkSecret(), { algorithms: ['HS256'] }); }
    catch (e) { throw err(400, 'This connect link has expired. Start again from Retner → Integrations.'); }
    if (!c.account || !c.account.id || !c.webhook_url || !c.return_url) throw err(400, 'This connect link is not valid.');
    if (handleOf(c.shop) !== storeId) throw err(403, 'This connect link is for another store.');
    return c;
}

async function preview(db, storeId, token) {
    const c = readToken(token, storeId);
    const cur = await linked(db, storeId);
    if (otherAccount(cur, c.account.id)) throw err(409, ELSEWHERE);
    return { success: true, account_label: c.account.label, shop: c.shop, connected: !!cur };
}

const REFUSED = { 410: 'This connect request has expired. Start again from Retner → Integrations.', 409: 'Retner says this is not the Shopify store of that account.' };

// The merchant clicked Allow. The new destination is saved first (Retner needs its id
// and secret) and taken away again when Retner refuses; one from an earlier connect of
// the same account goes only once the new one is accepted.
async function confirm(db, storeId, token, { fetch: fetchImpl = globalThis.fetch } = {}) {
    const c = readToken(token, storeId);
    const old = await linked(db, storeId);
    if (otherAccount(old, c.account.id)) throw err(409, ELSEWHERE);
    const { rows } = await db.query(
        `INSERT INTO webhook_destinations (store_id, name, url, secret, events, send_pii, preset, retner_account_id, retner_account_label) VALUES ($1, 'Retner', $2, $3, $4, TRUE, 'retner', $5, $6) RETURNING *`,
        [storeId, c.webhook_url, webhooks.newSecret(), EVENTS, c.account.id, c.account.label]);
    const dest = rows[0];
    const done = await platformCall(new URL('/api/retner-push/connect/complete', c.webhook_url).href, { request_id: c.request_id, shop: c.shop, destination_id: dest.id, secret: dest.secret }, fetchImpl);
    if (!done.ok) {
        await webhooks.remove(db, storeId, dest.id);
        throw err(REFUSED[done.status] ? done.status : 502, REFUSED[done.status] || 'Retner could not be reached. Try again in a minute.');
    }
    if (old) await webhooks.remove(db, storeId, old.id);
    // The first signed event is what marks the connection verified in Retner. If it
    // does not get through now it stays queued and the cron sends it.
    await webhooks.emit(db, storeId, 'webhook.test', { message: 'Connected to Retner' }, { onlyDestinationId: dest.id });
    await webhooks.deliverDue(db, { limit: 5, onlyStore: storeId, fetch: fetchImpl }).catch((e) => console.error('Retner first event error:', e.message));
    return { success: true, return_url: c.return_url };
}

// What the dashboard and the push app show.
async function state(db, storeId) {
    const d = await linked(db, storeId);
    return {
        success: true, connected: !!d, account_label: d ? d.retner_account_label : null, status: d ? d.status : null,
        last_success_at: d ? d.last_success_at : null, last_failure_at: d ? d.last_failure_at : null,
        get_retner_url: process.env.RETNER_SHOPIFY_APP_URL || null, retner_url: retnerUrl(),
    };
}

// Ends the link. `notify` tells Retner (best effort, one try, sent directly: a queued
// delivery would be cancelled together with the destination). `wait: false` does not
// hold the caller up for Retner's answer (the uninstall webhook has seconds to reply).
async function disconnect(db, storeId, { notify = true, wait = true, reason = 'merchant', fetch: fetchImpl = globalThis.fetch } = {}) {
    let ended = false;
    for (let i = 0; i < 3; i++) {   // more than one only if two connects raced
        const d = await linked(db, storeId);
        if (!d) break;
        const told = notify ? webhooks.sendDirect(d, 'integration.disconnected', { reason }, { fetch: fetchImpl }) : null;   // never rejects
        if (told && wait) await told;
        await webhooks.remove(db, storeId, d.id);
        ended = true;
    }
    return ended;
}

// ------------------------------------------------------------ connection calls (Retner → push)
// Signed with the linked destination's secret, the scheme of /webhooks/inbound/consent:
//   X-Retner-Shop, X-Retner-Destination, X-Retner-Signature. Returns the destination or null.
async function connection(db, { shop, destinationId, rawBody, signature }) {
    const storeId = handleOf(shop), id = parseInt(destinationId, 10);
    if (!storeId || !id || !signature) return null;
    await webhooks.ensureTables(db);
    const { rows } = await db.query('SELECT * FROM webhook_destinations WHERE id = $1 AND store_id = $2', [id, storeId]);
    const d = rows[0];
    if (!d || !d.retner_account_id || !webhooks.verify(d.secret, String(rawBody || ''), signature)) return null;
    return d;
}

const status = (d) => ({ success: true, connected: true, status: d.status, events: d.events || [], last_success_at: d.last_success_at, last_failure_at: d.last_failure_at });

// Retner keeps phones as digits with the country code and no "+"; normPhone reads both.
async function contactByPhone(db, storeId, phone) {
    const p = profiles.normPhone(phone);
    if (!p) return null;
    const { rows } = await db.query('SELECT id FROM push_profiles WHERE store_id = $1 AND phone = $2 AND merged_into IS NULL LIMIT 1', [storeId, p]);
    return rows[0] ? rows[0].id : null;
}

// A push a Retner journey asked for, to every browser of the contact with that phone.
// It is logged like an automated push (automation 'retner_journey'): it counts in usage
// and in the daily cap, and its click comes back through /n/c with the journey's `ref`.
// Body: { phone, title, body, url, image?, ref? }.
async function sendPush(ctx, dest, body, { now = new Date() } = {}) {
    const b = body || {}, db = ctx.db, storeId = dest.store_id;
    const title = String(b.title || '').trim(), url = httpUrl(b.url);
    if (!title || !url) throw err(400, 'title and a http(s) url are required');
    const refId = b.ref && typeof b.ref === 'object' ? JSON.stringify(b.ref) : null;
    if (refId && refId.length > 1000) throw err(400, 'ref is too long');
    const miss = (reason) => ({ success: true, reachable: false, sent: 0, reason });
    const profileId = await contactByPhone(db, storeId, b.phone);
    if (!profileId) return miss('no_contact');
    const { rows: subs } = await db.query(`SELECT endpoint, keys FROM subscriptions WHERE store_id = $1 AND profile_id = $2 AND status IS DISTINCT FROM 'expired'`, [storeId, profileId]);
    if (!subs.length) return miss('no_subscription');
    const capped = await automations.cappedEndpoints(db, subs.map((s) => s.endpoint), now);
    const open = subs.filter((s) => !capped.has(s.endpoint));
    if (!open.length) return miss('daily_cap');
    const store = (await automations.loadStore(db, storeId)) || { store_id: storeId };
    let sent = 0;
    for (const sub of open) {
        const r = await automations.sendAutomated(ctx, { store, automation: intent.JOURNEY, sub, refId, title, body: b.body, image: b.image, targetUrl: url });
        if (r.ok) sent++;
    }
    return sent ? { success: true, reachable: true, sent } : miss('send_failed');
}

// The latest persona read of the contact with this phone (a journey's Split by persona).
async function persona(db, storeId, phone, { now = Date.now() } = {}) {
    const profileId = await contactByPhone(db, storeId, phone);
    if (!profileId) return { success: true, found: false };
    let rows;
    try { ({ rows } = await db.query('SELECT last_seen_at, personas FROM push_visitors WHERE store_id = $1 AND profile_id = $2 AND persona_at IS NOT NULL ORDER BY last_seen_at DESC LIMIT 1', [storeId, profileId])); }
    catch (e) { if (e.code !== '42P01' && e.code !== '42703') throw e; rows = []; }   // no visitor data on this install yet
    const a = rows[0] ? jsonOf(rows[0].personas) : null;
    if (!a || !a.metrics || !a.metrics.events) return { success: true, found: false };
    // "Left" is worked out now: the saved estimate may be from while they were still browsing.
    const left = !a.ordered && new Date(now).getTime() - new Date(rows[0].last_seen_at).getTime() >= personas.IDLE_MIN * 60000;
    const keys = (a.personas || []).filter((p) => p.confidence !== 'low').map((p) => p.key);
    return { success: true, found: true, persona: { primary: a.primary || null, concern: a.concern || null, style: a.style || null, stage: a.stage, left, ordered: !!a.ordered, keys, focus: a.focus || null } };
}

async function campaigns(db, storeId) {
    const { rows } = await db.query('SELECT id, title FROM campaigns WHERE store_id = $1 ORDER BY created_at DESC LIMIT 50', [storeId]);
    return { success: true, campaigns: rows.map((c) => ({ id: c.id, name: c.title })) };
}

module.exports = { EVENTS, INSTALL_URL, configured, platformSigned, connectStart, preview, confirm, state, disconnect, connection, status, sendPush, persona, campaigns };
