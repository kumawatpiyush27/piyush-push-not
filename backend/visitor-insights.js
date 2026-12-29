'use strict';
// Visitor insights for the dashboard: the Visitors overview, Live activity,
// High-intent users and Identified users pages.
//
// Read-only. Everything is computed from what the collector already stores
// (push_visitors, push_events, see visitors.js) and from push_profiles.
// "Identified" means the visitor was linked to a contact by a trusted source
// (lead popup, checkout, login, order): push_visitors.identified_at is set. A
// browser that only has a push subscription is not identified.
const visitors = require('./visitors');
const journey = require('./journey');

const jsonOf = (v) => { if (typeof v !== 'string') return v || null; try { return JSON.parse(v); } catch (e) { return null; } };

const DAY = 86400000;
const MAX_ROWS = 20000;   // also written as a literal in the SQL below
const MAX_RANGE_DAYS = 90;   // anonymous events are kept for 90 days (visitors.EVENT_RETENTION_DAYS)

// ------------------------------------------------------------ time
function validTz(tz) {
    if (typeof tz !== 'string' || tz.length > 64 || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
function tzOffsetMs(tz, at) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const p = {};
    for (const x of f.formatToParts(at)) p[x.type] = x.value;
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(at.getTime() / 1000) * 1000;
}
// 'YYYY-MM-DD' of an instant in a time zone.
const dayIn = (tz, at) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
// The instant at which 'YYYY-MM-DD' starts in a time zone.
function startOfDay(tz, ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    const guess = new Date(Date.UTC(y, m - 1, d));
    const t = guess.getTime() - tzOffsetMs(tz, guess);
    return new Date(guess.getTime() - tzOffsetMs(tz, new Date(t)));
}
function shiftDay(ymd, days) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v) => typeof v === 'string' && RE_DAY.test(v) && !Number.isNaN(new Date(v + 'T00:00:00Z').getTime());

// The period a page shows: whole days in the merchant's time zone.
//   { days: 7 }                       the last 7 days, today included
//   { from: '2026-12-01', to: '…' }   both days included
//   { days: 'all' }                   everything (only where `allowAll`)
// Returns { tz, from, to, since, until (exclusive), days, all }.
function rangeOf({ days, from, to, tz } = {}, { now = new Date(), maxDays = MAX_RANGE_DAYS, allowAll = false, fallbackDays = 7 } = {}) {
    const zone = validTz(tz) ? tz : 'UTC';
    const today = dayIn(zone, now);
    if (allowAll && String(days) === 'all') {
        return { tz: zone, from: null, to: today, since: new Date(0), until: startOfDay(zone, shiftDay(today, 1)), days: null, all: true };
    }
    let a, b;
    if (isDay(from) && isDay(to)) {
        a = from <= to ? from : to; b = from <= to ? to : from;
        if (b > today) b = today;
        if (a > b) a = b;
    } else {
        const n = Math.min(maxDays, Math.max(1, parseInt(days, 10) || fallbackDays));
        b = today; a = shiftDay(today, -(n - 1));
    }
    const count = Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / DAY) + 1;
    if (count > maxDays) a = shiftDay(b, -(maxDays - 1));
    return { tz: zone, from: a, to: b, since: startOfDay(zone, a), until: startOfDay(zone, shiftDay(b, 1)), days: Math.min(count, maxDays), all: false };
}
function dayList(range) {
    const out = [];
    for (let d = range.from; d <= range.to; d = shiftDay(d, 1)) out.push(d);
    return out;
}

