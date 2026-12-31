'use strict';
// Checks that every SQL statement in the given source files has a handler in
// the Mongo backend (mongo/q/*.js). Static: it extracts `.query(...)` string
// literals, expands the `${…}` pieces with known sample values, normalises and
// runs findHandler(). Exit 1 when something is unhandled.
//
//   node scripts/mongo-coverage.js                # all backend modules
//   node scripts/mongo-coverage.js profiles.js    # one file
const fs = require('fs');
const path = require('path');
const { findHandler } = require('../mongo');
const { norm } = require('../mongo/lib');

const ROOT = path.join(__dirname, '..');
const DEFAULT_FILES = ['server.js', 'automations.js', 'profiles.js', 'webhooks.js', 'tips.js', 'rewards.js', 'analytics.js', 'intent.js', 'entitlements.js', 'subscriptionModel.js', 'media.js', 'popups.js', 'smart-popups.js', 'usage.js', 'visitors.js', 'visitor-insights.js', 'checkouts.js', 'persona-store.js', 'pass.js', 'pass-providers.js', 'retention.js', 'retner-link.js', 'appsumo.js'];

// Sample expansions for template pieces that are built at run time.
const BROWSER_SQL_SERVER = `CASE WHEN endpoint ILIKE '%fcm.googleapis%' OR endpoint ILIKE '%android.googleapis%' THEN 'Chrome' WHEN endpoint ILIKE '%mozilla%' THEN 'Firefox' WHEN endpoint ILIKE '%apple%' THEN 'Safari' WHEN endpoint ILIKE '%windows.com%' THEN 'Edge' ELSE 'Other' END`;
const BROWSER_SQL_AUTO = `CASE WHEN s.endpoint ILIKE '%fcm.googleapis%' OR s.endpoint ILIKE '%android.googleapis%' THEN 'chrome' WHEN s.endpoint ILIKE '%mozilla%' THEN 'firefox' WHEN s.endpoint ILIKE '%apple%' THEN 'safari' WHEN s.endpoint ILIKE '%windows.com%' THEN 'edge' ELSE 'other' END`;
const SEGMENT_WHERES = ['', `AND s.last_seen_at >= NOW() - INTERVAL '7 days'`, `AND s.last_seen_at >= NOW() - INTERVAL '30 days'`, `AND s.created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days'`,
  `AND (s.last_seen_at IS NULL OR s.last_seen_at < NOW() - INTERVAL '30 days')`, `AND EXISTS (SELECT 1 FROM push_carts c WHERE c.endpoint = s.endpoint AND c.updated_at >= NOW() - INTERVAL '30 days')`,
  `AND EXISTS (SELECT 1 FROM push_orders o WHERE o.endpoint = s.endpoint AND o.created_at >= NOW() - INTERVAL '30 days')`, `AND ${BROWSER_SQL_AUTO} = 'chrome'`, `AND ${BROWSER_SQL_AUTO} = 'safari'`, `AND ${BROWSER_SQL_AUTO} = 'firefox'`, `AND ${BROWSER_SQL_AUTO} = 'edge'`];
const CART_SENT_JOIN = `LEFT JOIN (SELECT ref_id, COUNT(*)::int AS sent FROM push_automation_log WHERE store_id = $1 AND automation = 'abandoned_cart' AND status = 'sent' GROUP BY ref_id) r ON r.ref_id = c.id::text`;
const ROW_COLS = 'store_id, monthly_limit, plan_key, trial_started_at, trial_ends_at, trial_extended_at, plan_prompts, created_at, billing_subscription_id, billing_status, billing_interval, billing_period_end, billing_test, plan_manual';
const PROFILE_WHERES = ['p.store_id = $1 AND p.merged_into IS NULL', `p.store_id = $1 AND p.merged_into IS NULL AND (LOWER(COALESCE(p.email,'')) LIKE $2 OR COALESCE(p.phone,'') LIKE $2 OR LOWER(COALESCE(p.first_name,'') || ' ' || COALESCE(p.last_name,'')) LIKE $2 OR COALESCE(p.customer_id,'') LIKE $2) AND p.phone IS NOT NULL`,
  'p.store_id = $1 AND p.merged_into IS NULL AND p.email IS NOT NULL', 'p.store_id = $1 AND p.merged_into IS NULL AND (p.phone IS NOT NULL OR p.email IS NOT NULL)', 'p.store_id = $1 AND p.merged_into IS NULL AND p.orders_count > 0', 'p.store_id = $1 AND p.merged_into IS NULL AND p.whatsapp_consent = TRUE'];
