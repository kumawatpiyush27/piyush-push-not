'use strict';
// Shopper personas from micro-behaviour.
//
// analyze(events, ctx) is pure: it reads one visitor's storefront events
// (push_events rows) and says
//   - how far they got                (stage: bounced … payment, ordered)
//   - what was probably holding them  (concern personas: price, delivery, trust, …)
//   - how they shop                   (style personas: comparing, researching, …)
// Each persona carries a score, a confidence and the behaviour it was read from,
// so the dashboard can show "why we think so". It is an estimate from behaviour,
// never a fact about the person.
//
// Two kinds of input:
//   - the standard events (page, product, search, cart, checkout): work on
//     everything the collector has stored so far
//   - `signal` and `page_engaged` events from the storefront script (reviews
//     read, size chart opened, pincode checked, time on page, …)
//
// persona-store.js saves the result on the visitor (push_visitors.persona*).

const VERSION = 1;
const IDLE_MIN = 30;          // quiet this long = the visit is over
const STALL_MIN = 5;          // quiet this long at a step = they stopped there (not just mid-way)
const WINDOW_DAYS = 30;       // behaviour older than this is not read
const MAX_EVENTS = 400;
const MIN_SCORE = 3;          // below this a persona is not reported
const AFTER_ORDER_MS = 30 * 60000;   // thank-you / order status pages belong to the order

// key -> group, label, what it means, what to do about it
const CATALOGUE = {
    price_sensitive: { group: 'concern', label: 'Price-sensitive', short: 'Price', means: 'Looks for coupons, offers and the lowest price before buying.', action: 'Send a time-limited offer or show the best available coupon.' },
    shipping_concern: { group: 'concern', label: 'Worried about delivery', short: 'Delivery', means: 'Checked delivery time, charges or whether you ship to their pincode.', action: 'Tell them the delivery time, the shipping charge and whether COD is available.' },
    returns_concern: { group: 'concern', label: 'Worried about returns', short: 'Returns', means: 'Read the return, refund, exchange or warranty terms.', action: 'Reassure with the return window and how a refund or exchange works.' },
    trust_seeker: { group: 'concern', label: 'Needs proof to trust', short: 'Trust', means: 'Read reviews and brand pages; is not yet sure the brand or product is genuine.', action: 'Send top reviews, ratings, certificates or customer photos.' },
    product_doubt: { group: 'concern', label: 'Needs product information', short: 'Product info', means: 'Studied the product details closely but did not find enough to decide.', action: 'Answer the likely question: ingredients, how to use, specifications.' },
    size_unsure: { group: 'concern', label: 'Unsure about size or fit', short: 'Size', means: 'Opened the size chart or kept switching sizes.', action: 'Send the size guide, a fit tip and the exchange promise.' },
    variant_undecided: { group: 'concern', label: 'Cannot pick an option', short: 'Option', means: 'Kept switching between options (colour, flavour, pack) without settling.', action: 'Recommend the best-selling option or a small trial pack.' },
    payment_concern: { group: 'concern', label: 'Payment hesitation', short: 'Payment', means: 'Reached payment and stopped, or looked for COD, EMI or pay-later.', action: 'Offer COD or an easier payment method and remind them the payment is secure.' },
    stock_blocked: { group: 'concern', label: 'Wanted item was out of stock', short: 'Out of stock', means: 'The product or option they wanted was sold out.', action: 'Tell them when it is back, or suggest the closest alternative.' },
    support_seeker: { group: 'concern', label: 'Looking for help', short: 'Help', means: 'Opened contact, chat, or order tracking: they have a question for a person.', action: 'Have someone reach out and answer the question.' },
    search_frustrated: { group: 'concern', label: 'Could not find it', short: 'Not found', means: 'Searched more than once, or got no results, without opening a product.', action: 'Send what they searched for, or the closest products you have.' },

    comparison_shopper: { group: 'style', label: 'Comparing options', short: 'Comparing', means: 'Goes back and forth between products, or leaves to compare elsewhere.', action: 'Show how the products differ and why yours is the better pick.' },
    researcher: { group: 'style', label: 'Careful researcher', short: 'Researching', means: 'Comes back to the same product over several visits before deciding.', action: 'Stay in touch: a reminder with one new reason to buy each time.' },
    window_shopper: { group: 'style', label: 'Just browsing', short: 'Browsing', means: 'Looks at many things briefly, with no sign of wanting one of them yet.', action: 'No push to buy: best-sellers or new arrivals to keep them interested.' },
    ready_buyer: { group: 'style', label: 'Ready to buy', short: 'Ready', means: 'Moves quickly from product to cart to checkout.', action: 'Stay out of the way; a short reminder if they drop off.' },
    bulk_buyer: { group: 'style', label: 'Bulk buyer', short: 'Bulk', means: 'Large quantities, or looked for wholesale and bulk prices.', action: 'Offer a bulk price or have sales reach out.' },
    gift_shopper: { group: 'style', label: 'Buying a gift', short: 'Gift', means: 'Searched for or browsed gifts.', action: 'Mention gift wrap, a gift note and delivery by a date.' },
    loyal_customer: { group: 'style', label: 'Returning customer', short: 'Customer', means: 'Has bought before.', action: 'Reorder reminder, loyalty perk or early access.' },
    bounced: { group: 'style', label: 'Left at once', short: 'Bounced', means: 'Saw one page for a few seconds and left.', action: 'Check that the ad or link matches the page it opens.' },
};
const GROUPS = { concern: 'What holds them back', style: 'How they shop' };
const STAGES = ['bounced', 'browsing', 'product', 'cart', 'checkout', 'payment', 'ordered'];
const STAGE_LABEL = { bounced: 'Left at once', browsing: 'Browsed only', product: 'Viewed products', cart: 'Left a cart', checkout: 'Left at checkout', payment: 'Left at payment', ordered: 'Ordered' };
// The same steps for a visitor who is still on the store (nobody has left yet).
const STAGE_NOW = { bounced: 'Just arrived', browsing: 'Browsing', product: 'Looking at products', cart: 'Has a cart', checkout: 'In checkout', payment: 'At the payment step', ordered: 'Ordered' };
const stageLabel = (stage, left) => (left ? STAGE_LABEL[stage] : STAGE_NOW[stage]) || stage;

