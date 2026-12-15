'use strict';
// Fixed-window request limits kept in memory. Each server instance counts on its
// own, so this caps bursts from one shopper or one store per instance; it is not
// a global quota.
function create({ windowMs = 60000, max = 100, maxKeys = 50000 } = {}) {
    const hits = new Map();
    let windowStart = null;
    return function allow(key, now = Date.now()) {
        if (windowStart === null || now - windowStart >= windowMs) { hits.clear(); windowStart = now; }
        if (!key) return true;
        const n = (hits.get(key) || 0) + 1;
        if (n === 1 && hits.size >= maxKeys) return true;   // table full: fail open, never block everyone
        hits.set(key, n);
        return n <= max;
    };
}

// Shared limit across every server instance, counted in the database. Fails open
// on a database error (a limiter must never take the feature down).
let shared = null;
function ensureShared(db) {
    if (!shared) {
        shared = (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS rate_counters (
                key TEXT NOT NULL, window_start TIMESTAMPTZ NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key, window_start))`);
            await db.query('CREATE INDEX IF NOT EXISTS rate_counters_window_idx ON rate_counters (window_start)');
        })().catch((e) => { shared = null; throw e; });
    }
    return shared;
}
async function allowShared(db, key, { windowMs = 600000, max = 10, now = Date.now() } = {}) {
    if (!key) return true;
    try {
        await ensureShared(db);
        const start = new Date(Math.floor(now / windowMs) * windowMs);
        const { rows } = await db.query(
            'INSERT INTO rate_counters (key, window_start, n) VALUES ($1, $2, 1) ON CONFLICT (key, window_start) DO UPDATE SET n = rate_counters.n + 1 RETURNING n',
            [String(key).slice(0, 200), start]);
        return !rows[0] || Number(rows[0].n) <= max;
    } catch (e) { console.error('Rate limit error:', e.message); return true; }
}
async function purgeShared(db, before) {
    await ensureShared(db);
    await db.query('DELETE FROM rate_counters WHERE window_start < $1', [before]);
}

module.exports = { create, allowShared, purgeShared };
