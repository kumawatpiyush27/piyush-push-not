/* Shopper login (Retner Pass): shoppers log in on the storefront with a one-time code.
 * RetnerLogin.mount(el, { api, toast })
 * Settings and numbers come from GET/PUT /my-store/pass/settings (pass.js on the server).
 * Which channels can send codes is decided by the Retner team (master admin → OTP providers).
 */
(function () {
  'use strict';
  var S = { el: null, api: null, toast: null, data: null, form: null, saving: false, days: 30, view: 'phone' };
  var U = function () { return window.RUI; };
  var esc = function (s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var num = function (n) { return (Number(n) || 0).toLocaleString('en-IN'); };
  var COUNTRIES = [['IN', 'India (+91)'], ['US', 'United States (+1)'], ['GB', 'United Kingdom (+44)'], ['AE', 'UAE (+971)'], ['SA', 'Saudi Arabia (+966)'], ['SG', 'Singapore (+65)'], ['AU', 'Australia (+61)'], ['CA', 'Canada (+1)'],
    ['DE', 'Germany (+49)'], ['FR', 'France (+33)'], ['NP', 'Nepal (+977)'], ['BD', 'Bangladesh (+880)'], ['LK', 'Sri Lanka (+94)'], ['MY', 'Malaysia (+60)'], ['QA', 'Qatar (+974)'], ['KW', 'Kuwait (+965)'], ['OM', 'Oman (+968)'],
    ['BH', 'Bahrain (+973)'], ['NZ', 'New Zealand (+64)'], ['ZA', 'South Africa (+27)']];
  var ORDERS = [['whatsapp,sms', 'WhatsApp first, SMS if it fails'], ['sms,whatsapp', 'SMS first, WhatsApp if it fails'], ['whatsapp', 'WhatsApp only'], ['sms', 'SMS only']];
  var ICON = '<svg viewBox="80 70 870 870" width="SIZE" height="SIZE" aria-hidden="true" style="display:block;color:#8c8c8c"><g fill="none" stroke="currentColor" stroke-width="66"><path d="M622 170A196 196 0 1 0 355 458"/><path d="M147 937A345 345 0 0 1 328 646"/><path d="M790 764A345 345 0 0 1 826 937"/></g>' +
    '<polygon points="742,498 900,498 546,908 512,908 534,612 728,612" fill="#FDBBB0" stroke="#FDBBB0" stroke-width="16" stroke-linejoin="round"/><polygon points="738,200 768,200 724,608 384,608" fill="#FD8B7B" stroke="#FD8B7B" stroke-width="16" stroke-linejoin="round"/></svg>';
  var icon = function (size) { return ICON.replace(/SIZE/g, size); };

    /* pass-popup:start
     * The look of the login popup. This block is kept word for word in two places:
     *   - the storefront script (extensions/push-notification-popup/assets/retner-pass.js, in the Shopify app)
     *   - the dashboard preview (backend/public/js/pass.js)
     * so the preview shows what shoppers get. backend/test/pass-popup-sync.test.js compares the two. */
    var POP_CSS = ':host{all:initial}*{box-sizing:border-box}' +
        '.shade{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;z-index:2147483000;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;text-align:left;' +
        '--ink:#111827;--mut:#4b5563;--dim:#9ca3af;--line:#d1d5db;--field:#fff;--soft:#f3f4f6;--bad:#b91c1c;--surface:#fff}' +
        '.shade::before{content:"";position:absolute;inset:0;background:rgba(17,24,39,.55);animation:fade .2s ease-out}' +
        '.b-blur::before{background:rgba(17,24,39,.3);-webkit-backdrop-filter:blur(12px) saturate(1.4);backdrop-filter:blur(12px) saturate(1.4)}' +
        '.b-clear::before{background:rgba(17,24,39,.1)}' +
        '.card{position:relative;width:100%;max-width:400px;max-height:calc(100vh - 32px);overflow:auto;background:var(--surface);color:var(--ink);border-radius:20px;box-shadow:0 24px 60px rgba(0,0,0,.28);animation:rise .26s cubic-bezier(.2,.9,.3,1.1)}' +
        '.main{position:relative;padding:26px 24px 18px;min-width:0}.side{display:none}' +
        '@keyframes fade{from{opacity:0}to{opacity:1}}@keyframes rise{from{transform:translateY(18px);opacity:0}to{transform:none;opacity:1}}' +
        '@media (prefers-reduced-motion:reduce){.shade::before,.card{animation:none}}' +
        '.d-glass .card{--surface:rgba(255,255,255,.76);--field:rgba(255,255,255,.78);--soft:rgba(255,255,255,.74);--line:rgba(17,24,39,.2);--mut:#1f2937;--dim:#4b5563;-webkit-backdrop-filter:blur(28px) saturate(1.8);backdrop-filter:blur(28px) saturate(1.8);border:1px solid rgba(255,255,255,.72);box-shadow:0 30px 80px rgba(15,23,42,.3),inset 0 1px 0 rgba(255,255,255,.85)}' +
        '.d-midnight .card{--surface:rgba(17,24,39,.82);--ink:#f9fafb;--mut:#cbd5e1;--dim:#94a3b8;--line:rgba(255,255,255,.26);--field:rgba(255,255,255,.08);--soft:rgba(255,255,255,.1);--bad:#fca5a5;-webkit-backdrop-filter:blur(28px) saturate(1.6);backdrop-filter:blur(28px) saturate(1.6);border:1px solid rgba(255,255,255,.14);box-shadow:0 30px 80px rgba(0,0,0,.5)}' +
        '@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.d-glass .card{--surface:rgba(255,255,255,.97)}.d-midnight .card{--surface:#111827}}' +
        '.d-split .card{max-width:780px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}' +
        '.d-split .side{display:flex;flex-direction:column;justify-content:flex-end;gap:12px;min-height:460px;padding:28px 26px;position:relative;color:var(--onbrand);background-color:var(--brand);background-image:linear-gradient(160deg,rgba(255,255,255,.16),rgba(0,0,0,.22));background-size:cover;background-position:center}' +
        '.d-split .side.pic{color:#fff}.d-split .side.pic::before{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.05) 35%,rgba(0,0,0,.74))}' +
        '.side>*{position:relative}.side h3{margin:0;font-size:24px;line-height:1.2;font-weight:700;letter-spacing:-.01em;color:inherit;overflow-wrap:anywhere}' +
        '.side ul{list-style:none;margin:0;padding:0;display:grid;gap:8px;font-size:14.5px;line-height:1.4}.side li{display:flex;gap:9px;align-items:flex-start;overflow-wrap:anywhere}' +
        '.side li::before{content:"✓";flex:none;width:20px;height:20px;border-radius:50%;background:rgba(255,255,255,.24);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}' +
        '.d-corner{align-items:flex-end;justify-content:flex-end;padding:24px}.d-corner .card{max-width:380px}' +
        '.x{position:absolute;top:10px;right:10px;z-index:2;width:36px;height:36px;padding:0;border:0;background:transparent;border-radius:50%;cursor:pointer;color:var(--mut);font-size:22px;line-height:1;font-family:inherit}.x:hover{background:var(--soft)}' +
        '.mark{width:44px;height:44px;border-radius:12px;background:var(--soft);display:flex;align-items:center;justify-content:center;color:var(--mut);margin-bottom:14px}' +
        '.logo{display:block;max-width:170px;max-height:46px;width:auto;height:auto;object-fit:contain;margin-bottom:14px}' +
        'h2{margin:0 0 6px;font-size:21px;line-height:1.25;font-weight:700;letter-spacing:-.01em;color:var(--ink);overflow-wrap:anywhere}p{margin:0;font-size:14px;line-height:1.5;color:var(--mut);overflow-wrap:anywhere}' +
        '.row{display:flex;gap:8px;margin-top:18px}select,input[type=tel],input[type=text]{height:50px;border:1.5px solid var(--line);border-radius:12px;background:var(--field);color:var(--ink);font-size:16px;font-family:inherit;padding:0 12px;outline:none;min-width:0}' +
        'option{color:#111827;background:#fff}input::placeholder{color:var(--dim);opacity:1}' +
        'select{flex:none;width:92px;padding-right:4px}input[type=tel],input[type=text]{flex:1;width:100%}select:focus,input:focus{border-color:var(--link);box-shadow:0 0 0 3px color-mix(in srgb,var(--link) 22%,transparent)}' +
        '.code{letter-spacing:.5em;text-align:center;font-size:24px!important;font-weight:600;padding-left:.5em!important;margin-top:18px}' +
        '.check{display:flex;gap:10px;align-items:flex-start;margin-top:14px;font-size:13px;line-height:1.45;color:var(--mut);cursor:pointer}.check input{width:18px;height:18px;margin:1px 0 0;flex:none;accent-color:var(--link)}' +
        '.btn{display:block;width:100%;height:50px;margin-top:16px;border:0;border-radius:12px;background:var(--a);color:var(--on);font-size:16px;font-weight:600;font-family:inherit;cursor:pointer}.btn[disabled]{opacity:.55;cursor:default}' +
        '.err{min-height:20px;margin-top:10px;font-size:13px;line-height:1.4;color:var(--bad)}' +
        '.links{display:flex;flex-wrap:wrap;gap:6px 16px;justify-content:center;margin-top:12px;font-size:14px;color:var(--dim)}.link{border:0;background:none;padding:6px 2px;font:inherit;color:var(--link);font-weight:600;cursor:pointer;text-decoration:underline;text-underline-offset:3px}.link[disabled]{color:var(--dim);text-decoration:none;cursor:default;font-weight:400}' +
        '.foot{margin-top:14px;text-align:center;font-size:11.5px;color:var(--dim)}.ok{width:56px;height:56px;border-radius:50%;background:#dcfce7;color:#15803d;display:flex;align-items:center;justify-content:center;font-size:28px;margin:6px auto 14px}.center{text-align:center}' +
        '.html{color:var(--ink);overflow-wrap:anywhere}.html img{max-width:100%;height:auto}.html a{color:var(--link)}.html h1,.html h3,.html h4{margin:0 0 6px;line-height:1.25;color:var(--ink)}.slot{display:block}.slot>form>h2:first-child{margin-top:16px}';
    // Added on top of POP_CSS on small screens: the popup becomes a sheet at the bottom.
    var POP_CSS_PHONE = '.shade{align-items:flex-end;justify-content:center;padding:0}.card,.d-split .card,.d-corner .card{max-width:none;max-height:92vh;border-radius:22px 22px 0 0}.main{padding-bottom:max(18px,env(safe-area-inset-bottom))}' +
        '.d-glass .card,.d-midnight .card{border-width:1px 0 0}' +
        '.d-split .card{display:block}.d-split .side{min-height:0;height:128px;padding:16px 20px}.d-split .side ul{display:none}.d-split .side h3{font-size:19px}.d-split .x{background:rgba(255,255,255,.9);color:#111827}';
    var POP_DESIGNS = ' classic glass midnight split corner ', POP_BACKDROPS = ' blur dim clear ';
    // The merchant's own HTML is rebuilt from this allow-list; everything in POP_DROP is removed with its content.
    var POP_TAGS = ' div span p h1 h2 h3 h4 h5 h6 a img br hr ul ol li b strong i em u s small sup sub mark section header footer figure figcaption blockquote table thead tbody tr td th center ';
    var POP_DROP = ' script iframe frame object embed template noscript textarea select option button input form svg math link meta base title head audio video source canvas dialog ';
    function popLum(hex) { var n = parseInt(String(hex).slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000; }
    // Colours for one design: the button, the text on it, links, and the picture side of "split".
    function popVars(accent, design) {
        var a = /^#[0-9a-f]{6}$/i.test(accent || '') ? accent : '#111827', dark = design === 'midnight', l = popLum(a);
        var btn = dark && l < 70 ? '#ffffff' : a, link = dark ? (l < 120 ? '#ffffff' : a) : (l > 150 ? '#111827' : a);
        return '--a:' + btn + ';--on:' + (popLum(btn) > 160 ? '#111827' : '#ffffff') + ';--link:' + link + ';--brand:' + a + ';--onbrand:' + (l > 160 ? '#111827' : '#ffffff');
    }
    function popSafeCss(css) {
        return String(css || '').replace(/<\/?style[^>]*>/gi, '').replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, '(').replace(/(javascript|vbscript)\s*:/gi, '').replace(/(behavior|-moz-binding)\s*:/gi, 'x:');
    }
    // https pictures and links only; links may also be mailto:, tel: or a path on the store.
    function popSafeUrl(value, isLink) {
        var u = String(value || '').trim();
        if (/^\/\/[^\/]/.test(u)) u = 'https:' + u;
        if (/^https:\/\/[^\s"'<>\\`]+$/i.test(u)) return u;
        if (isLink && (/^(mailto|tel):[^\s"'<>\\`]+$/i.test(u) || /^[\/#?][^\s"'<>\\`]*$/.test(u))) return u;
        return '';
    }
    // Builds the merchant's own HTML. Every element is created fresh from the allow-list, so scripts, event
    // handlers, forms and unknown tags never reach the page. {{form}} marks where the login fields go.
    function popSafeHtml(html, values) {
        var out = document.createElement('div'), slot = document.createElement('div'), placed = false, count = 0, src = null;
        out.className = 'html'; slot.className = 'slot';
        try { src = new DOMParser().parseFromString('<!doctype html><body>' + String(html || ''), 'text/html').body; } catch (e) {}
        function text(str, to) {
            var parts = String(str).split('{{form}}'), i, t;
            for (i = 0; i < parts.length; i++) {
                if (i > 0 && !placed) { placed = true; to.appendChild(slot); }
                t = parts[i].replace(/\{\{(brand|title|subtitle)\}\}/g, function (m, k) { return (values && values[k]) || ''; });
                if (t) to.appendChild(document.createTextNode(t));
            }
        }
        function copy(from, to, depth) {
            var kids = from.childNodes, i, n, tag, el, a, name, val;
            for (i = 0; i < kids.length; i++) {
                n = kids[i];
                if (n.nodeType === 3) { text(n.nodeValue, to); continue; }
                if (n.nodeType !== 1 || depth > 20 || ++count > 400) continue;
                tag = String(n.localName || '').toLowerCase();
                if (n.namespaceURI !== 'http://www.w3.org/1999/xhtml' || POP_DROP.indexOf(' ' + tag + ' ') !== -1) continue;
                if (tag === 'style') { el = document.createElement('style'); el.textContent = popSafeCss(n.textContent); to.appendChild(el); continue; }
                if (POP_TAGS.indexOf(' ' + tag + ' ') === -1) { copy(n, to, depth + 1); continue; }
                el = document.createElement(tag);
                for (a = 0; a < n.attributes.length; a++) {
                    name = n.attributes[a].name.toLowerCase(); val = n.attributes[a].value;
                    if (name === 'href') { val = tag === 'a' ? popSafeUrl(val, true) : ''; if (val) el.setAttribute('href', val); }
                    else if (name === 'src') { val = tag === 'img' ? popSafeUrl(val, false) : ''; if (val) el.setAttribute('src', val); }
                    else if (name === 'style') el.style.cssText = popSafeCss(val);
                    else if (/^(class|id|title|alt|width|height|role|dir|lang|colspan|rowspan|align|target|loading)$/.test(name) || /^aria-[a-z]+$/.test(name)) el.setAttribute(name, val);
                }
                if (tag === 'img' && !el.getAttribute('src')) continue;
                if (tag === 'a' && el.getAttribute('target')) el.setAttribute('rel', 'noopener noreferrer');
                copy(n, el, depth + 1);
                to.appendChild(el);
            }
        }
        if (src) copy(src, out, 0);
        if (!placed) out.appendChild(slot);
        return { el: out, slot: slot };
    }
    // The frame of the popup: backdrop, card, picture side (split) and the close button.
    // c: { design, backdrop, accent, title, image, side_title, perks }
    function popShell(c) {
        var design = POP_DESIGNS.indexOf(' ' + c.design + ' ') !== -1 ? c.design : 'classic', backdrop = POP_BACKDROPS.indexOf(' ' + c.backdrop + ' ') !== -1 ? c.backdrop : 'blur';
        var mk = function (tag, cls) { var el = document.createElement(tag); if (cls) el.className = cls; return el; };
        var shade = mk('div', 'shade d-' + design + ' b-' + backdrop), card = mk('div', 'card'), main = mk('div', 'main'), x = mk('button', 'x'), side, pic, el, list, i;
        shade.style.cssText = popVars(c.accent, design);
        card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', c.title || 'Log in');
        x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.textContent = '×';
        if (design === 'split') {
            side = mk('div', 'side'); pic = popSafeUrl(c.image, false);
            if (pic) { side.className = 'side pic'; side.style.backgroundImage = 'url("' + pic + '")'; }
            if (c.side_title) { el = mk('h3'); el.textContent = c.side_title; side.appendChild(el); }
            list = (c.perks || []).filter(function (p) { return !!p; }).slice(0, 3);
            if (list.length) { el = mk('ul'); for (i = 0; i < list.length; i++) el.appendChild(mk('li')).textContent = list[i]; side.appendChild(el); }
            card.appendChild(side);
        }
        card.appendChild(main); card.appendChild(x); shade.appendChild(card);
        return { shade: shade, card: card, main: main, x: x, design: design };
    }
    // Logo (or the icon), heading and one line of text.
    function popHead(c, icon, title, text) {
        var f = document.createDocumentFragment(), logo = popSafeUrl(c && c.logo, false), el;
        if (logo) { el = document.createElement('img'); el.className = 'logo'; el.alt = (c && c.brand_name) || ''; el.src = logo; f.appendChild(el); }
        else if (icon) { el = document.createElement('div'); el.className = 'mark'; el.appendChild(icon); f.appendChild(el); }
        el = document.createElement('h2'); el.textContent = title || ''; f.appendChild(el);
        if (text) { el = document.createElement('p'); el.textContent = text; f.appendChild(el); }
        return f;
    }
    /* pass-popup:end */

  function kpi(ic, tint, label, value, sub) {
    return '<div class="card kpi"><div class="h">' + U().tile(ic, tint, 36, 'sm') + label + '</div><div class="n num">' + value + '</div><div class="s">' + sub + '</div></div>';
  }
  function onAccent(hex) {
    var n = parseInt(String(hex || '').replace('#', ''), 16);
    if (isNaN(n)) return '#fff';
    return (((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000) > 160 ? '#111827' : '#fff';
  }
  function sw(id, on, label) { return '<label class="switch"><input type="checkbox" data-f="' + id + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(label) + '"><span></span></label>'; }
  function sel(id, options, value) {
    return '<select class="input" data-f="' + id + '">' + options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
  }
  function row(title, text, control) { return '<div class="srow"><div><h4>' + title + '</h4><p>' + text + '</p></div><div class="ctl">' + control + '</div></div>'; }

  function status(d) {
    if (!d.unlocked) return U().chip('Needs the Growth plan', 'warn');
    if (!d.settings.enabled) return U().chip('Off', 'mute');
    if (!d.running) return U().chip('On · waiting for a code channel', 'warn');
    if (d.test_only) return U().chip('Live · test number only', 'warn');
    return U().chip('Live on your store', 'ok');
  }

  function notes(d) {
    var out = '';
    var live = d.channels_live || {};
    if (!d.unlocked) {
      out += '<div class="note warn">' + U().i('lock', 16) + '<div><b>Shopper login is part of Growth.</b> It collects verified phone numbers, like the lead popup. Your settings are saved and go live when you upgrade. <button class="link" type="button" data-view="plan">See plans</button></div></div>';
    }
    if (!live.whatsapp && !live.sms) {
      out += d.test_only
        ? '<div class="note warn mt-s">' + U().i('clock', 16) + '<div><b>Test mode: only the Retner test number can log in.</b> WhatsApp and SMS are not connected for login codes yet, so other shoppers see “Login codes cannot be sent right now”. Use this to try the login on your store; it works for everyone once a code channel is connected.</div></div>'
        : '<div class="note warn mt-s">' + U().i('clock', 16) + '<div><b>Codes cannot be sent yet.</b> The Retner team is still connecting WhatsApp and SMS for login codes. Until then the login stays hidden on your store, even when it is turned on here.</div></div>';
    }
    if (d.settings.enabled && !d.settings.replace_icon) {
      out += '<div class="note mt-s">' + U().i('ucheck', 16) + '<div><b>Login is on, but nothing on your store opens it yet.</b> Turn on <b>Replace the account icon</b> below, or link any menu item or button in your theme to <code>#retner-pass</code>.</div></div>';
    }
    var sh = d.shopify || {};
    if (!sh.customers || !sh.orders) {
      out += '<div class="note mt-s">' + U().i('layers', 16) + '<div><b>' + (sh.customers ? 'Orders are' : 'Addresses and orders are') + ' not shown on the account page yet.</b> Open the Retner SmartPush app in your Shopify admin, go to <b>Login</b> and allow access to customers and orders. ' +
        'Login itself works without it.' + (sh.error ? ' <span class="ps-dim">Shopify said: ' + esc(sh.error) + '</span>' : '') + '</div></div>';
    }
    return out;
  }

  var DESIGNS = [['classic', 'Classic', 'A clean white card'], ['glass', 'Glass', 'A see-through frosted card'], ['midnight', 'Midnight', 'A dark frosted card'], ['split', 'Split', 'Your picture on one side'], ['corner', 'Corner', 'A small card in the corner']];
  var BACKDROPS = [['blur', 'Frosted glass (your store, blurred)'], ['dim', 'Dark'], ['clear', 'Clear (store stays visible)']];
  var EXAMPLE_HTML = '<div style="text-align:center">\n  <p style="font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase">Members only</p>\n  <h2>Welcome to {{brand}}</h2>\n  <p>Log in with your mobile number to track orders and check out faster.</p>\n</div>\n\n{{form}}\n\n' +
    '<p style="text-align:center;font-size:12px;margin-top:10px">By continuing you agree to our <a href="/policies/terms-of-service">Terms</a> and <a href="/policies/privacy-policy">Privacy Policy</a>.</p>';
  var EXAMPLE_CSS = '.card { border-radius: 28px; }\n.btn { border-radius: 999px; text-transform: uppercase; letter-spacing: .06em; }\nh2 { font-family: Georgia, serif; }';

  function tiles(f) {
    return '<div class="ps-tiles" role="radiogroup" aria-label="Popup design">' + DESIGNS.map(function (d) {
      var on = f.design === d[0];
      return '<button type="button" class="ps-tile' + (on ? ' on' : '') + '" role="radio" aria-checked="' + on + '" data-design="' + d[0] + '"><span class="ps-th t-' + d[0] + '"><i></i></span><b>' + d[1] + '</b><small>' + d[2] + '</small></button>';
    }).join('') + '</div>';
  }
  function urlField(id, value, placeholder) {
    var bad = value && !popSafeUrl(value, false);
    return '<input class="input" data-f="' + id + '" maxlength="480" inputmode="url" value="' + esc(value) + '" placeholder="' + placeholder + '">' +
      '<p class="ps-hint' + (bad ? ' bad' : '') + '" data-hint="' + id + '">' + (bad ? 'This link will not be used. It must start with https://' : 'Upload it in Shopify admin → Content → Files, then paste the link here.') + '</p>';
  }
  function codeBox(id, value, max, placeholder) {
    return '<textarea class="input ps-code" data-f="' + id + '" maxlength="' + max + '" rows="8" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="' + esc(placeholder) + '">' + esc(value) + '</textarea>' +
      '<div class="ps-codefoot"><span data-count="' + id + '">' + num(String(value || '').length) + ' / ' + num(max) + '</span><button class="link" type="button" data-act="example-' + id + '">Use the example</button>' +
      '<button class="link" type="button" data-act="clear-' + id + '">Clear</button></div>';
  }

  // What the storefront script receives, built from the form (same names as storefrontConfig in pass.js).
  function popConfig(f) {
    return { design: f.design, backdrop: f.backdrop, accent: f.accent, title: f.title, subtitle: f.subtitle, brand_name: f.brand_name || 'your store', logo: f.logo_url, image: f.image_url, side_title: f.side_title, perks: f.perks, html: f.custom_html, css: f.custom_css };
  }
  function iconNode(size) { var d = document.createElement('div'); d.innerHTML = icon(size); return d.firstChild; }
  function previewFields(f) {
    var d = document.createElement('div');
    d.innerHTML = '<div class="row"><select tabindex="-1" aria-hidden="true"><option>+91 IN</option></select><input type="tel" tabindex="-1" placeholder="Mobile number" aria-hidden="true"></div>' +
      (f.consent_show ? '<label class="check"><input type="checkbox" tabindex="-1"' + (f.consent_checked ? ' checked' : '') + '><span>' + esc(f.consent_text) + '</span></label>' : '') +
      '<div class="err"></div><button class="btn" type="button" tabindex="-1">Continue</button><div class="foot">Secured by Retner</div>';
    return d;
  }
  // Draws the real popup (same CSS and builders as the storefront script) over a pretend store page.
  function paintPreview() {
    var stage = S.el && S.el.querySelector('.ps-stage');
    if (!stage || !S.form) return;
    var f = S.form, phone = S.view !== 'desktop', W = phone ? 390 : 980, H = phone ? 700 : 620;
    var frame = stage.querySelector('.ps-frame'), host = stage.querySelector('.ps-host');
    // Fits the width of the column and, for the tall phone view, the height of the window.
    var k = Math.min(1, stage.clientWidth / W, Math.max(0.5, (window.innerHeight - 250) / H)) || 0.5;
    frame.className = 'ps-frame' + (phone ? ' ph' : '');
    frame.style.width = W + 'px'; frame.style.height = H + 'px'; frame.style.transform = 'scale(' + k + ')';
    frame.style.left = Math.max(0, Math.round((stage.clientWidth - W * k) / 2)) + 'px';
    stage.style.height = Math.round(H * k) + 'px';
    var root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    root.textContent = '';
    var css = document.createElement('style');
    css.textContent = POP_CSS + (phone ? POP_CSS_PHONE : '') + ':host{display:block;position:absolute;inset:0}.shade{position:absolute;z-index:1}.shade::before,.card{animation:none}.card{max-height:96%}';
    root.appendChild(css);
    var c = popConfig(f);
    if (c.css) { var own = document.createElement('style'); own.textContent = popSafeCss(c.css); root.appendChild(own); }
    var shell = popShell(c), fields = previewFields(f);
    if (c.html) { var built = popSafeHtml(c.html, { brand: c.brand_name, title: c.title, subtitle: c.subtitle }); built.slot.appendChild(fields); shell.main.appendChild(built.el); }
    else { shell.main.appendChild(popHead(c, iconNode(26), c.title, c.subtitle)); shell.main.appendChild(fields); }
    root.appendChild(shell.shade);
  }
  function preview() {
    var seg = function (v, label) { return '<button type="button" data-act="view-' + v + '" class="' + ((S.view === 'desktop') === (v === 'desktop') ? 'on' : '') + '">' + label + '</button>'; };
    return '<div class="ps-prevhead"><h4>Preview</h4><div class="seg">' + seg('phone', 'Phone') + seg('desktop', 'Desktop') + '</div></div>' +
      '<div class="ps-stage" aria-hidden="true"><div class="ps-frame"><div class="ps-fake"><div class="ps-fbar"><b></b><i></i><i></i><i></i><span>' + (S.form.replace_icon ? icon(22) : U().i('ucheck', 20)) + '</span></div>' +
      '<div class="ps-fhero"></div><div class="ps-fgrid"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div></div><div class="ps-host" inert></div></div></div>' +
      '<p class="ps-hint">This is the first screen. The code screen and your account page use the same colours.</p>';
  }

  function render() {
    var d = S.data, f = S.form, st = d.stats || {}, live = d.channels_live || {};
    var by = st.by_channel || {};
    var sentBits = [by.whatsapp ? 'WhatsApp ' + num(by.whatsapp) : '', by.sms ? 'SMS ' + num(by.sms) : '', by.email ? 'Email ' + num(by.email) : ''].filter(Boolean);
    var chanChips = U().chip('WhatsApp ' + (live.whatsapp ? 'connected' : 'not connected'), live.whatsapp ? 'cv' : 'mute') + ' ' + U().chip('SMS ' + (live.sms ? 'connected' : 'not connected'), live.sms ? 'cv' : 'mute') +
      ' ' + U().chip('Email ' + (live.email ? 'connected' : 'not connected'), live.email ? 'cv' : 'mute');
    var perks = (f.perks || []).concat(['', '', '']).slice(0, 3);
    var keepY = window.scrollY;
    S.el.innerHTML =
      '<div class="hello"><div><h1>Shopper <em>login.</em></h1><p>Shoppers tap the account icon, enter their mobile number and a 6-digit code. No passwords. Every login is a verified phone number in your contacts.</p></div><div class="r">' + status(d) + '</div></div>' +
      notes(d) +
      '<div class="grid g4 mt">' +
        kpi('medal', 'tg', 'Logins · last ' + st.days + ' days', num(st.logins), st.logins ? num(st.shoppers) + ' different shoppers' : 'No logins in this period yet') +
        kpi('phone', 'tg', 'Shoppers logged in', num(st.shoppers), 'Each one is a verified mobile number') +
        kpi('plane', 'tm', 'Codes sent', num(st.codes_sent), sentBits.length ? sentBits.join(' · ') : (st.codes_failed ? num(st.codes_failed) + ' could not be sent' : 'WhatsApp, SMS and email codes')) +
        kpi('ticket', 'tp', 'Emails verified', num(st.emails_verified), 'Confirmed with a code on the account page') +
      '</div>' +
      '<div class="ps-cols mt"><div><div class="card">' +
        row('Turn on shopper login', 'Shows the login on your store. Needs the Retner app embed switched on in your theme.', sw('enabled', f.enabled, 'Turn on shopper login')) +
        row('Replace the account icon', 'Off: your theme’s own account icon and Shopify’s login page stay as they are. On: the account icon in your theme header becomes this icon and opens the login popup. If your header has no account icon, this one is added next to the cart. Either way, any link to <code>#retner-pass</code> opens the popup.',
          '<div class="ps-inline">' + sw('replace_icon', f.replace_icon, 'Replace the account icon') + '<span class="ps-iconbox">' + icon(26) + '</span></div>') +
        row('Brand name', 'Used in the code message: “123456 is your verification code for <i>Brand</i>”.', '<input class="input" data-f="brand_name" maxlength="40" value="' + esc(f.brand_name) + '" placeholder="Your store name">') +
        row('Send the code by', 'The first channel is tried first. The shopper can also switch on the code screen.', sel('channels', ORDERS, f.channels.join(',')) + '<div class="ps-chips">' + chanChips + '</div>') +
        row('Default country', 'The country code that is selected when the popup opens.', sel('country', COUNTRIES, f.country)) +
        row('Ask for marketing consent', 'A tick box under the number: shoppers who tick it agree to WhatsApp and SMS messages. Each consent is saved with the exact text.', sw('consent_show', f.consent_show, 'Ask for marketing consent')) +
        (f.consent_show ? row('Consent text', 'Say clearly what they will receive.', '<input class="input" data-f="consent_text" maxlength="200" value="' + esc(f.consent_text) + '">') +
          row('Tick the box by default', 'Leave off unless your legal advice says a pre-ticked box is fine in your market.', sw('consent_checked', f.consent_checked, 'Tick the box by default')) : '') +
        row('After login', 'Where the shopper goes once the code is right.', sel('after_login', [['account', 'Open the account page'], ['stay', 'Stay on the same page']], f.after_login)) +
        row('Keep shoppers logged in for', 'After this they enter a new code.', sel('session_days', [[7, '7 days'], [30, '30 days'], [60, '60 days'], [90, '90 days']], f.session_days)) +
      '</div>' +
      '<div class="card mt"><div class="ps-sec"><h3>Popup design</h3><p>Pick a look, then make it yours. The preview on the right changes as you go.</p></div>' +
        '<div class="ps-pick">' + tiles(f) + '</div>' +
        row('Behind the popup', 'What shoppers see around the popup while it is open.', sel('backdrop', BACKDROPS, f.backdrop)) +
        row('Button colour', 'The Continue button and highlights in the popup and on the account page.', '<div class="ps-inline"><input type="color" class="ps-color" data-f="accent" value="' + esc(f.accent) + '" aria-label="Button colour"><span class="mono">' + esc(f.accent) + '</span></div>') +
        row('Your logo', 'Shown above the title in place of the icon. Optional.', urlField('logo_url', f.logo_url, 'https://cdn.shopify.com/…/logo.png')) +
        row('Title', f.custom_html ? 'Your own HTML is in use: this shows only where it says <code>{{title}}</code>.' : 'The heading of the login popup.', '<input class="input" data-f="title" maxlength="60" value="' + esc(f.title) + '">') +
        row('Text under the title', f.custom_html ? 'Your own HTML is in use: this shows only where it says <code>{{subtitle}}</code>.' : 'One short line that says what happens next.', '<input class="input" data-f="subtitle" maxlength="140" value="' + esc(f.subtitle) + '">') +
        (f.design === 'split' ?
          row('Picture', 'Fills one side of the popup (the top on phones). Without a picture that side uses your button colour.', urlField('image_url', f.image_url, 'https://cdn.shopify.com/…/login.jpg')) +
          row('Words on the picture', 'A headline and up to three short lines. Leave any of them empty to hide it.',
            '<input class="input" data-f="side_title" maxlength="60" value="' + esc(f.side_title) + '" placeholder="Headline">' +
            perks.map(function (p, n) { return '<input class="input mt-s" data-perk="' + n + '" maxlength="60" value="' + esc(p) + '" placeholder="Line ' + (n + 1) + '">'; }).join('')) : '') +
        '<div class="ps-sec ps-adv"><h3>Your own HTML and CSS</h3><p>For full control. Both are optional and work with every design.</p></div>' +
        '<div class="srow ps-wide"><div><h4>Your own HTML</h4><p>Takes the place of the icon, title and text. Write <code>{{form}}</code> where the number field and button should go; <code>{{brand}}</code>, <code>{{title}}</code> and <code>{{subtitle}}</code> are filled in for you. ' +
          'Text, pictures (https), links and <code>&lt;style&gt;</code> are kept. Scripts, forms and embedded frames are removed, because this popup handles phone numbers and login codes.</p></div>' +
          '<div class="ctl">' + codeBox('custom_html', f.custom_html, 6000, '<h2>Welcome to {{brand}}</h2>\n{{form}}') + '</div></div>' +
        '<div class="srow ps-wide"><div><h4>Your own CSS</h4><p>Added after ours, so your rules win. Useful names: <code>.card</code> the popup, <code>.main</code> the form side, <code>.side</code> the picture side, <code>h2</code>, <code>p</code>, <code>input</code>, <code>.btn</code> the button, <code>.foot</code>.</p></div>' +
          '<div class="ctl">' + codeBox('custom_css', f.custom_css, 6000, '.btn { border-radius: 999px; }') + '</div></div>' +
        '<div class="sfoot"><span class="chip ok hidden" data-el="saved">Saved ✓</span><button class="btn o" type="button" data-act="discard">Discard</button><button class="btn k" type="button" data-act="save"' + (S.saving ? ' disabled' : '') + '>' + (S.saving ? 'Saving…' : 'Save changes') + '</button></div>' +
      '</div>' +
        '<div class="card ps-side mt"><h4>Good to know</h4><ul class="ps-list">' +
          '<li>The account page lives at <code>/apps/push/account</code> on your store: profile, addresses and recent orders.</li>' +
          '<li>A code works once, for 5 minutes, with 5 tries. Sending is limited per number and per network.</li>' +
          '<li>New shoppers are created as customers in Shopify with the tag <code>Retner Pass</code>.</li>' +
          '<li>Changes can take up to 5 minutes to show on the store.</li></ul></div></div>' +
      '<div class="ps-right"><div class="card ps-side">' + preview() +
      '</div></div>';
    paintPreview();
    if (keepY) window.scrollTo(0, keepY);
  }

  function readForm() {
    var f = S.form;
    S.el.querySelectorAll('[data-f]').forEach(function (el) {
      var k = el.getAttribute('data-f');
      if (el.type === 'checkbox') f[k] = el.checked;
      else if (k === 'channels') f[k] = el.value.split(',');
      else if (k === 'session_days') f[k] = parseInt(el.value, 10);
      else f[k] = el.value;
    });
    var lines = S.el.querySelectorAll('[data-perk]');
    if (lines.length) f.perks = Array.prototype.map.call(lines, function (el) { return el.value.trim(); }).filter(Boolean);
    return f;
  }

  function load() {
    S.el.innerHTML = '<div class="hello"><div><h1>Shopper <em>login.</em></h1><p>Loading…</p></div></div><div class="grid g4">' + [1, 2, 3, 4].map(function () { return '<div class="card kpi"><span class="skel">Loading data</span><div class="n"><span class="skel">0000</span></div><span class="skel">loading</span></div>'; }).join('') + '</div>';
    S.api('/my-store/pass/settings?days=' + S.days).then(function (r) {
      if (!r.ok || !r.data.success) { S.el.innerHTML = '<div class="hello"><div><h1>Shopper <em>login.</em></h1></div></div>' + U().empty('', 'Could not load the login settings', esc(r.data.error || 'Please refresh the page.')); return; }
      S.data = r.data; S.form = JSON.parse(JSON.stringify(r.data.settings));
      render();
    });
  }

  function save() {
    if (S.saving) return;
    var f = readForm();
    S.saving = true; render();
    S.api('/my-store/pass/settings?days=' + S.days, { method: 'PUT', body: f }).then(function (r) {
      S.saving = false;
      if (!r.ok || !r.data.success) {
        if (S.toast) S.toast(r.data.error || 'Could not save. Please try again.', 'err');
        if (r.data.code === 'plan') { S.form.enabled = false; }
        render(); return;
      }
      S.data = r.data; S.form = JSON.parse(JSON.stringify(r.data.settings));
      render();
      var chip = S.el.querySelector('[data-el="saved"]'); if (chip) { chip.classList.remove('hidden'); setTimeout(function () { chip.classList.add('hidden'); }, 2500); }
      if (S.toast) S.toast(r.data.settings.enabled ? (r.data.running ? (r.data.test_only ? 'Saved. Login is on in test mode: only the test number can log in.' : 'Saved. Login is live on your store.') : 'Saved. Login will show once a code channel is connected.') : 'Saved. Login is off.');
    });
  }

  function onClick(e) {
    var t = e.target.closest ? e.target.closest('[data-design]') : null;
    if (t && S.el.contains(t) && S.data) { readForm(); S.form.design = t.getAttribute('data-design'); render(); var again = S.el.querySelector('[data-design="' + S.form.design + '"]'); if (again) again.focus(); return; }
    var b = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!b || !S.el.contains(b)) return;
    var act = b.getAttribute('data-act');
    if (act === 'save') save();
    if (act === 'discard') { S.form = JSON.parse(JSON.stringify(S.data.settings)); render(); }
    if (act === 'view-phone' || act === 'view-desktop') { readForm(); S.view = act === 'view-desktop' ? 'desktop' : 'phone'; render(); }
    if (act === 'example-custom_html') { readForm(); S.form.custom_html = EXAMPLE_HTML; render(); }
    if (act === 'example-custom_css') { readForm(); S.form.custom_css = EXAMPLE_CSS; render(); }
    if (act === 'clear-custom_html') { readForm(); S.form.custom_html = ''; render(); }
    if (act === 'clear-custom_css') { readForm(); S.form.custom_css = ''; render(); }
  }
  // Switches, lists and the colour change what the page shows (consent rows, preview): redraw, keeping what was typed.
  function onChange(e) {
    if (!e.target.getAttribute || !S.data) return;
    if (!e.target.getAttribute('data-f') && !e.target.hasAttribute('data-perk')) return;
    readForm();
    if (e.target.type === 'checkbox' || e.target.type === 'color' || e.target.tagName === 'SELECT') render();
  }
  // Typing: only the preview is redrawn, so the field keeps its cursor.
  var typing = null;
  function onInput(e) {
    if (!e.target.getAttribute || !S.data) return;
    var k = e.target.getAttribute('data-f');
    if (!k && !e.target.hasAttribute('data-perk')) return;
    if (e.target.type === 'checkbox' || e.target.tagName === 'SELECT') return;
    readForm();
    var count = k && S.el.querySelector('[data-count="' + k + '"]');
    if (count) count.textContent = num(e.target.value.length) + ' / ' + num(e.target.maxLength);
    var hint = k && S.el.querySelector('[data-hint="' + k + '"]');
    if (hint) { var bad = e.target.value && !popSafeUrl(e.target.value, false); hint.className = 'ps-hint' + (bad ? ' bad' : ''); hint.textContent = bad ? 'This link will not be used. It must start with https://' : 'Upload it in Shopify admin → Content → Files, then paste the link here.'; }
    if (typing) clearTimeout(typing);
    typing = setTimeout(function () { typing = null; paintPreview(); }, e.target.tagName === 'TEXTAREA' ? 250 : 60);
  }
  var resizing = null;
  window.addEventListener('resize', function () { if (resizing) clearTimeout(resizing); resizing = setTimeout(function () { resizing = null; paintPreview(); }, 120); });

  window.RetnerLogin = {
    mount: function (el, opts) {
      if (S.el !== el) {
        if (S.el) { S.el.removeEventListener('click', onClick); S.el.removeEventListener('change', onChange); S.el.removeEventListener('input', onInput); }
        el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('input', onInput);
      }
      S.el = el; S.api = opts.api; S.toast = opts.toast || null;
      load();
    },
  };
})();
