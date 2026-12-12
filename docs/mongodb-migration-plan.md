# Retner SmartPush: Neon (Postgres) to MongoDB migration plan

Status: draft for review, nothing built yet. Date: 7 Dec 2026.
Target: 1,000 merchant stores and 10 million shoppers, without downtime and with a rollback at every step.

## Why now

- The current Neon plan caps storage at 5 GB. Lead capture, consent records and shopper identification will pass that cap.
- Retner has MongoDB credits, so the extra capacity costs little at first. Check when the credits expire and budget for the Atlas bill after that.
- The data is small today, so the copy takes minutes and checking it is cheap. Each month of waiting makes the move bigger and riskier.

## 0. Summary

1. **The database is not the only thing that has to scale.** The cron job runs every 5 minutes and works through every store in a single Vercel function. Campaign sends also go out from a single request. At 1,000 stores both will time out on any database, so they move to a job queue as part of this plan (section 7).
2. **Migrate in layers.** First move all 280 SQL queries behind a data layer while still on Postgres. Then write a MongoDB version of that layer and test both against the same contract tests. Only after that, move the data and switch reads one store at a time.
3. **Shard-ready from day one, sharded only when needed.** Every document carries `storeId`, and every index starts with it. Unique rules use "key documents" that keep working after sharding. One replica set handles the 10M-shopper target. Sharding is turned on only when the numbers in section 4 say so.
4. **Event data dominates the size.** Shopper records are small. Product views, clicks and automation logs grow without limit. They go into time-series collections with expiry and daily rollups. Without that, no database setup stays cheap.

## 1. Where we are today

- Neon project `neon-violet-park` (`damp-recipe-70154883`), Postgres 17, AWS us-east-1, single branch.
- The backend uses `pg` with raw SQL: 280 `query()` calls in 25 files, 27 JOINs, 9 `ON CONFLICT`, JSONB columns, partial unique indexes and `FOR UPDATE SKIP LOCKED`. There are no ORM or migration tools. Tables are created at runtime with `CREATE TABLE IF NOT EXISTS`, plus 7 files in `backend/sql/`.
- `push_media` stores image bytes inside the database.
- 11 of the 25 files are one-off debug or cleanup scripts (`check-*`, `clean-*`, `debug-*`, `test-*`, `list-tables.js`, `get-store-creds.js` and so on). They are deleted, not ported.
- Unknown: whether the Shopify (Remix) app reads or writes this database directly. Check this in phase 0.

## 2. Target architecture

- **MongoDB Atlas**, a dedicated cluster. A shared tier is not enough for this workload. Use continuous backup with point-in-time restore.
- **Region:** put the database in the same region as the Vercel functions. Most shoppers are in India, so moving both to Mumbai (Atlas `ap-south-1`, Vercel `bom1`) lowers latency. That choice is open (section 11).
- **Connections from serverless:** one cached `MongoClient` per function instance, with a small `maxPoolSize` (5 to 10). Use Atlas's serverless-friendly connection settings. Connection count is the most common way Vercel plus Atlas falls over at scale. Load testing (phase 2) has to cover it.
- **Data layer:** `backend/data/<domain>.js` (stores, subscriptions, profiles, consent, carts, catalog, orders, campaigns, analytics, webhooks, rewards, billing). Route handlers never touch the driver directly.
- **Schema rules in the database:** add a `$jsonSchema` validator on every collection for required fields and types, so bad writes fail loudly.

## 3. Collection design

Rules that apply to every collection:

- Every document has `storeId`.
- Every index starts with `storeId`, except global lookups such as webhook delivery queues.
- Dates are BSON `Date`. Money is `Decimal128`.
- `_id` is deterministic where an upsert needs it, for example `storeId:productId`. Deterministic ids also make the backfill safe to re-run.

### 3.1 Unique rules that survive sharding: key documents

On a sharded collection, MongoDB can only enforce a unique index that starts with the shard key. Rules like "one profile per phone per store" therefore live in a small `keys` collection:

