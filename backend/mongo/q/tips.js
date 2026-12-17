'use strict';
// Handlers for the SQL in tips.js (ideas feed: merchant_tips + tip_events).
// Table DDL in ensureTables is a no-op here.
const L = require('../lib');

const TIPS = 'merchant_tips', EVENTS = 'tip_events';
const SEED_COLS = ['seed_key', 'kind', 'title', 'body', 'cta_label', 'cta_view', 'cta_params', 'day_min', 'day_max', 'conditions', 'season_from', 'season_to', 'priority'];
const SAVE_COLS = ['kind', 'title', 'body', 'cta_label', 'cta_view', 'cta_params', 'day_min', 'day_max', 'conditions', 'season_from', 'season_to', 'priority', 'active'];
const CTX_COLS = ['created_at', 'welcome_enabled', 'abandoned_enabled', 'automation_settings', 'logo_url', 'store_email', 'is_onboarded', 'campaigns_sent', 'subscribers', 'storefront_seen_at'];

const idOf = (v) => L.toNum(v);
// Postgres NOW() has microsecond resolution, so an edit's updated_at is always
// after created_at; here the clock is in milliseconds, and the seed upsert
// relies on `updated_at == created_at` meaning "never edited by an admin".
async function editedAt(ctx, id) {
  const cur = await ctx.db.collection(TIPS).findOne({ _id: idOf(id) }, { projection: { created_at: 1 } });
  const now = Date.now();
  const floor = cur && cur.created_at instanceof Date ? cur.created_at.getTime() + 1 : 0;
  return new Date(Math.max(now, floor));
}
const values = (cols, params) => Object.fromEntries(cols.map((c, i) => [c, params[i] === undefined ? null : params[i]]));

