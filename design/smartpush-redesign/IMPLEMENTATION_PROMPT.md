# Prompt — paste into Claude Code or Antigravity

```
You are redesigning the UI of the Retner SmartPush store-admin dashboard (route /store-admin).
The design handoff is in ./design/smartpush-redesign (adjust the path if you placed it elsewhere):
DESIGN.md (full spec), screens/ (target screenshots, desktop + mobile), prototype/ (working HTML/CSS/JS),
tokens/ (CSS variables, JSON, Tailwind), prototype/assets/icons (3D icons), prototype/assets/fonts.

==================================================
HOW IT MUST LOOK
==================================================

OVERALL FEEL
Clean, minimal, premium, international SaaS. Light warm-white pages (#FAFAF7), white cards with a 1px
#ECEBE5 border and no shadows, large rounded corners (cards 24px, hero cards 28px, buttons and chips fully
pill-shaped). Colour is used in a few strong places (hero cards, 3D icons, chips), never as big page
backgrounds. Lots of white space. English only.

COLOURS (Retner brand)
- Ink #202923 (text, active nav) · secondary text #565E58 · muted #8B928D · borders #ECEBE5 / #DFDED7
- Khus green: tint #E3F5EA · base #25B865 · deep #0E7C45 (primary buttons, success, retention)
- Peach: tint #FFE7E2 · base #FF8A7A · deep #E8335E (sales, carts, revenue)
- Mango: tint #FFF1CC · base #FFB21E · deep #F25C0C (marketing, campaigns, flash sales)
- Coral gradient for hero cards: linear-gradient(135deg,#FF9A8B 0%,#F4637A 100%)
- Light gradients for cards: mango (#FFF6DB→#FFD36A), blush (#FFF7F4→#FFD5CC), mint (#F6FCF8→#D2EFDD),
  retention (#DDF5E7→#BDE9CE)
- Every job has its colour: Marketing = Mango, Sales = Peach/Coral, Engagement = Mint, Retention = light Khus.
- Do NOT use dark green backgrounds. Green surfaces are always light mint; bright green only on small
  accents (buttons, chips, chart lines, toggles).

TYPOGRAPHY
- Newsreader (serif) for page titles (40px desktop / 30px mobile), card titles (22px) and all big numbers
  (KPIs 34–40px, hero number 84px desktop / 56px mobile). Tight letter-spacing (-0.02em).
- Every page title has one word or phrase in italic Khus deep, e.g. "Good afternoon, *2X Nutrition.*",
  "New *campaign.*", "Live *preview.*"
- Geist for all UI text: 14px body, 13px secondary, 12.5px meta; labels 11px uppercase, letter-spacing 0.12em.

COMPONENTS
- Sidebar (248px, page background colour, thin right border): logo "retner" + italic green "SmartPush";
  store switcher card (dark "2X" avatar, store name, domain, chevron); nav grouped ENGAGE (mango diamond),
  AUDIENCE (green diamond), INSIGHTS (peach diamond), ACCOUNT (ink diamond). Active item = solid ink pill,
  white text, green icon. "3 off" badge on Automations in mango tint. Bottom: coral-gradient trial card
  ("Free trial · 11 days left", white progress bar, "Choose a plan →").
- Top bar (64px, sticky, blurred): breadcrumb left; search pill "Search or jump to… ⌘K", round bell button
  with a pink dot, round mint avatar on the right. ⌘K opens a command palette (pages, actions, campaigns).
- Buttons: primary = deep-green pill with soft green shadow; secondary = white pill with grey border;
  on coral backgrounds = white pill + white-outline pill.
- Chips (pill, Geist Medium): "Sent ✓" solid green · "Active" / "3 to switch on" mint with green outline ·
  "4 recovered" solid peach · "⚡ Flash" mango tint · neutral grey for "Off".
- 3D icons (prototype/assets/icons: bag, phone, coins, megaphone, alarm, medal, coupon, ticket, plane,
  bottle, chart, cash, scooter) always sit on a tinted circle or rounded tile of the matching job colour.
- Summary band (top of each inner page): one wide rounded card in the page's job colour with a large 3D icon
  on the left and 4 stats (label, big serif number, small grey note) separated by thin dividers.
- List rows: 42px tinted icon tile, title + grey meta line, chip, big serif number right-aligned.
- Charts: smooth green area line (#25B865 with a soft fade under it); bar charts in mint with the peak bar in
  deep green and a coral pill label on it (e.g. "27 Nov · Black Friday · 1,706"); outlier bars shown with a
  small break, not a squashed axis. Toggles are green when on.

PAGES
1. Overview
   - Title "Good afternoon, *2X Nutrition.*" + subtitle; right: 7d/30d/90d pill switch + "New campaign".
   - Row 1: big CORAL hero card (left, ~60%): label "OPEN CARTS · LAST 30 DAYS", huge white number
     "₹1,83,132", one sentence ("is still sitting in 47 open carts. 74 of 93 carts got a reminder, and 4
     shoppers came back to buy."), chips "4 recovered ✓" and "47 still open", buttons "Send a cart reminder"
     (white) and "View open carts" (outline). Large 3D shopping bag on the right with a soft white glow.
     No textures or patterns in the background.
     Right (~40%): light MINT "Subscribers" card: label, "1,717", "+136 in 30 days · 108 active this week",
     3D phone icon top-right, green area chart filling the bottom.
   - Row 2: white "The customer *journey.*" card ("Last 30 days · from subscribe to purchase"). A thin dark
     kite string runs across with exactly ONE loop that hangs below the line. Five items hang from it on thin
     cords, each a tinted circle with a 3D icon, a big serif number, a label and a % chip:
     1,717 Subscribers → 145 Visited the store (8% of subscribers) → 93 Started a cart →
     74 Got a reminder (80% of carts) → 4 Came back and bought (4% of carts). No kite at the end.
   - Row 3: four job cards: MARKETING "Campaigns" (mango, megaphone), SALES "Cart recovery" (blush, coupon),
     ENGAGEMENT "Automations" (mint, alarm clock), RETENTION "Win-back" (light green, medal). Each has a small
     uppercase label, 3D icon top-right, serif title, one stats line, a chip and an arrow; the whole card
     links to that section.
   - Row 4: "Recent campaigns" list (left) and "Live" activity feed with a green "Streaming" dot (right).
2. Campaigns: mango summary band (campaigns sent, delivered, avg click rate, attributed revenue); pill tabs
   All/Sent/Scheduled/Drafts with counts + search; table rows with icon tile, title + message preview,
   audience chip, sent date, delivered (serif), clicks, CTR, "Sent ✓" chip.
3. New campaign: left white card with 4 numbered steps (coloured number circles): 01 template chips with
   small 3D icons, 02 message (Regular/Flash radio cards, title 0/50, message 0/120, link, discount code,
   image upload, buttons), 03 audience grid of segment tiles with live counts, 04 send now / schedule
   (+ flash end time in mango tint). Right: sticky "Live *preview.*" — mint stage with a white phone mockup,
   lock-screen time, notification card; OS switch Android/Windows/Mac/iOS; summary card with audience,
   recipients, delivery and a full-width green "Send to N subscribers" button.
4. Automations: mint band (running x of 7, sent this month, clicks, carts recovered) + "Engine ran 2 min ago"
   chip; 3-column cards: 3D icon tile, name + On/Off chip, description, trigger → action chips, 3 stats on a
   light inset (sent 30d, clicks, click rate), toggle, Edit (outline) or Set up (green). Off cards faded.
   Dashed "Shipping updates — Coming soon" card.
5. Popups: two toggle cards (Subscribe popup on, Lead popup off); left: design gallery (8 thumbnails, active
   one with green ring), content fields, Look/Timing/After "Later" rows; right: sticky live store preview
   (browser frame, product grid, popup bottom-right with mint header, phone icon, green "Allow
   notifications", "Powered by Retner").
6. Subscribers: mint band; growth area chart + "By browser" bars; paginated table with Active/Unsubscribed chips.
7. Segments: behaviour segment cards in job colours (icon, name, description, big count, % of all, thin bar,
   white "Send" pill) + a browser/device list.
8. Contacts: peach band; mango notice "No phone numbers or emails yet" with "Turn on Lead popup" (ink button);
   tabs + search; table with consent chips (Push active in mint, WhatsApp/SMS/Email greyed).
9. Analytics: tabs Overview/Cart recovery/Live; 4 white KPI cards with icon tiles; "Notifications *sent.*"
   bar chart; "Cart *recovery.*" funnel (tracked, reminded, clicked, recovered, revenue in blush cell);
   Automations table; Live feed.
10. Plan & billing: coral trial hero ("Unlimited, *until 11 Dec.*" with cream italic, progress bar, medal
    icon); "This *month.*" usage list; 4 plan cards with green ticks, Growth highlighted in mint with a green
    border and an "After trial" chip.
11. Settings: settings sub-nav (Store, Login & security, Notification defaults, Team, Billing); rows with
    label + description left and field right; "Save changes" green, "Discard" outline.

MOBILE (<900px)
Sidebar becomes a slide-out drawer (hamburger in the top bar). Floating dark ink pill bottom bar with 5 round
buttons: Overview, Campaigns, a larger coral "+" (new campaign), Audience, More. All grids stack to 1–2
columns, tables become stacked rows, the journey string becomes a 2-column grid of circles, summary bands
become 2×2, buttons in page headers go full width. No horizontal scrolling anywhere.

==================================================
RULES
==================================================
- Match the screenshots in screens/desktop and screens/mobile as closely as possible.
- Keep ALL existing features, routes, API calls, state and business logic. Change only the UI layer.
- Use the project's existing framework and component patterns; rebuild the prototype as real components
  (don't paste its vanilla JS string templates into production).
- Add the tokens from tokens/; load Newsreader + Geist from prototype/assets/fonts; copy the 3D icons into
  the app's public/static assets.
- Every number comes from real API data with one time window per card (default last 30 days); percentages
  use the same cohort; show "—" for no data and "Not attributed yet" instead of an unreliable ₹0 revenue.
  Never hard-code the prototype's sample numbers.
- Logo text is "Retner" (fix the old "Renter" typo).

==================================================
PLAN OF WORK
==================================================
1. Show me a short plan mapping each existing page/component to the new design. Wait for my OK.
2. Build the shared layer: tokens, fonts, sidebar, top bar, command palette, buttons, chips, cards,
   summary band, list row, icon tile, charts.
3. Rebuild pages in this order: Overview, Campaigns, New campaign, Automations, Analytics, Subscribers,
   Segments, Contacts, Popups, Plan & billing, Settings.
4. After each page, run the app, screenshot it at 1440px and 390px, compare with screens/, fix differences.
5. Finish with a mobile overflow check and a console-error check.
```
