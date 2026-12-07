# Lead popup v3: integration notes

Backend changes on branch `feature/lead-popup-v3`. For the Shopify (Remix) app team and for the messaging platform that receives webhooks.

## 1. Popup settings (v3)

`GET /my-store/popup` now returns `brand`, `push`, `lead`, `icon`, `consent_templates` and `storefront`. Rows saved as v2 or v1 are migrated on read; the first save writes `{ v: 3, brand, push, lead, icon }`.

Serve `storefront` to the theme, not the full settings. It leaves out merchant-only fields (reward budget, code prefix) and the wheel odds.

| Object | Fields that matter for rendering |
| --- | --- |
| `brand` | `logo_url`, `accent`, `font` (`inter` or `store`), `bg_style` (`glass`, `image`, `solid`), `bg_image_url` |
| `lead` | `layout` (`glass` is new), `game` (`form`, `spin`, `scratch`), `title`, `message`, `card_title`, `card_message`, `button_text`, `consent_text`, `trigger` (adds `exit_intent`, `icon_only`), `prizes[].label` (wheel slices, in order) |
| `icon` | `enabled`, `placement` (`replace`, `beside`, `floating`), `color`, `tooltip`, `tooltip_days` |

Rules for the storefront:

- The consent checkbox starts **unticked**. There is no setting to pre-tick it.
- Show `consent_text` exactly as given; the server decides which channels it grants.
- Never decide the wheel result in the browser. Spin until `/my-store/lead` answers, then land on `reward.prize_index`.
- Footer: "T&C | Privacy" on the left, shield + "Secured by" + Retner logo on the right.

New lead presets: `glass_login`, `glass_spin`, `glass_scratch` (all `layout: 'glass'`).

## 2. Submitting a lead

`POST /my-store/lead` (app token, as today). New optional fields: `client_ip`, `user_agent`, `event_ts` (ISO; ignored if more than 5 minutes off server time).

```json
{ "phone": "9876543210", "consent": true, "endpoint": "...", "customer_id": "...", "page": "/products/x",
  "client_ip": "203.0.113.5", "user_agent": "Mozilla/5.0 ...", "event_ts": "2026-12-07T10:15:00Z" }
```

`consent_text` from the browser is ignored now; wording and channels come from the saved popup. Response:

```json
{ "success": true, "contact_id": 77, "consented": ["whatsapp", "sms"],
  "reward": { "code": "GB-K7M2Q9XA", "label": "10% OFF", "type": "percent", "value": 10, "prize_index": 0, "expires_at": "...", "reused": false } }
```

`reward` is `null` when the popup gives no reward. `reused: true` means this contact already has a valid reward from this popup (no re-spinning).

## 3. Unique coupon codes

With `reward_mode: 'unique'` the backend creates a single-use code and marks it `shopify_pending`. The Shopify app holds the Admin API token, so it must create the discount:

1. `GET /my-store/rewards/pending?limit=50` → `[{ id, code, type, value, min_order, expires_at }]`
2. Create each code in Shopify (basic discount: percentage, fixed amount or free shipping; one use per customer; ends at `expires_at`; minimum `min_order`).
3. `POST /my-store/rewards/synced` with `{ "results": [{ "id": 12, "ok": true }, { "id": 13, "ok": false, "error": "..." }] }`

Run this right after a lead submit (so the code works at checkout within seconds) and on a short schedule as a safety net. Over the merchant's monthly budget, the backend hands out the static `reward_code` instead.

## 4. Outgoing webhooks

Merchants add destinations under `/my-store/webhooks` (up to 10). Events: `lead.captured`, `reward.claimed`, `lead.verified`, `consent.changed`, `browse.abandoned`, `cart.abandoned`, `checkout.abandoned`, `order.placed`, `push.subscribed`. All nine are emitted:

