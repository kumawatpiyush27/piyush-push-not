'use strict';
// Plans shown on the "Plan" pages (dashboard + Shopify app), priced in USD.
// An "impression" is one notification delivered to a push service
// (campaigns + automations, test sends excluded).
//
// - Every store gets a 7-day free trial with no impression cap and every feature.
// - After the trial the merchant picks a plan (stores.plan_key, applied at
//   once); until they do, the store is on Free (1,000 impressions a month,
//   segments and lead popup locked). stores.monthly_limit still works as a custom allowance
//   on top of a plan. Paid plans also record a plan_request so the team can
//   follow up on billing; there is no automatic billing.

const TRIAL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNLIMITED_SENTINEL = 1000000; // monthly_limit stored for Unlimited stores (legacy readers)

// Each tier unlocks one headline thing on top of the previous one:
// Free = try it · Starter = your brand (no Retner line) + scheduling ·
// Growth = audiences (segments) + leads (lead popup, full Contacts, CSV) ·
// Pro = volume + API/webhooks · Scale = custom (from $199, contact us).
// Ladder from the pricing research of 2026-11-28 (smartpush-pricing-plan.html).
const PLANS = [
    {
        key: 'free', name: 'Free', limit: 1000, price: 0, currency: 'USD', segments: false, branding: true, lead_popup: false, contacts_full: false, api: false,
        blurb: 'Start with push at no cost.',
        features: ['1,000 impressions a month', 'Unlimited subscribers', 'All popup designs', 'Campaigns, automations and analytics', '"Powered by Retner" on the popup', 'Segments and lead popup: preview only'],
    },
    {
        key: 'starter', name: 'Starter', limit: 10000, price: 9, currency: 'USD', segments: false, branding: false, lead_popup: false, contacts_full: false, api: false,
        blurb: 'Your brand on the popup.',
        features: ['10,000 impressions a month', 'Remove "Powered by Retner"', 'All popup designs and campaign scheduling', 'Email support', 'Segments and lead popup: preview only'],
    },
    {
        key: 'growth', name: 'Growth', limit: 50000, price: 29, currency: 'USD', segments: true, branding: false, lead_popup: true, contacts_full: true, api: false,
        blurb: 'Target segments and collect phone numbers.',
        features: ['50,000 impressions a month', 'Segments unlocked: cart, inactive, buyers, new', 'Lead popup: phone, email and reward code, from anonymous visitors too', 'Contacts with phone and email, CSV export', 'WhatsApp opt-in filter', 'Everything in Starter', 'Priority support'],
    },
    {
        key: 'pro', name: 'Pro', limit: 250000, price: 79, currency: 'USD', segments: true, branding: false, lead_popup: true, contacts_full: true, api: true,
        blurb: 'For high-volume stores and big launches.',
        features: ['250,000 impressions a month', 'Everything in Growth', 'API and webhooks: send contacts to your CRM', 'Onboarding call'],
    },
    {
        // price null = not billable through Shopify; `from` is the starting price shown on the card.
        key: 'scale', name: 'Scale', limit: null, price: null, from: 199, currency: 'USD', segments: true, branding: false, lead_popup: true, contacts_full: true, api: true,
        blurb: 'A million impressions and more. We set it up for you.',
        features: ['1M+ impressions a month', 'Everything in Pro', 'Custom popup and API work', 'Dedicated account manager', 'Invoice billing for agencies'],
    },
];
// Yearly = two months free (shown on the plan pages).
const ANNUAL_MONTHS = 10;


function contactEmail() {
    return process.env.UPGRADE_CONTACT_EMAIL || 'hello@retner.ai';
}

// App Store listing where the merchant can leave a review.
function reviewUrl() {
    return process.env.APP_REVIEW_URL || 'https://apps.shopify.com/retner-smartpush-live/reviews';
}

function byKey(key) {
    return PLANS.find((p) => p.key === key) || null;
}

// The plan a store is on. stores.plan_key wins (older keys map to the nearest
// current plan; a bigger stores.monthly_limit still applies as a custom
// allowance); stores without one are derived from the allowance the super admin set.
const LEGACY_KEYS = { unlimited: 'pro', custom: 'scale' };
function planForStore(row) {
    const r = row || {};
    const keyed = byKey(LEGACY_KEYS[r.plan_key] || r.plan_key);
    if (keyed) return keyed;
    const n = Number(r.monthly_limit);
    if (n >= UNLIMITED_SENTINEL) return byKey('scale');
    if (n >= 250000) return byKey('pro');
    if (n >= 50000) return byKey('growth');
    if (n >= 10000) return byKey('starter');
    return byKey('free');
}

// Kept for older callers: the plan a monthly limit corresponds to.
function planForLimit(limit) {
    const p = planForStore({ monthly_limit: limit });
    const n = Number(limit);
    const custom = p.limit !== null && Number.isFinite(n) && n > p.limit;
    return { key: p.key, name: p.name, price: p.price, currency: p.currency, limit: custom ? n : p.limit, custom_limit: custom };
}