// ------------------------------------------------------------ helpers
const nameOf = (p) => [p.first_name, p.last_name].filter(Boolean).join(' ').trim() || null;
function contactOf(p) {
    if (!p) return null;
    return {
        id: p.id, name: nameOf(p), phone: p.phone || null, email: p.email || null,
        push_consent: !!p.push_consent, sms_consent: !!p.sms_consent, whatsapp_consent: !!p.whatsapp_consent, email_consent: !!p.email_consent,
        orders_count: Number(p.orders_count) || 0, total_spent: Number(p.total_spent) || 0, currency: p.currency || null, last_order_at: p.last_order_at || null,
    };
}
// "meta · diwali" / "google.com" / "Direct" from a visitor's first_source.
function sourceLabel(src) {
    const s = src || {};
    if (s.utm_source) return String(s.utm_source).toLowerCase();
    if (s.referrer) {
        const host = String(s.referrer).replace(/^https?:\/\//i, '').split(/[/?#]/)[0].replace(/^www\./i, '').toLowerCase();
        if (host) return host;
    }
    return 'direct';
}
async function profilesById(db, storeId, ids) {
    const map = new Map();
    const list = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    for (let i = 0; i < list.length; i += 5000) {
        const { rows } = await db.query(`SELECT id, first_name, last_name, phone, email, push_consent, sms_consent, whatsapp_consent, email_consent, orders_count, total_spent, currency, last_order_at, merged_into FROM push_profiles WHERE store_id = $1 AND id = ANY($2::int[])`, [storeId, list.slice(i, i + 5000)]);
        for (const r of rows) map.set(Number(r.id), r);
    }
    return map;
}
const page = (list, limit, offset, max = 200) => {
    const lim = Math.min(max, Math.max(1, Number(limit) || 50)), off = Math.max(0, Number(offset) || 0);
    return { rows: list.slice(off, off + lim), limit: lim, offset: off };
};
// What an event was about, for one line of text in a list.
function eventBrief(e) {
    if (!e) return null;
    const p = e.props || {};
    return {
        type: e.type, ts: e.ts, page_url: e.page_url || null,
        title: p.title || p.query || p.handle || null,
        image: typeof p.image === 'string' && /^https:\/\//.test(p.image) ? p.image : null,
        price: p.price !== undefined && p.price !== null ? Number(p.price) : null,
        cart_value: p.cart_value !== undefined && p.cart_value !== null ? Number(p.cart_value) : null,
        currency: p.currency || null,
        kind: e.type === 'signal' && p.kind ? String(p.kind).slice(0, 40) : null,
        active_ms: e.type === 'page_engaged' && p.active_ms !== undefined ? Number(p.active_ms) || 0 : null,
    };
}

// ------------------------------------------------------------ overview
// Event counts and unique visitors per day, per event type and per user type,
// in one pass. A NULL day is the whole period, a NULL type is every type.
const EVENT_METRICS_SQL = `SELECT day, type, identified, COUNT(*)::int AS events, COUNT(DISTINCT vid)::int AS users FROM (
        SELECT to_char(e.ts AT TIME ZONE $4, 'YYYY-MM-DD') AS day, e.type AS type, (v.identified_at IS NOT NULL) AS identified, e.vid AS vid
        FROM push_events e LEFT JOIN push_visitors v ON v.store_id = e.store_id AND v.vid = e.vid
        WHERE e.store_id = $1 AND e.ts >= $2 AND e.ts < $3) x
     GROUP BY GROUPING SETS ((day, type, identified), (day, identified), (type, identified), (identified))`;

const cache = new Map();   // store|range -> { at, value }: the overview is the heaviest read
const CACHE_MS = 30000;

async function overview(db, storeId, opts = {}) {
    await visitors.ensureTables(db);
    const range = rangeOf(opts, { now: opts.now, fallbackDays: 7 });
    const key = [storeId, range.from, range.to, range.tz].join('|');
    const hit = cache.get(key);
    if (hit && !opts.fresh && Date.now() - hit.at < CACHE_MS) return hit.value;

    const period = [storeId, range.since, range.until];
    const [metrics, contacts, methods, sample, intent] = await Promise.all([
        db.query(EVENT_METRICS_SQL, [storeId, range.since, range.until, range.tz]),
        db.query(
            `SELECT COUNT(*)::int AS contacts, COUNT(p.phone)::int AS with_phone, COUNT(p.email)::int AS with_email,
                    COUNT(*) FILTER (WHERE p.push_consent OR p.sms_consent OR p.whatsapp_consent OR p.email_consent)::int AS consented,
                    COUNT(*) FILTER (WHERE p.whatsapp_consent)::int AS whatsapp, COUNT(*) FILTER (WHERE p.sms_consent)::int AS sms,
                    COUNT(*) FILTER (WHERE p.email_consent)::int AS email, COUNT(*) FILTER (WHERE p.push_consent)::int AS push
             FROM push_profiles p WHERE p.store_id = $1 AND p.merged_into IS NULL AND p.id IN (
                SELECT v.profile_id FROM push_visitors v WHERE v.store_id = $1 AND v.identified_at IS NOT NULL AND v.last_seen_at >= $2 AND v.first_seen_at < $3)`, period),
        db.query('SELECT identified_by, COUNT(*)::int AS n FROM push_visitors WHERE store_id = $1 AND identified_at >= $2 AND identified_at < $3 GROUP BY identified_by', period),
        db.query(`SELECT first_source, device FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 AND first_seen_at < $3 ORDER BY last_seen_at DESC LIMIT 20000`, period),
        highIntent(db, storeId, Object.assign({}, opts, { limit: 1, offset: 0 })),
    ]);

    // series[type][user] = { events: [per day], users: [per day] }; totals[type][user] = { events, users }.
    const days = dayList(range);
    const at = new Map(days.map((d, i) => [d, i]));
    const blank = () => ({ events: days.map(() => 0), users: days.map(() => 0) });
    const series = {}, totals = {};
    for (const r of metrics.rows) {
        const type = r.type || 'all', who = r.identified ? 'identified' : 'anonymous';
        if (r.day === null || r.day === undefined) {
            (totals[type] = totals[type] || {})[who] = { events: Number(r.events) || 0, users: Number(r.users) || 0 };
            continue;
        }
        const i = at.get(String(r.day));
        if (i === undefined) continue;
        const s = (series[type] = series[type] || {});
        const cell = (s[who] = s[who] || blank());
        cell.events[i] = Number(r.events) || 0; cell.users[i] = Number(r.users) || 0;
    }
    const all = totals.all || {};
    const identified = (all.identified && all.identified.users) || 0, anonymous = (all.anonymous && all.anonymous.users) || 0;
    const types = Object.keys(totals).filter((t) => t !== 'all').map((t) => {
        const i = totals[t].identified || { events: 0, users: 0 }, a = totals[t].anonymous || { events: 0, users: 0 };
        return { type: t, events: i.events + a.events, users: i.users + a.users, identified_events: i.events, identified_users: i.users, anonymous_events: a.events, anonymous_users: a.users };
    }).sort((x, y) => y.events - x.events);

    const byMethod = {};
    let newlyIdentified = 0;
    for (const r of methods.rows) { byMethod[r.identified_by || 'other'] = Number(r.n) || 0; newlyIdentified += Number(r.n) || 0; }
    const devices = {}, sources = {};
    for (const r of sample.rows) {
        const d = r.device || 'unknown'; devices[d] = (devices[d] || 0) + 1;
        const s = sourceLabel(r.first_source); sources[s] = (sources[s] || 0) + 1;
    }
    const c = contacts.rows[0] || {};
    const value = {
        range: { from: range.from, to: range.to, days: range.days, tz: range.tz }, days,
        visitors: identified + anonymous, identified, anonymous,
        identified_pct: identified + anonymous ? Math.round((identified / (identified + anonymous)) * 1000) / 10 : 0,
        events: ((all.identified && all.identified.events) || 0) + ((all.anonymous && all.anonymous.events) || 0),
        contacts: { total: Number(c.contacts) || 0, with_phone: Number(c.with_phone) || 0, with_email: Number(c.with_email) || 0, consented: Number(c.consented) || 0,
            whatsapp: Number(c.whatsapp) || 0, sms: Number(c.sms) || 0, email: Number(c.email) || 0, push: Number(c.push) || 0 },
        high_intent: { users: intent.total, cart_value: intent.cart_value, currency: intent.currency },
        newly_identified: newlyIdentified, by_method: byMethod,
        devices, sources: Object.keys(sources).map((k) => ({ source: k, visitors: sources[k] })).sort((x, y) => y.visitors - x.visitors).slice(0, 8),
        sample_capped: sample.rows.length >= MAX_ROWS,
        types, series,
    };
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 500) for (const k of cache.keys()) { if (Date.now() - cache.get(k).at >= CACHE_MS) cache.delete(k); }
    return value;
}

