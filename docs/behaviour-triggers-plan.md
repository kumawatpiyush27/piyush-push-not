# Behaviour-based lead popup and shopper profiles: plan

Status: draft for review; nothing is built yet. Date: 7 Dec 2026.
Sources: three parallel reviews (D2C growth analyst, shopper-behaviour researcher, customer-data strategist), combined and checked against the current code. Every threshold is a starting value to A/B test, not a benchmark.

## 0. Summary

- **Today the popup is targeted statically.** It opens after the push step, after X seconds, on the second page, on exit intent, or only from the header icon. **Target:** the popup opens at a *moment* chosen from what the shopper is doing, such as viewing the same product twice, adding to cart, going idle with items in the cart, or arriving from an ad.
- **Merchants configure everything themselves** (section 3A): several popup campaigns, each with its own trigger conditions and numbers (scroll %, seconds, cart value…), audience, pages, devices, schedule, frequency and reward. Ready-made recipes are templates that pre-fill a campaign. Insights come per shopper and blended for the whole store (section 3B).
- **Behaviour signals stay on the shopper's device.** The storefront script computes an intent score in the browser. Only the decision ("showed recipe X") and, after consent, the profile facts reach the server. This keeps us out of trouble under DPDP and GDPR and keeps the payload small.
- **Profiles fill themselves.** Name, phones, emails and addresses from orders, checkouts and Shopify customer records merge into the same contact. Precedence rules decide conflicts, a field history records every change, and there are safeguards for gift orders and shared family phones.
- **Insights are shown on the contact page and sent in webhooks.** Lifecycle stage, intent, favourite categories, price band, discount sensitivity, COD versus prepaid, predicted next purchase and best send time. All are rule-based, so no ML is needed to start.

## 1. Current state (from the code)

| Area | Today | Gap |
| --- | --- | --- |
| Lead triggers | `after_push`, `timer`, `second_page`, `exit_intent`, `icon_only` (`backend/popups.js`) | No cart, product, scroll, idle, source or visit-based triggers; no schedules; no device targeting |
| Order to profile | Name, phone, email and customer id fill **blank** fields only | Addresses are never stored; a newer or better value never replaces an older one; no field history |
| Checkout to profile | `abandoned_checkouts` keeps email and URL only | Name, phone and address typed at checkout are lost; the checkout is not linked to the profile |
| Customer webhooks | not handled | Account name, phone and address changes are missed |
| Behaviour capture | Product views and carts are written by the Shopify (Remix) app and theme script | Scroll, dwell, idle and similar signals need theme-script work (Remix repo needed) |

## 2. Signals (computed in the browser)

| Group | Signals (suggested defaults) |
| --- | --- |
| Engagement | Deep read (scroll ≥ 60%, not a flick); active dwell (≥ 30 s on a product page, ≥ 20 s on a collection page, tab visible); gallery swipes ≥ 3; pages in session ≥ 3; search used; filter or sort used |
| Purchase intent | Variant selected; size chart opened; same product viewed ≥ 2 times (in this session or within 7 days); add to cart; cart value ≥ 0.8× store AOV; coupon field focused; product name or price copied |
| Hesitation | ≥ 3 variant changes without adding to cart; item removed from cart; sorted by price low→high; idle ≥ 20 s on a product page; shipping/returns/COD info opened; rage taps |
| Exit risk | Desktop exit intent; mobile fast upward fling near the top; back-button attempt on page 2 or later; tab hidden ≥ 10 s and then back (comparison shopping) |
| Lifecycle | New, returning (2–4 visits) or loyal; days since last visit; source (UTM or referrer: Meta, Google, influencer, WhatsApp); already a lead, customer, or push subscriber |

**Intent score (0–100, per session, recalculated on every event):**
- Repeat product view +15, add to cart +25, variant selected +12, size chart +12, coupon focus +15, search +8, gallery +8, returning visitor +10, and so on.
- Rage taps −15; a bot-like referrer −50.
- Hesitation signals do not change the score. They set a separate flag that chooses the message.

