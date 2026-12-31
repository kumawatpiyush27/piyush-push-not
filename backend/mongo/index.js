'use strict';
// MongoDB backend behind the same `db.query(sql, params)` interface the code
// uses with the pg Pool. Nothing in server.js or the modules changes: every SQL
// statement the application sends is matched (exact text or pattern) to a
// handler in mongo/q/*.js that runs the equivalent MongoDB operation and
// returns `{ rows, rowCount }` like pg does.
//
// Switch: DB_BACKEND=mongo (+ MONGODB_URI, optional MONGODB_DB). Anything else
// keeps Postgres. An SQL statement without a handler throws
// "mongo: no handler for: …" so a gap is loud, never silent.
//
// Serverless: one MongoClient per process (Vercel reuses warm instances).
const { MongoClient } = require('mongodb');
const lib = require('./lib');

const HANDLER_FILES = ['server', 'subscriptions', 'entitlements', 'usage', 'media', 'popups', 'rewards', 'intent', 'webhooks', 'tips', 'profiles', 'analytics', 'automations', 'visitors', 'personas', 'pass', 'merges', 'checkouts', 'privacy', 'ratelimit', 'retention', 'retner', 'appsumo'];

function dbNameFrom(uri) {
  try { const p = new URL(uri).pathname.replace(/^\//, ''); return p || null; } catch { return null; }
}

let clientPromise = null;
function getClient() {
  if (!clientPromise) {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI is missing');
    const client = new MongoClient(uri, { maxPoolSize: Number(process.env.MONGODB_POOL_SIZE) || 20, serverSelectionTimeoutMS: 10000, retryWrites: true });
    clientPromise = client.connect().catch((e) => { clientPromise = null; throw e; });
  }
  return clientPromise;
}

let dbHandle = null, dbClient = null;
async function getDb() {
  const client = await getClient();
  if (dbClient !== client) { dbClient = client; dbHandle = client.db(process.env.MONGODB_DB || dbNameFrom(process.env.MONGODB_URI) || 'retner_push'); }
  return dbHandle;
}

// ------------------------------------------------------------ serial ids
// `_counters`: { _id: <table>, seq }. Seeded from max(id) on first use. Each
// process reserves a block of ids with one round trip and hands them out from
// memory (ids can have gaps, like a Postgres sequence). A stale counter (data
// re-copied over the collection) shows up as a duplicate `_id` on insert;
// lib.insert then calls reseedCounter() and retries with a fresh id.
const ID_BLOCK = 10;
const blocks = new Map(); // table -> { next, end }
async function maxId(db, table) {
  const top = await db.collection(table).find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
  return top[0] && typeof top[0].id === 'number' ? top[0].id : 0;
}
async function nextId(db, table) {
  const b = blocks.get(table);
  if (b && b.next < b.end) return b.next++;
  const counters = db.collection('_counters');
  for (let attempt = 0; attempt < 3; attempt++) {
    const doc = await counters.findOneAndUpdate({ _id: table }, { $inc: { seq: ID_BLOCK } }, { returnDocument: 'after' });
    const seq = doc && doc.seq !== undefined ? doc.seq : (doc && doc.value ? doc.value.seq : undefined);
    if (typeof seq === 'number') {
      blocks.set(table, { next: seq - ID_BLOCK + 2, end: seq + 1 });
      return seq - ID_BLOCK + 1;
    }
    const seed = await maxId(db, table);
    try { await counters.insertOne({ _id: table, seq: seed }); } catch (e) { if (!e || e.code !== 11000) throw e; }
  }
  throw new Error(`mongo: could not allocate an id for ${table}`);
}
// Drops the cached block and moves the shared counter past the highest id in use.
async function reseedCounter(db, table) {
  blocks.delete(table);
  const m = await maxId(db, table);
  await db.collection('_counters').updateOne({ _id: table }, { $max: { seq: m } }, { upsert: true });
}

// ------------------------------------------------------------ indexes
// Idempotent; mirrors the Postgres indexes the queries rely on. Profiles keep
// partial unique indexes (customer/phone/email of live contacts); a duplicate
// raises 11000 and profiles.resolve retries once. Reward codes stay plain.
const INDEXES = {
  subscriptions: [[{ endpoint: 1 }, { unique: true, sparse: true }], [{ store_id: 1 }], [{ store_domain: 1 }], [{ cart_token: 1 }], [{ store_id: 1, last_seen_at: 1 }], [{ profile_id: 1 }], [{ store_id: 1, created_at: -1 }]],
  stores: [[{ store_id: 1 }, { unique: true, sparse: true }], [{ created_at: -1 }]],
  campaigns: [[{ store_id: 1, created_at: -1 }], [{ status: 1, scheduled_at: 1 }]],
  push_campaign_clicks: [[{ store_id: 1, clicked_at: 1 }], [{ campaign_id: 1 }]],
  push_carts: [[{ endpoint: 1, cart_token: 1 }, { unique: true }], [{ store_id: 1, status: 1, updated_at: 1 }], [{ cart_token: 1 }], [{ store_id: 1, updated_at: -1 }], [{ status: 1, updated_at: 1 }]],
  push_product_views: [[{ endpoint: 1, product_id: 1 }, { unique: true }], [{ store_id: 1, notified_at: 1, viewed_at: 1 }], [{ store_id: 1, product_id: 1, viewed_at: -1 }], [{ store_id: 1, viewed_at: -1 }]],
  push_automation_log: [[{ endpoint: 1, sent_at: 1 }], [{ store_id: 1, automation: 1, sent_at: 1 }], [{ endpoint: 1, automation: 1, status: 1 }], [{ store_id: 1, sent_at: -1 }], [{ store_id: 1, clicked_at: -1 }]],
  push_system_state: [[{ updated_at: -1 }]],
  push_orders: [[{ store_id: 1, order_id: 1 }, { unique: true }], [{ endpoint: 1, created_at: 1 }], [{ store_id: 1, created_at: 1 }], [{ profile_id: 1 }], [{ store_id: 1, thanked_at: 1, created_at: 1 }]],
  push_products: [[{ next_check_at: 1 }], [{ store_id: 1 }]],
  push_product_events: [[{ store_id: 1, processed_at: 1, created_at: 1 }]],
  push_media: [[{ store_id: 1, created_at: -1 }]],
  push_images: [[{ store_id: 1, created_at: 1 }]],
  // One live contact per customer id / phone / email, as the partial unique indexes of Postgres.
  push_profiles: [[{ store_id: 1, last_seen_at: -1 }], [{ store_id: 1, customer_id: 1 }], [{ store_id: 1, phone: 1 }], [{ store_id: 1, email: 1 }], [{ merged_into: 1 }],
    [{ store_id: 1, customer_id: 1 }, { unique: true, name: 'push_profiles_customer_uq', partialFilterExpression: { customer_id: { $type: 'string' }, merged_into: null } }],
    [{ store_id: 1, phone: 1 }, { unique: true, name: 'push_profiles_phone_uq', partialFilterExpression: { phone: { $type: 'string' }, merged_into: null } }],
    [{ store_id: 1, email: 1 }, { unique: true, name: 'push_profiles_email_uq', partialFilterExpression: { email: { $type: 'string' }, merged_into: null } }]],
  push_profile_events: [[{ profile_id: 1, at: -1 }], [{ at: 1 }]],
  consent_events: [[{ store_id: 1, profile_id: 1, event_ts: -1 }], [{ store_id: 1, subject_hash: 1 }], [{ profile_id: 1 }]],
  webhook_intent_log: [[{ store_id: 1, kind: 1, ref: 1 }], [{ store_id: 1, kind: 1, created_at: 1 }], [{ kind: 1, created_at: 1 }]],
  rate_counters: [[{ window_start: 1 }, { expireAfterSeconds: 86400 }]],
  pass_otps: [[{ expires_at: 1 }], [{ store_id: 1, target: 1 }]],
  pass_sessions: [[{ store_id: 1, profile_id: 1 }], [{ expires_at: 1 }]],
  pass_events: [[{ store_id: 1, at: -1 }], [{ store_id: 1, profile_id: 1, kind: 1 }]],
  pass_daily: [[{ store_id: 1, day: 1 }]],
  appsumo_licenses: [[{ store_id: 1 }], [{ updated_at: -1 }]],
  privacy_requests: [[{ store_id: 1, received_at: -1 }]],
  lead_rewards: [[{ store_id: 1, profile_id: 1, created_at: -1 }], [{ store_id: 1, status: 1 }], [{ store_id: 1, code: 1 }], [{ profile_id: 1 }]],
  merchant_tips: [[{ seed_key: 1 }, { unique: true, sparse: true }], [{ active: 1, priority: -1 }]],
  tip_events: [[{ store_id: 1, at: -1 }], [{ tip_id: 1, kind: 1 }], [{ store_id: 1, tip_id: 1, kind: 1, at: -1 }]],
  plan_requests: [[{ store_id: 1, created_at: -1 }], [{ status: 1, created_at: -1 }]],
  abandoned_checkouts: [[{ checkout_id: 1 }, { unique: true, sparse: true }], [{ store_id: 1, updated_at: 1 }], [{ store_id: 1, profile_id: 1 }]],
  webhook_destinations: [[{ store_id: 1 }], [{ status: 1, events: 1 }]],
  webhook_events: [[{ store_id: 1, created_at: -1 }]],
  webhook_deliveries: [[{ status: 1, next_attempt_at: 1 }], [{ destination_id: 1, created_at: -1 }], [{ store_id: 1, destination_id: 1, created_at: -1 }]],
  push_storefront_keys: [[{ store_id: 1 }]],
  push_visitors: [[{ store_id: 1, vid: 1 }, { unique: true }], [{ store_id: 1, profile_id: 1 }], [{ store_id: 1, shopify_client_id: 1 }], [{ store_id: 1, last_seen_at: -1 }], [{ store_id: 1, contact_hint: 1 }, { sparse: true }], [{ identified_at: 1, last_seen_at: 1 }], [{ store_id: 1, identified_at: -1 }], [{ last_seen_at: -1 }], [{ store_id: 1, persona_tags: 1, last_seen_at: -1 }]],
  // Events expire after 90 days (visitors.EVENT_RETENTION_DAYS), as the Postgres purge does.
  push_events: [[{ store_id: 1, vid: 1, ts: -1 }], [{ store_id: 1, ts: 1 }], [{ store_id: 1, 'props.cart_token': 1 }, { sparse: true }], [{ store_id: 1, profile_id: 1, ts: -1 }], [{ received_at: 1 }, { expireAfterSeconds: 90 * 86400 }]],
  checkout_connectors: [[{ secret: 1 }, { unique: true }], [{ store_id: 1, provider: 1 }, { unique: true }]],
  external_checkouts: [[{ store_id: 1, provider: 1, checkout_id: 1 }, { unique: true }], [{ store_id: 1, status: 1, abandoned_at: 1 }], [{ store_id: 1, phone: 1 }], [{ store_id: 1, email: 1 }]],
  checkout_webhook_log: [[{ store_id: 1, provider: 1, received_at: -1 }], [{ received_at: 1 }, { expireAfterSeconds: 30 * 86400 }]],
  push_merge_log: [[{ store_id: 1, winner: 1 }], [{ store_id: 1, loser: 1 }]],
  push_identity_log: [[{ store_id: 1, to_profile: 1, at: -1 }], [{ store_id: 1, from_profile: 1 }], [{ store_id: 1, at: 1 }]],
};
let indexesPromise = null;
function ensureIndexes(db) {
  if (!indexesPromise) {
    // One createIndexes command per collection, all collections in parallel:
    // a cold start costs about one round trip instead of ~60.
    indexesPromise = Promise.all(Object.entries(INDEXES).map(async ([coll, list]) => {
      const specs = list.map(([keys, opts]) => ({ key: keys, ...(opts || {}) }));
      try { await db.collection(coll).createIndexes(specs); return; }
      catch (e) { if (!e || (e.code !== 85 && e.code !== 86)) console.error(`mongo: indexes ${coll}: ${e.message}`); }
      // 85/86: an equivalent index exists under another name (the copy script keeps Postgres names); retry one by one.
      for (const [keys, opts] of list) {
        try { await db.collection(coll).createIndex(keys, opts || {}); }
        catch (e) { if (!e || (e.code !== 85 && e.code !== 86)) console.error(`mongo: index ${coll} ${JSON.stringify(keys)}: ${e.message}`); }
      }
    })).then(() => undefined).catch((e) => { indexesPromise = null; throw e; });
  }
  return indexesPromise;
}

// ------------------------------------------------------------ dispatch
let handlers = null;
let exact = null;     // normalized SQL -> first handler with that exact text
let patterns = null;  // regex handlers, in file order
function loadHandlers() {
  if (!handlers) {
    handlers = [];
    for (const f of HANDLER_FILES) {
      let list;
      try { list = require(`./q/${f}`); }
      catch (e) { if (e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(`q/${f}`)) { console.error(`mongo: handler file q/${f}.js missing`); continue; } throw e; }
      for (const [key, fn] of list) handlers.push({ key: typeof key === 'string' ? lib.norm(key) : key, fn, file: f });
    }
  }
  return handlers;
}

function findHandler(sql) {
  if (!exact) {
    exact = new Map(); patterns = [];
    for (const h of loadHandlers()) {
      if (typeof h.key === 'string') { if (!exact.has(h.key)) exact.set(h.key, h); }
      else patterns.push(h);
    }
  }
  const h = exact.get(sql);
  if (h) return { h, m: [] };
  for (const p of patterns) {
    const m = p.key.exec(sql);
    if (m) return { h: p, m };
  }
  return null;
}

// Values only, never query operators: an object parameter with a "$" key (from a
// request body) would turn a filter like { endpoint: x } into { endpoint: { $ne: null } }.
function hasOperator(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 8 || v instanceof Date || Buffer.isBuffer(v)) return false;
  if (Array.isArray(v)) return v.some((x) => hasOperator(x, depth + 1));
  for (const k of Object.keys(v)) {
    if (k.charAt(0) === '$') return true;
    if (hasOperator(v[k], depth + 1)) return true;
  }
  return false;
}

class MongoPool {
  constructor() { this.log = process.env.MONGO_QUERY_LOG === '1'; }

  async query(sqlOrConfig, params) {
    const sqlText = typeof sqlOrConfig === 'string' ? sqlOrConfig : (sqlOrConfig && sqlOrConfig.text) || '';
    const p = params || (sqlOrConfig && sqlOrConfig.values) || [];
    const sql = lib.norm(sqlText);
    const found = findHandler(sql);
    if (!found) {
      // Schema statements are no-ops here (collections are created on first write).
      if (/^(CREATE|ALTER|DROP INDEX|COMMENT)\b/i.test(sql) || /^--/.test(sql)) return lib.affected(0);
      throw new Error('mongo: no handler for: ' + sql.slice(0, 200));
    }
    if (p.some((v) => hasOperator(v))) throw Object.assign(new Error('mongo: operator in a query value'), { status: 400, code: 'bad_value' });
    const db = await getDb();
    await ensureIndexes(db);
    const ctx = { db, now: new Date(), nextId: (table) => nextId(db, table), reseed: (table) => reseedCounter(db, table), params: p, sql, lib };
    const t0 = this.log ? Date.now() : 0;
    const out = await found.h.fn(p, ctx, found.m);
    if (this.log) console.log('[mongo]', `${Date.now() - t0}ms`, found.h.file, sql.slice(0, 100));
    if (!out || !Array.isArray(out.rows)) throw new Error(`mongo: handler returned no rows for: ${sql.slice(0, 120)}`);
    return out;
  }

  // pg Pool API used by scripts/tests.
  async connect() { return { query: (s, p) => this.query(s, p), release() {} }; }
  async end() { if (clientPromise) { const c = await clientPromise; clientPromise = null; await c.close(); } }
}

function createPool() { return new MongoPool(); }
const isMongo = () => process.env.DB_BACKEND === 'mongo';

module.exports = { createPool, isMongo, getDb, getClient, nextId, reseedCounter, ensureIndexes, findHandler, loadHandlers, MongoPool, INDEXES };
