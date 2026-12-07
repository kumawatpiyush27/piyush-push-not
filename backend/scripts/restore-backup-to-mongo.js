'use strict';
// Loads a backup folder written by scripts/neon-backup.js into a MongoDB
// database, in the same shape scripts/neon-to-mongo.js produces (one collection
// per table, `_id` = primary key, pg types mapped the same way). Used for
// local testing of the Mongo backend without touching Neon or Atlas.
//
//   node scripts/restore-backup-to-mongo.js <backup-folder> <mongodb-uri> [--drop]
//
// --drop empties each collection first (local test databases only).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const crypto = require('crypto');
const { MongoClient, Long, Binary } = require('mongodb');

const [folder, uri] = process.argv.slice(2);
if (!folder || !uri) { console.error('usage: node scripts/restore-backup-to-mongo.js <backup-folder> <mongodb-uri> [--drop]'); process.exit(2); }
const DROP = process.argv.includes('--drop');
if (DROP && /mongodb\.net/.test(uri)) { console.error('--drop is refused for Atlas URIs'); process.exit(2); }

function conv(v, type) {
  if (v === null || v === undefined) return null;
  switch (type) {
    case 'bigint': return Number.isSafeInteger(Number(v)) ? Number(v) : Long.fromString(String(v));
    case 'numeric': case 'double precision': case 'real': return Number(v);
    case 'timestamp without time zone': case 'timestamp with time zone': return new Date(v);
    case 'date': return new Date(String(v).slice(0, 10) + 'T00:00:00Z');
    case 'bytea': return v && v.$bytes ? new Binary(Buffer.from(v.$bytes, 'base64')) : v;
    default: return v;
  }
}
function pkValue(row, pk) {
  if (pk.length === 0) return crypto.createHash('sha1').update(JSON.stringify(row, (k, x) => (x instanceof Date ? x.toISOString() : x))).digest('hex');
  if (pk.length === 1) return row[pk[0]];
  const o = {}; for (const c of pk) o[c] = row[c]; return o;
}

(async () => {
  const schema = JSON.parse(fs.readFileSync(path.join(folder, 'schema.json'), 'utf8'));
  const client = new MongoClient(uri);
  await client.connect();
  const dbName = (() => { try { return new URL(uri).pathname.replace(/^\//, '') || 'retner_push'; } catch { return 'retner_push'; } })();
  const db = client.db(dbName);
  for (const t of schema.tables) {
    const cols = Object.fromEntries(schema.columns.filter((c) => c.table_name === t).map((c) => [c.column_name, c.data_type]));
    const pk = schema.primaryKeys.filter((p) => p.table_name === t).sort((a, b) => a.ordinal_position - b.ordinal_position).map((p) => p.column_name);
    const coll = db.collection(t);
    if (DROP) await coll.deleteMany({});
    const file = path.join(folder, `${t}.jsonl.gz`);
    if (!fs.existsSync(file)) { console.log(`  ${t}: no file, skipped`); continue; }
    const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()) });
    let ops = [], n = 0;
    const flush = async () => { if (ops.length) { await coll.bulkWrite(ops, { ordered: false }); n += ops.length; ops = []; } };
    for await (const line of rl) {
      if (!line.trim()) continue;
      const raw = JSON.parse(line);
      const doc = {}; for (const k of Object.keys(raw)) doc[k] = conv(raw[k], cols[k]);
      doc._id = pkValue(doc, pk);
      ops.push({ replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } });
      if (ops.length >= 1000) await flush();
    }
    await flush();
    for (const ix of schema.indexes.filter((i) => i.tablename === t)) {
      const m = ix.indexdef.match(/^CREATE (UNIQUE )?INDEX \S+ ON \S+ USING btree \(([^)]*)\)( WHERE .*)?$/);
      if (!m || m[3]) continue; // partial indexes are not recreated
      const colsIx = m[2].split(',').map((c) => c.trim().replace(/^"|"$/g, '').replace(/ DESC$/i, ''));
      if (colsIx.length === pk.length && colsIx.every((c, i) => c === pk[i])) continue;
      try { await coll.createIndex(Object.fromEntries(colsIx.map((c) => [c, 1])), { unique: !!m[1], name: ix.indexname.slice(0, 120) }); }
      catch (e) { console.log(`  (index ${ix.indexname} skipped: ${e.message.split('\n')[0]})`); }
    }
    console.log(`  ${t}: ${n} rows`);
  }
  await client.close();
  console.log(`Restored into ${dbName}`);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
