'use strict';
// Copies every table of the Neon Postgres database into MongoDB, as-is.
//
//   node scripts/neon-to-mongo.js            # copy everything, then verify
//   node scripts/neon-to-mongo.js --verify   # only compare row counts + samples
//   node scripts/neon-to-mongo.js --tables subscriptions,stores
//   node scripts/neon-to-mongo.js --dry-run  # list tables and counts, write nothing
//
// Needs in backend/.env:  DATABASE_URL (Neon, read only here)  MONGODB_URI  [MONGODB_DB]
//
// Rules of this script:
// - Postgres is only READ. Nothing is altered or deleted there.
// - One collection per table, same name, same column names. Every row keeps all
//   its columns; `_id` is the primary key (number or string; an object for
//   composite keys), so re-running the copy is idempotent (replace by _id).
// - Types: bigint -> Number (or Long when unsafe), numeric -> Number,
//   timestamp[tz] -> Date (UTC), date -> Date (UTC midnight), jsonb -> object,
//   bytea -> Binary, arrays -> arrays.
// - Unique and plain indexes of Postgres are recreated in MongoDB (best effort).
// - At the end every table's count is compared and random rows are checked
//   field by field. A mismatch exits with code 1.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { Pool, types } = require('pg');
const { MongoClient, Long, Binary } = require('mongodb');
const crypto = require('crypto');

// Timestamps without time zone and dates come back from pg as local-time Dates;
// read them as UTC so no hour shift sneaks in.
types.setTypeParser(1114, (s) => new Date(s.replace(' ', 'T') + 'Z'));
types.setTypeParser(1082, (s) => new Date(s + 'T00:00:00Z'));
types.setTypeParser(20, (s) => s); // int8 as string, converted below
types.setTypeParser(1700, (s) => s); // numeric as string, converted below

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const ONLY = (opt('--tables') || '').split(',').map((s) => s.trim()).filter(Boolean);
const BATCH = 1000;

function need(k) { const v = process.env[k]; if (!v) { console.error(`Missing ${k} in backend/.env`); process.exit(2); } return v; }