| Event | When | Extra `data` |
| --- | --- | --- |
| `lead.captured`, `reward.claimed` | Lead popup submit | `source`, `reward` |
| `lead.verified`, `consent.changed` | Inbound consent (section 5) or the withdraw page (section 6) | `status`, `channels`, `source` |
| `cart.abandoned` | Cart untouched for 30 min (cron, every 5 min), once per cart | `cart` (token, items, total, currency, url) |
| `checkout.abandoned` | Shopify checkout untouched for 30 min with no order since, once per checkout | `checkout` (id, url) |
| `browse.abandoned` | Products viewed, then 30 min quiet; once per contact per day | `browse.products` (up to 3) |
| `order.placed` | Shopify order webhook | `order` (id, name, total, currency, item_count, discount_codes) |
| `push.subscribed` | `/api/trigger-welcome` (the Shopify app calls it after each new subscription), once per browser | `subscriber` (id, browser); `customer` only if already known |

The three abandon events are sent only for contacts who agreed to at least one of WhatsApp, SMS or email, and never for activity older than 48 hours.

Each request:

```
POST <destination url>
Content-Type: application/json
X-Retner-Event: lead.captured
X-Retner-Event-Id: evt_...        (same across retries; de-duplicate on it)
X-Retner-Delivery: 123
X-Retner-Signature: t=1765102500,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>
```

```json
{ "id": "evt_...", "type": "lead.captured", "occurred_at": "...", "store": { "id": "glowbar", "domain": "glowbar.myshopify.com" },
  "data": { "customer": { "profile_id": 77, "phone": "+919876543210", "consent": { "whatsapp": true, "sms": true, "email": false }, "verified": false },
            "source": { "popup": "glass_login", "game": "form", "page": "/products/x" },
            "reward": { "code": "GB-K7M2Q9XA", "label": "10% OFF", "type": "percent", "value": 10, "expires_at": "..." } } }
```

- `phone` and `email` appear only for channels the shopper agreed to, and only if the destination has `send_pii` on.
- Verify the signature and reject anything older than 5 minutes.
- Answer 2xx quickly. Failures retry after 1 min, 5 min, 30 min, 2 h, 6 h and 24 h, then stop; 25 failures in a row disable the destination.

Suggested journey for `lead.captured`: send the coupon on WhatsApp with two buttons, "Haan, bhejo" and "Nahi, sirf code chahiye". Start marketing journeys only after "Haan" (see section 5).

## 5. Inbound consent (double opt-in and STOP)

`POST /webhooks/inbound/consent`, signed with the destination's secret, same scheme:

```
X-Retner-Shop: glowbar
X-Retner-Destination: 3
X-Retner-Signature: t=...,v1=...
```

```json
{ "phone": "+919876543210", "channels": ["whatsapp"], "status": "granted", "source": "whatsapp_double_opt_in", "text": "Haan, bhejo" }
```

- `status: "granted"` records consent, marks the number verified and emits `lead.verified`.
- `status: "withdrawn"` (STOP, "Nahi", unsubscribe) records the withdrawal and emits `consent.changed`.

## 6. Withdraw page

`https://<store>/apps/push/withdraw` (Shopify app proxy, rendered inside the theme as `application/liquid`). The shopper enters a phone or email and picks WhatsApp, SMS and/or email; the backend records the withdrawal and emits `consent.changed`. The answer is the same whether or not the number is known. It can only withdraw, never grant.

For the Shopify app team: the app proxy (`/apps/push`) must forward to this backend, and requests are verified with the proxy `signature` and `SHOPIFY_API_SECRET`. Check `shopify.app.toml` `[app_proxy]` points here.

## 7. Consent records

Every grant and withdrawal is a row in `consent_events` (channel, status, source, exact text shown, notice version, preset, game, page, hashed IP and user agent, time). `GET /my-store/contacts/:id` now returns `consents`. On a Shopify customer-redact request the profile is deleted, and its consent rows keep only a keyed hash of the phone or email as proof.

## 8. Tests

`cd backend && npm test` runs 38 unit tests (popup settings and migration, consent channels, rewards, webhooks, intent events, withdraw page). They use a fake database; nothing touches a real one.