const WHERE_BY_FILE = {
  'automations.js': SEGMENT_WHERES,
  'profiles.js': PROFILE_WHERES,
  'webhooks.js': ["store_id = $1 AND status = 'active' AND $2 = ANY(events)", 'store_id = $1 AND id = $2'],
  'analytics.js': ['', `AND c.status = 'active' AND c.item_count > 0`, `AND c.status = 'purchased' AND COALESCE(r.sent, 0) > 0`, `AND COALESCE(r.sent, 0) > 0`],
};
const SAMPLES = {
  browserSql: [BROWSER_SQL_SERVER],
  where: [], // filled per file from WHERE_BY_FILE
  cols: [[...Array(11).keys()].map((i) => `COUNT(*) FILTER (WHERE TRUE ${SEGMENT_WHERES[i]})::int AS c${i}`).join(', ')],
  CART_SENT_JOIN: [CART_SENT_JOIN],
  cursor: ['', 'AND c.updated_at < $3'],
  field: ['customer_id', 'phone', 'email'],
  ROW_COLS: [ROW_COLS],
  'params.length': ['3'],
  'params.length - 1': ['2'],
  "eventQueries(types).join(' UNION ALL ')": ['__EVENTS__'],
  t: require('../profiles').SHOP_REDACT_TABLES,
};

function extract(src) {
  const out = [];
  const re = /\.query\(\s*(`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(src))) {
    const line = src.slice(0, m.index).split('\n').length;
    let s = m[1];
    if (/^[A-Za-z_$]/.test(s)) {
      const all = [...src.slice(0, m.index).matchAll(new RegExp('(?:const|let|var)\\s+' + s.replace(/\$/g, '\\$') + '\\s*=\\s*(`(?:[^`\\\\]|\\\\.)*`|\'(?:[^\'\\\\]|\\\\.)*\'|"(?:[^"\\\\]|\\\\.)*")', 'g'))];
      if (!all.length) { out.push({ line, text: null, name: s }); continue; }
      s = all[all.length - 1][1];
    }
    const quote = s[0];
    let text = s.slice(1, -1);
    if (quote !== '`') text = text.replace(/\\'/g, "'").replace(/\\"/g, '"');
    out.push({ line, text, template: quote === '`' });
  }
  return out;
}

// Expands `${…}` pieces into every sample variant.
function expand(text) {
  const m = text.match(/\$\{([^}]*)\}/);
  if (!m) return [text];
  const expr = m[1].trim();
  let variants;
  const t = expr.match(/^(.+?)\s*\?\s*'([^']*)'\s*:\s*'([^']*)'$/);
  if (t) variants = [t[2], t[3]];
  else if (SAMPLES[expr]) variants = SAMPLES[expr];
  else variants = [`<<${expr}>>`];
  const out = [];
  for (const v of variants) out.push(...expand(text.slice(0, m.index) + v + text.slice(m.index + m[0].length)));
  return out;
}

const files = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_FILES;
let bad = 0, total = 0;
for (const f of files) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  SAMPLES.where = WHERE_BY_FILE[path.basename(f)] || [''];
  for (const q of extract(src)) {
    if (q.text === null) {
      // e.g. automations.ensureSchema reads sql/*.sql files: DDL, no-op in Mongo.
      console.log(`  ${f}:${q.line} (variable ${q.name}) skipped`);
      continue;
    }
    for (const variant of expand(q.text)) {
      total++;
      const sql = norm(variant);
      if (/^(CREATE|ALTER|DROP INDEX|COMMENT)\b/i.test(sql) || /^--/.test(sql)) continue;
      if (!findHandler(sql)) { bad++; console.log(`UNHANDLED ${f}:${q.line}: ${sql.slice(0, 160)}`); }
    }
  }
}
console.log(`${total - bad}/${total} statements handled${bad ? ` (${bad} unhandled)` : ''}`);
process.exit(bad ? 1 : 0);
