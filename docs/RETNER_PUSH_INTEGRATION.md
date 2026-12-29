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
4. The merchant connects by hand: Retner shows a webhook address and a secret key, and both are pasted
   in push. Retner makes the key, encrypted at rest, and shows it only to the account owner and only
   until push has used it.
5. Custom Store and WooCommerce accounts do not see the feature.

## 2. Settings

| Setting | Where | Meaning |
|---|---|---|
| `RETNER_PUSH_API_URL` | Retner | Push backend, default `https://push.retner.ai`. |
| `PUBLIC_API_BASE_URL` | Retner | Public address of the Retner API (already used by the Custom Store integration), used to build the webhook address, default `https://app.retner.ai`. |
| `RETNER_APP_URL` | push | Optional: Retner dashboard, for the link in the Retner box. Default `https://app.retner.ai`. |
| `RETNER_SHOPIFY_APP_URL` | push | Optional: Shopify App Store page of the Retner app, for the "Get Retner" button. Empty = button hidden. |
| `ENCRYPTION_KEY` | Retner | The connection key is saved encrypted with it. In production Connect answers `503` while it is missing. Payment keys saved before it was set stay readable; `scripts/reencryptSavedKeys.js` saves them again with it. |
| `RETNER_PUSH_WEBHOOK_RATE_LIMIT` | Retner | Optional: events per minute for one account, default 1200. |

## 3. Signature

Every server-to-server call is JSON and carries

```
X-Retner-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>
```

The receiver rejects a signature older than 5 minutes and compares in constant time. This is the
scheme push webhooks already use (`backend/webhooks.js` `sign` / `verify`).

There is one secret: the connection's own key (`whsec_` and 48 hex characters). It signs both directions.
Calls from Retner to push also carry `X-Retner-Shop: <shop>.myshopify.com`; push finds the connection by
the shop, because a store has only one.

## 4. Connect flow

```
Merchant                          Retner                               Push
Integrations → Retner Smart Push
click Setup (opens its own page) ► POST /api/retner-push/connect
                                  (owner only, Shopify store connected)
                                  makes a key, saves the connection
                                  (status "pending")
◄── webhook address + secret key ─
paste both in push → Integrations → Retner, click Enable ────────────► POST /my-store/retner
                                                                       saves the destination
                                  POST /webhook/:accountId ◄────────── signed webhook.test, at once
                                  key right? same store?
                                  → status "connected", 200 ─────────► keeps it, shows "Connected"
                                  → 401 / 404 / 409 ─────────────────► deletes it, tells the merchant why
page and card show "Connected"
```

The card on the Integrations page has only the status and "Setup". The page
(`/integration/appstore/retner-push/setup`) asks for the address and the key by itself when the owner opens it.

### 4.1 Retner: `POST /api/retner-push/connect` (login, owner only)

Answers with the same fields as `GET /status`. While the connection is pending, the owner also gets

```json
{ "setup": { "webhookUrl": "https://app.retner.ai/api/retner-push/webhook/<Retner account id>",
             "secretKey": "whsec_…" } }
```

- A second call changes nothing: it shows the same key again, or "Connected".
- Disconnect deletes the connection. The next setup makes a new key.
- If push cannot be reached during Disconnect, Retner still deletes its side. Push then keeps its old row and answers
  `409` to the next Enable: the merchant clicks Disconnect in push once, then Enable.
- Refused with `403` for team members, `400` without a working Shopify store, `503` in production
  without `ENCRYPTION_KEY`.

### 4.2 Push: store-session routes (dashboard and Shopify app, Integrations page)

- `POST /my-store/retner` `{ webhook_url, secret }` → checks both, saves the store's Retner destination,
  sends `webhook.test` directly and answers like the `GET`. When Retner refuses, nothing is kept:

  | Retner answered | Merchant sees |
  |---|---|
  | `401` | the secret key is not right |
  | `404` | Retner does not know this address |
  | `409` | the Retner account is connected to another Shopify store |
  | anything else, or nothing | Retner could not be reached, try again |

  `webhook_url` must be public https and end in `/api/retner-push/webhook/<account id>`. A store that is
  already connected gets `409`: disconnect first.
- `GET /my-store/retner` → `{ success, connected, status, last_success_at, last_failure_at, get_retner_url, retner_url }`.
- `DELETE /my-store/retner` → sends `integration.disconnected` to Retner (best effort), deletes the destination.

The Retner destination is a row of `webhook_destinations`: `preset = "retner"`, `name = "Retner"`,
`send_pii = true`, events from §6, `retner_account_id` (from the address). `retner_account_id` is what makes it
the Retner connection. The normal webhook routes (`/my-store/webhooks/:id`) answer `404` for it, so its
address and key cannot be changed, and they refuse a Retner address for a normal destination.

### 4.3 Is it connected?

| Side | Where | Connected when |
|---|---|---|
| Retner | `retnerpushconnections`, one record per account | `status` is `connected` |
| Push | `webhook_destinations`, one row per store | `retner_account_id` is set and `status` is `active` |

## 5. Calls from Retner to push (connection calls)

