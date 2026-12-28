# Retner Push ↔ Retner journeys: integration contract

Retner Push (the sibling product, `push.retner.ai`) sends shopper events to Retner. Retner starts
journeys from them and can ask push to send a push notification. This file is the contract between
the two systems. The same file lives in `testmark2/docs` and `piyush-push-not/docs`: change both.

Words used here:
- **Retner**: this repo (`testmark2`), `app.retner.ai`.
- **Push**: `piyush-push-not` (backend + dashboard) and `Retner-Smart-Push` (Shopify app).
- **Connection**: one link between one Retner account and one push store.

## 1. Rules

1. Push is Shopify only. The Retner account must have a connected Shopify store.
2. The store in Retner and the store in push must be the same `*.myshopify.com`. It is compared at
   connect and on every event. Retner does not save a copy of the shop URL: it reads it from its
   Shopify store record.
3. One push store ↔ one Retner account.
4. The merchant types nothing. Connect starts in Retner, Allow is clicked in the push app inside
   Shopify admin.
5. Custom Store and WooCommerce accounts do not see the feature.

## 2. Settings

| Setting | Where | Meaning |
|---|---|---|
| `RETNER_PUSH_LINK_SECRET` | both | Same long random value on both servers. Signs server-to-server calls made before a connection has its own key, and the connect token. |
| `RETNER_PUSH_API_URL` | Retner | Push backend, default `https://push.retner.ai`. |
| `PUBLIC_API_BASE_URL` | Retner | Public address of the Retner API (already used by the Custom Store integration), used to build the webhook address, default `https://app.retner.ai`. |
| `RETNER_APP_URL` | push | Retner dashboard, default `https://app.retner.ai`. |
| `RETNER_SHOPIFY_APP_URL` | push | Shopify App Store page of the Retner app, for the "Get Retner" button. Empty = button hidden. |
| `ENCRYPTION_KEY` | Retner | Must be set: the connection key is saved encrypted. |

## 3. Signature

Every server-to-server call is JSON and carries

```
X-Retner-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>
```

The receiver rejects a signature older than 5 minutes and compares in constant time. This is the
scheme push webhooks already use (`backend/webhooks.js` `sign` / `verify`).

- **Platform calls** use `RETNER_PUSH_LINK_SECRET`.
- **Connection calls** use the connection's own key (the push webhook destination secret,
  `whsec_…`). Calls from Retner to push also carry `X-Retner-Shop: <shop>.myshopify.com` and
  `X-Retner-Destination: <destination id>`, like the existing `/webhooks/inbound/consent`.

## 4. Connect flow

```
Retner dashboard          Retner API                 Push backend              Push app (Shopify admin)
click Connect ───────────► POST /api/retner-push/connect
                           (owner only, Shopify store connected)
                           saves request in Redis (10 min)
                           POST /integrations/retner/connect/start ─►
                                                      not installed → install_url
                                                      installed → open_url (with a 10 min token)
◄── redirectUrl ──────────
browser opens open_url ──────────────────────────────────────────────────────► Integrations page
                                                                                "Connect to Retner account …?"
                                                      ◄── POST /my-store/retner/confirm ── Allow
                                                      creates webhook destination (preset retner)
                           ◄─ POST /api/retner-push/connect/complete
                           saves the connection (status "pending")
                                                      sends webhook.test now
                           ◄─ POST /api/retner-push/webhook/:accountId
                           signature OK → status "connected"
◄──────────────────────────────────────────────────── return_url (back to Retner Integrations)
```

### 4.1 Push: `POST /integrations/retner/connect/start` (platform call)

```json
{ "request_id": "…", "shop": "glowbar.myshopify.com",
  "account": { "id": "<retner user id>", "label": "h•••@glowbar.com" },
  "webhook_url": "https://app.retner.ai/api/retner-push/webhook/<Retner account id>",
  "return_url": "https://app.retner.ai/integration/appstore?push=connected" }
```

Answers:
- `200 { "success": true, "installed": false, "install_url": "https://apps.shopify.com/retner-smartpush-live" }`
- `200 { "success": true, "installed": true, "open_url": "https://admin.shopify.com/store/<handle>/apps/<client id>/app/integrations?retner_connect=<token>" }`
- `409 { "success": false, "error": "linked_elsewhere" }` when the store is linked to another Retner account.
- `400` bad input (`webhook_url` must be a public https address), `401` bad signature, `503 not_configured` when push has no `RETNER_PUSH_LINK_SECRET`.

