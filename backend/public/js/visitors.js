/* Retner visitors: Visitor overview, Live activity, High intent and Identified users.
 * RetnerVisitors.mount(el, { api, tab, onLocked, toast })   tab: overview | live | intent | identified
 * Numbers come from /my-store/visitors/overview|live|high-intent|identified
 * (visitor-insights.js on the server). Rendering uses /app/ui.js (window.RUI).
 */
(function () {
  'use strict';

  var S = {
    el: null, api: null, tab: 'overview', onLocked: null, toast: null, timer: null, seq: 0, searchTimer: null,
    ov: { days: 7, data: null, type: 'all', who: 'all', metric: 'events' },
    live: { minutes: 30, on: true, data: null, sel: null, detail: null },
    intent: { days: 7, from: '', to: '', sort: 'recent', q: '', offset: 0, limit: 50, data: null, open: null },
    identified: { days: 30, from: '', to: '', sort: 'recent', q: '', offset: 0, limit: 50, data: null, open: null },
  };
  var TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();
  var U = function () { return window.RUI; };

  // tab -> [view name in the dashboard router, tab label, page title, page text]
  var PAGES = {
    overview: ['visitors', 'Overview', 'Visitors', 'Everyone who came to your store, how many we could identify and what they did · times in ' + TZ + '.'],
    live: ['live', 'Live activity', 'Live activity', 'Who is on your store right now and what they are looking at.'],
    intent: ['intent', 'High intent', 'High-intent users', 'Known contacts who added to cart or went into checkout and have not ordered yet.'],
    identified: ['identified', 'Identified users', 'Identified users', 'Visitors we could put a phone or email to: at a popup, at checkout, on login or with an order.'],
  };
  var ORDER = ['overview', 'live', 'intent', 'identified'];

  // type -> [label, 3D icon, tint]
  var EV = {
    page_viewed: ['Viewed a page', 'bottle', 'ti'], product_viewed: ['Viewed a product', 'bottle', 'tg'], collection_viewed: ['Viewed a collection', 'bottle', 'tg'],
    searched: ['Searched the store', 'chart', 'ti'], added_to_cart: ['Added to cart', 'bag', 'tp'], removed_from_cart: ['Removed from cart', 'bag', 'ti'],
    cart_viewed: ['Viewed the cart', 'bag', 'tp'], checkout_started: ['Started checkout', 'cash', 'tm'], contact_entered: ['Entered contact details', 'cash', 'tm'],
    address_entered: ['Entered the address', 'scooter', 'tm'], payment_selected: ['Chose a payment method', 'cash', 'tm'], order_placed: ['Placed an order', 'coins', 'tg'],
    checkout_closed: ['Left checkout', 'cash', 'ti'], popup_shown: ['Saw a popup', 'ticket', 'ti'], popup_closed: ['Closed a popup', 'ticket', 'ti'],
    popup_submitted: ['Submitted a popup', 'ticket', 'tm'], push_prompted: ['Saw the notification prompt', 'phone', 'ti'], push_subscribed: ['Subscribed to notifications', 'phone', 'tg'],
    push_clicked: ['Clicked a notification', 'plane', 'tg'], customer_logged_in: ['Logged in', 'medal', 'tg'],
  };
  var EV_PLURAL = {
    page_viewed: 'Page views', product_viewed: 'Product views', collection_viewed: 'Collection views', searched: 'Searches', added_to_cart: 'Add to cart', removed_from_cart: 'Removed from cart',
    cart_viewed: 'Cart views', checkout_started: 'Checkouts started', contact_entered: 'Contact entered', address_entered: 'Address entered', payment_selected: 'Payment selected',
    order_placed: 'Orders placed', checkout_closed: 'Checkouts left', popup_shown: 'Popups shown', popup_closed: 'Popups closed', popup_submitted: 'Popups submitted',
    push_prompted: 'Notification prompts', push_subscribed: 'Notification subscribers', push_clicked: 'Notification clicks', customer_logged_in: 'Logins',
  };
  var METHOD = { popup_lead: 'Lead popup', whatsapp_optin: 'WhatsApp opt-in', checkout_contact: 'Checkout', customer_login: 'Login', order: 'Order', returning_browser: 'Same browser came back', other: 'Other' };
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
  function evLabel(type) { return (EV[type] && EV[type][0]) || cap(String(type || '').replace(/^custom_/, '').replace(/_/g, ' ')); }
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
    } else {
      var bits = [];
      if (p.query) bits.push('“' + esc(String(p.query).slice(0, 80)) + '”');
      if (p.title && !p.query) bits.push(esc(String(p.title).slice(0, 90)));
      else if (p.handle) bits.push(esc(p.handle));
      if (p.cart_value !== undefined && p.cart_value !== null) bits.push('Cart ' + esc(money(p.cart_value, p.currency)) + (p.item_count ? ' · ' + num(p.item_count) + ' item' + (Number(p.item_count) === 1 ? '' : 's') : ''));
      if (p.value !== undefined && p.value !== null && e.type === 'order_placed') bits.push(esc(money(p.value, p.currency)));
      if (p.provider) bits.push(esc(cap(String(p.provider))));
      if (!bits.length && url) bits.push('<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(pathOf(url).slice(0, 70)) + '</a>');
      body = bits.length ? '<small>' + bits.join(' · ') + '</small>' : '';
    }
    return '<li>' + U().tile(m[1], m[2], 34, 'sm') + '<div class="b"><b>' + esc(evLabel(e.type)) + '</b>' + body + '</div><time title="' + esc(fullTime(e.ts)) + '">' + esc(U().shortAgo(e.ts)) + '</time></li>';
  }
  function timeline(events) {
    if (!events) return loading(3);
    if (events.error) return U().empty('', 'Could not load the activity', 'Try again in a moment.');
    if (!events.length) return U().empty('bottle', 'No activity kept', 'Storefront events are kept for 90 days.');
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
    return esc(evLabel(e.type)) + (what ? ' · ' + esc(String(what).slice(0, 60)) : '');
  }
  function liveRow(v) {
    var st = S.live, name = visitorName(v);
    var av = v.contact && v.contact.name ? esc(initials(v.contact.name)) : U().i(v.identified ? 'card' : 'users', 16);
    var chip = v.identified ? U().chip('Identified', 'ok sm') : v.subscriber ? U().chip('Push subscriber', 'cv sm') : U().chip('Anonymous', 'mute sm');
    return '<div class="row click vz-row' + (st.sel === v.vid ? ' sel' : '') + '" tabindex="0" role="button" data-act="pick" data-v="' + esc(v.vid) + '" aria-label="Open ' + esc(name) + '">' +
      '<span class="vz-av' + (v.identified ? ' known' : '') + '">' + av + '</span>' +
      '<div class="t"><b>' + esc(name) + ' ' + chip + '</b><small>' + deviceLine(v) + '<em>·</em>from ' + esc(sourceName(v.source)) + '<em>·</em>' + num(v.sessions) + ' visit' + (v.sessions === 1 ? '' : 's') + '</small>' +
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
        '<li><span>Orders</span><b>' + num(c.orders_count) + (c.orders_count ? ' · ' + esc(money(c.total_spent, c.currency)) : '') + '</b></li><li><span>Identified by</span><b>' + esc(METHOD[v.identified_by] || v.identified_by || '—') + '</b></li>' : '') +
      '<li><span>Device</span><b>' + deviceLine(v) + '</b></li>' +
      '<li><span>Came from</span><b>' + esc(sourceName(v.source)) + (v.campaign ? ' · ' + esc(v.campaign) : '') + '</b></li>' +
      (v.landing ? '<li><span>Landed on</span><b>' + esc(pathOf(v.landing).slice(0, 60)) + '</b></li>' : '') +
      '<li><span>Visits</span><b>' + num(v.sessions) + '</b></li><li><span>First seen</span><b>' + esc(fullTime(v.first_seen_at)) + '</b></li></ul>';
    var events = st.detail && st.detail.vid === v.vid ? st.detail.events : null;
    return '<div class="hd"><span class="vz-av lg' + (v.identified ? ' known' : '') + '">' + (c && c.name ? esc(initials(c.name)) : U().i(v.identified ? 'card' : 'users', 18)) + '</span><div><h3>' + esc(visitorName(v)) + '</h3><p>' +
      (v.identified ? (c ? 'Contact #' + c.id : 'Identified') : v.subscriber ? 'Push subscriber, no phone or email yet' : 'Not identified yet') + ' · last seen ' + esc(ago(v.last_seen_at)) + '</p></div></div>' + info +
      '<div class="vz-sub">Activity</div>' + timeline(events);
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
    if (!quiet) { st.detail = { vid: vid, events: null, visitor: v }; paintLive(); }
    S.api('/my-store/visitors/' + encodeURIComponent(vid) + '/events?limit=100').then(function (r) {
      if (S.tab !== 'live' || st.sel !== vid) return;
      if (!r.ok || !r.data.success) { if (!quiet) { st.detail = { vid: vid, events: { error: true }, visitor: v }; paintLive(); } return; }
      st.detail = { vid: vid, events: r.data.events || [], visitor: v || (st.detail && st.detail.visitor) };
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

  // ------------------------------------------------------------- lists (high intent, identified)
  var LIST = {
    intent: {
      path: '/my-store/visitors/high-intent', file: 'high-intent-users',
      presets: [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']],
      sorts: [['recent', 'Most recent'], ['value', 'Highest cart value'], ['stage', 'Closest to buying']],
      cols: [['Contact'], ['Phone & email'], ['Cart', 'r'], ['Stage'], ['In the cart'], ['Last activity']],
      cells: function (u) {
        var st = STAGE[u.stage] || [u.stage, 'mute'];
        var prods = (u.products || []).map(function (p) { return esc(String(p.title).slice(0, 40)); }).join(', ');
        return [who(u), contactCell(u),
          '<span><b class="serif">' + (u.cart_value !== null && u.cart_value !== undefined ? esc(money(u.cart_value, u.cart_currency)) : '—') + '</b>' + (u.item_count ? ' <small class="muted">' + num(u.item_count) + ' item' + (u.item_count === 1 ? '' : 's') + '</small>' : '') + '</span>',
          U().chip(st[0], st[1] + ' sm'), '<span class="vz-clip">' + (prods || '<span class="muted">—</span>') + '</span>',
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
      cols: [['Contact'], ['Phone & email'], ['Identified'], ['Came from'], ['Device'], ['Visits', 'r'], ['Last seen']],
      cells: function (u) {
        return [who(u), contactCell(u),
          '<span class="vz-two" title="' + esc(fullTime(u.identified_at)) + '"><span>' + esc(dateShort(u.identified_at)) + '</span><small>' + esc(METHOD[u.identified_by] || u.identified_by || '') + '</small></span>',
          '<span class="vz-two"><span>' + esc(sourceName(u.source)) + '</span>' + (u.campaign ? '<small>' + esc(String(u.campaign).slice(0, 30)) + '</small>' : '') + '</span>',
          deviceIcons(u), num(u.sessions), '<span class="muted" title="' + esc(fullTime(u.last_seen_at)) + '">' + esc(ago(u.last_seen_at)) + '</span>'];
      },
      summary: function (d) { return num(d.total) + ' ' + (d.total === 1 ? 'contact' : 'contacts') + ' · phone ' + num(d.with_phone) + ' · email ' + num(d.with_email) + ' · identified ' + (d.range.all ? 'any time' : esc(rangeText(d.range))); },
      title: 'People we <em>know.</em>',
      empty: ['medal', 'No one identified in this period', 'Visitors are identified when they leave a phone or email in a popup, at checkout, by logging in or by ordering.'],
    },
  };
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
      '<section class="card clip"><div class="hd"><div><h3>' + cfg.title + '</h3><p id="vzSum">' + (d && !d.error ? cfg.summary(d) : 'Loading…') + '</p></div><div class="r feed-tools">' + tools + '</div></div><div id="vzList">' + listBody() + '</div></section>' +
      '<section class="card clip mt' + (st.open ? '' : ' hidden') + '" id="vzDetail" tabindex="-1">' + detailCard() + '</section>');
  }
  // Only the rows, summary and detail: the toolbar (and the search box focus) stays as it is.
  function paintList() {
    var cfg = LIST[S.tab], st = S[S.tab], d = st.data;
    var a = byId('vzList'), b = byId('vzSum'), c = byId('vzDetail');
    if (!a || !b || !c) return renderList();
    a.innerHTML = listBody();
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
    else loadList();
  }
  function onClick(ev) {
    var t = ev.target.closest('[data-act]');
    if (!t || !S.el || !S.el.contains(t)) return;
    var act = t.getAttribute('data-act'), v = t.getAttribute('data-v');
    if (t.tagName === 'SELECT' || t.tagName === 'INPUT') return;   // handled on change / input
    if (act === 'refresh') { if (isList()) { S[S.tab].offset = 0; loadList('paint'); } else show(true); }
    else if (act === 'days') {
      if (S.tab === 'overview') { S.ov.days = Number(v); loadOverview(); }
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
