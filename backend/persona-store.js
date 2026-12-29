'use strict';
// Personas on visitors: reads a visitor's events, runs personas.analyze() and
// keeps the result on push_visitors.
//
//   persona        the leading persona (what probably holds them back, else how they shop)
//   persona_tags   every persona read, plus stage:<stage>, concern:<key> and "left"
//   personas       the whole estimate (scores, confidence, the behaviour behind it)
//   persona_at     when it was last worked out
//   persona_final  true once the visit is over (30 quiet minutes): "left" is then known
//
// run() is called from the cron. A visitor is worked out again whenever new events
// arrived after the last estimate, and once more when the visit has ended. When the
// visitor is a known contact, the result is also written on the contact as tags
// (persona:<key>, left:<stage>), so segments, exports and webhooks can use it.
//
// The estimate also carries the visitor's path (journey.js: entry page, exit
// page, pages, products by interest, micro-behaviour). When a known, reachable
// contact's visit ends, the whole reading goes out once as a `visit.ended`
// webhook, so the receiving platform can pick the message.
const personas = require('./personas');
const visitors = require('./visitors');
const profiles = require('./profiles');
const journey = require('./journey');
const webhooks = require('./webhooks');
const intent = require('./intent');

const VISIT_EVENT = 'visit.ended';
const VISIT_LOOKBACK_MS = 48 * 3600e3;   // a visit that ended longer ago is not news any more
const Q_WANTS = "SELECT id FROM webhook_destinations WHERE store_id = $1 AND status = 'active' AND $2 = ANY(events)";

const Q_EVENTS = 'SELECT type, props, page_url, ts, sid FROM push_events WHERE store_id = $1 AND vid = $2 AND ts >= $3 ORDER BY ts DESC LIMIT 400';
const Q_SAVE = 'UPDATE push_visitors SET persona = $3, persona_tags = $4::text[], personas = $5, persona_at = NOW(), persona_final = $6 WHERE store_id = $1 AND vid = $2';
const Q_ACTIVE = 'SELECT store_id, vid, profile_id, sessions, first_source, last_seen_at, persona_at, persona_final FROM push_visitors WHERE last_seen_at >= $1 AND (persona_at IS NULL OR persona_at < last_seen_at) ORDER BY last_seen_at DESC LIMIT $2';
const Q_ENDED = 'SELECT store_id, vid, profile_id, sessions, first_source, last_seen_at, persona_at, persona_final FROM push_visitors WHERE last_seen_at < $1 AND last_seen_at >= $2 AND (persona_final IS NOT TRUE OR persona_at IS NULL OR persona_at < last_seen_at) ORDER BY last_seen_at DESC LIMIT $3';
const Q_BY_VIDS = 'SELECT vid, last_seen_at, persona, persona_tags, personas, persona_final, persona_at FROM push_visitors WHERE store_id = $1 AND vid = ANY($2::text[])';
const Q_COUNTS = 'SELECT persona, persona_tags, persona_final, identified_at FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 AND last_seen_at < $3 AND persona_at IS NOT NULL ORDER BY last_seen_at DESC LIMIT 20000';
const Q_LIST_ALL = 'SELECT vid, profile_id, first_seen_at, last_seen_at, sessions, first_source, device, browser, os, identified_at, identified_by, persona, persona_tags, personas, persona_final FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 AND last_seen_at < $3 AND persona IS NOT NULL ORDER BY last_seen_at DESC LIMIT $4 OFFSET $5';
const Q_LIST_TAG = 'SELECT vid, profile_id, first_seen_at, last_seen_at, sessions, first_source, device, browser, os, identified_at, identified_by, persona, persona_tags, personas, persona_final FROM push_visitors WHERE store_id = $1 AND last_seen_at >= $2 AND last_seen_at < $3 AND $4 = ANY(persona_tags) ORDER BY last_seen_at DESC LIMIT $5 OFFSET $6';

const MAX_ROWS = 20000;   // also a literal in Q_COUNTS

