'use strict';
// Storefront popups. Two independent popups, each with its own designs,
// copy, timing and memory:
//   push  – the subscribe popup (or bypass straight to the browser prompt)
//   lead  – a separate phone/email popup shown after the subscribe step;
//           from v3 it can also be a game (spin the wheel, scratch card)
// plus, from v3:
//   brand – one brand kit (logo, accent, font, background) shared by both
//           popups and the header icon, so every widget looks the same
//   icon  – the always-visible quick-login icon in the store header
// Saved in stores.popup_settings as { v: 3, brand, push, lead, icon } and
// served to the storefront through the Shopify app's /apps/push/config.
// Older rows (v2, or one flat v1 object) are migrated on read.

const LAYOUTS = ['corner', 'center', 'topbar', 'sheet', 'glass'];
const POSITIONS = ['right', 'left'];
const HEX = /^#[0-9a-fA-F]{6}$/;
const smartPopups = require('./smart-popups');
const clamp = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

const GAMES = ['form', 'spin', 'scratch'];
const LEAD_TRIGGERS = ['after_push', 'timer', 'second_page', 'exit_intent', 'icon_only'];
const REWARD_TYPES = ['percent', 'fixed', 'free_shipping', 'gift', 'none'];
const CHANNELS = ['whatsapp', 'sms', 'email'];

// Consent lines merchants can choose. A shopper agrees only to the channels the
// line names (a ticked box never grants a channel the text did not mention).
// 'custom' keeps a merchant's own older wording; its channels default to the old
// behaviour (WhatsApp + SMS) and the dashboard asks the merchant to review it.
const CONSENT_TEMPLATES = {
    wa_sms: { text: 'Notify me about offers on WhatsApp & SMS', channels: ['whatsapp', 'sms'] },
    wa: { text: 'Notify me about offers on WhatsApp', channels: ['whatsapp'] },
    sms: { text: 'Notify me about offers by SMS', channels: ['sms'] },
    wa_sms_email: { text: 'Notify me about offers on WhatsApp, SMS & email', channels: ['whatsapp', 'sms', 'email'] },
    email: { text: 'Email me about offers', channels: ['email'] },
};

const BRAND_DEFAULTS = { logo_url: '', accent: '#111111', font: 'inter', bg_style: 'glass', bg_image_url: '' };
const ICON_DEFAULTS = { enabled: false, placement: 'replace', color: '#111111', tooltip: 'Your offer is waiting', tooltip_days: 7 };

const PUSH_DEFAULTS = {
    enabled: true, preset: 'clean', layout: 'corner', position: 'right',
    accent: '#111111', bg: '#ffffff', text: '#111111', header: 'none', radius: 18,
    title: 'Stay in the loop', message: 'Be the first to hear about new drops, restocks and private sales.',
    allow_text: 'Allow notifications', later_text: 'Not now', badge_text: 'Early access to every sale',
    show_bell: false, show_brand: true, delay: 5, later_days: 1, logo_url: '', hide_mobile: false,
    // On phones: 'sheet' = the popup as a sheet from the bottom, 'topbar' = one slim bar above the store's own top bar.
    mobile_layout: 'sheet', mobile_text: 'Allow notifications for future discounts and offers', mobile_button: 'Allow',
    ribbon_text: '', fine_print: '', success_title: "You're in", success_message: 'Watch for our next offer on this device.', success_button: 'Continue',
};
const DEFAULT_PRIZES = [
    { label: '10% OFF', type: 'percent', value: 10, weight: 30 },
    { label: 'FREE SHIP', type: 'free_shipping', value: 0, weight: 20 },
    { label: '5% OFF', type: 'percent', value: 5, weight: 30 },
    { label: 'FREE GIFT', type: 'gift', value: 0, weight: 5 },
    { label: '15% OFF', type: 'percent', value: 15, weight: 10 },
    { label: '₹100 OFF', type: 'fixed', value: 100, weight: 5 },
];
const LEAD_DEFAULTS = {
    enabled: false, preset: 'unlock', layout: 'sheet', position: 'right',
    accent: '#111111', bg: '#ffffff', text: '#111111', radius: 22, logo_url: '', ribbon_text: 'Up to 60% off for members',
    title: 'Unlock members-only offers', message: '', button_text: 'Reveal my offer', skip_text: 'No thanks',
    collect: 'phone', required: true, consent_text: 'Notify me about offers on WhatsApp & SMS', country: 'IN', reward_code: 'WELCOME5',
    success_title: 'Welcome in', success_message: 'Use WELCOME5 for 5% off your first order', success_button: 'Continue',
    trigger: 'after_push', delay: 10, later_days: 3, max_shows: 3, pages: 'all', show_brand: true,
    // v3
    card_title: 'Sign Up / Login', card_message: "Unlock deals you won't want to miss!",
    game: 'form', prizes: DEFAULT_PRIZES,
    reward_mode: 'static', reward_type: 'percent', reward_value: 5, reward_expiry_days: 7, reward_min_order: 0, reward_monthly_budget: 2000, reward_prefix: '',
    consent_template: 'wa_sms',
};

