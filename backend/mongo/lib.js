'use strict';
// Helpers shared by the query handlers in mongo/q/*.js.
//
// Documents keep exactly the shape scripts/neon-to-mongo.js produced: every
// Postgres column is present (null when unset), `_id` is the primary key (a
// number, a string, or an object for composite keys in primary-key order).
// Rows handed back to the application never carry `_id`, so they look like pg
// rows. Numbers come back as numbers (pg gives strings for COUNT/SUM/bigint;
// every caller already wraps them in Number()/parseInt()).
const { Binary, Long } = require('mongodb');
const SCHEMA = Object.assign({}, require('./schema-extra'), require('./schema'));

const schemaOf = (table) => {
  const s = SCHEMA[table];
  if (!s) throw new Error(`mongo: unknown table ${table}`);
  return s;
};

// ------------------------------------------------------------ value coercion
function toDate(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`mongo: bad timestamp ${String(v).slice(0, 40)}`);
  return d;
}
function toDay(v) {
  // DATE column: 'YYYY-MM-DD' → UTC midnight (what the copy produced).
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`mongo: bad date ${String(v).slice(0, 40)}`);
  return new Date(s + 'T00:00:00Z');
}
function toJson(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { throw new Error('mongo: bad json parameter'); } }
  return v;
}
function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  if (Long.isLong && Long.isLong(v)) return v.toNumber();
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`mongo: bad number ${String(v).slice(0, 40)}`);
  return n;
}
function toBool(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v === 'true' || v === 't' || v === '1';
  return !!v;
}

// Coerces one value to the Postgres column type (parameters arrive as whatever
// the caller passed: JSON strings for jsonb, ISO strings for timestamps, …).
function coerce(table, column, v) {
  const col = schemaOf(table).columns[column];
  if (!col) throw new Error(`mongo: unknown column ${table}.${column}`);
  if (v === undefined) v = null;
  switch (col.type) {
    case 'jsonb': return toJson(v);
    case 'timestamp without time zone': case 'timestamp with time zone': return toDate(v);
    case 'date': return toDay(v);
    case 'integer': case 'bigint': case 'numeric': case 'double precision': case 'real': return toNum(v);
    case 'boolean': return toBool(v);
    case 'bytea': return v === null ? null : (Buffer.isBuffer(v) ? new Binary(v) : v);
    case 'ARRAY': return v === null ? null : (Array.isArray(v) ? v.map(String) : [String(v)]);
    default: return v === null ? null : String(v);
  }
}

// Default value of a column for an INSERT that did not set it.
function defaultOf(table, column, now) {
  const col = schemaOf(table).columns[column];
  const d = col.default;
  if (!d) return null;
  if (d.now) return now;
  if (d.serial) return undefined; // filled by nextId
  return typeof d.value === 'object' && d.value !== null ? JSON.parse(JSON.stringify(d.value)) : d.value;
}

// Primary key value in the shape the copy script used for `_id`.
function pkOf(table, doc) {
  const pk = schemaOf(table).pk;
  if (!pk.length) throw new Error(`mongo: ${table} has no primary key`);
  if (pk.length === 1) return doc[pk[0]];
  const o = {};
  for (const c of pk) o[c] = doc[c];
  return o;
}

// ------------------------------------------------------------ rows out
function fromDb(v) {
  if (v instanceof Binary || (v && typeof v === 'object' && v._bsontype === 'Binary')) return Buffer.from(v.buffer);
  if (Long.isLong && Long.isLong(v)) return v.toNumber();
  return v;
}
// A pg-looking row: no `_id`; Binary → Buffer. `pick` keeps only those columns.
function row(doc, pick) {
  if (!doc) return doc;
  const out = {};
  for (const k of Object.keys(doc)) {
    if (k === '_id') continue;
    if (pick && !pick.includes(k)) continue;
    out[k] = fromDb(doc[k]);
  }
  if (pick) for (const k of pick) if (!(k in out)) out[k] = null;
  return out;
}
const rows = (docs, pick) => docs.map((d) => row(d, pick));
const result = (list, rowCount) => ({ rows: list, rowCount: rowCount === undefined ? list.length : rowCount });
const affected = (n) => ({ rows: [], rowCount: n });

// ------------------------------------------------------------ writes
// Builds the full document for an INSERT: given values (coerced), then column
// defaults, then null. Serial ids come from the counters collection.
async function buildDoc(ctx, table, values) {
  const s = schemaOf(table);
  const now = new Date();
  const doc = {};
  for (const c of Object.keys(s.columns)) {
    if (c in values) {
      // Given explicitly (an explicit NULL stays NULL, like in Postgres).
      doc[c] = values[c] === null || values[c] === undefined ? null : coerce(table, c, values[c]);
    } else {
      const d = defaultOf(table, c, now);
      doc[c] = d === undefined ? await ctx.nextId(table) : d; // undefined = serial
    }
  }
  doc._id = pkOf(table, doc);
  return doc;
}

// INSERT one row; returns the pg-looking row. Duplicate keys throw like pg does.
// A duplicate on `_id`/`id` of a serial table means the id counter is behind
// the data (fresh copy over the collection); not a conflict on a business key.
const isStaleId = (e, table) => e && e.code === 11000 && !!(SCHEMA[table] && SCHEMA[table].columns.id && SCHEMA[table].columns.id.default && SCHEMA[table].columns.id.default.serial)
  && !!(e.keyPattern && (e.keyPattern._id || e.keyPattern.id));

