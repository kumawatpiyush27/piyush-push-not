'use strict';
// Merge undo and push-link scenarios shared by the Postgres and MongoDB test files.
// `env` gives: db, addSubscription, addOrderRow, orderPii, count, webhookPayloads.
const assert = require('node:assert/strict');
const crypto = require('crypto');
const profiles = require('../profiles');
const visitors = require('../visitors');
const webhooks = require('../webhooks');

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const ev = (type, props) => ({ id: crypto.randomUUID(), type, ts: new Date().toISOString(), url: 'https://shop.example/products/a', props: props || {} });
const get = async (db, store, id) => (await db.query('SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', [id, store])).rows[0];
const sub = async (db, store, ep) => (await db.query('SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 AND profile_id IS NOT NULL LIMIT 1', [store, ep])).rows[0];
const kinds = async (db, id) => (await db.query('SELECT kind, data, at FROM push_profile_events WHERE profile_id = $1 ORDER BY at DESC LIMIT 50', [id])).rows.map((e) => e.kind);

module.exports = function scenarios(test, env, prefix) {
    const S = (name) => `${prefix}_${name}`;

    // Email profile E (older) and phone profile P are merged, then split again.
    async function mergedPair(store) {
        const { db } = env; const ep = `https://fcm.googleapis.com/fcm/send/${store}`; const v = crypto.randomUUID();
        const E = await profiles.fromOrder(db, store, { id: 101, total_price: '200', created_at: '2026-11-01T10:00:00Z', email: 'split@example.com' });
        await env.addOrderRow(store, '101', E.id, 'split@example.com', null);
        const P = await profiles.fromLead(db, store, { phone: '9876590001', consent: true, consentChannels: ['whatsapp'], name: 'Meera' });
        await env.addSubscription(store, ep, P.id);
        await env.addOrderRow(store, '102', P.id, null, '+919876590001');
        await visitors.ingest(db, store, { vid: v, events: [ev('product_viewed', { product_id: '7', title: 'Strips' })] }, { userAgent: UA });
        await visitors.afterResolve(db, store, v, P.id, 'popup_lead');
        const r = await profiles.resolve(db, store, { phone: '9876590001', email: 'split@example.com', source: 'order' });
        return { E, P, ep, v, merged: r.id };
    }

    test('merge moves visitor history to the surviving contact', async () => {
        const { db } = env; const store = S('mvhist');
        const { E, P } = await mergedPair(store);
        assert.equal((await get(db, store, P.id)).merged_into, E.id);
        assert.equal((await visitors.timeline(db, store, E.id)).length, 1);
        assert.equal((await visitors.identityOf(db, store, E.id)).visitors.length, 1);
    });

    test('undo merge restores both contacts, their orders, devices and activity', async () => {
        const { db } = env; const store = S('undo');
        const { E, P, ep, merged } = await mergedPair(store);
        assert.equal(merged, E.id);
        // An order placed after the merge stays on the surviving contact.
        await profiles.fromOrder(db, store, { id: 103, total_price: '50', created_at: '2026-12-05T10:00:00Z', email: 'split@example.com' });
        const list = await profiles.merges(db, store, E.id);
        assert.equal(list.length, 1);
        assert.equal(list[0].other.phone, '+919876590001');
        const r = await profiles.unmerge(db, store, list[0].id, 'test');
        assert.deepEqual(r, { winner: E.id, loser: P.id });

        const e = await get(db, store, E.id), p = await get(db, store, P.id);
        assert.equal(e.email, 'split@example.com');
        assert.equal(e.phone, null);
        assert.equal(e.whatsapp_consent, false);
        assert.equal(Number(e.orders_count), 2);
        assert.equal(Number(e.total_spent), 250);
        assert.equal(p.merged_into, null);
        assert.equal(p.phone, '+919876590001');
        assert.equal(p.whatsapp_consent, true);
        assert.equal(Number((await sub(db, store, ep)).profile_id), P.id);
        assert.equal(Number((await env.orderPii(store, '102')).profile_id), P.id);
        assert.equal(Number((await env.orderPii(store, '101')).profile_id), E.id);
        assert.equal((await visitors.timeline(db, store, P.id)).length, 1);
        assert.equal((await visitors.timeline(db, store, E.id)).length, 0);
        assert.ok((await kinds(db, E.id)).includes('unmerged'));
        assert.ok((await kinds(db, P.id)).includes('unmerged'));
        assert.ok((await kinds(db, P.id)).includes('created'), "P's own history went back to P");
    });

    test('an undone merge cannot be undone twice and is never redone automatically', async () => {
        const { db } = env; const store = S('apart');
        const { E, P } = await mergedPair(store);
        const [m] = await profiles.merges(db, store, E.id);
        await profiles.unmerge(db, store, m.id, 'test');
        await assert.rejects(profiles.unmerge(db, store, m.id, 'test'), (e) => e.status === 409);
        await assert.rejects(profiles.unmerge(db, store, 999999, 'test'), (e) => e.status === 404);
        const again = await profiles.resolve(db, store, { phone: '9876590001', email: 'split@example.com', source: 'order' });
        assert.equal(again.id, P.id);
        assert.equal((await get(db, store, E.id)).merged_into, null);
        assert.equal((await get(db, store, E.id)).email, 'split@example.com');
        assert.equal((await get(db, store, P.id)).email, null);
    });

    test('undo is refused when the old phone now belongs to another contact', async () => {
        const { db } = env; const store = S('taken');
        const { E } = await mergedPair(store);
        // The phone was kept on the surviving contact and edited away, then a new contact took it.
        await db.query('UPDATE push_profiles SET customer_id = $2, email = $3, phone = $4, merged_into = NULL, updated_at = NOW() WHERE id = $1', [E.id, null, 'split@example.com', '+919800000000']);
        await profiles.fromLead(db, store, { phone: '9876590001' });
        const [m] = await profiles.merges(db, store, E.id);
        await assert.rejects(profiles.unmerge(db, store, m.id, 'test'), (e) => e.status === 409 && /another contact/.test(e.message));
    });

    test('customer redact removes merged contacts and the merge log', async () => {
        const { db } = env; const store = S('redactm');
        await mergedPair(store);
        assert.equal(await env.count('push_merge_log', store), 1);
        await profiles.redact(db, store, { phone: '9876590001' });
        assert.equal(await env.count('push_merge_log', store), 0);
        assert.equal(await env.count('push_profiles', store), 0);
    });

    test('push link shows the visitor on the subscriber, still counted as anonymous; a phone later identifies', async () => {
        const { db } = env; const store = S('pushlink'); const ep = `https://fcm.googleapis.com/fcm/send/${store}`; const v = crypto.randomUUID();
        await webhooks.create(db, store, { url: 'https://hooks.example.com/retner', events: ['visitor.identified'] });
        const s = await profiles.resolve(db, store, { endpoint: ep, source: 'push' });
        await env.addSubscription(store, ep, s.id);
        await visitors.ingest(db, store, { vid: v, events: [ev('product_viewed', { product_id: '9', title: 'Gel' })] }, { userAgent: UA });
        const l = await visitors.pushLink(db, store, v, ep);
        assert.equal(l.linked, true);
        assert.equal(l.first, false);
        assert.equal((await visitors.timeline(db, store, s.id)).length, 1);
        assert.equal((await visitors.anonymous(db, store)).length, 1);
        assert.equal((await visitors.stats(db, store, { days: 7 })).identified, 0);
        assert.equal((await env.webhookPayloads(store)).length, 0);
        // A second push link never replaces it.
        assert.equal((await visitors.pushLink(db, store, v, ep)).first, false);

        const r = await visitors.ingest(db, store, { vid: v, events: [ev('contact_entered', { phone: '9876590099' })] }, { source: 'pixel', userAgent: UA });
        assert.equal(r.profile_id, s.id, 'the push-only profile becomes the identified person');
        assert.equal((await visitors.anonymous(db, store)).length, 0);
        const st = await visitors.stats(db, store, { days: 7 });
        assert.equal(st.identified, 1);
        assert.deepEqual(st.by_method, { checkout_contact: 1 });
        const payloads = await env.webhookPayloads(store);
        assert.equal(payloads.length, 1);
        assert.equal(payloads[0].data.method, 'checkout_contact');
        assert.equal(payloads[0].data.viewed_products.length, 1);
    });

    test('family phone: an order with another phone on the wife\'s browser does not land on her contact', async () => {
        const { db } = env; const store = S('family');
        const wife = await profiles.resolve(db, store, { email: 'wife@example.com', consent: { email: true }, consentText: 'popup', source: 'popup' });
        // Husband orders on the same browser (visitor id points at the wife's contact).
        const husband = await profiles.resolve(db, store, { phone: '9876511122', email: 'husband@example.com', country: 'IN', visitorProfileId: wife.id, source: 'order' });
        assert.notEqual(husband.id, wife.id);
        const W = await get(db, store, wife.id), H = await get(db, store, husband.id);
        assert.equal(W.phone, null, "the wife's contact did not get his phone");
        assert.equal(W.email, 'wife@example.com');
        assert.equal(H.email, 'husband@example.com');
        assert.equal(!!H.email_consent, false, 'her email consent did not move to him');
        assert.ok((await kinds(db, wife.id)).includes('device_switch'));
        // Phone only, no email: also kept apart.
        const other = await profiles.resolve(db, store, { phone: '9876511133', country: 'IN', visitorProfileId: wife.id, source: 'order' });
        assert.notEqual(other.id, wife.id);
        // A login (customer id only) on her browser still joins her contact.
        const login = await profiles.resolve(db, store, { customerId: '5551', visitorProfileId: wife.id, source: 'login' });
        assert.equal(login.id, wife.id);
    });

    test('merge keeps consent only with the phone or email it was given for', async () => {
        const { db } = env; const store = S('mconsent');
        const a = await profiles.resolve(db, store, { phone: '9876522233', email: 'a1@example.com', country: 'IN', source: 'order' });
        const b = await profiles.resolve(db, store, { email: 'a2@example.com', consent: { email: true }, consentText: 'popup', source: 'popup' });
        // Same person by phone + second email: the two contacts merge, the first email stays.
        const r = await profiles.resolve(db, store, { phone: '9876522233', email: 'a2@example.com', country: 'IN', source: 'checkout' });
        assert.equal(r.id, Math.min(a.id, b.id));
        const M = await get(db, store, r.id);
        assert.equal(M.email, 'a1@example.com');
        assert.equal(!!M.email_consent, false, 'consent given for a2@ does not cover a1@');
        // Same email on both sides: consent moves.
        const c = await profiles.resolve(db, store, { phone: '9876522244', country: 'IN', source: 'order' });
        const d = await profiles.resolve(db, store, { email: 'c@example.com', consent: { email: true }, consentText: 'popup', source: 'popup' });
        const r2 = await profiles.resolve(db, store, { phone: '9876522244', email: 'c@example.com', country: 'IN', source: 'checkout' });
        assert.equal(r2.id, Math.min(c.id, d.id));
        assert.equal(!!(await get(db, store, r2.id)).email_consent, true);
    });

    test('two requests for the same new person at once end on one contact', async () => {
        const { db } = env; const store = S('race');
        const ids = await Promise.all([
            profiles.resolve(db, store, { phone: '9876533344', country: 'IN', source: 'popup' }),
            profiles.resolve(db, store, { phone: '9876533344', country: 'IN', source: 'order' }),
            profiles.resolve(db, store, { email: 'race@example.com', phone: '9876533344', country: 'IN', source: 'checkout' }),
        ]);
        assert.equal(new Set(ids.map((p) => p.id)).size, 1, 'one contact for one phone');
    });
};