// Rows saved before v3 carry the merchant's own consent wording: keep it as 'custom'.
const legacyLead = (lead) => {
    const l = lead && typeof lead === 'object' ? lead : {};
    if (l.consent_template !== undefined) return l;
    return l.consent_text ? Object.assign({}, l, { consent_template: 'custom' }) : l;
};

// Premium, minimal looks: neutral surfaces, one accent, no emoji noise.
// Keys never change: stores save the key, and old saved designs keep their values.
const PUSH_PRESETS = [
    { key: 'clean', name: 'Clean', blurb: 'White card, black button, plenty of air. Works on every store.', tags: ['corner', 'default'],
      values: { layout: 'corner', accent: '#111111', bg: '#ffffff', text: '#111111', header: 'none', radius: 18, show_bell: false } },
    { key: 'midnight', name: 'Midnight', blurb: 'Near-black card with a white button. Fashion, tech, premium.', tags: ['corner', 'dark'],
      values: { layout: 'corner', accent: '#fafaf9', bg: '#141414', text: '#fafaf9', header: 'none', radius: 18, show_bell: false } },
    { key: 'soft', name: 'Soft center', blurb: 'Centered, logo first, one clear button.', tags: ['center', 'light'],
      values: { layout: 'center', accent: '#3730a3', bg: '#ffffff', text: '#111827', header: 'none', radius: 24, show_bell: false, badge_text: '' } },
    { key: 'bold', name: 'Offer', blurb: 'Deep rose card where the offer leads. For launches and sales.', tags: ['center', 'offer'],
      values: { layout: 'center', accent: '#ffffff', bg: '#881337', text: '#fff1f2', header: 'none', radius: 22, show_bell: false, title: '10% off your first order', message: 'Turn on notifications and we send the code straight to this device.', badge_text: 'Plus early access to every sale', allow_text: 'Send my code', later_text: 'Maybe later' } },
    { key: 'bar', name: 'Minimal bar', blurb: 'A slim strip at the top. The least intrusive option.', tags: ['topbar', 'minimal'],
      values: { layout: 'topbar', accent: '#ffffff', bg: '#111111', text: '#fafaf9', header: 'none', radius: 0, show_bell: false, title: 'Stay in the loop', badge_text: '', message: 'Restock and sale alerts on this device.', allow_text: 'Turn on' } },
    { key: 'festive', name: 'Festive', blurb: 'Warm saffron header for Diwali, BFCM and launches.', tags: ['corner', 'seasonal'],
      values: { layout: 'corner', accent: '#c2410c', bg: '#fffaf5', text: '#3b1a0b', header: 'gradient', radius: 18, show_bell: false, title: 'The festive sale is coming', message: 'Be first to know when the biggest offers of the season go live.', badge_text: 'Subscribers shop first' } },
    { key: 'luxe', name: 'Luxe', blurb: 'Black and soft gold, quiet type. Jewellery, beauty, decor.', tags: ['center', 'dark'],
      values: { layout: 'center', accent: '#c8a96a', bg: '#0c0c0c', text: '#f3efe6', header: 'none', radius: 6, show_bell: false, title: 'Private previews', message: 'New collections and members-only prices, before anyone else.', badge_text: '', allow_text: 'Join the list', later_text: 'Not now' } },
    { key: 'fresh', name: 'Fresh', blurb: 'Soft sage, bottom-left. Food, wellness, kids.', tags: ['corner', 'light'],
      values: { layout: 'corner', position: 'left', accent: '#1f6f50', bg: '#f5f9f6', text: '#123528', header: 'none', radius: 20, show_bell: false, title: 'Never miss a restock', message: 'One tap and we tell you the moment your favourites are back.', badge_text: 'Early access to new drops' } },
];
const LEAD_PRESETS = [
    { key: 'unlock', name: 'Unlock offers sheet', blurb: 'Full-screen sheet on phones: ribbon, big logo, one field, one button.', tags: ['sheet', 'mobile'],
      values: { layout: 'sheet', accent: '#111111', bg: '#ffffff', text: '#111111', radius: 22, ribbon_text: 'Up to 60% off for members', title: 'Unlock members-only offers', message: '', button_text: 'Reveal my offer' } },
    { key: 'offer_center', name: 'Centered offer', blurb: 'Dimmed page, logo, the offer, one field and a button.', tags: ['center'],
      values: { layout: 'center', accent: '#3730a3', bg: '#ffffff', text: '#111827', radius: 22, ribbon_text: '', title: '10% off your first order', message: 'Enter your number and we send the code right away.', button_text: 'Send my code' } },
    { key: 'offer_corner', name: 'Corner card', blurb: 'Small bottom-right card with the field. The least intrusive.', tags: ['corner'],
      values: { layout: 'corner', accent: '#111111', bg: '#ffffff', text: '#111111', radius: 18, ribbon_text: '', title: 'Want 10% off?', message: 'Leave your number for the code and early access to sales.', button_text: 'Get my code' } },
    { key: 'offer_bar', name: 'Top bar', blurb: 'One line at the top: offer, field, button.', tags: ['topbar'],
      values: { layout: 'topbar', accent: '#ffffff', bg: '#111111', text: '#fafaf9', radius: 0, ribbon_text: '', title: '10% off your first order', message: '', button_text: 'Get code' } },
    // v3: glass designs share one shell (blurred page, brand logo, headline, white card, "Secured by Retner").
    { key: 'glass_login', name: 'Glass login', blurb: 'Blurred page behind a glass panel: your logo, the offer, then a clean sign-up card.', tags: ['glass', 'login', 'new'],
      values: { layout: 'glass', game: 'form', accent: '#1f1a1c', bg: '#ffffff', text: '#1f1a1c', radius: 24, ribbon_text: '', title: "You've got 10% off", message: 'To claim, login now!',
          card_title: 'Sign Up / Login', card_message: "Unlock deals you won't want to miss!", button_text: 'Get Started', consent_template: 'wa_sms',
          reward_type: 'percent', reward_value: 10, success_title: '10% off unlocked', success_message: 'Applied automatically at checkout', success_button: 'Continue shopping' } },
    { key: 'glass_spin', name: 'Spin the wheel', blurb: 'Glass panel with a prize wheel. Every spin wins; you set the prizes and odds.', tags: ['glass', 'game', 'new'],
      values: { layout: 'glass', game: 'spin', accent: '#1f1a1c', bg: '#ffffff', text: '#1f1a1c', radius: 24, ribbon_text: '', title: 'Spin to win', message: 'Every spin wins something',
          card_title: '', card_message: '', button_text: 'Spin the wheel', consent_template: 'wa_sms', success_title: 'You won', success_message: 'Your code is ready', success_button: 'Use it now' } },
    { key: 'glass_scratch', name: 'Scratch card', blurb: 'Glass panel with a card to scratch. A surprise offer, then save it with a number.', tags: ['glass', 'game', 'new'],
      values: { layout: 'glass', game: 'scratch', accent: '#1f1a1c', bg: '#ffffff', text: '#1f1a1c', radius: 24, ribbon_text: '', title: 'Scratch & win', message: 'A surprise offer is hiding below',
          card_title: 'Enter your number to save the offer', card_message: '', button_text: 'Save my offer', consent_template: 'wa_sms',
          reward_type: 'percent', reward_value: 15, success_title: '15% off saved', success_message: 'Applied automatically at checkout', success_button: 'Continue shopping' } },
];

