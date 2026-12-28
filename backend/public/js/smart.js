/* Smart popups: one small popup per hesitation, shown on the storefront the moment
 * a shopper's behaviour points to it (see smart-popups.js on the server and
 * retner-smart.js in the Shopify app).
 * RetnerSmartPopups.mount(el, { api, toast })
 * Settings: GET/POST /my-store/popup (the `smart` part). Results: GET /my-store/smart-popups/stats.
 */
(function () {
  'use strict';
  var S = { el: null, api: null, toast: null, data: null, form: null, stats: null, open: null, pick: 'delivery', which: 'a', saving: false, dirty: false, days: 30, last: null };
  var U = function () { return window.RUI; };
  var esc = function (s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var num = function (n) { return (Number(n) || 0).toLocaleString('en-IN'); };

  // One icon per concern. The same drawings are in retner-smart.js, so the list, the preview and the store match.
  var IC = {
    discount: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
    delivery: '<path d="M1.5 5h12v11h-12z"/><path d="M13.5 9h4.2l3.8 3.6V16h-8z"/><circle cx="6" cy="18" r="2"/><circle cx="17.5" cy="18" r="2"/>',
    trust: '<path d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6z"/><path d="M8.8 12l2.2 2.2 4.2-4.4"/>',
    stock: '<path d="M18 8.5a6 6 0 0 0-12 0c0 6.5-2.5 8.5-2.5 8.5h17S18 15 18 8.5z"/><path d="M10.3 20.5a2 2 0 0 0 3.4 0"/>',
    cart_exit: '<path d="M6 2.5L3 6.5v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-13l-3-4z"/><path d="M3 6.5h18"/><path d="M16 10.5a4 4 0 0 1-8 0"/>',
    returns: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/>',
    size: '<path d="M2.5 16L16 2.5l5.5 5.5L8 21.5z"/><path d="M7.5 11l2 2M10.5 8l2 2M13.5 5l2 2"/>',
    option: '<path d="M12 2.5l9.5 5-9.5 5-9.5-5z"/><path d="M2.5 12l9.5 5 9.5-5"/><path d="M2.5 16.5l9.5 5 9.5-5"/>',
    payment: '<rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M2 10h20M6 15h4"/>',
    help: '<path d="M21 11.5a8.4 8.4 0 0 1-12.6 7.3L3 21l2.2-5.2A8.5 8.5 0 1 1 21 11.5z"/>',
    not_found: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5"/>',
    compare: '<path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/>',
    bulk: '<path d="M21 8v8a2 2 0 0 1-1 1.7l-7 4a2 2 0 0 1-2 0l-7-4A2 2 0 0 1 3 16V8a2 2 0 0 1 1-1.7l7-4a2 2 0 0 1 2 0l7 4A2 2 0 0 1 21 8z"/><path d="M3.3 7L12 12l8.7-5M12 22V12"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  };
  function ico(key, size) { return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (IC[key] || IC.help) + '</svg>'; }

  // How the page groups things. A concern or a fact the server adds later lands in the last group.
  var GROUPS = [
    { t: 'Price and offers', tint: 'm', keys: ['discount', 'cart_exit', 'bulk'] },
    { t: 'Delivery, returns and payment', tint: 'k', keys: ['delivery', 'returns', 'payment'] },
    { t: 'Trust and choice', tint: 'p', keys: ['trust', 'compare', 'size', 'option'] },
    { t: 'Stock and help', tint: 'n', keys: ['stock', 'help', 'not_found'] },
  ];
  var FACT_GROUPS = [
    { t: 'Delivery', ic: 'delivery', tint: 'k', keys: ['delivery_days', 'free_shipping_above', 'cod'] },
    { t: 'Returns', ic: 'returns', tint: 'k', keys: ['return_days', 'free_exchange'] },
    { t: 'Reviews and trust', ic: 'trust', tint: 'p', keys: ['rating', 'review_count', 'customers', 'review_quote'] },
    { t: 'Payment', ic: 'payment', tint: 'm', keys: ['payment_methods'] },
  ];
  function grouped(groups, all, more) {
    var used = {}, out = groups.map(function (g) { var keys = g.keys.filter(function (k) { return all.indexOf(k) !== -1; }); keys.forEach(function (k) { used[k] = 1; }); return { t: g.t, tint: g.tint, ic: g.ic, keys: keys }; });
    var rest = all.filter(function (k) { return !used[k]; });
    if (rest.length) out.push({ t: more, tint: 'n', ic: 'help', keys: rest });
    return out.filter(function (g) { return g.keys.length; });
  }
  function tintOf(key) { var t = 'n'; GROUPS.forEach(function (g) { if (g.keys.indexOf(key) !== -1) t = g.tint; }); return t; }

  var CSS = '.sm-ic{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none}.sm-ic.s{width:30px;height:30px;border-radius:9px}' +
    '.sm-ic.k{background:var(--kt);color:var(--kd)}.sm-ic.m{background:var(--mt);color:#9A5B00}.sm-ic.p{background:var(--pt);color:#C2183F}.sm-ic.n{background:var(--sunk);color:var(--ink2)}' +
    // the three steps
    '.sm-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}.sm-st{display:flex;gap:12px;align-items:flex-start;padding:20px 22px;border-left:1px solid var(--line)}.sm-st:first-child{border-left:0}' +
    '.sm-st .n{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;flex:none;font-size:12.5px;font-weight:600;background:var(--sunk);color:var(--ink2)}.sm-st.done .n{background:var(--kd);color:#fff}' +
    '.sm-st b{display:block;font-weight:500;font-size:14px;line-height:1.35}.sm-st small{display:block;font-size:12.5px;color:var(--ink3);margin-top:2px}.sm-st .g{flex:1;min-width:0}' +
    '.sm-start .srow{border-top:1px solid var(--line)}' +
    // store facts
    '.sm-fg{display:grid;grid-template-columns:200px minmax(0,1fr);gap:8px 28px;padding:18px 24px 6px;border-top:1px solid var(--line)}.sm-fgh{display:flex;gap:10px;align-items:flex-start}' +
    '.sm-fgh b{display:block;font-weight:500;font-size:14px}.sm-fgh small{display:block;font-size:12px;color:var(--ink3);margin-top:2px;line-height:1.4}' +
    '.sm-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 14px}.sm-facts .wide{grid-column:1/-1}' +
    '.sm-tog{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:42px;padding:0 14px;border:1px solid var(--line2);border-radius:14px;background:#fff;font-size:14px}.sm-tog.on{border-color:var(--kd);background:var(--kt)}' +
    '.field>label code,.sm-ins code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:400;color:var(--ink3)}' +
    // the list
    '.sm-gl{padding:14px 24px 8px;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink3);font-weight:500;border-top:1px solid var(--line);background:var(--base)}' +
    '.sm-rule{border-top:1px solid var(--line);padding:16px 24px;transition:background .15s}.sm-rule.sel{background:#FBFCFA;box-shadow:inset 3px 0 0 var(--kd)}' +
    '.sm-head{display:flex;gap:14px;align-items:flex-start}.sm-head .sm-ic{cursor:pointer}.sm-head .t{flex:1;min-width:0;cursor:pointer}.sm-head h4{font-weight:500;font-size:15px}.sm-head p{font-size:13px;color:var(--ink3);margin-top:2px}' +
    '.sm-ctl{display:flex;gap:12px;align-items:center;flex:none;padding-top:2px}' +
    '.sm-meta{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:8px;align-items:center;font-size:12.5px;color:var(--ink2)}.sm-meta b{font-weight:600;font-variant-numeric:tabular-nums;color:var(--ink)}' +
    // the editor
    '.sm-edit{margin:16px 0 4px 54px;border:1px solid var(--line);border-radius:16px;background:#fff;overflow:hidden}.sm-sec{padding:16px 18px 4px;border-top:1px solid var(--line)}.sm-sec:first-child{border-top:0}' +
    '.sm-sech{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}.sm-sech b{font-weight:500;font-size:13.5px}.sm-sech .link{font-size:12.5px;color:var(--ink3)}' +
    '.sm-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}' +
    '.sm-ins{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:-2px 0 14px;font-size:12.5px;color:var(--ink3)}' +
    '.sm-ins button{height:26px;padding:0 10px;border-radius:999px;border:1px solid var(--line2);background:#fff;font-size:12px;color:var(--ink2);white-space:nowrap}.sm-ins button:hover{border-color:var(--kd);color:var(--kd)}.sm-ins button.off{border-style:dashed;color:var(--ink3)}' +
    '.sm-check{display:flex;gap:12px;align-items:flex-start;font-size:13.5px;margin-bottom:14px}.sm-check .switch{margin-top:1px}.sm-check small{display:block;font-size:12px;color:var(--ink3);margin-top:1px}' +
    '.sm-res{display:flex;flex-wrap:wrap;gap:8px 22px;padding:12px 18px;border-top:1px solid var(--line);background:var(--base);font-size:12.5px;color:var(--ink3)}.sm-res b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}' +
    '.sm-inline{display:none;padding:16px 18px;border-top:1px solid var(--line)}' +
    // the preview
    '.sm-side{display:flex;flex-direction:column;max-height:calc(100vh - 104px)}.sm-side .sm-body{overflow-y:auto;min-height:0;margin:0 -8px;padding:0 8px;scrollbar-width:thin;overscroll-behavior:contain}' +
    '.sm-ph{display:flex;gap:12px;align-items:center;margin-bottom:14px}.sm-ph h4{font-weight:500;font-size:15px;margin:0}.sm-ph p{font-size:12.5px;color:var(--ink3);margin-top:1px}' +
    '.sm-tabs{display:flex;gap:6px;margin-bottom:12px}' +
    '.sm-stage{position:relative;background:linear-gradient(180deg,#F7F6F1,var(--sunk));border-radius:18px;padding:0 10px 18px;overflow:hidden}' +
    '.sm-tag{position:absolute;top:12px;left:12px;z-index:2;padding:3px 10px;border-radius:999px;background:var(--mt);color:#7A4A00;font-size:11.5px;font-weight:600}' +
    '.sm-phone{width:320px;max-width:100%;margin:0 auto;border:8px solid #1D211E;border-top:0;border-radius:0 0 42px 42px;background:#fff;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent,#000 60px);mask-image:linear-gradient(180deg,transparent,#000 60px);box-shadow:0 22px 40px -22px rgba(32,41,35,.55)}' +
    '.sm-pg{padding:16px 16px 14px;background:#fff}.sm-pg .im{height:70px;border-radius:12px;background:linear-gradient(135deg,#EEEDE6,#E2E1D9)}.sm-pg i{display:block;height:9px;border-radius:5px;background:#E9E8E1;margin-top:10px}.sm-pg i.a{width:68%}.sm-pg i.b{width:38%;background:#DDDCD4}' +
    '.sm-none{font-size:13px;color:var(--ink3);text-align:center;padding:60px 18px 40px}' +
    '.sm-note{margin-top:12px;font-size:12.5px;line-height:1.45;color:var(--ink3)}.sm-note.warn{padding:10px 12px;border-radius:12px;background:var(--mt);color:#7A4A00}.sm-note b{font-weight:600}' +
    // the popup itself: the same look as retner-smart.js draws on the store
    '.smp{position:relative;width:100%;background:#fff;color:#111827;border-radius:20px 20px 0 0;padding:22px 18px 10px;box-shadow:0 -12px 32px rgba(0,0,0,.14),0 0 0 1px rgba(17,24,39,.06);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.45;text-align:left;--t:#f3f4f6}' +
    '@supports (background:color-mix(in srgb,red 10%,white)){.smp{--t:color-mix(in srgb,var(--a) 11%,#fff)}}' +
    '.smp .grab{position:absolute;top:8px;left:50%;width:36px;height:4px;margin-left:-18px;border-radius:2px;background:#e5e7eb}' +
    '.smp .smh{display:flex;gap:12px;align-items:center;margin:0 36px 12px 0;padding:0}.smp .smi{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none;background:var(--t);color:var(--a)}' +
    '.smp h5{margin:0;font-size:18px;line-height:1.22;font-weight:700;letter-spacing:-.01em;overflow-wrap:anywhere;min-width:0}' +
    '.smp ul{list-style:none;margin:0 0 4px;padding:0;display:grid;gap:7px;color:#374151}.smp li{position:relative;padding-left:26px;overflow-wrap:anywhere}' +
    '.smp li::before{content:"";position:absolute;left:0;top:2px;width:17px;height:17px;border-radius:50%;background:var(--t)}.smp li::after{content:"";position:absolute;left:5px;top:7px;width:7px;height:4px;border-left:1.8px solid var(--a);border-bottom:1.8px solid var(--a);transform:rotate(-45deg)}' +
    '.smp li.plain{padding:9px 12px;border-left:3px solid var(--a);border-radius:0 10px 10px 0;background:#f9fafb;font-style:italic}.smp li.plain::before,.smp li.plain::after{display:none}' +
    '.smp .x{position:absolute;top:14px;right:12px;width:32px;height:32px;border-radius:50%;background:#f3f4f6;color:#374151;font-size:20px;line-height:32px;text-align:center}' +
    '.smp .fl{display:block;margin:14px 0 6px;font-size:12.5px;font-weight:600;color:#374151}.smp .sr{display:flex;margin-top:14px;border:1.5px solid #d1d5db;border-radius:12px;overflow:hidden}.smp .fl+.sr{margin-top:0}' +
    '.smp .cc{padding:11px 11px;background:#f9fafb;border-right:1px solid #e5e7eb;font-weight:600}.smp .ph{padding:11px 12px;color:#9ca3af;flex:1}' +
    '.smp .ok{display:flex;gap:8px;margin-top:10px;font-size:12.5px;line-height:1.4;color:#4b5563}.smp .ok i{width:16px;height:16px;border:1.5px solid #9ca3af;border-radius:4px;flex:none;margin-top:1px}' +
    '.smp .go{margin-top:14px;border-radius:12px;padding:13px 14px;background:var(--a);color:var(--on);font-size:15px;font-weight:700;text-align:center}.smp .no{text-align:center;color:#6b7280;font-size:13px;padding:9px 8px 5px}' +
    '.smp .by{display:flex;gap:5px;align-items:center;justify-content:center;margin-top:6px;font-size:11px;color:#9ca3af}.smp .hm{width:108px;height:4px;border-radius:2px;background:#111827;opacity:.85;margin:12px auto 0}' +
    // the save bar: it stays at the bottom of the window while there is unsaved work
    '.sm-float{display:none}.sm-float.on{display:flex;position:sticky;bottom:16px;z-index:5;max-width:560px;margin:18px auto 0;align-items:center;gap:8px;padding:9px 9px 9px 20px;border-radius:999px;background:var(--ink);color:#fff;font-size:13.5px;box-shadow:0 20px 40px -18px rgba(32,41,35,.7)}' +
    '.sm-float span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sm-float .btn{height:38px;padding:0 18px}.sm-float .btn.o{background:transparent;border-color:rgba(255,255,255,.35);color:#fff}.sm-float .btn.o:hover{background:rgba(255,255,255,.1)}.sm-float .btn:disabled{opacity:.6}' +
    '@media (max-width:1100px){.sm-side{display:none}.sm-inline{display:block}}' +
    '@media (max-width:760px){.sm-steps{grid-template-columns:1fr}.sm-st{border-left:0;border-top:1px solid var(--line);padding:16px}.sm-st:first-child{border-top:0}.sm-fg{grid-template-columns:1fr;padding:16px 16px 4px}.sm-facts,.sm-grid{grid-template-columns:1fr}' +
    '.sm-gl{padding:12px 16px 8px}.sm-rule{padding:16px}.sm-edit{margin-left:0}.sm-float.on{bottom:84px}}' +
    '@media (max-width:520px){.sm-head{flex-wrap:wrap}.sm-head .t{flex-basis:calc(100% - 54px)}.sm-ctl{margin-left:54px}}';
  function style() { var s = document.getElementById('smCss'); if (!s) { s = document.createElement('style'); s.id = 'smCss'; document.head.appendChild(s); } s.textContent = CSS; }

  // ---- the same text rules as smart-popups.js on the server
  function facts() { var out = {}; (S.data.smart_catalogue.facts || []).forEach(function (f) { out[f.key] = f; }); return out; }
  // sample: an empty fact is filled with its example value. Preview only, never saved or served.
  function fill(text, sample) {
    var F = facts(), v = S.form.facts, missing = false;
    var out = String(text || '').replace(/\{([a-z_]+)\}/g, function (m, k) {
      var f = F[k], val = f ? (f.type === 'bool' ? (v[k] ? f.line : '') : String(v[k] || '').trim()) : '';
      if (!val && sample && f) val = f.type === 'bool' ? f.line : (f.sample || String(f.hint || '').replace(/^e\.g\.\s*/, ''));
      if (!val) missing = true;
      return val;
    }).replace(/\s+/g, ' ').trim();
    return missing || !out ? null : out;
  }
  function needs(text) { var F = facts(), out = []; String(text || '').replace(/\{([a-z_]+)\}/g, function (m, k) { if (F[k] && out.indexOf(k) === -1) out.push(k); return m; }); return out; }
  function cat(key) { return (S.data.smart_catalogue.concerns || []).filter(function (c) { return c.key === key; })[0]; }
  function variant(key, which, sample) {
    var r = S.form.rules[key], b = which === 'b', f = function (t) { return fill(t, sample); };
    // An emptied title or button goes back to the default on save, so the preview shows that.
    var base = r.title.trim() ? r.title : cat(key).defaults.title;
    var src = b ? (r.title_b.trim() ? r.title_b : base) : base, own = f(src), title = own || cat(key).fallback_title;
    var lines = (b && r.lines_b.filter(Boolean).length ? r.lines_b : r.lines).map(f).filter(Boolean);
    if (!title || (!lines.length && (!own || !(r.ask || needs(src).length)))) return null;
    return { title: own || title, lines: lines, button: (b && r.button_b.trim()) || r.button.trim() || cat(key).defaults.button, field_label: f(r.field_label) || '' };
  }
  function textsOf(key, which) { var r = S.form.rules[key], b = which === 'b'; var base = r.title.trim() ? r.title : cat(key).defaults.title; return b ? [r.title_b.trim() ? r.title_b : base].concat(r.lines_b.filter(Boolean).length ? r.lines_b : r.lines) : [base].concat(r.lines); }
  function empty(k) { var F = facts(), v = S.form.facts; return !(F[k].type === 'bool' ? v[k] : String(v[k] || '').trim()); }
  // textOnly: a switch that is off is an answer, not a gap.
  function missingFacts(key, which, textOnly) {
    var F = facts(), want = [];
    textsOf(key, which).forEach(function (t) { needs(t).forEach(function (k) { if (want.indexOf(k) === -1) want.push(k); }); });
    return want.filter(function (k) { return empty(k) && !(textOnly && F[k].type === 'bool'); }).map(function (k) { return F[k].label.toLowerCase(); });
  }
  function short(label) { return String(label || '').split(',')[0]; }

  // ---- pieces
  function sw(attrs, on, label, disabled) { return '<label class="switch"><input type="checkbox" ' + attrs + (on ? ' checked' : '') + (disabled ? ' disabled' : '') + ' aria-label="' + esc(label) + '"><span></span></label>'; }
  function field(label, hint, control, cls) { return '<div class="field' + (cls ? ' ' + cls : '') + '"><label>' + esc(label) + (hint ? '<span>' + hint + '</span>' : '') + '</label>' + control + '</div>'; }
  function text(attrs, value, max, ph) { return '<input class="input" type="text" ' + attrs + ' value="' + esc(value) + '" maxlength="' + max + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>'; }
  function kpi(ic, tint, label, value, sub) { return '<div class="card kpi"><div class="h">' + U().tile(ic, tint, 36, 'sm') + label + '</div><div class="n num">' + value + '</div><div class="s">' + sub + '</div></div>'; }
  function statOf(key) { return (S.stats && S.stats.by && S.stats.by[key]) || { shown: 0, closed: 0, numbers: 0, orders: 0, a: { shown: 0, numbers: 0, orders: 0 }, b: { shown: 0, numbers: 0, orders: 0 } }; }
  function locked() { return S.data.lead_popup_unlocked === false; }
  function counts() {
    var C = S.data.smart_catalogue, f = S.form, live = 0, waiting = 0, filled = 0, textFacts = 0;
    C.concerns.forEach(function (c) { if (!f.rules[c.key].enabled) return; if (variant(c.key, 'a')) live++; else waiting++; });
    C.facts.forEach(function (x) { if (x.type === 'bool') return; textFacts++; if (String(f.facts[x.key] || '').trim()) filled++; });
    return { live: live, waiting: waiting, filled: filled, textFacts: textFacts, all: C.concerns.length };
  }

  function statusChip(key) {
    var r = S.form.rules[key];
    if (!variant(key, 'a')) {
      // Name the facts that are typed first; a yes/no fact alone is named only when nothing else is missing.
      var m = missingFacts(key, 'a', true); if (!m.length) m = missingFacts(key, 'a');
      return U().chip(m.length ? 'Needs: ' + m.slice(0, 2).map(short).join(', ') : 'Needs a title or a line', 'warn sm');
    }
    if (!r.enabled) return U().chip('Off', 'mute sm');
    return S.form.enabled ? U().chip('Live', 'ok sm') : U().chip('On · waiting for the main switch', 'warn sm');
  }
  function topChip() {
    var n = counts();
    return S.form.enabled ? (n.live ? U().chip('Live · ' + n.live + ' of ' + n.all + ' popups', 'ok') : U().chip('On · no popup ready yet', 'warn')) : U().chip('Off', 'mute');
  }
  function steps() {
    var n = counts(), f = S.form, lock = locked();
    var st = function (i, done, title, sub, extra) { return '<div class="sm-st' + (done ? ' done' : '') + '"><span class="n">' + (done ? '✓' : i) + '</span><div class="g"><b>' + title + '</b><small>' + sub + '</small></div>' + (extra || '') + '</div>'; };
    return st(1, n.filled > 0, 'Fill in store facts', n.filled + ' of ' + n.textFacts + ' filled') +
      st(2, n.live > 0, 'Turn on popups', n.live + ' of ' + n.all + ' on' + (n.waiting ? ' · ' + n.waiting + ' waiting for facts' : '')) +
      st(3, f.enabled, 'Go live', lock ? 'Needs the Growth plan' : (f.enabled ? (n.live ? 'Live on your store' : 'On, but no popup is ready') : 'Off. Nothing shows yet'), sw('data-g="enabled"', f.enabled, 'Smart popups', lock && !f.enabled));
  }
  function popup(key, v, r) {
    var b = S.data.brand || {}, l = S.data.lead || {};
    var accent = /^#[0-9a-f]{6}$/i.test(b.accent || '') ? b.accent : (/^#[0-9a-f]{6}$/i.test(l.accent || '') ? l.accent : '#111111');
    var n = parseInt(accent.slice(1), 16), on = (((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000) > 150 ? '#111111' : '#ffffff';
    var CC = { IN: '+91', US: '+1', GB: '+44', AE: '+971', SA: '+966', SG: '+65', AU: '+61', CA: '+1', DE: '+49', FR: '+33', NP: '+977', BD: '+880', LK: '+94', MY: '+60' };
    var consent = l.consent_text || '';
    return '<div class="smp" style="--a:' + accent + ';--on:' + on + '"><span class="grab"></span><span class="x">×</span>' +
      '<div class="smh"><span class="smi">' + ico(key, 21) + '</span><h5>' + esc(v.title) + '</h5></div>' +
      (v.lines.length ? '<ul>' + v.lines.map(function (x) { return '<li' + (/^[“"]/.test(x) ? ' class="plain"' : '') + '>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
      (r.ask ? (v.field_label ? '<span class="fl">' + esc(v.field_label) + '</span>' : '') + '<div class="sr"><span class="cc">' + (CC[l.country] || '+91') + '</span><span class="ph">Mobile number</span></div>' +
        (consent ? '<div class="ok"><i></i><span>' + esc(consent) + '</span></div>' : '') : '') +
      '<div class="go">' + esc(v.button) + '</div>' + (r.ask ? '<div class="no">Not now</div>' : '') +
      (l.show_brand !== false ? '<div class="by">' + ico('lock', 11) + 'Secured by Retner</div>' : '') + '<div class="hm"></div></div>';
  }
  function preview() {
    var key = S.pick, c = cat(key), r = S.form.rules[key], which = S.which === 'b' && r.ab ? 'b' : 'a', v = variant(key, which);
    var head = '<div class="sm-ph"><span class="sm-ic ' + tintOf(key) + '">' + ico(key, 20) + '</span><div><h4>' + esc(c.label) + '</h4><p>On a phone. On a computer it sits bottom-right.</p></div></div>';
    var tabs = r.ab ? '<div class="sm-tabs"><button type="button" class="btn sm ' + (which === 'a' ? 'k' : 'o') + '" data-act="which" data-w="a">Text A</button><button type="button" class="btn sm ' + (which === 'b' ? 'k' : 'o') + '" data-act="which" data-w="b">Text B</button></div>' : '';
    // A popup that waits for store facts is still drawn, with example values, so its design can be seen.
    var miss = missingFacts(key, which), gaps = missingFacts(key, which, true), sample = false;
    if (!v) { v = variant(key, which, true); sample = !!v; }
    if (!v) return head + tabs + '<div class="sm-stage"><p class="sm-none">Nothing to show yet. Write a title or a line of text for this popup.</p></div>';
    var note = sample ? '<p class="sm-note warn"><b>Example values.</b> This is how it will look. Shoppers see it once you fill in Store facts at the top of this page. This popup uses: ' + esc(miss.join(', ')) + '.</p>'
      : (gaps.length ? '<p class="sm-note">Left out for now: the line that uses “' + esc(gaps.join('”, “')) + '”. Fill it in under Store facts to show it.</p>' : '');
    return head + tabs + '<div class="sm-stage">' + (sample ? '<span class="sm-tag">Example</span>' : '') +
      '<div class="sm-phone"><div class="sm-pg"><div class="im"></div><i class="a"></i><i class="b"></i></div>' + popup(key, v, r) + '</div></div>' + note;
  }
  function insertRow(key) {
    var F = S.data.smart_catalogue.facts || [];
    return '<div class="sm-ins"><span>Add a store fact:</span>' + F.map(function (x) {
      return '<button type="button" data-act="ins" data-c="' + key + '" data-f="' + x.key + '" class="' + (empty(x.key) ? 'off' : '') + '" title="' + esc(empty(x.key) ? 'Not filled in yet under Store facts' : '{' + x.key + '}') + '">' + esc(short(x.label)) + '</button>';
    }).join('') + '</div>';
  }
  function editor(key) {
    var r = S.form.rules[key], a = 'data-rule="' + key + '" ', st = statOf(key), canCode = S.data.smart_can_give_code;
    var line = function (list, k, i) { return text(a + 'data-k="' + k + '" data-i="' + i + '"', list[i] || '', 90, i === 0 ? 'A line of text' : 'Optional'); };
    var rate = function (x) { return x.shown ? ' (' + Math.round(x.numbers / x.shown * 100) + '%)' : ''; };
    return '<div class="sm-edit">' +
      '<div class="sm-sec"><div class="sm-sech"><b>What the popup says</b><button class="link" type="button" data-act="reset" data-c="' + key + '">Reset to the default text</button></div>' +
        field('Title', '', text(a + 'data-k="title"', r.title, 60)) +
        '<div class="sm-grid">' + field('Line 1', '', line(r.lines, 'lines', 0)) + field('Line 2', '', line(r.lines, 'lines', 1)) + field('Line 3', '', line(r.lines, 'lines', 2)) + field('Button', '', text(a + 'data-k="button"', r.button, 30)) + '</div>' +
        insertRow(key) +
        '<p class="hint" style="margin:-6px 0 14px">A store fact shows as a word in {curly brackets} and is replaced by what you typed under Store facts. A line whose fact is empty is left out.</p></div>' +
      '<div class="sm-sec"><div class="sm-sech"><b>Phone number</b></div>' +
        '<div class="sm-check">' + sw(a + 'data-k="ask"', r.ask, 'Ask for a phone number') + '<div>Ask for a phone number<small>Off = the popup only gives the answer. Shoppers whose number you already have never see the field.</small></div></div>' +
        (r.ask ? field('Text above the number field', 'optional', text(a + 'data-k="field_label"', r.field_label, 60)) +
          '<div class="sm-check">' + sw(a + 'data-k="give_code"', r.give_code && canCode, 'Give the lead popup reward', !canCode) + '<div>Give the reward of your lead popup<small>' + (canCode ? 'The shopper sees the coupon code right after leaving the number.' : 'Set a reward code in Popups → Lead popup first.') + '</small></div></div>' : '') + '</div>' +
      '<div class="sm-sec"><div class="sm-sech"><b>A/B test</b></div>' +
        '<div class="sm-check">' + sw(a + 'data-k="ab"', r.ab, 'Test a second text') + '<div>Test a second text<small>Half of the shoppers see text A, half see text B. Empty fields use text A.</small></div></div>' +
        (r.ab ? field('Title B', '', text(a + 'data-k="title_b"', r.title_b, 60)) +
          '<div class="sm-grid">' + field('Line 1 B', '', line(r.lines_b, 'lines_b', 0)) + field('Line 2 B', '', line(r.lines_b, 'lines_b', 1)) + field('Line 3 B', '', line(r.lines_b, 'lines_b', 2)) + field('Button B', '', text(a + 'data-k="button_b"', r.button_b, 30)) + '</div>' : '') + '</div>' +
      '<div class="sm-inline"><div data-el="preview">' + preview() + '</div></div>' +
      '<div class="sm-res"><span>Last ' + S.days + ' days</span>' +
        (r.ab ? '<span>Text A: <b>' + num(st.a.shown) + '</b> shown, <b>' + num(st.a.numbers) + '</b> numbers' + rate(st.a) + ', <b>' + num(st.a.orders) + '</b> orders</span><span>Text B: <b>' + num(st.b.shown) + '</b> shown, <b>' + num(st.b.numbers) + '</b> numbers' + rate(st.b) + ', <b>' + num(st.b.orders) + '</b> orders</span>'
          : '<span><b>' + num(st.shown) + '</b> shown</span><span><b>' + num(st.numbers) + '</b> numbers' + rate(st) + '</span><span><b>' + num(st.orders) + '</b> orders</span>') + '</div>' +
      '</div>';
  }
  function rule(c) {
    var r = S.form.rules[c.key], st = statOf(c.key), open = S.open === c.key;
    return '<div class="sm-rule' + (S.pick === c.key ? ' sel' : '') + '" data-row="' + c.key + '"><div class="sm-head">' +
      '<span class="sm-ic ' + tintOf(c.key) + '" data-act="open" data-c="' + c.key + '">' + ico(c.key, 20) + '</span>' +
      '<div class="t" data-act="open" data-c="' + c.key + '"><h4>' + esc(c.label) + '</h4><p>' + esc(c.when) + '</p>' +
      '<div class="sm-meta"><span data-chip="' + c.key + '">' + statusChip(c.key) + '</span>' +
        (st.shown ? '<span><b>' + num(st.shown) + '</b> shown</span><span><b>' + num(st.numbers) + '</b> numbers</span><span><b>' + num(st.orders) + '</b> orders</span>' : '') + '</div></div>' +
      '<div class="sm-ctl">' + sw('data-rule="' + c.key + '" data-k="enabled"', r.enabled, 'Turn on: ' + c.label) +
      '<button class="btn o sm" type="button" data-act="open" data-c="' + c.key + '" aria-expanded="' + (open ? 'true' : 'false') + '">' + (open ? 'Close' : 'Edit') + '</button></div></div>' + (open ? editor(c.key) : '') + '</div>';
  }
  function saveButtons() {
    return '<button class="btn o" type="button" data-act="discard"' + (S.dirty && !S.saving ? '' : ' disabled') + '>Discard</button>' +
      '<button class="btn k" type="button" data-act="save"' + (S.saving || !S.dirty ? ' disabled' : '') + '>' + (S.saving ? 'Saving…' : 'Save changes') + '</button>';
  }
  function factsCard() {
    var C = S.data.smart_catalogue, f = S.form, F = facts(), n = counts();
    var usedIn = function (keys) {
      var out = [];
      C.concerns.forEach(function (c) { var hit = false; textsOf(c.key, 'a').concat(f.rules[c.key].ab ? textsOf(c.key, 'b') : []).forEach(function (t) { needs(t).forEach(function (k) { if (keys.indexOf(k) !== -1) hit = true; }); }); if (hit) out.push(c.label); });
      return out.length ? 'Used in: ' + out.join(', ') + '.' : 'Not used in any popup right now.';
    };
    return '<div class="card mt"><div class="ps-sec" style="padding-bottom:16px"><h3>Store facts</h3><p>Typed once, used in every popup. A popup that needs a fact you left empty is not shown, so shoppers never see an empty promise. ' + n.filled + ' of ' + n.textFacts + ' filled.</p></div>' +
      grouped(FACT_GROUPS, C.facts.map(function (x) { return x.key; }), 'More').map(function (g) {
        return '<div class="sm-fg"><div class="sm-fgh"><span class="sm-ic s ' + g.tint + '">' + ico(g.ic, 16) + '</span><div><b>' + esc(g.t) + '</b><small>' + esc(usedIn(g.keys)) + '</small></div></div><div class="sm-facts">' +
          g.keys.map(function (k) {
            var x = F[k], code = '';
            if (x.type === 'bool') return field(x.label, code, '<div class="sm-tog' + (f.facts[k] ? ' on' : '') + '"><span>' + (f.facts[k] ? 'Yes' : 'No') + '</span>' + sw('data-fact="' + k + '"', f.facts[k], x.label) + '</div>');
            return field(x.label, code, text('data-fact="' + k + '"', f.facts[k], x.max, x.hint), x.max > 40 ? 'wide' : '');
          }).join('') + '</div></div>';
      }).join('') + '</div>';
  }
  function heading() { return '<h1>Smart <em>popups.</em></h1>'; }

  function render() {
    var d = S.data, f = S.form, keepY = window.scrollY, C = d.smart_catalogue, t = (S.stats && S.stats.total) || { shown: 0, numbers: 0, orders: 0 }, n = counts();
    if (!cat(S.pick)) S.pick = C.concerns[0].key;
    var byKey = {}; C.concerns.forEach(function (c) { byKey[c.key] = c; });
    var notes = '';
    if (locked()) notes += '<div class="note warn">' + U().i('lock', 16) + '<div><b>Smart popups are part of Growth.</b> They collect phone numbers, like the lead popup. Set them up now; they show on your store after you upgrade. <button class="link" type="button" data-view="plan">See plans</button></div></div>';
    notes += '<div class="note' + (notes ? ' mt-s' : '') + '">' + U().i('info', 16) + '<div><b>The popup collects the number. The message is sent by your messaging platform.</b> Each number goes out as the <code>lead.captured</code> webhook with the concern (for example <code>delivery</code>), so a Retner journey can send the right message. <button class="link" type="button" data-view="integrations">Open Integrations</button></div></div>';
    S.el.innerHTML = '<div class="hello"><div>' + heading() + '<p>One small popup for what holds a shopper back, shown the moment their behaviour points to it. Everything is off until you turn it on.</p></div>' +
      '<div class="r" data-el="top">' + topChip() + '</div></div>' + notes +
      '<div class="grid g4 mt">' + kpi('ticket', 'tm', 'Popups shown', num(t.shown), 'last ' + S.days + ' days') + kpi('phone', 'tg', 'Numbers collected', num(t.numbers), t.shown ? Math.round(t.numbers / t.shown * 100) + '% of those shown' : 'no popup shown yet') +
        kpi('bag', 'tp', 'Orders after a popup', num(t.orders), 'within 7 days of seeing one') + kpi('medal', 'tg', 'Popups turned on', n.live + ' of ' + n.all, f.enabled ? 'main switch is on' : 'main switch is off') + '</div>' +
      '<div class="ps-cols mt"><div>' +
      '<div class="card sm-start"><div class="sm-steps" data-el="steps">' + steps() + '</div>' +
        '<div class="srow"><div><h4>How often</h4><p>One popup per page at most. A shopper who closes one does not see that popup again for the days you set.</p></div><div class="ctl"><div class="sm-grid">' +
          field('Popups per visit', '', '<select class="input" data-g="max_per_visit">' + [1, 2, 3, 4, 5].map(function (x) { return '<option value="' + x + '"' + (x === f.max_per_visit ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select>') +
          field('Days to stay away after a close', '', '<input class="input" type="number" min="0" max="60" inputmode="numeric" data-g="later_days" value="' + esc(f.later_days) + '">') + '</div></div></div></div>' +
      factsCard() +
      '<div class="card mt clip"><div class="ps-sec" style="padding-bottom:16px"><h3>The popups</h3><p>Each one opens on its own behaviour. Tap a popup to see it on the right; “Edit” changes its text.</p></div>' +
        grouped(GROUPS, C.concerns.map(function (c) { return c.key; }), 'More').map(function (g) { return '<div class="sm-gl">' + esc(g.t) + '</div>' + g.keys.map(function (k) { return rule(byKey[k]); }).join(''); }).join('') + '</div>' +
      '<div class="sm-float' + (S.dirty ? ' on' : '') + '" data-el="float" role="region" aria-label="Unsaved changes"><span>Unsaved changes</span>' + saveButtons() + '</div>' +
      '</div><div class="ps-right"><div class="card ps-side sm-side"><div class="sm-body"><div data-el="preview">' + preview() + '</div></div></div></div></div>';
    if (keepY) window.scrollTo(0, keepY);
  }
  function repaint(key) {
    S.el.querySelectorAll('[data-el="preview"]').forEach(function (p) { p.innerHTML = preview(); });
    (key ? [key] : Object.keys(S.form.rules)).forEach(function (k) { var c = S.el.querySelector('[data-chip="' + k + '"]'); if (c) c.innerHTML = statusChip(k); });
    var st = S.el.querySelector('[data-el="steps"]'), sw0 = st && st.querySelector('input'), hadFocus = sw0 && document.activeElement === sw0;
    if (st) { st.innerHTML = steps(); if (hadFocus) { var again = st.querySelector('input'); if (again) again.focus(); } }
    var top = S.el.querySelector('[data-el="top"]'); if (top) top.innerHTML = topChip();
    S.el.querySelectorAll('[data-act="save"]').forEach(function (b) { b.disabled = S.saving || !S.dirty; b.textContent = S.saving ? 'Saving…' : 'Save changes'; });
    S.el.querySelectorAll('[data-act="discard"]').forEach(function (b) { b.disabled = S.saving || !S.dirty; });
    var fl = S.el.querySelector('[data-el="float"]'); if (fl) fl.classList.toggle('on', S.dirty);
  }

  function onInput(e) {
    var el = e.target, f = S.form, g = el.getAttribute('data-g'), fact = el.getAttribute('data-fact'), key = el.getAttribute('data-rule'), k = el.getAttribute('data-k');
    if (!g && !fact && !key) return;
    // Typing was already taken on "input". Repainting again on "change" (the field losing focus) would swap the
    // element under a click that is in progress, and that click would be lost.
    if (e.type === 'change' && el.type !== 'checkbox' && el.tagName !== 'SELECT') return;
    // A switch reports on "change" only; some browsers also send "input" for it.
    if (e.type === 'input' && el.type === 'checkbox') return;
    var val = el.type === 'checkbox' ? el.checked : el.value;
    if (g === 'enabled') f.enabled = val;
    else if (g) f[g] = Math.max(g === 'later_days' ? 0 : 1, Math.min(g === 'later_days' ? 60 : 5, parseInt(val, 10) || 0));
    else if (fact) f.facts[fact] = val;
    else if (k === 'lines' || k === 'lines_b') { var list = f.rules[key][k].slice(); while (list.length < 3) list.push(''); list[Number(el.getAttribute('data-i'))] = val; f.rules[key][k] = list; }
    else f.rules[key][k] = val;
    S.dirty = true;
    if (key && key !== S.pick) { S.pick = key; S.which = 'a'; }
    // A switch changes what the page shows; typing only repaints the preview (the field keeps its focus).
    if (el.type === 'checkbox') { if (key && k !== 'enabled') S.open = key; return render(); }
    repaint(null);
  }
  function clean() {
    var f = JSON.parse(JSON.stringify(S.form));
    Object.keys(f.facts).forEach(function (k) { if (typeof f.facts[k] === 'string') f.facts[k] = f.facts[k].trim(); });
    Object.keys(f.rules).forEach(function (k) { ['lines', 'lines_b'].forEach(function (l) { f.rules[k][l] = (f.rules[k][l] || []).map(function (x) { return String(x || '').trim(); }).filter(Boolean); }); });
    return f;
  }
  function save() {
    if (S.saving || !S.dirty) return;
    S.saving = true; repaint();
    var done = function (r) {
      S.saving = false;
      if (!r || !r.ok || !r.data || !r.data.success) {
        if (S.toast) S.toast((r && r.data && r.data.error) || 'Could not save. Please check your connection and try again.', 'err');
        if (r && r.data && r.data.locked) { S.form.enabled = false; S.data.lead_popup_unlocked = false; }
        return render();
      }
      S.data.smart = r.data.smart; S.form = JSON.parse(JSON.stringify(r.data.smart)); S.dirty = false;
      render();
      if (S.toast) S.toast(S.form.enabled ? 'Saved. Shoppers see the change within 5 minutes.' : 'Saved. Smart popups are off.', 'ok');
    };
    S.api('/my-store/popup', { method: 'POST', body: { smart: clean() } }).then(done, function () { done(null); });
  }
  function insertFact(key, factKey) {
    var sel = function (l) { return '[data-rule="' + key + '"][data-k="' + l.k + '"]' + (l.i === null ? '' : '[data-i="' + l.i + '"]'); };
    var live = document.activeElement, t = null, pos = null;
    if (live && live.getAttribute && live.getAttribute('data-rule') === key && live.type === 'text') t = live;
    else if (S.last && S.last.rule === key) { t = S.el.querySelector(sel(S.last)); pos = S.last.pos; }
    if (!t) {
      // No field was chosen: the first empty line takes it.
      t = [0, 1, 2].map(function (i) { return S.el.querySelector(sel({ k: 'lines', i: i })); }).filter(function (x) { return x && !x.value.trim(); })[0];
      if (!t) { if (S.toast) S.toast('Click into the field where the fact should go, then tap the fact again.', 'err'); return; }
    }
    var v = t.value, a = t === live && t.selectionStart !== null ? t.selectionStart : (pos === null || pos > v.length ? v.length : pos);
    var b = t === live && t.selectionEnd !== null ? t.selectionEnd : a, ins = '{' + factKey + '}';
    var next = v.slice(0, a) + (a > 0 && !/\s$/.test(v.slice(0, a)) && t !== live ? ' ' : '') + ins + v.slice(b);
    if (t.maxLength > 0 && next.length > t.maxLength) { if (S.toast) S.toast('That makes the text too long. Shorten it first.', 'err'); return; }
    t.value = next;
    var at = next.length - v.slice(b).length;
    try { t.focus(); t.setSelectionRange(at, at); } catch (err) {}
    t.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function remember(e) {
    var t = e.target;
    if (!t.getAttribute || !t.getAttribute('data-rule') || t.type !== 'text') return;
    var i = t.getAttribute('data-i');
    S.last = { rule: t.getAttribute('data-rule'), k: t.getAttribute('data-k'), i: i === null ? null : Number(i), pos: e.type === 'focusout' ? t.selectionStart : null };
  }
  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b || !S.el.contains(b)) return;
    var act = b.getAttribute('data-act'), c = b.getAttribute('data-c');
    if (act === 'open') {
      // Wide screens: a tap on the row shows it in the preview beside the list, "Edit" opens the text.
      // Narrow screens have the preview inside the editor, so the row opens it too.
      var isBtn = b.tagName === 'BUTTON', narrow = !!(window.matchMedia && window.matchMedia('(max-width:1100px)').matches);
      if (isBtn) S.open = S.open === c ? null : c; else if (narrow) S.open = c;
      if (S.pick !== c) S.which = 'a';
      S.pick = c; return render();
    }
    if (act === 'which') { S.which = b.getAttribute('data-w'); return repaint(S.pick); }
    if (act === 'ins') return insertFact(c, b.getAttribute('data-f'));
    if (act === 'reset') {
      var d = cat(c).defaults, r = S.form.rules[c];
      r.title = d.title; r.lines = d.lines.slice(); r.button = d.button; r.field_label = d.field_label;
      S.dirty = true; S.last = null; return render();
    }
    if (act === 'save') return save();
    if (act === 'discard') { S.form = JSON.parse(JSON.stringify(S.data.smart)); S.dirty = false; S.last = null; return render(); }
  }
  // A fact button must not take the focus away from the field the fact goes into.
  function onDown(e) { var b = e.target.closest && e.target.closest('[data-act="ins"]'); if (b) e.preventDefault(); }

  function load() {
    var el = S.el;
    el.innerHTML = '<div class="hello"><div>' + heading() + '<p>Loading…</p></div></div><div class="grid g4">' + [1, 2, 3, 4].map(function () { return '<div class="card kpi"><span class="skel">Loading data</span><div class="n"><span class="skel">0000</span></div><span class="skel">loading</span></div>'; }).join('') + '</div>';
    var fail = function (msg) { el.innerHTML = '<div class="hello"><div>' + heading() + '</div></div>' + U().empty('', 'Could not load the smart popups', esc(msg || 'Please refresh the page.')); };
    Promise.all([S.api('/my-store/popup'), S.api('/my-store/smart-popups/stats?days=' + S.days).catch(function () { return null; })]).then(function (rs) {
      if (S.el !== el) return;
      var r = rs[0];
      if (!r || !r.ok || !r.data || !r.data.success || !r.data.smart || !r.data.smart_catalogue) return fail(r && r.data && r.data.error);
      S.data = r.data; S.form = JSON.parse(JSON.stringify(r.data.smart)); S.dirty = false;
      S.stats = rs[1] && rs[1].ok && rs[1].data && rs[1].data.success ? rs[1].data : null;
      render();
    }, function () { if (S.el === el) fail(); });
  }

  window.RetnerSmartPopups = {
    mount: function (el, opts) {
      if (!el) return;
      style();
      S.api = opts.api; S.toast = opts.toast;
      if (S.el !== el) {
        S.el = el;
        el.addEventListener('input', onInput); el.addEventListener('change', onInput); el.addEventListener('click', onClick);
        el.addEventListener('mousedown', onDown); el.addEventListener('focusin', remember); el.addEventListener('focusout', remember);
      }
      // Coming back to the page keeps unsaved work.
      if (S.form && S.dirty) return render();
      load();
    },
  };
})();
