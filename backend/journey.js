'use strict';
// A visitor's path through the store, read from their storefront events
// (push_events rows). Pure: no database.
//
//   read(events)            the latest visit: entry page, exit page, the pages in
//                           between, the products they cared about most, and the
//                           micro-behaviour (signals) seen
//   identifiedOn(events)    the page the visitor was on when they gave a phone or
//                           email, and the product that page (or the visit) was about
//   messageFor(analysis)    which kind of message fits what personas.analyze() read
//   pageReport(list)        where a period's contacts were identified, by page type
//   payload(analysis)       the persona, path and message blocks webhooks carry
//
// Everything here is an estimate from behaviour, like the personas.
const personas = require('./personas');

const IDLE_MS = personas.IDLE_MIN * 60000;
const MAX_STEPS = 30;
const MAX_PRODUCTS = 5;
const MAX_SIGNALS = 15;

const PAGE_LABEL = {
    home: 'Home page', collection: 'Collection page', product: 'Product page', search: 'Search results', cart: 'Cart', checkout: 'Checkout',
    account: 'Account page', policy: 'Policy page', blog: 'Blog', page: 'Store page', other: 'Other page',
};
const PAGE_TYPES = Object.keys(PAGE_LABEL);
// The storefront script's page_type (Shopify's page type) when the address says nothing.
const HINT = { home: 'home', index: 'home', product: 'product', collection: 'collection', list_collections: 'collection', searchresults: 'search', search: 'search', cart: 'cart', page: 'page', blog: 'blog', article: 'blog', policy: 'policy' };

const short = (s, n = 80) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const iso = (t) => new Date(t).toISOString();
const numOrNull = (v) => { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n; };