const byKey = (list, key) => list.find((p) => p.key === key) || null;
const color = (v, d) => (HEX.test(String(v || '')) ? String(v).toLowerCase() : d);
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
const bool = (v, d) => (v === undefined ? d : !!v && v !== 'false');
const str = (i, k, b, n, fallback) => (i[k] !== undefined ? (clamp(i[k], n) || fallback || '') : b[k]);
const url = (i, k, b) => (i[k] !== undefined ? (/^https:\/\/.{3,490}$/.test(String(i[k] || '')) ? String(i[k]) : '') : b[k]);
const oneOf = (list, v, d) => (list.indexOf(v) !== -1 ? v : d);

function normalizeBrand(input, base) {
    const i = input && typeof input === 'object' ? input : {};
    const b = Object.assign({}, BRAND_DEFAULTS, base || {});
    return {
        logo_url: url(i, 'logo_url', b), accent: color(i.accent, b.accent),
        font: oneOf(['inter', 'store'], i.font, b.font), bg_style: oneOf(['glass', 'image', 'solid'], i.bg_style, b.bg_style),
        bg_image_url: url(i, 'bg_image_url', b),
    };
}

function normalizeIcon(input, base) {
    const i = input && typeof input === 'object' ? input : {};
    const b = Object.assign({}, ICON_DEFAULTS, base || {});
    return {
        enabled: bool(i.enabled, b.enabled), placement: oneOf(['replace', 'beside', 'floating'], i.placement, b.placement),
        color: color(i.color, b.color), tooltip: str(i, 'tooltip', b, 40), tooltip_days: num(i.tooltip_days, b.tooltip_days, 1, 60),
    };
}

