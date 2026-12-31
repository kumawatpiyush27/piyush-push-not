'use strict';
// AppSumo licensing against an in-memory database (no MongoDB needed), plus the
// signature example from AppSumo's docs.
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-only-session-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const appsumo = require('../appsumo');
const scenarios = require('./appsumo-scenarios');

const licenses = new Map(), stores = new Map(), state = new Map();
const BLANK = { status: 'inactive', tier: null, plan_name: null, unit_quantity: null, prev_license_key: null, next_license_key: null, parent_license_key: null, store_id: null, linked_at: null, last_event: null, last_event_at: null, last_rank: null, reason: null, test: false, oauth_at: null };
const out = (list) => ({ rows: list.map((r) => Object.assign({}, r)), rowCount: list.length });
const db = {
  async query(sql, p = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(CREATE|ALTER)\b/.test(q)) return out([]);
    if (q === 'SELECT value, updated_at FROM push_system_state WHERE key = $1') return out(state.has(p[0]) ? [{ value: JSON.parse(state.get(p[0])), updated_at: new Date() }] : []);
    if (q.startsWith('INSERT INTO push_system_state (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT')) { state.set(p[0], p[1]); return out([]); }
    if (q === 'SELECT * FROM appsumo_licenses ORDER BY updated_at DESC LIMIT 200') return out([...licenses.values()].sort((a, b) => b.updated_at - a.updated_at).slice(0, 200));
    if (q === 'SELECT * FROM appsumo_licenses WHERE license_key = $1') return out(licenses.has(p[0]) ? [licenses.get(p[0])] : []);
    if (q === 'SELECT * FROM appsumo_licenses WHERE store_id = $1 ORDER BY linked_at DESC') return out([...licenses.values()].filter((r) => r.store_id === p[0]).sort((a, b) => b.linked_at - a.linked_at));
    if (q === 'INSERT INTO appsumo_licenses (license_key, test) VALUES ($1, $2) ON CONFLICT (license_key) DO NOTHING') {
      if (!licenses.has(p[0])) licenses.set(p[0], Object.assign({ license_key: p[0] }, BLANK, { test: p[1] === true, created_at: new Date(), updated_at: new Date() }));
      return out([]);
    }
    if (q === 'UPDATE appsumo_licenses SET last_event_at = NULL, last_rank = NULL WHERE license_key = $1 AND test = TRUE') { const r = licenses.get(p[0]); if (r && r.test === true) Object.assign(r, { last_event_at: null, last_rank: null }); return out([]); }
    if (q.startsWith('UPDATE appsumo_licenses SET status = COALESCE($2, status), tier = COALESCE($3, tier)')) {
      const r = licenses.get(p[0]);
      if (!r || !(r.last_event_at === null || r.last_event_at < p[8] || (r.last_event_at === p[8] && r.last_rank <= p[9]))) return out([]);
      const keep = (v, old) => (v === null || v === undefined ? old : v);
      Object.assign(r, { status: keep(p[1], r.status), tier: keep(p[2], r.tier), plan_name: keep(p[3], r.plan_name), unit_quantity: keep(p[4], r.unit_quantity), prev_license_key: keep(p[5], r.prev_license_key), parent_license_key: keep(p[6], r.parent_license_key), last_event: p[7], last_event_at: p[8], last_rank: p[9], reason: p[10], updated_at: new Date() });
      return out([r]);
    }
    if (q === `UPDATE appsumo_licenses SET next_license_key = $2, store_id = NULL, status = 'deactivated', updated_at = NOW() WHERE license_key = $1`) {
      const r = licenses.get(p[0]); if (r) Object.assign(r, { next_license_key: p[1], store_id: null, status: 'deactivated' }); return out([]);
    }
    if (q.startsWith('UPDATE appsumo_licenses SET store_id = $2, linked_at = NOW(), updated_at = NOW() WHERE license_key = $1 AND store_id IS NULL')) {
      const r = licenses.get(p[0]);
      if (!r || r.store_id !== null || r.status === 'deactivated' || r.test !== false) return out([]);
      Object.assign(r, { store_id: p[1], linked_at: new Date() }); return out([r]);
    }
    if (q === 'UPDATE appsumo_licenses SET store_id = NULL, linked_at = NULL, updated_at = NOW() WHERE license_key = $1') { const r = licenses.get(p[0]); if (r) Object.assign(r, { store_id: null, linked_at: null }); return out([]); }
    if (q === 'UPDATE appsumo_licenses SET oauth_at = NOW(), updated_at = NOW() WHERE license_key = $1') { const r = licenses.get(p[0]); if (r) r.oauth_at = new Date(); return out([]); }
    if (q === 'SELECT 1 FROM stores WHERE store_id = $1') return out(stores.has(p[0]) ? [{ '?column?': 1 }] : []);
    if (q === 'SELECT plan_key, billing_subscription_id, plan_manual FROM stores WHERE store_id = $1') { const s = stores.get(p[0]); return out(s ? [{ plan_key: s.plan_key, billing_subscription_id: s.billing_subscription_id, plan_manual: s.plan_manual }] : []); }
    if (q === 'UPDATE stores SET plan_key = $2, monthly_limit = $3, plan_manual = $4 WHERE store_id = $1') { const s = stores.get(p[0]); if (s) Object.assign(s, { plan_key: p[1], monthly_limit: p[2], plan_manual: p[3] }); return out([]); }
    throw new Error('unexpected query: ' + q.slice(0, 160));
  },
};

