/* Retner analytics: Overview, Cart recovery and Live events.
 * RetnerAnalytics.mount(el, { api, store, tab, cartFilter })
 * All numbers come from /my-store/analytics, /my-store/carts, /my-store/events.
 * Rendering uses the shared design components in /app/ui.js (window.RUI).
 */
(function () {
  'use strict';

  var S = { el: null, api: null, tab: 'overview', days: 30, data: null, metric: 'sent', carts: [], cartFilter: 'all', cartsDone: false,
            events: [], eventType: 'all', eventsDone: false, live: true, timer: null };
  var TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();
  var U = function () { return window.RUI; };

  var EVENT_LABEL = {
    subscribed: 'New subscriber', visit: 'Visited the store', product_view: 'Viewed a product', cart: 'Updated cart', order: 'Placed an order',
    push_sent: 'Notification sent', push_clicked: 'Clicked a notification', campaign_sent: 'Campaign sent', campaign_clicked: 'Clicked a campaign',
  };
  // [label, chip tone, tooltip]
  var OUTCOMES = {
    recovered: ['Recovered', 'rec', 'Bought after a reminder.'],
    purchased: ['Purchased', 'ok', 'Bought before any reminder was sent.'],
    reminded: ['Reminder sent', 'cv', 'All reminders have been sent.'],
    waiting: ['Waiting', 'data', 'The next reminder is scheduled.'],
    unsubscribed: ['Unsubscribed', 'bad', 'This shopper turned off notifications, so no more reminders can be sent.'],
    not_reminded: ['Not reminded', 'mute', 'No reminder reached this shopper. Carts older than 7 days are not reminded.'],
    off: ['Automation off', 'mute', 'Cart recovery is off, so no reminder will be sent.'],
    empty: ['Emptied', 'mute', 'The shopper removed everything from the cart.'],
    superseded: ['Replaced', 'mute', 'The shopper started a newer cart.'],
    expired: ['Expired', 'mute', 'This cart is too old.'],
  };
  var AUTO_ICON = { welcome: ['phone', 'tg'], abandoned_cart: ['bag', 'tp'], browse_abandonment: ['bottle', 'tg'], price_drop: ['coupon', 'tp'], back_in_stock: ['ticket', 'tm'], order_thank_you: ['coins', 'tm'], winback: ['medal', 'tg'] };

  // ------------------------------------------------------------- helpers
  function esc(v) { return U().esc(v); }
  function num(n) { return Number(n || 0).toLocaleString('en-IN'); }
  function money(n, cur) {
    try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR', maximumFractionDigits: 0 }).format(Number(n) || 0); }
    catch (e) { return num(Math.round(Number(n) || 0)); }
  }
  function ago(iso) {
    var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    if (s < 7 * 86400) return Math.round(s / 86400) + ' d ago';
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }
  function fullTime(iso) { return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }); }
  // "Next reminder in 23 h" / "Next reminder in a few minutes" for a waiting cart.
  function nextReminder(iso) {
    if (!iso) return '';
    var s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    if (s < 600) return 'Next reminder in a few minutes';
    if (s < 3600) return 'Next reminder in ' + Math.round(s / 60) + ' min';
    if (s < 86400) return 'Next reminder in ' + Math.round(s / 3600) + ' h';
    return 'Next reminder in ' + Math.round(s / 86400) + ' d';
  }
  function change(t, period) {
    if (!t || (!t.value && !t.previous)) return 'No activity in either period';
    if (t.change === null) return t.value ? '<span class="pos">New</span> · nothing in the previous ' + period + ' days' : '';
    if (!t.change) return 'Same as the previous ' + period + ' days';
    var up = t.change > 0;
    return '<span class="' + (up ? 'pos' : 'neg') + '">' + (up ? '+' : '−') + Math.abs(t.change) + '%</span> vs previous ' + period + ' days';
  }
  function loading() { return '<div style="padding:8px 0">' + U().skelRows(4) + '</div>'; }
  function errorBox(text) { return U().empty('', esc(text), 'Check your connection and try again.', '<button class="btn sm o" data-act="retry">Try again</button>'); }
  function stopLive() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }

  // ------------------------------------------------------------- shell
  function shell(body) {
    var tabs = [['overview', 'Overview'], ['carts', 'Cart recovery'], ['events', 'Live events']];
    return '<div class="hello"><div><h1>Analytics</h1><p>Real results from your subscribers · times in ' + esc(TZ) + '.</p></div>' +
      (S.tab === 'overview' ? '<div class="r"><div class="seg" role="group" aria-label="Period">' + [7, 30, 90].map(function (d) {
        return '<button data-act="days" data-days="' + d + '" class="' + (S.days === d ? 'on' : '') + '">' + d + 'd</button>';
      }).join('') + '</div></div>' : '') + '</div>' +
      '<div class="seg" role="tablist" style="margin-bottom:18px">' + tabs.map(function (t) {
        return '<button role="tab" aria-selected="' + (S.tab === t[0]) + '" data-act="tab" data-tab="' + t[0] + '" class="' + (S.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>';
      }).join('') + '</div>' + body;
  }

  // ------------------------------------------------------------- overview
  function kpi(icon, tint, label, value, sub) {
    return '<div class="card kpi"><div class="h">' + U().tile(icon, tint, 36, 'sm') + label + '</div><div class="n num">' + value + '</div><div class="s">' + sub + '</div></div>';
  }
  function funnelCard(f, days, first) {
    if (!f) return '';
    var t = Number(f.tracked) || 0;
    var cell = function (label, v, pctTxt, width) {
      return '<div><div class="lb"><span>' + label + '</span><span class="muted">' + (pctTxt || '') + '</span></div><b class="num">' + num(v) + '</b><div class="bar"><i style="width:' + width + '%"></i></div></div>';
    };
    var w = function (v) { return t ? Math.max(Math.round((Number(v) / t) * 100), Number(v) ? 3 : 0) : 0; };
    var p = function (v) { return t ? U().pctText(v, t) : ''; };
    var rev = Number(f.recovered_revenue) || 0;
    return '<section class="card clip' + (first ? '' : ' mt') + '"><div class="hd">' + U().tile('bag', 'tp', 42) + '<div><h3>Cart <em>recovery.</em></h3><p>' +
      num(f.open_now) + ' open ' + (Number(f.open_now) === 1 ? 'cart' : 'carts') + ' right now, worth ' + money(f.open_value) + ' · carts started in the last ' + days + ' days</p></div>' +
      (S.tab === 'overview' ? '<div class="r"><button class="link" data-act="tab" data-tab="carts">All carts ' + U().i('arr', 14) + '</button></div>' : '') + '</div>' +
      '<div class="fun">' + cell('Carts tracked', t, '', t ? 100 : 0) + cell('Reminded', f.reminded, p(f.reminded), w(f.reminded)) + cell('Clicked', f.clicked, p(f.clicked), w(f.clicked)) + cell('Recovered', f.recovered, p(f.recovered), w(f.recovered)) +
      '<div class="money"><div class="lb"><span>Recovered revenue</span></div><b class="num">' + (rev > 0 ? money(rev) : '—') + '</b><div class="hint">' + (rev > 0 ? num(f.recovered_orders) + ' orders after a reminder' : 'Not attributed yet — check order tracking') + '</div></div></div></section>';
  }
  function metricChart(d) {
    var labels = { sent: 'sent', clicks: 'clicks', subscribers: 'new subscribers' };
    var rows = d.series.map(function (r) { return { label: U().dayLabel(r.day), value: Number(r[S.metric]) || 0, day: r.day }; });
    // Name the peak day after the biggest campaign sent that day (real data only).
    var max = 0, peak = null;
    rows.forEach(function (r) { if (r.value > max) { max = r.value; peak = r; } });
    if (peak && S.metric === 'sent') {
      var best = null;
      (d.campaigns || []).forEach(function (c) {
        var cd = new Date(c.created_at);
        var key = cd.getFullYear() + '-' + String(cd.getMonth() + 1).padStart(2, '0') + '-' + String(cd.getDate()).padStart(2, '0');
        if (key === peak.day && (!best || c.sent > best.sent)) best = c;
      });
      if (best) peak.label = peak.label + ' · ' + String(best.title).replace(/[^\p{L}\p{N}\s'!&-]/gu, '').trim().slice(0, 26);
    }
    var total = rows.reduce(function (s, r) { return s + r.value; }, 0);
    return '<section class="card mt"><div class="hd"><h3>Notifications <em>' + (S.metric === 'sent' ? 'sent.' : S.metric === 'clicks' ? 'clicked.' : 'subscribers.') + '</em></h3><p>Daily · last ' + d.days + ' days · ' + num(total) + ' ' + labels[S.metric] + '</p>' +
      '<div class="r"><div class="seg">' + [['sent', 'Sent'], ['clicks', 'Clicks'], ['subscribers', 'Subscribers']].map(function (m) {
        return '<button data-act="metric" data-m="' + m[0] + '" class="' + (S.metric === m[0] ? 'on' : '') + '">' + m[1] + '</button>';
      }).join('') + '</div></div></div>' +
      U().bars(rows, { h: 230, emptyText: 'No ' + labels[S.metric] + ' in this period yet.' }) + U().axis(rows.map(function (r) { return U().dayLabel(r.day); })) + '</section>';
  }
  function renderOverview() {
    var d = S.data;
    if (!d) { S.el.innerHTML = shell('<div class="grid g4">' + [1, 2, 3, 4].map(function () { return '<div class="card kpi"><span class="skel">Loading data</span><div class="n"><span class="skel">0000</span></div><div class="s"><span class="skel">loading</span></div></div>'; }).join('') + '</div>'); return; }
    if (d.error) { S.el.innerHTML = shell('<div class="card">' + errorBox(d.error) + '</div>'); return; }
    var t = d.totals;
    var automated = (d.automations || []).reduce(function (s, a) { return s + (Number(a.sent) || 0); }, 0);
    var fromCampaigns = Math.max(0, (Number(t.sent.value) || 0) - automated);
    var rev = Number(t.revenue.value) || 0;
    var kpis = '<div class="grid g4">' +
      kpi('phone', 'tg', 'New subscribers', num(t.subscribers.value), change(t.subscribers, d.days)) +
      kpi('plane', 'tm', 'Notifications sent', num(t.sent.value), num(fromCampaigns) + ' campaigns · ' + num(automated) + ' automated') +
      kpi('chart', 'tg', 'Click rate', t.sent.value ? t.ctr.value + '%' : '—', num(t.clicks.value) + ' clicks') +
      kpi('coins', 'tp', 'Attributed revenue', rev > 0 ? money(rev) : '—', rev > 0 ? num(t.orders.value) + ' orders attributed' : 'Not attributed yet') + '</div>';
    var autoRows = (d.automations || []).map(function (a) {
      var ic = AUTO_ICON[a.key] || ['alarm', 'tg'];
      return '<tr><td><div class="tt">' + U().tile(ic[0], ic[1], 36, 'sm') + '<b>' + esc(a.name) + '</b></div></td><td class="r num">' + num(a.sent) + '</td><td class="r num hm">' + num(a.clicks) + '</td><td class="r num">' + (a.sent ? a.ctr + '%' : '—') + '</td><td class="r num hm muted">' + (Number(a.revenue) > 0 ? money(a.revenue) : '—') + '</td></tr>';
    }).join('');
    var campRows = (d.campaigns || []).map(function (c) {
      return '<tr><td class="full"><div class="tt">' + U().tile(c.type === 'flash' ? 'alarm' : 'megaphone', c.type === 'flash' ? 'tp' : 'tm', 36, 'sm') + '<div><b>' + esc(c.title) + '</b><small>' + esc(fullTime(c.created_at)) + '</small></div></div></td><td class="r num serif">' + num(c.sent) + '</td><td class="r num hm">' + num(c.clicks) + '</td><td class="r num">' + (c.sent ? c.ctr + '%' : '—') + '</td><td class="r num hm muted">' + (Number(c.revenue) > 0 ? money(c.revenue) : '—') + '</td></tr>';
    }).join('');
    var body = kpis + metricChart(d) + funnelCard(d.cartFunnel, d.days) +
      '<section class="grid g-a mt">' +
      '<div class="card clip"><div class="hd"><h3>Automations</h3><p>Last ' + d.days + ' days</p></div>' + (autoRows
        ? '<table class="tbl"><thead><tr><th>Automation</th><th class="r">Sent</th><th class="r">Clicks</th><th class="r">CTR</th><th class="r">Revenue</th></tr></thead><tbody>' + autoRows + '</tbody></table>'
        : U().empty('alarm', 'No automated notifications in this period', 'Turn on automations to see their results here.', '<button class="btn sm k" data-view="automations">Open automations</button>')) + '</div>' +
      '<div class="card clip"><div class="hd"><h3>Live</h3><div class="r"><button class="link" style="color:var(--kd)" data-act="tab" data-tab="events"><span class="dot"></span>Streaming</button></div></div><div id="ra2-live">' + U().skelRows(4) + '</div></div>' +
      '</section>' +
      '<section class="card clip mt"><div class="hd"><h3>Campaigns</h3><p>Sent in the last ' + d.days + ' days</p></div>' + (campRows
        ? '<table class="tbl"><thead><tr><th>Campaign</th><th class="r">Sent</th><th class="r">Clicks</th><th class="r">CTR</th><th class="r">Revenue</th></tr></thead><tbody>' + campRows + '</tbody></table>'
        : U().empty('megaphone', 'No campaigns in this period', 'Campaigns you send will be listed here with their results.')) + '</section>';
    S.el.innerHTML = shell(body);
    S.api('/my-store/events?limit=6&type=all').then(function (r) {
      var box = document.getElementById('ra2-live'); if (!box) return;
      var ev = r.ok && r.data.success ? r.data.events : null;
      box.innerHTML = !ev ? U().empty('', 'Live events could not be loaded', '') : ev.length ? ev.slice(0, 6).map(eventRow).join('') : U().empty('bottle', 'No events yet', 'Visits, carts, orders and clicks show up here in real time.');
    });
  }

  function loadOverview() {
    S.data = null; renderOverview();
    S.api('/my-store/analytics?days=' + S.days + '&tz=' + encodeURIComponent(TZ)).then(function (r) {
      S.data = r.ok && r.data.success ? r.data : { error: 'Could not load analytics.' };
      if (S.tab === 'overview') renderOverview();
    });
  }

  // ------------------------------------------------------------- carts
  function renderCarts() {
    var f = S.data && !S.data.error ? S.data.cartFunnel : null;
    var filters = [['all', 'All'], ['open', 'Open'], ['reminded', 'Reminded'], ['recovered', 'Recovered']].map(function (x) {
      return '<button data-act="cartfilter" data-f="' + x[0] + '" class="' + (S.cartFilter === x[0] ? 'on' : '') + '">' + x[1] + '</button>';
    }).join('');
    var list;
    if (S.carts === null) list = loading();
    else if (S.carts.error) list = errorBox(S.carts.error);
    else if (!S.carts.length) {
      list = S.cartFilter === 'all'
        ? U().empty('bag', 'No abandoned carts yet', 'Carts are tracked when a subscriber adds something to their cart on your store. Recovered carts appear here.')
        : U().empty('', 'Nothing here', 'No carts match this filter yet.');
    } else {
      list = '<table class="tbl"><thead><tr><th>Cart</th><th class="r">Value</th><th class="r">Reminders</th><th>Last activity</th><th>Status</th></tr></thead><tbody>' +
        S.carts.map(function (c) {
          var o = OUTCOMES[c.outcome] || [c.outcome, 'mute', ''];
          var tip = c.outcome === 'waiting' && c.next_reminder_at ? nextReminder(c.next_reminder_at) + ' (' + fullTime(c.next_reminder_at) + ')' : o[2];
          var thumbs = c.items.slice(0, 3).map(function (i) { return i.image ? '<img src="' + esc(i.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<span>' + U().img('bag', 20) + '</span>'; }).join('') || '<span>' + U().img('bag', 20) + '</span>';
          var title = c.items[0] ? esc(c.items[0].title || 'Item') + (c.item_count > 1 ? ' <span class="muted">+' + (c.item_count - 1) + ' more</span>' : '') : esc(c.item_count + ' items');
          return '<tr><td class="full"><div class="tt"><span class="thumbs3">' + thumbs + '</span><div><b>' + title + '</b><small>Subscriber #' + esc(c.subscriber || '—') + ' · ' + esc(c.browser) + '</small></div></div></td>' +
            '<td class="r num serif">' + money(c.total, c.currency) + '</td><td class="r num hm">' + num(c.reminders_sent) + (c.clicked_at ? ' ' + U().chip('clicked', 'cv sm') : '') + '</td>' +
            '<td class="muted hm" title="' + esc(fullTime(c.updated_at)) + '">' + esc(ago(c.updated_at)) + '</td>' +
            '<td title="' + esc(tip) + '">' + U().chip(esc(o[0]), o[1] + ' sm') +
            (c.outcome === 'waiting' && c.next_reminder_at ? '<div class="hint" style="margin-top:4px">' + esc(nextReminder(c.next_reminder_at)) + '</div>' : '') + '</td></tr>';
        }).join('') + '</tbody></table>' +
        (S.cartsDone ? '' : '<div class="more"><button class="btn sm o" data-act="morecarts">Load more</button></div>');
    }
    S.el.innerHTML = shell((f ? funnelCard(f, S.data.days, true) : '') +
      '<section class="card clip mt"><div class="hd"><h3>Carts</h3><div class="r"><div class="seg">' + filters + '</div></div></div>' + list + '</section>');
  }

  function loadCarts(more) {
    var before = more && S.carts && S.carts.length ? '&before=' + encodeURIComponent(S.carts[S.carts.length - 1].updated_at) : '';
    if (!more) { S.carts = null; renderCarts(); }
    var p1 = S.data && !S.data.error ? Promise.resolve() : S.api('/my-store/analytics?days=30&tz=' + encodeURIComponent(TZ)).then(function (r) { if (r.ok && r.data.success) S.data = r.data; });
    var p2 = S.api('/my-store/carts?limit=25&status=' + S.cartFilter + before).then(function (r) {
      if (!r.ok || !r.data.success) { S.carts = { error: 'Could not load carts.' }; return; }
      S.cartsDone = r.data.carts.length < 25;
      S.carts = more ? S.carts.concat(r.data.carts) : r.data.carts;
    });
    Promise.all([p1, p2]).then(function () { if (S.tab === 'carts') renderCarts(); });
  }

  // ------------------------------------------------------------- events
  function eventText(e) {
    var d = e.detail || {};
    switch (e.type) {
      case 'cart': return (e.title ? esc(e.title) + ' · ' : '') + num(d.items) + ' item(s) · ' + money(d.total, d.currency);
      case 'order': return money(d.total, d.currency) + ' · ' + num(d.items) + ' item(s)' + (d.attributed ? ' · from ' + esc(d.attributed.replace(/_/g, ' ')) : '');
      case 'product_view': return esc(e.title || 'Product') + (d.views > 1 ? ' · viewed ' + num(d.views) + '×' : '');
      case 'push_sent': return esc(e.title) + (d.status && d.status !== 'sent' ? ' · ' + esc(d.status) : '');
      case 'push_clicked': return esc(e.title);
      case 'campaign_sent': return esc(e.title) + ' · ' + num(d.sent) + ' sent';
      case 'campaign_clicked': return esc(e.title || 'Campaign');
      default: return '';
    }
  }
  function who(e) {
    var parts = [];
    if (e.subscriber) parts.push('Subscriber #' + e.subscriber);
    if (e.browser) parts.push(e.browser);
    return parts.join(' · ');
  }
  function eventRow(e) {
    var m = U().EVENT_ICON[e.type] || ['spark', 'ti'];
    var txt = eventText(e);
    return U().row({ tile: U().tile(m[0], m[1], 42), title: esc(EVENT_LABEL[e.type] || e.type) + (txt ? ' · <span style="font-weight:400">' + txt + '</span>' : ''), meta: esc(who(e)),
      end: '<time class="muted" style="font-size:12px;white-space:nowrap" title="' + esc(fullTime(e.at)) + '">' + esc(U().shortAgo(e.at)) + '</time>' });
  }
  function renderEvents() {
    var types = [['all', 'All events'], ['subscribed', 'New subscribers'], ['visit', 'Visits'], ['product_view', 'Product views'], ['cart', 'Carts'], ['order', 'Orders'],
      ['push_sent', 'Notifications sent'], ['push_clicked', 'Notification clicks'], ['campaign_sent', 'Campaigns'], ['campaign_clicked', 'Campaign clicks']];
    var controls = '<div class="hd"><h3>Live <em>events.</em></h3><div class="r feed-tools">' +
      '<select data-act="etype" aria-label="Event type">' + types.map(function (x) { return '<option value="' + x[0] + '"' + (S.eventType === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'; }).join('') + '</select>' +
      '<label class="live-tg"><input type="checkbox" data-act="live"' + (S.live ? ' checked' : '') + '> <span class="dot' + (S.live ? '' : ' off') + '"></span>' + (S.live ? 'Streaming' : 'Paused') + '</label></div></div>';
    var list;
    if (S.events === null) list = loading();
    else if (S.events.error) list = errorBox(S.events.error);
    else if (!S.events.length) list = U().empty('bottle', 'No events yet', 'Subscriber activity — visits, product views, carts, orders and notification clicks — shows up here in real time.');
    else list = S.events.map(eventRow).join('') + (S.eventsDone ? '' : '<div class="more"><button class="btn sm o" data-act="moreevents">Load older</button></div>');
    S.el.innerHTML = shell('<section class="card clip">' + controls + list + '</section>');
  }

  function loadEvents(mode) {
    var before = mode === 'more' && S.events && S.events.length ? '&before=' + encodeURIComponent(S.events[S.events.length - 1].at) : '';
    if (!mode) { S.events = null; renderEvents(); }
    S.api('/my-store/events?limit=50&type=' + S.eventType + before).then(function (r) {
      if (!r.ok || !r.data.success) { if (mode !== 'poll') { S.events = { error: 'Could not load events.' }; } return; }
      if (mode === 'more') { S.events = S.events.concat(r.data.events); S.eventsDone = r.data.events.length < 50; }
      else if (mode === 'poll') {
        if (!Array.isArray(S.events)) S.events = [];
        var seen = {}; S.events.forEach(function (e) { seen[e.type + e.at + e.subscriber] = 1; });
        var fresh = r.data.events.filter(function (e) { return !seen[e.type + e.at + e.subscriber]; });
        if (!fresh.length) return;
        S.events = fresh.concat(S.events).slice(0, 300);
      } else { S.events = r.data.events; S.eventsDone = r.data.events.length < 50; }
    }).then(function () { if (S.tab === 'events') renderEvents(); });
  }

  function startLive() {
    stopLive();
    if (!S.live || S.tab !== 'events') return;
    S.timer = setInterval(function () {
      if (!document.hidden && S.el && document.body.contains(S.el) && S.tab === 'events') loadEvents('poll');
      else if (!S.el || !document.body.contains(S.el) || S.el.closest('.hidden')) stopLive();
    }, 15000);
  }

  // ------------------------------------------------------------- routing
  function show(tab) {
    S.tab = tab;
    stopLive();
    if (tab === 'overview') { if (S.data && !S.data.error && S.data.days === S.days) renderOverview(); else loadOverview(); }
    else if (tab === 'carts') loadCarts(false);
    else { loadEvents(); startLive(); }
  }

  function onClick(ev) {
    var t = ev.target.closest('[data-act]');
    if (!t || !S.el.contains(t)) return;
    var act = t.getAttribute('data-act');
    if (act === 'tab') show(t.getAttribute('data-tab'));
    else if (act === 'days') { S.days = Number(t.getAttribute('data-days')); S.data = null; loadOverview(); }
    else if (act === 'metric') { S.metric = t.getAttribute('data-m'); renderOverview(); }
    else if (act === 'cartfilter') { S.cartFilter = t.getAttribute('data-f'); loadCarts(false); }
    else if (act === 'morecarts') loadCarts(true);
    else if (act === 'moreevents') loadEvents('more');
    else if (act === 'retry') show(S.tab);
  }
  function onChange(ev) {
    var t = ev.target;
    var act = t.getAttribute && t.getAttribute('data-act');
    if (act === 'etype') { S.eventType = t.value; loadEvents(); }
    if (act === 'live') { S.live = t.checked; renderEvents(); startLive(); if (S.live) loadEvents('poll'); }
  }

  window.RetnerAnalytics = {
    mount: function (el, opts) {
      if (!el) return;
      if (S.el !== el) { S.el = el; el.addEventListener('click', onClick); el.addEventListener('change', onChange); }
      S.api = opts.api;
      S.data = null;
      if (opts.cartFilter) S.cartFilter = opts.cartFilter;
      show(opts.tab || S.tab || 'overview');
    },
    stop: function () { stopLive(); },
  };
})();
