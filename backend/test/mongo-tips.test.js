'use strict';
// tips.js against the Mongo backend (needs the local mongod with the restored data).
process.env.DB_BACKEND = 'mongo';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27099/retner_push_test';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongo = require('../mongo');
const entitlements = require('../entitlements');
const tips = require('../tips');

// tips.storeContext calls entitlements.get → usage.getUsage; until mongo/q/usage.js
// exists that query has no handler, so stub the plan lookup in that case.
if (!fs.existsSync(path.join(__dirname, '..', 'mongo', 'q', 'usage.js'))) {
  entitlements.get = async () => ({ plan: { key: 'growth' }, trial: { active: false }, segments_unlocked: true });
}

const STORE = '__mtest_tips';
const db = mongo.createPool();

async function cleanup() {
  const d = await mongo.getDb();
  await d.collection('merchant_tips').deleteMany({ title: /^__mtest_/ });
  await d.collection('tip_events').deleteMany({ store_id: STORE });
}
after(async () => { await cleanup(); await db.end(); });

test('seed is idempotent and keeps admin edits', async () => {
  const d = await mongo.getDb();
  const before = await d.collection('merchant_tips').countDocuments();
  const seeded = await d.collection('merchant_tips').findOne({ seed_key: 'tip_len' });
  assert.ok(seeded, 'seeded tip exists in the restored data');
  // Mark one seeded tip as edited by the team: its copy must survive the seed.
  await d.collection('merchant_tips').updateOne({ _id: seeded._id }, { $set: { title: '__mtest_edited', updated_at: new Date(Date.now() + 1000) } });
  // And one untouched tip gets stale copy that the seed should refresh.
  const untouched = await d.collection('merchant_tips').findOne({ seed_key: 'tip_emoji' });
  await d.collection('merchant_tips').updateOne({ _id: untouched._id }, { $set: { title: 'stale copy', updated_at: untouched.created_at } });

  await tips.ensureTables(db);

  assert.equal(await d.collection('merchant_tips').countDocuments(), before, 'no new rows');
  assert.equal((await d.collection('merchant_tips').findOne({ _id: seeded._id })).title, '__mtest_edited', 'edited tip not overwritten');
  const refreshed = await d.collection('merchant_tips').findOne({ _id: untouched._id });
  assert.equal(refreshed.title, 'One emoji at the start lifts clicks', 'untouched tip refreshed from the seed');
  assert.equal(typeof refreshed.cta_params, 'object');
  assert.equal(refreshed.updated_at.getTime(), refreshed.created_at.getTime());
  // restore the edited one
  await d.collection('merchant_tips').updateOne({ _id: seeded._id }, { $set: { title: seeded.title, updated_at: seeded.updated_at } });
});

test('pick on a real store, recordEvent dedupe', async () => {
  const d = await mongo.getDb();
  const store = (await d.collection('stores').find({}).sort({ created_at: 1 }).limit(1).toArray())[0];
  assert.ok(store, 'a real store exists');
  const r = await tips.pick(db, store.store_id, 'home', 3);
  assert.ok(r.context, 'context resolved');
  assert.equal(typeof r.context.day, 'number');
  assert.equal(typeof r.context.subscribers, 'number');
  assert.equal(typeof r.context.campaigns_sent, 'number');
  assert.ok(r.items.length >= 1 && r.items.length <= 3);
  for (const it of r.items) {
    assert.ok(it.id > 0);
    assert.equal(typeof it.cta_params, 'object');
    if (it.season_from) assert.match(it.season_from, /^\d{4}-\d{2}-\d{2}$/);
  }
  const creator = await tips.pick(db, store.store_id, 'creator');
  assert.ok(creator.items.every((t) => t.kind === 'template' || t.kind === 'season'));
  const loading = await tips.pick(db, store.store_id, 'loading');
  assert.equal(loading.items.length, 1);
  assert.deepEqual(await tips.pick(db, '__no_such_store__', 'home'), { items: [], context: null });

  // recordEvent: one "shown" per store/tip/day, other kinds always inserted
  const tipId = r.items[0].id;
  await tips.recordEvent(db, STORE, tipId, 'shown', 'home');
  await tips.recordEvent(db, STORE, tipId, 'shown', 'home');
  assert.equal(await d.collection('tip_events').countDocuments({ store_id: STORE, tip_id: tipId, kind: 'shown' }), 1);
  await tips.recordEvent(db, STORE, tipId, 'clicked', 'home');
  await tips.recordEvent(db, STORE, tipId, 'wanted', 'a-surface-name-that-is-too-long');
  const ev = await d.collection('tip_events').findOne({ store_id: STORE, kind: 'wanted' });
  assert.equal(ev.surface, 'a-surface-name-that-');
  assert.ok(ev.at instanceof Date);
  assert.equal(typeof ev.id, 'number');
  await assert.rejects(tips.recordEvent(db, STORE, tipId, 'bogus'), /Unknown event/);

  // the "shown" row is now in the recent window: DISTINCT ON query
  const recent = await db.query(`SELECT DISTINCT ON (tip_id) tip_id, at FROM tip_events WHERE store_id = $1 AND kind = 'shown' AND at > NOW() - INTERVAL '30 days' ORDER BY tip_id, at DESC`, [STORE]);
  assert.equal(recent.rows.length, 1);
  assert.equal(recent.rows[0].tip_id, tipId);
});

