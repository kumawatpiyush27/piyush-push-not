# Retner SmartPush — Dashboard Redesign Spec

Design source of truth for rebuilding the SmartPush store-admin dashboard (`/store-admin`) in Retner branding.
Visual reference: `screens/` (PNG) and `prototype/` (open `prototype/index.html` in a browser; pages switch via `#hash`).

> The prototype is **reference HTML**, not production code. Rebuild it with the project's existing framework,
> components and data layer. Keep every existing feature and API call — only the UI/UX changes.

---

## 1. Brand rules (from Retner Brand Guidelines, Draft 02 · Nov 2026)

1. **Pages stay light.** Background is Base `#FAFAF7`; cards are white.
2. **Colour comes through objects.** Full colour lives in hero cards, 3D icons and chips — never in large page backgrounds.
3. **Every job gets its colour.**
   | Job | Colour | Used for |
   |---|---|---|
   | Marketing | Mango | Campaigns |
   | Sales | Peach / Coral | Cart recovery, revenue, open carts |
   | Engagement | Khus tint (mint) | Automations, subscribers |
   | Retention | Khus | Win-back, success states |
4. **One italic word.** Headlines in Newsreader; one word or phrase in *italic Khus deep* (e.g. "Good afternoon, *2X Nutrition.*").
5. **The string.** One kite string with exactly **one loop**, used only for journeys (Overview "customer journey").
6. **Clean > decorated.** No grain, sunburst or blurred objects inside dashboard cards. English copy only in UI chrome.
7. **Real numbers only.** Every figure must come from the API and use one consistent time window per card (default: last 30 days).

## 2. Design tokens

See `tokens/tokens.css`, `tokens/tokens.json`, `tokens/tailwind.config.js`.

| Token | Value | Use |
|---|---|---|
| `--base` | `#FAFAF7` | page background |
| `--surface` | `#FFFFFF` | cards |
| `--sunk` | `#F3F2EC` | inset areas, neutral chips |
| `--line` / `--line2` | `#ECEBE5` / `#DFDED7` | borders, dividers |
| `--ink` / `--ink2` / `--ink3` / `--ink4` | `#202923` / `#565E58` / `#8B928D` / `#B9BEBA` | text levels |
| `--kt` / `--k` / `--kd` | `#E3F5EA` / `#25B865` / `#0E7C45` | Khus tint / base / deep |
| `--pt` / `--p` / `--pd` | `#FFE7E2` / `#FF8A7A` / `#E8335E` | Peach tint / base / deep |
| `--mt` / `--m` / `--md` | `#FFF1CC` / `#FFB21E` / `#F25C0C` | Mango tint / base / deep |
| Coral gradient | `linear-gradient(135deg,#FF9A8B 0%,#F4637A 100%)` | Cart-recovery hero, trial card, Plan hero |
| Mango gradient | `linear-gradient(160deg,#FFF6DB,#FFE7A6 55%,#FFD36A)` | Marketing cards |
| Blush gradient | `linear-gradient(165deg,#FFF7F4,#FFE7E2 75%,#FFD5CC)` | Sales cards |
| Mint gradient | `linear-gradient(165deg,#F6FCF8,#E3F5EA 70%,#D2EFDD)` | Engagement cards, preview stages |
| Retention gradient | `linear-gradient(165deg,#DDF5E7,#BDE9CE)` | Win-back / retention cards |

**Radius:** cards 24px · hero cards 28px · inputs 14px · buttons & chips 999px (pill) · icon tiles 11–16px.
**Spacing:** page padding 32px/40px desktop, 22px/16px mobile · grid gap 18px (12px mobile).
**Shadow:** none on cards (1px `--line` border). Soft shadow only on primary button and floating popovers.

## 3. Typography

| Role | Font | Size / weight |
|---|---|---|
| Page title | Newsreader 400 | 40px (30px mobile), tracking −0.02em, italic accent in `--kd` |
| Card title | Newsreader 400 | 22px |
| Hero number | Newsreader 400 | 84px (56px mobile), tracking −0.035em |
| KPI number | Newsreader 400 | 34–40px, tabular numbers |
| UI text | **Geist** 400/500 | 14px body, 13px secondary, 12.5px meta |
| Eyebrow label | Geist 500 | 11px uppercase, tracking 0.12em |
| Chips | Geist 500 | 12–13px, pill, 8/20 padding (brand spec: "Pill radius · Geist Medium") |

Fonts are in `prototype/assets/fonts/` (Newsreader and Geist are SIL Open Font License). Use `next/font` or `@font-face`.

## 4. Components

