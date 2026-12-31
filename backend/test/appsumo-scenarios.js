'use strict';
// AppSumo licensing, shared by the in-memory test (appsumo.test.js) and the MongoDB
// one (mongo-appsumo.test.js). env: { db, key(n) → a license key of this run,
// putStore(id, row), readStore(id), license(key) → row or null, offStores() → takes
// every license of this run off its store }.
const assert = require('node:assert/strict');
const crypto = require('crypto');
const appsumo = require('../appsumo');

const PRIVATE_KEY = 'unit-test-private-key';

module.exports = function appsumoScenarios(test, env) {
  const { db, key, STORE, OTHER } = env;
  let clock = 1700000000000;
  const ev = (event, license, extra) => Object.assign({ license_key: license, event, event_timestamp: ++clock, created_at: ++clock, license_status: 'inactive', tier: 1, extra: { reason: 'test' } }, extra || {});
  const apply = (event, license, extra) => appsumo.applyEvent(db, ev(event, license, extra));
  const fresh = async () => { await env.offStores(); await env.putStore(STORE, {}); await env.putStore(OTHER, {}); };   // blank stores, no license on them
  const rejects = async (fn, status) => { let e = null; try { await fn(); } catch (x) { e = x; } assert.ok(e, 'expected an error'); assert.equal(e.status, status, e.message); assert.equal(e.public, true); return e; };
  const post = (body, opts = {}) => {
    const raw = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const ts = String(opts.timestamp || Date.now());
    const sig = opts.signature || appsumo.sign(opts.signWith || PRIVATE_KEY, ts, raw);
    return appsumo.handleWebhook(db, { raw, timestamp: ts, signature: sig });
  };

  test.before(() => { process.env.APPSUMO_PRIVATE_KEY = PRIVATE_KEY; appsumo._resetCache(); });
  test.after(() => { delete process.env.APPSUMO_PRIVATE_KEY; });

  test('purchase, activate, the same activate again', async () => {
    const k = key(1);
    assert.equal((await apply('purchase', k)).applied, true);
    assert.equal((await env.license(k)).status, 'inactive');
    const act = ev('activate', k, { partner_plan_name: 'Basic Plan', unit_quantity: 1 });
    assert.equal((await appsumo.applyEvent(db, act)).applied, true);
    let row = await env.license(k);
    assert.equal(row.status, 'active');
    assert.equal(row.tier, 1);
    assert.equal(row.plan_name, 'Basic Plan');
    assert.equal(row.test, false);
    const again = await appsumo.applyEvent(db, Object.assign({}, act, { event_timestamp: act.event_timestamp + 300000 }));   // a retry
    assert.equal(again.applied, true);
    row = await env.license(k);
    assert.equal(row.status, 'active');
    assert.equal(Number(row.last_event_at), act.created_at);
  });

  test('an older event never undoes a newer one; a tie goes to deactivate', async () => {
    const k = key(2);
    const t = (clock += 1000);
    await appsumo.applyEvent(db, ev('deactivate', k, { created_at: t + 50 }));
    const late = await appsumo.applyEvent(db, ev('activate', k, { created_at: t }));
    assert.equal(late.applied, false);
    assert.equal((await env.license(k)).status, 'deactivated');
    const k2 = key(3), t2 = (clock += 1000);
    await appsumo.applyEvent(db, ev('deactivate', k2, { created_at: t2 }));
    assert.equal((await appsumo.applyEvent(db, ev('activate', k2, { created_at: t2 }))).applied, false);
    assert.equal((await env.license(k2)).status, 'deactivated');
    const k3 = key(4), t3 = (clock += 1000);
    await appsumo.applyEvent(db, ev('activate', k3, { created_at: t3 }));
    assert.equal((await appsumo.applyEvent(db, ev('deactivate', k3, { created_at: t3 }))).applied, true);
    assert.equal((await env.license(k3)).status, 'deactivated');
  });

  test('renewed / past_due / unknown events change nothing', async () => {
    const k = key(5);
    await apply('activate', k);
    for (const e of ['renewed', 'past_due', 'something_new']) assert.equal((await apply(e, k, { tier: 9 })).applied, false);
    const row = await env.license(k);
    assert.equal(row.status, 'active');
    assert.equal(row.tier, 1);
    assert.equal(row.last_event, 'activate');
  });

  test('redeem: the key puts the tier plan on the store, once', async () => {
    await fresh();
    const k = key(6);
    await rejects(() => appsumo.redeem(db, STORE, 'not-a-key'), 400);
    await rejects(() => appsumo.redeem(db, STORE, k), 404);
    await apply('purchase', k);
    await rejects(() => appsumo.redeem(db, STORE, k), 409);            // bought, not activated
    await apply('activate', k);
    const r = await appsumo.redeem(db, STORE, '  ' + k.toUpperCase() + ' ');
    assert.equal(r.plan, 'growth');
    assert.equal(r.licenses.length, 1);
    assert.ok(!JSON.stringify(r).includes(k), 'the full key is not sent back');
    let s = await env.readStore(STORE);
    assert.equal(s.plan_key, 'growth');
    assert.equal(s.plan_manual, true);
    assert.equal((await appsumo.redeem(db, STORE, k)).plan, 'growth');   // again on the same store: fine
    await rejects(() => appsumo.redeem(db, OTHER, k), 409);             // not on a second store
    assert.equal((await env.readStore(OTHER)).plan_key, null);
    assert.equal((await env.license(k)).store_id, STORE);
  });

  test('upgrade and downgrade move the store to the new key; the old key closes', async () => {
    await fresh();
    const a = key(7), b = key(8), c = key(9);
    await apply('activate', a);
    await appsumo.redeem(db, STORE, a);
    await apply('upgrade', b, { prev_license_key: a, tier: 2, partner_plan_name: 'Pro Plan' });
    let oldRow = await env.license(a), newRow = await env.license(b);
    assert.equal(oldRow.status, 'deactivated');
    assert.equal(oldRow.next_license_key, b);
    assert.equal(oldRow.store_id, null);
    assert.equal(newRow.status, 'active');
    assert.equal(newRow.tier, 2);
    assert.equal(newRow.store_id, STORE);
    assert.equal((await env.readStore(STORE)).plan_key, 'pro');
    await apply('deactivate', a, { license_status: 'deactivated' });   // AppSumo closes the old key afterwards
    assert.equal((await env.readStore(STORE)).plan_key, 'pro');
    await rejects(() => appsumo.redeem(db, OTHER, a), 410);
    await apply('downgrade', c, { prev_license_key: b, tier: 1 });
    assert.equal((await env.license(b)).status, 'deactivated');
    assert.equal((await env.license(c)).store_id, STORE);
    assert.equal((await env.readStore(STORE)).plan_key, 'growth');
    assert.equal((await env.readStore(STORE)).plan_manual, true);
  });

  test('a subscription change keeps its key (prev_license_key = license_key)', async () => {
    await fresh();
    const k = key(10);
    await apply('activate', k);
    await appsumo.redeem(db, STORE, k);
    await apply('upgrade', k, { prev_license_key: k, tier: 2 });
    const row = await env.license(k);
    assert.equal(row.status, 'active');
    assert.equal(row.tier, 2);
    assert.equal(row.store_id, STORE);
    assert.equal(row.next_license_key, null);
    assert.equal((await env.readStore(STORE)).plan_key, 'pro');
  });

  test('deactivate (refund) takes the plan back; a Shopify subscription is left alone', async () => {
    await fresh();
    const k = key(11), k2 = key(12);
    await apply('activate', k);
    await appsumo.redeem(db, STORE, k);
    await apply('deactivate', k, { license_status: 'active', extra: { reason: 'Refunded by customer' } });
    let s = await env.readStore(STORE);
    assert.equal(s.plan_key, 'free');
    assert.equal(s.plan_manual, false);
    assert.equal((await env.license(k)).status, 'deactivated');
    await rejects(() => appsumo.redeem(db, STORE, k), 410);
    await env.putStore(OTHER, { billing_subscription_id: 'gid://shopify/AppSubscription/7', plan_key: 'starter' });
    await apply('activate', k2);
    await appsumo.redeem(db, OTHER, k2);
    assert.equal((await env.readStore(OTHER)).plan_key, 'growth');
    await apply('deactivate', k2);
    assert.equal((await env.readStore(OTHER)).plan_key, 'growth', 'left for the Shopify sync to settle');
  });

  test('two licenses on one store: the higher tier wins, and the other one stays when one goes', async () => {
    await fresh();
    const a = key(13), b = key(14);
    await apply('activate', a);
    await apply('activate', b, { tier: 2 });
    await appsumo.redeem(db, STORE, a);
    await appsumo.redeem(db, STORE, b);
    assert.equal((await env.readStore(STORE)).plan_key, 'pro');
    await apply('deactivate', b);
    assert.equal((await env.readStore(STORE)).plan_key, 'growth');
  });

  test('the team can take a license off a store and put it on another', async () => {
    await fresh();
    const k = key(15);
    await apply('activate', k);
    await appsumo.redeem(db, STORE, k);
    await rejects(() => appsumo.linkByTeam(db, k, OTHER), 409);
    await appsumo.unlink(db, k);
    assert.equal((await env.readStore(STORE)).plan_key, 'free');
    assert.equal((await env.license(k)).store_id, null);
    await rejects(() => appsumo.linkByTeam(db, k, 'no-such-store-anywhere'), 404);
    const view = await appsumo.linkByTeam(db, k, OTHER + '.myshopify.com');
    assert.equal((await env.readStore(OTHER)).plan_key, 'growth');
    assert.ok(view.licenses.some((l) => l.license_key === k && l.store_id === OTHER));
    assert.ok(!JSON.stringify(view).includes(PRIVATE_KEY));
  });

  test('webhook: signature, timestamp, answers', async () => {
    const k = key(16);
    const ok = await post(ev('purchase', k));
    assert.deepEqual([ok.status, ok.body], [200, { success: true, event: 'purchase' }]);
    assert.equal((await post(ev('activate', k), { signature: 'a'.repeat(64) })).status, 401);
    assert.equal((await post(ev('activate', k), { signWith: 'another-key' })).status, 401);
    assert.equal((await post(ev('activate', k), { timestamp: Date.now() - 10 * 60 * 1000 })).status, 401, 'signed right, but 10 minutes old');
    assert.equal((await post(ev('activate', k), { timestamp: Date.now() + 10 * 60 * 1000 })).status, 401);
    assert.equal((await post(ev('activate', k), { signature: 'zz' })).status, 401);
    assert.equal((await env.license(k)).status, 'inactive', 'refused requests change nothing');
    assert.equal((await post('{not json')).status, 400);
    assert.equal((await post({ event: 'activate' })).status, 400);
    const info = await post(ev('renewed', k));
    assert.deepEqual([info.status, info.body], [200, { success: true, event: 'renewed' }]);
    const stale = await post(ev('purchase', k, { created_at: 5 }));
    assert.deepEqual([stale.status, stale.body.success], [200, true]);
    const body = JSON.stringify(ev('activate', k)), ts = String(Date.now());
    const sig = crypto.createHmac('sha256', PRIVATE_KEY).update(ts + body).digest('hex');
    assert.equal((await appsumo.handleWebhook(db, { raw: Buffer.from(body), timestamp: ts, signature: sig })).status, 200);
    assert.equal((await appsumo.handleWebhook(db, { raw: Buffer.from(body + ' '), timestamp: ts, signature: sig })).status, 401, 'one byte more in the body');
    assert.equal((await appsumo.handleWebhook(db, { raw: null, timestamp: ts, signature: sig })).status, 401);
    assert.equal((await env.license(k)).status, 'active');
  });

  test('webhook without a private key refuses everything', async () => {
    delete process.env.APPSUMO_PRIVATE_KEY; appsumo._resetCache();
    try {
      const raw = Buffer.from(JSON.stringify(ev('activate', key(17)))), ts = String(Date.now());
      const r = await appsumo.handleWebhook(db, { raw, timestamp: ts, signature: appsumo.sign('', ts, raw) });
      assert.equal(r.status, 401);
      assert.equal(await env.license(key(17)), null);
    } finally { process.env.APPSUMO_PRIVATE_KEY = PRIVATE_KEY; appsumo._resetCache(); }
  });

  test('test licenses are saved and marked, shown by testState, never put on a store', async () => {
    await fresh();
    const k = key(18), k2 = key(19);
    assert.equal((await post(ev('activate', k, { test: true, license_status: 'active' }))).status, 200);
    let st = await appsumo.testState(db, k);
    assert.deepEqual([st.status, st.tier, st.test, st.last_event], ['active', 1, true, 'activate']);
    await rejects(() => appsumo.redeem(db, STORE, k), 404);
    await rejects(() => appsumo.linkByTeam(db, k, STORE), 409);
    assert.equal((await post(ev('upgrade', k2, { test: true, prev_license_key: k, tier: 2 }))).status, 200);
    assert.equal((await appsumo.testState(db, k)).status, 'deactivated');
    st = await appsumo.testState(db, k2);
    assert.deepEqual([st.status, st.tier, st.prev_license_key], ['active', 2, k]);
    assert.equal((await post(ev('deactivate', k2, { test: true }))).status, 200);
    assert.equal((await appsumo.testState(db, k2)).status, 'deactivated');
    // a second run of the same checks, with the same (older) timestamps: applied again in arrival order
    assert.equal((await post(ev('activate', k2, { test: true, created_at: 1318781876400 }))).status, 200);
    assert.equal((await appsumo.testState(db, k2)).status, 'active');
    // a real license keeps the strict order even when an event claims to be a test
    await apply('deactivate', key(20));
    assert.equal((await appsumo.applyEvent(db, ev('activate', key(20), { test: true, created_at: 5 }))).applied, false);
    assert.equal((await env.license(key(20))).status, 'deactivated');
    await apply('activate', key(20));
    assert.equal(await appsumo.testState(db, key(20)), null, 'real licenses are not shown');
    assert.equal(await appsumo.testState(db, 'nope'), null);
    assert.equal((await env.readStore(STORE)).plan_key, null);
  });

  test('the redirect: code → license key, and what the buyer sees', async () => {
    const k = key(21);
    await apply('activate', k);
    const calls = [];
    const fetchOk = async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).startsWith('https://appsumo.com/openid/token/')) return { status: 200, text: async () => JSON.stringify({ access_token: 'tok_123', token_type: 'bearer', expires_in: 3600, refresh_token: 'r', id_token: 'x', error: '' }) };
      return { status: 200, text: async () => JSON.stringify({ license_key: k, status: 'active', scopes: ['read_license'] }) };
    };
    assert.equal((await appsumo.exchange(db, 'abc123def456', { fetch: fetchOk })).state, 'not_configured');
    process.env.APPSUMO_CLIENT_ID = 'cid'; process.env.APPSUMO_CLIENT_SECRET = 'csecret';
    try {
      const r = await appsumo.exchange(db, 'abc123def456', { fetch: fetchOk });
      assert.deepEqual([r.state, r.license_key, r.status], ['ok', k, 'active']);
      const sent = JSON.parse(calls[0].init.body);
      assert.deepEqual([sent.client_id, sent.client_secret, sent.code, sent.grant_type], ['cid', 'csecret', 'abc123def456', 'authorization_code']);
      assert.equal(sent.redirect_uri, appsumo.redirectUrl({}));
      assert.match(sent.redirect_uri, /^https:\/\/.+\/appsumo\/redirect$/);
      assert.equal(calls[1].url, 'https://appsumo.com/openid/license_key/?access_token=tok_123');
      assert.ok((await env.license(k)).oauth_at);
      const unknown = key(22);
      const r2 = await appsumo.exchange(db, 'abc123def456', { fetch: async (url) => ({ status: 200, text: async () => JSON.stringify(String(url).includes('/token/') ? { access_token: 't' } : { license_key: unknown, status: 'inactive' }) }) });
      assert.deepEqual([r2.state, r2.license_key, r2.status], ['ok', unknown, 'inactive']);
      assert.equal(await env.license(unknown), null, 'the redirect never adds a license: only signed events do');
      const html = appsumo.page(r);
      assert.ok(html.includes(k) && html.includes('Plan &amp; billing'));
      assert.equal((await appsumo.exchange(db, 'abc123def456', { fetch: async () => ({ status: 400, text: async () => '{"error":"invalid_grant"}' }) })).state, 'bad_code');
      assert.equal((await appsumo.exchange(db, 'abc123def456', { fetch: async () => { throw new Error('down'); } })).state, 'unreachable');
      let called = 0;
      assert.equal((await appsumo.exchange(db, '<script>alert(1)</script>', { fetch: async () => { called++; } })).state, 'bad_code');
      assert.equal(called, 0);
    } finally { delete process.env.APPSUMO_CLIENT_ID; delete process.env.APPSUMO_CLIENT_SECRET; }
    for (const res of [null, { state: 'bad_code' }, { state: 'unreachable' }, { state: 'not_configured' }]) {
      const html = appsumo.page(res);
      assert.ok(html.startsWith('<!DOCTYPE html>') && html.includes('AppSumo') && !html.includes('undefined'));
    }
    assert.ok(!appsumo.page({ state: 'ok', license_key: '"><img src=x onerror=1>', status: 'active' }).includes('<img src=x'));
  });

  test('tiers: saved table, nearest lower tier, keys never sent back', async () => {
    assert.equal(appsumo.planForTier({}, 1).key, 'growth');
    assert.equal(appsumo.planForTier({}, 2).key, 'pro');
    assert.equal(appsumo.planForTier({}, 7).key, 'pro');
    assert.equal(appsumo.planForTier({}, null).key, 'growth');
    const cfg = { tiers: { 1: 'starter', 3: 'pro' } };
    assert.deepEqual([1, 2, 3, 4, 0].map((t) => appsumo.planForTier(cfg, t).key), ['starter', 'starter', 'pro', 'pro', 'starter']);
    assert.equal(appsumo.planForTier({ tiers: { 1: 'free', 2: 'nope' } }, 1).key, 'growth', 'a table with no paid plan falls back to the default');
    if (!env.config) return;
    const saved = await env.config.save();
    try {
      await rejects(() => appsumo.saveConfig(db, { tiers: { 1: 'free' } }), 400);
      await rejects(() => appsumo.saveConfig(db, { private_key: 'has a space' }), 400);
      const view = await appsumo.saveConfig(db, { client_id: 'my-client-id', client_secret: 'my-client-secret', tiers: { 1: 'starter', 2: 'growth' } });
      assert.deepEqual(view.tiers, { 1: 'starter', 2: 'growth' });
      assert.deepEqual(view.keys, { private_key: 'env', client_id: 'saved', client_secret: 'saved' });
      assert.ok(!JSON.stringify(view).includes('my-client-secret') && !JSON.stringify(view).includes(PRIVATE_KEY));
      const stored = JSON.stringify(await env.config.raw());
      assert.ok(!stored.includes('my-client-secret') && !stored.includes('my-client-id'), 'sealed in the database');
      assert.equal(appsumo.secretOf(await appsumo.loadConfig(db, true), 'client_secret'), 'my-client-secret');
      assert.equal((await appsumo.saveConfig(db, { client_secret: '' })).keys.client_secret, 'saved', 'an empty field keeps the key');
    } finally { await env.config.restore(saved); appsumo._resetCache(); }
  });
};
module.exports.PRIVATE_KEY = PRIVATE_KEY;
