'use strict';
// HTTP side of Retner Pass (see pass.js).
//  - /my-store/pass/*   storefront calls, relayed by the Shopify app (app token), and
//                       the merchant's own settings page;
//  - /api/super/pass/*  the team's OTP providers (WhatsApp, SMS, email) in the master admin.
const pass = require('./pass');
const providers = require('./pass-providers');

const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

function mount(app, { getPool, auth, entitlements }) {
    // Errors made for the shopper keep their text; anything else is logged and hidden.
    const sendError = (res, e, fallback) => {
        if (e && e.public) {
            const out = { success: false, error: e.message };
            if (e.code) out.code = e.code;
            if (e.retry_in) out.retry_in = e.retry_in;
            if (e.tries_left !== undefined) out.tries_left = e.tries_left;
            return res.status(e.status || 400).json(out);
        }
        console.error('Pass error:', e && e.message);
        res.status(500).json({ success: false, error: fallback || 'Something went wrong. Please try again.' });
    };
    const appOnly = (req, res, next) => (req.fromApp ? next() : res.status(403).json({ success: false, error: 'forbidden' }));
    // Login collects phone numbers, so it follows the same plan rule as the lead popup.
    const unlocked = async (req, res, next) => {
        try {
            const ent = await entitlements.get(getPool(), req.storeId);
            if (!ent.lead_popup_unlocked) return res.status(403).json({ success: false, error: 'Login is not included in this plan.', code: 'plan' });
            next();
        } catch (e) { sendError(res, e); }
    };

    // ---------------------------------------------------------------- storefront (through the app)
    app.post('/my-store/pass/otp/send', appOnly, unlocked, async (req, res) => {
        const b = req.body || {};
        try {
            const r = await pass.requestOtp(getPool(), req.storeId, { phone: str(b.phone, 30), country: str(b.country, 2), channel: str(b.channel, 12), ip: str(b.client_ip, 64) });
            res.json(Object.assign({ success: true }, r));
        } catch (e) { sendError(res, e, 'We could not send the code. Please try again.'); }
    });
    app.post('/my-store/pass/otp/verify', appOnly, unlocked, async (req, res) => {
        const b = req.body || {};
        try {
            const r = await pass.verifyLogin(getPool(), req.storeId, { phone: str(b.phone, 30), country: str(b.country, 2), code: str(b.code, 6), vid: str(b.vid, 40),
                consent: b.consent === true, name: str(b.name, 80), back: b.back === true, ip: str(b.client_ip, 64), userAgent: str(b.user_agent, 300), page: str(b.page, 300) });
            res.json(Object.assign({ success: true }, r));
        } catch (e) { sendError(res, e, 'We could not check the code. Please try again.'); }
    });
    // Login without a code (only while no login channel is connected): saves the number as a lead, gives no session.
    app.post('/my-store/pass/quick', appOnly, unlocked, async (req, res) => {
        const b = req.body || {};
        try {
            const r = await pass.quickLogin(getPool(), req.storeId, { phone: str(b.phone, 30), country: str(b.country, 2), vid: str(b.vid, 40),
                consent: b.consent === true, name: str(b.name, 80), back: b.back === true, ip: str(b.client_ip, 64), userAgent: str(b.user_agent, 300), page: str(b.page, 300) });
            res.json(Object.assign({ success: true }, r));
        } catch (e) { sendError(res, e, 'We could not log you in. Please try again.'); }
    });
    // Counts for the dashboard: the popup was shown, a shopper came back (no personal data).
    app.post('/my-store/pass/event', appOnly, async (req, res) => {
        const b = req.body || {};
        try { res.json(Object.assign({ success: true }, await pass.countEvent(getPool(), req.storeId, { kind: str(b.kind, 12), token: str(b.token, 60), ip: str(b.client_ip, 64) }))); }
        catch (e) { sendError(res, e); }
    });
    // Who is logged in (for the account page and for the app's Shopify lookups).
    app.post('/my-store/pass/session', appOnly, async (req, res) => {
        try {
            const db = getPool();
            const s = await pass.requireSession(db, req.storeId, str((req.body || {}).token, 60));
            res.json({ success: true, profile: await pass.profileView(db, req.storeId, s), session: { phone: s.phone, customer_id: s.customerId, expires_at: s.expiresAt, order_ids: await pass.orderIds(db, req.storeId, s) } });
        } catch (e) { sendError(res, e); }
    });
    app.post('/my-store/pass/name', appOnly, async (req, res) => {
        const b = req.body || {};
        try { res.json(Object.assign({ success: true }, await pass.updateName(getPool(), req.storeId, { token: str(b.token, 60), first_name: str(b.first_name, 80), last_name: str(b.last_name, 80) }))); }
        catch (e) { sendError(res, e, 'We could not save your name.'); }
    });
    app.post('/my-store/pass/email/send', appOnly, unlocked, async (req, res) => {
        const b = req.body || {};
        try {
            if (!str(b.email, 200)) return res.status(400).json({ success: false, error: 'Enter a valid email address.' });
            res.json(Object.assign({ success: true }, await pass.requestOtp(getPool(), req.storeId, { email: str(b.email, 200), token: str(b.token, 60), ip: str(b.client_ip, 64) })));
        } catch (e) { sendError(res, e, 'We could not send the code. Please try again.'); }
    });
    app.post('/my-store/pass/email/verify', appOnly, async (req, res) => {
        const b = req.body || {};
        try { res.json(Object.assign({ success: true }, await pass.verifyEmail(getPool(), req.storeId, { token: str(b.token, 60), email: str(b.email, 200), code: str(b.code, 6) }))); }
        catch (e) { sendError(res, e, 'We could not check the code. Please try again.'); }
    });
    app.post('/my-store/pass/link-customer', appOnly, async (req, res) => {
        const b = req.body || {};
        try { res.json(Object.assign({ success: true }, await pass.linkCustomer(getPool(), req.storeId, { token: str(b.token, 60), customer_id: String(b.customer_id || ''), first_name: str(b.first_name, 80), last_name: str(b.last_name, 80), email: str(b.email, 200) }))); }
        catch (e) { sendError(res, e); }
    });
    app.post('/my-store/pass/logout', appOnly, async (req, res) => {
        try { res.json(Object.assign({ success: true }, await pass.logout(getPool(), req.storeId, str((req.body || {}).token, 60)))); }
        catch (e) { sendError(res, e); }
    });
    // The app reports whether it may read customers and orders in Shopify.
    app.post('/my-store/pass/shopify-state', appOnly, async (req, res) => {
        try { res.json({ success: true, shopify: await pass.setShopifyAccess(getPool(), req.storeId, req.body || {}) }); }
        catch (e) { sendError(res, e); }
    });

    // ---------------------------------------------------------------- merchant settings
    const overview = async (db, storeId, days) => {
        const [settings, cfg, shopify, ent, stats, store] = await Promise.all([
            pass.getSettings(db, storeId), providers.load(db), pass.shopifyAccess(db, storeId), entitlements.get(db, storeId), pass.stats(db, storeId, { days }), pass.storeInfo(db, storeId),
        ]);
        const live = providers.status(cfg);
        return { settings, channels_live: { whatsapp: !!live.whatsapp, sms: !!live.sms, email: !!live.email }, shopify, unlocked: !!ent.lead_popup_unlocked,
            running: !!settings.enabled && !!ent.lead_popup_unlocked && pass.canRun(settings, live),
            // No WhatsApp or SMS yet, but the reviewer test number is set: the login shows, and only that number gets in.
            test_only: pass.liveChannels(settings, live).length === 0 && !!live.test && !live.open,
            // No channel yet: shoppers log in with just their number, and see no orders or addresses.
            no_code: pass.noCode(settings, live), store, stats, defaults: pass.DEFAULTS };
    };
    app.get('/my-store/pass/settings', async (req, res) => {
        try { res.json(Object.assign({ success: true }, await overview(getPool(), req.storeId, req.query.days))); }
        catch (e) { sendError(res, e, 'Could not load the login settings'); }
    });
    app.put('/my-store/pass/settings', async (req, res) => {
        try {
            const db = getPool();
            const ent = await entitlements.get(db, req.storeId);
            const input = Object.assign({}, req.body || {});
            if (!ent.lead_popup_unlocked && (input.enabled === true || input.enabled === 'true')) {
                return res.status(403).json({ success: false, error: 'Login with OTP is part of the Growth plan. Upgrade to turn it on.', code: 'plan' });
            }
            await pass.saveSettings(db, req.storeId, input);
            res.json(Object.assign({ success: true }, await overview(db, req.storeId, req.query.days)));
        } catch (e) { sendError(res, e, 'Could not save the login settings'); }
    });

    // ---------------------------------------------------------------- master admin: OTP providers
    const superError = (res, e, fallback) => {
        if (!e.status) console.error('Pass providers error:', e.message);
        res.status(e.status || 500).json({ success: false, error: e.status ? e.message : fallback });
    };
    app.get('/api/super/pass/providers', auth.requireSuper, async (req, res) => {
        try { res.json(Object.assign({ success: true }, providers.adminView(await providers.load(getPool())))); }
        catch (e) { superError(res, e, 'Could not load the OTP providers'); }
    });
    app.post('/api/super/pass/providers/:channel', auth.requireSuper, async (req, res) => {
        try { res.json(Object.assign({ success: true }, await providers.saveChannel(getPool(), req.params.channel, req.body || {}))); }
        catch (e) { superError(res, e, 'Could not save the provider'); }
    });
    app.post('/api/super/pass/providers/:channel/test', auth.requireSuper, async (req, res) => {
        try {
            const db = getPool();
            const r = await providers.test(db, req.params.channel, (req.body || {}).to);
            res.json(Object.assign({ success: true, sent: !!r.ok, code: r.ok ? r.code : null, provider: r.provider || null, send_error: r.ok ? null : String(r.error || 'Not sent').slice(0, 300) }, providers.adminView(await providers.load(db))));
        } catch (e) { superError(res, e, 'Could not send the test'); }
    });
    app.post('/api/super/pass/test-number', auth.requireSuper, async (req, res) => {
        try { res.json(Object.assign({ success: true }, await providers.saveTest(getPool(), req.body || {}))); }
        catch (e) { superError(res, e, 'Could not save the test number'); }
    });
    app.post('/api/super/pass/limits', auth.requireSuper, async (req, res) => {
        try { res.json(Object.assign({ success: true }, await providers.saveLimits(getPool(), req.body || {}))); }
        catch (e) { superError(res, e, 'Could not save the limit'); }
    });
}

// What /apps/push/config tells the storefront script about login.
async function storefront(db, storeId, ent) {
    try {
        if (!ent || !ent.lead_popup_unlocked) return { enabled: false };
        const settings = await pass.getSettings(db, storeId);
        if (!settings.enabled) return { enabled: false };
        const [cfg, shopify, store] = await Promise.all([providers.load(db), pass.shopifyAccess(db, storeId), pass.storeInfo(db, storeId)]);
        const out = pass.storefrontConfig(settings, providers.status(cfg));
        // Nothing typed by the merchant: the store's own name, as saved from Shopify. (The store's logo is picked
        // by the storefront script, which first checks that the picture loads.)
        return Object.assign(out, { brand_name: settings.brand_name || store.name, account: { customers: shopify.customers, orders: shopify.orders } });
    } catch (e) { console.error('Pass storefront config error:', e.message); return { enabled: false }; }
}

module.exports = { mount, storefront };
