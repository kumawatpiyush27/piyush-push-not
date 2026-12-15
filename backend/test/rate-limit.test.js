'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../rateLimit');

test('rate limit: allows up to max per key per window, then resets', () => {
    const allow = create({ windowMs: 1000, max: 2 });
    assert.equal(allow('a', 0), true);
    assert.equal(allow('a', 10), true);
    assert.equal(allow('a', 20), false);
    assert.equal(allow('b', 30), true, 'keys are counted separately');
    assert.equal(allow('a', 1000), true, 'new window');
});

test('rate limit: a full table fails open instead of blocking new keys', () => {
    const allow = create({ windowMs: 1000, max: 1, maxKeys: 2 });
    allow('a', 0); allow('b', 0);
    assert.equal(allow('c', 0), true);
    assert.equal(allow('c', 0), true);
    assert.equal(allow('a', 0), false);
});
