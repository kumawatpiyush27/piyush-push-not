'use strict';
// Handler for usage.js: monthly impressions (calendar month in Asia/Kolkata).
const L = require('../lib');

module.exports = [
  [`WITH period AS (
           SELECT date_trunc('month', NOW() AT TIME ZONE $2) AT TIME ZONE $2 AS start,
                  (date_trunc('month', NOW() AT TIME ZONE $2) + INTERVAL '1 month') AT TIME ZONE $2 AS next
         )
         SELECT
           (SELECT monthly_limit FROM stores WHERE store_id = $1) AS monthly_limit,
           (SELECT COALESCE(SUM(sent_count), 0) FROM campaigns
              WHERE store_id = $1 AND status = 'sent' AND (created_at AT TIME ZONE 'UTC') >= (SELECT start FROM period))::bigint AS campaigns,
           (SELECT COUNT(*) FROM push_automation_log
              WHERE store_id = $1 AND status = 'sent' AND automation <> 'test' AND sent_at >= (SELECT start FROM period))::bigint AS automations,
           (SELECT start FROM period) AS period_start,
           (SELECT next FROM period) AS period_end`,
    async ([storeId, tz], ctx) => {
      const { start, next } = L.monthBounds(tz, ctx.now);
      const store = await ctx.db.collection('stores').findOne({ store_id: storeId }, { projection: { monthly_limit: 1 } });
      const camp = await ctx.db.collection('campaigns').aggregate([
        { $match: { store_id: storeId, status: 'sent', created_at: { $gte: start } } },
        { $group: { _id: null, n: { $sum: { $ifNull: ['$sent_count', 0] } } } },
      ]).toArray();
      const auto = await ctx.db.collection('push_automation_log').countDocuments({ store_id: storeId, status: 'sent', automation: { $ne: 'test' }, sent_at: { $gte: start } });
      return L.result([{
        monthly_limit: store ? L.fromDb(store.monthly_limit) : null,
        campaigns: camp[0] ? Number(camp[0].n) : 0,
        automations: auto,
        period_start: start,
        period_end: next,
      }]);
    }],
];