test('several hand-made items can be saved (no seed_key each)', async () => {
  const d = await mongo.getDb();
  const a = await tips.adminSave(db, { kind: 'tip', title: '__mtest_hand one', body: 'a' });
  const b = await tips.adminSave(db, { kind: 'tip', title: '__mtest_hand two', body: 'b' });
  const c = await tips.adminSave(db, { kind: 'idea', title: '__mtest_hand three', body: 'c' });
  assert.ok(a.id > 0 && b.id > a.id && c.id > b.id);
  const docs = await d.collection('merchant_tips').find({ title: /^__mtest_hand/ }).toArray();
  assert.equal(docs.length, 3);
  assert.ok(docs.every((x) => !('seed_key' in x)), 'hand-made items carry no seed_key field');
  const list = await tips.adminList(db);
  assert.equal(list.filter((t) => /^__mtest_hand/.test(t.title)).length, 3);
  await d.collection('merchant_tips').deleteMany({ title: /^__mtest_hand/ });
});

test('admin list / save / active', async () => {
  const d = await mongo.getDb();
  const saved = await tips.adminSave(db, { kind: 'idea', title: '__mtest_new tip', body: 'b', cta_label: 'Go', cta_view: 'creator', cta_params: '{"type":"flash"}', conditions: { no_campaign: true }, season_from: '2027-01-01', season_to: '2027-01-31', priority: 7 });
  assert.ok(saved.id > 0);
  assert.equal(saved.kind, 'idea');
  assert.deepEqual(saved.cta_params, { type: 'flash' });
  assert.deepEqual(saved.conditions, { no_campaign: true });
  assert.equal(saved.active, true);
  assert.equal(saved.season_from.toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(saved.seed_key, null);
  assert.ok(!('_id' in saved));

  const updated = await tips.adminSave(db, { id: saved.id, kind: 'tip', title: '__mtest_renamed', body: 'c', priority: 2, active: false });
  assert.equal(updated.id, saved.id);
  assert.equal(updated.title, '__mtest_renamed');
  assert.equal(updated.priority, 2);
  assert.equal(updated.active, false);
  assert.equal(updated.season_from, null);
  assert.ok(updated.updated_at > updated.created_at);
  await assert.rejects(tips.adminSave(db, { id: 999999999, title: 'x' }), /not found/);

  await tips.recordEvent(db, STORE, saved.id, 'shown');
  await tips.recordEvent(db, STORE, saved.id, 'used');
  await tips.recordEvent(db, STORE, saved.id, 'wanted');
  const list = await tips.adminList(db);
  const mine = list.find((t) => t.id === saved.id);
  assert.ok(mine);
  assert.equal(mine.shown, 1); assert.equal(mine.clicked, 1); assert.equal(mine.wanted, 1);
  assert.equal(mine.season_from, null);
  // ordering: active first, then kind asc, priority desc, id asc
  const firstInactive = list.findIndex((t) => !t.active);
  assert.ok(firstInactive === -1 || list.slice(firstInactive).every((t) => !t.active));
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    if (a.active !== b.active) continue;
    if (a.kind !== b.kind) { assert.ok(a.kind < b.kind); continue; }
    if (a.priority !== b.priority) { assert.ok(a.priority > b.priority); continue; }
    assert.ok(a.id < b.id);
  }
  const withSeason = list.find((t) => t.season_from);
  if (withSeason) assert.match(withSeason.season_from, /^\d{4}-\d{2}-\d{2}$/);

  const on = await tips.adminSetActive(db, saved.id, true);
  assert.deepEqual(on, { id: saved.id, active: true });
  assert.equal((await d.collection('merchant_tips').findOne({ _id: saved.id })).active, true);
  await assert.rejects(tips.adminSetActive(db, 999999999, true), /not found/);
});
