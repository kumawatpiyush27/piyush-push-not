/* Smart popups: one small popup per hesitation, shown on the storefront the moment
 * a shopper's behaviour points to it (see smart-popups.js on the server and
 * retner-smart.js in the Shopify app).
 * RetnerSmartPopups.mount(el, { api, toast })
 * Settings: GET/POST /my-store/popup (the `smart` part). Results: GET /my-store/smart-popups/stats.
 */
(function () {
  'use strict';
  var S = { el: null, api: null, toast: null, data: null, form: null, stats: null, open: null, pick: 'delivery', which: 'a', filter: 'all', listY: 0, saving: false, dirty: false, days: 30, last: null };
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

  var CSS = '.sm-ic{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none}.sm-ic.s{width:30px;height:30px;border-radius:9px}.sm-ic.l{width:52px;height:52px;border-radius:16px}' +
    '.sm-ic.k{background:var(--kt);color:var(--kd)}.sm-ic.m{background:var(--mt);color:#9A5B00}.sm-ic.p{background:var(--pt);color:#C2183F}.sm-ic.n{background:var(--sunk);color:var(--ink2)}' +
    // the three steps
    '.sm-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}.sm-st{display:flex;gap:12px;align-items:flex-start;padding:20px 22px;border-left:1px solid var(--line)}.sm-st:first-child{border-left:0}' +
    '.sm-st .n{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;flex:none;font-size:12.5px;font-weight:600;background:var(--sunk);color:var(--ink2)}.sm-st.done .n{background:var(--kd);color:#fff}' +
    '.sm-st b{display:block;font-weight:500;font-size:14px;line-height:1.35}.sm-st small{display:block;font-size:12.5px;color:var(--ink3);margin-top:2px}.sm-st .g{flex:1;min-width:0}' +
    '.sm-start .srow{border-top:1px solid var(--line)}' +
    // store facts: one panel per group
    '.sm-fgs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.sm-fg{padding:18px 24px 6px;border-top:1px solid var(--line);min-width:0}.sm-fg:nth-child(odd){border-right:1px solid var(--line)}' +
    '.sm-fgh{display:flex;gap:10px;align-items:flex-start;margin-bottom:14px}.sm-fgh b{display:block;font-weight:500;font-size:14px}.sm-fgh small{display:block;font-size:12px;color:var(--ink3);margin-top:2px;line-height:1.4}' +
    '.sm-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 14px}.sm-facts .wide{grid-column:1/-1}' +
    '.sm-tog{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:42px;padding:0 14px;border:1px solid var(--line2);border-radius:14px;background:#fff;font-size:14px}.sm-tog.on{border-color:var(--kd);background:var(--kt)}' +
    // the cards
    '.sm-bar{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;flex-wrap:wrap;margin:30px 0 16px}.sm-bar h3{font-family:var(--serif);font-weight:400;font-size:26px;letter-spacing:-.01em;line-height:1.15}.sm-bar p{font-size:13px;color:var(--ink3);margin-top:3px}' +
    '.sm-card .h2 .sm-tl{cursor:pointer;display:flex;flex:none}.sm-eh .tile{width:52px;height:52px;border-radius:16px}.sm-card .h2 b{cursor:pointer}.sm-card .flow .chip svg{width:13px;height:13px;color:var(--ink3)}.sm-card .warnline button{font-weight:500;text-decoration:underline;color:inherit;font-size:inherit}' +
    '.sm-card.sm-wait .ast{opacity:.55}.sm-none-card{grid-column:1/-1;padding:34px 24px;text-align:center;color:var(--ink3);font-size:13.5px}' +
    // the editor page
    '.sm-back{margin-bottom:14px}.sm-eh{display:flex;gap:16px;align-items:center}.sm-eh h1{font-size:34px}.sm-eh p{margin-top:4px}.sm-on{display:flex;gap:10px;align-items:center;font-size:13.5px;color:var(--ink2)}' +
    '.sm-sec{padding:4px 24px 8px}.sm-sech{display:flex;justify-content:space-between;align-items:center;gap:10px}.sm-sech .link{font-size:12.5px;color:var(--ink3)}' +
    '.sm-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}' +
    '.sm-ins{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:-2px 0 14px;font-size:12.5px;color:var(--ink3)}' +
    '.sm-ins button{height:26px;padding:0 10px;border-radius:999px;border:1px solid var(--line2);background:#fff;font-size:12px;color:var(--ink2);white-space:nowrap}.sm-ins button:hover{border-color:var(--kd);color:var(--kd)}.sm-ins button.off{border-style:dashed;color:var(--ink3)}' +
    '.sm-check{display:flex;gap:12px;align-items:flex-start;font-size:13.5px;margin-bottom:14px}.sm-check .switch{margin-top:1px}.sm-check small{display:block;font-size:12px;color:var(--ink3);margin-top:1px}' +
    '.sm-inline{display:none}.sm-inline .sm-in{padding:18px 20px}' +
    // pictures
    '.sm-pics{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px}.sm-pic{position:relative;width:104px;height:78px;border-radius:12px;overflow:hidden;background:var(--sunk);border:1px solid var(--line2)}' +
    '.sm-pic img{width:100%;height:100%;object-fit:cover;display:block}.sm-pic .n{position:absolute;left:6px;top:6px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:rgba(32,41,35,.75);color:#fff;font-size:11px;line-height:18px;text-align:center}' +
    '.sm-pic .n,.sm-pic .b{z-index:2}.sm-pic .b{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-between;padding:4px;background:linear-gradient(0deg,rgba(0,0,0,.55),transparent)}' +
    '.sm-pic .b span{display:flex;gap:4px}.sm-pic .b button{flex:none;width:24px;height:24px;border-radius:50%;background:rgba(255,255,255,.95);color:var(--ink);font-size:14px;line-height:1;display:grid;place-items:center}.sm-pic .b button:disabled{opacity:.35}.sm-pic .b button.del{color:#C2183F}' +
    '.sm-pic.bad::after{content:"Cannot load";position:absolute;inset:0;z-index:1;display:grid;place-items:center;padding-bottom:22px;font-size:11px;color:#C2183F;background:var(--pt)}' +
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
    '.smp .pics{position:relative;margin:-22px -18px 16px;border-radius:20px 20px 0 0;overflow:hidden;background:#f3f4f6}.smp .strip{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none}.smp .strip::-webkit-scrollbar{display:none}' +
    '.smp .strip img{flex:0 0 100%;width:100%;height:160px;object-fit:cover;scroll-snap-align:center;display:block}@supports (aspect-ratio:1){.smp .strip img{height:auto;aspect-ratio:2/1}}.smp .pics.fit img{object-fit:contain}' +
    '.smp .dots{position:absolute;left:0;right:0;bottom:8px;display:flex;justify-content:center;gap:5px;pointer-events:none}.smp .dots i{width:6px;height:6px;border-radius:3px;background:rgba(255,255,255,.65);box-shadow:0 0 0 1px rgba(0,0,0,.1)}.smp .dots i.on{width:14px;background:#fff}' +
    '.smp.haspic .x{background:rgba(255,255,255,.94);box-shadow:0 1px 4px rgba(0,0,0,.22);z-index:1}.smp.haspic .grab{background:rgba(255,255,255,.9);z-index:1}' +
    '.smp .grab{position:absolute;top:8px;left:50%;width:36px;height:4px;margin-left:-18px;border-radius:2px;background:#e5e7eb}' +
    '.smp .smh{display:flex;gap:12px;align-items:center;margin:0 36px 12px 0;padding:0}.smp.haspic .smh{margin-right:0}.smp .smi{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none;background:var(--t);color:var(--a)}' +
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
    // a message must not sit on top of the save buttons
    'body:has(.sm-float.on) .toast{bottom:86px}@media (max-width:760px){body:has(.sm-float.on) .toast{bottom:154px}}' +
    '@media (max-width:1100px){.sm-side{display:none}.sm-inline{display:block}}' +
    '@media (max-width:900px){.sm-fgs{grid-template-columns:1fr}.sm-fg:nth-child(odd){border-right:0}}' +
    '@media (max-width:760px){.sm-steps{grid-template-columns:1fr}.sm-st{border-left:0;border-top:1px solid var(--line);padding:16px}.sm-st:first-child{border-top:0}.sm-fg{padding:16px 16px 4px}.sm-facts,.sm-grid{grid-template-columns:1fr}' +
    '.sm-sec{padding:4px 16px 8px}.sm-eh h1{font-size:26px}.sm-eh .tile{width:44px!important;height:44px!important;border-radius:14px}.sm-float.on{bottom:84px}.sm-bar{margin-top:24px}}';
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

  // What sets a popup off and what it gives, in a few words (the cards show it like the Automations page).
  var FLOW = {
    discount: ['Tries a coupon', 'Offer on WhatsApp'], delivery: ['Checks a pincode', 'Delivery answer'], trust: ['Reads the reviews', 'Proof they can trust'],
    stock: ['Sees sold out', 'Back-in-stock alert'], cart_exit: ['Leaves with a cart', 'Cart link'], returns: ['Opens returns info', 'Returns answer'],
    size: ['Opens the size chart', 'Help with the size'], option: ['Keeps switching options', 'Help choosing'], payment: ['Opens payment options', 'Ways to pay'],
    help: ['Looks for help', 'A call back'], not_found: ['Search finds nothing', 'Closest products'], compare: ['Compares products', 'Why shop here'], bulk: ['Raises the quantity', 'Bulk prices'],
  };
  // The picture tiles of the cards, the same set the Automations page uses.
  var LOOK = { discount: ['coupon', 'tp'], delivery: ['scooter', 'tg'], trust: ['medal', 'tm'], stock: ['alarm', 'tp'], cart_exit: ['bag', 'tp'], returns: ['plane', 'tg'], size: ['chart', 'tg'],
    option: ['bottle', 'tg'], payment: ['cash', 'tm'], help: ['phone', 'tg'], not_found: ['megaphone', 'tm'], compare: ['coins', 'tm'], bulk: ['ticket', 'tm'] };
  function bigTile(key) { var l = LOOK[key]; return l ? U().tile(l[0], l[1], 52) : '<span class="sm-ic l ' + tintOf(key) + '">' + ico(key, 26) + '</span>'; }
  function ready(key) { return !!variant(key, 'a'); }
  function statusChip(key) {
    var r = S.form.rules[key];
    if (!ready(key)) return U().chip(missingFacts(key, 'a').length ? 'Needs store facts' : 'Needs a title or a line', 'warn sm');
    if (!r.enabled) return U().chip('Off', 'mute sm');
    return S.form.enabled ? U().chip('Live', 'ok sm') : U().chip('On', 'cv sm');
  }
  function needsLine(key) {
    // Name the facts that are typed first; a yes/no fact alone is named only when nothing else is missing.
    var m = missingFacts(key, 'a', true); if (!m.length) m = missingFacts(key, 'a');
    return m.map(short).join(', ');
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
  function pics(r) {
    var list = r.images || [];
    if (!list.length) return '';
    return '<div class="pics' + (r.image_fit === 'contain' ? ' fit' : '') + '"><div class="strip">' + list.map(function (u) { return '<img src="' + esc(u) + '" alt="" draggable="false" onerror="this.remove()">'; }).join('') + '</div>' +
      (list.length > 1 ? '<div class="dots">' + list.map(function (u, i) { return '<i' + (i ? '' : ' class="on"') + '></i>'; }).join('') + '</div>' : '') + '</div>';
  }
  function popup(key, v, r) {
    var b = S.data.brand || {}, l = S.data.lead || {};
    var accent = /^#[0-9a-f]{6}$/i.test(b.accent || '') ? b.accent : (/^#[0-9a-f]{6}$/i.test(l.accent || '') ? l.accent : '#111111');
    var n = parseInt(accent.slice(1), 16), on = (((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000) > 150 ? '#111111' : '#ffffff';
    var CC = { IN: '+91', US: '+1', GB: '+44', AE: '+971', SA: '+966', SG: '+65', AU: '+61', CA: '+1', DE: '+49', FR: '+33', NP: '+977', BD: '+880', LK: '+94', MY: '+60' };
    var consent = l.consent_text || '', pic = pics(r);
    return '<div class="smp' + (pic ? ' haspic' : '') + '" style="--a:' + accent + ';--on:' + on + '">' + pic + '<span class="grab"></span><span class="x">×</span>' +
      '<div class="smh"><span class="smi">' + ico(key, 21) + '</span><h5>' + esc(v.title) + '</h5></div>' +
      (v.lines.length ? '<ul>' + v.lines.map(function (x) { return '<li' + (/^[“"]/.test(x) ? ' class="plain"' : '') + '>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
      (r.ask ? (v.field_label ? '<span class="fl">' + esc(v.field_label) + '</span>' : '') + '<div class="sr"><span class="cc">' + (CC[l.country] || '+91') + '</span><span class="ph">Mobile number</span></div>' +
        (consent ? '<div class="ok"><i></i><span>' + esc(consent) + '</span></div>' : '') : '') +
      '<div class="go">' + esc(v.button) + '</div>' + (r.ask ? '<div class="no">Not now</div>' : '') +
      (l.show_brand !== false ? '<div class="by">' + ico('lock', 11) + 'Secured by Retner</div>' : '') + '<div class="hm"></div></div>';
  }
  function preview() {
    var key = S.open || S.pick, c = cat(key), r = S.form.rules[key], which = S.which === 'b' && r.ab ? 'b' : 'a', v = variant(key, which);
    var head = '<div class="sm-ph"><span class="sm-ic ' + tintOf(key) + '">' + ico(key, 20) + '</span><div><h4>Preview</h4><p>On a phone. On a computer it sits bottom-right.</p></div></div>';
    var tabs = r.ab ? '<div class="sm-tabs"><button type="button" class="btn sm ' + (which === 'a' ? 'k' : 'o') + '" data-act="which" data-w="a">Text A</button><button type="button" class="btn sm ' + (which === 'b' ? 'k' : 'o') + '" data-act="which" data-w="b">Text B</button></div>' : '';
    // A popup that waits for store facts is still drawn, with example values, so its design can be seen.
    var miss = missingFacts(key, which), gaps = missingFacts(key, which, true), sample = false;
    if (!v) { v = variant(key, which, true); sample = !!v; }
    if (!v) return head + tabs + '<div class="sm-stage"><p class="sm-none">Nothing to show yet. Write a title or a line of text for this popup.</p></div>';
    var note = sample ? '<p class="sm-note warn"><b>Example values.</b> This is how it will look. Shoppers see it once you fill in the store facts this popup uses: ' + esc(miss.join(', ')) + '.</p>'
      : (gaps.length ? '<p class="sm-note">Left out for now: the line that uses “' + esc(gaps.join('”, “')) + '”. Fill it in under Store facts to show it.</p>' : '');
    return head + tabs + '<div class="sm-stage">' + (sample ? '<span class="sm-tag">Example</span>' : '') +
      '<div class="sm-phone"><div class="sm-pg"><div class="im"></div><i class="a"></i><i class="b"></i></div>' + popup(key, v, r) + '</div></div>' + note;
  }
  // The dots of a picture strip follow the picture in view.
  function wirePics() {
    S.el.querySelectorAll('.smp .strip').forEach(function (strip) {
      if (strip.__wired) return; strip.__wired = true;
      strip.addEventListener('scroll', function () {
        var dots = strip.parentNode.querySelectorAll('.dots i'), n = strip.clientWidth ? Math.round(strip.scrollLeft / strip.clientWidth) : 0;
        dots.forEach(function (d, i) { d.className = i === n ? 'on' : ''; });
      });
    });
  }
  function insertRow(key) {
    var F = S.data.smart_catalogue.facts || [];
    return '<div class="sm-ins"><span>Add a store fact:</span>' + F.map(function (x) {
      return '<button type="button" data-act="ins" data-c="' + key + '" data-f="' + x.key + '" class="' + (empty(x.key) ? 'off' : '') + '" title="' + esc(empty(x.key) ? 'Not filled in yet under Store facts' : '{' + x.key + '}') + '">' + esc(short(x.label)) + '</button>';
    }).join('') + '</div>';
  }
  function factField(k) {
    var x = facts()[k], f = S.form;
    if (x.type === 'bool') return field(x.label, '', '<div class="sm-tog' + (f.facts[k] ? ' on' : '') + '"><span>' + (f.facts[k] ? 'Yes' : 'No') + '</span>' + sw('data-fact="' + k + '"', f.facts[k], x.label) + '</div>');
    return field(x.label, '', text('data-fact="' + k + '"', f.facts[k], x.max, x.hint), x.max > 40 ? 'wide' : '');
  }
  function usedFacts(key) {
    var r = S.form.rules[key], out = [];
    textsOf(key, 'a').concat(r.ab ? textsOf(key, 'b') : []).concat([r.field_label]).forEach(function (t) { needs(t).forEach(function (k) { if (out.indexOf(k) === -1) out.push(k); }); });
    return out;
  }
  function sec(title, sub, body, right) { return '<div class="card mt"><div class="ps-sec" style="padding-bottom:14px"><div class="sm-sech"><h3>' + title + '</h3>' + (right || '') + '</div>' + (sub ? '<p>' + sub + '</p>' : '') + '</div><div class="sm-sec">' + body + '</div></div>'; }
  function picturesCard(key) {
    var r = S.form.rules[key], list = r.images || [], max = S.data.smart_max_images || 5;
    var thumbs = list.length ? '<div class="sm-pics">' + list.map(function (u, i) {
      return '<div class="sm-pic"><img src="' + esc(u) + '" alt="" onerror="this.parentNode.classList.add(\'bad\')"><span class="n">' + (i + 1) + '</span><div class="b">' +
        '<span><button type="button" data-act="pic-move" data-i="' + i + '" data-d="-1" aria-label="Move picture ' + (i + 1) + ' earlier"' + (i ? '' : ' disabled') + '>‹</button> ' +
        '<button type="button" data-act="pic-move" data-i="' + i + '" data-d="1" aria-label="Move picture ' + (i + 1) + ' later"' + (i < list.length - 1 ? '' : ' disabled') + '>›</button></span>' +
        '<button type="button" class="del" data-act="pic-del" data-i="' + i + '" aria-label="Remove picture ' + (i + 1) + '">×</button></div></div>';
    }).join('') + '</div>' : '';
    var add = list.length >= max ? '<p class="hint" style="margin-bottom:14px">' + max + ' pictures is the most a popup can have. Remove one to add another.</p>'
      : '<div class="field"><label>' + (list.length ? 'Add another picture' : 'Add a picture') + '<span>optional</span></label><div data-el="picker"></div></div>';
    var fit = list.length ? field('How the picture fits', '', '<select class="input" data-rule="' + key + '" data-k="image_fit"><option value="cover"' + (r.image_fit === 'contain' ? '' : ' selected') + '>Fill the space (the edges may be cut)</option><option value="contain"' + (r.image_fit === 'contain' ? ' selected' : '') + '>Show the whole picture</option></select>') : '';
    return sec('Pictures', key === 'trust' ? 'Optional. Add photos of reviews or happy customers: one picture sits on top of the popup, two or more slide as a carousel.' : 'Optional. One picture sits on top of the popup; two or more slide as a carousel. Leave it empty for a popup without a picture.', thumbs + add + fit,
      list.length ? U().chip(list.length + ' of ' + max, 'mute sm') : '');
  }
  function editorPage(key) {
    var c = cat(key), r = S.form.rules[key], a = 'data-rule="' + key + '" ', st = statOf(key), canCode = S.data.smart_can_give_code, used = usedFacts(key);
    var line = function (list, k, i) { return text(a + 'data-k="' + k + '" data-i="' + i + '"', list[i] || '', 90, i === 0 ? 'A line of text' : 'Optional'); };
    var rate = function (x) { return x.shown ? Math.round(x.numbers / x.shown * 100) + '%' : '—'; };
    var ast = function (x) { return '<div class="ast"><div><b class="num">' + num(x.shown) + '</b><small>Shown · ' + S.days + 'd</small></div><div><b class="num">' + num(x.numbers) + '</b><small>Numbers · ' + rate(x) + '</small></div><div><b class="num">' + num(x.orders) + '</b><small>Orders</small></div></div>'; };
    return '<div class="sm-back"><button class="btn o sm" type="button" data-act="back">← All popups</button></div>' +
      '<div class="hello"><div class="sm-eh">' + bigTile(key) + '<div><h1>' + esc(c.label) + '</h1><p>' + esc(c.when) + '</p></div></div>' +
        '<div class="r"><span data-chip="' + key + '">' + statusChip(key) + '</span><label class="sm-on">' + sw(a + 'data-k="enabled"', r.enabled, 'Turn on: ' + c.label) + '<span>' + (r.enabled ? 'On' : 'Off') + '</span></label></div></div>' +
      '<div class="ps-cols"><div>' +
      sec('What the popup says', '',
        field('Title', '', text(a + 'data-k="title"', r.title, 60)) +
        '<div class="sm-grid">' + field('Line 1', '', line(r.lines, 'lines', 0)) + field('Line 2', '', line(r.lines, 'lines', 1)) + field('Line 3', '', line(r.lines, 'lines', 2)) + field('Button', '', text(a + 'data-k="button"', r.button, 30)) + '</div>' +
        insertRow(key) +
        '<p class="hint" style="margin:-6px 0 14px">A store fact shows as a word in {curly brackets} and is replaced by what you typed under Store facts. A line whose fact is empty is left out.</p>',
        '<button class="link" type="button" data-act="reset" data-c="' + key + '">Reset to the default text</button>').replace('class="card mt"', 'class="card"') +
      '<div class="card mt sm-inline"><div class="sm-in"><div data-el="preview">' + preview() + '</div></div></div>' +
      (used.length ? sec('Store facts this popup uses', 'Shared by all your popups. A fact you leave empty drops its line.', '<div class="sm-facts">' + used.map(factField).join('') + '</div>') : '') +
      picturesCard(key) +
      sec('Phone number', '',
        '<div class="sm-check">' + sw(a + 'data-k="ask"', r.ask, 'Ask for a phone number') + '<div>Ask for a phone number<small>Off = the popup only gives the answer. Shoppers whose number you already have never see the field.</small></div></div>' +
        (r.ask ? field('Text above the number field', 'optional', text(a + 'data-k="field_label"', r.field_label, 60)) +
          '<div class="sm-check">' + sw(a + 'data-k="give_code"', r.give_code && canCode, 'Give the lead popup reward', !canCode) + '<div>Give the reward of your lead popup<small>' + (canCode ? 'The shopper sees the coupon code right after leaving the number.' : 'Set a reward code in Popups → Lead popup first.') + '</small></div></div>' : '')) +
      sec('A/B test', '',
        '<div class="sm-check">' + sw(a + 'data-k="ab"', r.ab, 'Test a second text') + '<div>Test a second text<small>Half of the shoppers see text A, half see text B. Empty fields use text A.</small></div></div>' +
        (r.ab ? field('Title B', '', text(a + 'data-k="title_b"', r.title_b, 60)) +
          '<div class="sm-grid">' + field('Line 1 B', '', line(r.lines_b, 'lines_b', 0)) + field('Line 2 B', '', line(r.lines_b, 'lines_b', 1)) + field('Line 3 B', '', line(r.lines_b, 'lines_b', 2)) + field('Button B', '', text(a + 'data-k="button_b"', r.button_b, 30)) + '</div>' : '')) +
      sec('Results', '', (r.ab ? '<p class="hint" style="margin-bottom:8px">Text A</p>' + ast(st.a) + '<p class="hint" style="margin:14px 0 8px">Text B</p>' + ast(st.b) : ast(st)) + '<div style="height:16px"></div>') +
      floatBar() +
      '</div><div class="ps-right"><div class="card ps-side sm-side"><div class="sm-body"><div data-el="preview">' + preview() + '</div></div></div></div></div>';
  }
  function card(c) {
    var key = c.key, r = S.form.rules[key], st = statOf(key), ok = ready(key), live = r.enabled && ok, flow = FLOW[key] || ['A behaviour', 'A popup'], n = (r.images || []).length;
    return '<div class="card auto sm-card' + (r.enabled ? '' : ' off') + (ok ? '' : ' sm-wait') + '" data-row="' + key + '">' +
      '<div class="h2"><span class="sm-tl" data-act="open" data-c="' + key + '">' + bigTile(key) + '</span><div><b data-act="open" data-c="' + key + '">' + esc(c.label) + ' <span data-chip="' + key + '">' + statusChip(key) + '</span></b><p>' + esc(c.when) + '</p></div></div>' +
      '<div class="flow"><span class="chip">' + esc(flow[0]) + '</span>' + U().i('arr') + '<span class="chip">' + esc(r.ask ? flow[1] : 'Answer only') + '</span>' +
        (r.ask ? '<span class="chip">+ number</span>' : '') + (n ? '<span class="chip">' + n + (n > 1 ? ' pictures' : ' picture') + '</span>' : '') + (r.ab ? '<span class="chip">A/B</span>' : '') + '</div>' +
      (ok ? '' : '<div class="warnline">' + (missingFacts(key, 'a').length ? 'Shows after you fill in: ' + esc(needsLine(key)) + '. ' : 'Needs a title or a line of text. ') + '<button type="button" data-act="open" data-c="' + key + '">Set it up →</button></div>') +
      '<div class="ast"><div><b class="num">' + num(st.shown) + '</b><small>Shown · ' + S.days + 'd</small></div><div><b class="num">' + num(st.numbers) + '</b><small>Numbers</small></div><div><b class="num">' + num(st.orders) + '</b><small>Orders</small></div></div>' +
      '<div class="ft">' + sw('data-rule="' + key + '" data-k="enabled"', r.enabled, 'Turn on: ' + c.label) + '<span>' + (live ? (S.form.enabled ? 'Live' : 'On') : (r.enabled ? 'On · waiting' : 'Off')) + '</span>' +
      '<button class="btn sm ' + (r.enabled ? 'o' : 'k') + '" type="button" data-act="open" data-c="' + key + '">' + (r.enabled ? 'Edit' : 'Set up') + '</button></div></div>';
  }
  function ordered() {
    var C = S.data.smart_catalogue, byKey = {}, out = [];
    C.concerns.forEach(function (c) { byKey[c.key] = c; });
    grouped(GROUPS, C.concerns.map(function (c) { return c.key; }), 'More').forEach(function (g) { g.keys.forEach(function (k) { out.push(byKey[k]); }); });
    return out;
  }
  function passes(c) {
    var r = S.form.rules[c.key];
    return S.filter === 'on' ? r.enabled : S.filter === 'off' ? !r.enabled : S.filter === 'needs' ? !ready(c.key) : true;
  }
  function grid() {
    var list = ordered().filter(passes);
    return list.length ? list.map(card).join('') : '<div class="card sm-none-card">No popup in this list.</div>';
  }
  function filterBar() {
    var all = ordered(), on = all.filter(function (c) { return S.form.rules[c.key].enabled; }).length, needsN = all.filter(function (c) { return !ready(c.key); }).length;
    var b = function (k, label, n) { return '<button type="button" data-act="filter" data-f="' + k + '" class="' + (S.filter === k ? 'on' : '') + '">' + label + '<span>' + n + '</span></button>'; };
    return '<div class="seg">' + b('all', 'All', all.length) + b('on', 'On', on) + b('off', 'Off', all.length - on) + (needsN || S.filter === 'needs' ? b('needs', 'Needs facts', needsN) : '') + '</div>';
  }
  function saveButtons() {
    return '<button class="btn o" type="button" data-act="discard"' + (S.dirty && !S.saving ? '' : ' disabled') + '>Discard</button>' +
      '<button class="btn k" type="button" data-act="save"' + (S.saving || !S.dirty ? ' disabled' : '') + '>' + (S.saving ? 'Saving…' : 'Save changes') + '</button>';
  }
  function floatBar() { return '<div class="sm-float' + (S.dirty ? ' on' : '') + '" data-el="float" role="region" aria-label="Unsaved changes"><span>Unsaved changes</span>' + saveButtons() + '</div>'; }
  function factsCard() {
    var C = S.data.smart_catalogue, f = S.form, n = counts();
    var usedIn = function (keys) {
      var out = [];
      C.concerns.forEach(function (c) { if (usedFacts(c.key).some(function (k) { return keys.indexOf(k) !== -1; })) out.push(c.label); });
      return out.length ? 'Used in: ' + out.join(', ') + '.' : 'Not used in any popup right now.';
    };
    return '<div class="card mt" data-el="facts"><div class="ps-sec" style="padding-bottom:16px"><h3>Store facts</h3><p>Typed once, used in every popup. A popup that needs a fact you left empty is not shown, so shoppers never see an empty promise. ' + n.filled + ' of ' + n.textFacts + ' filled.</p></div><div class="sm-fgs">' +
      grouped(FACT_GROUPS, C.facts.map(function (x) { return x.key; }), 'More').map(function (g) {
        return '<div class="sm-fg"><div class="sm-fgh"><span class="sm-ic s ' + g.tint + '">' + ico(g.ic, 16) + '</span><div><b>' + esc(g.t) + '</b><small>' + esc(usedIn(g.keys)) + '</small></div></div><div class="sm-facts">' + g.keys.map(factField).join('') + '</div></div>';
      }).join('') + '</div></div>';
  }
  function heading() { return '<h1>Smart <em>popups.</em></h1>'; }
  function listPage() {
    var d = S.data, f = S.form, t = (S.stats && S.stats.total) || { shown: 0, numbers: 0, orders: 0 }, n = counts();
    var notes = '';
    if (locked()) notes += '<div class="note warn">' + U().i('lock', 16) + '<div><b>Smart popups are part of Growth.</b> They collect phone numbers, like the lead popup. Set them up now; they show on your store after you upgrade. <button class="link" type="button" data-view="plan">See plans</button></div></div>';
    notes += '<div class="note' + (notes ? ' mt-s' : '') + '">' + U().i('info', 16) + '<div><b>The popup collects the number. The message is sent by your messaging platform.</b> Each number goes out as the <code>lead.captured</code> webhook with the concern (for example <code>delivery</code>), so a Retner journey can send the right message. <button class="link" type="button" data-view="integrations">Open Integrations</button></div></div>';
    return '<div class="hello"><div>' + heading() + '<p>One small popup for what holds a shopper back, shown the moment their behaviour points to it. Everything is off until you turn it on.</p></div>' +
      '<div class="r" data-el="top">' + topChip() + '</div></div>' + notes +
      '<div class="grid g4 mt">' + kpi('ticket', 'tm', 'Popups shown', num(t.shown), 'last ' + S.days + ' days') + kpi('phone', 'tg', 'Numbers collected', num(t.numbers), t.shown ? Math.round(t.numbers / t.shown * 100) + '% of those shown' : 'no popup shown yet') +
        kpi('bag', 'tp', 'Orders after a popup', num(t.orders), 'within 7 days of seeing one') + kpi('medal', 'tg', 'Popups turned on', n.live + ' of ' + n.all, f.enabled ? 'main switch is on' : 'main switch is off') + '</div>' +
      '<div class="card sm-start mt"><div class="sm-steps" data-el="steps">' + steps() + '</div>' +
        '<div class="srow"><div><h4>How often</h4><p>One popup per page at most. A shopper who closes one does not see that popup again for the days you set.</p></div><div class="ctl"><div class="sm-grid">' +
          field('Popups per visit', '', '<select class="input" data-g="max_per_visit">' + [1, 2, 3, 4, 5].map(function (x) { return '<option value="' + x + '"' + (x === f.max_per_visit ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select>') +
          field('Days to stay away after a close', '', '<input class="input" type="number" min="0" max="60" inputmode="numeric" data-g="later_days" value="' + esc(f.later_days) + '">') + '</div></div></div></div>' +
      factsCard() +
      '<div class="sm-bar"><div><h3>The popups</h3><p>Each one opens on its own behaviour. “Set up” shows its text, pictures and a preview.</p></div><div data-el="filter">' + filterBar() + '</div></div>' +
      '<div class="au-grid" data-el="grid">' + grid() + '</div>' + floatBar();
  }

  function render(scrollTo) {
    var keepY = window.scrollY;
    if (S.open && !cat(S.open)) S.open = null;
    if (S.open) S.pick = S.open; else if (!cat(S.pick)) S.pick = S.data.smart_catalogue.concerns[0].key;
    S.el.innerHTML = S.open ? editorPage(S.open) : listPage();
    wirePics();
    var pk = S.el.querySelector('[data-el="picker"]');
    if (pk && window.RetnerMedia && S.open) {
      var key = S.open;
      window.RetnerMedia.create(pk, { value: '', purpose: 'hero', maxSide: 1200, hint: 'wide pictures look best (16:9)', onChange: function (url) {
        var r = S.form.rules[key], max = S.data.smart_max_images || 5;
        if (!url || !r) return;
        if (!/^https:\/\//i.test(url)) { if (S.toast) S.toast('The picture link must start with https://', 'err'); return render(); }
        if (r.images.indexOf(url) !== -1) { if (S.toast) S.toast('That picture is already in this popup.', 'err'); return render(); }
        if (r.images.length >= max) return render();
        r.images = r.images.concat(url); S.dirty = true; render();
      } });
    }
    window.scrollTo(0, typeof scrollTo === 'number' ? scrollTo : keepY);
  }
  function repaint() {
    S.el.querySelectorAll('[data-el="preview"]').forEach(function (p) { p.innerHTML = preview(); });
    wirePics();
    var live = document.activeElement;
    var g = S.el.querySelector('[data-el="grid"]');
    if (g && !g.contains(live)) g.innerHTML = grid();
    else Object.keys(S.form.rules).forEach(function (k) { var c = S.el.querySelector('[data-chip="' + k + '"]'); if (c) c.innerHTML = statusChip(k); });
    var fb = S.el.querySelector('[data-el="filter"]'); if (fb) fb.innerHTML = filterBar();
    var st = S.el.querySelector('[data-el="steps"]');
    if (st && !st.contains(live)) st.innerHTML = steps();
    var top = S.el.querySelector('[data-el="top"]'); if (top) top.innerHTML = topChip();
    S.el.querySelectorAll('[data-act="save"]').forEach(function (b) { b.disabled = S.saving || !S.dirty; b.textContent = S.saving ? 'Saving…' : 'Save changes'; });
    S.el.querySelectorAll('[data-act="discard"]').forEach(function (b) { b.disabled = S.saving || !S.dirty; });
    S.el.querySelectorAll('[data-el="float"]').forEach(function (fl) { fl.classList.toggle('on', S.dirty); });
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
    if (el.type === 'checkbox') return render();
    repaint();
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
    var act = b.getAttribute('data-act'), c = b.getAttribute('data-c'), r = S.open ? S.form.rules[S.open] : null, i = Number(b.getAttribute('data-i'));
    if (act === 'open') { if (!S.open) S.listY = window.scrollY; S.open = c; S.pick = c; S.which = 'a'; S.last = null; return render(0); }
    if (act === 'back') { S.open = null; S.last = null; return render(S.listY || 0); }
    if (act === 'filter') { S.filter = b.getAttribute('data-f'); return repaint(); }
    if (act === 'which') { S.which = b.getAttribute('data-w'); return repaint(); }
    if (act === 'ins') return insertFact(c, b.getAttribute('data-f'));
    if (act === 'reset') {
      var d = cat(c).defaults, x = S.form.rules[c];
      x.title = d.title; x.lines = d.lines.slice(); x.button = d.button; x.field_label = d.field_label;
      S.dirty = true; S.last = null; return render();
    }
    if (act === 'pic-del' && r) { r.images = r.images.filter(function (u, n) { return n !== i; }); S.dirty = true; return render(); }
    if (act === 'pic-move' && r) {
      var to = i + Number(b.getAttribute('data-d')), list = r.images.slice();
      if (to < 0 || to >= list.length) return;
      list.splice(to, 0, list.splice(i, 1)[0]); r.images = list; S.dirty = true; return render();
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
      Object.keys(S.form.rules).forEach(function (k) { if (!Array.isArray(S.form.rules[k].images)) S.form.rules[k].images = []; });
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
