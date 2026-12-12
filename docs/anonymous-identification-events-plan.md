# Anonymous visitor identification and events: build plan

Date: 12 Dec 2026. Status: steps 0–6 built in the backend (not committed); steps 7–8 wait for the Remix app. See section 6.
Scope: the SmartPush Shopify app (this repo plus the Remix app in `shopify-public-app/retner-smart-push`). Same-brand identity only; no OTP; no cross-brand matching.

## 0. Goal

Know what a shopper did **before** they gave a phone or email, and attach all of it to their profile the moment they do.

| Measure | Target |
| --- | --- |
| Cart-reaching sessions that end up identified | ≥ 35% |
| Time from identification to merged profile (and the `visitor.identified` webhook) | < 5 s |
| Orders that carry our visitor id | ≥ 90% |
| Wrong merges (two different people joined) | 0 by design: different phones never merge |

## 1. What exists today

| Area | Today | Gap |
| --- | --- | --- |
| Visitor key | The **push subscription endpoint**. Carts, product views and orders are keyed by it. | A visitor who never allows push has no history. That is most visitors. |
| Profiles | `push_profiles` with `resolve()` / `merge()` in `backend/profiles.js`; matches on customer id, phone, email, endpoint | No anonymous profile; no visitor id |
| Events | `push_carts`, `push_product_views`, `push_orders`, `abandoned_checkouts`, `push_profile_events`. Carts and views are written by the Remix app, not this repo. | No single event stream; no page views, collection views, searches or checkout steps |
| Identification points | Popup lead (`/my-store/lead`), login (`/my-store/identify`), order webhook, WhatsApp opt-in confirmation | Checkout contact step not used; no record of *how* someone was identified |
| Cart → order link | `cart_token` → `push_carts.endpoint` | Only works for push subscribers |

### Bugs found while reading the code (fix first, independent of the rest)

1. **Shared device merges two people.** `resolve()` collects every profile that matches the customer id, phone, email **or endpoint** and merges them. If the profile already linked to a browser has phone A and a lead on the same browser enters phone B, the two profiles merge; the survivor keeps phone A and phone B is lost. The WhatsApp consent given for B is then recorded on A's profile. That is a consent-integrity problem, not only a data one.
2. **Order totals can double count.** `fromOrder()` adds to `orders_count` and `total_spent` on every `orders/create` delivery. Shopify delivers webhooks at least once and there is no dedupe on `X-Shopify-Webhook-Id` or order id.
3. **`last_order_at` is set to `NOW()`** instead of the order's `created_at`, so backfills and late webhooks give wrong dates.
4. `shop/redact` replies 200 without deleting anything. Shopify expects the shop's data to be erased 48 hours after uninstall.

## 2. Design

### 2.1 Visitor id