let ready = null;
function ensureColumns(db) {
    if (!ready) {
        ready = (async () => {
            await visitors.ensureTables(db);
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona TEXT');
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona_tags TEXT[]');
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS personas JSONB');
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona_at TIMESTAMPTZ');
            await db.query('ALTER TABLE push_visitors ADD COLUMN IF NOT EXISTS persona_final BOOLEAN');
            await db.query('CREATE INDEX IF NOT EXISTS push_visitors_last_seen_idx ON push_visitors (last_seen_at)');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

const jsonOf = (v) => { if (typeof v !== 'string') return v || null; try { return JSON.parse(v); } catch (e) { return null; } };

// ------------------------------------------------------------ one visitor
// Works out one visitor now. Reads only; `v` is the push_visitors row.
async function estimate(db, v, { now = new Date() } = {}) {
    const since = new Date(new Date(now).getTime() - personas.WINDOW_DAYS * 86400000);
    const { rows } = await db.query(Q_EVENTS, [v.store_id, v.vid, since]);
    let orders = 0, profile = null;
    if (v.profile_id) {
        const id = await profiles.canonical(db, v.profile_id);
        const r = await db.query('SELECT * FROM push_profiles WHERE id = $1', [id]);
        profile = r.rows[0] || null;
        orders = profile ? Number(profile.orders_count) || 0 : 0;
    }
    const analysis = personas.analyze(rows, { now, source: jsonOf(v.first_source) || {}, sessions: v.sessions, orders });
    analysis.journey = journey.read(rows, { now });
    return { analysis, profile };
}

// For the dashboard: the estimate of one visitor, fresh.
async function forVisitor(db, storeId, vid, { now = new Date() } = {}) {
    if (!visitors.validVid(vid)) return null;
    await ensureColumns(db);
    const { rows } = await db.query('SELECT * FROM push_visitors WHERE store_id = $1 AND vid = $2', [storeId, vid]);
    if (!rows[0]) return null;
    const { analysis } = await estimate(db, rows[0], { now });
    return view(analysis);
}

// Persona tags on the contact follow the latest finished visit.
async function tagContact(db, profile, analysis) {
    if (!profile) return false;
    const have = Array.isArray(profile.tags) ? profile.tags.map(String) : [];
    const next = have.filter((t) => !personas.TAG_RE.test(t)).concat(personas.contactTags(analysis));
    if (next.length === have.length && next.every((t) => have.indexOf(t) !== -1)) return false;
    await db.query('UPDATE push_profiles SET tags = $2::text[] WHERE id = $1', [profile.id, next]);
    return true;
}

// Does this store have a destination that asked for visit.ended? (`cache`: one answer per run.)
async function wantsVisit(db, storeId, cache) {
    if (cache && cache.has(storeId)) return cache.get(storeId);
    await webhooks.ensureTables(db);
    const { rows } = await db.query(Q_WANTS, [storeId, VISIT_EVENT]);
    if (cache) cache.set(storeId, rows.length > 0);
    return rows.length > 0;
}

// visit.ended, once per finished visit of a contact who agreed to be messaged.
async function announce(db, v, profile, analysis, { now = new Date(), wants } = {}) {
    const lastAt = analysis.metrics.last_at;
    if (!lastAt || new Date(now).getTime() - new Date(lastAt).getTime() > VISIT_LOOKBACK_MS) return false;
    if (!intent.reachable(profile) || !(await wantsVisit(db, v.store_id, wants))) return false;
    await intent.ensureTables(db);
    if (v.identified_on === undefined) {   // the cron's pick lists do not carry it
        const { rows } = await db.query('SELECT * FROM push_visitors WHERE store_id = $1 AND vid = $2', [v.store_id, v.vid]);
        v = Object.assign({}, v, { identified_on: rows[0] ? rows[0].identified_on || null : null });
    }
    const ref = v.vid + ':' + lastAt;
    if (!(await intent.claim(db, v.store_id, 'visit', ref, profile.id))) return false;
    // A failed emit gives the slot back so the next run retries it.
    try {
        await webhooks.emit(db, v.store_id, VISIT_EVENT, Object.assign(
            { customer: intent.customerOf(profile), visitor_id: v.vid, source: jsonOf(v.first_source) || {}, identified_on: jsonOf(v.identified_on) }, journey.payload(analysis)));
    } catch (e) { await intent.release(db, v.store_id, 'visit', ref).catch(() => {}); throw e; }
    return true;
}

async function refresh(db, v, { now = new Date(), wants } = {}) {
    const { analysis, profile } = await estimate(db, v, { now });
    const empty = analysis.metrics.events === 0;
    const final = empty || analysis.left || analysis.ordered;
    await db.query(Q_SAVE, [v.store_id, v.vid, empty ? null : analysis.primary, empty ? [] : analysis.tags, JSON.stringify(analysis), final]);
    let tagged = false, sent = false;
    if (final && !empty && profile) {
        tagged = await tagContact(db, profile, analysis);
        try { sent = await announce(db, v, profile, analysis, { now, wants }); }
        catch (e) { console.error('visit.ended webhook:', v.store_id, e.message); }
        // persona.detected waits for the visit to be over: an order alone also makes the
        // estimate final, while they are still on the store.
        const quietMs = new Date(now).getTime() - new Date(analysis.metrics.last_at).getTime();
        if (quietMs >= personas.IDLE_MIN * 60000) await intent.personaDetected(db, v.store_id, profile, analysis).catch((e) => console.error('Persona webhook error:', v.store_id, e.message));
    }
    return { final, tagged, sent, primary: analysis.primary };
}

// ------------------------------------------------------------ cron
async function run(db, { now = new Date(), limit = 400, concurrency = 6 } = {}) {
    await ensureColumns(db);
    const t = new Date(now).getTime();
    const idle = new Date(t - personas.IDLE_MIN * 60000), since = new Date(t - personas.WINDOW_DAYS * 86400000);
    const half = Math.max(1, Math.ceil(limit / 2));
    // Half the batch for visits that just ended (their "left" is news), the rest for visitors on the store now.
    const ended = (await db.query(Q_ENDED, [idle, since, half])).rows;
    const active = (await db.query(Q_ACTIVE, [idle, Math.max(1, limit - ended.length)])).rows;
    const list = ended.concat(active);
    const out = { analyzed: 0, finished: 0, tagged: 0, sent: 0, errors: 0 };
    const wants = new Map();
    let next = 0;
    const worker = async () => {
        while (next < list.length) {
            const v = list[next++];
            try {
                const r = await refresh(db, v, { now, wants });
                out.analyzed++; if (r.final) out.finished++; if (r.tagged) out.tagged++; if (r.sent) out.sent++;
            } catch (e) { out.errors++; if (out.errors <= 3) console.error('Persona error:', v.store_id, e.message); }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, list.length)) }, worker));
    return out;
}

// ------------------------------------------------------------ for the dashboard
const meta = (key) => (personas.CATALOGUE[key] ? Object.assign({ key }, personas.CATALOGUE[key]) : null);

// The whole estimate, with the catalogue's words next to each persona.
function view(a) {
    if (!a || !a.metrics || !a.metrics.events) return null;
    return {
        stage: a.stage, stage_label: personas.stageLabel(a.stage, !!a.left), ordered: !!a.ordered, left: !!a.left,
        primary: a.primary || null, concern: a.concern || null, style: a.style || null, summary: personas.summaryOf(a),
        personas: (a.personas || []).map((p) => Object.assign({}, p, { means: (personas.CATALOGUE[p.key] || {}).means || null, action: (personas.CATALOGUE[p.key] || {}).action || null, short: (personas.CATALOGUE[p.key] || {}).short || p.label })),
        focus: a.focus || null, metrics: a.metrics,
        journey: a.journey || null, message: journey.messageFor(a),
    };
}
// One line for a list row. "Left" is worked out now: the saved estimate may be from while they were still browsing.
function brief(row, now = Date.now()) {
    const a = jsonOf(row && row.personas);
    if (!a || !a.metrics || !a.metrics.events) return null;
    const left = !a.ordered && !!row.last_seen_at && now - new Date(row.last_seen_at).getTime() >= personas.IDLE_MIN * 60000;
    const b = Object.assign({}, a, { left });
    const lead = (a.personas || []).find((p) => p.key === a.primary) || null;
    return {
        primary: a.primary || null, label: lead ? lead.label : null, short: lead && personas.CATALOGUE[lead.key] ? personas.CATALOGUE[lead.key].short : null, group: lead ? lead.group : null,
        confidence: lead ? lead.confidence : null, reason: lead && lead.reasons ? lead.reasons[0] || null : null,
        concern: a.concern || null, style: a.style || null, stage: a.stage, stage_label: personas.stageLabel(a.stage, left), ordered: !!a.ordered, left,
        summary: personas.summaryOf(b), others: (a.personas || []).filter((p) => p.key !== a.primary).slice(0, 3).map((p) => ({ key: p.key, label: p.label, short: (personas.CATALOGUE[p.key] || {}).short || p.label, group: p.group })),
        focus: a.focus ? { title: a.focus.title, url: a.focus.url } : null,
        entry: a.journey && a.journey.entry ? { type: a.journey.entry.type, title: a.journey.entry.title, path: a.journey.entry.path } : null,
        exit: a.journey && a.journey.exit ? { type: a.journey.exit.type, title: a.journey.exit.title, path: a.journey.exit.path } : null,
        message: (() => { const m = journey.messageFor(b); return m ? { type: m.type, label: m.label } : null; })(),
    };
}

// Adds `persona` (brief) to list rows that carry a `vid`.
async function attach(db, storeId, list, { now = Date.now() } = {}) {
    const vids = [...new Set((list || []).map((r) => r && r.vid).filter(visitors.validVid))];
    if (!vids.length) return list;
    await ensureColumns(db);
    const { rows } = await db.query(Q_BY_VIDS, [storeId, vids]);
    const by = new Map(rows.map((r) => [r.vid, r]));
    for (const r of list) if (r && r.vid) r.persona = by.has(r.vid) ? brief(by.get(r.vid), now) : null;
    return list;
}

// The Personas page: how many visitors of the period read as each persona,
// where they stopped, the likely reasons of those who left, and the visitors
// behind one persona.
async function overview(db, storeId, opts = {}) {
    const insights = require('./visitor-insights');   // lazy: it is the heavier module
    await ensureColumns(db);
    const range = insights.rangeOf(opts, { now: opts.now, fallbackDays: 7, maxDays: personas.WINDOW_DAYS });
    const now = opts.now ? new Date(opts.now).getTime() : Date.now();
    const { rows } = await db.query(Q_COUNTS, [storeId, range.since, range.until]);
    const by = {}, stages = {}, reasons = {};
    let analyzed = 0, withConcern = 0, left = 0, leftKnown = 0, ordered = 0;
    for (const r of rows) {
        const tags = Array.isArray(r.persona_tags) ? r.persona_tags : [];
        if (!tags.length) continue;
        analyzed++;
        const known = !!r.identified_at;
        let stage = null, concern = null, gone = false;
        for (const t of tags) {
            if (t === 'left') gone = true;
            else if (t.indexOf('stage:') === 0) stage = t.slice(6);
            else if (t.indexOf('concern:') === 0) concern = t.slice(8);
            else if (personas.CATALOGUE[t]) { const c = (by[t] = by[t] || { visitors: 0, identified: 0, left: 0, leading: 0 }); c.visitors++; if (known) c.identified++; }
        }
        for (const t of tags) if (personas.CATALOGUE[t] && gone) by[t].left++;
        if (r.persona && by[r.persona]) by[r.persona].leading++;
        if (stage) stages[stage] = (stages[stage] || 0) + 1;
        if (stage === 'ordered') ordered++;
        if (concern) withConcern++;
        if (gone) { left++; const k = concern || 'unknown'; reasons[k] = (reasons[k] || 0) + 1; if (concern) leftKnown++; }
    }
    const list = Object.keys(by).map((k) => Object.assign(meta(k), by[k], { share: analyzed ? Math.round((by[k].visitors / analyzed) * 1000) / 10 : 0 })).sort((a, b) => b.visitors - a.visitors);
    const tag = typeof opts.persona === 'string' && (personas.CATALOGUE[opts.persona] || /^(stage:[a-z]+|concern:[a-z_]+|left)$/.test(opts.persona)) ? opts.persona : null;
    const lim = Math.min(100, Math.max(1, Number(opts.limit) || 25)), off = Math.max(0, Number(opts.offset) || 0);
    const got = tag ? await db.query(Q_LIST_TAG, [storeId, range.since, range.until, tag, lim, off]) : await db.query(Q_LIST_ALL, [storeId, range.since, range.until, lim, off]);
    const people = await insights.profilesById(db, storeId, got.rows.map((r) => r.profile_id).filter(Boolean));
    // Which popups each of them was shown, and which popup answers which persona on this store.
    // Neither may break the page: without them the list still shows.
    const smartPopups = require('./smart-popups');
    let seen = new Map(), smart = null;
    try { seen = await smartPopups.seenBy(db, storeId, got.rows.map((r) => r.vid), new Date(now - personas.WINDOW_DAYS * 86400000)); } catch (e) { console.error('Personas, popups seen:', e.message); }
    try { smart = smartPopups.coverage((await require('./popups').get(db, storeId)).smart); } catch (e) { console.error('Personas, popup coverage:', e.message); }
    const users = got.rows.map((r) => {
        const p = r.profile_id ? people.get(Number(r.profile_id)) : null, known = !!r.identified_at;
        const a = jsonOf(r.personas);
        const gone = a && !a.ordered && now - new Date(r.last_seen_at).getTime() >= personas.IDLE_MIN * 60000;
        return {
            vid: r.vid, identified: known, subscriber: !known && !!r.profile_id, contact: known && p ? insights.contactOf(p) : null,
            device: r.device || null, browser: r.browser || null, os: r.os || null, source: insights.sourceLabel(jsonOf(r.first_source)), sessions: Number(r.sessions) || 1,
            first_seen_at: r.first_seen_at, last_seen_at: r.last_seen_at, persona: view(a ? Object.assign({}, a, { left: gone }) : null),
            popups: seen.get(r.vid) || [],
        };
    });
    const total = tag ? (personas.CATALOGUE[tag] ? (by[tag] || {}).visitors || 0 : tag === 'left' ? left : tag.indexOf('stage:') === 0 ? stages[tag.slice(6)] || 0 : reasons[tag.slice(8)] || users.length) : rows.filter((r) => r.persona).length;
    return {
        range: { from: range.from, to: range.to, days: range.days, tz: range.tz }, analyzed, capped: rows.length >= MAX_ROWS,
        with_concern: withConcern, left, left_with_reason: leftKnown, ordered,
        personas: list, groups: personas.GROUPS,
        stages: personas.STAGES.map((s) => ({ key: s, label: personas.STAGE_LABEL[s], visitors: stages[s] || 0 })),
        exit_reasons: Object.keys(reasons).map((k) => ({ key: k, label: k === 'unknown' ? 'No clear reason seen' : (personas.CATALOGUE[k] || {}).label || k, action: k === 'unknown' ? null : (personas.CATALOGUE[k] || {}).action || null, visitors: reasons[k] })).sort((a, b) => b.visitors - a.visitors),
        selected: tag, total, limit: lim, offset: off, users, smart,
    };
}

module.exports = { ensureColumns, estimate, forVisitor, refresh, run, attach, overview, view, brief, tagContact, announce, VISIT_EVENT, MAX_ROWS };
