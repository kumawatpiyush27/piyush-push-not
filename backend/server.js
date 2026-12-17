// Push Notification Backend - CLEANED & FIXED - Vercel Force Update

require('dotenv').config();
const express = require('express');
const webPush = require('web-push');
const path = require('path');
const crypto = require('crypto'); // Restored for HMAC
const jwt = require('jsonwebtoken'); // Added for SSO
const SubscriptionModel = require('./subscriptionModel');
const cors = require('cors');
const { Pool } = require('pg');
const automations = require('./automations');
const auth = require('./auth');
const { SERVICE_WORKER_SOURCE } = require('./sw-source');
const media = require('./media');
const analytics = require('./analytics');
const usage = require('./usage');
const plans = require('./plans');
const entitlements = require('./entitlements');
const tips = require('./tips');
const popups = require('./popups');
const profiles = require('./profiles');
const rewards = require('./rewards');
const webhooks = require('./webhooks');
const intent = require('./intent');
const visitors = require('./visitors');
const insights = require('./visitor-insights');
const checkouts = require('./checkouts');
const withdrawPage = require('./withdraw');
const privacy = require('./privacy');
const retention = require('./retention');

const app = express();

// Middleware
app.use(cors());
app.use(express.json({
    limit: '1mb',   // Shopify order webhooks with many lines pass 100kb
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));
app.use(express.urlencoded({ extended: true }));
// Broken JSON or an oversized body: a short JSON answer, never a stack trace.
app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
        return res.status(err.type === 'entity.too.large' ? 413 : 400).json({ success: false, error: err.type === 'entity.too.large' ? 'Body too large' : 'Send valid JSON' });
    }
    next(err);
});
app.use(express.static(path.join(__dirname, 'public')));
// Browsers ask for /favicon.ico on every dashboard page; use the Retner logo.
app.get('/favicon.ico', (req, res) => res.redirect(301, '/logo.png'));

// Database Pool
// Database Pool (Lazy Init)
let pool;
const getPool = () => {
    if (!pool) {
        // DB_BACKEND=mongo switches every query to MongoDB (see mongo/index.js);
        // anything else keeps the Postgres pool exactly as before.
        if (process.env.DB_BACKEND === 'mongo') {
            pool = require('./mongo').createPool();
            return pool;
        }
        if (!process.env.DATABASE_URL) {
            console.error("❌ DATABASE_URL is missing!");
            throw new Error("DATABASE_URL is missing");
        }
        pool = new Pool({
            connectionString: process.env.DATABASE_URL,
            ssl: { rejectUnauthorized: false }
        });
    }
    return pool;
};

// Init Campaign Table
const initCampaignTable = async () => {
    const query = `
        CREATE TABLE IF NOT EXISTS campaigns (
            id SERIAL PRIMARY KEY,
            store_id TEXT,
            title TEXT,
            message TEXT,
            url TEXT,
            image TEXT,
            sent_count INTEGER,
            clicks INTEGER DEFAULT 0,
            revenue DECIMAL(10,2) DEFAULT 0.00
        );
    `;
    try {
        await getPool().query(query);

        // Migration for existing tables
        try {
            await getPool().query('ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS clicks INTEGER DEFAULT 0');
            await getPool().query('ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS revenue DECIMAL(10,2) DEFAULT 0.00');
            await getPool().query('ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS buttons JSONB');
            await getPool().query('ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS segment TEXT');
            console.log('✅ Campaigns table migrated');
        } catch (e) { console.log('Migration note:', e.message); }

    } catch (e) { console.error('❌ Campaign table error:', e && e.message); }
};
// Init Stores Table
const initStoresTable = async () => {
    const query = `
        CREATE TABLE IF NOT EXISTS stores (
            id SERIAL PRIMARY KEY,
            store_id TEXT UNIQUE,
            password TEXT,
            store_name TEXT,
            created_at TIMESTAMP DEFAULT NOW()
        );
    `;
    try { 
        await getPool().query(query); 
        console.log('✅ Stores table ready'); 
        // Migration: Add direct_prompt_enabled
        try {
            await getPool().query('ALTER TABLE stores ADD COLUMN IF NOT EXISTS direct_prompt_enabled BOOLEAN DEFAULT FALSE');
            console.log('✅ Stores table migrated: direct_prompt_enabled added');
        } catch(e) { console.log('Migration note (stores):', e.message); }
    }
    catch (e) { console.error('❌ Stores table error:', e && e.message); }
};


// Service Worker - Serve Directly
app.get('/sw.js', (req, res) => {
    res.set('Service-Worker-Allowed', '/');
    res.set('Content-Type', 'application/javascript');
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate'); // Force no cache
    // The click-tracking address inside the worker follows APP_URL (AWS), not the old Vercel host.
    res.status(200).send(SERVICE_WORKER_SOURCE.split('https://push-retner.vercel.app').join((process.env.APP_URL || 'https://push-retner.vercel.app').replace(/\/$/, '')));
});

// --- ANALYTICS TRACKING ROUTES ---

// Legacy click counter (old service workers). Clicks are now counted by the
// signed /track-click redirect, so this only accepts real campaign ids.
app.get('/api/track/click', async (req, res) => {
    const id = parseInt(req.query.id, 10);
    if (!Number.isSafeInteger(id)) return res.status(400).send('Missing ID');
    res.status(200).send('OK');
});

// --- SHOPIFY WEBHOOK HELPERS & GDPR ---
const verifyShopifyWebhook = (req, res, next) => {
    // Shopify expects 401 for a bad signature. No secret or no raw body: fail closed.
    const hmac = req.get('X-Shopify-Hmac-Sha256');
    const secret = process.env.SHOPIFY_API_SECRET;
    if (!hmac || !secret || !req.rawBody) return res.status(401).send('Unauthorized');
    try {
        const want = crypto.createHmac('sha256', secret).update(req.rawBody).digest();
        const got = Buffer.from(String(hmac), 'base64');
        if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(401).send('Unauthorized');
        next();
    } catch (e) {
        console.error('HMAC error:', e.message);
        return res.status(401).send('Unauthorized');
    }
};

// MANDATORY GDPR WEBHOOKS
app.post('/webhooks/shopify/redact/customer', verifyShopifyWebhook, async (req, res) => {
    try {
        const b = req.body || {}; const shop = String(b.shop_domain || req.headers['x-shopify-shop-domain'] || '').split('.')[0].toLowerCase();
        const c = b.customer || {};
        if (shop) await profiles.redact(getPool(), shop, { customerId: c.id, email: c.email, phone: c.phone });
    } catch (e) { console.error('Customer redact error:', e.message); }
    res.status(200).send();
});
app.post('/webhooks/shopify/redact/shop', verifyShopifyWebhook, async (req, res) => {
    try {
        const b = req.body || {}; const shop = String(b.shop_domain || req.headers['x-shopify-shop-domain'] || '').split('.')[0].toLowerCase();
        if (shop) console.log('Shop redact:', shop, 'rows removed:', await profiles.redactShop(getPool(), shop));
    } catch (e) { console.error('Shop redact error:', e.message); return res.status(500).send(); }
    res.status(200).send();
});
app.post('/webhooks/shopify/data/customer', verifyShopifyWebhook, async (req, res) => {
    // Kept for the merchant: Settings → Privacy lists it with a data export.
    try {
        const b = req.body || {}; const shop = String(b.shop_domain || req.headers['x-shopify-shop-domain'] || '').split('.')[0].toLowerCase();
        if (shop) await privacy.record(getPool(), shop, b);
    } catch (e) { console.error('Data request error:', e.message); return res.status(500).send(); }
    res.status(200).send();
});

// Connection-level database errors (worth a retry), as opposed to bad data or bugs.
function isTransientDbError(e) {
    if (!e) return false;
    const code = String(e.code || '');
    if (['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', '57P01', '57P03', '53300', '08000', '08003', '08006', '08001', '40001', '40P01'].indexOf(code) !== -1) return true;
    const name = String(e.name || '');
    if (/^Mongo(Network|ServerSelection|NotConnected|PoolCleared)/.test(name)) return true;
    return /timeout|connection terminated|Connection terminated|socket hang up/i.test(String(e.message || ''));
}

// 2. Track Revenue (Shopify Webhook)
app.post('/webhooks/shopify/order', verifyShopifyWebhook, async (req, res) => {
    console.log('Webhook Received: Order Create (Verified)');
    // Shopify delivers webhooks at least once: handle each order only once, or
    // profile totals and campaign revenue would be counted twice.
    // Each step that counts something claims it on its own (order, order_emit,
    // order_revenue): a retry after a partial failure redoes only what is missing.
    const dedupeStore = String(req.headers['x-shopify-shop-domain'] || '').split('.')[0].toLowerCase();
    const dedupeRef = req.body && req.body.id ? String(req.body.id) : null;
    const once = async (kind, fn) => {
        if (!dedupeStore || !dedupeRef) return fn();
        await intent.ensureTables(getPool());
        if (!(await intent.claim(getPool(), dedupeStore, kind, dedupeRef))) return;
        try { await fn(); } catch (e) { await intent.release(getPool(), dedupeStore, kind, dedupeRef).catch(() => {}); throw e; }
    };
    try {
        const { id, total_price, landing_site, landing_site_ref, checkout_id, checkout_token, cart_token } = req.body;

        const db = getPool();
        
        // 0. Stop cart reminders for carts that turned into an order
        try {
            const token = automations.normalizeCartToken(cart_token);
            if (token) {
                await db.query(`UPDATE push_carts SET status = 'purchased' WHERE cart_token = $1 AND status = 'active'`, [token]);
            }
        } catch(err) { console.error('Failed to mark cart purchased:', err.message); }

        // 0b. Attach the order's email/phone/customer to the shopper's contact profile
        try {
            const shopDomainForStore = req.headers['x-shopify-shop-domain'];
            const storeIdForOrder = shopDomainForStore ? String(shopDomainForStore).split('.')[0].toLowerCase() : null;
            if (storeIdForOrder) {
                const token = automations.normalizeCartToken(cart_token);
                let endpointHint = null;
                if (token) { const r = await db.query('SELECT endpoint FROM push_carts WHERE cart_token = $1 ORDER BY updated_at DESC LIMIT 1', [token]); endpointHint = r.rows[0] ? r.rows[0].endpoint : null; }
                if (!endpointHint && token) { const r2 = await db.query('SELECT endpoint FROM subscriptions WHERE store_id = $1 AND cart_token = $2 LIMIT 1', [storeIdForOrder, token]); endpointHint = r2.rows[0] ? r2.rows[0].endpoint : null; }
                const vid = visitors.vidOfOrder(req.body);
                const vidProfile = vid ? await visitors.profileOf(db, storeIdForOrder, vid) : null;
                const op = await profiles.fromOrder(db, storeIdForOrder, req.body, endpointHint, vidProfile);
                // Third-party checkouts (GoKwik, Shopflo, …) end in a Shopify order: stop their recovery.
                { const o = req.body || {}; await checkouts.markOrdered(db, storeIdForOrder, { phone: o.phone || (o.billing_address && o.billing_address.phone) || (o.shipping_address && o.shipping_address.phone) || (o.customer && o.customer.phone),
                    email: o.email || o.contact_email || (o.customer && o.customer.email), cartToken: o.cart_token, orderId: o.name || (o.id != null ? String(o.id) : null), total: o.total_price }).catch((e) => console.error('Checkout recovery stop failed:', e.message)); }
                if (op && op.id && vid) await visitors.afterResolve(db, storeIdForOrder, vid, op.id, 'order', String(req.body.id || '')).catch((e) => console.error('Visitor link (order) failed:', e.message));
                if (op && op.id) {
                    const { rows: pr } = await db.query('SELECT * FROM push_profiles WHERE id = $1', [op.id]);
                    const o = req.body || {};
                    if (pr[0]) await once('order_emit', () => webhooks.emit(db, storeIdForOrder, 'order.placed', { customer: intent.customerOf(pr[0]), order: {
                        id: String(o.id), name: o.name || null, total: parseFloat(o.total_price || 0) || 0, currency: o.currency || null,
                        item_count: Array.isArray(o.line_items) ? o.line_items.reduce((n, li) => n + (Number(li.quantity) || 0), 0) : null,
                        discount_codes: Array.isArray(o.discount_codes) ? o.discount_codes.map((d) => d.code).filter(Boolean) : [],
                        created_at: o.created_at || null } }));
                }
            }
        } catch (pe) {
            console.error('Profile from order failed:', pe.message);
            // Database briefly unreachable: answer 500 (before campaign revenue is
            // counted) so Shopify sends the order again. A code error is not retried:
            // Shopify drops a webhook subscription that keeps failing.
            if (isTransientDbError(pe)) throw pe;
        }

        // 1. Identify Campaign
        let campaignId = null;
        const urlToCheck = landing_site || landing_site_ref || '';
        const match = urlToCheck.match(/push_camp_(\d+)/);

        if (match && match[1]) {
            campaignId = parseInt(match[1]);
            console.log(`💰 Attributing Order ${id} to Campaign ${campaignId}. Value: ${total_price}`);

            // Revenue of this store's own campaign only, once per order.
            await once('order_revenue', () => getPool().query('UPDATE campaigns SET revenue = revenue + $1 WHERE id = $2 AND store_id = $3', [parseFloat(total_price || 0), campaignId, dedupeStore]));
        } else {
            console.log('No Push Attribution found for Order', id);
        }
        res.status(200).send('OK');
    } catch (e) {
        console.error('Order webhook error:', e.message);
        // Shopify retries; steps already done are claimed and skipped.
        res.status(500).send('Error');
    }
});

// Root
app.get('/', (req, res) => {
    res.json({ status: 'running', service: 'Push Notification API' });
});

// Admin Redirect
app.get('/admin', (req, res) => {
    res.redirect('/store-admin');
});

// Legacy direct subscribe endpoints (the Shopify app proxy handles real
// storefront traffic). Only real Web Push endpoints are accepted.
// Old storefront scripts. Only through Shopify's signed app proxy: the store comes
// from the signature and a customer id is never taken from the browser.
async function legacySubscribe(req, res) {
    if (!withdrawPage.verifyProxy(req.query, process.env.SHOPIFY_API_SECRET)) return res.status(401).json({ success: false, error: 'unauthorized' });
    try {
        const b = req.body || {};
        if (!automations.isValidPushEndpoint(b.endpoint) || !b.keys || typeof b.keys !== 'object') {
            return res.status(400).json({ success: false, error: 'Invalid subscription' });
        }
        const proxyCustomer = /^\d{1,20}$/.test(String(req.query.logged_in_customer_id || '')) ? String(req.query.logged_in_customer_id) : null;
        await SubscriptionModel.create({ endpoint: b.endpoint, keys: { p256dh: String(b.keys.p256dh || ''), auth: String(b.keys.auth || '') },
            storeId: withdrawPage.storeOf(req.query), customerId: proxyCustomer, cartToken: automations.normalizeCartToken(b.cartToken) });
        res.json({ success: true });
    } catch (err) {
        console.error('Subscribe error:', err.message);
        res.status(500).json({ success: false, error: 'Server error' });
    }
}
app.post('/subscribe', legacySubscribe);
app.post('/apps/push/subscribe', legacySubscribe);

