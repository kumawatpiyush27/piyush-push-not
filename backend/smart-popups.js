'use strict';
// Smart popups: one small popup per hesitation ("concern"), shown on the storefront
// the moment the shopper's behaviour points to it (assets/retner-smart.js in the
// Shopify app decides that in the browser, from the same signals personas.js reads).
// A popup answers the concern and, where it makes sense, asks for a number.
//
// Saved inside stores.popup_settings as `smart`:
//   { enabled, max_per_visit, later_days, facts: {...}, rules: { <concern>: {...} } }
// Everything ships off. The texts may use {placeholders} filled from the store
// facts (delivery days, return days, rating, …); a line whose fact is missing is
// left out, and a popup with nothing left to say is not served at all, so a store
// never shows a promise nobody typed in.
//
// This is on-site only. What message a captured number gets is decided by the
// receiving platform (Retner): the lead goes out as `lead.captured` with the concern.

const CONCERNS = ['discount', 'delivery', 'trust', 'stock', 'cart_exit', 'returns', 'size', 'option', 'payment', 'info', 'help', 'not_found', 'compare', 'bulk'];

// Store facts. Text facts are placed as typed; yes/no facts become a fixed line.
// sample: shown only in the dashboard preview while the fact is empty; never sent to a store.
const FACTS = {
    delivery_days: { type: 'text', max: 20, label: 'Delivery time, in days', hint: 'e.g. 3–5', sample: '3–5' },
    free_shipping_above: { type: 'text', max: 20, label: 'Free delivery above', hint: 'e.g. ₹499', sample: '₹499' },
    cod: { type: 'bool', label: 'Cash on delivery is available', line: 'Cash on delivery available' },
    return_days: { type: 'text', max: 10, label: 'Return window, in days', hint: 'e.g. 7', sample: '7' },
    free_exchange: { type: 'bool', label: 'Exchange is free', line: 'Wrong size? Exchange is free' },
    rating: { type: 'text', max: 6, label: 'Average rating', hint: 'e.g. 4.8', sample: '4.8' },
    review_count: { type: 'text', max: 14, label: 'Number of reviews', hint: 'e.g. 2,300', sample: '2,300' },
    customers: { type: 'text', max: 14, label: 'Number of customers', hint: 'e.g. 12,000+', sample: '12,000+' },
    review_quote: { type: 'text', max: 110, label: 'One short review', hint: 'A real line from a customer', sample: 'Lovely quality and it came on time' },
    payment_methods: { type: 'text', max: 60, label: 'Ways to pay', hint: 'e.g. UPI, cards and EMI', sample: 'UPI, cards and EMI' },
};
const FACT_KEYS = Object.keys(FACTS);