async function insert(ctx, table, values) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const doc = await buildDoc(ctx, table, values);
    try { await ctx.db.collection(table).insertOne(doc); return row(doc); }
    catch (e) { if (attempt === 0 && isStaleId(e, table) && ctx.reseed) { await ctx.reseed(table); continue; } throw e; }
  }
  throw new Error(`mongo: insert into ${table} failed`);
}

// INSERT … ON CONFLICT DO NOTHING on the unique key `filter`. Returns the row or null.
async function insertIgnore(ctx, table, values, filter) {
  const doc = await buildDoc(ctx, table, values);
  try {
    const r = await ctx.db.collection(table).updateOne(filter || { _id: doc._id }, { $setOnInsert: doc }, { upsert: true });
    return r.upsertedCount ? row(doc) : null;
  } catch (e) {
    if (isStaleId(e, table) && ctx.reseed && filter) { await ctx.reseed(table); return insertIgnore(ctx, table, values, filter); }
    if (e && e.code === 11000) return null;
    throw e;
  }
}

// Coerces a `SET` object by column type (for $set).
function setOf(table, obj) {
  const out = {};
  for (const k of Object.keys(obj)) out[k] = coerce(table, k, obj[k]);
  return out;
}

// ------------------------------------------------------------ time
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const ago = (ms, now) => new Date((now || new Date()).getTime() - ms);
const addDays = (date, days) => new Date(date.getTime() + Number(days) * DAY);

// Offset (ms) of an IANA time zone at a given instant.
function tzOffsetMs(tz, at) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = {};
  for (const x of f.formatToParts(at)) p[x.type] = x.value;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}
function validTz(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
// 'YYYY-MM-DD' of an instant in a time zone.
function dayIn(tz, at) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(at);
}
// The instant at which 'YYYY-MM-DD' starts in a time zone.
function startOfDay(tz, ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  let t = guess.getTime() - tzOffsetMs(tz, guess);
  // Second pass for zones whose offset changes around midnight.
  t = guess.getTime() - tzOffsetMs(tz, new Date(t));
  return new Date(t);
}
function shiftDay(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
// Start of `days` days ago in tz, counting today ((NOW() AT TIME ZONE tz)::date - (days - 1)).
function sinceDays(tz, days, now) {
  return startOfDay(tz, shiftDay(dayIn(tz, now || new Date()), -(Number(days) - 1)));
}
// First instant of the current calendar month in tz, and of the next month.
function monthBounds(tz, now) {
  const ymd = dayIn(tz, now || new Date());
  const [y, m] = ymd.split('-').map(Number);
  const first = `${y}-${String(m).padStart(2, '0')}-01`;
  const nextY = m === 12 ? y + 1 : y, nextM = m === 12 ? 1 : m + 1;
  const next = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
  return { start: startOfDay(tz, first), next: startOfDay(tz, next) };
}

// ------------------------------------------------------------ misc
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// ILIKE '%x%' → case-insensitive regex
const ilike = (fragment) => new RegExp(esc(String(fragment).replace(/^%|%$/g, '')), 'i');
// `$literal` wrapper for values used inside aggregation/pipeline updates.
const lit = (v) => ({ $literal: v === undefined ? null : v });

// Browser from a push endpoint, same rules as the SQL CASE in server.js/automations.js.
function browserOf(endpoint, lower) {
  const e = String(endpoint || '').toLowerCase();
  let b = 'Other';
  if (e.includes('fcm.googleapis') || e.includes('android.googleapis')) b = 'Chrome';
  else if (e.includes('mozilla')) b = 'Firefox';
  else if (e.includes('apple')) b = 'Safari';
  else if (e.includes('windows.com')) b = 'Edge';
  return lower ? b.toLowerCase() : b;
}
// Aggregation expression for the same thing (lowercase keys).
const BROWSER_EXPR = {
  $switch: {
    branches: [
      { case: { $regexMatch: { input: { $ifNull: ['$endpoint', ''] }, regex: 'fcm\\.googleapis|android\\.googleapis', options: 'i' } }, then: 'chrome' },
      { case: { $regexMatch: { input: { $ifNull: ['$endpoint', ''] }, regex: 'mozilla', options: 'i' } }, then: 'firefox' },
      { case: { $regexMatch: { input: { $ifNull: ['$endpoint', ''] }, regex: 'apple', options: 'i' } }, then: 'safari' },
      { case: { $regexMatch: { input: { $ifNull: ['$endpoint', ''] }, regex: 'windows\\.com', options: 'i' } }, then: 'edge' },
    ],
    default: 'other',
  },
};

// SQL text normaliser used for matching (same as test/fake-db.js).
const norm = (sql) => String(sql).replace(/\s+/g, ' ').replace(/\s*;\s*$/, '').trim();

// Matches `sql` (normalised) against a handler key: a string (exact) or a RegExp.
function matches(key, sql) {
  if (typeof key === 'string') return norm(key) === sql ? [] : null;
  const m = key.exec(sql);
  return m ? m : null;
}

// `status IS DISTINCT FROM 'expired'` → not expired (null and missing count as active)
const NOT_EXPIRED = { status: { $ne: 'expired' } };
const ACTIVE_OR_NULL = { $or: [{ status: null }, { status: 'active' }] };

module.exports = {
  SCHEMA, schemaOf, coerce, defaultOf, pkOf, toDate, toDay, toJson, toNum, toBool,
  row, rows, result, affected, fromDb,
  buildDoc, insert, insertIgnore, setOf,
  MIN, HOUR, DAY, ago, addDays, tzOffsetMs, validTz, dayIn, startOfDay, shiftDay, sinceDays, monthBounds,
  esc, ilike, lit, browserOf, BROWSER_EXPR, norm, matches, NOT_EXPIRED, ACTIVE_OR_NULL,
};
