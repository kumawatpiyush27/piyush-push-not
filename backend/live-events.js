'use strict';
// Live storefront events for webhook destinations.
//
// Every event the storefront script or the Web Pixel records for a KNOWN contact
// goes out as its own webhook, as it happens: product.viewed, cart.item_added,
// checkout.started, behaviour.detected, ... (webhooks.LIVE_EVENTS has the list).
// The receiver (Retner) starts its own journeys from them; nothing is decided here.
//
// Rules:
//   - only for a visitor already linked to a contact who agreed to at least one
//     messaging channel (same rule as cart.abandoned and visit.ended);
//   - only the events a destination of the store ticked;
//   - an anonymous visitor's events are not sent one by one: when they give their
//     details, `visitor.identified` carries the pages and behaviour so far.
//
//   forward(db, storeId, { vid, sid, profileId, source, events })  -> number queued

const webhooks = require('./webhooks');
const intent = require('./intent');
const journey = require('./journey');

const WANT_TTL_MS = 60 * 1000;      // how long a store's ticked events are remembered
const CAP_WINDOW_MS = 10 * 60 * 1000;
const CAP_PER_VISITOR = 120;        // webhooks per visitor per window (a stuck script cannot flood a destination)
const RE_CUSTOM = /^custom_[a-z0-9_]{1,40}$/;

// Storefront event type -> webhook event name (null: not sent live).
function nameOf(type) {
    const t = String(type || '');
    return webhooks.LIVE_EVENTS[t] || (RE_CUSTOM.test(t) ? webhooks.CUSTOM_EVENT : null);
}

const wantCache = new Map();   // storeId -> { at, set }
// The live events some active destination of this store asked for.
async function wanted(db, storeId, now = Date.now()) {
    const hit = wantCache.get(storeId);
    if (hit && now - hit.at < WANT_TTL_MS && now >= hit.at) return hit.set;
    const live = new Set(Object.values(webhooks.LIVE_EVENTS).concat(webhooks.CUSTOM_EVENT));
    const set = new Set();
    for (const d of await webhooks.list(db, storeId)) {
        if (d.status !== 'active') continue;
        for (const e of d.events || []) if (live.has(e)) set.add(e);
    }
    if (wantCache.size > 5000) wantCache.clear();
    wantCache.set(storeId, { at: now, set });
    return set;
}
// After a destination is added or edited (and in tests).
function forget(storeId) { if (storeId) wantCache.delete(storeId); else wantCache.clear(); }

const caps = new Map();   // store:vid -> { at, n }
function room(storeId, vid, now) {
    const k = storeId + ':' + vid;
    let c = caps.get(k);
    if (!c || now - c.at > CAP_WINDOW_MS || now < c.at) { if (caps.size > 20000) caps.clear(); c = { at: now, n: 0 }; caps.set(k, c); }
    if (c.n >= CAP_PER_VISITOR) return false;
    c.n++;
    return true;
}

const num = (v) => { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) ? undefined : n; };
const text = (v, n = 200) => (v === null || v === undefined || v === '' ? undefined : String(v).slice(0, n));

// What one webhook carries. `properties` is the event exactly as recorded
// (contact details are never in it); the blocks above it are the same facts
// under fixed names, so a receiver does not need to know each event's props.
function dataOf(customer, { vid, sid, source }, e) {
    const p = e.props && typeof e.props === 'object' ? e.props : {};
    const loc = journey.locOf(e.url);
    const pageType = journey.typeOf(loc.path, p.page_type);
    const d = {
        customer,
        visitor_id: vid,
        session_id: sid || null,
        event: { id: e.id, name: e.type, at: new Date(e.ts || Date.now()).toISOString(), source: source || 'script' },
        page: e.url ? { type: pageType, label: journey.PAGE_LABEL[pageType], path: loc.path, url: loc.url } : null,
    };
    if (p.product_id) d.product = { id: String(p.product_id), title: text(p.title), variant_id: text(p.variant_id, 40), price: num(p.price), quantity: num(p.quantity) };
    if (p.cart_value !== undefined || p.item_count !== undefined || p.cart_token) d.cart = { token: text(p.cart_token, 80), value: num(p.cart_value), items: num(p.item_count), currency: text(p.currency, 8) };
    if (e.type === 'searched') d.search = { query: text(p.query || p.q), results: num(p.results) };
    if (e.type === 'signal') d.behaviour = text(p.kind, 40) || null;
    if (RE_CUSTOM.test(e.type)) d.event.custom_name = e.type.replace(/^custom_/, '');
    d.properties = p;
    return d;
}

// Queues one webhook per event. Never throws for one bad event.
async function forward(db, storeId, { vid, sid, profileId, source, events } = {}, { now = Date.now() } = {}) {
    if (!storeId || !profileId) return 0;
    const list = (events || []).filter((e) => e && nameOf(e.type));
    if (!list.length) return 0;
    const want = await wanted(db, storeId, now);
    if (!want.size) return 0;
    const picked = list.filter((e) => want.has(nameOf(e.type)));
    if (!picked.length) return 0;
    const profile = await intent.profileById(db, profileId);
    if (!intent.reachable(profile)) return 0;
    const customer = intent.customerOf(profile);
    let queued = 0;
    for (const e of picked) {
        if (!room(storeId, vid, now)) break;
        try {
            const r = await webhooks.emit(db, storeId, nameOf(e.type), dataOf(customer, { vid, sid, source }, e));
            if (r.deliveries) queued++;
        } catch (err) { console.error('Live event webhook:', storeId, e.type, err.message); }
    }
    return queued;
}

module.exports = { nameOf, wanted, forget, dataOf, forward, CAP_PER_VISITOR };
