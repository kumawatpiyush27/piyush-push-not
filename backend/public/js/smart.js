/* Smart popups: one small popup per hesitation, shown on the storefront the moment
 * a shopper's behaviour points to it (see smart-popups.js on the server and
 * retner-smart.js in the Shopify app).
 * RetnerSmartPopups.mount(el, { api, toast })
 * Settings: GET/POST /my-store/popup (the `smart` part). Results: GET /my-store/smart-popups/stats.
 */
(function () {
  'use strict';
  var S = { el: null, api: null, toast: null, data: null, form: null, stats: null, open: null, pick: 'delivery', saving: false, dirty: false, days: 30 };
  var U = function () { return window.RUI; };
  var esc = function (s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var num = function (n) { return (Number(n) || 0).toLocaleString('en-IN'); };

  var CSS = '.sm-rule{border-top:1px solid var(--line);padding:16px 24px}.sm-rule:first-child{border-top:0}' +
    '.sm-head{display:flex;gap:14px;align-items:flex-start}.sm-head .t{flex:1;min-width:0;cursor:pointer}.sm-head h4{font-weight:500;font-size:15px}.sm-head p{font-size:13px;color:var(--ink3);margin-top:2px}' +
    '.sm-meta{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:8px;align-items:center;font-size:12.5px;color:var(--ink2)}.sm-meta b{font-weight:600;font-variant-numeric:tabular-nums}' +
    '.sm-edit{margin-top:14px;padding:16px 16px 2px;border-radius:14px;background:var(--sunk)}.sm-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}' +
    '.sm-facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0 14px;padding:4px 24px 10px}' +
    '.sm-check{display:flex;gap:10px;align-items:center;font-size:13.5px;margin-bottom:14px}.sm-check small{display:block;font-size:12px;color:var(--ink3)}' +
    '.sm-ab{border-top:1px dashed var(--line2);padding-top:14px;margin-top:2px}' +
    '.sm-stage{background:var(--sunk);border-radius:16px;padding:22px 14px;display:flex;justify-content:center;min-height:240px;align-items:flex-end}' +
    '.smp{position:relative;width:100%;max-width:340px;background:#fff;color:#111827;border-radius:16px;padding:20px 20px 14px;box-shadow:0 18px 48px rgba(0,0,0,.18),0 0 0 1px rgba(17,24,39,.06);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.45;text-align:left}' +
    '.smp h5{margin:0 30px 8px 0;font-size:19px;line-height:1.2;font-weight:700;overflow-wrap:anywhere}.smp ul{list-style:none;margin:0 0 4px;padding:0;display:grid;gap:5px;color:#374151}' +
    '.smp li{position:relative;padding-left:22px;overflow-wrap:anywhere}.smp li::before{content:"";position:absolute;left:3px;top:5px;width:10px;height:5px;border-left:2px solid var(--a);border-bottom:2px solid var(--a);transform:rotate(-45deg)}' +
    '.smp li.plain{padding-left:0}.smp li.plain::before{display:none}' +
    '.smp .x{position:absolute;top:10px;right:10px;width:32px;height:32px;border-radius:50%;background:#f3f4f6;color:#374151;font-size:20px;line-height:32px;text-align:center}' +
    '.smp .fl{display:block;margin:12px 0 6px;font-size:12.5px;color:#4b5563}.smp .sr{display:flex;margin-top:12px;border:1px solid #d1d5db;border-radius:10px;overflow:hidden}.smp .fl+.sr{margin-top:0}' +
    '.smp .cc{padding:11px 10px;background:#f3f4f6;font-weight:600}.smp .ph{padding:11px 12px;color:#9ca3af;flex:1}' +
    '.smp .ok{display:flex;gap:8px;margin-top:10px;font-size:12.5px;color:#4b5563}.smp .ok i{width:16px;height:16px;border:1.5px solid #9ca3af;border-radius:4px;flex:none;margin-top:1px}' +
    '.smp .go{margin-top:14px;border-radius:10px;padding:12px 14px;background:var(--a);color:var(--on);font-size:15px;font-weight:700;text-align:center}.smp .no{text-align:center;color:#6b7280;font-size:13px;padding:8px}' +
    '.smp .by{margin-top:6px;text-align:center;font-size:11px;color:#9ca3af}.sm-none{font-size:13px;color:var(--ink3);text-align:center;align-self:center;max-width:260px}' +
    '.sm-tabs{display:flex;gap:6px;margin-bottom:12px}' +
    '@media (max-width:760px){.sm-grid{grid-template-columns:1fr}.sm-rule{padding:16px}.sm-facts{padding:4px 16px 10px}}';
  function style() { if (document.getElementById('smCss')) return; var s = document.createElement('style'); s.id = 'smCss'; s.textContent = CSS; document.head.appendChild(s); }

  // ---- the same text rules as smart-popups.js on the server
  function facts() { var out = {}; (S.data.smart_catalogue.facts || []).forEach(function (f) { out[f.key] = f; }); return out; }
  function fill(text) {
    var F = facts(), v = S.form.facts, missing = false;
    var out = String(text || '').replace(/\{([a-z_]+)\}/g, function (m, k) {
      var f = F[k], val = f ? (f.type === 'bool' ? (v[k] ? f.line : '') : String(v[k] || '')) : '';
      if (!val) missing = true;
      return val;
    }).replace(/\s+/g, ' ').trim();
    return missing || !out ? null : out;
  }
  function needs(text) { var F = facts(), out = []; String(text || '').replace(/\{([a-z_]+)\}/g, function (m, k) { if (F[k] && out.indexOf(k) === -1) out.push(k); return m; }); return out; }
  function cat(key) { return (S.data.smart_catalogue.concerns || []).filter(function (c) { return c.key === key; })[0]; }
  function variant(key, which) {
    var r = S.form.rules[key], b = which === 'b';
    var src = b ? (r.title_b || r.title) : r.title, own = fill(src), title = own || cat(key).fallback_title;
    var lines = (b && r.lines_b.length ? r.lines_b : r.lines).map(fill).filter(Boolean);
    if (!title || (!lines.length && (!own || !(r.ask || needs(src).length)))) return null;
    return { title: own || title, lines: lines, button: (b && r.button_b) || r.button, field_label: fill(r.field_label) || '' };
  }
  function missingFacts(key) {
    var r = S.form.rules[key], F = facts(), v = S.form.facts, want = [];
    [r.title].concat(r.lines).forEach(function (t) { needs(t).forEach(function (k) { if (want.indexOf(k) === -1) want.push(k); }); });
    return want.filter(function (k) { return !(F[k].type === 'bool' ? v[k] : String(v[k] || '')); }).map(function (k) { return F[k].label.toLowerCase(); });
  }

  // ---- pieces
  function sw(attrs, on, label, disabled) { return '<label class="switch"><input type="checkbox" ' + attrs + (on ? ' checked' : '') + (disabled ? ' disabled' : '') + ' aria-label="' + esc(label) + '"><span></span></label>'; }
  function field(label, hint, control) { return '<div class="field"><label>' + esc(label) + (hint ? '<span>' + esc(hint) + '</span>' : '') + '</label>' + control + '</div>'; }
  function text(attrs, value, max, ph) { return '<input class="input" type="text" ' + attrs + ' value="' + esc(value) + '" maxlength="' + max + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>'; }
  function kpi(ic, tint, label, value, sub) { return '<div class="card kpi"><div class="h">' + U().tile(ic, tint, 36, 'sm') + label + '</div><div class="n num">' + value + '</div><div class="s">' + sub + '</div></div>'; }
  function statOf(key) { return (S.stats && S.stats.by && S.stats.by[key]) || { shown: 0, closed: 0, numbers: 0, orders: 0, a: { shown: 0, numbers: 0, orders: 0 }, b: { shown: 0, numbers: 0, orders: 0 } }; }

  function statusChip(key) {
    var r = S.form.rules[key];
    if (!variant(key, 'a')) { var m = missingFacts(key); return U().chip(m.length ? 'Needs: ' + m.slice(0, 2).join(', ') : 'Needs a line of text', 'warn sm'); }
    if (!r.enabled) return U().chip('Off', 'mute sm');
    return S.form.enabled ? U().chip('Live', 'ok sm') : U().chip('On · waiting for the main switch', 'warn sm');
  }
  function preview() {
    var key = S.pick, r = S.form.rules[key], which = S.which === 'b' && r.ab ? 'b' : 'a', v = variant(key, which);
    var accent = /^#[0-9a-f]{6}$/i.test((S.data.brand || {}).accent || '') ? S.data.brand.accent : '#111111';
    var n = parseInt(accent.slice(1), 16), on = (((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000) > 150 ? '#111111' : '#ffffff';
    var tabs = r.ab ? '<div class="sm-tabs"><button type="button" class="btn sm ' + (which === 'a' ? 'k' : 'o') + '" data-act="which" data-w="a">Text A</button><button type="button" class="btn sm ' + (which === 'b' ? 'k' : 'o') + '" data-act="which" data-w="b">Text B</button></div>' : '';
    if (!v) return tabs + '<div class="sm-stage"><p class="sm-none">Nothing to show yet. Fill in the store facts this popup uses, or write a line of your own.</p></div>';
    var consent = (S.data.lead || {}).consent_text || '';
    return tabs + '<div class="sm-stage"><div class="smp" style="--a:' + accent + ';--on:' + on + '"><span class="x">×</span><h5>' + esc(v.title) + '</h5>' +
      (v.lines.length ? '<ul>' + v.lines.map(function (l) { return '<li' + (/^[“"]/.test(l) ? ' class="plain"' : '') + '>' + esc(l) + '</li>'; }).join('') + '</ul>' : '') +
      (r.ask ? (v.field_label ? '<span class="fl">' + esc(v.field_label) + '</span>' : '') + '<div class="sr"><span class="cc">+91</span><span class="ph">Mobile number</span></div>' +
        (consent ? '<div class="ok"><i></i><span>' + esc(consent) + '</span></div>' : '') : '') +
      '<div class="go">' + esc(v.button) + '</div>' + (r.ask ? '<div class="no">Not now</div>' : '') +
      ((S.data.lead || {}).show_brand !== false ? '<div class="by">Secured by Retner</div>' : '') + '</div></div>';
  }
  function editor(key) {
    var r = S.form.rules[key], a = 'data-rule="' + key + '" ', st = statOf(key), canCode = S.data.smart_can_give_code;
    var line = function (list, k, i) { return text(a + 'data-k="' + k + '" data-i="' + i + '"', list[i] || '', 90, i === 0 ? 'A line of text' : 'Optional'); };
    return '<div class="sm-edit">' +
      field('Title', '', text(a + 'data-k="title"', r.title, 60)) +
      '<div class="sm-grid">' + field('Line 1', '', line(r.lines, 'lines', 0)) + field('Line 2', '', line(r.lines, 'lines', 1)) + field('Line 3', '', line(r.lines, 'lines', 2)) + field('Button', '', text(a + 'data-k="button"', r.button, 30)) + '</div>' +
      '<p class="hint" style="margin:-4px 0 14px">Words in {curly brackets} are filled from your store facts. A line whose fact is empty is left out.</p>' +
      '<div class="sm-check">' + sw(a + 'data-k="ask"', r.ask, 'Ask for a phone number') + '<div>Ask for a phone number<small>Off = the popup only gives the answer. Shoppers whose number you already have never see the field.</small></div></div>' +
      (r.ask ? field('Text above the number field', 'optional', text(a + 'data-k="field_label"', r.field_label, 60)) +
        '<div class="sm-check">' + sw(a + 'data-k="give_code"', r.give_code && canCode, 'Give the lead popup reward', !canCode) + '<div>Give the reward of your lead popup<small>' + (canCode ? 'The shopper sees the coupon code right after leaving the number.' : 'Set a reward in Popups → Lead popup first.') + '</small></div></div>' : '') +
      '<div class="sm-ab"><div class="sm-check">' + sw(a + 'data-k="ab"', r.ab, 'Test a second text') + '<div>Test a second text<small>Half of the shoppers see text A, half see text B. Empty fields use text A.</small></div></div>' +
      (r.ab ? field('Title B', '', text(a + 'data-k="title_b"', r.title_b, 60)) +
        '<div class="sm-grid">' + field('Line 1 B', '', line(r.lines_b, 'lines_b', 0)) + field('Line 2 B', '', line(r.lines_b, 'lines_b', 1)) + field('Line 3 B', '', line(r.lines_b, 'lines_b', 2)) + field('Button B', '', text(a + 'data-k="button_b"', r.button_b, 30)) + '</div>' +
        '<p class="hint" style="margin:-4px 0 14px">Last ' + S.days + ' days. A: ' + num(st.a.shown) + ' shown, ' + num(st.a.numbers) + ' numbers, ' + num(st.a.orders) + ' orders. B: ' + num(st.b.shown) + ' shown, ' + num(st.b.numbers) + ' numbers, ' + num(st.b.orders) + ' orders.</p>' : '') +
      '</div></div>';
  }
  function rule(c) {
    var r = S.form.rules[c.key], st = statOf(c.key), open = S.open === c.key;
    return '<div class="sm-rule" data-row="' + c.key + '"><div class="sm-head">' + sw('data-rule="' + c.key + '" data-k="enabled"', r.enabled, c.label) +
      '<div class="t" data-act="open" data-c="' + c.key + '"><h4>' + esc(c.label) + '</h4><p>' + esc(c.when) + '</p>' +
      '<div class="sm-meta"><span data-chip="' + c.key + '">' + statusChip(c.key) + '</span><span><b>' + num(st.shown) + '</b> shown</span><span><b>' + num(st.numbers) + '</b> numbers</span><span><b>' + num(st.orders) + '</b> orders</span></div></div>' +
      '<button class="btn o sm" type="button" data-act="open" data-c="' + c.key + '">' + (open ? 'Close' : 'Edit') + '</button></div>' + (open ? editor(c.key) : '') + '</div>';
  }
  function saveBar() {
    return '<div class="sfoot"><span class="chip ok hidden" data-el="saved">Saved ✓</span><button class="btn o" type="button" data-act="discard"' + (S.dirty ? '' : ' disabled') + '>Discard</button>' +
      '<button class="btn k" type="button" data-act="save"' + (S.saving || !S.dirty ? ' disabled' : '') + '>' + (S.saving ? 'Saving…' : 'Save changes') + '</button></div>';
  }
  function heading() { return '<h1>Smart <em>popups.</em></h1>'; }

  function render() {
    var d = S.data, f = S.form, keepY = window.scrollY, C = d.smart_catalogue, t = (S.stats && S.stats.total) || { shown: 0, numbers: 0, orders: 0 };
    var on = C.concerns.filter(function (c) { return f.rules[c.key].enabled && variant(c.key, 'a'); }).length;
    var notes = '';
    if (d.lead_popup_unlocked === false) notes += '<div class="note warn">' + U().i('lock', 16) + '<div><b>Smart popups are part of Growth.</b> They collect phone numbers, like the lead popup. Set them up now; they show on your store after you upgrade. <button class="link" type="button" data-view="plan">See plans</button></div></div>';
    notes += '<div class="note' + (notes ? ' mt-s' : '') + '">' + U().i('info', 16) + '<div><b>The popup collects the number. The message is sent by your messaging platform.</b> Each number goes out as the <code>lead.captured</code> webhook with the concern (for example <code>delivery</code>), so a Retner journey can send the right message. <button class="link" type="button" data-view="integrations">Open Integrations</button></div></div>';
    S.el.innerHTML = '<div class="hello"><div>' + heading() + '<p>One small popup for what holds a shopper back, shown the moment their behaviour points to it. Everything is off until you turn it on.</p></div>' +
      '<div class="r">' + (f.enabled ? (on ? U().chip('Live · ' + on + ' of ' + C.concerns.length + ' popups', 'ok') : U().chip('On · no popup turned on yet', 'warn')) : U().chip('Off', 'mute')) + '</div></div>' + notes +
      '<div class="grid g4 mt">' + kpi('ticket', 'tm', 'Popups shown', num(t.shown), 'last ' + S.days + ' days') + kpi('phone', 'tg', 'Numbers collected', num(t.numbers), t.shown ? Math.round(t.numbers / t.shown * 100) + '% of those shown' : 'no popup shown yet') +
        kpi('bag', 'tp', 'Orders after a popup', num(t.orders), 'within 7 days of seeing one') + kpi('medal', 'tg', 'Popups turned on', on + ' of ' + C.concerns.length, f.enabled ? 'main switch is on' : 'main switch is off') + '</div>' +
      '<div class="ps-cols mt"><div>' +
      '<div class="card"><div class="srow"><div><h4>Smart popups</h4><p>The main switch. Each popup below also has its own.</p></div><div class="ctl">' + sw('data-g="enabled"', f.enabled, 'Smart popups') + '</div></div>' +
        '<div class="srow"><div><h4>How often</h4><p>One popup per page at most. A shopper who closes one does not see that popup again for the days you set.</p></div><div class="ctl"><div class="sm-grid">' +
          field('Popups per visit', '', '<select class="input" data-g="max_per_visit">' + [1, 2, 3, 4, 5].map(function (n) { return '<option value="' + n + '"' + (n === f.max_per_visit ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select>') +
          field('Days to stay away after a close', '', '<input class="input" type="number" min="0" max="60" data-g="later_days" value="' + esc(f.later_days) + '">') + '</div></div></div></div>' +
      '<div class="card mt"><div class="ps-sec"><h3>Store facts</h3><p>Typed once, used in every popup. A popup that needs a fact you left empty stays off, so shoppers never see an empty promise.</p></div><div class="sm-facts">' +
        C.facts.map(function (x) {
          return x.type === 'bool' ? '<div class="sm-check" style="align-self:center">' + sw('data-fact="' + x.key + '"', f.facts[x.key], x.label) + '<div>' + esc(x.label) + '<small>{' + x.key + '}</small></div></div>'
            : field(x.label, '{' + x.key + '}', text('data-fact="' + x.key + '"', f.facts[x.key], x.max, x.hint));
        }).join('') + '</div></div>' +
      '<div class="card mt"><div class="ps-sec"><h3>The popups</h3><p>Each one opens on its own behaviour. Numbers are for the last ' + S.days + ' days.</p></div>' + C.concerns.map(rule).join('') + '</div>' +
      '</div><div class="ps-right"><div class="card ps-side"><h4>' + esc(cat(S.pick).label) + '</h4><div data-el="preview" style="margin-top:12px">' + preview() + '</div>' +
        '<p class="hint" style="margin-top:12px">On phones it slides up from the bottom; on a computer it sits in the bottom-right corner. It never covers the whole page.</p>' + saveBar() + '</div></div></div>';
    if (keepY) window.scrollTo(0, keepY);
  }
  function repaint(key) {
    var p = S.el.querySelector('[data-el="preview"]'); if (p) p.innerHTML = preview();
    (key ? [key] : Object.keys(S.form.rules)).forEach(function (k) { var c = S.el.querySelector('[data-chip="' + k + '"]'); if (c) c.innerHTML = statusChip(k); });
    S.el.querySelectorAll('[data-act="save"],[data-act="discard"]').forEach(function (b) { b.disabled = b.getAttribute('data-act') === 'save' ? (S.saving || !S.dirty) : !S.dirty; });
  }

  function onInput(e) {
    var el = e.target, f = S.form, g = el.getAttribute('data-g'), fact = el.getAttribute('data-fact'), key = el.getAttribute('data-rule'), k = el.getAttribute('data-k');
    if (!g && !fact && !key) return;
    // Typing was already taken on "input". Repainting again on "change" (the field losing focus) would swap the
    // element under a click that is in progress, and that click would be lost.
    if (e.type === 'change' && el.type !== 'checkbox') return;
    var val = el.type === 'checkbox' ? el.checked : el.value;
    if (g) f[g] = g === 'enabled' ? val : Math.max(g === 'later_days' ? 0 : 1, Math.min(g === 'later_days' ? 60 : 5, parseInt(val, 10) || 0));
    else if (fact) f.facts[fact] = val;
    else if (k === 'lines' || k === 'lines_b') { var list = f.rules[key][k].slice(); while (list.length < 3) list.push(''); list[Number(el.getAttribute('data-i'))] = val; f.rules[key][k] = list; }
    else f.rules[key][k] = val;
    S.dirty = true;
    if (key) S.pick = key;
    // A switch changes what the page shows; typing only repaints the preview (the field keeps its focus).
    if (el.type === 'checkbox' && e.type === 'change') { if (key && k !== 'enabled') S.open = key; return render(); }
    if (el.type !== 'checkbox') repaint(key || null);
  }
  function clean() {
    var f = JSON.parse(JSON.stringify(S.form));
    Object.keys(f.rules).forEach(function (k) { ['lines', 'lines_b'].forEach(function (l) { f.rules[k][l] = (f.rules[k][l] || []).map(function (x) { return String(x || '').trim(); }).filter(Boolean); }); });
    return f;
  }
  function save() {
    if (S.saving) return;
    S.saving = true; repaint();
    S.api('/my-store/popup', { method: 'POST', body: { smart: clean() } }).then(function (r) {
      S.saving = false;
      if (!r.ok || !r.data.success) {
        if (S.toast) S.toast(r.data.error || 'Could not save. Please try again.', 'err');
        if (r.data.locked) { S.form.enabled = false; }
        return render();
      }
      S.data.smart = r.data.smart; S.form = JSON.parse(JSON.stringify(r.data.smart)); S.dirty = false;
      render();
      var chip = S.el.querySelector('[data-el="saved"]'); if (chip) { chip.classList.remove('hidden'); setTimeout(function () { chip.classList.add('hidden'); }, 2500); }
      if (S.toast) S.toast(S.form.enabled ? 'Saved. Shoppers see the change within 5 minutes.' : 'Saved. Smart popups are off.', 'ok');
    });
  }
  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b || !S.el.contains(b)) return;
    var act = b.getAttribute('data-act');
    if (act === 'open') { var c = b.getAttribute('data-c'); S.open = S.open === c && b.tagName === 'BUTTON' ? null : c; S.pick = c; S.which = 'a'; return render(); }
    if (act === 'which') { S.which = b.getAttribute('data-w'); return repaint(S.pick); }
    if (act === 'save') return save();
    if (act === 'discard') { S.form = JSON.parse(JSON.stringify(S.data.smart)); S.dirty = false; return render(); }
  }

  function load() {
    var el = S.el;
    el.innerHTML = '<div class="hello"><div>' + heading() + '<p>Loading…</p></div></div><div class="grid g4">' + [1, 2, 3, 4].map(function () { return '<div class="card kpi"><span class="skel">Loading data</span><div class="n"><span class="skel">0000</span></div><span class="skel">loading</span></div>'; }).join('') + '</div>';
    Promise.all([S.api('/my-store/popup'), S.api('/my-store/smart-popups/stats?days=' + S.days)]).then(function (rs) {
      if (S.el !== el) return;
      var r = rs[0];
      if (!r.ok || !r.data.success || !r.data.smart) { el.innerHTML = '<div class="hello"><div>' + heading() + '</div></div>' + U().empty('', 'Could not load the smart popups', esc((r.data && r.data.error) || 'Please refresh the page.')); return; }
      S.data = r.data; S.form = JSON.parse(JSON.stringify(r.data.smart)); S.dirty = false;
      S.stats = rs[1].ok && rs[1].data.success ? rs[1].data : null;
      render();
    });
  }

  window.RetnerSmartPopups = {
    mount: function (el, opts) {
      if (!el) return;
      style();
      S.api = opts.api; S.toast = opts.toast;
      if (S.el !== el) { S.el = el; el.addEventListener('input', onInput); el.addEventListener('change', onInput); el.addEventListener('click', onClick); }
      // Coming back to the page keeps unsaved work.
      if (S.form && S.dirty) return render();
      load();
    },
  };
})();
