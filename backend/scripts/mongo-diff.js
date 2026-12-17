'use strict';
// Differential check: runs the read-only dashboard/engine reads of every store
// against Postgres (DATABASE_URL, read only) and against MongoDB (MONGODB_URI)
// and compares the results. Run it right after a fresh copy so both hold the
// same data:
//   MONGODB_URI=mongodb://127.0.0.1:27099/retner_push_diff node scripts/neon-to-mongo.js
//   MONGODB_URI=mongodb://127.0.0.1:27099/retner_push_diff node scripts/mongo-diff.js [--stores a,b]
//
// Nothing is written on either side except what the app itself does on a read
// (entitlements starts a store's trial on first read; stores without one are skipped).
//
// Runs in UTC like Vercel: pg parses `timestamp without time zone` in the
// process zone, and the copy stored those values as UTC.
process.env.TZ = 'UTC';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { Pool } = require('pg');
const mongo = require('../mongo');
const analytics = require('../analytics');
const automations = require('../automations');
const profiles = require('../profiles');
const entitlements = require('../entitlements');
const usage = require('../usage');
const webhooks = require('../webhooks');
const tips = require('../tips');

if (!process.env.DATABASE_URL || !process.env.MONGODB_URI) { console.error('DATABASE_URL and MONGODB_URI are required'); process.exit(2); }
const only = (() => { const i = process.argv.indexOf('--stores'); return i >= 0 ? process.argv[i + 1].split(',') : null; })();

// DIFF_TIMEOUT_MS: per-query limit on Neon (some audience reads on big stores take minutes there).
const QUERY_TIMEOUT_MS = Number(process.env.DIFF_TIMEOUT_MS) || 120000;
const pg = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2, statement_timeout: QUERY_TIMEOUT_MS, query_timeout: QUERY_TIMEOUT_MS, connectionTimeoutMillis: 20000, keepAlive: true });
const mg = mongo.createPool();
const CHECK_TIMEOUT_MS = QUERY_TIMEOUT_MS * 1.5;
const withTimeout = (p, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${CHECK_TIMEOUT_MS / 1000}s`)), CHECK_TIMEOUT_MS).unref())]);
const progress = (s) => process.stderr.write(s + '\n');

// Both sides as plain JSON: numbers for numeric strings (pg bigint/numeric), ISO for dates, sorted keys.
function norm(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'invalid-date' : v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString('base64');
  if (typeof v === 'string') return /^-?\d+(\.\d+)?$/.test(v) && v.length < 16 ? Number(v) : v;
  if (typeof v === 'number') return Number.isInteger(v) ? v : Math.round(v * 100) / 100;
  if (Array.isArray(v)) return v.map(norm);
  if (typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = norm(v[k]); return o; }
  return v;
}
function firstDiff(a, b, path = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDiff(a[k], b[k], path + '.' + k); if (d) return d; }
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} vs ${b.length}`;
    for (let i = 0; i < a.length; i++) { const d = firstDiff(a[i], b[i], `${path}[${i}]`); if (d) return d; }
  }
  return `${path}: ${JSON.stringify(a).slice(0, 120)} vs ${JSON.stringify(b).slice(0, 120)}`;
}
const byKey = (list, k) => [...list].sort((x, y) => (String(x[k]) < String(y[k]) ? -1 : String(x[k]) > String(y[k]) ? 1 : 0));