// Storefront event collector, reached through the Shopify app proxy (same origin
// for the shop, signed by Shopify). Events from here never identify a shopper on
// their own: identification needs the popup, a login or checkout.
// Requests come through Shopify's proxy, so the client IP is not usable: limit per
// visitor and per store instead (per minute, per server instance).
const collectorPerVisitor = require('./rateLimit').create({ max: parseInt(process.env.COLLECTOR_MAX_PER_VISITOR, 10) || 60 });
const collectorPerStore = require('./rateLimit').create({ max: parseInt(process.env.COLLECTOR_MAX_PER_STORE, 10) || 6000 });
app.post('/apps/push/e', express.text({ type: ['text/plain', 'application/octet-stream'], limit: '64kb' }), async (req, res) => {
    if (!withdrawPage.verifyProxy(req.query, process.env.SHOPIFY_API_SECRET)) return res.status(401).end();
    const storeId = withdrawPage.storeOf(req.query);
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).end(); } }
    const vid = body && typeof body.vid === 'string' ? body.vid.slice(0, 64) : '';
    if (!collectorPerStore(storeId) || !collectorPerVisitor(storeId + ':' + vid)) return res.status(429).set('Retry-After', '60').end();
    try {
        const r = await visitors.ingest(getPool(), storeId, body, { source: 'script', userAgent: req.get('user-agent') });
        res.status(r.error ? 400 : 204).end();
    } catch (e) { console.error('Collector error:', e.message); res.status(500).end(); }
});

// Third-party checkout webhooks (GoKwik, Shopflo, FlexyPe, Shiprocket Checkout, …).
// The secret in the path identifies the store; see checkouts.js.
const checkoutHookLimit = require('./rateLimit').create({ max: parseInt(process.env.CHECKOUT_HOOK_MAX_PER_MIN, 10) || 600 });
app.post('/hooks/checkout/:provider/:secret', express.text({ type: ['text/plain'], limit: '256kb' }), async (req, res) => {
    if (!checkoutHookLimit(req.params.secret)) return res.status(429).set('Retry-After', '60').json({ ok: false });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ ok: false, error: 'Send JSON' }); } }
    try {
        const r = await checkouts.receive(getPool(), req.params.provider, req.params.secret, body);
        if (r.status === 404) return res.status(404).json({ ok: false });
        res.json({ ok: true, result: r.result });
    } catch (e) { console.error('Checkout webhook error:', e.message); res.status(500).json({ ok: false }); }   // 5xx: the checkout retries
});

app.post('/apps/push/link-cart', async (req, res) => {
    if (!withdrawPage.verifyProxy(req.query, process.env.SHOPIFY_API_SECRET)) return res.status(401).json({ error: 'unauthorized' });
    try {
        const { endpoint, cartToken } = req.body || {};
        const token = automations.normalizeCartToken(cartToken);
        if (!automations.isValidPushEndpoint(endpoint) || !token) return res.status(400).json({ error: 'Missing endpoint or cartToken' });
        const customerId = /^\d{1,20}$/.test(String(req.query.logged_in_customer_id || '')) ? String(req.query.logged_in_customer_id) : null;
        await getPool().query(
            'UPDATE subscriptions SET cart_token = $1, customer_id = COALESCE($2, customer_id), last_seen_at = NOW() WHERE endpoint = $3',
            [token, customerId, endpoint]
        );
        res.json({ success: true });
    } catch (error) {
        console.error('Link cart error:', error.message);
        res.status(500).json({ error: 'Server error' });
    }
});

// GET /apps/push/config (For Extension)
// Shopper "stop messages" page on the store's own domain (Shopify app proxy).
// Rendered inside the store theme (application/liquid). Withdraw only.
function proxyStore(req, res) {
    if (!withdrawPage.verifyProxy(req.query, process.env.SHOPIFY_API_SECRET)) { res.status(401).send('Unauthorized'); return null; }
    const storeId = withdrawPage.storeOf(req.query);
    if (!storeId) { res.status(400).send('Missing shop'); return null; }
    return storeId;
}
app.get('/apps/push/withdraw', (req, res) => {
    if (!proxyStore(req, res)) return;
    res.set('Content-Type', 'application/liquid').send(withdrawPage.formHtml());
});
app.post('/apps/push/withdraw', async (req, res) => {
    const storeId = proxyStore(req, res); if (!storeId) return;
    const f = withdrawPage.parseForm(req.body);
    res.set('Content-Type', 'application/liquid');
    if (f.error) return res.status(400).send(withdrawPage.formHtml({ error: f.error }));
    try {
        const db = getPool();
        const r = await profiles.withdraw(db, storeId, { phone: f.phone, email: f.email, channels: f.channels, source: 'withdraw_page', text: 'Stop marketing messages' });
        if (r.found) webhooks.emit(db, storeId, 'consent.changed', { customer: { profile_id: r.profile_id }, status: 'withdrawn', channels: r.withdrawn, source: 'withdraw_page' }).catch(() => {});
        res.send(withdrawPage.doneHtml(f.channels));
    } catch (e) {
        console.error('Withdraw page error:', e.message);
        res.status(500).send(withdrawPage.formHtml({ error: 'Something went wrong. Please try again in a minute.' }));
    }
});

// Same withdraw page for the Shopify app's proxy route (/apps/push/withdraw on the
// storefront): the app verifies Shopify's proxy signature with its own secret and
// relays here with the app token, so this backend needs no copy of that secret.
// These two sit above app.use('/my-store', auth.requireStore), so they name the
// check themselves; without it req.fromApp was never set and every call got 403.
app.get('/my-store/withdraw', auth.requireStore, (req, res) => {
    if (!req.fromApp) return res.status(403).send('forbidden');
    res.set('Content-Type', 'application/liquid').send(withdrawPage.formHtml());
});
app.post('/my-store/withdraw', auth.requireStore, async (req, res) => {
    if (!req.fromApp) return res.status(403).send('forbidden');
    const f = withdrawPage.parseForm(req.body);
    res.set('Content-Type', 'application/liquid');
    if (f.error) return res.status(400).send(withdrawPage.formHtml({ error: f.error }));
    try {
        const db = getPool();
        const r = await profiles.withdraw(db, req.storeId, { phone: f.phone, email: f.email, channels: f.channels, source: 'withdraw_page', text: 'Stop marketing messages' });
        if (r.found) webhooks.emit(db, req.storeId, 'consent.changed', { customer: { profile_id: r.profile_id }, status: 'withdrawn', channels: r.withdrawn, source: 'withdraw_page' }).catch(() => {});
        res.send(withdrawPage.doneHtml(f.channels));
    } catch (e) {
        console.error('Withdraw page error:', e.message);
        res.status(500).send(withdrawPage.formHtml({ error: 'Something went wrong. Please try again in a minute.' }));
    }
});