// Wheel prizes: 2–8 slices, each with a label, what it gives and a relative weight
// (the odds). The winning slice is always chosen on the server (see rewards.js).
function normalizePrizes(input, base) {
    const src = Array.isArray(input) ? input : (Array.isArray(base) ? base : DEFAULT_PRIZES);
    const out = src.slice(0, 8).map((p) => {
        const o = p && typeof p === 'object' ? p : {};
        const type = oneOf(REWARD_TYPES, o.type, 'percent');
        const value = type === 'percent' ? num(o.value, 10, 1, 90) : (type === 'fixed' ? num(o.value, 100, 1, 100000) : 0);
        return { label: clamp(o.label, 14) || (type === 'percent' ? value + '% OFF' : 'PRIZE'), type, value, weight: num(o.weight, 10, 0, 1000) };
    }).filter((p) => p.label);
    if (out.length < 2 || !out.some((p) => p.weight > 0)) return DEFAULT_PRIZES.map((p) => Object.assign({}, p));
    return out;
}

// The consent line and the channels it grants. Older rows have free text in
// consent_text and no template: they become 'custom'.
function consentOf(i, b) {
    const template = i.consent_template !== undefined ? (CONSENT_TEMPLATES[i.consent_template] || i.consent_template === 'custom' ? i.consent_template : b.consent_template) : b.consent_template;
    if (template !== 'custom' && CONSENT_TEMPLATES[template]) {
        return { consent_template: template, consent_text: CONSENT_TEMPLATES[template].text, consent_channels: CONSENT_TEMPLATES[template].channels.slice(), consent_needs_review: false };
    }
    const text = str(i, 'consent_text', b, 120);
    // The merchant ticks the channels their own wording covers.
    const pick = (list) => [...new Set((Array.isArray(list) ? list : []).filter((c) => ['whatsapp', 'sms', 'email'].includes(c)))];
    if (i.consent_channels_confirmed === true && pick(i.consent_channels).length) {
        return { consent_template: 'custom', consent_text: text, consent_channels: pick(i.consent_channels), consent_needs_review: false };
    }
    if (b.consent_template === 'custom' && b.consent_needs_review === false && pick(b.consent_channels).length && text === b.consent_text) {
        return { consent_template: 'custom', consent_text: text, consent_channels: pick(b.consent_channels), consent_needs_review: false };
    }
    return { consent_template: 'custom', consent_text: text, consent_channels: ['whatsapp', 'sms'], consent_needs_review: true };
}