- **Sidebar (248px):** logo + "retner *SmartPush*", store switcher, nav grouped Engage / Audience / Insights / Account with a coloured diamond per group (Mango / Khus / Peach / Ink). Active item = Ink pill with white text and Khus icon. Coral trial card at the bottom.
- **Top bar (64px):** breadcrumb, search pill with ⌘K (opens command palette), notifications, avatar.
- **Buttons:** primary = Khus deep pill (`.btn.k`); secondary = white pill with border (`.btn.o`); on coral = white (`.btn.w`) and outline-white (`.btn.line`).
- **Chips (brand "Frames and chips"):** `ok` solid Khus "Sent ✓" · `cv` Khus-tint outline "Active / 3 to switch on" · `rec` solid Peach "4 recovered" · `data` Mango tint "⚡ Flash" · `out` Ink outline.
- **Summary band:** one per page, coloured by job, 3D icon + 4 stats divided by hairlines.
- **List row:** 42px tinted icon tile + title/meta + chip + serif number right-aligned.
- **Job cards (Overview):** 4 cards (Marketing/Sales/Engagement/Retention), each links to its section.
- **3D icons:** `prototype/assets/icons/*.png` (alarm, bag, bottle, cash, chart, coins, coupon, medal, megaphone, phone, plane, scooter, ticket). Always on a tint circle/tile of the matching job colour.
- **Charts:** smooth area line in Khus `#25B865` with 22–28% fade; bar charts in Khus tint with the peak bar in Khus deep; annotations as coral pills. Outliers (e.g. Black Friday 1,706) use a broken bar, never a squashed axis.
- **Toggles:** Khus `#25B865` when on.

## 5. Pages (see `screens/desktop/` and `screens/mobile/`)

| # | Page | Route (existing) | Key content |
|---|---|---|---|
| 01 | Overview | `#home` | Greeting · range 7/30/90d · **Coral hero** open-cart value + reminder CTA · **Subscribers** mint card with growth line · **Customer journey string** (Subscribers → Visited → Started a cart → Got a reminder → Came back) · 4 job cards · Recent campaigns · Live feed |
| 02 | Campaigns | `#campaigns` | Mango summary band · tabs All/Sent/Scheduled/Drafts · search · table (campaign, audience, sent on, delivered, clicks, CTR, status) |
| 03 | New campaign | `#creator` | 4 steps: template chips (with 3D icons) → message (Regular/Flash, title 50, message 120, link, discount, image, buttons) → audience (live segment counts) → send/schedule (+ flash end time) · sticky live preview (Android/Windows/Mac/iOS) + summary + send button |
| 04 | Automations | `#automations` | Mint band (running, sent, clicks, recovered) · filter · cards: icon, name, On/Off, trigger → action chips, 3 stats, toggle, Edit/Set up · "Shipping updates — coming soon" |
| 05 | Popups | `#popups` | Subscribe / Lead popup toggles · design gallery (8) · content fields · Look/Timing/After-Later rows · live store preview |
| 06 | Subscribers | `#subscribers` | Mint band · growth chart · by-browser bars · paginated table with status chips |
| 07 | Segments | `#segments` | Behaviour segment cards (colour by job, 3D icon, count, share bar, Send) · browser/device list |
| 08 | Contacts | `#contacts` | Peach band · Mango notice "No phone numbers yet → Turn on Lead popup" · filter tabs · table with consent chips |
| 09 | Analytics | `#analytics` | Tabs Overview/Cart recovery/Live · 4 KPI cards · Notifications-sent bar chart · Cart recovery funnel · Automations table · Live feed |
| 10 | Plan & billing | `#plan` | Coral trial hero · this-month usage · 4 plan cards (Growth highlighted "After trial") · monthly/yearly toggle |
| 11 | Settings | `#settings` | Settings sub-nav · store name, logo, contact email, skip custom popup · dashboard password |
| 12 | Command palette | ⌘K | Search pages, actions and campaigns |

## 6. Data mapping (keep existing API — no new endpoints required)

| UI element | Source in current dashboard |
|---|---|
| Open-cart value, open carts, tracked/reminded/clicked/recovered | Analytics → Cart recovery funnel |
| Subscribers, +new, active 7d, unsubscribed, growth series | Subscribers page stats + growth chart |
| Journey: Visited the store | Segment "Active in the last 30 days" |
| Journey: Started a cart | "Carts tracked" (30 days) |
| Notifications sent / clicks / CTR / revenue | Home + Analytics overview |
| Automations list + stats | Automations page cards |
| Recent campaigns | Campaigns table |
| Live feed | Analytics → Live events |
| Trial days, impressions, plans | Plan & usage |

**Validation rules:** one time window per card and label it ("last 30 days"); percentages computed from the same cohort (e.g. reminded ÷ carts tracked); show "—" when there is no data; never show a revenue figure that the API reports as unattributed — show "Not attributed yet" instead.

## 7. Responsive

- **≥1100px:** sidebar + content grids as in desktop screens.
- **900–1100px:** 4-up grids → 2-up; preview panels stack under forms.
- **<900px:** sidebar becomes a slide-out drawer (hamburger); floating Ink bottom bar (Overview, Campaigns, **+ New campaign** in coral, Audience, More); tables become stacked rows; journey string becomes a 2-column grid; summary bands become 2×2.

## 8. Fixes vs current dashboard

Logo typo "Renter" → "Retner" · one navigation (removed duplicate top tabs) · no horizontal overflow on Subscribers · campaign preview next to the form · consistent segment counts across pages · skeleton loading instead of blank "Loading automations…" · paginated tables.