// ------------------------------------------------------------ live
const WINDOWS = [5, 15, 30, 60, 180, 1440];

// Visitors seen in the last `minutes`, newest first, with the last thing each did.
async function live(db, storeId, { minutes, limit, now = new Date() } = {}) {
    await visitors.ensureTables(db);
    const m = WINDOWS.indexOf(Number(minutes)) !== -1 ? Number(minutes) : 30;
    const lim = Math.min(200, Math.max(1, Number(limit) || 100));
    const since = new Date(now.getTime() - m * 60000);
    const [{ rows }, counts] = await Promise.all([
        db.query(`SELECT vid, profile_id, first_seen_at, last_seen_at, sessions, first_source, device, browser, os, identified_at, identified_by, identified_on FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 ORDER BY last_seen_at DESC LIMIT $3`, [storeId, since, lim]),
        db.query('SELECT COUNT(*)::int AS active, COUNT(identified_at)::int AS identified FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2', [storeId, since]),
    ]);
    const vids = rows.map((r) => r.vid);
    const last = new Map();
    if (vids.length) {
        const ev = await db.query('SELECT DISTINCT ON (vid) vid, type, props, page_url, ts FROM push_events WHERE store_id = $1 AND vid = ANY($2::text[]) ORDER BY vid, ts DESC', [storeId, vids]);
        for (const e of ev.rows) last.set(e.vid, e);
    }
    const people = await profilesById(db, storeId, rows.map((r) => r.profile_id).filter(Boolean));
    const c = counts.rows[0] || {};
    return {
        minutes: m, active: Number(c.active) || 0, identified: Number(c.identified) || 0, anonymous: Math.max(0, (Number(c.active) || 0) - (Number(c.identified) || 0)),
        visitors: rows.map((r) => {
            const p = r.profile_id ? people.get(Number(r.profile_id)) : null;
            const known = !!r.identified_at;
            return {
                vid: r.vid, identified: known, subscriber: !known && !!r.profile_id,
                contact: known && p ? contactOf(p) : null, contact_id: p ? p.id : null,
                device: r.device || null, browser: r.browser || null, os: r.os || null,
                source: sourceLabel(r.first_source), campaign: (r.first_source && r.first_source.utm_campaign) || null, landing: (r.first_source && r.first_source.landing) || null,
                sessions: Number(r.sessions) || 1, first_seen_at: r.first_seen_at, last_seen_at: r.last_seen_at, identified_by: known ? r.identified_by : null,
                identified_at: known ? r.identified_at : null, identified_on: known ? jsonOf(r.identified_on) : null,
                last_event: eventBrief(last.get(r.vid)),
            };
        }),
    };
}

