'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const w = require('../withdraw');

function signed(q, secret) {
    const msg = Object.keys(q).sort().map((k) => k + '=' + q[k]).join('');
    return Object.assign({}, q, { signature: crypto.createHmac('sha256', secret).update(msg).digest('hex') });
}

test('app proxy signature: valid, tampered and stale', () => {
    const now = Date.now();
    const q = signed({ shop: 'glowbar.myshopify.com', path_prefix: '/apps/push', timestamp: String(Math.floor(now / 1000)) }, 'shh');
    assert.equal(w.verifyProxy(q, 'shh', { now }), true);
    assert.equal(w.verifyProxy(Object.assign({}, q, { shop: 'other.myshopify.com' }), 'shh', { now }), false);
    assert.equal(w.verifyProxy(q, 'wrong', { now }), false);
    assert.equal(w.verifyProxy(q, 'shh', { now: now + 3600e3 }), false);
    assert.equal(w.verifyProxy({ shop: 'x' }, 'shh'), false);
    assert.equal(w.storeOf(q), 'glowbar');
});

test('form parsing', () => {
    assert.deepEqual(w.parseForm({ id: '98765 43210', ch: ['whatsapp', 'sms'] }), { phone: '98765 43210', channels: ['whatsapp', 'sms'] });
    assert.deepEqual(w.parseForm({ id: 'a@b.in', ch: 'email' }), { email: 'a@b.in', channels: ['email'] });
    assert.ok(w.parseForm({ id: '', ch: 'sms' }).error);
    assert.ok(w.parseForm({ id: '9876543210' }).error);
    assert.ok(w.parseForm({ id: '123', ch: 'sms' }).error);
    assert.deepEqual(w.parseForm({ id: '9876543210', ch: ['sms', 'push', 'x'] }).channels, ['sms']);
});

test('pages never echo shopper input and escape liquid braces', () => {
    const html = w.formHtml({ error: '{{ shop.secret }} <b>' });
    assert.ok(!html.includes('{{') && !html.includes('<b>'));
    assert.ok(w.doneHtml(['whatsapp', 'email']).includes('WhatsApp and Email'));
});