| Band | Score | What the popup does |
| --- | --- | --- |
| Browsing | 0–24 | Nothing, or the passive header icon. At most one soft nudge on exit per session. |
| Considering | 25–59 | Soft ask: restock alert, size or shade help, small reward, one profiling question |
| Ready to buy | 60+ | **No popup**, so a buyer isn't slowed down. Only if the hesitation flag is set or an exit signal fires: show the reward, tied to the cart. |

## 3. Recipes (what merchants see)

Build the first six in the first release; the rest come later.

| # | Recipe (merchant-facing name) | Fires when | Shows | Goal |
| --- | --- | --- | --- | --- |
| 1 | **Save my cart** | A visitor who is not yet a lead adds the first item to the cart | "Save your cart on WhatsApp + free shipping" | Makes cart recovery possible (the `cart.abandoned` webhook needs a number) |
| 2 | **Cart waiting** | Cart has items and no activity for X minutes (default 3) | Scratch card: "Your cart is reserved, here's a little extra" | Cart recovery |
| 3 | **Don't leave empty-handed** | Exit signal (desktop or mobile) with cart > 0 | Shows the cart value: "Don't lose ₹1,240 of picks" | Cart recovery |
| 4 | **Second-look shopper** | Same product viewed twice, or ≥ 40 s on it, with no add to cart | Popup with the product image: "Save this + unlock 10% on WhatsApp" | First order |
| 5 | **Welcome back** | 2nd–4th visit, not a lead, has not bought | "Welcome back, here's what's new + your returning-visitor reward" | First order |
| 6 | **Ad visitor welcome** | UTM or referrer is Meta, Google or a creator link | Copy that matches the ad; creator name when a creator code is present | Opt-in rate, attribution |
| 7 | Notify me | Product or variant out of stock | "Tell me on WhatsApp when it's back". No discount. | Data capture with high intent |
| 8 | Coupon hunter | Coupon field focused and no valid code | Instant code for a phone number, so the shopper doesn't leave to search coupon sites | Conversion |
| 9 | Fit helper | ≥ 3 variant flips or size chart opened, with no add to cart | One question ("Your usual size?"), then "Send my match on WhatsApp" | Zero-party data |
| 10 | Free-shipping nudge | Cart within ₹X of the free-shipping threshold | "Add ₹149 more for free delivery" + signup | AOV |
| 11 | Push declined → WhatsApp | Push permission denied or dismissed | WhatsApp offered as the other channel | Opt-in rate |
| 12 | Checkout comeback | Started checkout earlier, came back to the site | "Finish your order, COD available, small prepaid bonus" | Recovery |

**Layered filters (apply to any recipe):** pages to show and pages to hide; devices (all, desktop, mobile); schedule (always, specific days or hours, date range for a sale); frequency (once, once per session, every N days); stop after the shopper signs up; cooldown after dismissal.

**Advanced builder (behind a toggle):** AND/OR conditions over the signals in section 2, plus page type, source, cart value, visit number and known status. Recipes are just saved builder rules, so both use one engine.

**Priority when several recipes qualify:** cart recipes first, then product, then source, then generic. Only one popup is shown per session.

## 3A. Merchant configuration model (after founder review)

Merchants configure everything themselves in the dashboard. The server stores the configuration; the storefront script evaluates it in the browser. Recipes are only templates that pre-fill a campaign.

**Popup campaigns.** A store can run several popup campaigns (journeys). Each campaign has:

