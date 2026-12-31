/* Retner SmartPush dashboard (served at /store-admin).
 * Views: home (Overview), campaigns, creator, subscribers, segments, contacts,
 * popups, analytics, automations, plan, settings. Reuses RetnerAnalytics,
 * RetnerAutomations, RetnerMedia, RetnerPreview and RetnerCampaigns from /js and
 * the RUI components from /app/ui.js. Every number shown comes from the API. */
(function () {
  'use strict';

  // ------------------------------------------------------------ helpers
  var $ = function (id) { return document.getElementById(id); };
  var U = window.RUI;
  var esc = U.esc, num = U.num;
  function money(n, cur) {
    try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR', maximumFractionDigits: 0 }).format(Number(n) || 0); }
    catch (e) { return '₹' + num(Math.round(Number(n) || 0)); }
  }
  function usd(n) { return '$' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
  function ago(iso) {
    if (!iso) return '—';
    var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    if (s < 7 * 86400) return Math.round(s / 86400) + ' d ago';
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }
  function dateShort(iso) { return iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; }
  function dayMonth(iso) { return iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'; }
  function tz() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } }
  function plural(n, one, many) { return Number(n) === 1 ? one : (many || one + 's'); }
  function hydrateIcons(root) {
    (root || document).querySelectorAll('[data-i]').forEach(function (el) {
      el.outerHTML = U.i(el.getAttribute('data-i'), Number(el.getAttribute('data-s')) || 0);
    });
    (root || document).querySelectorAll('[data-logo]').forEach(function (el) {
      if (!el.querySelector('.logo-ico')) el.insertAdjacentHTML('afterbegin', U.logo(30));
    });
  }
  var toastTimer;
  function toast(text, kind) {
    var old = document.querySelector('.toast'); if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.setAttribute('role', 'status');
    el.innerHTML = U.i(kind === 'err' ? 'info' : kind === 'ok' ? 'check' : 'bell', 16) + '<span></span>';
    el.querySelector('span').textContent = text;
    document.body.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.remove(); }, kind === 'err' ? 7000 : 4000);
  }

  // ------------------------------------------------------------ session
  window.store = null;
  // Read before the login token is taken out of the address: ?view=, ?segment=, ?tour= and ?tip= are used after start-up.
  var openedWith = window.location.search;
  var injected = window.__RETNER_STORE__ || null;
  if (injected && typeof injected === 'object') {
    window.store = injected;
    try { localStorage.setItem('store', JSON.stringify(injected)); } catch (e) { /* private mode */ }
    if (window.history.replaceState) window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
  } else {
    try { window.store = JSON.parse(localStorage.getItem('store') || 'null'); } catch (e) { window.store = null; }
    if (window.store && !window.store.token) window.store = null;
  }

  function sessionExpired() {
    try { localStorage.removeItem('store'); } catch (e) { /* ignore */ }
    window.store = null;
    $('app').classList.remove('on');
    $('login').classList.remove('hidden');
  }
  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf('/my-store/') === 0 && window.store && window.store.token) {
      init = Object.assign({}, init || {});
      init.headers = Object.assign({}, init.headers || {}, { Authorization: 'Bearer ' + window.store.token });
      return nativeFetch(input, init).then(function (r) { if (r.status === 401) sessionExpired(); return r; });
    }
    return nativeFetch(input, init);
  };
  function api(path, options) {
    var opts = Object.assign({}, options || {});
    if (opts.body && typeof opts.body !== 'string') {
      opts.body = JSON.stringify(opts.body);
      opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    }
    return window.fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) { return { ok: res.ok, status: res.status, data: data || {} }; });
    }).catch(function () { return { ok: false, status: 0, data: { error: 'Could not reach the server. Check your connection.' } }; });
  }

  // ------------------------------------------------------------ router + shell
  var VIEWS = ['home', 'campaigns', 'creator', 'subscribers', 'segments', 'contacts', 'popups', 'integrations', 'analytics', 'visitors', 'live', 'personas', 'intent', 'identified', 'automations', 'pass', 'passpopup', 'smartpopups', 'plan', 'settings'];
  var ALIAS = { dashboard: 'home', login: 'pass', 'shopper-login': 'pass', otp: 'pass', 'shopper-popup': 'passpopup', 'login-popup': 'passpopup', 'smart-popups': 'smartpopups', smart: 'smartpopups', overview: 'home', campaign: 'creator', history: 'campaigns', 'automation-editor': 'automations', audiences: 'segments', upgrade: 'plan', billing: 'plan', usage: 'plan', webhooks: 'integrations', 'live-activity': 'live', persona: 'personas', 'shopper-personas': 'personas', 'high-intent': 'intent', 'identified-users': 'identified' };
  var TITLE = { home: 'Overview', campaigns: 'Campaigns', creator: 'New campaign', automations: 'Automations', popups: 'Popups', pass: 'Shopper login', passpopup: 'Shopper popup', smartpopups: 'Smart popups', integrations: 'Integrations', subscribers: 'Subscribers', segments: 'Segments', contacts: 'Contacts', analytics: 'Analytics', visitors: 'Visitor overview', live: 'Live activity', personas: 'Personas', intent: 'High-intent users', identified: 'Identified users', plan: 'Plan & billing', settings: 'Settings' };
  var GROUP = { campaigns: 'Engage', creator: 'Campaigns', automations: 'Engage', popups: 'Engage', pass: 'Engage', passpopup: 'Engage', smartpopups: 'Engage', integrations: 'Engage', subscribers: 'Audience', segments: 'Audience', contacts: 'Audience', analytics: 'Insights', visitors: 'Visitors', live: 'Visitors', personas: 'Visitors', intent: 'Visitors', identified: 'Visitors', plan: 'Account', settings: 'Account' };
  var BNAV_GROUP = { subscribers: 'audience', segments: 'audience', contacts: 'audience', automations: 'more', popups: 'more', pass: 'more', passpopup: 'more', smartpopups: 'more', integrations: 'more', analytics: 'more', visitors: 'more', live: 'more', personas: 'more', intent: 'more', identified: 'more', plan: 'more', settings: 'more' };
  // Dashboard view -> tab of the visitors module (js/visitors.js).
  var VISITOR_TAB = { visitors: 'overview', live: 'live', personas: 'personas', intent: 'intent', identified: 'identified' };
  var current = null;
  var loaders = {};
  function showView(name, opts) {
    name = ALIAS[name] || name;
    if (VIEWS.indexOf(name) === -1) name = 'home';
    if (current === 'analytics' && name !== 'analytics' && window.RetnerAnalytics) window.RetnerAnalytics.stop();
    if (VISITOR_TAB[current] && current !== name && window.RetnerVisitors) window.RetnerVisitors.stop();
    if (current === 'home' && name !== 'home') stopHomeLive();
    VIEWS.forEach(function (v) { $('view-' + v).classList.toggle('on', v === name); });
    var navKey = name === 'creator' ? 'campaigns' : name;
    document.querySelectorAll('#topnav [data-view]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === navKey); });
    // The sidebar list scrolls on short screens: keep the current page's entry in sight.
    var nav = $('topnav'), cur = nav && nav.querySelector('button.active');
    if (cur && nav.clientHeight) {
      var at = cur.offsetTop - nav.offsetTop;
      if (at < nav.scrollTop) nav.scrollTop = Math.max(0, at - 8);
      else if (at + cur.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = at + cur.offsetHeight - nav.clientHeight + 8;
    }
    document.querySelectorAll('#bnav button').forEach(function (b) {
      var g = b.getAttribute('data-group');
      b.classList.toggle('active', g ? BNAV_GROUP[name] === g : (b.getAttribute('data-view') === navKey && !b.classList.contains('plus')));
    });
    $('crumb').innerHTML = (GROUP[name] ? '<button type="button" data-view="' + (name === 'creator' ? 'campaigns' : name) + '">' + esc(GROUP[name]) + '</button>' + U.i('chev', 13) : '') + '<b>' + esc(TITLE[name]) + '</b>';
    current = name;
    closeOverlays();
    if (!(opts && opts.silent) && window.location.hash !== '#' + name) window.history.pushState({ view: name }, '', '#' + name);
    window.scrollTo({ top: 0 });
    if (loaders[name]) loaders[name]();
  }
  window.addEventListener('popstate', function () { var h = window.location.hash.replace('#', ''); if (h) showView(h, { silent: true }); });
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-view]') : null;
    if (b && !b.closest('#rpPreview')) { e.preventDefault(); showView(b.getAttribute('data-view')); }
  });
  // Drawer (mobile), store menu, bell popover
  function openDrawer(open) { $('side').classList.toggle('open', open); $('scrim').classList.toggle('hidden', !open); }
  function closeOverlays() { openDrawer(false); $('storeMenu').classList.add('hidden'); $('storeBtn').setAttribute('aria-expanded', 'false'); $('bellPop').classList.add('hidden'); }
  $('menuBtn').addEventListener('click', function () { openDrawer(true); });
  $('moreBtn').addEventListener('click', function () { openDrawer(true); });
  $('scrim').addEventListener('click', function () { openDrawer(false); });
  $('storeBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    var m = $('storeMenu'), open = m.classList.contains('hidden');
    m.classList.toggle('hidden', !open); $('storeBtn').setAttribute('aria-expanded', String(open));
  });
  var ideasLoaded = false;
  $('bellBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    var p = $('bellPop'), open = p.classList.contains('hidden');
    closeOverlays();
    if (!open) return;
    p.classList.remove('hidden');
    try { localStorage.setItem('bell_seen_' + (window.store && window.store.id), new Date().toDateString()); } catch (err) { /* ignore */ }
    updateBellDot();
    if (!ideasLoaded) { ideasLoaded = true; loadIdeas(); loadTipLine(); }
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest) return;
    if (!e.target.closest('#bellPop') && !e.target.closest('#bellBtn')) $('bellPop').classList.add('hidden');
    if (!e.target.closest('.store')) $('storeMenu').classList.add('hidden');
  });

  // ------------------------------------------------------------ login
  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('loginBtn'); btn.disabled = true; btn.textContent = 'Signing in…';
    $('loginError').classList.add('hidden');
    api('/store-login', { method: 'POST', body: { storeId: $('storeId').value.trim(), password: $('password').value } }).then(function (r) {
      btn.disabled = false; btn.textContent = 'Sign in';
      if (r.ok && r.data.success) {
        window.store = r.data.store;
        try { localStorage.setItem('store', JSON.stringify(window.store)); } catch (err) { /* ignore */ }
        initApp();
      } else {
        $('loginError').textContent = r.data.error || 'Could not sign in. Check your store ID and password.';
        $('loginError').classList.remove('hidden');
      }
    });
  });
  $('logoutBtn').addEventListener('click', function () { sessionExpired(); window.location.hash = ''; });
  $('helpBtn').addEventListener('click', function () { closeOverlays(); openGuide(); });
  $('guideBtn').addEventListener('click', function () { closeOverlays(); openGuide(); });
  var bellText = '';
  function updateBellDot() {
    var seen = ''; try { seen = localStorage.getItem('bell_seen_' + (window.store && window.store.id)) || ''; } catch (e) { /* ignore */ }
    $('bellDot').classList.toggle('hidden', !(bellText || seen !== new Date().toDateString()));
    $('bellAlert').textContent = bellText || 'No new alerts. Campaigns, automations and subscriber updates will show here.';
    $('bellAlert').classList.toggle('warn', !!bellText);
  }

  // ------------------------------------------------------------ init
  function storeLabel() { return (window.store && (window.store.name || window.store.id)) || 'Your store'; }
  function initials(s) {
    var w = String(s || 'R').trim().split(/\s+/);
    if (w[0].length <= 3 && w.length > 1) return w[0].toUpperCase();
    return (w.length > 1 ? w[0].charAt(0) + w[1].charAt(0) : w[0].slice(0, 2)).toUpperCase();
  }
  function greeting() {
    var h = new Date().getHours();
    var part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    $('greeting').innerHTML = esc(part) + ', <em>' + esc(storeLabel()) + '.</em>';
  }
  function paintIdentity() {
    greeting();
    var n = storeLabel();
    $('avatar').textContent = initials(n); $('avatar').title = n;
    $('storeName').textContent = n;
    $('storeDomain').textContent = (window.store && window.store.domain) || (window.store && window.store.id ? window.store.id + '.myshopify.com' : '');
    if (!$('storeAv').querySelector('img')) $('storeAv').textContent = initials(n);
  }
  function initApp() {
    $('login').classList.add('hidden');
    $('app').classList.add('on');
    paintIdentity();
    if (window.RetnerMedia) window.RetnerMedia.attachAll(document);
    initCreator();
    // The saved session may carry an old store name; use the current one.
    api('/my-store/details').then(function (r) {
      var s = r.ok && r.data.success && r.data.store;
      if (!s) return;
      if (s.logo_url && /^https:\/\//.test(s.logo_url)) $('storeAv').innerHTML = '<img src="' + esc(s.logo_url) + '" alt="">';
      if (s.store_name && s.store_name !== window.store.name) {
        window.store.name = s.store_name;
        try { localStorage.setItem('store', JSON.stringify(window.store)); } catch (e) { /* ignore */ }
      }
      paintIdentity();
    });
    loadEntitlements().then(function () { renderTrialCard(); if (current === 'segments') applySegmentLock(); if (current === 'creator') renderSegments(); showPrompts(); });
    loadAutomationBadge();
    updateBellDot();
    var params = new URLSearchParams(openedWith);
    var q = params.get('view');
    // ?segment=key (from the Shopify app's Segments page) preselects the audience.
    if (params.get('segment')) pendingSegment = params.get('segment');
    // ?tour=1 (from the Shopify app) replays the guided tour.
    if (params.get('tour')) window.__startTour = true;
    // ?tip=<id> (from the Shopify app's ideas card) opens the creator with that template.
    if (params.get('tip')) { pendingTemplate = { id: Number(params.get('tip')), params: null }; }
    var h = window.location.hash.replace('#', '');
    showView(q || h || 'home', { silent: !!h });
  }

  // Sidebar trial / usage card (from /my-store/entitlements).
  function renderTrialCard() {
    var card = $('trialCard');
    var u = (ent && ent.usage) || null, tr = ent && ent.trial, p = ent && ent.plan;
    if (!ent || (!u && !tr)) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    var onTrial = !!(tr && tr.active);
    card.className = 'trial';
    if (onTrial) {
      var total = Number(tr.trial_days) || Math.max(1, Math.round((new Date(tr.ends_at) - new Date(tr.started_at)) / 864e5)) || 7;
      $('trialLbl').textContent = 'Free trial';
      $('trialDays').textContent = tr.days_left + ' ' + plural(tr.days_left, 'day') + ' left';
      $('trialBar').style.width = Math.min(100, Math.round(((total - tr.days_left) / total) * 100)) + '%';
      $('trialCta').innerHTML = 'Choose a plan ' + U.i('arr', 14);
    } else if (u) {
      var pct = Math.min(100, Number(u.percent) || 0);
      card.className = 'trial plain' + (pct >= 100 ? ' over' : pct >= 80 ? ' warn' : '');
      $('trialLbl').textContent = ((p && p.name) || 'Free') + ' plan · this month';
      $('trialDays').textContent = u.limit === null || u.unlimited ? num(u.used) + ' sent' : num(u.used) + ' of ' + num(u.limit);
      $('trialBar').style.width = (u.limit === null ? 0 : pct) + '%';
      $('trialCta').innerHTML = (p && p.selected ? 'Change plan ' : 'Choose a plan ') + U.i('arr', 14);
    } else card.classList.add('hidden');
    bellText = u && !onTrial && u.limit !== null && u.limit !== undefined && Number(u.percent) >= 80 ? 'You have used ' + Math.round(Number(u.percent)) + '% of this month\'s impressions.' : '';
    updateBellDot();
  }

  // "3 off" badge on Automations + cached automation state for Overview / palette.
  var AUTO_KEYS = ['welcome', 'abandoned_cart', 'browse_abandonment', 'price_drop', 'back_in_stock', 'order_thank_you', 'winback'];
  var AUTO_NAMES = { welcome: 'Welcome', abandoned_cart: 'Abandoned cart', browse_abandonment: 'Browse abandonment', price_drop: 'Price drop', back_in_stock: 'Back in stock', order_thank_you: 'Order thank-you', winback: 'Win-back' };
  var autoData = null;
  function loadAutomationBadge() {
    return api('/my-store/automations').then(function (r) {
      if (!r.ok || !r.data.success) return null;
      autoData = r.data;
      var off = AUTO_KEYS.filter(function (k) { return !(autoData.automations[k] && autoData.automations[k].enabled); }).length;
      $('autoOffBadge').textContent = off + ' off';
      $('autoOffBadge').classList.toggle('hidden', !off);
      return autoData;
    });
  }
  window.__retnerAutomationsChanged = function () { loadAutomationBadge(); };

  // ------------------------------------------------------------ overview
  var homeDays = 30, homeLiveTimer = null;
  loaders.home = function () { loadHome(); };
  function stopHomeLive() { if (homeLiveTimer) { clearInterval(homeLiveTimer); homeLiveTimer = null; } }
  function rangeText(d) { return 'last ' + d + ' days'; }
  function loadHome() {
    stopHomeLive();
    $('homeSub').textContent = 'Here’s who came back in the ' + rangeText(homeDays) + ' — and who’s still out there.';
    $('heroLbl').textContent = 'Open carts · ' + rangeText(homeDays);
    if (!$('heroObj').innerHTML) { $('heroObj').innerHTML = U.img('bag', 180); $('subsObj').innerHTML = U.img('phone', 92); }
    var q = '&tz=' + encodeURIComponent(tz());
    Promise.all([
      api('/my-store/stats'),
      api('/my-store/analytics?days=' + homeDays + q),
      homeDays === 30 ? Promise.resolve(null) : api('/my-store/analytics?days=30' + q),
      api('/my-store/segments'),
      autoData ? Promise.resolve(autoData) : loadAutomationBadge(),
    ]).then(function (rs) {
      var stats = rs[0].ok ? rs[0].data : null;
      var a = rs[1].ok && rs[1].data.success ? rs[1].data : null;
      var a30 = homeDays === 30 ? a : (rs[2] && rs[2].ok && rs[2].data.success ? rs[2].data : null);
      var segs = {}; ((rs[3].ok && rs[3].data.segments) || []).forEach(function (s) { segs[s.key] = Number(s.count) || 0; });
      var segOk = rs[3].ok && rs[3].data.success;
      var autos = rs[4];
      if (stats && stats.usage && !ent) ent = stats.entitlements || null;
      renderHero(a);
      renderSubsCard(a, segOk ? segs : null);
      renderJourney(a30, segOk ? segs : null);
      renderJobs(stats, a, segOk ? segs : null, autos);
      renderRecent(stats);
    });
    loadHomeLive();
    homeLiveTimer = setInterval(function () { if (!document.hidden && current === 'home') loadHomeLive(); }, 30000);
  }
  function renderHero(a) {
    var f = a && a.cartFunnel;
    if (!f) {
      $('heroVal').textContent = '—';
      $('heroText').textContent = 'Cart data could not be loaded. Refresh to try again.';
      $('heroChips').innerHTML = '';
      return;
    }
    var open = Number(f.open_now) || 0, tracked = Number(f.tracked) || 0, reminded = Number(f.reminded) || 0, rec = Number(f.recovered) || 0;
    $('heroVal').textContent = money(f.open_value);
    $('heroText').textContent = tracked
      ? (open ? 'is still sitting in ' + num(open) + ' open ' + plural(open, 'cart') + '. ' : 'No carts are still open. ') +
        num(reminded) + ' of ' + num(tracked) + ' carts got a reminder, and ' + num(rec) + ' ' + plural(rec, 'shopper') + ' came back to buy.'
      : 'No carts tracked in the ' + rangeText(homeDays) + ' yet. Carts appear once subscribers add products on your store.';
    $('heroChips').innerHTML = tracked ? U.chip(num(rec) + ' recovered ' + U.i('check', 13), 'wt') + U.chip(num(open) + ' still open', 'gl') : '';
  }
  // All-time sign-ups per day: total at the end of each day of the period.
  function allTimeSeries(a) {
    var rows = a.series || [], allTime = Number(a.subscribers && a.subscribers.all_time) || 0;
    var after = 0, out = new Array(rows.length);
    for (var n = rows.length - 1; n >= 0; n--) { out[n] = allTime - after; after += Number(rows[n].subscribers) || 0; }
    return out;
  }
  function renderSubsCard(a, segs) {
    if (!a) { $('subsVal').textContent = '—'; $('subsMeta').textContent = 'Could not load subscribers.'; $('subsChart').innerHTML = ''; return; }
    $('subsVal').textContent = num(a.subscribers.active);
    var gained = a.totals.subscribers.value;
    $('subsMeta').innerHTML = '<span class="pl">+' + num(gained) + '</span><span>in ' + homeDays + ' days' + (segs ? ' · ' + num(segs.active_7d) + ' active this week' : '') + '</span>';
    $('subsChart').innerHTML = U.area(allTimeSeries(a), { h: 150, fillOp: 0.28, title: 'Subscribers over the ' + rangeText(homeDays) });
  }
  // The kite string: one gentle wave with exactly one loop between items 3 and 4.
  function stringSvg() {
    var SY = function (x) { return 36 + 7 * Math.sin(x / 1000 * Math.PI * 2); };
    var L = 548, R = 612, d = '';
    for (var x = 0; x <= L; x += 6) d += (x ? ' L' : 'M') + x + ' ' + SY(x).toFixed(1);
    var y1 = SY(L), y2 = SY(R);
    d += ' C ' + (L + 26) + ' ' + (y1 + 2) + ', ' + (L + 48) + ' ' + (y1 + 14) + ', ' + (L + 44) + ' ' + (y1 + 34) + ' C ' + (L + 40) + ' ' + (y1 + 54) + ', ' + (L + 6) + ' ' + (y1 + 52) + ', ' + (L + 6) + ' ' + (y1 + 32) + ' C ' + (L + 6) + ' ' + (y1 + 12) + ', ' + (L + 34) + ' ' + (y2 - 1) + ', ' + R + ' ' + y2;
    for (var x2 = R + 6; x2 <= 1000; x2 += 6) d += ' L' + x2 + ' ' + SY(x2).toFixed(1);
    return { svg: '<svg class="str" viewBox="0 0 1000 262" preserveAspectRatio="none" aria-hidden="true"><path d="' + d + '" fill="none" stroke="#202923" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>', SY: SY };
  }
  function renderJourney(a, segs) {
    var f = a && a.cartFunnel, subs = a ? Number(a.subscribers.active) : null;
    var tracked = f ? Number(f.tracked) : null;
    var visited = segs ? segs.active_30d : null;
    var items = [
      ['phone', 'tg', subs, 'Subscribers', '', '', 9, 44],
      ['bottle', 'tg', visited, 'Visited the store', subs ? U.pctText(visited, subs) + ' of subscribers' : '', '#E3F5EA', 28, 38],
      ['bag', 'tp', tracked, 'Started a cart', '', '', 46, 50],
      ['plane', 'tm', f ? f.reminded : null, 'Got a reminder', tracked ? U.pctText(f.reminded, tracked) + ' of carts' : '', '#FFF1CC', 71, 38],
      ['coins', 'tg', f ? f.recovered : null, 'Came back and bought', tracked ? U.pctText(f.recovered, tracked) + ' of carts' : '', '#E3F5EA', 90, 44],
    ];
    var s = stringSvg();
    $('journey').innerHTML = s.svg + items.map(function (h) {
      return '<div class="hang" style="left:' + h[6] + '%;top:' + s.SY(h[6] * 10).toFixed(1) + 'px"><span class="cord" style="height:' + h[7] + 'px"></span>' +
        '<span class="bub ' + h[1] + '">' + U.img(h[0], 60) + '</span><span class="n num">' + U.numOrDash(h[2]) + '</span><small>' + h[3] + '</small>' +
        (h[4] ? '<span class="pct" style="background:' + h[5] + '">' + h[4] + '</span>' : '') + '</div>';
    }).join('');
  }
  function renderJobs(stats, a, segs, autos) {
    var f = a && a.cartFunnel;
    var last = stats && stats.recentCampaigns && stats.recentCampaigns.filter(function (c) { return !c.status || c.status === 'sent'; })[0];
    var running = autos ? AUTO_KEYS.filter(function (k) { return autos.automations[k] && autos.automations[k].enabled; }).length : null;
    var off = running === null ? null : AUTO_KEYS.length - running;
    var monthAuto = ent && ent.usage && ent.usage.automations !== undefined ? ent.usage.automations : null;
    var winOn = autos && autos.automations.winback && autos.automations.winback.enabled;
    var cards = [
      { cls: 'j1', lbl: 'Marketing', icon: 'megaphone', size: 92, title: 'Campaigns', go: 'campaigns',
        text: stats ? num(stats.campaigns) + ' sent · ' + num(stats.totalImpressions) + ' delivered all time' : '—',
        chip: last ? U.chip('Last: ' + esc(last.title) + ' · ' + num(last.sent_count), 'data') : U.chip('No campaigns yet', 'data') },
      { cls: 'j2', lbl: 'Sales', icon: 'coupon', size: 92, title: 'Cart recovery', go: 'carts',
        text: f ? num(f.open_now) + ' open ' + plural(f.open_now, 'cart') + ' · ' + money(f.open_value) : '—',
        chip: f ? U.chip(num(f.recovered) + ' recovered', 'rec') : '' },
      { cls: 'j3', lbl: 'Engagement', icon: 'alarm', size: 88, title: 'Automations', go: 'automations',
        text: running === null ? '—' : running + ' of ' + AUTO_KEYS.length + ' running' + (monthAuto !== null ? ' · ' + num(monthAuto) + ' sent this month' : ''),
        chip: off === null ? '' : off ? U.chip(off + ' to switch on', 'cv') : U.chip('All running', 'cv') },
      { cls: 'j4', lbl: 'Retention', icon: 'medal', size: 88, title: 'Win-back', go: winOn ? 'automations' : 'winback',
        text: segs ? num(segs.inactive_30d) + ' inactive for 30+ days' : '—',
        chip: autos ? (winOn ? U.chip('Running', 'cv') : U.chip('Set up in 1 min', 'ok')) : '' },
    ];
    $('jobs').innerHTML = cards.map(function (c) {
      return '<button type="button" class="job ' + c.cls + '" data-job="' + c.go + '"><span class="lbl">' + c.lbl + '</span><span class="o">' + U.img(c.icon, c.size) + '</span>' +
        '<h3>' + c.title + '</h3><p>' + c.text + '</p><span class="jf">' + c.chip + U.i('arr', 16) + '</span></button>';
    }).join('');
  }
  $('jobs').addEventListener('click', function (e) {
    var b = e.target.closest('[data-job]'); if (!b) return;
    var go = b.getAttribute('data-job');
    if (go === 'carts') { window.__analyticsTab = 'carts'; showView('analytics'); }
    else if (go === 'winback') { window.__openAutomation = 'winback'; showView('automations'); }
    else showView(go);
  });
  function campaignTile(c) { return c.type === 'flash' ? U.tile('alarm', 'tp', 42) : U.tile('megaphone', 'tm', 42); }
  function sentChip(c) {
    if (c.status && c.status !== 'sent' && window.RetnerCampaigns) return window.RetnerCampaigns.statusBadge(c);
    return U.chip('Sent ' + U.i('check', 12), 'ok sm');
  }
  function segmentLabel(key) { return window.RetnerCampaigns ? window.RetnerCampaigns.segmentName(key) : 'All subscribers'; }
  function renderRecent(stats) {
    var recent = (stats && stats.recentCampaigns) || null;
    if (!recent) { $('recentList').innerHTML = U.empty('', 'Could not load campaigns', 'Refresh to try again.'); return; }
    $('recentList').innerHTML = recent.length ? recent.slice(0, 3).map(function (c) {
      var sent = Number(c.sent_count) || 0, delivered = !c.status || c.status === 'sent';
      return U.row({ cls: 'click', attrs: ' data-view="campaigns"', tile: campaignTile(c), title: esc(c.title), meta: esc(dayMonth(c.created_at)) + ' · ' + esc(segmentLabel(c.segment)),
        chips: (c.type === 'flash' ? U.chip('⚡ Flash', 'data sm') : '') + sentChip(c),
        value: delivered ? num(sent) : '—', sub: delivered && sent && c.clicks !== null && c.clicks !== undefined ? U.pctText(c.clicks, sent) + ' CTR' : '—' });
    }).join('') : U.empty('megaphone', 'No campaigns yet', 'Send your first notification in a few clicks.', '<button class="btn k sm" data-view="creator">New campaign</button>');
  }
  function liveRow(e) {
    var m = U.EVENT_ICON[e.type] || ['spark', 'ti', e.type];
    var d = e.detail || {};
    var title = m[2];
    if (e.type === 'push_sent' && e.title) title = 'Sent · ' + e.title;
    else if (e.type === 'order') title = 'Placed an order · ' + money(d.total, d.currency);
    else if (e.type === 'cart' && e.title) title = 'Updated cart · ' + e.title;
    else if (e.type === 'product_view' && e.title) title = 'Viewed ' + e.title;
    else if ((e.type === 'campaign_sent' || e.type === 'campaign_clicked' || e.type === 'push_clicked') && e.title) title = m[2] + ' · ' + e.title;
    return U.row({ tile: U.tile(m[0], m[1], 42), title: esc(title), meta: e.subscriber ? 'Subscriber #' + esc(e.subscriber) : esc(e.browser || ''), end: '<span class="muted" style="font-size:12px;white-space:nowrap" title="' + esc(new Date(e.at).toLocaleString('en-IN')) + '">' + esc(U.shortAgo(e.at)) + '</span>' });
  }
  window.RetnerLiveRow = liveRow;
  function loadHomeLive() {
    api('/my-store/events?limit=3&type=all').then(function (r) {
      if (!r.ok || !r.data.success) { $('homeLive').innerHTML = U.empty('', 'Live events could not be loaded', 'Refresh to try again.'); return; }
      var ev = r.data.events || [];
      $('homeLive').innerHTML = ev.length ? ev.slice(0, 3).map(liveRow).join('') : U.empty('bottle', 'No activity yet', 'Visits, carts, orders and clicks from subscribers show up here in real time.');
    });
  }
  $('homeLiveLink').addEventListener('click', function () { window.__analyticsTab = 'events'; showView('analytics'); });
  $('heroSend').addEventListener('click', function () { pendingSegment = 'cart_30d'; showView('creator'); });
  $('heroView').addEventListener('click', function () { window.__analyticsTab = 'carts'; window.__cartFilter = 'open'; showView('analytics'); });
  $('homeRange').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    homeDays = Number(b.getAttribute('data-days'));
    $('homeRange').querySelectorAll('button').forEach(function (x) { x.classList.toggle('active', x === b); });
    loadHome();
  });

  // ------------------------------------------------------------ campaigns (history)
  var histFilter = 'all', histQuery = '', histPage = 0, HIST_PAGE = 10;
  loaders.campaigns = function () { loadCampaignHistory(); };
  function loadCampaignHistory() {
    if (!window.allCampaigns) {
      $('campBand').innerHTML = U.bandSkeleton('b-m', 'megaphone', ['Campaigns sent', 'Delivered', 'Avg. click rate', 'Attributed revenue']);
      $('historyTableBody').innerHTML = '<tr><td colspan="7">' + U.skelRows(4) + '</td></tr>';
    }
    api('/my-store/campaigns').then(function (r) {
      if (!r.ok) {
        $('campBand').innerHTML = U.band('b-m', 'megaphone', [['Campaigns sent', '—', ''], ['Delivered', '—', ''], ['Avg. click rate', '—', ''], ['Attributed revenue', '—', '']]);
        $('historyTableBody').innerHTML = '<tr><td colspan="7">' + U.empty('', 'Could not load campaigns', 'Refresh to try again.') + '</td></tr>';
        return;
      }
      var list = r.data.campaigns || [];
      window.allCampaigns = list;
      var isDel = function (c) { return !window.RetnerCampaigns || window.RetnerCampaigns.isDelivered(c); };
      var delivered = list.filter(isDel);
      var imp = 0, clicks = 0, rev = 0, month = 0, now = new Date();
      delivered.forEach(function (c) {
        imp += Number(c.sent_count) || 0; clicks += Number(c.clicks) || 0; rev += Number(c.revenue) || 0;
        var d = new Date(c.created_at); if (d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()) month++;
      });
      var scope = list.length >= 50 ? 'latest 50 campaigns' : 'all time';
      $('campBand').innerHTML = U.band('b-m', 'megaphone', [
        ['Campaigns sent', num(delivered.length), num(month) + ' this month'],
        ['Delivered', num(imp), scope],
        ['Avg. click rate', imp ? (Math.round((clicks / imp) * 1000) / 10) + '%' : '—', imp ? num(clicks) + ' clicks · typical range 1–3%' : 'no deliveries yet'],
        ['Attributed revenue', rev > 0 ? money(rev) : '—', rev > 0 ? 'from notification clicks' : 'Not attributed yet'],
      ]);
      $('count-all').textContent = list.length;
      $('count-sent').textContent = delivered.length;
      $('count-scheduled').textContent = list.filter(function (c) { return c.status === 'scheduled'; }).length;
      renderHistory();
    });
  }
  window.loadCampaignHistory = loadCampaignHistory;
  function renderHistory() {
    var list = window.allCampaigns || [];
    var rows = histFilter === 'all' ? list : histFilter === 'scheduled' ? list.filter(function (c) { return c.status === 'scheduled'; }) : list.filter(function (c) { return !window.RetnerCampaigns || window.RetnerCampaigns.isDelivered(c); });
    if (histQuery) { var q = histQuery.toLowerCase(); rows = rows.filter(function (c) { return (String(c.title || '') + ' ' + String(c.message || '')).toLowerCase().indexOf(q) !== -1; }); }
    var pages = Math.max(1, Math.ceil(rows.length / HIST_PAGE));
    if (histPage >= pages) histPage = pages - 1;
    var slice = rows.slice(histPage * HIST_PAGE, (histPage + 1) * HIST_PAGE);
    $('historyTableBody').innerHTML = slice.length
      ? slice.map(function (c) { return window.RetnerCampaigns ? window.RetnerCampaigns.historyRow(c) : '<tr><td colspan="7">' + esc(c.title) + '</td></tr>'; }).join('')
      : '<tr><td colspan="7">' + U.empty('megaphone', histQuery ? 'No campaigns match “' + esc(histQuery) + '”' : 'Nothing here yet', histFilter === 'all' && !histQuery ? 'Create your first campaign to reach every subscriber.' : 'No campaigns match this filter.', histFilter === 'all' && !histQuery ? '<button class="btn k sm" data-view="creator">New campaign</button>' : '') + '</td></tr>';
    $('campPager').classList.toggle('hidden', rows.length <= HIST_PAGE);
    $('campPagerNote').textContent = rows.length ? (histPage * HIST_PAGE + 1) + '–' + (histPage * HIST_PAGE + slice.length) + ' of ' + num(rows.length) : '';
    $('campPrev').disabled = histPage === 0; $('campNext').disabled = histPage >= pages - 1;
  }
  $('histTabs').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    histFilter = b.getAttribute('data-f'); histPage = 0;
    $('histTabs').querySelectorAll('button').forEach(function (x) { x.classList.toggle('active', x === b); });
    renderHistory();
  });
  var campSearchTimer; $('campSearch').addEventListener('input', function () { clearTimeout(campSearchTimer); campSearchTimer = setTimeout(function () { histQuery = $('campSearch').value.trim(); histPage = 0; renderHistory(); }, 200); });
  $('campPrev').addEventListener('click', function () { histPage = Math.max(0, histPage - 1); renderHistory(); });
  $('campNext').addEventListener('click', function () { histPage++; renderHistory(); });
  $('processBtn').addEventListener('click', function () {
    var b = $('processBtn'); b.disabled = true;
    api('/my-store/run-automations', { method: 'POST' }).then(function (r) {
      b.disabled = false;
      if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not run now.', 'err');
      var s = r.data.summary || {};
      toast('Done: ' + num(s.scheduledCampaigns) + ' scheduled campaigns and ' + num((s.abandoned || 0) + (s.browse || 0) + (s.winback || 0) + (s.welcome || 0)) + ' automation notifications sent. This also runs every 5 minutes.', 'ok');
      loadCampaignHistory();
    });
  });

  // ------------------------------------------------------------ creator
  var TEMPLATES = [
    { name: 'Flash sale', type: 'flash', title: '⚡ Flash sale: 30% off today only', msg: 'Our biggest prices of the season end tonight. Grab your favourites before they are gone!', btn: 'Shop the sale' },
    { name: 'New arrival', type: 'regular', title: 'Just landed: new arrivals 🆕', msg: 'Fresh styles are in. Be the first to see what is new this week.', btn: 'See new arrivals' },
    { name: 'Back in stock', type: 'regular', title: 'It is back in stock 📦', msg: 'The product you were waiting for is available again. It sold out fast last time.', btn: 'Buy now' },
    { name: 'Free shipping', type: 'regular', title: 'Free shipping this weekend 🚚', msg: 'No minimum order. Add what you love and we cover the delivery.', btn: 'Start shopping' },
    { name: 'Weekend offer', type: 'regular', title: 'Weekend treat inside 🎉', msg: 'Use the code below for an extra discount on your next order. Valid till Sunday.', btn: 'Claim offer' },
    { name: 'Thank you', type: 'regular', title: 'Thank you for being with us 💙', msg: 'A small gift for our community: an exclusive code for your next purchase.', btn: 'Redeem gift' },
  ];
  // Decorative 3D icon for a template chip, picked from its name.
  var TPL_ICONS = [[/black friday|diwali|sale live|mega|launch|festive|holi|eid|christmas|new year/i, 'megaphone'], [/stock|cart|arrival|bag/i, 'bag'], [/hour|last|ends|tonight|flash|low stock|urgent/i, 'alarm'],
    [/thank|order/i, 'coins'], [/price|drop|coupon|code/i, 'coupon'], [/ship|deliver/i, 'scooter'], [/reorder|refill|replenish/i, 'bottle'], [/miss|win|vip|loyal|back/i, 'medal'],
    [/pay|salary|cash/i, 'cash'], [/review|rate|feedback/i, 'chart'], [/bundle|weekend|offer|gift|deal/i, 'ticket']];
  function tplIcon(name) { for (var n = 0; n < TPL_ICONS.length; n++) if (TPL_ICONS[n][0].test(name)) return TPL_ICONS[n][1]; return 'ticket'; }
  var EMOJIS = ['🎉', '🔥', '⚡', '🆕', '🎁', '💥', '🛍️', '🛒', '💙', '❤️', '✨', '⭐', '🚚', '📦', '⏰', '🏷️', '💸', '🤑', '👀', '👉', '✅', '🙌', '😍', '🥳', '🎊', '🍫', '☕', '💪', '🏃', '👗', '👟', '💄', '🎧', '📱', '🏠', '🌟', '🙏', '😊', '🤩', '💯'];
  var cType = 'regular', scheduleMode = 'now', btnCount = 0, creatorReady = false, tplActive = null;

  // Template library: items from /my-store/tips?surface=creator (editable in the
  // master admin); the built-in list is the fallback while it loads or if it fails.
  var libraryTemplates = null, pendingTemplate = null;
  function applyTemplate(t) {
    $('campTitle').value = t.title || ''; $('campMsg').value = t.msg || '';
    setType(t.type === 'flash' ? 'flash' : 'regular');
    if (t.btn) { if (!btnCount) addBtnRow(); var bt = $('btn1Txt'); if (bt) bt.value = t.btn; }
    if (t.url) $('campUrl').value = t.url;
    if (t.discount) $('campDiscount').value = t.discount;
    counters(); preview();
    toast('Template applied. Edit the text and add your link.');
  }
  function tplChip(label, attrs, key) {
    var name = String(label).replace(/^[^\w]+/u, '').trim() || label;
    return '<button type="button" class="tchip' + (tplActive === key ? ' on' : '') + '" ' + attrs + '>' + U.img(tplIcon(name), 24) + esc(name) + '</button>';
  }
  function renderTemplateRow() {
    var items = libraryTemplates && libraryTemplates.length ? libraryTemplates : null;
    if (items) {
      $('tplRow').innerHTML = items.map(function (t) { return tplChip(t.title, 'data-tip-id="' + t.id + '" title="' + esc(t.body || '') + '"', 'tip' + t.id); }).join('');
    } else {
      $('tplRow').innerHTML = TEMPLATES.map(function (t, i) { return tplChip(t.name, 'data-tpl="' + i + '"', 'tpl' + i); }).join('');
    }
  }
  function loadTemplateLibrary() {
    api('/my-store/tips?surface=creator').then(function (r) {
      if (r.ok && r.data.success) { libraryTemplates = r.data.items || []; renderTemplateRow(); }
      if (pendingTemplate) { var pt = pendingTemplate; pendingTemplate = null; applyTemplate(pt.params || {}); if (pt.id) tipEvent(pt.id, 'used', 'creator'); }
    });
  }
  function initCreator() {
    if (creatorReady) return; creatorReady = true;
    renderTemplateRow();
    $('tplRow').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tpl], [data-tip-id]'); if (!b) return;
      if (b.hasAttribute('data-tip-id')) {
        var id = Number(b.getAttribute('data-tip-id'));
        var it = (libraryTemplates || []).filter(function (x) { return x.id === id; })[0]; if (!it) return;
        tplActive = 'tip' + id; renderTemplateRow();
        applyTemplate(it.cta_params || {}); tipEvent(id, 'used', 'creator');
        return;
      }
      tplActive = 'tpl' + b.getAttribute('data-tpl'); renderTemplateRow();
      applyTemplate(TEMPLATES[Number(b.getAttribute('data-tpl'))]);
    });
    document.querySelectorAll('#view-creator .cr-type .pick[data-type]').forEach(function (p) { p.addEventListener('click', function () { setType(p.getAttribute('data-type')); }); });
    $('sel-now').addEventListener('click', function () { setSchedule('now'); });
    $('sel-later').addEventListener('click', function () { setSchedule('later'); });
    ['campTitle', 'campMsg'].forEach(function (id) { $(id).addEventListener('input', function () { counters(); preview(); }); });
    ['campImg', 'campIcon'].forEach(function (id) { $(id).addEventListener('input', preview); $(id).addEventListener('change', preview); });
    $('scheduleTime').addEventListener('input', updateWhen);
    $('addBtnRow').addEventListener('click', function () { addBtnRow(); });
    $('btnRows').addEventListener('click', function (e) { var x = e.target.closest('[data-remove]'); if (x) removeBtnRow(Number(x.getAttribute('data-remove'))); });
    document.querySelectorAll('[data-emoji-for]').forEach(function (b) { b.addEventListener('click', function (e) { e.stopPropagation(); openEmoji(b, b.getAttribute('data-emoji-for')); }); });
    document.addEventListener('click', function (e) { var pop = document.querySelector('.emoji-pop'); if (pop && !pop.contains(e.target)) pop.remove(); });
    $('discountLink').href = 'https://admin.shopify.com/store/' + encodeURIComponent(window.store.id) + '/discounts';
    $('segGrid').addEventListener('click', function (e) {
      var c = e.target.closest('[data-seg]'); if (!c) return;
      if (c.classList.contains('locked')) { showUpgradeModal('segments'); return; }
      segment = c.getAttribute('data-seg'); renderSegments();
    });
    $('segGrid').addEventListener('keydown', function (e) {
      var c = e.target.closest ? e.target.closest('[data-seg]') : null;
      if (c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); segment = c.getAttribute('data-seg'); renderSegments(); }
    });
    $('btnSend').addEventListener('click', sendCampaign);
    $('testBtn').addEventListener('click', sendTest);
    counters();
  }
  // pendingSegment: audience chosen on the Segments page (or ?segment=) that the
  // creator should preselect the next time it opens.
  var segments = [], segment = 'all', pendingSegment = null;
  loaders.creator = function () {
    if (pendingSegment) { segment = pendingSegment; pendingSegment = null; }
    loadTemplateLibrary();
    loadSegments();
    if (window.RetnerCampaigns) window.RetnerCampaigns.onScheduleMode(scheduleMode);
    updateWhen();
    preview();
  };
  function loadSegments() {
    api('/my-store/segments').then(function (r) {
      if (!r.ok || !r.data.success) { $('segGrid').innerHTML = '<div class="muted">Could not load audiences. Everyone will receive this campaign.</div>'; return; }
      segments = r.data.segments;
      if (!segments.some(function (s) { return s.key === segment; })) segment = 'all';
      renderSegments();
    });
  }
  // Segment key -> [3D icon, tint, card gradient]
  var SEG_LOOK = { all: ['phone', 'tg', 'var(--g-mint)'], active_7d: ['bottle', 'tg', 'var(--g-mint)'], active_30d: ['bottle', 'tg', 'var(--g-mint)'], new_7d: ['phone', 'tm', 'var(--g-mango)'],
    inactive_30d: ['medal', 'tg', 'var(--g-retention)'], cart_30d: ['bag', 'tp', 'var(--g-blush)'], buyers_30d: ['coins', 'tm', 'var(--g-mango)'],
    chrome: ['chart', 'ti'], safari: ['phone', 'ti'], firefox: ['bottle', 'ti'], edge: ['coins', 'ti'] };
  // Short audience names (design labels); the API's full name stays in the tooltip.
  var SEG_SHORT = { all: 'All subscribers', active_7d: 'Active · 7 days', active_30d: 'Active · 30 days', new_7d: 'New this week', inactive_30d: 'Inactive 30+ days', cart_30d: 'Added to cart', buyers_30d: 'Bought recently', chrome: 'Chrome', safari: 'Safari / iPhone', firefox: 'Firefox', edge: 'Edge' };
  function segShort(s) { return SEG_SHORT[s.key] || s.name; }
  function segLook(key) { return SEG_LOOK[key] || ['phone', 'ti', 'var(--g-mint)']; }
  function renderSegments() {
    var locked = segmentsLocked();
    if (locked && segment !== 'all') segment = 'all';
    $('segGrid').innerHTML = segments.map(function (s) {
      var isLocked = locked && s.key !== 'all', look = segLook(s.key);
      return '<div class="seg-card' + (s.key === segment ? ' active' : '') + (s.count ? '' : ' empty') + (isLocked ? ' locked' : '') + '" data-seg="' + esc(s.key) + '" role="radio" aria-checked="' + (s.key === segment) + '" tabindex="0"' + (isLocked ? ' title="Upgrade to target this segment"' : ' title="' + esc(s.desc || '') + '"') + '>' +
        (isLocked ? '<span class="tile sm ti" style="color:var(--ink3)">' + U.i('lock', 16) + '</span>' : U.tile(look[0], look[1], 36, 'sm')) +
        '<span class="t"><b>' + esc(segShort(s)) + '</b><em class="num">' + num(s.count) + '</em></span></div>';
    }).join('') + (locked ? '<div class="seg-lock-note"><span>Targeted audiences are part of Starter and above. Free sends to all subscribers.</span><button class="btn sm ink" type="button" data-unlock-plan>Unlock your plan</button></div>' : '');
    updateReach();
  }
  function updateReach() {
    var s = segments.filter(function (x) { return x.key === segment; })[0];
    $('estReach').textContent = s ? num(s.count) : '…';
    $('segName').textContent = s ? segShort(s) : 'All subscribers';
    if (window.RetnerCampaigns) window.RetnerCampaigns.updateSendLabel(scheduleMode);
  }
  function updateWhen() {
    $('sumWhen').textContent = scheduleMode === 'later' && window.RetnerCampaigns ? window.RetnerCampaigns.describeSchedule('later') : 'Now';
  }
  function preview() { if (window.RetnerPreview) window.RetnerPreview.render(); }
  function counters() {
    var t = $('campTitle').value.length, m = $('campMsg').value.length;
    $('titleCount').textContent = t + ' / 50' + (t > 50 ? ' · may be cut off' : '');
    $('titleCount').classList.toggle('over', t > 50);
    $('msgCount').textContent = m + ' / 120' + (m > 120 ? ' · ' + (m - 120) + ' over' : '');
    $('msgCount').classList.toggle('over', m > 120);
  }
  function setType(type) {
    cType = type === 'flash' ? 'flash' : 'regular';
    document.querySelectorAll('#view-creator .pick[data-type]').forEach(function (p) { p.classList.toggle('active', p.getAttribute('data-type') === cType); });
    $('expiryCard').classList.toggle('hidden', cType !== 'flash');
    if (window.RetnerCampaigns) window.RetnerCampaigns.showError('');
  }
  function setSchedule(mode) {
    scheduleMode = mode;
    $('sel-now').classList.toggle('active', mode === 'now');
    $('sel-later').classList.toggle('active', mode === 'later');
    $('scheduleTimeWrapper').classList.toggle('hidden', mode !== 'later');
    if (window.RetnerCampaigns) { window.RetnerCampaigns.onScheduleMode(mode); window.RetnerCampaigns.updateSendLabel(mode); }
    updateWhen();
  }
  function addBtnRow() {
    if (btnCount >= 2) return toast('Notifications can have at most 2 buttons.');
    btnCount++;
    var n = btnCount;
    var row = document.createElement('div');
    row.className = 'btn-row'; row.setAttribute('data-row', n);
    row.innerHTML = '<input class="input" id="btn' + n + 'Txt" maxlength="24" placeholder="Button text, e.g. Shop now" aria-label="Button ' + n + ' text">' +
      '<input class="input" id="btn' + n + 'Link" placeholder="Link (optional, uses the main link)" aria-label="Button ' + n + ' link">' +
      '<button type="button" class="x" data-remove="' + n + '" aria-label="Remove button">' + U.i('x', 16) + '</button>';
    $('btnRows').appendChild(row);
    $('addBtnRow').classList.toggle('hidden', btnCount >= 2);
    $('btn' + n + 'Txt').focus();
  }
  function removeBtnRow(n) {
    var rows = Array.prototype.slice.call($('btnRows').querySelectorAll('.btn-row'));
    var vals = rows.map(function (r) { return { t: r.querySelector('input').value, l: r.querySelectorAll('input')[1].value, n: Number(r.getAttribute('data-row')) }; }).filter(function (v) { return v.n !== n; });
    $('btnRows').innerHTML = ''; btnCount = 0;
    vals.forEach(function (v) { addBtnRow(); $('btn' + btnCount + 'Txt').value = v.t; $('btn' + btnCount + 'Link').value = v.l; });
    $('addBtnRow').classList.toggle('hidden', btnCount >= 2);
    preview();
  }
  function openEmoji(anchor, targetId) {
    var old = document.querySelector('.emoji-pop'); if (old) old.remove();
    var pop = document.createElement('div');
    pop.className = 'emoji-pop';
    pop.innerHTML = EMOJIS.map(function (e) { return '<button type="button">' + e + '</button>'; }).join('');
    anchor.parentNode.parentNode.appendChild(pop);
    pop.style.right = '0'; pop.style.top = (anchor.offsetTop + anchor.offsetHeight + 30) + 'px';
    pop.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var input = $(targetId), s = input.selectionStart || input.value.length, v = input.value;
      input.value = v.slice(0, s) + b.textContent + v.slice(input.selectionEnd || s);
      input.focus(); input.setSelectionRange(s + b.textContent.length, s + b.textContent.length);
      counters(); preview(); pop.remove();
    });
  }
  function val(id) { var el = $(id); return el ? el.value.trim() : ''; }
  function messageWithCode(msg, code) {
    if (!code) return msg;
    return msg.toLowerCase().indexOf(code.toLowerCase()) !== -1 ? msg : (msg + ' Use code ' + code).trim();
  }
  function validateContent() {
    if (!val('campTitle')) return 'Add a title.';
    if (!val('campMsg')) return 'Add a message.';
    if (!val('campUrl')) return 'Add the link shoppers should open.';
    if (val('btn1Txt') === '' && val('btn1Link')) return 'Button 1 needs a text.';
    if (val('btn2Txt') === '' && val('btn2Link')) return 'Button 2 needs a text.';
    return '';
  }
  function campaignBody() {
    var code = val('campDiscount').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    return {
      title: val('campTitle'), message: messageWithCode(val('campMsg'), code), url: val('campUrl'),
      image: val('campImg'), icon: val('campIcon'), type: cType, schedule: scheduleMode, segment: segment,
      scheduledAt: scheduleMode === 'later' && val('scheduleTime') ? new Date(val('scheduleTime')).toISOString() : null,
      expiryAt: cType === 'flash' && val('expiryTime') ? new Date(val('expiryTime')).toISOString() : null,
      btn1Text: val('btn1Txt'), btn1UrlRaw: val('btn1Link'), btn2Text: val('btn2Txt'), btn2UrlRaw: val('btn2Link'),
    };
  }
  function sendCampaign() {
    var err = validateContent();
    if (err) { toast(err, 'err'); return; }
    if (window.RetnerCampaigns && window.RetnerCampaigns.validateStep3(scheduleMode, cType)) return;
    var reach = $('estReach').textContent;
    var when = scheduleMode === 'later' && window.RetnerCampaigns ? window.RetnerCampaigns.describeSchedule(scheduleMode) : 'now';
    if (reach === '0') { toast('This audience has no subscribers right now. Pick another audience.', 'err'); return; }
    if (!window.confirm((scheduleMode === 'later' ? 'Schedule this campaign for ' + when : 'Send this campaign now') + ' to ' + reach + ' subscribers (' + $('segName').textContent + ')?')) return;
    var btn = $('btnSend'); btn.disabled = true; btn.textContent = scheduleMode === 'later' ? 'Scheduling…' : 'Sending…';
    api('/my-store/broadcast', { method: 'POST', body: campaignBody() }).then(function (r) {
      btn.disabled = false;
      if (window.RetnerCampaigns) window.RetnerCampaigns.updateSendLabel(scheduleMode);
      if (!r.ok || !r.data.success) return toast('Could not ' + (scheduleMode === 'later' ? 'schedule' : 'send') + ': ' + (r.data.error || 'unknown error'), 'err');
      toast(window.RetnerCampaigns ? window.RetnerCampaigns.resultMessage(r.data) : 'Done.', 'ok');
      resetCreator();
      window.allCampaigns = null;
      showView('campaigns');
    });
  }
  function sendTest() {
    var err = validateContent();
    if (err) { toast(err, 'err'); return; }
    if (!window.RetnerAutomations || !window.RetnerAutomations.testSubscription) return toast('Test sending is not available in this browser.', 'err');
    var btn = $('testBtn'); btn.disabled = true;
    window.RetnerAutomations.testSubscription().then(function (sub) {
      return api('/my-store/campaign-test', { method: 'POST', body: Object.assign(campaignBody(), { subscription: sub }) });
    }).then(function (r) {
      btn.disabled = false;
      if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not send the test.', 'err');
      toast('Test sent to this browser. It appears in a moment (check the notification centre if it does not pop up).', 'ok');
    }).catch(function (e) { btn.disabled = false; toast(e.message || 'Could not send the test.', 'err'); });
  }
  function resetCreator() {
    ['campTitle', 'campMsg', 'campUrl', 'campDiscount', 'scheduleTime', 'expiryTime'].forEach(function (id) { $(id).value = ''; });
    ['campImg', 'campIcon'].forEach(function (id) { var el = $(id); el.value = ''; if (el.__rm) el.__rm.setValue(''); });
    $('btnRows').innerHTML = ''; btnCount = 0; $('addBtnRow').classList.remove('hidden');
    segment = 'all'; tplActive = null; renderTemplateRow(); renderSegments();
    setType('regular'); setSchedule('now'); counters(); preview();
  }

  // ------------------------------------------------------------ subscribers
  var subDays = 30, subRows = [], subFilter = 'all', subQuery = '', subPage = 0, SUB_PAGE = 10, subTotal = 0;
  loaders.subscribers = function () { loadSubscribers(); };
  function loadSubscribers() {
    if (!subRows.length) {
      $('subBand').innerHTML = U.bandSkeleton('b-g', 'phone', ['Subscribers', 'Gained · 7 days', 'Active · 7 days', 'Unsubscribed']);
      $('subscribersTableBody').innerHTML = '<tr><td colspan="5">' + U.skelRows(4) + '</td></tr>';
    }
    Promise.all([api('/my-store/subscribers'), api('/my-store/analytics?days=' + subDays + '&tz=' + encodeURIComponent(tz()))]).then(function (rs) {
      var ok = rs[0].ok;
      var d = ok ? rs[0].data : { subscribers: [] };
      var b = d.breakdown || {};
      var a = rs[1].ok && rs[1].data.success ? rs[1].data : null;
      if (!ok) {
        $('subBand').innerHTML = U.band('b-g', 'phone', [['Subscribers', '—', ''], ['Gained · 7 days', '—', ''], ['Active · 7 days', '—', ''], ['Unsubscribed', '—', '']]);
      } else {
        var ch = b.gain_prev_7d ? Math.round(((b.gain_7d - b.gain_prev_7d) / b.gain_prev_7d) * 100) : null;
        $('subBand').innerHTML = U.band('b-g', 'phone', [
          ['Subscribers', num(b.active !== undefined ? b.active : d.total), b.all_time ? num(b.all_time) + ' all time' : ''],
          ['Gained · 7 days', '+' + num(b.gain_7d), ch === null ? 'none the week before' : '<span class="' + (ch >= 0 ? 'pos' : 'neg') + '">' + (ch > 0 ? '+' : ch < 0 ? '−' : '') + Math.abs(ch) + '%</span> vs previous week'],
          ['Active · 7 days', num(b.active_7d), 'visited with notifications on'],
          ['Unsubscribed', num(b.expired), 'all time'],
        ]);
      }
      var total = Math.max(1, Number(b.active) || Number(d.total) || 1);
      var br = [['Chrome', b.chrome], ['Safari / iPhone', b.apple], ['Firefox', b.firefox], ['Edge', b.edge], ['Other', b.other]];
      $('byBrowser').innerHTML = ok ? br.map(function (x) {
        var n = Number(x[1]) || 0;
        return U.row({ title: x[0], end: '<div class="bar2"><i style="width:' + Math.max((n / total) * 100, n ? 2 : 0).toFixed(1) + '%"></i></div><span class="serif num" style="font-size:18px;min-width:52px;text-align:right">' + num(n) + '</span>' });
      }).join('') : U.empty('', 'Could not load', 'Refresh to try again.');
      subRows = d.subscribers || []; subTotal = Number(d.total) || subRows.length;
      renderSubTable();
      $('subRangeText').textContent = 'All-time sign-ups · last ' + subDays + ' days' + (a ? ' · +' + num(a.totals.subscribers.value) + ' new' : '');
      if (a) {
        $('subChart').innerHTML = U.area(allTimeSeries(a), { h: 220, fillOp: 0.22, title: 'All-time sign-ups over the last ' + subDays + ' days' });
        $('subAxis').innerHTML = U.axis(a.series.map(function (r) { return U.dayLabel(r.day); }));
      } else { $('subChart').innerHTML = '<div class="bars-empty">Growth could not be loaded.</div>'; $('subAxis').innerHTML = ''; }
    });
  }
  function renderSubTable() {
    var rows = subRows.filter(function (s) {
      var exp = s.status === 'expired';
      if (subFilter === 'active' && exp) return false;
      if (subFilter === 'expired' && !exp) return false;
      return !subQuery || String(s.id).indexOf(subQuery.replace(/^#/, '')) !== -1;
    });
    var pages = Math.max(1, Math.ceil(rows.length / SUB_PAGE));
    if (subPage >= pages) subPage = pages - 1;
    var slice = rows.slice(subPage * SUB_PAGE, (subPage + 1) * SUB_PAGE);
    $('subscribersTableBody').innerHTML = slice.length ? slice.map(function (s) {
      var exp = s.status === 'expired';
      return '<tr><td><div class="tt">' + U.tile('phone', exp ? 'ti' : 'tg', 36, 'sm') + '<b>Subscriber #' + esc(s.id) + '</b></div></td>' +
        '<td class="hm muted">' + esc(dayMonth(s.createdAt)) + '</td><td class="hm muted">' + esc(s.browser || '—') + '</td>' +
        '<td class="muted r-m">' + esc(ago(s.lastSeen)) + '</td>' +
        '<td class="full">' + (exp ? U.chip('Unsubscribed', 'sm') : U.chip('Active', 'cv sm')) + '</td></tr>';
    }).join('') : '<tr><td colspan="5">' + (subRows.length ? U.empty('', 'No subscribers match', 'Try another filter or ID.') : U.empty('phone', 'No subscribers yet', 'They appear here as soon as shoppers allow notifications on your store.', '<button class="btn k sm" data-view="popups">Set up your popup</button>')) + '</td></tr>';
    var scope = subTotal > subRows.length ? ' · showing the latest ' + num(subRows.length) + ' of ' + num(subTotal) : '';
    $('subListNote').textContent = rows.length ? (subPage * SUB_PAGE + 1) + '–' + (subPage * SUB_PAGE + slice.length) + ' of ' + num(rows.length) + scope : '';
    $('subPrev').disabled = subPage === 0; $('subNext').disabled = subPage >= pages - 1;
  }
  $('subRange').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    subDays = Number(b.getAttribute('data-days'));
    $('subRange').querySelectorAll('button').forEach(function (x) { x.classList.toggle('active', x === b); });
    loadSubscribers();
  });
  $('subFilter').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    subFilter = b.getAttribute('data-f'); subPage = 0;
    $('subFilter').querySelectorAll('button').forEach(function (x) { x.classList.toggle('active', x === b); });
    renderSubTable();
  });
  $('subSearch').addEventListener('input', function () { subQuery = $('subSearch').value.trim(); subPage = 0; renderSubTable(); });
  $('subPrev').addEventListener('click', function () { subPage = Math.max(0, subPage - 1); renderSubTable(); });
  $('subNext').addEventListener('click', function () { subPage++; renderSubTable(); });

  // ------------------------------------------------------------ segments page
  var BROWSER_SEGS = { chrome: 1, safari: 1, firefox: 1, edge: 1 };
  var BROWSER_NOTE = { chrome: 'Android and desktop', safari: 'Apple devices', firefox: 'Desktop and Android', edge: 'Windows' };
  var segCache = null;
  loaders.segments = function () { loadSegmentsPage(); };
  function loadSegmentsPage() {
    if (!segCache) {
      $('segBehaviour').innerHTML = [1, 2, 3, 4].map(function () { return '<div class="segc skel-b"></div>'; }).join('');
      $('segBrowser').innerHTML = U.skelRows(3);
    }
    api('/my-store/segments').then(function (r) {
      if (!r.ok || !r.data.success) {
        $('segBehaviour').innerHTML = '<div class="card" style="grid-column:1/-1">' + U.empty('', 'Could not load segments', 'Refresh to try again.') + '</div>'; $('segBrowser').innerHTML = '';
        return;
      }
      var list = r.data.segments || [];
      segCache = list;
      var by = {}; list.forEach(function (s) { by[s.key] = s; });
      var total = by.all ? Number(by.all.count) || 0 : 0;
      $('segUpdated').textContent = 'Visits, carts and orders · updated ' + new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
      function card(s) {
        var n = Number(s.count) || 0, pct = total ? Math.round((n / total) * 100) : 0, look = segLook(s.key);
        return '<div class="segc' + (n ? '' : ' empty') + '" style="background:' + (look[2] || 'var(--g-mint)') + '"><span class="o">' + U.img(look[0], 70) + '</span>' +
          '<b>' + esc(segShort(s)) + '</b><small>' + esc(s.desc || '') + '</small>' +
          '<div class="n num">' + num(n) + '<span>' + pct + '% of all</span></div>' +
          '<div class="ft"><div class="bar2"><i style="width:' + Math.max(Math.min(100, pct), n ? 2 : 0) + '%"></i></div><button class="btn sm w" style="margin-left:auto" data-send-seg="' + esc(s.key) + '"' + (n ? '' : ' disabled title="No subscribers in this segment yet"') + '>' + U.i('send', 13) + 'Send</button></div></div>';
      }
      function browserRow(s) {
        var n = Number(s.count) || 0, look = segLook(s.key);
        return U.row({ tile: U.tile(look[0], 'ti', 42), title: esc(segShort(s)), meta: esc(BROWSER_NOTE[s.key] || s.desc || ''),
          end: '<div class="bar2"><i style="width:' + Math.max(total ? (n / total) * 100 : 0, n ? 2 : 0).toFixed(1) + '%"></i></div><span class="serif num" style="font-size:20px;min-width:60px;text-align:right">' + num(n) + '</span>' +
            '<button class="btn sm o" data-send-seg="' + esc(s.key) + '"' + (n ? '' : ' disabled') + '>' + U.i('send', 13) + 'Send</button>' });
      }
      var behaviour = list.filter(function (s) { return !BROWSER_SEGS[s.key]; });
      var browser = list.filter(function (s) { return BROWSER_SEGS[s.key]; });
      $('segBehaviour').innerHTML = behaviour.length ? behaviour.map(card).join('') : '<div class="muted">No segments yet.</div>';
      $('segBrowser').innerHTML = browser.length ? browser.map(browserRow).join('') : U.empty('', 'No browser segments yet', '');
      applySegmentLock();
    });
  }
  // Free plan: counts stay visible, the segment cards are blurred behind an
  // "Unlock your plan" card. Starter, Growth and the trial unlock them.
  function applySegmentLock() {
    var locked = segmentsLocked();
    [['segLockA', true], ['segLockB', false]].forEach(function (pair) {
      var wrap = $(pair[0]); if (!wrap) return;
      wrap.classList.toggle('locked', locked);
      var old = wrap.querySelector('.lock-overlay'); if (old) old.remove();
      if (locked && pair[1]) {
        var o = document.createElement('div'); o.className = 'lock-overlay';
        o.innerHTML = '<div class="lock-card"><span class="ic">' + U.i('lock', 18) + '</span><b>Unlock your plan to use segments</b><p>Segments are included in Growth ($29/month) and every plan above it. Your counts keep updating meanwhile.</p><button class="btn k" type="button" data-unlock-plan>Unlock your plan</button></div>';
        wrap.appendChild(o);
      }
    });
  }
  $('segRefresh').addEventListener('click', function () { loadSegmentsPage(); toast('Segment counts refreshed.'); });
  document.addEventListener('click', function (e) {
    var u = e.target && e.target.closest ? e.target.closest('[data-unlock-plan]') : null;
    if (u) { e.preventDefault(); closeModal(); showView('plan'); }
  });
  $('view-segments').addEventListener('click', function (e) {
    var b = e.target.closest('[data-send-seg]'); if (!b || b.disabled) return;
    if (segmentsLocked()) { showUpgradeModal('segments'); return; }
    pendingSegment = b.getAttribute('data-send-seg');
    showView('creator');
  });

  // ------------------------------------------------------------ plan & usage
  var planData = null;
  loaders.plan = function () { loadPlan(); };
  function loadPlan() {
    if (!$('planHeroObj').innerHTML) $('planHeroObj').innerHTML = U.img('medal', 150);
    if (!planData) $('planUsage').innerHTML = U.skelRows(4);
    loadSumo();
    api('/my-store/plan').then(function (r) {
      if (!r.ok || !r.data.success) {
        $('planHeroName').textContent = 'Could not load your plan'; $('planHeroText').textContent = r.data.error || 'Refresh to try again.';
        $('tiers').innerHTML = '<div class="muted">Plans could not be loaded.</div>';
        $('planUsage').innerHTML = U.empty('', 'Usage could not be loaded', '');
        return;
      }
      planData = r.data;
      if (r.data.trial) ent = Object.assign({}, ent || {}, { plan: r.data.plan, trial: r.data.trial, usage: r.data.usage, segments_unlocked: r.data.segments_unlocked, prompts: r.data.prompts || (ent && ent.prompts) || {}, review_url: r.data.review_url });
      renderTrialCard();
      var u = r.data.usage, p = r.data.plan, tr = r.data.trial || {};
      var onTrial = !!tr.active;
      var pct = Math.min(100, Number(u.percent) || 0);
      $('planHeroChip').textContent = onTrial ? 'Current plan · Free trial' : 'Current plan' + (p.price === null ? ' · Custom pricing' : p.price === 0 ? ' · Free' : ' · ' + usd(p.price) + ' / month');
      if (onTrial) {
        var total = Number(tr.trial_days) || Math.max(1, Math.round((new Date(tr.ends_at) - new Date(tr.started_at)) / 864e5)) || 7;
        var used = Math.max(0, total - tr.days_left);
        $('planHeroName').innerHTML = 'Unlimited,<br><em>until ' + esc(dayMonth(tr.ends_at)) + '.</em>';
        $('planHeroText').textContent = 'Everything is unlocked. After the trial your store moves to the ' + p.name + ' plan unless you choose another plan. Billing runs through Shopify.';
        $('planHeroBar').firstElementChild.style.width = Math.min(100, Math.round((used / total) * 100)) + '%';
        $('planHeroFoot').textContent = used + ' of ' + total + ' days used';
      } else {
        $('planHeroName').innerHTML = esc(p.name) + ' <em>plan.</em>';
        $('planHeroText').textContent = u.limit === null ? num(u.used) + ' impressions this month. No monthly cap on this plan.' : num(u.used) + ' of ' + num(u.limit) + ' impressions used this month' + (p.custom_limit ? ' (custom allowance)' : '') + '.';
        $('planHeroBar').firstElementChild.style.width = (u.limit === null ? 0 : pct) + '%';
        $('planHeroFoot').textContent = u.limit === null ? 'Unlimited impressions' : pct + '% used' + (u.resets_on ? ' · resets ' + dayMonth(u.resets_on) : '');
      }
      $('pu-reset').textContent = u.resets_on ? 'Resets ' + dayMonth(u.resets_on) : '';
      $('planUsage').innerHTML = [['megaphone', 'tm', 'Campaign impressions', num(u.campaigns)], ['alarm', 'tg', 'Automation impressions', num(u.automations)], ['plane', 'tp', 'Total used', num(u.used)],
        ['coins', 'tg', 'Remaining', u.limit === null || onTrial ? 'Unlimited' : num(u.remaining)]].map(function (x) {
        return U.row({ tile: U.tile(x[0], x[1], 36, 'sm'), title: x[2], end: '<span class="serif num" style="font-size:20px">' + x[3] + '</span>' });
      }).join('');
      renderTrialBox(tr, p);
      renderPending();
      renderTiers();
    });
  }
  function renderTrialBox(tr, p) {
    var box = $('planTrial');
    // Only while the trial runs, or after it ended with no plan picked yet.
    var billed = planData && planData.billing && planData.billing.subscription_id;
    if (!tr || !tr.ends_at || (!tr.active && ((p && p.selected) || billed))) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    box.className = 'note mt' + (tr.active ? '' : ' warn');
    var review = (ent && ent.review_url) || (planData && planData.review_url) || 'https://apps.shopify.com/retner-smartpush-live/reviews';
    var text = tr.active
      ? '<b>Free trial:</b> ' + tr.days_left + ' ' + plural(tr.days_left, 'day') + ' left, ends ' + esc(dateShort(tr.ends_at)) + '. Unlimited impressions and segments until then; pick the plan you want afterwards below.'
      : '<b>Your free trial ended</b> on ' + esc(dateShort(tr.ends_at)) + '. ' + (p && p.selected ? 'You are on the ' + esc(p.name) + ' plan.' : 'Choose a plan below to keep going.');
    box.innerHTML = U.i('star', 16) + '<span style="flex:1">' + text + '</span><a class="btn sm o" href="' + esc(review) + '" target="_blank" rel="noopener">Leave a review</a>';
  }
  // Shopify Billing status (paid plans are approved and charged through Shopify).
  function renderPending() {
    var box = $('planPending'), b = planData.billing;
    if (!b || !b.subscription_id) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    // A quiet line, not a banner: the plan card above already shows the plan.
    box.innerHTML = 'Billed through Shopify · ' + (b.interval === 'yearly' ? 'yearly' : 'monthly') + (b.test ? ' (test)' : '') +
      (b.period_end ? ' · next charge ' + esc(dateShort(b.period_end)) : '') + ' · <a href="' + esc(planData.billing_url) + '" target="_blank" rel="noopener" style="text-decoration:underline">manage in the Shopify app</a>';
  }
  // AppSumo: licenses already on this store, and the box to enter a license key.
  function loadSumo() {
    api('/my-store/appsumo').then(function (r) {
      var list = (r.ok && r.data.success && r.data.licenses) || [];
      $('sumoList').innerHTML = list.map(function (l) {
        var tone = l.status === 'active' ? 'ok sm' : l.status === 'deactivated' ? 'bad sm' : 'warn sm';
        var text = l.status === 'active' ? 'Active' : l.status === 'deactivated' ? 'No longer active' : 'Not activated yet';
        return '<div class="sumo-row"><code>' + esc(l.license) + '</code>' + U.chip(text, tone) + '<span class="g">' + (l.status === 'active' ? esc(l.plan_name) + ' plan' + (l.deal_plan ? ' · ' + esc(l.deal_plan) : '') : 'This license gives no plan now.') + '</span></div>';
      }).join('');
    });
  }
  $('sumoForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var key = $('sumoKey').value.trim(), b = $('sumoBtn');
    if (!key) { $('sumoKey').focus(); return toast('Enter your AppSumo license key first.', 'err'); }
    b.disabled = true; b.textContent = 'Applying…';
    api('/my-store/appsumo/redeem', { method: 'POST', body: { license_key: key } }).then(function (r) {
      b.disabled = false; b.textContent = 'Apply license';
      if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not apply the license.', 'err');
      $('sumoKey').value = '';
      toast('License applied. Your store is on the ' + (r.data.plan_name || 'new') + ' plan.', 'ok');
      loadPlan();
    });
  });
  var planYearly = false, planAwaitingBilling = false;
  // Back from the Shopify approval tab: refresh the plan page.
  window.addEventListener('focus', function () { if (planAwaitingBilling && current === 'plan') { planAwaitingBilling = false; loadPlan(); } });
  function renderTiers() {
    var cur = planData.plan;
    var curIdx = planData.plans.findIndex(function (p) { return p.key === cur.key; });
    if (planData.billing && planData.billing.interval === 'yearly' && !planData._intervalSet) { planYearly = true; planData._intervalSet = true; }
    var sw = $('planInterval'); if (sw) sw.querySelectorAll('button').forEach(function (x) { x.classList.toggle('active', (x.getAttribute('data-interval') === 'yearly') === planYearly); });
    var onTrial = !!(planData.trial && planData.trial.active);
    $('tiers').innerHTML = planData.plans.map(function (p, i) {
      var isCur = p.key === cur.key && !cur.custom_limit;
      var tag = isCur ? (cur.selected ? 'Your plan' : (onTrial ? 'After trial' : 'Current plan')) : (p.key === 'growth' && curIdx < 2 ? 'Most popular' : '');
      var highlight = tag === 'After trial' || tag === 'Most popular';
      var btn;
      var sameInterval = !p.price || !planData.billing || !planData.billing.interval || planData.billing.interval === (planYearly ? 'yearly' : 'monthly');
      if (isCur && cur.selected && sameInterval) btn = '<button class="btn block o" disabled>' + U.i('check', 15) + (p.price ? 'Current plan' : 'Selected') + '</button>';
      else if (p.price === null) btn = '<a class="btn block o" href="mailto:' + esc(planData.contact_email) + '?subject=' + encodeURIComponent('SmartPush custom plan for ' + window.store.id) + '">Contact us</a>';
      else btn = '<button class="btn block ' + (highlight || (i > curIdx && !cur.selected && p.key === 'growth') ? 'k' : 'o') + '" data-req-plan="' + esc(p.key) + '">' + (p.price ? (isCur && cur.selected ? 'Switch to ' + (planYearly ? 'yearly' : 'monthly') : 'Choose ' + esc(p.name)) : 'Move to Free') + '</button>';
      var price = p.price === null ? (p.from ? 'From ' + usd(p.from) + '<span> / month</span>' : 'Custom') : p.price ? (planYearly ? usd(p.price * (planData.annual_months || 10)) + '<span> / year</span>' : usd(p.price) + '<span> / month</span>') : '$0';
      return '<div class="plan' + (highlight ? ' rec' : '') + (isCur && cur.selected ? ' cur' : '') + '"><h4>' + esc(p.name) + (tag ? U.chip(tag, highlight ? 'ok sm' : 'out sm') : '') + '</h4>' +
        '<div class="pr">' + price + '</div>' + (p.from ? '<div class="alt">Priced for your volume · invoice billing</div>' : '') +
        (p.blurb ? '<p class="blurb">' + esc(p.blurb) + '</p>' : '') +
        '<ul>' + (p.features.some(function (f) { return /impression/i.test(f); }) ? '' : '<li>' + U.i('check') + (p.limit === null ? 'Unlimited impressions' : num(p.limit) + ' impressions / month') + '</li>') + p.features.map(function (f) { return '<li>' + U.i('check') + esc(f) + '</li>'; }).join('') + '</ul>' + btn + '</div>';
    }).join('');
  }
  var pi = $('planInterval'); if (pi) pi.addEventListener('click', function (e) { var b = e.target.closest('[data-interval]'); if (!b || !planData) return; planYearly = b.getAttribute('data-interval') === 'yearly'; renderTiers(); });
  $('tiers').addEventListener('click', function (e) {
    var b = e.target.closest('[data-req-plan]'); if (!b || !planData) return;
    var key = b.getAttribute('data-req-plan');
    var p = planData.plans.filter(function (x) { return x.key === key; })[0]; if (!p) return;
    if (!p.price && !window.confirm(planData.billing && planData.billing.subscription_id ? 'Move to Free? Your Shopify subscription is cancelled and the unused part is credited. Everything you built is kept.' : 'Select the Free plan?')) return;
    b.disabled = true; b.textContent = p.price ? 'Opening Shopify…' : 'Saving…';
    api('/my-store/select-plan', { method: 'POST', body: { plan: key, interval: planYearly ? 'yearly' : 'monthly' } }).then(function (r) {
      if (r.data && r.data.needs_billing && r.data.billing_url) { toast('Approve the plan in Shopify; this page updates when you come back.', 'ok'); window.open(r.data.billing_url, '_blank', 'noopener'); planAwaitingBilling = true; setTimeout(function () { renderTiers(); }, 1500); return; }
      if (!r.ok || !r.data.success) { b.disabled = false; renderTiers(); return toast(r.data.error || 'Could not change the plan.', 'err'); }
      toast(p.name + ' plan selected.', 'ok');
      ent = r.data.entitlements || ent;
      loadPlan();
    });
  });

  // ------------------------------------------------------------ analytics / automations
  loaders.analytics = function () {
    var tab = window.__analyticsTab; window.__analyticsTab = null;
    var cf = window.__cartFilter; window.__cartFilter = null;
    if (window.RetnerAnalytics) window.RetnerAnalytics.mount($('analytics-root'), { api: api, store: window.store, tab: tab || undefined, cartFilter: cf || undefined });
  };
  Object.keys(VISITOR_TAB).forEach(function (view) {
    loaders[view] = function () {
      if (window.RetnerVisitors) window.RetnerVisitors.mount($(view + '-root'), { api: api, tab: VISITOR_TAB[view], toast: toast, onLocked: function () { showUpgradeModal('contacts'); } });
    };
  });
  loaders.pass = function () { if (window.RetnerLogin) window.RetnerLogin.mount($('pass-root'), { api: api, toast: toast, page: 'login' }); };
  loaders.smartpopups = function () { if (window.RetnerSmartPopups) window.RetnerSmartPopups.mount($('smartpopups-root'), { api: api, toast: toast }); };
  loaders.passpopup = function () { if (window.RetnerLogin) window.RetnerLogin.mount($('passpopup-root'), { api: api, toast: toast, page: 'popup' }); };
  loaders.automations = function () { if (window.RetnerAutomations) window.RetnerAutomations.mount($('automations-root'), { store: window.store, api: api }); };

  // ------------------------------------------------------------ settings
  loaders.settings = function () {
    api('/my-store/details').then(function (r) {
      if (!r.ok || !r.data.success) return;
      var s = r.data.store;
      $('setStoreName').value = s.store_name || '';
      $('setLogoUrl').value = s.logo_url || '';
      if ($('setLogoUrl').__rm) $('setLogoUrl').__rm.setValue(s.logo_url || '');
      $('setStoreEmail').value = s.store_email || '';
      $('setDirectPrompt').checked = !!s.direct_prompt_enabled;
    });
  };
  $('discardSettingsBtn').addEventListener('click', function () { loaders.settings(); toast('Changes discarded.'); });
  $('setNav').addEventListener('click', function (e) {
    var b = e.target.closest('[data-to]'); if (!b) return;
    $('setNav').querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
    var t = $(b.getAttribute('data-to')); if (t) window.scrollTo({ top: t.getBoundingClientRect().top + window.scrollY - 90, behavior: 'smooth' });
  });
  $('saveSettingsBtn').addEventListener('click', function () {
    var b = $('saveSettingsBtn'); b.disabled = true;
    api('/my-store/update-settings', { method: 'POST', body: { storeName: val('setStoreName'), logoUrl: val('setLogoUrl'), storeEmail: val('setStoreEmail'), directPromptEnabled: $('setDirectPrompt').checked } }).then(function (r) {
      b.disabled = false;
      if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not save.', 'err');
      window.store.name = val('setStoreName') || window.store.name;
      try { localStorage.setItem('store', JSON.stringify(window.store)); } catch (e) { /* ignore */ }
      var logo = val('setLogoUrl');
      if (logo && /^https:\/\//.test(logo)) $('storeAv').innerHTML = '<img src="' + esc(logo) + '" alt="">'; else $('storeAv').innerHTML = '';
      paintIdentity();
      $('saveMsg').classList.remove('hidden'); setTimeout(function () { $('saveMsg').classList.add('hidden'); }, 3000);
    });
  });
  $('savePasswordBtn').addEventListener('click', function () {
    api('/my-store/set-password', { method: 'POST', body: { password: $('setNewPassword').value } }).then(function (r) {
      $('pwMsg').style.color = r.data.success ? 'var(--kd)' : 'var(--pd)';
      $('pwMsg').textContent = r.data.success ? 'Password saved. You can now sign in with your store ID and this password.' : (r.data.error || 'Could not save the password.');
      if (r.data.success) $('setNewPassword').value = '';
    });
  });

  // ------------------------------------------------------------ contacts
  var cState = { q: '', filter: 'all', offset: 0, limit: 50, rows: [] };
  loaders.contacts = function () { loadContacts(); };
  function consentBadges(c) {
    return '<span class="consent">' + [['Push', c.push_consent || c.devices > 0], ['WhatsApp', c.whatsapp_consent], ['SMS', c.sms_consent], ['Email', c.email_consent]].map(function (x) {
      return U.chip(x[0], x[1] ? 'cv sm' : 'mute sm');
    }).join('') + '</span>';
  }
  // How shoppers got identified: popup, checkout, login, order.
  var METHOD_NAME = { popup_lead: 'Lead popup', whatsapp_optin: 'WhatsApp opt-in', checkout_contact: 'Checkout', customer_login: 'Login', otp_login: 'OTP login', order: 'Order', push_link: 'Push link', returning_browser: 'Same browser came back' };
  // Provider and source ids shown to merchants as names.
  var PROVIDER_NAME = { gokwik: 'GoKwik', shopflo: 'Shopflo', flexype: 'FlexyPe', fastrr: 'Shiprocket', breeze: 'Breeze', shopify: 'Shopify', custom: 'Custom checkout',
    popup: 'Popup', popup_lead: 'Lead popup', order: 'Order', push: 'Push', checkout: 'Checkout', import: 'Import', customer_login: 'Login', otp_login: 'OTP login', pass: 'OTP login', whatsapp_optin: 'WhatsApp opt-in' };
  function srcName(s) { return s ? (PROVIDER_NAME[s] || METHOD_NAME[s] || String(s).replace(/_/g, ' ')) : ''; }
  function minutesText(m) { return m == null ? '—' : m < 1 ? 'under 1 min' : m < 60 ? Math.round(m) + ' min' : Math.round(m / 60) + ' h'; }
  function loadIdentCard() {
    var el = $('identCard'); if (!el) return;
    api('/my-store/identification?days=30').then(function (r) {
      if (!r.ok || !r.data.success) { el.classList.add('hidden'); return; }
      var d = r.data; el.classList.remove('hidden');
      setTabCount('anonymous', d.anonymous);
      var methods = Object.keys(d.by_method || {}).sort(function (a, b) { return d.by_method[b] - d.by_method[a]; });
      el.innerHTML = '<div class="hd"><div><h3>Identified visitors · last 30 days</h3><p>Shoppers we could name out of everyone who visited. Their browsing before that moment is kept on their contact.</p></div></div>' +
        '<ul class="cd-list" style="padding:0 24px 18px">' +
        '<li><span>Visitors</span><b>' + num(d.visitors) + (d.capped ? '+' : '') + '</b></li>' +
        '<li><span>Identified</span><b>' + num(d.identified) + ' <span class="muted" style="font-weight:400">(' + num(d.identified_pct) + '% of visitors)</span></b></li>' +
        '<li><span>Still anonymous</span><b>' + num(d.anonymous) + '</b></li>' +
        '<li><span>Typical time to identify</span><b>' + minutesText(d.median_minutes_to_identify) + '</b></li>' +
        (methods.length ? '<li><span>How</span><b>' + methods.map(function (m) { return esc(METHOD_NAME[m] || m) + ' ' + num(d.by_method[m]); }).join(' · ') + '</b></li>' : '') +
        '</ul>';
    });
  }
  function sourceLine(src) {
    src = src || {};
    return src.utm_source ? esc(src.utm_source) + (src.utm_campaign ? ' · ' + esc(src.utm_campaign) : '') : src.referrer ? esc(String(src.referrer).replace(/^https?:\/\//, '').split('/')[0]) : 'Direct';
  }
  function loadAnonymous() {
    $('contactsBody').innerHTML = '<tr><td colspan="3">' + U.skelRows(4) + '</td></tr>';
    api('/my-store/visitors?limit=' + cState.limit + '&offset=' + cState.offset).then(function (r) {
      if (!r.ok || !r.data.success) { $('contactsBody').innerHTML = '<tr><td colspan="3">' + U.empty('', 'Could not load visitors', 'Refresh to try again.') + '</td></tr>'; return; }
      var rows = r.data.visitors || [];
      $('contactsBody').innerHTML = rows.length ? rows.map(function (v) {
        var label = 'Visitor ' + String(v.vid).slice(0, 8);
        return '<tr class="click" tabindex="0" role="button" aria-label="Open ' + esc(label) + '" data-visitor="' + esc(v.vid) + '"><td><b>' + esc(label) + '</b><br><small class="muted">' + esc(v.device || 'unknown device') + ' · ' + num(v.sessions) + ' visit' + (Number(v.sessions) === 1 ? '' : 's') + '</small></td>' +
          '<td class="full"><small class="muted">Came from </small>' + sourceLine(v.first_source) + '</td><td class="muted">' + esc(ago(v.last_seen_at)) + '</td></tr>';
      }).join('') : '<tr><td colspan="3">' + U.empty('phone', 'No anonymous visitors yet', 'Visitors appear here as soon as the storefront script sends their first page view.') + '</td></tr>';
      $('contactsNote').textContent = rows.length ? (cState.offset + 1) + '–' + (cState.offset + rows.length) + ' anonymous visitors' : '';
      $('contactsPrev').disabled = cState.offset === 0; $('contactsNext').disabled = rows.length < cState.limit;
    });
  }
  var HEAD_CONTACTS = '<tr><th>Contact</th><th>Phone</th><th>Email</th><th>Consent</th><th class="r">Orders</th><th>Last seen</th></tr>';
  var HEAD_VISITORS = '<tr><th>Visitor</th><th>Came from</th><th>Last seen</th></tr>';
  // Search and CSV export only cover known contacts: hide them on the Anonymous tab.
  function syncContactTools() {
    var anon = cState.filter === 'anonymous';
    var s = $('contactSearch').closest('label'); if (s) s.classList.toggle('hidden', anon);
    $('contactsCsv').classList.toggle('hidden', anon);
    var h = $('contactsAnonHint'); if (h) h.classList.toggle('hidden', !anon);
  }
  function setTabCount(f, n) {
    var b = document.querySelector('#contactTabs [data-f="' + f + '"]'); if (!b || n == null) return;
    var sp = b.querySelector('.n'); if (!sp) { sp = document.createElement('span'); sp.className = 'n'; b.appendChild(sp); }
    sp.textContent = num(n);
  }
  function loadContacts() {
    loadIdentCard();
    loadPrivacyRequests();
    syncContactTools();
    $('contactsHead').innerHTML = cState.filter === 'anonymous' ? HEAD_VISITORS : HEAD_CONTACTS;
    if (cState.filter === 'anonymous') return loadAnonymous();
    if (!cState.rows.length) {
      $('contactBand').innerHTML = U.bandSkeleton('b-p', 'bag', ['Contacts', 'With phone', 'With email', 'Buyers']);
      $('contactsBody').innerHTML = '<tr><td colspan="6">' + U.skelRows(4) + '</td></tr>';
    }
    var qs = '?limit=' + cState.limit + '&offset=' + cState.offset + '&filter=' + encodeURIComponent(cState.filter) + (cState.q ? '&q=' + encodeURIComponent(cState.q) : '');
    api('/my-store/contacts' + qs).then(function (r) {
      if (!r.ok || !r.data.success) { $('contactsBody').innerHTML = '<tr><td colspan="6">' + U.empty('', 'Could not load contacts', 'Refresh to try again.') + '</td></tr>'; return; }
      var k = r.data.counts || {};
      if (!cState.q && cState.filter === 'all') setTabCount('all', k.total);
      cState.unlocked = r.data.contacts_unlocked !== false;
      var lockEl = $('contactsLock'); if (lockEl) lockEl.classList.toggle('hidden', cState.unlocked);
      $('contactBand').innerHTML = U.band('b-p', 'bag', [
        ['Contacts', num(k.total), 'people across all devices'],
        ['With phone', num(k.with_phone), num(k.whatsapp) + ' WhatsApp opt-ins'],
        ['With email', num(k.with_email), k.with_email ? 'can be reached by email' : '—'],
        ['Buyers', num(k.buyers), 'placed at least one order'],
      ]);
      var noLeads = !Number(k.with_phone) && !Number(k.with_email);
      var notice = $('contactNotice');
      notice.classList.toggle('hidden', !noLeads);
      if (noLeads) notice.innerHTML = '<span class="tile" style="background:#fff">' + U.img('ticket', 30) + '</span><div class="t"><b>No phone numbers or emails yet</b><small>The Lead popup asks for a number in exchange for a reward code, so you can reach shoppers on WhatsApp and SMS too.</small></div><button class="btn ink" type="button" id="leadPopupBtn">Turn on Lead popup</button>';
      cState.rows = r.data.contacts || [];
      $('contactsBody').innerHTML = cState.rows.length ? cState.rows.map(function (c) {
        var name = [c.first_name, c.last_name].filter(Boolean).join(' ') || (c.customer_id ? 'Customer ' + c.customer_id : 'Anonymous subscriber');
        return '<tr class="click" tabindex="0" role="button" aria-label="Open ' + esc(name) + '" data-contact="' + c.id + '">' +
          '<td><div class="tt">' + U.tile('phone', 'tg', 36, 'sm') + '<div><b>' + esc(name) + '</b><small>#' + c.id + (c.subscriber_id ? ' · S-' + c.subscriber_id : '') + (c.source ? ' · ' + esc(srcName(c.source)) : '') + '</small></div></div></td>' +
          '<td class="hm">' + (c.phone ? esc(c.phone) : '<span class="muted">—</span>') + '</td><td class="hm">' + (c.email ? esc(c.email) : '<span class="muted">—</span>') + '</td>' +
          '<td class="full">' + consentBadges(c) + '</td>' +
          '<td class="r hm num">' + (c.orders_count ? num(c.orders_count) + ' <span class="muted">(' + money(c.total_spent, c.currency || 'INR') + ')</span>' : '0') + '</td>' +
          '<td class="muted">' + esc(ago(c.last_seen_at)) + '</td></tr>';
      }).join('') : '<tr><td colspan="6">' + U.empty('phone', 'No contacts match', 'Turn on the Lead popup in Popups to start capturing phone numbers and emails.') + '</td></tr>';
      $('contactsNote').textContent = (cState.rows.length ? cState.offset + 1 : 0) + '–' + (cState.offset + cState.rows.length) + ' of ' + num(k.total) + (r.data.backfill && r.data.backfill.remaining ? ' · linking older subscribers, refresh for more' : '');
      $('contactsPrev').disabled = cState.offset === 0; $('contactsNext').disabled = cState.rows.length < cState.limit;
    });
  }
  $('view-contacts').addEventListener('click', function (e) { if (e.target.closest('#leadPopupBtn')) { ppKind = 'lead'; showView('popups'); } });
  $('contactTabs').addEventListener('click', function (e) { var b = e.target.closest('[data-f]'); if (!b) return; document.querySelectorAll('#contactTabs button').forEach(function (x) { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); }); try { b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (err) { /* old browsers */ } cState.filter = b.getAttribute('data-f'); cState.offset = 0; $('contactDetail').classList.add('hidden'); stopActivity(); loadContacts(); });
  var cSearchTimer; $('contactSearch').addEventListener('input', function () { clearTimeout(cSearchTimer); cSearchTimer = setTimeout(function () { cState.q = $('contactSearch').value.trim(); cState.offset = 0; loadContacts(); }, 300); });
  // Shopper data requests (Shopify customers/data_request): the merchant downloads and sends the data.
  function maskEmail(e) { e = String(e || ''); var at = e.indexOf('@'); return at > 0 ? e.slice(0, Math.min(2, at)) + '•••' + e.slice(at) : ''; }
  function maskPhone(p) { p = String(p || '').replace(/\s+/g, ''); return p ? '•••• ' + p.slice(-4) : ''; }
  function loadPrivacyRequests() {
    var el = $('privacyReq'); if (!el) return;
    api('/my-store/privacy/requests').then(function (r) {
      if (!r.ok || !r.data || !r.data.success) { el.classList.add('hidden'); return; } // 404 or not built yet: stay quiet
      var list = (r.data.requests || []).filter(function (x) { return !x.done_at && x.status !== 'done'; });
      if (!list.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
      el.classList.remove('hidden');
      el.innerHTML = '<div class="hd"><div><h3>' + num(list.length) + ' shopper data ' + (list.length === 1 ? 'request' : 'requests') + ' waiting</h3>' +
        '<p>A shopper asked Shopify for the data your store holds about them. Download it and send it to them, then mark it as sent.</p></div></div>' +
        '<table class="tbl"><thead><tr><th>Received</th><th>Customer</th><th class="r">Actions</th></tr></thead><tbody>' +
        list.map(function (x) {
          var who = [maskEmail(x.email || (x.customer && x.customer.email)), maskPhone(x.phone || (x.customer && x.customer.phone))].filter(Boolean).join(' · ') || 'Customer ' + esc(x.customer_id || '');
          return '<tr><td>' + esc(dateShort(x.received_at || x.created_at)) + '</td><td>' + esc(who) + '</td>' +
            '<td class="r full"><button class="btn sm o" type="button" data-pr-export="' + esc(x.id) + '">Download data</button> <button class="btn sm k" type="button" data-pr-done="' + esc(x.id) + '">Mark as sent</button></td></tr>';
        }).join('') + '</tbody></table>';
    });
  }
  $('privacyReq').addEventListener('click', function (e) {
    var b = e.target.closest('[data-pr-export]');
    if (b) {
      var id = b.getAttribute('data-pr-export'); b.disabled = true;
      window.fetch('/my-store/privacy/requests/' + encodeURIComponent(id) + '/export', { credentials: 'same-origin' }).then(function (r) {
        if (!r.ok) throw new Error('bad'); return r.blob();
      }).then(function (blob) {
        var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([blob], { type: 'application/json' })); a.download = 'data-request-' + id + '.json'; document.body.appendChild(a); a.click(); a.remove();
      }).catch(function () { toast('Could not download the data.', 'err'); }).then(function () { b.disabled = false; });
      return;
    }
    b = e.target.closest('[data-pr-done]'); if (!b) return;
    if (!window.confirm('Mark this request as sent? Do this after you have emailed the data to the shopper.')) return;
    b.disabled = true;
    api('/my-store/privacy/requests/' + encodeURIComponent(b.getAttribute('data-pr-done')) + '/done', { method: 'POST' }).then(function (r) {
      if (!r.ok || !r.data.success) { b.disabled = false; return toast((r.data && r.data.error) || 'Could not save.', 'err'); }
      toast('Marked as sent.', 'ok'); loadPrivacyRequests();
    });
  });
  // Rows are buttons for keyboard users: Enter or Space opens them.
  $('contactsBody').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var tr = e.target.closest && e.target.closest('tr[data-contact],tr[data-visitor]');
    if (!tr || e.target !== tr) return;
    e.preventDefault(); tr.click();
  });
  $('contactsPrev').addEventListener('click', function () { cState.offset = Math.max(0, cState.offset - cState.limit); loadContacts(); });
  $('contactsNext').addEventListener('click', function () { cState.offset += cState.limit; loadContacts(); });
  $('contactsCsv').addEventListener('click', function (e) {
    e.preventDefault();
    if (cState.unlocked === false) return showUpgradeModal('contacts');
    window.fetch('/my-store/contacts.csv?filter=' + encodeURIComponent(cState.filter) + (cState.q ? '&q=' + encodeURIComponent(cState.q) : '')).then(function (r) { return r.blob(); }).then(function (b) {
      var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'contacts-' + window.store.id + '.csv'; document.body.appendChild(a); a.click(); a.remove();
    });
  });
  // Consent proof: every grant and withdrawal, with the exact words the shopper saw.
  var CH_NAME = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', push: 'Push' };
  var SRC_NAME = { popup: 'Lead popup', withdraw: 'Withdraw page', whatsapp_double_opt_in: 'WhatsApp “Yes”', messaging_platform: 'Messaging platform', import: 'Import' };
  function consentHistoryHtml(rows, contactId) {
    var body = rows.length ? rows.map(function (x) {
      return '<tr><td>' + esc(dateShort(x.event_ts)) + ' <span class="muted">' + esc(new Date(x.event_ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) + '</span></td>' +
        '<td>' + esc(CH_NAME[x.channel] || x.channel) + '</td>' +
        '<td>' + (x.status === 'granted' ? U.chip('Granted', 'ok sm') : U.chip('Withdrawn', 'warn sm')) + '</td>' +
        '<td>' + esc(SRC_NAME[x.source] || x.source) + (x.game && x.game !== 'form' ? ' · ' + esc(x.game) : '') + '</td>' +
        '<td class="muted" style="max-width:320px">' + (x.text_shown ? '“' + esc(x.text_shown) + '”' : '—') + (x.notice_version ? '<br><small>Version ' + esc(x.notice_version) + '</small>' : '') + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="muted">No consent recorded yet. A consent appears here when the shopper ticks the box in a popup or confirms on WhatsApp.</td></tr>';
    return '<div class="hd" style="border-top:1px solid var(--line)"><div><h3>Consent history</h3><p>Proof of what this person agreed to: when, on which channel, and the exact words shown.</p></div>' +
      (rows.length ? '<div class="r"><button class="btn sm o" type="button" data-consent-csv="' + contactId + '">Download proof (CSV)</button></div>' : '') + '</div>' +
      '<table class="tbl"><thead><tr><th>When</th><th>Channel</th><th>Status</th><th>Where</th><th>Words shown</th></tr></thead><tbody>' + body + '</tbody></table>';
  }
  $('contactDetail').addEventListener('click', function (e) {
    var b = e.target.closest('[data-consent-csv]'); if (!b) return;
    var id = b.getAttribute('data-consent-csv');
    api('/my-store/contacts/' + id).then(function (r) {
      var rows = (r.ok && r.data.consents) || [];
      var q = function (v) { var s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d[\d\s.-]*$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };   // no spreadsheet formulas
      var csv = ['event_time,channel,status,source,text_shown,notice_version,popup,game,page,recorded_at'].concat(rows.map(function (x) {
        return [x.event_ts, x.channel, x.status, x.source, x.text_shown, x.notice_version, x.popup_preset, x.game, x.page, x.received_ts].map(q).join(',');
      })).join('\n');
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'consent-proof-contact-' + id + '.csv'; document.body.appendChild(a); a.click(); a.remove();
    });
  });
  var KIND_NAME = { checkout_abandoned: 'Left a checkout', created: 'Contact created', lead: 'Left details in a popup', order: 'Placed an order', merged: 'Merged with another contact', unmerged: 'Merge undone',
    device_switch: 'Shares a browser with another contact', consent_withdrawn: 'Withdrew consent' };
  function timelineLine(ev) {
    var d = ev.data || ev.props || {}, extra = '';
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch (err) { d = {}; } }
    if (ev.kind === 'checkout_abandoned') {
      var amt = d.total != null ? d.total : d.cart_value;
      extra = [d.provider ? srcName(d.provider) : '', amt != null ? money(amt, d.currency || 'INR') : ''].filter(Boolean).join(' · ');
    }
    return '<li><span>' + esc(KIND_NAME[ev.kind] || String(ev.kind || '').replace(/_/g, ' ')) + (extra ? ' · <b style="font-weight:500">' + esc(extra) + '</b>' : '') + '</span><b>' + esc(ago(ev.at)) + '</b></li>';
  }
  // Storefront activity: what the shopper looked at, before and after being identified.
  var EVENT_NAME = { page_viewed: 'Viewed a page', product_viewed: 'Viewed product', collection_viewed: 'Viewed collection', searched: 'Searched', added_to_cart: 'Added to cart',
    removed_from_cart: 'Removed from cart', cart_viewed: 'Opened cart', checkout_started: 'Started checkout', contact_entered: 'Entered contact at checkout', address_entered: 'Entered address',
    payment_selected: 'Chose payment', order_placed: 'Placed order', popup_shown: 'Saw popup', popup_closed: 'Closed popup', popup_submitted: 'Submitted popup',
    push_prompted: 'Asked for notifications', push_subscribed: 'Allowed notifications', push_clicked: 'Clicked a notification', customer_logged_in: 'Logged in', checkout_closed: 'Closed checkout' };
  var CHECKOUT_STEPS = { checkout_started: 1, contact_entered: 1, address_entered: 1, payment_selected: 1, checkout_closed: 1, order_placed: 1 };
  function eventName(t) {
    if (EVENT_NAME[t]) return EVENT_NAME[t];
    if (/^custom_/.test(t || '')) return 'Custom: ' + String(t).slice(7).replace(/_/g, ' ');
    return String(t || 'Event').replace(/_/g, ' ');
  }
  function eventLine(ev) {
    var p = ev.props || {}, what;
    if (CHECKOUT_STEPS[ev.type] && (p.provider || p.cart_value != null)) {
      what = [p.provider ? srcName(p.provider) : '', p.cart_value != null ? money(p.cart_value, p.currency || 'INR') : ''].filter(Boolean).join(' · ');
    } else {
      what = p.title || p.query || p.handle || (p.cart_value != null ? money(p.cart_value, p.currency || 'INR') : '') || (ev.page_url ? String(ev.page_url).replace(/^https?:\/\/[^/]+/, '') : '');
    }
    return '<li><span>' + esc(eventName(ev.type)) + (what ? ' · <b style="font-weight:500">' + esc(String(what).slice(0, 80)) + '</b>' : '') + '</span><b>' + esc(ago(ev.ts)) + '</b></li>';
  }
  function activityHtml(events, identity) {
    var visitors = (identity && identity.visitors) || [];
    var how = visitors.filter(function (v) { return v.identified_by; }).map(function (v) {
      return '<li><span>' + esc(METHOD_NAME[v.identified_by] || v.identified_by) + ' · visitor ' + esc(String(v.vid).slice(0, 8)) + '</span><b>' + esc(dateShort(v.identified_at)) + ' · came from ' + sourceLine(v.first_source) + '</b></li>';
    }).join('');
    var merged = ((identity && identity.merges) || []).map(function (m) {
      var who = m.other.name || m.other.phone || m.other.email || ('Contact #' + m.loser);
      var right = m.undone_at ? '<b>Undone ' + esc(dateShort(m.undone_at)) + '</b>'
        : '<b>' + esc(dateShort(m.at)) + ' <button class="btn sm o" type="button" data-unmerge="' + m.id + '" data-who="' + esc(who) + '">Undo</button></b>';
      return '<li><span>Merged with ' + esc(who) + (m.other.phone && m.other.name ? ' · ' + esc(m.other.phone) : '') + '</span>' + right + '</li>';
    }).join('');
    return '<div class="hd" style="border-top:1px solid var(--line)"><div><h3>Store activity <span class="chip ok sm" id="activityLive">live</span></h3><p>Every page, product and cart event from this shopper\'s browsers, newest first. Kept for 90 days.</p></div></div>' +
      '<div class="cd-grid"><div style="grid-column:span 2"><ul class="cd-list" id="activityList">' + (events.map(eventLine).join('') || '<li class="muted">No storefront activity yet.</li>') + '</ul></div>' +
      '<div><h4>How we know them</h4><ul class="cd-list">' + (how || '<li class="muted">Not linked to a browser yet.</li>') + '</ul>' +
      (merged ? '<h4 style="margin-top:14px">Merged contacts</h4><ul class="cd-list">' + merged + '</ul>' : '') + '</div></div>';
  }
  // Undo a wrong merge: both contacts come back with their own phone, email, orders and history.
  $('contactDetail').addEventListener('click', function (e) {
    var b = e.target.closest('[data-unmerge]'); if (!b) return;
    var cid = b.closest('#contactDetail').getAttribute('data-contact-id');
    if (!window.confirm('Split ' + b.getAttribute('data-who') + ' back into a separate contact? Their phone, email, orders, devices and activity go back to them, and the two are never merged automatically again.')) return;
    b.disabled = true;
    api('/my-store/contacts/' + cid + '/unmerge', { method: 'POST', body: { merge_id: Number(b.getAttribute('data-unmerge')) } }).then(function (r) {
      if (!r.ok || !r.data.success) { b.disabled = false; return toast(r.data.error || 'Could not undo the merge.', 'err'); }
      toast('Done. They are two separate contacts again.', 'ok');
      var row = document.querySelector('#contactsBody [data-contact="' + cid + '"]');
      if (row) row.click();
      if (typeof loadContacts === 'function') loadContacts();
    });
  });
  var activityTimer = null;
  function stopActivity() { if (activityTimer) { clearInterval(activityTimer); activityTimer = null; } }
  function startActivity(contactId) {
    stopActivity();
    var refresh = function () {
      if ($('contactDetail').classList.contains('hidden') || !document.getElementById('activityList')) return stopActivity();
      api('/my-store/contacts/' + contactId + '/activity?limit=50').then(function (r) {
        var list = document.getElementById('activityList');
        if (list && r.ok && r.data.success) list.innerHTML = r.data.events.map(eventLine).join('') || '<li class="muted">No storefront activity yet.</li>';
      });
    };
    activityTimer = setInterval(refresh, 5000);
  }
  $('contactsBody').addEventListener('click', function (e) {
    var tv = e.target.closest('[data-visitor]'); if (!tv) return;
    var vid = tv.getAttribute('data-visitor');
    stopActivity();
    api('/my-store/visitors/' + encodeURIComponent(vid) + '/events?limit=100').then(function (r) {
      if (!r.ok || !r.data.success) return toast('Could not load the visitor.', 'err');
      var box = $('contactDetail'); box.classList.remove('hidden');
      box.innerHTML = '<div class="hd"><div><h3>Visitor ' + esc(vid.slice(0, 8)) + '</h3><p>Not identified yet. When they leave a phone or email in a popup, or at checkout, this history moves to their contact.</p></div><div class="r"><button class="btn sm o" id="contactClose">Close</button></div></div>' +
        '<ul class="cd-list" style="padding:0 24px 18px">' + (r.data.events.map(eventLine).join('') || '<li class="muted">No events.</li>') + '</ul>';
      box.setAttribute('tabindex', '-1'); box.scrollIntoView({ behavior: 'smooth', block: 'start' }); box.focus({ preventScroll: true });
      $('contactClose').addEventListener('click', function () { box.classList.add('hidden'); tv.focus(); });
    });
  });
  $('contactsBody').addEventListener('click', function (e) {
    var tr = e.target.closest('[data-contact]'); if (!tr) return;
    api('/my-store/contacts/' + tr.getAttribute('data-contact')).then(function (r) {
      if (!r.ok || !r.data.success) return toast('Could not load the contact.', 'err');
      var c = r.data.contact, name = [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Contact #' + c.id;
      var box = $('contactDetail'); box.classList.remove('hidden'); box.setAttribute('data-contact-id', c.id);
      box.innerHTML = '<div class="hd"><div><h3>' + esc(name) + '</h3><p>Contact #' + c.id + (c.customer_id ? ' · Shopify customer ' + esc(c.customer_id) : '') + ' · since ' + esc(dateShort(c.first_seen_at)) + '</p></div><div class="r"><button class="btn sm o" id="contactClose">Close</button></div></div>' +
        '<div class="cd-grid">' +
        '<div><h4>Identity</h4><ul class="cd-list"><li><span>Phone</span><b>' + esc(c.phone || '—') + '</b></li><li><span>Email</span><b>' + esc(c.email || '—') + '</b></li><li><span>Consent</span>' + consentBadges(c) + '</li><li><span>Source</span><b>' + esc(srcName(c.source || 'push')) + '</b></li><li><span>Orders</span><b>' + num(c.orders_count) + ' · ' + money(c.total_spent, c.currency || 'INR') + '</b></li></ul></div>' +
        '<div><h4>Devices (' + r.data.devices.length + ')</h4><ul class="cd-list">' + (r.data.devices.map(function (d) { return '<li><span>S-' + d.id + ' · ' + esc(d.browser) + '</span><b>' + esc(d.status) + ' · ' + esc(ago(d.last_seen_at || d.created_at)) + '</b></li>'; }).join('') || '<li class="muted">No push devices</li>') + '</ul></div>' +
        '<div><h4>Timeline</h4><ul class="cd-list">' + (r.data.events.map(timelineLine).join('') || '<li class="muted">No events yet</li>') + '</ul></div>' +
        '</div>' + '<div id="activityBox"></div>' + consentHistoryHtml(r.data.consents || [], c.id);
      box.setAttribute('tabindex', '-1'); box.scrollIntoView({ behavior: 'smooth', block: 'start' }); box.focus({ preventScroll: true });
      $('contactClose').addEventListener('click', function () { box.classList.add('hidden'); stopActivity(); tr.focus(); });
      api('/my-store/contacts/' + c.id + '/activity?limit=50').then(function (a) {
        var slot = document.getElementById('activityBox');
        if (!slot || !a.ok || !a.data.success) return;
        slot.innerHTML = activityHtml(a.data.events || [], a.data.identity);
        startActivity(c.id);
      });
    });
  });

  // ------------------------------------------------------------ popups designer
  // Popup look. Same class names as the storefront popup.liquid (.ppv-*): paste
  // design/popup-storefront.css there so the live popup matches this preview.
  var RP_CSS = '.ppv-scope .ppv{position:absolute;font-family:"Geist",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;color:var(--ppv-text);background:var(--ppv-bg);border-radius:var(--ppv-radius);box-shadow:0 0 0 1px color-mix(in srgb,var(--ppv-text) 8%,transparent),0 2px 6px rgba(0,0,0,.05),0 28px 56px -16px rgba(0,0,0,.32);overflow:hidden;width:340px;max-width:calc(100% - 24px);z-index:5}' +
    '.ppv-scope .ppv.ppv-corner{bottom:20px;right:20px}.ppv-scope .ppv.ppv-corner.ppv-left{right:auto;left:20px}' +
    '.ppv-scope .ppv.ppv-center{left:50%;top:50%;transform:translate(-50%,-50%);width:380px}' +
    '.ppv-scope .ppv.ppv-topbar{top:0;left:0;right:0;width:auto;max-width:none;border-radius:0;box-shadow:0 1px 0 color-mix(in srgb,var(--ppv-text) 10%,transparent),0 10px 30px -12px rgba(0,0,0,.35)}' +
    '.ppv-scope .ppv-shade{position:absolute;inset:0;background:rgba(12,12,14,.42);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);z-index:4}' +
    '.ppv-scope .ppv-head{display:flex;align-items:center;gap:10px;padding:14px 16px;color:var(--ppv-on-accent);background:var(--ppv-accent);position:relative}' +
    '.ppv-scope .ppv-head.ppv-gradient{background:linear-gradient(115deg,var(--ppv-accent),color-mix(in srgb,var(--ppv-accent) 62%,#f59e0b))}' +
    '.ppv-scope .ppv-head.ppv-none{background:transparent;color:var(--ppv-text);padding:18px 18px 0}' +
    '.ppv-scope .ppv-logo{width:34px;height:34px;border-radius:10px;object-fit:cover;background:color-mix(in srgb,var(--ppv-text) 6%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--ppv-text) 8%,transparent);flex-shrink:0}' +
    '.ppv-scope .ppv-head.ppv-band .ppv-logo,.ppv-scope .ppv-head.ppv-gradient .ppv-logo{background:rgba(255,255,255,.18);box-shadow:none}' +
    '.ppv-scope .ppv-store{font-weight:600;font-size:13px;letter-spacing:-.005em;flex:1;opacity:.92}' +
    '.ppv-scope .ppv-x{width:26px;height:26px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;line-height:1;flex-shrink:0;opacity:.45}' +
    '.ppv-scope .ppv-body{padding:14px 18px 18px}' +
    '.ppv-scope .ppv-center .ppv-body{padding:14px 28px 24px;text-align:center}' +
    '.ppv-scope .ppv-center .ppv-head{justify-content:center;padding-top:30px}.ppv-scope .ppv-center .ppv-head .ppv-x{position:absolute;top:12px;right:12px}' +
    '.ppv-scope .ppv-center .ppv-logo{width:52px;height:52px;border-radius:14px}.ppv-scope .ppv-center .ppv-store{display:none}' +
    '.ppv-scope .ppv-title{display:flex;align-items:center;gap:8px;font-size:17px;font-weight:600;letter-spacing:-.02em;line-height:1.25;margin:0}' +
    '.ppv-scope .ppv-center .ppv-title{justify-content:center;font-size:21px}' +
    '.ppv-scope .ppv-bell{font-size:18px;display:inline-block}' +
    '.ppv-scope .ppv-msg{font-size:13.5px;margin:6px 0 0;opacity:.66;line-height:1.55}' +
    '.ppv-scope .ppv-badge{display:inline-flex;align-items:center;gap:7px;background:color-mix(in srgb,var(--ppv-text) 6%,transparent);border-radius:999px;padding:6px 12px 6px 10px;margin:14px 0 0;font-size:12px;font-weight:500;color:inherit;letter-spacing:-.005em}' +
    '.ppv-scope .ppv-badge::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--ppv-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--ppv-accent) 22%,transparent)}' +
    '.ppv-scope .ppv-field{display:flex;align-items:center;gap:8px;margin-top:16px;border:1px solid color-mix(in srgb,var(--ppv-text) 16%,transparent);border-radius:12px;padding:12px 14px;font-size:14px;background:color-mix(in srgb,var(--ppv-text) 3%,transparent);color:inherit;text-align:left}' +
    '.ppv-scope .ppv-field small{opacity:.45;font-size:14px}' +
    '.ppv-scope .ppv-actions{display:flex;gap:8px;margin-top:18px}.ppv-scope .ppv-center .ppv-actions{flex-direction:column;gap:6px}' +
    '.ppv-scope .ppv-allow{background:var(--ppv-accent);color:var(--ppv-on-accent);border:0;padding:12px 18px;border-radius:calc(var(--ppv-radius) * .5 + 4px);font-weight:600;font-size:13.5px;letter-spacing:-.005em;flex:1;text-align:center;box-shadow:inset 0 1px 0 rgba(255,255,255,.12)}' +
    '.ppv-scope .ppv-later{background:transparent;border:0;padding:12px 14px;border-radius:calc(var(--ppv-radius) * .5 + 4px);font-size:13px;font-weight:500;opacity:.55;text-align:center}' +
    '.ppv-scope .ppv-brand{display:flex;align-items:center;justify-content:center;gap:5px;margin-top:14px;font-size:10px;letter-spacing:.02em}.ppv-scope .ppv-brand>span{opacity:.45}.ppv-scope .ppv-rt{display:inline-flex;align-items:flex-end;color:var(--ppv-text);text-decoration:none;opacity:.9}.ppv-scope .ppv-rm{height:13px;width:auto;display:block}.ppv-scope .ppv-rt b{font-family:"Geist",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-weight:800;font-size:12.5px;line-height:10px;letter-spacing:-.04em;margin-left:-.5px}' +
    '.ppv-scope .ppv-topbar .ppv-head{display:none}.ppv-scope .ppv-topbar .ppv-body{display:flex;align-items:center;gap:14px;padding:10px 20px}' +
    '.ppv-scope .ppv-topbar .ppv-title{font-size:13.5px;white-space:nowrap}.ppv-scope .ppv-topbar .ppv-msg{margin:0;flex:1;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.ppv-scope .ppv-topbar .ppv-badge,.ppv-scope .ppv-topbar .ppv-brand,.ppv-scope .ppv-topbar .ppv-fine{display:none}' +
    '.ppv-scope .ppv-topbar .ppv-field{margin:0;padding:7px 12px;max-width:220px;font-size:13px;white-space:nowrap}.ppv-scope .ppv-topbar .ppv-actions{margin:0}' +
    '.ppv-scope .ppv-topbar .ppv-allow{padding:7px 14px;flex:none;border-radius:999px;font-size:12.5px}.ppv-scope .ppv-topbar .ppv-later{padding:7px 8px;font-size:12.5px}' +
    '.ppv-scope .ppv.ppv-sheet{left:50%;top:50%;transform:translate(-50%,-50%);width:390px;text-align:center}' +
    '.ppv-scope .ppv-sheet .ppv-ribbon{background:var(--ppv-text);color:var(--ppv-bg);font-size:11.5px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;text-align:center;padding:8px 12px}' +
    '.ppv-scope .ppv-sheet .ppv-head{justify-content:center;padding:28px 16px 4px;background:transparent;color:var(--ppv-text)}.ppv-scope .ppv-sheet .ppv-head .ppv-x{position:absolute;top:12px;right:12px}' +
    '.ppv-scope .ppv-sheet .ppv-logo{width:96px;height:52px;border-radius:0;object-fit:contain;background:transparent;box-shadow:none}.ppv-scope .ppv-sheet .ppv-store{display:none}' +
    '.ppv-scope .ppv-sheet .ppv-body{padding:10px 28px 22px}.ppv-scope .ppv-sheet .ppv-title{justify-content:center;font-size:22px}' +
    '.ppv-scope .ppv-sheet .ppv-actions{flex-direction:column;margin-top:14px;gap:4px}.ppv-scope .ppv-sheet .ppv-allow{padding:15px 16px;font-size:15px;border-radius:12px}.ppv-scope .ppv-sheet .ppv-later{padding:8px}' +
    '.ppv-scope .ppv-fine{display:none;font-size:11.5px;opacity:.55;margin-top:12px;line-height:1.45}.ppv-scope .ppv-sheet .ppv-fine,.ppv-scope .ppv-center .ppv-fine{display:block}' +
    '.ppv-scope.ppv-phone .ppv,.ppv-scope.ppv-phone .ppv.ppv-corner,.ppv-scope.ppv-phone .ppv.ppv-center,.ppv-scope.ppv-phone .ppv.ppv-sheet{left:0;right:0;bottom:0;top:auto;transform:none;width:auto;max-width:none;border-radius:var(--ppv-radius) var(--ppv-radius) 0 0}' +
    '.ppv-scope.ppv-phone .ppv.ppv-topbar{top:0;bottom:auto;border-radius:0}' +
    '.ppv-mwrap{position:absolute;top:0;left:0;right:0}.ppv-scope.ppv-phone .ppv-mwrap .ppv.ppv-mbar{position:relative;top:auto;bottom:auto;left:auto;right:auto;border-radius:0;display:flex;align-items:center;gap:8px;padding:8px 6px 8px 12px;box-shadow:0 2px 10px rgba(0,0,0,.14)}' +
    '.ppv-mbar .ppv-mtext{flex:1;min-width:0;font-size:12px;font-weight:600;line-height:1.3}.ppv-mbar .ppv-allow{flex:none;padding:7px 13px;font-size:12px;border-radius:999px;white-space:nowrap}.ppv-mbar .ppv-mx{flex:none;width:24px;text-align:center;opacity:.6;font-size:12px}' +
    '.ppv-mstore{background:#1f1a1c;color:#fff;font-size:10px;letter-spacing:.08em;text-align:center;padding:6px 8px;text-transform:uppercase}' +
    '.ppv-moff{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);background:#fff;border:1px solid var(--line);border-radius:999px;padding:8px 14px;font-size:12.5px;color:var(--ink3);white-space:nowrap}' +
    '.ppv-scope .ppv-mono{display:inline-flex;align-items:center;justify-content:center;background:var(--ppv-accent);color:var(--ppv-on-accent);font-weight:700;font-size:13px;letter-spacing:-.02em;box-shadow:none}.ppv-scope .ppv-center .ppv-mono,.ppv-scope .ppv-sheet .ppv-mono{width:52px;height:52px;border-radius:14px;font-size:18px}';
  // Footer: "Powered by" + the retner wordmark (bag mark + "etner").
  var PPV_BRAND = '<div class="ppv-brand"><span>Powered by</span><a class="ppv-rt" aria-label="Retner"><svg class="ppv-rm" viewBox="6 18 85 76" aria-hidden="true"><path d="M18 22c1.4 6.4 3.6 8.6 10 10-6.4 1.4-8.6 3.6-10 10-1.4-6.4-3.6-8.6-10-10 6.4-1.4 8.6-3.6 10-10z" fill="#0E7C45"/><path d="M36 41v-9a11 11 0 0 1 22 0v8" stroke="#25B865" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M31 40h30c-6 5-9 12-9 20v32H29a7 7 0 0 1-7-7.5L25 46a6 6 0 0 1 6-6z" fill="#25B865"/><path d="M61 92V66c0-13 8-21 21-21h7v13h-5c-6 0-10 3-10 11v23z" fill="currentColor"/></svg><b>etner</b></a></div>';
  // Glass shell (lead popup v3): blurred page, glass panel with the brand logo and the
  // offer, then a white card with the field, the (never pre-ticked) consent box, the
  // button and the "T&C | Privacy · Secured by Retner" footer. Same look as the storefront.
  RP_CSS += '.ppv-scope .ppg-shade{position:absolute;inset:0;background:rgba(40,32,28,.38);z-index:4}' +
    '.ppv-scope .ppg{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:330px;max-width:calc(100% - 24px);border-radius:28px;background:rgba(140,128,120,.6);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.35);box-shadow:0 24px 60px rgba(0,0,0,.35);z-index:5;font-family:Inter,"Geist",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;overflow:hidden;display:flex;flex-direction:column}' +
    '.ppv-scope .ppg-x{position:absolute;top:10px;right:10px;width:26px;height:26px;border-radius:13px;background:rgba(255,255,255,.35);color:#3b3236;font-size:12px;display:flex;align-items:center;justify-content:center}' +
    '.ppv-scope .ppg-top{padding:28px 18px 14px;text-align:center;color:#fff;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center}' +
    '.ppv-scope .ppg-logo{height:34px;max-width:150px;object-fit:contain;display:block}.ppv-scope .ppg-mono{width:42px;height:42px;border-radius:12px;background:var(--ppv-accent);color:var(--ppv-on-accent);display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:15px}' +
    '.ppv-scope .ppg-title{margin:14px 0 0;font-size:23px;font-weight:800;letter-spacing:-.01em;line-height:1.15}.ppv-scope .ppg-msg{margin:5px 0 0;font-size:13px;opacity:.92}' +
    '.ppv-scope .ppg-card{margin:0 8px 8px;background:#fff;color:#1e2430;border-radius:20px;padding:16px 14px 9px;display:flex;flex-direction:column;gap:9px}' +
    '.ppv-scope .ppg-ct{text-align:center;font-size:16px;font-weight:700}.ppv-scope .ppg-cm{text-align:center;font-size:12px;color:#5e5458;margin-top:-5px}' +
    '.ppv-scope .ppg-field{display:flex;align-items:center;height:40px;border:1px solid #dcd6d9;border-radius:11px;font-size:12.5px;color:#a8a1a5}.ppv-scope .ppg-field b{font-weight:400;color:#1f1a1c;padding:0 10px;border-right:1px solid #dcd6d9;margin-right:10px}' +
    '.ppv-scope .ppg-consent{display:flex;align-items:center;justify-content:center;gap:6px;font-size:11px;color:#3b3236;text-align:left}.ppv-scope .ppg-consent i{flex-shrink:0;width:12px;height:12px;border:1.5px solid #8a8186;border-radius:3px}' +
    '.ppv-scope .ppg-btn{height:40px;border-radius:11px;background:var(--ppv-accent);color:var(--ppv-on-accent);font-size:13px;font-weight:600;display:flex;align-items:center;justify-content:center}' +
    '.ppv-scope .ppg-foot{display:flex;justify-content:space-between;align-items:center;font-size:9.5px;color:#8a8186;padding-top:2px}.ppv-scope .ppg-foot .ppv-brand{margin:0;color:#1f1a1c}' +
    '.ppv-scope .ppg-wheel{display:block;margin:10px auto 0;width:140px;height:140px}.ppv-scope .ppg-scratch{margin:12px auto 0;width:190px;height:86px;border-radius:14px;background:#cfc8cb;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12.5px}' +
    '.ppv-scope.ppv-phone .ppg{left:8px;right:8px;top:8px;bottom:8px;transform:none;width:auto;max-width:none}';
  var PPV_SECURED = PPV_BRAND.replace('<span>Powered by</span>', '<span>Secured by</span>');
  // A small wheel drawn from the prize labels, alternating the brand colour and white.
  function wheelSvg(labels, accent) {
    var n = Math.max(2, labels.length), out = '', c = 100, r = 96;
    for (var i = 0; i < n; i++) {
      var a0 = (i / n) * 2 * Math.PI - Math.PI / 2, a1 = ((i + 1) / n) * 2 * Math.PI - Math.PI / 2, am = (a0 + a1) / 2;
      var dark = i % 2 === 0, fill = dark ? accent : '#ffffff', ink = dark ? onAccent(accent) : '#1f1a1c';
      out += '<path d="M' + c + ' ' + c + ' L' + (c + r * Math.cos(a0)).toFixed(1) + ' ' + (c + r * Math.sin(a0)).toFixed(1) + ' A' + r + ' ' + r + ' 0 0 1 ' + (c + r * Math.cos(a1)).toFixed(1) + ' ' + (c + r * Math.sin(a1)).toFixed(1) + ' Z" fill="' + fill + '"/>';
      var tx = c + 60 * Math.cos(am), ty = c + 60 * Math.sin(am), deg = am * 180 / Math.PI + 90;
      out += '<text x="' + tx.toFixed(1) + '" y="' + ty.toFixed(1) + '" transform="rotate(' + deg.toFixed(1) + ' ' + tx.toFixed(1) + ' ' + ty.toFixed(1) + ')" text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="800" fill="' + ink + '">' + esc(labels[i] || '') + '</text>';
    }
    return '<svg class="ppg-wheel" viewBox="0 0 200 200" aria-hidden="true">' + out + '<circle cx="100" cy="100" r="96" fill="none" stroke="#fff" stroke-width="4"/><circle cx="100" cy="100" r="16" fill="#fff"/><circle cx="100" cy="100" r="7" fill="' + accent + '"/><path d="M100 14 L92 0 L108 0 Z" fill="#fff"/></svg>';
  }
  function glassMarkup(d, logo) {
    var style = '--ppv-accent:' + d.accent + ';--ppv-on-accent:' + onAccent(d.accent);
    var cc = { IN: '+91', US: '+1', GB: '+44', AE: '+971', SG: '+65', AU: '+61' }[d.country || 'IN'] || '+91';
    var game = d.game === 'spin' ? wheelSvg((d.prizes || []).map(function (p) { return p.label; }), d.accent) : (d.game === 'scratch' ? '<div class="ppg-scratch">Tap to scratch</div>' : '');
    var field = d.collect === 'email' ? '<div class="ppg-field"><b>@</b>you@email.com</div>' : '<div class="ppg-field"><b>' + esc(cc) + '</b>Phone number</div>';
    return '<div class="ppg-shade"></div><div class="ppg" style="' + style + '"><span class="ppg-x">✕</span>' +
      '<div class="ppg-top">' + (logo ? '<img class="ppg-logo" src="' + esc(logo) + '" alt="">' : '<span class="ppg-mono">' + esc(initials(storeLabel())) + '</span>') +
      '<p class="ppg-title">' + esc(d.title) + '</p>' + (d.message ? '<p class="ppg-msg">' + esc(d.message) + '</p>' : '') + game + '</div>' +
      '<div class="ppg-card">' + (d.card_title ? '<div class="ppg-ct">' + esc(d.card_title) + '</div>' : '') + (d.card_message ? '<div class="ppg-cm">' + esc(d.card_message) + '</div>' : '') +
      field + (d.consent_text ? '<div class="ppg-consent"><i></i><span>' + esc(d.consent_text) + '</span></div>' : '') +
      '<div class="ppg-btn">' + esc(d.button_text) + '</div>' +
      '<div class="ppg-foot"><span>T&amp;C | Privacy</span>' + (d.show_brand ? PPV_SECURED : '<span></span>') + '</div></div></div>';
  }
  var ppData = null, ppKind = 'push', ppDirty = false, ppMobile = false;
  var ppConsentPick = null; // channels the merchant ticked for their own consent wording; none by default
  function pp() { return ppData ? ppData[ppKind] : null; }
  function onAccent(hex) { var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || ''); if (!m) return '#fff'; var r = parseInt(m[1], 16) / 255, g = parseInt(m[2], 16) / 255, b = parseInt(m[3], 16) / 255; return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.6 ? '#111827' : '#ffffff'; }
  // One renderer for both popups: `kind` decides the body (Allow/Later vs field + button).
  function popupMarkup(d, kind, storeLogo, mobile) {
    var logo = d.logo_url || (ppData && ppData.brand && ppData.brand.logo_url) || storeLogo || '';
    // Phones: hidden, or one slim bar above the store's own top bar.
    if (kind === 'push' && mobile && d.hide_mobile) return '<div class="ppv-moff">Hidden on phones</div>';
    if (kind === 'push' && mobile && d.mobile_layout === 'topbar') {
      return '<div class="ppv-mwrap"><div class="ppv ppv-mbar" style="--ppv-accent:' + d.accent + ';--ppv-bg:' + d.bg + ';--ppv-text:' + d.text + ';--ppv-radius:' + d.radius + 'px;--ppv-on-accent:' + onAccent(d.accent) + '">' +
        (d.show_bell ? '<span>🔔</span>' : '') + '<span class="ppv-mtext">' + esc(d.mobile_text || d.title) + '</span><span class="ppv-allow">' + esc(d.mobile_button || 'Allow') + '</span><span class="ppv-mx">✕</span></div>' +
        '<div class="ppv-mstore">Your store’s top bar</div></div>';
    }
    if (kind === 'lead' && d.layout === 'glass') return glassMarkup(d, logo);
    var style = '--ppv-accent:' + d.accent + ';--ppv-bg:' + d.bg + ';--ppv-text:' + d.text + ';--ppv-radius:' + d.radius + 'px;--ppv-on-accent:' + onAccent(d.accent);
    var header = kind === 'lead' ? 'none' : (d.header || 'band');
    var body;
    if (kind === 'lead') {
      var cc = { IN: '+91', US: '+1', GB: '+44', AE: '+971', SG: '+65', AU: '+61' }[d.country || 'IN'] || '+91';
      body = '<p class="ppv-title"><span>' + esc(d.title) + '</span></p>' + (d.message ? '<p class="ppv-msg">' + esc(d.message) + '</p>' : '') +
        '<div class="ppv-field">' + (d.collect === 'email' ? '✉️ <small>you@email.com</small>' : (d.collect === 'either' ? '📱 <small>Phone number or email</small>' : esc(cc) + ' <small>98765 43210</small>')) + '</div>' +
        (d.consent_text ? '<div class="ppv-fine">' + esc(d.consent_text) + '</div>' : '') +
        '<div class="ppv-actions"><span class="ppv-allow">' + esc(d.button_text) + '</span><span class="ppv-later">' + esc(d.skip_text) + '</span></div>' +
        (d.show_brand ? PPV_BRAND : '');
    } else {
      body = '<p class="ppv-title">' + (d.show_bell ? '<span class="ppv-bell">🔔</span>' : '') + '<span>' + esc(d.title) + '</span></p>' +
        (d.message ? '<p class="ppv-msg">' + esc(d.message) + '</p>' : '') + (d.badge_text ? '<div class="ppv-badge">' + esc(d.badge_text) + '</div>' : '') +
        '<div class="ppv-actions"><span class="ppv-allow">' + esc(d.allow_text) + '</span><span class="ppv-later">' + esc(d.later_text) + '</span></div>' +
        (d.fine_print ? '<div class="ppv-fine">' + esc(d.fine_print) + '</div>' : '') + (d.show_brand ? PPV_BRAND : '');
    }
    return ((d.layout === 'center' || d.layout === 'sheet') ? '<div class="ppv-shade"></div>' : '') +
      '<div class="ppv ppv-' + esc(d.layout) + (d.position === 'left' ? ' ppv-left' : '') + '" style="' + style + '">' +
      (d.layout === 'sheet' && d.ribbon_text ? '<div class="ppv-ribbon">' + esc(d.ribbon_text) + '</div>' : '') +
      '<div class="ppv-head ppv-' + header + '">' + (logo ? '<img class="ppv-logo" src="' + esc(logo) + '" alt="">' : '<span class="ppv-logo ppv-mono">' + esc(initials(storeLabel())) + '</span>') + '<span class="ppv-store">' + esc(window.store.name || window.store.id) + '</span><span class="ppv-x">✕</span></div>' +
      '<div class="ppv-body">' + body + '</div></div>';
  }
  function storeDomain() { return (window.store && window.store.domain) || (window.store.id + '.myshopify.com'); }
  function previewHtml(d, kind, storeLogo, mobile) {
    var glass = kind === 'lead' && d.layout === 'glass';
    var h = mobile ? (glass ? 600 : 520) : (glass ? (d.game === 'spin' ? 560 : 500) : (kind === 'lead' && d.layout === 'sheet' ? 470 : 440));
    var stage = '<div class="ppv-stage" style="height:' + h + 'px"><div class="ppv-skel"><i></i><div><b></b><b></b><b></b><b></b><b></b><b></b></div></div>' + popupMarkup(d, kind, storeLogo, mobile) + '</div>';
    if (mobile) return '<div class="pv-phone-stage"><div class="ppv-scope ppv-phone">' + stage + '</div></div>';
    return '<div class="storev"><div class="bar3"><i></i><i></i><i></i><span>' + esc(storeDomain()) + '</span></div><div class="nv"><b>' + esc(initials(storeLabel())) + '</b><span>Shop</span><span>New</span><span>Offers</span></div>' +
      '<div class="ppv-scope ppv-frame">' + stage + '</div></div>';
  }
  loaders.popups = function () {
    if (!document.getElementById('rpCss')) { var st = document.createElement('style'); st.id = 'rpCss'; st.textContent = RP_CSS; document.head.appendChild(st); }
    $('popupStoreLink').href = 'https://' + storeDomain();
    loadPopups();
  };
  function loadPopups() {
    if (!ppData) { $('popupEditor').innerHTML = '<div style="padding:24px">' + U.skelRows(3) + '</div>'; }
    api('/my-store/popup').then(function (r) {
      if (!r.ok || !r.data.success) { $('popupGallery').innerHTML = '<div class="muted">Could not load designs.</div>'; return; }
      ppData = r.data; ppDirty = false;
      renderFlow(); renderGallery(); renderEditor(); setSaved(true);
      var nb = $('popupNotice'); nb.classList.toggle('hidden', !!r.data.saved);
      nb.innerHTML = U.i('info', 16) + '<span>No design chosen yet: your storefront shows the theme-editor popup. Pick any design below and it goes live within 5 minutes.</span>';
    });
  }
  function leadLocked() { return ppData && ppData.lead_popup_unlocked === false; }
  function popupMeta(kind) {
    var d = ppData[kind];
    if (kind === 'push') return d.enabled ? 'Live · ' + d.delay + ' s after page load' : 'Off · asks shoppers to allow notifications';
    if (!d.enabled) return 'Off · asks for a phone or email after the subscribe step' + (leadLocked() ? ' · Growth plan' : '');
    return 'Live · ' + (d.trigger === 'timer' ? d.delay + ' s after page load' : d.trigger === 'second_page' ? 'on the 2nd page, +' + d.delay + ' s' : d.delay + ' s after the subscribe step');
  }
  // The two toggle cards double as the "which popup am I editing" switch.
  function renderFlow() {
    var p = ppData.push, l = ppData.lead;
    $('popupKind').innerHTML = [['push', 'Subscribe popup', 'phone', '#fff'], ['lead', 'Lead popup', 'ticket', 'var(--mt)']].map(function (x) {
      var d = ppData[x[0]];
      return '<div class="ppt' + (d.enabled ? ' on' : '') + (ppKind === x[0] ? ' active' : '') + '" data-kind="' + x[0] + '" role="button" tabindex="0" aria-pressed="' + (ppKind === x[0]) + '">' +
        '<span class="tile" style="background:' + x[3] + '">' + U.img(x[2], 30) + '</span><div class="t"><b>' + x[1] + '</b><small>' + esc(popupMeta(x[0])) + '</small></div>' +
        '<label class="switch" title="Turn on or off"><input type="checkbox" data-pp-toggle="' + x[0] + '"' + (d.enabled ? ' checked' : '') + ' aria-label="' + x[1] + ' on or off"><span></span></label></div>';
    }).join('');
    $('popupFlow').textContent = leadLocked() ? 'Lead popup goes live on Growth ($29). Design it now; nothing is lost.' : !p.enabled && !l.enabled ? 'Both popups are off: shoppers see nothing.' : (l.enabled && l.delay === 0 && l.trigger === 'after_push' ? 'Lead delay is 0: it opens the moment the subscribe popup closes.' : 'Never both at once. Each remembers its own answer. Click a card to edit that popup.');
  }
  function setSaved(saved) { var b = $('popupSave'); b.disabled = saved; b.textContent = saved ? 'Saved' : 'Publish changes'; var b2 = $('popupSave2'); if (b2) { b2.disabled = saved; } }
  function markDirty() { ppDirty = true; setSaved(false); }
  function selectKind(kind) {
    if (kind === ppKind) return true;
    if (ppDirty && !window.confirm('You have unsaved changes on this popup. Switch anyway?')) return false;
    ppKind = kind; ppDirty = false; ppConsentPick = null;
    renderFlow(); renderGallery(); renderEditor(); setSaved(true);
    return true;
  }
  $('popupKind').addEventListener('click', function (e) {
    if (e.target.closest('.switch')) return;
    var c = e.target.closest('[data-kind]'); if (c) selectKind(c.getAttribute('data-kind'));
  });
  $('popupKind').addEventListener('keydown', function (e) { var c = e.target.closest('[data-kind]'); if (c && (e.key === 'Enter' || e.key === ' ') && e.target === c) { e.preventDefault(); selectKind(c.getAttribute('data-kind')); } });
  $('popupKind').addEventListener('change', function (e) {
    var t = e.target.closest('[data-pp-toggle]'); if (!t) return;
    var kind = t.getAttribute('data-pp-toggle'), on = t.checked;
    if (kind === 'lead' && on && leadLocked()) { t.checked = false; showUpgradeModal('lead_popup'); return; }
    // On / off saves by itself, at once: nothing else on the page (the consent line, unsaved edits) has to be ready for it.
    var body = {}; body[kind] = { enabled: on };
    t.disabled = true;
    api('/my-store/popup', { method: 'POST', body: body }).then(function (r) {
      if (!r.ok || !r.data.success) {
        t.disabled = false; t.checked = !on;
        if (r.data.locked) return showUpgradeModal(r.data.locked);
        return toast(r.data.error || 'Could not save.', 'err');
      }
      if (ppDirty) ppData[kind].enabled = on;                       // unsaved edits in the editor stay as they are
      else { ppData.push = r.data.push; ppData.lead = r.data.lead; if (kind !== ppKind) { ppKind = kind; ppConsentPick = null; renderGallery(); } }
      ppData.saved = true; $('popupNotice').classList.add('hidden');
      renderFlow(); renderEditor(); if (!ppDirty) setSaved(true);
      toast((kind === 'lead' ? 'Lead popup' : 'Subscribe popup') + ' is ' + (on ? 'on' : 'off') + '. Shoppers see the change within 5 minutes.', 'ok');
    });
  });
  // Brand: every design drawn in the store's own colour (picked from the logo, or chosen here).
  // Kept per browser; applying a design saves the colour into that design.
  var ppBrand = null, ppBrandTried = false;
  function brandStoreKey() { return 'rp-brand-' + (window.store && window.store.id); }
  function readBrand() { try { var v = window.localStorage.getItem(brandStoreKey()); return v === 'off' || /^#[0-9a-f]{6}$/i.test(v || '') ? v : null; } catch (e) { return null; } }
  function writeBrand(v) { try { window.localStorage.setItem(brandStoreKey(), v); } catch (e) { /* private mode */ } }
  function logoColour(src, cb) {
    if (!src) return cb(null);
    var im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = function () {
      try {
        var c = document.createElement('canvas'); c.width = c.height = 40; var x = c.getContext('2d'); x.drawImage(im, 0, 0, 40, 40);
        var px = x.getImageData(0, 0, 40, 40).data, bins = {}, best = null, bestN = 0;
        for (var i = 0; i < px.length; i += 4) {
          var r = px[i], g = px[i + 1], bl = px[i + 2], mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
          if (px[i + 3] < 200 || mx - mn < 40 || mx < 45) continue; // skip transparent, grey, white and black
          var k = (r >> 4) + ',' + (g >> 4) + ',' + (bl >> 4); bins[k] = (bins[k] || 0) + 1;
          if (bins[k] > bestN) { bestN = bins[k]; best = [r, g, bl]; }
        }
        cb(best && bestN >= 8 ? '#' + best.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('') : null);
      } catch (e) { cb(null); }
    };
    im.onerror = function () { cb(null); };
    im.src = src;
  }
  function activeBrand() { return ppBrand && ppBrand !== 'off' ? ppBrand : null; }
  // Which fields the brand colour replaces in a design. Offer and bar designs wear it as the background.
  function brandValues(p, brand) {
    if (!brand) return {};
    var light = onAccent(brand) === '#111827';
    if (p.key === 'bold' || p.key === 'bar' || p.key === 'offer_bar') return { bg: brand, text: light ? '#111111' : '#ffffff', accent: light ? '#111111' : '#ffffff' };
    return { accent: brand };
  }
  function brandRow() {
    var b = activeBrand(), logo = (pp() && pp().logo_url) || ppData.store_logo;
    return '<div class="brandrow">' +
      '<span class="bl">' + (logo ? '<img src="' + esc(logo) + '" alt="">' : '<b style="background:' + esc(b || '#111') + ';color:' + onAccent(b || '#111111') + '">' + esc(initials(storeLabel())) + '</b>') + '</span>' +
      '<div class="t"><b>Your brand</b><small>' + (b ? 'Every design below uses your colour and logo.' : 'Pick your brand colour to see every design in it.') + '</small></div>' +
      '<label class="sw" title="Brand colour"><input type="color" id="brandColour" value="' + esc(b || (pp() && pp().accent) || '#111111') + '" aria-label="Brand colour"><span style="background:' + esc(b || 'conic-gradient(#e11d48,#f59e0b,#10b981,#3b82f6,#a855f7,#e11d48)') + '"></span></label>' +
      (b ? '<button type="button" class="btn sm o" id="brandOff">Original colours</button>' : '') + '</div>';
  }
  function renderGallery() {
    if (!ppBrandTried) {
      ppBrandTried = true; ppBrand = readBrand();
      if (!ppBrand) logoColour((pp() && pp().logo_url) || ppData.store_logo, function (hex) { if (hex && !ppBrand) { ppBrand = hex; renderGallery(); } });
    }
    var cur = pp(), list = ppData.presets[ppKind] || [], brand = activeBrand();
    $('popupGalleryTitle').textContent = ppKind === 'lead' ? 'Lead design' : 'Design';
    $('popupGallery').innerHTML = brandRow() + (list.length ? list.map(function (p) {
      var isCur = cur.preset === p.key, look = Object.assign({}, p.settings, brandValues(p, brand), { logo_url: cur.logo_url });
      return '<button type="button" class="thumb' + (isCur ? ' on' : '') + '" data-preset="' + esc(p.key) + '"' + (isCur ? ' aria-current="true"' : '') + ' title="' + esc(p.blurb || '') + '">' +
        '<span class="p">' + (isCur ? U.chip('In use', 'ok sm') : '') + '<span class="ppv-scope">' + popupMarkup(look, ppKind, ppData.store_logo) + '</span></span>' +
        '<span class="m"><span>' + esc(p.name) + '</span></span></button>';
    }).join('') : '<div class="muted">No designs available.</div>');
  }
  $('popupGallery').addEventListener('input', function (e) {
    if (e.target.id !== 'brandColour') return;
    ppBrand = e.target.value.toLowerCase(); writeBrand(ppBrand);
    clearTimeout(renderGallery.t); renderGallery.t = setTimeout(function () { renderGallery(); var c = $('brandColour'); if (c) c.focus(); }, 120);
  });
  function fld(label, key, type, extra) {
    extra = extra || {};
    var v = pp()[key] == null ? '' : pp()[key];
    if (type === 'select') return '<div class="field"><label>' + label + '</label><select class="input" data-pp="' + key + '">' + extra.options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(v) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>' + (extra.help ? '<div class="help">' + extra.help + '</div>' : '') + '</div>';
    if (type === 'check') return '<label class="chk"><span>' + label + '</span><span class="switch"><input type="checkbox" data-pp="' + key + '"' + (v ? ' checked' : '') + '><span></span></span></label>';
    if (type === 'range') return '<div class="field"><label>' + label + ' <b data-pp-val="' + key + '" style="color:var(--ink)">' + esc(v) + '</b></label><input type="range" data-pp="' + key + '" min="' + extra.min + '" max="' + extra.max + '" value="' + esc(v) + '"></div>';
    if (type === 'textarea') return '<div class="field"><label>' + label + '</label><textarea class="input" data-pp="' + key + '" maxlength="' + (extra.max || 160) + '" rows="2">' + esc(v) + '</textarea></div>';
    return '<div class="field"><label>' + label + (extra.opt ? ' <span>Optional</span>' : '') + '</label><input class="input" data-pp="' + key + '" maxlength="' + (extra.max || 60) + '" value="' + esc(v) + '" placeholder="' + esc(extra.ph || '') + '"></div>';
  }
  function brandField() {
    if (ppData.can_remove_branding) return fld('Show “Secured by Retner”', 'show_brand', 'check');
    return '<label class="chk"><span>Show “Secured by Retner” ' + U.chip('Starter+', 'data sm') + '</span><span class="switch"><input type="checkbox" checked disabled><span></span></span></label><p class="hint" style="margin:-4px 0 12px">Removing the Retner line is part of Starter ($9) and above. <button class="link" data-view="plan" style="font-size:12px">See plans</button></p>';
  }
  function colorsField(d) {
    return '<div class="field"><label>Colours</label><div class="pp-colors"><div><input type="color" data-pp="accent" value="' + esc(d.accent) + '" aria-label="Brand colour"><div class="help">Brand</div></div><div><input type="color" data-pp="bg" value="' + esc(d.bg) + '" aria-label="Background colour"><div class="help">Background</div></div><div><input type="color" data-pp="text" value="' + esc(d.text) + '" aria-label="Text colour"><div class="help">Text</div></div></div></div>';
  }
  function logoField(d) { return '<div class="field"><label>Logo in the popup</label><input type="hidden" id="ppLogo" value="' + esc(d.logo_url || '') + '"><div data-media-for="ppLogo" data-purpose="logo" data-max-side="512" data-hint="empty = your store logo"></div></div>'; }
  var LAYOUT_NAME = { corner: 'Corner card', center: 'Centered', topbar: 'Top bar', sheet: 'Offer sheet', glass: 'Glass' };
  var TRIGGER_NAME = { after_push: 'after the subscribe step', timer: 'after page load', second_page: 'on the 2nd page', exit_intent: 'when leaving (desktop)', icon_only: 'only from the header icon' };
  var GAME_NAME = { form: 'Sign-up form', spin: 'Spin the wheel', scratch: 'Scratch card' };
  var REWARD_TYPES = [['percent', '% off'], ['fixed', '₹ off'], ['free_shipping', 'Free shipping'], ['gift', 'Free gift'], ['none', 'No reward']];
  // Odds as a share of all slice weights, for the prize table.
  function oddsText(prizes, i) {
    var tot = (prizes || []).reduce(function (s, p) { return s + Math.max(0, Number(p.weight) || 0); }, 0);
    return tot ? Math.round((Math.max(0, Number(prizes[i].weight) || 0) / tot) * 1000) / 10 + '%' : '0%';
  }
  function prizeTable(d) {
    var rows = (d.prizes || []).map(function (p, i) {
      return '<tr><td><input class="input" data-prize="' + i + '" data-pf="label" maxlength="14" value="' + esc(p.label) + '" aria-label="Slice label"></td>' +
        '<td><select class="input" data-prize="' + i + '" data-pf="type" aria-label="Reward type">' + REWARD_TYPES.filter(function (t) { return t[0] !== 'none'; }).map(function (t) { return '<option value="' + t[0] + '"' + (p.type === t[0] ? ' selected' : '') + '>' + t[1] + '</option>'; }).join('') + '</select></td>' +
        '<td><input class="input" type="number" min="0" data-prize="' + i + '" data-pf="value" value="' + esc(p.value) + '"' + (p.type === 'free_shipping' || p.type === 'gift' ? ' disabled' : '') + ' aria-label="Value"></td>' +
        '<td><input class="input" type="number" min="0" data-prize="' + i + '" data-pf="weight" value="' + esc(p.weight) + '" aria-label="Weight"></td>' +
        '<td class="muted" data-odds="' + i + '">' + oddsText(d.prizes, i) + '</td>' +
        '<td>' + ((d.prizes || []).length > 2 ? '<button type="button" class="btn sm o" data-prize-del="' + i + '" aria-label="Remove slice">✕</button>' : '') + '</td></tr>';
    }).join('');
    return '<div class="field"><label>Wheel slices <span>2 to 8 · odds are relative weights</span></label>' +
      '<table class="tbl pp-prizes"><thead><tr><th>Label</th><th>Gives</th><th>Value</th><th>Weight</th><th>Odds</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>' +
      ((d.prizes || []).length < 8 ? '<button type="button" class="btn sm o" id="prizeAdd" style="margin-top:8px">Add a slice</button>' : '') +
      '<p class="hint">The winning slice is always picked on our server from these weights, so nobody can change it from the browser. One spin per number while the prize is valid.</p></div>';
  }
  function rewardFields(d) {
    var out = fld('Game', 'game', 'select', { options: [['form', 'Sign-up form (no game)'], ['spin', 'Spin the wheel'], ['scratch', 'Scratch card']] });
    if (d.game === 'spin') out += prizeTable(d);
    else {
      out += '<div class="grid g2" style="gap:12px">' + fld('Reward', 'reward_type', 'select', { options: REWARD_TYPES }) +
        (d.reward_type === 'percent' || d.reward_type === 'fixed' ? fld(d.reward_type === 'percent' ? 'Discount (%)' : 'Discount (₹)', 'reward_value', 'text', { max: 6 }) : '<div></div>') + '</div>';
    }
    out += fld('Codes', 'reward_mode', 'select', { options: [['unique', 'A unique single-use code for each shopper (recommended)'], ['static', 'One code for everyone']] });
    if (d.reward_mode === 'static') out += fld('Code shown after', 'reward_code', 'text', { max: 40, ph: 'WELCOME5' });
    else out += '<div class="grid g2" style="gap:12px">' + fld('Code prefix', 'reward_prefix', 'text', { max: 10, ph: 'GLOW', opt: true }) + fld('Codes per month', 'reward_monthly_budget', 'text', { max: 6 }) + '</div>' +
      fld('Backup code when the month’s codes run out', 'reward_code', 'text', { max: 40, ph: 'WELCOME5', opt: true });
    out += '<div class="grid g2" style="gap:12px">' + fld('Valid for (days)', 'reward_expiry_days', 'range', { min: 1, max: 90 }) + fld('Minimum order (₹)', 'reward_min_order', 'text', { max: 7, ph: '0' }) + '</div>';
    return out;
  }
  function consentFields(d) {
    var tpls = (ppData.consent_templates || []).map(function (t) { return [t.key, t.text]; });
    if (d.consent_template === 'custom') tpls.push(['custom', 'Your own wording (needs review)']);
    var out = fld('Consent line next to the tick box', 'consent_template', 'select', { options: tpls, help: 'Shoppers agree only to the channels this line names. The box always starts unticked; that is required by law and cannot be changed.' });
    if (d.consent_template === 'custom') {
      var pick = ppConsentPick || (d.consent_needs_review === false ? d.consent_channels || [] : []);
      out += '<div class="note warn" style="margin:0 0 12px">' + U.i('info', 16) + '<span>Your current wording (“' + esc(d.consent_text) + '”) does not name the channels. Pick one of the lines above, or tick below exactly which channels your wording covers. You cannot save until you choose.</span></div>' +
        '<fieldset class="pp-ch"><legend>Channels this wording covers <span class="muted">(required)</span></legend>' +
        [['whatsapp', 'WhatsApp'], ['sms', 'SMS'], ['email', 'Email']].map(function (c) {
          return '<label class="ck-ack"><input type="checkbox" data-pp-ch="' + c[0] + '"' + (pick.indexOf(c[0]) !== -1 ? ' checked' : '') + '><span>' + c[1] + '</span></label>';
        }).join('') + '</fieldset>';
    }
    out += fld('Number or email required to get the reward', 'required', 'check');
    var dom = (window.store && window.store.domain) || 'your-store.com';
    out += '<p class="hint">Shoppers can stop messages any time at <b>' + esc(dom) + '/apps/push/withdraw</b>. Link it from your privacy policy and email footers.</p>';
    return out;
  }
  function brandKitFields() {
    var b = ppData.brand || {};
    var sel = function (label, key, opts) { return '<div class="field"><label>' + label + '</label><select class="input" data-br="' + key + '">' + opts.map(function (o) { return '<option value="' + o[0] + '"' + (b[key] === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>'; };
    return '<p class="hint" style="margin-top:0">Shared by the subscribe popup, the lead popup and the header icon.</p>' +
      sel('Font', 'font', [['inter', 'Inter (default)'], ['store', 'Use my store’s font']]) +
      sel('Background behind glass designs', 'bg_style', [['glass', 'Blur my store page'], ['solid', 'Solid brand colour'], ['image', 'An image (set the URL below)']]) +
      (b.bg_style === 'image' ? '<div class="field"><label>Background image URL</label><input class="input" data-br="bg_image_url" maxlength="490" value="' + esc(b.bg_image_url || '') + '" placeholder="https://…"></div>' : '');
  }
  function iconFields() {
    var ic = ppData.icon || {};
    return '<label class="chk"><span>Show the quick-login icon in my store header</span><span class="switch"><input type="checkbox" data-ic="enabled"' + (ic.enabled ? ' checked' : '') + '><span></span></span></label>' +
      '<div class="field"><label>Where</label><select class="input" data-ic="placement">' + [['replace', 'Replace my theme’s account icon'], ['beside', 'Next to the cart icon'], ['floating', 'Floating button, top right']].map(function (o) { return '<option value="' + o[0] + '"' + (ic.placement === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
      '<div class="grid g2" style="gap:12px"><div class="field"><label>Icon colour</label><input type="color" data-ic="color" value="' + esc(ic.color || '#111111') + '"></div>' +
      '<div class="field"><label>Tooltip <span>Optional</span></label><input class="input" data-ic="tooltip" maxlength="40" value="' + esc(ic.tooltip || '') + '" placeholder="Your offer is waiting"></div></div>' +
      '<p class="hint">Shoppers who close the popup can always reopen it from this icon. After they leave a number it shows their initials.</p>';
  }
  var PAGES_NAME = { all: 'all pages', product: 'product pages', cart: 'cart page', product_cart: 'product + cart pages' };
  function acc(key, title, summary, body) {
    return '<details data-acc="' + key + '"><summary><b>' + title + '</b><small>' + esc(summary) + '</small>' + U.i('chev', 15) + '</summary><div class="body">' + body + '</div></details>';
  }
  function renderEditor() {
    var d = pp(), html;
    var open = {}; $('popupEditor').querySelectorAll('details[open]').forEach(function (x) { open[x.getAttribute('data-acc')] = 1; });
    if (ppKind === 'push') {
      html = '<div class="hd"><h3>Content</h3></div><div style="padding:0 24px 10px">' +
        fld('Title', 'title', 'text') + fld('Message', 'message', 'textarea') +
        '<div class="grid g2" style="gap:12px">' + fld('Allow button', 'allow_text', 'text', { max: 30 }) + fld('Dismiss button', 'later_text', 'text', { max: 20 }) + '</div>' +
        fld('Offer badge', 'badge_text', 'text', { opt: true }) + (d.layout === 'center' ? fld('Fine print under the button', 'fine_print', 'text', { max: 90 }) : '') + '</div>' +
        '<div class="acc">' +
        acc('look', 'Look', (LAYOUT_NAME[d.layout] || d.layout) + ' · ' + d.radius + ' px corners',
          fld('Layout', 'layout', 'select', { options: [['corner', 'Corner card'], ['center', 'Centered'], ['topbar', 'Top bar']] }) +
          (d.layout === 'corner' ? fld('Corner', 'position', 'select', { options: [['right', 'Bottom right'], ['left', 'Bottom left']] }) : '') + colorsField(d) +
          (d.layout !== 'topbar' ? fld('Header', 'header', 'select', { options: [['band', 'Brand colour band'], ['gradient', 'Gradient band'], ['none', 'No band']] }) : '') +
          fld('Corner roundness (px)', 'radius', 'range', { min: 0, max: 32 }) + logoField(d) + fld('Animated bell', 'show_bell', 'check') + brandField()) +
        acc('phones', 'On phones', d.hide_mobile ? 'Hidden' : (d.mobile_layout === 'topbar' ? 'Slim bar at the top' : 'Sheet from the bottom'),
          fld('Hide on mobile phones', 'hide_mobile', 'check') + '<p class="hint" style="margin-bottom:14px">Phones skip this popup; the lead popup still shows there as usual.</p>' +
          (d.hide_mobile ? '' : fld('Show it as', 'mobile_layout', 'select', { options: [['sheet', 'A sheet from the bottom'], ['topbar', 'A slim bar at the very top']] }) +
            (d.mobile_layout === 'topbar' ? fld('Text on the bar', 'mobile_text', 'text', { max: 70 }) + fld('Button on the bar', 'mobile_button', 'text', { max: 14 }) +
              '<p class="hint">The bar sits above your store’s own top bar and moves the page down while it shows. It uses the colours from Look. iPhones that still need “Add to Home Screen” get the normal sheet with the steps.</p>' : '')) ) +
        acc('timing', 'Timing', d.delay + ' s after load', fld('Show after (seconds on the page)', 'delay', 'range', { min: 0, max: 60 }) +
          '<p class="hint">To skip this popup and show the browser prompt directly, turn on “Skip the custom popup” in Settings.</p>') +
        acc('later', 'After “' + esc(d.later_text || 'Later') + '”', 'Hide for ' + d.later_days + ' ' + plural(d.later_days, 'day'), fld('“Later” hides it for (days)', 'later_days', 'range', { min: 0, max: 30 })) +
        '</div>';
    } else {
      html = (leadLocked() ? '<div class="lock-inline" style="margin:18px 18px 0"><span class="ic">' + U.i('lock', 18) + '</span><div><b>Part of Growth ($29/month)</b><p>Design and preview it here. It goes live on your storefront, and every phone number or email lands in Contacts, once you are on Growth or above.</p><button class="btn ink sm" type="button" data-unlock="lead_popup">See plans</button></div></div>' : '') +
        (d.consent_needs_review ? '<div class="note warn" style="margin:18px 18px 0">' + U.i('info', 16) + '<span><b>Check your consent line.</b> Pick a wording that names WhatsApp, SMS or email (Consent section below) so you can message these numbers.</span></div>' : '') +
        '<div class="hd"><h3>Content</h3><p>The lead is saved in Contacts even when notifications are blocked.</p></div><div style="padding:0 24px 10px">' +
        fld('Title', 'title', 'text') + fld('Message', 'message', 'textarea') +
        (d.layout === 'glass' ? '<div class="grid g2" style="gap:12px">' + fld('Card title', 'card_title', 'text', { max: 50, ph: 'Sign Up / Login', opt: true }) + fld('Card line', 'card_message', 'text', { max: 100, opt: true }) + '</div>' : '') +
        '<div class="grid g2" style="gap:12px">' + fld('Button', 'button_text', 'text', { max: 30 }) + fld('Skip link', 'skip_text', 'text', { max: 20 }) + '</div>' +
        fld('Ask for', 'collect', 'select', { options: [['phone', 'Phone number'], ['email', 'Email'], ['either', 'Phone or email']] }) + '</div>' +
        '<div class="acc">' +
        acc('reward', 'Game & reward', (GAME_NAME[d.game] || 'Sign-up form') + ' · ' + (d.reward_mode === 'unique' ? 'unique codes' : 'one code') + ' · valid ' + d.reward_expiry_days + ' ' + plural(d.reward_expiry_days, 'day'), rewardFields(d)) +
        acc('look', 'Look', (LAYOUT_NAME[d.layout] || d.layout) + ' · ' + d.radius + ' px corners',
          fld('Layout', 'layout', 'select', { options: [['glass', 'Glass (blurred page, logo, card) · new'], ['sheet', 'Offer sheet (full-screen on phones)'], ['center', 'Centered'], ['corner', 'Corner card'], ['topbar', 'Top bar']] }) +
          (d.layout === 'corner' ? fld('Corner', 'position', 'select', { options: [['right', 'Bottom right'], ['left', 'Bottom left']] }) : '') + colorsField(d) +
          fld('Corner roundness (px)', 'radius', 'range', { min: 0, max: 32 }) +
          (d.layout === 'sheet' ? fld('Top ribbon', 'ribbon_text', 'text', { max: 40, ph: 'Get up to 60% off', opt: true }) : '') + logoField(d) + brandField()) +
        acc('brand', 'Brand kit', ((ppData.brand && ppData.brand.font === 'store') ? 'Store font' : 'Inter') + ' · ' + ((ppData.brand && ppData.brand.bg_style) || 'glass') + ' background', brandKitFields()) +
        acc('timing', 'Timing', d.delay + ' s ' + (TRIGGER_NAME[d.trigger] || '') + ' · ' + (PAGES_NAME[d.pages] || 'all pages'),
          fld('Trigger', 'trigger', 'select', { options: [['after_push', 'After the subscribe step'], ['timer', 'On its own timer (after page load)'], ['second_page', 'On the 2nd page of the visit'], ['exit_intent', 'When leaving the page (desktop only)'], ['icon_only', 'Only when the header icon is tapped']], help: 'After the subscribe step = when the visitor answered, closed or skipped the subscribe popup (also works with the browser prompt). On phones, “when leaving” falls back to the timer.' }) +
          fld('Delay (seconds)', 'delay', 'range', { min: 0, max: 120 }) + fld('Pages', 'pages', 'select', { options: [['all', 'All pages'], ['product', 'Product pages'], ['cart', 'Cart page'], ['product_cart', 'Product + cart pages']] }) +
          fld('Maximum times per visitor', 'max_shows', 'range', { min: 1, max: 20 })) +
        acc('icon', 'Header icon', (ppData.icon && ppData.icon.enabled) ? 'On · ' + ppData.icon.placement : 'Off', iconFields()) +
        acc('consent', 'Consent', (d.consent_template === 'custom' ? 'Needs review' : (d.consent_channels || []).map(function (c) { return CH_NAME[c] || c; }).join(' + ')) + ' · ' + (d.country || 'IN'),
          consentFields(d) +
          fld('Default country', 'country', 'select', { options: [['IN', 'India (+91)'], ['US', 'United States (+1)'], ['GB', 'United Kingdom (+44)'], ['AE', 'UAE (+971)'], ['SG', 'Singapore (+65)'], ['AU', 'Australia (+61)']] })) +
        acc('later', 'After “' + esc(d.skip_text || 'No thanks') + '” and submit', 'Hide for ' + d.later_days + ' ' + plural(d.later_days, 'day'),
          fld('“No thanks” hides it for (days)', 'later_days', 'range', { min: 0, max: 30 }) +
          fld('Success title', 'success_title', 'text', { max: 50 }) + fld('Success message', 'success_message', 'text', { max: 120 }) + fld('Success button', 'success_button', 'text', { max: 24 })) +
        '</div>';
    }
    html += '<div class="sfoot"><button class="btn k" id="popupSave2"' + (ppDirty ? '' : ' disabled') + '>Save changes</button></div>';
    $('popupEditor').innerHTML = html;
    $('popupEditor').querySelectorAll('details').forEach(function (x) { if (open[x.getAttribute('data-acc')]) x.open = true; });
    if (window.RetnerMedia) window.RetnerMedia.attachAll($('popupEditor'));
    $('ppLogo').addEventListener('change', function () { pp().logo_url = $('ppLogo').value; markDirty(); refreshPreview(); });
    renderPreviewCol();
  }
  function renderPreviewCol() {
    $('ppPreviewCol').innerHTML = '<div class="hd flat"><h3>Live on your <em>store.</em></h3><div class="r"><div class="seg">' +
      '<button data-dev="desktop"' + (ppMobile ? '' : ' class="active"') + '>Desktop</button><button data-dev="phone"' + (ppMobile ? ' class="active"' : '') + '>Mobile</button></div></div></div>' +
      '<div id="ppPreview">' + previewHtml(pp(), ppKind, ppData.store_logo, ppMobile) + '</div>' +
      '<p class="hint" style="margin-top:10px">' + (ppKind === 'lead' ? 'Shown after the subscribe step. On phones it opens as a sheet from the bottom; the number is saved before anything else happens.' : 'On phones it opens as a sheet from the bottom, or as a slim bar at the top if you choose that under “On phones”. Allow opens the browser’s own permission prompt.') + '</p>';
  }
  function refreshPreview() { var el = $('ppPreview'); if (el) el.innerHTML = previewHtml(pp(), ppKind, ppData.store_logo, ppMobile); }
  var RERENDER = { layout: 1, collect: 1, enabled: 1, trigger: 1, game: 1, reward_mode: 1, reward_type: 1, consent_template: 1, mobile_layout: 1, hide_mobile: 1 };
  // Summary text in an accordion header that should follow the field live.
  function refreshSummaries() {
    var d = pp();
    var look = $('popupEditor').querySelector('[data-acc="look"] summary small'); if (look) look.textContent = (LAYOUT_NAME[d.layout] || d.layout) + ' · ' + d.radius + ' px corners';
    var later = $('popupEditor').querySelector('[data-acc="later"] summary small'); if (later) later.textContent = 'Hide for ' + d.later_days + ' ' + plural(d.later_days, 'day');
  }
  $('popupEditor').addEventListener('input', function (e) {
    // Brand kit and header icon live beside the two popups, not inside them.
    var br = e.target.closest('[data-br]'), ic = e.target.closest('[data-ic]'), pr = e.target.closest('[data-prize]');
    if (br) { ppData.brand = ppData.brand || {}; ppData.brand[br.getAttribute('data-br')] = br.value; markDirty(); if (br.getAttribute('data-br') === 'bg_style') renderEditor(); else refreshPreview(); return; }
    if (ic) { ppData.icon = ppData.icon || {}; ppData.icon[ic.getAttribute('data-ic')] = ic.type === 'checkbox' ? ic.checked : ic.value; markDirty(); return; }
    if (pr) {
      var i = Number(pr.getAttribute('data-prize')), f = pr.getAttribute('data-pf');
      pp().prizes[i][f] = (f === 'value' || f === 'weight') ? Number(pr.value) : pr.value;
      markDirty();
      if (f === 'type') renderEditor();
      else { (pp().prizes || []).forEach(function (p, j) { var o = $('popupEditor').querySelector('[data-odds="' + j + '"]'); if (o) o.textContent = oddsText(pp().prizes, j); }); refreshPreview(); }
      return;
    }
    var el = e.target.closest('[data-pp]'); if (!el) return;
    var key = el.getAttribute('data-pp');
    pp()[key] = el.type === 'checkbox' ? el.checked : (el.type === 'range' ? Number(el.value) : el.value);
    if (key === 'consent_template') {
      var t = (ppData.consent_templates || []).filter(function (x) { return x.key === el.value; })[0];
      if (t) { pp().consent_text = t.text; pp().consent_channels = t.channels.slice(); pp().consent_needs_review = false; ppConsentPick = null; }
    }
    var lab = $('popupEditor').querySelector('[data-pp-val="' + key + '"]'); if (lab) lab.textContent = el.value;
    markDirty(); renderFlow(); refreshSummaries();
    // A phone setting: show the phone preview, so the change is visible.
    if ((key === 'mobile_layout' || key === 'hide_mobile' || key === 'mobile_text' || key === 'mobile_button') && !ppMobile) { ppMobile = true; renderPreviewCol(); }
    if (RERENDER[key]) renderEditor(); else refreshPreview();
  });
  $('popupEditor').addEventListener('change', function (e) {
    var ch = e.target.getAttribute && e.target.getAttribute('data-pp-ch'); if (!ch) return;
    ppConsentPick = Array.prototype.slice.call($('popupEditor').querySelectorAll('[data-pp-ch]:checked')).map(function (x) { return x.getAttribute('data-pp-ch'); });
    markDirty();
  });
  $('popupEditor').addEventListener('click', function (e) {
    if (e.target.closest('#popupSave2')) return savePopup();
    if (e.target.closest('#prizeAdd')) { pp().prizes.push({ label: 'NEW', type: 'percent', value: 5, weight: 10 }); markDirty(); renderEditor(); return; }
    var del = e.target.closest('[data-prize-del]');
    if (del) { pp().prizes.splice(Number(del.getAttribute('data-prize-del')), 1); markDirty(); renderEditor(); }
  });
  $('ppPreviewCol').addEventListener('click', function (e) {
    var d = e.target.closest('[data-dev]'); if (!d) return;
    ppMobile = d.getAttribute('data-dev') === 'phone';
    $('ppPreviewCol').querySelectorAll('[data-dev]').forEach(function (b) { b.classList.toggle('active', b === d); });
    refreshPreview();
  });
  $('popupSave').addEventListener('click', savePopup);
  function savePopup() {
    if (ppKind === 'lead' && pp().consent_template === 'custom' && !(ppConsentPick === null && pp().consent_needs_review === false && (pp().consent_channels || []).length)) {
      if (!ppConsentPick || !ppConsentPick.length) {
        var acc = $('popupEditor').querySelector('details[data-acc="consent"]'); if (acc) { acc.open = true; var f = acc.querySelector('[data-pp-ch]'); if (f) f.focus(); }
        return toast('Tick which channels your consent wording covers before saving.', 'err');
      }
      pp().consent_channels = ppConsentPick.slice(); pp().consent_channels_confirmed = true;
    }
    var b = $('popupSave'); b.disabled = true; b.textContent = 'Saving…';
    var body = {}; body[ppKind] = pp();
    if (ppData.brand) body.brand = ppData.brand;
    if (ppData.icon) body.icon = ppData.icon;
    api('/my-store/popup', { method: 'POST', body: body }).then(function (r) {
      if (!r.ok || !r.data.success) { setSaved(false); if (r.data.locked) return showUpgradeModal(r.data.locked); return toast(r.data.error || 'Could not save.', 'err'); }
      ppData.push = r.data.push; ppData.lead = r.data.lead; ppDirty = false; ppData.saved = true; $('popupNotice').classList.add('hidden');
      if (r.data.brand) ppData.brand = r.data.brand;
      if (r.data.icon) ppData.icon = r.data.icon;
      renderFlow(); renderGallery(); renderEditor(); setSaved(true);
      toast('Saved. Shoppers see the change within 5 minutes.', 'ok');
    });
  }
  $('popupGallery').addEventListener('click', function (e) {
    if (e.target.closest('#brandOff')) { ppBrand = 'off'; writeBrand('off'); renderGallery(); return; }
    var b = e.target.closest('[data-preset]'); if (!b || b.disabled) return;
    var key = b.getAttribute('data-preset'), preset = (ppData.presets[ppKind] || []).filter(function (p) { return p.key === key; })[0] || { key: key };
    var bv = brandValues(preset, activeBrand());
    if (pp().preset === key && !Object.keys(bv).some(function (k) { return pp()[k] !== bv[k]; })) return; // already in use, same colours
    if (ppDirty && !window.confirm('Applying a design replaces your unsaved edits on this popup. Continue?')) return;
    b.disabled = true; b.style.opacity = '.6';
    var body = { apply_preset: { kind: ppKind, key: key } };
    var locked = ppKind === 'lead' && leadLocked();
    if (ppKind === 'lead') body.lead = { enabled: !locked };
    if (Object.keys(bv).length) body[ppKind] = Object.assign(body[ppKind] || {}, bv);
    api('/my-store/popup', { method: 'POST', body: body }).then(function (r) {
      if (!r.ok || !r.data.success) { b.disabled = false; b.style.opacity = ''; if (r.data.locked) return showUpgradeModal(r.data.locked); return toast(r.data.error || 'Could not apply.', 'err'); }
      ppData.push = r.data.push; ppData.lead = r.data.lead; ppDirty = false; ppData.saved = true; $('popupNotice').classList.add('hidden');
      if (r.data.brand) ppData.brand = r.data.brand;
      if (r.data.icon) ppData.icon = r.data.icon;
      renderFlow(); renderGallery(); renderEditor(); setSaved(true);
      if (locked) { toast('Design saved. It goes live when you move to Growth.', 'ok'); return showUpgradeModal('lead_popup'); }
      toast('Design applied' + (ppKind === 'lead' ? ' and the lead popup is on' : '') + '. Live within 5 minutes.', 'ok');
    });
  });

  // ------------------------------------------------------------ integrations & webhooks
  // Destinations get signed POSTs for the events they pick (see backend/webhooks.js).
  var WH_EVENTS = {
    'lead.captured': ['New lead', 'A shopper left a number or email in a popup. Send the coupon and ask “Yes, send me offers?”.'],
    'reward.claimed': ['Reward claimed', 'A new coupon or prize was given. Good for “your code expires soon” reminders.'],
    'lead.verified': ['Number verified', 'The shopper confirmed on WhatsApp. Start your marketing journeys from here.'],
    'consent.changed': ['Consent withdrawn', 'The shopper stopped a channel. Stop messaging them there.'],
    'browse.abandoned': ['Viewed, did not add to cart', 'Coming soon: sent when the browse-abandonment automation fires.'],
    'cart.abandoned': ['Cart abandoned', 'A cart was left without checkout.'],
    'checkout.abandoned': ['Checkout abandoned', 'Checkout started, no order.'],
    'order.placed': ['Order placed', 'Stop abandonment journeys and send a thank-you.'],
    'push.subscribed': ['Push subscribed', 'A shopper allowed notifications.'],
    'visitor.identified': ['Visitor identified', 'A visitor gave a phone or email. Carries the page they were on, the product, the pages before it, the cart and what we read from their behaviour.'],
    'visit.ended': ['Visit ended', 'A known contact left the store. Carries where they stopped, the likely reason, the pages, the product they cared about most and which message fits.'],
    'persona.detected': ['Shopper persona', 'A visit ended and we read what held the shopper back (price, delivery, trust…). Only for contacts you can message.'],
    'push.clicked': ['Push clicked', 'A contact clicked a push from a campaign, an automation or a journey.'],
  };
  // One webhook for each thing a known contact does, as it happens (backend/live-events.js).
  var WH_LIVE = {
    'page.viewed': ['Page viewed', 'Any page of the store was opened.'],
    'product.viewed': ['Product viewed', 'A product page was opened: product, price.'],
    'collection.viewed': ['Collection viewed', 'A collection page was opened.'],
    'search.performed': ['Searched', 'The shopper searched the store: the words they typed.'],
    'cart.item_added': ['Added to cart', 'A product went into the cart: product, quantity, cart value.'],
    'cart.item_removed': ['Removed from cart', 'A product was taken out of the cart.'],
    'cart.viewed': ['Cart viewed', 'The cart page was opened.'],
    'checkout.started': ['Checkout started', 'The shopper reached checkout.'],
    'checkout.contact_entered': ['Checkout: contact entered', 'Phone or email was filled in at checkout.'],
    'checkout.address_entered': ['Checkout: address entered', 'The delivery address was filled in.'],
    'checkout.payment_selected': ['Checkout: payment chosen', 'A payment method was picked.'],
    'checkout.closed': ['Checkout closed', 'The checkout window was closed without an order.'],
    'popup.shown': ['Popup shown', 'One of your popups appeared.'],
    'popup.closed': ['Popup closed', 'The shopper closed a popup.'],
    'popup.submitted': ['Popup submitted', 'The shopper filled in a popup.'],
    'push.prompted': ['Push asked', 'The allow-notifications question was shown.'],
    'customer.logged_in': ['Logged in', 'The shopper signed in to their store account.'],
    'page.engaged': ['Time on page', 'How long they stayed on a page and how far they scrolled. One per page view.'],
    'behaviour.detected': ['Micro behaviour', 'A single moment: size chart opened, reviews read, price compared, delivery checked, exit intent and more.'],
    'custom.event': ['Custom event', 'An event your theme sends with RetnerEvents.track().']
  };
  var whName = function (e) { return (WH_EVENTS[e] || WH_LIVE[e] || [e])[0]; };
  var whBox = function (k, o, ev) {
    return '<label class="wh-ev"><input type="checkbox" data-wh-ev="' + k + '"' + (o === WH_LIVE ? ' data-wh-live="1"' : '') + (ev.indexOf(k) !== -1 ? ' checked' : '') + '><span><b>' + esc(o[k][0]) + '</b><small>' + esc(o[k][1]) + '</small><code>' + k + '</code></span></label>';
  };

  var whData = null, whEditing = null;
  loaders.integrations = function () { loadRetner(); loadCheckouts(); loadWebhooks(); renderInbound(); };

  // ------------------------------------------------------------ Retner account
  // Retner → Integrations → Retner Smart Push → Setup shows a webhook address and a secret key. They are
  // pasted here; the server tests them with Retner before it keeps them.
  function rtStatus(d) {
    if (d.status === 'disabled') return U.chip('Stopped after failures', 'bad sm');
    if (d.status === 'paused') return U.chip('Paused', 'mute sm');
    if (!d.last_success_at) return U.chip('Waiting for first event', 'warn sm');
    var failing = d.last_failure_at && new Date(d.last_failure_at).getTime() > new Date(d.last_success_at).getTime();
    return failing ? U.chip('Needs attention', 'warn sm') : U.chip('Connected', 'ok sm');
  }
  function loadRetner() {
    api('/my-store/retner').then(function (r) {
      var box = $('rtCard'), d = r.data || {};
      if (!r.ok || !d.success) { box.classList.add('hidden'); box.innerHTML = ''; return; }
      box.classList.remove('hidden');
      if (d.connected) {
        box.innerHTML = '<div class="hd"><div><h3>Retner ' + rtStatus(d) + '</h3><p>New leads, shopper personas, abandoned carts, viewed products and push clicks start your Retner journeys.</p></div>' +
          '<div class="r"><button class="btn sm danger" type="button" id="rtDisconnect">Disconnect</button></div></div>' +
          '<div style="padding:0 24px 22px"><p class="hint">' + (d.last_success_at ? 'Last event delivered ' + esc(ago(d.last_success_at)) + '.' : 'No event delivered yet.') +
          (d.status === 'disabled' ? ' Retner no longer knows this connection, so events are on hold. Disconnect, then connect again with a new address and key from Retner.' : '') + '</p></div>';
        return;
      }
      box.innerHTML = '<div class="hd"><div><h3>Retner</h3><p>Start WhatsApp, SMS and email journeys in Retner from what shoppers do here: new leads, shopper personas, abandoned carts, viewed products and push clicks.</p></div>' +
        (d.get_retner_url ? '<div class="r"><a class="btn sm o" href="' + esc(d.get_retner_url) + '" target="_blank" rel="noopener">Get Retner</a></div>' : '') + '</div>' +
        '<div style="padding:0 24px 22px"><p class="hint" style="margin-bottom:14px">In <a href="' + esc(d.retner_url || 'https://app.retner.ai') + '" target="_blank" rel="noopener">Retner</a>, open Integrations and click Setup on Retner Smart Push. Copy the webhook address and the secret key from there and paste them here.</p>' +
        '<div class="grid g2" style="gap:12px"><div class="field"><label for="rtUrl">Webhook address</label><input class="input" id="rtUrl" maxlength="490" placeholder="https://…" autocomplete="off" spellcheck="false"></div>' +
        '<div class="field"><label for="rtKey">Secret key</label><input class="input" id="rtKey" maxlength="80" placeholder="whsec_…" autocomplete="off" spellcheck="false"></div></div>' +
        '<button class="btn k" type="button" id="rtEnable">Enable</button></div>';
    });
  }
  function enableRetner(b) {
    var body = { webhook_url: $('rtUrl').value.trim(), secret: $('rtKey').value.trim() };
    if (!body.webhook_url || !body.secret) return toast('Paste the webhook address and the secret key first.', 'err');
    b.disabled = true; b.textContent = 'Checking with Retner…';
    api('/my-store/retner', { method: 'POST', body: body }).then(function (r) {
      if (!r.ok || !r.data.success) { b.disabled = false; b.textContent = 'Enable'; return toast(r.data.error || 'Could not connect to Retner.', 'err'); }
      toast('Connected to Retner.', 'ok'); loadRetner();
    });
  }
  function disconnectRetner(b) {
    if (!window.confirm('Disconnect Retner? Its journeys stop getting events from this store.')) return;
    b.disabled = true;
    api('/my-store/retner', { method: 'DELETE' }).then(function (r) {
      if (!r.ok || !r.data.success) { b.disabled = false; return toast(r.data.error || 'Could not disconnect.', 'err'); }
      toast('Retner disconnected.', 'ok'); loadRetner();
    });
  }

  // ------------------------------------------------------------ checkout connectors
  // The merchant says which checkout the store uses; we give a webhook URL to paste there.
  var ckData = null, ckOpen = {};
  var CK_RESULT = { abandoned: ['Abandoned', 'warn'], started: ['Started', 'data'], contact_entered: ['Started', 'data'], completed: ['Completed', 'ok'], recovered: ['Recovered', 'ok'],
    duplicate: ['Repeat, ignored', 'mute'], no_contact: ['No phone or email', 'bad'], paused: ['Paused', 'mute'],
    test: ['Test ping', 'data'], ignored: ['Not a checkout event', 'mute'], bad_payload: ['Could not read', 'bad'] };
  var CK_EVENT = { abandoned: 'Abandoned', checkout_abandoned: 'Abandoned', started: 'Started', checkout_started: 'Started', contact_entered: 'Contact entered', completed: 'Completed', order_placed: 'Order placed', test: 'Test' };
  var CK_FIELD = { phone: 'Phone', email: 'Email', checkout_id: 'Checkout ID', total: 'Cart total', currency: 'Currency', recovery_url: 'Checkout link', items: 'Products (list)',
    event: 'Event name', cart_token: 'Shopify cart token', first_name: 'Name', last_name: 'Last name', coupon: 'Coupon', whatsapp_consent: 'WhatsApp opt-in' };
  var ckFocus = null; // selector to focus after the card re-renders
  function loadCheckouts() {
    if (!ckData) $('ckCard').innerHTML = '<div class="hd"><div><h3>Your checkout</h3><p>Loading your checkout settings…</p></div></div><div style="padding:0 24px 24px" aria-busy="true">' + U.skelRows(3) + '</div>';
    api('/my-store/checkouts/connectors').then(function (r) {
      if (!r.ok || !r.data.success) {
        $('ckCard').innerHTML = '<div class="hd"><div><h3>Your checkout</h3><p role="alert">Could not load checkout settings. Check your connection and try again.</p></div><div class="r"><button class="btn sm o" type="button" id="ckRetry">Try again</button></div></div>';
        return;
      }
      ckData = r.data; renderCheckouts();
    });
  }
  // An error counts only if nothing good arrived after it.
  function ckActiveError(c) {
    if (!c.last_error) return false;
    if (!c.last_event_at || !c.last_error_at) return true;
    return new Date(c.last_error_at).getTime() > new Date(c.last_event_at).getTime();
  }
  function ckStatus(c) {
    if (c.status === 'paused') return U.chip('Paused', 'mute sm');
    if (ckActiveError(c)) return U.chip('Needs attention', 'bad sm');
    if (!c.last_event_at) return U.chip('Waiting for first event', 'warn sm');
    return U.chip(Date.now() - new Date(c.last_event_at).getTime() < 48 * 3600e3 ? 'Receiving' : 'Quiet for 2+ days', (Date.now() - new Date(c.last_event_at).getTime() < 48 * 3600e3 ? 'ok' : 'warn') + ' sm');
  }
  function ckPicker(label) {
    var used = (ckData.connectors || []).map(function (c) { return c.provider; });
    var opts = '<option value="">Choose your checkout…</option><option value="shopify">Shopify checkout (default)</option>' +
      ckData.providers.filter(function (p) { return used.indexOf(p.id) === -1; }).map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>'; }).join('');
    return '<div class="ck-row" style="max-width:520px"><select class="input" id="ckPick" aria-label="Your checkout">' + opts + '</select><button class="btn k" type="button" id="ckConnect">' + esc(label) + '</button></div>' +
      '<div class="hint hidden" id="ckShopifyNote" style="margin-top:8px">Shopify’s own checkout is already connected through the app. Nothing to set up.</div>';
  }
  function ckConnHtml(c) {
    var url = window.location.origin + c.path, o = ckOpen[c.provider] || {};
    var fields = ['phone', 'email', 'checkout_id', 'total', 'recovery_url', 'items', 'event', 'cart_token', 'first_name', 'currency', 'coupon', 'whatsapp_consent'];
    return '<div class="ck-conn" data-ck="' + esc(c.provider) + '"><h4>' + esc(c.name) + ' ' + ckStatus(c) + '</h4>' +
      '<div class="field"><label>Webhook URL — paste this in ' + esc(c.name) + '</label><div class="ck-row"><code class="wh-code">' + esc(url) + '</code><button class="btn sm o" type="button" data-ck-copy="' + esc(url) + '">Copy</button></div></div>' +
      '<div class="field"><label>Key <small class="muted">(only if ' + esc(c.name) + ' asks for an API key or header)</small></label><div class="ck-row"><code class="wh-code">' + esc(c.key) + '</code><button class="btn sm o" type="button" data-ck-copy="' + esc(c.key) + '">Copy</button></div></div>' +
      '<p class="ck-steps"><b>Where to paste it:</b> ' + esc(c.steps) + '</p>' +
      (c.provider === 'gokwik' ? '<p class="hint">Also ask GoKwik to turn on <b>Shopify Analytics</b> for your store. Then we see each checkout step (phone, address, payment) as it happens.</p>' : '') +
      ckChecksHtml(c) + ckAudHtml(c) +
      (ckActiveError(c) ? '<div class="note" style="margin-top:10px" role="status">' + U.i('info', 16) + '<div>' + esc(c.last_error) + ' <span class="muted">' + esc(ago(c.last_error_at)) + '</span></div></div>' : '') +
      '<p class="hint" style="margin-top:10px">' + (c.last_event_at ? 'Last event ' + esc(ago(c.last_event_at)) + ' · ' + num(c.events_count) + ' received' : 'Nothing received yet. Once you paste the URL, abandoned checkouts show up here within minutes.') + '</p>' +
      '<div class="wh-acts" style="justify-content:flex-start;max-width:none;margin:10px 0 0"><button class="btn sm o" type="button" aria-expanded="' + (o.log ? 'true' : 'false') + '" data-ck-log="' + esc(c.provider) + '">' + (o.log ? 'Hide recent events' : 'Recent events') + '</button> <button class="btn sm o" type="button" aria-expanded="' + (o.map ? 'true' : 'false') + '" data-ck-map="' + esc(c.provider) + '">' + (o.map ? 'Hide field mapping' : 'Field mapping') + '</button> ' +
      '<button class="btn sm o" type="button" data-ck-toggle="' + esc(c.provider) + '">' + (c.status === 'paused' ? 'Resume' : 'Pause') + '</button> <button class="btn sm o" type="button" data-ck-rotate="' + esc(c.provider) + '">New URL</button> <button class="btn sm danger" type="button" data-ck-del="' + esc(c.provider) + '">Disconnect</button></div>' +
      (o.map ? '<div style="margin-top:14px"><p class="hint">We find these fields on our own. If one comes out wrong in Recent events, type where it sits in the payload, with dots: <code>customer.phone</code>, <code>cart.items</code>. Leave blank for automatic.</p><div class="ck-map">' +
        fields.map(function (f) { var fid = 'ckf-' + esc(c.provider) + '-' + f; return '<div class="field" style="margin:0"><label for="' + fid + '">' + esc(CK_FIELD[f]) + '</label><input class="input" id="' + fid + '" data-ck-field="' + f + '" placeholder="automatic" value="' + esc((c.mapping || {})[f] || '') + '"></div>'; }).join('') +
        '</div><div style="margin-top:10px"><button class="btn k sm" type="button" data-ck-save="' + esc(c.provider) + '">Save mapping</button></div></div>' : '') +
      (o.log ? '<div class="ck-log" id="ckLog-' + esc(c.provider) + '" style="margin-top:14px"><div class="muted">Loading…</div></div>' : '') + '</div>';
  }
  // Is this connector doing its job? Shown under the URL.
  function ckChecksHtml(c) {
    var k = c.checks || {}, rows = [];
    var row = function (ok, text) { return '<li class="ck-check ' + (ok ? 'ok' : 'warn') + '">' + U.i(ok ? 'check' : 'info', 14) + '<span>' + text + '</span></li>'; };
    rows.push(k.first_event ? row(true, 'Receiving events from ' + esc(c.name)) : row(false, 'No event from ' + esc(c.name) + ' yet'));
    rows.push(k.destination ? row(true, 'Abandoned checkouts go to your recovery flow') : row(false, 'No destination gets <b>Checkout abandoned</b> yet. Add one under Destinations below, or no message goes out.'));
    if (k.browser_seen_at) rows.push(row(true, 'Checkout steps seen on your store ' + esc(ago(k.browser_seen_at))));
    if (k.silent) rows.push(row(false, k.missed >= 3
      ? num(k.missed) + ' checkouts were left on your store but ' + esc(c.name) + ' did not report them. Check that the URL is saved in ' + esc(c.name) + '.'
      : 'Connected over a day ago and nothing came. Check that the URL is saved in ' + esc(c.name) + '.'));
    return '<ul class="ck-checks">' + rows.join('') + '</ul>';
  }
  // Last 30 days per checkout: abandoned, messaged, bought after our message.
  function ckReportHtml() {
    var r = ckData.report || {}, list = r.providers || [];
    if (!list.length) return '';
    var cell = function (label, v) { return '<td class="r"><small class="ck-lbl">' + label + '</small>' + v + '</td>'; };
    return '<div class="ck-report"><b>Last ' + num(r.days || 30) + ' days</b><table class="tbl" style="margin-top:8px"><thead><tr><th scope="col">Checkout</th><th scope="col" class="r">Abandoned</th><th scope="col" class="r">Messaged</th><th scope="col" class="r">Bought after message</th><th scope="col" class="r">Recovered revenue</th></tr></thead><tbody>' +
      list.map(function (p) {
        return '<tr><td class="ck-name">' + esc(p.name || srcName(p.provider)) + (p.source === 'browser' ? ' <span class="muted">(seen on your store)</span>' : '') + '</td>' +
          cell('Abandoned', num(p.abandoned)) + cell('Messaged', num(p.messaged)) + cell('Bought after message', num(p.recovered_after_message)) + cell('Recovered revenue', money(p.revenue, p.currency || 'INR')) + '</tr>';
      }).join('') + '</tbody></table></div>';
  }
  var CK_AUD = [
    ['consented', 'Only contacts who agreed to messages', 'Recommended. Includes shoppers who ticked WhatsApp opt-in at checkout.'],
    ['everyone', 'Everyone who left a phone or email', 'Their phone and email reach your recovery flows even without consent. You confirm you have a lawful basis to message them.'],
    ['off', 'Nobody, only track', 'Pick this if your checkout already sends its own recovery messages, so shoppers are not messaged twice.']
  ];
  var CK_ACK_TEXT = 'I confirm these shoppers agreed to be contacted under my own lawful basis. Abandoned-cart WhatsApp messages are marketing messages and need opt-in, and I am responsible for them.';
  function ckAudHtml(c) {
    var saved = c.audience || 'consented', o = ckOpen[c.provider] || {}, cur = o.aud || saved, pv = esc(c.provider);
    var dirty = cur !== saved, needAck = dirty && cur === 'everyone';
    return '<fieldset class="ck-aud" data-ck-audbox="' + pv + '"><legend>Who gets abandoned checkout messages?</legend>' + CK_AUD.map(function (a) {
      var id = 'ckAud-' + pv + '-' + a[0];
      return '<label class="ck-aud-opt' + (a[0] === cur ? ' on' : '') + '" for="' + id + '"><input type="radio" id="' + id + '" name="ckAud-' + pv + '" value="' + a[0] + '" data-ck-aud="' + pv + '"' + (a[0] === cur ? ' checked' : '') + '>' +
        '<span><span class="ck-aud-t">' + esc(a[1]) + '</span><span class="muted">' + esc(a[0] === 'off' ? a[2].replace('your checkout', c.name) : a[2]) + '</span></span></label>';
    }).join('') +
      (saved === 'everyone' && c.audience_ack_at && !dirty ? '<p class="hint" style="margin:2px 0 0">' + U.i('check', 14) + ' Confirmed on ' + esc(dateShort(c.audience_ack_at)) + '</p>' : '') +
      '<div class="ck-aud-ack' + (needAck ? '' : ' hidden') + '"><label class="ck-ack"><input type="checkbox" data-ck-ack="' + pv + '"' + (o.ack ? ' checked' : '') + '><span>' + esc(CK_ACK_TEXT) + '</span></label></div>' +
      '<div class="ck-aud-save' + (dirty ? '' : ' hidden') + '"><button class="btn k sm" type="button" data-ck-audsave="' + pv + '"' + (needAck && !o.ack ? ' disabled' : '') + '>Save</button> <button class="btn sm o" type="button" data-ck-audcancel="' + pv + '">Cancel</button>' +
      '<small class="muted">' + (needAck && !o.ack ? 'Tick the box to confirm before saving.' : 'Not saved yet.') + '</small></div>' +
      '</fieldset>';
  }
  // Update the audience block in place, so focus stays on the radio the merchant is on.
  function ckAudRefresh(provider) {
    var box = document.querySelector('[data-ck-audbox="' + provider + '"]'); if (!box) return;
    var c = (ckData.connectors || []).filter(function (x) { return x.provider === provider; })[0]; if (!c) return;
    var o = ckOpen[provider] || {}, saved = c.audience || 'consented', cur = o.aud || saved, dirty = cur !== saved, needAck = dirty && cur === 'everyone';
    box.querySelectorAll('.ck-aud-opt').forEach(function (l) { var i = l.querySelector('input'); l.classList.toggle('on', i.value === cur); });
    box.querySelector('.ck-aud-ack').classList.toggle('hidden', !needAck);
    var sv = box.querySelector('.ck-aud-save'); sv.classList.toggle('hidden', !dirty);
    sv.querySelector('[data-ck-audsave]').disabled = needAck && !o.ack;
    sv.querySelector('small').textContent = needAck && !o.ack ? 'Tick the box to confirm before saving.' : 'Not saved yet.';
    var hint = box.querySelector('p.hint'); if (hint) hint.classList.toggle('hidden', dirty);
  }
  function renderCheckouts() {
    var list = ckData.connectors || [];
    $('ckCard').innerHTML = '<div class="hd"><div><h3>Your checkout</h3><p>Using GoKwik, Shopflo or another checkout? Tell us which one and paste the URL we give you in its dashboard. Abandoned checkouts then reach your contacts and recovery flows.</p></div></div>' +
      ckReportHtml() +
      (list.length ? list.map(ckConnHtml).join('') + '<div style="padding:0 24px 22px"><details><summary class="muted" style="cursor:pointer">Use another checkout too</summary><div style="margin-top:10px">' + ckPicker('Connect') + '</div></details></div>'
        : '<div style="padding:0 24px 24px">' + ckPicker('Get webhook URL') + '</div>');
    list.forEach(function (c) { if ((ckOpen[c.provider] || {}).log) loadCkLog(c.provider); });
    if (ckFocus) { var f = $('ckCard').querySelector(ckFocus); ckFocus = null; if (f) f.focus(); }
  }
  function loadCkLog(provider) {
    api('/my-store/checkouts/connectors/' + provider + '/log?limit=20').then(function (r) {
      var box = document.getElementById('ckLog-' + provider); if (!box) return;
      var rows = (r.ok && r.data.events) || [];
      box.innerHTML = '<table class="tbl ck-logt"><thead><tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">Checkout ID</th><th scope="col">Contact</th><th scope="col">Cart</th><th scope="col">Result</th><th scope="col"><span class="sr-only">Payload</span></th></tr></thead><tbody>' +
        (rows.map(function (x) {
          var res = CK_RESULT[x.result] || [String(x.result || '').replace(/_/g, ' '), 'data'];
          var ev = x.event || x.event_name || x.type || '';
          return '<tr><td>' + esc(ago(x.received_at)) + '</td><td>' + (ev ? esc(CK_EVENT[ev] || String(ev).replace(/_/g, ' ')) : '<span class="muted">—</span>') + '</td>' +
            '<td class="ck-id">' + (x.checkout_id ? '<code>' + esc(String(x.checkout_id).slice(0, 24)) + '</code>' : '<span class="muted">—</span>') + '</td>' +
            '<td>' + esc(x.phone || x.email || '—') + '</td><td>' + (x.total != null ? money(x.total, x.currency || 'INR') : '—') + '</td><td>' + U.chip(esc(res[0]), res[1] + ' sm') + '</td>' +
            '<td class="r">' + (x.payload ? '<button class="btn sm o" type="button" aria-expanded="false" aria-controls="ckRaw-' + x.id + '" data-ck-raw="' + x.id + '">Payload</button>' : '') + '</td></tr>' +
            (x.payload ? '<tr class="hidden" id="ckRaw-' + x.id + '"><td colspan="7"><pre class="ck-pre">' + esc(JSON.stringify(x.payload, null, 2)) + '</pre></td></tr>' : '');
        }).join('') || '<tr><td colspan="7" class="muted">Nothing received yet.</td></tr>') + '</tbody></table>' +
        (r.data && r.data.contacts_unlocked === false ? '<p class="hint" style="margin-top:8px">Phone numbers are partly hidden and payloads are not shown on your plan.</p>' : '');
    });
  }
  $('ckCard').addEventListener('change', function (e) {
    if (e.target.id === 'ckPick') $('ckShopifyNote').classList.toggle('hidden', e.target.value !== 'shopify');
    // Choosing an audience never saves on its own (arrow keys move the choice); the Save button does.
    var pa = e.target.getAttribute && e.target.getAttribute('data-ck-aud');
    if (pa) { ckOpen[pa] = Object.assign({}, ckOpen[pa], { aud: e.target.value, ack: false }); var ab = e.target.closest('[data-ck-audbox]'); if (ab) { var ac = ab.querySelector('[data-ck-ack]'); if (ac) ac.checked = false; } ckAudRefresh(pa); return; }
    var pk = e.target.getAttribute && e.target.getAttribute('data-ck-ack');
    if (pk) { ckOpen[pk] = Object.assign({}, ckOpen[pk], { ack: e.target.checked }); ckAudRefresh(pk); }
  });
  $('ckCard').addEventListener('click', function (e) {
    var t = e.target, b;
    if (t.closest('#ckConnect')) {
      var p = $('ckPick').value;
      if (!p) return toast('Choose your checkout first.', 'err');
      if (p === 'shopify') { $('ckShopifyNote').classList.remove('hidden'); return; }
      api('/my-store/checkouts/connectors', { method: 'POST', body: { provider: p } }).then(function (r) {
        if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not connect.', 'err');
        toast('URL ready. Copy it into ' + r.data.connector.name + '.', 'ok'); loadCheckouts();
      });
      return;
    }
    if ((b = t.closest('[data-ck-copy]'))) { try { navigator.clipboard.writeText(b.getAttribute('data-ck-copy')); toast('Copied.', 'ok'); } catch (err) { /* ignore */ } return; }
    if ((b = t.closest('[data-ck-log]'))) { var pl = b.getAttribute('data-ck-log'); ckOpen[pl] = Object.assign({}, ckOpen[pl], { log: !(ckOpen[pl] || {}).log }); renderCheckouts(); return; }
    if ((b = t.closest('[data-ck-map]'))) { var pm = b.getAttribute('data-ck-map'); ckOpen[pm] = Object.assign({}, ckOpen[pm], { map: !(ckOpen[pm] || {}).map }); renderCheckouts(); return; }
    if ((b = t.closest('[data-ck-raw]'))) { var row = document.getElementById('ckRaw-' + b.getAttribute('data-ck-raw')); if (row) { row.classList.toggle('hidden'); b.setAttribute('aria-expanded', row.classList.contains('hidden') ? 'false' : 'true'); } return; }
    if (t.closest('#ckRetry')) { loadCheckouts(); return; }
    if ((b = t.closest('[data-ck-audcancel]'))) { var pc = b.getAttribute('data-ck-audcancel'); ckOpen[pc] = Object.assign({}, ckOpen[pc], { aud: null, ack: false }); ckAudRefresh(pc); var cc = (ckData.connectors || []).filter(function (x) { return x.provider === pc; })[0]; var ci = document.getElementById('ckAud-' + pc + '-' + ((cc && cc.audience) || 'consented')); if (ci) { ci.checked = true; ci.focus(); } return; }
    if ((b = t.closest('[data-ck-audsave]'))) {
      var pa = b.getAttribute('data-ck-audsave'), oa = ckOpen[pa] || {}, aud = oa.aud;
      if (!aud) return;
      var body = { audience: aud }; if (aud === 'everyone') { if (!oa.ack) return toast('Tick the box to confirm first.', 'err'); body.acknowledged = true; }
      b.disabled = true; b.textContent = 'Saving…';
      api('/my-store/checkouts/connectors/' + pa, { method: 'PATCH', body: body }).then(function (r) {
        if (!r.ok || !r.data.success) { b.disabled = false; b.textContent = 'Save'; return toast((r.data && r.data.error) || 'Could not save.', 'err'); }
        ckOpen[pa] = Object.assign({}, ckOpen[pa], { aud: null, ack: false });
        ckFocus = '#ckAud-' + pa + '-' + aud;
        toast('Saved.', 'ok'); loadCheckouts();
      });
      return;
    }
    if ((b = t.closest('[data-ck-save]'))) {
      var ps = b.getAttribute('data-ck-save'), mapping = {};
      b.closest('.ck-conn').querySelectorAll('[data-ck-field]').forEach(function (i) { if (i.value.trim()) mapping[i.getAttribute('data-ck-field')] = i.value.trim(); });
      api('/my-store/checkouts/connectors/' + ps, { method: 'PATCH', body: { mapping: mapping } }).then(function (r) {
        if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not save.', 'err');
        toast('Saved. The next event uses this mapping.', 'ok'); loadCheckouts();
      });
      return;
    }
    if ((b = t.closest('[data-ck-toggle]'))) {
      var pt = b.getAttribute('data-ck-toggle'), c = (ckData.connectors || []).filter(function (x) { return x.provider === pt; })[0];
      api('/my-store/checkouts/connectors/' + pt, { method: 'PATCH', body: { status: c && c.status === 'paused' ? 'active' : 'paused' } }).then(function (r) { if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not save.', 'err'); loadCheckouts(); });
      return;
    }
    if ((b = t.closest('[data-ck-rotate]'))) {
      if (!window.confirm('Make a new URL? The old one stops working, so paste the new one in your checkout right away.')) return;
      api('/my-store/checkouts/connectors/' + b.getAttribute('data-ck-rotate') + '/rotate', { method: 'POST' }).then(function (r) { if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not change the URL.', 'err'); toast('New URL ready. Paste it in your checkout.', 'ok'); loadCheckouts(); });
      return;
    }
    if ((b = t.closest('[data-ck-del]'))) {
      if (!window.confirm('Disconnect this checkout? Its URL stops working. Checkouts already received stay.')) return;
      api('/my-store/checkouts/connectors/' + b.getAttribute('data-ck-del'), { method: 'DELETE' }).then(function (r) { if (!r.ok) return toast('Could not disconnect.', 'err'); loadCheckouts(); });
    }
  });
  function loadWebhooks() {
    api('/my-store/webhooks').then(function (r) {
      if (!r.ok || !r.data.success) { $('whList').innerHTML = '<div style="padding:24px" class="muted">' + esc(r.data.error || 'Could not load webhooks.') + '</div>'; return; }
      whData = r.data; renderWhList();
    });
  }
  function whStatus(d) {
    if (d.status === 'active') return d.consecutive_failures ? U.chip('Failing (' + d.consecutive_failures + ')', 'warn sm') : U.chip('Active', 'ok sm');
    if (d.status === 'paused') return U.chip('Paused', 'mute sm');
    return U.chip('Disabled after failures', 'bad sm');
  }
  function renderWhList() {
    var list = whData.destinations || [];
    var rows = list.map(function (d) {
      return '<tr><td><b>' + esc(d.name) + '</b><br><small class="muted">' + esc(d.url) + '</small></td>' +
        '<td>' + d.events.filter(function (e) { return !WH_LIVE[e]; }).map(function (e) { return U.chip(esc(whName(e)), 'data sm'); }).join(' ') +
          (function (n) { return n ? ' ' + U.chip(n + ' live event' + (n === 1 ? '' : 's'), 'ok sm') : ''; })(d.events.filter(function (e) { return WH_LIVE[e]; }).length) + '</td>' +
        '<td>' + whStatus(d) + (d.send_pii ? '' : '<br><small class="muted">No phone or email</small>') + '</td>' +
        '<td>' + (d.last_success_at ? esc(ago(d.last_success_at)) : '<span class="muted">Never</span>') + '</td>' +
        '<td class="r"><div class="wh-acts"><button class="btn sm o" data-wh-test="' + d.id + '">Send test</button> <button class="btn sm o" data-wh-log="' + d.id + '">Log</button> ' +
        '<button class="btn sm o" data-wh-edit="' + d.id + '">Edit</button> <button class="btn sm o" data-wh-toggle="' + d.id + '">' + (d.status === 'active' ? 'Pause' : 'Resume') + '</button> ' +
        '<button class="btn sm o" data-wh-rotate="' + d.id + '">New secret</button> <button class="btn sm danger" data-wh-del="' + d.id + '">Delete</button></div></td></tr>';
    }).join('');
    $('whList').innerHTML = '<div class="hd"><div><h3>Destinations</h3><p>Up to 10. Each gets the events you tick, signed with its own secret.</p></div></div>' +
      (list.length ? '<table class="tbl"><thead><tr><th>Destination</th><th>Events</th><th>Status</th><th>Last delivered</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>'
        : '<div style="padding:8px 24px 24px">' + U.empty('plane', 'No destinations yet', 'Add your WhatsApp or SMS platform’s webhook URL to start journeys when a shopper leaves a number.', '<button class="btn k sm" type="button" data-wh-new="1">Add destination</button>') + '</div>');
  }
  function openWhForm(d) {
    whEditing = d || null;
    var ev = d ? d.events : ['lead.captured', 'lead.verified', 'consent.changed'];
    var box = $('whForm'); box.classList.remove('hidden');
    box.innerHTML = '<div class="hd"><div><h3>' + (d ? 'Edit destination' : 'Add a destination') + '</h3><p>We POST JSON to this URL and retry for 24 hours if it fails.</p></div><div class="r"><button class="btn sm o" type="button" id="whCancel">Cancel</button></div></div>' +
      '<div style="padding:0 24px 20px">' +
      '<div class="grid g2" style="gap:12px"><div class="field"><label>Name</label><input class="input" id="whName" maxlength="60" value="' + esc(d ? d.name : 'Retner WhatsApp') + '"></div>' +
      '<div class="field"><label>Type</label><select class="input" id="whPreset"><option value="retner"' + (!d || d.preset === 'retner' ? ' selected' : '') + '>Retner WhatsApp / SMS / email</option><option value="custom"' + (d && d.preset === 'custom' ? ' selected' : '') + '>Another platform (custom URL)</option></select></div></div>' +
      '<div class="field"><label>Webhook URL</label><input class="input" id="whUrl" maxlength="490" placeholder="https://…" value="' + esc(d ? d.url : '') + '"><div class="help">Public https only.</div></div>' +
      '<div class="field"><label>Events</label><div class="wh-events">' + Object.keys(WH_EVENTS).map(function (k) { return whBox(k, WH_EVENTS, ev); }).join('') + '</div></div>' +
      '<div class="field"><div class="wh-live-hd"><label>Live events</label><button class="btn sm o" type="button" id="whLiveAll">Tick all</button></div>' +
      '<div class="help" style="margin:0 0 8px">One webhook for each thing a known contact does on the store, sent as it happens, so the other platform can start its own journeys. Only for contacts who agreed to be messaged. A visitor who is still anonymous is not sent; when they give their details, “Visitor identified” carries what they did before.</div>' +
      '<div class="wh-events">' + Object.keys(WH_LIVE).map(function (k) { return whBox(k, WH_LIVE, ev); }).join('') + '</div></div>' +
      '<label class="chk"><span>Include phone and email <small class="muted">(only for channels the shopper agreed to)</small></span><span class="switch"><input type="checkbox" id="whPii"' + (!d || d.send_pii ? ' checked' : '') + '><span></span></span></label>' +
      '<div style="margin-top:14px"><button class="btn k" type="button" id="whSave">' + (d ? 'Save' : 'Add destination') + '</button></div></div>';
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function showSecret(d, why) {
    var n = $('whSecret'); n.classList.remove('hidden');
    n.innerHTML = U.i('lock', 16) + '<div><b>' + esc(why) + ' Copy the signing secret now; it is shown only once.</b><div style="margin-top:6px"><code id="whSecretVal">' + esc(d.secret) + '</code> <button class="btn sm o" type="button" id="whCopy">Copy</button> <button class="btn sm o" type="button" id="whSecretHide">Done</button></div>' +
      '<small class="muted">Your platform uses it to check the X-Retner-Signature header on every request.</small></div>';
  }
  function saveWh() {
    var events = []; $('whForm').querySelectorAll('[data-wh-ev]').forEach(function (c) { if (c.checked) events.push(c.getAttribute('data-wh-ev')); });
    var body = { name: $('whName').value, url: $('whUrl').value, preset: $('whPreset').value, events: events, send_pii: $('whPii').checked };
    var b = $('whSave'); b.disabled = true;
    var req = whEditing ? api('/my-store/webhooks/' + whEditing.id, { method: 'PATCH', body: body }) : api('/my-store/webhooks', { method: 'POST', body: body });
    req.then(function (r) {
      b.disabled = false;
      if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not save.', 'err');
      $('whForm').classList.add('hidden');
      if (!whEditing) showSecret(r.data.destination, 'Destination added.');
      toast(whEditing ? 'Saved.' : 'Destination added. Send a test to check it.', 'ok');
      whEditing = null; loadWebhooks();
    });
  }
  function whById(id) { return ((whData && whData.destinations) || []).filter(function (d) { return d.id === id; })[0]; }
  function openWhLog(id) {
    var d = whById(id), box = $('whLog'); box.classList.remove('hidden');
    box.innerHTML = '<div style="padding:24px">' + U.skelRows(3) + '</div>';
    api('/my-store/webhooks/' + id + '/deliveries?limit=50').then(function (r) {
      var rows = (r.ok && r.data.deliveries) || [];
      var tone = { delivered: 'ok', pending: 'data', dead: 'bad', cancelled: 'mute' };
      box.innerHTML = '<div class="hd"><div><h3>Delivery log · ' + esc(d ? d.name : '') + '</h3><p>Last 50 events. Failed deliveries retry after 1 min, 5 min, 30 min, 2 h, 6 h and 24 h.</p></div><div class="r"><button class="btn sm o" type="button" id="whLogClose">Close</button></div></div>' +
        '<table class="tbl"><thead><tr><th>When</th><th>Event</th><th>Status</th><th>Response</th><th>Tries</th><th></th></tr></thead><tbody>' +
        (rows.map(function (x) {
          return '<tr><td>' + esc(ago(x.created_at)) + '</td><td><code>' + esc(x.type) + '</code></td><td>' + U.chip(esc(x.status), (tone[x.status] || 'data') + ' sm') + '</td>' +
            '<td>' + (x.last_http_status ? 'HTTP ' + x.last_http_status : '') + (x.last_error && !x.last_http_status ? esc(x.last_error) : '') + (x.last_duration_ms ? ' <span class="muted">· ' + x.last_duration_ms + ' ms</span>' : '') + '</td>' +
            '<td>' + x.attempts + '</td><td class="r">' + (x.status === 'dead' || x.status === 'delivered' ? '<button class="btn sm o" data-wh-replay="' + x.id + '">Send again</button>' : '') + '</td></tr>';
        }).join('') || '<tr><td colspan="6" class="muted">Nothing sent yet.</td></tr>') + '</tbody></table>';
    });
  }
  function renderInbound() {
    var url = window.location.origin + '/webhooks/inbound/consent';
    $('whInbound').innerHTML = '<div class="hd"><div><h3>Consent back from your platform</h3><p>When a shopper taps “Yes” on WhatsApp, or sends STOP, tell us so both systems agree.</p></div></div>' +
      '<div style="padding:0 24px 22px"><div class="field"><label>Endpoint</label><code class="wh-code">POST ' + esc(url) + '</code></div>' +
      '<div class="field"><label>Headers</label><code class="wh-code">X-Retner-Shop: ' + esc(window.store.id) + '<br>X-Retner-Destination: &lt;destination id&gt;<br>X-Retner-Signature: t=&lt;unix time&gt;,v1=&lt;HMAC-SHA256(secret, t + "." + body)&gt;</code></div>' +
      '<div class="field"><label>Body</label><code class="wh-code">{ "phone": "+919876543210", "channels": ["whatsapp"], "status": "granted" | "withdrawn", "source": "whatsapp_double_opt_in", "text": "Haan, bhejo" }</code></div>' +
      '<p class="hint">“granted” marks the number verified and sends <code>lead.verified</code> to your destinations. “withdrawn” stops that channel and sends <code>consent.changed</code>.</p></div>';
  }
  $('whAddBtn').addEventListener('click', function () { openWhForm(null); });
  $('view-integrations').addEventListener('click', function (e) {
    var t = e.target;
    if (t.closest('#rtEnable')) return enableRetner(t.closest('#rtEnable'));
    if (t.closest('#rtDisconnect')) return disconnectRetner(t.closest('#rtDisconnect'));
    if (t.closest('[data-wh-new]')) return openWhForm(null);
    if (t.closest('#whCancel')) { $('whForm').classList.add('hidden'); whEditing = null; return; }
    if (t.closest('#whLiveAll')) {
      var lv = $('whForm').querySelectorAll('[data-wh-live]'), allOn = true;
      lv.forEach(function (c) { if (!c.checked) allOn = false; });
      lv.forEach(function (c) { c.checked = !allOn; });
      t.closest('#whLiveAll').textContent = allOn ? 'Tick all' : 'Clear all';
      return;
    }
    if (t.closest('#whSave')) return saveWh();
    if (t.closest('#whSecretHide')) { $('whSecret').classList.add('hidden'); $('whSecret').innerHTML = ''; return; }
    if (t.closest('#whCopy')) { try { navigator.clipboard.writeText($('whSecretVal').textContent); toast('Copied.', 'ok'); } catch (err) { /* ignore */ } return; }
    if (t.closest('#whLogClose')) { $('whLog').classList.add('hidden'); return; }
    var b;
    if ((b = t.closest('[data-wh-edit]'))) return openWhForm(whById(Number(b.getAttribute('data-wh-edit'))));
    if ((b = t.closest('[data-wh-log]'))) return openWhLog(Number(b.getAttribute('data-wh-log')));
    if ((b = t.closest('[data-wh-test]'))) {
      b.disabled = true; b.textContent = 'Sending…';
      api('/my-store/webhooks/' + b.getAttribute('data-wh-test') + '/test', { method: 'POST' }).then(function (r) {
        b.disabled = false; b.textContent = 'Send test';
        var ok = r.ok && r.data.success && r.data.delivery && r.data.delivery.sent > 0;
        toast(ok ? 'Test delivered.' : 'Test not delivered yet. Open the log to see the response.', ok ? 'ok' : 'err');
        loadWebhooks();
      });
      return;
    }
    if ((b = t.closest('[data-wh-toggle]'))) {
      var d = whById(Number(b.getAttribute('data-wh-toggle')));
      api('/my-store/webhooks/' + d.id, { method: 'PATCH', body: { status: d.status === 'active' ? 'paused' : 'active' } }).then(function (r) { if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not save.', 'err'); loadWebhooks(); });
      return;
    }
    if ((b = t.closest('[data-wh-rotate]'))) {
      if (!window.confirm('Make a new signing secret? Requests signed with the old one will fail until your platform uses the new one.')) return;
      api('/my-store/webhooks/' + b.getAttribute('data-wh-rotate') + '/rotate', { method: 'POST' }).then(function (r) { if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not rotate.', 'err'); showSecret(r.data.destination, 'New secret created.'); loadWebhooks(); });
      return;
    }
    if ((b = t.closest('[data-wh-del]'))) {
      if (!window.confirm('Delete this destination? Pending deliveries to it are cancelled.')) return;
      api('/my-store/webhooks/' + b.getAttribute('data-wh-del'), { method: 'DELETE' }).then(function (r) { if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not delete.', 'err'); $('whLog').classList.add('hidden'); loadWebhooks(); });
      return;
    }
    if ((b = t.closest('[data-wh-replay]'))) {
      api('/my-store/webhooks/deliveries/' + b.getAttribute('data-wh-replay') + '/replay', { method: 'POST' }).then(function (r) { toast(r.ok && r.data.queued ? 'Queued. It goes out within 5 minutes.' : 'Could not queue it.', r.ok && r.data.queued ? 'ok' : 'err'); });
    }
  });

  // ------------------------------------------------------------ ideas feed (bell popover)
  var ideasItems = [], ideasThemeUrl = '';
  function tipEvent(id, kind, surface) { api('/my-store/tips/' + id + '/event', { method: 'POST', body: { kind: kind, surface: surface || current } }); }
  function loadTipLine() {
    api('/my-store/tips?surface=loading').then(function (r) {
      var t = r.ok && r.data.success && r.data.items && r.data.items[0];
      if (!t) return;
      $('homeTipLine').innerHTML = '<b>Did you know?</b> ' + esc(t.title) + ' <span class="muted">' + esc(t.body) + '</span>';
      $('homeTipLine').classList.remove('hidden');
      tipEvent(t.id, 'shown', 'loading');
    });
  }
  var KIND_LABEL = { onboarding: 'Set-up step', template: 'Ready template', tip: 'Writing tip', feature: 'Feature', idea: 'Idea', season: 'Seasonal', coming_soon: 'Coming soon' };
  function loadIdeas(more) {
    api('/my-store/tips?surface=home&n=' + (more ? 6 : 3)).then(function (r) {
      if (!r.ok || !r.data.success) { $('ideasList').innerHTML = '<div class="tipline muted">Ideas could not be loaded.</div>'; return; }
      ideasItems = r.data.items || []; ideasThemeUrl = r.data.theme_url || '';
      $('ideasSub').textContent = r.data.day !== null && r.data.day <= 3 ? 'Your first days: do these in order.' : 'Ideas for you — fresh every day. Tap one to try it.';
      $('ideasList').innerHTML = ideasItems.length ? ideasItems.map(function (t) {
        return '<div class="idea ' + esc(t.kind) + '" data-idea="' + t.id + '"><span class="kind">' + esc(KIND_LABEL[t.kind] || t.kind) + '</span><b>' + esc(t.title) + '</b><span>' + esc(t.body) + '</span>' +
          (t.cta_label ? '<button class="btn sm ' + (t.kind === 'onboarding' ? 'k' : 'o') + '" data-idea-go="' + t.id + '">' + esc(t.cta_label) + '</button>' : '') + '</div>';
      }).join('') : '<div class="tipline muted">You have seen every idea for today. Come back tomorrow.</div>';
      ideasItems.forEach(function (t) { tipEvent(t.id, 'shown', 'home'); });
    });
  }
  $('ideasRefresh').addEventListener('click', function (e) { e.stopPropagation(); loadIdeas(true); });
  $('ideasList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-idea-go]'); if (!b) return;
    var id = Number(b.getAttribute('data-idea-go'));
    var t = ideasItems.filter(function (x) { return x.id === id; })[0]; if (!t) return;
    var p = t.cta_params || {};
    if (t.kind === 'coming_soon') { tipEvent(id, 'wanted', 'home'); b.disabled = true; b.textContent = 'Noted, thanks'; toast('Thanks! We count every vote when we pick what to build next.', 'ok'); return; }
    tipEvent(id, 'clicked', 'home');
    if (t.cta_view === 'theme') { window.open(ideasThemeUrl || ('https://' + window.store.id + '.myshopify.com/admin/themes/current/editor?context=apps'), '_blank', 'noopener'); return; }
    if (t.cta_view === 'creator' && (p.title || p.msg || p.type)) { pendingTemplate = { id: id, params: p }; showView('creator'); return; }
    if (t.cta_view === 'automations' && p.automation) { window.__openAutomation = p.automation; showView('automations'); return; }
    showView(t.cta_view || 'home');
  });

  // ------------------------------------------------------------ command palette (⌘K)
  var cmdItems = [], cmdSel = 0;
  var PAGE_ICON = { home: ['phone', 'tg'], campaigns: ['megaphone', 'tm'], creator: ['megaphone', 'tm'], automations: ['alarm', 'tg'], popups: ['ticket', 'tm'], pass: ['medal', 'tg'], passpopup: ['ticket', 'tm'], smartpopups: ['ticket', 'tm'], integrations: ['plane', 'tg'], subscribers: ['phone', 'tg'], segments: ['bottle', 'tg'], contacts: ['bag', 'tp'], analytics: ['chart', 'tg'], visitors: ['phone', 'tg'], live: ['bottle', 'tg'], personas: ['medal', 'tm'], intent: ['bag', 'tp'], identified: ['medal', 'tg'], plan: ['medal', 'tg'], settings: ['coins', 'ti'] };
  function cmdSource() {
    var out = [];
    VIEWS.forEach(function (v) { out.push({ grp: 'Go to', label: TITLE[v], hint: GROUP[v] || '', icon: PAGE_ICON[v], run: function () { showView(v); } }); });
    out.push({ grp: 'Go to', label: 'Analytics › Cart recovery', icon: ['bag', 'tp'], run: function () { window.__analyticsTab = 'carts'; showView('analytics'); } });
    out.push({ grp: 'Go to', label: 'Analytics › Live events', icon: ['bottle', 'tg'], run: function () { window.__analyticsTab = 'events'; showView('analytics'); } });
    if (autoData) AUTO_KEYS.forEach(function (k) {
      var on = autoData.automations[k] && autoData.automations[k].enabled;
      out.push({ grp: on ? 'Go to' : 'Actions', label: on ? 'Automations › ' + AUTO_NAMES[k] : 'Turn on ' + AUTO_NAMES[k], hint: on ? 'Running' : 'Off', icon: ['alarm', on ? 'tg' : 'tp'], run: function () { window.__openAutomation = k; showView('automations'); } });
    });
    (segCache || segments || []).forEach(function (s) { out.push({ grp: 'Go to', label: 'Segments › ' + s.name, hint: num(s.count) + ' people', icon: [segLook(s.key)[0], segLook(s.key)[1] === 'ti' ? 'ti' : 'tm'], run: function () { pendingSegment = s.key; showView('creator'); } }); });
    out.push({ grp: 'Actions', label: 'New campaign', hint: 'C', icon: ['megaphone', 'tm'], run: function () { showView('creator'); } });
    out.push({ grp: 'Actions', label: 'Send a cart reminder', icon: ['plane', 'tp'], run: function () { pendingSegment = 'cart_30d'; showView('creator'); } });
    TEMPLATES.forEach(function (t) { out.push({ grp: 'Actions', label: 'New campaign from “' + t.name + '”', icon: [tplIcon(t.name), 'tm'], run: function () { pendingTemplate = { id: null, params: t }; showView('creator'); } }); });
    out.push({ grp: 'Actions', label: 'Take the tour', icon: ['medal', 'tg'], run: function () { openGuide(); } });
    out.push({ grp: 'Actions', label: 'Log out', icon: ['coins', 'ti'], run: function () { sessionExpired(); window.location.hash = ''; } });
    (window.allCampaigns || []).slice(0, 50).forEach(function (c) { out.push({ grp: 'Campaigns', label: c.title, hint: dayMonth(c.created_at) + ' · ' + num(c.sent_count) + ' sent', icon: c.type === 'flash' ? ['alarm', 'tp'] : ['megaphone', 'tm'], run: function () { histQuery = c.title; $('campSearch').value = c.title; showView('campaigns'); } }); });
    return out;
  }
  function renderCmd() {
    var q = $('cmdInput').value.trim().toLowerCase();
    var all = cmdSource();
    cmdItems = q ? all.filter(function (x) { return (x.label + ' ' + (x.hint || '') + ' ' + x.grp).toLowerCase().indexOf(q) !== -1; }) : all.filter(function (x) { return x.grp !== 'Campaigns'; }).slice(0, 12);
    cmdItems = cmdItems.slice(0, 30);
    if (cmdSel >= cmdItems.length) cmdSel = 0;
    var last = '', html = '';
    cmdItems.forEach(function (x, n) {
      if (x.grp !== last) { html += '<div class="gl">' + esc(x.grp) + '</div>'; last = x.grp; }
      html += '<button type="button" class="it' + (n === cmdSel ? ' on' : '') + '" data-cmd="' + n + '">' + U.tile(x.icon[0], x.icon[1], 36, 'sm') + '<span>' + esc(x.label) + '</span><small>' + (n === cmdSel ? '↵' : esc(x.hint || '')) + '</small></button>';
    });
    $('cmdList').innerHTML = html || '<div class="none">Nothing found for “' + esc(q) + '”.</div>';
    var on = $('cmdList').querySelector('.it.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  }
  function openCmd() {
    closeOverlays();
    $('cmd').classList.remove('hidden'); $('cmdInput').value = ''; cmdSel = 0; renderCmd(); $('cmdInput').focus();
    if (!window.allCampaigns) api('/my-store/campaigns').then(function (r) { if (r.ok && r.data.campaigns) { window.allCampaigns = r.data.campaigns; if (!$('cmd').classList.contains('hidden')) renderCmd(); } });
    if (!segCache && !segments.length) api('/my-store/segments').then(function (r) { if (r.ok && r.data.success) { segCache = r.data.segments; if (!$('cmd').classList.contains('hidden')) renderCmd(); } });
  }
  function closeCmd() { $('cmd').classList.add('hidden'); }
  function runCmd(n) { var x = cmdItems[n]; if (!x) return; closeCmd(); x.run(); }
  $('searchBtn').addEventListener('click', openCmd);
  $('searchBtnM').addEventListener('click', openCmd);
  $('cmdInput').addEventListener('input', function () { cmdSel = 0; renderCmd(); });
  $('cmdInput').addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); cmdSel = Math.min(cmdItems.length - 1, cmdSel + 1); renderCmd(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cmdSel = Math.max(0, cmdSel - 1); renderCmd(); }
    else if (e.key === 'Enter') { e.preventDefault(); runCmd(cmdSel); }
  });
  $('cmdList').addEventListener('click', function (e) { var b = e.target.closest('[data-cmd]'); if (b) runCmd(Number(b.getAttribute('data-cmd'))); });
  $('cmd').addEventListener('click', function (e) { if (e.target === $('cmd')) closeCmd(); });
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { if (!$('app').classList.contains('on')) return; e.preventDefault(); if ($('cmd').classList.contains('hidden')) openCmd(); else closeCmd(); }
  });

  // ------------------------------------------------------------ plan state (trial, limits, popups)
  var ent = null;
  function loadEntitlements() {
    return api('/my-store/entitlements').then(function (r) {
      if (r.ok && r.data.success) ent = r.data.entitlements;
      return ent;
    });
  }
  function segmentsLocked() { return !!(ent && ent.segments_unlocked === false); }
  function dismissPrompt(key) {
    if (ent && ent.prompts) ent.prompts[key] = false;
    return api('/my-store/prompts/dismiss', { method: 'POST', body: { key: key } }).then(function (r) { if (r.ok && r.data.success) ent = r.data.entitlements; });
  }
  // Generic popup: { icon (3D icon name), tone, title, html, actions: [{ label, primary, onClick }] }
  function showModal(o) {
    $('modalIcon').innerHTML = U.img(o.icon || 'medal', 44);
    $('modalIcon').className = 'modal-ic' + (o.tone ? ' ' + o.tone : '');
    $('modalTitle').textContent = o.title || '';
    $('modalBody').innerHTML = o.html || '';
    var acts = $('modalActions'); acts.innerHTML = '';
    (o.actions || []).forEach(function (a) {
      var b = document.createElement('button'); b.type = 'button';
      b.className = 'btn block' + (a.primary ? ' k lg' : ' o');
      b.textContent = a.label;
      b.addEventListener('click', function () { a.onClick ? a.onClick(b) : closeModal(); });
      acts.appendChild(b);
    });
    $('modal').classList.remove('hidden');
  }
  function closeModal() { $('modal').classList.add('hidden'); }
  $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) closeModal(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeModal(); closeGuide(); closeCmd(); closeOverlays(); } });

  function showTrialEndedModal() {
    var review = (ent && ent.review_url) || 'https://apps.shopify.com/retner-smartpush-live/reviews';
    showModal({
      icon: 'alarm', title: 'Your free trial has ended',
      html: '<p>Pick the plan you want to continue with: <b>Free</b> (1,000 impressions a month), <b>Starter</b> ($9), <b>Growth</b> ($29) or <b>Pro</b> ($79). Your subscribers, campaigns and automations are all kept.</p><p>Enjoying Retner? A review on the App Store helps us a lot.</p>',
      actions: [
        { label: 'Choose a plan', primary: true, onClick: function () { closeModal(); dismissPrompt('trial_ended'); showView('plan'); } },
        { label: 'Leave a review', onClick: function () { window.open(review, '_blank', 'noopener'); } },
        { label: 'Maybe later', onClick: function () { closeModal(); dismissPrompt('trial_ended'); } },
      ],
    });
  }
  var LOCK_COPY = {
    segments: { title: 'Segments are part of Growth', icon: 'bottle', why: '<p>Targeted segments come with <b>Growth</b> ($29/month) and every plan above it. Send campaigns to shoppers who added to cart, went quiet, or just joined.</p>', pills: '<span class="pill">Growth $29 · segments + lead popup + Contacts</span> <span class="pill">Pro $79 · + API</span>' },
    lead_popup: { title: 'The lead popup is part of Growth', icon: 'ticket', why: '<p>The <b>Lead popup</b> collects phone numbers and emails and comes with <b>Growth</b> ($29/month) and above. Your design is saved and goes live the moment you upgrade.</p>', pills: '<span class="pill">Growth $29 · lead popup + Contacts</span> <span class="pill">Pro $79 · + API</span>' },
    contacts: { title: 'Phone numbers and export are part of Growth', icon: 'bag', why: '<p>Full <b>Contacts</b> (phone, email, CSV export, WhatsApp filter) comes with <b>Growth</b> ($29/month) and above. Nothing is deleted; the values unlock when you upgrade.</p>', pills: '<span class="pill">Growth $29 · lead popup + Contacts</span> <span class="pill">Pro $79 · + API</span>' },
  };
  function showUpgradeModal(reason) {
    var u = (ent && ent.usage) || {};
    var lock = LOCK_COPY[reason];
    var why = lock ? lock.why
      : '<p>You have used all <b>' + num(u.limit) + ' free impressions</b> for this month' + (u.resets_on ? ' (resets ' + esc(dateShort(u.resets_on)) + ')' : '') + '. Upgrade to keep your campaigns and automations going.</p>';
    showModal({
      icon: lock ? lock.icon : 'coins', tone: lock ? '' : 'warn',
      title: lock ? lock.title : 'Free impressions used up',
      html: why + (lock ? lock.pills : '<span class="pill">Starter $9 · 10,000 impressions</span> <span class="pill">Growth $29 · 50,000 + lead popup</span>'),
      actions: [
        { label: 'See plans', primary: true, onClick: function () { closeModal(); if (!lock) dismissPrompt('limit_reached'); showView('plan'); } },
        { label: 'Not now', onClick: function () { closeModal(); if (!lock) dismissPrompt('limit_reached'); } },
      ],
    });
  }
  document.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-unlock]'); if (b) showUpgradeModal(b.getAttribute('data-unlock')); });
  // On load: the trial-ended popup wins, then the limit popup, else the guide on a first visit.
  function showPrompts() {
    if (!ent) return;
    if (ent.prompts && ent.prompts.trial_ended) return showTrialEndedModal();
    if (ent.prompts && ent.prompts.limit_reached) return showUpgradeModal('limit');
    var seen = false; try { seen = !!localStorage.getItem(tourKey()); } catch (e) { /* ignore */ }
    if (window.__startTour || (!seen && !(ent.prompts && ent.prompts.tour_done))) { window.__startTour = false; startTour(0); }
  }

  // ------------------------------------------------------------ guided tour (spotlight, next → next)
  // Each step opens the right view, waits for its target, highlights it and
  // explains it. Progress is per store in localStorage; finishing (or
  // skipping) tells the server so it does not auto-start again.
  var TOUR = [
    { view: 'home', target: '#topnav', place: 'right', title: 'Welcome to Retner SmartPush', text: 'This short tour shows every feature, one step at a time. The sidebar is the whole product: <b>Overview, Campaigns, Automations, Popups, Subscribers, Segments, Contacts, Analytics</b> and <b>Plan</b>. Click Next to continue.' },
    { view: 'home', target: '#heroCart', place: 'below', title: 'Your numbers at a glance', text: 'Open carts, subscribers and the customer journey for the last 7, 30 or 90 days. Every figure comes from your store, and each card says which period it covers.' },
    { view: 'home', target: '#trialCard', place: 'right', title: 'Your plan and free trial', text: 'Every store starts with a <b>free trial</b> of Unlimited. This card shows the days left, then this month’s impressions once you are on a plan.' },
    { view: 'creator', target: '#campTitle', place: 'right', title: 'Step 1 of a campaign: write it', text: 'Pick a template or write your own. Keep the <b>title under 50</b> and the <b>message under 120 characters</b> so nothing is cut off on phones. The live preview updates as you type.' },
    { view: 'creator', target: '[data-media-for="campImg"]', place: 'right', title: 'Add images three ways', text: '<b>Upload</b> a file, paste an <b>image link</b>, or <b>choose from your library</b> of images uploaded before. A 2:1 hero image shows on Android and Windows; the icon shows everywhere.' },
    { view: 'creator', target: '#segGrid', place: 'right', title: 'Choose who gets it', text: 'Send to everyone or to a segment such as <b>added to cart</b> or <b>inactive 30+ days</b>. Counts are live. Segments come with Starter and above, and with your trial.' },
    { view: 'creator', target: '#testBtn', place: 'below', title: 'Test it on your own device', text: 'Sends the draft to this browser only, marked [Test], so you see exactly what shoppers will see before anything goes out. Test sends never count against your plan.' },
    { view: 'creator', target: '#btnSend', place: 'above', title: 'Send now or schedule', text: 'Send immediately or pick a date and time. Flash sales can have an end time so late shoppers are not notified about an offer that is over.' },
    { view: 'automations', target: '#automations-root .au-grid .auto', place: 'right', title: 'Automations run on their own', text: 'Turn on <b>Welcome</b> first (greets every new subscriber), then <b>Abandoned cart</b> with a delay and discount. Browse abandonment, win-back, order thank-you, price drop and back-in-stock each have their own text, timing and test button.' },
    { view: 'subscribers', target: '#subBand', place: 'below', title: 'Watch your audience grow', text: 'Who subscribed, from which browser, when they were last seen, and how sign-ups grow day by day.' },
    { view: 'popups', target: '#popupGallery .thumb', place: 'right', title: 'Design your subscribe popup', text: 'Ready designs, one click to apply. Edit the text, look and timing, and see it live on a preview of your store.' },
    { view: 'popups', target: '#popupKind [data-kind="lead"]', place: 'below', title: 'A second popup for phone and email', text: 'The <b>Lead popup</b> is separate: it appears a few seconds after the subscribe step, asks for a phone number or email, and shows a reward code. Design it on any plan; it goes live on Growth and during your trial.' },
    { view: 'contacts', target: '#contactBand', place: 'below', title: 'Every person in one place', text: 'Contacts joins all of a shopper’s devices with the phone, email and orders we learn from the popup, logins and checkouts. Export to CSV or use it in Retner for WhatsApp and SMS.' },
    { view: 'segments', target: '#segBehaviour .segc', place: 'right', title: 'Ready-made segments', text: 'Counted live from visits, carts and orders. Click <b>Send</b> on any segment to open the creator with that audience selected. On the Free plan the counts stay visible and the cards unlock with an upgrade.' },
    { view: 'analytics', target: '#analytics-root .g4', place: 'below', title: 'Measure what worked', text: 'Sends, clicks, click rate and attributed revenue over time, the cart recovery funnel, your automations and the live event feed.' },
    { view: 'plan', target: '#tiers .plan', place: 'right', title: 'Plans in one place', text: 'Each plan adds one thing. <b>Free</b>: 1,000 impressions, Retner line on the popup. <b>Starter ($9)</b>: no branding + scheduling. <b>Growth ($29)</b>: segments + lead popup + Contacts with phone, email and export. <b>Pro ($79)</b>: 1,000,000 impressions + API.' },
    { view: 'settings', target: '#setStore', place: 'right', title: 'Last step: your branding', text: 'Store name, logo and contact email appear on every notification. Set a dashboard password to sign in here without Shopify. You can replay this tour any time from the store menu at the top of the sidebar, or with ⌘K.' },
  ];
  var tourStep = -1, tourTarget = null, tourTimer = null;
  function tourKey() { return 'tour_done_' + (window.store && window.store.id); }
  function tourActive() { return tourStep >= 0; }
  function startTour(from) {
    tourStep = typeof from === 'number' ? from : 0;
    $('tour').classList.remove('hidden');
    tourShow();
  }
  function endTour(finished) {
    clearTimeout(tourTimer);
    tourTarget = null; tourStep = -1;
    $('tour').classList.add('hidden');
    try { localStorage.setItem(tourKey(), '1'); } catch (e) { /* ignore */ }
    if (!(ent && ent.prompts && ent.prompts.tour_done)) dismissPrompt('tour');
    if (finished) toast('Tour finished. Replay it any time from the store menu.', 'ok');
  }
  // Waits until the step's target exists (views load their content asynchronously).
  function waitFor(selector, tries, cb) {
    var el = document.querySelector(selector);
    if (el || tries <= 0) return cb(el);
    tourTimer = setTimeout(function () { waitFor(selector, tries - 1, cb); }, 120);
  }
  function tourShow() {
    var st = TOUR[tourStep]; if (!st) return endTour(true);
    clearTimeout(tourTimer);
    tourTarget = null;
    if (current !== st.view) showView(st.view);
    $('tourCount').textContent = 'Step ' + (tourStep + 1) + ' of ' + TOUR.length;
    $('tourTitle').textContent = st.title;
    $('tourText').innerHTML = st.text;
    $('tourDots').innerHTML = TOUR.map(function (_, i) { return '<span class="' + (i < tourStep ? 'done' : i === tourStep ? 'on' : '') + '"></span>'; }).join('');
    $('tourPrev').disabled = tourStep === 0;
    $('tourNext').textContent = tourStep === TOUR.length - 1 ? 'Finish' : 'Next';
    waitFor(st.target, 15, function (el) {
      tourTarget = el;
      if (el && el.offsetParent !== null) { try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { el.scrollIntoView(); } }
      tourTimer = setTimeout(tourPlace, el ? 320 : 0);
    });
  }
  function tourPlace() {
    if (!tourActive()) return;
    var st = TOUR[tourStep], ring = $('tourRing'), card = $('tourCard');
    var vw = window.innerWidth, vh = window.innerHeight, pad = 8;
    var r = tourTarget ? tourTarget.getBoundingClientRect() : null;
    if (!r || (!r.width && !r.height)) {
      ring.className = 'tour-ring center'; ring.style.cssText = 'top:50%;left:50%;width:0;height:0;';
      card.className = 'tour-card center';
      card.style.left = Math.max(16, (vw - card.offsetWidth) / 2) + 'px';
      card.style.top = Math.max(16, (vh - card.offsetHeight) / 2) + 'px';
      return;
    }
    var top = Math.max(0, r.top - pad), left = Math.max(0, r.left - pad);
    var w = Math.min(vw, r.width + pad * 2), h = Math.min(vh, r.height + pad * 2);
    ring.className = 'tour-ring'; ring.style.cssText = 'top:' + top + 'px;left:' + left + 'px;width:' + w + 'px;height:' + h + 'px;';
    var cw = card.offsetWidth, ch = card.offsetHeight, gap = 14, place = st.place || 'below';
    // A placement "fits" when the whole card stays on screen beside the ring.
    var fits = { below: top + h + gap + ch < vh - 16, above: top - gap - ch > 16, right: left + w + gap + cw < vw - 16, left: left - gap - cw > 16 };
    if (!fits[place]) place = fits.right ? 'right' : fits.left ? 'left' : fits.below ? 'below' : fits.above ? 'above' : 'center';
    var x, y;
    if (place === 'below') { x = left; y = top + h + gap; }
    else if (place === 'above') { x = left; y = top - gap - ch; }
    else if (place === 'right') { x = left + w + gap; y = top; }
    else if (place === 'left') { x = left - gap - cw; y = top; }
    else { x = (vw - cw) / 2; y = (vh - ch) / 2; }
    x = Math.min(Math.max(16, x), vw - cw - 16); y = Math.min(Math.max(16, y), vh - ch - 16);
    // If the ring is so big that nothing fits, shade the page and show the card centred on top of it.
    if (place === 'center') { ring.className = 'tour-ring center'; ring.style.cssText = 'top:50%;left:50%;width:0;height:0;'; }
    card.className = 'tour-card ' + place; card.style.left = x + 'px'; card.style.top = y + 'px';
  }
  $('tourNext').addEventListener('click', function () { if (tourStep >= TOUR.length - 1) return endTour(true); tourStep++; tourShow(); });
  $('tourPrev').addEventListener('click', function () { if (tourStep > 0) { tourStep--; tourShow(); } });
  $('tourSkip').addEventListener('click', function () { endTour(false); });
  window.addEventListener('resize', function () { if (tourActive()) tourPlace(); });
  window.addEventListener('scroll', function () { if (tourActive()) tourPlace(); }, { passive: true });
  function openGuide() { startTour(0); }
  function closeGuide() { if (tourActive()) endTour(false); }

  // ------------------------------------------------------------ boot
  hydrateIcons(document);
  if (window.store) initApp(); else $('login').classList.remove('hidden');
})();