```js
// keys: _id is the rule itself; sharded on hashed _id, so uniqueness is global.
{ _id: "glowbar|phone|+919876543210", profileId: ObjectId("..."), createdAt: ISODate() }
```

Claiming a key is an `insertOne`. Duplicate-key error 11000 means "already exists, use the existing one". The same pattern replaces these Postgres features:

| Postgres today | Key `_id` pattern |
| --- | --- |
| `push_profiles` unique phone / email / customer_id | `store\|phone\|…`, `store\|email\|…`, `store\|cust\|…` |
| `lead_rewards` one reward per contact per popup | `store\|reward\|profileId\|popupKey` |
| `webhook_intent_log` (send each cart once) | `store\|intent\|cart\|token` (TTL 7 days) |
| `subscriptions.endpoint` unique | `subscriptions._id = sha256(endpoint)` |

### 3.2 Table to collection map

| Postgres table(s) | Collection | Shape and notes | Main indexes | Retention |
| --- | --- | --- | --- | --- |
| `stores` | `stores` | `_id = storeId`. Popup settings, automation settings, plan and billing are embedded. | unique `domain` | keep |
| `subscriptions` | `subscriptions` | `_id = sha256(endpoint)`, `endpoint`, `keys`, `profileId`, `cartToken`, `status`, `lastSeenAt`, `browser` | `{storeId, status, lastSeenAt}`, `{storeId, profileId}`, `{storeId, cartToken}` | expired ones deleted after 90 days |
| `push_profiles` | `profiles` | `phone`, `email`, `customerId`, `name`, `consent: {whatsapp: {granted, at, source}, …}`, `unsubscribed`, `stats: {orders, spent, lastOrderAt}`, `attributes`, `tags`, `mergedInto` | `{storeId, lastSeenAt}`, `{storeId, "consent.whatsapp.granted", lastSeenAt}`. Uniqueness lives in `keys`. | keep, erase on request |
| `push_profile_events` | `profile_events` (time series) | meta `{storeId, profileId}` | built-in | 13 months |
| `consent_events` | `consent_events` | Append-only, same fields as today. The app's database user may only **insert and read** here. A separate redaction role may only unset `profileId`. | `{storeId, profileId, eventTs}`, `{storeId, subjectHash}` | **no expiry** (legal proof, section 8) |
| `push_carts` | `carts` | `_id = store\|cartToken`, items embedded, `profileId` copied in so there are no joins | `{storeId, status, updatedAt}` | 30 days after closing |
| `push_product_views` | `product_views` | `_id = store\|endpointHash\|productId`, `viewCount` incremented, `profileId` copied in | `{storeId, notifiedAt, viewedAt}` | 90 days |
| `abandoned_checkouts` | `checkouts` | `_id = store\|checkoutId`, `emailLower` | `{storeId, updatedAt}`, `{storeId, emailLower}` | 60 days |
| `push_orders` | `orders` | `_id = store\|orderId`, attribution fields | `{storeId, createdAt}`, `{storeId, cartToken}` | 25 months |
| `push_products`, `push_product_events` | `products`, `product_events` | `_id = store\|productId` | `{storeId, available}`, `{storeId, processedAt}` | keep / 90 days |
| `campaigns` | `campaigns` | Counters `sent`, `clicks` and `revenue` are updated with `$inc` | `{storeId, createdAt}`, `{status, scheduledAt}` | keep |
| `push_campaign_clicks`, `push_automation_log` | `push_events` (time series) | meta `{storeId, kind, campaignId/automation}` | built-in | 13 months, plus rollups |
| (new) | `stats_daily` | One document per store per day: sends, clicks, revenue, subscribers. The dashboards read this. | `_id = store\|YYYY-MM-DD` | keep |
| `webhook_destinations` | `webhook_destinations` | small | `{storeId}` | keep |
| `webhook_events`, `webhook_deliveries` | `webhook_events`, `webhook_deliveries` | The delivery queue is claimed with `findOneAndUpdate` plus a lease (section 6) | `{status, nextAttemptAt}`, `{storeId, createdAt}` | 30 days |
| `lead_rewards` | `rewards` | code, prize, `shopifyStatus`, expiry; one per contact enforced through `keys` | `{storeId, shopifyStatus}` | 12 months after expiry |
| `push_media` | object storage, plus a `media` collection for metadata | **Bytes move to Vercel Blob, S3 or R2.** Database documents cap at 16 MB, and images in the database bloat backups. | `{storeId, createdAt}` | keep |
| `plan_requests`, `merchant_tips`, `tip_events`, `push_system_state`, usage | same names | small | `{storeId}` | as today |