| Part | Merchant sets |
| --- | --- |
| Design | One of the existing lead designs (form, spin, scratch), text, brand kit (unchanged) |
| Reward | Reward type (percent, fixed, free shipping, gift, none), value, static or unique code, prize slices and odds, expiry, minimum order, monthly budget, spin-again on/off and after how many hours, prepaid-only option |
| Trigger | One or more conditions from the table below, joined by AND or OR, each with its own number |
| Audience | New / returning / visit number; known or unknown; customer or not; source (UTM, referrer); cart value range; country |
| Where | Pages to show and pages NOT to show: all, page types, or a list of URLs, each with a match type (exactly matching, contains, starts with); devices (all, desktop only, mobile only) |
| When (time-based) | All time; one time (date and time window); specific time daily (from–to); multiple times a day (several windows); few days a week (pick weekdays + window); few days a month (pick dates + window). Store time zone. |
| How often | **Frequency:** show only once / show every X days / once per session. **Stop showing:** never / stop after X views. **Opt-in cooldown:** none / X days after opt-in (for other campaigns). Plus our additions: stop after N dismissals, and the global one-popup-per-session rule. |
| Priority | Order among campaigns when several qualify (one popup per session still applies) |
| Goal and holdout | Goal shown in reports (leads, cart recovery, AOV); optional holdout % |

**Trigger conditions, each configurable:**

| Condition | Merchant enters |
| --- | --- |
| Page load | none |
| X seconds after page load | seconds |
| Scrolled X% of the page | percent; page types |
| Active time on page or site | seconds; page types |
| Pages viewed in session | number |
| Same product viewed N times | N; within session or N days |
| Products from a collection viewed | collection; N |
| Added to cart | first add only, or any add |
| Cart value above / below / within ₹X of free shipping | amount |
| Cart idle for X minutes | minutes |
| X minutes after cart created | minutes |
| Item removed from cart | none |
| Started checkout, came back | within N days |
| Exit intent (desktop) / leaving signal (mobile) | with or without items in the cart |
| Idle on page | seconds |
| Element clicked | CSS selector |
| Searched / searched with no product click | none |
| Coupon field focused | none |
| Variant changed N times or size chart opened | N |
| Visit number / days since last visit | number |
| Arrived from source | UTM source or campaign, referrer contains |
| Push permission denied or dismissed | none |
| Out-of-stock product viewed | none |

**User Behaviour Triggers: cart, product, visitor and customer rules.** This list comes from market research on 7 Dec 2026 (OptiMonk cart rules, Wisepops display rules, OptinMonster, Interakt, Cooee). Number fields use the operators equals, greater than, less than, at least, at most and between. Text fields use equals, not equals, contains and not contains.

| Group | Rule | Fields | Seen in |
| --- | --- | --- | --- |
| Cart | Cart value | operator + amount (₹) | OptiMonk, Wisepops |
| Cart | Number of items | operator + number | OptiMonk, Wisepops |
| Cart | Cart contains / does NOT contain | product picker, or name text match; also collection, tag, SKU, variant | OptiMonk, Wisepops |
| Cart | Discount code already applied | yes / no | Wisepops |
| Cart | Added to cart (first add / any add) | none | Wisepops (event) |
| Cart | X minutes after cart created / cart idle X minutes | minutes | Interakt, ours |
| Cart | Item removed / quantity lowered | none | ours |
| Cart | Within ₹X of free shipping | amount | ours |
| Product | Viewing a product with price / tag / availability / stock | operator + value; in or out of stock; stock below N | Wisepops |
| Product | Viewing a product in a collection | collection picker | Wisepops |
| Product | Same product viewed N times | N; this session or within N days | ours |
| Product | Viewed product but did not add to cart | after X seconds on the page | Interakt (reminder), ours |
| Visitor | New or returning | — | OptiMonk, Wisepops, Justuno |
| Visitor | Number of pages visited (session) | operator + number | OptiMonk, Wisepops |
| Visitor | Visited / did not visit URL | URL + match type | OptiMonk |
| Visitor | Time spent on site / on page | seconds | OptiMonk, OptinMonster, Justuno |
| Visitor | Inactive for X seconds | seconds | OptinMonster, OptiMonk |
| Visitor | Scroll X% | percent | all |
| Visitor | Exit intent (desktop) / mobile exit signal | — | all |
| Visitor | Clicked an element | CSS selector | all |
| Visitor | Visit frequency / days since last visit | number | Justuno, ours |
| Visitor | Traffic source | UTM source, medium, campaign; referrer contains | OptiMonk, Wisepops, Justuno |
| Visitor | Country / device | pickers | all |
| Visitor | Subscriber / non-subscriber (already a lead) | per channel | OptiMonk |
| Visitor | Engaged with another campaign (saw, closed, submitted) | campaign picker | OptiMonk, OptinMonster |
| Customer | Logged in to Shopify | yes / no | OptiMonk, Wisepops |
| Customer | Orders count / total spent / last order date | operator + value | Wisepops, Justuno |
| Customer | Customer tags | text match | Wisepops |
| Customer | Shopify marketing opt-in | yes / no | Wisepops |
| Checkout | Started checkout, came back | within N days | Interakt (reminder), ours |
| Ours | Intent score at least N | number (section 2) | ours |
| Ours | Coupon field focused; variant flips / size chart; search without click; push declined | as in section 2 | ours |

