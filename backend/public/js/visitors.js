/* Retner visitors: Visitor overview, Live activity, Personas, High intent and Identified users.
 * RetnerVisitors.mount(el, { api, tab, onLocked, toast })   tab: overview | live | personas | intent | identified
 * Numbers come from /my-store/visitors/overview|live|personas|high-intent|identified
 * (visitor-insights.js and persona-store.js on the server). Rendering uses /app/ui.js (window.RUI).
 */
(function () {
  'use strict';

  var S = {
    el: null, api: null, tab: 'overview', onLocked: null, toast: null, timer: null, seq: 0, searchTimer: null,
    ov: { days: 7, data: null, type: 'all', who: 'all', metric: 'events' },
    live: { minutes: 30, on: true, data: null, sel: null, detail: null },
    personas: { days: 7, data: null, tag: null, offset: 0, limit: 25, open: null, detail: null },
    intent: { days: 7, from: '', to: '', sort: 'recent', q: '', offset: 0, limit: 50, data: null, open: null },
    identified: { days: 30, from: '', to: '', sort: 'recent', q: '', offset: 0, limit: 50, data: null, open: null },
  };
  var TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();
  var U = function () { return window.RUI; };

  // tab -> [view name in the dashboard router, tab label, page title, page text]
  var PAGES = {
    overview: ['visitors', 'Overview', 'Visitors', 'Everyone who came to your store, how many we could identify and what they did · times in ' + TZ + '.'],
    live: ['live', 'Live activity', 'Live activity', 'Who is on your store right now and what they are looking at.'],
    personas: ['personas', 'Personas', 'Shopper personas', 'What each visitor’s behaviour says about them: what holds them back, how they shop and why they left.'],
    intent: ['intent', 'High intent', 'High-intent users', 'Known contacts who added to cart or went into checkout and have not ordered yet.'],
    identified: ['identified', 'Identified users', 'Identified users', 'Visitors we could put a phone or email to: at a popup, at checkout, on login or with an order.'],
  };
  var ORDER = ['overview', 'live', 'personas', 'intent', 'identified'];

  // type -> [label, 3D icon, tint]
  var EV = {
    page_viewed: ['Viewed a page', 'bottle', 'ti'], product_viewed: ['Viewed a product', 'bottle', 'tg'], collection_viewed: ['Viewed a collection', 'bottle', 'tg'],
    searched: ['Searched the store', 'chart', 'ti'], added_to_cart: ['Added to cart', 'bag', 'tp'], removed_from_cart: ['Removed from cart', 'bag', 'ti'],
    cart_viewed: ['Viewed the cart', 'bag', 'tp'], checkout_started: ['Started checkout', 'cash', 'tm'], contact_entered: ['Entered contact details', 'cash', 'tm'],
    address_entered: ['Entered the address', 'scooter', 'tm'], payment_selected: ['Chose a payment method', 'cash', 'tm'], order_placed: ['Placed an order', 'coins', 'tg'],
    checkout_closed: ['Left checkout', 'cash', 'ti'], popup_shown: ['Saw a popup', 'ticket', 'ti'], popup_closed: ['Closed a popup', 'ticket', 'ti'],
    popup_submitted: ['Submitted a popup', 'ticket', 'tm'], push_prompted: ['Saw the notification prompt', 'phone', 'ti'], push_subscribed: ['Subscribed to notifications', 'phone', 'tg'],
    push_clicked: ['Clicked a notification', 'plane', 'tg'], customer_logged_in: ['Logged in', 'medal', 'tg'],
    page_engaged: ['Spent time on a page', 'alarm', 'ti'], signal: ['Did something on the page', 'chart', 'tm'],
  };
  // signal.kind -> what the shopper did
  var SIGNAL = {
    reviews_read: 'Read the reviews', review_interaction: 'Dug through the reviews', size_chart_opened: 'Opened the size chart', shipping_info_opened: 'Opened the delivery details',
    returns_info_opened: 'Opened the return details', payment_info_opened: 'Opened the payment options', offers_opened: 'Opened the offers', info_opened: 'Opened product details',
    pincode_checked: 'Checked delivery to a pincode', coupon_tried: 'Tried a coupon code', variant_switched: 'Kept changing the option', quantity_raised: 'Raised the quantity',
    gallery_browsed: 'Went through the photos', video_played: 'Watched the product video', sold_out_seen: 'Found it sold out', notify_me_clicked: 'Asked to be told when it is back',
    chat_opened: 'Opened the chat', contact_tapped: 'Tapped a contact link', social_checked: 'Went to the brand’s social page', wishlist_added: 'Saved for later', exit_intent: 'Was about to leave',
    text_copied: 'Copied text', rage_click: 'Clicked again and again', search_no_results: 'Search found nothing', buy_now_clicked: 'Clicked Buy now', gift_option_used: 'Used the gift option', compare_used: 'Used the compare tool',
    went_idle: 'Went quiet for 30 seconds', scrolled_up_fast: 'Flicked back to the top (about to leave)', coupon_failed: 'A coupon code did not work', pincode_unserviceable: 'Pincode is not served',
    dead_click: 'Clicked something that did nothing', slow_page: 'The page was slow to load', cart_emptied: 'Emptied the cart', checkout_returned: 'Came back from checkout',
  };
  // popup_shown / popup_closed / popup_submitted: which popup it was
  var POPUP_NAME = { push: 'Notification popup', lead: 'Lead popup', login: 'Shopper login' };
  var CONCERN_NAME = { discount: 'Wants a discount', delivery: 'Worried about delivery', trust: 'Needs proof to trust', stock: 'Wanted item is sold out', cart_exit: 'Leaving with items in the cart',
    returns: 'Worried about returns', size: 'Unsure about size', option: 'Cannot pick an option', payment: 'Payment hesitation', info: 'Needs product information', help: 'Looking for help',
    not_found: 'Could not find it', compare: 'Comparing options', bulk: 'Bulk buyer' };
  function popupName(p) { return p.popup === 'smart' ? 'Smart popup: ' + (CONCERN_NAME[p.concern] || cap(String(p.concern || '').replace(/_/g, ' '))) : POPUP_NAME[p.popup] || ''; }
  var INFO_TOPIC = { ingredients: 'Ingredients', how_to_use: 'How to use', specs: 'Specifications', description: 'Description', faq: 'FAQs', benefits: 'Benefits', materials: 'Materials and care', nutrition: 'Nutrition facts', compatibility: 'Compatibility', dimensions: 'Dimensions', certification: 'Certificates' };
  var EV_PLURAL = {
    page_viewed: 'Page views', product_viewed: 'Product views', collection_viewed: 'Collection views', searched: 'Searches', added_to_cart: 'Add to cart', removed_from_cart: 'Removed from cart',
    cart_viewed: 'Cart views', checkout_started: 'Checkouts started', contact_entered: 'Contact entered', address_entered: 'Address entered', payment_selected: 'Payment selected',
    order_placed: 'Orders placed', checkout_closed: 'Checkouts left', popup_shown: 'Popups shown', popup_closed: 'Popups closed', popup_submitted: 'Popups submitted',
    push_prompted: 'Notification prompts', push_subscribed: 'Notification subscribers', push_clicked: 'Notification clicks', customer_logged_in: 'Logins',
    page_engaged: 'Time-on-page reports', signal: 'Micro-behaviours',
  };
  var METHOD = { popup_lead: 'Lead popup', whatsapp_optin: 'WhatsApp opt-in', checkout_contact: 'Checkout', customer_login: 'Login', otp_login: 'OTP login', order: 'Order', returning_browser: 'Same browser came back', other: 'Other' };
  // stage -> [label, chip tone]
  var STAGE = { cart: ['Added to cart', 'data'], checkout: ['Started checkout', 'warn'], details: ['Entered details', 'cv'], payment: ['Reached payment', 'rec'] };
  var DEVICE_ICON = { mobile: 'fa-solid fa-mobile-screen-button', tablet: 'fa-solid fa-tablet-screen-button', desktop: 'fa-solid fa-desktop' };
  var OS_ICON = { iOS: 'fa-brands fa-apple', macOS: 'fa-brands fa-apple', Android: 'fa-brands fa-android', Windows: 'fa-brands fa-windows', Linux: 'fa-brands fa-linux', ChromeOS: 'fa-brands fa-chrome' };
  var BROWSER_ICON = { Chrome: 'fa-brands fa-chrome', Safari: 'fa-brands fa-safari', Firefox: 'fa-brands fa-firefox-browser', Edge: 'fa-brands fa-edge', Opera: 'fa-brands fa-opera', Instagram: 'fa-brands fa-instagram', Facebook: 'fa-brands fa-facebook' };

  // ------------------------------------------------------------- helpers
  function esc(v) { return U().esc(v); }
  function num(n) { return Number(n || 0).toLocaleString('en-IN'); }
  function money(n, cur) {
    try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR', maximumFractionDigits: 0 }).format(Number(n) || 0); }
    catch (e) { return num(Math.round(Number(n) || 0)); }
  }
  function ago(iso) {
    if (!iso) return '—';
    var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    if (s < 7 * 86400) return Math.round(s / 86400) + ' d ago';
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }
  function fullTime(iso) { return iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : ''; }
  function dateShort(iso) { return iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; }
  function evLabel(type, kind) { return (type === 'signal' && kind && SIGNAL[kind]) || (EV[type] && EV[type][0]) || cap(String(type || '').replace(/^custom_/, '').replace(/_/g, ' ')); }
  function evPlural(type) { return EV_PLURAL[type] || cap(String(type || '').replace(/^custom_/, '').replace(/_/g, ' ')); }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function sourceName(s) { return !s || s === 'direct' ? 'Direct' : s; }
  function safeUrl(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : ''; }
  function pathOf(u) { return String(u || '').replace(/^https?:\/\/[^/]+/i, '').split('?')[0] || '/'; }
  function initials(name) { var p = String(name || '').trim().split(/\s+/); return ((p[0] || '').charAt(0) + (p.length > 1 ? p[p.length - 1].charAt(0) : '')).toUpperCase(); }
  function loading(n) { return '<div style="padding:8px 0">' + U().skelRows(n || 4) + '</div>'; }
  function errorBox(text) { return U().empty('', esc(text), 'Check your connection and try again.', '<button class="btn sm o" data-act="refresh">Try again</button>'); }
  // The four pages keep their markup while hidden, so ids are looked up inside the mounted page only.
  function byId(id) { return S.el ? S.el.querySelector('#' + id) : null; }
  function stopTimer() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }
  function visible() { return S.el && document.body.contains(S.el) && S.el.closest('.view.on'); }
  function seg(items, active, act, label) {
    return '<div class="seg" role="group" aria-label="' + label + '">' + items.map(function (x) {
      return '<button type="button" data-act="' + act + '" data-v="' + x[0] + '" class="' + (String(active) === String(x[0]) ? 'on' : '') + '">' + x[1] + '</button>';
    }).join('') + '</div>';
  }
  function select(act, items, active, label) {
    return '<select data-act="' + act + '" aria-label="' + label + '">' + items.map(function (x) {
      return '<option value="' + esc(x[0]) + '"' + (String(active) === String(x[0]) ? ' selected' : '') + '>' + esc(x[1]) + '</option>';
    }).join('') + '</select>';
  }
  function refreshBtn() { return '<button class="btn sm o" type="button" data-act="refresh">' + U().i('refresh', 14) + 'Refresh</button>'; }
  function shell(right, body) {
    var p = PAGES[S.tab];
    return '<div class="hello"><div><h1>' + p[2] + '</h1><p>' + esc(p[3]) + '</p></div>' + (right ? '<div class="r">' + right + '</div>' : '') + '</div>' +
      '<div class="seg" role="tablist" aria-label="Visitor pages" style="margin-bottom:18px">' + ORDER.map(function (t) {
        return '<button type="button" role="tab" aria-selected="' + (S.tab === t) + '" data-view="' + PAGES[t][0] + '" class="' + (S.tab === t ? 'on' : '') + '">' + PAGES[t][1] + '</button>';
      }).join('') + '</div>' + body;
  }
  function kpi(icon, tint, label, value, sub) {
    return '<div class="card kpi"><div class="h">' + U().tile(icon, tint, 36, 'sm') + label + '</div><div class="n num">' + value + '</div><div class="s">' + sub + '</div></div>';
  }
  function lockNote(d) {
    if (!d || d.contacts_unlocked !== false) return '';
    return '<div class="lock-inline"><span class="ic">' + U().i('lock', 18) + '</span><div><b>Phone numbers, emails and export are part of Growth ($29/month)</b>' +
      '<p>You can see who is here and what they did; the phone and email values and the CSV download unlock when you upgrade.</p><button class="btn sm k" type="button" data-view="plan">See plans</button></div></div>';
  }
  function consentChips(c) {
    var on = [['WhatsApp', c.whatsapp_consent], ['SMS', c.sms_consent], ['Email', c.email_consent], ['Push', c.push_consent]].filter(function (x) { return x[1]; });
    return on.length ? '<span class="consent">' + on.map(function (x) { return U().chip(x[0], 'cv sm'); }).join('') + '</span>' : '<small class="muted">No consent yet</small>';
  }
  function deviceLine(v) {
    var bits = [];
    if (v.device) bits.push('<i class="' + (DEVICE_ICON[v.device] || 'fa-solid fa-display') + '" aria-hidden="true"></i> ' + esc(cap(v.device)));
    if (v.os && v.os !== 'Other') bits.push((OS_ICON[v.os] ? '<i class="' + OS_ICON[v.os] + '" aria-hidden="true"></i> ' : '') + esc(v.os));
    if (v.browser && v.browser !== 'Other') bits.push((BROWSER_ICON[v.browser] ? '<i class="' + BROWSER_ICON[v.browser] + '" aria-hidden="true"></i> ' : '') + esc(v.browser));
    return bits.length ? '<span class="vz-dev">' + bits.join('<em>·</em>') + '</span>' : '<span class="muted">Unknown device</span>';
  }
  // Icons only, for table cells (the names are in the tooltip and for screen readers).
  function deviceIcons(v) {
    var names = [v.device ? cap(v.device) : '', v.os && v.os !== 'Other' ? v.os : '', v.browser && v.browser !== 'Other' ? v.browser : ''].filter(Boolean);
    if (!names.length) return '<span class="muted">—</span>';
    var icons = [DEVICE_ICON[v.device], OS_ICON[v.os], BROWSER_ICON[v.browser]].filter(Boolean).map(function (c) { return '<i class="' + c + '" aria-hidden="true"></i>'; }).join('');
    return '<span class="vz-dev ic" title="' + esc(names.join(' · ')) + '">' + icons + '<span class="sr-only">' + esc(names.join(', ')) + '</span></span>';
  }
  function contactCell(u) {
    var a = u.phone || u.email || '—', b = u.phone && u.email ? u.email : '';
    return '<span class="vz-two"><span>' + esc(a) + '</span>' + (b ? '<small>' + esc(b) + '</small>' : '') + '</span>';
  }
  function rangeText(r) {
    if (!r) return '';
    if (r.all) return 'all time';
    if (r.from === r.to) return U().dayLabel(r.from);
    return U().dayLabel(r.from) + ' – ' + U().dayLabel(r.to);
  }

  // ------------------------------------------------------------- activity timeline
  function eventItem(e) {
    var p = e.props || {}, m = EV[e.type] || ['', 'bottle', 'ti'];
    var url = safeUrl(e.page_url), body = '';
    var price = p.price !== undefined && p.price !== null ? money(p.price, p.currency) : '';
    if (p.title && /^(product_viewed|added_to_cart|removed_from_cart)$/.test(e.type)) {
      var img = safeUrl(p.image) ? '<img src="' + esc(p.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : U().tile('bottle', 'ti', 44);
      var meta = [price, p.quantity ? 'Qty ' + num(p.quantity) : '', p.cart_value !== undefined && p.cart_value !== null ? 'Cart ' + money(p.cart_value, p.currency) : ''].filter(Boolean).join(' · ');
      var inner = img + '<span><b>' + esc(String(p.title).slice(0, 90)) + '</b><small>' + esc(meta) + (url ? (meta ? ' · ' : '') + '<span class="go">View on store ' + U().i('ext', 11) + '</span>' : '') + '</small></span>';
      body = url ? '<a class="vz-prod" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + inner + '</a>' : '<div class="vz-prod">' + inner + '</div>';
    } else if (e.type === 'page_engaged') {
      var eb = [durText(p.active_ms) + ' active'];
      if (p.scroll_pct) eb.push('scrolled ' + Math.round(p.scroll_pct) + '%');
      var sec = p.sections && typeof p.sections === 'object' ? Object.keys(p.sections).filter(function (k) { return Number(p.sections[k]) >= 3000; }).sort(function (a, b) { return p.sections[b] - p.sections[a]; }).slice(0, 3) : [];
      sec.forEach(function (k) { eb.push(esc((INFO_TOPIC[k] || cap(k)).toLowerCase()) + ' ' + durText(p.sections[k])); });
      body = '<small>' + eb.join(' · ') + (url ? ' · <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(pathOf(url).slice(0, 50)) + '</a>' : '') + '</small>';
    } else if (e.type === 'signal') {
      var sb = [];
      if (p.kind === 'info_opened' && p.topic) sb.push(esc(INFO_TOPIC[p.topic] || p.label || 'Details'));
      if (p.kind === 'variant_switched' && p.count) sb.push(num(p.count) + ' times' + (p.option ? ' (' + esc(String(p.option).slice(0, 20)) + ')' : ''));
      if (p.kind === 'quantity_raised' && p.quantity) sb.push('to ' + num(p.quantity));
      if (p.kind === 'search_no_results' && p.query) sb.push('“' + esc(String(p.query).slice(0, 60)) + '”');
      if (p.kind === 'reviews_read' && p.seconds) sb.push(num(p.seconds) + 's so far');
      if (p.title) sb.push(esc(String(p.title).slice(0, 70)));
      else if (url) sb.push('<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(pathOf(url).slice(0, 60)) + '</a>');
      body = sb.length ? '<small>' + sb.join(' · ') + '</small>' : '';
    } else {
      var bits = [];
      if (/^popup_/.test(e.type) && p.popup && popupName(p)) bits.push(esc(popupName(p)));
      if (p.query) bits.push('“' + esc(String(p.query).slice(0, 80)) + '”');
      if (p.title && !p.query) bits.push(esc(String(p.title).slice(0, 90)));
      else if (p.handle) bits.push(esc(p.handle));
      if (p.cart_value !== undefined && p.cart_value !== null) bits.push('Cart ' + esc(money(p.cart_value, p.currency)) + (p.item_count ? ' · ' + num(p.item_count) + ' item' + (Number(p.item_count) === 1 ? '' : 's') : ''));
      if (p.value !== undefined && p.value !== null && e.type === 'order_placed') bits.push(esc(money(p.value, p.currency)));
      if (p.provider) bits.push(esc(cap(String(p.provider))));
      if (!bits.length && url) bits.push('<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(pathOf(url).slice(0, 70)) + '</a>');
      body = bits.length ? '<small>' + bits.join(' · ') + '</small>' : '';
    }
    return '<li>' + U().tile(m[1], m[2], 34, 'sm') + '<div class="b"><b>' + esc(evLabel(e.type, p.kind)) + '</b>' + body + '</div><time title="' + esc(fullTime(e.ts)) + '">' + esc(U().shortAgo(e.ts)) + '</time></li>';
  }
  function timeline(events) {
    if (!events) return loading(3);
    if (events.error) return U().empty('', 'Could not load the activity', 'Try again in a moment.');
    if (!events.length) return U().empty('bottle', 'No activity kept', 'Events of visitors we do not know are kept for 90 days; a known contact keeps theirs.');
    return '<ul class="vz-tl">' + events.map(eventItem).join('') + '</ul>';
  }

  // ------------------------------------------------------------- overview
  function seriesOf(d, st) {
    var s = (d.series || {})[st.type] || {};
    var zero = d.days.map(function () { return 0; });
    var a = (s.identified || {})[st.metric] || zero, b = (s.anonymous || {})[st.metric] || zero;
    if (st.who === 'identified') return a;
    if (st.who === 'anonymous') return b;
    return a.map(function (x, i) { return x + b[i]; });
  }
  function totalOf(d, st) {
    var ev = st.metric === 'events', row;
    if (st.type === 'all') {
      if (ev) row = { all: d.events, identified: sum(((d.series.all || {}).identified || {}).events), anonymous: sum(((d.series.all || {}).anonymous || {}).events) };
      else row = { all: d.visitors, identified: d.identified, anonymous: d.anonymous };
    } else {
      var t = (d.types || []).filter(function (x) { return x.type === st.type; })[0] || {};
      row = ev ? { all: t.events, identified: t.identified_events, anonymous: t.anonymous_events } : { all: t.users, identified: t.identified_users, anonymous: t.anonymous_users };
    }
    return Number(row[st.who]) || 0;
  }
  function sum(a) { return (a || []).reduce(function (s, x) { return s + (Number(x) || 0); }, 0); }
  function shareRows(map, total, name) {
    var keys = Object.keys(map).sort(function (a, b) { return map[b] - map[a]; });
    return keys.map(function (k) {
      var pct = total ? Math.round((map[k] / total) * 100) : 0;
      return '<li><span>' + esc(name(k)) + '</span><b>' + num(map[k]) + ' <span class="muted" style="font-weight:400">' + pct + '%</span></b></li>';
    }).join('');
  }
  function renderOverview() {
    var st = S.ov, d = st.data;
    var right = seg([[7, '7 days'], [30, '30 days'], [60, '60 days'], [90, '90 days']], st.days, 'days', 'Period') + refreshBtn();
    if (!d) {
      S.el.innerHTML = shell(right, '<div class="grid g4">' + [1, 2, 3, 4].map(function () { return '<div class="card kpi"><span class="skel">Loading data</span><div class="n"><span class="skel">0000</span></div><span class="skel">loading</span></div>'; }).join('') + '</div><section class="card mt">' + loading(4) + '</section>');
      return;
    }
    if (d.error) { S.el.innerHTML = shell(right, '<div class="card">' + errorBox(d.error) + '</div>'); return; }
    var c = d.contacts || {}, hi = d.high_intent || {};
    var consentBits = [['WhatsApp', c.whatsapp], ['SMS', c.sms], ['Email', c.email], ['Push', c.push]].filter(function (x) { return x[1]; }).map(function (x) { return x[0] + ' ' + num(x[1]); });
    var kpis = '<div class="grid g4">' +
      kpi('phone', 'tg', 'Total unique visitors', num(d.visitors), d.visitors ? num(d.identified) + ' identified (' + d.identified_pct + '%) · ' + num(d.anonymous) + ' anonymous' : 'No visitors in this period yet') +
      kpi('medal', 'tg', 'Identified contacts', num(c.total), 'Phone ' + num(c.with_phone) + ' · Email ' + num(c.with_email)) +
      kpi('ticket', 'tm', 'Consented contacts', num(c.consented), consentBits.length ? consentBits.join(' · ') : 'Agreed to WhatsApp, SMS, email or push') +
      kpi('bag', 'tp', 'High-intent users', num(hi.users), hi.users ? 'Open carts worth ' + money(hi.cart_value, hi.currency) + ' · <button class="link" type="button" data-view="intent">See them</button>' : 'Known contacts with an open cart') + '</div>';

    var types = [['all', 'All events']].concat((d.types || []).map(function (t) { return [t.type, evPlural(t.type)]; }));
    if (!types.some(function (t) { return t[0] === st.type; })) st.type = 'all';
    var vals = seriesOf(d, st);
    var rows = d.days.map(function (day, i) { return { label: U().dayLabel(day), value: vals[i] || 0, day: day }; });
    var total = totalOf(d, st);
    var what = st.metric === 'events' ? (total === 1 ? 'event' : 'events') : (total === 1 ? 'unique visitor' : 'unique visitors');
    var chart = '<section class="card mt"><div class="hd"><div><h3>Event <em>metrics.</em></h3><p>Daily · ' + esc(rangeText(d.range)) + ' · ' + num(total) + ' ' + what +
      (st.who !== 'all' ? ' · ' + st.who + ' only' : '') + '</p></div><div class="r feed-tools">' +
      select('type', types, st.type, 'Event type') +
      select('who', [['all', 'All users'], ['identified', 'Identified'], ['anonymous', 'Anonymous']], st.who, 'User type') +
      select('metric', [['events', 'Event count'], ['users', 'Unique users']], st.metric, 'Metric') + '</div></div>' +
      U().bars(rows, { h: 230, emptyText: d.events ? 'Nothing matches these filters in this period.' : 'No storefront events in this period yet.' }) + U().axis(rows.map(function (r) { return r.label; })) + '</section>';

    var table = (d.types || []).length ? '<div class="vz-scroll"><table class="tbl vz-tbl"><thead><tr><th>Event</th><th class="r">Events</th><th class="r">Unique visitors</th><th class="r">Identified</th><th class="r">Anonymous</th></tr></thead><tbody>' +
      d.types.map(function (t) {
        return '<tr class="click" tabindex="0" role="button" data-act="picktype" data-v="' + esc(t.type) + '" aria-label="Chart ' + esc(evPlural(t.type)) + '"><td><b style="font-weight:500">' + esc(evPlural(t.type)) + '</b></td><td class="r" data-l="Events">' + num(t.events) + '</td><td class="r" data-l="Unique visitors">' + num(t.users) +
          '</td><td class="r" data-l="Identified">' + num(t.identified_users) + '</td><td class="r" data-l="Anonymous">' + num(t.anonymous_users) + '</td></tr>';
      }).join('') + '</tbody></table></div>'
      : U().empty('bottle', 'No visitors tracked yet', 'Turn on the “Push Notification Popup” app embed in your theme. Visitors show up here from their first page view.');
    var byType = '<section class="card clip"><div class="hd"><div><h3>What visitors <em>did.</em></h3><p>Identified and anonymous are unique visitors · click a row to chart it</p></div></div>' + table + '</section>';

    var devTotal = sum(Object.keys(d.devices || {}).map(function (k) { return d.devices[k]; }));
    var srcMap = {}; (d.sources || []).forEach(function (s) { srcMap[s.source] = s.visitors; });
    var side = '<section class="card"><div class="hd"><div><h3>Who they <em>are.</em></h3><p>' + num(d.newly_identified) + ' identified in this period</p></div></div><div class="vz-side">' +
      '<h4>How we identified them</h4><ul class="cd-list">' + (shareRows(d.by_method || {}, d.newly_identified, function (k) { return METHOD[k] || k; }) || '<li class="muted">No one identified in this period yet.</li>') + '</ul>' +
      '<h4>Device</h4><ul class="cd-list">' + (shareRows(d.devices || {}, devTotal, cap) || '<li class="muted">No visitors yet.</li>') + '</ul>' +
      '<h4>Where they came from</h4><ul class="cd-list">' + (shareRows(srcMap, devTotal, sourceName) || '<li class="muted">No visitors yet.</li>') + '</ul></div></section>';

    S.el.innerHTML = shell(right, kpis + chart + '<div class="grid g-a mt">' + byType + side + '</div>');
  }
  function loadOverview(fresh) {
    var st = S.ov, k = ++S.seq;
    if (!fresh || !st.data || st.data.error) { st.data = null; renderOverview(); }
    S.api('/my-store/visitors/overview?days=' + st.days + '&tz=' + encodeURIComponent(TZ) + (fresh ? '&fresh=1' : '')).then(function (r) {
      if (k !== S.seq || S.tab !== 'overview') return;
      st.data = r.ok && r.data.success ? r.data : { error: (r.data && r.data.error) || 'Could not load visitors.' };
      renderOverview();
    });
  }

  // ------------------------------------------------------------- live
  function visitorName(v) { return v.contact ? (v.contact.name || v.contact.phone || v.contact.email || 'Contact #' + v.contact.id) : 'Visitor ' + String(v.vid).slice(0, 8); }
  function lastLine(e) {
    if (!e) return '';
    var what = e.title || (e.cart_value !== null && e.cart_value !== undefined ? money(e.cart_value, e.currency) : '') || (e.page_url ? pathOf(e.page_url) : '');
    if (e.type === 'page_engaged' && e.active_ms !== null && e.active_ms !== undefined) what = durText(e.active_ms) + ' on ' + (e.page_url ? pathOf(e.page_url) : 'a page');
    return esc(evLabel(e.type, e.kind)) + (what ? ' · ' + esc(String(what).slice(0, 60)) : '');
  }
  function liveRow(v) {
    var st = S.live, name = visitorName(v);
    var av = v.contact && v.contact.name ? esc(initials(v.contact.name)) : U().i(v.identified ? 'card' : 'users', 16);
    var chip = v.identified ? U().chip('Identified', 'ok sm') : v.subscriber ? U().chip('Push subscriber', 'cv sm') : U().chip('Anonymous', 'mute sm');
    return '<div class="row click vz-row' + (st.sel === v.vid ? ' sel' : '') + '" tabindex="0" role="button" data-act="pick" data-v="' + esc(v.vid) + '" aria-label="Open ' + esc(name) + '">' +
      '<span class="vz-av' + (v.identified ? ' known' : '') + '">' + av + '</span>' +
      '<div class="t"><b>' + esc(name) + ' ' + chip + personaChip(v.persona) + '</b><small>' + deviceLine(v) + '<em>·</em>from ' + esc(sourceName(v.source)) + '<em>·</em>' + num(v.sessions) + ' visit' + (v.sessions === 1 ? '' : 's') + '</small>' +
      (v.last_event ? '<small class="act">' + lastLine(v.last_event) + '</small>' : '') + '</div>' +
      '<time class="muted" title="' + esc(fullTime(v.last_seen_at)) + '">' + esc(U().shortAgo(v.last_seen_at)) + '</time></div>';
  }
  function liveSummary(d) {
    return U().chip('<span class="dot' + (S.live.on ? '' : ' off') + '"></span>' + num(d.active) + ' active', 'out') + ' ' + U().chip(num(d.identified) + ' identified', 'ok') + ' ' + U().chip(num(d.anonymous) + ' anonymous', 'mute') +
      (d.active > d.visitors.length ? ' <small class="muted">showing the latest ' + num(d.visitors.length) + '</small>' : '');
  }
  function liveList(d) {
    if (!d.visitors.length) return U().empty('phone', 'No one in the last ' + windowText(d.minutes), 'Visitors appear here within seconds of opening your store. Try a longer window.');
    return d.visitors.map(liveRow).join('');
  }
  function windowText(m) { return m >= 1440 ? '24 hours' : m >= 60 ? Math.round(m / 60) + ' hour' + (m >= 120 ? 's' : '') : m + ' minutes'; }
  function liveDetail() {
    var st = S.live, d = st.data;
    var v = d && d.visitors ? d.visitors.filter(function (x) { return x.vid === st.sel; })[0] : null;
    if (!v && st.detail && st.detail.visitor && st.detail.visitor.vid === st.sel) v = st.detail.visitor;   // left the window while open
    if (!v) return '<div class="hd"><div><h3>Activity <em>details.</em></h3><p>Pick a visitor to see everything they did.</p></div></div>' + U().empty('bottle', 'No visitor selected', 'Their pages, products, cart and checkout steps show here, newest first.');
    var c = v.contact;
    var info = '<ul class="cd-list vz-info">' +
      (c ? '<li><span>Phone</span><b>' + esc(c.phone || '—') + '</b></li><li><span>Email</span><b>' + esc(c.email || '—') + '</b></li><li><span>Consent</span>' + consentChips(c) + '</li>' +
        '<li><span>Orders</span><b>' + num(c.orders_count) + (c.orders_count ? ' · ' + esc(money(c.total_spent, c.currency)) : '') + '</b></li><li><span>Identified by</span><b>' + esc(METHOD[v.identified_by] || v.identified_by || '—') + '</b></li>' +
        (v.identified_on && v.identified_on.type ? '<li><span>Identified on</span><b>' + esc(onLine(v.identified_on)) + '</b></li>' : '') : '') +
      '<li><span>Device</span><b>' + deviceLine(v) + '</b></li>' +
      '<li><span>Came from</span><b>' + esc(sourceName(v.source)) + (v.campaign ? ' · ' + esc(v.campaign) : '') + '</b></li>' +
      (v.landing ? '<li><span>Landed on</span><b>' + esc(pathOf(v.landing).slice(0, 60)) + '</b></li>' : '') +
      '<li><span>Visits</span><b>' + num(v.sessions) + '</b></li><li><span>First seen</span><b>' + esc(fullTime(v.first_seen_at)) + '</b></li></ul>';
    var events = st.detail && st.detail.vid === v.vid ? st.detail.events : null;
    var persona = st.detail && st.detail.vid === v.vid ? st.detail.persona : undefined;
    return '<div class="hd"><span class="vz-av lg' + (v.identified ? ' known' : '') + '">' + (c && c.name ? esc(initials(c.name)) : U().i(v.identified ? 'card' : 'users', 18)) + '</span><div><h3>' + esc(visitorName(v)) + '</h3><p>' +
      (v.identified ? (c ? 'Contact #' + c.id : 'Identified') : v.subscriber ? 'Push subscriber, no phone or email yet' : 'Not identified yet') + ' · last seen ' + esc(ago(v.last_seen_at)) + '</p></div></div>' + info +
      '<div class="vz-sub">What we read</div>' + personaBlock(persona) + '<div class="vz-sub">Activity</div>' + timeline(events);
  }
  function renderLive() {
    var st = S.live, d = st.data;
    var right = seg([[5, '5 min'], [30, '30 min'], [60, '1 hour'], [1440, '24 hours']], st.minutes, 'minutes', 'Window') +
      '<label class="live-tg"><input type="checkbox" data-act="liveon"' + (st.on ? ' checked' : '') + '> <span class="dot' + (st.on ? '' : ' off') + '"></span>' + (st.on ? 'Live' : 'Paused') + '</label>';
    var body;
    if (!d) body = '<section class="card">' + loading(5) + '</section>';
    else if (d.error) body = '<div class="card">' + errorBox(d.error) + '</div>';
    else {
      body = lockNote(d) + '<div class="vz-sum" id="vzLiveSum">' + liveSummary(d) + '</div><div class="vz-live">' +
        '<section class="card clip"><div class="hd"><div><h3>On your store <em>now.</em></h3><p>Seen in the last ' + windowText(d.minutes) + ' · newest first</p></div></div><div id="vzLiveList">' + liveList(d) + '</div></section>' +
        '<section class="card clip vz-detail" id="vzLiveDetail" aria-live="polite">' + liveDetail() + '</section></div>';
    }
    S.el.innerHTML = shell(right, body);
  }
  function paintLive() {
    var d = S.live.data, a = byId('vzLiveSum'), b = byId('vzLiveList'), c = byId('vzLiveDetail');
    if (!d || d.error || !a || !b || !c) return renderLive();
    var focus = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute('data-v') : null;
    var top = c.scrollTop;
    a.innerHTML = liveSummary(d); b.innerHTML = liveList(d); c.innerHTML = liveDetail(); c.scrollTop = top;
    if (focus) { var el = b.querySelector('[data-v="' + focus + '"]'); if (el) el.focus({ preventScroll: true }); }
  }
  function loadVisitorEvents(vid, quiet) {
    var st = S.live;
    var v = st.data && st.data.visitors ? st.data.visitors.filter(function (x) { return x.vid === vid; })[0] : null;
    if (!quiet) { st.detail = { vid: vid, events: null, persona: undefined, visitor: v }; paintLive(); }
    // The estimate is worked out fresh for the open visitor (the list shows the saved one).
    S.api('/my-store/visitors/' + encodeURIComponent(vid) + '/persona').then(function (r) {
      if (S.tab !== 'live' || st.sel !== vid || !st.detail || st.detail.vid !== vid) return;
      st.detail.persona = r.ok && r.data.success ? (r.data.persona || null) : null;
      paintLive();
    });
    S.api('/my-store/visitors/' + encodeURIComponent(vid) + '/events?limit=100').then(function (r) {
      if (S.tab !== 'live' || st.sel !== vid) return;
      var keep = st.detail && st.detail.vid === vid ? st.detail.persona : undefined;
      if (!r.ok || !r.data.success) { if (!quiet) { st.detail = { vid: vid, events: { error: true }, persona: keep, visitor: v }; paintLive(); } return; }
      st.detail = { vid: vid, events: r.data.events || [], persona: keep, visitor: v || (st.detail && st.detail.visitor) };
      paintLive();
    });
  }
  function loadLive(mode) {
    var st = S.live, k = mode === 'poll' ? S.seq : ++S.seq;
    if (!mode) { st.data = null; renderLive(); }
    S.api('/my-store/visitors/live?minutes=' + st.minutes + '&limit=100').then(function (r) {
      if (k !== S.seq || S.tab !== 'live') return;
      if (!r.ok || !r.data.success) { if (mode !== 'poll') { st.data = { error: (r.data && r.data.error) || 'Could not load live visitors.' }; renderLive(); } return; }
      st.data = r.data;
      // Open the most recent visitor by default, so the details are never empty.
      if (!st.sel && r.data.visitors.length) st.sel = r.data.visitors[0].vid;
      if (mode === 'poll') paintLive(); else renderLive();
      if (st.sel) loadVisitorEvents(st.sel, !!(st.detail && st.detail.vid === st.sel && Array.isArray(st.detail.events)));
    });
  }
  function startLive() {
    stopTimer();
    if (!S.live.on || S.tab !== 'live') return;
    S.timer = setInterval(function () {
      if (!visible() || S.tab !== 'live') return stopTimer();
      if (!document.hidden) loadLive('poll');
    }, 10000);
  }

  // ------------------------------------------------------------- personas
  // An estimate read from behaviour (personas.js on the server): what holds a
  // visitor back (concern) and how they shop (style).
  var PERSONA_ICON = {
    price_sensitive: ['coupon', 'tm'], shipping_concern: ['scooter', 'tg'], returns_concern: ['plane', 'tp'], trust_seeker: ['medal', 'tg'], product_doubt: ['bottle', 'tm'],
    size_unsure: ['chart', 'tp'], variant_undecided: ['ticket', 'tm'], payment_concern: ['cash', 'tg'], stock_blocked: ['alarm', 'tp'], support_seeker: ['phone', 'tg'],
    search_frustrated: ['megaphone', 'tp'], comparison_shopper: ['chart', 'tg'], researcher: ['bottle', 'tg'], window_shopper: ['bag', 'ti'], ready_buyer: ['coins', 'tg'],
    bulk_buyer: ['bag', 'tm'], gift_shopper: ['ticket', 'tp'], loyal_customer: ['medal', 'tm'], bounced: ['plane', 'ti'],
  };
  var CONF = { high: 'Strong signs', medium: 'Clear signs', low: 'Early signs' };
  var STAGE_ICON = { bounced: ['plane', 'ti'], browsing: ['phone', 'ti'], product: ['bottle', 'tg'], cart: ['bag', 'tp'], checkout: ['cash', 'tm'], payment: ['cash', 'tp'], ordered: ['coins', 'tg'] };
  function tone(group) { return group === 'concern' ? 'warn' : 'cv'; }
  // One chip for a list row (the saved estimate, a few minutes old at most).
  function personaChip(p) {
    if (!p || !p.primary) return '';
    return ' <span class="pz-chip" title="' + esc(p.summary || p.label || '') + (p.reason ? ' — ' + esc(p.reason) : '') + '">' + U().chip(esc(p.short || p.label), tone(p.group) + ' sm') + '</span>';
  }
  function activeText(m) {
    if (!m) return '';
    var bits = [num(m.pages) + ' page' + (m.pages === 1 ? '' : 's'), num(m.products) + ' product' + (m.products === 1 ? '' : 's')];
    if (m.timed) bits.push(durText(m.active_seconds * 1000) + ' active');
    if (m.searches) bits.push(num(m.searches) + ' search' + (m.searches === 1 ? '' : 'es'));
    bits.push(num(m.sessions) + ' visit' + (m.sessions === 1 ? '' : 's'));
    return bits.join(' · ');
  }
  function durText(ms) {
    var s = Math.round((Number(ms) || 0) / 1000);
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60), r = s % 60;
    return m + 'm' + (r ? ' ' + r + 's' : '');
  }
  // The whole estimate of one visitor: every persona with the behaviour behind it.
  // ---- popups (Personas page): what a visitor was shown, and which popup answers which persona
  var POP_STATE = { live: ['Live', 'ok'], paused: ['On, but Smart popups are switched off', 'warn'], off: ['Off', 'mute'], needs_facts: ['Needs store facts', 'warn'] };
  function popResult(x) {
    if (x.result === 'submitted') return x.popup === 'login' ? 'logged in' : x.popup === 'push' ? 'allowed' : 'gave their number';
    return x.result === 'read' ? 'read it' : x.result === 'closed' ? 'closed it' : 'no answer';
  }
  function smartSeen(u) { return ((u && u.popups) || []).filter(function (x) { return x.popup === 'smart'; }); }
  // One line in a list row: the last smart popup this visitor saw.
  function popLine(u) {
    var d = S.personas.data, list = smartSeen(u);
    if (!list.length) return d && d.smart && d.smart.enabled ? '<small class="pz-pop none">No smart popup shown yet</small>' : '';
    var x = list[0];
    return '<small class="pz-pop">' + U().i('spark', 12) + '<span>Popup shown: <b>' + esc(x.label) + '</b> · ' + esc(popResult(x)) + (list.length > 1 ? ' · +' + (list.length - 1) + ' more' : '') + '</span></small>';
  }
  // Under one persona: the popup that answers it on this store.
  function popFor(key, ctx) {
    if (!ctx || !ctx.smart) return '';
    var c = ctx.smart.by_persona[key], pop = c ? ctx.smart.popups[c] : null;
    if (!pop) return '<p class="pz-popfor none">No popup for this one: it is how they shop, not something that holds them back.</p>';
    var st = POP_STATE[pop.state] || POP_STATE.off, was = smartSeen(ctx.user).filter(function (x) { return x.concern === c; })[0];
    return '<p class="pz-popfor"><span>Popup for this: <b>' + esc(pop.label) + '</b></span>' + U().chip(st[0], st[1] + ' sm') + (was ? U().chip('Shown ' + esc(U().shortAgo(was.at)) + ' · ' + esc(popResult(was)), 'cv sm') : '') + '</p>';
  }
  // Every popup this visitor was shown, newest first.
  function popupsBlock(u, d) {
    var list = (u && u.popups) || [], smart = d && d.smart;
    var rows = list.map(function (x) {
      return '<li><span><b>' + esc(x.popup === 'smart' ? x.label : x.label) + '</b>' + (x.popup === 'smart' ? ' <em>Smart popup</em>' : '') + (x.why ? '<small>Because they ' + esc(x.why) + '</small>' : '') + '</span>' +
        '<span class="r"><b>' + esc(cap(popResult(x))) + '</b><small title="' + esc(fullTime(x.at)) + '">' + esc(ago(x.at)) + '</small></span></li>';
    }).join('');
    var note = !smart ? '' : !smart.enabled ? 'Smart popups are switched off, so no visitor is shown one. <button class="link" type="button" data-view="smartpopups">Turn them on</button>'
      : 'A visitor gets at most ' + num(smart.max_per_visit) + ' smart popup' + (smart.max_per_visit === 1 ? '' : 's') + ' a visit and one per page. The concern that shows clear signs first opens first; when they are about to leave, the strongest one opens.';
    return '<div class="pz-box pz-pops"><div class="pz-p"><div class="pz-ph">' + U().tile('ticket', 'tm', 30, 'sm') + '<b>Popups shown</b></div>' +
      (rows ? '<ul class="pz-poplist">' + rows + '</ul>' : '<p class="pz-none">No popup has been shown to this visitor.</p>') +
      (note ? '<p class="pz-popnote">' + note + '</p>' : '') + '</div></div>';
  }
  function personaBlock(p, ctx) {
    if (p === undefined) return loading(2);
    if (!p) return '<p class="pz-none">Nothing to read yet. A persona shows once the visitor has done more than open a page.</p>';
    var head = '<div class="pz-sum">' + U().tile((STAGE_ICON[p.stage] || ['phone', 'ti'])[0], (STAGE_ICON[p.stage] || ['phone', 'ti'])[1], 34, 'sm') + '<div><b>' + esc(p.summary || p.stage_label) + '</b><small>' + esc(activeText(p.metrics)) + '</small></div></div>';
    var focus = p.focus && p.focus.title ? '<p class="pz-focus">Most interested in ' + (safeUrl(p.focus.url) ? '<a href="' + esc(p.focus.url) + '" target="_blank" rel="noopener noreferrer">' + esc(p.focus.title) + '</a>' : '<b>' + esc(p.focus.title) + '</b>') + '</p>' : '';
    var list = (p.personas || []).map(function (x) {
      var ic = PERSONA_ICON[x.key] || ['bottle', 'ti'];
      return '<div class="pz-p"><div class="pz-ph">' + U().tile(ic[0], ic[1], 30, 'sm') + '<b>' + esc(x.label) + '</b>' + U().chip(CONF[x.confidence] || '', (x.confidence === 'high' ? tone(x.group) : 'mute') + ' sm') + '</div>' +
        '<ul>' + (x.reasons || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' +
        (x.action ? '<p class="pz-act">' + U().i('spark', 13) + '<span>' + esc(x.action) + '</span></p>' : '') + popFor(x.key, ctx) + '</div>';
    }).join('');
    var j = p.journey, step = function (s) { return esc(String(s.title || (s.type === 'home' ? 'Home' : s.path) || '').slice(0, 60)) + ' <small class="muted">' + esc(s.label || s.type) + '</small>'; };
    var path = j && j.entry && j.exit ? '<ul class="cd-list pz-path"><li><span>Entered on</span><b>' + step(j.entry) + '</b></li><li><span>' + (p.ordered ? 'Last page' : p.left ? 'Left from' : 'Now on') + '</span><b>' + step(j.exit) + '</b></li>' +
      '<li><span>Pages this visit</span><b>' + num(j.visit.pages) + (j.visit.seconds ? ' · ' + esc(durText(j.visit.seconds * 1000)) + ' active' : '') + '</b></li></ul>' : '';
    var msg = p.message && p.message.label ? '<p class="pz-act">' + U().i('spark', 13) + '<span>Message that fits: <b>' + esc(p.message.label) + '</b>' + (p.message.why ? ' · ' + esc(p.message.why) : '') + '</span></p>' : '';
    return '<div class="pz-box">' + head + focus + path + msg + (list || '<p class="pz-none">No clear persona yet: nothing in the behaviour points one way.</p>') + '</div>';
  }
  function personaRow(p, total, sel) {
    var ic = PERSONA_ICON[p.key] || ['bottle', 'ti'];
    var pct = total ? Math.max(2, Math.round((p.visitors / total) * 100)) : 0;
    return '<div class="row click pz-row' + (sel === p.key ? ' sel' : '') + '" tabindex="0" role="button" data-act="ptag" data-v="' + esc(p.key) + '" aria-label="Show visitors: ' + esc(p.label) + '">' + U().tile(ic[0], ic[1], 40) +
      '<div class="t"><b>' + esc(p.label) + '</b><small>' + esc(p.means) + '</small><span class="pz-bar"><i style="width:' + pct + '%"></i></span></div>' +
      '<div class="pz-n"><b class="num">' + num(p.visitors) + '</b><small>' + p.share + '%' + (p.left ? ' · ' + num(p.left) + ' left' : '') + '</small></div></div>';
  }
  function tagLabel(d, tag) {
    if (!tag) return '';
    if (tag === 'left') return 'Left without buying';
    var hit;
    if (tag.indexOf('stage:') === 0) { hit = (d.stages || []).filter(function (x) { return 'stage:' + x.key === tag; })[0]; return hit ? hit.label : tag; }
    if (tag.indexOf('concern:') === 0) { hit = (d.exit_reasons || []).filter(function (x) { return 'concern:' + x.key === tag; })[0]; return 'Main concern: ' + (hit ? hit.label : tag.slice(8)); }
    hit = (d.personas || []).filter(function (x) { return x.key === tag; })[0];
    return hit ? hit.label : tag;
  }
  function personaUser(u) {
    var st = S.personas, p = u.persona || {}, name = visitorName(u);
    var av = u.contact && u.contact.name ? esc(initials(u.contact.name)) : U().i(u.identified ? 'card' : 'users', 16);
    var chips = (p.personas || []).slice(0, 4).map(function (x) { return U().chip(esc(x.short || x.label), tone(x.group) + ' sm'); }).join(' ');
    // The reason line belongs to the persona the summary names (the concern when there is one).
    var named = p.ordered ? p.primary : (p.concern || p.primary);
    var lead = (p.personas || []).filter(function (x) { return x.key === named; })[0] || (p.personas || [])[0];
    return '<div class="row click vz-row pz-user' + (st.open === u.vid ? ' sel' : '') + '" tabindex="0" role="button" data-act="popen" data-v="' + esc(u.vid) + '" aria-label="Open ' + esc(name) + '">' +
      '<span class="vz-av' + (u.identified ? ' known' : '') + '">' + av + '</span>' +
      '<div class="t"><b>' + esc(name) + ' ' + (u.identified ? U().chip('Identified', 'ok sm') : u.subscriber ? U().chip('Push subscriber', 'cv sm') : U().chip('Anonymous', 'mute sm')) + '</b>' +
      '<small class="act">' + esc(p.summary || '') + '</small>' + (lead && lead.reasons && lead.reasons[0] ? '<small>' + esc(lead.reasons[0]) + '</small>' : '') + '<span class="pz-chips">' + chips + '</span>' + popLine(u) + '</div>' +
      '<time class="muted" title="' + esc(fullTime(u.last_seen_at)) + '">' + esc(U().shortAgo(u.last_seen_at)) + '</time></div>';
  }
  function personaDetail() {
    var st = S.personas, d = st.data;
    if (!st.open || !d || !d.users) return '';
    var u = d.users.filter(function (x) { return x.vid === st.open; })[0] || (st.detail && st.detail.user);
    if (!u) return '';
    var c = u.contact;
    return '<div class="hd"><span class="vz-av lg' + (u.identified ? ' known' : '') + '">' + (c && c.name ? esc(initials(c.name)) : U().i(u.identified ? 'card' : 'users', 18)) + '</span><div><h3>' + esc(visitorName(u)) + '</h3><p>' +
      (c ? [c.phone, c.email].filter(Boolean).map(esc).join(' · ') || 'Contact #' + c.id : u.subscriber ? 'Push subscriber, no phone or email yet' : 'Not identified yet') + ' · last seen ' + esc(ago(u.last_seen_at)) + ' · from ' + esc(sourceName(u.source)) +
      '</p></div><div class="r"><button class="btn sm o" type="button" data-act="pclose">Close</button></div></div>' +
      '<div class="pz-two"><div><div class="vz-sub">What we read</div>' + personaBlock(u.persona, { smart: d.smart, user: u }) + '<div class="vz-sub">Popups</div>' + popupsBlock(u, d) + '</div><div><div class="vz-sub">Activity · newest first</div>' + timeline(st.detail && st.detail.vid === u.vid ? st.detail.events : null) + '</div></div>';
  }
  function personaList(d) {
    var st = S.personas;
    if (!d.users.length) return U().empty('bottle', 'No visitors here in this period', 'Pick another persona or a longer period.');
    var first = d.offset + 1, last = d.offset + d.users.length;
    return d.users.map(personaUser).join('') + '<div class="pager"><span>' + num(first) + '–' + num(last) + ' of ' + num(Math.max(d.total, last)) + '</span><div>' +
      '<button class="btn sm o" type="button" data-act="pprev"' + (d.offset === 0 ? ' disabled' : '') + '>Previous</button><button class="btn sm o" type="button" data-act="pnext"' + (last >= d.total ? ' disabled' : '') + '>Next</button></div></div>' +
      '<section class="pz-detail' + (st.open ? '' : ' hidden') + '" id="pzDetail" tabindex="-1">' + personaDetail() + '</section>';
  }
  function renderPersonas() {
    var st = S.personas, d = st.data;
    var right = seg([[1, 'Today'], [7, '7 days'], [30, '30 days']], st.days, 'days', 'Period') + refreshBtn();
    if (!d) {
      S.el.innerHTML = shell(right, '<div class="grid g4">' + [1, 2, 3, 4].map(function () { return '<div class="card kpi"><span class="skel">Loading data</span><div class="n"><span class="skel">0000</span></div><span class="skel">loading</span></div>'; }).join('') + '</div><section class="card mt">' + loading(4) + '</section>');
      return;
    }
    if (d.error) { S.el.innerHTML = shell(right, '<div class="card">' + errorBox(d.error) + '</div>'); return; }
    if (!d.analyzed) {
      S.el.innerHTML = shell(right, '<div class="card">' + U().empty('medal', 'No visitors read in this period yet', 'Personas are worked out a few minutes after someone browses your store. Turn on the “Push Notification Popup” app embed in your theme, then check back.') + '</div>');
      return;
    }
    var top = (d.exit_reasons || []).filter(function (r) { return r.key !== 'unknown'; })[0];
    var pct = function (n, of) { return of ? Math.round((n / of) * 100) + '%' : '0%'; };
    var kpis = '<div class="grid g4">' +
      kpi('phone', 'tg', 'Visitors read', num(d.analyzed), esc(rangeText(d.range)) + (d.capped ? ' · latest ' + num(d.analyzed) : '')) +
      kpi('medal', 'tm', 'With a clear concern', num(d.with_concern), pct(d.with_concern, d.analyzed) + ' of the visitors read') +
      kpi('bag', 'tp', 'Left without buying', num(d.left), d.left ? num(d.left_with_reason) + ' with a likely reason (' + pct(d.left_with_reason, d.left) + ')' : 'No finished visits yet') +
      kpi('scooter', 'tg', 'Top reason for leaving', top ? '<span class="pz-kpi-t">' + esc(top.label) + '</span>' : '—', top ? num(top.visitors) + ' visitor' + (top.visitors === 1 ? '' : 's') + ' · ' + pct(top.visitors, d.left) + ' of those who left' : 'Shows once visits have ended') + '</div>';

    var concern = (d.personas || []).filter(function (p) { return p.group === 'concern'; }), style = (d.personas || []).filter(function (p) { return p.group === 'style'; });
    var card = function (title, sub, list, emptyText) {
      return '<section class="card clip"><div class="hd"><div><h3>' + title + '</h3><p>' + sub + '</p></div></div>' +
        (list.length ? list.map(function (p) { return personaRow(p, d.analyzed, st.tag); }).join('') : '<p class="pz-none pad">' + emptyText + '</p>') + '</section>';
    };
    var groups = '<div class="grid g2 mt">' +
      card('What holds them <em>back.</em>', 'One visitor can show more than one · click a row to see the visitors', concern, 'No concern read in this period yet.') +
      card('How they <em>shop.</em>', 'Their way of buying · click a row to see the visitors', style, 'No shopping style read in this period yet.') + '</div>';

    var maxStage = Math.max.apply(null, (d.stages || []).map(function (x) { return x.visitors; }).concat([1]));
    var stages = '<section class="card clip"><div class="hd"><div><h3>Where they <em>stopped.</em></h3><p>The furthest step of each visitor</p></div></div><div class="pz-stages">' + (d.stages || []).map(function (x) {
      var ic = STAGE_ICON[x.key] || ['phone', 'ti'];
      return '<button type="button" class="pz-stage' + (st.tag === 'stage:' + x.key ? ' sel' : '') + '" data-act="ptag" data-v="stage:' + esc(x.key) + '"' + (x.visitors ? '' : ' disabled') + '>' + U().tile(ic[0], ic[1], 30, 'sm') +
        '<span class="l">' + esc(x.label) + '</span><span class="pz-bar"><i style="width:' + Math.round((x.visitors / maxStage) * 100) + '%"></i></span><b class="num">' + num(x.visitors) + '</b></button>';
    }).join('') + '</div></section>';
    var reasons = '<section class="card clip"><div class="hd"><div><h3>Why they <em>left.</em></h3><p>' + num(d.left) + ' visit' + (d.left === 1 ? '' : 's') + ' ended without an order · the likely reason, read from behaviour</p></div></div>' +
      ((d.exit_reasons || []).length ? '<div class="pz-reasons">' + d.exit_reasons.map(function (r) {
        var ic = PERSONA_ICON[r.key] || ['plane', 'ti'], t = r.key === 'unknown' ? 'left' : 'concern:' + r.key;
        return '<button type="button" class="pz-reason' + (st.tag === t ? ' sel' : '') + '" data-act="ptag" data-v="' + esc(t) + '">' + U().tile(ic[0], ic[1], 34, 'sm') + '<span class="t"><b>' + esc(r.label) + '</b><small>' + esc(r.action || 'Nothing in the behaviour points to one reason.') + '</small></span>' +
          '<span class="pz-n"><b class="num">' + num(r.visitors) + '</b><small>' + pct(r.visitors, d.left) + '</small></span></button>';
      }).join('') + '</div>' : '<p class="pz-none pad">No finished visits in this period yet. A visit counts as ended after 30 quiet minutes.</p>') + '</section>';

    var people = '<section class="card clip mt" id="pzPeople"><div class="hd"><div><h3>The visitors <em>behind it.</em></h3><p>' + (st.tag ? esc(tagLabel(d, st.tag)) + ' · ' + num(d.total) + ' visitor' + (d.total === 1 ? '' : 's') : 'Everyone with a persona · newest first') + '</p></div>' +
      (st.tag ? '<div class="r"><button class="btn sm o" type="button" data-act="ptag" data-v="">Show everyone</button></div>' : '') + '</div><div id="pzList">' + personaList(d) + '</div></section>';

    S.el.innerHTML = shell(right, lockNote(d) + kpis + groups + '<div class="grid g2 mt">' + reasons + stages + '</div>' + people +
      '<p class="pz-foot">' + U().i('info', 14) + '<span>Personas are an estimate from what a visitor does on your store (pages, searches, cart, checkout, time on reviews and details). They are updated every few minutes and only read the last 30 days.</span></p>');
  }
  function loadPersonas(mode) {
    var st = S.personas, k = ++S.seq;
    if (!mode) { st.data = null; renderPersonas(); }
    S.api('/my-store/visitors/personas?days=' + st.days + '&tz=' + encodeURIComponent(TZ) + (st.tag ? '&persona=' + encodeURIComponent(st.tag) : '') + '&limit=' + st.limit + '&offset=' + st.offset).then(function (r) {
      if (k !== S.seq || S.tab !== 'personas') return;
      st.data = r.ok && r.data.success ? r.data : { error: (r.data && r.data.error) || 'Could not load personas.' };
      renderPersonas();
      if (mode === 'list') { var card = byId('pzPeople'); if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    });
  }
  function openPersonaUser(vid) {
    var st = S.personas;
    var u = st.data && st.data.users ? st.data.users.filter(function (x) { return x.vid === vid; })[0] : null;
    st.open = vid; st.detail = { vid: vid, user: u, events: null };
    var paint = function () { var box = byId('pzList'); if (box && st.data && !st.data.error) box.innerHTML = personaList(st.data); };
    paint();
    var card = byId('pzDetail');
    if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); card.focus({ preventScroll: true }); }
    S.api('/my-store/visitors/' + encodeURIComponent(vid) + '/events?limit=100').then(function (r) {
      if (S.tab !== 'personas' || st.open !== vid) return;
      st.detail = { vid: vid, user: u, events: r.ok && r.data.success ? (r.data.events || []) : { error: true } };
      var top = window.scrollY; paint(); window.scrollTo(0, top);
    });
  }

  // ------------------------------------------------------------- lists (high intent, identified)
  var LIST = {
    intent: {
      path: '/my-store/visitors/high-intent', file: 'high-intent-users',
      presets: [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']],
      sorts: [['recent', 'Most recent'], ['value', 'Highest cart value'], ['stage', 'Closest to buying']],
      cols: [['Contact'], ['Phone & email'], ['Cart', 'r'], ['Stage'], ['Likely reason'], ['In the cart'], ['Last activity']],
      cells: function (u) {
        var st = STAGE[u.stage] || [u.stage, 'mute'];
        var prods = (u.products || []).map(function (p) { return esc(String(p.title).slice(0, 40)); }).join(', ');
        return [who(u), contactCell(u),
          '<span><b class="serif">' + (u.cart_value !== null && u.cart_value !== undefined ? esc(money(u.cart_value, u.cart_currency)) : '—') + '</b>' + (u.item_count ? ' <small class="muted">' + num(u.item_count) + ' item' + (u.item_count === 1 ? '' : 's') + '</small>' : '') + '</span>',
          U().chip(st[0], st[1] + ' sm'), (u.persona && u.persona.concern ? personaChip(u.persona) : '<span class="muted">—</span>'), '<span class="vz-clip">' + (prods || '<span class="muted">—</span>') + '</span>',
          '<span class="muted" title="' + esc(fullTime(u.last_activity_at)) + '">' + esc(ago(u.last_activity_at)) + '</span>'];
      },
      summary: function (d) { return num(d.total) + ' ' + (d.total === 1 ? 'contact' : 'contacts') + (d.total ? ' · open carts worth ' + esc(money(d.cart_value, d.currency)) : '') + ' · ' + esc(rangeText(d.range)); },
      title: 'Ready to <em>buy.</em>',
      empty: ['bag', 'No high-intent users in this period', 'A contact appears here when someone we know by phone or email adds to cart or starts checkout, and leaves when they order.'],
    },
    identified: {
      path: '/my-store/visitors/identified', file: 'identified-users', search: true,
      presets: [[7, '7 days'], [30, '30 days'], [90, '90 days'], ['all', 'All time']],
      sorts: [['recent', 'Recently identified'], ['active', 'Recently active'], ['visits', 'Most visits'], ['spent', 'Top spenders']],
      cols: [['Contact'], ['Phone & email'], ['Identified'], ['Identified on'], ['Came from'], ['Device'], ['Visits', 'r'], ['Last seen']],
      cells: function (u) {
        return [who(u), contactCell(u),
          '<span class="vz-two" title="' + esc(fullTime(u.identified_at)) + '"><span>' + esc(dateShort(u.identified_at)) + '</span><small>' + esc(METHOD[u.identified_by] || u.identified_by || '') + '</small></span>', onCell(u.identified_on),
          '<span class="vz-two"><span>' + esc(sourceName(u.source)) + '</span>' + (u.campaign ? '<small>' + esc(String(u.campaign).slice(0, 30)) + '</small>' : '') + '</span>',
          deviceIcons(u), num(u.sessions), '<span class="muted" title="' + esc(fullTime(u.last_seen_at)) + '">' + esc(ago(u.last_seen_at)) + '</span>'];
      },
      summary: function (d) { return num(d.total) + ' ' + (d.total === 1 ? 'contact' : 'contacts') + ' · phone ' + num(d.with_phone) + ' · email ' + num(d.with_email) + ' · identified ' + (d.range.all ? 'any time' : esc(rangeText(d.range))); },
      title: 'People we <em>know.</em>',
      empty: ['medal', 'No one identified in this period', 'Visitors are identified when they leave a phone or email in a popup, at checkout, by logging in or by ordering.'],
    },
  };
  // The page a contact was on when they gave their phone or email.
  function onWhat(o) {
    if (!o || !o.type) return '';
    if (o.type === 'checkout') return o.product && o.product.title ? 'Last viewed: ' + o.product.title : '';
    return o.title || (o.type === 'home' ? '' : o.path) || '';
  }
  function onCell(o) {
    if (!o || !o.type) return '<span class="muted">—</span>';
    var what = onWhat(o);
    return '<span class="vz-two" title="' + esc(o.path || '') + '"><span>' + esc(o.label || o.type) + '</span>' + (what ? '<small class="vz-clip">' + esc(String(what).slice(0, 60)) + '</small>' : '') + '</span>';
  }
  function onLine(o) { var what = onWhat(o); return (o.label || o.type) + (what ? ' · ' + String(what).slice(0, 60) : ''); }
  // Which pages the period's contacts gave their details on.
  function pagesStrip(d) {
    var p = d && !d.error ? d.pages : null;
    if (!p || !p.recorded) return '';
    var chips = p.by_type.map(function (x) { return U().chip(esc(x.label) + ' · ' + num(x.contacts) + ' (' + x.share + '%)', 'out sm'); }).join(' ');
    var top = p.top_pages.filter(function (x) { return x.title || x.path; }).slice(0, 3).map(function (x) { return esc(String(x.title || x.path).slice(0, 40)) + ' (' + num(x.contacts) + ')'; }).join(' · ');
    return '<div class="vz-pages"><b>Where they gave their details</b><div class="vz-pages-c">' + chips + '</div>' + (top ? '<small>Top pages: ' + top + '</small>' : '') +
      (p.recorded < p.total ? '<small>' + num(p.total - p.recorded) + ' identified before pages were recorded.</small>' : '') + '</div>';
  }
  function who(u) {
    var name = u.name || 'Contact #' + u.id;
    return '<div class="vz-who"><span class="vz-av known">' + (u.name ? esc(initials(u.name)) : U().i('card', 16)) + '</span><div><b>' + esc(name) + '</b>' + consentChips(u) + '</div></div>';
  }
  function listQuery(st, extra) {
    var q = st.from && st.to ? 'from=' + st.from + '&to=' + st.to : 'days=' + st.days;
    return q + '&sort=' + st.sort + '&tz=' + encodeURIComponent(TZ) + (st.q ? '&q=' + encodeURIComponent(st.q) : '') + (extra || '');
  }
  function listBody() {
    var cfg = LIST[S.tab], st = S[S.tab], d = st.data;
    if (!d) return loading(5);
    if (d.error) return errorBox(d.error);
    if (!d.users.length) return st.q ? U().empty('', 'No one matches “' + esc(st.q) + '”', 'Search looks at names' + (d.contacts_unlocked === false ? '.' : ', phone numbers and emails.')) : U().empty(cfg.empty[0], cfg.empty[1], cfg.empty[2]);
    var head = '<tr>' + cfg.cols.map(function (c) { return '<th' + (c[1] ? ' class="' + c[1] + '"' : '') + '>' + c[0] + '</th>'; }).join('') + '</tr>';
    var rows = d.users.map(function (u) {
      var cells = cfg.cells(u).map(function (html, i) { return '<td' + (cfg.cols[i][1] ? ' class="' + cfg.cols[i][1] + '"' : '') + (i ? ' data-l="' + cfg.cols[i][0] + '"' : '') + '>' + html + '</td>'; }).join('');
      return '<tr class="click' + (st.open === u.id ? ' sel' : '') + '" tabindex="0" role="button" data-act="open" data-v="' + u.id + '" aria-label="Open ' + esc(u.name || 'contact ' + u.id) + '">' + cells + '</tr>';
    }).join('');
    var first = d.offset + 1, last = d.offset + d.users.length;
    return '<div class="vz-scroll"><table class="tbl vz-tbl"><thead>' + head + '</thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="pager"><span>' + num(first) + '–' + num(last) + ' of ' + num(d.total) + (d.capped ? '+ (showing the most recent activity)' : '') + '</span><div>' +
      '<button class="btn sm o" type="button" data-act="prev"' + (d.offset === 0 ? ' disabled' : '') + '>Previous</button><button class="btn sm o" type="button" data-act="next"' + (last >= d.total ? ' disabled' : '') + '>Next</button></div></div>';
  }
  function detailCard() {
    var st = S[S.tab], o = st.detail;
    if (!o || !st.open) return '';
    var u = o.user || {};
    return '<div class="hd"><span class="vz-av lg known">' + (u.name ? esc(initials(u.name)) : U().i('card', 18)) + '</span><div><h3>' + esc(u.name || 'Contact #' + st.open) + '</h3><p>Contact #' + st.open +
      (u.phone ? ' · ' + esc(u.phone) : '') + (u.email ? ' · ' + esc(u.email) : '') + '</p></div><div class="r"><button class="btn sm o" type="button" data-act="close">Close</button></div></div>' +
      '<div class="vz-sub">Store activity · newest first</div>' + timeline(o.events);
  }
  function renderList() {
    var cfg = LIST[S.tab], st = S[S.tab], d = st.data;
    var custom = !!(st.from && st.to);
    var right = seg(cfg.presets, custom ? '' : st.days, 'days', 'Period');
    var r = (d && d.range) || {};
    var tools = (cfg.search ? '<label class="inp c-search">' + U().i('search', 15) + '<input type="search" data-act="q" value="' + esc(st.q) + '" placeholder="Search by name' + (d && d.contacts_unlocked === false ? '' : ', phone or email') + '" aria-label="Search identified users"></label>' : '') +
      select('sort', cfg.sorts, st.sort, 'Sort by') +
      '<span class="vz-dates"><input type="date" data-act="from" value="' + esc(st.from || r.from || '') + '" aria-label="From date"><em>to</em><input type="date" data-act="to" value="' + esc(st.to || r.to || '') + '" aria-label="To date"></span>' +
      refreshBtn() + '<button class="btn sm o" type="button" data-act="csv">' + U().i('dl', 14) + 'Download CSV</button>';
    S.el.innerHTML = shell(right, lockNote(d) +
      '<section class="card clip"><div class="hd"><div><h3>' + cfg.title + '</h3><p id="vzSum">' + (d && !d.error ? cfg.summary(d) : 'Loading…') + '</p></div><div class="r feed-tools">' + tools + '</div></div><div id="vzPages">' + pagesStrip(d) + '</div><div id="vzList">' + listBody() + '</div></section>' +
      '<section class="card clip mt' + (st.open ? '' : ' hidden') + '" id="vzDetail" tabindex="-1">' + detailCard() + '</section>');
  }
  // Only the rows, summary and detail: the toolbar (and the search box focus) stays as it is.
  function paintList() {
    var cfg = LIST[S.tab], st = S[S.tab], d = st.data;
    var a = byId('vzList'), b = byId('vzSum'), c = byId('vzDetail');
    if (!a || !b || !c) return renderList();
    a.innerHTML = listBody();
    var pg = byId('vzPages'); if (pg) pg.innerHTML = pagesStrip(d);
    b.innerHTML = d && !d.error ? cfg.summary(d) : d ? '' : 'Loading…';
    c.classList.toggle('hidden', !st.open); c.innerHTML = detailCard();
  }
  function loadList(mode) {
    var tab = S.tab, cfg = LIST[tab], st = S[tab], k = ++S.seq;
    // The toolbar shows the dates and the lock state of the last answer, so it needs one full render first.
    var paint = mode === 'paint' && st.data && !st.data.error;
    st.data = null;
    if (paint) paintList(); else renderList();
    S.api(cfg.path + '?' + listQuery(st, '&limit=' + st.limit + '&offset=' + st.offset)).then(function (r) {
      if (k !== S.seq || S.tab !== tab) return;
      st.data = r.ok && r.data.success ? r.data : { error: (r.data && r.data.error) || 'Could not load this list.' };
      if (paint) paintList(); else renderList();
    });
  }
  function openContact(id) {
    var tab = S.tab, st = S[tab];
    var u = st.data && st.data.users ? st.data.users.filter(function (x) { return x.id === id; })[0] : null;
    st.open = id; st.detail = { user: u, events: null };
    paintList();
    var card = byId('vzDetail');
    if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'start' }); card.focus({ preventScroll: true }); }
    S.api('/my-store/contacts/' + id + '/activity?limit=100').then(function (r) {
      if (S.tab !== tab || st.open !== id) return;
      st.detail = { user: u, events: r.ok && r.data.success ? (r.data.events || []) : { error: true } };
      paintList();
    });
  }
  function downloadCsv() {
    var cfg = LIST[S.tab], st = S[S.tab];
    if (st.data && st.data.contacts_unlocked === false) { if (S.onLocked) S.onLocked(); return; }
    window.fetch(cfg.path + '.csv?' + listQuery(st)).then(function (r) {
      if (r.status === 403) { if (S.onLocked) S.onLocked(); return null; }
      if (!r.ok) throw new Error('csv');
      return r.blob();
    }).then(function (b) {
      if (!b) return;
      var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = cfg.file + '.csv';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    }).catch(function () { if (S.toast) S.toast('Could not download the CSV. Try again.', 'err'); });
  }

  // ------------------------------------------------------------- routing
  function isList() { return S.tab === 'intent' || S.tab === 'identified'; }
  function show(fresh) {
    stopTimer();
    if (S.tab === 'overview') loadOverview(fresh);
    else if (S.tab === 'live') { loadLive(); startLive(); }
    else if (S.tab === 'personas') loadPersonas();
    else loadList();
  }
  function onClick(ev) {
    var t = ev.target.closest('[data-act]');
    if (!t || !S.el || !S.el.contains(t)) return;
    var act = t.getAttribute('data-act'), v = t.getAttribute('data-v');
    if (t.tagName === 'SELECT' || t.tagName === 'INPUT') return;   // handled on change / input
    if (act === 'refresh') { if (isList()) { S[S.tab].offset = 0; loadList('paint'); } else if (S.tab === 'personas') { S.personas.offset = 0; S.personas.open = null; loadPersonas('quiet'); } else show(true); }
    else if (act === 'days') {
      if (S.tab === 'overview') { S.ov.days = Number(v); loadOverview(); }
      else if (S.tab === 'personas') { var ps = S.personas; ps.days = Number(v); ps.offset = 0; ps.open = null; ps.detail = null; loadPersonas(); }
      else if (isList()) { var st = S[S.tab]; st.days = v === 'all' ? 'all' : Number(v); st.from = ''; st.to = ''; st.offset = 0; st.open = null; loadList(); }
    }
    else if (act === 'minutes') { S.live.minutes = Number(v); S.live.sel = null; S.live.detail = null; loadLive(); startLive(); }
    else if (act === 'pick') {
      S.live.sel = v; loadVisitorEvents(v);
      // One column (tablet, phone): the details sit under the list, so bring them into view.
      var card = byId('vzLiveDetail');
      if (card && window.innerWidth <= 1100) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    else if (act === 'picktype') { S.ov.type = v; renderOverview(); }
    else if (act === 'open') openContact(Number(v));
    else if (act === 'close') { var s2 = S[S.tab]; var id = s2.open; s2.open = null; s2.detail = null; paintList(); var row = S.el.querySelector('tr[data-v="' + id + '"]'); if (row) row.focus(); }
    else if (act === 'prev') { var a = S[S.tab]; a.offset = Math.max(0, a.offset - a.limit); a.open = null; loadList('paint'); }
    else if (act === 'next') { var b = S[S.tab]; b.offset += b.limit; b.open = null; loadList('paint'); }
    else if (act === 'csv') downloadCsv();
    else if (act === 'ptag') { var pt = S.personas; pt.tag = v && v !== pt.tag ? v : null; pt.offset = 0; pt.open = null; pt.detail = null; loadPersonas('list'); }
    else if (act === 'popen') { if (S.personas.open === v) { S.personas.open = null; S.personas.detail = null; byId('pzList').innerHTML = personaList(S.personas.data); } else openPersonaUser(v); }
    else if (act === 'pclose') { var was = S.personas.open; S.personas.open = null; S.personas.detail = null; byId('pzList').innerHTML = personaList(S.personas.data); var back = S.el.querySelector('.pz-user[data-v="' + was + '"]'); if (back) back.focus(); }
    else if (act === 'pprev') { var pa = S.personas; pa.offset = Math.max(0, pa.offset - pa.limit); pa.open = null; loadPersonas('list'); }
    else if (act === 'pnext') { var pb = S.personas; pb.offset += pb.limit; pb.open = null; loadPersonas('list'); }
  }
  function onChange(ev) {
    var t = ev.target, act = t.getAttribute && t.getAttribute('data-act');
    if (!act) return;
    if (act === 'type' || act === 'who' || act === 'metric') { S.ov[act] = t.value; renderOverview(); var again = S.el.querySelector('select[data-act="' + act + '"]'); if (again) again.focus(); }
    else if (act === 'liveon') { S.live.on = t.checked; renderLive(); startLive(); if (S.live.on) loadLive('poll'); }
    else if (act === 'sort' && isList()) { var st = S[S.tab]; st.sort = t.value; st.offset = 0; st.open = null; loadList('paint'); }
    else if ((act === 'from' || act === 'to') && isList()) {
      var s = S[S.tab], r = (s.data && s.data.range) || {};
      var from = act === 'from' ? t.value : (s.from || r.from || ''), to = act === 'to' ? t.value : (s.to || r.to || '');
      if (!from || !to) return;
      if (from > to) { var x = from; from = to; to = x; }
      s.from = from; s.to = to; s.offset = 0; s.open = null; loadList();
    }
  }
  function onInput(ev) {
    var t = ev.target;
    if (!t.getAttribute || t.getAttribute('data-act') !== 'q' || !isList()) return;
    var st = S[S.tab];
    clearTimeout(S.searchTimer);
    S.searchTimer = setTimeout(function () { st.q = t.value.trim(); st.offset = 0; st.open = null; loadList('paint'); }, 350);
  }
  function onKey(ev) {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    var t = ev.target;
    if (t && t.getAttribute && t.getAttribute('role') === 'button' && t.getAttribute('data-act')) { ev.preventDefault(); t.click(); }
  }

  window.RetnerVisitors = {
    mount: function (el, opts) {
      if (!el) return;
      stopTimer();
      S.el = el; S.api = opts.api; S.onLocked = opts.onLocked || null; S.toast = opts.toast || null;
      S.tab = PAGES[opts.tab] ? opts.tab : 'overview';
      if (!el.__rv) { el.__rv = true; el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('input', onInput); el.addEventListener('keydown', onKey); }
      show();
    },
    stop: function () { stopTimer(); clearTimeout(S.searchTimer); },
  };
})();