function dbNameFrom(uri) {
  try { const p = new URL(uri).pathname.replace(/^\//, ''); return p || null; } catch { return null; }
}

function conv(v, type) {
  if (v === null || v === undefined) return null;
  switch (type) {
    case 'bigint': return Number.isSafeInteger(Number(v)) ? Number(v) : Long.fromString(String(v));
    case 'numeric': case 'double precision': case 'real': return Number(v);
    case 'bytea': return v instanceof Buffer ? new Binary(v) : v;
    case 'ARRAY': return Array.isArray(v) ? v : v;
    default: return v;
  }
}

function pkValue(row, pk) {
  if (pk.length === 0) return crypto.createHash('sha1').update(JSON.stringify(row, (k, x) => (x instanceof Date ? x.toISOString() : x))).digest('hex');
  if (pk.length === 1) return row[pk[0]];
  const o = {}; for (const c of pk) o[c] = row[c]; return o;
}

function normalize(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Long.isLong && Long.isLong(v)) return v.toString();
  if (v instanceof Binary) return v.buffer.toString('base64');
  if (v instanceof Buffer) return v.toString('base64');
  if (typeof v === 'object' && v._bsontype === 'Binary') return Buffer.from(v.buffer).toString('base64');
  if (Array.isArray(v)) return v.map(normalize);
  if (typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = normalize(v[k]); return o; }
  return v;
}

async function main() {
  // Timeouts so a dead socket (laptop sleep, network change) fails the run
  // instead of hanging forever; the copy is idempotent, just run it again.
  const pg = new Pool({ connectionString: need('DATABASE_URL'), ssl: { rejectUnauthorized: false }, max: 2, statement_timeout: 300000, query_timeout: 300000, connectionTimeoutMillis: 20000, keepAlive: true });
  const uri = need('MONGODB_URI');
  const dbName = process.env.MONGODB_DB || dbNameFrom(uri) || 'retner_push';
  const mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 20000, socketTimeoutMS: 300000, connectTimeoutMS: 20000 });
  await mongo.connect();
  const db = mongo.db(dbName);
  console.log(`Mongo database: ${dbName}`);

  const tablesRes = await pg.query(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`);
  let tables = tablesRes.rows.map((r) => r.table_name);
  if (ONLY.length) tables = tables.filter((t) => ONLY.includes(t));

  const colsRes = await pg.query(`select table_name, column_name, data_type from information_schema.columns where table_schema='public' order by table_name, ordinal_position`);
  const cols = {}; for (const r of colsRes.rows) (cols[r.table_name] = cols[r.table_name] || []).push(r);

  const pkRes = await pg.query(`select tc.table_name, kcu.column_name, kcu.ordinal_position from information_schema.table_constraints tc
    join information_schema.key_column_usage kcu on tc.constraint_name=kcu.constraint_name and tc.table_schema=kcu.table_schema
    where tc.constraint_type='PRIMARY KEY' and tc.table_schema='public' order by 1, 3`);
  const pks = {}; for (const r of pkRes.rows) (pks[r.table_name] = pks[r.table_name] || []).push(r.column_name);

  const q = (t) => `"${t.replace(/"/g, '""')}"`;
  const summary = [];
  let failed = false;

  for (const t of tables) {
    const pk = pks[t] || [];
    const typeOf = Object.fromEntries(cols[t].map((c) => [c.column_name, c.data_type]));
    const total = Number((await pg.query(`select count(*)::text as n from ${q(t)}`)).rows[0].n);
    const coll = db.collection(t);

    if (!flag('--verify') && !flag('--dry-run')) {
      const order = pk.length ? pk.map(q).join(', ') : 'ctid';
      let offset = 0, written = 0;
      while (offset < total) {
        const { rows } = await pg.query(`select * from ${q(t)} order by ${order} limit ${BATCH} offset ${offset}`);
        if (!rows.length) break;
        const ops = rows.map((row) => {
          const doc = {}; for (const k of Object.keys(row)) doc[k] = conv(row[k], typeOf[k]);
          doc._id = pkValue(doc, pk);
          return { replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } };
        });
        const r = await coll.bulkWrite(ops, { ordered: false });
        written += r.upsertedCount + r.modifiedCount + r.matchedCount;
        offset += rows.length;
        if (process.stdout.isTTY) process.stdout.write(`\r  ${t}: ${offset}/${total}`);
      }
      process.stdout.write(`${process.stdout.isTTY ? '\r' : ''}  ${t}: ${offset}/${total} copied\n`);

      // Indexes: unique and plain btree indexes on plain columns (not the PK).
      const idx = await pg.query(`select i.relname as name, ix.indisunique as uniq, array_agg(a.attname::text order by k.ord) as cols, ix.indpred is not null as partial
        from pg_index ix join pg_class i on i.oid=ix.indexrelid join pg_class tb on tb.oid=ix.indrelid join pg_namespace n on n.oid=tb.relnamespace
        join unnest(ix.indkey) with ordinality as k(attnum, ord) on true join pg_attribute a on a.attrelid=tb.oid and a.attnum=k.attnum
        where n.nspname='public' and tb.relname=$1 and not ix.indisprimary and ix.indexprs is null group by 1,2,4`, [t]);
      for (const ix of idx.rows) {
        if (ix.partial) continue;
        const spec = Object.fromEntries(ix.cols.map((c) => [c, 1]));
        try { await coll.createIndex(spec, { unique: !!ix.uniq, name: ix.name.slice(0, 120) }); }
        catch (e) { console.log(`  (index ${ix.name} skipped: ${e.message.split('\n')[0]})`); }
      }

      // Serial ids: the app allocates new ids from `_counters` (backend/mongo);
      // move the counter past the highest id just copied so new rows never collide.
      if (pk.length === 1 && pk[0] === 'id') {
        const top = await coll.find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
        const max = top[0] && typeof top[0].id === 'number' ? top[0].id : 0;
        await db.collection('_counters').updateOne({ _id: t }, { $max: { seq: max } }, { upsert: true });
      }
    }

    // Verify: counts + random rows compared field by field.
    const mongoCount = await coll.countDocuments();
    let sampleOk = true, checked = 0;
    if (!flag('--dry-run') && total > 0) {
      const sample = await pg.query(`select * from ${q(t)} order by random() limit ${Math.min(5, total)}`);
      for (const row of sample.rows) {
        const doc = {}; for (const k of Object.keys(row)) doc[k] = conv(row[k], typeOf[k]);
        const found = await coll.findOne({ _id: pkValue(doc, pk) });
        if (!found) { sampleOk = false; console.log(`  MISSING in Mongo: ${t} ${JSON.stringify(pkValue(doc, pk))}`); continue; }
        const { _id, ...rest } = found;
        const a = JSON.stringify(normalize(doc)), b = JSON.stringify(normalize(rest));
        if (a !== b) { sampleOk = false; console.log(`  DIFF in ${t} ${JSON.stringify(_id)}\n   pg:    ${a.slice(0, 300)}\n   mongo: ${b.slice(0, 300)}`); }
        checked++;
      }
    }
    const ok = mongoCount === total && sampleOk;
    if (!ok) failed = true;
    summary.push({ table: t, postgres: total, mongo: mongoCount, sampled: checked, status: flag('--dry-run') ? '-' : ok ? 'OK' : 'MISMATCH' });
  }

  console.table(summary);
  if (!flag('--dry-run') && !flag('--verify')) {
    await db.collection('_migration_meta').insertOne({ at: new Date(), source: 'neon', tables: summary, node: process.version });
  }
  await pg.end(); await mongo.close();
  if (failed) { console.error('VERIFY FAILED: see MISMATCH rows above'); process.exit(1); }
  console.log(flag('--dry-run') ? 'Dry run done (nothing written).' : 'All tables match.');
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