// Address without the origin, the query and a locale prefix (/en-in/products/x -> /products/x).
function locOf(url) {
    const raw = String(url || '').replace(/^https?:\/\/[^/]+/i, '').split('#')[0].split('?')[0] || '/';
    const path = (raw.toLowerCase().replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/|$)/, '') || '/').replace(/(.)\/+$/, '$1').slice(0, 200);
    return { path, url: String(url || '').split('#')[0].split('?')[0].slice(0, 300) || null };
}
function typeOf(path, hint) {
    const p = String(path || '/');
    if (p === '/') return 'home';
    if (/\/products\/[^/]/.test(p)) return 'product';
    if (/^\/collections(\/|$)/.test(p)) return 'collection';
    if (/^\/search(\/|$)/.test(p)) return 'search';
    if (/^\/cart(\/|$)/.test(p)) return 'cart';
    if (/^\/checkouts?(\/|$)/.test(p) || /\/checkouts\//.test(p)) return 'checkout';
    if (/^\/(account|customer_authentication)(\/|$)/.test(p) || /^\/apps\/push\/account/.test(p)) return 'account';
    if (/^\/policies(\/|$)/.test(p)) return 'policy';
    if (/^\/blogs(\/|$)/.test(p)) return 'blog';
    if (/^\/pages(\/|$)/.test(p)) return 'page';
    return HINT[String(hint || '').toLowerCase()] || 'other';
}
// "Whey Protein – My Store" -> "Whey Protein"
const pageTitle = (t) => short(String(t || '').split(/\s[|–—]\s/)[0]);

function sorted(events, until) {
    const max = until === undefined || until === null ? Infinity : until;
    return (events || []).map(personas.normalize).filter((e) => e && e.t <= max).sort((a, b) => a.t - b.t);
}

// One step per page, in the order they were opened. Events on the same page
// (add to cart, time on page, signals) fill in that step.
function stepsOf(list) {
    const steps = [], known = new Map();   // product id -> what a product view said about it
    let cur = null;
    for (const e of list) if (e.type === 'product_viewed' && e.p.product_id) known.set(String(e.p.product_id), { title: e.p.title ? short(e.p.title) : null, price: numOrNull(e.p.price) });
    for (const e of list) {
        if (!e.url) continue;
        const loc = locOf(e.url);
        const type = typeOf(loc.path, e.type === 'page_viewed' ? e.p.page_type : null);
        // Checkout moves through several addresses (information, shipping, payment): one step.
        const same = cur && (cur.path === loc.path || (cur.type === 'checkout' && type === 'checkout'));
        if (!same) {
            cur = { type, path: loc.path, url: loc.url, title: null, product: null, at: iso(e.t), pv: new Map() };
            steps.push(cur);
        } else if (cur.type === 'other' && type !== 'other') cur.type = type;
        const p = e.p;
        if (e.type === 'product_viewed' && p.product_id) {
            cur.product = { product_id: String(p.product_id), title: p.title ? short(p.title) : null, price: numOrNull(p.price), url: loc.url };
            if (p.title) cur.title = short(p.title);
        } else if ((e.type === 'page_viewed' || e.type === 'collection_viewed') && p.title && !cur.title) cur.title = pageTitle(p.title);
        else if (e.type === 'searched' && p.query) cur.title = 'Search: ' + short(p.query, 60);
        else if (e.type === 'page_engaged') {
            const key = String(p.pv || e.t);
            cur.pv.set(key, Math.max(cur.pv.get(key) || 0, Math.min(Number(p.active_ms) || 0, 30 * 60000)));
        }
        // Back on a product page without a fresh product view: the events on it still say which product.
        if (!cur.product && cur.type === 'product' && p.product_id) {
            const k = known.get(String(p.product_id)) || {};
            cur.product = { product_id: String(p.product_id), title: k.title || (p.title ? short(p.title) : null), price: k.price !== undefined ? k.price : numOrNull(p.price), url: loc.url };
            if (!cur.title && cur.product.title) cur.title = cur.product.title;
        }
    }
    return steps.map((s) => {
        let ms = 0;
        for (const v of s.pv.values()) ms += v;
        return { type: s.type, label: PAGE_LABEL[s.type], path: s.path, url: s.url, title: s.title || (s.type === 'home' ? 'Home' : null), product: s.product, at: s.at, seconds: s.pv.size ? Math.round(ms / 1000) : null };
    });
}
const stepOut = (s) => (s ? { type: s.type, label: s.label, path: s.path, url: s.url, title: s.title, at: s.at } : null);

// The same score personas.focusOf() ranks by: carted beats studied beats glanced at.
function interestOf(f) {
    const list = [];
    for (const r of f.products.values()) {
        const score = r.views + (r.carted ? 4 : 0) + Math.min(6, r.activeMs / 20000) + r.signals.size + Math.max(0, r.sids.size - 1) * 2;
        list.push({
            product_id: r.id, title: r.title, url: r.url, price: r.price, views: r.views, seconds: Math.round(r.activeMs / 1000), visits: Math.max(1, r.sids.size),
            added_to_cart: !!r.carted, score: Math.round(score * 10) / 10, level: r.carted || score >= 6 ? 'high' : score >= 3 ? 'medium' : 'low', last: r.lastT,
        });
    }
    list.sort((a, b) => b.score - a.score || b.last - a.last);
    return list.slice(0, MAX_PRODUCTS).map((p) => { const o = Object.assign({}, p); delete o.last; return o; });
}
function microOf(f) {
    const by = new Map();
    for (const s of f.signals) {
        const m = by.get(s.kind) || { kind: s.kind, count: 0, product_id: null, last_at: null };
        m.count++; m.product_id = s.productId || m.product_id; m.last_at = iso(s.t);
        by.set(s.kind, m);
    }
    return [...by.values()].sort((a, b) => b.count - a.count).slice(0, MAX_SIGNALS);
}

// events: push_events rows ({ type, props, page_url, ts, sid }), any order.
function read(events, { now } = {}) {
    const t = now ? new Date(now).getTime() : Date.now();
    const all = sorted(events, t + 5 * 60000);
    if (!all.length) return null;
    // The latest visit: back from the last event until a quiet gap.
    let start = all.length - 1;
    while (start > 0 && all[start].t - all[start - 1].t < IDLE_MS) start--;
    const visit = all.slice(start);
    const steps = stepsOf(visit);
    const f = personas.features(all);
    const byType = {};
    let seconds = 0, timed = false;
    for (const s of steps) { byType[s.type] = (byType[s.type] || 0) + 1; if (s.seconds !== null) { seconds += s.seconds; timed = true; } }
    const products = interestOf(f);
    return {
        visit: { started_at: iso(visit[0].t), ended_at: iso(visit[visit.length - 1].t), pages: steps.length, seconds: timed ? seconds : null, events: visit.length },
        entry: stepOut(steps[0]), exit: stepOut(steps[steps.length - 1]),
        steps: steps.slice(-MAX_STEPS).map((s) => ({ type: s.type, path: s.path, title: s.title, at: s.at, seconds: s.seconds })),
        by_type: byType,
        products, top_product: products[0] || null,
        micro: microOf(f),
    };
}

// The page the visitor was on when they were identified, and the product that
// page or the visit so far was about. Called at that moment with the events
// stored so far; `at` only cuts later events off when reading back.
function identifiedOn(events, at) {
    const steps = stepsOf(sorted(events, at ? new Date(at).getTime() : null));
    const s = steps[steps.length - 1];
    if (!s) return null;
    let product = s.product, from = product ? 'page' : null;
    if (!product) for (let i = steps.length - 2; i >= 0 && !product; i--) if (steps[i].product) { product = steps[i].product; from = 'last_viewed'; }
    return { type: s.type, label: s.label, path: s.path, url: s.url, title: s.title, product: product || null, product_from: from };
}

// ------------------------------------------------------------ which message fits
const BY_CONCERN = {
    price_sensitive: ['offer', 'An offer or coupon'], shipping_concern: ['delivery_info', 'Delivery time, charge and COD'], returns_concern: ['returns_info', 'Return and refund reassurance'],
    trust_seeker: ['social_proof', 'Reviews and proof'], product_doubt: ['product_info', 'Product information'], size_unsure: ['size_guide', 'Size guide and exchange promise'],
    variant_undecided: ['recommendation', 'Recommend one option'], payment_concern: ['payment_help', 'COD or an easier payment'], stock_blocked: ['back_in_stock', 'Back in stock or an alternative'],
    support_seeker: ['human_help', 'A person reaches out'], search_frustrated: ['search_help', 'What they searched for'],
};
const BY_STAGE = {
    ordered: ['thank_you', 'Thank you, reorder later'], payment: ['checkout_reminder', 'Finish the payment'], checkout: ['checkout_reminder', 'Finish checkout'],
    cart: ['cart_reminder', 'Cart reminder'], product: ['product_reminder', 'Reminder of the product they looked at'], browsing: ['bestsellers', 'Best-sellers or new arrivals'],
};
const MESSAGE_TYPES = [...new Set(Object.values(BY_CONCERN).concat(Object.values(BY_STAGE)).map((m) => m[0]))];

// a: what personas.analyze() returned. Null when nothing useful can be said (a bounce).
function messageFor(a) {
    if (!a || !a.stage) return null;
    const product = a.focus ? { product_id: a.focus.product_id, title: a.focus.title, url: a.focus.url, price: a.focus.price } : null;
    const concern = !a.ordered && a.concern ? (a.personas || []).find((p) => p.key === a.concern) : null;
    if (concern && BY_CONCERN[concern.key]) {
        const m = BY_CONCERN[concern.key], cat = personas.CATALOGUE[concern.key] || {};
        return { type: m[0], label: m[1], based_on: 'concern', concern: concern.key, why: concern.label + (concern.reasons && concern.reasons[0] ? ': ' + concern.reasons[0] : ''), hint: cat.action || null, product };
    }
    const m = BY_STAGE[a.ordered ? 'ordered' : a.stage];
    if (!m) return null;
    return { type: m[0], label: m[1], based_on: 'stage', concern: null, why: personas.stageLabel(a.ordered ? 'ordered' : a.stage, true), hint: null, product };
}

// ------------------------------------------------------------ where contacts were identified
// list: identified_on values (null for contacts identified before this was recorded).
function pageReport(list) {
    const rows = list || [];
    const by = {}, pages = new Map();
    let recorded = 0;
    for (const o of rows) {
        if (!o || !o.type) continue;
        recorded++;
        by[o.type] = (by[o.type] || 0) + 1;
        const key = o.type === 'checkout' ? 'checkout' : o.path || o.type;
        const p = pages.get(key) || { type: o.type, label: PAGE_LABEL[o.type] || o.type, path: o.type === 'checkout' ? null : o.path || null, title: o.type === 'checkout' ? 'Checkout' : o.title || null, contacts: 0 };
        p.contacts++; if (!p.title && o.title) p.title = o.title;
        pages.set(key, p);
    }
    return {
        total: rows.length, recorded,
        by_type: Object.keys(by).map((k) => ({ type: k, label: PAGE_LABEL[k] || k, contacts: by[k], share: recorded ? Math.round((by[k] / recorded) * 1000) / 10 : 0 })).sort((a, b) => b.contacts - a.contacts),
        top_pages: [...pages.values()].sort((a, b) => b.contacts - a.contacts).slice(0, 5),
    };
}

// ------------------------------------------------------------ for webhooks
// The blocks a webhook carries about one visitor: where they stopped, what we
// read (personas with the behaviour behind each), the path, the products and
// which message fits. a: personas.analyze() with a.journey from read().
function payload(a) {
    if (!a || !a.metrics || !a.metrics.events) return {};
    const j = a.journey || null;
    const cat = (k) => personas.CATALOGUE[k] || {};
    return {
        stage: a.stage, stage_label: personas.stageLabel(a.stage, !!a.left), ordered: !!a.ordered, left: !!a.left,
        summary: personas.summaryOf(a),
        persona: a.primary ? { key: a.primary, label: cat(a.primary).label || a.primary, group: cat(a.primary).group || null } : null,
        personas: (a.personas || []).map((p) => ({ key: p.key, label: p.label, group: p.group, confidence: p.confidence, score: p.score, reasons: (p.reasons || []).slice(0, 4), means: cat(p.key).means || null })),
        left_reason: a.left && a.concern ? { key: a.concern, label: cat(a.concern).label || a.concern } : null,
        suggested_message: messageFor(a),
        journey: j ? { started_at: j.visit.started_at, ended_at: j.visit.ended_at, pages: j.visit.pages, seconds: j.visit.seconds, entry: j.entry, exit: j.exit, steps: j.steps, by_type: j.by_type } : null,
        interest: j ? { top_product: j.top_product, products: j.products } : null,
        micro_behaviours: j ? j.micro : [],
        metrics: { sessions: a.metrics.sessions, pages: a.metrics.pages, products: a.metrics.products, searches: a.metrics.searches, active_seconds: a.metrics.active_seconds, cart_value: a.metrics.cart_value, currency: a.metrics.currency },
    };
}

module.exports = { PAGE_LABEL, PAGE_TYPES, MESSAGE_TYPES, locOf, typeOf, read, identifiedOn, messageFor, pageReport, payload, IDLE_MS };