app.get('/apps/push/config', async (req, res) => {
    try {
        const { shop } = req.query;
        if (!shop) return res.json({ success: false, error: 'No shop provided' });

        const shopHandle = shop.split('.')[0];
        const db = getPool();
        const result = await db.query('SELECT direct_prompt_enabled FROM stores WHERE store_id = $1', [shopHandle]);
        
        if (result.rows.length > 0) {
            res.json({ 
                success: true, 
                direct_prompt_enabled: result.rows[0].direct_prompt_enabled 
            });
        } else {
            res.json({ success: true, direct_prompt_enabled: false });
        }
    } catch (error) {
        console.error('Config fetch error:', error && error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// =====================================================
// 🔐 STORE AUTHENTICATION
// =====================================================

const OPEN_FROM_SHOPIFY = 'Open the dashboard from your Shopify admin: Apps → Retner SmartPush → Open Dashboard.';

function storeSessionPayload(storeId, storeName) {
    return {
        id: storeId,
        name: storeName || storeId,
        domain: `${storeId}.myshopify.com`,
        token: auth.issueStoreToken(storeId),
    };
}

// Login with a dashboard password (set from Settings after opening the
// dashboard from Shopify). There is no master password.
app.post('/store-login', async (req, res) => {
    const storeId = String((req.body && req.body.storeId) || '').trim().toLowerCase();
    const password = String((req.body && req.body.password) || '');
    try {
        await initStoresTable();
        const db = getPool();
        const result = await db.query('SELECT store_id, store_name, password FROM stores WHERE store_id = $1', [storeId]);
        const store = result.rows[0];
        const check = store ? auth.verifyPassword(store.password, password) : { ok: false };
        if (!check.ok) {
            return res.status(401).json({ success: false, error: `Invalid store ID or password. ${OPEN_FROM_SHOPIFY}` });
        }
        if (check.needsUpgrade) {
            await db.query('UPDATE stores SET password = $2 WHERE store_id = $1', [storeId, auth.hashPassword(password)]);
        }
        res.json({ success: true, store: storeSessionPayload(storeId, store.store_name) });
    } catch (err) {
        console.error('Login Server Error:', err.message);
        res.status(500).json({ success: false, error: 'Server error' });
    }
});

// Self-registration is disabled: anyone could have registered (or
// re-registered) any store id. Accounts are created by opening the dashboard
// from the Shopify app.
app.post('/store-register', (req, res) => {
    res.status(403).json({ success: false, error: `New accounts are created automatically. ${OPEN_FROM_SHOPIFY}` });
});

// Passwords are never revealed.
app.post('/store-forgot', (req, res) => {
    res.json({ success: false, error: `For security, passwords can't be shown. ${OPEN_FROM_SHOPIFY} Then set a new password in Settings.` });
});

// Campaign click tracking. Links are signed so this cannot be abused as an
// open redirect; unsigned (old) links show a confirmation page instead.
app.get('/track-click', async (req, res) => {
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    const c = req.query.c;
    let target;
    try { target = new URL(url); } catch { return res.status(400).send('Invalid link'); }
    if (!/^https?:$/.test(target.protocol)) return res.status(400).send('Invalid link');

    if (c && automations.verifyCampaignClick(c, url, req.query.s)) {
        const cid = parseInt(c, 10);
        const db = getPool();
        Promise.all([
            db.query('UPDATE campaigns SET clicks = COALESCE(clicks, 0) + 1 WHERE id = $1', [cid]),
            db.query('INSERT INTO push_campaign_clicks (campaign_id, store_id) SELECT id, store_id FROM campaigns WHERE id = $1', [cid]),
        ]).catch((e) => console.error('Click tracking error:', e.message));
        return res.redirect(302, url);
    }
    const safe = target.toString().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    res.status(200).send(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Continue</title>
<div style="font-family:sans-serif;max-width:480px;margin:60px auto;padding:0 16px;text-align:center">
<p>You are leaving Retner SmartPush.</p><p style="word-break:break-all;color:#555">${safe}</p>
<a href="${safe}" rel="noopener noreferrer" style="display:inline-block;margin-top:12px;padding:10px 18px;background:#2563EB;color:#fff;border-radius:6px;text-decoration:none">Continue</a></div>`);
});

// Automation click tracking (signed links from automated pushes).
app.get('/n/c', async (req, res) => {
    const logId = parseInt(req.query.l, 10);
    const url = typeof req.query.u === 'string' ? req.query.u : '';
    if (!Number.isSafeInteger(logId) || !automations.verifyAutomationClick(logId, url, req.query.s)) {
        return res.status(400).send('Invalid link');
    }
    try { await automations.recordClick(getPool(), logId); } catch (e) { console.error('Automation click error:', e.message); }
    res.redirect(302, url);
});

// Uploaded images (campaign images, icons, logos). Public on purpose: push
// services and shoppers' browsers download them. Ids are unguessable hashes.
app.get('/m/:file', async (req, res) => {
    const m = String(req.params.file).match(/^([a-f0-9]{32})[.](jpg|png|webp)$/);
    if (!m) return res.status(404).send('Not found');
    try {
        const img = await media.loadImage(getPool(), m[1]);
        if (!img) return res.status(404).send('Not found');
        res.set('Content-Type', img.mime);
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.set('CDN-Cache-Control', 'public, max-age=31536000, immutable');
        res.set('X-Content-Type-Options', 'nosniff');
        res.send(img.bytes);
    } catch (e) {
        console.error('Image serve error:', e.message);
        res.status(500).send('Error');
    }
});

app.get('/api/vapid-public-key', (req, res) => {
    res.json({ publicKey: automations.primaryVapidPublicKey() });
});

// The dashboard is a static app (backend/public/app). The store session from
// an SSO link is injected into it; otherwise it uses the saved session or
// shows the login screen.
const DASHBOARD_FILE = path.join(__dirname, 'public', 'app', 'index.html');
let dashboardCache = null;
function dashboardHtml(injectedStore) {
    if (!dashboardCache || process.env.NODE_ENV !== 'production') dashboardCache = require('fs').readFileSync(DASHBOARD_FILE, 'utf8');
    const payload = injectedStore ? JSON.stringify(injectedStore).replace(/</g, '\\u003c') : 'null';
    return dashboardCache.replace('"__RETNER_STORE_JSON__"', payload);
}

// Store Admin Dashboard (SSO enabled)
app.get('/store-admin', async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');

    // SSO Handling: Check for Token from Shopify App
    let injectedStore = null;
    if (req.query.sso_token) {
        try {
            const decoded = auth.verifySsoToken(String(req.query.sso_token));
            const shopId = decoded.shop.split('.')[0].toLowerCase(); // 'example' from 'example.myshopify.com'
            let storeName = shopId;

            // Create the account on first open; keep an existing name/password.
            try {
                const db = getPool();
                const r = await db.query(`
                    INSERT INTO stores (store_id, store_name, password)
                    VALUES ($1, $1, $2)
                    ON CONFLICT (store_id) DO UPDATE SET store_id = EXCLUDED.store_id
                    RETURNING store_name
                 `, [shopId, auth.SSO_MANAGED]);
                if (r.rows[0] && r.rows[0].store_name) storeName = r.rows[0].store_name;
            } catch (dbErr) {
                console.error("⚠️ SSO DB Upsert Error:", dbErr.message);
            }
            injectedStore = storeSessionPayload(shopId, storeName);
        } catch (e) {
            console.error("❌ SSO Verification Failed:", e.message);
            return res.status(401).send(`<div style="padding:50px; text-align:center; font-family:sans-serif;">
                <h1>Your login link has expired</h1>
                <p>Please open the dashboard again from your Shopify admin (Apps → Retner SmartPush).</p>
                <a href="/store-admin">Go to Login</a>
            </div>`);
        }
    }

    res.send(dashboardHtml(injectedStore));
});

// Every /my-store/* route requires a valid store session; the store id is
// taken from the session token (see auth.requireStore).
app.use('/my-store', auth.requireStore);

// Image upload: raw JPG/PNG/WebP body (the dashboard resizes it first).
// Images this store uploaded before (campaign heroes, icons, logos), newest first.
app.get('/my-store/media', async (req, res) => {
    try {
        res.json({ success: true, images: await media.listImages(getPool(), req.storeId, req.query.limit) });
    } catch (e) {
        console.error('Media list error:', e.message);
        res.status(500).json({ success: false, images: [], error: 'Could not load your images.' });
    }
});

app.post('/my-store/media', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '2560kb' }), async (req, res) => {
    try {
        if (!Buffer.isBuffer(req.body) || !req.body.length) {
            return res.status(400).json({ success: false, error: 'Only JPG, PNG and WebP images are supported.' });
        }
        const result = await media.saveImage(getPool(), req.storeId, req.body, String(req.query.purpose || ''));
        if (!result.ok) return res.status(400).json({ success: false, error: result.error });
        res.json({ success: true, url: result.url, width: result.width, height: result.height, size: result.size });
    } catch (e) {
        console.error('Upload error:', e.message);
        res.status(500).json({ success: false, error: 'Upload failed. Please try again.' });
    }
});

// Analytics, cart recovery list and live event feed (all scoped to the session store).
app.get('/my-store/analytics', async (req, res) => {
    try {
        res.json({ success: true, ...(await analytics.getAnalytics(getPool(), req.storeId, { days: req.query.days, tz: req.query.tz })) });
    } catch (e) {
        console.error('Analytics error:', e.message);
        res.status(500).json({ success: false, error: 'Could not load analytics.' });
    }
});
app.get('/my-store/carts', async (req, res) => {
    try {
        res.json({ success: true, carts: await analytics.getCarts(getPool(), req.storeId, { status: req.query.status, before: req.query.before, limit: req.query.limit }) });
    } catch (e) {
        console.error('Carts error:', e.message);
        res.status(500).json({ success: false, error: 'Could not load carts.' });
    }
});
app.get('/my-store/events', async (req, res) => {
    try {
        res.json({ success: true, events: await analytics.getEvents(getPool(), req.storeId, { type: req.query.type, before: req.query.before, limit: req.query.limit }) });
    } catch (e) {
        console.error('Events error:', e.message);
        res.status(500).json({ success: false, error: 'Could not load events.' });
    }
});

// Stats API
app.get('/my-store/stats', async (req, res) => {
    const storeId = req.storeId; // from the session token
    try {
        await initCampaignTable(); // Ensure columns exist (Migration)
        const db = getPool();
        const subRes = await db.query('SELECT COUNT(*) FROM subscriptions WHERE store_id = $1', [storeId]);
        let campRes;
        try {
            // Try Full Query (Requires revenue/clicks columns)
            campRes = await db.query('SELECT COUNT(*) AS total_campaigns, SUM(sent_count) AS total_impressions, SUM(revenue) AS total_revenue, SUM(clicks) AS total_clicks FROM campaigns WHERE store_id = $1', [storeId]);
        } catch (sqlErr) {
            console.error('Full Stats Query Failed (using fallback):', sqlErr.message);
            // Fallback: Count Only (Ignore revenue)
            campRes = await db.query('SELECT COUNT(*) AS total_campaigns, SUM(sent_count) AS total_impressions FROM campaigns WHERE store_id = $1', [storeId]);
        }

        const recentRes = await db.query('SELECT * FROM campaigns WHERE store_id = $1 ORDER BY created_at DESC LIMIT 5', [storeId]);
        let monthly = null, ent = null;
        try { ent = await entitlements.get(db, storeId); monthly = Object.assign({}, ent.usage, { plan: ent.plan, trial: ent.trial }); } catch (uErr) { console.error('Usage error:', uErr.message); }

        res.json({
            subscribers: parseInt(subRes.rows[0].count),
            campaigns: parseInt(campRes.rows[0].total_campaigns || 0),
            totalImpressions: parseInt(campRes.rows[0].total_impressions || 0),
            totalRevenue: parseFloat(campRes.rows[0].total_revenue || 0),
            totalClicks: parseInt(campRes.rows[0].total_clicks || 0),
            recentCampaigns: recentRes.rows,
            usage: monthly,
            entitlements: ent
        });
    } catch (e) {
        console.error('Stats Error:', e && e.message);
        res.status(500).json({ error: e.message, subscribers: 0, campaigns: 0, totalImpressions: 0, totalRevenue: 0, recentCampaigns: [] });
    }
});

// Campaign History API
app.get('/my-store/campaigns', async (req, res) => {
    const storeId = req.storeId; // from the session token
    try {
        await initCampaignTable(); // Ensure table exists
        const db = getPool();
        const result = await db.query('SELECT * FROM campaigns WHERE store_id = $1 ORDER BY created_at DESC LIMIT 50', [storeId]);
        res.json({ campaigns: result.rows });
    } catch (e) { res.status(500).json({ campaigns: [] }); }
});

app.get('/my-store/subscribers', async (req, res) => {
    try {
        const db = getPool();
        const browserSql = `CASE WHEN endpoint ILIKE '%fcm.googleapis%' OR endpoint ILIKE '%android.googleapis%' THEN 'Chrome'
                              WHEN endpoint ILIKE '%mozilla%' THEN 'Firefox' WHEN endpoint ILIKE '%apple%' THEN 'Safari'
                              WHEN endpoint ILIKE '%windows.com%' THEN 'Edge' ELSE 'Other' END`;
        const [list, breakdown] = await Promise.all([
            db.query(`SELECT id, created_at AS "createdAt", last_seen_at AS "lastSeen", COALESCE(status, 'active') AS status, ${browserSql} AS browser
                      FROM subscriptions WHERE store_id = $1 ORDER BY created_at DESC NULLS LAST LIMIT 500`, [req.storeId]),
            db.query(`SELECT COUNT(*)::int AS all_time,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired')::int AS active,
                             COUNT(*) FILTER (WHERE status = 'expired')::int AS expired,
                             COUNT(*) FILTER (WHERE created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days')::int AS gain_7d,
                             COUNT(*) FILTER (WHERE created_at >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '14 days' AND created_at < (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days')::int AS gain_prev_7d,
                             COUNT(*) FILTER (WHERE last_seen_at >= NOW() - INTERVAL '7 days' AND status IS DISTINCT FROM 'expired')::int AS active_7d,
                             COUNT(*) FILTER (WHERE last_seen_at >= NOW() - INTERVAL '30 days' AND status IS DISTINCT FROM 'expired')::int AS active_30d,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Chrome')::int AS chrome,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Firefox')::int AS firefox,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Safari')::int AS apple,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Edge')::int AS edge,
                             COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'expired' AND ${browserSql} = 'Other')::int AS other,
                             (SELECT COUNT(DISTINCT endpoint) FROM push_carts WHERE store_id = $1 AND updated_at >= NOW() - INTERVAL '30 days')::int AS carts_30d,
                             (SELECT COUNT(DISTINCT endpoint) FROM push_orders WHERE store_id = $1 AND created_at >= NOW() - INTERVAL '30 days')::int AS buyers_30d
                      FROM subscriptions WHERE store_id = $1`, [req.storeId]),
        ]);
        res.json({ subscribers: list.rows, total: breakdown.rows[0].all_time, breakdown: breakdown.rows[0] });
    } catch (e) {
        console.error('Subscribers error:', e.message);
        res.status(500).json({ subscribers: [], error: 'Could not load subscribers' });
    }
});

// Monthly notifications used vs the limit set by the super admin.
// Subscriber counts per audience segment (campaign creator).
app.get('/my-store/segments', async (req, res) => {
    try {
        res.json({ success: true, segments: await automations.countSegments(getPool(), req.storeId) });
    } catch (e) {
        console.error('Segments error:', e.message);
        res.status(500).json({ success: false, error: 'Could not load audiences' });
    }
});

app.get('/my-store/usage', async (req, res) => {
    try {
        const ent = await entitlements.get(getPool(), req.storeId);
        res.json({ success: true, usage: Object.assign({}, ent.usage, { plan: ent.plan, trial: ent.trial }), entitlements: ent });
    } catch (e) {
        console.error('Usage error:', e.message);
        res.status(500).json({ success: false, error: 'Could not load usage' });
    }
});

// Plan pages (dashboard "Plan" view and the Shopify app's /app/plan).
// plan_requests is created on first use (additive; see sql/20261125_plan_requests.sql).
let planRequestsReady = null;
function ensurePlanRequests(db) {
    if (!planRequestsReady) {
        planRequestsReady = db.query(`CREATE TABLE IF NOT EXISTS plan_requests (
            id SERIAL PRIMARY KEY, store_id TEXT NOT NULL, plan TEXT NOT NULL, note TEXT,
            status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ)`)
            .then(() => db.query('CREATE INDEX IF NOT EXISTS plan_requests_store_idx ON plan_requests (store_id, created_at DESC)'))
            .catch((e) => { planRequestsReady = null; throw e; });
    }
    return planRequestsReady;
}
async function pendingPlanRequest(db, storeId) {
    const { rows } = await db.query(`SELECT id, plan, note, created_at FROM plan_requests WHERE store_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`, [storeId]);
    const r = rows[0];
    if (!r) return null;
    const p = plans.byKey(r.plan);
    return { id: r.id, plan: r.plan, plan_name: p ? p.name : r.plan, note: r.note, created_at: r.created_at, mailto: p ? plans.mailto(p, storeId) : null };
}

app.get('/my-store/plan', async (req, res) => {
    try {
        const db = getPool();
        await ensurePlanRequests(db);
        const ent = await entitlements.get(db, req.storeId);
        res.json({
            success: true,
            usage: ent.usage,
            plan: ent.plan,
            trial: ent.trial,
            segments_unlocked: ent.segments_unlocked,
            lead_popup_unlocked: ent.lead_popup_unlocked,
            contacts_unlocked: ent.contacts_unlocked,
            prompts: ent.prompts,
            review_url: ent.review_url,
            plans: plans.PLANS,
            annual_months: plans.ANNUAL_MONTHS,
            contact_email: plans.contactEmail(),
            billing: ent.billing,
            billing_url: plans.billingUrl(req.storeId),
        });
    } catch (e) {
        console.error('Plan error:', e.message);
        res.status(500).json({ success: false, error: 'Could not load your plan' });
    }
});

app.post('/my-store/upgrade-request', async (req, res) => {
    const plan = plans.byKey(String((req.body && req.body.plan) || ''));
    if (!plan) return res.status(400).json({ success: false, error: 'Pick a plan to request.' });
    const note = String((req.body && req.body.note) || '').trim().slice(0, 500);
    try {
        const db = getPool();
        await ensurePlanRequests(db);
        const current = (await entitlements.get(db, req.storeId)).plan;
        if (current.key === plan.key && !current.custom_limit) return res.status(400).json({ success: false, error: 'You are already on the ' + plan.name + ' plan.' });
        // One open request per store: a new choice replaces the pending one.
        const pending = await pendingPlanRequest(db, req.storeId);
        if (pending) await db.query('UPDATE plan_requests SET plan = $1, note = $2, created_at = NOW() WHERE id = $3', [plan.key, note || null, pending.id]);
        else await db.query('INSERT INTO plan_requests (store_id, plan, note) VALUES ($1, $2, $3)', [req.storeId, plan.key, note || null]);
        res.json({ success: true, request: await pendingPlanRequest(db, req.storeId), contact_email: plans.contactEmail() });
    } catch (e) {
        console.error('Upgrade request error:', e.message);
        res.status(500).json({ success: false, error: 'Could not send your request. Please try again.' });
    }
});

// Storefront popup design (see popups.js): current settings + the design gallery.
app.get('/my-store/popup', async (req, res) => {
    try {
        const r = await popups.get(getPool(), req.storeId);
        const ent = await entitlements.get(getPool(), req.storeId);
        res.json({
            success: true, brand: r.brand, push: r.push, lead: r.lead, icon: r.icon, saved: r.saved, version: r.version, store_logo: r.store_logo,
            presets: popups.publicPresets(), defaults: { brand: popups.BRAND_DEFAULTS, push: popups.PUSH_DEFAULTS, lead: popups.LEAD_DEFAULTS, icon: popups.ICON_DEFAULTS },
            consent_templates: Object.keys(popups.CONSENT_TEMPLATES).map((k) => ({ key: k, text: popups.CONSENT_TEMPLATES[k].text, channels: popups.CONSENT_TEMPLATES[k].channels })),
            storefront: popups.storefrontConfig(r),
            plan: ent.plan.key, can_remove_branding: ent.can_remove_branding, lead_popup_unlocked: ent.lead_popup_unlocked,
        });
    } catch (e) { console.error('Popup get error:', e.message); res.status(500).json({ success: false, error: 'Could not load the popup design' }); }
});
// Body: { push: {...} } and/or { lead: {...} }, or { apply_preset: { kind, key } } to switch a design in one click.
app.post('/my-store/popup', async (req, res) => {
    try {
        const b = req.body || {};
        // Lead popup designs can be previewed and edited on every plan, but only switched on from Growth up.
        const wantsLeadOn = (b.lead && b.lead.enabled === true) || (b.apply_preset && b.apply_preset.kind === 'lead' && !(b.lead && b.lead.enabled === false));
        const ent = await entitlements.get(getPool(), req.storeId);
        if (wantsLeadOn && !ent.lead_popup_unlocked) return res.status(403).json({ success: false, error: 'The lead popup is part of the Growth plan ($29/month) and above.', locked: 'lead_popup' });
        if (!ent.can_remove_branding) {
            // "Powered by Retner" is part of Free: keep it on server-side, the editors only disable the toggle.
            if (b.push && typeof b.push === 'object') b.push.show_brand = true;
            if (b.lead && typeof b.lead === 'object') b.lead.show_brand = true;
        }
        const settings = await popups.save(getPool(), req.storeId, b);
        res.json({ success: true, brand: settings.brand, push: settings.push, lead: settings.lead, icon: settings.icon, storefront: popups.storefrontConfig(settings) });
    } catch (e) { console.error('Popup save error:', e.message); res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not save the popup design' }); }
});

// Free/Starter see that a phone or email exists, not the value (Growth unlocks it).
function maskContact(c) {
    const o = Object.assign({}, c);
    if (o.phone) o.phone = String(o.phone).slice(0, 3) + '•••••' + String(o.phone).slice(-2);
    if (o.email) { const [u, d] = String(o.email).split('@'); o.email = (u || '').slice(0, 1) + '•••@' + (d || ''); }
    o.masked = true;
    return o;
}
// Contacts (see profiles.js): one row per person; subscribers get a profile on first open.
app.get('/my-store/contacts', async (req, res) => {
    try {
        const db = getPool();
        const bf = await profiles.backfill(db, req.storeId, 500);
        const ent = await entitlements.get(db, req.storeId);
        const r = await profiles.list(db, req.storeId, { q: req.query.q, filter: req.query.filter, limit: req.query.limit, offset: req.query.offset });
        if (!ent.contacts_unlocked) r.contacts = r.contacts.map(maskContact);
        res.json(Object.assign({ success: true, backfill: bf, contacts_unlocked: ent.contacts_unlocked, plan: ent.plan.key }, r));
    } catch (e) { console.error('Contacts error:', e.message); res.status(500).json({ success: false, error: 'Could not load contacts' }); }
});
app.get('/my-store/contacts.csv', async (req, res) => {
    try {
        const ent = await entitlements.get(getPool(), req.storeId);
        if (!ent.contacts_unlocked) return res.status(403).json({ success: false, error: 'CSV export is part of the Growth plan ($29/month) and above.', locked: 'contacts' });
        const r = await profiles.list(getPool(), req.storeId, { q: req.query.q, filter: req.query.filter, limit: 200, offset: 0 });
        let rows = r.contacts, off = 200;
        while (rows.length < 20000) { const more = await profiles.list(getPool(), req.storeId, { q: req.query.q, filter: req.query.filter, limit: 200, offset: off }); if (!more.contacts.length) break; rows = rows.concat(more.contacts); off += 200; }
        res.set('Content-Type', 'text/csv; charset=utf-8'); res.set('Content-Disposition', `attachment; filename="contacts-${req.storeId}.csv"`);
        res.send(profiles.csv(rows));
    } catch (e) { console.error('Contacts csv error:', e.message); res.status(500).send('error'); }
});
app.get('/my-store/contacts/:id', async (req, res) => {
    try {
        const ent = await entitlements.get(getPool(), req.storeId);
        const r = await profiles.get(getPool(), req.storeId, req.params.id);
        if (!ent.contacts_unlocked && r.contact) r.contact = maskContact(r.contact);
        if (!ent.contacts_unlocked) r.events = (r.events || []).map((e) => ({ kind: e.kind, at: e.at, data: {} }));
        res.json(Object.assign({ success: true, contacts_unlocked: ent.contacts_unlocked }, r));
    }
    catch (e) { res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not load the contact' }); }
});
// Storefront lead (popup phone/email) and login identification, relayed by the Shopify app with its app token.
app.post('/my-store/lead', async (req, res) => {
    try {
        const b = req.body || {};
        const ent = await entitlements.get(getPool(), req.storeId);
        if (!ent.lead_popup_unlocked) return res.status(403).json({ success: false, error: 'Lead capture is not included in this plan.' });
        const db = getPool();
        // Shared across instances: per shopper IP, per typed number/email, per store.
        const rl = require('./rateLimit');
        const typed = crypto.createHash('sha256').update(String(b.phone || '') + '|' + String(b.email || '')).digest('hex').slice(0, 24);
        const ip = typeof b.client_ip === 'string' ? b.client_ip.slice(0, 64) : '';
        const allowed = (!ip || await rl.allowShared(db, `lead:ip:${req.storeId}:${ip}`, { windowMs: 600000, max: 10 }))
            && (await rl.allowShared(db, `lead:id:${req.storeId}:${typed}`, { windowMs: 3600000, max: 5 }))
            && (await rl.allowShared(db, `lead:store:${req.storeId}`, { windowMs: 60000, max: 600 }));
        if (!allowed) return res.status(429).set('Retry-After', '600').json({ success: false, error: 'Too many tries. Please wait a few minutes.' });
        // Consent wording and channels come from the saved popup, not from the browser.
        const settings = await popups.get(db, req.storeId);
        const lead = settings.lead;
        const noticeVersion = [lead.preset, lead.consent_template, crypto.createHash('sha256').update(String(lead.consent_text || '')).digest('hex').slice(0, 12)].join(':');
        const r = await profiles.fromLead(db, req.storeId, {
            phone: b.phone, email: b.email, name: b.name, consent: b.consent === true || b.consent === 'true',
            consentText: lead.consent_text, consentChannels: lead.consent_channels, noticeVersion, preset: lead.preset, game: lead.game,
            endpoint: b.endpoint, customerId: b.customer_id, country: b.country || lead.country, page: b.page,
            ip: b.client_ip, userAgent: b.user_agent, eventTs: b.event_ts,
            visitorProfileId: visitors.validVid(b.vid) ? await visitors.profileOf(db, req.storeId, b.vid) : null,
        });
        if (visitors.validVid(b.vid)) {
            // Typed details of someone else's contact stay a hint on this browser.
            const link = r.weak ? visitors.setHint(db, req.storeId, b.vid, r.phone) : visitors.afterResolve(db, req.storeId, b.vid, r.id, 'popup_lead');
            await Promise.resolve(link).catch((e) => console.error('Visitor link (lead) failed:', e.message));
        }
        let reward = null;
        try { reward = await rewards.issue(db, req.storeId, lead, { profileId: r.id }); }
        catch (e) { console.error('Reward issue error:', e.message); }
        // A code already given to that contact is not shown to another browser.
        const showReward = reward && !(r.weak && reward.reused);
        // Webhook: phone/email go out only for channels the shopper agreed to.
        const customer = { profile_id: r.id, consent: { whatsapp: r.granted.includes('whatsapp'), sms: r.granted.includes('sms'), email: r.granted.includes('email') }, verified: false };
        if (r.phone && (customer.consent.whatsapp || customer.consent.sms)) customer.phone = r.phone;
        if (r.email && customer.consent.email) customer.email = r.email;
        const data = { customer, source: { popup: lead.preset, game: lead.game, page: typeof b.page === 'string' ? b.page.slice(0, 300) : null },
            reward: reward ? { code: reward.code, label: reward.label, type: reward.type, value: reward.value, expires_at: reward.expires_at } : null };
        webhooks.emit(db, req.storeId, 'lead.captured', data).catch((e) => console.error('Webhook emit error:', e.message));
        if (reward && !reward.reused) webhooks.emit(db, req.storeId, 'reward.claimed', data).catch((e) => console.error('Webhook emit error:', e.message));
        res.json({
            success: true, consented: r.granted,
            reward: showReward ? { code: reward.code, label: reward.label, type: reward.type, value: reward.value, prize_index: reward.prize_index, expires_at: reward.expires_at, reused: reward.reused } : null,
        });
    } catch (e) { res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not save' }); }
});

// For the Shopify app: unique coupon codes it still has to create in Shopify, and the result.
app.get('/my-store/rewards/pending', async (req, res) => {
    try { res.json({ success: true, rewards: await rewards.pending(getPool(), req.storeId, req.query.limit) }); }
    catch (e) { console.error('Rewards pending error:', e.message); res.status(500).json({ success: false, error: 'Could not load pending rewards' }); }
});
app.post('/my-store/rewards/synced', async (req, res) => {
    try { res.json({ success: true, updated: await rewards.markSynced(getPool(), req.storeId, req.body && req.body.results) }); }
    catch (e) { console.error('Rewards synced error:', e.message); res.status(500).json({ success: false, error: 'Could not save' }); }
});

// Outgoing webhooks (see webhooks.js).
const whErr = (res, e, msg) => res.status(e.status || 500).json({ success: false, error: e.status ? e.message : msg });
app.get('/my-store/webhooks', async (req, res) => {
    try { res.json({ success: true, destinations: await webhooks.list(getPool(), req.storeId), events: webhooks.EVENTS }); }
    catch (e) { whErr(res, e, 'Could not load webhooks'); }
});
app.post('/my-store/webhooks', async (req, res) => {
    try { res.json({ success: true, destination: await webhooks.create(getPool(), req.storeId, req.body) }); }
    catch (e) { whErr(res, e, 'Could not add the webhook'); }
});
app.patch('/my-store/webhooks/:id', async (req, res) => {
    try { res.json({ success: true, destination: await webhooks.update(getPool(), req.storeId, parseInt(req.params.id, 10), req.body) }); }
    catch (e) { whErr(res, e, 'Could not save the webhook'); }
});
app.post('/my-store/webhooks/:id/rotate', async (req, res) => {
    try { res.json({ success: true, destination: await webhooks.rotateSecret(getPool(), req.storeId, parseInt(req.params.id, 10)) }); }
    catch (e) { whErr(res, e, 'Could not rotate the secret'); }
});
app.delete('/my-store/webhooks/:id', async (req, res) => {
    try { res.json({ success: true, deleted: await webhooks.remove(getPool(), req.storeId, parseInt(req.params.id, 10)) }); }
    catch (e) { whErr(res, e, 'Could not delete the webhook'); }
});
app.post('/my-store/webhooks/:id/test', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const r = await webhooks.emit(getPool(), req.storeId, 'webhook.test', { message: 'Test event from Retner', customer: { profile_id: 0, consent: { whatsapp: true, sms: false, email: false } } }, { onlyDestinationId: id });
        const sent = await webhooks.deliverDue(getPool(), { limit: 5, onlyStore: req.storeId });
        res.json({ success: true, event_id: r.id, delivery: sent });
    } catch (e) { whErr(res, e, 'Could not send the test'); }
});
app.get('/my-store/webhooks/:id/deliveries', async (req, res) => {
    try { res.json({ success: true, deliveries: await webhooks.deliveries(getPool(), req.storeId, parseInt(req.params.id, 10), req.query.limit) }); }
    catch (e) { whErr(res, e, 'Could not load deliveries'); }
});
app.post('/my-store/webhooks/deliveries/:id/replay', async (req, res) => {
    try { res.json({ success: true, queued: await webhooks.replay(getPool(), req.storeId, parseInt(req.params.id, 10)) }); }
    catch (e) { whErr(res, e, 'Could not replay'); }
});

// Inbound consent from the messaging platform: WhatsApp "Yes" (double opt-in) or
// STOP / unsubscribe. Signed with the destination's secret, same scheme as outgoing:
//   X-Retner-Shop: <store id>   X-Retner-Destination: <destination id>
//   X-Retner-Signature: t=<unix>,v1=<HMAC-SHA256(secret, t + "." + raw body)>
// Body: { phone | email, channels: ["whatsapp"], status: "granted" | "withdrawn", source, text }
app.post('/webhooks/inbound/consent', async (req, res) => {
    try {
        const storeId = String(req.get('X-Retner-Shop') || '').split('.')[0];
        const destId = parseInt(req.get('X-Retner-Destination'), 10);
        if (!storeId || !destId || !req.rawBody || !req.get('X-Retner-Signature')) return res.status(401).json({ success: false, error: 'unauthorized' });
        const db = getPool();
        await webhooks.ensureTables(db);
        const { rows } = await db.query('SELECT secret FROM webhook_destinations WHERE id = $1 AND store_id = $2', [destId, storeId]);
        if (!rows[0] || !webhooks.verify(rows[0].secret, req.rawBody.toString('utf8'), req.get('X-Retner-Signature'))) return res.status(401).json({ success: false, error: 'unauthorized' });
        const b = req.body || {};
        const channels = (Array.isArray(b.channels) ? b.channels : [b.channel]).filter((c) => ['whatsapp', 'sms', 'email'].indexOf(c) !== -1);
        if (!channels.length || (!b.phone && !b.email)) return res.status(400).json({ success: false, error: 'phone or email and channels are required' });
        const source = String(b.source || 'messaging_platform').slice(0, 30);
        if (b.status === 'withdrawn') {
            const r = await profiles.withdraw(db, storeId, { phone: b.phone, email: b.email, channels, source, text: b.text });
            if (r.found) webhooks.emit(db, storeId, 'consent.changed', { customer: { profile_id: r.profile_id }, status: 'withdrawn', channels: r.withdrawn, source }).catch(() => {});
            return res.json({ success: true, found: r.found, withdrawn: r.withdrawn });
        }
        if (b.status === 'granted') {
            // Double opt-in: the number's owner confirmed on WhatsApp, so the number is now verified.
            const consent = { whatsapp: channels.includes('whatsapp'), sms: channels.includes('sms'), email: channels.includes('email'), push: false };
            const r = await profiles.resolve(db, storeId, { phone: b.phone, email: b.email, consent, consentText: b.text, source });
            await profiles.recordConsent(db, storeId, { profileId: r.id, phone: r.phone, email: r.email, channels, status: 'granted', source, text: b.text });
            await db.query(`UPDATE push_profiles SET attributes = attributes || jsonb_build_object('verified_at', NOW()::text, 'verified_via', $2::text), updated_at = NOW() WHERE id = $1`, [r.id, source]);
            webhooks.emit(db, storeId, 'lead.verified', { customer: { profile_id: r.id, phone: r.phone || undefined, consent, verified: true }, source }).catch(() => {});
            return res.json({ success: true, profile_id: r.id, verified: true });
        }
        res.status(400).json({ success: false, error: 'status must be granted or withdrawn' });
    } catch (e) { console.error('Inbound consent error:', e.message); res.status(500).json({ success: false, error: 'Could not save' }); }
});
app.post('/my-store/identify', async (req, res) => {
    try {
        const b = req.body || {};
        let r;
        if (visitors.validVid(b.vid) && b.customer_id) {
            r = await visitors.identify(getPool(), req.storeId, b.vid, { endpoint: b.endpoint, customerId: b.customer_id }, 'customer_login');
        } else {
            r = await profiles.identify(getPool(), req.storeId, { endpoint: b.endpoint, customerId: b.customer_id });
            // No customer yet: a push subscription on this browser links the visitor's history.
            if (visitors.validVid(b.vid) && b.endpoint) await visitors.pushLink(getPool(), req.storeId, b.vid, b.endpoint).catch((e) => console.error('Visitor push link failed:', e.message));
        }
        res.json({ success: true, contact_id: r ? r.id : null });
    }
    catch (e) { res.status(e.status || 500).json({ success: false, error: 'Could not save' }); }
});

// Storefront and checkout events relayed by the Shopify app (Web Pixel), with its
// app token. Checkout contact and login events from here may identify a visitor.
app.post('/my-store/track', async (req, res) => {
    try {
        const source = req.body && req.body.source === 'server' ? 'server' : 'pixel';
        const r = await visitors.ingest(getPool(), req.storeId, req.body, { source, userAgent: req.body && req.body.ua });
        if (r.error) return res.status(400).json({ success: false, error: r.error });
        res.json({ success: true, accepted: r.accepted, contact_id: r.profile_id || null });
    } catch (e) { console.error('Track relay error:', e.message); res.status(500).json({ success: false, error: 'Could not save' }); }
});

// Contact page: storefront activity and how the shopper was identified.
app.get('/my-store/contacts/:id/activity', async (req, res) => {
    try {
        const ent = await entitlements.get(getPool(), req.storeId);
        const db = getPool();
        const events = await visitors.timeline(db, req.storeId, req.params.id, { limit: req.query.limit, before: req.query.before });
        const identity = await visitors.identityOf(db, req.storeId, req.params.id);
        const id = await profiles.canonical(db, parseInt(req.params.id, 10) || 0);
        identity.merges = id ? (await profiles.merges(db, req.storeId, id)).map((m) => (ent.contacts_unlocked ? m : Object.assign({}, m, { other: Object.assign(maskContact(m.other), { masked: undefined }) }))) : [];
        res.json({ success: true, contacts_unlocked: ent.contacts_unlocked, events, identity });
    } catch (e) { console.error('Contact activity error:', e.message); res.status(500).json({ success: false, error: 'Could not load activity' }); }
});

// Checkout connectors: the merchant picks their checkout, gets a webhook URL to paste there.
const checkoutErr = (res, e, what) => { if (!e.status) console.error(what, e.message); res.status(e.status || 500).json(Object.assign({ success: false, error: e.status ? e.message : 'Something went wrong' }, e.code && e.status ? { code: e.code } : {})); };
app.get('/my-store/checkouts/connectors', async (req, res) => {
    try {
        const providers = Object.keys(checkouts.PROVIDERS).map((k) => ({ id: k, name: checkouts.PROVIDERS[k].name, steps: checkouts.PROVIDERS[k].steps }));
        res.json({ success: true, providers, fields: checkouts.FIELDS, connectors: await checkouts.list(getPool(), req.storeId), report: await checkouts.report(getPool(), req.storeId, { days: 30 }) });
    } catch (e) { checkoutErr(res, e, 'Checkout connectors error:'); }
});
app.post('/my-store/checkouts/connectors', async (req, res) => {
    try { res.json({ success: true, connector: await checkouts.connect(getPool(), req.storeId, String((req.body && req.body.provider) || '')) }); }
    catch (e) { checkoutErr(res, e, 'Checkout connect error:'); }
});
// Customer data requests from Shopify (customers/data_request).
app.get('/my-store/privacy/requests', async (req, res) => {
    try { res.json({ success: true, requests: await privacy.list(getPool(), req.storeId) }); }
    catch (e) { checkoutErr(res, e, 'Privacy requests error:'); }
});
app.get('/my-store/privacy/requests/:id/export', async (req, res) => {
    try {
        const r = await privacy.exportOf(getPool(), req.storeId, req.params.id);
        res.setHeader('Content-Disposition', `attachment; filename="data-request-${r.request.id}.json"`);
        res.json(r);
    } catch (e) { checkoutErr(res, e, 'Privacy export error:'); }
});
app.post('/my-store/privacy/requests/:id/done', async (req, res) => {
    try { res.json({ success: true, request: await privacy.done(getPool(), req.storeId, req.params.id) }); }
    catch (e) { checkoutErr(res, e, 'Privacy request update error:'); }
});
app.patch('/my-store/checkouts/connectors/:provider', async (req, res) => {
    try { res.json({ success: true, connector: await checkouts.update(getPool(), req.storeId, req.params.provider, req.body || {}) }); }
    catch (e) { checkoutErr(res, e, 'Checkout connector update error:'); }
});
app.post('/my-store/checkouts/connectors/:provider/rotate', async (req, res) => {
    try { res.json({ success: true, connector: await checkouts.rotate(getPool(), req.storeId, req.params.provider) }); }
    catch (e) { checkoutErr(res, e, 'Checkout connector rotate error:'); }
});
app.delete('/my-store/checkouts/connectors/:provider', async (req, res) => {
    try { res.json({ success: await checkouts.disconnect(getPool(), req.storeId, req.params.provider) }); }
    catch (e) { checkoutErr(res, e, 'Checkout disconnect error:'); }
});
app.get('/my-store/checkouts/connectors/:provider/log', async (req, res) => {
    try {
        const ent = await entitlements.get(getPool(), req.storeId);
        let rows = await checkouts.log(getPool(), req.storeId, req.params.provider, { limit: req.query.limit });
        // Locked contacts: no raw payloads (they carry phone and email), masked contact columns.
        if (!ent.contacts_unlocked) rows = rows.map((r) => Object.assign({}, r, maskContact({ phone: r.phone, email: r.email }), { payload: null, masked: true }));
        res.json({ success: true, contacts_unlocked: ent.contacts_unlocked, events: rows });
    } catch (e) { checkoutErr(res, e, 'Checkout log error:'); }
});

// Undo a merge: the two people become separate contacts again and are never
// merged automatically after that.
app.post('/my-store/contacts/:id/unmerge', async (req, res) => {
    try {
        const r = await profiles.unmerge(getPool(), req.storeId, req.body && req.body.merge_id, 'dashboard');
        res.json({ success: true, contact_id: r.winner, restored_contact_id: r.loser });
    } catch (e) {
        if (!e.status) console.error('Unmerge error:', e.message);
        res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not undo the merge' });
    }
});

// Visitor insights (see visitor-insights.js): the Visitors, Live activity, High intent
// and Identified users pages. Phone and email are masked below Growth, like Contacts.
const insightErr = (res, e, what) => { console.error(what, e.message); res.status(500).json({ success: false, error: 'Could not load this page. Try again.' }); };
const insightRange = (q) => ({ days: q.days, from: q.from, to: q.to, tz: q.tz });
const maskUsers = (ent, list) => (ent.contacts_unlocked ? list : list.map(maskContact));
app.get('/my-store/visitors/overview', async (req, res) => {
    try { res.json(Object.assign({ success: true }, await insights.overview(getPool(), req.storeId, Object.assign(insightRange(req.query), { fresh: req.query.fresh === '1' })))); }
    catch (e) { insightErr(res, e, 'Visitor overview error:'); }
});
app.get('/my-store/visitors/live', async (req, res) => {
    try {
        const db = getPool();
        const ent = await entitlements.get(db, req.storeId);
        const r = await insights.live(db, req.storeId, { minutes: req.query.minutes, limit: req.query.limit });
        if (!ent.contacts_unlocked) r.visitors = r.visitors.map((v) => (v.contact ? Object.assign({}, v, { contact: maskContact(v.contact) }) : v));
        res.json(Object.assign({ success: true, contacts_unlocked: ent.contacts_unlocked }, r));
    } catch (e) { insightErr(res, e, 'Live visitors error:'); }
});
app.get('/my-store/visitors/high-intent', async (req, res) => {
    try {
        const db = getPool();
        const ent = await entitlements.get(db, req.storeId);
        const r = await insights.highIntent(db, req.storeId, Object.assign(insightRange(req.query), { sort: req.query.sort, limit: req.query.limit, offset: req.query.offset }));
        r.users = maskUsers(ent, r.users);
        res.json(Object.assign({ success: true, contacts_unlocked: ent.contacts_unlocked }, r));
    } catch (e) { insightErr(res, e, 'High intent error:'); }
});
app.get('/my-store/visitors/identified', async (req, res) => {
    try {
        const db = getPool();
        const ent = await entitlements.get(db, req.storeId);
        const r = await insights.identified(db, req.storeId, Object.assign(insightRange(req.query),
            { sort: req.query.sort, limit: req.query.limit, offset: req.query.offset, q: req.query.q, searchContact: ent.contacts_unlocked }));
        r.users = maskUsers(ent, r.users);
        res.json(Object.assign({ success: true, contacts_unlocked: ent.contacts_unlocked }, r));
    } catch (e) { insightErr(res, e, 'Identified users error:'); }
});
// CSV of either list (Growth and above, like the contacts export).
app.get(['/my-store/visitors/high-intent.csv', '/my-store/visitors/identified.csv'], async (req, res) => {
    try {
        const db = getPool();
        const kind = req.path.indexOf('high-intent') !== -1 ? 'high-intent' : 'identified';
        const ent = await entitlements.get(db, req.storeId);
        if (!ent.contacts_unlocked) return res.status(403).json({ success: false, error: 'CSV export is part of the Growth plan ($29/month) and above.', locked: 'contacts' });
        const opts = Object.assign(insightRange(req.query), { sort: req.query.sort, q: req.query.q, searchContact: true, all: true });
        const r = kind === 'high-intent' ? await insights.highIntent(db, req.storeId, opts) : await insights.identified(db, req.storeId, opts);
        res.set('Content-Type', 'text/csv; charset=utf-8'); res.set('Content-Disposition', `attachment; filename="${kind}-users-${req.storeId}.csv"`);
        res.send(insights.csv(kind, r.users));
    } catch (e) { console.error('Visitor csv error:', e.message); res.status(500).send('error'); }
});

// Anonymous visitors (not identified yet) and their events.
app.get('/my-store/visitors', async (req, res) => {
    try { res.json({ success: true, visitors: await visitors.anonymous(getPool(), req.storeId, { limit: req.query.limit, offset: req.query.offset }) }); }
    catch (e) { console.error('Visitors API error:', e.message); res.status(500).json({ success: false, error: 'Could not load visitors' }); }
});
app.get('/my-store/visitors/:vid/events', async (req, res) => {
    try { res.json({ success: true, events: await visitors.visitorEvents(getPool(), req.storeId, req.params.vid, { limit: req.query.limit }) }); }
    catch (e) { console.error('Visitors API error:', e.message); res.status(500).json({ success: false, error: 'Could not load events' }); }
});
app.get('/my-store/identification', async (req, res) => {
    try { res.json(Object.assign({ success: true }, await visitors.stats(getPool(), req.storeId, { days: req.query.days }))); }
    catch (e) { console.error('Visitors API error:', e.message); res.status(500).json({ success: false, error: 'Could not load identification stats' }); }
});

// Ideas feed (see tips.js): ?surface=home|loading|creator|app, ?n=1..6
app.get('/my-store/tips', async (req, res) => {
    try {
        const r = await tips.pick(getPool(), req.storeId, String(req.query.surface || 'home'), req.query.n);
        const clientId = process.env.SHOPIFY_API_KEY || process.env.SHOPIFY_CLIENT_ID || 'd5c35985fb2e26a210f931c4b6a92c87';
        res.json({ success: true, items: r.items, day: r.context ? r.context.day : null, theme_url: `https://${req.storeId}.myshopify.com/admin/themes/current/editor?context=apps&activateAppId=${clientId}/popup` });
    } catch (e) { console.error('Tips error:', e.message); res.status(500).json({ success: false, items: [], error: 'Could not load ideas' }); }
});
// Bulk "shown" for a surface that rendered several items at once (the app home).
app.post('/my-store/tips/shown', async (req, res) => {
    try {
        const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.slice(0, 10) : [];
        for (const id of ids) await tips.recordEvent(getPool(), req.storeId, id, 'shown', req.body && req.body.surface);
        res.json({ success: true, count: ids.length });
    } catch (e) { res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not save' }); }
});
app.post('/my-store/tips/:id/event', async (req, res) => {
    try {
        await tips.recordEvent(getPool(), req.storeId, req.params.id, String((req.body && req.body.kind) || ''), req.body && req.body.surface);
        res.json({ success: true });
    } catch (e) { res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not save' }); }
});

// Trial, plan and popup state for the dashboards (see entitlements.js).
app.get('/my-store/entitlements', async (req, res) => {
    try { res.json({ success: true, entitlements: await entitlements.get(getPool(), req.storeId) }); }
    catch (e) { console.error('Entitlements error:', e.message); res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not load your plan' }); }
});
// The merchant picks their plan (after, or during, the trial). It applies at
// once; a paid choice also leaves a plan request so the team follows up on
// billing (no automatic charge).
// Plan changes happen through Shopify Billing in the app. The dashboard can only
// pick Free when nothing is billed; otherwise it gets a billing_url to open.
app.post('/my-store/select-plan', async (req, res) => {
    const plan = plans.byKey(String((req.body && req.body.plan) || ''));
    const interval = req.body && req.body.interval === 'yearly' ? 'yearly' : 'monthly';
    if (!plan) return res.status(400).json({ success: false, error: 'Pick a plan first.' });
    if (plan.price === null) return res.status(400).json({ success: false, error: 'Larger plans are set up with us: write to ' + plans.contactEmail() + ' and we switch you over.' });
    try {
        const db = getPool();
        const before = await entitlements.get(db, req.storeId);
        if (plan.price > 0 || before.billing) {
            return res.status(409).json({ success: false, needs_billing: true, billing_url: plans.billingUrl(req.storeId, plan.key, interval), error: plan.price > 0 ? 'Paid plans are approved through Shopify. Opening the approval screen…' : 'Your subscription is cancelled from the Shopify app. Opening it…' });
        }
        // A plan the team set from the master admin is changed by the team only.
        if (before.plan.manual && before.plan.key !== plan.key) return res.status(409).json({ success: false, managed: true, error: 'Your plan was set up by our team, so it cannot be changed here. Write to ' + plans.contactEmail() + ' and we will change it.' });
        await entitlements.setPlan(db, req.storeId, plan.key);
        await ensurePlanRequests(db);
        await db.query(`UPDATE plan_requests SET status = 'dismissed', resolved_at = NOW() WHERE store_id = $1 AND status = 'pending'`, [req.storeId]);
        const ent = await entitlements.get(db, req.storeId);
        res.json({ success: true, plan: ent.plan, entitlements: ent, contact_email: plans.contactEmail() });
    } catch (e) {
        console.error('Select plan error:', e.message);
        res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not change your plan. Please try again.' });
    }
});
// Shopify Billing state, from the app only (approval return, webhook, uninstall).
app.post('/my-store/billing-sync', async (req, res) => {
    if (!req.fromApp) return res.status(403).json({ success: false, error: 'forbidden' });
    try {
        const db = getPool();
        const r = await entitlements.syncBilling(db, req.storeId, req.body || {});
        const ent = await entitlements.get(db, req.storeId);
        console.log(`Billing sync ${req.storeId}: ${String((req.body || {}).status || 'NONE')} → ${r.plan}${r.changed ? ' (changed)' : ''}${r.kept ? ' (kept: plan set by the team)' : ''}${r.ignored ? ' (ignored)' : ''} [${(req.body || {}).reason || ''}]`);
        // The merchant picked Free in the app while on a plan the team set: say so instead of pretending it worked.
        if (r.refused) return res.status(409).json({ success: false, managed: true, plan: ent.plan, entitlements: ent, changed: false, error: 'Your plan was set up by our team, so it cannot be changed here. Write to ' + plans.contactEmail() + ' and we will change it.' });
        res.json({ success: true, plan: ent.plan, entitlements: ent, changed: r.changed });
    } catch (e) { console.error('Billing sync error:', e.message); res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not sync billing' }); }
});
// Popup dismissed: trial_ended (once), limit_reached (per month), tour (once).
app.post('/my-store/prompts/dismiss', async (req, res) => {
    try { res.json({ success: true, entitlements: await entitlements.dismissPrompt(getPool(), req.storeId, String((req.body && req.body.key) || '')) }); }
    catch (e) { console.error('Prompt dismiss error:', e.message); res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not save' }); }
});

// Sends a campaign draft to the merchant's own browser (marked [Test]).
app.post('/my-store/campaign-test', async (req, res) => {
    const { subscription, title, message, url, image, icon, btn1Text, btn1UrlRaw, btn2Text, btn2UrlRaw } = req.body || {};
    try {
        if (!subscription || !automations.isValidPushEndpoint(subscription.endpoint) || !subscription.keys) {
            return res.status(400).json({ success: false, error: 'This browser could not be subscribed for test notifications.' });
        }
        if (!title || !message) return res.status(400).json({ success: false, error: 'Add a title and a message first.' });
        const link = normalizeLink(url) || `https://${req.storeId}.myshopify.com/`;
        const b1 = normalizeLink(btn1UrlRaw), b2 = normalizeLink(btn2UrlRaw);
        if (link === undefined || b1 === undefined || b2 === undefined) return res.status(400).json({ success: false, error: 'Links must be web addresses like https://yourstore.com/...' });
        const db = getPool();
        const store = (await automations.loadStore(db, req.storeId)) || { store_id: req.storeId };
        const actions = [];
        if (btn1Text) actions.push({ action: 'b1', title: String(btn1Text).slice(0, 24), url: b1 || link });
        if (btn2Text) actions.push({ action: 'b2', title: String(btn2Text).slice(0, 24), url: b2 || link });
        const payload = {
            title: '[Test] ' + String(title).slice(0, 120),
            body: String(message).slice(0, 500),
            icon: (icon && String(icon).startsWith('https://')) ? icon : automations.storeIcon(store),
            url: link,
            data: { url: link, type: 'test' },
            actions,
        };
        if (image && String(image).startsWith('https://')) payload.image = image;
        const result = await automations.sendPush(db, webPush, { endpoint: subscription.endpoint, keys: subscription.keys }, payload, automations.vapidOptions(store, { TTL: 300 }));
        res.json({ success: !!result.ok, error: result.ok ? undefined : (result.error || 'Could not send the test') });
    } catch (e) {
        console.error('Campaign test error:', e.message);
        res.status(500).json({ success: false, error: 'Could not send the test' });
    }
});



/* -------------------------------------------------------------------------- */
/*                     ABANDONED CART WEBHOOK (New)                           */
/* -------------------------------------------------------------------------- */
app.post('/webhooks/shopify/checkouts', verifyShopifyWebhook, async (req, res) => {
    // The store comes from Shopify's signed header (brand.myshopify.com), never from
    // the storefront domain, which is the brand's own domain on most stores.
    const shopDomain = req.headers['x-shopify-shop-domain'];
    if (!shopDomain) return res.status(200).send('No Shop Header');
    const storeId = String(shopDomain).split('.')[0].toLowerCase();
    try {
        await checkouts.fromShopify(getPool(), storeId, req.body);
    } catch (e) {
        console.error('Checkout webhook error:', e.message);
        return res.status(500).send('Error');   // Shopify retries
    }
    res.status(200).send('OK');
});

// Links shoppers open must be absolute web addresses: "mystore.com/x" becomes
// "https://mystore.com/x". Returns null when empty, undefined when invalid.
function normalizeLink(value) {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    let v = String(value).trim();
    if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = 'https://' + v.replace(/^[/]+/, '');
    try {
        const u = new URL(v);
        if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname.includes('.')) return undefined;
        return u.toString().slice(0, 1000);
    } catch (e) { return undefined; }
}

const SCHEDULE_MIN_MS = 4 * 60e3;          // UI asks for 5 minutes; allow clock skew
const SCHEDULE_MAX_MS = 60 * 24 * 3600e3;  // up to 60 days ahead
const EXPIRY_MIN_MS = 5 * 60e3;            // offer must last at least 5 minutes after sending

// Broadcast API: send now, or schedule (the cron sends it within 5 minutes of
// scheduled_at). Times are stored as UTC.
app.post('/my-store/broadcast', async (req, res) => {
    const storeId = req.storeId;
    const { title, message, url, image, icon, type, schedule, scheduledAt, expiryAt, btn1Text, btn1UrlRaw, btn2Text, btn2UrlRaw, segment } = req.body || {};
    const bad = (error) => res.status(400).json({ success: false, error });
    try {
        if (!title || !message) return bad('Title and message are required.');
        const audience = segment ? String(segment) : 'all';
        if (!automations.SEGMENTS[audience]) return bad('Pick a valid audience.');
        if (audience !== 'all') {
            const ent = await entitlements.get(getPool(), storeId);
            if (!ent.segments_unlocked) return res.status(403).json({ success: false, error: 'Segments are part of the Growth plan ($29/month) and above. This campaign can go to all subscribers.', locked: 'segments' });
        }
        const now = Date.now();

        let sendAt = null;
        if (schedule === 'later' || scheduledAt) {
            const t = Date.parse(scheduledAt);
            if (!Number.isFinite(t)) return bad('Pick the date and time to send this campaign.');
            if (t < now + SCHEDULE_MIN_MS) return bad('Pick a time at least 5 minutes from now.');
            if (t > now + SCHEDULE_MAX_MS) return bad('You can schedule up to 60 days ahead.');
            sendAt = new Date(t);
        }
        let endsAt = null;
        if (expiryAt) {
            const t = Date.parse(expiryAt);
            if (!Number.isFinite(t)) return bad('The offer end time is not valid.');
            if (t < (sendAt ? sendAt.getTime() : now) + EXPIRY_MIN_MS) return bad('The offer must end at least 5 minutes after the campaign is sent.');
            endsAt = new Date(t);
        }

        const link = normalizeLink(url);
        const b1 = normalizeLink(btn1UrlRaw);
        const b2 = normalizeLink(btn2UrlRaw);
        if (link === undefined || b1 === undefined || b2 === undefined) return bad('Links must be web addresses like https://yourstore.com/products/...');
        const clampText = (v) => (typeof v === 'string' ? v.trim().slice(0, 40) : '');
        const buttons = (clampText(btn1Text) || clampText(btn2Text))
            ? { btn1Text: clampText(btn1Text), btn1Url: b1 || null, btn2Text: clampText(btn2Text), btn2Url: b2 || null }
            : null;

        const db = getPool();
        // Insert the campaign first: its id is used for click/revenue tracking.
        const insertResult = await db.query(
            `INSERT INTO campaigns (store_id, title, message, url, image, icon, status, type, scheduled_at, expiry_at, buttons, segment, sent_count, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, NOW()) RETURNING *`,
            [storeId, String(title).slice(0, 120), String(message).slice(0, 500), link,
             (image && String(image).startsWith('https://') && String(image).length < 500) ? image : null,
             (icon && String(icon).startsWith('https://') && String(icon).length < 500) ? icon : null,
             sendAt ? 'scheduled' : 'sending', type === 'flash' ? 'flash' : 'regular',
             sendAt ? sendAt.toISOString() : null, endsAt ? endsAt.toISOString() : null,
             buttons ? JSON.stringify(buttons) : null, audience]
        );
        const camp = insertResult.rows[0];
        if (sendAt) return res.json({ success: true, sent: 0, status: 'scheduled', id: camp.id, scheduled_at: sendAt.toISOString() });

        const store = (await automations.loadStore(db, storeId)) || { store_id: storeId };
        const result = await automations.sendCampaign({ db, webPush }, store, camp);
        res.json({ success: true, id: camp.id, sent: result.sent, total: result.total, status: 'sent', lastError: result.lastError });
    } catch (e) {
        console.error('Broadcast error:', e.message);
        res.status(500).json({ success: false, error: 'Could not send the campaign. Please try again.' });
    }
});

// Cancel a scheduled campaign before it goes out (the row is kept).
app.post('/my-store/campaigns/:id/cancel', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, error: 'Invalid campaign.' });
    try {
        const r = await getPool().query(
            `UPDATE campaigns SET status = 'cancelled' WHERE id = $1 AND store_id = $2 AND status = 'scheduled' RETURNING id`,
            [id, req.storeId]
        );
        if (!r.rowCount) return res.status(409).json({ success: false, error: 'This campaign is no longer scheduled. It may have been sent already.' });
        res.json({ success: true });
    } catch (e) {
        console.error('Cancel campaign error:', e.message);
        res.status(500).json({ success: false, error: 'Could not cancel. Please try again.' });
    }
});

/* Settings API */
app.get('/my-store/details', async (req, res) => {
    try {
        const db = getPool();
        const result = await db.query('SELECT store_name, logo_url, store_email, direct_prompt_enabled FROM stores WHERE store_id = $1', [req.storeId]);
        if (result.rows.length > 0) {
            res.json({ success: true, store: result.rows[0] });
        } else {
            res.json({ success: false, error: 'Store not found' });
        }
    } catch (e) { res.status(500).json({ success: false, error: 'Server error' }); }
});

app.post('/my-store/update-settings', async (req, res) => {
    const { storeName, logoUrl, storeEmail, directPromptEnabled } = req.body || {};
    try {
        if (logoUrl && !/^https:\/\/.{3,490}$/.test(String(logoUrl))) {
            return res.status(400).json({ success: false, error: 'Logo URL must start with https://' });
        }
        if (storeEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(storeEmail))) {
            return res.status(400).json({ success: false, error: 'Please enter a valid email.' });
        }
        await getPool().query(
            'UPDATE stores SET store_name = $1, logo_url = $2, store_email = $3, direct_prompt_enabled = $4 WHERE store_id = $5',
            [String(storeName || req.storeId).slice(0, 100), logoUrl || null, storeEmail || null, !!directPromptEnabled, req.storeId]
        );
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Server error' }); }
});

app.post('/my-store/set-password', async (req, res) => {
    const password = req.body && req.body.password;
    const problem = auth.validateNewPassword(password);
    if (problem) return res.status(400).json({ success: false, error: problem });
    try {
        await getPool().query('UPDATE stores SET password = $2 WHERE store_id = $1', [req.storeId, auth.hashPassword(password)]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Server error' }); }
});

/* Automation API */
app.get('/my-store/automations', async (req, res) => {
    try {
        const data = await automations.getDashboard(getPool(), req.storeId);
        if (!data) return res.status(404).json({ success: false, error: 'Store not found' });
        res.json({ success: true, ...data });
    } catch (e) {
        console.error('Automations load error:', e.message);
        res.status(500).json({ success: false, error: 'Could not load automations' });
    }
});

app.post('/my-store/automations', async (req, res) => {
    const { automation, config } = req.body || {};
    try {
        const result = await automations.saveAutomation(getPool(), req.storeId, automation, config);
        if (!result.ok) return res.status(400).json({ success: false, errors: result.errors });
        res.json({ success: true, config: result.value });
    } catch (e) {
        console.error('Automation save error:', e.message);
        res.status(500).json({ success: false, errors: ['Could not save. Please try again.'] });
    }
});

app.post('/my-store/automation-test', async (req, res) => {
    const { automation, step, subscription, config } = req.body || {};
    try {
        const db = getPool();
        const store = await automations.loadStore(db, req.storeId);
        if (!store) return res.status(404).json({ success: false, error: 'Store not found' });
        const result = await automations.sendTest({ db, webPush }, store, automation, step, subscription, config || null);
        res.json({ success: !!result.ok, error: result.ok ? undefined : (result.error || 'Could not send the test') });
    } catch (e) {
        console.error('Automation test error:', e.message);
        res.status(500).json({ success: false, error: 'Could not send the test' });
    }
});

app.post('/my-store/run-automations', async (req, res) => {
    try {
        const summary = await automations.runAutomations({ db: getPool(), webPush, onlyStore: req.storeId, budget: 500 });
        res.json({ success: true, summary });
    } catch (e) {
        console.error('Manual automation run error:', e.message);
        res.status(500).json({ success: false, error: 'Could not run automations' });
    }
});

/* Welcome notification (called by the Shopify app right after a new subscription) */
app.post('/api/trigger-welcome', async (req, res) => {
    const { storeId, subscription } = req.body || {};
    try {
        if (!subscription || !automations.isValidPushEndpoint(subscription.endpoint) || !subscription.keys) {
            return res.status(400).json({ success: false, error: 'Invalid subscription' });
        }
        const db = getPool();
        // Only real, stored subscribers of this store can receive its welcome push.
        const subRes = await db.query('SELECT endpoint, keys, store_domain FROM subscriptions WHERE endpoint = $1 AND store_id = $2', [subscription.endpoint, storeId]);
        if (!subRes.rows.length) return res.status(404).json({ success: false, error: 'Unknown subscription' });
        intent.subscribed(db, storeId, subscription.endpoint).catch((e) => console.error('push.subscribed emit error:', e.message));

        const store = await automations.loadStore(db, storeId);
        if (!store || !store.welcome_enabled) return res.json({ success: true, skipped: true });

        // fresh: the subscription was created a moment ago, so a 410 from the
        // push service is retried and never treated as an unsubscribe.
        const result = await automations.sendWelcome({ db, webPush }, store, subRes.rows[0], { fresh: true });
        res.json({ success: !!result.ok, pending: !!result.gone });
    } catch (e) {
        console.error('Welcome Trigger Failed', e.message);
        res.status(500).json({ success: false, error: 'Server error' });
    }
});

/* Legacy welcome click counter (old service workers) */
app.post('/api/track-event', async (req, res) => {
    const { type, storeId, event } = req.body || {};
    try {
        if (type === 'welcome' && event === 'click' && typeof storeId === 'string') {
            await getPool().query('UPDATE stores SET welcome_click_count = COALESCE(welcome_click_count, 0) + 1 WHERE store_id = $1', [storeId]);
        }
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false }); }
});

/* Automation engine: called every 5 minutes by Vercel Cron (Authorization: Bearer CRON_SECRET) */
async function cronHandler(req, res) {
    if (!auth.isCronRequest(req)) return res.status(401).json({ success: false, error: 'unauthorized' });
    try {
        const summary = await automations.runAutomations({ db: getPool(), webPush });
        // Outgoing webhooks: a failure here must not hide the automations result.
        try { summary.intent = await intent.run(getPool()); }
        catch (e) { console.error('Intent webhook error:', e.message); summary.intent = { error: e.message }; }
        try { summary.webhooks = await webhooks.deliverDue(getPool(), { limit: 200 }); }
        catch (e) { console.error('Webhook delivery error:', e.message); summary.webhooks = { error: e.message }; }
        // Retention: events after 90 days, never-identified visitors after 180 (once an hour).
        if (new Date().getUTCMinutes() < 5) {
            try { summary.purge = await visitors.purge(getPool()); summary.purge.checkouts = await checkouts.purge(getPool()); summary.purge.other = await retention.purge(getPool()); }
            catch (e) { console.error('Visitor purge error:', e.message); summary.purge = { error: e.message }; }
            try { summary.merges_repaired = await retention.repairMerges(getPool()); }
            catch (e) { console.error('Merge repair error:', e.message); }
        }
        res.json({ success: true, summary });
    } catch (e) {
        console.error('Cron Error', e && e.message);
        res.status(500).json({ success: false, error: e.message });
    }
}
app.get('/api/cron/automations', cronHandler);
app.get('/api/run-scheduler', cronHandler);

/* =========================================
   SUPER ADMIN PANEL (Hidden Route)
   ========================================= */

app.get('/master-admin', (req, res) => {
    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Retner Super Admin</title>
        <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css" rel="stylesheet">
        <style>body{font-family: system-ui;} .container{max-width:1280px;} #storeTable td{vertical-align:middle;}</style>
      </head>
      <body class="bg-light">
      <div class="container mt-5">
        <h2 class="mb-4">Retner Super Admin</h2>
        
        <div id="loginSection" class="card p-4 shadow-sm">
            <form id="loginForm">
                <label>Admin Password</label>
                <input type="password" id="adminPass" class="form-control mb-3" placeholder="Enter Password">
                <button type="submit" class="btn btn-primary w-100">Login</button>
            </form>
        </div>

        <div id="dashboardSection" style="display:none;" class="mt-4">
            <div class="d-flex justify-content-between align-items-center mb-2">
                <h3>Stores &amp; plans</h3>
                <div class="d-flex gap-2"><input class="form-control form-control-sm" id="storeSearch" placeholder="Search store, name, email" style="width:260px"><button class="btn btn-secondary btn-sm" onclick="loadStores()">Refresh</button></div>
            </div>
            <div class="mb-2" id="storeSummary"></div>
            <p class="text-muted small">Set a plan by hand for stores that pay by invoice or that you want to upgrade yourself. Stores that pay through Shopify get their plan from the billing webhook (see the Billing column). Allowance overrides the plan's monthly impressions, bigger only. Trial buttons move that store's 7-day free trial.</p>
            <div class="card shadow-sm mb-5">
                <table class="table table-hover table-sm mb-0">
                    <thead class="table-dark"><tr><th>Store</th><th>Plan</th><th>Allowance / month</th><th>Used this month</th><th>Free trial</th><th>Billing</th><th></th></tr></thead>
                    <tbody id="storeTable"><tr><td colspan="7" class="text-muted">Loading…</td></tr></tbody>
                </table>
            </div>
            <div class="d-flex justify-content-between align-items-center mb-3">
                <h3>Plan requests <small class="text-muted fs-6">(old email flow)</small> <span class="badge bg-warning text-dark" id="requestCount">0</span></h3>
            </div>
            <div class="card shadow-sm mb-5">
                <table class="table table-hover mb-0">
                    <thead class="table-dark">
                        <tr>
                            <th>Store</th>
                            <th>Current limit</th>
                            <th>Requested plan</th>
                            <th>Note</th>
                            <th>Requested</th>
                            <th>Actions</th>
                        </tr>
                    </thead>
                    <tbody id="requestTable"><tr><td colspan="6" class="text-muted">Loading…</td></tr></tbody>
                </table>
            </div>
            <div class="d-flex justify-content-between align-items-center mb-3">
                <h3>Tips &amp; ideas <span class="badge bg-info text-dark" id="tipCount">0</span></h3>
                <button class="btn btn-primary btn-sm" onclick="editTip(null)">+ New item</button>
            </div>
            <p class="text-muted small">Shown in the dashboard and the Shopify app ("Ideas for you", loading line, campaign templates). Changes apply at once, no deploy. Conditions and button params are JSON (see placeholders).</p>
            <div class="card shadow-sm mb-3" id="tipEditor" style="display:none;">
                <div class="card-body">
                    <h5 id="tipEditorTitle">New item</h5>
                    <input type="hidden" id="tip_id">
                    <div class="row g-2">
                        <div class="col-md-3"><label class="form-label small">Kind</label><select class="form-select form-select-sm" id="tip_kind"></select></div>
                        <div class="col-md-7"><label class="form-label small">Title</label><input class="form-control form-control-sm" id="tip_title" maxlength="120"></div>
                        <div class="col-md-2"><label class="form-label small">Priority 1–10</label><input type="number" class="form-control form-control-sm" id="tip_priority" min="1" max="10" value="5"></div>
                        <div class="col-12"><label class="form-label small">Body (for templates: "Title · Message" preview text)</label><textarea class="form-control form-control-sm" id="tip_body" rows="2" maxlength="600"></textarea></div>
                        <div class="col-md-3"><label class="form-label small">Button label</label><input class="form-control form-control-sm" id="tip_cta_label" maxlength="60"></div>
                        <div class="col-md-3"><label class="form-label small">Button opens</label><select class="form-select form-select-sm" id="tip_cta_view"><option value="">(none)</option></select></div>
                        <div class="col-md-6"><label class="form-label small">Button params JSON</label><input class="form-control form-control-sm" id="tip_cta_params" placeholder='{"title":"Weekend sale 🎉","msg":"20% off till Sunday","btn":"Shop now","type":"flash"} or {"automation":"abandoned_cart"}'></div>
                        <div class="col-md-2"><label class="form-label small">Day from</label><input type="number" class="form-control form-control-sm" id="tip_day_min" placeholder="0"></div>
                        <div class="col-md-2"><label class="form-label small">Day to</label><input type="number" class="form-control form-control-sm" id="tip_day_max" placeholder="blank = always"></div>
                        <div class="col-md-2"><label class="form-label small">Season from</label><input type="date" class="form-control form-control-sm" id="tip_season_from"></div>
                        <div class="col-md-2"><label class="form-label small">Season to</label><input type="date" class="form-control form-control-sm" id="tip_season_to"></div>
                        <div class="col-md-4"><label class="form-label small">Conditions JSON</label><input class="form-control form-control-sm" id="tip_conditions" placeholder='{"no_campaign":true,"automation_off":"welcome","subscribers_gte":50}'></div>
                        <div class="col-12 d-flex gap-2 mt-2">
                            <button class="btn btn-success btn-sm" onclick="saveTip()">Save</button>
                            <button class="btn btn-outline-secondary btn-sm" onclick="document.getElementById('tipEditor').style.display='none'">Cancel</button>
                            <span class="text-danger small align-self-center" id="tipError"></span>
                        </div>
                    </div>
                </div>
            </div>
            <div class="card shadow-sm mb-5">
                <table class="table table-hover table-sm mb-0">
                    <thead class="table-dark"><tr><th>Kind</th><th>Title</th><th>Shows when</th><th>Shown</th><th>Clicked</th><th>Wanted</th><th>Actions</th></tr></thead>
                    <tbody id="tipTable"><tr><td colspan="7" class="text-muted">Loading…</td></tr></tbody>
                </table>
            </div>
        </div>
      </div>

      <script>
        const API_URL = '/api/super';
        let adminToken = localStorage.getItem('super_token');

        if(adminToken) { showDashboard(); }

        document.getElementById('loginForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const pass = document.getElementById('adminPass').value;
            const res = await fetch(API_URL + '/login', { 
                method:'POST', 
                headers:{'Content-Type':'application/json'}, 
                body:JSON.stringify({pass}) 
            });
            const data = await res.json();
            if(data.success) {
                adminToken = data.token;
                localStorage.setItem('super_token', adminToken);
                showDashboard();
            } else { alert('Wrong Password'); }
        });

        function showDashboard() {
            document.getElementById('loginSection').style.display = 'none';
            document.getElementById('dashboardSection').style.display = 'block';
            loadStores();
            loadRequests();
            loadTips();
        }

        // ---- Tips & ideas
        let tipsData = [], tipKinds = [], tipViews = [];
        async function loadTips() {
            const res = await fetch(API_URL + '/tips?token=' + adminToken);
            const data = await res.json();
            tipsData = data.tips || []; tipKinds = data.kinds || []; tipViews = data.views || [];
            document.getElementById('tipCount').innerText = tipsData.filter(t => t.active).length + ' active';
            document.getElementById('tip_kind').innerHTML = tipKinds.map(k => '<option value="' + k + '">' + k + '</option>').join('');
            document.getElementById('tip_cta_view').innerHTML = '<option value="">(none)</option>' + tipViews.map(v => '<option value="' + v + '">' + v + '</option>').join('');
            const when = (t) => {
                const parts = [];
                if (t.day_min !== null || t.day_max !== null) parts.push('day ' + (t.day_min ?? 0) + '–' + (t.day_max ?? '∞'));
                if (t.season_from || t.season_to) parts.push((t.season_from || '').slice(0, 10) + ' → ' + (t.season_to || '').slice(0, 10));
                const c = t.conditions && Object.keys(t.conditions).length ? Object.entries(t.conditions).map(([k, v]) => k + (v === true ? '' : ':' + v)).join(', ') : '';
                if (c) parts.push(c);
                return parts.join(' · ') || 'always';
            };
            document.getElementById('tipTable').innerHTML = tipsData.length ? tipsData.map(t => \`
                <tr class="\${t.active ? '' : 'table-secondary text-muted'}">
                    <td><span class="badge bg-light text-dark">\${escapeHtml(t.kind)}</span></td>
                    <td><strong>\${escapeHtml(t.title)}</strong><br><small class="text-muted">\${escapeHtml((t.body || '').slice(0, 110))}</small></td>
                    <td><small>\${escapeHtml(when(t))}</small></td>
                    <td>\${t.shown}</td><td>\${t.clicked}</td><td>\${t.wanted}</td>
                    <td class="text-nowrap">
                        <button class="btn btn-sm btn-outline-primary" onclick="editTip(\${t.id})">Edit</button>
                        <button class="btn btn-sm \${t.active ? 'btn-outline-warning' : 'btn-outline-success'}" onclick="toggleTip(\${t.id}, \${!t.active})">\${t.active ? 'Pause' : 'Resume'}</button>
                    </td>
                </tr>\`).join('') : '<tr><td colspan="7" class="text-muted">No items yet.</td></tr>';
        }
        function editTip(id) {
            const t = tipsData.find(x => x.id === id) || { kind: 'tip', priority: 5, cta_params: {}, conditions: {} };
            document.getElementById('tipEditorTitle').innerText = id ? 'Edit item #' + id : 'New item';
            document.getElementById('tip_id').value = id || '';
            document.getElementById('tip_kind').value = t.kind || 'tip';
            document.getElementById('tip_title').value = t.title || '';
            document.getElementById('tip_priority').value = t.priority || 5;
            document.getElementById('tip_body').value = t.body || '';
            document.getElementById('tip_cta_label').value = t.cta_label || '';
            document.getElementById('tip_cta_view').value = t.cta_view || '';
            document.getElementById('tip_cta_params').value = JSON.stringify(t.cta_params || {});
            document.getElementById('tip_day_min').value = t.day_min ?? '';
            document.getElementById('tip_day_max').value = t.day_max ?? '';
            document.getElementById('tip_season_from').value = (t.season_from || '').slice(0, 10);
            document.getElementById('tip_season_to').value = (t.season_to || '').slice(0, 10);
            document.getElementById('tip_conditions').value = JSON.stringify(t.conditions || {});
            document.getElementById('tipError').innerText = '';
            document.getElementById('tipEditor').style.display = 'block';
            document.getElementById('tipEditor').scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        async function saveTip() {
            const g = (id) => document.getElementById(id).value;
            const tip = { id: g('tip_id') || null, kind: g('tip_kind'), title: g('tip_title'), priority: g('tip_priority'), body: g('tip_body'), cta_label: g('tip_cta_label'), cta_view: g('tip_cta_view'), cta_params: g('tip_cta_params') || '{}', day_min: g('tip_day_min'), day_max: g('tip_day_max'), season_from: g('tip_season_from'), season_to: g('tip_season_to'), conditions: g('tip_conditions') || '{}', active: true };
            const cur = tipsData.find(x => String(x.id) === String(tip.id)); if (cur) tip.active = cur.active;
            const res = await fetch(API_URL + '/tips', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: adminToken, tip }) });
            const data = await res.json();
            if (!data.success) { document.getElementById('tipError').innerText = data.error || 'Could not save'; return; }
            document.getElementById('tipEditor').style.display = 'none';
            loadTips();
        }
        async function toggleTip(id, active) {
            await fetch(API_URL + '/tips/' + id + '/active', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: adminToken, active }) });
            loadTips();
        }

        function escapeHtml(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

        async function loadRequests() {
            const res = await fetch(API_URL + '/plan-requests?token=' + adminToken);
            if(res.status === 403) { localStorage.removeItem('super_token'); location.reload(); return; }
            const data = await res.json();
            const rows = data.requests || [];
            document.getElementById('requestCount').textContent = rows.length;
            document.getElementById('requestTable').innerHTML = rows.length ? rows.map(r => \`
                <tr>
                    <td><strong>\${escapeHtml(r.store_name || r.store_id)}</strong><br><small class="text-muted">\${escapeHtml(r.store_id)}\${r.store_email ? ' · ' + escapeHtml(r.store_email) : ''}</small></td>
                    <td>\${Number(r.monthly_limit || 1000).toLocaleString('en-IN')}</td>
                    <td><strong>\${escapeHtml(r.plan_name)}</strong><br><small class="text-muted">\${Number(r.plan_limit || 0).toLocaleString('en-IN')} / month\${r.plan_price ? ' · $' + r.plan_price : ''}</small></td>
                    <td><small>\${escapeHtml(r.note || '-')}</small></td>
                    <td>\${new Date(r.created_at).toLocaleString()}</td>
                    <td class="text-nowrap">
                        <button class="btn btn-sm btn-success" onclick="resolveRequest(\${r.id}, \${Number(r.plan_limit || 0)})">Set \${Number(r.plan_limit || 0).toLocaleString('en-IN')} &amp; done</button>
                        <button class="btn btn-sm btn-outline-secondary" onclick="resolveRequest(\${r.id}, null)">Dismiss</button>
                    </td>
                </tr>
            \`).join('') : '<tr><td colspan="6" class="text-muted">No pending requests.</td></tr>';
        }

        async function resolveRequest(id, limit) {
            if(limit === null && !confirm('Dismiss this request without changing the limit?')) return;
            const res = await fetch(API_URL + '/plan-requests/' + id + '/resolve', {
                method:'POST',
                headers:{'Content-Type':'application/json'},
                body:JSON.stringify({token:adminToken, limit})
            });
            if(res.ok) { loadRequests(); loadStores(); } else { alert('Could not update the request.'); }
        }

        let storesData = [], planList = [];
        function fmtNum(n) { return n === null || n === undefined ? 'unlimited' : Number(n).toLocaleString('en-IN'); }
        function fmtDate(d) { return d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''; }
        async function loadStores() {
            const res = await fetch(API_URL + '/stores?token=' + adminToken);
            if (res.status === 403) { localStorage.removeItem('super_token'); location.reload(); return; }
            const data = await res.json();
            storesData = data.stores || []; planList = data.plans || [];
            renderStores();
        }
        function renderStores() {
            const q = (document.getElementById('storeSearch').value || '').toLowerCase().trim();
            const rows = storesData.filter(s => !q || (s.store_id + ' ' + (s.store_name || '') + ' ' + (s.store_email || '')).toLowerCase().indexOf(q) !== -1);
            const counts = {};
            storesData.forEach(s => { const k = s.trial && s.trial.active ? 'trial' : s.plan.key; counts[k] = (counts[k] || 0) + 1; });
            const chips = [['trial', 'On trial']].concat(planList.map(p => [p.key, p.name]));
            document.getElementById('storeSummary').innerHTML = chips.map(c => '<span class="badge rounded-pill text-bg-light border me-1">' + escapeHtml(c[1]) + ' · ' + (counts[c[0]] || 0) + '</span>').join('') + '<span class="text-muted small ms-2">' + storesData.length + ' stores</span>';
            document.getElementById('storeTable').innerHTML = rows.length ? rows.map(s => {
                const id = escapeHtml(s.store_id), t = s.trial || {}, u = s.usage || {}, b = s.billing;
                const pct = u.limit ? Math.min(100, Math.round((u.used / u.limit) * 100)) : 0;
                const trialCell = t.pending ? '<span class="text-muted">not started yet</span>'
                    : t.active ? '<span class="badge text-bg-success">' + t.days_left + ' day' + (t.days_left === 1 ? '' : 's') + ' left</span><br><small class="text-muted">ends ' + fmtDate(t.ends_at) + '</small>'
                    : '<span class="text-muted">ended ' + fmtDate(t.ends_at) + '</span>';
                const trialBtns = t.active
                    ? '<button class="btn btn-outline-secondary" data-act="trial" data-trial="extend" data-store="' + id + '">+7 days</button><button class="btn btn-outline-warning" data-act="trial" data-trial="end" data-store="' + id + '">End now</button>'
                    : '<button class="btn btn-outline-secondary" data-act="trial" data-trial="restart" data-store="' + id + '">Restart 7 days</button>';
                const billCell = b ? '<span class="badge ' + (b.status === 'ACTIVE' ? 'text-bg-primary' : 'text-bg-secondary') + '">Shopify · ' + escapeHtml(b.interval || 'monthly') + (b.test ? ' · test' : '') + '</span>' + (b.period_end ? '<br><small class="text-muted">next charge ' + fmtDate(b.period_end) + '</small>' : '')
                    : (s.plan.price ? '<span class="badge text-bg-warning">manual / invoice</span>' : '<span class="text-muted">none</span>');
                const lockNote = s.plan.manual ? '<small class="text-success d-block">set by you · stays until you change it</small>' : '';
                const opts = planList.map(p => '<option value="' + p.key + '"' + (p.key === s.plan.key ? ' selected' : '') + '>' + escapeHtml(p.name) + (p.price ? ' · $' + p.price : '') + '</option>').join('');
                return '<tr>' +
                    '<td><strong>' + escapeHtml(s.store_name || s.store_id) + '</strong><br><small class="text-muted">' + id + (s.store_email ? ' · ' + escapeHtml(s.store_email) : '') + '</small><br><small class="text-muted">joined ' + fmtDate(s.created_at) + '</small></td>' +
                    '<td><div class="input-group input-group-sm" style="width:200px"><select class="form-select" id="plan-' + id + '">' + opts + '</select><button class="btn btn-outline-success" data-act="set-plan" data-store="' + id + '">Set</button></div>' + (s.plan.selected ? '' : '<small class="text-warning">not picked yet (derived)</small>') + lockNote + '</td>' +
                    '<td><input type="number" class="form-control form-control-sm" style="width:130px" id="limit-' + id + '" value="' + (s.plan.custom_limit && u.limit ? u.limit : '') + '" placeholder="' + fmtNum(s.plan.limit) + '"><small class="text-muted">blank = plan default</small></td>' +
                    '<td><strong>' + fmtNum(u.used) + '</strong> / ' + fmtNum(u.limit) + '<div class="progress mt-1" style="height:5px;width:120px"><div class="progress-bar ' + (pct >= 100 ? 'bg-danger' : pct >= 80 ? 'bg-warning' : '') + '" style="width:' + pct + '%"></div></div></td>' +
                    '<td>' + trialCell + '<div class="btn-group btn-group-sm mt-1 d-flex">' + trialBtns + '</div></td>' +
                    '<td>' + billCell + '</td>' +
                    '<td class="text-nowrap"><button class="btn btn-sm btn-outline-danger" data-act="delete" data-store="' + id + '">Delete</button></td>' +
                    '</tr>';
            }).join('') : '<tr><td colspan="7" class="text-muted">No stores match.</td></tr>';
        }
        document.getElementById('storeSearch').addEventListener('input', renderStores);
        document.getElementById('storeTable').addEventListener('click', function (e) {
            const btn = e.target.closest('[data-act]'); if (!btn) return;
            const id = btn.getAttribute('data-store');
            if (btn.getAttribute('data-act') === 'set-plan') setPlan(id);
            else if (btn.getAttribute('data-act') === 'trial') setTrial(id, btn.getAttribute('data-trial'));
            else if (btn.getAttribute('data-act') === 'delete') deleteStore(id);
        });
        async function superPost(path, body) {
            body.token = adminToken;
            const res = await fetch(API_URL + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) { alert(data.error || 'Could not update'); return false; }
            return true;
        }
        async function setPlan(id) {
            const plan_key = document.getElementById('plan-' + id).value;
            const monthly_limit = document.getElementById('limit-' + id).value;
            const s = storesData.find(x => x.store_id === id);
            if (s && s.billing && s.billing.status === 'ACTIVE' && plan_key !== s.plan.key && !confirm('This store pays through Shopify (' + s.plan.name + '). Changing the plan here does not change the Shopify charge. The plan you set stays until you change it; only a higher plan approved in Shopify replaces it. Continue?')) return;
            if (await superPost('/set-plan', { store_id: id, plan_key, monthly_limit })) loadStores();
        }
        async function setTrial(id, action) {
            if (action === 'end' && !confirm('End the free trial for ' + id + ' now? The store drops to its plan (Free unless one was set).')) return;
            if (action === 'restart' && !confirm('Give ' + id + ' a fresh 7-day trial starting now?')) return;
            if (await superPost('/trial', { store_id: id, action, days: 7 })) loadStores();
        }

        async function deleteStore(id) {
            if(!confirm('Are you sure you want to DELETE ' + id + '? This cannot be undone.')) return;
            const res = await fetch(API_URL + '/delete-store', { 
                method:'POST', 
                headers:{'Content-Type':'application/json'}, 
                body:JSON.stringify({token:adminToken, store_id:id}) 
            });
            if(res.ok) { loadStores(); }
        }
      </script>
      </body>
      </html>
    `);
});

// Super admin: password comes from SUPER_ADMIN_PASSWORD (disabled when unset),
// tokens are signed and expire after 12 hours.
app.post('/api/super/login', (req, res) => {
    if (auth.superPasswordOk(req.body && req.body.pass)) res.json({ success: true, token: auth.issueSuperToken() });
    else res.json({ success: false });
});

app.get('/api/super/stores', auth.requireSuper, async (req, res) => {
    const db = getPool();
    try {
        await entitlements.ensureColumns(db);
        // Never return password hashes.
        const { rows } = await db.query(`SELECT id, store_id, store_name, created_at, store_email, monthly_limit, plan_key, trial_started_at, trial_ends_at, trial_extended_at, plan_prompts,
                                                billing_subscription_id, billing_status, billing_interval, billing_period_end, billing_test, plan_manual
                                         FROM stores ORDER BY created_at DESC`);
        const stores = [];
        for (const row of rows) {
            // Read-only view: plans.entitlements() on the raw row, so listing never starts a trial.
            const plan = plans.planForStore(row), trial = plans.trialState(row);
            const limit = plans.effectiveLimit(row, plan, trial);
            let u = null;
            try { u = await usage.getUsage(db, row.store_id, limit); } catch (e) { u = null; }
            const ent = plans.entitlements(row, u);
            stores.push({
                id: row.id, store_id: row.store_id, store_name: row.store_name, store_email: row.store_email, created_at: row.created_at,
                monthly_limit: row.monthly_limit, plan_key: row.plan_key, plan: ent.plan,
                trial: Object.assign({}, ent.trial, { pending: !row.trial_started_at }),
                usage: ent.usage, billing: ent.billing,
                unlocked: { segments: ent.segments_unlocked, lead_popup: ent.lead_popup_unlocked, contacts: ent.contacts_unlocked, branding: ent.can_remove_branding, api: ent.api_unlocked },
            });
        }
        res.json({ success: true, stores, plans: plans.PLANS.map((p) => ({ key: p.key, name: p.name, price: p.price, limit: p.limit })) });
    } catch (e) {
        console.error('Super stores error:', e.message);
        res.status(500).json({ success: false, stores: [], error: 'Could not load stores' });
    }
});

// Set a store's plan by hand (invoice customers, goodwill upgrades). An allowance
// bigger than the plan's monthly impressions is kept as a custom allowance.
app.post('/api/super/set-plan', auth.requireSuper, async (req, res) => {
    const storeId = String((req.body && req.body.store_id) || '');
    const plan = plans.byKey(String((req.body && req.body.plan_key) || ''));
    if (!storeId || !plan) return res.status(400).json({ success: false, error: 'Pick a store and a plan.' });
    const raw = req.body && req.body.monthly_limit;
    const custom = raw === null || raw === undefined || raw === '' ? null : parseInt(raw, 10);
    if (custom !== null && (!Number.isFinite(custom) || custom < 0)) return res.status(400).json({ success: false, error: 'The allowance must be a number.' });
    try {
        const db = getPool();
        const found = await db.query('SELECT 1 FROM stores WHERE store_id = $1', [storeId]);
        if (!found.rowCount) return res.status(404).json({ success: false, error: 'Store not found' });
        // Marked as set by the team: billing syncs from the Shopify app leave it alone (Free is the normal state, no mark).
        await entitlements.setPlan(db, storeId, plan.key, { manual: plan.price !== 0 });
        if (custom !== null && plan.limit !== null && custom > plan.limit) await db.query('UPDATE stores SET monthly_limit = $2 WHERE store_id = $1', [storeId, custom]);
        res.json({ success: true, plan: plan.key, monthly_limit: custom !== null && plan.limit !== null && custom > plan.limit ? custom : plan.limit });
    } catch (e) {
        console.error('Set plan error:', e.message);
        res.status(500).json({ success: false, error: 'Could not update the plan' });
    }
});

// Move a store's free trial: extend by N days, end it now, or restart it (N days from now).
app.post('/api/super/trial', auth.requireSuper, async (req, res) => {
    const storeId = String((req.body && req.body.store_id) || '');
    const action = String((req.body && req.body.action) || '');
    const days = String(Math.min(90, Math.max(1, parseInt(req.body && req.body.days, 10) || plans.TRIAL_DAYS)));
    if (!storeId || ['extend', 'end', 'restart'].indexOf(action) === -1) return res.status(400).json({ success: false, error: 'Bad request' });
    try {
        const db = getPool();
        await entitlements.ensureColumns(db);
        let r;
        if (action === 'end') r = await db.query(`UPDATE stores SET trial_started_at = COALESCE(trial_started_at, NOW()), trial_ends_at = NOW() WHERE store_id = $1`, [storeId]);
        else if (action === 'extend') r = await db.query(`UPDATE stores SET trial_started_at = COALESCE(trial_started_at, NOW()), trial_ends_at = GREATEST(COALESCE(trial_ends_at, NOW()), NOW()) + ($2 || ' days')::interval, trial_extended_at = NOW() WHERE store_id = $1`, [storeId, days]);
        else r = await db.query(`UPDATE stores SET trial_started_at = NOW(), trial_ends_at = NOW() + ($2 || ' days')::interval, trial_extended_at = NULL,
                                       plan_prompts = COALESCE(plan_prompts, '{}'::jsonb) - 'trial_ended_seen_at' - 'limit_seen_period' WHERE store_id = $1`, [storeId, days]);
        if (!r.rowCount) return res.status(404).json({ success: false, error: 'Store not found' });
        res.json({ success: true });
    } catch (e) {
        console.error('Trial update error:', e.message);
        res.status(500).json({ success: false, error: 'Could not update the trial' });
    }
});

app.post('/api/super/update-limit', auth.requireSuper, async (req, res) => {
    const db = getPool();
    await db.query('UPDATE stores SET monthly_limit = $1 WHERE store_id = $2', [parseInt(req.body.limit, 10) || 0, req.body.store_id]);
    res.json({ success: true });
});

// Pending plan upgrade requests (see /my-store/upgrade-request).
app.get('/api/super/plan-requests', auth.requireSuper, async (req, res) => {
    try {
        const db = getPool();
        await ensurePlanRequests(db);
        const { rows } = await db.query(`
            SELECT r.id, r.store_id, r.plan, r.note, r.created_at, s.store_name, s.store_email, s.monthly_limit
            FROM plan_requests r LEFT JOIN stores s ON s.store_id = r.store_id
            WHERE r.status = 'pending' ORDER BY r.created_at DESC LIMIT 200`);
        res.json({ requests: rows.map((r) => { const p = plans.byKey(r.plan); return Object.assign({}, r, { plan_name: p ? p.name : r.plan, plan_limit: p ? (p.limit === null ? plans.UNLIMITED_SENTINEL : p.limit) : null, plan_price: p ? p.price : null }); }) });
    } catch (e) {
        console.error('Plan requests error:', e.message);
        res.status(500).json({ requests: [], error: 'Could not load requests' });
    }
});

// Resolves a request: with a limit it also updates the store (status "done"),
// without one it is just closed (status "dismissed"). Nothing is deleted.
app.post('/api/super/plan-requests/:id/resolve', auth.requireSuper, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const limit = req.body && req.body.limit !== null && req.body.limit !== undefined ? parseInt(req.body.limit, 10) : null;
    if (!id) return res.status(400).json({ success: false, error: 'Bad request id' });
    try {
        const db = getPool();
        await ensurePlanRequests(db);
        const { rows } = await db.query(`SELECT store_id, plan FROM plan_requests WHERE id = $1 AND status = 'pending'`, [id]);
        if (!rows.length) return res.status(404).json({ success: false, error: 'Request not found or already resolved' });
        if (limit && limit > 0) {
            // The requested plan becomes the store's plan; the limit is kept for older readers.
            if (plans.byKey(rows[0].plan)) await entitlements.setPlan(db, rows[0].store_id, rows[0].plan, { manual: plans.byKey(rows[0].plan).price !== 0 });
            await db.query('UPDATE stores SET monthly_limit = $1 WHERE store_id = $2', [limit, rows[0].store_id]);
        }
        await db.query(`UPDATE plan_requests SET status = $2, resolved_at = NOW() WHERE id = $1`, [id, limit && limit > 0 ? 'done' : 'dismissed']);
        res.json({ success: true });
    } catch (e) {
        console.error('Resolve request error:', e.message);
        res.status(500).json({ success: false, error: 'Could not update the request' });
    }
});

// Ideas feed editor (master admin): list with stats, add/edit, pause/resume.
app.get('/api/super/tips', auth.requireSuper, async (req, res) => {
    try { res.json({ success: true, tips: await tips.adminList(getPool()), kinds: tips.KINDS, views: tips.VIEWS }); }
    catch (e) { console.error('Admin tips error:', e.message); res.status(500).json({ success: false, error: 'Could not load tips' }); }
});
app.post('/api/super/tips', auth.requireSuper, async (req, res) => {
    try { res.json({ success: true, tip: await tips.adminSave(getPool(), req.body && req.body.tip) }); }
    catch (e) { res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not save the tip' }); }
});
app.post('/api/super/tips/:id/active', auth.requireSuper, async (req, res) => {
    try { res.json({ success: true, tip: await tips.adminSetActive(getPool(), req.params.id, req.body && req.body.active) }); }
    catch (e) { res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Could not update' }); }
});

app.post('/api/super/delete-store', auth.requireSuper, async (req, res) => {
    const db = getPool();
    const storeId = req.body.store_id;

    try {
        console.log(`Deleting Store & Data for: ${storeId}`);
        await db.query('DELETE FROM campaigns WHERE store_id = $1', [storeId]);
        await db.query('DELETE FROM subscriptions WHERE store_id = $1', [storeId]);
        await db.query('DELETE FROM stores WHERE store_id = $1', [storeId]);
        res.json({ success: true });
    } catch (e) {
        console.error("Delete Store Error:", e && e.message);
        res.status(500).json({ success: false, error: e.message });
    }
});

app.get('/api/debug-data', auth.requireSuper, async (req, res) => {
    try {
        const db = getPool();
        const state = await db.query(`SELECT key, value, updated_at FROM push_system_state ORDER BY updated_at DESC LIMIT 20`);
        const carts = await db.query(`SELECT store_id, status, COUNT(*)::int AS n FROM push_carts GROUP BY store_id, status ORDER BY store_id`);
        res.json({ state: state.rows, carts: carts.rows, serverTime: new Date().toISOString() });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Privacy Policy Page
app.get('/privacy', (req, res) => {
    res.send(`
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Privacy Policy - Retner Smart Push</title>
            <style>
                body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #333; max-width: 800px; margin: 0 auto; padding: 20px; }
                h1 { border-bottom: 2px solid #eee; padding-bottom: 10px; }
                h2 { margin-top: 30px; color: #444; }
                .update-date { color: #666; font-style: italic; }
            </style>
        </head>
        <body>
            <h1>Privacy Policy</h1>
            <p class="update-date">Last updated: December 12, 2026</p>

            <p>Retner Smart Push ("we", "us", or "our") provides a web push notification service for Shopify merchants. This Privacy Policy describes how we collect, use, and handle your personal information when you use our app.</p>

            <p>For shoppers, the merchant whose store you visit decides why and how your data is used (the data controller, or "Data Fiduciary" under India's DPDP Act). We process it on the merchant's behalf and only on their instructions.</p>

            <h2>1. Information We Collect</h2>
            <p><strong>From Merchants:</strong> your shop domain and the store information Shopify provides to identify your account.</p>
            <p><strong>From shoppers who allow notifications:</strong></p>
            <ul>
                <li>The browser's push subscription token, device type and browser language</li>
                <li>Shopping activity on that store, linked to the subscription: products viewed, cart contents and last visit time</li>
                <li>If the merchant turns on order detection: completed-order events (order ID, total and products)</li>
            </ul>
            <p><strong>From shoppers who fill in the store's sign-up popup:</strong> the phone number or email you enter, and the channels you agreed to (for example WhatsApp or SMS). The consent box is never pre-ticked. We keep a record of each consent and withdrawal: when it happened, the exact words you were shown, the page, and a one-way hash of your IP address and browser.</p>
            <p><strong>Browsing on the store (only after you allow analytics in the store's cookie banner, where the store shows one):</strong> a random visitor id kept in a first-party cookie, the pages and products you viewed, cart changes, checkout steps and the campaign that brought you (UTM tags, referrer). It stays anonymous until you identify yourself on that store (sign in, fill in the popup, or place an order); after that it is linked to your profile on that store. If you decline or withdraw analytics consent, the script stops and deletes its cookie and stored ids. Anonymous browsing data is deleted after 180 days.</p>
            <p><strong>From the store's checkout:</strong> if the store uses a third-party checkout (for example GoKwik, Shopflo, FlexyPe, Shiprocket Checkout or Breeze), that checkout may send us the phone, email, cart and whether you opted in to WhatsApp, so the store can remind you about a checkout you did not finish. A phone number typed in the browser is never used on its own to decide who you are.</p>
            <p><strong>From the merchant's Shopify orders:</strong> when you place an order, the name, email and phone on it are linked to your profile on that store so the merchant sees one record per shopper. Being a customer does not by itself sign you up for marketing.</p>

            <h2>2. How We Use It</h2>
            <ul>
                <li>Send the push notifications and reminders you opted into on that store (cart, viewed products, new arrivals).</li>
                <li>Tell the store about a checkout you left unfinished. By default this goes only to shoppers who agreed to messages. A merchant may choose to include shoppers who did not opt in, only after confirming that they have their own lawful basis to message them; a channel you withdrew from is never used.</li>
                <li>Give you the reward the popup offered (for example a discount code).</li>
                <li>Send your contact details and shopping activity to the messaging tools the merchant connects (such as their WhatsApp, SMS or email platform), only for the channels you agreed to, so they can message you. A merchant can also choose to send events without any phone number or email.</li>
                <li>Show the merchant analytics and their list of contacts.</li>
            </ul>
            <p>Data from one store is used only for that store. It is never combined across stores, sold or rented.</p>

            <h2>3. Sharing</h2>
            <p>We share data only with the merchant, with the tools the merchant connects as described above, and with service providers that host and run the app for us (hosting, database, push delivery services of your browser). We do not sell personal data.</p>

            <h2>4. How Long We Keep It</h2>
            <ul>
                <li>Storefront events: 90 days. Visitors who never identified themselves: 180 days.</li>
                <li>Third-party checkout records: 90 days; their raw webhook payloads: 30 days.</li>
                <li>Copies of events sent to the merchant's connected tools: 30 days.</li>
                <li>A contact's profile: while the merchant uses the app, until you ask for deletion, or until 48 hours after the merchant uninstalls it (then all of that store's data is deleted).</li>
                <li>Consent records: kept as proof, with only a one-way hash of the phone or email after deletion.</li>
            </ul>

            <h2>5. Your Choices and Rights</h2>
            <ul>
                <li><strong>Stop marketing messages:</strong> reply STOP on WhatsApp or SMS, use the unsubscribe link in an email, or visit <code>/apps/push/withdraw</code> on the store's website. Withdrawing is as easy as agreeing.</li>
                <li><strong>Stop push notifications:</strong> block notifications for the store in your browser's site settings.</li>
                <li><strong>Access, correction or deletion:</strong> contact the store, or us at the address below. When Shopify sends us a customer data request, the merchant sees it in the app and can download the data we hold about you to send to you. When Shopify sends a deletion request, we delete that shopper's profile, browsing history, checkout records and the copies sent to connected tools; the consent log keeps only a one-way hash of the phone or email as proof that consent was given or withdrawn.</li>
            </ul>
            <p>If you are unhappy with how your data is handled, you can complain to the merchant, to us, or to the data protection authority in your country.</p>

            <h2>6. Contact Us</h2>
            <p>If you have questions about this Privacy Policy, please contact us at: <strong>Koregrowtech@gmail.com</strong></p>
        </body>
        </html>
    `);
});

module.exports = app;