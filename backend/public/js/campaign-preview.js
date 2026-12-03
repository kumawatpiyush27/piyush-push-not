/* Campaign preview: how the notification looks on Android, Windows, macOS and
 * iPhone. Reads the campaign form fields (campTitle, campMsg, campImg,
 * campIcon, campUrl, btn1Txt, btn2Txt) and renders into #rpPreview.
 * Mockups are approximate: each platform decides the final look.
 */
(function () {
  'use strict';

  var DEVICES = [
    { key: 'android', label: 'Android' },
    { key: 'windows', label: 'Windows' },
    { key: 'mac', label: 'Mac' },
    { key: 'ios', label: 'iOS' },
  ];
  var NOTES = {
    android: 'Chrome on Android shows the big image and up to 2 buttons when the notification is expanded. Collapsed, the title gets about 1 line and the message about 2.',
    windows: 'Chrome and Edge on Windows show the big image on top and up to 2 buttons.',
    mac: 'macOS does not show the big image. Buttons appear under "Options".',
    ios: 'iPhone (iOS 16.4+) only shows notifications to shoppers who added your store to their Home Screen. No big image or buttons.',
  };
  var state = { device: 'android', logo: '', name: '', loaded: false };

  function $(id) { return document.getElementById(id); }
  function val(id) { var el = $(id); return el && typeof el.value === 'string' ? el.value.trim() : ''; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function https(u) { return /^https:\/\/\S+$/.test(u || '') ? u : ''; }
  function currentStore() {
    try { return typeof store !== 'undefined' && store ? store : null; } catch (e) { return null; }
  }
  function domain() {
    var link = val('campUrl');
    if (link) {
      try { return new URL(/^[a-z]+:/i.test(link) ? link : 'https://' + link).hostname.replace(/^www\./, ''); } catch (e) { /* fall through */ }
    }
    var s = currentStore();
    return (s && s.domain) || 'yourstore.com';
  }
  function storeName() {
    var s = currentStore();
    return state.name || (s && s.name) || 'Your store';
  }

  // Store logo + real name for the icon fallback. Waits for the dashboard
  // session (the fetch needs its token) and retries until it succeeds.
  function loadDetails() {
    if (state.loaded || state.loading || !currentStore()) return;
    state.loading = true;
    fetch('/my-store/details').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      state.loading = false;
      if (d && d.store) {
        state.loaded = true;
        state.logo = https(d.store.logo_url);
        if (d.store.store_name) state.name = d.store.store_name;
        render();
      }
    }).catch(function () { state.loading = false; });
  }

  function data() {
    return {
      title: val('campTitle') || 'Your notification title',
      body: val('campMsg') || 'Your message appears here. Keep it short and clear.',
      image: https(val('campImg')),
      icon: https(val('campIcon')) || state.logo,
      buttons: [val('btn1Txt'), val('btn2Txt')].filter(Boolean).slice(0, 2),
      domain: domain(),
      name: storeName(),
    };
  }

  function initials(name) { var w = String(name || 'S').trim().split(/\s+/); return (w.length > 1 ? w[0].charAt(0) + w[1].charAt(0) : String(name || 'S').slice(0, 2)).toUpperCase(); }
  function srcLogo(d) { return '<span class="lg">' + (d.icon ? '<img src="' + esc(d.icon) + '" alt="">' : esc(initials(d.name))) + '</span>'; }
  function heroImg(d) {
    return '<div class="im">' + (d.image ? '<img src="' + esc(d.image) + '" alt="">' : (window.RUI ? window.RUI.img('megaphone', 80) : '')) + '</div>';
  }
  function actions(d, extra) {
    var btns = d.buttons.concat(extra ? [extra] : []);
    return btns.length ? '<div class="a">' + btns.map(function (b) { return '<span>' + esc(b) + '</span>'; }).join('') + '</div>' : '';
  }
  function lockScreen(inner, d) {
    var now = new Date();
    return '<div class="device"><div class="screen"><div class="clock">' + now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?[ap]m$/i, '') + '</div>' +
      '<div class="date">' + esc(now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })) + '</div>' + inner + '</div></div>';
  }
  function android(d) {
    return lockScreen('<div class="ntf"><div class="src">' + srcLogo(d) + '<span>Chrome · ' + esc(d.domain) + ' · now</span></div>' +
      '<b>' + esc(d.title) + '</b><p>' + esc(d.body) + '</p>' + heroImg(d) + actions(d, 'Settings') + '</div>', d);
  }
  function windows(d) {
    return '<div class="device wide"><div class="screen desk"><div class="ntf win"><div class="src">' + srcLogo(d) + '<span>Google Chrome · ' + esc(d.domain) + '</span></div>' +
      (d.image ? heroImg(d) : '') + '<div class="tt2">' + (d.icon ? '<img src="' + esc(d.icon) + '" alt="">' : '') + '<div><b>' + esc(d.title) + '</b><p>' + esc(d.body) + '</p></div></div>' + actions(d) + '</div></div></div>';
  }
  function mac(d) {
    return '<div class="device wide"><div class="screen desk"><div class="ntf mac" style="margin-top:0"><div class="src">' + srcLogo(d) + '<span>Google Chrome · ' + esc(d.domain) + ' · now</span></div>' +
      '<div class="tt2"><div><b>' + esc(d.title) + '</b><p>' + esc(d.body) + '</p></div>' + (d.icon ? '<img src="' + esc(d.icon) + '" alt="">' : '') + '</div>' +
      (d.buttons.length ? '<div class="a"><span>Options ▾</span></div>' : '') + '</div></div></div>';
  }
  function ios(d) {
    return lockScreen('<div class="ntf"><div class="src">' + srcLogo(d) + '<span>' + esc(d.name) + ' · now</span></div><b>' + esc(d.title) + '</b><p>' + esc(d.body) + '</p></div>', d);
  }

  function warnings(d) {
    var w = [];
    if (val('campTitle').length > 50) w.push('Long title: Android and Windows may cut it off after about 50 characters.');
    if (val('campMsg').length > 120) w.push('Long message: most devices show about 120 characters before cutting it off.');
    if (!d.icon) w.push('Add an icon or a store logo (Settings) so shoppers recognise your store.');
    return w.map(function (t) { return '<div class="rp-warn">' + esc(t) + '</div>'; }).join('');
  }

  function render() {
    var root = $('rpPreview');
    if (!root) return;
    loadDetails();
    var d = data();
    var view = { android: android, windows: windows, mac: mac, ios: ios }[state.device](d);
    root.innerHTML =
      '<div class="rp-hd"><h3>Live <em>preview.</em></h3><div class="seg" role="tablist">' + DEVICES.map(function (x) {
        return '<button type="button" role="tab" class="rp-tab' + (x.key === state.device ? ' active' : '') + '" data-dev="' + x.key + '" aria-selected="' + (x.key === state.device) + '">' + x.label + '</button>';
      }).join('') + '</div></div>' +
      '<div class="stage">' + view + '</div>' +
      '<div class="rp-note">' + esc(NOTES[state.device]) + '</div>' +
      warnings(d);
  }

  document.addEventListener('click', function (e) {
    var tab = e.target && e.target.closest ? e.target.closest('#rpPreview .rp-tab') : null;
    if (!tab) return;
    state.device = tab.getAttribute('data-dev');
    render();
  });
  // Fields without an inline oninput handler (links and button texts).
  document.addEventListener('input', function (e) {
    var id = e.target && e.target.id;
    if (id === 'campUrl' || id === 'btn1Txt' || id === 'btn2Txt') render();
  });

  window.RetnerPreview = { render: render };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();