const CHECKS = {
  analytics: (db, s) => analytics.getAnalytics(db, s, { days: 30, tz: 'Asia/Kolkata' }),
  analytics7: (db, s) => analytics.getAnalytics(db, s, { days: 7, tz: 'UTC' }),
  carts: async (db, s) => byKey(await analytics.getCarts(db, s, { status: 'all', limit: 100 }), 'id'),
  cartsOpen: async (db, s) => byKey(await analytics.getCarts(db, s, { status: 'open', limit: 100 }), 'id'),
  cartsReminded: async (db, s) => byKey(await analytics.getCarts(db, s, { status: 'reminded', limit: 100 }), 'id'),
  events: async (db, s) => (await analytics.getEvents(db, s, { type: 'all', limit: 100 })).map((e) => ({ ...e })).sort((a, b) => JSON.stringify(norm(a)) < JSON.stringify(norm(b)) ? -1 : 1),
  // engine_last_run is written by the live cron on Neon every 5 min: drift, not a mismatch.
  dashboard: async (db, s) => { const d = await automations.getDashboard(db, s); if (d && d.health) { delete d.health.engine_last_run; delete d.health.engine_ok; } return d; },
  segments: (db, s) => automations.countSegments(db, s),
  audiences: async (db, s) => { const o = {}; for (const k of Object.keys(automations.SEGMENTS)) o[k] = (await automations.activeSubscriptions(db, s, k)).map((r) => r.endpoint).sort(); return o; },
  contacts: async (db, s) => { const r = await profiles.list(db, s, { limit: 200 }); return { counts: r.counts, contacts: byKey(r.contacts, 'id') }; },
  contactsPhone: async (db, s) => { const r = await profiles.list(db, s, { limit: 200, filter: 'phone' }); return byKey(r.contacts, 'id').map((c) => c.id); },
  entitlements: (db, s) => entitlements.get(db, s),
  usage: (db, s) => usage.getUsage(db, s),
  webhooks: (db, s) => webhooks.list(db, s),
  tipsContext: async (db, s) => { const c = await tips.storeContext(db, s); if (c) delete c.automation_on; return c; },
  subscribersSql: async (db, s) => {
    const browserSql = `CASE WHEN endpoint ILIKE '%fcm.googleapis%' OR endpoint ILIKE '%android.googleapis%' THEN 'Chrome'
                              WHEN endpoint ILIKE '%mozilla%' THEN 'Firefox' WHEN endpoint ILIKE '%apple%' THEN 'Safari'
                              WHEN endpoint ILIKE '%windows.com%' THEN 'Edge' ELSE 'Other' END`;
    const list = await db.query(`SELECT id, created_at AS "createdAt", last_seen_at AS "lastSeen", COALESCE(status, 'active') AS status, ${browserSql} AS browser
                      FROM subscriptions WHERE store_id = $1 ORDER BY created_at DESC NULLS LAST LIMIT 500`, [s]);
    const breakdown = await db.query(`SELECT COUNT(*)::int AS all_time,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired')::int AS active,
                             COUNT(*) FILTER (WHERE status = 'expired')::int AS expired,
                             COUNT(*) FILTER (WHERE created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days')::int AS gain_7d,
                             COUNT(*) FILTER (WHERE created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '14 days' AND created_at < (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days')::int AS gain_prev_7d,
                             COUNT(*) FILTER (WHERE last_seen_at >= NOW() - INTERVAL '7 days' AND status IS DISTINCT FROM 'expired')::int AS active_7d,
                             COUNT(*) FILTER (WHERE last_seen_at >= NOW() - INTERVAL '30 days' AND status IS DISTINCT FROM 'expired')::int AS active_30d,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Chrome')::int AS chrome,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Firefox')::int AS firefox,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Safari')::int AS apple,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Edge')::int AS edge,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Other')::int AS other,
                             (SELECT COUNT(DISTINCT endpoint) FROM push_carts WHERE store_id = $1 AND updated_at >= NOW() - INTERVAL '30 days')::int AS carts_30d,
                             (SELECT COUNT(DISTINCT endpoint) FROM push_orders WHERE store_id = $1 AND created_at >= NOW() - INTERVAL '30 days')::int AS buyers_30d
                      FROM subscriptions WHERE store_id = $1`, [s]);
    return { list: byKey(list.rows, 'id'), breakdown: breakdown.rows[0] };
  },
  statsSql: async (db, s) => {
    const a = await db.query('SELECT COUNT(*) FROM subscriptions WHERE store_id = $1', [s]);
    const b = await db.query('SELECT COUNT(*) AS total_campaigns, SUM(sent_count) AS total_impressions, SUM(revenue) AS total_revenue, SUM(clicks) AS total_clicks FROM campaigns WHERE store_id = $1', [s]);
    const c = await db.query('SELECT * FROM campaigns WHERE store_id = $1 ORDER BY created_at DESC LIMIT 50', [s]);
    return { subs: a.rows[0], camp: b.rows[0], recent: byKey(c.rows, 'id') };
  },
  detailsSql: async (db, s) => (await db.query('SELECT store_name, logo_url, store_email, direct_prompt_enabled FROM stores WHERE store_id = $1', [s])).rows,
  adminSql: async (db) => {
    const a = await db.query(`SELECT id, store_id, store_name, created_at, store_email, monthly_limit, plan_key, trial_started_at, trial_ends_at, trial_extended_at, plan_prompts, billing_subscription_id, billing_status, billing_interval, billing_period_end, billing_test, plan_manual FROM stores ORDER BY created_at DESC`);
    const b = await db.query(`SELECT store_id, status, COUNT(*)::int AS n FROM push_carts GROUP BY store_id, status ORDER BY store_id`);
    return { stores: byKey(a.rows, 'id'), carts: b.rows };
  },
  tipsAdmin: async (db) => (await tips.adminList(db)).map((t) => ({ ...t, season_from: t.season_from, season_to: t.season_to })),
};

