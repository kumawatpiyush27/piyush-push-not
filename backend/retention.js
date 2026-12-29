'use strict';
// Hourly housekeeping: personal data is kept only as long as it is used, and
// merges a crash left half done are finished.
const DAY = 86400000;
const KEEP = {
    webhook_events: 30,        // copies of what was sent to destinations
    intent_log: 7,             // send-once claims; intent looks back 48 h
    identity_log: 365,         // why a browser joined a contact (support, audits)
    profile_events: 730,       // a contact's own activity timeline
    abandoned_checkouts: 90,   // Shopify's checkouts
};
const ignoreMissing = (e) => { if (e.code !== '42P01' && e.code !== '42703') throw e; };
const n = (r) => (r && r.rowCount) || 0;

async function purge(db, { now = new Date() } = {}) {
    const before = (days) => new Date(now.getTime() - days * DAY);
    const out = {};
    out.webhook_deliveries = n(await db.query('DELETE FROM webhook_deliveries WHERE created_at < $1', [before(KEEP.webhook_events)]).catch((e) => { ignoreMissing(e); }));
    out.webhook_events = n(await db.query('DELETE FROM webhook_events WHERE created_at < $1', [before(KEEP.webhook_events)]).catch((e) => { ignoreMissing(e); }));
    // Not 'subscribe' (once per browser, kept while the browser is). 'persona' and
    // 'push_click' leave here too: that is what makes persona.detected "once in 7 days".
    out.intent_log = n(await db.query("DELETE FROM webhook_intent_log WHERE kind IN ('cart', 'checkout', 'browse', 'checkout_in', 'order', 'visit', 'persona', 'push_click') AND created_at < $1", [before(KEEP.intent_log)]).catch((e) => { ignoreMissing(e); }));
    out.identity_log = n(await db.query('DELETE FROM push_identity_log WHERE at < $1', [before(KEEP.identity_log)]).catch((e) => { ignoreMissing(e); }));
    out.profile_events = n(await db.query('DELETE FROM push_profile_events WHERE at < $1', [before(KEEP.profile_events)]).catch((e) => { ignoreMissing(e); }));
    out.abandoned_checkouts = n(await db.query('DELETE FROM abandoned_checkouts WHERE updated_at < $1', [before(KEEP.abandoned_checkouts)]).catch((e) => { ignoreMissing(e); }));
    try { await require('./rateLimit').purgeShared(db, before(1)); } catch (e) { ignoreMissing(e); }
    return out;
}

// A merge stopped between "loser marked merged" and "loser cleared": finish it
// (fill the winner's blanks, move what still points at the loser, clear it).
async function repairMerges(db, { limit = 100 } = {}) {
    let rows;
    try {
        ({ rows } = await db.query(
            'SELECT id, store_id, merged_into, customer_id, email, phone FROM push_profiles WHERE merged_into IS NOT NULL AND (phone IS NOT NULL OR email IS NOT NULL OR customer_id IS NOT NULL) LIMIT $1', [limit]));
    } catch (e) { ignoreMissing(e); return 0; }
    let fixed = 0;
    for (const r of rows) {
        try {
            await db.query(
                `UPDATE push_profiles SET customer_id = COALESCE(customer_id, $2), email = COALESCE(email, $3), phone = COALESCE(phone, $4), updated_at = NOW() WHERE id = $1 AND merged_into IS NULL`,
                [r.merged_into, r.customer_id, r.email, r.phone]);
        } catch (e) { if (e.code !== '23505' && e.code !== 11000) throw e; }   // taken by another contact meanwhile: leave it
        await db.query('UPDATE subscriptions SET profile_id = $2 WHERE profile_id = $1', [r.id, r.merged_into]);
        await db.query('UPDATE push_orders SET profile_id = $2 WHERE profile_id = $1', [r.id, r.merged_into]);
        await db.query('UPDATE push_profile_events SET profile_id = $2 WHERE profile_id = $1', [r.id, r.merged_into]);
        await db.query('UPDATE push_profiles SET customer_id = NULL, email = NULL, phone = NULL WHERE id = $1 AND merged_into IS NOT NULL', [r.id]);
        fixed++;
    }
    return fixed;
}

module.exports = { KEEP, purge, repairMerges };
