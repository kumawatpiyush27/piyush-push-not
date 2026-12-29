'use strict';
// Handlers for the SQL in webhooks.js (outgoing webhook destinations, event
// outbox, deliveries). Table DDL in ensureTables is a no-op here.
const L = require('../lib');

const DEST = 'webhook_destinations', EV = 'webhook_events', DL = 'webhook_deliveries';
const CLAIM_COLS = ['id', 'event_id', 'destination_id', 'store_id', 'attempts'];
const DELIVERY_COLS = ['id', 'event_id', 'type', 'status', 'attempts', 'last_http_status', 'last_error', 'last_duration_ms', 'next_attempt_at', 'delivered_at', 'created_at'];

const idOf = (v) => L.toNum(v);

module.exports = [
  // ---------------------------------------------------------- destinations
  ['SELECT * FROM webhook_destinations WHERE store_id = $1 ORDER BY id', async ([storeId], ctx) => {
    const docs = await ctx.db.collection(DEST).find({ store_id: storeId }).sort({ id: 1 }).toArray();
    return L.result(L.rows(docs));
  }],

  ['SELECT COUNT(*)::int AS n FROM webhook_destinations WHERE store_id = $1', async ([storeId], ctx) => {
    const n = await ctx.db.collection(DEST).countDocuments({ store_id: storeId });
    return L.result([{ n }]);
  }],

  ['INSERT INTO webhook_destinations (store_id, name, url, secret, events, send_pii, preset) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
    async ([store_id, name, url, secret, events, send_pii, preset], ctx) => {
      const row = await L.insert(ctx, DEST, { store_id, name, url, secret, events: Array.isArray(events) ? events : [], send_pii, preset });
      return L.result([row]);
    }],

  ['SELECT * FROM webhook_destinations WHERE id = $1 AND store_id = $2', async ([id, storeId], ctx) => {
    const doc = await ctx.db.collection(DEST).findOne({ _id: idOf(id), store_id: storeId });
    return L.result(doc ? [L.row(doc)] : []);
  }],

  [`UPDATE webhook_destinations SET name = $3, url = $4, events = $5, send_pii = $6, status = $7, consecutive_failures = CASE WHEN $7 = 'active' AND status <> 'active' THEN 0 ELSE consecutive_failures END, updated_at = NOW() WHERE id = $1 AND store_id = $2 RETURNING *`,
    async ([id, storeId, name, url, events, sendPii, status], ctx) => {
      const doc = await ctx.db.collection(DEST).findOneAndUpdate({ _id: idOf(id), store_id: storeId }, [
        {
          $set: {
            name: L.lit(String(name)), url: L.lit(String(url)), events: L.lit(Array.isArray(events) ? events.map(String) : []), send_pii: L.lit(!!sendPii),
            consecutive_failures: { $cond: [{ $and: [{ $eq: [L.lit(status), 'active'] }, { $ne: ['$status', 'active'] }] }, 0, '$consecutive_failures'] },
            updated_at: L.lit(new Date()),
          },
        },
        { $set: { status: L.lit(String(status)) } },
      ], { returnDocument: 'after' });
      return L.result(doc ? [L.row(doc)] : []);
    }],

  ['UPDATE webhook_destinations SET secret = $3, updated_at = NOW() WHERE id = $1 AND store_id = $2 RETURNING *', async ([id, storeId, secret], ctx) => {
    const doc = await ctx.db.collection(DEST).findOneAndUpdate({ _id: idOf(id), store_id: storeId }, { $set: { secret: String(secret), updated_at: new Date() } }, { returnDocument: 'after' });
    return L.result(doc ? [L.row(doc)] : []);
  }],

  ["UPDATE webhook_deliveries SET status = 'cancelled' WHERE destination_id = $1 AND store_id = $2 AND status = 'pending'", async ([destId, storeId], ctx) => {
    const r = await ctx.db.collection(DL).updateMany({ destination_id: idOf(destId), store_id: storeId, status: 'pending' }, { $set: { status: 'cancelled' } });
    return L.affected(r.matchedCount);
  }],

  ['DELETE FROM webhook_destinations WHERE id = $1 AND store_id = $2', async ([id, storeId], ctx) => {
    const r = await ctx.db.collection(DEST).deleteOne({ _id: idOf(id), store_id: storeId });
    return L.affected(r.deletedCount);
  }],

  // ---------------------------------------------------------- emit
  [/^SELECT id FROM webhook_destinations WHERE store_id = \$1 AND (status = 'active' AND \$2 = ANY\(events\)|id = \$2)$/, async ([storeId, p2], ctx, m) => {
    const filter = m[1].startsWith('status') ? { store_id: storeId, status: 'active', events: String(p2) } : { store_id: storeId, _id: idOf(p2) };
    const docs = await ctx.db.collection(DEST).find(filter, { projection: { id: 1 } }).sort({ id: 1 }).toArray();
    return L.result(docs.map((d) => ({ id: d.id })));
  }],

  ['INSERT INTO webhook_events (id, store_id, type, payload) VALUES ($1, $2, $3, $4)', async ([id, store_id, type, payload], ctx) => {
    await L.insert(ctx, EV, { id, store_id, type, payload: L.toJson(payload) });
    return L.affected(1);
  }],

  ['INSERT INTO webhook_deliveries (event_id, destination_id, store_id) VALUES ($1, $2, $3)', async ([event_id, destination_id, store_id], ctx) => {
    await L.insert(ctx, DL, { event_id, destination_id, store_id });
    return L.affected(1);
  }],

  // ---------------------------------------------------------- delivery (cron)
  [`UPDATE webhook_deliveries SET next_attempt_at = $1::timestamptz + INTERVAL '10 minutes' WHERE id IN (SELECT id FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= $1 AND ($3::text IS NULL OR store_id = $3) ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING id, event_id, destination_id, store_id, attempts`,
    async ([nowParam, limit, onlyStore], ctx) => {
      const now = L.toDate(nowParam);
      const filter = { status: 'pending', next_attempt_at: { $lte: now } };
      if (onlyStore !== null && onlyStore !== undefined) filter.store_id = String(onlyStore);
      const candidates = await ctx.db.collection(DL).find(filter, { projection: { _id: 1 } }).sort({ next_attempt_at: 1 }).limit(Math.max(0, L.toNum(limit) || 0)).toArray();
      const claimed = [];
      for (const c of candidates) {
        const doc = await ctx.db.collection(DL).findOneAndUpdate(
          { _id: c._id, status: 'pending', next_attempt_at: { $lte: now } },
          { $set: { next_attempt_at: new Date(now.getTime() + 10 * L.MIN) } },
          { returnDocument: 'after' });
        if (doc) claimed.push(L.row(doc, CLAIM_COLS));
      }
      return L.result(claimed);
    }],

  ['SELECT * FROM webhook_destinations WHERE id = ANY($1::int[])', async ([ids], ctx) => {
    const docs = await ctx.db.collection(DEST).find({ _id: { $in: ids.map(idOf) } }).toArray();
    return L.result(L.rows(docs));
  }],

  ['SELECT id, payload FROM webhook_events WHERE id = ANY($1::text[])', async ([ids], ctx) => {
    const docs = await ctx.db.collection(EV).find({ _id: { $in: ids.map(String) } }, { projection: { payload: 1 } }).toArray();
    return L.result(docs.map((d) => ({ id: d._id, payload: d.payload })));
  }],

  ["UPDATE webhook_deliveries SET status = 'cancelled' WHERE id = $1", async ([id], ctx) => {
    const r = await ctx.db.collection(DL).updateOne({ _id: idOf(id) }, { $set: { status: 'cancelled' } });
    return L.affected(r.matchedCount);
  }],

  ["UPDATE webhook_deliveries SET next_attempt_at = $2::timestamptz + INTERVAL '1 hour' WHERE id = $1", async ([id, at], ctx) => {
    const r = await ctx.db.collection(DL).updateOne({ _id: idOf(id) }, { $set: { next_attempt_at: new Date(L.toDate(at).getTime() + L.HOUR) } });
    return L.affected(r.matchedCount);
  }],

  ["UPDATE webhook_deliveries SET status = 'delivered', attempts = $2, last_http_status = $3, last_error = NULL, last_duration_ms = $4, delivered_at = NOW() WHERE id = $1",
    async ([id, attempts, httpStatus, ms], ctx) => {
      const r = await ctx.db.collection(DL).updateOne({ _id: idOf(id) }, { $set: Object.assign(L.setOf(DL, { attempts, last_http_status: httpStatus, last_duration_ms: ms }), { status: 'delivered', last_error: null, delivered_at: new Date() }) });
      return L.affected(r.matchedCount);
    }],

  ['UPDATE webhook_destinations SET consecutive_failures = 0, last_success_at = NOW() WHERE id = $1', async ([id], ctx) => {
    const r = await ctx.db.collection(DEST).updateOne({ _id: idOf(id) }, { $set: { consecutive_failures: 0, last_success_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE webhook_deliveries SET status = $2, attempts = $3, last_http_status = $4, last_error = $5, last_duration_ms = $6, next_attempt_at = $7 WHERE id = $1',
    async ([id, status, attempts, httpStatus, error, ms, next], ctx) => {
      const r = await ctx.db.collection(DL).updateOne({ _id: idOf(id) }, { $set: L.setOf(DL, { status, attempts, last_http_status: httpStatus, last_error: error, last_duration_ms: ms, next_attempt_at: next }) });
      return L.affected(r.matchedCount);
    }],

  [`UPDATE webhook_destinations SET consecutive_failures = consecutive_failures + $3, last_failure_at = NOW(), status = CASE WHEN (retner_account_id IS NULL OR $4) AND consecutive_failures + $3 >= $2 THEN 'disabled' ELSE status END WHERE id = $1`,
    async ([id, threshold, failures, gone], ctx) => {
      const mayDisable = { $or: [{ $eq: [{ $ifNull: ['$retner_account_id', null] }, null] }, L.lit(!!gone)] };
      const r = await ctx.db.collection(DEST).updateOne({ _id: idOf(id) }, [
        { $set: { consecutive_failures: { $add: [{ $ifNull: ['$consecutive_failures', 0] }, L.lit(L.toNum(failures))] }, last_failure_at: L.lit(new Date()) } },
        { $set: { status: { $cond: [{ $and: [mayDisable, { $gte: ['$consecutive_failures', L.lit(L.toNum(threshold))] }] }, 'disabled', '$status'] } } },
      ]);
      return L.affected(r.matchedCount);
    }],

  // ---------------------------------------------------------- log and replay
  [`SELECT d.id, d.event_id, e.type, d.status, d.attempts, d.last_http_status, d.last_error, d.last_duration_ms, d.next_attempt_at, d.delivered_at, d.created_at FROM webhook_deliveries d JOIN webhook_events e ON e.id = d.event_id WHERE d.store_id = $1 AND d.destination_id = $2 ORDER BY d.created_at DESC LIMIT $3`,
    async ([storeId, destId, limit], ctx) => {
      const docs = await ctx.db.collection(DL).find({ store_id: storeId, destination_id: idOf(destId) }).sort({ created_at: -1, id: -1 }).limit(Math.max(1, L.toNum(limit) || 50)).toArray();
      const events = docs.length ? await ctx.db.collection(EV).find({ _id: { $in: [...new Set(docs.map((d) => d.event_id))] } }, { projection: { type: 1 } }).toArray() : [];
      const typeOf = new Map(events.map((e) => [e._id, e.type]));
      const out = [];
      for (const d of docs) {
        if (!typeOf.has(d.event_id)) continue; // inner join
        out.push(L.row(Object.assign({}, d, { type: typeOf.get(d.event_id) }), DELIVERY_COLS));
      }
      return L.result(out);
    }],

  [`UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = NOW() WHERE id = $1 AND store_id = $2 AND status IN ('dead', 'delivered', 'cancelled') RETURNING id`,
    async ([id, storeId], ctx) => {
      const doc = await ctx.db.collection(DL).findOneAndUpdate({ _id: idOf(id), store_id: storeId, status: { $in: ['dead', 'delivered', 'cancelled'] } }, { $set: { status: 'pending', next_attempt_at: new Date() } }, { returnDocument: 'after' });
      return L.result(doc ? [{ id: doc.id }] : []);
    }],
];
