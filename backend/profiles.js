'use strict';
// Contacts: one profile per person per store, filled from push subscriptions
// (devices), the popup's phone/email field, storefront logins (customer id)
// and Shopify orders. Matching order: customer_id → phone (E.164) → email →
// device endpoint. Profiles are never deleted here except by the Shopify
// customer-redact webhook. Tables are created on first use (additive).

const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

let ready = null;
function ensureTables(db) {
    if (!ready) {
        ready = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS push_profiles (
                id SERIAL PRIMARY KEY,
                store_id TEXT NOT NULL,
                customer_id TEXT,
                email TEXT,
                phone TEXT,
                first_name TEXT,
                last_name TEXT,
                push_consent BOOLEAN NOT NULL DEFAULT FALSE,
                sms_consent BOOLEAN NOT NULL DEFAULT FALSE,
                whatsapp_consent BOOLEAN NOT NULL DEFAULT FALSE,
                email_consent BOOLEAN NOT NULL DEFAULT FALSE,
                consent_source JSONB NOT NULL DEFAULT '{}'::jsonb,
                unsubscribed JSONB NOT NULL DEFAULT '{}'::jsonb,
                source TEXT,
                orders_count INTEGER NOT NULL DEFAULT 0,
                total_spent NUMERIC(12,2) NOT NULL DEFAULT 0,
                currency TEXT,
                last_order_at TIMESTAMPTZ,
                first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
                tags TEXT[] NOT NULL DEFAULT '{}',
                merged_into INTEGER,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS push_profiles_store_idx ON push_profiles (store_id, last_seen_at DESC)');
            await db.query('CREATE UNIQUE INDEX IF NOT EXISTS push_profiles_customer_uq ON push_profiles (store_id, customer_id) WHERE customer_id IS NOT NULL AND merged_into IS NULL');
            await db.query('CREATE UNIQUE INDEX IF NOT EXISTS push_profiles_phone_uq ON push_profiles (store_id, phone) WHERE phone IS NOT NULL AND merged_into IS NULL');
            await db.query('CREATE UNIQUE INDEX IF NOT EXISTS push_profiles_email_uq ON push_profiles (store_id, email) WHERE email IS NOT NULL AND merged_into IS NULL');
            await db.query(`CREATE TABLE IF NOT EXISTS push_profile_events (
                id SERIAL PRIMARY KEY, store_id TEXT NOT NULL, profile_id INTEGER NOT NULL, kind TEXT NOT NULL,
                data JSONB NOT NULL DEFAULT '{}'::jsonb, at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS push_profile_events_idx ON push_profile_events (profile_id, at DESC)');
            // One row per merge, with what each profile looked like before and the rows
            // that moved, so a wrong merge can be undone.
            await db.query(`CREATE TABLE IF NOT EXISTS push_merge_log (
                id SERIAL PRIMARY KEY, store_id TEXT NOT NULL, winner INTEGER NOT NULL, loser INTEGER NOT NULL,
                winner_before JSONB NOT NULL, loser_before JSONB NOT NULL, winner_after JSONB NOT NULL, moved JSONB NOT NULL,
                at TIMESTAMPTZ NOT NULL DEFAULT NOW(), undone_at TIMESTAMPTZ, undone_by TEXT)`);
            await db.query('CREATE INDEX IF NOT EXISTS push_merge_log_idx ON push_merge_log (store_id, winner)');
            await db.query('ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS profile_id INTEGER');
            await db.query('CREATE INDEX IF NOT EXISTS subscriptions_profile_idx ON subscriptions (profile_id)');
            await db.query('ALTER TABLE push_orders ADD COLUMN IF NOT EXISTS profile_id INTEGER, ADD COLUMN IF NOT EXISTS email TEXT, ADD COLUMN IF NOT EXISTS phone TEXT, ADD COLUMN IF NOT EXISTS customer_id TEXT');
            // Consent proof: one append-only row per grant or withdrawal, per channel.
            // Rows are never updated except to drop profile_id on a redact request;
            // subject_hash (HMAC of the phone/email) keeps the proof usable after that.
            await db.query(`CREATE TABLE IF NOT EXISTS consent_events (
                id BIGSERIAL PRIMARY KEY,
                store_id TEXT NOT NULL,
                profile_id INTEGER,
                subject_hash TEXT,
                channel TEXT NOT NULL,
                purpose TEXT NOT NULL DEFAULT 'marketing',
                status TEXT NOT NULL,
                source TEXT NOT NULL,
                text_shown TEXT,
                notice_version TEXT,
                popup_preset TEXT,
                game TEXT,
                page TEXT,
                ip_hash TEXT,
                ua_hash TEXT,
                event_ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                received_ts TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
            await db.query('CREATE INDEX IF NOT EXISTS consent_events_profile_idx ON consent_events (store_id, profile_id, event_ts DESC)');
            await db.query('CREATE INDEX IF NOT EXISTS consent_events_subject_idx ON consent_events (store_id, subject_hash)');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// ------------------------------------------------------------ normalising
function normPhone(v, defaultCountry) {
    if (!v) return null;
    let d = String(v).replace(/[^\d+]/g, '');
    if (!d) return null;
    d = (d.charAt(0) === '+' ? '+' : '') + d.replace(/\+/g, '');   // a "+" only in front
    if (d.startsWith('00')) d = '+' + d.slice(2);
    if (!d.startsWith('+')) {
        const digits = d.replace(/\D/g, '').replace(/^0+/, '');   // trunk prefix (0 98765…)
        const cc = (defaultCountry || 'IN').toUpperCase();
        if (cc === 'IN' && digits.length === 10) d = '+91' + digits;
        else if (cc === 'IN' && digits.length === 12 && digits.startsWith('91')) d = '+' + digits;
        else if (cc === 'US' && digits.length === 10) d = '+1' + digits;
        else if (digits.length >= 10 && digits.length <= 15) d = '+' + digits;
        else return null;
    }
    let digits = d.slice(1);
    if (/^910\d{10}$/.test(digits)) digits = '91' + digits.slice(3);   // +91 0 98765 43210
    if (!/^\d{8,15}$/.test(digits)) return null;
    // India: a 10-digit mobile number (6-9…); placeholders like 9999999999 are junk.
    if (digits.startsWith('91') && digits.length === 12) {
        const n = digits.slice(2);
        if (!/^[6-9]/.test(n) || /^(\d)\1{9}$/.test(n)) return null;
    }
    if (/^(\d)\1+$/.test(digits) || /^0*123456789/.test(digits.replace(/^91/, ''))) return null;
    return '+' + digits;
}
function normEmail(v) {
    if (!v) return null;
    const e = String(v).trim().toLowerCase().slice(0, 200);
    return RE_EMAIL.test(e) ? e : null;
}
const clampStr = (v, n) => (v == null ? null : String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) || null);

async function event(db, storeId, profileId, kind, data) {
    await db.query('INSERT INTO push_profile_events (store_id, profile_id, kind, data) VALUES ($1, $2, $3, $4)', [storeId, profileId, kind, JSON.stringify(data || {})]);
}

// Follows merged_into chains to the surviving profile.
async function canonical(db, id) {
    let cur = id;
    for (let i = 0; i < 5 && cur; i++) {
        const { rows } = await db.query('SELECT id, merged_into FROM push_profiles WHERE id = $1', [cur]);
        if (!rows[0] || !rows[0].merged_into) return rows[0] ? rows[0].id : null;
        cur = rows[0].merged_into;
    }
    return cur;
}

// Store-scoped hash of a phone seen only in the browser (visitors.setHint).
// Keyed, so a leaked hint column cannot be reversed by hashing every phone number.
const hintOf = (storeId, phone) => (phone ? require('crypto').createHmac('sha256', process.env.CONSENT_HASH_KEY || process.env.SESSION_SECRET || process.env.JWT_SECRET || 'retner-hint')
    .update(`hint|${storeId}|${phone}`).digest('hex') : null);

async function findBy(db, storeId, field, value) {
    if (!value) return null;
    const { rows } = await db.query(`SELECT id FROM push_profiles WHERE store_id = $1 AND ${field} = $2 AND merged_into IS NULL LIMIT 1`, [storeId, value]);
    return rows[0] ? rows[0].id : null;
}

async function profileOfEndpoint(db, storeId, endpoint) {
    if (!endpoint) return null;
    const { rows } = await db.query('SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 AND profile_id IS NOT NULL LIMIT 1', [storeId, endpoint]);
    return rows[0] ? canonical(db, rows[0].profile_id) : null;
}

// Moves everything from `loser` into `winner` (older id wins) and records it.
async function merge(db, storeId, a, b) {
    if (!a || !b || a === b) return a || b;
    const winner = Math.min(a, b), loser = Math.max(a, b);
    const { rows } = await db.query('SELECT * FROM push_profiles WHERE id IN ($1, $2)', [winner, loser]);
    const W = rows.find((r) => r.id === winner), L = rows.find((r) => r.id === loser);
    if (!W || !L) return winner;
    const pick = (k) => (W[k] !== null && W[k] !== undefined && W[k] !== '' ? W[k] : L[k]);
    // Consent belongs to a phone or email: the loser's SMS/WhatsApp consent comes
    // along only if the survivor keeps the loser's phone, email consent only with
    // the loser's email. Push consent belongs to the browser and always moves.
    const keepsPhone = !L.phone || pick('phone') === L.phone;
    const keepsEmail = !L.email || pick('email') === L.email;
    const carried = { push: true, sms: keepsPhone, whatsapp: keepsPhone, email: keepsEmail };
    const lcs = Object.fromEntries(Object.entries(L.consent_source || {}).filter(([k]) => carried[k] !== false));
    const cs = Object.assign({}, lcs, W.consent_source || {});
    const un = Object.assign({}, L.unsubscribed || {}, W.unsubscribed || {});
    // Order matters if the process dies midway (repairMerges finishes it):
    // 1. mark the loser merged (it keeps its identifiers, so nothing is lost and
    //    the unique indexes, which skip merged rows, let the winner take them);
    // 2. fill the winner; 3. move children; 4. clear the loser's identifiers.
    await db.query('UPDATE push_profiles SET merged_into = $2, updated_at = NOW() WHERE id = $1', [loser, winner]);
    await db.query(
        `UPDATE push_profiles SET customer_id = $2, email = $3, phone = $4, first_name = $5, last_name = $6,
            push_consent = push_consent OR $7, sms_consent = sms_consent OR $8, whatsapp_consent = whatsapp_consent OR $9, email_consent = email_consent OR $10,
            consent_source = $11::jsonb, unsubscribed = $12::jsonb, orders_count = orders_count + $13, total_spent = total_spent + $14,
            last_order_at = NULLIF(GREATEST(COALESCE(last_order_at, '1970-01-01'), COALESCE($15::timestamptz, '1970-01-01')), '1970-01-01'::timestamptz), first_seen_at = LEAST(first_seen_at, $16::timestamptz), last_seen_at = GREATEST(last_seen_at, $17::timestamptz),
            tags = ARRAY(SELECT DISTINCT unnest(tags || $18::text[])), updated_at = NOW()
         WHERE id = $1`,
        [winner, pick('customer_id'), pick('email'), pick('phone'), pick('first_name'), pick('last_name'), !!L.push_consent, keepsPhone && !!L.sms_consent, keepsPhone && !!L.whatsapp_consent, keepsEmail && !!L.email_consent,
         JSON.stringify(cs), JSON.stringify(un), L.orders_count || 0, L.total_spent || 0, L.last_order_at, L.first_seen_at, L.last_seen_at, L.tags || []]);
    const ids = async (sql) => (await db.query(sql, [loser])).rows.map((r) => r.id);
    const moved = {
        subscriptions: await ids('SELECT id FROM subscriptions WHERE profile_id = $1'),
        orders: await ids('SELECT id FROM push_orders WHERE profile_id = $1'),
        events: await ids('SELECT id FROM push_profile_events WHERE profile_id = $1'),
        visitors: [],
    };
    await db.query('UPDATE subscriptions SET profile_id = $2 WHERE profile_id = $1', [loser, winner]);
    await db.query('UPDATE push_orders SET profile_id = $2 WHERE profile_id = $1', [loser, winner]);
    await db.query('UPDATE push_profile_events SET profile_id = $2 WHERE profile_id = $1', [loser, winner]);
    // Visitor history (visitors.js tables; absent until the collector first runs).
    try {
        moved.visitors = (await db.query('SELECT vid FROM push_visitors WHERE store_id = $1 AND profile_id = $2', [storeId, loser])).rows.map((r) => r.vid);
        await db.query('UPDATE push_visitors SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2', [storeId, loser, winner]);
        await db.query('UPDATE push_events SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2', [storeId, loser, winner]);
    } catch (e) { if (e.code !== '42P01') throw e; }
    await db.query('UPDATE push_profiles SET customer_id = NULL, email = NULL, phone = NULL WHERE id = $1 AND merged_into IS NOT NULL', [loser]);
    const after = await loadProfile(db, storeId, winner);
    const { rows: log } = await db.query(
        'INSERT INTO push_merge_log (store_id, winner, loser, winner_before, loser_before, winner_after, moved) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
        [storeId, winner, loser, JSON.stringify(W), JSON.stringify(L), JSON.stringify(after || W), JSON.stringify(moved)]);
    await event(db, storeId, winner, 'merged', { from: loser, merge_id: log[0].id });
    return winner;
}

const sameJson = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
// Keys of `cur` that changed after the merge win; everything else goes back to `before`.
function keepLater(before, after, cur) {
    const out = Object.assign({}, before || {});
    for (const k of Object.keys(cur || {})) if (!sameJson(cur[k], (after || {})[k])) out[k] = cur[k];
    for (const k of Object.keys(after || {})) if (!(k in (cur || {})) && k in out) delete out[k];
    return out;
}
const asTime = (v) => (v ? new Date(v).getTime() : 0);

// Reverses one merge. What happened to the surviving profile after the merge
// (new orders, consent changes, withdrawals) is kept; what the merge brought in
// goes back to the restored profile.
async function unmerge(db, storeId, mergeId, by) {
    await ensureTables(db);
    const { rows } = await db.query('SELECT * FROM push_merge_log WHERE id = $1 AND store_id = $2', [parseInt(mergeId, 10) || 0, storeId]);
    const m = rows[0];
    const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };
    if (!m) fail(404, 'Merge not found');
    if (m.undone_at) fail(409, 'This merge was already undone');
    const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v || {});
    const Wb = parse(m.winner_before), Lb = parse(m.loser_before), Wa = parse(m.winner_after), moved = parse(m.moved);
    const W = await loadProfile(db, storeId, m.winner), Lc = await loadProfile(db, storeId, m.loser);
    if (!W || !Lc) fail(404, 'Contact not found');
    if (W.merged_into) fail(409, 'The contact was merged again later; undo that merge first');
    if (Lc.merged_into !== m.winner) fail(409, 'This merge can no longer be undone');

    // Identity fields: back to the old value unless they were changed after the merge.
    const field = (k) => (sameJson(W[k], Wa[k]) ? Wb[k] : W[k]);
    const restored = {
        customer_id: field('customer_id'), email: field('email'), phone: field('phone'),
        first_name: field('first_name'), last_name: field('last_name'),
    };
    // The loser's identifiers must be free once the winner is restored.
    for (const k of ['customer_id', 'email', 'phone']) {
        if (!Lb[k]) continue;
        if (restored[k] === Lb[k]) fail(409, `The ${k.replace('_', ' ')} was kept on the contact after the merge; edit it first`);
        const owner = await findBy(db, storeId, k, Lb[k]);
        if (owner && owner !== m.winner) fail(409, `The ${k.replace('_', ' ')} now belongs to another contact`);
    }
    const flag = (k) => (sameJson(W[k], Wa[k]) ? !!Wb[k] : !!W[k]);
    const count = (k) => Math.max(0, Number(Wb[k] || 0) + Number(W[k] || 0) - Number(Wa[k] || 0));
    const lastOrder = asTime(W.last_order_at) > asTime(Wa.last_order_at) ? W.last_order_at : Wb.last_order_at || null;
    const tagsAfter = new Set(Wa.tags || []);
    const tags = Array.from(new Set([...(Wb.tags || []), ...(W.tags || []).filter((t) => !tagsAfter.has(t))]));

    await db.query(
        `UPDATE push_profiles SET customer_id = $2, email = $3, phone = $4, first_name = $5, last_name = $6,
            push_consent = $7, sms_consent = $8, whatsapp_consent = $9, email_consent = $10, consent_source = $11::jsonb, unsubscribed = $12::jsonb,
            orders_count = $13, total_spent = $14, last_order_at = $15::timestamptz, tags = $16::text[], updated_at = NOW() WHERE id = $1`,
        [m.winner, restored.customer_id, restored.email, restored.phone, restored.first_name, restored.last_name,
         flag('push_consent'), flag('sms_consent'), flag('whatsapp_consent'), flag('email_consent'),
         JSON.stringify(keepLater(Wb.consent_source, Wa.consent_source, W.consent_source)),
         JSON.stringify(keepLater(Wb.unsubscribed, Wa.unsubscribed, W.unsubscribed)),
         count('orders_count'), count('total_spent'), lastOrder, tags]);
    await db.query('UPDATE push_profiles SET customer_id = $2, email = $3, phone = $4, merged_into = NULL, updated_at = NOW() WHERE id = $1',
        [m.loser, Lb.customer_id || null, Lb.email || null, Lb.phone || null]);
    const back = async (sql, list) => { if (list && list.length) await db.query(sql, [m.winner, m.loser, list]); };
    await back('UPDATE subscriptions SET profile_id = $2 WHERE profile_id = $1 AND id = ANY($3::int[])', moved.subscriptions);
    await back('UPDATE push_orders SET profile_id = $2 WHERE profile_id = $1 AND id = ANY($3::bigint[])', moved.orders);
    await back('UPDATE push_profile_events SET profile_id = $2 WHERE profile_id = $1 AND id = ANY($3::int[])', moved.events);
    if (moved.visitors && moved.visitors.length) {
        try {
            await db.query('UPDATE push_visitors SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2 AND vid = ANY($4::text[])', [storeId, m.winner, m.loser, moved.visitors]);
            await db.query('UPDATE push_events SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2 AND vid = ANY($4::text[])', [storeId, m.winner, m.loser, moved.visitors]);
        } catch (e) { if (e.code !== '42P01') throw e; }
    }
    await db.query('UPDATE push_merge_log SET undone_at = NOW(), undone_by = $3 WHERE id = $1 AND store_id = $2', [m.id, storeId, clampStr(by, 80)]);
    await event(db, storeId, m.winner, 'unmerged', { other: m.loser, merge_id: m.id });
    await event(db, storeId, m.loser, 'unmerged', { other: m.winner, merge_id: m.id });
    return { winner: m.winner, loser: m.loser };
}

// Merges of this contact that can still be undone, newest first.
async function merges(db, storeId, profileId) {
    await ensureTables(db);
    const { rows } = await db.query(
        'SELECT id, winner, loser, winner_before, loser_before, at, undone_at FROM push_merge_log WHERE store_id = $1 AND (winner = $2 OR loser = $2) ORDER BY at DESC LIMIT 50',
        [storeId, profileId]);
    return rows.map((r) => {
        const raw = r.winner === profileId ? r.loser_before : r.winner_before;   // the other person
        const b = typeof raw === 'string' ? JSON.parse(raw) : raw || {};
        return { id: r.id, winner: r.winner, loser: r.loser, at: r.at, undone_at: r.undone_at,
            other: { phone: b.phone || null, email: b.email || null, name: [b.first_name, b.last_name].filter(Boolean).join(' ') || null } };
    });
}

// True when a person undid a merge of these two profiles: never merge them again automatically.
async function keptApart(db, storeId, a, b) {
    const { rows } = await db.query(
        'SELECT id FROM push_merge_log WHERE store_id = $1 AND undone_at IS NOT NULL AND ((winner = $2 AND loser = $3) OR (winner = $3 AND loser = $2)) LIMIT 1',
        [storeId, Math.min(a, b), Math.max(a, b)]);
    return rows.length > 0;
}

// Two profiles belong to different people when both carry a phone (or a Shopify
// customer id) and the values differ. Such profiles are never merged: merging
// would move one person's consent onto the other's number.
function conflicts(a, b) {
    if (!a || !b) return false;
    if (a.phone && b.phone && a.phone !== b.phone) return true;
    if (a.customer_id && b.customer_id && String(a.customer_id) !== String(b.customer_id)) return true;
    return false;
}

async function loadProfile(db, storeId, id) {
    if (!id) return null;
    const { rows } = await db.query('SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', [id, storeId]);
    return rows[0] || null;
}

// Core: given whatever identity we have, return the profile id (creating or
// merging as needed) and update its fields. `ident` may contain endpoint,
// customerId, phone, email, firstName, lastName, consent {sms,whatsapp,email,push},
// consentText, source, country, visitorProfileId (the profile the shopper's
// visitor id is linked to, from visitors.js).
//
// Matching: the phone's profile wins, then customer id, then email. The browser
// (push endpoint) is the weakest signal: a shared or handed-over device must not
// join two people, so a browser profile with another phone is left alone and the
// browser is moved to the person identified now ("device_switch").
// Two requests for the same new person can race (popup + order webhook): the
// loser hits a unique index (23505 / Mongo 11000) and runs again, finding the
// contact the winner just created.
const isDuplicate = (e) => !!e && (e.code === '23505' || e.code === 11000);
async function resolve(db, storeId, ident) {
    try { return await resolveOnce(db, storeId, ident); }
    catch (e) { if (!isDuplicate(e)) throw e; return resolveOnce(db, storeId, ident); }
}

async function resolveOnce(db, storeId, ident) {
    await ensureTables(db);
    const customerId = clampStr(ident.customerId, 40);
    const phone = normPhone(ident.phone, ident.country);
    const email = normEmail(ident.email);
    const byPhone = await loadProfile(db, storeId, phone ? await findBy(db, storeId, 'phone', phone) : null);
    const byCust = await loadProfile(db, storeId, customerId ? await findBy(db, storeId, 'customer_id', customerId) : null);
    const byEmail = await loadProfile(db, storeId, email ? await findBy(db, storeId, 'email', email) : null);
    // Weak signals: the push browser and the visitor id. Either may be shared.
    const devices = [];
    if (ident.endpoint) { const d = await loadProfile(db, storeId, await profileOfEndpoint(db, storeId, ident.endpoint)); if (d) devices.push(d); }
    if (ident.visitorProfileId) { const d = await loadProfile(db, storeId, await canonical(db, ident.visitorProfileId)); if (d && !devices.some((x) => x.id === d.id)) devices.push(d); }

    // A device profile that already belongs to someone (phone, email or customer id)
    // joins only when it is that same person by one of those (found above), or when
    // the new identity has no phone or email of its own (a login on this browser).
    // Otherwise it may be a family member's phone: the browser moves ("device_switch").
    const strong = new Set([byPhone, byCust, byEmail].filter(Boolean).map((x) => x.id));
    const anonymous = (d) => !d.phone && !d.email && !d.customer_id;
    const usable = (c) => !devices.includes(c) || strong.has(c.id) || anonymous(c) || (!phone && !email);

    // The person being identified: their phone and customer id as far as known so far.
    let target = byPhone;
    for (const c of [byCust, byEmail, ...devices]) {
        if (target || !c || !usable(c)) continue;
        if (!(phone && c.phone && c.phone !== phone)) target = c;
    }
    const person = () => ({ phone: (target && target.phone) || phone, customer_id: (target && target.customer_id) || customerId });
    const skipped = [];
    const seen = new Set();
    for (const c of [byCust, byEmail, ...devices]) {
        if (!c || seen.has(c.id)) continue;
        seen.add(c.id);
        if (target && c.id === target.id) continue;
        // With no target, every remaining candidate was passed over for a different phone.
        if (!target || !usable(c) || conflicts(c, person()) || await keptApart(db, storeId, target.id, c.id)) { skipped.push(c); continue; }
        const id = await merge(db, storeId, target.id, c.id);
        target = await loadProfile(db, storeId, id);
    }
    // An identifier that belongs to a profile we did not merge stays with that profile.
    const owned = (field, value) => value && skipped.some((s) => s[field] === value);
    const safeCustomer = owned('customer_id', customerId) ? null : customerId;
    const safeEmail = owned('email', email) ? null : email;

    let id;
    if (!target) {
        const { rows } = await db.query(
            `INSERT INTO push_profiles (store_id, customer_id, email, phone, first_name, last_name, source) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [storeId, safeCustomer, safeEmail, phone, clampStr(ident.firstName, 80), clampStr(ident.lastName, 80), clampStr(ident.source, 30) || 'push']);
        id = rows[0].id;
        await event(db, storeId, id, 'created', { source: ident.source || 'push' });
        await applySuppression(db, storeId, id, phone, safeEmail);
    } else {
        id = target.id;
        // Fill blanks only; never overwrite a value the profile already has.
        await db.query(
            `UPDATE push_profiles SET customer_id = COALESCE(customer_id, $2), email = COALESCE(email, $3), phone = COALESCE(phone, $4),
                first_name = COALESCE(first_name, $5), last_name = COALESCE(last_name, $6), last_seen_at = NOW(), updated_at = NOW() WHERE id = $1`,
            [id, target.customer_id ? null : safeCustomer, target.email ? null : safeEmail, target.phone ? null : phone, clampStr(ident.firstName, 80), clampStr(ident.lastName, 80)]);
    }
    for (const d of devices.filter((x) => skipped.some((s) => s.id === x.id))) {
        await event(db, storeId, d.id, 'device_switch', { to: id, source: clampStr(ident.source, 30) || 'push' });
        await event(db, storeId, id, 'device_switch', { from: d.id, source: clampStr(ident.source, 30) || 'push' });
    }
    if (ident.endpoint) await db.query('UPDATE subscriptions SET profile_id = $3 WHERE store_id = $1 AND endpoint = $2', [storeId, ident.endpoint, id]);
    const consent = Object.assign({}, ident.consent || {});
    // Consent counts only for the identifier it was given with: a profile that
    // kept an older, different email or phone does not get it.
    if ((consent.email && email) || ((consent.sms || consent.whatsapp) && phone)) {
        const now = await loadProfile(db, storeId, id);
        if (now && consent.email && now.email !== email) consent.email = false;
        if (now && (consent.sms || consent.whatsapp) && now.phone !== phone) { consent.sms = false; consent.whatsapp = false; }
    }
    if (consent.email && !email) consent.email = false;
    if ((consent.sms || consent.whatsapp) && !phone) { consent.sms = false; consent.whatsapp = false; }
    const keys = ['push', 'sms', 'whatsapp', 'email'].filter((k) => consent[k]);
    if (keys.length) {
        const src = {}; keys.forEach((k) => { src[k] = { at: new Date().toISOString(), source: ident.source || 'popup', text: clampStr(ident.consentText, 200) }; });
        await db.query(
            `UPDATE push_profiles SET push_consent = push_consent OR $2, sms_consent = sms_consent OR $3, whatsapp_consent = whatsapp_consent OR $4, email_consent = email_consent OR $5,
                consent_source = consent_source || $6::jsonb, updated_at = NOW() WHERE id = $1`,
            [id, !!consent.push, !!consent.sms, !!consent.whatsapp, !!consent.email, JSON.stringify(src)]);
    }
    return { id, phone, email, customerId };
}

// Withdrawals recorded before the contact existed (see withdraw) become the new
// contact's unsubscribed flags.
async function applySuppression(db, storeId, id, phone, email) {
    const un = {};
    for (const [hash, chans] of [[phone && subjectHash(storeId, phone, null), ['whatsapp', 'sms']], [email && subjectHash(storeId, null, email), ['email']]]) {
        if (!hash) continue;
        const { rows } = await db.query('SELECT channel, status, event_ts FROM consent_events WHERE store_id = $1 AND subject_hash = $2 AND profile_id IS NULL ORDER BY event_ts DESC LIMIT 20', [storeId, hash]);
        const latest = {};
        for (const r of rows) if (!(r.channel in latest)) latest[r.channel] = r;
        for (const c of chans) if (latest[c] && latest[c].status === 'withdrawn') un[c] = { at: new Date(latest[c].event_ts).toISOString(), source: 'suppression' };
    }
    if (Object.keys(un).length) await db.query('UPDATE push_profiles SET unsubscribed = unsubscribed || $2::jsonb WHERE id = $1', [id, JSON.stringify(un)]);
}

// ---------------------------------------------------------------- consent proof
const crypto = require('crypto');
// Keyed hash so the proof can be matched to a person after their profile is
// erased, without storing the phone/email itself. Key: CONSENT_HASH_KEY (falls
// back to the session secret so it is never empty in production).
function subjectHash(storeId, phone, email) {
    const v = phone || email;
    if (!v) return null;
    const key = process.env.CONSENT_HASH_KEY || process.env.SESSION_SECRET || process.env.JWT_SECRET || 'retner-consent';
    return crypto.createHmac('sha256', key).update(String(storeId) + '|' + String(v)).digest('hex');
}
const shortHash = (v) => (v ? crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 32) : null);

// One row per channel. `status`: 'granted' | 'withdrawn'.
async function recordConsent(db, storeId, { profileId, phone, email, channels, status, source, text, noticeVersion, preset, game, page, ip, userAgent, eventTs }) {
    await ensureTables(db);
    const list = (Array.isArray(channels) ? channels : []).filter((c) => ['whatsapp', 'sms', 'email', 'push'].indexOf(c) !== -1);
    const hash = subjectHash(storeId, phone, email);
    // Client clocks are not trusted further than 5 minutes either way.
    const now = Date.now();
    let ts = eventTs ? new Date(eventTs).getTime() : now;
    if (!Number.isFinite(ts) || Math.abs(ts - now) > 5 * 60 * 1000) ts = now;
    for (const channel of list) {
        await db.query(
            `INSERT INTO consent_events (store_id, profile_id, subject_hash, channel, purpose, status, source, text_shown, notice_version, popup_preset, game, page, ip_hash, ua_hash, event_ts)
             VALUES ($1, $2, $3, $4, 'marketing', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
            [storeId, profileId || null, hash, channel, status === 'withdrawn' ? 'withdrawn' : 'granted', clampStr(source, 30) || 'popup', clampStr(text, 300),
             clampStr(noticeVersion, 80), clampStr(preset, 40), clampStr(game, 20), clampStr(page, 300), shortHash(ip), shortHash(userAgent), new Date(ts)]);
    }
    return list.length;
}

async function consentHistory(db, storeId, profileId, limit = 100) {
    await ensureTables(db);
    const { rows } = await db.query(
        `SELECT id, channel, purpose, status, source, text_shown, notice_version, popup_preset, game, page, event_ts, received_ts
         FROM consent_events WHERE store_id = $1 AND profile_id = $2 ORDER BY event_ts DESC, id DESC LIMIT $3`, [storeId, profileId, Math.min(500, limit)]);
    return rows;
}

// Popup lead (storefront → Shopify app → here). `consentChannels` comes from the
// merchant's saved popup settings on the server, never from the shopper's browser:
// the shopper only tells us whether the (unticked by default) box was ticked.
async function fromLead(db, storeId, input) {
    const phone = normPhone(input.phone, input.country), email = normEmail(input.email);
    if (!phone && !email) throw Object.assign(new Error('Enter a valid phone number or email.'), { status: 400 });
    const named = Array.isArray(input.consentChannels) ? input.consentChannels : ['whatsapp', 'sms'];
    const granted = !input.consent ? [] : named.filter((c) => (c === 'email' ? !!email : !!phone));
    const consent = { sms: granted.includes('sms'), whatsapp: granted.includes('whatsapp'), email: granted.includes('email'), push: false };
    // A typed phone or email is not proof of who is at the keyboard. When it
    // already belongs to another contact, this browser is not joined to that
    // contact (no history, codes or carts cross over); only a signed-in
    // customer id or the browser's own earlier link can do that.
    const weak = !input.customerId && await ownedElsewhere(db, storeId, phone, email, input);
    const source = input.source === 'pass' ? 'pass' : 'popup';   // the login popup without a code is a lead too
    const ident = weak
        ? { phone, email, firstName: input.name, lastName: input.lastName, consent, consentText: input.consentText, source, country: input.country }
        : { endpoint: input.endpoint, customerId: input.customerId, phone, email, firstName: input.name, lastName: input.lastName, consent, consentText: input.consentText, source, country: input.country, visitorProfileId: input.visitorProfileId };
    const r = await resolve(db, storeId, ident);
    if (granted.length) {
        await recordConsent(db, storeId, { profileId: r.id, phone, email, channels: granted, status: 'granted', source, text: input.consentText,
            noticeVersion: input.noticeVersion, preset: input.preset, game: input.game, page: input.page, ip: input.ip, userAgent: input.userAgent, eventTs: input.eventTs });
    }
    await event(db, storeId, r.id, 'lead', { phone: !!phone, email: !!email, consent: granted, game: clampStr(input.game, 20) || 'form', page: clampStr(input.page, 200) });
    return Object.assign({}, r, { granted, weak: !!weak });
}

const BY_COL = {
    customer_id: 'SELECT id FROM push_profiles WHERE store_id = $1 AND customer_id = $2 AND merged_into IS NULL LIMIT 1',
    phone: 'SELECT id FROM push_profiles WHERE store_id = $1 AND phone = $2 AND merged_into IS NULL LIMIT 1',
    email: 'SELECT id FROM push_profiles WHERE store_id = $1 AND email = $2 AND merged_into IS NULL LIMIT 1',
};
// Does the phone/email already belong to a contact other than this browser's?
async function ownedElsewhere(db, storeId, phone, email, input) {
    await ensureTables(db);
    const owners = new Set();
    for (const [col, v] of [['phone', phone], ['email', email]]) {
        if (!v) continue;
        const { rows } = await db.query(BY_COL[col], [storeId, v]);
        if (rows[0]) owners.add(Number(rows[0].id));
    }
    if (!owners.size) return false;
    const mine = new Set();
    if (input.visitorProfileId) mine.add(Number(input.visitorProfileId));
    if (input.endpoint) {
        const { rows } = await db.query('SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 LIMIT 1', [storeId, input.endpoint]);
        if (rows[0] && rows[0].profile_id) mine.add(Number(rows[0].profile_id));
    }
    for (const id of owners) if (!mine.has(id)) return true;
    return false;
}

// Logged-in shopper seen on a device.
async function identify(db, storeId, { endpoint, customerId }) {
    if (!endpoint || !customerId) return null;
    return resolve(db, storeId, { endpoint, customerId, source: 'login' });
}

// Shopify orders/create payload.
async function fromOrder(db, storeId, order, endpointHint, visitorProfileId) {
    await ensureTables(db);
    const c = order.customer || {};
    const ident = {
        endpoint: endpointHint || null, customerId: c.id ? String(c.id) : (order.customer_id ? String(order.customer_id) : null),
        email: order.email || order.contact_email || c.email, phone: order.phone || (order.billing_address && order.billing_address.phone) || (order.shipping_address && order.shipping_address.phone) || c.phone,
        firstName: c.first_name || (order.billing_address && order.billing_address.first_name), lastName: c.last_name || (order.billing_address && order.billing_address.last_name),
        source: 'order', country: (order.billing_address && order.billing_address.country_code) || 'IN', visitorProfileId: visitorProfileId || null,
    };
    if (!ident.customerId && !normPhone(ident.phone, ident.country) && !normEmail(ident.email) && !ident.endpoint) return null;
    const r = await resolve(db, storeId, ident);
    // The order's own time, so late or replayed webhooks don't move the date
    // forward; a date in the future (bad clock, test data) counts as now.
    let placed = order.created_at ? new Date(order.created_at) : new Date();
    if (!Number.isFinite(placed.getTime()) || placed.getTime() > Date.now() + 5 * 60e3) placed = new Date();
    // Counted once per order, even when Shopify delivers the webhook again.
    const intent = require('./intent');   // lazy: intent.js is loaded after this file
    await intent.ensureTables(db);
    const first = order.id === undefined || order.id === null || await intent.claim(db, storeId, 'order', String(order.id), r.id);
    if (first) {
        try {
            await db.query(
                `UPDATE push_profiles SET orders_count = orders_count + 1, total_spent = total_spent + $2, currency = COALESCE($3, currency),
                    last_order_at = GREATEST(COALESCE(last_order_at, $4), $4), updated_at = NOW() WHERE id = $1`,
                [r.id, parseFloat(order.total_price || 0) || 0, order.currency || null, placed]);
            await event(db, storeId, r.id, 'order', { order_id: order.id, total: order.total_price, currency: order.currency });
        } catch (e) { await intent.release(db, storeId, 'order', String(order.id)).catch(() => {}); throw e; }
    }
    await db.query('UPDATE push_orders SET profile_id = $3, email = COALESCE(email, $4), phone = COALESCE(phone, $5), customer_id = COALESCE(customer_id, $6) WHERE store_id = $1 AND order_id = $2',
        [storeId, String(order.id), r.id, r.email, r.phone, r.customerId]).catch(() => {});
    return r;
}

// Gives every subscriber a profile (idempotent). Runs on the first Contacts
// open and from the cron, in batches.
async function backfill(db, storeId, limit) {
    await ensureTables(db);
    const { rows } = await db.query(
        `SELECT endpoint, customer_id FROM subscriptions WHERE store_id = $1 AND profile_id IS NULL ORDER BY created_at LIMIT $2`, [storeId, Math.min(2000, limit || 500)]);
    let n = 0;
    for (const s of rows) { await resolve(db, storeId, { endpoint: s.endpoint, customerId: s.customer_id, source: 'push' }); n++; }
    return { linked: n, remaining: rows.length >= (limit || 500) };
}

// ---------------------------------------------------------------- reading
async function list(db, storeId, { q, filter, limit, offset } = {}) {
    await ensureTables(db);
    const params = [storeId];
    let where = 'p.store_id = $1 AND p.merged_into IS NULL';
    if (q) { params.push('%' + String(q).trim().toLowerCase() + '%'); where += ` AND (LOWER(COALESCE(p.email,'')) LIKE $${params.length} OR COALESCE(p.phone,'') LIKE $${params.length} OR LOWER(COALESCE(p.first_name,'') || ' ' || COALESCE(p.last_name,'')) LIKE $${params.length} OR COALESCE(p.customer_id,'') LIKE $${params.length})`; }
    if (filter === 'phone') where += ' AND p.phone IS NOT NULL';
    else if (filter === 'email') where += ' AND p.email IS NOT NULL';
    else if (filter === 'contact') where += ' AND (p.phone IS NOT NULL OR p.email IS NOT NULL)';
    else if (filter === 'buyers') where += ' AND p.orders_count > 0';
    else if (filter === 'whatsapp') where += ' AND p.whatsapp_consent = TRUE';
    const lim = Math.min(200, Math.max(1, Number(limit) || 50)), off = Math.max(0, Number(offset) || 0);
    params.push(lim, off);
    const { rows } = await db.query(
        `SELECT p.id, p.customer_id, p.email, p.phone, p.first_name, p.last_name, p.push_consent, p.sms_consent, p.whatsapp_consent, p.email_consent, p.source,
                p.orders_count, p.total_spent, p.currency, p.last_order_at, p.first_seen_at, p.last_seen_at, p.tags,
                (SELECT COUNT(*)::int FROM subscriptions s WHERE s.profile_id = p.id AND (s.status IS NULL OR s.status = 'active')) AS devices,
                (SELECT MIN(s.id) FROM subscriptions s WHERE s.profile_id = p.id) AS subscriber_id
         FROM push_profiles p WHERE ${where} ORDER BY p.last_seen_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const counts = await db.query(
        `SELECT COUNT(*)::int AS total, COUNT(phone)::int AS with_phone, COUNT(email)::int AS with_email, COUNT(*) FILTER (WHERE orders_count > 0)::int AS buyers,
                COUNT(*) FILTER (WHERE whatsapp_consent)::int AS whatsapp, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days' AND (phone IS NOT NULL OR email IS NOT NULL))::int AS leads_7d
         FROM push_profiles WHERE store_id = $1 AND merged_into IS NULL`, [storeId]);
    return { contacts: rows, counts: counts.rows[0], limit: lim, offset: off };
}

async function get(db, storeId, id) {
    await ensureTables(db);
    const pid = await canonical(db, parseInt(id, 10) || 0);
    const { rows } = await db.query('SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', [pid, storeId]);
    if (!rows[0]) throw Object.assign(new Error('Contact not found'), { status: 404 });
    const devices = await db.query(`SELECT id, endpoint, status, created_at, last_seen_at, customer_id FROM subscriptions WHERE profile_id = $1 ORDER BY created_at`, [pid]);
    const events = await db.query('SELECT kind, data, at FROM push_profile_events WHERE profile_id = $1 ORDER BY at DESC LIMIT 50', [pid]);
    const orders = await db.query('SELECT order_id, total_price, currency, created_at FROM push_orders WHERE profile_id = $1 ORDER BY created_at DESC LIMIT 20', [pid]);
    const consents = await consentHistory(db, storeId, pid, 100);
    return { contact: rows[0], devices: devices.rows.map((d) => ({ id: d.id, status: d.status || 'active', created_at: d.created_at, last_seen_at: d.last_seen_at, browser: browserOf(d.endpoint) })), events: events.rows, orders: orders.rows, consents };
}

function browserOf(endpoint) {
    const e = String(endpoint || '');
    if (e.includes('fcm.googleapis') || e.includes('android.googleapis')) return 'Chrome / Android';
    if (e.includes('push.apple.com')) return 'Safari / iPhone';
    if (e.includes('mozilla.com')) return 'Firefox';
    if (e.includes('notify.windows.com')) return 'Edge / Windows';
    return 'Browser';
}

function csv(rows) {
    const esc = (v) => {
        let s = v == null ? '' : String(v);
        if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d[\d\s.-]*$/.test(s)) s = "'" + s;   // a name like =HYPERLINK(...) must not run as a formula in Excel or Sheets
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const head = ['contact_id', 'subscriber_id', 'first_name', 'last_name', 'phone', 'email', 'customer_id', 'devices', 'push', 'whatsapp', 'sms', 'email_consent', 'orders', 'total_spent', 'currency', 'source', 'first_seen', 'last_seen'];
    const lines = rows.map((r) => [r.id, r.subscriber_id, r.first_name, r.last_name, r.phone, r.email, r.customer_id, r.devices, r.push_consent, r.whatsapp_consent, r.sms_consent, r.email_consent, r.orders_count, r.total_spent, r.currency, r.source, r.first_seen_at && new Date(r.first_seen_at).toISOString(), r.last_seen_at && new Date(r.last_seen_at).toISOString()].map(esc).join(','));
    return [head.join(',')].concat(lines).join('\n');
}

async function redact(db, storeId, { customerId, email, phone }) {
    await ensureTables(db);
    const ids = [];
    for (const [f, v] of [['customer_id', clampStr(customerId, 40)], ['email', normEmail(email)], ['phone', normPhone(phone)]]) { const id = v ? await findBy(db, storeId, f, v) : null; if (id) ids.push(id); }
    // Profiles merged into this person hold their old name and, in the merge log, old identifiers.
    for (let i = 0; i < ids.length && i < 200; i++) {
        const { rows } = await db.query('SELECT id FROM push_profiles WHERE merged_into = $1', [ids[i]]);
        for (const r of rows) if (!ids.includes(r.id)) ids.push(r.id);
    }
    // The contact's own phone/email (not only the ones in the request) are
    // cleaned from checkout logs and hints too.
    const phones = new Set(), mails = new Set();
    const ignoreMissing = (e) => { if (e.code !== '42P01' && e.code !== '42703') throw e; };
    for (const id of [...new Set(ids)]) {
        const { rows: own } = await db.query('SELECT * FROM push_profiles WHERE id = $1', [id]);
        if (own[0] && own[0].phone) phones.add(own[0].phone);
        if (own[0] && own[0].email) mails.add(own[0].email);
        // Webhook copies that carried this contact, and their delivery rows.
        const { rows: evs } = await db.query("SELECT id FROM webhook_events WHERE store_id = $1 AND payload->'data'->'customer'->>'profile_id' = $2", [storeId, String(id)]).catch((e) => { ignoreMissing(e); return { rows: [] }; });
        if (evs.length) {
            const evIds = evs.map((e) => e.id);
            await db.query('DELETE FROM webhook_deliveries WHERE store_id = $1 AND event_id = ANY($2)', [storeId, evIds]);
            await db.query('DELETE FROM webhook_events WHERE store_id = $1 AND id = ANY($2)', [storeId, evIds]);
        }
        await db.query('DELETE FROM webhook_intent_log WHERE store_id = $1 AND profile_id = $2', [storeId, id]).catch(ignoreMissing);
        // Carts and product views of this person's push browsers.
        await db.query('DELETE FROM push_carts WHERE store_id = $1 AND endpoint IN (SELECT endpoint FROM subscriptions WHERE profile_id = $2)', [storeId, id]).catch(ignoreMissing);
        await db.query('DELETE FROM push_product_views WHERE store_id = $1 AND endpoint IN (SELECT endpoint FROM subscriptions WHERE profile_id = $2)', [storeId, id]).catch(ignoreMissing);
    }
    for (const id of [...new Set(ids)]) {
        await db.query('DELETE FROM push_merge_log WHERE store_id = $1 AND (winner = $2 OR loser = $2)', [storeId, id]);
        // Consent proof stays (who agreed to what, when), keyed only by subject_hash.
        await db.query('UPDATE consent_events SET profile_id = NULL WHERE profile_id = $1', [id]);
        await db.query('UPDATE lead_rewards SET profile_id = NULL WHERE profile_id = $1', [id]).catch(() => {});
        await db.query('UPDATE subscriptions SET profile_id = NULL, customer_id = NULL WHERE profile_id = $1', [id]);
        await db.query('UPDATE push_orders SET profile_id = NULL, email = NULL, phone = NULL, customer_id = NULL WHERE profile_id = $1', [id]).catch(() => {});
        // Visitors and storefront events of this person (tables exist once visitors.js has run).
        for (const [sql, params] of [
            ['DELETE FROM push_events WHERE store_id = $1 AND profile_id = $2', [storeId, id]],
            ['DELETE FROM push_visitors WHERE store_id = $1 AND profile_id = $2', [storeId, id]],
            ['DELETE FROM push_identity_log WHERE store_id = $1 AND (to_profile = $2 OR from_profile = $2)', [storeId, id]],
        ]) await db.query(sql, params).catch((e) => { if (e.code !== '42P01') throw e; });
        await db.query('DELETE FROM external_checkouts WHERE store_id = $1 AND profile_id = $2', [storeId, id]).catch((e) => { if (e.code !== '42P01') throw e; });
        await db.query('DELETE FROM abandoned_checkouts WHERE store_id = $1 AND profile_id = $2', [storeId, id]).catch((e) => { if (e.code !== '42P01' && e.code !== '42703') throw e; });
        // Storefront logins (Retner Pass) of this person.
        await db.query('DELETE FROM pass_sessions WHERE store_id = $1 AND profile_id = $2', [storeId, id]).catch(ignoreMissing);
        await db.query('DELETE FROM pass_events WHERE store_id = $1 AND profile_id = $2', [storeId, id]).catch(ignoreMissing);
        await db.query('DELETE FROM push_profile_events WHERE profile_id = $1', [id]);
        await db.query('DELETE FROM push_profiles WHERE id = $1', [id]);
    }
    if (normPhone(phone)) phones.add(normPhone(phone));
    if (normEmail(email)) mails.add(normEmail(email));
    // Third-party checkout payloads keep the phone/email they arrived with.
    for (const ph of phones) {
        await db.query('DELETE FROM pass_otps WHERE store_id = $1 AND target = $2', [storeId, ph]).catch(ignoreMissing);
        await db.query('DELETE FROM checkout_webhook_log WHERE store_id = $1 AND phone = $2', [storeId, ph]).catch(ignoreMissing);
        await db.query('DELETE FROM external_checkouts WHERE store_id = $1 AND phone = $2', [storeId, ph]).catch(ignoreMissing);
        await db.query('DELETE FROM abandoned_checkouts WHERE store_id = $1 AND phone = $2', [storeId, ph]).catch((e) => { if (e.code !== '42P01' && e.code !== '42703') throw e; });
        await db.query('UPDATE push_visitors SET contact_hint = NULL WHERE store_id = $1 AND contact_hint = $2', [storeId, hintOf(storeId, ph)]).catch((e) => { if (e.code !== '42P01' && e.code !== '42703') throw e; });
    }
    for (const mail of mails) {
        await db.query('DELETE FROM pass_otps WHERE store_id = $1 AND target = $2', [storeId, mail]).catch(ignoreMissing);
        await db.query('DELETE FROM checkout_webhook_log WHERE store_id = $1 AND email = $2', [storeId, mail]).catch(ignoreMissing);
        await db.query('DELETE FROM external_checkouts WHERE store_id = $1 AND email = $2', [storeId, mail]).catch(ignoreMissing);
        await db.query('DELETE FROM abandoned_checkouts WHERE store_id = $1 AND LOWER(email) = $2', [storeId, mail]).catch(() => {});
    }
    return ids.length;
}

// shop/redact (sent 48 h after uninstall): every table that holds shopper data
// for the store. Store settings, campaigns and media are not personal data and stay.
const SHOP_REDACT_TABLES = ['push_profile_events', 'push_profiles', 'consent_events', 'lead_rewards', 'subscriptions', 'subscription',
    'push_carts', 'push_product_views', 'push_product_events', 'push_orders', 'abandoned_checkouts', 'push_automation_log',
    'push_campaign_clicks', 'webhook_events', 'webhook_deliveries', 'webhook_intent_log', 'push_events', 'push_visitors', 'push_identity_log', 'pass_otps', 'pass_sessions', 'pass_events', 'push_merge_log', 'checkout_connectors', 'external_checkouts', 'checkout_webhook_log', 'privacy_requests'];
async function redactShop(db, storeId) {
    if (!storeId) return 0;
    let n = 0;
    for (const t of SHOP_REDACT_TABLES) {
        try { const r = await db.query(`DELETE FROM ${t} WHERE store_id = $1`, [storeId]); n += r.rowCount || 0; }
        catch (e) { if (e.code !== '42P01') throw e; }   // table not created on this install
    }
    return n;
}

// Withdrawal from any source (withdraw page, WhatsApp STOP via the inbound
// webhook, support). Finds the person by profile id, phone or email.
async function withdraw(db, storeId, { profileId, phone, email, channels, source, text }) {
    await ensureTables(db);
    const p = normPhone(phone), e = normEmail(email);
    let id = profileId ? await canonical(db, parseInt(profileId, 10) || 0) : null;
    if (!id && p) id = await findBy(db, storeId, 'phone', p);
    if (!id && e) id = await findBy(db, storeId, 'email', e);
    const list = (Array.isArray(channels) && channels.length ? channels : ['whatsapp', 'sms', 'email']).filter((c) => ['whatsapp', 'sms', 'email'].indexOf(c) !== -1);
    if (!id) {
        // No contact yet: remembered as a suppression (keyed hash, no phone or
        // email stored) and applied when a contact with it is created later.
        if (p) await recordConsent(db, storeId, { phone: p, channels: list.filter((c) => c !== 'email'), status: 'withdrawn', source: source || 'withdraw', text });
        if (e) await recordConsent(db, storeId, { email: e, channels: list.filter((c) => c === 'email'), status: 'withdrawn', source: source || 'withdraw', text });
        return { found: false, withdrawn: [], suppressed: (p || e) ? list : [] };
    }
    const { rows } = await db.query('SELECT phone, email FROM push_profiles WHERE id = $1 AND store_id = $2', [id, storeId]);
    if (!rows[0]) return { found: false, withdrawn: [] };
    const un = {}; list.forEach((c) => { un[c] = { at: new Date().toISOString(), source: clampStr(source, 30) || 'withdraw' }; });
    await db.query(
        `UPDATE push_profiles SET whatsapp_consent = whatsapp_consent AND NOT $2, sms_consent = sms_consent AND NOT $3, email_consent = email_consent AND NOT $4,
            unsubscribed = unsubscribed || $5::jsonb, updated_at = NOW() WHERE id = $1`,
        [id, list.includes('whatsapp'), list.includes('sms'), list.includes('email'), JSON.stringify(un)]);
    await recordConsent(db, storeId, { profileId: id, phone: rows[0].phone, email: rows[0].email, channels: list, status: 'withdrawn', source: source || 'withdraw', text });
    await event(db, storeId, id, 'consent_withdrawn', { channels: list, source: clampStr(source, 30) || 'withdraw' });
    // contact: what consent.changed tells the messaging platform, so it can find its own contact.
    const contact = {};
    if (rows[0].phone && (list.includes('whatsapp') || list.includes('sms'))) contact.phone = rows[0].phone;
    if (rows[0].email && list.includes('email')) contact.email = rows[0].email;
    return { found: true, profile_id: id, withdrawn: list, contact };
}

module.exports = { hintOf, ensureTables, normPhone, normEmail, resolve, fromLead, identify, fromOrder, backfill, list, get, csv, redact, recordConsent, consentHistory, withdraw, subjectHash, redactShop, SHOP_REDACT_TABLES, canonical, conflicts, unmerge, merges, profileOfEndpoint };