// A saved own wording whose channels the merchant confirmed stays confirmed when the row is read back
// (without this, every read turned it into "needs review" with WhatsApp + SMS, whatever was ticked).
function savedConsent(l) {
    return l && l.consent_template === 'custom' && l.consent_needs_review === false
        ? { consent_template: 'custom', consent_text: l.consent_text, consent_channels: l.consent_channels, consent_needs_review: false } : undefined;
}

function normalizePush(input, base) {
    const i = input && typeof input === 'object' ? input : {};
    const b = Object.assign({}, PUSH_DEFAULTS, base || {});
    const out = {
        enabled: bool(i.enabled, b.enabled),
        preset: byKey(PUSH_PRESETS, i.preset) ? i.preset : (byKey(PUSH_PRESETS, b.preset) ? b.preset : 'clean'),
        layout: ['corner', 'center', 'topbar'].indexOf(i.layout) !== -1 ? i.layout : (['corner', 'center', 'topbar'].indexOf(b.layout) !== -1 ? b.layout : 'corner'),
        position: POSITIONS.indexOf(i.position) !== -1 ? i.position : b.position,
        accent: color(i.accent, b.accent), bg: color(i.bg, b.bg), text: color(i.text, b.text),
        header: ['band', 'gradient', 'none'].indexOf(i.header) !== -1 ? i.header : b.header, radius: num(i.radius, b.radius, 0, 32),
        title: str(i, 'title', b, 60, PUSH_DEFAULTS.title), message: str(i, 'message', b, 160), allow_text: str(i, 'allow_text', b, 30, PUSH_DEFAULTS.allow_text), later_text: str(i, 'later_text', b, 20, PUSH_DEFAULTS.later_text), badge_text: str(i, 'badge_text', b, 60),
        show_bell: bool(i.show_bell, b.show_bell), show_brand: bool(i.show_brand, b.show_brand), delay: num(i.delay, b.delay, 0, 60), later_days: num(i.later_days, b.later_days, 0, 30), logo_url: url(i, 'logo_url', b),
        hide_mobile: bool(i.hide_mobile, b.hide_mobile), // subscribe popup only; the lead popup keeps its own rules
        mobile_layout: ['sheet', 'topbar'].indexOf(i.mobile_layout) !== -1 ? i.mobile_layout : (b.mobile_layout === 'topbar' ? 'topbar' : 'sheet'),
        mobile_text: str(i, 'mobile_text', b, 70, PUSH_DEFAULTS.mobile_text), mobile_button: str(i, 'mobile_button', b, 14, PUSH_DEFAULTS.mobile_button),
        ribbon_text: str(i, 'ribbon_text', b, 40), fine_print: str(i, 'fine_print', b, 90), success_title: str(i, 'success_title', b, 50), success_message: str(i, 'success_message', b, 120), success_button: str(i, 'success_button', b, 24, PUSH_DEFAULTS.success_button),
    };
    return out;
}

