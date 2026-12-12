# Netcore feature specs: what we align with, improve, or skip

**Internal only.** The source specs came from a read-only walkthrough of a client's Netcore account. They contain that client's numbers and screens. Do not quote those numbers, copy screens, or share the specs outside the team.

Date: 12 Dec 2026. Scope: the SmartPush Shopify app in this repo (`piyush-push-not`). Read with `cooee-feature-decisions.md` and `behaviour-triggers-plan.md`; the phase plan in section 4 merges all three.

## 0. Verdict in one page

- **The 18 specs describe the whole Retner platform. This repo is one layer of it.** SmartPush owns the **storefront**: visitor identity, storefront and checkout events, popups, web push, consent capture, and handing shoppers to Retner's messaging channels through signed webhooks. Retner core owns WhatsApp/SMS/email sending, journeys, the messaging blocklist, messaging segments and ad-platform audiences.
- **Build here (6):** anonymous visitors, events (slim version), commerce attributes, control group, revenue attribution upgrades, and the visitors-and-identification dashboard.
- **Already strong, small upgrades (3):** webhooks, headless, segments for push.
- **Feed Retner core, don't build here (4):** blocklist for messaging channels, ad-account connections, Meta custom audiences, Google Customer Match.
- **Skip (5):** app push, mobile SDK, in-app messages, geofence, custom dashboard builder (defer).
- **Three ideas in the specs conflict with decisions we already made:** cross-brand identification ("Retner Pass"), an OTP popup, and "Ask AI" / "AI builder" features. See section 3.
- **Where we beat Netcore:** identification at first touch instead of checkout, merge in seconds instead of hours, consent proof on every profile, self-serve holdout, revenue after cancellations and RTO, and zero-setup Shopify events.

## 1. Summary table

| # | Spec | What we have today | Verdict | Phase |
| --- | --- | --- | --- | --- |
| 1 | Anonymous users | Profiles keyed by push subscription, merge, resolve | **Build here** | 1 |
| 2 | Events | Carts, product views, orders, checkouts, profile events tables | **Build here (slim)** | 1 |
| 3 | Contact attributes | Name, phone, email, per-channel consent, `attributes` JSON | **Improve** | 1 |
| 4 | Blocklist contacts | Per-channel consent, withdraw page, inbound consent webhook, consent proof log | **Feed core + enforce here** | 1.5 |
| 5 | Segments | 11 fixed push segments | **Improve (push + popups only)** | 2 |
| 6 | Control group | None | **Build here** | 3 |
| 7 | Revenue and attribution | Automation and campaign revenue, click tracking | **Improve** | 1 and 3 |
| 8 | Webhooks | HMAC signing, outbox, retries, log, replay, rotate, test, inbound consent | **Small upgrades** | 1.5 |
| 9 | Shopify headless | Hydrogen support shipped 7 Dec (in the app submodule) | **Add Web Pixel + cart link** | 1 |
| 10 | Custom dashboards | Funnel and revenue on the analytics page | **Pre-built reports only** | 3 / later |
| 11 | Users dashboard + team roles | Store login, analytics page | **Build visitors dashboard; roles later** | 3 / later |
| 12 | Ad account connections | None | **Core** | — |
| 13 | Meta custom audiences | None | **Core** (we supply consented profiles) | — |
| 14 | Google Customer Match | None | **Core** (same) | — |
| 15 | App push | None | **Skip** | — |
| 16 | Apps (mobile SDK) | None | **Skip** | — |
| 17 | In-app messages | Web popups are the web equivalent | **Skip native** | — |
| 18 | Geofence | None | **Skip** | — |

## 2. Feature by feature

### 2.1 Anonymous users — build here (phase 1)

**Netcore:** a GUID per visitor from its SDK; the anonymous profile merges into the known one when a phone or email shows up in an event, up to about two hours later.

**We have:** `push_profiles` with `merge()`, `resolve()` and `identify(endpoint, customerId)` in `backend/profiles.js`; browse, cart and order data keyed by the push **subscription endpoint**. A visitor who never allows push has no history at all. This is the biggest gap.