Rows combine with AND or OR (OptiMonk allows AND only, and each rule type once per campaign; we allow both and allow repeats).

**From Cooee (intent-led, India D2C):**
- Visitors are segmented by buying intent in real time: low, medium or high. Our intent score bands (section 2) do the same, and "Intent: low / medium / high" becomes an audience option.
- Campaigns can be **A/B tests** (two designs with a % split) or **split exclusion tests** (a % of visitors see nothing). We should offer both; the exclusion test is our holdout.
- Dismissal policy: a dismissed prompt is not shown again for at least 7 sessions, or never after an opt-out. Add "after a dismissal, wait N sessions" next to the day-based cooldown.
- Product rules relative to the product being viewed ("matches the entry point product", price within ±% of it). Useful for showing a related product or bundle inside the popup later.
- Cooee's public docs do not list its trigger fields, so the table above relies on the other tools for exact options.

The storefront script receives each campaign's conditions and evaluates them in the browser, so the behaviour signals themselves never leave the shopper's device. The intent score (section 2) becomes one more condition ("intent score at least N") for merchants who want it; it is not required.

## 3B. Blended (store-level) insights

Next to the per-shopper insights (section 7), each store gets an aggregate view. It is built from anonymous counts the script sends (event name, campaign, page type, device, source; no personal id) and from orders.

- **Funnel:** visitors → engaged → added to cart → checkout → order, split by device, source and new or returning visitors.
- **Behaviour:** average scroll depth and active time by page type; most viewed and most re-viewed products; products viewed often but rarely added to cart; searches with no click (what demand is missing); exit points.
- **Popups:** per campaign: shown, closed, submitted, opt-in rate, codes redeemed, attributed revenue, lift versus holdout; best trigger by device.
- **Audience:** share by lifecycle stage and RFM segment; top categories; price-band mix; COD versus prepaid; city tiers; best send hours; discount sensitivity mix.
- **Zero-party answers:** distribution of answers (sizes, skin types, gift versus self).

Minimum group size: hide any slice with fewer than 10 shoppers so no individual can be singled out.

## 4. Guardrails (on by default, merchant can tune)

