/* Retner SmartPush — shared UI components (design system, see design/smartpush-redesign/DESIGN.md).
 * window.RUI: small string-returning render helpers used by app.js and the /js modules.
 * Pure presentation: no data fetching here. Every number passed in comes from the API.
 */
(function () {
  'use strict';

  var ICON_BASE = '/app/assets/icons/';
  // Line icons (24×24, stroke). Same set as the prototype plus a few the app needs.
  var P = {
    home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
    mega: 'M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15 8a5 5 0 0 1 0 8M18 5a9 9 0 0 1 0 14',
    zap: 'M13 2 3 14h9l-1 8 10-12h-9z',
    users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
    layers: 'M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
    card: 'M3 5h18v14H3zM8 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4M5 17c.5-2 2-3 3-3s2.5 1 3 3M14 9h5M14 13h4',
    win: 'M3 4h18v16H3zM3 9h18',
    chart: 'M3 3v18h18M7 15l4-4 3 3 6-6',
    bill: 'M2 5h20v14H2zM2 10h20',
    sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4',
    search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.3-4.3',
    bell: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0',
    plus: 'M12 5v14M5 12h14',
    send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
    menu: 'M4 7h16M4 12h16M4 17h16',
    arr: 'M5 12h14M13 6l6 6-6 6',
    back: 'M19 12H5M11 6l-6 6 6 6',
    chev: 'M9 18l6-6-6-6',
    down: 'M7 10l5 5 5-5',
    check: 'M20 6 9 17l-5-5',
    x: 'M18 6 6 18M6 6l12 12',
    help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01',
    spark: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
    cal: 'M3 4h18v18H3zM16 2v4M8 2v4M3 10h18',
    refresh: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
    dl: 'M12 3v12M7 10l5 5 5-5M5 21h14',
    out: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
    lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
    star: 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z',
    clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 6v6l4 2',
    smile: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01',
    info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 16v-4M12 8h.01',
    ext: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
    trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6',
    pen: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
    eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6',
    pulse: 'M2 12h4l3-8 6 16 3-8h4',
    target: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10M12 12h.01',
    ucheck: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M16 11l2 2 4-4',
  };
  function i(name, size, cls) {
    var s = size ? ' style="width:' + size + 'px;height:' + size + 'px"' : '';
    return '<svg class="i' + (cls ? ' ' + cls : '') + '"' + s + ' viewBox="0 0 24 24" aria-hidden="true"><path d="' + (P[name] || P.spark) + '"/></svg>';
  }
  // 3D brand icon (always placed on a tint by the caller).
  function img(name, size, style) {
    return '<img class="ico" src="' + ICON_BASE + name + '.png" width="' + size + '" height="' + size + '" alt="" loading="lazy"' + (style ? ' style="' + style + '"' : '') + '>';
  }
  // Retner SmartPush app icon (pink tile: bag, r and the notification badge).
  function logo(s) {
    s = s || 26;
    return '<img class="logo-ico" src="/app/assets/app-icon.png" width="' + s + '" height="' + s + '" alt="">';
  }

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return Number(n || 0).toLocaleString('en-IN'); }
  // "—" when the value is missing (null/undefined/NaN), the number otherwise.
  function numOrDash(n) { return n === null || n === undefined || isNaN(Number(n)) ? '—' : num(n); }
  function pct(part, whole) { return whole ? Math.round((Number(part) / Number(whole)) * 100) : null; }
  function pctText(part, whole) { var p = pct(part, whole); return p === null ? '—' : p + '%'; }

  // ---- components -------------------------------------------------------
  // tone: ok | cv | rec | data | out | mute | ghost
  function chip(text, tone, extra) { return '<span class="chip' + (tone ? ' ' + tone : '') + '"' + (extra || '') + '>' + text + '</span>'; }
  // tint: tg (khus) | tp (peach) | tm (mango) | ti (neutral)
  function tile(icon, tint, size, cls) {
    size = size || 42;
    var inner = Math.round(size * 0.7);
    return '<span class="tile ' + (tint || 'ti') + (cls ? ' ' + cls : '') + '" style="width:' + size + 'px;height:' + size + 'px">' + img(icon, inner) + '</span>';
  }
  // Summary band. stats: [[label, value, note], ...] (value/note are HTML).
  function band(cls, icon, stats) {
    return '<section class="band ' + cls + '"><div class="ob">' + img(icon, 92) + '</div>' + stats.map(function (s) {
      return '<div class="st"><div class="lb">' + s[0] + '</div><b class="num">' + s[1] + '</b><small>' + (s[2] || '&nbsp;') + '</small></div>';
    }).join('') + '</section>';
  }
  function bandSkeleton(cls, icon, labels) {
    return band(cls, icon, labels.map(function (l) { return [l, '<span class="skel">0000</span>', '<span class="skel">loading</span>']; }));
  }
  // List row: tile + title/meta + optional chips + serif value.
  function row(o) {
    return '<div class="row' + (o.cls ? ' ' + o.cls : '') + '"' + (o.attrs || '') + '>' + (o.tile || '') +
      '<div class="t"><b>' + o.title + '</b>' + (o.meta ? '<small>' + o.meta + '</small>' : '') + '</div>' + (o.chips || '') +
      (o.value !== undefined ? '<div class="v num">' + o.value + (o.sub ? '<small>' + o.sub + '</small>' : '') + '</div>' : '') + (o.end || '') + '</div>';
  }
  function empty(icon, title, text, action) {
    return '<div class="empty">' + (icon ? '<span class="tile ti" style="width:52px;height:52px">' + img(icon, 36) + '</span>' : '') +
      '<b>' + title + '</b>' + (text ? '<span>' + text + '</span>' : '') + (action || '') + '</div>';
  }
  function skelRows(n) {
    var out = '';
    for (var k = 0; k < (n || 3); k++) out += '<div class="row"><span class="tile ti skel-b" style="width:42px;height:42px"></span><div class="t"><b class="skel">Loading campaign</b><small class="skel">loading meta</small></div><div class="v"><span class="skel">000</span></div></div>';
    return out;
  }
  function seg(items, active, attr) {
    attr = attr || 'data-v';
    return items.map(function (x) {
      return '<button type="button" ' + attr + '="' + esc(x[0]) + '" class="' + (String(x[0]) === String(active) ? 'on' : '') + '">' + x[1] + (x[2] !== undefined ? '<span>' + x[2] + '</span>' : '') + '</button>';
    }).join('');
  }

  // ---- charts (SVG, no library) ----------------------------------------
  var _k = 0;
  function smooth(pts) {
    var d = 'M' + pts[0][0] + ',' + pts[0][1];
    for (var n = 0; n < pts.length - 1; n++) {
      var p0 = pts[n - 1] || pts[n], p1 = pts[n], p2 = pts[n + 1], p3 = pts[n + 2] || p2;
      d += ' C' + (p1[0] + (p2[0] - p0[0]) / 6) + ',' + (p1[1] + (p2[1] - p0[1]) / 6) + ' ' + (p2[0] - (p3[0] - p1[0]) / 6) + ',' + (p2[1] - (p3[1] - p1[1]) / 6) + ' ' + p2[0] + ',' + p2[1];
    }
    return d;
  }
  // Smooth Khus area line. values: numbers. opts: { h, fillOp, title }
  function area(values, opts) {
    opts = opts || {};
    var v = (values || []).map(Number);
    if (v.length < 2) v = v.length ? [v[0], v[0]] : [0, 0];
    var W = 1000, H = 300, lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
    var pts = v.map(function (x, n) { return [Math.round(n / (v.length - 1) * W * 10) / 10, Math.round((10 + (1 - (x - lo) / ((hi - lo) || 1)) * (H - 20)) * 10) / 10]; });
    if (hi === lo) pts = pts.map(function (p) { return [p[0], H * 0.6]; });
    var d = smooth(pts), id = 'ar' + (_k++);
    return '<svg class="area" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="height:' + (opts.h || 180) + 'px" role="img" aria-label="' + esc(opts.title || 'Trend') + '">' +
      '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#25B865" stop-opacity="' + (opts.fillOp || 0.24) + '"/><stop offset="1" stop-color="#25B865" stop-opacity="0"/></linearGradient></defs>' +
      '<path d="' + d + ' L' + W + ',' + H + ' L0,' + H + 'z" fill="url(#' + id + ')"/>' +
      '<path d="' + d + '" fill="none" stroke="#25B865" stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linecap="round"/></svg>';
  }
  // Bar chart: mint bars, peak in Khus deep with a coral pill. An outlier
  // (more than 4× the next highest day) gets a broken bar instead of
  // squashing every other day. rows: [{ label, value, title }]
  function bars(rows, opts) {
    opts = opts || {};
    var vals = rows.map(function (r) { return Number(r.value) || 0; });
    var max = Math.max.apply(null, vals.concat([0]));
    if (!max) return '<div class="bars-empty">' + (opts.emptyText || 'Nothing in this period yet.') + '</div>';
    var peakIdx = vals.indexOf(max);
    var sorted = vals.slice().sort(function (a, b) { return b - a; });
    var second = sorted[1] || 0;
    var broken = second > 0 && max > second * 4;
    var scaleMax = broken ? second * 1.25 : max;
    var html = rows.map(function (r, n) {
      var v = vals[n];
      var h = n === peakIdx && broken ? 100 : Math.max(v ? (v / scaleMax) * (broken ? 78 : 100) : 0, v ? 3 : 2);
      var cls = n === peakIdx ? (broken ? 'pk br' : 'pk') : '';
      return '<i class="' + cls + '" style="height:' + h.toFixed(1) + '%" title="' + esc(r.title || r.label) + ': ' + num(v) + '"></i>';
    }).join('');
    var annLeft = ((peakIdx + 0.5) / rows.length) * 100;
    var ann = '<span class="ann" style="left:' + annLeft.toFixed(2) + '%">' + esc(rows[peakIdx].label) + ' · ' + num(max) + '</span>';
    return '<div class="bars" style="height:' + (opts.h || 230) + 'px">' + html + ann + '</div>';
  }
  // Five evenly spaced axis labels from a list of labels.
  function axis(labels) {
    if (!labels.length) return '';
    var n = labels.length, pick = [0, Math.round((n - 1) * 0.25), Math.round((n - 1) * 0.5), Math.round((n - 1) * 0.75), n - 1];
    var seen = {};
    return '<div class="xl">' + pick.filter(function (p) { if (seen[p]) return false; seen[p] = 1; return true; }).map(function (p) { return '<span>' + esc(labels[p]) + '</span>'; }).join('') + '</div>';
  }
  function dayLabel(day) { return new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }); }

  // Event type -> [3D icon, tint, label] for live feeds (Overview + Analytics).
  var EVENT_ICON = {
    subscribed: ['phone', 'tg', 'New subscriber'],
    visit: ['bottle', 'tg', 'Visited the store'],
    product_view: ['bottle', 'tg', 'Viewed a product'],
    cart: ['bag', 'tp', 'Updated cart'],
    order: ['coins', 'tg', 'Placed an order'],
    push_sent: ['plane', 'tm', 'Notification sent'],
    push_clicked: ['chart', 'tg', 'Clicked a notification'],
    campaign_sent: ['megaphone', 'tm', 'Campaign sent'],
    campaign_clicked: ['chart', 'tg', 'Clicked a campaign'],
  };
  function shortAgo(iso) {
    if (!iso) return '—';
    var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return Math.round(s / 60) + ' min';
    if (s < 86400) return Math.round(s / 3600) + ' h';
    if (s < 7 * 86400) return Math.round(s / 86400) + ' d';
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  window.RUI = {
    i: i, img: img, logo: logo, esc: esc, num: num, numOrDash: numOrDash, pct: pct, pctText: pctText,
    chip: chip, tile: tile, band: band, bandSkeleton: bandSkeleton, row: row, empty: empty, skelRows: skelRows, seg: seg,
    area: area, bars: bars, axis: axis, dayLabel: dayLabel, EVENT_ICON: EVENT_ICON, shortAgo: shortAgo,
  };
})();
