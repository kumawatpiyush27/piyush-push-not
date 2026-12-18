// The look of the login popup is written once and kept in two files: the storefront script (in the
// Shopify app) and the dashboard preview. This checks the two copies are still the same.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DASH = path.join(__dirname, '..', 'public', 'js', 'pass.js');
const SHOP = path.join(__dirname, '..', '..', 'shopify-public-app', 'retner-smart-push', 'extensions', 'push-notification-popup', 'assets', 'retner-pass.js');

function block(file) {
    const s = fs.readFileSync(file, 'utf8');
    const a = s.indexOf('/* pass-popup:start'), b = s.indexOf('/* pass-popup:end */');
    assert.ok(a !== -1 && b > a, 'pass-popup block found in ' + path.basename(file));
    // The storefront file is plain ASCII with \uXXXX escapes; the dashboard file has the characters themselves.
    return s.slice(a, b).replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}

test('the popup design block is the same in the dashboard and in the storefront script', { skip: !fs.existsSync(SHOP) && 'the Shopify app is not checked out next to the backend' }, () => {
    assert.equal(block(DASH), block(SHOP));
});

test('the dashboard copy has every design and backdrop the server accepts', () => {
    const pass = require('../pass');
    const s = block(DASH);
    for (const d of pass.DESIGNS) assert.ok(s.includes('.d-' + d) || d === 'classic', 'design ' + d + ' has styles');
    const designs = /POP_DESIGNS = '([^']+)'/.exec(s)[1].trim().split(' ');
    const backdrops = /POP_BACKDROPS = '([^']+)'/.exec(s)[1].trim().split(' ');
    assert.deepEqual(designs, pass.DESIGNS);
    assert.deepEqual(backdrops, pass.BACKDROPS);
});
