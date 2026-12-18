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

// A real store showed the icon replaced but a tap did nothing: its theme hides every empty <div>
// (div:empty{display:none}, in Dawn and the themes built on it) and the popup's host <div> counts as empty.
// These keep the three protections in the storefront script from being removed by accident.
test('the account icon can never be dead: the popup cannot be hidden by a theme, and without a popup the theme link works', { skip: !fs.existsSync(SHOP) && 'the Shopify app is not checked out next to the backend' }, () => {
    const s = fs.readFileSync(SHOP, 'utf8');
    assert.match(s, /function keepShown\(host, alone\)[\s\S]{0,300}display:block!important/, 'the hosts get an inline display rule that wins over the theme');
    assert.match(s, /setAttribute\('data-retner-pass-modal', ''\);\s*keepShown\(host, true\);/, 'the popup host is protected');
    assert.match(s, /var host = document\.createElement\('div'\);\s*keepShown\(host\);/, 'the account page host is protected');
    assert.match(s, /modal\.check = setTimeout\(function \(\) \{ checkLogin\(false\); \}/, 'the popup is looked at after it opens');
    assert.match(s, /function checkLogin[\s\S]{0,900}if \(to\) location\.href = to;/, 'a popup the shopper cannot see hands over to the theme login page');
    const click = s.slice(s.indexOf("document.addEventListener('click'"), s.indexOf('// ------------------------------------------------------------ login popup'));
    const stop = click.indexOf('e.preventDefault()'), opened = click.indexOf('if (!ok) return;');
    assert.ok(opened !== -1 && stop > opened, 'the theme link is only stopped after our popup has opened');
    assert.match(click, /catch \(err\) \{ dropLogin\(\);/, 'an error while opening leaves the theme link working');
});
