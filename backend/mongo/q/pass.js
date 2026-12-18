'use strict';
// Handlers for pass.js (pass_otps, pass_sessions, pass_events) and the pass rows
// that profiles.js removes on a customer redact.
const L = require('../lib');

const str = (v) => (v === null || v === undefined ? null : String(v));
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const otpId = (storeId, target, purpose) => [storeId, target, purpose].join('|');
const OTP_COLS = ['code_hash', 'expires_at', 'attempts', 'last_sent_at', 'via', 'profile_id'];
const SES_COLS = ['token_hash', 'store_id', 'profile_id', 'phone', 'vid', 'customer_id', 'created_at', 'last_seen_at', 'expires_at'];

module.exports = [
  ['SELECT code_hash, expires_at, attempts, last_sent_at, via, profile_id FROM pass_otps WHERE store_id = $1 AND target = $2 AND purpose = $3', async ([storeId, target, purpose], ctx) => {
    const doc = await ctx.db.collection('pass_otps').findOne({ _id: otpId(storeId, target, purpose) });
    return L.result(L.rows(doc ? [doc] : [], OTP_COLS));
  }],

  [`INSERT INTO pass_otps (store_id, target, purpose, code_hash, expires_at, attempts, last_sent_at, via, profile_id) VALUES ($1, $2, $3, $4, $5, 0, NOW(), $6, $7)
    ON CONFLICT (store_id, target, purpose) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, attempts = 0, last_sent_at = NOW(), via = EXCLUDED.via, profile_id = EXCLUDED.profile_id`,
    async ([storeId, target, purpose, hash, expires, via, profileId], ctx) => {
      await ctx.db.collection('pass_otps').updateOne({ _id: otpId(storeId, target, purpose) },
        { $set: { store_id: storeId, target: String(target), purpose: String(purpose), code_hash: String(hash), expires_at: L.toDate(expires), attempts: 0, last_sent_at: new Date(), via: str(via), profile_id: num(profileId) } },
        { upsert: true });
      return L.affected(1);
    }],

  ['UPDATE pass_otps SET attempts = attempts + 1 WHERE store_id = $1 AND target = $2 AND purpose = $3 RETURNING attempts', async ([storeId, target, purpose], ctx) => {
    const r = await ctx.db.collection('pass_otps').findOneAndUpdate({ _id: otpId(storeId, target, purpose) }, { $inc: { attempts: 1 } }, { returnDocument: 'after', includeResultMetadata: false });
    const doc = r && r.value !== undefined && r.ok !== undefined ? r.value : r;
    return L.result(doc ? [{ attempts: doc.attempts }] : []);
  }],

  ['UPDATE pass_otps SET expires_at = NOW() WHERE store_id = $1 AND target = $2 AND purpose = $3', async ([storeId, target, purpose], ctx) => {
    const r = await ctx.db.collection('pass_otps').updateOne({ _id: otpId(storeId, target, purpose) }, { $set: { expires_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  ['DELETE FROM pass_otps WHERE expires_at < $1', async ([before], ctx) => {
    const r = await ctx.db.collection('pass_otps').deleteMany({ expires_at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],

  ['DELETE FROM pass_otps WHERE store_id = $1 AND target = $2', async ([storeId, target], ctx) => {
    const r = await ctx.db.collection('pass_otps').deleteMany({ store_id: storeId, target: String(target) });
    return L.affected(r.deletedCount);
  }],

  ['INSERT INTO pass_sessions (token_hash, store_id, profile_id, phone, vid, user_agent, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', async ([hash, storeId, profileId, phone, vid, ua, expires], ctx) => {
    const now = new Date();
    await ctx.db.collection('pass_sessions').insertOne({ _id: String(hash), token_hash: String(hash), store_id: storeId, profile_id: num(profileId), phone: str(phone), vid: str(vid), user_agent: str(ua),
      customer_id: null, created_at: now, last_seen_at: now, expires_at: L.toDate(expires), revoked_at: null });
    return L.affected(1);
  }],

  ['SELECT token_hash, store_id, profile_id, phone, vid, customer_id, created_at, last_seen_at, expires_at FROM pass_sessions WHERE token_hash = $1 AND store_id = $2 AND revoked_at IS NULL AND expires_at > NOW()',
    async ([hash, storeId], ctx) => {
      const doc = await ctx.db.collection('pass_sessions').findOne({ _id: String(hash), store_id: storeId, revoked_at: null, expires_at: { $gt: new Date() } });
      return L.result(L.rows(doc ? [doc] : [], SES_COLS));
    }],

  ['UPDATE pass_sessions SET last_seen_at = NOW() WHERE token_hash = $1', async ([hash], ctx) => {
    const r = await ctx.db.collection('pass_sessions').updateOne({ _id: String(hash) }, { $set: { last_seen_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE pass_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND store_id = $2', async ([hash, storeId], ctx) => {
    const r = await ctx.db.collection('pass_sessions').updateOne({ _id: String(hash), store_id: storeId }, { $set: { revoked_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE pass_sessions SET customer_id = $3 WHERE token_hash = $1 AND store_id = $2', async ([hash, storeId, customerId], ctx) => {
    const r = await ctx.db.collection('pass_sessions').updateOne({ _id: String(hash), store_id: storeId }, { $set: { customer_id: str(customerId) } });
    return L.affected(r.matchedCount);
  }],

  ['SELECT created_at, last_seen_at, expires_at, revoked_at, user_agent FROM pass_sessions WHERE store_id = $1 AND profile_id = $2 ORDER BY created_at DESC LIMIT 50', async ([storeId, pid], ctx) => {
    const docs = await ctx.db.collection('pass_sessions').find({ store_id: storeId, profile_id: num(pid) }).sort({ created_at: -1 }).limit(50).toArray();
    return L.result(L.rows(docs, ['created_at', 'last_seen_at', 'expires_at', 'revoked_at', 'user_agent']));
  }],

  ['DELETE FROM pass_sessions WHERE expires_at < $1', async ([before], ctx) => {
    const r = await ctx.db.collection('pass_sessions').deleteMany({ expires_at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],

  [/^DELETE FROM (pass_sessions|pass_events) WHERE store_id = \$1 AND profile_id = \$2$/, async ([storeId, pid], ctx, m) => {
    const r = await ctx.db.collection(m[1]).deleteMany({ store_id: storeId, profile_id: num(pid) });
    return L.affected(r.deletedCount);
  }],

  ['INSERT INTO pass_events (id, store_id, kind, via, profile_id, target_hash) VALUES ($1, $2, $3, $4, $5, $6)', async ([id, storeId, kind, via, profileId, hash], ctx) => {
    await ctx.db.collection('pass_events').insertOne({ _id: String(id), id: String(id), store_id: storeId, kind: String(kind), via: str(via), profile_id: num(profileId), target_hash: str(hash), at: new Date() });
    return L.affected(1);
  }],

  ['SELECT 1 AS ok FROM pass_events WHERE store_id = $1 AND profile_id = $2 AND kind = $3 AND target_hash = $4 LIMIT 1', async ([storeId, pid, kind, hash], ctx) => {
    const doc = await ctx.db.collection('pass_events').findOne({ store_id: storeId, profile_id: num(pid), kind: String(kind), target_hash: String(hash) }, { projection: { _id: 1 } });
    return L.result(doc ? [{ ok: 1 }] : []);
  }],

  ['SELECT kind, via, profile_id, at FROM pass_events WHERE store_id = $1 AND at >= $2 ORDER BY at DESC LIMIT 20000', async ([storeId, since], ctx) => {
    const docs = await ctx.db.collection('pass_events').find({ store_id: storeId, at: { $gte: L.toDate(since) } }).sort({ at: -1 }).limit(20000).toArray();
    return L.result(L.rows(docs, ['kind', 'via', 'profile_id', 'at']));
  }],

  ['DELETE FROM pass_events WHERE at < $1', async ([before], ctx) => {
    const r = await ctx.db.collection('pass_events').deleteMany({ at: { $lt: L.toDate(before) } });
    return L.affected(r.deletedCount);
  }],

  ['INSERT INTO pass_daily (store_id, day, kind, n) VALUES ($1, $2, $3, 1) ON CONFLICT (store_id, day, kind) DO UPDATE SET n = pass_daily.n + 1', async ([storeId, day, kind], ctx) => {
    await ctx.db.collection('pass_daily').updateOne({ _id: [storeId, day, kind].join('|') }, { $inc: { n: 1 }, $setOnInsert: { store_id: storeId, day: String(day), kind: String(kind) } }, { upsert: true });
    return L.affected(1);
  }],

  ['SELECT day, kind, n FROM pass_daily WHERE store_id = $1 AND day >= $2', async ([storeId, since], ctx) => {
    const docs = await ctx.db.collection('pass_daily').find({ store_id: storeId, day: { $gte: String(since) } }).toArray();
    return L.result(L.rows(docs, ['day', 'kind', 'n']));
  }],

  ['DELETE FROM pass_daily WHERE day < $1', async ([before], ctx) => {
    const r = await ctx.db.collection('pass_daily').deleteMany({ day: { $lt: String(before) } });
    return L.affected(r.deletedCount);
  }],

  ["SELECT DISTINCT profile_id FROM pass_sessions WHERE store_id = $1 AND last_seen_at >= $2 AND last_seen_at >= created_at + INTERVAL '12 hours' LIMIT 20000", async ([storeId, since], ctx) => {
    const ids = await ctx.db.collection('pass_sessions').distinct('profile_id', { store_id: storeId, last_seen_at: { $gte: L.toDate(since) },
      $expr: { $gte: ['$last_seen_at', { $add: ['$created_at', 12 * 3600000] }] } });
    return L.result(ids.filter((id) => id !== null && id !== undefined).slice(0, 20000).map((id) => ({ profile_id: id })));
  }],

  ['UPDATE push_profiles SET first_name = $3, last_name = $4, updated_at = NOW() WHERE id = $1 AND store_id = $2', async ([id, storeId, first, last], ctx) => {
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id), store_id: storeId }, { $set: { first_name: str(first), last_name: str(last), updated_at: new Date() } });
    return L.affected(r.matchedCount);
  }],

  ['UPDATE push_profiles SET email = $3, updated_at = NOW() WHERE id = $1 AND store_id = $2', async ([id, storeId, email], ctx) => {
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id), store_id: storeId }, { $set: { email: str(email), updated_at: new Date() } });
    return L.affected(r.matchedCount);
  }],
];
