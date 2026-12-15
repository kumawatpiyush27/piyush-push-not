# What to take from Cooee: feature decisions and build plan

Status: draft for review. Date: 7 Dec 2026.
Inputs: "Cooee Platform — Reverse Engineering" (7 Dec 2026), the public-source gap analysis (`docs/cooee-gap-analysis.md`), the behaviour-trigger plan (`docs/behaviour-triggers-plan.md`) and the current SmartPush code.

## 0. Verdict in one page

- **Take Cooee's structure, not its whole catalogue.** The parts worth copying are how it organises things:
  - one campaign model (surface × page type × audience × run type)
  - a shared audience-filter block
  - live intent as a filter and a report dimension
  - holdouts with lift and significance
  - two kinds of order attribution
  - Store Brand tokens
  - an activity log
- **We build what Cooee lacks.** Its popup triggers were not seen even in a live dashboard, and its public docs do not list them. Our behaviour-trigger engine fills that gap, together with consent, gamified rewards, and the on-site → WhatsApp/SMS/email handoff that Cooee does not have ("Cooee stops at the store").
- **Skip the agency-grade extras for now:** theme, template, split-URL and price experiments; video; category merchandising; collection filters; image-similarity recommendations; custom JS injection.
- **Order of work:**
  1. Foundation: SDK events, checkout pixel, attribution
  2. Unified campaigns: popups with triggers, plus announcement bar and progress bar
  3. Measurement: holdouts, A/B, intent, home dashboard
  4. Merchandising: product sources, cart widget, bundles

## 1. Notes on the source document

- It was produced by walking a customer's (Perfora's) live Cooee dashboard. Keep it internal. Do not reuse Perfora's figures or Cooee's template text and designs outside the team. Building similar features is fine; copying their assets is not.
- Popup trigger settings, frequency caps and the intent formula were **not observed**. The "How it works" section is inferred, not taken from Cooee's code.
- **Conflict with our 6 Dec decision.** It suggests "Retner Pass for cross-brand intent". We decided on same-brand scope only (DPDP purpose limitation), so that point is out.

## 2. Feature-by-feature decision

Legend: **Must** = needed for the next release; **Good** = worth building later; **Skip** = not now.

### 2.1 Foundation

| Cooee feature | Decision | Why | Our starting point |
| --- | --- | --- | --- |
| Theme app embed SDK on every page | **Must** | Nothing can be targeted or measured without it | The storefront script already records product views and carts (Remix/theme repo) |
| Visitor + session IDs, new vs returning | **Must** | Needed for audience filters, frequency and reports | Push subscription id exists only for subscribers; we need an id for every visitor (first-party, consent-aware) |
| Event collector (page view, product view, ATC, remove, cart open, impression, interaction) | **Must** | Needed for intent, insights and attribution | Partial (views, carts) |
| Web pixel for checkout steps (contact, address, payment submitted) | **Must** | Gives the checkout funnel **and** feeds profile auto-merge (name and address typed at checkout) | Not built. Shopify Web Pixel extension in the Remix app. |
| Order webhook attribution: **attributed** (interacted) vs **pure** (directly from the widget) | **Must** | Every revenue number depends on it | Today we attribute push campaigns from `landing_site`. Extend to every campaign. Our unique reward codes give clean "pure" attribution. |
| Order tagging in Shopify ("Retner Campaign #N") | **Good** | Merchants see our impact inside Shopify | The Remix app already tags push orders (`/api/mark-push-order`) |
| Bot filtering | **Must** | Keeps the numbers honest | Not built |

### 2.2 Campaigns and surfaces