- `_rtnr_vid`: a random UUID v4 created by our storefront script on the first page view. Stored in a first-party cookie (13 months, `SameSite=Lax`, on the shop's domain) and copied to localStorage. If one is lost, the other restores it.
- The spec idea of re-setting the cookie from the server does **not** work for us: Shopify's app proxy drops `Set-Cookie` headers. Instead:
  - Safari's 7-day limit on script cookies is offset by Shopify's own long-lived visitor id. The Web Pixel receives it as `event.clientId` on every event, and we store it next to our `vid`. When Safari wipes our cookie, the next checkout or pixel event links the new `vid` back to the same visitor through `clientId`.
  - Push subscription, customer login and the cart attribute also re-link a visitor.
- **Consent gate:** before creating the id or sending events, check Shopify's Customer Privacy API (`analyticsProcessingAllowed()`). Where it says no (EU/UK visitors with a banner), track nothing. Indian stores without a banner are allowed by default. Our popup consent (WhatsApp/SMS/email) is separate and stays as it is.
- Bot filter: skip known crawler user agents, headless browsers and prefetch requests; rate-limit per `vid` and per IP.

### 2.2 Data model

New tables. Each needs a Postgres migration **and** a handler in `backend/mongo/q/`, because `DB_BACKEND=mongo` fails loudly on unknown SQL.

```
visitors
  store_id, vid (uuid), profile_id (null until identified), shopify_client_id,
  first_seen_at, last_seen_at, sessions, first_source jsonb (utm, referrer, landing page),
  device, os, browser, country, region, city (from IP; the IP itself is not stored),
  is_bot, identified_at, identified_by (method)
  unique (store_id, vid); index (store_id, profile_id); index (store_id, shopify_client_id)

events
  id (uuid from the client, used for dedupe), store_id, vid, sid, profile_id,
  type, props jsonb, page_url, ts (client time, clamped to ±5 min), received_at, source (script | pixel | webhook)
  index (store_id, vid, ts desc); index (store_id, profile_id, ts desc); index (store_id, type, ts)
  expiry: 90 days (Postgres: daily purge job; Mongo: TTL index on received_at)

identity_log
  id, store_id, vid, from_profile, to_profile, method, trigger_ref, at, actor (system | merchant), undone_at, snapshot jsonb
```

Changes to existing tables: add `vid` to `subscriptions`, `push_carts` and `push_orders`.

### 2.3 Collector

- `POST /apps/push/e` on this backend, reached through the Shopify app proxy. That makes it same-origin for the storefront (no CORS, harder to block), and every request is signed by Shopify. We verify the signature with the existing `withdraw.verifyProxy()`.
- Body: up to 50 events per call, sent with `navigator.sendBeacon` on page hide and every 5 seconds otherwise.
- Server side: drop bots and events with an unknown `type`, dedupe on event `id`, upsert the `visitors` row, insert events, and fill `profile_id` if the visitor is already identified.
- Payload limits: 32 KB per request, 50 properties per event.

### 2.4 Standard events (no setup for the merchant)

| Event | Source | Key properties |
| --- | --- | --- |
| `page_viewed` | script | url, title, referrer, utm |
| `product_viewed` | script | product_id, variant_id, title, price, compare_at_price, vendor, type, collection |
| `collection_viewed` | script | collection_id, handle |
| `searched` | script | query, result count |
| `added_to_cart` / `removed_from_cart` | script (cart API hooks) | product_id, variant_id, quantity, price, cart value |
| `checkout_started` | Web Pixel | checkout token, value, items |
| `contact_entered` | Web Pixel | **identifies the visitor**: phone and/or email |
| `address_entered`, `payment_selected` | Web Pixel | city, pincode, payment method |
| `order_placed` | Web Pixel + `orders/create` webhook | order id, value, items, discount codes |
| `order_cancelled`, `refund_created` | webhooks | order id, value |
| `popup_shown`, `popup_closed`, `popup_submitted` | script | campaign, preset, game |
| `push_subscribed`, `push_clicked` | script / click redirect | campaign or automation id |
| `customer_logged_in` | script | Shopify customer id: **identifies the visitor** |

The Web Pixel reads `_rtnr_vid` through the pixel API's `browser.cookie` (to be confirmed on a dev store). It sends `clientId` and the vid with every checkout event.

### 2.5 Identification and merge rules

**Identification methods**, recorded in `visitors.identified_by` and `identity_log`:
`popup_lead`, `whatsapp_optin`, `checkout_contact`, `customer_login`, `order`, `push_link` (signed token on a push click).

**On an identifying event:**
1. Find the profile by phone, then customer id, then email (normalised as today).
2. If the visitor is anonymous: link `vid` → that profile (create the profile if none exists). Set `events.profile_id` for all of the visitor's past events. Write `identity_log`.
3. If the visitor already belongs to a **different** profile:
   - **Different non-null phones → never merge.** Re-point the `vid` to the profile just identified (a shared or handed-over device), keep each profile's own history, and write an `identity_log` row with `method = 'device_switch'`. Consent is never copied between them.
   - Same phone, or one side has no phone → merge as `merge()` does today. Known values win; anonymous values fill blanks.
4. Emit the `visitor.identified` webhook with the method, the time since first visit, the source/UTM, the last 10 viewed products, and the open cart. The WhatsApp message can then say what the shopper actually looked at.
5. Consent on merge: a channel counts as granted only if a `consent_events` row exists for **that** phone or email. Today's `OR` of the two profiles' flags is replaced by this rule.

**Undo:** the merchant can undo a merge from the contact page within 30 days, using `identity_log.snapshot`.

### 2.6 Cart and order linkage

- The script writes `_rtnr_vid` (and the last Retner click id, for attribution later) into cart attributes with `/cart/update.js`, once per cart. Headless stores do it with the Storefront API `cartAttributesUpdate`.
- In the order webhook, read `note_attributes._rtnr_vid` → link the order to the visitor. Fall back to `cart_token`, then to phone or email.
- Dedupe the order webhook on order id before touching profile totals (bug 2).

### 2.7 Retention and privacy

- Events: 90 days. Orders remain in `push_orders` as they do today.
- Anonymous visitors with no activity for 180 days are deleted with their events.
- `customers/redact`: also delete that profile's visitors, events and identity log. `shop/redact`: delete everything for the store.
- No raw IP is stored; the city lookup happens in memory.

### 2.8 Dashboard

- **Contacts:** add Known | Anonymous tabs with counts and the identified %.
- **Contact page:** an "Activity" timeline of the shopper's events, newest first, refreshed every 3 seconds while open. It doubles as the live event debugger for support. It also gets an "Identity" panel listing visitor ids, the identification method, and merges with an Undo button.
- **Analytics:** an identification card showing:
  - identified visitors % over time
  - split by method
  - median time from first visit to identification
  - identified % by UTM source

## 3. Where the work lives

| Part | Repo |
| --- | --- |
| Tables, Mongo handlers, collector, identify and merge logic, order webhook changes, purge jobs, webhook event, dashboard pages, tests | **This repo** (can start now) |
| Storefront script: vid, consent check, event capture, cart attribute, batching | **Remix app** (`retner-smart-push`, theme app extension) |
| Web Pixel extension | **Remix app** |

The Remix app is a submodule with no `.gitmodules` entry, so its code is not in this checkout. We need its repo URL and access before the storefront and pixel parts.

## 4. Build order

| Step | What | Depends on |
| --- | --- | --- |
| 0 | Fix bugs 1–4, with tests | — |
| 1 | `visitors`, `events`, `identity_log` tables plus Mongo handlers; `mongo-coverage` stays green | — |
| 2 | Collector `/apps/push/e` with proxy signature check, dedupe, bot filter, rate limit | 1 |
| 3 | Identification and merge rules (section 2.5) in `profiles.js`; `visitor.identified` webhook; `vid` accepted on lead, identify and subscribe | 1 |
| 4 | Order webhook reads `_rtnr_vid`; webhook dedupe | 1 |
| 5 | Purge jobs in the existing cron; redact changes | 1 |
| 6 | Dashboard: Known/Anonymous tabs, Activity timeline, Identity panel with undo, identification card | 2–3 |
| 7 | Storefront script and Web Pixel in the Remix app | Remix repo access, 2 |
| 8 | Test on a dev store: Safari cookie loss, shared device, guest checkout, headless | 7 |

Steps 0–6 can be built and tested in this repo with FakeDb and a simulated storefront client, before the Remix work starts.

## 5. Decisions needed

1. **Shared device rule:** with different phones, never merge and move the visitor to the newest profile (recommended)?
2. **Event retention:** 90 days for events and 180 days for inactive anonymous visitors?
3. **Consent gate:** follow Shopify's Customer Privacy API, so tracking is on by default in India and needs the banner in the EU?
4. **Remix app repo:** URL and access for steps 7–8.
5. **Start with step 0** (the four bug fixes) now, as a separate small change?

Decided 12 Dec 2026: 1 yes, 2 yes, 3 yes, 5 yes. 4 still open.

## 6. Build status (12 Dec 2026)

### Built and tested

| Step | Where | Notes |
| --- | --- | --- |
| 0 | `profiles.js`, `intent.js`, `server.js` | Merge no longer joins two different phones or customer ids. Order date comes from the order. Order webhook deduped through `webhook_intent_log` and released on failure so Shopify retries. Customer redact also clears orders, events, visitors, identity log and abandoned checkouts; shop redact deletes every store table. |
| 0 (extra) | `profiles.js` merge | Every merge failed on Postgres ("GREATEST types timestamp with time zone and text"). This was in production before this work. Fixed with casts; a merge with no orders now leaves `last_order_at` empty instead of 1970. |
| 1 | `visitors.js`, `mongo/q/visitors.js`, `mongo/schema-extra.js` | `push_visitors`, `push_events`, `push_identity_log`. Mongo TTL on events. `mongo:coverage` 360/360. |
| 2 | `POST /apps/push/e` | Proxy signature check (401 on failure), bot filter, dedupe by event id, timestamp clamp, 8 KB props cap, phone/email never stored in event props. |
| 3 | `profiles.resolve`, `visitors.identify` | Rules from section 2.5. `device_switch` event when a device moves to another person. `visitor.identified` webhook. `vid` accepted on `/my-store/lead` and `/my-store/identify`. Storefront script events cannot identify; only `pixel` and `server` sources can. |
| 4 | Order webhook | Reads `_rtnr_vid` from `note_attributes`; the order lands on the visitor's profile. |
| 5 | Cron | Events older than 90 days and anonymous visitors unseen for 180 days are purged once an hour. |
| 6 | Dashboard | Identification card, Anonymous visitors tab, visitor detail, Activity timeline on the contact page (refreshes every 5 s). |

Tests (first pass): 22 scenarios on real Postgres and real MongoDB, 44/44.

### Added after the first pass

| What | Where | Notes |
| --- | --- | --- |
| Undo merge | `profiles.unmerge`, `POST /my-store/contacts/:id/unmerge`, contact page | Every merge writes `push_merge_log` (both profiles before, the survivor after, ids of moved rows). Undo restores both people; what changed on the survivor after the merge (new orders, consent changes, withdrawals) stays. Undone pairs are never merged automatically again. Refused (409) when the other person's phone or email now belongs to a third contact, or the survivor was merged again later. |
| Merge moves visitor history | `profiles.merge` | Before this, events of the merged-away profile disappeared from the timeline. |
| Rate limit on `/apps/push/e` | `rateLimit.js`, `server.js` | 60 requests per visitor and 6000 per store per minute (`COLLECTOR_MAX_PER_VISITOR`, `COLLECTOR_MAX_PER_STORE`); 429 with `Retry-After`. Counted in memory per server instance, so it caps bursts, not a global quota. Shopify's proxy hides the shopper IP, so there is no per-IP limit. |
| Push link | `visitors.pushLink`, `/my-store/identify` | `{vid, endpoint}` without a customer id links the visitor's history to the push subscriber on that browser. Counts as anonymous (no webhook, not in the identified %) until a phone, email, login or order arrives. `/subscribe` in this repo is a legacy route with no store id, so the link goes through `/my-store/identify`. |
| Redact | `profiles.redact` | Also deletes profiles merged into the person and their merge log rows (the log holds old phone/email). |
| Dashboard | contact page | "Merged contacts" with Undo; readable timeline labels; Anonymous tab uses its own column names. Checked in Chrome against a local test database. |

Tests: 28 scenarios each on Postgres and MongoDB (56/56). Full suite 113/123; the 10 failures are the same "real store data" tests as before.

### Steps 7–8: storefront script and Web Pixel (Remix app, branch `feat/visitor-tracking`)

| What | Where | Notes |
| --- | --- | --- |
| Storefront events | `extensions/push-notification-popup/assets/retner-events.js`, loaded by the popup app embed | Every visitor, not only push subscribers. `page_viewed` (with `page_type`: home, product, collection, searchresults, cart, …), `product_viewed`, `collection_viewed`, `searched`, `cart_viewed`, `added_to_cart` / `removed_from_cart` (by comparing the cart with the last copy, so AJAX carts and form posts both count), `checkout_started` (clicks on Shopify, GoKwik, Shopflo, FlexyPe, Fastrr and Breeze checkout buttons). Batched, sent with `sendBeacon` when leaving the page. `RetnerEvents.track()` for custom events. |
| Consent | same | Nothing is stored or sent until `Shopify.customerPrivacy` allows analytics; events queued before the answer are dropped on deny. Accepting later in the banner starts tracking. |
| Visitor id on the cart | same | `_rtnr_vid` written as a cart attribute once per cart, so Shopify's checkout and order webhooks carry it. |
| `/apps/push/e` | `app/routes/e.jsx`, `app/visitor-events.server.js` | The app proxy reaches the Remix app, which passes the request (body and Shopify's signed query string) through to the backend collector. |
| Checkout steps | `extensions/retner-pixel`, `/pixel` → backend `/my-store/track` | `checkout_started`, `contact_entered`, `address_entered`, `payment_selected`, `order_placed`, for the visitor id in the browser. **No phone, email or name**: the pixel posts to a public URL, so anyone could fake them. Only known shops are relayed. |
| Identification at checkout | backend `/webhooks/shopify/checkouts` → `visitors.fromCheckout` | Shopify's signed checkout webhook carries `_rtnr_vid` and the shopper's phone/email: this is what identifies the visitor at checkout. |
| Login | `/apps/push/identify` | Uses Shopify's signed `logged_in_customer_id` from the app proxy, not the id in the request body (headless storefronts still send it in the body). Works without a push subscription. |
| Leads, push | `popup.liquid`, `retner-push.js` | `vid` sent with leads; after a push subscription, `/identify` with endpoint + vid links the history to the subscriber. |

Checked in Chrome on a local stand-in storefront against the local backend: all 14 events of a browse → cart → checkout path stored; the cart attribute set; Shopify's checkout webhook turned the visitor into a contact with that history; with analytics denied, nothing was sent.

Not done yet: testing on a real dev store (theme app embed + pixel deployed with `shopify app deploy`); the Remix app's ESLint config crashes on its own (jest plugin), unrelated to this change.

### Contract for the Remix app (steps 7–8)

**Storefront script → `POST /apps/push/e`** (through the app proxy, `Content-Type: text/plain` so `sendBeacon` works):

```json
{
  "vid": "<uuid from _rtnr_vid in localStorage + first-party cookie>",
  "sid": "<session id, new after 30 min idle>",
  "cid": "<Shopify clientId, if available>",
  "ua": "<navigator.userAgent>",
  "context": { "landing": "/products/...", "referrer": "...", "utm_source": "...", "utm_medium": "...", "utm_campaign": "...", "utm_content": "...", "utm_term": "..." },
  "events": [ { "id": "<uuid per event>", "type": "product_viewed", "ts": 1765500000000, "url": "...", "props": { "product_id": "..." } } ]
}
```

Response 204 on success, 400 on a bad body, 401 on a bad signature. Event types are the list in `visitors.EVENT_TYPES`. Send only after `Shopify.customerPrivacy` allows analytics.

**Web Pixel → `POST /my-store/track`** with the app token, same body plus `"source": "pixel"`. The pixel maps Shopify's `checkout_contact_info_submitted` to our `contact_entered` (props `phone`, `email`, `country`, `first_name`, `last_name`, `checkout_token`) and sends `customer_logged_in` with `customer_id`; these two identify the visitor.

**Other calls:** send `vid` on `/my-store/lead` and `/my-store/identify` (with `endpoint` after a push subscription, even when there is no customer id). Expect 429 from `/apps/push/e` and drop that batch. Write `_rtnr_vid` as a cart attribute so it reaches the order's `note_attributes`.

## 7. Checkout connectors (third-party checkouts)

Many stores send shoppers to GoKwik, Shopflo, FlexyPe, Fastrr (Shiprocket) or Breeze instead of Shopify's checkout. Shopify's own abandoned-checkout webhook does not see those checkouts. None of these providers offers a partner integration, but most can post an abandoned-cart webhook to a URL the merchant gives them.

**Setup for the merchant.** On Integrations → "Your checkout", the merchant picks their checkout and clicks "Get webhook URL". We do not try to detect the checkout. The system gives back:

- a URL, `/hooks/checkout/<provider>/<secret>`, one per store and provider. The secret is `ck_` plus 48 hex characters and works as the credential.
- the same secret as a "key", for providers that ask for an API key or header.
- where to paste it for that provider:

| Provider | Where to paste |
| --- | --- |
| GoKwik | Through the GoKwik account manager or support (no self-serve setting). |
| Shopflo | Settings → Integrations → Abandoned Cart Webhook. Shopflo marks a cart abandoned after 15 minutes. |
| FlexyPe | Webhook settings. FlexyPe sends the key in `X-Flexype-Authorization`. |
| Fastrr / Shiprocket Checkout | Checkout Settings → Webhooks. |
| SuperMoney by Breeze | No public docs; through their support. |
| Other | Any provider that can post JSON. |

Shopify's default checkout needs no connector: it already arrives through the existing Shopify webhooks.

**Reading the payload.** No provider publishes a stable schema, so `checkouts.normalize` looks for known key names up to four levels deep: phone, email, checkout id, total, link, items, cart token, name, currency, coupon and WhatsApp opt-in. If a field comes out wrong, the merchant can set its dotted path under Field mapping (for example `customer.phone`). If no checkout id is found, the payload hash is used. The "Recent events" log (30 days, payload up to 32 KB) shows what came in and how each event was read. The payload is hidden when contacts are locked.

**What happens on receipt:**

1. Duplicate posts are ignored.
2. A payload with no phone or email is logged as `no_contact`, and the card shows a hint.
3. Otherwise the phone or email is matched to a contact, creating one if needed. We trust these values because the post comes from the provider's server. If the payload carries a WhatsApp opt-in, it is recorded.
4. The checkout is stored in `external_checkouts` (kept 90 days) and appears on the contact timeline as "Abandoned checkout".

When an order for the same phone, email or cart token arrives through Shopify, the checkout is marked `recovered`. The `checkout.abandoned` event then goes to automations and webhooks once per checkout, and not if the contact ordered after abandoning.

**Who gets it: the merchant decides, per connector** ("Who gets abandoned checkout messages?" on the card, `audience` on `checkout_connectors`):

| Choice | What goes out |
| --- | --- |
| Only contacts who agreed to messages (default) | Contacts with consent, including an opt-in ticked at checkout. |
| Everyone who left a phone or email | Every abandoned checkout with a contact. The webhook carries phone/email with `consent` flags all false, so the merchant's flow can tell. The card reminds them of WhatsApp and DLT rules. |
| Nobody, only track | Nothing. For checkouts that run their own recovery messages, so shoppers are not messaged twice. Checkouts are still recorded and shown on the contact. |

**Endpoint behaviour:**

- 404 for an unknown secret.
- 600 posts per minute per connector (`CHECKOUT_HOOK_MAX_PER_MIN`).
- The merchant can pause the connector, get a new URL (the old one stops working at once), or disconnect.

**Open items:**

- Real payload samples from each provider, to confirm the field names; until then, reading relies on the key-name search plus manual mapping.
- Linking the provider checkout to the storefront visitor needs the cart token sent from the storefront (Remix app, steps 7–8).
- Push notification recovery to the visitor's browser is not wired yet; only the `checkout.abandoned` event is.

Tests: 7 checkout scenarios on each database. The identity, merge, visitor and checkout suites pass 70/70 in total. Full suite 127/137 (same 10 "real store data" failures). Mongo coverage 394/394.

## 8. Review fixes (12 Dec 2026)

A business and architecture review found six blockers before a pilot. All six are fixed and tested on Postgres and MongoDB.

| # | Problem | Fix |
|---|---|---|
| 1 | The app had no `orders/create` or `checkouts/*` webhooks and no `read_orders` scope. | `order-detection.server.js` registers the order and checkout webhooks through GraphQL once the merchant allows order access (optional scope `read_orders`). Compliance webhooks are in `shopify.app.toml`. |
| 2 | Shopify checkouts were matched to the store by custom domain, and the phone was not saved. | The store comes from `x-shopify-shop-domain`. `checkouts.fromShopify` saves the phone and the resolved contact, so phone-only checkouts recover too. |
| 3 | Cart and browse recovery reached push subscribers only. | `intent.js` also rebuilds carts and browses from `push_events` of every identified visitor. |
| 4 | Third-party checkouts were not linked to the visitor. | The visitor is found by `_rtnr_vid` or by cart token, and identified with `checkout_contact`. |
| 5 | Shared device: a second person's phone joined the first person's contact, and consent moved with merges. | The device profile is used only when it has no other phone, email or customer id. Consent moves only with the phone or email it was given for. Mongo now has unique indexes for phone, email and customer id, and `resolve` retries once on a duplicate. |
| 6 | A checkout reported as abandoned after the shopper had paid still got a message. | No message goes out if the contact ordered at any time after the checkout began. |

### Storefront data layer (no provider integration needed)

GoKwik, Shopflo, FlexyPe, Shiprocket and Breeze run their checkout over the store's page. `retner-events.js` listens to their `postMessage` traffic and `Shopify.analytics.publish` events. It sends `checkout_started`, `contact_entered`, `address_entered`, `payment_selected`, `order_placed` and `checkout_closed`, each with `provider`. The formats were checked against the providers' live scripts.

| Provider | Source |
|---|---|
| GoKwik | `gokwik_events` messages (needs **Shopify Analytics** turned on in GoKwik); `gokwik_purchase_event` |
| Shopflo | frame `analytics` and `CLOSE_IFRAME` messages; `BeginCheckoutSF` and `PurchaseSF` |
| FlexyPe | `flexy-checkout-*` string messages (`custom-event`, `close`, `success`) |
| Shiprocket | `actions`: `ucNotifyHandler` (phone), `ucEventHandler`, `notifyParentAboutExit` |
| Breeze | `breeze-event-stream`, `checkout-complete`, `close` |

Rules, because anyone can fake browser data:
- A phone from the browser never identifies a visitor and never creates or merges a contact. The visitor keeps only a store-scoped hash (`push_visitors.contact_hint`). When a provider webhook later brings the same phone, that hash finds the anonymous visitor (FlexyPe sends no cart token). Redacting a contact also clears the hash.
- Each checkout gets a row in `external_checkouts` with id `sf:<cart token>`. The row belongs to the visitor's contact, or to the existing contact that owns the phone, or to no one.
- A browser checkout counts as abandoned after 30 quiet minutes without an order. It is recovered only when the provider has no connected webhook, and only for contacts who already agreed to messages.

The Retner pixel copies Shopify's `clientId` into localStorage (`_rtnr_cid`), because the `_shopify_y` cookie is gone. A visitor who comes back on the same browser is identified as `returning_browser`.

### Connector checks and recovered revenue

Each connector card shows these checks:
- Events are being received.
- A destination gets `checkout.abandoned`.
- Checkout steps are seen on the store.
- A silent alert: no event a day after connecting, or 3 or more checkouts left on the store that the provider did not report.

A 30-day table shows per checkout: abandoned, messaged, bought after our message, and recovered revenue. The Shopify order webhook stores `order_id` and `order_total` on the checkout it closes.

### Smaller fixes

- `lead.jsx` uses Shopify's signed `logged_in_customer_id`.
- An empty User-Agent counts as a bot only for the storefront script.
- Payload reading prefers the shopper's own objects and ignores the store's. `type` and `status` are no longer read as the event name.
- The order webhook answers 500 (so Shopify retries) only on connection-level database errors.
- Theme events become `custom_<name>`.
- Popup and push steps are sent as events, without the typed value.

### Still open

- **Shopify Partner dashboard (Rahul or Piyush):** apply for Protected Customer Data access, then run `shopify app deploy`.
- **Real store test:** one dev store with Shopify checkout, one with GoKwik or Shopflo.
- **Next build:** signed message links for identification.

## 9. Test-round fixes (12 Dec 2026, second pass)

Seven testers (security, consent, data, load, UI, architecture, Shopify review) returned NO-GO. These fixes answer their findings.

**Trust and consent**
- A phone typed in the browser never picks the contact for a checkout. Only the visitor's trusted link (sign-in, order, lead on its own browser) does that. The recovery link is always the store's own `/cart`, never a URL sent by the browser.
- Popup leads: when the typed phone or email belongs to another contact, the browser is not joined to that contact. The response has no `contact_id`, and a code already given to that contact is not shown.
- Legacy `/subscribe` and `/apps/push/link-cart` require Shopify's proxy signature. The customer id comes only from the signed `logged_in_customer_id`.
- Consent applies only to the phone or email it was given with.
- The 'everyone' audience:
  - needs `acknowledged: true` from the merchant (stored as `audience_ack_at`);
  - never uses a channel the shopper withdrew from.
- Deliveries re-check consent before sending; a withdrawn contact's recovery event is cancelled.
- A withdrawal received before a contact exists is kept as a suppression (a keyed hash). It is applied when that contact is created.
- An opt-in ticked at checkout is written to the consent proof.
- Shopify compliance webhooks:
  - return 401 on a bad signature, compare in constant time, and fail closed;
  - `customers/data_request` is stored, and the merchant can list, export and mark it done (`/my-store/privacy/requests`).
- Redact also removes:
  - webhook copies and their deliveries;
  - intent claims;
  - push carts and product views;
  - the subscription's customer id;
  - checkout logs and hints for the contact's own phone and email.
- Browser hints use an HMAC. Event props drop nested contact fields and keys starting with `$` or containing dots. The Mongo layer refuses query operators inside values.
- Webhook URLs:
  - private, reserved and IPv6-mapped addresses are refused;
  - the host is resolved again at send time.
- SSO tokens need an expiry, a role of `app` or `admin`, and a lifetime of at most 2 h.
- Lead submissions have a shared, database-backed rate limit (per IP, per typed identifier, per store).

**Correctness**
- A Shopify checkout with `completed_at` is never recovered. A checkout with only a token is accepted.
- Orders:
  - each order is counted once, with separate claims for profile totals, `order.placed` and campaign revenue;
  - order dates in the future count as now;
  - campaign revenue is only added to the store's own campaign;
  - the `mark-push-order` call was removed.
- Merges:
  - order counts and totals are added up instead of taking the larger value;
  - writes happen in a crash-safe order (mark merged, fill the winner, move children, clear the loser);
  - `retention.repairMerges` finishes a merge that stopped halfway.
- Only one concurrent request can set `identified_at`, so `visitor.identified` is sent once. A returning browser is recorded in the identity log.
- Checkout payloads:
  - FlexyPe `session_id`, the `coupons` list, and the total computed from its lines are read;
  - GoKwik `abc_url` and Shopflo `marketing_consent` are read;
  - `shiprocket` is an alias of `fastrr`;
  - store objects are skipped for every field;
  - test pings return `test`, and non-checkout events return `ignored` (neither counts as an error);
  - a body that is not a JSON object returns `bad_payload`;
  - a provider "completed" event sets `order_total`.
- The report keeps a provider's webhook history after it is disconnected.
- Phone numbers:
  - a "0" after +91 is removed and "+" is accepted only at the start;
  - India numbers must be 10 digits starting 6–9, and repeated-digit placeholders are refused.
- Custom consent lines keep the channels the merchant ticked.
- Bad JSON returns a JSON 400, and the body limit is 1 MB.
- Logs carry `e.message` only.
- The privacy page was updated with browsing, checkout data, the 'everyone' audience, retention and data requests. **It still needs the founders' approval.**

**Scale**
- Intent runs process stores 8 at a time with a 240 s deadline, starting at a different store each run.
- Lists are read newest first; the Mongo checkout list is paged, so rows already sent never crowd out new ones.
- Storefront events are read newest first.
- Webhooks are delivered 8 at a time.
- Mongo:
  - exact SQL handlers are looked up in a Map;
  - the pool size is 20;
  - the database handle is cached;
  - new indexes cover the intent log, the anonymous-visitor purge and profile events.
- Retention (hourly): webhook copies 30 d, intent claims 7 d, identity log 365 d, profile events 730 d, Shopify checkouts 90 d, rate counters 1 d.

**Tests**
- `test/fix-scenarios.js` adds 13 scenarios and runs them on Postgres and MongoDB.
- Webhook tests cover the delivery consent re-check and private IPs.
- Backend `npm test`: 185/193 pass. The 8 failures are `mongo-analytics`/dashboard tests that need copied production data in the test database; they fail on a clean HEAD too.
- Remix: 27/27 pass and the build succeeds.

### 9.1 AWS / MongoDB follow-up (2026-12-12)

Production runs on AWS (EC2, Docker, nginx) with MongoDB Atlas; Neon is no longer used.

- Mongo read-path tests (analytics, dashboard, segments, contacts) now seed their own store (`backend/test/fixtures/mongo-seed.js`) instead of needing a restored production export.
- A browser "order placed" event only stops reminders (status `completed`). A checkout counts as `recovered` only when the signed Shopify order webhook (`markOrdered`) confirms it.
- The Shopify app reads the backend address from `RETNER_BACKEND_URL` everywhere (welcome trigger, service-worker click tracking, admin link), and logs a warning in production when it is unset. The backend's `/sw.js` follows `APP_URL`.
- The lead popup no longer uses nginx's `x-real-ip` (Shopify's proxy address) for the per-IP limit.
- The Remix Docker build defaults to MongoDB; `.env.docker.example` was added.
- Old Neon one-off scripts were removed and Neon passwords were masked in old docs. They remain in git history.
