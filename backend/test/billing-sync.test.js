'use strict';
// entitlements.syncBilling / setPlan against an in-memory store row (no database).
const test = require('node:test');
const billingScenarios = require('./billing-scenarios');

const STORE = 'unit-billing';
const BLANK = { store_id: STORE, plan_key: null, monthly_limit: 1000, plan_manual: null, billing_subscription_id: null, billing_status: null, billing_interval: null, billing_period_end: null, billing_test: null };
let row = Object.assign({}, BLANK);
const db = {
  async query(sql, p = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^ALTER TABLE stores/.test(q)) return { rows: [], rowCount: 0 };
    if (q === 'SELECT plan_key, billing_subscription_id, plan_manual FROM stores WHERE store_id = $1') return { rows: [{ plan_key: row.plan_key, billing_subscription_id: row.billing_subscription_id, plan_manual: row.plan_manual }], rowCount: 1 };
    if (q === 'UPDATE stores SET plan_key = $2, monthly_limit = $3, plan_manual = $4 WHERE store_id = $1') { Object.assign(row, { plan_key: p[1], monthly_limit: p[2], plan_manual: p[3] }); return { rows: [], rowCount: 1 }; }
    if (/^UPDATE stores SET billing_subscription_id = \$2, billing_status = 'ACTIVE'/.test(q)) { Object.assign(row, { billing_subscription_id: p[1], billing_status: 'ACTIVE', billing_interval: p[2] || row.billing_interval || 'monthly' }); return { rows: [], rowCount: 1 }; }
    if (/^UPDATE stores SET billing_subscription_id = NULL, billing_status = \$2/.test(q)) { Object.assign(row, { billing_subscription_id: null, billing_status: p[1], billing_interval: null, billing_period_end: null }); return { rows: [], rowCount: 1 }; }
    throw new Error('unexpected query: ' + q.slice(0, 140));
  },
};

billingScenarios(test, {
  db, STORE,
  put: async (r) => { row = Object.assign({}, BLANK, r); },
  read: async () => Object.assign({}, row),
});