// What the storefront script may send as a `signal` (props.kind).
const SIGNAL_KINDS = ['reviews_read', 'review_interaction', 'size_chart_opened', 'shipping_info_opened', 'returns_info_opened', 'payment_info_opened', 'offers_opened', 'info_opened',
    'pincode_checked', 'coupon_tried', 'variant_switched', 'quantity_raised', 'gallery_browsed', 'video_played', 'sold_out_seen', 'notify_me_clicked', 'chat_opened', 'contact_tapped',
    'social_checked', 'wishlist_added', 'exit_intent', 'text_copied', 'rage_click', 'search_no_results', 'buy_now_clicked', 'gift_option_used', 'compare_used',
    // the moments people leave on
    'went_idle', 'scrolled_up_fast', 'coupon_failed', 'pincode_unserviceable', 'dead_click', 'slow_page', 'cart_emptied', 'checkout_returned'];
// Signals that say "about to go" or "the page let them down", not what they were looking into.
const LEAVING_KINDS = ['exit_intent', 'rage_click', 'went_idle', 'scrolled_up_fast', 'dead_click', 'slow_page', 'cart_emptied', 'checkout_returned'];

// ------------------------------------------------------------ words
// English and the Hinglish shoppers type into store search.
const W = {
    price: /\b(coupons?|promo|discounts?|offers?|sale|deals?|code|voucher|cashback|cheap(est)?|sasta|clearance|bogo|free gift|buy \d get|under \d+|below \d+|lowest price)\b/,
    shipping: /\b(shipping|deliver(y|ed|s)?|pin ?code|courier|dispatch(ed)?|shipment|how many days|kab tak|kitne din)\b/,
    returns: /\b(returns?|refunds?|exchange|replace(ment)?|cancel(lation)?|warranty|guarantee|money ?back)\b/,
    trust: /\b(original|genuine|fake|authentic(ity)?|legit|certified|certificates?|certification|fssai|lab (report|test|tested)|reviews?|testimonials?|asli|nakli)\b/,
    payment: /\b(cod|cash on delivery|emi|pay ?later|upi|payment|net ?banking|card payment)\b/,
    size: /\b(size|sizes|sizing|fit|fitting|measurements?|size ?chart|size ?guide|waist|length|xl|xxl)\b/,
    support: /\b(track(ing)?|order status|where is my order|customer care|contact|helpline|support|complaint|whatsapp number|phone number)\b/,
    stock: /\b(restock(ed|ing)?|back in stock|out of stock|in stock|sold out|notify me)\b/,
    bulk: /\b(bulk|wholesale|b2b|distributor|dealer(ship)?|franchise|corporate|pack of \d+|combo pack)\b/,
    gift: /\b(gifts?|gifting|hampers?|present|birthday|anniversary|rakhi|for (her|him|mom|dad|wife|husband|girlfriend|boyfriend))\b/,
    compare: /\b(vs|versus|compare|comparison|best|difference|better)\b/,
    question: /\b(how|what|which|why|when|kya|kaise|kaun|kitna|is it|does it|can i|side effects?|benefits?|uses?|dosage|ingredients?|safe)\b/,
};
// Store pages that are not products or collections, by what they are about.
const PAGE = {
    shipping: /(shipping|delivery|dispatch)/,
    returns: /(refund|return|exchange|cancell|warranty|guarantee)/,
    payment: /(payment|cash-on-delivery|\bcod\b|\bemi\b)/,
    size: /(size-?chart|size-?guide|sizing|fit-?guide|measurement)/,
    faq: /(faq|frequently|questions|how-to|how-it-works)/,
    support: /(contact|support|help|track|order-status|customer-care|complaint)/,
    trust: /(about|our-story|story|who-we-are|why-|certif|lab-?report|authentic|genuine|testimonial|review|press|quality|store-locator|founder)/,
    legal: /(privacy|terms)/,
    bulk: /(bulk|wholesale|b2b|distributor|dealer|franchise|corporate)/,
    gift: /(gift|hamper)/,
    offers: /(offer|coupon|deal|sale|discount|cashback)/,
    account: /^\/account/,
};
const DEAL_SOURCE = /(coupon|deal|cashback|grabon|cashkaro|desidime|couponzguru|freekaamaal|affiliate|pricee|smartprix|mysmartprice)/;
const PAID_SOURCE = /(cpc|ppc|paid|ads?|facebook|instagram|meta|fb|ig|google|tiktok)/;
// Product-information blocks by topic (info_opened.topic, sections of page_engaged).
const INFO_LABEL = { ingredients: 'ingredients', how_to_use: 'how to use', specs: 'specifications', description: 'the description', faq: 'the FAQs', benefits: 'the benefits', materials: 'materials and care', nutrition: 'nutrition facts', compatibility: 'compatibility', dimensions: 'dimensions', certification: 'certificates', other: 'product details' };

// ------------------------------------------------------------ helpers
const txt = (v) => String(v == null ? '' : v).toLowerCase().replace(/[-_+/]+/g, ' ').replace(/\s+/g, ' ').trim();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const short = (s, n = 48) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
function dur(ms) {
    const s = Math.round(num(ms) / 1000);
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60), r = s % 60;
    return m + 'm' + (r ? ' ' + r + 's' : '');
}
function pathOf(url) {
    const s = String(url || '');
    const p = s.replace(/^https?:\/\/[^/]+/i, '').split('#')[0];
    const [path, query] = p.split('?');
    return { path: (path || '/').toLowerCase().replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/|$)/, '') || '/', query: query || '' };
}
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times');

// Collects points per persona, with the behaviour each came from.
class Scores {
    constructor() { this.by = new Map(); }
    // cap: the most this rule (id) may add to the persona in total.
    add(key, pts, reason, { product, id, cap, topic } = {}) {
        if (!CATALOGUE[key] || !(pts > 0)) return;
        let p = this.by.get(key);
        if (!p) { p = { key, score: 0, reasons: [], rules: new Map(), products: new Map(), topics: new Map() }; this.by.set(key, p); }
        const rule = id || reason;
        const used = p.rules.get(rule) || 0;
        const give = cap ? Math.max(0, Math.min(pts, cap - used)) : pts;
        if (give <= 0) return;
        p.rules.set(rule, used + give);
        p.score += give;
        if (reason) {
            const had = p.reasons.find((r) => r.text === reason);
            if (had) had.pts += give; else p.reasons.push({ text: reason, pts: give });
        }
        if (product && product.id) {
            const cur = p.products.get(product.id) || { product_id: product.id, title: product.title || null, url: product.url || null, pts: 0 };
            cur.pts += give; if (!cur.title && product.title) cur.title = product.title;
            p.products.set(product.id, cur);
        }
        if (topic) p.topics.set(topic, (p.topics.get(topic) || 0) + give);
    }
    list() {
        return [...this.by.values()].filter((p) => p.score >= MIN_SCORE).map((p) => {
            const meta = CATALOGUE[p.key];
            const products = [...p.products.values()].sort((a, b) => b.pts - a.pts).slice(0, 3).map((x) => ({ product_id: x.product_id, title: x.title, url: x.url }));
            const topic = [...p.topics.entries()].sort((a, b) => b[1] - a[1])[0];
            const out = {
                key: p.key, group: meta.group, label: meta.label, score: Math.round(p.score * 10) / 10,
                confidence: p.score >= 8 ? 'high' : p.score >= 5 ? 'medium' : 'low',
                reasons: p.reasons.sort((a, b) => b.pts - a.pts).slice(0, 4).map((r) => r.text),
                products,
            };
            if (topic) out.topic = topic[0];
            return out;
        }).sort((a, b) => b.score - a.score);
    }
}