function normalizeLead(input, base) {
    const i = input && typeof input === 'object' ? input : {};
    const b = Object.assign({}, LEAD_DEFAULTS, base || {});
    const rewardType = oneOf(REWARD_TYPES, i.reward_type, b.reward_type);
    const out = {
        enabled: bool(i.enabled, b.enabled),
        preset: byKey(LEAD_PRESETS, i.preset) ? i.preset : (byKey(LEAD_PRESETS, b.preset) ? b.preset : 'unlock'),
        layout: LAYOUTS.indexOf(i.layout) !== -1 ? i.layout : b.layout, position: POSITIONS.indexOf(i.position) !== -1 ? i.position : b.position,
        accent: color(i.accent, b.accent), bg: color(i.bg, b.bg), text: color(i.text, b.text), radius: num(i.radius, b.radius, 0, 32), logo_url: url(i, 'logo_url', b),
        ribbon_text: str(i, 'ribbon_text', b, 40), title: str(i, 'title', b, 60, LEAD_DEFAULTS.title), message: str(i, 'message', b, 160),
        button_text: str(i, 'button_text', b, 30, LEAD_DEFAULTS.button_text), skip_text: str(i, 'skip_text', b, 20, LEAD_DEFAULTS.skip_text),
        collect: ['phone', 'email', 'either'].indexOf(i.collect) !== -1 ? i.collect : b.collect, required: bool(i.required, b.required),
        country: /^[A-Za-z]{2}$/.test(String(i.country || '')) ? String(i.country).toUpperCase() : b.country,
        reward_code: i.reward_code !== undefined ? clamp(i.reward_code, 40).toUpperCase() : b.reward_code,
        success_title: str(i, 'success_title', b, 50), success_message: str(i, 'success_message', b, 120), success_button: str(i, 'success_button', b, 24, LEAD_DEFAULTS.success_button),
        trigger: oneOf(LEAD_TRIGGERS, i.trigger, b.trigger), delay: num(i.delay, b.delay, 0, 120),
        later_days: num(i.later_days, b.later_days, 0, 30), max_shows: num(i.max_shows, b.max_shows, 1, 20), pages: ['all', 'product', 'cart', 'product_cart'].indexOf(i.pages) !== -1 ? i.pages : b.pages,
        show_brand: bool(i.show_brand, b.show_brand),
        // v3
        card_title: str(i, 'card_title', b, 50), card_message: str(i, 'card_message', b, 100),
        game: oneOf(GAMES, i.game, b.game), prizes: normalizePrizes(i.prizes, b.prizes),
        reward_mode: oneOf(['static', 'unique'], i.reward_mode, b.reward_mode), reward_type: rewardType,
        reward_value: rewardType === 'percent' ? num(i.reward_value, b.reward_value, 1, 90) : (rewardType === 'fixed' ? num(i.reward_value, b.reward_value, 1, 100000) : 0),
        reward_expiry_days: num(i.reward_expiry_days, b.reward_expiry_days, 1, 90), reward_min_order: num(i.reward_min_order, b.reward_min_order, 0, 1000000),
        reward_monthly_budget: num(i.reward_monthly_budget, b.reward_monthly_budget, 1, 100000),
        reward_prefix: i.reward_prefix !== undefined ? clamp(i.reward_prefix, 10).toUpperCase().replace(/[^A-Z0-9]/g, '') : b.reward_prefix,
    };
    // The consent box is never pre-ticked: no setting for that exists on purpose.
    return Object.assign(out, consentOf(i, b));
}

