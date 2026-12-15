'use strict';
// Handlers for the merge log and undo (profiles.js merge / unmerge / merges / keptApart),
// plus moving visitor history between profiles on merge.
const L = require('../lib');

const num = (v) => (v === null || v === undefined ? null : L.toNum(v));
const str = (v) => (v === null || v === undefined ? null : String(v));
const nums = (list) => (Array.isArray(list) ? list.map(num) : []);
const strs = (list) => (Array.isArray(list) ? list.map(String) : []);
const ids = (table) => async ([pid], ctx) => {
  const docs = await ctx.db.collection(table).find({ profile_id: num(pid) }, { projection: { _id: 1 } }).toArray();
  return L.result(docs.map((d) => ({ id: L.toNum(d._id) })));
};
const moveBack = (table) => async ([from, to, list], ctx) => {
  const r = await ctx.db.collection(table).updateMany({ profile_id: num(from), _id: { $in: nums(list) } }, { $set: { profile_id: num(to) } });
  return L.affected(r.matchedCount);
};
const moveByVid = (table) => async ([storeId, from, to, vids], ctx) => {
  const r = await ctx.db.collection(table).updateMany({ store_id: storeId, profile_id: num(from), vid: { $in: strs(vids) } }, { $set: { profile_id: num(to) } });
  return L.affected(r.matchedCount);
};
const moveAll = (table) => async ([storeId, from, to], ctx) => {
  const r = await ctx.db.collection(table).updateMany({ store_id: storeId, profile_id: num(from) }, { $set: { profile_id: num(to) } });
  return L.affected(r.matchedCount);
};