- **Never interrupt** checkout, the cart drawer while it is in use, a focused input or open keyboard, a playing video, a gallery zoom, the first 8 s of a page, or the 10 s after a rage tap.
- **One interruption per session** across the push prompt, the lead popup and every recipe. Never put the push prompt and the lead popup on the same page view.
- **Cooldowns after "No thanks":** 3, then 7, then 14 days. After 3 dismissals, show only the header icon. A close within 2 s of opening means wait 14 days. A dismissal silences every recipe, not just the one shown.
- **Suppress for** contacts who are already leads on that channel, anyone who bought in the last 30 days (no discount for past buyers), staff and bots.
- **Mobile:** a bottom sheet covering at most about 35% of the screen, a large close button and swipe-down to close. No full-screen popup on page load for visitors arriving from organic search (Google's intrusive-interstitial rule, in effect since January 2017).
- **Discount economics:** default rewards are free shipping, a gift or early access. One reward per phone, for life. Codes are unique and expire. Spin-again is off by default and allowed once at most. Merchants can make rewards prepaid-only or give a bigger reward for prepaid orders (fewer COD returns).
- **Fake numbers:** reveal the code only after the WhatsApp double opt-in reply (there is no OTP for now). Block repeated or disposable numbers on the server.
- **Measuring real lift:** an optional 10% holdout per recipe sees nothing, so merchants can see the true uplift and not just conversions the popup took credit for.

## 5. Progressive profiling (one question per interaction, chips, always skippable)

| Moment | Question | Becomes |
| --- | --- | --- |
| Fit helper (recipe 9) | "Your usual size?" / "Skin type?" | Fit trait, replenishment and recommendation segments |
| Add to cart | "For you or a gift?" | Gift flag (the recipient rule applies, section 6) |
| Second category viewed | "What are you shopping for?" | Favourite categories (stated by the shopper) |
| Exit with hesitation | "What matters most? Price / quality / fast delivery / new arrivals" | Message angle, overrides inferred discount sensitivity |
| After signup, next visit | "Birthday month?" (no year) | Birthday segment |
| At lead capture | "Hear from us on WhatsApp, SMS or email, and how often?" | Preferred channel and frequency. This is a preference, not consent. |

Never ask for something already known. Show something useful straight away ("3 picks for oily skin"). Health-related answers (skin or hair concerns) are used only for recommendations.

## 6. Profile merge (fixes the gap in section 1)

**Access:** the founder confirms that order webhooks already carry name and address. For a public app this means Shopify's protected customer data access (name, email, phone, address) is already granted. Re-check it in the Partner dashboard before launch, because without that access Shopify sends these fields empty.

**Sources:** order webhook, then customer create/update webhook, then checkout create/update webhook, then the popup. A logged-in storefront visit links the browser to the Shopify customer id.

**Matching:** exact match only, on Shopify customer id, phone (E.164) or email (lowercase). Never on name or address.

**Precedence rules:**
- **Contact fields:** a higher source replaces a lower one. Within the same source, the newest value wins. A lower source only fills blanks.
- **Phones and emails:** a contact can have several, with one primary. Older ones are kept so they still match.
- **Addresses:** a list, each tagged billing, shipping or default, with first seen, last used and use count. "Primary city/pincode" is the most-used delivered shipping address in the last 12 months.
- **Birthday and gender:** only when the shopper enters them. Never inferred.

**Field history:** an append-only record of field, old value, new value, source, source id and time. It is shown on the contact page.

**Do not merge:**
- **Gift orders:** the shipping name differs from the buyer, or the order is gift-flagged. The shipping person is stored as the order's *recipient* and never becomes an identity or a marketing contact.
- **Shared family phone:** one phone tied to two or more customer ids with different names is flagged; the merchant sees a "Possible same person" suggestion instead of an automatic merge.
- **Courier phone numbers** in address lines.
- **A checkout email that matches another verified contact, entered from a new browser:** the checkout is linked to that contact, but the browsers are not merged until an order or a login confirms it.
- **Undo:** a "Split" action restores both contacts from the merge log.

## 7. Insights per shopper

All rule-based. Recomputed on each event and nightly.

| Trait | How |
| --- | --- |
| Lifecycle | Anonymous → Lead → Engaged → Cart abandoner → First-time buyer → Repeat → Lapsed (no order for over 2× the usual gap) |
| Intent (0–100) | Weighted events over 7 days, halving every 3 days |
| Favourite categories | Views ×1 + carts ×3 + orders ×5 over 90 days, top 3 |
| Price band | Median price bought (or viewed if no orders) against the store's price terciles |
| Discount sensitivity | Share of orders with a code: > 60% high, 20–60% medium, < 20% low |
| Cart status | None, active, abandoned cart (> 1 h), abandoned checkout, recovered or purchased |
| COD vs prepaid | COD share and return-to-origin (RTO) count. "COD-risk" means 2 or more RTOs. |
| Predicted next purchase | Last order + median gap between orders (needs 2 or more orders), shown as a ±20% window |
| RFM segment | Recency, frequency and money scored 1–5 against store quintiles, mapped to Champions, Loyal, At risk, Lost and so on |
| Preferred channel / best time | Best click rate among channels the shopper consented to; most active 3-hour slot |

**Where they appear:**
- **Contact page, top to bottom:**
  - header with lifecycle, RFM and intent
  - snapshot cards (spend, orders, AOV, cart, next purchase, COD/prepaid)
  - preferences, each marked "said" or "inferred"
  - last viewed products and cart
  - timeline
  - identity (phones, emails, addresses, devices, merge log, field history)
  - consent history
  - privacy actions
- **Contacts list:** filters on every trait, plus saved segments such as "Hot leads, no order", "Abandoned checkout today", "Due to reorder this week" and "COD-risk". A "Can message on WhatsApp" toggle is on by default, so segments respect consent.
- **Webhooks:** traits are added to existing events, plus new `trait.changed` and `segment.entered`/`segment.exited` events. Full addresses, birthday and recipient data are never sent unless a flow needs them.

## 8. Compliance

- **Behaviour signals stay in the browser.** Only decisions are sent, without a personal id. Storing cross-session history against a person, UTMs joined to a phone, and zero-party answers all need notice, and marketing use needs channel consent. EU visitors: persistent IDs only after cookie consent (use Shopify's Customer Privacy API and Global Privacy Control).
- **An order is not marketing consent.** Shopify's own marketing checkbox may be imported as consent *evidence* (`source=shopify_checkout`) with its wording and time. Details typed at checkout give no right to send marketing. Whether an abandoned-checkout message counts as a service message is a legal call for the merchant.
- **Addresses** are for delivery, fraud and RTO checks, aggregate regional analytics and, later, pre-filling a Retner checkout **for the same store**. Say so in the privacy notice. Marketing that uses an individual's address needs consent and must be disclosed in the notice.
- **No profiling of children** (DPDP section 9). Never infer health, religion or gender.
- **Retention** (to confirm):
  - anonymous behaviour: 12 months
  - inactive leads who never bought: 24 months
  - order data: the merchant's tax period
  - consent and erasure records: kept as evidence
- **Rights:** export, correction, erasure and withdrawal, from the contact page and Shopify's `customers/data_request` and `customers/redact`. Also build the missing `shop/redact`.

## 9. Build order

| Step | Work | Where |
| --- | --- | --- |
| 1 | Profile merge: addresses, precedence, field history, checkout and customer webhooks, gift and shared-phone rules | Backend (this repo); Shopify webhook subscriptions in the Remix app |
| 2 | Trigger engine v1: multiple campaigns, configurable conditions (section 3A), reward settings per campaign, recipes as templates, guardrails | Settings and dashboard in this repo; storefront script in the theme or Remix app |
| 3 | Signals and intent score in the browser; analytics per recipe (shown, closed, submitted, revenue), holdout | Storefront script, backend analytics |
| 4 | Insights v1: per shopper (section 7) and store-level (section 3B); saved segments | Backend and dashboard |
| 5 | Recipes 7–12, advanced builder, progressive profiling | All |

## 10. Decisions needed

Settled with the founder (7 Dec 2026): merchants configure everything (rewards, triggers with their numbers, frequency, schedule) and can run several popup campaigns; insights are both per shopper and store-level; addresses are kept for delivery and a future same-store checkout; name and address already arrive in order webhooks.

Still open:
1. **Remix app and theme script repo:** needed for the storefront side and webhook subscriptions.
2. **Competitor screenshots:** optional now. The behaviour rules come from market research (section 3A); a screenshot of Interakt's User Behaviour Triggers would only confirm naming.
3. **Order of work:** profile merge first (backend only), or the campaign engine first.
