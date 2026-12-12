# Cooee (letscooee.com) vs Retner SmartPush: gap analysis

Research date: 7 Dec 2026. Sources: Cooee's Shopify listing and its reviews, letscooee.com (home, product benefits, pricing, compare pages, blogs) and about 35 docs.letscooee.com articles. Every figure is a Cooee or reviewer claim; none was checked independently.

## Who they are

- **What they sell:** an AI on-site personalisation and CRO platform for Shopify. In their words, it "reads each visitor's buying intent in realtime & personalises their journey, homepage to cart".
- **Scale and funding:** "300+ Shopify brands", based in Cambridge (UK), £300k pre-seed in 2022.
- **Pricing:**
  - Free: audit, MCP, UTM insights
  - Starter: $249/mo (50k visitors)
  - Scale: $599/mo (200k visitors)
  - Growth: $1,199/mo (500k visitors), with a dedicated CRO manager
- **Reviews:** 4.9 from 71 reviews, mostly Indian brands. Praise centres on the managed service ("a full CRO team without hiring one") and the breadth of A/B tests. The only complaints: components could be more flexible, and A/B metrics could be wider.

## What they have

- **On-site surfaces:**
  - smart popups, cart embeds, page embeds
  - announcement bars (countdown, dynamic discounts, GIFs; top or bottom, under Add to Cart, between sections; offers by UTM)
  - several cart widgets, sticky cart and cart drawer, progress bar
  - free gift and free shipping, warranties and add-ons, volume and tiered discounts, subscription upgrades
  - upsells on product, cart, checkout (Shopify Plus) and thank-you pages
  - bundles, including build-your-own
  - shoppable videos, collection filter widget
  - social proof and reviews, countdown timers
  - live chat, AI-generated visuals
  - drag-and-drop editor, template variables (product, cart, discount, `amount_left`)
- **Targeting:**
  - Intent levels none / low / medium / high, from "over 200 real-time behaviours" (an older blog says 40+). The method is undisclosed.
  - Playbook by intent: low intent gets nurture, medium gets guided to top products, high gets barriers removed with discounts or free shipping.
  - Traffic source, UTM, Meta or email traffic, abandoned carts, high-AOV customers, new, returning and repeat non-purchasers.
  - **Not documented:** trigger types, frequency caps, scheduling, device rules.
- **Recommendations:**
  - Product sources: Best Seller (by quantity or revenue over 3, 7 or 30 days), New Arrivals, Recently Viewed, Similar, Personalised, Past Order, Collection, Metafield.
  - Rules on tags, vendor, and price within ±% of the viewed product.
  - The personalised source takes eight weighted signals.
  - Dynamic coupons are on the Scale plan; AI copy (OpenAI) is on every plan.
- **Experiments:**
  - campaign A/B, split-exclusion, holdout groups
  - theme, template and split-URL tests; price tests
  - Reports show conversion-rate and revenue-per-visitor lift with significance (z-test, p < 0.05), refreshed hourly, with sticky bucketing and bot exclusion.
- **Analytics:**
  - impact report: incremental revenue, shown vs holdout
  - landing-page funnel by UTM, device and intent
  - campaign and product reports
  - Credited orders are tagged in Shopify ("Cooee Intent Powered", "Cooee Campaign #N").
- **Integrations:** GA, Klaviyo, Meta, MS Clarity and WhatsApp are listed, with no setup docs. There is an MCP connector for Claude and ChatGPT, free. Their MCP says customer segments are "not available yet".
- **Privacy:** GDPR is claimed. Nothing on consent, DPDP or retention.

## Gap table

| Cooee feature | Us | Value for Indian D2C | Effort |
| --- | --- | --- | --- |
| Behaviour-triggered popups | Planned | High | M |
| Real-time intent score (low/med/high) | Planned | High | L |
| Holdout + lift / incremental revenue report | Planned (holdout only) | High | M |
| Campaign A/B and split-exclusion | Planned | High | M |
| Announcement bar with countdown and UTM offers | No | High | S |
| Free-shipping / gift progress bar | No | High | S |
| Cart drawer upsell / cross-sell | No | High | L |
| Product recommendation sources | No | High | L |
| UTM / traffic-source targeting | Planned | High | S |
| Landing-page funnel by UTM, device, intent | No | Med | M |
| Order tagging for attribution | No | Med | S |
| Unique coupons in every on-site campaign | Partial (lead popup) | Med | S |
| Social proof nudges | No | Med | M |
| Bundles | No | Med | L |
| Theme / template / split-URL / price tests | No | Low–Med | L |
| Shoppable videos | No | Med | L |
| Checkout / thank-you upsell | No | Med | M |
| AI copy suggestions | No | Med | S |
| MCP connector | No | Med | M |
| Managed CRO service | No | High (sales) | n/a |

## Top 10 to add, in priority order

1. **Behaviour-triggered campaigns with an intent score.** This is Cooee's core claim, and our planned spec is more explicit than anything they publish.
2. **Holdout plus a lift and significance report.** It proves incremental revenue, the number Cooee sells on.
3. **Announcement bar** with countdown and UTM offers. Small to build and very visible during sales.
4. **Free-shipping / gift progress bar.** A direct AOV lever.
5. **Campaign A/B and split-exclusion tests.**
6. **Rule-based product sources** (best seller, recently viewed, similar). One engine can feed popups, push and webhooks.
7. **Cart drawer upsell widget.**
8. **Order tagging plus a landing-page / UTM funnel report.**
9. **Unique coupons in every campaign, plus AI copy suggestions.**
10. **MCP / AI-assistant read connector.**

## Where we are ahead

- **Owned retention channel.** We have web push plus automations: welcome, abandoned cart, browse abandonment, win-back, price drop, back in stock. Cooee's recovery is in-session only; their Durex case study mentions "no email or retargeting follow-up".
- **Gamified lead capture.** Spin wheel, scratch card, server-side prize pick and reward budget. No Cooee source mentions any of these.
- **Consent and compliance.** Per-channel consent, an append-only proof log, a withdraw page and DPDP coverage. Cooee documents none of these.
- **Profiles and segments.** We have merged contacts with devices, orders and consent history. Cooee's MCP says segments are not available yet.
- **Outbound data.** Signed webhooks for lead, consent, abandonment and order events to WhatsApp, SMS and email tools.
- **Self-serve.** Cooee relies on managed steps ("Ask your Cooee contact to run generation").

## Not verified

- Cooee's trigger types, frequency, scheduling, device rules and audience-filter fields.
- How intent is computed.
- How the dynamic coupons work.
- Whether a form or email-capture popup exists (a `form.*` variable hints at one).
- What the integrations actually do.
- The attribution window.
- The word "paints" appears in no Cooee source. It may refer to "page embeds" or in-page placements.