scenarios(test, {
  db, STORE: 'unit-sumo-a', OTHER: 'unit-sumo-b',
  key: (n) => 'aaaaaaaa-0000-4000-8000-' + String(n).padStart(12, '0'),
  putStore: async (id, row) => { stores.set(id, Object.assign({ store_id: id, plan_key: null, monthly_limit: 1000, plan_manual: null, billing_subscription_id: null }, row)); },
  readStore: async (id) => Object.assign({}, stores.get(id)),
  offStores: async () => { for (const r of licenses.values()) Object.assign(r, { store_id: null, linked_at: null }); },
  license: async (k) => (licenses.has(k) ? Object.assign({}, licenses.get(k)) : null),
  config: { save: async () => state.get('appsumo:config'), restore: async (v) => { if (v === undefined) state.delete('appsumo:config'); else state.set('appsumo:config', v); }, raw: async () => state.get('appsumo:config') },
});

// "Check your code with a known example" in AppSumo's webhook security page.
test('the signature example from the AppSumo docs', () => {
  const key = 'c73455d8-0f64-4354-bd64-1f454a227104', ts = '1625165884119';
  const body = Buffer.from('{"license_key":"3794577c-3dbc-11ec-9bbc-0242ac130002","event":"purchase","event_timestamp":1625165884119,"created_at":1625165884100,"license_status":"inactive","tier":1,"extra":{"reason":"Purchased by customer"}}');
  const want = '461692dfb71bd544a78f38c5896886a7c3326611d55d15dc5f5231c6a377e5c3';
  assert.equal(appsumo.sign(key, ts, body), want);
  assert.equal(appsumo.validSignature(key, ts, want, body, Number(ts) + 1000), true);
  assert.equal(appsumo.validSignature(key, ts, want.toUpperCase(), body, Number(ts) + 1000), true);
  assert.equal(appsumo.validSignature(key, ts, want, body, Date.now()), false, 'years old now');
  assert.equal(appsumo.validSignature(key, ts, want, body, Number(ts) + 300001), false);
  assert.equal(appsumo.validSignature(key, ts, want, body, Number(ts) - 300001), false);
  assert.equal(appsumo.validSignature(key, ts, want, body, Number(ts) + 300000), true);
  assert.equal(appsumo.validSignature('', ts, want, body, Number(ts)), false);
  assert.equal(appsumo.validSignature(key, 'abc', want, body, Number(ts)), false);
  assert.equal(appsumo.validSignature(key, ts, '', body, Number(ts)), false);
});