(async () => {
  const storesRes = await pg.query('SELECT store_id, trial_started_at FROM stores ORDER BY store_id');
  let stores = storesRes.rows.filter((r) => r.store_id);
  if (only) stores = stores.filter((r) => only.includes(r.store_id));
  let diffs = 0, checks = 0;
  const summary = [];
  for (const { store_id: s, trial_started_at } of stores) {
    const line = { store: s };
    for (const [name, fn] of Object.entries(CHECKS)) {
      if (name === 'adminSql' || name === 'tipsAdmin') continue;
      if (!trial_started_at && ['entitlements', 'usage', 'tipsContext', 'contacts', 'contactsPhone'].includes(name)) { line[name] = 'skip'; continue; }
      checks++;
      let a, b;
      let t = Date.now();
      try { a = norm(await withTimeout(fn(pg, s), `pg ${s} ${name}`)); } catch (e) { a = 'PG ERROR: ' + e.message; }
      const tPg = Date.now() - t; t = Date.now();
      try { b = norm(await withTimeout(fn(mg, s), `mongo ${s} ${name}`)); } catch (e) { b = 'MONGO ERROR: ' + e.message; }
      const tMg = Date.now() - t;
      const d = firstDiff(a, b);
      progress(`${d ? 'DIFF' : 'ok  '} ${s} ${name} (pg ${tPg}ms, mongo ${tMg}ms)`);
      if (d) { diffs++; line[name] = 'DIFF'; console.log(`DIFF ${s} ${name} ${d}`); } else line[name] = 'ok';
    }
    summary.push(line);
  }
  for (const name of ['adminSql', 'tipsAdmin']) {
    checks++;
    let a, b;
    try { a = norm(await withTimeout(CHECKS[name](pg), `pg global ${name}`)); } catch (e) { a = 'PG ERROR: ' + e.message; }
    try { b = norm(await withTimeout(CHECKS[name](mg), `mongo global ${name}`)); } catch (e) { b = 'MONGO ERROR: ' + e.message; }
    const d = firstDiff(a, b);
    if (d) { diffs++; console.log(`DIFF (global) ${name} ${d}`); } else console.log(`ok   (global) ${name}`);
  }
  console.table(summary);
  console.log(`${checks - diffs}/${checks} checks identical`);
  await pg.end(); await mg.end();
  process.exit(diffs ? 1 : 0);
})().catch((e) => { console.error('ERROR:', e); process.exit(1); });