module.exports = [
  // ------------------------------------------------------------ merge
  ['SELECT id FROM subscriptions WHERE profile_id = $1', ids('subscriptions')],
  ['SELECT id FROM push_orders WHERE profile_id = $1', ids('push_orders')],
  ['SELECT id FROM push_profile_events WHERE profile_id = $1', ids('push_profile_events')],
  ['SELECT id FROM push_profiles WHERE merged_into = $1', async ([pid], ctx) => {
    const docs = await ctx.db.collection('push_profiles').find({ merged_into: num(pid) }, { projection: { _id: 1 } }).toArray();
    return L.result(docs.map((d) => ({ id: L.toNum(d._id) })));
  }],
  ['SELECT vid FROM push_visitors WHERE store_id = $1 AND profile_id = $2', async ([storeId, pid], ctx) => {
    const docs = await ctx.db.collection('push_visitors').find({ store_id: storeId, profile_id: num(pid) }, { projection: { vid: 1 } }).toArray();
    return L.result(docs.map((d) => ({ vid: d.vid })));
  }],
  ['UPDATE push_visitors SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2', moveAll('push_visitors')],
  ['UPDATE push_events SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2', moveAll('push_events')],
  ['INSERT INTO push_merge_log (store_id, winner, loser, winner_before, loser_before, winner_after, moved) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
    async ([storeId, winner, loser, wb, lb, wa, moved], ctx) => {
      const r = await L.insert(ctx, 'push_merge_log', { store_id: storeId, winner: num(winner), loser: num(loser),
        winner_before: L.toJson(wb) || {}, loser_before: L.toJson(lb) || {}, winner_after: L.toJson(wa) || {}, moved: L.toJson(moved) || {} });
      return L.result([{ id: r.id }]);
    }],

  // ------------------------------------------------------------ undo
  ['SELECT * FROM push_merge_log WHERE id = $1 AND store_id = $2', async ([id, storeId], ctx) => {
    const doc = await ctx.db.collection('push_merge_log').findOne({ _id: num(id), store_id: storeId });
    return L.result(doc ? [L.row(doc)] : []);
  }],
  [`UPDATE push_profiles SET customer_id = $2, email = $3, phone = $4, first_name = $5, last_name = $6,
            push_consent = $7, sms_consent = $8, whatsapp_consent = $9, email_consent = $10, consent_source = $11::jsonb, unsubscribed = $12::jsonb,
            orders_count = $13, total_spent = $14, last_order_at = $15::timestamptz, tags = $16::text[], updated_at = NOW() WHERE id = $1`,
    async ([id, customerId, email, phone, firstName, lastName, push, sms, whatsapp, emailC, cs, un, ordersCount, totalSpent, lastOrderAt, tags], ctx) => {
      const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id) }, { $set: {
        customer_id: str(customerId), email: str(email), phone: str(phone), first_name: str(firstName), last_name: str(lastName),
        push_consent: !!push, sms_consent: !!sms, whatsapp_consent: !!whatsapp, email_consent: !!emailC,
        consent_source: L.toJson(cs) || {}, unsubscribed: L.toJson(un) || {},
        orders_count: num(ordersCount) || 0, total_spent: num(totalSpent) || 0, last_order_at: lastOrderAt ? L.toDate(lastOrderAt) : null,
        tags: strs(tags), updated_at: new Date(),
      } });
      return L.affected(r.matchedCount);
    }],
  ['UPDATE push_profiles SET customer_id = $2, email = $3, phone = $4, merged_into = NULL, updated_at = NOW() WHERE id = $1', async ([id, customerId, email, phone], ctx) => {
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id) },
      { $set: { customer_id: str(customerId), email: str(email), phone: str(phone), merged_into: null, updated_at: new Date() } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE subscriptions SET profile_id = $2 WHERE profile_id = $1 AND id = ANY($3::int[])', moveBack('subscriptions')],
  ['UPDATE push_orders SET profile_id = $2 WHERE profile_id = $1 AND id = ANY($3::bigint[])', moveBack('push_orders')],
  ['UPDATE push_profile_events SET profile_id = $2 WHERE profile_id = $1 AND id = ANY($3::int[])', moveBack('push_profile_events')],
  ['UPDATE push_visitors SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2 AND vid = ANY($4::text[])', moveByVid('push_visitors')],
  ['UPDATE push_events SET profile_id = $3 WHERE store_id = $1 AND profile_id = $2 AND vid = ANY($4::text[])', moveByVid('push_events')],
  ['UPDATE push_merge_log SET undone_at = NOW(), undone_by = $3 WHERE id = $1 AND store_id = $2', async ([id, storeId, by], ctx) => {
    const r = await ctx.db.collection('push_merge_log').updateOne({ _id: num(id), store_id: storeId }, { $set: { undone_at: new Date(), undone_by: str(by) } });
    return L.affected(r.matchedCount);
  }],

  // ------------------------------------------------------------ reads
  ['SELECT id, winner, loser, winner_before, loser_before, at, undone_at FROM push_merge_log WHERE store_id = $1 AND (winner = $2 OR loser = $2) ORDER BY at DESC LIMIT 50', async ([storeId, pid], ctx) => {
    const p = num(pid);
    const docs = await ctx.db.collection('push_merge_log').find({ store_id: storeId, $or: [{ winner: p }, { loser: p }] }).sort({ at: -1 }).limit(50).toArray();
    return L.result(L.rows(docs, ['id', 'winner', 'loser', 'winner_before', 'loser_before', 'at', 'undone_at']));
  }],
  ['SELECT id FROM push_merge_log WHERE store_id = $1 AND undone_at IS NOT NULL AND ((winner = $2 AND loser = $3) OR (winner = $3 AND loser = $2)) LIMIT 1', async ([storeId, a, b], ctx) => {
    const x = num(a), y = num(b);
    const doc = await ctx.db.collection('push_merge_log').findOne({ store_id: storeId, undone_at: { $ne: null }, $or: [{ winner: x, loser: y }, { winner: y, loser: x }] }, { projection: { _id: 1 } });
    return L.result(doc ? [{ id: L.toNum(doc._id) }] : []);
  }],
  ['DELETE FROM push_merge_log WHERE store_id = $1 AND (winner = $2 OR loser = $2)', async ([storeId, pid], ctx) => {
    const p = num(pid);
    const r = await ctx.db.collection('push_merge_log').deleteMany({ store_id: storeId, $or: [{ winner: p }, { loser: p }] });
    return L.affected(r.deletedCount);
  }],
];