// Trial window of a store. trial_started_at is set by entitlements.js the
// first time a store is seen; until then the trial counts from "now".
// (Trial extensions were removed on 2026-11-27; the fields stay for old rows.)
function trialState(row, now) {
    const t = now ? new Date(now) : new Date();
    const r = row || {};
    const started = r.trial_started_at ? new Date(r.trial_started_at) : t;
    const ends = r.trial_ends_at ? new Date(r.trial_ends_at) : new Date(started.getTime() + TRIAL_DAYS * DAY_MS);
    const extended = !!r.trial_extended_at;
    const active = t < ends;
    const daysLeft = active ? Math.max(1, Math.ceil((ends - t) / DAY_MS)) : 0;
    return {
        active,
        started_at: started.toISOString(),
        ends_at: ends.toISOString(),
        days_left: daysLeft,
        extended,
        extended_at: r.trial_extended_at ? new Date(r.trial_extended_at).toISOString() : null,
        can_extend: false,
        trial_days: TRIAL_DAYS,
    };
}

// Monthly allowance in force: null = unlimited.
function effectiveLimit(row, plan, trial) {
    if (trial.active) return null;
    if (plan.limit === null) return null;
    const custom = Number((row || {}).monthly_limit);
    return Number.isFinite(custom) && custom > plan.limit ? custom : plan.limit;
}

// What the store can do right now, plus which popups to show. `usage` comes
// from usage.getUsage(db, storeId, effectiveLimit).
function entitlements(row, usage, now) {
    const t = now ? new Date(now) : new Date();
    const plan = planForStore(row);
    const trial = trialState(row, t);
    const limit = effectiveLimit(row, plan, trial);
    const prompts = (row && row.plan_prompts && typeof row.plan_prompts === 'object') ? row.plan_prompts : {};
    const u = usage || { used: 0, campaigns: 0, automations: 0 };
    const used = Number(u.used || 0);
    const exhausted = limit !== null && used >= limit;
    const periodKey = u.period_start ? new Date(u.period_start).toISOString().slice(0, 10) : null;
    const selected = !!(row && byKey(row.plan_key));
    return {
        plan: { key: plan.key, name: plan.name, price: plan.price, currency: plan.currency, limit: plan.limit, unlimited: plan.limit === null, segments: plan.segments, branding: !!plan.branding, lead_popup: !!plan.lead_popup, contacts_full: !!plan.contacts_full, api: !!plan.api, custom_limit: limit !== null && limit !== plan.limit, selected },
        can_remove_branding: trial.active || !plan.branding,
        plan_selected: selected,
        trial,
        segments_unlocked: trial.active || !!plan.segments,
        // Growth and above (and the trial): lead popup on the storefront, phone/email in Contacts, CSV export.
        lead_popup_unlocked: trial.active || !!plan.lead_popup,
        contacts_unlocked: trial.active || !!plan.contacts_full,
        api_unlocked: trial.active || !!plan.api,
        // The cheapest plan that unlocks each locked feature (for the lock cards).
        unlock: { segments: 'growth', branding: 'starter', lead_popup: 'growth', contacts: 'growth', api: 'pro' },
        usage: {
            limit,
            unlimited: limit === null,
            used,
            campaigns: Number(u.campaigns || 0),
            automations: Number(u.automations || 0),
            remaining: limit === null ? null : Math.max(0, limit - used),
            percent: limit === null ? 0 : (limit > 0 ? Math.min(100, Math.round((used / limit) * 1000) / 10) : 100),
            exhausted,
            period_start: u.period_start || null,
            resets_on: u.resets_on || null,
        },
        prompts: {
            // Once after the trial, until the merchant picks a plan.
            trial_ended: !trial.active && !selected && !prompts.trial_ended_seen_at,
            limit_reached: exhausted && !trial.active && prompts.limit_seen_period !== periodKey,
            tour_done: !!prompts.tour_done_at,
        },
        review_url: reviewUrl(),
        contact_email: contactEmail(),
        // Shopify Billing state as last synced by the app (null when on Free / never billed).
        billing: row && row.billing_subscription_id ? {
            subscription_id: row.billing_subscription_id, status: row.billing_status || 'ACTIVE', interval: row.billing_interval || 'monthly',
            period_end: row.billing_period_end ? new Date(row.billing_period_end).toISOString() : null, test: !!row.billing_test,
        } : null,
    };
}

// The app's plan page in the Shopify admin; ?pick=<plan>&interval=<monthly|yearly>
// sends the merchant straight to Shopify's approval screen.
function billingUrl(storeId, planKey, interval) {
    const clientId = process.env.SHOPIFY_API_KEY || process.env.SHOPIFY_CLIENT_ID || 'd5c35985fb2e26a210f931c4b6a92c87';
    const q = planKey ? `?pick=${encodeURIComponent(planKey)}&interval=${interval === 'yearly' ? 'yearly' : 'monthly'}` : '';
    return `https://admin.shopify.com/store/${storeId}/apps/${clientId}/app/plan${q}`;
}

function mailto(plan, storeId) {
    const allowance = plan.limit === null ? 'unlimited impressions' : plan.limit.toLocaleString('en-US') + ' impressions a month';
    void ANNUAL_MONTHS;
    const subject = `SmartPush ${plan.name} plan for ${storeId}`;
    const body = `Hi Retner,\n\nI would like to move ${storeId} to the ${plan.name} plan (${allowance}${plan.price ? ', $' + plan.price + '/month' : plan.from ? ', from $' + plan.from + '/month' : ''}).\n\nThanks`;
    return `mailto:${contactEmail()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

module.exports = { PLANS, ANNUAL_MONTHS, billingUrl, TRIAL_DAYS, UNLIMITED_SENTINEL, byKey, planForStore, planForLimit, trialState, effectiveLimit, entitlements, contactEmail, reviewUrl, mailto };