// ------------------------------------------------------------ high intent
// Known contacts who put something in the cart or went into checkout in the
// period and have not ordered since. One row per contact, with the latest cart.
const INTENT_STAGE = { added_to_cart: 1, checkout_started: 2, contact_entered: 3, address_entered: 3, payment_selected: 4 };
const STAGE_KEY = ['', 'cart', 'checkout', 'details', 'payment'];

async function intentList(db, storeId, range) {
    await visitors.ensureTables(db);
    const { rows } = await db.query(
        `SELECT profile_id, vid, type, props, page_url, ts FROM push_events
         WHERE store_id = $1 AND profile_id IS NOT NULL AND ts >= $2 AND ts < $3
           AND type IN ('added_to_cart', 'removed_from_cart', 'checkout_started', 'contact_entered', 'address_entered', 'payment_selected', 'order_placed')
         ORDER BY ts DESC LIMIT 20000`, [storeId, range.since, range.until]);
    // Newest first: the first event seen for a contact is their latest. Everything
    // older than an order is a finished purchase and does not count.
    const by = new Map();
    for (const e of rows) {
        const id = Number(e.profile_id);
        let g = by.get(id);
        if (!g) { g = { id, vid: e.vid, last_at: e.ts, stage: 0, cart_value: null, currency: null, item_count: null, products: [], seen: new Set(), closed: false, ordered: false, emptied: false, events: 0 }; by.set(id, g); }
        if (g.closed) continue;
        const p = e.props || {};
        if (e.type === 'order_placed') { g.closed = true; if (!g.events) g.ordered = true; continue; }
        g.events++;
        if (g.cart_value === null && p.cart_value !== undefined && p.cart_value !== null) {
            g.cart_value = Number(p.cart_value) || 0; g.currency = p.currency || null;
            g.item_count = p.item_count !== undefined && p.item_count !== null ? Number(p.item_count) : null;
            if (e.type === 'removed_from_cart' && g.item_count === 0) g.emptied = true;
        }
        if (e.type === 'removed_from_cart') continue;
        g.stage = Math.max(g.stage, INTENT_STAGE[e.type] || 0);
        if (e.type === 'added_to_cart' && p.title && g.products.length < 3 && !g.seen.has(String(p.product_id || p.title))) {
            g.seen.add(String(p.product_id || p.title));
            g.products.push({ product_id: p.product_id ? String(p.product_id) : null, title: String(p.title), price: p.price !== undefined && p.price !== null ? Number(p.price) : null, url: e.page_url || null });
        }
    }
    const open = [...by.values()].filter((g) => !g.ordered && !g.emptied && g.stage > 0);
    const people = await profilesById(db, storeId, open.map((g) => g.id));
    const out = [];
    for (const g of open) {
        const p = people.get(g.id);
        if (!p || p.merged_into || (!p.phone && !p.email)) continue;
        // An order that reached us only through the order webhook (no storefront event).
        if (p.last_order_at && new Date(p.last_order_at) >= new Date(g.last_at)) continue;
        out.push(Object.assign(contactOf(p), {
            vid: g.vid, stage: STAGE_KEY[g.stage], stage_rank: g.stage, cart_value: g.cart_value, cart_currency: g.currency || p.currency || null, item_count: g.item_count,
            products: g.products, last_activity_at: g.last_at, intent_events: g.events,
        }));
    }
    return { list: out, capped: rows.length >= MAX_ROWS };
}