// persona: the personas.js key this concern matches (same behaviour, read live).
// when: everything that makes it open, in the merchant's words (retner-smart.js holds the rules).
// flow: the usual trigger in three or four words, for the card. ask: asks for a number by default.
const CATALOGUE = {
    discount: { label: 'Wants a discount', persona: 'price_sensitive', ask: true, flow: 'Looks for an offer',
        when: 'Typed a coupon code, opened the offers or an offers page, searched for a coupon or a sale, sorted by lowest price, copied a price or a code, opened the cart three times, took items out of the cart, or came from a coupon site.',
        title: 'A special offer for you', lines: ['Leave your number and we send our best offer on WhatsApp.'], button: 'Send my offer', field_label: '' },
    delivery: { label: 'Worried about delivery', persona: 'shipping_concern', ask: true, flow: 'Checks delivery',
        when: 'Checked a pincode, opened the delivery details on a product, opened your shipping page or policy, searched for delivery, found that the pincode is not served, or closed the checkout at the address step. A store without a pincode checker is covered by the other signs.',
        title: 'Delivered in {delivery_days} days', fallback_title: 'Delivery details', lines: ['Free delivery above {free_shipping_above}', '{cod}'], button: 'Keep me updated', field_label: 'Get delivery updates on WhatsApp' },
    trust: { label: 'Needs proof to trust', persona: 'trust_seeker', ask: true, flow: 'Reads the reviews',
        when: 'Read the reviews for 8 seconds or more, opened your About, reviews or certificates pages, went to your social page, or searched for “original”, “genuine” or “reviews”.',
        title: 'Trusted by {customers} customers', fallback_title: 'Shop with confidence', lines: ['Rated {rating} by {review_count} shoppers', '“{review_quote}”'], button: 'Continue', field_label: 'Get order updates and offers on WhatsApp' },
    stock: { label: 'Wanted item is sold out', persona: 'stock_blocked', ask: true, flow: 'Sees sold out',
        when: 'Saw a sold-out product, tapped “Notify me”, or searched for “back in stock”.',
        title: 'This one is sold out', lines: ['Leave your number and we tell you on WhatsApp the moment it is back.'], button: 'Notify me', field_label: '' },
    cart_exit: { label: 'Leaving with items in the cart', persona: null, ask: true, flow: 'Leaves with a cart',
        when: 'Has items in the cart and is about to leave: moved to close the tab, scrolled up fast on a phone, went quiet for 30 seconds, closed the checkout, or came back from checkout.',
        title: 'Your cart is waiting', lines: ['Leave your number and we send your cart link on WhatsApp.'], button: 'Send my cart link', field_label: '' },
    returns: { label: 'Worried about returns', persona: 'returns_concern', ask: false, flow: 'Opens returns info',
        when: 'Opened the return details on a product, opened your returns or refund page, or searched for returns, refund, exchange or warranty.',
        title: 'Easy {return_days}-day returns', fallback_title: 'Returns made easy', lines: ['{free_exchange}'], button: 'Got it', field_label: 'Get return help on WhatsApp' },
    size: { label: 'Unsure about size', persona: 'size_unsure', ask: true, flow: 'Opens the size chart',
        when: 'Opened the size chart or your size guide page, switched size three times, or searched for the size guide.',
        title: 'Not sure about the size?', lines: ['Leave your number and we help you pick on WhatsApp.', '{free_exchange}'], button: 'Help me pick', field_label: '' },
    option: { label: 'Cannot pick an option', persona: 'variant_undecided', ask: true, flow: 'Keeps switching options',
        when: 'Changed the colour, flavour or pack five times or more. Two options of one product in the cart, or an item taken out and added again, count towards it.',
        title: 'Need help choosing?', lines: ['Leave your number and we suggest the right one on WhatsApp.'], button: 'Help me choose', field_label: '' },
    payment: { label: 'Payment hesitation', persona: 'payment_concern', ask: false, flow: 'Opens payment options',
        when: 'Opened the payment options (COD, EMI, pay later) or your payment page, searched for COD or EMI, or closed the checkout at the payment step.',
        title: 'Pay the way you like', lines: ['{cod}', '{payment_methods}'], button: 'Got it', field_label: 'Get payment help on WhatsApp' },
    info: { label: 'Needs product information', persona: 'product_doubt', ask: true, flow: 'Studies the product',
        when: 'Studied a product without adding it: a mix of opening its details, reading them for a while, going through the photos or the video, staying a minute and a half, or coming back to it a third time. Also: opened the FAQs or searched a question.',
        title: 'Have a question about this product?', lines: ['Leave your number and we answer on WhatsApp.'], button: 'Ask us', field_label: '' },
    help: { label: 'Looking for help', persona: 'support_seeker', ask: true, flow: 'Looks for help',
        when: 'Tapped a phone or email link, opened the contact page, searched for customer care, or kept clicking something that did not respond. Someone who opened your chat or WhatsApp is already talking to you and is left alone.',
        title: 'Have a question?', lines: ['Leave your number and we get back to you on WhatsApp.'], button: 'Ask us', field_label: '' },
    not_found: { label: 'Could not find it', persona: 'search_frustrated', ask: true, flow: 'Search finds nothing',
        when: 'Searched and got no results, searched twice without opening a product, or landed on a page that does not exist.',
        title: 'Could not find it?', lines: ['Leave your number and we send you the closest products on WhatsApp.'], button: 'Send it to me', field_label: '' },
    compare: { label: 'Comparing options', persona: 'comparison_shopper', ask: false, flow: 'Compares products',
        when: 'Went back and forth between products, opened four or more products, used the compare tool, copied the product name or price, kept switching tabs, or searched “vs” or “compare”.',
        title: 'Why shop with us', lines: ['Rated {rating} by {review_count} shoppers', 'Easy {return_days}-day returns', 'Delivered in {delivery_days} days'], button: 'Got it', field_label: 'Get our best offer on WhatsApp' },
    bulk: { label: 'Bulk buyer', persona: 'bulk_buyer', ask: true, flow: 'Buys in quantity',
        when: 'Raised the quantity to four or more, has six or more items in the cart, opened your bulk or wholesale page, or searched for bulk or wholesale.',
        title: 'Buying in bulk?', lines: ['Leave your number for bulk prices. Our team will call you.'], button: 'Get bulk price', field_label: '' },
};
// persona (personas.js) -> the popup that answers it. Personas about how someone shops
// (researching, ready to buy, browsing, gift, returning customer) have no popup of their own.
const BY_PERSONA = {};
for (const k of CONCERNS) if (CATALOGUE[k].persona) BY_PERSONA[CATALOGUE[k].persona] = k;