// v2 → v3: the brand kit starts from the push popup's logo and the lead accent.
function migrate(saved) {
    if (!saved || typeof saved !== 'object') return null;
    if (saved.v === 3 && saved.push) {
        return { brand: normalizeBrand(saved.brand || {}), push: normalizePush(saved.push), lead: normalizeLead(saved.lead || {}, savedConsent(saved.lead)), icon: normalizeIcon(saved.icon || {}), smart: smartPopups.normalize(saved.smart) };
    }
    let push, lead;
    if (saved.v === 2 && saved.push) { push = normalizePush(saved.push); lead = normalizeLead(legacyLead(saved.lead)); }
    else {
        // Older rows: one flat object (v1). "collect" on it becomes a lead popup.
        push = normalizePush(saved);
        if (saved.layout === 'sheet') { push.layout = 'center'; push.preset = 'soft'; }
        lead = normalizeLead({});
        if (saved.collect && saved.collect !== 'none') {
            lead = normalizeLead({ enabled: true, collect: saved.collect, required: saved.collect_required, consent_text: saved.consent_text, consent_template: saved.consent_text ? 'custom' : undefined, country: saved.country, reward_code: saved.reward_code,
                layout: saved.layout === 'sheet' ? 'sheet' : (saved.layout === 'topbar' ? 'topbar' : 'center'), accent: saved.accent, bg: saved.bg, text: saved.text, radius: saved.radius, logo_url: saved.logo_url,
                ribbon_text: saved.ribbon_text, title: saved.title, message: saved.message, button_text: saved.allow_text, success_title: saved.success_title, success_message: saved.success_message, success_button: saved.success_button });
        }
    }
    const brand = normalizeBrand({ logo_url: push.logo_url || lead.logo_url || '', accent: lead.enabled ? lead.accent : push.accent });
    return { brand, push, lead, icon: normalizeIcon({}), smart: smartPopups.normalize({}) };
}

function applyPreset(kind, key, current) {
    const list = kind === 'lead' ? LEAD_PRESETS : PUSH_PRESETS;
    const p = byKey(list, key);
    if (!p) throw Object.assign(new Error('Unknown design'), { status: 400 });
    const keep = {};
    if (current) {
        ['logo_url', 'delay', 'later_days', 'show_brand', 'enabled', 'hide_mobile', 'mobile_layout', 'mobile_text', 'mobile_button'].forEach((k) => { if (current[k] !== undefined) keep[k] = current[k]; });
        if (kind === 'lead') {
            ['collect', 'required', 'country', 'reward_code', 'trigger', 'max_shows', 'pages', 'prizes', 'reward_mode', 'reward_expiry_days', 'reward_min_order', 'reward_monthly_budget', 'reward_prefix']
                .forEach((k) => { if (current[k] !== undefined) keep[k] = current[k]; });
            // Consent wording is a legal choice, not a look: a design switch never changes it.
            if (current.consent_template === 'custom') { keep.consent_template = 'custom'; keep.consent_text = current.consent_text; }
            else if (current.consent_template) keep.consent_template = current.consent_template;
        }
    }
    const defaults = kind === 'lead' ? LEAD_DEFAULTS : PUSH_DEFAULTS;
    return (kind === 'lead' ? normalizeLead : normalizePush)(Object.assign({}, defaults, p.values, { preset: p.key }, keep));
}

let columnReady = null;
function ensureColumn(db) {
    if (!columnReady) columnReady = db.query('ALTER TABLE stores ADD COLUMN IF NOT EXISTS popup_settings JSONB').catch((e) => { columnReady = null; throw e; });
    return columnReady;
}

