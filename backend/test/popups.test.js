'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const popups = require('../popups');

test('new lead popups default to a named-channel consent line, never pre-ticked', () => {
    const l = popups.normalizeLead({});
    assert.equal(l.consent_template, 'wa_sms');
    assert.equal(l.consent_text, 'Notify me about offers on WhatsApp & SMS');
    assert.deepEqual(l.consent_channels, ['whatsapp', 'sms']);
    assert.equal(l.consent_needs_review, false);
    assert.equal('consent_default' in l, false, 'no setting can pre-tick the box');
});

test('consent channels follow the chosen template, and free text cannot change them', () => {
    const l = popups.normalizeLead({ consent_template: 'wa', consent_text: 'Send me everything on email too' });
    assert.equal(l.consent_text, 'Notify me about offers on WhatsApp');
    assert.deepEqual(l.consent_channels, ['whatsapp']);
    const bad = popups.normalizeLead({ consent_template: 'everything' });
    assert.equal(bad.consent_template, 'wa_sms', 'unknown template keeps the current one');
});

test('v2 rows keep the merchant\'s own consent wording as custom, flagged for review', () => {
    const saved = { v: 2, push: { title: 'Hi', logo_url: 'https://cdn.example.com/logo.png' }, lead: { enabled: true, consent_text: 'Keep me posted about sales and offers', accent: '#123456' } };
    const m = popups.migrate(saved);
    assert.equal(m.lead.consent_template, 'custom');
    assert.equal(m.lead.consent_text, 'Keep me posted about sales and offers');
    assert.deepEqual(m.lead.consent_channels, ['whatsapp', 'sms']);
    assert.equal(m.lead.consent_needs_review, true);
    assert.equal(m.brand.logo_url, 'https://cdn.example.com/logo.png');
    assert.equal(m.brand.accent, '#123456', 'enabled lead popup accent seeds the brand kit');
    assert.equal(m.icon.enabled, false);
    assert.equal(m.lead.game, 'form');
});

test('v1 flat rows with collect still become a lead popup', () => {
    const m = popups.migrate({ title: 'Old', collect: 'phone', consent_text: 'Ok to text me', reward_code: 'old5' });
    assert.equal(m.lead.enabled, true);
    assert.equal(m.lead.reward_code, 'OLD5');
    assert.equal(m.lead.consent_template, 'custom');
});

test('v3 round trip keeps brand, icon, game and prizes', () => {
    const first = popups.migrate({ v: 2, push: {}, lead: {} });
    const saved = { v: 3, brand: { accent: '#9d174d', font: 'store' }, push: first.push, lead: Object.assign({}, first.lead, { game: 'spin' }), icon: { enabled: true, placement: 'floating' } };
    const m = popups.migrate(JSON.parse(JSON.stringify(saved)));
    assert.equal(m.brand.accent, '#9d174d');
    assert.equal(m.brand.font, 'store');
    assert.equal(m.icon.enabled, true);
    assert.equal(m.icon.placement, 'floating');
    assert.equal(m.lead.game, 'spin');
    assert.equal(m.lead.prizes.length, 6);
});

test('glass login preset sets the shell and keeps the merchant\'s reward and rules', () => {
    const cur = popups.normalizeLead({ reward_code: 'MYCODE', trigger: 'timer', max_shows: 5, reward_mode: 'unique', reward_prefix: 'glow' });
    const l = popups.applyPreset('lead', 'glass_login', cur);
    assert.equal(l.layout, 'glass');
    assert.equal(l.game, 'form');
    assert.equal(l.card_title, 'Sign Up / Login');
    assert.equal(l.button_text, 'Get Started');
    assert.equal(l.reward_code, 'MYCODE');
    assert.equal(l.trigger, 'timer');
    assert.equal(l.max_shows, 5);
    assert.equal(l.reward_mode, 'unique');
    assert.equal(l.reward_prefix, 'GLOW');
    const spin = popups.applyPreset('lead', 'glass_spin', l);
    assert.equal(spin.game, 'spin');
});

test('prizes: 2 to 8 slices, bad input falls back to the defaults', () => {
    assert.equal(popups.normalizePrizes([{ label: 'A', weight: 0 }, { label: 'B', weight: 0 }]).length, 6, 'all-zero odds fall back');
    assert.equal(popups.normalizePrizes([{ label: 'Only one', weight: 5 }]).length, 6, 'one slice falls back');
    const many = Array.from({ length: 12 }, (_, i) => ({ label: 'P' + i, type: 'percent', value: 5, weight: 1 }));
    assert.equal(popups.normalizePrizes(many).length, 8);
    const p = popups.normalizePrizes([{ label: 'Big', type: 'percent', value: 500, weight: 1 }, { label: 'Ship', type: 'free_shipping', value: 99, weight: 1 }]);
    assert.equal(p[0].value, 90, 'percent capped at 90');
    assert.equal(p[1].value, 0, 'free shipping has no value');
});

test('storefront config hides odds, budget and unique-mode fallback code', () => {
    const lead = popups.normalizeLead({ game: 'spin', reward_mode: 'unique', reward_code: 'SECRET', reward_monthly_budget: 500, reward_prefix: 'GB' });
    const cfg = popups.storefrontConfig({ brand: popups.normalizeBrand({}), push: popups.normalizePush({}), lead, icon: popups.normalizeIcon({}) });
    assert.equal(cfg.v, 3);
    assert.ok(cfg.lead.prizes.every((p) => Object.keys(p).join() === 'label'));
    assert.equal('reward_monthly_budget' in cfg.lead, false);
    assert.equal('reward_prefix' in cfg.lead, false);
    assert.equal('reward_code' in cfg.lead, false);
});