// What set a popup off (the `trigger` of popup_shown), as the dashboard says it.
const TRIGGERS = {
    pincode_checked: 'checked a pincode', pincode_unserviceable: 'their pincode is not served', shipping_info_opened: 'opened the delivery details', read_delivery: 'read the delivery details',
    coupon_tried: 'tried a coupon code', coupon_failed: 'a coupon code did not work', offers_opened: 'opened the offers', cart_emptied: 'emptied the cart', cart_viewed: 'opened the cart three times',
    cart_trimmed: 'took items out of the cart', sorted_by_price: 'sorted by lowest price', filtered_by_price: 'filtered by price', offer_collection: 'browsed an offers collection', deal_site: 'came from a coupon site', read_offers: 'read the offers',
    reviews_read: 'read the reviews', review_interaction: 'dug through the reviews', social_checked: 'went to the social page', info_opened: 'opened product details',
    returns_info_opened: 'opened the return details', read_returns: 'read the return details', size_chart_opened: 'opened the size chart', read_size: 'read the size details', variant_switched: 'kept changing the option',
    two_options_in_cart: 'put two options in the cart', added_again: 'took an item out and added it again', payment_info_opened: 'opened the payment options', checkout_closed: 'closed the checkout',
    sold_out_seen: 'found it sold out', notify_me_clicked: 'tapped “Notify me”', search_no_results: 'a search found nothing', searched_again: 'searched twice without opening a product', searched: 'searched the store for it',
    compare_used: 'used the compare tool', back_and_forth: 'went back and forth between products', many_products: 'opened several products', tab_switching: 'kept switching tabs', text_copied: 'copied text from the page',
    quantity_raised: 'raised the quantity', large_quantity: 'added four or more of one item', large_cart: 'six or more items in the cart', bulk_collection: 'browsed a bulk collection',
    contact_tapped: 'tapped a contact link', rage_click: 'clicked again and again', dead_click: 'clicked something that did nothing', page: 'opened a store page about it',
    gallery_browsed: 'went through the photos', video_played: 'watched the product video', read_details: 'read the product details', long_look: 'stayed long on the product', viewed_again: 'came back to the product a third time',
    exit_intent: 'was about to leave', scrolled_up_fast: 'was about to leave', went_idle: 'went quiet on the page', checkout_returned: 'came back from checkout', returning: 'came back to the store', api: 'opened by the theme',
};
const POPUP_NAMES = { push: 'Notification popup', lead: 'Lead popup', login: 'Shopper login' };

const DEFAULTS = { enabled: false, max_per_visit: 2, later_days: 7 };
const MAX_LINES = 3;
const MAX_IMAGES = 5;