| Route | Body | Answer |
|---|---|---|
| `POST /integrations/retner/status` | `{}` | `{ success, status }`. `401` = no such connection. |
| `POST /integrations/retner/disconnect` | `{}` | `{ success: true }`, the destination is deleted. |
| `POST /integrations/retner/send-push` | `{ phone, title, body, url, image?, ref? }` | `{ success: true, reachable, sent, reason? }` |
| `POST /integrations/retner/persona` | `{ phone }` | `{ success: true, found, persona? }` |
| `POST /integrations/retner/campaigns` | `{}` | `{ success: true, campaigns: [{ id, name }] }` newest 50 |
| `POST /webhooks/inbound/consent` (exists) | `{ phone, channels, status, source }` | opt-out / opt-in sync. Retner leaves out `X-Retner-Destination`; other platforms still send it. |

`send-push`: finds the contact by phone, sends to that contact's browsers, respects push's daily cap.
All browsers are sent to at once, each with a limit of 5 seconds.
It answers `400` without a `title` or without a full http(s) `url`, so Retner never sends either: a step
without a title is not sent ("Not reachable"), an empty link becomes the store's address
(`https://<shop>.myshopify.com/`) and a link typed without `https://` gets it. The send is logged in push as
automation `retner_journey`, so it counts in push usage and in the daily cap. `ref` is at most 1000 characters of JSON.
`reachable` is false with `reason` `no_contact`, `no_subscription`, `daily_cap` or `send_failed`.
`ref` (`{ flow_id, session_id, node_id, node_key }`, all strings) comes back unchanged in the click event.
`phone` is digits with the country code and no plus sign (`919876543210`); push matches it on digits.

`persona`: `persona = { keys: ["price_sensitive", …] }`.
`keys` holds every persona read at medium or high confidence. `found` is false when the phone is not a push
contact or the contact has no persona read yet.

`status` answers `{ success, status }`; `status` is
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
- `push.clicked`: the first click of a contact on a push. It is the only event for a click: the storefront's
  `push_clicked` is not forwarded as a live event. `source` is `campaign`, `automation` or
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
or ended connection; `409` another store; `413` body over 256 KB; `429` too many events (per account;
per address when the signature is bad). Push sends an event again after any non-2xx answer.

Push switches other destinations off after 25 failures in a row. A linked Retner destination stays on
while Retner is down, because the merchant could not switch it on again. It is switched off only when
Retner keeps answering `404` (the connection no longer exists).

## 7. Retner side

- Model `RetnerPushConnection`: `userId` (unique: one link per account), `shopId` (the Shopify store
  record; the shop URL is read from it and never copied), `secretEnc` (the key, encrypted), `status`
  (`pending`, `connected`), `lastEventAt`. Paused is not saved: it is
  the store record's `tokenStatus === "reauth_required"`. Disconnected = the record is deleted.
  Connect is refused while the store is in that state: the Shopify store must be connected again first.
- The webhook path carries the Retner account id; the link is found through the unique `userId` index.
- Dashboard routes (login): `GET /api/retner-push/status` (`?check=1` also asks push), `POST /connect`,
  `DELETE /connection`, `GET /options` (events, personas, variables for the builder), `GET /campaigns`.
- Intake: signature (`middlewares/identifyRetnerPushSender.js`) → rate limit → shop and event id
  (`services/retnerPush/retnerPushEvents.service.js`; the id is remembered in Redis for 48 h, after the
  event is queued) → queue `retner-push-events` → `workers/retnerPushWorker.js` → switched-on triggers
  with `config.event` = the journey trigger → contact by phone → `flowEngine.startFlow`. Without a
  matching journey no contact is read or created.
- One event starts a journey once. A start that fails before its first step is tried again by the queue;
  one that fails later is not, so the shopper is never messaged twice.
- Kept in Redis for 60 s: the link (`retnerPushLink.service.js`, key still encrypted, replaced at once on
  connect and disconnect) and the account's switched-on triggers. So a journey that is switched on can take
  up to a minute to react. `lastEventAt` is saved at most every 5 minutes.
- Journey data: Shopify-like (`customer`, `order.line_items`, `product`, `checkout_url`,
  `total_price`) plus `push.*` (`coupon_code`, `coupon_label`, `persona`, `persona_label`, `stage`,
  `product_title`, `product_url`, `cart_url`, `campaign_name`, `click_url`). An event without a link gets the
  store's own pages (`/cart` for `cart_url`, the home page for `product_url`), because WhatsApp refuses a
  message whose button link is empty. `order` has no `id`: no Shopify order exists yet.
- Builder: Trigger type **Retner Push** (`triggerType: "RetnerPush"`) with the five events; action
  node `pushSend` (handles `on_send`, `push_clicked`, `on_failure`); Split type `push_persona`.
- Removing the Shopify store in Retner ends the push link first (`DisconnectStore` → `endPushLinkForUser`).
- A WhatsApp STOP is passed to push (`/webhooks/inbound/consent`, `source: "retner"`) through the queue,
  tried for about 8 hours, also while the link is paused; push's `consent.changed`
  (withdrawn, WhatsApp or SMS) opts the Retner contact out.

## 8. Not covered

- Push `order.placed` and `checkout.abandoned` are not sent to Retner: it already gets them from Shopify.
