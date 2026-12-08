'use strict';
// Runs the backend locally on MongoDB so the real dashboard can be tried in a
// browser before switching production.
//
//   node scripts/mongo-dev-server.js                       # local mongod (retner_push_test)
//   node scripts/mongo-dev-server.js "<atlas-uri>" --atlas # the Atlas copy
//
// Safety: DATABASE_URL is removed (Postgres is never touched); the Web Push
// keys are replaced by throwaway ones generated at start, so anything the
// dashboard tries to send is rejected by the push services (nothing reaches a
// real subscriber); nothing runs on a timer (the cron route only runs when
// called). Writes made here land in the MongoDB copy, which is refreshed from
// Neon before the switch anyway.
//
// Open:  http://127.0.0.1:4100/__local/<store_id>   (dashboard, logged in)
//        http://127.0.0.1:4100/store-admin          (super admin, local password printed below)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.argv[2] || 'mongodb://127.0.0.1:27099/retner_push_test';
delete process.env.DATABASE_URL;
process.env.NODE_ENV = 'production';
if (/mongodb\.net/.test(process.env.MONGODB_URI) && !process.argv.includes('--atlas')) { console.error('refusing an Atlas URI without --atlas'); process.exit(2); }
const LOCAL_SUPER = 'local-super-password-123';
for (const [k, v] of [['SESSION_SECRET', 'local-session-secret-0123456789'], ['SUPER_ADMIN_PASSWORD', LOCAL_SUPER], ['SHOPIFY_API_SECRET', 'local-shopify-secret'], ['CRON_SECRET', 'local-cron-secret']]) {
  if (!process.env[k] || process.env[k].length < 12 || k === 'SUPER_ADMIN_PASSWORD') process.env[k] = v;
}
// Throwaway push keys: real subscribers can never be reached from this process.
const webPush = require('web-push');
const throwaway = webPush.generateVAPIDKeys();
process.env.STORE_VAPID_PUBLIC_KEY = throwaway.publicKey; process.env.STORE_VAPID_PRIVATE_KEY = throwaway.privateKey;
process.env.PUBLIC_KEY = throwaway.publicKey; process.env.PRIVATE_KEY = throwaway.privateKey;
for (const k of Object.keys(process.env)) if (/VAPID/i.test(k) && !/^STORE_VAPID_(PUBLIC|PRIVATE)_KEY$/.test(k)) delete process.env[k];

const fs = require('fs');
const path = require('path');
const app = require('../server');
const auth = require('../auth');
const mongo = require('../mongo');

const PORT = Number(process.env.PORT) || 4100;
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'app', 'index.html'), 'utf8');

// Dashboard already logged in as the store (what the Shopify SSO does in production).
app.get('/__local/:storeId', async (req, res) => {
  const storeId = String(req.params.storeId);
  const db = await mongo.getDb();
  const store = await db.collection('stores').findOne({ store_id: storeId }, { projection: { store_name: 1 } });
  if (!store) return res.status(404).send(`store ${storeId} not found`);
  const session = { id: storeId, name: store.store_name || storeId, domain: `${storeId}.myshopify.com`, token: auth.issueStoreToken(storeId) };
  const inject = `<script>window.__RETNER_STORE__ = ${JSON.stringify(session).replace(/</g, '\\u003c')};</script>`;
  res.type('html').send(indexHtml.includes('</head>') ? indexHtml.replace('</head>', inject + '</head>') : inject + indexHtml);
});

app.listen(PORT, '127.0.0.1', async () => {
  const db = await mongo.getDb();
  const stores = await db.collection('stores').find({}, { projection: { store_id: 1, store_name: 1 } }).sort({ created_at: -1 }).toArray();
  console.log(`\nBackend on MongoDB (${process.env.MONGODB_URI.replace(/\/\/.*@/, '//***@')}) listening on http://127.0.0.1:${PORT}`);
  console.log(`Super admin: http://127.0.0.1:${PORT}/store-admin  password: ${LOCAL_SUPER}`);
  console.log('Store dashboards (logged in):');
  for (const s of stores) console.log(`  http://127.0.0.1:${PORT}/__local/${s.store_id}   ${s.store_name || ''}`);
  console.log('\nPush keys are throwaway: nothing sent from here reaches a real subscriber. Ctrl+C to stop.\n');
});