const clamp = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const bool = (v, d) => (v === undefined ? d : !!v && v !== 'false');
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const linesOf = (v, d) => (Array.isArray(v) ? v.map((x) => clamp(x, 90)).filter(Boolean).slice(0, MAX_LINES) : d);
// Pictures of a popup: public https links only (an upload gives one). One shows as a picture, several slide.
const IMAGE_URL = /^https:\/\/[^\s"'<>\\]{3,490}$/;
const imagesOf = (v, d) => (Array.isArray(v) ? v.map((x) => String(x == null ? '' : x).trim()).filter((x, i, a) => IMAGE_URL.test(x) && a.indexOf(x) === i).slice(0, MAX_IMAGES) : d);

function ruleDefaults(key) {
    const c = CATALOGUE[key];
    return { enabled: false, ask: c.ask, title: c.title, lines: c.lines.slice(), button: c.button, field_label: c.field_label, give_code: false,
        ab: false, title_b: '', lines_b: [], button_b: '', images: [], image_fit: 'cover' };
}

function normalizeFacts(input, base) {
    const i = obj(input), b = obj(base), out = {};
    for (const k of FACT_KEYS) {
        const f = FACTS[k];
        if (f.type === 'bool') out[k] = bool(i[k], !!b[k]);
        else out[k] = i[k] !== undefined ? clamp(i[k], f.max) : clamp(b[k], f.max);
    }
    return out;
}

function normalizeRule(key, input, base) {
    const i = obj(input), b = Object.assign(ruleDefaults(key), obj(base));
    const text = (k, n, fallback) => (i[k] !== undefined ? (clamp(i[k], n) || fallback || '') : b[k]);
    return {
        enabled: bool(i.enabled, b.enabled), ask: bool(i.ask, b.ask),
        title: text('title', 60, CATALOGUE[key].title), lines: linesOf(i.lines, linesOf(b.lines, [])), button: text('button', 30, CATALOGUE[key].button),
        field_label: text('field_label', 60), give_code: bool(i.give_code, b.give_code),
        ab: bool(i.ab, b.ab), title_b: text('title_b', 60), lines_b: linesOf(i.lines_b, linesOf(b.lines_b, [])), button_b: text('button_b', 30),
        images: imagesOf(i.images, imagesOf(b.images, [])), image_fit: (i.image_fit !== undefined ? i.image_fit : b.image_fit) === 'contain' ? 'contain' : 'cover',
    };
}

// input may hold only what changed: { enabled }, { facts: {...} }, { rules: { delivery: { enabled: true } } }.
function normalize(input, base) {
    const i = obj(input), b = obj(base);
    const rules = {};
    for (const k of CONCERNS) rules[k] = normalizeRule(k, obj(i.rules)[k], obj(b.rules)[k]);
    return {
        enabled: bool(i.enabled, b.enabled === undefined ? DEFAULTS.enabled : !!b.enabled),
        max_per_visit: num(i.max_per_visit, num(b.max_per_visit, DEFAULTS.max_per_visit, 1, 5), 1, 5),
        later_days: num(i.later_days, num(b.later_days, DEFAULTS.later_days, 0, 60), 0, 60),
        facts: normalizeFacts(i.facts, b.facts), rules,
    };
}

// Fills {placeholders}. null when a fact the text needs is missing (or it ends up empty).
function fill(text, facts) {
    let missing = false;
    const out = String(text || '').replace(/\{([a-z_]+)\}/g, (m, k) => {
        const f = FACTS[k];
        const v = f ? (f.type === 'bool' ? (facts[k] ? f.line : '') : String(facts[k] || '')) : '';
        if (!v) missing = true;
        return v;
    }).replace(/\s+/g, ' ').trim();
    return missing || !out ? null : out;
}
function needs(text) { const out = []; String(text || '').replace(/\{([a-z_]+)\}/g, (m, k) => { if (FACTS[k] && out.indexOf(k) === -1) out.push(k); return m; }); return out; }

// One text set as shoppers get it: { title, lines, button, field_label } or null when nothing is left to say.
function variant(key, rule, facts, which) {
    const b = which === 'b';
    const src = b ? (rule.title_b || rule.title) : rule.title;
    const own = fill(src, facts);
    const title = own || fill(CATALOGUE[key].fallback_title || CATALOGUE[key].label, facts);
    const lines = (b && rule.lines_b.length ? rule.lines_b : rule.lines).map((l) => fill(l, facts)).filter(Boolean);
    // With no line left, the popup is worth showing only when its own title still stands
    // and it either asks for a number or carries a fact itself ("Easy 7-day returns").
    if (!title || (!lines.length && (!own || !(rule.ask || needs(src).length)))) return null;
    return { title, lines, button: (b && rule.button_b) || rule.button, field_label: fill(rule.field_label, facts) || '' };
}

// For the dashboard: can this rule go live, and which facts would complete it?
function readiness(key, rule, facts) {
    const v = variant(key, rule, facts, 'a');
    const wanted = [rule.title].concat(rule.lines).reduce((acc, t) => acc.concat(needs(t)), []);
    const missing = [...new Set(wanted)].filter((k) => !(FACTS[k].type === 'bool' ? facts[k] : String(facts[k] || '')));
    return { ready: !!v, missing, preview: v };
}

const canGiveCode = (lead) => !!(lead && lead.reward_type && lead.reward_type !== 'none' && (lead.reward_mode === 'unique' || lead.reward_code));

// What the storefront gets: only rules that are on and have something to say.
function storefront(smart, lead, brand) {
    const s = normalize(smart);
    if (!s.enabled) return { enabled: false };
    const rules = {};
    for (const k of CONCERNS) {
        const r = s.rules[k];
        if (!r.enabled) continue;
        const a = variant(k, r, s.facts, 'a');
        if (!a) continue;
        const out = { ask: r.ask, code: !!(r.ask && r.give_code && canGiveCode(lead)), a };
        if (r.ab) { const b = variant(k, r, s.facts, 'b'); if (b && (b.title !== a.title || b.button !== a.button || b.lines.join('|') !== a.lines.join('|'))) out.b = b; }
        if (r.images.length) { out.images = r.images; if (r.image_fit === 'contain') out.fit = 'contain'; }
        rules[k] = out;
    }
    if (!Object.keys(rules).length) return { enabled: false };
    const l = lead || {};
    return {
        enabled: true, max_per_visit: s.max_per_visit, later_days: s.later_days, rules,
        consent_text: l.consent_text || '', country: l.country || 'IN', show_brand: l.show_brand !== false,
        accent: (brand && brand.accent) || l.accent || '#111111', font: (brand && brand.font) || 'inter',
    };
}

function catalogue() {
    return {
        concerns: CONCERNS.map((k) => ({ key: k, label: CATALOGUE[k].label, fallback_title: CATALOGUE[k].fallback_title || CATALOGUE[k].label, when: CATALOGUE[k].when, flow: CATALOGUE[k].flow, persona: CATALOGUE[k].persona, defaults: ruleDefaults(k) })),
        facts: FACT_KEYS.map((k) => ({ key: k, type: FACTS[k].type, label: FACTS[k].label, hint: FACTS[k].hint || '', max: FACTS[k].max || 0, line: FACTS[k].line || '', sample: FACTS[k].sample || '' })),
    };
}

// ------------------------------------------------------------ results
// Popup events of the smart popups plus orders, oldest first.
const Q_EVENTS = `SELECT vid, type, props, ts FROM push_events WHERE store_id = $1 AND ts >= $2
    AND (type = 'order_placed' OR (type IN ('popup_shown', 'popup_closed', 'popup_submitted') AND props->>'popup' = 'smart'))
    ORDER BY ts ASC LIMIT 50000`;
const ORDER_WINDOW_MS = 7 * 86400e3;   // an order counts for a popup seen up to 7 days before it

// rows: [{ vid, type, props, ts }] oldest first. An order is counted once, for the last smart popup that visitor saw before it.
function tally(rows) {
    const blank = () => ({ shown: 0, closed: 0, numbers: 0, orders: 0, a: { shown: 0, numbers: 0, orders: 0 }, b: { shown: 0, numbers: 0, orders: 0 } });
    const by = {};
    for (const k of CONCERNS) by[k] = blank();
    const last = new Map();   // vid -> { concern, variant, t }
    for (const r of Array.isArray(rows) ? rows : []) {
        let p = r.props;
        if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = {}; } }
        p = obj(p);
        const t = new Date(r.ts).getTime();
        if (r.type === 'order_placed') {
            const seen = last.get(r.vid);
            if (seen && t - seen.t <= ORDER_WINDOW_MS) { by[seen.concern].orders++; by[seen.concern][seen.variant].orders++; last.delete(r.vid); }
            continue;
        }
        if (CONCERNS.indexOf(p.concern) === -1) continue;   // the name comes from the browser: only our own keys ("__proto__" would reach Object.prototype)
        const c = by[p.concern];
        const v = p.variant === 'b' ? 'b' : 'a';
        if (r.type === 'popup_shown') { c.shown++; c[v].shown++; last.set(r.vid, { concern: p.concern, variant: v, t }); }
        else if (r.type === 'popup_closed') c.closed++;
        else if (r.type === 'popup_submitted') { c.numbers++; c[v].numbers++; }
    }
    const total = blank();
    for (const k of CONCERNS) { total.shown += by[k].shown; total.closed += by[k].closed; total.numbers += by[k].numbers; total.orders += by[k].orders; }
    return { by, total: { shown: total.shown, closed: total.closed, numbers: total.numbers, orders: total.orders } };
}