"Installed" means the Shopify app has a session for the shop (its `Session` table, same database; the app
deletes it on uninstall). Push keeps nothing about a request for a store that is not installed: after
installing, the merchant clicks Connect in Retner again.

`<token>` is a JWT (HS256, `RETNER_PUSH_LINK_SECRET`, 10 minutes) with the request body as claims.

### 4.2 Push: store-session routes (push app and dashboard)

- `POST /my-store/retner/preview` `{ token }` → `{ success, account_label, shop, connected }`. Refused when the token is bad, expired, or for another shop.
- `POST /my-store/retner/confirm` `{ token }` → creates (or replaces) the store's Retner destination, calls Retner `connect/complete`, removes the destination again if Retner refuses, sends `webhook.test` at once → `{ success, return_url }`.
- `GET /my-store/retner` → `{ success, connected, account_label, status, last_success_at, last_failure_at, get_retner_url, retner_url }`.
- `DELETE /my-store/retner` → sends `integration.disconnected` to Retner (best effort), deletes the destination.

The Retner destination: `preset = "retner"`, `name = "Retner"`, `send_pii = true`, events from §6, plus the Retner account id and label.

### 4.3 Retner: `POST /api/retner-push/connect/complete` (platform call)

```json
{ "request_id": "…", "shop": "glowbar.myshopify.com", "destination_id": 12, "secret": "whsec_…" }
```

- `200 { "success": true, "connection_id": "…" }`
- `410` request unknown or expired, `409` the shop is not this account's Shopify store.
- Push calls this at the origin of `webhook_url`. It shows Retner's `410` / `409` to the merchant as they are and anything else as "could not be reached" (`502`).
- A request is used up by its first call, also a refused one: the merchant then starts again from Retner.

## 5. Calls from Retner to push (connection calls)

| Route | Body | Answer |
|---|---|---|
| `POST /integrations/retner/status` | `{}` | `{ success, connected: true, status, events, last_success_at, last_failure_at }`. `401` = no such connection. |
| `POST /integrations/retner/disconnect` | `{}` | `{ success: true }`, the destination is deleted. |
| `POST /integrations/retner/send-push` | `{ phone, title, body, url, image?, ref? }` | `{ success: true, reachable, sent, reason? }` |
| `POST /integrations/retner/persona` | `{ phone }` | `{ success: true, found, persona? }` |
| `POST /integrations/retner/campaigns` | `{}` | `{ success: true, campaigns: [{ id, name }] }` newest 50 |
| `POST /webhooks/inbound/consent` (exists) | `{ phone, channels, status, source }` | opt-out / opt-in sync |

`send-push`: finds the contact by phone, sends to that contact's browsers, respects push's daily cap.
It answers `400` without a `title` or without a full http(s) `url`, so Retner never sends either: a step
without a title is not sent ("Not reachable"), an empty link becomes the store's address
(`https://<shop>.myshopify.com/`) and a link typed without `https://` gets it. The send is logged in push as
automation `retner_journey`, so it counts in push usage and in the daily cap. `ref` is at most 1000 characters of JSON.
`reachable` is false with `reason` `no_contact`, `no_subscription`, `daily_cap` or `send_failed`.
`ref` (`{ flow_id, session_id, node_id, node_key }`, all strings) comes back unchanged in the click event.
`phone` is digits with the country code and no plus sign (`919876543210`); push matches it on digits.

`persona`: `persona = { primary, concern, style, stage, left, ordered, keys: ["price_sensitive", …], focus }`.
`keys` holds every persona read at medium or high confidence. `found` is false when the phone is not a push
contact or the contact has no persona read yet.

`status` answers `{ success, connected: true, status, events, last_success_at, last_failure_at }`; `status` is
`active` or `disabled` (push stopped after 25 failed deliveries in a row). `401` means the link no longer exists.

## 6. Events from push to Retner

Delivered to `POST /api/retner-push/webhook/:accountId` with the headers push already sends
(`X-Retner-Event`, `X-Retner-Event-Id`, `X-Retner-Delivery`, `X-Retner-Signature`). Events are sent
right after they happen; the 5-minute job only retries.

```json
{ "id": "evt_…", "type": "cart.abandoned", "occurred_at": "2026-12-28T10:00:00.000Z",
  "store": { "id": "glowbar", "domain": "glowbar.myshopify.com" },
  "data": { "customer": { "profile_id": 7, "phone": "+9198…", "email": "…", "first_name": "Asha",
                          "consent": { "whatsapp": true, "sms": false, "email": true }, "verified": false } } }
```