const INTENT_SORT = {
    recent: (a, b) => new Date(b.last_activity_at) - new Date(a.last_activity_at),
    value: (a, b) => (b.cart_value || 0) - (a.cart_value || 0) || new Date(b.last_activity_at) - new Date(a.last_activity_at),
    stage: (a, b) => b.stage_rank - a.stage_rank || (b.cart_value || 0) - (a.cart_value || 0),
};

async function highIntent(db, storeId, opts = {}) {
    const range = rangeOf(opts, { now: opts.now, fallbackDays: 7 });
    const { list, capped } = await intentList(db, storeId, range);
    const sort = INTENT_SORT[opts.sort] ? opts.sort : 'recent';
    list.sort(INTENT_SORT[sort]);
    const currencies = {};
    let value = 0;
    for (const r of list) { value += r.cart_value || 0; if (r.cart_currency) currencies[r.cart_currency] = (currencies[r.cart_currency] || 0) + 1; }
    const currency = Object.keys(currencies).sort((a, b) => currencies[b] - currencies[a])[0] || null;
    const pg = opts.all ? { rows: list, limit: list.length, offset: 0 } : page(list, opts.limit, opts.offset);
    return { range: { from: range.from, to: range.to, days: range.days, tz: range.tz }, sort, total: list.length, cart_value: Math.round(value * 100) / 100, currency, capped, limit: pg.limit, offset: pg.offset, users: pg.rows };
}

// ------------------------------------------------------------ identified users
// One row per contact identified in the period: how and when we learned who
// they are, where they came from and how often they have been back.
const IDENT_SORT = {
    recent: (a, b) => new Date(b.identified_at) - new Date(a.identified_at),
    active: (a, b) => new Date(b.last_seen_at) - new Date(a.last_seen_at),
    visits: (a, b) => b.sessions - a.sessions || new Date(b.last_seen_at) - new Date(a.last_seen_at),
    spent: (a, b) => b.total_spent - a.total_spent || new Date(b.identified_at) - new Date(a.identified_at),
};

