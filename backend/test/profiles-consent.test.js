'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const profiles = require('../profiles');
const { FakeDb } = require('./fake-db');

function leadDb() {
    const s = { consentRows: [], consentUpdate: null, events: [] };
    const db = new FakeDb()
        .on(/^SELECT id FROM push_profiles WHERE store_id = \$1 AND (phone|email|customer_id) = \$2/, () => [])
        .on(/^INSERT INTO push_profiles/, (p) => { s.created = { id: 77, store_id: p[0], customer_id: p[1], email: p[2], phone: p[3] }; return [{ id: 77 }]; })
        .on(/^SELECT \* FROM push_profiles WHERE id = \$1 AND store_id = \$2/, () => (s.created ? [s.created] : []))
        .on(/^SELECT channel, status, event_ts FROM consent_events/, () => [])
        .on(/^INSERT INTO push_profile_events/, (p) => { s.events.push({ kind: p[2], data: JSON.parse(p[3]) }); })
        .on(/^UPDATE push_profiles SET push_consent = push_consent OR/, (p) => { s.consentUpdate = { push: p[1], sms: p[2], whatsapp: p[3], email: p[4] }; })
        .on(/^INSERT INTO consent_events/, (p) => { s.consentRows.push({ channel: p[3], status: p[4], source: p[5], text: p[6], notice: p[7], ts: p[13] }); })
        .on(/^UPDATE subscriptions SET profile_id/, () => []);
    return { db, s };
}

test('an unticked box records no consent at all', async () => {
    const { db, s } = leadDb();
    const r = await profiles.fromLead(db, 'glowbar', { phone: '9876543210', consent: false, consentChannels: ['whatsapp', 'sms'], consentText: 'Notify me about offers on WhatsApp & SMS' });
    assert.deepEqual(r.granted, []);
    assert.equal(s.consentRows.length, 0);
    assert.equal(s.consentUpdate, null);
    assert.equal(r.phone, '+919876543210');
});

test('a ticked box grants only the channels the line names', async () => {
    const { db, s } = leadDb();
    const r = await profiles.fromLead(db, 'glowbar', { phone: '9876543210', consent: true, consentChannels: ['whatsapp'], consentText: 'Notify me about offers on WhatsApp', noticeVersion: 'glass_login:wa:abc' });
    assert.deepEqual(r.granted, ['whatsapp']);
    assert.deepEqual(s.consentUpdate, { push: false, sms: false, whatsapp: true, email: false });
    assert.deepEqual(s.consentRows.map((c) => [c.channel, c.status, c.notice]), [['whatsapp', 'granted', 'glass_login:wa:abc']]);
    assert.equal(s.consentRows[0].text, 'Notify me about offers on WhatsApp');
});

test('email consent needs an email, phone channels need a phone', async () => {
    const { db, s } = leadDb();
    const r = await profiles.fromLead(db, 'glowbar', { phone: '9876543210', consent: true, consentChannels: ['whatsapp', 'sms', 'email'] });
    assert.deepEqual(r.granted, ['whatsapp', 'sms']);
    assert.equal(s.consentRows.some((c) => c.channel === 'email'), false);
});

test('a client clock far off is replaced by server time', async () => {
    const { db, s } = leadDb();
    await profiles.fromLead(db, 'glowbar', { phone: '9876543210', consent: true, consentChannels: ['whatsapp'], eventTs: '2030-01-01T00:00:00Z' });
    assert.ok(Math.abs(s.consentRows[0].ts.getTime() - Date.now()) < 5000);
});

test('an invalid number is rejected', async () => {
    const { db } = leadDb();
    await assert.rejects(() => profiles.fromLead(db, 'glowbar', { phone: '12', consent: true }), /valid phone/);
});