// ------------------------------------------------------------ reading the events
function normalize(e) {
    if (!e || !e.type) return null;
    const t = new Date(e.ts).getTime();
    if (!Number.isFinite(t)) return null;
    let props = e.props;
    if (typeof props === 'string') { try { props = JSON.parse(props); } catch (err) { props = {}; } }
    return { type: String(e.type), t, sid: e.sid || null, url: e.page_url || null, p: props && typeof props === 'object' ? props : {} };
}

function features(list) {
    const f = {
        sessions: new Set(), firstT: list.length ? list[0].t : null, lastT: list.length ? list[list.length - 1].t : null,
        pages: 0, pageTypes: {}, kinds: {},                      // kinds: page class -> [{ path, title }]
        products: new Map(), seq: [], collections: [], searches: [],
        adds: 0, removes: 0, cartViews: 0, cart: null, maxQty: 0, lineQty: new Map(), cartedTitles: [],
        checkout: { started: false, contact: false, address: false, payment: false, closedAt: null, t: null },
        orders: 0, signals: [], engaged: new Map(), activeMs: 0, hides: 0, maxScroll: 0,
        sortPrice: false, filterPrice: false, popupSubmitted: false, pushClicked: false, loggedIn: false, notFound: 0,
        events: list.length,
    };
    const product = (id, p, e) => {
        const key = String(id);
        let r = f.products.get(key);
        if (!r) { r = { id: key, title: null, url: null, price: null, views: 0, sids: new Set(), firstT: e.t, lastT: e.t, activeMs: 0, sections: {}, carted: false, cartedAt: null, removed: false, variants: new Set(), signals: new Map() }; f.products.set(key, r); }
        if (p && p.title && !r.title) r.title = short(p.title, 60);
        if (p && p.price !== undefined && p.price !== null && r.price === null) r.price = num(p.price);
        r.lastT = e.t;
        return r;
    };
    for (const e of list) {
        const p = e.p;
        if (e.sid) f.sessions.add(e.sid);
        const loc = pathOf(e.url);
        switch (e.type) {
            case 'page_viewed': {
                f.pages++;
                const type = String(p.page_type || '').toLowerCase();
                f.pageTypes[type || 'other'] = (f.pageTypes[type || 'other'] || 0) + 1;
                if (/^(404|not_?found)$/.test(type)) f.notFound++;
                const path = String(p.path || loc.path || '').toLowerCase();
                if (/sort_by=price-ascending/.test(loc.query)) f.sortPrice = true;
                if (/filter\.v\.price/.test(loc.query)) f.filterPrice = true;
                // Only plain pages and policies are read by name: a product called "Gift box" is not a gift page.
                if (!/^(product|collection|home|index|cart|searchresults|search|404|not_?found)$/.test(type) && !/^\/(products|collections|cart|search|checkouts?)(\/|$)/.test(path) && path !== '/') {
                    for (const k of Object.keys(PAGE)) {
                        if (PAGE[k].test(path)) (f.kinds[k] = f.kinds[k] || []).push({ path, title: p.title ? short(String(p.title).split(/[|–—-]/)[0], 50) : null });
                    }
                }
                break;
            }
            case 'product_viewed': {
                if (!p.product_id) break;
                const r = product(p.product_id, p, e);
                r.views++; if (e.sid) r.sids.add(e.sid);
                if (!r.url && e.url) r.url = String(e.url).split('?')[0].slice(0, 300);
                if (p.variant_id) r.variants.add(String(p.variant_id));
                if (p.available === false) r.signals.set('sold_out_seen', (r.signals.get('sold_out_seen') || 0) + 1);
                f.seq.push({ id: r.id, t: e.t, sid: e.sid });
                break;
            }
            case 'collection_viewed':
                f.collections.push({ handle: txt(p.handle || loc.path.replace(/^\/collections\//, '')), t: e.t });
                if (/sort_by=price-ascending/.test(loc.query)) f.sortPrice = true;
                if (/filter\.v\.price/.test(loc.query)) f.filterPrice = true;
                break;
            case 'searched':
                if (p.query) f.searches.push({ q: txt(p.query), raw: short(p.query, 40), t: e.t, sid: e.sid, opened: false });
                break;
            case 'added_to_cart': {
                f.adds++;
                if (p.product_id) {
                    const r = product(p.product_id, p, e);
                    r.carted = true; r.cartedAt = r.cartedAt || e.t;
                    if (p.variant_id) r.variants.add(String(p.variant_id));
                    r.cartVariants = r.cartVariants || new Set(); if (p.variant_id) r.cartVariants.add(String(p.variant_id));
                    if (r.removed) r.readded = true;
                    const k = String(p.variant_id || p.product_id);
                    const q = (f.lineQty.get(k) || 0) + Math.max(1, num(p.quantity));
                    f.lineQty.set(k, q); f.maxQty = Math.max(f.maxQty, q);
                }
                if (p.title) f.cartedTitles.push(txt(p.title));
                if (p.cart_value !== undefined && p.cart_value !== null) f.cart = { value: num(p.cart_value), currency: p.currency || null, items: p.item_count !== undefined ? num(p.item_count) : null, t: e.t, first: f.cart ? f.cart.first : num(p.cart_value), peak: Math.max(f.cart ? f.cart.peak : 0, num(p.cart_value)) };
                break;
            }
            case 'removed_from_cart': {
                f.removes++;
                if (p.product_id) {
                    const r = product(p.product_id, p, e);
                    r.removed = true;
                    const k = String(p.variant_id || p.product_id);
                    f.lineQty.set(k, Math.max(0, (f.lineQty.get(k) || 0) - Math.max(1, num(p.quantity))));
                }
                if (p.cart_value !== undefined && p.cart_value !== null) f.cart = { value: num(p.cart_value), currency: p.currency || (f.cart && f.cart.currency) || null, items: p.item_count !== undefined ? num(p.item_count) : null, t: e.t, first: f.cart ? f.cart.first : num(p.cart_value), peak: f.cart ? f.cart.peak : num(p.cart_value) };
                break;
            }
            case 'cart_viewed': f.cartViews++; break;
            case 'checkout_started': f.checkout.started = true; f.checkout.t = e.t; if (p.cart_value !== undefined && p.cart_value !== null && !f.cart) f.cart = { value: num(p.cart_value), currency: p.currency || null, items: p.item_count !== undefined ? num(p.item_count) : null, t: e.t, first: num(p.cart_value), peak: num(p.cart_value) }; break;
            case 'contact_entered': f.checkout.started = true; f.checkout.contact = true; f.checkout.t = e.t; break;
            case 'address_entered': f.checkout.started = true; f.checkout.address = true; f.checkout.t = e.t; break;
            case 'payment_selected': f.checkout.started = true; f.checkout.payment = true; f.checkout.t = e.t; break;
            case 'checkout_closed': f.checkout.closedAt = p.step || 'started'; break;
            case 'order_placed': f.orders++; break;
            case 'popup_submitted': f.popupSubmitted = true; break;
            case 'push_clicked': f.pushClicked = true; break;
            case 'customer_logged_in': f.loggedIn = true; break;
            case 'page_engaged': {
                // Cumulative per page view: the last report of a page view is the whole truth.
                const key = String(p.pv || e.t);
                const cur = f.engaged.get(key) || { activeMs: 0, scroll: 0, hides: 0, sections: {}, productId: null, pageType: null, path: null, title: null };
                cur.activeMs = Math.max(cur.activeMs, Math.min(num(p.active_ms), 30 * 60000));
                cur.scroll = Math.max(cur.scroll, Math.min(100, num(p.scroll_pct)));
                cur.hides = Math.max(cur.hides, num(p.hides));
                if (p.sections && typeof p.sections === 'object') for (const k of Object.keys(p.sections)) cur.sections[k] = Math.max(cur.sections[k] || 0, Math.min(num(p.sections[k]), 30 * 60000));
                cur.productId = p.product_id ? String(p.product_id) : cur.productId;
                cur.pageType = p.page_type || cur.pageType; cur.path = p.path || cur.path; cur.title = p.title || cur.title;
                cur.e = e;
                f.engaged.set(key, cur);
                break;
            }
            case 'signal': {
                const kind = String(p.kind || '');
                if (SIGNAL_KINDS.indexOf(kind) === -1) break;
                const s = { kind, p, t: e.t, productId: p.product_id ? String(p.product_id) : null };
                // A slow page or a quiet minute says nothing about interest in the product it happened on.
                const about = LEAVING_KINDS.indexOf(kind) === -1 || kind === 'exit_intent' || kind === 'rage_click';
                if (s.productId && about) { const r = product(s.productId, p, e); r.signals.set(kind, (r.signals.get(kind) || 0) + 1); }
                f.signals.push(s);
                break;
            }
            default: break;
        }
    }
    for (const g of f.engaged.values()) {
        f.activeMs += g.activeMs; f.hides += g.hides; f.maxScroll = Math.max(f.maxScroll, g.scroll);
        if (g.productId) {
            const r = product(g.productId, { title: g.title }, g.e);
            r.activeMs += g.activeMs; r.scroll = Math.max(r.scroll || 0, g.scroll); r.hides = (r.hides || 0) + g.hides;
            for (const k of Object.keys(g.sections)) r.sections[k] = (r.sections[k] || 0) + g.sections[k];
        }
    }
    // A search "worked" when a product was opened within 3 minutes of it.
    for (const s of f.searches) s.opened = f.seq.some((v) => v.t >= s.t && v.t - s.t <= 3 * 60000);
    return f;
}

// ------------------------------------------------------------ the rules
function stageOf(f, ordered) {
    if (ordered) return 'ordered';
    if (f.checkout.payment) return 'payment';
    if (f.checkout.started) return 'checkout';
    const inCart = f.cart ? (f.cart.items === null ? f.cart.value > 0 : f.cart.items > 0) : f.adds > f.removes;
    if (f.adds > 0 && inCart) return 'cart';
    if (f.products.size > 0 || f.adds > 0) return 'product';
    const light = f.events >= 1 && f.events <= 2 && f.pages <= 1 && !f.searches.length && !f.collections.length && !f.signals.length;
    if (light && (f.engaged.size === 0 || f.activeMs < 10000)) return 'bounced';
    return 'browsing';
}

function score(f, ctx, stage) {
    const S = new Scores();
    const stalled = (ctx.idleMs || 0) >= STALL_MIN * 60000;
    const src = ctx.source || {};
    const srcText = txt([src.utm_source, src.utm_medium, src.utm_campaign, src.referrer].filter(Boolean).join(' '));
    const prods = [...f.products.values()];
    const named = (r) => (r && r.title ? r.title : 'a product');
    const noCart = f.adds === 0;

    // ---- pages read by what they are about
    const page = (kind) => f.kinds[kind] || [];
    const pageName = (kind, fallback) => { const x = page(kind).find((y) => y.title); return x ? '“' + x.title + '”' : fallback; };
    if (page('shipping').length) S.add('shipping_concern', 4, 'Opened ' + pageName('shipping', 'the shipping policy'), { id: 'page', cap: 5 });
    if (page('returns').length) S.add('returns_concern', 4, 'Opened ' + pageName('returns', 'the return and refund policy'), { id: 'page', cap: 5 });
    if (page('payment').length) S.add('payment_concern', 3, 'Opened ' + pageName('payment', 'the payment page'), { id: 'page', cap: 3 });
    if (page('size').length) S.add('size_unsure', 4, 'Opened ' + pageName('size', 'the size guide'), { id: 'page', cap: 4 });
    if (page('faq').length) S.add('product_doubt', 2, 'Opened ' + pageName('faq', 'the FAQs'), { id: 'faqpage', cap: 2, topic: 'faq' });
    if (page('support').length) S.add('support_seeker', 3, 'Opened ' + pageName('support', 'the contact page'), { id: 'page', cap: 4 });
    if (page('trust').length) S.add('trust_seeker', Math.min(4, 2 * new Set(page('trust').map((x) => x.path)).size), 'Read ' + pageName('trust', 'the brand pages'), { id: 'page', cap: 4 });
    if (page('legal').length) S.add('trust_seeker', 1, 'Read the privacy policy or terms', { id: 'legal', cap: 1 });
    if (page('bulk').length) S.add('bulk_buyer', 4, 'Opened ' + pageName('bulk', 'the bulk orders page'), { id: 'page', cap: 4 });
    if (page('gift').length) S.add('gift_shopper', 3, 'Opened ' + pageName('gift', 'the gifting page'), { id: 'page', cap: 3 });
    if (page('offers').length) S.add('price_sensitive', 3, 'Opened ' + pageName('offers', 'the offers page'), { id: 'page', cap: 3 });
    if (page('account').length && (ctx.orders || f.orders)) S.add('loyal_customer', 2, 'Opened their account', { id: 'account', cap: 2 });
    if (page('account').length && page('support').length) S.add('support_seeker', 1, null, { id: 'account', cap: 1 });

    // ---- searches
    const said = (re, key, pts, what) => {
        for (const s of f.searches) if (re.test(s.q)) S.add(key, pts, 'Searched for “' + s.raw + '”' + (what ? ' ' + what : ''), { id: 'search', cap: pts + 1 });
    };
    said(W.price, 'price_sensitive', 4); said(W.shipping, 'shipping_concern', 4); said(W.returns, 'returns_concern', 4);
    said(W.trust, 'trust_seeker', 4); said(W.payment, 'payment_concern', 4); said(W.size, 'size_unsure', 4);
    said(W.support, 'support_seeker', 4); said(W.stock, 'stock_blocked', 3); said(W.bulk, 'bulk_buyer', 4);
    said(W.gift, 'gift_shopper', 4); said(W.compare, 'comparison_shopper', 3);
    for (const s of f.searches) if (W.question.test(s.q)) S.add('product_doubt', 3, 'Searched a question: “' + s.raw + '”', { id: 'qsearch', cap: 4 });
    const missed = f.searches.filter((s) => !s.opened);
    if (missed.length >= 3) S.add('search_frustrated', 4, 'Searched ' + missed.length + ' times without opening a product', { id: 'missed' });
    else if (missed.length === 2) S.add('search_frustrated', 3, 'Searched twice without opening a product', { id: 'missed' });
    if (f.notFound) S.add('search_frustrated', 3, 'Landed on a page that does not exist', { id: '404', cap: 3 });

    // ---- collections and lists
    for (const c of f.collections) {
        if (PAGE.offers.test(c.handle.replace(/ /g, '-')) || /\b(under|below|combo|clearance|bogo)\b/.test(c.handle)) S.add('price_sensitive', 2, 'Browsed the “' + short(c.handle, 30) + '” collection', { id: 'coll', cap: 4 });
        if (W.gift.test(c.handle)) S.add('gift_shopper', 3, 'Browsed the “' + short(c.handle, 30) + '” collection', { id: 'coll', cap: 3 });
        if (W.bulk.test(c.handle)) S.add('bulk_buyer', 2, 'Browsed the “' + short(c.handle, 30) + '” collection', { id: 'coll', cap: 2 });
    }
    if (f.sortPrice) S.add('price_sensitive', 3, 'Sorted products by lowest price', { id: 'sort' });
    if (f.filterPrice) S.add('price_sensitive', 2, 'Filtered products by price', { id: 'filter' });
    if (f.sortPrice || f.filterPrice) S.add('comparison_shopper', 1, null, { id: 'sort' });

    // ---- where they came from
    if (DEAL_SOURCE.test(srcText)) S.add('price_sensitive', 3, 'Came from a coupon or deals site', { id: 'source' });

    // ---- cart behaviour
    if (f.cartViews >= 3 && !f.checkout.started) S.add('price_sensitive', 2, 'Opened the cart ' + f.cartViews + ' times without checking out', { id: 'cartviews' });
    if (f.cart && f.removes > 0 && f.cart.items > 0 && f.cart.value < f.cart.peak) S.add('price_sensitive', 2, 'Removed items to bring the cart total down', { id: 'trim' });
    if (f.popupSubmitted) S.add('price_sensitive', 1, 'Gave their contact for an offer', { id: 'popup' });
    if (f.maxQty >= 4) S.add('bulk_buyer', 4, 'Added ' + f.maxQty + ' of one item to the cart', { id: 'qty' });
    if (f.cart && f.cart.items >= 6) S.add('bulk_buyer', 3, f.cart.items + ' items in the cart', { id: 'items' });
    if (f.cartedTitles.some((t) => /\b(gift ?card|gift ?wrap|hamper|gift (box|set|pack))\b/.test(t))) S.add('gift_shopper', 3, 'Put a gift item in the cart', { id: 'cartgift' });
    for (const r of prods) {
        if (r.cartVariants && r.cartVariants.size >= 2) S.add('variant_undecided', 2, 'Added two options of ' + named(r) + ' to the cart', { id: 'twovariants', cap: 3, product: r });
        if (r.readded) S.add('variant_undecided', 2, 'Removed ' + named(r) + ' from the cart and added it again', { id: 'readd', cap: 2, product: r });
    }

    // ---- checkout
    if (stage !== 'ordered') {
        // Stopping at a step only counts after a pause: someone who chose a payment method a moment ago is about to pay.
        if (stalled && f.checkout.payment) S.add('payment_concern', 4, 'Reached the payment step and did not finish', { id: 'paystep' });
        else if (stalled && f.checkout.address) S.add('shipping_concern', 3, 'Stopped in checkout after entering the address (delivery charge or time)', { id: 'addrstep' });
        if (f.checkout.closedAt === 'payment') S.add('payment_concern', 2, 'Closed the checkout on the payment screen', { id: 'closed' });
    }

    // ---- products: views, returns, time
    const viewed = prods.filter((r) => r.views > 0);
    if (viewed.length >= 7) S.add('comparison_shopper', 3, 'Looked at ' + viewed.length + ' products', { id: 'many' });
    else if (viewed.length >= 4) S.add('comparison_shopper', 2, 'Looked at ' + viewed.length + ' products', { id: 'many' });
    // A → B → A: went back to an earlier product after seeing another.
    const back = new Map();
    for (let i = 2; i < f.seq.length; i++) {
        const a = f.seq[i];
        for (let j = i - 2; j >= Math.max(0, i - 6); j--) {
            if (f.seq[j].id === a.id && f.seq[i - 1].id !== a.id) { back.set(a.id, f.seq[i - 1].id); break; }
        }
    }
    if (back.size) {
        const [a, b] = [...back.entries()][back.size - 1];
        S.add('comparison_shopper', back.size >= 2 ? 4 : 3, 'Went back and forth between ' + named(f.products.get(a)) + ' and ' + named(f.products.get(b)), { id: 'backforth', product: f.products.get(a) });
    }
    for (const r of viewed) {
        const sessions = r.sids.size;
        if (!r.carted && sessions >= 3) S.add('researcher', 6, 'Came back to ' + named(r) + ' on ' + sessions + ' visits without adding it', { id: 'revisit', cap: 6, product: r });
        else if (!r.carted && sessions === 2) S.add('researcher', 4, 'Came back to ' + named(r) + ' on a second visit without adding it', { id: 'revisit', cap: 6, product: r });
        if (!r.carted && r.views >= 3) S.add('product_doubt', 2, 'Viewed ' + named(r) + ' ' + times(r.views) + ' without adding it', { id: 'reviews3', cap: 2, product: r });
        if (r.activeMs >= 180000) S.add('researcher', 2, 'Spent ' + dur(r.activeMs) + ' on ' + named(r), { id: 'long', cap: 2, product: r });
        if (!r.carted && r.activeMs >= 90000) S.add('product_doubt', 3, 'Spent ' + dur(r.activeMs) + ' on ' + named(r) + ' without adding it', { id: 'dwell', cap: 3, product: r });
        else if (!r.carted && r.activeMs >= 45000) S.add('product_doubt', 1, 'Spent ' + dur(r.activeMs) + ' on ' + named(r) + ' without adding it', { id: 'dwell', cap: 3, product: r });
        if (!r.carted && (r.scroll || 0) >= 80 && r.activeMs >= 20000) S.add('product_doubt', 1, 'Read ' + named(r) + ' to the bottom', { id: 'scroll', cap: 1, product: r });
        if ((r.hides || 0) >= 3) S.add('comparison_shopper', 2, 'Kept switching tabs while on ' + named(r) + ' (likely comparing elsewhere)', { id: 'tabs', cap: 2, product: r });

        // Time spent in parts of the product page.
        const sec = r.sections || {};
        const rev = num(sec.reviews);
        if (rev >= 25000) S.add('trust_seeker', 5, 'Read the reviews of ' + named(r) + ' for ' + dur(rev), { id: 'reviews', cap: 6, product: r });
        else if (rev >= 8000) S.add('trust_seeker', 3, 'Read the reviews of ' + named(r) + ' for ' + dur(rev), { id: 'reviews', cap: 6, product: r });
        if (rev >= 8000 && !r.carted) S.add('trust_seeker', 2, 'Read reviews and still did not add to cart', { id: 'reviews_nocart', cap: 2, product: r });
        if (num(sec.shipping) >= 4000) S.add('shipping_concern', 2, 'Stayed on the delivery details of ' + named(r) + ' for ' + dur(sec.shipping), { id: 'section', cap: 2, product: r });
        if (num(sec.returns) >= 4000) S.add('returns_concern', 2, 'Stayed on the return details of ' + named(r) + ' for ' + dur(sec.returns), { id: 'section', cap: 2, product: r });
        if (num(sec.size) >= 4000) S.add('size_unsure', 2, 'Studied the size details of ' + named(r) + ' for ' + dur(sec.size), { id: 'section', cap: 2, product: r });
        if (num(sec.offers) >= 4000) S.add('price_sensitive', 2, 'Read the offers on ' + named(r) + ' for ' + dur(sec.offers), { id: 'section', cap: 2, product: r });
        for (const k of Object.keys(INFO_LABEL)) {
            const ms = num(sec[k]);
            if (ms >= 45000) S.add('product_doubt', 3, 'Read ' + INFO_LABEL[k] + ' of ' + named(r) + ' for ' + dur(ms), { id: 'info_time', cap: 4, product: r, topic: k });
            else if (ms >= 15000) S.add('product_doubt', 2, 'Read ' + INFO_LABEL[k] + ' of ' + named(r) + ' for ' + dur(ms), { id: 'info_time', cap: 4, product: r, topic: k });
        }
        if (r.signals.get('sold_out_seen')) S.add('stock_blocked', 3, named(r) + ' was sold out when they looked', { id: 'soldout', cap: 6, product: r });
    }

    // ---- signals from the storefront script
    const seenInfo = new Set();
    let variantMax = 0, sizeMax = 0, variantProd = null, sizeProd = null;
    for (const s of f.signals) {
        const p = s.p, r = s.productId ? f.products.get(s.productId) : null;
        const on = r ? ' on ' + named(r) : '';
        const o = (id, cap) => ({ id: id || s.kind, cap, product: r });
        switch (s.kind) {
            case 'reviews_read': {
                // Without a page_engaged report yet (the page is still open): the signal alone.
                if (!r || !num((r.sections || {}).reviews)) S.add('trust_seeker', num(p.seconds) >= 25 ? 5 : 3, 'Read the reviews' + (r ? ' of ' + named(r) : ''), o('reviews', 6));
                break;
            }
            case 'review_interaction': S.add('trust_seeker', 2, 'Dug through the reviews (more, filters or photos)' + on, o('review_dig', 2)); break;
            case 'size_chart_opened': S.add('size_unsure', 5, 'Opened the size chart' + on, o('chart', 5)); break;
            case 'shipping_info_opened': S.add('shipping_concern', 3, 'Opened the delivery details' + on, o('info', 3)); break;
            case 'returns_info_opened': S.add('returns_concern', 3, 'Opened the return details' + on, o('info', 3)); break;
            case 'payment_info_opened': S.add('payment_concern', 3, 'Opened the payment options (COD, EMI)' + on, o('info', 3)); break;
            case 'offers_opened': S.add('price_sensitive', 2, 'Opened the offers' + on, o('offers', 2)); break;
            case 'pincode_checked': S.add('shipping_concern', 4, 'Checked delivery to their pincode' + on, o('pincode', 4)); break;
            case 'coupon_tried': S.add('price_sensitive', 4, 'Tried a coupon code', o('coupon', 6)); break;
            case 'info_opened': {
                const topic = INFO_LABEL[p.topic] ? p.topic : 'other';
                if (topic === 'certification') { S.add('trust_seeker', 3, 'Opened the certificates' + on, o('certs', 3)); break; }
                const k = (s.productId || '') + ':' + topic;
                if (seenInfo.has(k)) break;
                seenInfo.add(k);
                S.add('product_doubt', 2, 'Opened ' + INFO_LABEL[topic] + on, { id: 'info_open', cap: 6, product: r, topic });
                break;
            }
            case 'variant_switched': {
                const n = num(p.count) || 1;
                if (/size|fit|waist|length/.test(txt(p.option))) { if (n > sizeMax) { sizeMax = n; sizeProd = r; } }
                else if (n > variantMax) { variantMax = n; variantProd = r; }
                break;
            }
            case 'quantity_raised': if (num(p.quantity) >= 4) S.add('bulk_buyer', 2, 'Raised the quantity to ' + num(p.quantity) + on, o('qtyraise', 2)); break;
            case 'gallery_browsed': S.add('product_doubt', 2, 'Went through the photos' + on, o('gallery', 2)); break;
            case 'video_played': S.add('product_doubt', 2, 'Watched the product video' + on, o('video', 2)); break;
            case 'sold_out_seen': S.add('stock_blocked', 3, (r ? named(r) : 'The product') + (p.variant ? ' (' + short(p.variant, 20) + ')' : '') + ' was sold out when they looked', o('soldout', 6)); break;
            case 'notify_me_clicked': S.add('stock_blocked', 5, 'Asked to be told when ' + (r ? named(r) : 'a product') + ' is back', o('notify', 5)); break;
            case 'chat_opened': S.add('support_seeker', 4, 'Opened the chat', o('chat', 4)); break;
            case 'contact_tapped': S.add('support_seeker', 4, 'Tapped the ' + (p.via === 'whatsapp' ? 'WhatsApp' : p.via === 'email' ? 'email' : 'phone') + ' link', o('tap', 4)); break;
            case 'social_checked': S.add('trust_seeker', 2, 'Went to check the brand on ' + (p.network ? short(p.network, 14) : 'social media'), o('social', 2)); break;
            case 'text_copied': {
                if (p.what === 'code') S.add('price_sensitive', 3, 'Copied a coupon code', o('copycode', 3));
                else if (p.what === 'price' || p.what === 'title') { S.add('comparison_shopper', 2, 'Copied the product ' + (p.what === 'price' ? 'price' : 'name') + ' (likely to compare elsewhere)', o('copy', 2)); if (p.what === 'price') S.add('price_sensitive', 1, null, o('copyprice', 1)); }
                else S.add('product_doubt', 1, 'Copied text from the product page', o('copytext', 1));
                break;
            }
            case 'coupon_failed': S.add('price_sensitive', 3, 'A coupon code they tried did not work', o('couponfail', 3)); break;
            case 'pincode_unserviceable': S.add('shipping_concern', 4, 'Their pincode is not served' + on, o('nopin', 4)); break;
            case 'rage_click': S.add('search_frustrated', 2, 'Clicked the same spot again and again (something did not respond)', o('rage', 2)); break;
            case 'search_no_results': S.add('search_frustrated', 4, 'Searched' + (p.query ? ' “' + short(p.query, 30) + '”' : '') + ' and got no results', o('noresults', 5)); break;
            case 'buy_now_clicked': S.add('ready_buyer', 3, 'Clicked Buy now' + on, o('buynow', 3)); break;
            case 'gift_option_used': S.add('gift_shopper', 4, 'Used the gift wrap or gift note option', o('giftopt', 4)); break;
            case 'compare_used': S.add('comparison_shopper', 4, 'Used the compare tool', o('compare', 4)); break;
            case 'wishlist_added': S.add('researcher', 2, 'Saved ' + (r ? named(r) : 'a product') + ' for later', o('wishlist', 2)); break;
            default: break;
        }
    }
    if (sizeMax >= 3) S.add('size_unsure', 3, 'Switched size ' + sizeMax + ' times' + (sizeProd ? ' on ' + named(sizeProd) : ''), { id: 'sizeswitch', product: sizeProd });
    if (variantMax >= 7) S.add('variant_undecided', 5, 'Changed the option ' + variantMax + ' times' + (variantProd ? ' on ' + named(variantProd) : ''), { id: 'switch', product: variantProd });
    else if (variantMax >= 4) S.add('variant_undecided', 3, 'Changed the option ' + variantMax + ' times' + (variantProd ? ' on ' + named(variantProd) : ''), { id: 'switch', product: variantProd });
    const exits = f.signals.filter((s) => s.kind === 'exit_intent' || s.kind === 'scrolled_up_fast');

    // ---- across concerns: someone who checked everything
    const checked = ['trust_seeker', 'shipping_concern', 'returns_concern', 'product_doubt', 'size_unsure', 'payment_concern'].filter((k) => S.by.has(k) && S.by.get(k).score >= MIN_SCORE).length;
    if (checked >= 3) S.add('researcher', 2, 'Checked reviews, policies and details before deciding', { id: 'thorough' });
    if (f.sessions.size >= 3 && noCart && !f.orders) S.add('researcher', 2, 'Visited ' + f.sessions.size + ' times without adding anything', { id: 'visits' });

    // ---- pace
    const first = f.seq[0];
    const firstCart = prods.filter((r) => r.cartedAt).map((r) => r.cartedAt).sort((a, b) => a - b)[0];
    if (first && firstCart && firstCart - first.t <= 90000 && f.checkout.started && f.checkout.t - firstCart <= 5 * 60000) S.add('ready_buyer', 5, 'Went from product to checkout in ' + dur(f.checkout.t - first.t), { id: 'fast' });
    else if (first && firstCart && firstCart - first.t <= 60000 && checked === 0) S.add('ready_buyer', 3, 'Added to cart within ' + dur(firstCart - first.t) + ' of seeing the product', { id: 'fast' });
    if (stage === 'ordered') S.add('ready_buyer', 3, 'Placed an order', { id: 'ordered' });
    if (/^\/products\//.test(String((src.landing || '')).toLowerCase()) && f.adds > 0) S.add('ready_buyer', 1, null, { id: 'landing' });

    // ---- browsing with no intent
    const deep = f.signals.filter((s) => LEAVING_KINDS.indexOf(s.kind) === -1).length + f.searches.length + Object.keys(f.kinds).length;
    if (noCart && !f.checkout.started && stage !== 'ordered') {
        const known = viewed.filter((r) => r.activeMs > 0);
        const avg = known.length ? known.reduce((s, r) => s + r.activeMs, 0) / known.length : null;
        if (viewed.length >= 3 && f.pages >= 5 && deep === 0 && (avg === null || avg < 15000)) S.add('window_shopper', 4, 'Looked at ' + viewed.length + ' products briefly' + (avg !== null ? ' (about ' + dur(avg) + ' each)' : '') + ' and added none', { id: 'skim' });
        else if (f.collections.length >= 3 && viewed.length <= 1 && deep === 0) S.add('window_shopper', 3, 'Browsed ' + f.collections.length + ' collections and opened ' + (viewed.length ? 'one product' : 'no product'), { id: 'colls' });
        else if (f.pages >= 6 && viewed.length === 0 && deep === 0) S.add('window_shopper', 3, 'Opened ' + f.pages + ' pages without looking at a product', { id: 'pages' });
    }
    if (stage === 'bounced' && stalled) S.add('bounced', f.engaged.size ? 4 : 3, f.engaged.size ? 'Left after ' + dur(f.activeMs) + ' on one page' : 'Saw one page and left', { id: 'bounce' });
    if (stage === 'bounced' && stalled && PAID_SOURCE.test(srcText)) S.add('bounced', 1, 'Came from an ad', { id: 'ad' });

    // ---- who they are
    const orders = num(ctx.orders);
    if (orders >= 3) S.add('loyal_customer', 7, 'Has ordered ' + orders + ' times', { id: 'orders' });
    else if (orders >= 1) S.add('loyal_customer', 4, 'Has ordered ' + times(orders) + ' before', { id: 'orders' });
    else if (ctx.orderedBefore) S.add('loyal_customer', 4, 'Has ordered before', { id: 'orders' });
    if (f.pushClicked) S.add('loyal_customer', 1, 'Came back from a notification', { id: 'push' });
    if (f.loggedIn && (orders || ctx.orderedBefore)) S.add('loyal_customer', 1, null, { id: 'login' });

    // ---- leaving on purpose strengthens whatever was already seen
    if (exits.length && stage !== 'ordered') {
        const top = S.list().filter((p) => p.group === 'concern')[0];
        if (top) S.add(top.key, 1, 'Was about to leave the page', { id: 'exit', cap: 1 });
    }
    // A first visit from an ad, a long look, no cart: trust is the usual gap.
    if (f.sessions.size <= 1 && PAID_SOURCE.test(srcText) && noCart && prods.some((r) => r.activeMs >= 30000) && S.by.has('trust_seeker')) S.add('trust_seeker', 1, 'First visit, from an ad', { id: 'ad' });

    return S;
}

// The product the visit was about: carted beats studied beats glanced at.
function focusOf(f) {
    let best = null, bestScore = 0;
    for (const r of f.products.values()) {
        const s = r.views + (r.carted ? 4 : 0) + Math.min(6, r.activeMs / 20000) + r.signals.size + (r.sids.size - 1) * 2;
        if (s > bestScore) { best = r; bestScore = s; }
    }
    return best ? { product_id: best.id, title: best.title, url: best.url, price: best.price } : null;
}

// ------------------------------------------------------------ analyze
// events: push_events rows ({ type, props, page_url, ts, sid }), any order.
// ctx: { now, source (push_visitors.first_source), sessions, orders (profile orders_count) }
function analyze(events, ctx = {}) {
    const now = ctx.now ? new Date(ctx.now).getTime() : Date.now();
    const since = now - WINDOW_DAYS * 86400000;
    const all = (events || []).map(normalize).filter((e) => e && e.t >= since && e.t <= now + 5 * 60000).sort((a, b) => a.t - b.t).slice(-MAX_EVENTS);
    // The current buying journey: everything after the last order (and its thank-you pages).
    let orderAt = null;
    for (const e of all) if (e.type === 'order_placed') orderAt = e.t;
    const journey = orderAt === null ? all : all.filter((e) => e.t > orderAt + AFTER_ORDER_MS);
    const ordered = orderAt !== null && journey.length === 0;
    const list = ordered ? all : journey;
    const f = features(list);
    if (ordered) f.orders = all.filter((e) => e.type === 'order_placed').length;
    const stage = stageOf(f, ordered);
    const lastT = all.length ? all[all.length - 1].t : null;
    const personas = score(f, Object.assign({}, ctx, { orderedBefore: orderAt !== null && !ordered, idleMs: lastT === null ? 0 : Math.max(0, now - lastT) }), stage).list();
    const left = lastT !== null && now - lastT >= IDLE_MIN * 60000;
    const concern = ordered ? null : (personas.find((p) => p.group === 'concern') || null);
    const style = personas.find((p) => p.group === 'style') || null;
    // Bounced and browsing say less than a concern; a concern leads when there is one.
    const primary = concern || style || null;
    const tags = personas.map((p) => p.key);
    tags.push('stage:' + stage);
    if (concern) tags.push('concern:' + concern.key);
    if (left && !ordered) tags.push('left');
    return {
        v: VERSION, stage, ordered, left: left && !ordered,
        primary: primary ? primary.key : null, concern: concern ? concern.key : null, style: style ? style.key : null,
        personas, focus: focusOf(f), tags,
        metrics: {
            events: all.length, sessions: Math.max(f.sessions.size, num(ctx.sessions) || 0, all.length ? 1 : 0), pages: f.pages, products: f.products.size,
            searches: f.searches.length, active_seconds: Math.round(f.activeMs / 1000), timed: f.engaged.size > 0,
            cart_value: f.cart && stage !== 'ordered' && (f.cart.items === null || f.cart.items > 0) ? f.cart.value : null, currency: f.cart ? f.cart.currency : null,
            signals: f.signals.length, last_at: lastT ? new Date(lastT).toISOString() : null,
        },
    };
}

// One line for lists: "Left a cart · likely reason: Worried about delivery".
function summaryOf(a) {
    if (!a) return null;
    const c = a.concern && CATALOGUE[a.concern] ? CATALOGUE[a.concern].label : null;
    if (a.ordered) return 'Ordered';
    if (a.left) return STAGE_LABEL[a.stage] + (c ? ' · likely reason: ' + c : '');
    return (c || (a.style && CATALOGUE[a.style] ? CATALOGUE[a.style].label : STAGE_NOW[a.stage]));
}

// Tags written on the contact: persona:<key> for what was read with at least
// medium confidence, left:<stage> once the visit is over without an order.
const TAG_RE = /^(persona|left):/;
function contactTags(a) {
    if (!a) return [];
    const out = a.personas.filter((p) => p.confidence !== 'low').map((p) => 'persona:' + p.key);
    if (a.left && a.stage !== 'ordered') out.push('left:' + a.stage);
    return out;
}

module.exports = { VERSION, IDLE_MIN, STALL_MIN, WINDOW_DAYS, MAX_EVENTS, MIN_SCORE, CATALOGUE, GROUPS, STAGES, STAGE_LABEL, STAGE_NOW, stageLabel, SIGNAL_KINDS, LEAVING_KINDS, INFO_LABEL, TAG_RE, analyze, summaryOf, contactTags, features, normalize, _dur: dur };