async function stats(db, storeId, days = 30, now = new Date()) {
    const d = num(days, 30, 1, 90);
    const { rows } = await db.query(Q_EVENTS, [storeId, new Date(now.getTime() - d * 86400e3)]);
    return Object.assign({ days: d, capped: rows.length >= 50000 }, tally(rows));
}

// ------------------------------------------------------------ what one visitor was shown
// Every Retner popup a visitor saw (smart, lead, notification, login), oldest first.
const Q_SEEN = `SELECT vid, type, props, ts FROM push_events WHERE store_id = $1 AND vid = ANY($2::text[]) AND ts >= $3
    AND type IN ('popup_shown', 'popup_closed', 'popup_submitted') ORDER BY ts ASC LIMIT 5000`;
const SEEN_PER_VISITOR = 6;

// rows oldest first -> Map(vid -> [{ popup, concern, label, why, at, result }]) newest first.
// result: 'submitted' (gave a number or finished it), 'read' ("Got it" on an answer), 'closed', or null (left it open or moved on).
function seenFrom(rows) {
    const by = new Map();
    for (const r of Array.isArray(rows) ? rows : []) {
        let p = r.props;
        if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = {}; } }
        p = obj(p);
        const kind = String(p.popup || '');
        if (!kind || !r.vid) continue;
        const concern = kind === 'smart' && CATALOGUE[p.concern] ? p.concern : null;
        if (kind === 'smart' && !concern) continue;
        const list = by.get(r.vid) || [];
        if (r.type === 'popup_shown') {
            list.push({ popup: kind, concern, label: concern ? CATALOGUE[concern].label : (POPUP_NAMES[kind] || 'Popup'), why: concern ? TRIGGERS[String(p.trigger || '')] || null : null,
                at: new Date(r.ts).toISOString(), result: null });
        } else {
            // The answer belongs to the last time this popup was shown.
            for (let i = list.length - 1; i >= 0; i--) {
                if (list[i].popup !== kind || list[i].concern !== concern) continue;
                // "Got it" on an answer is not a no: they read it.
                if (r.type === 'popup_submitted') list[i].result = 'submitted'; else if (!list[i].result) list[i].result = p.via === 'ok' ? 'read' : 'closed';
                break;
            }
        }
        by.set(r.vid, list);
    }
    for (const [vid, list] of by) by.set(vid, list.reverse().slice(0, SEEN_PER_VISITOR));
    return by;
}
async function seenBy(db, storeId, vids, since) {
    const list = [...new Set((vids || []).filter(Boolean).map(String))];
    if (!list.length) return new Map();
    const { rows } = await db.query(Q_SEEN, [storeId, list, since]);
    return seenFrom(rows);
}

// For the Personas page: is each popup live on this store, and which popup answers which persona.
function coverage(smart) {
    const s = normalize(smart);
    const popups = {};
    for (const k of CONCERNS) {
        const r = s.rules[k], can = !!variant(k, r, s.facts, 'a');
        popups[k] = { label: CATALOGUE[k].label, state: !r.enabled ? 'off' : !can ? 'needs_facts' : s.enabled ? 'live' : 'paused' };
    }
    return { enabled: s.enabled, max_per_visit: s.max_per_visit, popups, by_persona: Object.assign({}, BY_PERSONA) };
}

module.exports = { MAX_IMAGES, CONCERNS, FACTS, FACT_KEYS, CATALOGUE, BY_PERSONA, TRIGGERS, DEFAULTS, normalize, normalizeRule, normalizeFacts, fill, variant, readiness, storefront, catalogue, canGiveCode, tally, stats, Q_EVENTS, Q_SEEN, seenFrom, seenBy, coverage };