async function identified(db, storeId, opts = {}) {
    await visitors.ensureTables(db);
    const range = rangeOf(opts, { now: opts.now, allowAll: true, maxDays: 366, fallbackDays: 30 });
    const { rows } = await db.query(
        `SELECT vid, profile_id, first_seen_at, last_seen_at, sessions, first_source, device, browser, os, identified_at, identified_by, identified_on FROM push_visitors WHERE store_id = $1 AND identified_at >= $2 AND identified_at < $3 ORDER BY identified_at DESC LIMIT 20000`,
        [storeId, range.since, range.until]);
    // A contact can have several browsers: the row shows the latest identification
    // and adds up the visits.
    const by = new Map();
    for (const r of rows) {
        const id = Number(r.profile_id);
        if (!id) continue;
        const g = by.get(id);
        if (!g) {
            by.set(id, { id, vid: r.vid, identified_at: r.identified_at, identified_by: r.identified_by || null, identified_on: jsonOf(r.identified_on), source: sourceLabel(r.first_source), campaign: (r.first_source && r.first_source.utm_campaign) || null,
                device: r.device || null, browser: r.browser || null, os: r.os || null, sessions: Number(r.sessions) || 1, browsers: 1, first_seen_at: r.first_seen_at, last_seen_at: r.last_seen_at });
        } else {
            g.sessions += Number(r.sessions) || 1; g.browsers++;
            if (new Date(r.first_seen_at) < new Date(g.first_seen_at)) { g.first_seen_at = r.first_seen_at; g.source = sourceLabel(r.first_source); g.campaign = (r.first_source && r.first_source.utm_campaign) || null; }
            if (new Date(r.last_seen_at) > new Date(g.last_seen_at)) g.last_seen_at = r.last_seen_at;
        }
    }
    const people = await profilesById(db, storeId, [...by.keys()]);
    let list = [];
    for (const g of by.values()) {
        const p = people.get(g.id);
        if (!p || p.merged_into) continue;
        const c = contactOf(p);
        delete g.id;
        list.push(Object.assign(c, g));
    }
    // Where the period's contacts gave their details, before the search narrows the list.
    const pages = journey.pageReport(list.map((r) => r.identified_on));
    const q = String(opts.q || '').trim().toLowerCase().slice(0, 80);
    if (q) {
        // Phone and email are searchable only when the plan shows them.
        list = list.filter((r) => (r.name || '').toLowerCase().includes(q) || String(r.id) === q
            || (opts.searchContact && ((r.phone || '').includes(q) || (r.email || '').toLowerCase().includes(q))));
    }
    const sort = IDENT_SORT[opts.sort] ? opts.sort : 'recent';
    list.sort(IDENT_SORT[sort]);
    const withPhone = list.filter((r) => r.phone).length, withEmail = list.filter((r) => r.email).length;
    const pg = opts.all ? { rows: list, limit: list.length, offset: 0 } : page(list, opts.limit, opts.offset);
    return { range: { from: range.from, to: range.to, days: range.days, tz: range.tz, all: range.all }, sort, total: list.length, with_phone: withPhone, with_email: withEmail,
        capped: rows.length >= MAX_ROWS, limit: pg.limit, offset: pg.offset, users: pg.rows, pages };
}

// ------------------------------------------------------------ csv
const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d[\d\s.-]*$/.test(s)) s = "'" + s;   // no spreadsheet formulas
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const iso = (v) => (v ? new Date(v).toISOString() : '');
function csv(kind, rows) {
    const common = (r) => [r.id, r.name, r.phone, r.email, r.whatsapp_consent, r.sms_consent, r.email_consent, r.push_consent, r.orders_count, r.total_spent];
    const head = ['contact_id', 'name', 'phone', 'email', 'whatsapp_consent', 'sms_consent', 'email_consent', 'push_consent', 'orders', 'total_spent'];
    let cols, line;
    if (kind === 'high-intent') {
        cols = head.concat(['stage', 'cart_value', 'currency', 'items', 'products', 'last_activity']);
        line = (r) => common(r).concat([r.stage, r.cart_value, r.cart_currency, r.item_count, (r.products || []).map((p) => p.title).join(' | '), iso(r.last_activity_at)]);
    } else {
        cols = head.concat(['identified_at', 'identified_by', 'identified_on_page', 'identified_on_title', 'identified_on_product', 'source', 'campaign', 'device', 'browser', 'os', 'visits', 'first_seen', 'last_seen']);
        line = (r) => common(r).concat([iso(r.identified_at), r.identified_by, r.identified_on ? r.identified_on.label || r.identified_on.type : '', r.identified_on ? r.identified_on.title || r.identified_on.path : '',
            r.identified_on && r.identified_on.product ? r.identified_on.product.title : '', r.source, r.campaign, r.device, r.browser, r.os, r.sessions, iso(r.first_seen_at), iso(r.last_seen_at)]);
    }
    return [cols.join(',')].concat(rows.map((r) => line(r).map(cell).join(','))).join('\n');
}

module.exports = { rangeOf, overview, live, highIntent, identified, csv, sourceLabel, profilesById, contactOf, WINDOWS, MAX_ROWS, _cache: cache };
