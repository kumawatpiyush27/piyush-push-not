/* Master admin (/master-admin): stores & plans, plan requests, tips & ideas.
 * Talks to /api/super/* with the team token (Authorization header, kept in
 * localStorage for 12 hours by the server's own expiry). Markup and look come
 * from the store dashboard's design system (/app/app.css, window.RUI). */
(function () {
  'use strict';
  var U = window.RUI, esc = U.esc, num = U.num;
  var API = '/api/super', TOKEN_KEY = 'super_token';
  var $ = function (id) { return document.getElementById(id); };
  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) { token = null; }

  var VIEWS = ['stores', 'requests', 'tips', 'otp', 'appsumo'];
  var TITLE = { stores: 'Stores & plans', requests: 'Plan requests', tips: 'Tips & ideas', otp: 'OTP providers', appsumo: 'AppSumo' };
  var S = {
    view: 'stores', stores: null, plans: [], storeError: null, filter: 'all', q: '', sort: 'new', drafts: {},
    requests: null, tips: null, kinds: [], views: [], tipFilter: 'all', tipKind: '',
    otp: null, otpPick: {}, otpBusy: '',
    sumo: null,
  };

  // ------------------------------------------------------------ helpers
  function hydrateIcons(root) {
    (root || document).querySelectorAll('[data-i]').forEach(function (el) {
      el.outerHTML = U.i(el.getAttribute('data-i'), Number(el.getAttribute('data-s')) || 0);
    });
    (root || document).querySelectorAll('[data-logo]').forEach(function (el) {
      if (!el.querySelector('.logo-ico')) el.insertAdjacentHTML('afterbegin', U.logo(30));
    });
  }
  function fmtDate(d) {
    if (!d) return '';
    var x = new Date(d), o = { day: 'numeric', month: 'short' };
    if (x.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return x.toLocaleDateString('en-IN', o);
  }
  function fmtLimit(n) { return n === null || n === undefined ? 'unlimited' : num(n); }
  function plural(n, one, many) { return Number(n) === 1 ? one : (many || one + 's'); }
  var toastTimer;
  function toast(text, kind) {
    var t = $('toast');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, kind === 'err' ? 5200 : 3400);
  }
  function api(path, opts) {
    opts = opts || {};
    var headers = { Authorization: 'Bearer ' + token };
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(API + path, { method: opts.method || 'GET', headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined }).then(function (res) {
      if (res.status === 403) { signOut('Your session has ended. Sign in again.'); throw new Error('signed_out'); }
      return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data || {} }; });
    });
  }
  function quiet(e) { if (!e || e.message !== 'signed_out') { console.error(e); toast('Could not reach the server. Check your connection and try again.', 'err'); } }

  // Styled replacement for confirm(). opts: { title, body (HTML), ok, tone: 'warn' | 'danger', icon, type }.
  // `type`: text the person must enter before the button works (used for delete).
  // `ask`: label of a free text box that must be filled in; read it from #confirmType afterwards.
  var confirmDone = null, confirmFrom = null;
  function confirmBox(opts) {
    return new Promise(function (resolve) {
      confirmFrom = document.activeElement;
      $('confirmIc').className = 'modal-ic' + (opts.tone ? ' warn' : '');
      $('confirmIc').innerHTML = U.i(opts.icon || 'info');
      $('confirmTitle').textContent = opts.title;
      $('confirmBody').innerHTML = opts.body || '';
      var ok = $('confirmOk'), inp = $('confirmType');
      ok.textContent = opts.ok || 'Continue';
      ok.className = 'btn lg ' + (opts.tone === 'danger' ? 'del' : 'k');
      $('confirmTypeWrap').classList.toggle('hidden', !opts.type && !opts.ask);
      inp.value = '';
      if (opts.type) {
        $('confirmTypeLbl').innerHTML = 'Type <b>' + esc(opts.type) + '</b> to confirm';
        ok.disabled = true;
        inp.oninput = function () { ok.disabled = inp.value.trim() !== opts.type; };
      } else if (opts.ask) {
        $('confirmTypeLbl').textContent = opts.ask;
        ok.disabled = true;
        inp.oninput = function () { ok.disabled = !inp.value.trim(); };
      } else { ok.disabled = false; inp.oninput = null; }
      confirmDone = function (yes) {
        confirmDone = null;
        $('confirmModal').classList.add('hidden');
        if (confirmFrom && confirmFrom.focus && document.contains(confirmFrom)) confirmFrom.focus();
        resolve(!!yes);
      };
      $('confirmModal').classList.remove('hidden');
      (opts.type || opts.ask ? inp : ok).focus();
    });
  }

  // ------------------------------------------------------------ session
  function signOut(message) {
    token = null;
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* private mode */ }
    $('app').classList.remove('on');
    $('login').classList.remove('hidden');
    var err = $('loginError');
    err.textContent = message || '';
    err.classList.toggle('hidden', !message);
    $('adminPass').value = '';
    $('adminPass').focus();
  }
  function signedIn() {
    $('login').classList.add('hidden');
    $('app').classList.add('on');
    var h = window.location.hash.replace('#', '');
    showView(VIEWS.indexOf(h) !== -1 ? h : 'stores', true);
    refreshAll();
  }
  function showView(v, silent) {
    S.view = v;
    VIEWS.forEach(function (x) { $('view-' + x).classList.toggle('on', x === v); });
    $('nav').querySelectorAll('button[data-view]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === v); });
    $('crumbView').textContent = TITLE[v];
    document.title = TITLE[v] + ' · Master admin';
    if (!silent && window.location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
    closeSide();
    window.scrollTo(0, 0);
  }
  function closeSide() { $('side').classList.remove('open'); $('scrim').classList.add('hidden'); }
  function refreshAll() {
    var btn = $('refreshBtn');
    btn.classList.add('spin');
    return Promise.all([loadStores(), loadRequests(), loadTips(), loadOtp(), loadSumo()]).then(function () {
      $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    }).catch(quiet).then(function () { btn.classList.remove('spin'); });
  }

  // ------------------------------------------------------------ OTP providers (shopper login codes)
  var OTP_ORDER = ['whatsapp', 'sms', 'email'];
  var OTP_NOTE = {
    whatsapp: 'Tried first for login codes. Uses an Authentication template.',
    sms: 'Login codes by SMS, and the fallback when WhatsApp cannot deliver.',
    email: 'Only for “verify your email” on the shopper’s account page.',
  };
  function loadOtp() {
    return api('/pass/providers').then(function (r) {
      if (!r.ok || !r.data.success) { S.otp = null; $('otpRoot').innerHTML = U.empty('', 'Could not load the OTP providers', esc(r.data.error || 'Please refresh.')); return; }
      S.otp = r.data; S.otpPick = {};
      renderOtp();
    });
  }
  function otpDef(ch, key) { return (S.otp.channels[ch].providers || []).filter(function (p) { return p.key === key; })[0] || null; }
  function otpField(ch, fd, saved, sameProvider) {
    var id = 'otp_' + ch + '_' + fd.key, v = sameProvider ? saved[fd.key] : undefined;
    var label = esc(fd.label) + (fd.required ? ' <span class="ma-req">*</span>' : '');
    if (fd.type === 'checkbox') {
      var on = v === undefined || v === '' ? !!fd.default : v === true || v === 'true';
      return '<label class="ma-check"><input type="checkbox" data-otp-f="' + esc(fd.key) + '"' + (on ? ' checked' : '') + '> ' + esc(fd.label) + '</label>';
    }
    if (fd.secret) {
      var set = !!(v && v.set);
      var ph = set ? 'Saved · leave empty to keep it' : (fd.placeholder || 'Paste the key');
      return '<div class="field"><label for="' + id + '">' + label + (set ? ' ' + U.chip('saved', 'cv sm') : '') + '</label>' +
        (fd.type === 'textarea' ? '<textarea class="input ma-area" id="' + id + '" data-otp-f="' + esc(fd.key) + '" rows="3" placeholder="' + esc(ph) + '" autocomplete="off" spellcheck="false"></textarea>'
          : '<input class="input" type="password" id="' + id + '" data-otp-f="' + esc(fd.key) + '" placeholder="' + esc(ph) + '" autocomplete="new-password" spellcheck="false">') + '</div>';
    }
    var val = v === undefined || v === null ? (fd.default !== undefined ? fd.default : '') : v;
    if (fd.type === 'select') {
      return '<div class="field"><label for="' + id + '">' + label + '</label><select class="input" id="' + id + '" data-otp-f="' + esc(fd.key) + '">' +
        fd.options.map(function (o) { return '<option' + (o === val ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select></div>';
    }
    if (fd.type === 'textarea') return '<div class="field"><label for="' + id + '">' + label + '</label><textarea class="input ma-area" id="' + id + '" data-otp-f="' + esc(fd.key) + '" rows="3" placeholder="' + esc(fd.placeholder || '') + '" spellcheck="false">' + esc(val) + '</textarea></div>';
    return '<div class="field"><label for="' + id + '">' + label + '</label><input class="input" id="' + id + '" data-otp-f="' + esc(fd.key) + '" value="' + esc(val) + '" placeholder="' + esc(fd.placeholder || '') + '" autocomplete="off" spellcheck="false"></div>';
  }
  function otpCard(ch) {
    var c = S.otp.channels[ch], pick = S.otpPick[ch] !== undefined ? S.otpPick[ch] : c.provider, def = pick ? otpDef(ch, pick) : null;
    var same = pick === c.provider;
    var state = !same ? U.chip('Not saved yet', 'warn') : !c.provider ? U.chip('Not connected', 'mute') : c.ready ? U.chip('Ready', 'ok') : !c.enabled ? U.chip('Switched off', 'warn') : U.chip('Missing: ' + esc(c.missing.join(', ')), 'bad');
    var t = c.last_test, test = t ? '<span class="ma-test ' + (t.ok ? 'ok' : 'bad') + '">' + (t.ok ? 'Last test sent' : 'Last test failed') + ' · ' + esc(fmtDate(t.at)) + (t.ok || !t.error ? '' : ' · ' + esc(t.error)) + '</span>' : '';
    var busy = S.otpBusy === ch;
    return '<section class="card ma-otp" data-otp="' + ch + '"><div class="hd"><h3>' + esc(c.label) + '</h3><div class="r">' + state + '</div></div><div class="ma-otp-b">' +
      '<p class="ma-dim">' + esc(OTP_NOTE[ch]) + '</p>' +
      '<div class="field"><label for="otp_' + ch + '_provider">Provider</label><select class="input" id="otp_' + ch + '_provider" data-otp-provider><option value="">Not connected</option>' +
        c.providers.map(function (p) { return '<option value="' + esc(p.key) + '"' + (p.key === pick ? ' selected' : '') + '>' + esc(p.label) + '</option>'; }).join('') + '</select></div>' +
      (def && def.help ? '<div class="note">' + U.i('info', 16) + '<span>' + esc(def.help) + '</span></div>' : '') +
      (def ? '<div class="ma-otp-f">' + def.fields.map(function (fd) { return otpField(ch, fd, c.values || {}, same); }).join('') + '</div>' +
        '<label class="ma-check"><input type="checkbox" data-otp-enabled' + (!same || c.enabled ? ' checked' : '') + '> Use this channel for login codes</label>' : '') +
      '<div class="ma-otp-ft"><button type="button" class="btn k" data-otp-save' + (busy ? ' disabled' : '') + '>' + (busy ? 'Saving…' : pick ? 'Save ' + esc(c.label) : 'Disconnect') + '</button>' +
        (c.provider && same ? '<span class="ma-otp-test"><input class="input" data-otp-to placeholder="' + (ch === 'email' ? 'you@example.com' : '+919999999999') + '" aria-label="Send a test to" autocomplete="off"><button type="button" class="btn o" data-otp-test' + (busy ? ' disabled' : '') + '>Send test</button></span>' : '') + '</div>' +
      test + '</div></section>';
  }
  function renderOtp() {
    if (!S.otp) return;
    var d = S.otp, ready = OTP_ORDER.filter(function (ch) { return d.channels[ch].ready; });
    var loginReady = d.channels.whatsapp.ready || d.channels.sms.ready;
    var stuck = d.otp_on && !loginReady;   // codes are asked for, but nothing can send them
    $('navOtp').classList.toggle('hidden', !stuck); $('navOtp').textContent = stuck ? '!' : '';
    $('otpRoot').innerHTML =
      (!d.otp_on ? '<div class="note">' + U.i('info', 16) + '<span><b>Login codes (OTP) are off.</b> On every store the shopper types the number and is logged in at once; the popup shows no code page. Turn on “Ask for a login code” below when you want the code page back.</span></div>'
        : stuck ? '<div class="note warn">' + U.i('info', 16) + '<span><b>Login codes are on, but no store can send them yet.</b> Connect WhatsApp or SMS below. Until then the shopper login stays hidden on every store (only the reviewer test number can log in), or turn “Ask for a login code” off.</span></div>' : '') +
      '<div class="ma-otp-grid' + (!d.otp_on || stuck ? ' mt' : '') + '">' + OTP_ORDER.map(otpCard).join('') + '</div>' +
      '<div class="ma-otp-grid mt"><section class="card ma-otp"><div class="hd"><h3>Login codes (OTP)</h3><div class="r">' + (d.otp_on ? U.chip('On', 'cv') : U.chip('Off', 'mute')) + '</div></div><div class="ma-otp-b">' +
        '<p class="ma-dim"><b>Off:</b> the shopper types the number, taps the button and is logged in. No code page, no code sent. The number is saved as a contact, but it is not proven, so the account page shows no orders or addresses.</p>' +
        '<p class="ma-dim"><b>On:</b> the popup shows the code page on every store and the account page opens with orders and addresses. Needs WhatsApp or SMS connected above; the reviewer test number works without one.</p>' +
        '<label class="ma-check"><input type="checkbox" id="otpOn"' + (d.otp_on ? ' checked' : '') + '> Ask for a login code (OTP)</label>' +
        '<div class="ma-otp-ft"><button type="button" class="btn k" id="otpOnSave">Save</button></div></div></section>' +
      '<section class="card ma-otp"><div class="hd"><h3>Reviewer test number</h3><div class="r">' + (d.test.phone ? U.chip('Set', 'cv') : U.chip('Not set', 'mute')) + '</div></div><div class="ma-otp-b">' +
        '<p class="ma-dim">Shopify’s app reviewers cannot receive codes. While login codes are on, this one number logs in with the fixed code below and nothing is sent to it. Give both to Shopify in the review notes. Leave the number empty to remove it.</p>' +
        '<div class="field"><label for="otpTestPhone">Number with country code</label><input class="input" id="otpTestPhone" value="' + esc(d.test.phone) + '" placeholder="+919999900000" autocomplete="off"></div>' +
        '<div class="field"><label for="otpTestCode">6-digit code' + (d.test.code_set ? ' ' + U.chip('saved', 'cv sm') : '') + '</label><input class="input" id="otpTestCode" inputmode="numeric" maxlength="6" placeholder="' + (d.test.code_set ? 'Saved · leave empty to keep it' : '6 digits') + '" autocomplete="off"></div>' +
        '<div class="ma-otp-ft"><button type="button" class="btn k" id="otpTestSave">Save test number</button></div></div></section>' +
      '<section class="card ma-otp"><div class="hd"><h3>Daily limit per store</h3></div><div class="ma-otp-b">' +
        '<p class="ma-dim">Retner pays for every code. This is the most codes one store can send in a day (all channels together); after that its login says “try again later”. Each number is also limited to 5 codes an hour and each network to 20 in 10 minutes.</p>' +
        '<div class="field"><label for="otpDaily">Codes per store per day</label><input class="input" id="otpDaily" type="number" min="10" max="100000" value="' + esc(d.daily_per_store) + '"></div>' +
        '<div class="ma-otp-ft"><button type="button" class="btn k" id="otpDailySave">Save limit</button></div></div></section></div>';
    hydrateIcons($('otpRoot'));
  }
  function otpApply(r, okText) {
    S.otpBusy = '';
    if (!r.ok || !r.data.success) { toast(r.data.error || 'Could not save.', 'err'); renderOtp(); return false; }
    S.otp = r.data; S.otpPick = {};
    renderOtp();
    if (okText) toast(okText, 'ok');
    return true;
  }
  function otpSave(card) {
    var ch = card.getAttribute('data-otp'), provider = card.querySelector('[data-otp-provider]').value, values = {};
    card.querySelectorAll('[data-otp-f]').forEach(function (el) { values[el.getAttribute('data-otp-f')] = el.type === 'checkbox' ? el.checked : el.value; });
    var en = card.querySelector('[data-otp-enabled]');
    var go = function () {
      S.otpBusy = ch; renderOtp();
      api('/pass/providers/' + ch, { method: 'POST', body: { provider: provider, enabled: en ? en.checked : true, values: values } })
        .then(function (r) { otpApply(r, provider ? S.otp.channels[ch].label + ' saved. Send a test to make sure it delivers.' : 'Disconnected.'); }).catch(function (e) { S.otpBusy = ''; renderOtp(); quiet(e); });
    };
    if (!provider && S.otp.channels[ch].provider) {
      confirmBox({ title: 'Disconnect ' + S.otp.channels[ch].label + '?', body: '<p>The saved keys are removed. Stores stop sending login codes on this channel.</p>', ok: 'Disconnect', tone: 'warn' }).then(function (yes) { if (yes) go(); });
    } else go();
  }
  function otpTest(card) {
    var ch = card.getAttribute('data-otp'), to = card.querySelector('[data-otp-to]').value.trim();
    if (!to) { toast(ch === 'email' ? 'Enter an email address for the test.' : 'Enter a number with country code for the test.', 'err'); return; }
    S.otpBusy = ch; renderOtp();
    api('/pass/providers/' + ch + '/test', { method: 'POST', body: { to: to } }).then(function (r) {
      var sent = r.data && r.data.sent, why = r.data && r.data.send_error;
      if (otpApply(r, '')) toast(sent ? 'Test sent to ' + to + '.' + (r.data.code ? ' The code in it is ' + r.data.code + '.' : '') : 'The test was not sent: ' + (why || 'unknown error'), sent ? 'ok' : 'err');
    }).catch(function (e) { S.otpBusy = ''; renderOtp(); quiet(e); });
  }

  // ------------------------------------------------------------ AppSumo (lifetime deal licenses)
  var SUMO_KEYS = [['private_key', 'Private key', 'The API key on the Redemption page of the product in the AppSumo Partner Portal. It signs every license event.'],
    ['client_id', 'Client ID', 'Shown in the Partner Portal once both addresses are saved and checked.'], ['client_secret', 'Client secret', 'Shown next to the client ID.']];
  function loadSumo() {
    return api('/appsumo').then(function (r) {
      if (!r.ok || !r.data.success) { S.sumo = null; $('sumoRoot').innerHTML = U.empty('', 'Could not load AppSumo', esc(r.data.error || 'Please refresh.')); return; }
      S.sumo = r.data; renderSumo();
    });
  }
  function sumoApply(r, okText) {
    if (!r.ok || !r.data.success) { toast(r.data.error || 'Could not save.', 'err'); return false; }
    S.sumo = r.data; renderSumo();
    if (okText) toast(okText, 'ok');
    return true;
  }
  function renderSumo() {
    var d = S.sumo; if (!d) return;
    var missing = SUMO_KEYS.filter(function (k) { return !d.keys[k[0]]; }).map(function (k) { return k[1].toLowerCase(); });
    $('navSumo').classList.toggle('hidden', !missing.length); $('navSumo').textContent = missing.length ? '!' : '';
    var tiers = [1, 2, 3, 4, 5];
    var planName = function (key) { var p = d.plans.filter(function (x) { return x.key === key; })[0]; return p ? p.name : key; };
    var rows = d.licenses.map(function (l) {
      var tone = l.status === 'active' ? 'ok sm' : l.status === 'deactivated' ? 'bad sm' : 'warn sm';
      return '<tr><td><code>' + esc(l.license_key) + '</code>' + (l.test ? ' ' + U.chip('test', 'mute sm') : '') + '</td><td>' + U.chip(esc(l.status), tone) + '</td>' +
        '<td>' + (l.tier === null || l.tier === undefined ? '—' : 'Tier ' + esc(l.tier) + ' · ' + esc(planName(l.plan))) + (l.plan_name ? '<div class="ma-dim">' + esc(l.plan_name) + '</div>' : '') + '</td>' +
        '<td>' + (l.store_id ? esc(l.store_id) : '<span class="ma-dim">Not on a store</span>') + '</td>' +
        '<td>' + esc(l.last_event || '—') + '<div class="ma-dim">' + esc(fmtDate(l.updated_at)) + '</div></td>' +
        '<td>' + (l.test ? '' : l.store_id ? '<button type="button" class="btn o" data-sumo-unlink="' + esc(l.license_key) + '" data-store="' + esc(l.store_id) + '">Take off store</button>' : l.status === 'active' ? '<button type="button" class="btn o" data-sumo-link="' + esc(l.license_key) + '">Put on a store</button>' : '') + '</td></tr>';
    }).join('');
    $('sumoRoot').innerHTML =
      (missing.length ? '<div class="note warn">' + U.i('info', 16) + '<span><b>Not ready yet.</b> Missing: ' + esc(missing.join(', ')) + '. Without the private key every license event from AppSumo is refused; without the client ID and secret the buyer’s activation page cannot read the license.</span></div>'
        : '<div class="note ok">' + U.i('check', 16) + '<span><b>All three keys are set.</b> License events are checked with the private key.</span></div>') +
      '<div class="ma-otp-grid mt">' +
      '<section class="card ma-otp"><div class="hd"><h3>Addresses for AppSumo</h3></div><div class="ma-otp-b">' +
        '<p class="ma-dim">These two go on the Redemption page of the product in the AppSumo Partner Portal.</p>' +
        '<div class="field"><label for="sumoHook">Webhook URL</label><div class="ma-sumo-copy"><input class="input" id="sumoHook" readonly value="' + esc(d.webhook_url) + '"><button type="button" class="btn o" data-sumo-copy="sumoHook">Copy</button></div></div>' +
        '<div class="field"><label for="sumoRedir">OAuth redirect URL</label><div class="ma-sumo-copy"><input class="input" id="sumoRedir" readonly value="' + esc(d.redirect_url) + '"><button type="button" class="btn o" data-sumo-copy="sumoRedir">Copy</button></div></div>' +
      '</div></section>' +
      '<section class="card ma-otp"><div class="hd"><h3>Keys</h3><div class="r">' + (missing.length ? U.chip('Missing', 'bad') : U.chip('Ready', 'ok')) + '</div></div><div class="ma-otp-b">' +
        SUMO_KEYS.map(function (k) {
          var src = d.keys[k[0]];
          return '<div class="field"><label for="sumo_' + k[0] + '">' + esc(k[1]) + (src ? ' ' + U.chip(src === 'env' ? 'set on the server' : 'saved', 'cv sm') : '') + '</label>' +
            '<input class="input" type="password" id="sumo_' + k[0] + '" data-sumo-key="' + k[0] + '" placeholder="' + (src === 'env' ? 'Set on the server · cannot be changed here' : src ? 'Saved · leave empty to keep it' : 'Paste it here') + '"' + (src === 'env' ? ' disabled' : '') + ' autocomplete="new-password" spellcheck="false"><span class="ma-dim">' + esc(k[2]) + '</span></div>';
        }).join('') +
        '<div class="ma-otp-ft"><button type="button" class="btn k" id="sumoKeysSave">Save keys</button></div></div></section>' +
      '<section class="card ma-otp"><div class="hd"><h3>Plan for each tier</h3></div><div class="ma-otp-b">' +
        '<p class="ma-dim">The plan a store gets when a license of that tier is put on it. A tier left empty uses the nearest tier below it. A change applies to licenses redeemed or changed from now on.</p>' +
        tiers.map(function (t) {
          return '<div class="ma-sumo-tier"><label for="sumoTier' + t + '">Tier ' + t + '</label><select class="input" id="sumoTier' + t + '" data-sumo-tier="' + t + '"><option value="">—</option>' +
            d.plans.map(function (p) { return '<option value="' + esc(p.key) + '"' + (d.tiers[t] === p.key ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('') + '</select></div>';
        }).join('') +
        '<div class="ma-otp-ft"><button type="button" class="btn k" id="sumoTiersSave">Save tiers</button></div></div></section></div>' +
      '<section class="card clip mt"><div class="hd"><h3>Licenses</h3><div class="r">' + U.chip(num(d.licenses.length) + (d.licenses.length === 200 ? '+' : ''), 'mute') + '</div></div>' +
        (rows ? '<div class="ma-sumo-tbl"><table class="tbl"><thead><tr><th>License key</th><th>Status</th><th>Tier</th><th>Store</th><th>Last event</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
          : U.empty('', 'No licenses yet', 'They appear here as soon as AppSumo sends the first purchase.')) + '</section>';
    hydrateIcons($('sumoRoot'));
  }
  function sumoClick(e) {
    var t = e.target, c = t.closest('[data-sumo-copy]'), un = t.closest('[data-sumo-unlink]'), ln = t.closest('[data-sumo-link]');
    if (c) {
      var el = $(c.getAttribute('data-sumo-copy'));
      el.select();
      var done = function () { toast('Copied.', 'ok'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(el.value).then(done, function () {}); else { try { document.execCommand('copy'); done(); } catch (x) { /* select is enough */ } }
    } else if (t.closest('#sumoKeysSave')) {
      var body = {}, any = false;
      $('sumoRoot').querySelectorAll('[data-sumo-key]').forEach(function (el) { var v = el.value.trim(); if (v && !el.disabled) { body[el.getAttribute('data-sumo-key')] = v; any = true; } });
      if (!any) return toast('Paste at least one key first.', 'err');
      api('/appsumo/config', { method: 'POST', body: body }).then(function (r) { sumoApply(r, 'Keys saved.'); }).catch(quiet);
    } else if (t.closest('#sumoTiersSave')) {
      var map = {};
      $('sumoRoot').querySelectorAll('[data-sumo-tier]').forEach(function (el) { if (el.value) map[el.getAttribute('data-sumo-tier')] = el.value; });
      api('/appsumo/config', { method: 'POST', body: { tiers: map } }).then(function (r) { sumoApply(r, 'Tiers saved.'); }).catch(quiet);
    } else if (un) {
      var key = un.getAttribute('data-sumo-unlink'), store = un.getAttribute('data-store');
      confirmBox({ title: 'Take this license off ' + store + '?', body: '<p>The store loses the plan this license gave (it goes back to Free unless another license or a Shopify subscription covers it). The license can then be put on another store.</p>', ok: 'Take off store', tone: 'warn' })
        .then(function (yes) { if (yes) api('/appsumo/unlink', { method: 'POST', body: { license_key: key } }).then(function (r) { if (sumoApply(r, 'License taken off the store.')) loadStores(); }).catch(quiet); });
    } else if (ln) {
      var k = ln.getAttribute('data-sumo-link');
      confirmBox({ title: 'Put this license on a store', body: '<p>Type the store ID (the part before .myshopify.com). The store gets the plan of the license’s tier at once.</p>', ok: 'Put on store', ask: 'Store ID' })
        .then(function (yes) { var id = $('confirmType').value.trim(); if (yes && id) api('/appsumo/link', { method: 'POST', body: { license_key: k, store_id: id } }).then(function (r) { if (sumoApply(r, 'License put on ' + id + '.')) loadStores(); }).catch(quiet); });
    }
  }

  // ------------------------------------------------------------ stores & plans
  function bucket(s) { return s.trial && s.trial.active ? 'trial' : s.plan.key; }
  function planOf(key) { return S.plans.filter(function (p) { return p.key === key; })[0] || null; }
  function storeOf(id) { return (S.stores || []).filter(function (s) { return s.store_id === id; })[0] || null; }
  // Allowance saved above the plan's own number ('' when the plan's number applies).
  function customLimit(s) {
    var ml = Number(s.monthly_limit);
    return s.plan.limit !== null && isFinite(ml) && ml > s.plan.limit ? String(ml) : '';
  }
  function draftOf(s) { return S.drafts[s.store_id] || { plan: s.plan.key, limit: customLimit(s) }; }
  function isDirty(s) { var d = S.drafts[s.store_id]; return !!d && (d.plan !== s.plan.key || String(d.limit).trim() !== customLimit(s)); }
  function initials(name) {
    var w = String(name || '').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    return ((w[0] || '?').charAt(0) + (w[1] ? w[1].charAt(0) : (w[0] || '').charAt(1))).toUpperCase();
  }

  function loadStores() {
    if (!S.stores) $('storeList').innerHTML = U.skelRows(6);
    return api('/stores').then(function (r) {
      if (!r.ok || !r.data.success) { S.storeError = r.data.error || 'Could not load stores'; if (!S.stores) S.stores = []; }
      else { S.storeError = null; S.stores = r.data.stores || []; S.plans = r.data.plans || []; }
      // Drop drafts for stores that are gone or no longer differ.
      Object.keys(S.drafts).forEach(function (id) { var s = storeOf(id); if (!s || !isDirty(s)) delete S.drafts[id]; });
      renderStores();
    });
  }

  function renderKpis() {
    var all = S.stores || [], now = Date.now(), DAY = 864e5;
    var trial = all.filter(function (s) { return s.trial && s.trial.active; });
    var endingSoon = trial.filter(function (s) { return !s.trial.pending && new Date(s.trial.ends_at) - now <= 2 * DAY; }).length;
    var paid = all.filter(function (s) { return s.plan.price > 0; });
    var viaShopify = paid.filter(function (s) { return s.billing && s.billing.status === 'ACTIVE'; }).length;
    var newWeek = all.filter(function (s) { return s.created_at && now - new Date(s.created_at) <= 7 * DAY; }).length;
    var sent = all.reduce(function (n, s) { return n + Number((s.usage && s.usage.used) || 0); }, 0);
    var near = all.filter(function (s) { var u = s.usage || {}; return u.limit && u.used / u.limit >= 0.8; }).length;
    var cards = [
      ['phone', 'tg', 'Stores', num(all.length), newWeek ? newWeek + ' joined in the last 7 days' : 'None joined in the last 7 days'],
      ['alarm', 'tm', 'On free trial', num(trial.length), trial.length ? (endingSoon ? endingSoon + ' ' + plural(endingSoon, 'ends', 'end') + ' within 2 days' : 'None ending within 2 days') : 'No trials running'],
      ['coins', 'tg', 'On a paid plan', num(paid.length), paid.length ? viaShopify + ' through Shopify · ' + (paid.length - viaShopify) + ' set by hand' : 'No paid plans yet'],
      ['plane', 'tp', 'Sent this month', num(sent), near ? near + ' ' + plural(near, 'store') + ' at 80% or more of the allowance' : 'No store near its allowance'],
    ];
    $('storeKpis').innerHTML = cards.map(function (c) {
      return '<div class="card kpi"><div class="h">' + U.tile(c[0], c[1], 36) + esc(c[2]) + '</div><div class="n num">' + c[3] + '</div><div class="s">' + esc(c[4]) + '</div></div>';
    }).join('');
  }

  function visibleStores() {
    var q = S.q.toLowerCase().trim();
    var rows = (S.stores || []).filter(function (s) {
      if (S.filter !== 'all' && bucket(s) !== S.filter) return false;
      return !q || (s.store_id + ' ' + (s.store_name || '') + ' ' + (s.store_email || '')).toLowerCase().indexOf(q) !== -1;
    });
    var by = {
      used: function (a, b) { return Number((b.usage || {}).used || 0) - Number((a.usage || {}).used || 0); },
      name: function (a, b) { return String(a.store_name || a.store_id).localeCompare(String(b.store_name || b.store_id), 'en', { sensitivity: 'base' }); },
      trial: function (a, b) {
        var ta = a.trial && a.trial.active ? new Date(a.trial.ends_at).getTime() : Infinity, tb = b.trial && b.trial.active ? new Date(b.trial.ends_at).getTime() : Infinity;
        return ta === tb ? 0 : ta - tb;
      },
    }[S.sort];
    return by ? rows.slice().sort(by) : rows; // 'new': the API already returns newest first
  }

  function storeRow(s) {
    var id = esc(s.store_id), t = s.trial || {}, u = s.usage || {}, b = s.billing, d = draftOf(s), dirty = isDirty(s);
    var name = s.store_name || s.store_id;
    var meta = id + (s.store_email ? ' · ' + esc(s.store_email) : '');
    var opts = S.plans.map(function (p) { return '<option value="' + esc(p.key) + '"' + (p.key === d.plan ? ' selected' : '') + '>' + esc(p.name) + (p.price ? ' · $' + p.price : '') + '</option>'; }).join('');

    var under = [];
    if (b) {
      under.push(U.chip('Shopify · ' + esc(b.interval || 'monthly') + (b.test ? ' · test' : ''), b.status === 'ACTIVE' ? 'cv sm' : 'mute sm'));
      if (b.status !== 'ACTIVE') under.push('<span>' + esc(String(b.status || '').toLowerCase()) + '</span>');
      else if (b.period_end) under.push('<span>next charge ' + fmtDate(b.period_end) + '</span>');
    }
    if (s.plan.manual) under.push(U.chip(U.i('lock') + 'Manual · locked', 'warn sm', ' title="Set by the team. Stays until you change it here."'));
    else if (s.plan.price && !b) {
      under.push(U.chip('Manual / invoice', 'warn sm', ' title="A paid plan with no Shopify subscription"'));
      under.push('<button type="button" class="ma-lockbtn" data-act="lock" data-store="' + id + '" title="Mark this plan as set by the team, so the merchant cannot move the store to Free">Lock it</button>');
    }
    if (!s.plan.selected) under.push(U.chip('Not picked yet', 'mute sm', ' title="The merchant has not chosen a plan: this one is derived from the allowance"'));

    var pct = u.limit ? Math.min(100, Math.round((u.used / u.limit) * 100)) : 0;
    var used = '<b class="num">' + num(u.used) + '</b>' + (u.limit === null || u.limit === undefined
      ? '<span>no cap' + (t.active ? ' during trial' : '') + '</span>'
      : '<span class="num">of ' + num(u.limit) + '</span><div class="bar2"><i class="' + (pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '') + '" style="width:' + pct + '%"></i></div>');

    var trial, acts;
    if (t.active) {
      trial = t.pending ? U.chip('Not started yet', 'mute sm') + '<small>starts on first open</small>'
        : U.chip(t.days_left + ' ' + plural(t.days_left, 'day') + ' left', 'cv sm') + '<small>ends ' + fmtDate(t.ends_at) + '</small>';
      acts = '<button type="button" class="btn sm o" data-act="trial" data-trial="extend" data-store="' + id + '">+7 days</button>' +
        '<button type="button" class="btn sm o warnline" data-act="trial" data-trial="end" data-store="' + id + '">End now</button>';
    } else {
      trial = '<span class="muted">Ended ' + fmtDate(t.ends_at) + '</span>';
      acts = '<button type="button" class="btn sm o" data-act="trial" data-trial="restart" data-store="' + id + '">Restart 7 days</button>';
    }

    return '<div class="ma-grid ma-row' + (dirty ? ' dirty' : '') + '" data-row="' + id + '">' +
      '<div class="ma-store"><span class="av">' + esc(initials(name)) + '</span><div><b title="' + esc(name) + '">' + esc(name) + '</b><small title="' + meta + '">' + meta + '</small><small>joined ' + fmtDate(s.created_at) + '</small></div></div>' +
      '<div class="ma-plan" data-l="Plan &amp; billing"><select class="ma-in" data-f="plan" data-store="' + id + '" aria-label="Plan for ' + esc(name) + '">' + opts + '</select>' + (under.length ? '<div class="ma-under">' + under.join('') + '</div>' : '') + '</div>' +
      '<div class="ma-allow" data-l="Allowance / month"><input class="ma-in num" type="number" min="0" step="1000" inputmode="numeric" data-f="limit" data-store="' + id + '" value="' + esc(d.limit) + '" placeholder="' + esc(fmtLimit((planOf(d.plan) || s.plan).limit)) + '" aria-label="Monthly allowance for ' + esc(name) + '" title="Blank = the plan\'s own number"></div>' +
      '<div class="ma-used" data-l="Sent this month">' + used + '</div>' +
      '<div class="ma-trial" data-l="Free trial">' + trial + '<div class="acts">' + acts + '</div></div>' +
      '<div class="ma-act"><button type="button" class="btn sm ' + (dirty ? 'k' : 'o') + '" data-act="save" data-store="' + id + '"' + (dirty ? '' : ' disabled title="Change the plan or the allowance first"') + '>Save</button>' +
      '<button type="button" class="ma-del" data-act="delete" data-store="' + id + '" aria-label="Delete ' + esc(name) + '" title="Delete store">' + U.i('trash') + '</button></div>' +
      '</div>';
  }

  function renderStores() {
    var all = S.stores || [], counts = {};
    all.forEach(function (s) { var k = bucket(s); counts[k] = (counts[k] || 0) + 1; });
    var items = [['all', 'All', all.length], ['trial', 'On trial', counts.trial || 0]].concat(S.plans.map(function (p) { return [p.key, p.name, counts[p.key] || 0]; }));
    $('storeFilter').innerHTML = U.seg(items, S.filter, 'data-filter');
    var ns = $('navStores'); ns.textContent = all.length; ns.classList.toggle('hidden', !all.length);
    renderKpis();
    var rows = visibleStores(), list = $('storeList');
    if (S.storeError && !all.length) list.innerHTML = '<div class="empty"><b>' + esc(S.storeError) + '</b><span>Nothing was changed. Try again in a moment.</span><button type="button" class="btn sm o" data-act="retry">Try again</button></div>';
    else if (!rows.length) list.innerHTML = U.empty('phone', all.length ? 'No stores match' : 'No stores yet', all.length ? 'Try another filter or clear the search.' : 'Stores appear here when a merchant installs the app.');
    else list.innerHTML = rows.map(storeRow).join('');
    renderFoot(rows.length);
  }
  function renderFoot(shown) {
    var total = (S.stores || []).length, unsaved = Object.keys(S.drafts).filter(function (id) { var s = storeOf(id); return s && isDirty(s); }).length;
    $('storeFoot').innerHTML = '<span>' + (shown === total ? num(total) + ' ' + plural(total, 'store') : 'Showing ' + num(shown) + ' of ' + num(total) + ' stores') + '</span>' +
      (unsaved ? '<span class="chip warn sm">' + unsaved + ' unsaved ' + plural(unsaved, 'change') + '</span>' : '<span></span>');
    $('storeFoot').classList.toggle('hidden', !total);
  }

  // Typing in a row only touches that row (a full re-render would drop the focus).
  function onDraft(el) {
    var id = el.getAttribute('data-store'), s = storeOf(id); if (!s) return;
    var d = S.drafts[id] || (S.drafts[id] = draftOf(s));
    if (el.getAttribute('data-f') === 'plan') d.plan = el.value; else d.limit = el.value.trim();
    var row = el.closest('.ma-row'), dirty = isDirty(s);
    if (!dirty) delete S.drafts[id];
    row.classList.toggle('dirty', dirty);
    var save = row.querySelector('[data-act="save"]');
    save.disabled = !dirty; save.classList.toggle('k', dirty); save.classList.toggle('o', !dirty);
    if (dirty) save.removeAttribute('title'); else save.title = 'Change the plan or the allowance first';
    if (el.getAttribute('data-f') === 'plan') { var p = planOf(el.value); if (p) row.querySelector('[data-f="limit"]').placeholder = fmtLimit(p.limit); }
    renderFoot(document.querySelectorAll('#storeList .ma-row').length);
  }

  function savePlan(id, btn, lockOnly) {
    var s = storeOf(id); if (!s) return;
    var d = lockOnly ? { plan: s.plan.key, limit: customLimit(s) } : draftOf(s), p = planOf(d.plan) || s.plan, name = s.store_name || s.store_id;
    var ask = Promise.resolve(true);
    if (s.billing && s.billing.status === 'ACTIVE' && d.plan !== s.plan.key) {
      ask = confirmBox({
        title: 'This store pays through Shopify', tone: 'warn', icon: 'bill', ok: 'Change the plan anyway',
        body: '<p><b>' + esc(name) + '</b> is on ' + esc(s.plan.name) + ' through a Shopify subscription. Changing the plan here does not change what Shopify charges.</p><p>The plan you set stays until you change it; only a higher plan approved in Shopify replaces it.</p>',
      });
    }
    ask.then(function (yes) {
      if (!yes) return;
      if (btn) btn.disabled = true;
      return api('/set-plan', { method: 'POST', body: { store_id: id, plan_key: d.plan, monthly_limit: d.limit } }).then(function (r) {
        if (!r.ok || !r.data.success) { if (btn) btn.disabled = false; return toast(r.data.error || 'Could not update the plan', 'err'); }
        delete S.drafts[id];
        var got = r.data.monthly_limit, ignored = d.limit !== '' && Number(d.limit) !== Number(got);
        toast(lockOnly ? name + ': ' + p.name + ' is now locked.' : name + ' is on ' + p.name + (got !== null && got !== undefined ? ' · ' + num(got) + ' a month' : '') + (ignored ? ' (allowance only goes above the plan’s number)' : ''), 'ok');
        return loadStores();
      });
    }).catch(quiet);
  }

  function setTrial(id, action) {
    var s = storeOf(id); if (!s) return;
    var name = s.store_name || s.store_id, ask = Promise.resolve(true);
    if (action === 'end') ask = confirmBox({ title: 'End the free trial now?', tone: 'warn', icon: 'clock', ok: 'End trial', body: '<p><b>' + esc(name) + '</b> drops to its plan right away: ' + esc(s.plan.name) + ', ' + esc(fmtLimit(s.plan.limit)) + ' impressions a month.</p>' });
    if (action === 'restart') ask = confirmBox({ title: 'Start a fresh 7-day trial?', icon: 'clock', ok: 'Restart trial', body: '<p><b>' + esc(name) + '</b> gets every feature and no impression cap for 7 days from now.</p>' });
    ask.then(function (yes) {
      if (!yes) return;
      return api('/trial', { method: 'POST', body: { store_id: id, action: action, days: 7 } }).then(function (r) {
        if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not update the trial', 'err');
        toast(name + ': ' + (action === 'extend' ? 'trial extended by 7 days.' : action === 'end' ? 'trial ended.' : 'new 7-day trial started.'), 'ok');
        return loadStores();
      });
    }).catch(quiet);
  }

  function deleteStore(id) {
    var s = storeOf(id); if (!s) return;
    var name = s.store_name || s.store_id;
    confirmBox({
      title: 'Delete this store?', tone: 'danger', icon: 'trash', ok: 'Delete store', type: s.store_id,
      body: '<p><b>' + esc(name) + '</b> is removed together with its campaigns and subscribers. This cannot be undone.</p>',
    }).then(function (yes) {
      if (!yes) return;
      return api('/delete-store', { method: 'POST', body: { store_id: id } }).then(function (r) {
        if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not delete the store', 'err');
        delete S.drafts[id];
        toast(name + ' was deleted.', 'ok');
        return loadStores();
      });
    }).catch(quiet);
  }

  // ------------------------------------------------------------ plan requests
  function loadRequests() {
    return api('/plan-requests').then(function (r) {
      S.requests = r.data.requests || [];
      var rows = S.requests, nb = $('navRequests');
      nb.textContent = rows.length; nb.classList.toggle('hidden', !rows.length);
      document.querySelector('.ma-req').classList.toggle('hidden', !rows.length);
      $('requestEmpty').innerHTML = rows.length ? '' : (r.ok ? U.empty('ticket', 'No pending requests', 'Plan changes now go through Shopify billing, so this list usually stays empty.') : '<div class="empty"><b>' + esc(r.data.error || 'Could not load requests') + '</b></div>');
      $('requestTable').innerHTML = rows.map(function (q) {
        var lim = Number(q.plan_limit || 0);
        return '<tr>' +
          '<td class="full"><div class="tt"><span class="av">' + esc(initials(q.store_name || q.store_id)) + '</span><div><b>' + esc(q.store_name || q.store_id) + '</b><small>' + esc(q.store_id) + (q.store_email ? ' · ' + esc(q.store_email) : '') + '</small></div></div></td>' +
          '<td class="num">' + num(q.monthly_limit || 1000) + '</td>' +
          '<td><b style="font-weight:500">' + esc(q.plan_name) + '</b><small>' + num(lim) + ' / month' + (q.plan_price ? ' · $' + q.plan_price : '') + '</small></td>' +
          '<td class="full note"><small>' + esc(q.note || '—') + '</small></td>' +
          '<td>' + fmtDate(q.created_at) + '<small>' + new Date(q.created_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) + '</small></td>' +
          '<td class="acts"><button type="button" class="btn sm k" data-req="' + q.id + '" data-limit="' + lim + '">Set ' + num(lim) + ' &amp; done</button><button type="button" class="btn sm o" data-req="' + q.id + '">Dismiss</button></td>' +
          '</tr>';
      }).join('');
    });
  }
  function resolveRequest(id, limit) {
    var q = (S.requests || []).filter(function (x) { return String(x.id) === String(id); })[0]; if (!q) return;
    var ask = limit === null ? confirmBox({ title: 'Dismiss this request?', icon: 'x', ok: 'Dismiss', body: '<p>The request from <b>' + esc(q.store_name || q.store_id) + '</b> is closed and the store’s plan stays as it is.</p>' }) : Promise.resolve(true);
    ask.then(function (yes) {
      if (!yes) return;
      return api('/plan-requests/' + id + '/resolve', { method: 'POST', body: { limit: limit } }).then(function (r) {
        if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not update the request', 'err');
        toast(limit === null ? 'Request dismissed.' : (q.store_name || q.store_id) + ' is on ' + q.plan_name + '.', 'ok');
        return Promise.all([loadRequests(), loadStores()]);
      });
    }).catch(quiet);
  }

  // ------------------------------------------------------------ tips & ideas
  function tipWhen(t) {
    var parts = [];
    if (t.day_min !== null || t.day_max !== null) parts.push('day ' + (t.day_min === null || t.day_min === undefined ? 0 : t.day_min) + '–' + (t.day_max === null || t.day_max === undefined ? '∞' : t.day_max));
    if (t.season_from || t.season_to) parts.push(String(t.season_from || '').slice(0, 10) + ' → ' + String(t.season_to || '').slice(0, 10));
    var c = t.conditions && Object.keys(t.conditions).length ? Object.keys(t.conditions).map(function (k) { return k + (t.conditions[k] === true ? '' : ':' + t.conditions[k]); }).join(', ') : '';
    if (c) parts.push(c);
    return parts.join(' · ') || 'always';
  }
  function loadTips() {
    return api('/tips').then(function (r) {
      S.tips = r.data.tips || []; S.kinds = r.data.kinds || S.kinds; S.views = r.data.views || S.views;
      $('tip_kind').innerHTML = S.kinds.map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + '</option>'; }).join('');
      $('tipKind').innerHTML = '<option value="">All kinds</option>' + S.kinds.map(function (k) { return '<option value="' + esc(k) + '"' + (k === S.tipKind ? ' selected' : '') + '>' + esc(k.replace(/_/g, ' ')) + '</option>'; }).join('');
      $('tip_cta_view').innerHTML = '<option value="">(none)</option>' + S.views.map(function (v) { return '<option value="' + esc(v) + '">' + esc(v) + '</option>'; }).join('');
      renderTips(r.ok ? null : (r.data.error || 'Could not load tips'));
    });
  }
  function renderTips(error) {
    var every = S.tips || [];
    var nb = $('navTips'); nb.textContent = every.filter(function (t) { return t.active; }).length; nb.classList.toggle('hidden', !every.length);
    var all = every.filter(function (t) { return !S.tipKind || t.kind === S.tipKind; }), active = all.filter(function (t) { return t.active; }).length;
    $('tipFilter').innerHTML = U.seg([['all', 'All', all.length], ['active', 'Active', active], ['paused', 'Paused', all.length - active]], S.tipFilter, 'data-filter');
    var rows = all.filter(function (t) { return S.tipFilter === 'all' || (S.tipFilter === 'active') === !!t.active; });
    document.querySelector('.ma-tips').classList.toggle('hidden', !rows.length);
    $('tipEmpty').innerHTML = rows.length ? '' : (error ? '<div class="empty"><b>' + esc(error) + '</b></div>' : U.empty('megaphone', every.length ? 'Nothing in this filter' : 'No items yet', every.length ? 'Pick another filter above.' : 'Add the first tip, template or seasonal idea.'));
    $('tipTable').innerHTML = rows.map(function (t) {
      return '<tr class="' + (t.active ? '' : 'off') + '">' +
        '<td>' + U.chip(esc(String(t.kind).replace(/_/g, ' ')), t.active ? (t.kind === 'season' || t.kind === 'template' ? 'data sm' : 'cv sm') : 'mute sm') + '</td>' +
        '<td class="ttl"><b style="font-weight:500">' + esc(t.title) + '</b><small title="' + esc(t.body || '') + '">' + esc(String(t.body || '').slice(0, 140)) + '</small></td>' +
        '<td class="when"><small>' + esc(tipWhen(t)) + '</small></td>' +
        '<td class="r">' + num(t.shown) + '</td><td class="r">' + num(t.clicked) + '</td><td class="r">' + num(t.wanted) + '</td>' +
        '<td class="acts"><button type="button" class="btn sm o" data-tip-edit="' + t.id + '">' + U.i('pen', 13) + 'Edit</button>' +
        '<button type="button" class="btn sm o' + (t.active ? ' warnline' : '') + '" data-tip-toggle="' + t.id + '">' + (t.active ? 'Pause' : 'Resume') + '</button></td>' +
        '</tr>';
    }).join('');
  }
  var TIP_FIELDS = ['kind', 'title', 'priority', 'body', 'cta_label', 'cta_view', 'cta_params', 'day_min', 'day_max', 'season_from', 'season_to', 'conditions'];
  var tipFrom = null;
  function editTip(id) {
    var t = (S.tips || []).filter(function (x) { return x.id === id; })[0] || { kind: 'tip', priority: 5, cta_params: {}, conditions: {} };
    var v = function (x) { return x === null || x === undefined ? '' : x; };
    tipFrom = document.activeElement;
    $('tipEditorTitle').textContent = id ? 'Edit item #' + id : 'New item';
    $('tip_id').value = id || '';
    $('tip_kind').value = t.kind || 'tip';
    $('tip_title').value = t.title || '';
    $('tip_priority').value = t.priority || 5;
    $('tip_body').value = t.body || '';
    $('tip_cta_label').value = t.cta_label || '';
    $('tip_cta_view').value = t.cta_view || '';
    $('tip_cta_params').value = JSON.stringify(t.cta_params || {});
    $('tip_day_min').value = v(t.day_min);
    $('tip_day_max').value = v(t.day_max);
    $('tip_season_from').value = String(t.season_from || '').slice(0, 10);
    $('tip_season_to').value = String(t.season_to || '').slice(0, 10);
    $('tip_conditions').value = JSON.stringify(t.conditions || {});
    $('tipError').classList.add('hidden');
    $('tipModal').classList.remove('hidden');
    $('tip_title').focus();
  }
  function closeTip() {
    $('tipModal').classList.add('hidden');
    if (tipFrom && tipFrom.focus && document.contains(tipFrom)) tipFrom.focus();
  }
  function saveTip() {
    var tip = { id: $('tip_id').value || null };
    TIP_FIELDS.forEach(function (f) { tip[f] = $('tip_' + f).value; });
    tip.cta_params = tip.cta_params || '{}';
    tip.conditions = tip.conditions || '{}';
    var cur = (S.tips || []).filter(function (x) { return String(x.id) === String(tip.id); })[0];
    if (cur) tip.active = cur.active;
    var btn = $('tipSave'); btn.disabled = true;
    $('tipError').classList.add('hidden');
    api('/tips', { method: 'POST', body: { tip: tip } }).then(function (r) {
      btn.disabled = false;
      if (!r.ok || !r.data.success) { var e = $('tipError'); e.textContent = r.data.error || 'Could not save'; e.classList.remove('hidden'); return; }
      closeTip();
      toast(tip.id ? 'Item saved.' : 'Item added.', 'ok');
      return loadTips();
    }).catch(function (e) { btn.disabled = false; quiet(e); });
  }
  function toggleTip(id) {
    var t = (S.tips || []).filter(function (x) { return x.id === id; })[0]; if (!t) return;
    api('/tips/' + id + '/active', { method: 'POST', body: { active: !t.active } }).then(function (r) {
      if (!r.ok || !r.data.success) return toast(r.data.error || 'Could not update', 'err');
      toast(t.active ? 'Paused: no longer shown to merchants.' : 'Resumed: shown to merchants again.', 'ok');
      return loadTips();
    }).catch(quiet);
  }

  // ------------------------------------------------------------ wiring
  function init() {
    hydrateIcons();
    $('loginForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = $('loginBtn'), err = $('loginError');
      btn.disabled = true; btn.textContent = 'Signing in…'; err.classList.add('hidden');
      fetch(API + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pass: $('adminPass').value }) })
        .then(function (res) { return res.json().catch(function () { return {}; }); })
        .then(function (data) {
          btn.disabled = false; btn.textContent = 'Sign in';
          if (!data || !data.success) { err.textContent = 'That password is not right.'; err.classList.remove('hidden'); $('adminPass').select(); return; }
          token = data.token;
          try { localStorage.setItem(TOKEN_KEY, token); } catch (x) { /* private mode: stays for this page only */ }
          $('adminPass').value = '';
          signedIn();
        })
        .catch(function () { btn.disabled = false; btn.textContent = 'Sign in'; err.textContent = 'Could not reach the server. Try again.'; err.classList.remove('hidden'); });
    });
    $('logoutBtn').addEventListener('click', function () { signOut(''); });
    $('nav').addEventListener('click', function (e) { var b = e.target.closest('button[data-view]'); if (b) showView(b.getAttribute('data-view')); });
    window.addEventListener('hashchange', function () { var h = window.location.hash.replace('#', ''); if (token && VIEWS.indexOf(h) !== -1 && h !== S.view) showView(h, true); });
    $('menuBtn').addEventListener('click', function () { $('side').classList.add('open'); $('scrim').classList.remove('hidden'); });
    $('scrim').addEventListener('click', closeSide);
    $('refreshBtn').addEventListener('click', function () { refreshAll().then(function () { toast('Up to date.', 'ok'); }); });

    // Stores
    $('storeFilter').addEventListener('click', function (e) { var b = e.target.closest('[data-filter]'); if (!b) return; S.filter = b.getAttribute('data-filter'); renderStores(); });
    $('storeSearch').addEventListener('input', function () { S.q = this.value; renderStores(); });
    $('storeSort').addEventListener('change', function () { S.sort = this.value; renderStores(); });
    var list = $('storeList');
    list.addEventListener('input', function (e) { if (e.target.matches('[data-f="limit"]')) onDraft(e.target); });
    list.addEventListener('change', function (e) { if (e.target.matches('[data-f]')) onDraft(e.target); });
    list.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.matches('[data-f="limit"]')) { var b = e.target.closest('.ma-row').querySelector('[data-act="save"]'); if (!b.disabled) b.click(); } });
    list.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var act = b.getAttribute('data-act'), id = b.getAttribute('data-store');
      if (act === 'save') savePlan(id, b, false);
      else if (act === 'lock') savePlan(id, null, true);
      else if (act === 'trial') setTrial(id, b.getAttribute('data-trial'));
      else if (act === 'delete') deleteStore(id);
      else if (act === 'retry') loadStores().catch(quiet);
    });

    // Requests
    $('requestTable').addEventListener('click', function (e) {
      var b = e.target.closest('[data-req]'); if (!b) return;
      resolveRequest(b.getAttribute('data-req'), b.hasAttribute('data-limit') ? Number(b.getAttribute('data-limit')) : null);
    });

    // Tips
    $('tipNew').addEventListener('click', function () { editTip(null); });
    $('tipFilter').addEventListener('click', function (e) { var b = e.target.closest('[data-filter]'); if (!b) return; S.tipFilter = b.getAttribute('data-filter'); renderTips(); });
    $('tipKind').addEventListener('change', function () { S.tipKind = this.value; renderTips(); });
    $('tipTable').addEventListener('click', function (e) {
      var ed = e.target.closest('[data-tip-edit]'), tg = e.target.closest('[data-tip-toggle]');
      if (ed) editTip(Number(ed.getAttribute('data-tip-edit')));
      else if (tg) toggleTip(Number(tg.getAttribute('data-tip-toggle')));
    });
    $('tipForm').addEventListener('submit', function (e) { e.preventDefault(); saveTip(); });
    $('tipCancel').addEventListener('click', closeTip);
    $('tipClose').addEventListener('click', closeTip);
    $('tipModal').addEventListener('mousedown', function (e) { if (e.target === this) closeTip(); });

    // OTP providers
    $('otpRoot').addEventListener('change', function (e) {
      if (!e.target.hasAttribute('data-otp-provider')) return;
      S.otpPick[e.target.closest('[data-otp]').getAttribute('data-otp')] = e.target.value; renderOtp();
    });
    $('otpRoot').addEventListener('click', function (e) {
      var card = e.target.closest('[data-otp]');
      if (e.target.closest('[data-otp-save]')) otpSave(card);
      else if (e.target.closest('[data-otp-test]')) otpTest(card);
      else if (e.target.closest('#otpTestSave')) {
        api('/pass/test-number', { method: 'POST', body: { phone: $('otpTestPhone').value.trim(), code: $('otpTestCode').value.trim() } })
          .then(function (r) { otpApply(r, $('otpTestPhone').value.trim() ? 'Test number saved.' : 'Test number removed.'); }).catch(quiet);
      } else if (e.target.closest('#otpDailySave')) {
        api('/pass/limits', { method: 'POST', body: { daily_per_store: Number($('otpDaily').value) } }).then(function (r) { otpApply(r, 'Limit saved.'); }).catch(quiet);
      } else if (e.target.closest('#otpOnSave')) {
        var codes = $('otpOn').checked, canSend = S.otp && (S.otp.channels.whatsapp.ready || S.otp.channels.sms.ready);
        api('/pass/limits', { method: 'POST', body: { otp_on: codes } }).then(function (r) {
          otpApply(r, !codes ? 'Login codes are off. Shoppers log in with just their number.' : canSend ? 'Login codes are on. The popup asks for the code.' : 'Login codes are on, but WhatsApp or SMS is not connected yet, so the login is hidden on stores.');
        }).catch(quiet);
      }
    });

    // AppSumo
    $('sumoRoot').addEventListener('click', sumoClick);

    // Confirm box
    $('confirmOk').addEventListener('click', function () { if (confirmDone) confirmDone(true); });
    $('confirmCancel').addEventListener('click', function () { if (confirmDone) confirmDone(false); });
    $('confirmModal').addEventListener('mousedown', function (e) { if (e.target === this && confirmDone) confirmDone(false); });
    $('confirmType').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !$('confirmOk').disabled && confirmDone) confirmDone(true); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (confirmDone) confirmDone(false);
      else if (!$('tipModal').classList.contains('hidden')) closeTip();
      else closeSide();
    });
    // Leaving with unsaved plan edits.
    window.addEventListener('beforeunload', function (e) { if (Object.keys(S.drafts).length) { e.preventDefault(); e.returnValue = ''; } });

    if (token) signedIn(); else signOut('');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
