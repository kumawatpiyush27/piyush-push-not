'use strict';
// Full read-only export of the Neon Postgres database to local files.
//
//   node scripts/neon-backup.js /path/to/backup-folder
//
// Writes one <table>.jsonl.gz per table (one JSON row per line, all columns),
// plus schema.json (columns, types, primary keys, index definitions) and
// manifest.json (row counts, sizes, time). pg_dump is not installed on this
// Mac; this is the equivalent for a restore-by-script or for auditing the
// MongoDB copy later. Postgres is only read.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Pool, types } = require('pg');

types.setTypeParser(1114, (s) => s + 'Z');      // timestamp -> ISO text (UTC)
types.setTypeParser(1184, (s) => new Date(s).toISOString()); // timestamptz -> ISO text
types.setTypeParser(1082, (s) => s);            // date -> 'YYYY-MM-DD'
types.setTypeParser(20, (s) => s);              // int8 as text (exact)
types.setTypeParser(1700, (s) => s);            // numeric as text (exact)

const out = process.argv[2];
if (!out) { console.error('usage: node scripts/neon-backup.js <folder>'); process.exit(2); }
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL missing in backend/.env'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const q = (t) => `"${t.replace(/"/g, '""')}"`;

(async () => {
  const pg = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2 });
  const tables = (await pg.query(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`)).rows.map((r) => r.table_name);
  const columns = (await pg.query(`select table_name, column_name, data_type, udt_name, is_nullable, column_default, ordinal_position from information_schema.columns where table_schema='public' order by table_name, ordinal_position`)).rows;
  const pks = (await pg.query(`select tc.table_name, kcu.column_name, kcu.ordinal_position from information_schema.table_constraints tc join information_schema.key_column_usage kcu on tc.constraint_name=kcu.constraint_name and tc.table_schema=kcu.table_schema where tc.constraint_type='PRIMARY KEY' and tc.table_schema='public' order by 1,3`)).rows;
  const indexes = (await pg.query(`select tablename, indexname, indexdef from pg_indexes where schemaname='public' order by 1,2`)).rows;
  fs.writeFileSync(path.join(out, 'schema.json'), JSON.stringify({ tables, columns, primaryKeys: pks, indexes }, null, 2));

  const manifest = { at: new Date().toISOString(), source: 'neon', tables: {} };
  for (const t of tables) {
    const total = Number((await pg.query(`select count(*)::text as n from ${q(t)}`)).rows[0].n);
    const file = path.join(out, `${t}.jsonl.gz`);
    const gz = zlib.createGzip();
    const ws = fs.createWriteStream(file);
    gz.pipe(ws);
    let offset = 0;
    while (offset < total) {
      const { rows } = await pg.query(`select * from ${q(t)} order by ctid limit 2000 offset ${offset}`);
      if (!rows.length) break;
      for (const r of rows) {
        for (const k of Object.keys(r)) if (Buffer.isBuffer(r[k])) r[k] = { $bytes: r[k].toString('base64') };
        gz.write(JSON.stringify(r) + '\n');
      }
      offset += rows.length;
    }
    await new Promise((res, rej) => { ws.on('finish', res); ws.on('error', rej); gz.end(); });
    manifest.tables[t] = { rows: total, written: offset, bytes: fs.statSync(file).size };
    console.log(`  ${t}: ${offset}/${total} rows -> ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
  }
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await pg.end();
  const bad = Object.entries(manifest.tables).filter(([, v]) => v.rows !== v.written);
  if (bad.length) { console.error('INCOMPLETE:', bad.map(([t]) => t).join(', ')); process.exit(1); }
  console.log(`Backup complete: ${tables.length} tables in ${out}`);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
