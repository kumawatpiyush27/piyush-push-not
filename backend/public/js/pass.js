/* Shopper login (Retner Pass): shoppers log in on the storefront with a one-time code.
 * Two dashboard pages share this file: "Shopper login" (switches, code channels, numbers) and
 * "Shopper popup" (which popup shoppers see, the welcome back screen, when it opens).
 * RetnerLogin.mount(el, { api, toast, page: 'login' | 'popup' })
 * Settings and numbers come from GET/PUT /my-store/pass/settings (pass.js on the server).
 * Which channels can send codes is decided by the Retner team (master admin → OTP providers).
 */
(function () {
  'use strict';
  var S = { el: null, api: null, toast: null, data: null, form: null, saving: false, days: 30, view: 'phone', page: 'login', screen: 'login' };
  var U = function () { return window.RUI; };
  // The Retner logo for the "Secured by" line of the popup preview (the storefront gets its own copy from the app).
  if (!window.__retnerPassLogo) window.__retnerPassLogo = '/retner-wordmark.png';
  var esc = function (s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var num = function (n) { return (Number(n) || 0).toLocaleString('en-IN'); };
  var COUNTRIES = [['IN', 'India (+91)'], ['US', 'United States (+1)'], ['GB', 'United Kingdom (+44)'], ['AE', 'UAE (+971)'], ['SA', 'Saudi Arabia (+966)'], ['SG', 'Singapore (+65)'], ['AU', 'Australia (+61)'], ['CA', 'Canada (+1)'],
    ['DE', 'Germany (+49)'], ['FR', 'France (+33)'], ['NP', 'Nepal (+977)'], ['BD', 'Bangladesh (+880)'], ['LK', 'Sri Lanka (+94)'], ['MY', 'Malaysia (+60)'], ['QA', 'Qatar (+974)'], ['KW', 'Kuwait (+965)'], ['OM', 'Oman (+968)'],
    ['BH', 'Bahrain (+973)'], ['NZ', 'New Zealand (+64)'], ['ZA', 'South Africa (+27)']];
  var ORDERS = [['whatsapp,sms', 'WhatsApp first, SMS if it fails'], ['sms,whatsapp', 'SMS first, WhatsApp if it fails'], ['whatsapp', 'WhatsApp only'], ['sms', 'SMS only']];
  var ICON = '<svg viewBox="80 70 870 870" width="SIZE" height="SIZE" aria-hidden="true" style="display:block;color:#8c8c8c"><g fill="none" stroke="currentColor" stroke-width="66"><path d="M622 170A196 196 0 1 0 355 458"/><path d="M147 937A345 345 0 0 1 328 646"/><path d="M790 764A345 345 0 0 1 826 937"/></g>' +
    '<polygon points="742,498 900,498 546,908 512,908 534,612 728,612" fill="#FDBBB0" stroke="#FDBBB0" stroke-width="16" stroke-linejoin="round"/><polygon points="738,200 768,200 724,608 384,608" fill="#FD8B7B" stroke="#FD8B7B" stroke-width="16" stroke-linejoin="round"/></svg>';
  // The plain person outline a store can pick for its header instead.
  var ICON_PERSON = '<svg viewBox="0 0 18 18" width="SIZE" height="SIZE" aria-hidden="true" style="display:block;color:#1c1c1c" fill="currentColor"><path d="M13.0111 5.30078C13.011 2.90552 11.0695 0.963867 8.67419 0.963867C6.27899 0.96396 4.33737 2.90558 4.33728 5.30078C4.33728 7.69606 6.27893 9.6376 8.67419 9.6377V10.6016C5.74663 10.6015 3.37341 8.22836 3.37341 5.30078C3.3735 2.37328 5.74669 9.25132e-05 8.67419 0C11.6018 0 13.9749 2.37322 13.975 5.30078C13.975 8.22842 11.6018 10.6016 8.67419 10.6016V9.6377C11.0695 9.6377 13.0111 7.69612 13.0111 5.30078Z"/><path d="M16.4832 11.5704C16.9691 11.6198 17.3484 12.0304 17.3484 12.5294V17.3487H16.3845V12.5294H0.963854V17.3487H0V12.5294C0 12.0304 0.379233 11.6198 0.865223 11.5704L0.963854 11.5655H16.3845L16.4832 11.5704Z"/></svg>';
  var ICON_NAMES = [['retner', 'Person with bolt'], ['person', 'Person outline']];
  var icon = function (size, style) { return ((style || (S.form && S.form.icon_style)) === 'person' ? ICON_PERSON : ICON).replace(/SIZE/g, size); };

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
        // "offer": a frosted card with the logo and a headline, and the form on a white card inside it.
        '.d-offer .card{max-width:440px;padding:0 14px 14px;border-radius:28px;background:linear-gradient(180deg,rgba(52,54,62,.68),rgba(52,54,62,.46));-webkit-backdrop-filter:blur(24px) saturate(1.5);backdrop-filter:blur(24px) saturate(1.5);border:1px solid rgba(255,255,255,.42);box-shadow:0 30px 80px rgba(15,23,42,.4),inset 0 1px 0 rgba(255,255,255,.3)}' +
        '@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.d-offer .card{background:#5b5d66}}' +
        '.hero{padding:30px 16px 24px;text-align:center;color:#fff}.hero .logo{margin:0 auto 20px;max-width:200px;max-height:84px}.wm{font-size:26px;line-height:1.15;font-weight:800;letter-spacing:-.01em;overflow-wrap:anywhere}.hero .wm{margin-bottom:18px}' +
        '.hero h3{margin:0;font-size:29px;line-height:1.16;font-weight:800;letter-spacing:-.01em;color:#fff;overflow-wrap:anywhere;text-shadow:0 1px 2px rgba(0,0,0,.18)}.hero p{margin:10px 0 0;font-size:17px;line-height:1.4;color:rgba(255,255,255,.95);text-shadow:0 1px 2px rgba(0,0,0,.18)}' +
        '.d-offer .main{background:#fff;border-radius:18px;padding:22px 22px 14px}.d-offer .x{top:14px;right:14px;width:34px;height:34px;background:rgba(255,255,255,.6);border:1px solid rgba(255,255,255,.55);color:#374151;font-size:20px}.d-offer .x:hover{background:rgba(255,255,255,.85)}' +
        '.d-offer select,.d-offer input[type=tel],.d-offer input[type=text],.d-offer .btn{border-radius:10px}.d-offer .row{gap:0}.d-offer .row select{width:86px;border-right:0;border-radius:10px 0 0 10px;background:var(--soft)}.d-offer .row input{border-radius:0 10px 10px 0;background:var(--soft)}' +
        '.lab{display:none}.d-offer .lab{display:block;margin:14px 0 6px;font-size:11.5px;line-height:1.3;letter-spacing:.06em;text-transform:uppercase;color:var(--mut)}.d-offer .lab b{color:var(--bad);font-weight:400}.d-offer .lab+.name,.d-offer .lab+.row{margin-top:0}' +
        // "perks": the logo, a welcome line and the benefits on the left, the form on the right.
        '.d-perks .card{max-width:860px;display:grid;grid-template-columns:minmax(0,1.06fr) minmax(0,1fr);border-radius:14px}' +
        '.d-perks .side{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;min-height:400px;padding:34px 30px 20px;text-align:center;color:#0b0f19;background:linear-gradient(180deg,#a7abb1 0%,#dce1e8 46%,#e9edf3 100%)}' +
        '.d-perks .side .logo{margin:0;max-width:210px;max-height:118px}.d-perks .side .wm{font-size:30px}.d-perks .side h3{font-size:23px;line-height:1.36;font-weight:700}' +
        '.perk{margin-top:auto;width:100%;display:flex;align-items:center;gap:10px;min-height:50px;padding:8px 12px;border-radius:8px;background:rgba(17,24,39,.13);font-size:16.5px;line-height:1.3;font-weight:600;color:#0b0f19}' +
        '.perk i{flex:none;width:32px;height:32px;border-radius:50%;background:var(--brand);color:var(--onbrand);display:flex;align-items:center;justify-content:center;font-size:15px;font-style:normal;font-weight:700}.perk span{flex:1;min-width:0;padding-right:42px;overflow-wrap:anywhere}' +
        '.dots{display:flex;gap:6px;justify-content:center}.dots i{width:7px;height:7px;border-radius:50%;border:1px solid rgba(17,24,39,.4)}.dots i.on{background:#fff;border-color:#fff}' +
        '.d-perks .main{display:flex;flex-direction:column;justify-content:center;padding:40px 30px 20px}.d-perks .x{top:10px;right:10px;width:30px;height:30px;font-size:18px;background:#fff;color:#111827;box-shadow:0 1px 5px rgba(0,0,0,.28)}' +
        '.d-perks select,.d-perks input[type=tel],.d-perks input[type=text],.d-perks .btn{border-radius:8px}.d-perks form{display:flex;flex-direction:column}.d-perks form>.check{order:3}.d-perks form>.foot{order:4}' +
        // "banner": your picture across the top (or the logo on the button colour) and a plain, square form under it.
        '.d-banner .card{max-width:400px;border-radius:4px;--line:#d5d8dd;box-shadow:0 20px 56px rgba(0,0,0,.32)}' +
        '.d-banner .side{display:flex;align-items:center;justify-content:center;height:206px;padding:20px;text-align:center;color:var(--onbrand);background-color:var(--brand);background-image:linear-gradient(160deg,rgba(255,255,255,.16),rgba(0,0,0,.2));background-size:cover;background-position:center}' +
        '.d-banner .side .logo{margin:0;max-width:230px;max-height:120px}.d-banner .side .wm{font-size:30px}' +
        '.d-banner .side.whole{display:block;height:auto;min-height:90px;padding:0;background:var(--soft)}.d-banner .side.whole img{display:block;width:100%;height:auto;max-height:56vh;object-fit:cover}' +
        '.d-banner .main{padding:30px 44px 14px}.d-banner form{display:flex;flex-direction:column}.d-banner form>h2{font-size:22px;font-weight:500;margin-bottom:8px}.d-banner form>h2+p{font-size:13.5px}' +
        '.d-banner .row{gap:0;margin-top:22px;border:1px solid var(--line);border-radius:3px;overflow:hidden}.d-banner .row:focus-within{border-color:#aeb4bd}.d-banner select,.d-banner input[type=tel],.d-banner input[type=text]{height:46px;border-width:1px;border-radius:3px}.d-banner select:focus,.d-banner input:focus{border-color:#aeb4bd;box-shadow:none}.d-banner .row select{height:44px;border:0;border-right:1px solid var(--line);border-radius:0}.d-banner .row input{height:44px;border:0;border-radius:0}' +
        '.d-banner .check{justify-content:center;align-items:center;margin-top:16px}.d-banner .check input{margin:0;accent-color:var(--brand)}' +
        '.d-banner .btn{align-self:center;width:auto;min-width:150px;max-width:100%;height:44px;margin-top:22px;padding:0 28px;border-radius:3px;box-shadow:0 3px 8px rgba(0,0,0,.24)}.d-banner .foot{margin-top:24px}' +
        '.d-banner .x{top:10px;right:10px;width:30px;height:30px;font-size:18px;background:rgba(255,255,255,.92);color:#111827;box-shadow:0 1px 5px rgba(0,0,0,.28)}' +
        // In these, the logo sits outside the form, so the form starts with a centred heading.
        '.d-offer form>.mark,.d-offer form>.logo,.d-perks form>.mark,.d-perks form>.logo,.d-banner form>.mark,.d-banner form>.logo{display:none}.d-offer form>h2,.d-offer form>h2+p,.d-perks form>h2,.d-perks form>h2+p,.d-banner form>h2,.d-banner form>h2+p{text-align:center}.d-perks form>h2{font-size:24px;margin-bottom:8px}.d-offer .err:empty,.d-perks .err:empty,.d-banner .err:empty{min-height:0;margin-top:0}' +
        '.x{position:absolute;top:10px;right:10px;z-index:2;width:36px;height:36px;padding:0;border:0;background:transparent;border-radius:50%;cursor:pointer;color:var(--mut);font-size:22px;line-height:1;font-family:inherit}.x:hover{background:var(--soft)}' +
        '.mark{width:44px;height:44px;border-radius:12px;background:var(--soft);display:flex;align-items:center;justify-content:center;color:var(--mut);margin-bottom:14px}' +
        '.logo{display:block;max-width:170px;max-height:46px;width:auto;height:auto;object-fit:contain;margin-bottom:14px}' +
        'h2{margin:0 0 6px;font-size:21px;line-height:1.25;font-weight:700;letter-spacing:-.01em;color:var(--ink);overflow-wrap:anywhere}p{margin:0;font-size:14px;line-height:1.5;color:var(--mut);overflow-wrap:anywhere}' +
        '.row{display:flex;gap:8px;margin-top:18px}select,input[type=tel],input[type=text]{height:50px;border:1px solid var(--line);border-radius:12px;background:var(--field);color:var(--ink);font-size:16px;font-family:inherit;padding:0 12px;outline:none;min-width:0}' +
        'option{color:#111827;background:#fff}input::placeholder{color:var(--dim);opacity:1}' +
        'select{flex:none;width:92px;padding-right:4px}.row select.dial-code{width:80px}.row select.dial-country{width:66px}input[type=tel],input[type=text]{flex:1;width:100%}select:focus,input:focus{border-color:#b6bbc4;border-color:color-mix(in srgb,var(--ink) 20%,var(--line))}select:focus-visible{box-shadow:0 0 0 3px color-mix(in srgb,var(--ink) 10%,transparent)}' +
        '.name{margin-top:18px}.name~.row{margin-top:10px}' +
        '.code{letter-spacing:.5em;text-align:center;font-size:24px!important;font-weight:600;padding-left:.5em!important;margin-top:18px}' +
        '.check{display:flex;gap:10px;align-items:flex-start;margin-top:14px;font-size:13px;line-height:1.45;color:var(--mut);cursor:pointer}.check input{width:18px;height:18px;margin:1px 0 0;flex:none;accent-color:var(--link)}' +
        '.btn{display:block;width:100%;height:50px;margin-top:16px;border:0;border-radius:12px;background:var(--a);color:var(--on);font-size:16px;font-weight:600;font-family:inherit;cursor:pointer}.btn[disabled]{opacity:.55;cursor:default}' +
        '.err{min-height:20px;margin-top:10px;font-size:13px;line-height:1.4;color:var(--bad)}' +
        '.links{display:flex;flex-wrap:wrap;gap:6px 16px;justify-content:center;margin-top:12px;font-size:14px;color:var(--dim)}.link{border:0;background:none;padding:6px 2px;font:inherit;color:var(--link);font-weight:600;cursor:pointer;text-decoration:underline;text-underline-offset:3px}.link[disabled]{color:var(--dim);text-decoration:none;cursor:default;font-weight:400}' +
        '.foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:4px 14px;margin-top:14px;font-size:11.5px;color:var(--dim)}.foot.two{justify-content:space-between}.foot a{color:inherit;text-decoration:none}.foot a:hover{text-decoration:underline}.foot .sec{white-space:nowrap}.foot .rt{display:inline-flex;align-items:baseline;color:var(--mut)}.foot .rt svg{display:block;flex:none;width:15px;height:13px}.foot .rt b{margin-left:-.5px;font:800 12.5px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;letter-spacing:-.04em}.d-midnight .foot .rt path:first-child{fill:#25B865}.foot .rt.pic{align-items:center;vertical-align:middle}.foot .rt img{width:auto;height:18px;max-width:none;margin:-2px 0 0 1px;border:0;border-radius:0;box-shadow:none}.ok{width:56px;height:56px;border-radius:50%;background:#dcfce7;color:#15803d;display:flex;align-items:center;justify-content:center;font-size:28px;margin:6px auto 14px}.center{text-align:center}' +
        '.html{color:var(--ink);overflow-wrap:anywhere}.html img{max-width:100%;height:auto}.html a{color:var(--link)}.html h1,.html h3,.html h4{margin:0 0 6px;line-height:1.25;color:var(--ink)}.slot{display:block}.slot>form>h2:first-child{margin-top:16px}';
    // Added on top of POP_CSS on small screens: the popup becomes a sheet at the bottom.
    var POP_CSS_PHONE = '.shade{align-items:flex-end;justify-content:center;padding:0}.card,.d-split .card,.d-corner .card,.d-offer .card,.d-perks .card{max-width:none;max-height:92vh;border-radius:22px 22px 0 0}.main{padding-bottom:max(18px,env(safe-area-inset-bottom))}' +
        '.d-glass .card,.d-midnight .card{border-width:1px 0 0}' +
        '.d-split .card{display:block}.d-split .side{min-height:0;height:128px;padding:16px 20px}.d-split .side ul{display:none}.d-split .side h3{font-size:19px}.d-split .x{background:rgba(255,255,255,.9);color:#111827}' +
        '.d-offer .card{padding:0 10px 10px;border-width:1px 0 0}.hero{padding:22px 44px 16px}.hero .logo{max-height:56px;margin-bottom:12px}.hero .wm{font-size:21px;margin-bottom:10px}.hero h3{font-size:23px}.hero p{font-size:15px;margin-top:6px}.d-offer .main{padding:18px 16px max(12px,env(safe-area-inset-bottom))}' +
        '.d-perks .card{display:block}.d-perks .side{min-height:0;gap:10px;padding:18px 44px 14px}.d-perks .side .logo{max-height:50px}.d-perks .side .wm{font-size:21px}.d-perks .side h3{font-size:17px}.perk{margin-top:2px;min-height:40px;padding:5px 10px;font-size:14px}.perk i{width:26px;height:26px;font-size:13px}.perk span{padding-right:36px}' +
        '.d-perks .main{display:block;padding:20px 20px max(16px,env(safe-area-inset-bottom))}' +
        // "banner" stays a card in the middle of the screen on phones too.
        '.d-banner{align-items:center;padding:16px}.d-banner .card{max-width:400px;border-radius:4px}.d-banner .side{height:168px}.d-banner .main{padding:24px 22px 12px}';
    var POP_DESIGNS = ' classic glass midnight split corner offer perks banner ', POP_BACKDROPS = ' blur dim clear ';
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
    // The frame of the popup: backdrop, card, picture side (split, banner) and the close button.
    // c: { design, backdrop, accent, title, logo, brand_name, image, side_title, side_text, perks }
    function popShell(c) {
        var design = POP_DESIGNS.indexOf(' ' + c.design + ' ') !== -1 ? c.design : 'classic', backdrop = POP_BACKDROPS.indexOf(' ' + c.backdrop + ' ') !== -1 ? c.backdrop : 'blur';
        var mk = function (tag, cls) { var el = document.createElement(tag); if (cls) el.className = cls; return el; };
        var shade = mk('div', 'shade d-' + design + ' b-' + backdrop), card = mk('div', 'card'), main = mk('div', 'main'), x = mk('button', 'x'), side, pic, el, list, i;
        // The logo, or the brand name in its place.
        var brand = function (to) {
            var logo = popSafeUrl(c.logo, false), b;
            if (logo) { b = mk('img', 'logo'); b.alt = c.brand_name || ''; b.src = logo; to.appendChild(b); }
            else if (c.brand_name) { b = mk('div', 'wm'); b.textContent = c.brand_name; to.appendChild(b); }
        };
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
        } else if (design === 'offer') {
            side = mk('div', 'hero'); brand(side);
            if (c.side_title) { el = mk('h3'); el.textContent = c.side_title; side.appendChild(el); }
            if (c.side_text) { el = mk('p'); el.textContent = c.side_text; side.appendChild(el); }
            card.appendChild(side);
        } else if (design === 'perks') {
            side = mk('div', 'side'); brand(side);
            if (c.side_title) { el = mk('h3'); el.textContent = c.side_title; side.appendChild(el); }
            list = (c.perks || []).filter(function (p) { return !!p; }).slice(0, 3);
            if (list.length) popPerks(side, list, shade);
            card.appendChild(side);
        } else if (design === 'banner') {
            side = mk('div', 'side'); pic = popSafeUrl(c.image, false);
            if (pic && c.fit === 'whole') {
                // The whole picture, nothing cropped: the top takes the picture's own shape.
                side.className = 'side whole'; el = mk('img'); el.alt = ''; el.src = pic; side.appendChild(el);
                el.onerror = (function (to) { return function () { to.className = 'side'; to.textContent = ''; brand(to); }; })(side);
            }
            else if (pic) { side.className = 'side pic'; side.style.backgroundImage = 'url("' + pic + '")'; }
            else brand(side);
            card.appendChild(side);
        }
        card.appendChild(main); card.appendChild(x); shade.appendChild(card);
        return { shade: shade, card: card, main: main, x: x, design: design };
    }
    // The benefits of "perks": one line at a time, changing every few seconds, with a dot for each.
    function popPerks(side, list, shade) {
        var pill = document.createElement('div'), tick = document.createElement('i'), text = document.createElement('span'), dots = null, n = 0, i, timer;
        pill.className = 'perk'; tick.textContent = '✓'; text.textContent = list[0];
        pill.appendChild(tick); pill.appendChild(text); side.appendChild(pill);
        if (list.length < 2) return;
        dots = document.createElement('div'); dots.className = 'dots';
        for (i = 0; i < list.length; i++) dots.appendChild(document.createElement('i')).className = i ? '' : 'on';
        side.appendChild(dots);
        timer = setInterval(function () {
            if (!shade.isConnected) { clearInterval(timer); return; }   // the popup was closed
            n = (n + 1) % list.length;
            text.textContent = list[n];
            for (i = 0; i < dots.children.length; i++) dots.children[i].className = i === n ? 'on' : '';
        }, 2600);
    }
    // The line under the form: "Secured by Retner", and the store's terms and privacy pages when asked for.
    function popFoot(c) {
        var f = document.createElement('div'), NS = 'http://www.w3.org/2000/svg', s, a, logo, svg, p, i,
            // The Retner wordmark, as in the dashboard's popup previews: sparkle, bag handle (a stroke), bag, then the "r" that "etner" follows.
            marks = [
                ['M18 22c1.4 6.4 3.6 8.6 10 10-6.4 1.4-8.6 3.6-10 10-1.4-6.4-3.6-8.6-10-10 6.4-1.4 8.6-3.6 10-10z', '#0E7C45'],
                ['M36 41v-9a11 11 0 0 1 22 0v8', ''],
                ['M31 40h30c-6 5-9 12-9 20v32H29a7 7 0 0 1-7-7.5L25 46a6 6 0 0 1 6-6z', '#25B865'],
                ['M61 92V66c0-13 8-21 21-21h7v13h-5c-6 0-10 3-10 11v23z', 'currentColor']
            ];
        f.className = 'foot' + (c && c.policies ? ' two' : '');
        if (c && c.policies) {
            s = document.createElement('span');
            a = document.createElement('a'); a.href = '/policies/terms-of-service'; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'T&C'; s.appendChild(a);
            s.appendChild(document.createTextNode(' | '));
            a = document.createElement('a'); a.href = '/policies/privacy-policy'; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Privacy'; s.appendChild(a);
            f.appendChild(s);
        }
        s = document.createElement('span'); s.className = 'sec'; s.appendChild(document.createTextNode('Secured by '));
        // Drawn here, nothing is fetched. Not a link: the popup must not send a shopper away in the middle of signing in.
        logo = document.createElement('span'); logo.className = 'rt'; logo.setAttribute('role', 'img'); logo.setAttribute('aria-label', 'Retner');
        svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '6 18 85 74'); svg.setAttribute('width', '15'); svg.setAttribute('height', '13');
        svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
        for (i = 0; i < marks.length; i++) {
            p = document.createElementNS(NS, 'path'); p.setAttribute('d', marks[i][0]);
            if (marks[i][1]) p.setAttribute('fill', marks[i][1]);
            else { p.setAttribute('fill', 'none'); p.setAttribute('stroke', '#25B865'); p.setAttribute('stroke-width', '6'); p.setAttribute('stroke-linecap', 'round'); }
            svg.appendChild(p);
        }
        logo.appendChild(svg);
        p = document.createElement('b'); p.setAttribute('aria-hidden', 'true'); p.textContent = 'etner'; logo.appendChild(p);
        // The Retner logo itself (a small picture: window.__retnerPassLogo, set by the page), where its dark letters can
        // be read. On the dark design, on a page that does not pass the picture, or if it does not load, the drawn mark above stays.
        var pic = /^(https:\/\/|\/)/.test(String(window.__retnerPassLogo || '')) && !(c && c.design === 'midnight') ? document.createElement('img') : null;
        if (pic) {
            var drawn = [svg, p];
            pic.alt = ''; pic.width = 63; pic.height = 18; pic.decoding = 'async';
            pic.onload = function () { if (pic.naturalWidth < 8) return; drawn.forEach(function (n) { n.style.display = 'none'; }); pic.style.display = 'block'; logo.className = 'rt pic'; };
            pic.style.display = 'none';
            pic.src = window.__retnerPassLogo;
            logo.appendChild(pic);
        }
        s.appendChild(logo);
        f.appendChild(s);
        return f;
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
  function sw(id, on, label) { return '<label class="switch"><input type="checkbox" data-f="' + id + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(label) + '"><span></span></label>'; }
  function sel(id, options, value) {
    return '<select class="input" data-f="' + id + '">' + options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
  }
  function row(title, text, control) { return '<div class="srow"><div><h4>' + title + '</h4><p>' + text + '</p></div><div class="ctl">' + control + '</div></div>'; }
  function saveBar() {
    return '<div class="sfoot"><span class="chip ok hidden" data-el="saved">Saved ✓</span><button class="btn o" type="button" data-act="discard">Discard</button><button class="btn k" type="button" data-act="save"' + (S.saving ? ' disabled' : '') + '>' + (S.saving ? 'Saving…' : 'Save changes') + '</button></div>';
  }

  function status(d) {
    if (!d.unlocked) return U().chip('Needs the Growth plan', 'warn');
    if (!d.settings.enabled) return U().chip('Off', 'mute');
    if (!d.running) return U().chip('On · waiting for a code channel', 'warn');
    if (d.no_code) return U().chip('Live · no code needed', 'warn');
    if (d.test_only) return U().chip('Live · test number only', 'warn');
    return U().chip('Live on your store', 'ok');
  }

  function notes(d) {
    var out = '';
    var live = d.channels_live || {};
    if (!d.unlocked) {
      out += '<div class="note warn">' + U().i('lock', 16) + '<div><b>Shopper login is part of Growth.</b> It collects verified phone numbers, like the lead popup. Your settings are saved and go live when you upgrade. <button class="link" type="button" data-view="plan">See plans</button></div></div>';
    }
    if (d.no_code) {
      out += '<div class="note warn mt-s">' + U().i('clock', 16) + '<div><b>Shoppers log in with just their number for now.</b> Login codes (OTP) are switched off by the Retner team, so the popup shows no code page and no code is sent. ' +
        'Each number is saved in your contacts, but it is not checked, so the account page shows no orders or addresses. Once codes are switched on, the popup asks for the code by itself.</div></div>';
    } else if (!live.whatsapp && !live.sms) {
      out += d.test_only
        ? '<div class="note warn mt-s">' + U().i('clock', 16) + '<div><b>Test mode: only the Retner test number can log in.</b> WhatsApp and SMS are not connected for login codes yet, so other shoppers see “Login codes cannot be sent right now”. Use this to try the login on your store; it works for everyone once a code channel is connected.</div></div>'
        : '<div class="note warn mt-s">' + U().i('clock', 16) + '<div><b>Codes cannot be sent yet.</b> The Retner team is still connecting WhatsApp and SMS for login codes. Until then the login stays hidden on your store, even when it is turned on here.</div></div>';
    }
    if (d.settings.enabled && !d.settings.replace_icon && !d.settings.auto_show) {
      out += '<div class="note mt-s">' + U().i('ucheck', 16) + '<div><b>Login is on, but nothing on your store opens it yet.</b> Turn on <b>Replace the account icon</b> below, or link any menu item or button in your theme to <code>#retner-pass</code>.</div></div>';
    }
    var sh = d.shopify || {};
    if (!sh.customers || !sh.orders) {
      out += '<div class="note mt-s">' + U().i('layers', 16) + '<div><b>' + (sh.customers ? 'Orders are' : 'Addresses and orders are') + ' not shown on the account page yet.</b> Open the Retner SmartPush app in your Shopify admin, go to <b>Login</b> and allow access to customers and orders. ' +
        'Login itself works without it.' + (sh.error ? ' <span class="ps-dim">Shopify said: ' + esc(sh.error) + '</span>' : '') + '</div></div>';
    }
    return out;
  }

  // The ready-made popups. "custom" is not a design of its own: it is the merchant's own HTML inside the chosen one.
  var DESIGNS = [['classic', 'Classic', 'A clean white card'], ['offer', 'Offer', 'Logo and headline on frosted glass, form on a white card'], ['perks', 'Benefits', 'Welcome line and changing benefits beside the form'], ['banner', 'Banner', 'Your picture on top, a plain form under it'],
    ['glass', 'Glass', 'A see-through frosted card'], ['midnight', 'Midnight', 'A dark frosted card'], ['split', 'Split', 'Your picture on one side'], ['corner', 'Corner', 'A small card in the corner']];
  var SIDE = { split: 1, offer: 1, perks: 1 };
  var BACKDROPS = [['blur', 'Frosted glass (your store, blurred)'], ['dim', 'Dark'], ['clear', 'Clear (store stays visible)']];
  var EXAMPLE_HTML = '<div style="text-align:center">\n  <p style="font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase">Members only</p>\n  <h2>Welcome to {{brand}}</h2>\n  <p>Log in with your mobile number to track orders and check out faster.</p>\n</div>\n\n{{form}}\n\n' +
    '<p style="text-align:center;font-size:12px;margin-top:10px">By continuing you agree to our <a href="/policies/terms-of-service">Terms</a> and <a href="/policies/privacy-policy">Privacy Policy</a>.</p>';
  var EXAMPLE_CSS = '.card { border-radius: 28px; }\n.btn { border-radius: 999px; text-transform: uppercase; letter-spacing: .06em; }\nh2 { font-family: Georgia, serif; }';
  // The merchant's own HTML shows only while it is switched on; picking a ready-made popup switches it off and keeps it.
  function ownOn(f) { return !!f.custom_html && f.use_custom !== false; }
  // Banner's own words, used when the merchant has not written any of their own yet.
  var FIRST_WORDS = { title: 'Log in or sign up', subtitle: 'Enter your mobile number. We will send you a code.', button_text: 'Continue' };
  var BANNER_WORDS = { title: 'Sign Up / Login', subtitle: 'Unlock deals you won’t want to miss!', button_text: 'Get Started' };
  function designName(key) { var d = DESIGNS.filter(function (x) { return x[0] === key; })[0]; return d ? d[1] : 'Classic'; }

  // One tile per popup. Each shows the real popup, small, with the merchant's own logo, text and colour (see paintMinis).
  function tiles(f) {
    var one = function (key, name, text, on, mini) {
      return '<button type="button" class="ps-tile' + (on ? ' on' : '') + '" role="radio" aria-checked="' + on + '" data-design="' + key + '" title="' + esc(text) + '">' +
        (mini ? '<span class="ps-th mini" data-mini="' + key + '" aria-hidden="true"></span>' : '<span class="ps-th t-' + key + '" aria-hidden="true"><i></i></span>') +
        (on ? '<span class="ps-inuse">In use</span>' : '') + '<b>' + name + '</b><small>' + text + '</small></button>';
    };
    return '<div class="ps-tiles" role="radiogroup" aria-label="Popup">' + DESIGNS.map(function (d) { return one(d[0], d[1], d[2], f.design === d[0] && !ownOn(f), true); }).join('') +
      one('custom', 'Your own HTML', ownOn(f) ? 'Inside ' + designName(f.design) : f.custom_html ? 'Saved, not in use' : 'Write the popup yourself', ownOn(f), !!f.custom_html) + '</div>';
  }
  function urlField(id, value, placeholder) {
    var bad = value && !popSafeUrl(value, false);
    return '<input class="input" data-f="' + id + '" maxlength="480" inputmode="url" value="' + esc(value) + '" placeholder="' + placeholder + '">' +
      '<p class="ps-hint' + (bad ? ' bad' : '') + '" data-hint="' + id + '">' + (bad ? 'This link will not be used. It must start with https://' : 'Upload it in Shopify admin → Content → Files, then paste the link here.') + '</p>';
  }
  // A picture: upload it, paste a link, or choose one uploaded before (the picker from media.js).
  var PICS = { image_url: ['hero', 1600, 'a wide picture works best, about 800 \u00d7 400'], logo_url: ['logo', 512, 'a see-through PNG works best'] };
  function picField(id, value, placeholder) {
    if (!window.RetnerMedia) return urlField(id, value, placeholder);
    return '<input type="hidden" data-f="' + id + '" value="' + esc(value) + '"><div data-pic="' + id + '"></div>';
  }
  function attachPics() {
    if (!window.RetnerMedia || !S.el || !S.form) return;
    Array.prototype.forEach.call(S.el.querySelectorAll('[data-pic]'), function (box) {
      var id = box.getAttribute('data-pic'), o = PICS[id];
      window.RetnerMedia.create(box, { value: S.form[id] || '', purpose: o[0], maxSide: o[1], hint: o[2], onChange: function (url) {
        if (!S.form || !S.el) return;
        S.form[id] = url;
        var hidden = S.el.querySelector('input[data-f="' + id + '"]'); if (hidden) hidden.value = url;
        if (!S.el.contains(box)) { if (S.page === 'popup') render(); return; }   // the page was redrawn while the picture was uploading
        paintPreview(); paintMinis();
      } });
    });
  }
  function codeBox(id, value, max, placeholder) {
    return '<textarea class="input ps-code" data-f="' + id + '" maxlength="' + max + '" rows="8" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="' + esc(placeholder) + '">' + esc(value) + '</textarea>' +
      '<div class="ps-codefoot"><span data-count="' + id + '">' + num(String(value || '').length) + ' / ' + num(max) + '</span><button class="link" type="button" data-act="example-' + id + '">Use the example</button>' +
      '<button class="link" type="button" data-act="clear-' + id + '">Clear</button></div>';
  }

  // What the storefront script receives, built from the form (same names as storefrontConfig in pass.js).
  function popConfig(f) {
    var store = (S.data && S.data.store) || {};   // the store's own name and logo, as saved from Shopify
    return { design: f.design, backdrop: f.backdrop, accent: f.accent, title: f.title, subtitle: f.subtitle, brand_name: f.brand_name || store.name || '', logo: f.logo_url || (f.use_store_logo !== false && store.logo && S.storeLogoOk === store.logo ? store.logo : ''), image: f.image_url, fit: f.image_fit, side_title: f.side_title, side_text: f.side_text,
      perks: f.perks, policies: !!f.policy_links, html: ownOn(f) ? f.custom_html : '', css: f.custom_css };
  }
  function iconNode(size) { var d = document.createElement('div'); d.innerHTML = icon(size); return d.firstChild; }
  var SAMPLE_NUMBER = '+91 ••••••1209';
  // What the country list next to the number shows (dial_show in pass.js): the code, the country letters, or both.
  var DIALS = [['code', 'Code only: +91', '+91'], ['country', 'Country only: IN', 'IN'], ['both', 'Both: +91 IN', '+91 IN']];
  function dialOf(f) { return DIALS.filter(function (x) { return x[0] === f.dial_show; })[0] || DIALS[0]; }
  // The fields of one screen, drawn like the storefront script draws them (nothing here can be typed into).
  function previewFields(f, c, screen) {
    var d = document.createElement('div');
    if (screen === 'welcome') {
      d.innerHTML = '<div class="err"></div><button class="btn" type="button" tabindex="-1">Continue as ' + SAMPLE_NUMBER + '</button><div class="links"><button class="link" type="button" tabindex="-1">Use another number</button></div>';
    } else {
      d.innerHTML = (f.ask_name ? '<div class="lab">Name <b>*</b></div><input class="name" type="text" tabindex="-1" placeholder="Your name" aria-hidden="true">' : '') +
        '<div class="lab">Phone <b>*</b></div><div class="row"><select class="dial-' + dialOf(f)[0] + '" tabindex="-1" aria-hidden="true"><option>' + dialOf(f)[2] + '</option></select><input type="tel" tabindex="-1" placeholder="Mobile number" aria-hidden="true"></div>' +
        (f.consent_show ? '<label class="check"><input type="checkbox" tabindex="-1"' + (f.consent_checked ? ' checked' : '') + '><span>' + esc(f.consent_text) + '</span></label>' : '') +
        '<div class="err"></div><button class="btn" type="button" tabindex="-1">' + esc(f.button_text || 'Continue') + '</button>';
    }
    d.appendChild(popFoot(c));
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
    root.appendChild(buildPopup(f, c, S.screen === 'welcome'));
  }
  // The popup itself, built like the storefront script builds it. Returns the backdrop with the card in it.
  function buildPopup(f, c, welcome) {
    var shell = popShell(c), fields = previewFields(f, c, welcome ? 'welcome' : 'login'), form = document.createElement('form');
    var title = welcome ? (f.welcome_title || 'Welcome back') + ((f.welcome_guest || '').trim() ? ', ' + f.welcome_guest.trim() : '') : c.title, text = welcome ? 'Log in again with the number you used last time.' : c.subtitle;
    // The storefront puts the heading and the fields in one <form>; the designs style it by that.
    if (c.html) {
      if (welcome) form.appendChild(document.createElement('h2')).textContent = title;
      while (fields.firstChild) form.appendChild(fields.firstChild);
      var built = popSafeHtml(c.html, { brand: c.brand_name || 'your store', title: c.title, subtitle: c.subtitle }); built.slot.appendChild(form); shell.main.appendChild(built.el);
    } else {
      form.appendChild(popHead(c, iconNode(26), title, text));
      while (fields.firstChild) form.appendChild(fields.firstChild);
      shell.main.appendChild(form);
    }
    return shell.shade;
  }
  // The small popups in the tiles: every ready-made popup drawn for real (desktop size, scaled down to fit), so the
  // merchant picks by what the shopper will see. "custom" is their own HTML inside the popup they chose.
  var MINI_CSS = ':host{display:block;position:absolute;inset:0;overflow:hidden;pointer-events:none}.fit{position:absolute;left:0;top:0;width:900px;transform-origin:0 0}' +
    '.shade{position:static;display:block;padding:0;z-index:auto}.shade::before{display:none}.card,.d-corner .card,.d-split .card,.d-perks .card,.d-offer .card,.d-banner .card{margin:0;max-height:none;animation:none}';
  function paintMinis() {
    if (!S.el || !S.form) return;
    var list = S.el.querySelectorAll('[data-mini]'), n;
    for (n = 0; n < list.length; n++) paintMini(list[n], S.form);
  }
  function paintMini(th, f) {
    var key = th.getAttribute('data-mini'), root = th.shadowRoot || th.attachShadow({ mode: 'open' });
    var c = popConfig(f), css = document.createElement('style'), fit = document.createElement('div'), own, shade, card, imgs, i;
    if (key !== 'custom') { c.design = key; c.html = ''; } else c.html = f.custom_html;
    root.textContent = '';
    css.textContent = POP_CSS + MINI_CSS; root.appendChild(css);
    if (c.css) { own = document.createElement('style'); own.textContent = popSafeCss(c.css); root.appendChild(own); }
    shade = buildPopup(f, c, false); card = shade.querySelector('.card');
    fit.className = 'fit'; fit.appendChild(shade); root.appendChild(fit);
    var place = function () {
      var w = card.offsetWidth, h = card.offsetHeight, W = th.clientWidth, H = th.clientHeight;
      if (!w || !h || !W || !H) return;
      var k = Math.min((W - 14) / w, (H - 14) / h, 1);
      fit.style.transform = 'translate(' + Math.round((W - w * k) / 2) + 'px,' + Math.round((H - h * k) / 2) + 'px) scale(' + k.toFixed(4) + ')';
    };
    place();
    imgs = root.querySelectorAll('img');   // a logo changes the height once it has loaded
    for (i = 0; i < imgs.length; i++) { imgs[i].addEventListener('load', place); imgs[i].addEventListener('error', place); }
  }
  function preview(withScreens) {
    var seg = function (v, label) { return '<button type="button" data-act="view-' + v + '" class="' + ((S.view === 'desktop') === (v === 'desktop') ? 'on' : '') + '">' + label + '</button>'; };
    var scr = function (v, label) { return '<button type="button" data-act="screen-' + v + '" class="' + ((S.screen === 'welcome') === (v === 'welcome') ? 'on' : '') + '">' + label + '</button>'; };
    return '<div class="ps-prevhead"><h4>Preview</h4><div class="seg">' + seg('phone', 'Phone') + seg('desktop', 'Desktop') + '</div></div>' +
      (withScreens ? '<div class="seg ps-screens">' + scr('login', 'New shopper') + scr('welcome', 'Welcome back') + '</div>' : '') +
      '<div class="ps-stage" aria-hidden="true"><div class="ps-frame"><div class="ps-fake"><div class="ps-fbar"><b></b><i></i><i></i><i></i><span>' + (S.form.replace_icon ? icon(22) : U().i('ucheck', 20)) + '</span></div>' +
      '<div class="ps-fhero"></div><div class="ps-fgrid"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div></div><div class="ps-host" inert></div></div></div>' +
      '<p class="ps-hint">' + (S.screen === 'welcome' && withScreens ? (S.form.welcome_back ? 'What a returning shopper sees. Their first name is used when we know it. Only the last four digits of their number are shown.' : 'Turn on “Welcome back” to show this to returning shoppers.')
        : 'This is the first screen. The code screen and your account page use the same colours.') + '</p>';
  }

  function pct(part, whole) { return whole > 0 ? Math.round(part * 100 / whole) + '%' : '0%'; }

  // ------------------------------------------------------------ page: Shopper login
  function renderLogin() {
    var d = S.data, f = S.form, st = d.stats || {}, live = d.channels_live || {};
    var by = st.by_channel || {};
    var sentBits = [by.whatsapp ? 'WhatsApp ' + num(by.whatsapp) : '', by.sms ? 'SMS ' + num(by.sms) : '', by.email ? 'Email ' + num(by.email) : ''].filter(Boolean);
    var chanChips = U().chip('WhatsApp ' + (live.whatsapp ? 'connected' : 'not connected'), live.whatsapp ? 'cv' : 'mute') + ' ' + U().chip('SMS ' + (live.sms ? 'connected' : 'not connected'), live.sms ? 'cv' : 'mute') +
      ' ' + U().chip('Email ' + (live.email ? 'connected' : 'not connected'), live.email ? 'cv' : 'mute');
    var seenN = Number(st.popup_views) || 0, logins = Number(st.logins) || 0;
    return '<div class="hello"><div><h1>Shopper <em>login.</em></h1><p>Shoppers tap the account icon, enter their mobile number and a 6-digit code. No passwords. Every login is a verified phone number in your contacts.</p></div><div class="r">' + status(d) + '</div></div>' +
      notes(d) +
      '<div class="ps-h mt"><h3>Who logged in · last ' + st.days + ' days</h3><p>How many shoppers saw the login popup, how many logged in, and how many came back.</p></div>' +
      '<div class="grid g4 mt-s">' +
        kpi('phone', 'tg', 'Saw the login popup', num(seenN), seenN ? 'Counted once a day for each shopper' : 'Nobody has seen it in this period yet') +
        kpi('medal', 'tg', 'Logged in', num(logins), logins ? (seenN ? pct(Math.min(logins, seenN), seenN) + ' of those who saw the popup' : num(st.shoppers) + ' different shoppers') : 'No logins in this period yet') +
        kpi('bag', 'tp', 'Did not log in', num(st.not_logged_in), seenN ? 'Saw the popup and left without a login' : 'Shoppers who see the popup and leave') +
        kpi('bottle', 'tm', 'Came back', num(st.returned), st.return_visits ? num(st.return_visits) + ' return visits by logged-in shoppers' : 'Logged-in shoppers who opened your store again') +
      '</div>' +
      '<div class="grid g4 mt-s">' +
        kpi('phone', 'tg', 'Different shoppers', num(st.shoppers), 'Each one is a verified mobile number') +
        kpi('medal', 'tm', 'Welcome back logins', num(st.back_logins), st.welcome_views ? '“Welcome back” was shown ' + num(st.welcome_views) + ' times' : 'Logins from the “Welcome back” screen') +
        kpi('plane', 'tm', 'Codes sent', num(st.codes_sent), sentBits.length ? sentBits.join(' · ') : (st.codes_failed ? num(st.codes_failed) + ' could not be sent' : 'WhatsApp, SMS and email codes')) +
        kpi('ticket', 'tp', 'Emails verified', num(st.emails_verified), 'Confirmed with a code on the account page') +
      '</div>' +
      '<div class="ps-cols mt"><div><div class="card">' +
        row('Turn on shopper login', 'Shows the login on your store. Needs the Retner app embed switched on in your theme.', sw('enabled', f.enabled, 'Turn on shopper login')) +
        row('Replace the account icon', 'Off: your theme’s own account icon and Shopify’s login page stay as they are. On: the account icon in your theme header becomes this icon and opens the login popup. If your header has no account icon, this one is added next to the cart. Either way, any link to <code>#retner-pass</code> opens the popup.',
          '<div class="ps-inline">' + sw('replace_icon', f.replace_icon, 'Replace the account icon') + '</div>') +
        row('Icon', 'The icon shown in your store header. It takes your theme’s own icon colour.',
          '<div class="ps-icons" role="radiogroup" aria-label="Icon">' + ICON_NAMES.map(function (n) { var on = (f.icon_style || 'retner') === n[0];
            return '<button type="button" class="ps-iconbox' + (on ? ' on' : '') + '" role="radio" aria-checked="' + on + '" data-icon="' + n[0] + '" title="' + n[1] + '" aria-label="' + n[1] + '">' + icon(26, n[0]) + '</button>'; }).join('') + '</div>') +
        row('Brand name', 'Used in the code message: “123456 is your verification code for <i>Brand</i>”.', '<input class="input" data-f="brand_name" maxlength="40" value="' + esc(f.brand_name) + '" placeholder="' + esc((d.store && d.store.name) || 'Your store name') + '">' +
          (d.store && d.store.name && !f.brand_name ? '<p class="ps-hint">Empty: your store name from Shopify, “' + esc(d.store.name) + '”, is used.</p>' : '')) +
        row('Send the code by', 'The first channel is tried first. The shopper can also switch on the code screen.', sel('channels', ORDERS, f.channels.join(',')) + '<div class="ps-chips">' + chanChips + '</div>') +
        row('Default country', 'The country code that is selected when the popup opens.', sel('country', COUNTRIES, f.country)) +
        row('Ask for marketing consent', 'A tick box under the number: shoppers who tick it agree to WhatsApp and SMS messages. Each consent is saved with the exact text.', sw('consent_show', f.consent_show, 'Ask for marketing consent')) +
        (f.consent_show ? row('Consent text', 'Say clearly what they will receive.', '<input class="input" data-f="consent_text" maxlength="200" value="' + esc(f.consent_text) + '">') +
          row('Tick the box by default', 'Leave off unless your legal advice says a pre-ticked box is fine in your market.', sw('consent_checked', f.consent_checked, 'Tick the box by default')) : '') +
        row('After login', 'Where the shopper goes once the code is right.', sel('after_login', [['account', 'Open the account page'], ['stay', 'Stay on the same page']], f.after_login)) +
        row('Keep shoppers logged in for', 'After this they enter a new code.', sel('session_days', [[7, '7 days'], [30, '30 days'], [60, '60 days'], [90, '90 days']], f.session_days)) +
        saveBar() +
      '</div></div>' +
      '<div class="ps-right"><div class="card ps-side"><h4>The popup shoppers see</h4>' +
        '<div class="ps-now"><span class="ps-th mini" data-mini="' + (ownOn(f) ? 'custom' : esc(f.design)) + '" aria-hidden="true"></span><div><b>' + esc(designName(f.design)) + (ownOn(f) ? ' · your own HTML' : '') + '</b>' +
        '<small>' + (f.welcome_back ? 'Welcome back is on' : 'Welcome back is off') + ' · ' + (f.auto_show ? 'opens by itself' : 'opens on a tap') + '</small></div></div>' +
        '<button class="btn o ps-wideb" type="button" data-view="passpopup">Choose the popup</button></div>' +
        '<div class="card ps-side mt"><h4>Good to know</h4><ul class="ps-list">' +
          '<li>The account page lives at <code>/apps/push/account</code> on your store: profile, addresses and recent orders.</li>' +
          '<li>A code works once, for 5 minutes, with 5 tries. Sending is limited per number and per network.</li>' +
          '<li>New shoppers are created as customers in Shopify with the tag <code>Retner Pass</code>.</li>' +
          '<li>Changes can take up to 5 minutes to show on the store.</li></ul></div></div></div>';
  }

  // ------------------------------------------------------------ page: Shopper popup
  function renderPopup() {
    var d = S.data, f = S.form;
    var perks = (f.perks || []).concat(['', '', '']).slice(0, 3);
    var side = !!SIDE[f.design];
    var store = d.store || {};
    var note = '';
    if (!d.unlocked) note = '<div class="note warn">' + U().i('lock', 16) + '<div><b>Shopper login is part of Growth.</b> You can set the popup up now; it shows on your store after you upgrade. <button class="link" type="button" data-view="plan">See plans</button></div></div>';
    else if (!f.enabled) note = '<div class="note">' + U().i('info', 16) + '<div><b>Shopper login is off.</b> This popup shows on your store once you turn the login on. <button class="link" type="button" data-view="pass">Open Shopper login</button></div></div>';
    return '<div class="hello"><div><h1>Shopper <em>popup.</em></h1><p>Choose the popup shoppers see when they log in, what returning shoppers see, and when it opens.</p></div><div class="r">' + status(d) + '</div></div>' +
      note +
      '<div class="ps-cols mt"><div><div class="card">' +
        '<div class="ps-sec"><h3>Choose a popup</h3><p>Pick a ready-made popup, then make it yours. The preview changes as you go.</p></div>' +
        '<div class="ps-pick">' + tiles(f) + (ownOn(f) ? '<p class="ps-hint">Your own HTML is in use, so its words show in place of the title and text. Pick any popup above to go back to a ready-made one (your HTML stays saved), or <button class="link" type="button" data-act="goto-own">change the words in your HTML</button>.</p>' : '') + '</div>' +
        (side ? row('Headline', f.design === 'offer' ? 'The big line above the form, for example “You’ve got 10% off”. Only promise an offer you really give.' : 'The line next to the form, for example “Welcome! Log in for the best deals”.',
            '<input class="input" data-f="side_title" maxlength="60" value="' + esc(f.side_title) + '" placeholder="Headline">') : '') +
        (f.design === 'offer' ? row('Line under the headline', 'One short line, for example “To claim, log in now”.', '<input class="input" data-f="side_text" maxlength="90" value="' + esc(f.side_text) + '">') : '') +
        (f.design === 'split' || f.design === 'perks' ? row(f.design === 'perks' ? 'Benefits' : 'Lines on the picture', f.design === 'perks' ? 'Up to three, shown one at a time, for example “Free shipping”. Leave a line empty to hide it.' : 'Up to three short lines. Leave any of them empty to hide it.',
            perks.map(function (p, n) { return '<input class="input' + (n ? ' mt-s' : '') + '" data-perk="' + n + '" maxlength="60" value="' + esc(p) + '" placeholder="Line ' + (n + 1) + '">'; }).join('')) : '') +
        (f.design === 'split' ? row('Picture', 'Fills one side of the popup (the top on phones). Without a picture that side uses your button colour.', picField('image_url', f.image_url, 'https://cdn.shopify.com/…/login.jpg')) : '') +
        (f.design === 'banner' ? row('Picture on top', 'Fills the whole top of the popup, edge to edge. A wide picture works best (about 800 × 400). Without a picture the top shows your logo on your button colour.', picField('image_url', f.image_url, 'https://cdn.shopify.com/…/login.jpg')) +
          row('How the picture fits', '<b>Fill the top</b>: the picture covers the whole top; its edges can be cut off. <b>Show the whole picture</b>: nothing is cut off, and the top takes the picture’s own shape.', sel('image_fit', [['cover', 'Fill the top'], ['whole', 'Show the whole picture']], f.image_fit || 'cover')) : '') +
        row('Your store’s logo', 'Uses the logo from your Shopify store (Settings → Brand, or the logo in your theme’s header) when you add none of your own below. Turn off to show ' + ((side && f.design !== 'split') || f.design === 'banner' ? 'your brand name' : 'the login icon') + ' instead.' + (f.design === 'banner' ? ' In Banner the logo shows only when there is no picture.' : ''),
          sw('use_store_logo', f.use_store_logo !== false, 'Use my store’s logo') + (f.use_store_logo !== false && !f.logo_url ? '<p class="ps-hint">' + (store.logo && S.storeLogoOk === store.logo ? 'Found: shown in the preview.' : 'The preview cannot show it here; your store shows the logo from Shopify.') + '</p>' : '')) +
        row('A different logo', 'Optional. Upload a logo, or paste a link, to use in place of the store’s logo.', picField('logo_url', f.logo_url, 'https://cdn.shopify.com/…/logo.png')) +
        row('Title', ownOn(f) ? 'Your own HTML is in use: this shows only where it says <code>{{title}}</code>.' : 'The heading above the number field.', '<input class="input" data-f="title" maxlength="60" value="' + esc(f.title) + '">') +
        row('Text under the title', ownOn(f) ? 'Your own HTML is in use: this shows only where it says <code>{{subtitle}}</code>.' : 'One short line that says what happens next. Leave empty to hide it.', '<input class="input" data-f="subtitle" maxlength="140" value="' + esc(f.subtitle) + '">') +
        row('Button text', 'The button under the number, for example Continue or Submit.', '<input class="input" data-f="button_text" maxlength="24" value="' + esc(f.button_text) + '">') +
        row('Button colour', 'The button and highlights in the popup and on the account page.', '<div class="ps-inline"><input type="color" class="ps-color" data-f="accent" value="' + esc(f.accent) + '" aria-label="Button colour"><span class="mono">' + esc(f.accent) + '</span></div>') +
        row('Behind the popup', 'What shoppers see around the popup while it is open.', sel('backdrop', BACKDROPS, f.backdrop)) +
        row('Ask for the name', 'Adds a name field above the number. The name is saved on the contact and on the Shopify customer.', sw('ask_name', f.ask_name, 'Ask for the name')) +
        row('Country code', 'What the small list before the number shows. Countries that share a code (the US and Canada, +1) keep their letters, so shoppers can tell them apart.', sel('dial_show', DIALS, dialOf(f)[0])) +
        row('Terms and privacy links', 'Shows “T&amp;C | Privacy” under the form. They open your store’s own policy pages, so add those in Shopify admin → Settings → Policies first.', sw('policy_links', f.policy_links, 'Terms and privacy links')) +
      '</div>' +
      '<div class="card mt"><div class="ps-sec"><h3>Returning shoppers</h3><p>What a shopper sees when they have logged in on the same phone or computer before.</p></div>' +
        row('Welcome back', 'They see “Welcome back”, their name and one button, <b>Continue as ' + SAMPLE_NUMBER + '</b>, with <b>Use another number</b> under it. Only the last four digits are shown. When their login has ended it opens by itself on every visit, so they can log in again with one tap; while they are still logged in it greets them once a day.',
          sw('welcome_back', f.welcome_back, 'Welcome back')) +
        (f.welcome_back ? row('Heading', 'The first name is added when we know it: “Welcome back, Asha”.', '<input class="input" data-f="welcome_title" maxlength="40" value="' + esc(f.welcome_title) + '">') +
          row('When we do not know the name', 'Used in place of the name: “Welcome back, valued customer”. Leave empty to show only the heading.', '<input class="input" data-f="welcome_guest" maxlength="40" value="' + esc(f.welcome_guest || '') + '" placeholder="valued customer">') : '') +
      '</div>' +
      '<div class="card mt"><div class="ps-sec"><h3>When it opens</h3><p>The popup always opens when a shopper taps the account icon or a link to <code>#retner-pass</code>.</p></div>' +
        row('Open it by itself', 'Shows the popup to shoppers who are not logged in, without a tap. It waits while the notification or lead popup is open.', sw('auto_show', f.auto_show, 'Open it by itself')) +
        (f.auto_show ? row('Wait before it opens', 'Counted from when the page opens.', sel('auto_delay', [[0, 'Open right away'], [3, '3 seconds'], [5, '5 seconds'], [10, '10 seconds'], [20, '20 seconds'], [30, '30 seconds']], f.auto_delay)) +
          row('If they close it', 'When it may open by itself again for the same shopper.', sel('auto_days', [[1, 'The next day'], [3, 'After 3 days'], [7, 'After 7 days'], [14, 'After 14 days'], [30, 'After 30 days']], f.auto_days)) : '') +
      '</div>' +
      '<div class="card mt" id="ps-own"><div class="ps-sec"><h3>Your own HTML and CSS</h3><p>For full control. Both are optional and work with every popup above.</p></div>' +
        '<div class="srow ps-wide"><div><h4>Your own HTML</h4><p>Takes the place of the icon, title and text. Write <code>{{form}}</code> where the number field and button should go; <code>{{brand}}</code>, <code>{{title}}</code> and <code>{{subtitle}}</code> are filled in for you. ' +
          'Text, pictures (https), links and <code>&lt;style&gt;</code> are kept. Scripts, forms and embedded frames are removed, because this popup handles phone numbers and login codes.</p></div>' +
          '<div class="ctl">' + (f.custom_html && !ownOn(f) ? '<div class="note mb-s">' + U().i('info', 16) + '<div><b>Saved, but not in use.</b> A ready-made popup is showing on your store. <button class="link" type="button" data-act="use-own">Use my HTML</button></div></div>' : '') +
            codeBox('custom_html', f.custom_html, 6000, '<h2>Welcome to {{brand}}</h2>\n{{form}}') + '</div></div>' +
        '<div class="srow ps-wide"><div><h4>Your own CSS</h4><p>Added after ours, so your rules win. Useful names: <code>.card</code> the popup, <code>.main</code> the form side, <code>.side</code> and <code>.hero</code> the headline side, <code>h2</code>, <code>p</code>, <code>input</code>, <code>.btn</code> the button, <code>.foot</code>.</p></div>' +
          '<div class="ctl">' + codeBox('custom_css', f.custom_css, 6000, '.btn { border-radius: 999px; }') + '</div></div>' +
      '</div></div>' +
      '<div class="ps-right"><div class="card ps-side">' + preview(true) + saveBar() + '</div></div></div>';
  }

  function render() {
    var keepY = window.scrollY;
    S.el.innerHTML = S.page === 'popup' ? renderPopup() : renderLogin();
    paintPreview();
    paintMinis();
    attachPics();
    if (keepY) window.scrollTo(0, keepY);
  }

  function readForm() {
    var f = S.form;
    S.el.querySelectorAll('[data-f]').forEach(function (el) {
      var k = el.getAttribute('data-f');
      if (el.type === 'checkbox') f[k] = el.checked;
      else if (k === 'channels') f[k] = el.value.split(',');
      else if (k === 'session_days' || k === 'auto_delay' || k === 'auto_days') f[k] = parseInt(el.value, 10);
      else f[k] = el.value;
    });
    var lines = S.el.querySelectorAll('[data-perk]');
    if (lines.length) f.perks = Array.prototype.map.call(lines, function (el) { return el.value.trim(); }).filter(Boolean);
    return f;
  }

  function heading() { return S.page === 'popup' ? '<h1>Shopper <em>popup.</em></h1>' : '<h1>Shopper <em>login.</em></h1>'; }
  function load() {
    var el = S.el;
    el.innerHTML = '<div class="hello"><div>' + heading() + '<p>Loading…</p></div></div><div class="grid g4">' + [1, 2, 3, 4].map(function () { return '<div class="card kpi"><span class="skel">Loading data</span><div class="n"><span class="skel">0000</span></div><span class="skel">loading</span></div>'; }).join('') + '</div>';
    S.api('/my-store/pass/settings?days=' + S.days).then(function (r) {
      if (S.el !== el) return;   // the other page was opened meanwhile
      if (!r.ok || !r.data.success) { el.innerHTML = '<div class="hello"><div>' + heading() + '</div></div>' + U().empty('', 'Could not load the login settings', esc(r.data.error || 'Please refresh the page.')); return; }
      S.data = r.data; S.form = JSON.parse(JSON.stringify(r.data.settings));
      render();
      checkStoreLogo(el);
    });
  }
  // The store's own logo is shown in the preview only once the picture has really loaded.
  function checkStoreLogo(el) {
    var url = S.data && S.data.store && S.data.store.logo;
    if (!url || S.storeLogoOk === url || !/^https:\/\//i.test(url)) return;
    var im = new Image();
    im.onload = function () {
      if (S.el !== el || !S.data || !S.data.store || S.data.store.logo !== url || im.naturalWidth < 9) return;
      S.storeLogoOk = url;
      if (S.page === 'popup' && S.form) { readForm(); render(); }
    };
    im.src = url;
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
      if (S.toast) S.toast(S.page === 'popup' ? 'Saved. The popup changes on your store within 5 minutes.'
        : r.data.settings.enabled ? (r.data.running ? (r.data.test_only ? 'Saved. Login is on in test mode: only the test number can log in.' : 'Saved. Login is live on your store.') : 'Saved. Login will show once a code channel is connected.') : 'Saved. Login is off.');
    });
  }

  function gotoOwn() { var box = S.el.querySelector('#ps-own'); if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  function onClick(e) {
    var t = e.target.closest ? e.target.closest('[data-design]') : null;
    if (t && S.el.contains(t) && S.data) {
      readForm();
      var key = t.getAttribute('data-design');
      if (key === 'custom') {
        // "Your own HTML" starts from the example; the box is further down the page.
        if (!S.form.custom_html) S.form.custom_html = EXAMPLE_HTML;
        S.form.use_custom = true;
        render();
        gotoOwn();
        return;
      }
      // A ready-made popup: the merchant's own HTML is switched off (and kept), so the popup they picked is what shows.
      S.form.design = key; if (S.form.custom_html) S.form.use_custom = false;
      if (key === 'banner' && Object.keys(FIRST_WORDS).every(function (w) { return S.form[w] === FIRST_WORDS[w]; })) Object.keys(BANNER_WORDS).forEach(function (w) { S.form[w] = BANNER_WORDS[w]; });
      render();
      var again = S.el.querySelector('[data-design="' + key + '"]'); if (again) again.focus();
      return;
    }
    var ic = e.target.closest ? e.target.closest('[data-icon]') : null;
    if (ic && S.el.contains(ic) && S.data) {
      readForm(); S.form.icon_style = ic.getAttribute('data-icon'); render();
      var same = S.el.querySelector('[data-icon="' + S.form.icon_style + '"]'); if (same) same.focus();
      return;
    }
    var b = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!b || !S.el.contains(b)) return;
    var act = b.getAttribute('data-act');
    if (act === 'save') save();
    if (act === 'discard') { S.form = JSON.parse(JSON.stringify(S.data.settings)); render(); }
    if (act === 'view-phone' || act === 'view-desktop') { readForm(); S.view = act === 'view-desktop' ? 'desktop' : 'phone'; render(); }
    if (act === 'screen-login' || act === 'screen-welcome') { readForm(); S.screen = act === 'screen-welcome' ? 'welcome' : 'login'; render(); }
    if (act === 'example-custom_html') { readForm(); S.form.custom_html = EXAMPLE_HTML; S.form.use_custom = true; render(); }
    if (act === 'use-own') { readForm(); S.form.use_custom = true; render(); }
    if (act === 'goto-own') gotoOwn();
    if (act === 'example-custom_css') { readForm(); S.form.custom_css = EXAMPLE_CSS; render(); }
    if (act === 'clear-custom_html') { readForm(); S.form.custom_html = ''; S.form.use_custom = true; render(); }
    if (act === 'clear-custom_css') { readForm(); S.form.custom_css = ''; render(); }
  }
  // Switches, lists and the colour change what the page shows (consent rows, preview): redraw, keeping what was typed.
  function onChange(e) {
    if (!e.target.getAttribute || !S.data) return;
    var k = e.target.getAttribute('data-f');
    if (!k && !e.target.hasAttribute('data-perk')) return;
    readForm();
    if (k === 'welcome_back') S.screen = S.form.welcome_back ? 'welcome' : 'login';   // show what was just switched on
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
    if (typingMinis) clearTimeout(typingMinis);
    typingMinis = setTimeout(function () { typingMinis = null; paintMinis(); }, 450);   // the small popups follow a little later
  }
  var typingMinis = null;
  var resizing = null;
  window.addEventListener('resize', function () { if (resizing) clearTimeout(resizing); resizing = setTimeout(function () { resizing = null; paintPreview(); paintMinis(); }, 120); });

  // opts.page: 'login' (switches, the code channels and the numbers) or 'popup' (the look of the popup and when it opens).
  window.RetnerLogin = {
    mount: function (el, opts) {
      if (S.el !== el) {
        if (S.el) { S.el.removeEventListener('click', onClick); S.el.removeEventListener('change', onChange); S.el.removeEventListener('input', onInput); }
        el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('input', onInput);
      }
      S.el = el; S.api = opts.api; S.toast = opts.toast || null; S.page = opts.page === 'popup' ? 'popup' : 'login';
      if (S.page !== 'popup') S.screen = 'login';
      S.data = null; S.form = null;
      load();
    },
  };
})();
