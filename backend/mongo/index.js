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

const HANDLER_FILES = ['server', 'subscriptions', 'entitlements', 'usage', 'media', 'popups', 'rewards', 'intent', 'webhooks', 'tips', 'profiles', 'analytics', 'automations'];

function dbNameFrom(uri) {
  try { const p = new URL(uri).pathname.replace(/^\//, ''); return p || null; } catch { return null; }
}

let clientPromise = null;
function getClient() {
  if (!clientPromise) {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI is missing');
    const client = new MongoClient(uri, { maxPoolSize: Number(process.env.MONGODB_POOL_SIZE) || 5, serverSelectionTimeoutMS: 10000, retryWrites: true });
    clientPromise = client.connect().catch((e) => { clientPromise = null; throw e; });
  }
  return clientPromise;
}

async function getDb() {
  const client = await getClient();
  return client.db(process.env.MONGODB_DB || dbNameFrom(process.env.MONGODB_URI) || 'retner_push');
}

// ------------------------------------------------------------ serial ids
// `_counters`: { _id: <table>, seq }. Seeded from max(id) on first use and
// re-seeded whenever an id would collide (e.g. after a fresh data copy).
async function maxId(db, table) {
  const top = await db.collection(table).find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
  return top[0] && typeof top[0].id === 'number' ? top[0].id : 0;
}
async function nextId(db, table) {
  const counters = db.collection('_counters');
  for (let attempt = 0; attempt < 3; attempt++) {
    let doc = await counters.findOne({ _id: table });
    if (!doc) {
      const seed = await maxId(db, table);
      try { await counters.insertOne({ _id: table, seq: seed }); } catch (e) { if (!e || e.code !== 11000) throw e; }
    }
    doc = await counters.findOneAndUpdate({ _id: table }, { $inc: { seq: 1 } }, { returnDocument: 'after' });
    const id = doc && doc.seq !== undefined ? doc.seq : (doc && doc.value ? doc.value.seq : undefined);
    if (typeof id !== 'number') throw new Error(`mongo: counter for ${table} unavailable`);
    const taken = await db.collection(table).findOne({ id }, { projection: { _id: 1 } });
    if (!taken) return id;
    // Stale counter (data was re-copied): jump past the highest id in use.
    const m = await maxId(db, table);
    await counters.updateOne({ _id: table }, { $max: { seq: m } });
  }
  throw new Error(`mongo: could not allocate an id for ${table}`);
}

// ------------------------------------------------------------ indexes
// Idempotent; mirrors the Postgres indexes the queries rely on. Partial unique
// indexes of Postgres (profiles by customer/phone/email, unique reward codes)
// are plain lookup indexes here; the application checks before inserting.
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
  push_profiles: [[{ store_id: 1, last_seen_at: -1 }], [{ store_id: 1, customer_id: 1 }], [{ store_id: 1, phone: 1 }], [{ store_id: 1, email: 1 }], [{ merged_into: 1 }]],
  push_profile_events: [[{ profile_id: 1, at: -1 }]],
  consent_events: [[{ store_id: 1, profile_id: 1, event_ts: -1 }], [{ store_id: 1, subject_hash: 1 }], [{ profile_id: 1 }]],
  lead_rewards: [[{ store_id: 1, profile_id: 1, created_at: -1 }], [{ store_id: 1, status: 1 }], [{ store_id: 1, code: 1 }], [{ profile_id: 1 }]],
  merchant_tips: [[{ seed_key: 1 }, { unique: true, sparse: true }], [{ active: 1, priority: -1 }]],
  tip_events: [[{ store_id: 1, at: -1 }], [{ tip_id: 1, kind: 1 }], [{ store_id: 1, tip_id: 1, kind: 1, at: -1 }]],
  plan_requests: [[{ store_id: 1, created_at: -1 }], [{ status: 1, created_at: -1 }]],
  abandoned_checkouts: [[{ checkout_id: 1 }, { unique: true, sparse: true }], [{ store_id: 1, updated_at: 1 }]],
  webhook_destinations: [[{ store_id: 1 }], [{ status: 1, events: 1 }]],
  webhook_events: [[{ store_id: 1, created_at: -1 }]],
  webhook_deliveries: [[{ status: 1, next_attempt_at: 1 }], [{ destination_id: 1, created_at: -1 }], [{ store_id: 1, destination_id: 1, created_at: -1 }]],
  push_storefront_keys: [[{ store_id: 1 }]],
};
let indexesPromise = null;
function ensureIndexes(db) {
  if (!indexesPromise) {
    indexesPromise = (async () => {
      for (const [coll, list] of Object.entries(INDEXES)) {
        for (const [keys, opts] of list) {
          try { await db.collection(coll).createIndex(keys, opts || {}); }
          catch (e) {
            // 85/86: an equivalent index already exists under another name (the copy script keeps Postgres names).
            if (e && (e.code === 85 || e.code === 86)) continue;
            console.error(`mongo: index ${coll} ${JSON.stringify(keys)}: ${e.message}`);
          }
        }
      }
    })().catch((e) => { indexesPromise = null; throw e; });
  }
  return indexesPromise;
}

// ------------------------------------------------------------ dispatch
let handlers = null;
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
  for (const h of loadHandlers()) {
    const m = lib.matches(h.key, sql);
    if (m) return { h, m };
  }
  return null;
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
    const db = await getDb();
    await ensureIndexes(db);
    const ctx = { db, now: new Date(), nextId: (table) => nextId(db, table), params: p, sql, lib };
    if (this.log) console.log('[mongo]', found.h.file, sql.slice(0, 100));
    const out = await found.h.fn(p, ctx, found.m);
    if (!out || !Array.isArray(out.rows)) throw new Error(`mongo: handler returned no rows for: ${sql.slice(0, 120)}`);
    return out;
  }

  // pg Pool API used by scripts/tests.
  async connect() { return { query: (s, p) => this.query(s, p), release() {} }; }
  async end() { if (clientPromise) { const c = await clientPromise; clientPromise = null; await c.close(); } }
}

function createPool() { return new MongoPool(); }
const isMongo = () => process.env.DB_BACKEND === 'mongo';

module.exports = { createPool, isMongo, getDb, getClient, nextId, ensureIndexes, findHandler, loadHandlers, MongoPool, INDEXES };