module.exports = [
  // seed(): insert or, when the team never edited the row, refresh the seeded copy.
  [`INSERT INTO merchant_tips (seed_key, kind, title, body, cta_label, cta_view, cta_params, day_min, day_max, conditions, season_from, season_to, priority) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (seed_key) DO UPDATE SET kind = EXCLUDED.kind, title = EXCLUDED.title, body = EXCLUDED.body, cta_label = EXCLUDED.cta_label, cta_view = EXCLUDED.cta_view, cta_params = EXCLUDED.cta_params, day_min = EXCLUDED.day_min, day_max = EXCLUDED.day_max, conditions = EXCLUDED.conditions, priority = EXCLUDED.priority WHERE merchant_tips.updated_at = merchant_tips.created_at`,
    async (params, ctx) => {
      const v = values(SEED_COLS, params);
      const coll = ctx.db.collection(TIPS);
      const cur = await coll.findOne({ seed_key: String(v.seed_key) });
      if (!cur) {
        try { await L.insert(ctx, TIPS, v); return L.affected(1); }
        catch (e) { if (e && e.code === 11000) return L.affected(0); throw e; }
      }
      const untouched = cur.updated_at && cur.created_at && new Date(cur.updated_at).getTime() === new Date(cur.created_at).getTime();
      if (!untouched) return L.affected(0);
      const set = L.setOf(TIPS, { kind: v.kind, title: v.title, body: v.body, cta_label: v.cta_label, cta_view: v.cta_view, cta_params: v.cta_params, day_min: v.day_min, day_max: v.day_max, conditions: v.conditions, priority: v.priority });
      const r = await coll.updateOne({ _id: cur._id }, { $set: set });
      return L.affected(r.matchedCount);
    }],

  // storeContext()
  [`SELECT s.created_at, s.welcome_enabled, s.abandoned_enabled, s.automation_settings, s.logo_url, s.store_email, s.is_onboarded, (SELECT COUNT(*)::int FROM campaigns c WHERE c.store_id = s.store_id AND c.status = 'sent') AS campaigns_sent, (SELECT COUNT(*)::int FROM subscriptions u WHERE u.store_id = s.store_id AND (u.status IS NULL OR u.status = 'active')) AS subscribers, (SELECT updated_at FROM push_system_state WHERE key = 'storefront:' || s.store_id) AS storefront_seen_at FROM stores s WHERE s.store_id = $1`,
    async ([storeId], ctx) => {
      const s = await ctx.db.collection('stores').findOne({ store_id: storeId });
      if (!s) return L.result([]);
      const [campaigns_sent, subscribers, state] = await Promise.all([
        ctx.db.collection('campaigns').countDocuments({ store_id: storeId, status: 'sent' }),
        ctx.db.collection('subscriptions').countDocuments(Object.assign({ store_id: storeId }, L.ACTIVE_OR_NULL)),
        ctx.db.collection('push_system_state').findOne({ _id: 'storefront:' + storeId }, { projection: { updated_at: 1 } }),
      ]);
      const row = L.row(Object.assign({}, s, { campaigns_sent, subscribers, storefront_seen_at: state ? state.updated_at : null }), CTX_COLS);
      return L.result([row]);
    }],

  ['SELECT * FROM merchant_tips WHERE active = TRUE ORDER BY priority DESC, id', async (_p, ctx) => {
    const docs = await ctx.db.collection(TIPS).find({ active: true }).sort({ priority: -1, id: 1 }).toArray();
    return L.result(L.rows(docs));
  }],

  [`SELECT DISTINCT ON (tip_id) tip_id, at FROM tip_events WHERE store_id = $1 AND kind = 'shown' AND at > NOW() - INTERVAL '30 days' ORDER BY tip_id, at DESC`, async ([storeId], ctx) => {
    const docs = await ctx.db.collection(EVENTS).aggregate([
      { $match: { store_id: storeId, kind: 'shown', at: { $gt: L.ago(30 * L.DAY) } } },
      { $sort: { tip_id: 1, at: -1 } },
      { $group: { _id: '$tip_id', at: { $first: '$at' } } },
      { $sort: { _id: 1 } },
    ]).toArray();
    return L.result(docs.map((d) => ({ tip_id: d._id, at: d.at })));
  }],

  [`SELECT 1 FROM tip_events WHERE store_id = $1 AND tip_id = $2 AND kind = 'shown' AND at > NOW() - INTERVAL '1 day' LIMIT 1`, async ([storeId, tipId], ctx) => {
    const doc = await ctx.db.collection(EVENTS).findOne({ store_id: storeId, tip_id: idOf(tipId), kind: 'shown', at: { $gt: L.ago(L.DAY) } }, { projection: { _id: 1 } });
    return L.result(doc ? [{ '?column?': 1 }] : []);
  }],

  ['INSERT INTO tip_events (store_id, tip_id, kind, surface) VALUES ($1, $2, $3, $4)', async ([store_id, tip_id, kind, surface], ctx) => {
    await L.insert(ctx, EVENTS, { store_id, tip_id, kind, surface: surface === undefined ? null : surface });
    return L.affected(1);
  }],

  // adminList()
  [`SELECT t.*, (SELECT COUNT(*)::int FROM tip_events e WHERE e.tip_id = t.id AND e.kind = 'shown') AS shown, (SELECT COUNT(*)::int FROM tip_events e WHERE e.tip_id = t.id AND e.kind IN ('clicked','used')) AS clicked, (SELECT COUNT(*)::int FROM tip_events e WHERE e.tip_id = t.id AND e.kind = 'wanted') AS wanted FROM merchant_tips t ORDER BY active DESC, kind, priority DESC, id`,
    async (_p, ctx) => {
      const [tips, stats] = await Promise.all([
        ctx.db.collection(TIPS).find({}).toArray(),
        ctx.db.collection(EVENTS).aggregate([{
          $group: {
            _id: '$tip_id',
            shown: { $sum: { $cond: [{ $eq: ['$kind', 'shown'] }, 1, 0] } },
            clicked: { $sum: { $cond: [{ $in: ['$kind', ['clicked', 'used']] }, 1, 0] } },
            wanted: { $sum: { $cond: [{ $eq: ['$kind', 'wanted'] }, 1, 0] } },
          },
        }]).toArray(),
      ]);
      const byTip = new Map(stats.map((s) => [s._id, s]));
      const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
      tips.sort((a, b) => cmp(!!b.active, !!a.active) || cmp(String(a.kind), String(b.kind)) || (b.priority - a.priority) || (a.id - b.id));
      return L.result(tips.map((t) => {
        const s = byTip.get(t.id) || {};
        return Object.assign(L.row(t), { shown: s.shown || 0, clicked: s.clicked || 0, wanted: s.wanted || 0 });
      }));
    }],

  // adminSave(): update
  [`UPDATE merchant_tips SET kind=$1, title=$2, body=$3, cta_label=$4, cta_view=$5, cta_params=$6, day_min=$7, day_max=$8, conditions=$9, season_from=$10, season_to=$11, priority=$12, active=$13, updated_at=NOW() WHERE id = $14 RETURNING *`,
    async (params, ctx) => {
      const set = L.setOf(TIPS, values(SAVE_COLS, params));
      set.updated_at = await editedAt(ctx, params[13]);
      const doc = await ctx.db.collection(TIPS).findOneAndUpdate({ _id: idOf(params[13]) }, { $set: set }, { returnDocument: 'after' });
      return L.result(doc ? [L.row(doc)] : []);
    }],

  // adminSave(): insert
  [`INSERT INTO merchant_tips (kind, title, body, cta_label, cta_view, cta_params, day_min, day_max, conditions, season_from, season_to, priority, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    async (params, ctx) => {
      // Items made in the master admin have no seed_key. Postgres allows many NULLs under
      // UNIQUE; Mongo's unique index counts an explicit null as a value, so a second
      // hand-made item was refused (E11000). They carry no seed_key field at all instead
      // (the index is sparse); the first line also repairs items saved before this fix.
      const coll = ctx.db.collection(TIPS);
      await coll.updateMany({ seed_key: null }, { $unset: { seed_key: '' } });
      const row = await L.insert(ctx, TIPS, values(SAVE_COLS, params));
      await coll.updateOne({ id: row.id }, { $unset: { seed_key: '' } });
      return L.result([row]);
    }],

  ['UPDATE merchant_tips SET active = $2, updated_at = NOW() WHERE id = $1 RETURNING id, active', async ([id, active], ctx) => {
    const doc = await ctx.db.collection(TIPS).findOneAndUpdate({ _id: idOf(id) }, { $set: { active: !!active, updated_at: await editedAt(ctx, id) } }, { returnDocument: 'after' });
    return L.result(doc ? [{ id: doc.id, active: doc.active }] : []);
  }],
];