## 4. Sizing and when to shard (estimates, to be replaced with real numbers in phase 0)

| Item | Assumption | Rough size |
| --- | --- | --- |
| Profiles | 10M at about 1 KB | about 10 GB, plus indexes |
| Subscriptions | 15M at about 0.7 KB | about 10 GB, plus indexes |
| Consent events | about 3 per profile | about 15 GB a year |
| Views, clicks and logs | this is what grows | hundreds of millions of documents a year. Expiry plus rollups keep the hot set at roughly 100 to 300 GB. |

- **Start:** one Atlas replica set at about the M40 tier, sized from the load test, not from this table.
- **Shard when** any of these holds: data above about 1 TB; sustained writes beyond what the tier can take after indexing is tuned; or one store's events dominate a node.
- **Shard keys, chosen now so sharding later is a configuration change:** `{storeId: 1, _id: 1}` for profiles, subscriptions, carts and orders (big stores still split across chunks); `{_id: "hashed"}` for `keys`; time-series collections shard on their meta field plus time.

## 5. Translating the hard parts

| Postgres feature | MongoDB replacement |
| --- | --- |
| `INSERT … ON CONFLICT DO NOTHING` | `insertOne` with a deterministic `_id`; catch error 11000 |
| `INSERT … ON CONFLICT DO UPDATE` | `updateOne({_id}, {$set, $setOnInsert}, {upsert: true})` |
| `FOR UPDATE SKIP LOCKED` (webhook queue) | `findOneAndUpdate({status: 'pending', nextAttemptAt: {$lte: now}}, {$set: {status: 'sending', leaseUntil: now + 60 s}})`. A sweeper resets expired leases. |
| JOINs | Copy the field in (for example `profileId` on carts and views), embed it, or `$lookup` against a small collection |
| Profile merge (moves rows between profiles) | Multi-document transaction on the replica set: re-point keys, merge fields, set `mergedInto` |
| Reward issue (pick prize, then claim one per contact) | Claim the `keys` document first, then insert the reward; one transaction |
| `UPDATE … SET x = x + 1` | `$inc` |
| `JSONB` columns | Embedded sub-documents |
| Partial unique indexes | `keys` collection (section 3.1) |
| `COUNT(*)` on dashboards | `stats_daily` rollups; `countDocuments` only on indexed filters |

## 6. Code plan

1. **Data layer on Postgres first.** Move every query into `backend/data/*` with no change in behaviour. The 38 existing unit tests keep passing. Ship this to production on its own. It is the biggest piece of work and carries the least risk.
2. **Contract tests.** One test suite per data module runs against both implementations: Postgres (a Neon branch) and MongoDB (`mongodb-memory-server` locally, an Atlas staging cluster in CI).
3. **MongoDB implementation** of each module, following sections 3 and 5.
4. **Switch in the data layer.** `DATA_BACKEND=pg|mongo|dual` plus a per-store allowlist for reads.
5. **Delete the one-off scripts**, and replace runtime `CREATE TABLE` with a single `ensureIndexes()` that runs at deploy time.

## 7. Scale work beyond the database (needed for 1,000 stores)

- **Cron fan-out.** The 5-minute cron only puts one job per store on a queue (QStash, Inngest or SQS). Workers process each store separately, with retries. Today one function loops over every store.
- **Campaign sends.** Split the audience into batches (for example 1,000 subscribers per job) and run them through the same queue. Count results with `$inc`.
- **Webhook delivery.** Already a queue (section 5). Run more workers as volume grows.
- **Rate limits** on public endpoints (lead submit, withdraw, subscribe), per store and per IP.