**Build:**
- `_rtnr_vid` visitor id, set as a first-party cookie **from the server through the app proxy** (survives Safari's 7-day cap on script-set cookies), with a localStorage backup. Only after consent where the Shopify Customer Privacy API says it's required.
- Anonymous visitor record: first and last seen, source/UTM, device, city from IP, bot flag.
- Merge triggers: lead popup submit, WhatsApp double opt-in confirmed (`lead.verified`), checkout contact entered (Web Pixel), customer login, order, push-click with a signed token.
- Merge rules: phone > customer id > email; known values win, anonymous fills blanks; **the most restrictive consent wins**; never merge two different phones (shared device guard); merge log with undo for the merchant.
- Emit a `visitor.identified` webhook with the method, so Retner core can start a journey that already knows the browse history.
- Purge anonymous visitors inactive for 180 days.

**Better than Netcore:** merge in the same request (seconds, not hours), identification at the first popup instead of at checkout, and consent proof attached to every merge.

**Drop from the spec:** cross-brand "Retner Pass" and the OTP popup (section 3).

### 2.2 Events — build a slim version (phase 1)

**Netcore:** 50+ event definitions with typed parameters, a quota per event, an analytics page, and an event log that was empty when checked.

**We have:** `push_carts`, `push_product_views`, `push_orders`, `abandoned_checkouts`, `push_profile_events`, and an events list in `analytics.js`. `/api/track-event` only counts welcome clicks.

**Build:**
- One `events` store with a fixed standard schema: page_viewed, product_viewed, collection_viewed, searched, added_to_cart, removed_from_cart, checkout_started, contact_entered, order_placed, order_cancelled, refund, plus popup and push events (impression, interaction, submit, click). Keyed by visitor id and profile id. Time-series with expiry, so it fits the MongoDB plan.
- Sources: storefront script, Web Pixel for checkout, Shopify order webhooks. No setup for the merchant.
- **Live activity on the contact page:** every event for one shopper as it arrives. Netcore's empty log is its weakest spot, and for us this is cheap.

**Skip:** Kafka, ClickHouse, typed custom-event registry, per-event quotas. Our volume does not need them. A server-side custom events API can come later.

### 2.3 Contact attributes — improve (phase 1)

**Netcore:** up to 100 attributes; Shopify fields synced with long names; no computed commerce fields.

**We have:** name, phone, email, four consent flags, `consent_source`, `unsubscribed`, and an `attributes` JSON column. `fromOrder` only fills name, phone and email. No addresses.

**Build:** commerce attributes computed from our order data, updated on every order event:
order count, total spent, AOV, first and last order date, days since last order, COD vs prepaid count, discount code use, city / state / pincode, accepts email and SMS marketing (from Shopify), Shopify tags, and the full address (already on the backlog).

Send these in webhook payloads so Retner core gets clean fields without its own sync. **Do not build** a custom-attribute manager here; Retner core owns custom fields.

### 2.4 Blocklist contacts — feed core, enforce here (phase 1.5)

**Netcore:** a per-channel suppression list with uploads and automatic opt-outs, but no visible reason or source.

**We have:** per-channel consent, the withdraw page, `/webhooks/inbound/consent` (Retner core tells us about opt-outs), and `consent_events` with a hashed subject that survives deletion. Intent webhooks already go out only for channels the shopper agreed to.

**Do:**
- WhatsApp STOP, SMS DND and email bounces stay in Retner core. Make sure every one of them reaches us through the inbound consent webhook, so popups stop offering WhatsApp rewards to someone who opted out.
- Log a "suppressed" row with the reason whenever we skip a webhook or a push because of consent, so the merchant can answer "why didn't this shopper get a message?".
- Merchant-side "block this contact" on the contact page (test numbers, staff, abusers), stored hashed like `consent_events`.

### 2.5 Segments — improve for push and popups only (phase 2)

**Netcore:** a general rule builder with include/exclude blocks, many condition families, refreshed nightly.

**We have:** 11 fixed push segments in `automations.js` (`SEGMENTS`): active 7d/30d, new, inactive, cart, buyers, and browser.

**Build:** one rule engine used by both push audiences and the popup audience block from the Cooee plan (section 2.3 there):
- Shopify conditions: bought product or collection, order count, total spent, last order date, COD/prepaid, discount use, city.
- Behaviour: viewed product or collection N times in the last N days, cart value, visit count, UTM source.
- Reachability: subscribed to push, has WhatsApp/SMS/email consent.
- Preview count before saving, and ten starter templates (one-time buyers, lapsed 90 days, cart abandoners 24 h, never purchased, high AOV…).

**Leave to core:** messaging segments for WhatsApp, SMS and email, and ad syncs. A plain-language "Describe your audience" box can come later, without the word "AI" in the UI.

### 2.6 Control group — build here (phase 3)

**Netcore:** a system holdout that support must enable, plus custom lists; uplift is shown per journey. The account checked did not have it.

**Build** (already in the Cooee plan's phase 3, these points add to it):
- Self-serve toggle and percentage (0–20%, default 5%) in settings; stable assignment by hashing the visitor or profile id with a store salt, so no table is needed.
- Applies to marketing push, popups and the webhook handoff. Never to order updates or consent messages.
- **Handoff:** a shopper in holdout must not get the WhatsApp message either. Either we do not emit the intent webhook, or we send it with `holdout: true` and Retner core skips the send but logs it. This needs a decision (section 5).
- Report: conversion and revenue per visitor for target vs control, uplift %, incremental orders and revenue, a confidence label, and "not enough data yet" below a minimum sample.

### 2.7 Revenue and attribution — improve (phase 1 for data, phase 3 for the dashboard)

**Netcore:** last-click revenue by channel; no ROI against cost, no adjustment for cancellations or RTO.

**We have:** `push_orders.attributed_automation`, campaign revenue, click tracking (`/track-click`, `/n/c`), and revenue cards in `analytics.js`.

**Build:**
- Put the visitor id and the last Retner click id in **Shopify cart attributes** (we already have `/apps/push/link-cart`), so the order webhook carries them. Deterministic matching first, then phone or email.
- Attributed vs pure orders, as defined in the Cooee plan.
- **Realised revenue:** subtract cancelled, refunded and RTO orders (`orders/cancelled`, refunds, and later Shiprocket status).
- **ROI card:** Retner-driven revenue ÷ plan price.
- `order.attributed` webhook, so Retner core can add push and popup revenue to its own dashboard.

### 2.8 Webhooks — small upgrades (phase 1.5)

We are already ahead of Netcore here (signing, retries, delivery log, replay, secret rotation, test send, inbound consent). Remaining:
- Block private and internal IP ranges after DNS resolution (SSRF), HTTPS only.
- Health status (healthy / failing), auto-pause after 24 h of failures, and an email alert to the merchant.
- `Idempotency-Key` header equal to the event id.
- New events: `visitor.identified`, `profile.updated` (with commerce attributes), `order.attributed`, `order.cancelled`.

### 2.9 Shopify headless — add the Web Pixel (phase 1)

Hydrogen support shipped on 7 Dec in the app submodule (`shopify-public-app/retner-smart-push`), which this repo can't open (no `.gitmodules` mapping). Still needed, for **all** stores, not just headless:
- **Web Pixel extension** for checkout events (checkout started, contact entered, payment, completed). It runs on Shopify checkout even for headless stores and makes checkout identification reliable.
- Helper that writes `_rtnr_vid` to the cart through the Storefront API for headless stores.
- A setup check: "visitor id present on recent orders".

### 2.10 Custom dashboards — pre-built only (phase 3, builder later)

Netcore's builder needs analyst work, and the account checked had one widget on one board. Ship fixed reports instead: store funnel (we have one), repeat-purchase cohort by first product, and later an RFM grid with named groups. "Create a segment from this cell" is a strong follow-up once segments exist. No custom board builder and no "Ask AI".

### 2.11 Users dashboard and team roles — visitors dashboard now, roles later

Netcore's version is app-only and was locked on the account checked. Ours should be the **visitors and identification** dashboard, the one that sells the product:
- Unique visitors, new vs returning, by source and device.
- **Identification rate and how shoppers were identified** (popup, opt-in, checkout, login, order).
- New vs repeat buyers.

Team roles (owner, marketer, agency without PII export) and an audit log are useful for agencies but can wait; the store currently has a single login.

### 2.12–2.14 Ad accounts, Meta and Google audiences — Retner core

These belong to Retner core, next to its segments. What we contribute: identified, consented profiles with hashed phone and email.

**Consent gap:** our consent text covers WhatsApp, SMS, email and push. Using the same data for ad retargeting is a different purpose under DPDP, so it needs its own line in the consent notice before any sync.

### 2.15–2.18 App push, mobile SDK, in-app, geofence — skip

Most Shopify D2C apps come from app builders that already send push. If needed, Retner core can integrate with those builders. Our web popups and web push already cover the web side of in-app messages. Geofence only matters for brands with physical stores.

## 3. Conflicts with earlier decisions

| Spec idea | Decision | What we do instead |
| --- | --- | --- |
| "Retner Pass": recognise a shopper known on another Retner brand | Same-brand identity only (6 Dec, DPDP purpose limitation) | Identify within the brand only |
| OTP popup for identification | No OTP | WhatsApp double opt-in (`lead.verified`) |
| "Ask AI", "AI segment builder", AI-created segments | No "AI" wording in the product | Plain labels such as "Describe your audience" |
| Billing on monthly tracked users | Plans are locked server-side (Free / Starter / Growth / Pro) | Count only identified contacts against limits; anonymous visitors free up to a cap |

## 4. Build order (merged with the Cooee and behaviour-trigger plans)

| Phase | Cooee plan scope | Added from the Netcore specs |
| --- | --- | --- |
| **1. Foundation** | Visitor and session ids, event collector, checkout Web Pixel, bot filter, attribution, profile auto-merge, activity log | Server-set `_rtnr_vid`; anonymous visitor records and merge rules with the shared-device guard and undo; commerce attributes and addresses; visitor and click id in cart attributes; live activity on the contact page; `visitor.identified` webhook |
| **1.5 Hardening** (about 1 week) | — | Webhook SSRF block, health, auto-pause, alerts, idempotency key, new events; "suppressed" log; merchant block list |
| **2. Unified campaigns** | Campaign model, audience block, trigger engine, frequency, campaign list | One rule engine for push segments and popup audiences, with Shopify conditions, preview count and templates |
| **3. Measurement** | Holdout, A/B, lift report, intent score, home dashboard | Self-serve holdout incl. the webhook handoff; realised revenue after cancellations and RTO; ROI card; visitors and identification dashboard; repeat-purchase cohort |
| **4. Merchandising** | Product sources, page widgets, cart widget | — |
| **Later** | Bundles, report emails | Team roles, PII masking and audit log; RFM grid; segment from chart; "Describe your audience" |
| **Not in this repo** | — | App push, mobile SDK, in-app, geofence, ad-account connections and audience syncs |

## 5. Decisions needed

New:
1. **Confirm the split:** SmartPush owns the storefront layer; Retner core owns the messaging blocklist, messaging segments and ad audiences.
2. **Holdout and handoff:** should a shopper in holdout get no intent webhook at all, or a webhook with `holdout: true` that Retner core honours?
3. **Anonymous retention:** purge inactive anonymous visitors after 180 days?
4. **Ad purpose in consent:** add a line to the consent notice now, so Retner core can sync audiences later?

Still open from `cooee-feature-decisions.md`: the Must list and phase order, the 7-day attribution window, the first-party visitor cookie, access to the Remix app repo, and events on Postgres through the data-layer interface vs waiting for MongoDB.
