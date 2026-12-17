'use strict';
// Plan vs Shopify Billing sync, shared by the in-memory test (billing-sync.test.js)
// and the MongoDB one (mongo-billing.test.js). env: { db, put(row), read() } where
// put() resets the one test store and read() returns its row.
const assert = require('node:assert/strict');
const entitlements = require('../entitlements');

const VISIT = { status: 'NONE', reason: 'visit', force: false };
const WEBHOOK_NONE = { status: 'NONE', reason: 'webhook', force: false };
const PICKED_FREE = { status: 'NONE', reason: 'picked_free', force: true };
const UNINSTALLED = { status: 'NONE', reason: 'uninstalled', force: true };
const raw = (status, id) => ({ status, subscription_id: id || 'gid://shopify/AppSubscription/999', reason: 'webhook' });
const active = (plan, id) => ({ status: 'ACTIVE', plan, interval: 'monthly', subscription_id: id || 'gid://shopify/AppSubscription/1', test: false, reason: 'approved' });

module.exports = function billingScenarios(test, env) {
  const { db, STORE } = env;
  const sync = (b) => entitlements.syncBilling(db, STORE, b);

  test('a plan set by the team survives every billing sync', async () => {
    await env.put({});
    await entitlements.setPlan(db, STORE, 'growth', { manual: true });
    for (const b of [VISIT, WEBHOOK_NONE, UNINSTALLED, raw('CANCELLED'), raw('EXPIRED'), raw('DECLINED'), raw('FROZEN')]) {
      const r = await sync(b);
      const row = await env.read();
      assert.equal(row.plan_key, 'growth', `${b.status}/${b.reason} must keep Growth`);
      assert.equal(row.monthly_limit, 50000);
      assert.equal(row.plan_manual, true);
      assert.equal(r.changed, false);
      assert.ok(!r.refused, `${b.reason} is not the merchant asking for Free`);
    }
  });

  test('the merchant picking Free on a team-set plan is refused, not applied', async () => {
    await env.put({});
    await entitlements.setPlan(db, STORE, 'pro', { manual: true });
    const r = await sync(PICKED_FREE);
    assert.equal(r.refused, true);
    assert.equal(r.changed, false);
    assert.equal((await env.read()).plan_key, 'pro');
  });

  test('a lower plan bought in Shopify does not lower a team-set plan', async () => {
    await env.put({});
    await entitlements.setPlan(db, STORE, 'growth', { manual: true });
    let r = await sync(active('starter', 'gid://shopify/AppSubscription/7'));
    let row = await env.read();
    assert.equal(r.kept, 'manual');
    assert.equal(row.plan_key, 'growth');
    assert.equal(row.billing_subscription_id, 'gid://shopify/AppSubscription/7');
    assert.equal(row.billing_status, 'ACTIVE');
    // That subscription ends: the charge record goes, the plan stays.
    r = await sync(VISIT);
    row = await env.read();
    assert.equal(row.plan_key, 'growth');
    assert.equal(row.plan_manual, true);
    assert.equal(row.billing_subscription_id, null);
  });

  test('a higher plan approved in Shopify replaces a team-set plan and is Shopify-billed from then on', async () => {
    await env.put({});
    await entitlements.setPlan(db, STORE, 'growth', { manual: true });
    const r = await sync(active('pro', 'gid://shopify/AppSubscription/8'));
    let row = await env.read();
    assert.equal(r.changed, true);
    assert.equal(row.plan_key, 'pro');
    assert.equal(row.plan_manual, false);
    await sync(VISIT); // cancelled later
    row = await env.read();
    assert.equal(row.plan_key, 'free');
    assert.equal(row.monthly_limit, 1000);
  });

  test('a paid plan given by hand before the mark existed survives uninstall and stray webhooks', async () => {
    for (const key of ['growth', 'scale']) {
      for (const b of [VISIT, WEBHOOK_NONE, UNINSTALLED, raw('CANCELLED'), raw('EXPIRED'), raw('DECLINED')]) {
        await env.put({ plan_key: key, monthly_limit: 50000 }); // no plan_manual, no Shopify subscription
        const r = await sync(b);
        assert.equal((await env.read()).plan_key, key, `${key}: ${b.status}/${b.reason}`);
        assert.equal(r.changed, false);
      }
    }
    // The merchant's own choice of Free still applies there.
    await env.put({ plan_key: 'growth', monthly_limit: 50000 });
    const r = await sync(PICKED_FREE);
    assert.equal(r.changed, true);
    assert.equal((await env.read()).plan_key, 'free');
  });

  test('a Shopify-billed plan still follows Shopify', async () => {
    await env.put({});
    await sync(active('growth', 'gid://shopify/AppSubscription/3'));
    let row = await env.read();
    assert.equal(row.plan_key, 'growth');
    assert.equal(row.plan_manual, false);
    // News about some other subscription is ignored.
    let r = await sync(raw('CANCELLED', 'gid://shopify/AppSubscription/other'));
    assert.equal(r.ignored, true);
    assert.equal((await env.read()).plan_key, 'growth');
    // Its own subscription is cancelled.
    r = await sync(raw('CANCELLED', 'gid://shopify/AppSubscription/3'));
    row = await env.read();
    assert.equal(r.changed, true);
    assert.equal(row.plan_key, 'free');
    assert.equal(row.billing_subscription_id, null);
    assert.equal(row.billing_status, 'CANCELLED');
    // Uninstall and "no subscription on the plan page" do the same.
    for (const b of [UNINSTALLED, VISIT, PICKED_FREE]) {
      await env.put({});
      await sync(active('starter', 'gid://shopify/AppSubscription/4'));
      await sync(b);
      assert.equal((await env.read()).plan_key, 'free', b.reason);
    }
  });

  test('Free set by the team is not a lock: Shopify can upgrade the store', async () => {
    await env.put({});
    await entitlements.setPlan(db, STORE, 'growth', { manual: true });
    await entitlements.setPlan(db, STORE, 'free', { manual: false });
    let row = await env.read();
    assert.equal(row.plan_key, 'free');
    assert.equal(row.plan_manual, false);
    await sync(active('starter', 'gid://shopify/AppSubscription/5'));
    row = await env.read();
    assert.equal(row.plan_key, 'starter');
    assert.equal(row.monthly_limit, 10000);
  });

  test('a store on Free stays on Free; picking Free records the choice', async () => {
    await env.put({});
    for (const b of [VISIT, UNINSTALLED, raw('EXPIRED')]) {
      await sync(b);
      assert.equal((await env.read()).plan_key || null, null);
    }
    await sync(PICKED_FREE);
    assert.equal((await env.read()).plan_key, 'free');
  });
};