`customer.phone` is present only when the shopper agreed to WhatsApp or SMS. Retner starts a
journey only when a phone is present.

| Event | Journey trigger | `data` besides `customer` |
|---|---|---|
| `lead.captured` | `push_lead_captured` | `source { popup, game, page }`, `reward { code, label, type, value, expires_at }` or null |
| `persona.detected` (new) | `push_persona_detected` | `persona { key, label, group, confidence, stage, stage_label, left, ordered, summary }`, `personas [{ key, label, group, confidence }]`, `focus { product_id, title, url, price }` or null |
| `browse.abandoned` | `push_browse_abandoned` | `browse { last_viewed_at, products [{ title, quantity, price, image, url }] }` |
| `cart.abandoned` | `push_cart_abandoned` | `cart { token, item_count, total, currency, items [...], url, updated_at }` |
| `push.clicked` (new) | `push_clicked` | `push { source, campaign_id?, campaign_name?, automation?, title?, url, ref? }` |
| `consent.changed` | none (opt-out sync) | `status`, `channels`, `source`, `contact { phone?, email? }` |
| `webhook.test` | none (marks the connection verified) | |
| `integration.disconnected` | none (ends the connection) | `reason`: `merchant` or `uninstalled` |

- `persona.detected`: sent when a visit has ended (30 quiet minutes), the visitor is a contact who can
  be reached, and at least one persona has medium or high confidence. `personas` lists only those.
  At most once per contact and leading persona in 7 days.
- `push.clicked`: the first click of a contact on a push. `source` is `campaign`, `automation` or
  `journey`. Journey clicks carry the `ref` given to `send-push`; they continue that journey's
  Clicked branch and never start a "Push clicked" journey. Sent only for contacts who can be messaged.
  Campaign links name the browser (`b`, signed by `bs`) so the click can be tied to a contact; links sent
  before this change only count. `title` is set only for campaigns. Push sends one event per browser and push;
  Retner runs the Clicked branch once per journey run and step.
- `integration.disconnected`: sent directly, once, without retry (the destination is deleted right after).
  Push also sends it when its Shopify app is uninstalled.
- `consent.changed`: `contact` carries the phone/email that withdrew, so Retner can opt the contact
  out. It is removed for destinations with `send_pii` off.

Retner answers `200` for accepted, duplicate and ignored events; `401` bad signature; `404` unknown
or ended connection; `409` shop mismatch. Push counts non-2xx as failures and switches the
destination off after 25 in a row, as it does today.

## 7. Retner side

- Model `RetnerPushConnection`: `userId` (unique: one link per account), `shopId` (the Shopify store
  record; the shop URL is read from it and never copied), `destinationId`, `secretEnc`, `status`
  (`pending`, `connected`), `connectedBy`, `verifiedAt`, `lastEventAt`. Paused is not saved: it is
  the store record's `tokenStatus === "reauth_required"`. Disconnected = the record is deleted.
- The webhook path carries the Retner account id; the link is found through the unique `userId` index.
- Dashboard routes (login): `GET /api/retner-push/status` (`?check=1` also asks push), `POST /connect`,
  `DELETE /connection`, `GET /options` (events, personas, variables for the builder), `GET /campaigns`.
- Intake: `services/retnerPush/retnerPushEvents.service.js` (signature, shop, Redis `SET NX` on the
  event id for 48 h) → queue `retner-push-events` → `workers/retnerPushWorker.js` → contact by phone
  → trigger nodes with `config.event` = the journey trigger → `flowEngine.startFlow`.
- Journey data: Shopify-like (`customer`, `order.line_items`, `product`, `checkout_url`,
  `total_price`) plus `push.*` (`coupon_code`, `coupon_label`, `persona`, `persona_label`, `stage`,
  `product_title`, `product_url`, `campaign_name`, `click_url`).
- Builder: Trigger type **Retner Push** (`triggerType: "RetnerPush"`) with the five events; action
  node `pushSend` (handles `on_send`, `push_clicked`, `on_failure`); Split type `push_persona`.
- Removing the Shopify store in Retner ends the push link first (`DisconnectStore` → `endPushLinkForUser`).
- A WhatsApp STOP is passed to push (`/webhooks/inbound/consent`, `source: "retner"`); push's `consent.changed`
  (withdrawn, WhatsApp or SMS) opts the Retner contact out.

## 8. Not covered

- The Shopify install fix in Retner (account picked by the store's email) is a separate change.
- Push `order.placed` and `checkout.abandoned` are not sent to Retner: it already gets them from Shopify.