## 8. Compliance (DPDP and GDPR)

- **Consent proof:** `consent_events` stays append-only. Database roles enforce it, not just the code.
- **Erasure:** a customer redact deletes the profile and its keys, keeps only the hashed proof in `consent_events`, and removes the profile id from events. Also build the **shop redact** that is missing today: delete everything for a store 48 hours after uninstall.
- **Phone and email at rest:** encrypt them in the application (or with Atlas Queryable Encryption). Look them up by keyed hash; the `keys` collection already uses the hash. This limits the damage if a backup leaks.
- **Backups:** erased data survives in backups until they expire. Document the backup retention period in the privacy policy and the DPA.
- **Region:** decide whether shopper data stays in India (section 2). Once the government publishes a list of restricted countries under DPDP, data must not be stored there.

## 9. Execution phases

| Phase | Work | Exit check | Rollback |
| --- | --- | --- | --- |
| 0. Measure and decide (1 week) | Row counts, table sizes and queries per second from Neon (on a branch). Audit whether the Remix app uses the database. Settle the open decisions (section 11). | Real numbers replace section 4 | n/a |
| 1. Data layer on Postgres (2 to 3 weeks) | Section 6, step 1 | Tests green, deployed, no errors for 1 week | normal revert |
| 2. MongoDB build and load test (3 to 4 weeks) | Schema, indexes, MongoDB implementation, contract tests. Load test with synthetic data for 1,000 stores and 10M shoppers, at peak-hour lead, view and send rates. | p95 latency and error targets met; connection count stable | nothing is live yet |
| 3. Backfill | Stream from a **Neon branch** (not production), transform, then `bulkWrite` (unordered, batches of 1,000) with deterministic ids so it can be re-run. Media goes to object storage. | Per-store counts match; random sample of records compared field by field | drop the MongoDB data and re-run |
| 4. Dual write (1 to 2 weeks) | Postgres stays primary. The data layer also writes to MongoDB, and failures are queued for retry. A catch-up job copies rows changed since the backfill (by `updated_at`). A nightly diff job reports mismatches per store. | Zero unexplained mismatches for 7 days | switch dual writes off |
| 5. Switch reads | Read from MongoDB for an internal test store, then 10% of stores, then 50%, then all, through the allowlist | Error rate and latency unchanged at each step | remove stores from the allowlist |
| 6. MongoDB as primary | Stop writing to Postgres. Keep Neon read-only for 30 days, then take an encrypted final dump and delete it on the retention schedule. | 30 quiet days | turn Postgres writes back on (dual writes kept it current until this phase) |

Total: about 10 to 14 weeks for one or two engineers. Phase 1 alone already makes the codebase easier to change.

## 10. Risks

| Risk | Mitigation |
| --- | --- |
| Uniqueness gaps (duplicate profiles, double rewards) | `keys` collection; contract tests for races (parallel inserts) |
| Serverless connection storms | Cached client, small pool, load test in phase 2 |
| Unbounded event growth and cost | Time series with expiry, daily rollups, dashboards read rollups |
| Queries behave differently after the rewrite (sort order, null handling, time zones) | Contract tests on both backends; nightly diff during dual writes |
| The Remix app writes to Postgres directly | Phase 0 audit; move it to the backend API before phase 4 |
| Consent proof lost or edited during migration | Copy `consent_events` with checksums; database role allows insert and read only |

## 11. Decisions needed

1. **Region:** move the database and Vercel functions to Mumbai, or stay in us-east-1?
2. **Hosting:** Atlas dedicated cluster (recommended), or self-managed MongoDB?
3. **Retention:** confirm the expiry periods in section 3.2, especially events (13 months) and orders (25 months).
4. **Queue:** QStash, Inngest or SQS for fan-out (section 7)?
5. **Remix app:** share its repo so phase 0 can check its database use.
6. **Timing:** do phase 1 (data layer) now, before the storefront work on the lead popup, or after it?
