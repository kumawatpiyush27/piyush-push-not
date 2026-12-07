'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rewards = require('../rewards');
const popups = require('../popups');
const { FakeDb } = require('./fake-db');

test('pickPrize follows the weights', () => {
    const prizes = [{ weight: 1 }, { weight: 0 }, { weight: 3 }];
    assert.equal(rewards.pickPrize(prizes, () => 0), 0);
    assert.equal(rewards.pickPrize(prizes, () => 0.24), 0);
    assert.equal(rewards.pickPrize(prizes, () => 0.26), 2, 'zero-weight slice is skipped');
    assert.equal(rewards.pickPrize(prizes, () => 0.999), 2);
    assert.equal(rewards.pickPrize([{ weight: 0 }], () => 0.5), -1);
    // Rough distribution check with a seeded sequence.
    let seed = 7; const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const counts = [0, 0, 0];
    for (let i = 0; i < 4000; i++) counts[rewards.pickPrize(prizes, rand)]++;
    assert.equal(counts[1], 0);
    assert.ok(counts[2] / counts[0] > 2.4 && counts[2] / counts[0] < 3.6, 'about 3:1');
});

test('codes use an unambiguous alphabet and the prefix', () => {
    const c = rewards.makeCode('glow-10!');
    assert.match(c, /^GLOW10-[A-HJ-NP-Z2-9]{8}$/);
    assert.match(rewards.makeCode(''), /^[A-HJ-NP-Z2-9]{8}$/);
});

test('rewardFor: spin picks a slice, form uses the popup reward, none gives nothing', () => {
    const spin = popups.normalizeLead({ game: 'spin' });
    const r = rewards.rewardFor(spin, () => 0);
    assert.equal(r.prize_index, 0);
    assert.equal(r.label, '10% OFF');
    const form = popups.normalizeLead({ game: 'form', reward_type: 'fixed', reward_value: 150 });
    assert.deepEqual(rewards.rewardFor(form), { prize_index: null, label: '₹150 off', type: 'fixed', value: 150 });
    assert.equal(rewards.rewardFor(popups.normalizeLead({ reward_type: 'none' })), null);
});

function rewardsDb({ existing = null, usedThisMonth = 0 } = {}) {
    const inserted = [];
    const db = new FakeDb()
        .on(/^SELECT \* FROM lead_rewards WHERE store_id/, () => (existing ? [existing] : []))
        .on(/^SELECT COUNT\(\*\)::int AS n FROM lead_rewards/, () => [{ n: usedThisMonth }])
        .on(/^SELECT 1 FROM lead_rewards WHERE store_id/, () => [])
        .on(/^INSERT INTO lead_rewards/, (p) => {
            const row = { id: inserted.length + 1, store_id: p[0], profile_id: p[1], game: p[2], prize_index: p[3], label: p[4], reward_type: p[5], reward_value: p[6], min_order: p[7], code: p[8], mode: p[9], status: p[10], expires_at: p[11] };
            inserted.push(row); return [row];
        });
    return { db, inserted };
}

test('static mode hands out the merchant code', async () => {
    const { db, inserted } = rewardsDb();
    const lead = popups.normalizeLead({ reward_code: 'WELCOME5', reward_type: 'percent', reward_value: 5 });
    const r = await rewards.issue(db, 'glowbar', lead, { profileId: 42, now: new Date('2026-12-07T10:00:00Z') });
    assert.equal(r.code, 'WELCOME5');
    assert.equal(r.pending_shopify, false);
    assert.equal(inserted[0].mode, 'static');
    assert.equal(new Date(r.expires_at).toISOString(), '2026-12-14T10:00:00.000Z', '7-day default expiry');
});

test('unique mode creates a pending Shopify code', async () => {
    const { db, inserted } = rewardsDb();
    const lead = popups.normalizeLead({ reward_mode: 'unique', reward_prefix: 'GB', reward_type: 'percent', reward_value: 10 });
    const r = await rewards.issue(db, 'glowbar', lead, { profileId: 1 });
    assert.match(r.code, /^GB-[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(r.pending_shopify, true);
    assert.equal(inserted[0].status, 'shopify_pending');
});

test('over the monthly budget, unique mode falls back to the static code', async () => {
    const { db, inserted } = rewardsDb({ usedThisMonth: 100 });
    const lead = popups.normalizeLead({ reward_mode: 'unique', reward_monthly_budget: 100, reward_code: 'BACKUP5' });
    const r = await rewards.issue(db, 'glowbar', lead, { profileId: 1 });
    assert.equal(r.code, 'BACKUP5');
    assert.equal(r.budget_exhausted, true);
    assert.equal(inserted[0].mode, 'static');
});

test('a contact with a valid reward gets the same one back (no re-spinning)', async () => {
    const existing = { id: 9, code: 'SPIN-AAAA2222', label: '15% OFF', reward_type: 'percent', reward_value: 15, prize_index: 4, expires_at: new Date(Date.now() + 86400000), status: 'active' };
    const { db, inserted } = rewardsDb({ existing });
    const r = await rewards.issue(db, 'glowbar', popups.normalizeLead({ game: 'spin' }), { profileId: 3 });
    assert.equal(r.reused, true);
    assert.equal(r.code, 'SPIN-AAAA2222');
    assert.equal(r.prize_index, 4);
    assert.equal(inserted.length, 0);
});
