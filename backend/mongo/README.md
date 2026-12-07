# MongoDB backend and the Neon → Atlas switch

The backend (`backend/`) and the Shopify app (`shopify-public-app/retner-smart-push/`)
both run on Postgres by default. Each can run on MongoDB instead, chosen by one
environment variable. Nothing in the Postgres path changes; the SQL text stays in
the code and the Mongo layer maps every statement to an equivalent operation.

| | Backend (Vercel `push-retner`) | App (Vercel `retner-smart-push`) |
|---|---|---|
| Switch | `DB_BACKEND=mongo` | `DB_BACKEND=mongo` (also read at build time) |
| Connection | `MONGODB_URI` (+ optional `MONGODB_DB`) | `MONGODB_URI` |
| Layer | `backend/mongo/` (`index.js`, `lib.js`, `q/*.js`) | `app/db-mongo.server.js`, `prisma/schema.mongo.prisma` |
| Sessions | — | Shopify sessions through Prisma's MongoDB connector (`Session` collection) |

Document conventions (shared by the copy script, the backend and the app):
one collection per former table, same column names, every column present
(`null` when unset), `_id` = primary key (serial ids come from the `_counters`
collection, seeded from `max(id)`), timestamps as Dates, JSON columns as objects.

## Verification tools

```
# backend
npm run mongo:coverage        # every SQL statement in the backend has a handler
npm run test:mongo            # integration tests on a local mongod (MONGODB_URI local)
node scripts/mongo-smoke.js   # boots server.js on Mongo and hits ~63 routes
node scripts/mongo-diff.js    # Neon vs Mongo read-by-read comparison (run right after a copy)

# app (needs a local replica set: mongod --replSet rs0, rs.initiate())
DB_BACKEND=mongo npm run prisma:generate
MONGODB_URI=mongodb://127.0.0.1:27100/retner_push_app?replicaSet=rs0 npm run test:mongo
npm run prisma:generate       # back to the Postgres client
```

Local data for tests: `node scripts/restore-backup-to-mongo.js <backup-folder> <local-uri>`
rebuilds a database from a `scripts/neon-backup.js` export, or
`MONGODB_URI=<local-uri> node scripts/neon-to-mongo.js` copies straight from Neon
(Postgres is only read).

## Switch procedure (only on explicit go-ahead; Neon stays untouched until then)

1. Atlas: pick the cluster (M0 has no backups and 500 connections; Flex/M10 for
   production), rotate the database user's password, add `0.0.0.0/0` (or the
   Vercel IP ranges) in Network Access.
2. Fresh copy: `node scripts/neon-to-mongo.js` with `MONGODB_URI` = Atlas. It is
   idempotent (replace by `_id`), so it can run repeatedly; the last run should be
   as close to the switch as possible. Optionally `node scripts/mongo-diff.js`
   right after it.
3. Vercel env on **both** projects: `DB_BACKEND=mongo`, `MONGODB_URI`
   (production). Keep `DATABASE_URL` in place.
4. Deploy both projects (the app build regenerates its Prisma client from the
   Mongo schema because `DB_BACKEND` is set at build time).
5. Watch: `/health`, the dashboard, a storefront subscribe, the 5-minute cron
   (`/api/cron/automations`), the app's `/cron/rewards`.
6. Rollback at any time: remove `DB_BACKEND` from both projects and redeploy.
   Writes made on Mongo meanwhile are not copied back to Neon.
7. Neon is disconnected only after the user confirms the migration is good.