| Cooee feature | Decision | Why |
| --- | --- | --- |
| One campaign model: surface, page type, widget, run type (campaign / A/B / control), status, schedule, holdout | **Must** | The push popup and lead popup become campaigns, so several popups can run with their own triggers (founder's request) |
| Surface: popup | **Must** (have) | Add our trigger engine (section 3) |
| Surface: announcement bar | **Must** | Small to build, very visible in sales; countdown and per-UTM offers |
| Widget: progress bar (₹X more for free shipping / gift) | **Must** | Direct AOV lever, small to build |
| Widget: lead generation | **Must** (have) | Our gamified lead popup is stronger than a plain form |
| Widget: cart reminder | **Good** | On-site companion to our cart push and webhooks |
| Surface: page widget at a CSS selector with a visual element picker | **Good** | Powerful, but needs a selector picker and theme-safe rendering; phase 4 |
| Surface: cart widget (drawer or cart page) | **Good** | Main upsell surface; needs the cart drawer selector setting and product sources |
| Widgets: sticky add to cart, savings banner, buy now | **Good** | Simple once page widgets exist |
| Widgets: product promotion, bundles and upsell, add-ons | **Good** | Need product sources (section 2.5) |
| Widget: ad product promotion (show the exact product clicked in an ad) | **Good** | Strong for Meta-heavy D2C; needs the UTM or ad-to-product mapping |
| Surface: Shopify checkout block | **Skip for now** | Needs Shopify Plus checkout extensibility; few Indian D2C brands are on Plus |
| Surface: thank-you / order-status banner | **Good** | Allowed on all plans; use it for post-purchase questions and referral |
| Widgets: shoppable video, video story, floating video | **Skip** | A separate product category with heavy storage and bandwidth |
| Widget: collection filters | **Skip** | Themes and Shopify Search & Discovery already cover it |
| Widget: subscription upsell | **Skip** | Depends on the merchant's subscription app |
| Widget: build-your-own bundle | **Skip for now** | Large UI and discount work; revisit after bundles |

Campaign UX worth copying:
- **Create flow:** run type → page type → widget → surface. This creates a draft named "<Widget> DD/MM/YYYY".
- **List:** visitors, impressions, interactions, ATC, CTR, orders, revenue, CR, with a summary row.
- **Detail:** metrics plus a timeline.
- **More menu:** attributed orders, pure orders, daily report, duplicate, duplicate as A/B test, duplicate as exclusion test, history.
- **"Add brief"** (internal note).

### 2.3 Audience filters (one shared block for every campaign)

| Filter | Decision | Note |
| --- | --- | --- |
| Page type (home, product, collection, cart, page, blog, thank-you, sitewide) | **Must** | |
| Session's minimum intent (any, low, medium, high) | **Must** | Our intent score (behaviour plan, section 2) |
| First vs returning session | **Must** | |
| Logged in / not logged in | **Must** | |
| Purchased before / never purchased | **Must** | Also protects margin: no discount to past buyers |
| Abandoned cart / not | **Must** | |
| Device; OS | **Must** | |
| Location (country, state, city) | **Good** | Geo-IP lookup needed |
| URL filter (contains, does not contain, equals, not equals) | **Must** | Already matches the competitor's "Pages NOT to show" |
| Holdout group | **Must** | Section 2.4 |
| **Ours (Cooee doesn't show):** known lead per channel, consent state, push subscribed or declined, UTM and referrer, cart value and contents, visit count, customer tags | **Must** | From the behaviour plan, section 3A |

### 2.4 Measurement

| Cooee feature | Decision | Why |
| --- | --- | --- |
| Holdout groups: shared by several campaigns, store-wide, or a "Retner impact test" (no Retner at all) | **Must** | Proves incremental revenue, which is what justifies the price |
| Campaign A/B and exclusion tests with sticky bucketing | **Must** | Reviewers value test breadth |
| Lift report: CR lift, RPV lift, significance (two-proportion z-test, p < 0.05), refreshed hourly | **Must** | Standard statistics, not proprietary |
| Engaged vs non-engaged comparison on the home page | **Good** | Easy to build, but it flatters (engaged shoppers already had higher intent). Always show it next to holdout lift and label it "not causal". |
| Theme, template and split-URL experiments | **Skip** | Agency territory. Needs theme duplication and redirect logic, and risks hurting SEO. |
| Price experiments | **Skip** | Showing different prices to different shoppers risks consumer-protection complaints in India, and Shopify price changes are slow and visible to everyone |

### 2.5 Merchandising (recommendations)

| Cooee feature | Decision | Why |
| --- | --- | --- |
| Product sources: best seller (by quantity or revenue; 3/7/30/90 days), new arrivals, recently viewed, current product, collection, past order, preselected | **Good, phase 4** | One engine feeds popups, push (price-drop and browse-abandonment pushes) and webhook payloads |
| Also bought / cart-based (co-purchase from orders) | **Good** | Simple counting over orders (pairs bought together); no ML needed |
| Secondary filters: tags, vendor, price ± % of the viewed product, stock, hide items already in the cart | **Good** | Comes with product sources |
| Bundles mined from co-purchase, with a regeneration schedule | **Good, later** | Needs discount types (BXGY, fixed bundle price) through the Shopify app |
| Personalised recommendation (eight weighted signals) | **Skip for now** | Rule-based sources come first |
| Visually similar / diverse | **Skip** | Needs image embeddings |
| Category merchandising (re-order collections) | **Skip** | Different product area; Shopify has native sorting |

### 2.6 Analytics

| Cooee feature | Decision | Why |
| --- | --- | --- |
| Home: site metrics with formula tooltips, period compare (today / 7 / 14 / 30 / 60 days vs previous), conversion funnel, top products with attributed revenue, visitor segment cards, intent split | **Must** | This is the store-level (blended) insight the founder asked for. Our home page already has period toggles. |
| Insights pivot (group-by dimensions × metrics, filters for held-out/exposed, shown, engaged, new/returning, human/bot) | **Good, phase 4** | Powerful; start with four fixed reports (landing page, product, abandoned cart, funnel) |
| Ad performance (Meta spend and ROAS next to on-store behaviour) | **Good, later** | Needs a Meta Marketing API integration and app review |
| GA4 audience per test group | **Skip for now** | Nice to have; low priority |
| AI attribution narrative | **Good, later** | Easy on top of real numbers; never before the numbers are trustworthy |
| Auto-written headline ("traffic down 33%, Retner absorbed X%") | **Good** | Cheap to add, but keep it to factual comparisons |

### 2.7 Design system and settings

| Cooee feature | Decision | Why |
| --- | --- | --- |
| Store Brand tokens (colours, typography per level, spacing density, buttons, cards, price display) | **Must** | We have a brand kit (logo, accent, font, background). Extend it into tokens that every widget uses. |
| Template gallery per widget plus Liquid-style variables (`{{ product.price }}`, `{{ cart.amount_left }}`) | **Must** (gallery + variables) | We already have presets; variables let one design show live products and cart numbers |
| Layer-tree composer with per-node conditions and separate desktop and mobile styles | **Good, later** | Large build. Start with structured fields per template (what we have) and add nodes later. |
| AI rewrite wand on text | **Good** | Small; fits Retner's AI positioning |
| Partial templates (badges shown conditionally) | **Good** | Comes with the composer |
| Activity log (who changed what, plus theme publishes and permission changes) | **Must** | Needed for support and as audit evidence for consent and DPDP |
| Report recipients (daily or weekly email to stakeholders) | **Good** | Good for retention |
| Global JS, after-render JS and custom CSS fields | **Skip for merchants** | Arbitrary JS on the storefront is a security and support risk. Allow custom CSS only, and JS only for Retner staff on request. |
| Upgrade modal that blocks the whole dashboard | **Skip (anti-pattern)** | Keep a usable free tier |
| MCP / AI agent that builds campaigns from a prompt | **Good** | Retner already has an MCP server; expose campaigns there |

## 3. What we add that Cooee does not have

1. **Behaviour triggers with merchant-set numbers.** Scroll %, time, idle, cart rules, product views, exit, UTM, visit count, intent, frequency, schedule and cooldown. Cooee's popup triggers are not visible anywhere.
2. **On-site → off-site handoff.** If a shopper ignores a popup or leaves a cart, the same offer goes out on WhatsApp, SMS, email or an AI call through signed webhooks. This already works for lead, consent, cart, checkout, browse and order events.
3. **Consent and compliance.** Per-channel consent, an append-only proof log, a withdraw page and DPDP coverage.
4. **Gamified lead capture.** Spin wheel and scratch card, with the prize picked on the server, a reward budget and unique codes.
5. **Web push** with full automations.
6. **Profiles with auto-merge and per-shopper insights.**
7. **Pricing and a free tier for Indian D2C.**

## 4. Build plan (merged with the behaviour-trigger plan)

| Phase | Scope | Where the work is | Exit check |
| --- | --- | --- | --- |
| **1. Foundation** (3–4 weeks) | Visitor and session ids; event collector; checkout web pixel; bot filter; attribution (attributed vs pure, unique codes as "pure"); order tagging; profile auto-merge from orders, checkout and customer webhooks; activity log | Remix app (SDK, pixel, webhooks); backend: events API, attribution, merge | Funnel numbers match Shopify within a few percent; every order shows its campaigns |
| **2. Unified campaigns** (4–5 weeks) | Campaign model (migrate the push and lead popups); audience block (section 2.3); trigger engine with configurable conditions, frequency, schedule and cooldown; announcement bar; progress bar; brand tokens; template variables; campaign list and detail with metrics; create flow | Dashboard and backend (this repo); renderer in the storefront script | Merchant can run 3 campaigns at once with different triggers; no double popups |
| **3. Measurement** (3 weeks) | Holdout groups and impact test; campaign A/B and exclusion tests; lift and significance report; intent score as a filter and dimension; home dashboard (blended insights); per-shopper insights on contacts | Backend and dashboard | Holdout lift shown with significance; intent split visible |
| **4. Merchandising and surfaces** (5–6 weeks) | Product sources (best seller, new arrivals, recently viewed, current product, collection, past order, also bought); page widgets at a CSS selector with an element picker; cart widget; product promotion, sticky ATC, cart reminder, thank-you banner; four fixed Insight reports; AI rewrite; MCP campaign builder | All | AOV lift measured through a holdout |
| Later | Bundles and discount types (BXGY, fixed bundle price), insights pivot, Meta ad performance, layer-tree composer, report emails | | |

### Data model additions (backend)

| Entity | Key fields |
| --- | --- |
| `campaigns` | id, store, name, surface, widget, page_types, run_type, status, audience (JSON rules), trigger (JSON conditions), frequency, schedule, reward, content and design (template id + fields), holdout_group, priority, brief, created_by, timestamps |
| `campaign_variants` | campaign, arm (A/B/control), split %, content |
| `holdout_groups` | store, type (group, store-wide, impact), percent, campaigns, status |
| `visitors` / `sessions` | visitor id, profile id (when known), device, OS, geo, UTM, referrer, landing page, intent band, new/returning, bot flag |
| `events` | session, visitor, campaign, variant, type (impression, interaction, close, submit, ATC, remove, cart open, checkout step), product, value, time. Time-series data with expiry, so it fits the MongoDB plan. |
| `order_attribution` | order, campaign, variant, model (attributed / pure), window, code used |
| `product_sources` | store, type, entry point, ranking, window, filters |
| `activity_log` | store, actor, area, action, before, after, time |

Existing popup settings v3 (`brand`, `push`, `lead`, `icon`) migrate to: brand → brand tokens; push and lead → two campaigns; icon → a store setting.

### Attribution definitions (to confirm)

- **Pure:** the order uses the campaign's reward code, or contains a product added from the campaign's widget.
- **Attributed:** the shopper interacted with the campaign (submitted, clicked, or added to cart from it) within N days before the order. Default 7 days.
- **Impressions only** (saw it, did nothing) never count as attributed. They only feed holdout lift.

## 5. Not needed (summary)

- Theme, template, split-URL and price experiments
- Shoppable video, video story, floating video
- Collection filters
- Category merchandising
- Subscription upsell
- Build-your-own bundle (for now)
- Visually similar or diverse recommendations
- Checkout extensibility block (needs Plus)
- Merchant-editable JavaScript
- Blocking upgrade modals
- Cross-brand intent

## 6. Decisions needed

1. Approve the Must list (section 2) and the phase order (section 4).
2. Attribution window for "attributed" orders: 7 days?
3. Visitor id for non-subscribers: first-party cookie or localStorage, gated by Shopify's Customer Privacy API for EU visitors. OK?
4. Remix app and theme repo access for phase 1 (SDK, web pixel, webhooks).
5. Event storage: start phase 1 on Postgres with expiry, or wait for MongoDB? Recommendation: build the events layer against the data-layer interface from the MongoDB plan, so it moves with everything else.