async function get(db, storeId) {
    await ensureColumn(db);
    const { rows } = await db.query('SELECT popup_settings, logo_url FROM stores WHERE store_id = $1', [storeId]);
    const row = rows[0] || {};
    let saved = row.popup_settings;
    if (typeof saved === 'string') { try { saved = JSON.parse(saved); } catch { saved = null; } }
    const m = migrate(saved);
    const push = m ? m.push : normalizePush({ logo_url: row.logo_url || '' });
    const lead = m ? m.lead : normalizeLead({});
    const brand = m ? m.brand : normalizeBrand({ logo_url: row.logo_url && /^https:\/\//.test(row.logo_url) ? row.logo_url : '' });
    const icon = m ? m.icon : normalizeIcon({});
    const smart = m ? m.smart : smartPopups.normalize({});
    return { brand, push, lead, icon, smart, saved: !!m, version: saved && saved.v ? saved.v : null, store_logo: row.logo_url || '' };
}

// input: { brand }, { push }, { lead }, { icon }, { smart } (see smart-popups.js) and/or { apply_preset: { kind, key } } (or legacy flat push fields).
async function save(db, storeId, input) {
    await ensureColumn(db);
    const cur = await get(db, storeId);
    const i = input && typeof input === 'object' ? input : {};
    let { brand, push, lead, icon, smart } = cur;
    if (i.apply_preset) {
        const ap = typeof i.apply_preset === 'string' ? { kind: 'push', key: i.apply_preset } : i.apply_preset;
        if (ap.kind === 'lead') lead = applyPreset('lead', String(ap.key), lead); else push = applyPreset('push', String(ap.key), push);
    }
    if (i.brand) brand = normalizeBrand(i.brand, brand);
    if (i.push) push = normalizePush(i.push, push);
    if (i.lead) lead = normalizeLead(i.lead, lead);
    if (i.icon) icon = normalizeIcon(i.icon, icon);
    if (i.smart) smart = smartPopups.normalize(i.smart, smart);
    if (!i.push && !i.lead && !i.brand && !i.icon && !i.apply_preset && (i.title !== undefined || i.layout !== undefined)) push = normalizePush(i, push); // legacy flat body
    const next = { v: 3, brand, push, lead, icon, smart };
    await db.query('UPDATE stores SET popup_settings = $2::jsonb WHERE store_id = $1', [storeId, JSON.stringify(next)]);
    return next;
}

// What the storefront needs (no merchant-only fields such as the reward budget).
function storefrontConfig(settings) {
    const s = settings || {};
    const lead = Object.assign({}, s.lead || {});
    delete lead.reward_monthly_budget; delete lead.reward_prefix; delete lead.consent_needs_review;
    // Odds stay on the server; the storefront only draws the slices.
    if (Array.isArray(lead.prizes)) lead.prizes = lead.prizes.map((p) => ({ label: p.label }));
    if (lead.reward_mode === 'unique') delete lead.reward_code;
    return { v: 3, brand: s.brand, push: s.push, lead, icon: s.icon, smart: smartPopups.storefront(s.smart, s.lead, s.brand) };
}

function publicPresets() {
    return {
        push: PUSH_PRESETS.map((p) => ({ key: p.key, name: p.name, blurb: p.blurb, tags: p.tags, settings: normalizePush(Object.assign({}, PUSH_DEFAULTS, p.values, { preset: p.key })) })),
        lead: LEAD_PRESETS.map((p) => ({ key: p.key, name: p.name, blurb: p.blurb, tags: p.tags, settings: normalizeLead(Object.assign({}, LEAD_DEFAULTS, p.values, { preset: p.key })) })),
    };
}

module.exports = {
    PUSH_DEFAULTS, LEAD_DEFAULTS, BRAND_DEFAULTS, ICON_DEFAULTS, PUSH_PRESETS, LEAD_PRESETS, LAYOUTS, GAMES, LEAD_TRIGGERS, CONSENT_TEMPLATES, CHANNELS, DEFAULT_PRIZES,
    normalizePush, normalizeLead, normalizeBrand, normalizeIcon, normalizePrizes, migrate, applyPreset, get, save, storefrontConfig, publicPresets, ensureColumn,
};