test('brand kit and icon validate their inputs', () => {
    const b = popups.normalizeBrand({ logo_url: 'http://insecure.example.com/x.png', accent: 'red', font: 'comic', bg_style: 'image', bg_image_url: 'https://cdn.example.com/bg.jpg' });
    assert.equal(b.logo_url, '', 'http logo rejected');
    assert.equal(b.accent, '#111111');
    assert.equal(b.font, 'inter');
    assert.equal(b.bg_style, 'image');
    const i = popups.normalizeIcon({ enabled: 'true', placement: 'top', tooltip: 'x'.repeat(80), tooltip_days: 999 });
    assert.equal(i.enabled, true);
    assert.equal(i.placement, 'replace');
    assert.equal(i.tooltip.length, 40);
    assert.equal(i.tooltip_days, 60);
});

test('new triggers are accepted', () => {
    assert.equal(popups.normalizeLead({ trigger: 'exit_intent' }).trigger, 'exit_intent');
    assert.equal(popups.normalizeLead({ trigger: 'icon_only' }).trigger, 'icon_only');
    assert.equal(popups.normalizeLead({ trigger: 'on_scroll' }).trigger, 'after_push');
});

test('a design switch keeps the merchant consent wording', () => {
    const popups = require('../popups.js');
    const s = popups.migrate({ v: 2, push: { title: 'Hi' }, lead: { enabled: true, consent_text: 'Keep me posted about sales and offers' } });
    const a = popups.applyPreset('lead', 'glass_spin', s.lead);
    assert.strictEqual(a.consent_template, 'custom');
    assert.strictEqual(a.consent_text, 'Keep me posted about sales and offers');
    const b = popups.applyPreset('lead', 'glass_login', Object.assign({}, a, { consent_template: 'wa' }));
    assert.strictEqual(b.consent_template, 'wa');
});

test('phone bar: off by default, only known layouts, short words kept', () => {
    const d = popups.normalizePush({});
    assert.equal(d.mobile_layout, 'sheet');
    assert.equal(d.hide_mobile, false);
    assert.ok(d.mobile_text.length > 0 && d.mobile_button.length > 0);
    const on = popups.normalizePush({ mobile_layout: 'topbar', mobile_text: 'Get offers first', mobile_button: 'Yes' });
    assert.equal(on.mobile_layout, 'topbar');
    assert.equal(on.mobile_text, 'Get offers first');
    assert.equal(on.mobile_button, 'Yes');
    assert.equal(popups.normalizePush({ mobile_layout: 'sideways' }).mobile_layout, 'sheet');
    const long = popups.normalizePush({ mobile_text: 'x'.repeat(300), mobile_button: 'y'.repeat(80) });
    assert.ok(long.mobile_text.length <= 70);
    assert.ok(long.mobile_button.length <= 14);
});

test('the on/off switch saves by itself: only "enabled" is sent and nothing else changes', () => {
    // An own wording that still needs review, and one whose channels were confirmed.
    const review = popups.normalizeLead({ enabled: true, title: 'Want 10% off?', consent_template: 'custom', consent_text: 'Keep me posted about sales and offers', delay: 12 });
    assert.equal(review.consent_needs_review, true);
    const confirmed = popups.normalizeLead({ consent_template: 'custom', consent_text: 'Keep me posted', consent_channels: ['email'], consent_channels_confirmed: true }, review);
    assert.equal(confirmed.consent_needs_review, false);
    for (const base of [review, confirmed]) {
        const off = popups.normalizeLead({ enabled: false }, base);
        assert.deepEqual(off, Object.assign({}, base, { enabled: false }));
        assert.deepEqual(popups.normalizeLead({ enabled: true }, off), base);
    }
    const push = popups.normalizePush({ title: 'Stay in the loop', mobile_layout: 'topbar', mobile_text: 'Allow alerts' });
    assert.deepEqual(popups.normalizePush({ enabled: !push.enabled }, push), Object.assign({}, push, { enabled: !push.enabled }));
});

test('an own consent wording confirmed once stays confirmed after it is saved and read back', async () => {
    let row = null;
    const db = { query: async (sql, args) => { if (/^UPDATE/.test(sql)) { row = args[1]; return { rows: [] }; } if (/^SELECT/.test(sql)) return { rows: [{ popup_settings: row, logo_url: '' }] }; return { rows: [] }; } };
    await popups.save(db, 's1', { lead: { enabled: true, consent_template: 'custom', consent_text: 'Keep me posted' } });
    let got = await popups.get(db, 's1');
    assert.equal(got.lead.consent_needs_review, true, 'not confirmed yet');
    await popups.save(db, 's1', { lead: { consent_channels: ['email'], consent_channels_confirmed: true } });
    got = await popups.get(db, 's1');
    assert.equal(got.lead.consent_needs_review, false);
    assert.deepEqual(got.lead.consent_channels, ['email']);
    // a later save that only switches the popup off keeps it, and so does another read
    await popups.save(db, 's1', { lead: { enabled: false } });
    got = await popups.get(db, 's1');
    assert.equal(got.lead.enabled, false);
    assert.equal(got.lead.consent_needs_review, false);
    assert.deepEqual(got.lead.consent_channels, ['email']);
    assert.equal(got.lead.consent_text, 'Keep me posted');
    // a row whose stored channels are not valid is not trusted
    row = JSON.stringify({ v: 3, push: {}, lead: { consent_template: 'custom', consent_text: 'x', consent_needs_review: false, consent_channels: ['fax'] } });
    got = await popups.get(db, 's1');
    assert.equal(got.lead.consent_needs_review, true);
});
