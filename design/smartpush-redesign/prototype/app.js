/* Retner SmartPush — redesign prototype (vanilla JS, hash routing) */
// 3D brand icons (from the Retner brand book icon set)
const IC={
 "alarm": "assets/icons/alarm.png",
 "bag": "assets/icons/bag.png",
 "bottle": "assets/icons/bottle.png",
 "cash": "assets/icons/cash.png",
 "chart": "assets/icons/chart.png",
 "coins": "assets/icons/coins.png",
 "coupon": "assets/icons/coupon.png",
 "medal": "assets/icons/medal.png",
 "megaphone": "assets/icons/megaphone.png",
 "phone": "assets/icons/phone.png",
 "plane": "assets/icons/plane.png",
 "scooter": "assets/icons/scooter.png",
 "ticket": "assets/icons/ticket.png"
};

// ---- helpers: icons, logo, kite, sunburst, charts, sample data ----
const P={home:"M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",mega:"M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15 8a5 5 0 0 1 0 8M18 5a9 9 0 0 1 0 14",zap:"M13 2 3 14h9l-1 8 10-12h-9z",users:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",layers:"M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5",card:"M3 5h18v14H3zM8 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4M5 17c.5-2 2-3 3-3s2.5 1 3 3M14 9h5M14 13h4",win:"M3 4h18v16H3zM3 9h18",chart:"M3 3v18h18M7 15l4-4 3 3 6-6",bill:"M2 5h20v14H2zM2 10h20",sliders:"M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4",search:"M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.3-4.3",bell:"M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0",plus:"M12 5v14M5 12h14",send:"M22 2 11 13M22 2l-7 20-4-9-9-4z",menu:"M4 7h16M4 12h16M4 17h16",arr:"M5 12h14M13 6l6 6-6 6",up:"M7 17 17 7M8 7h9v9",chev:"M9 18l6-6-6-6",down:"M7 10l5 5 5-5",check:"M20 6 9 17l-5-5",help:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01",spark:"M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z",cal:"M3 4h18v18H3zM16 2v4M8 2v4M3 10h18"};
const I=(n,s)=>`<svg class="i" ${s?`style="width:${s}px;height:${s}px"`:''} viewBox="0 0 24 24"><path d="${P[n]}"/></svg>`;
const img=(n,s,st='')=>`<img class="ico" src="${IC[n]}" width="${s}" height="${s}" style="${st}" alt="">`;
const logo=(s=26)=>`<svg width="${s}" height="${s}" viewBox="0 0 100 100"><path d="M18 22c1.4 6.4 3.6 8.6 10 10-6.4 1.4-8.6 3.6-10 10-1.4-6.4-3.6-8.6-10-10 6.4-1.4 8.6-3.6 10-10z" fill="#0E7C45"/><path d="M36 41v-9a11 11 0 0 1 22 0v8" stroke="#25B865" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M31 40h30c-6 5-9 12-9 20v32H29a7 7 0 0 1-7-7.5L25 46a6 6 0 0 1 6-6z" fill="#25B865"/><path d="M61 92V66c0-13 8-21 21-21h7v13h-5c-6 0-10 3-10 11v23z" fill="#202923"/></svg>`;
const logoW=(s=26)=>`<svg width="${s}" height="${s}" viewBox="0 0 100 100"><path d="M18 22c1.4 6.4 3.6 8.6 10 10-6.4 1.4-8.6 3.6-10 10-1.4-6.4-3.6-8.6-10-10 6.4-1.4 8.6-3.6 10-10z" fill="#3FD07F"/><path d="M36 41v-9a11 11 0 0 1 22 0v8" stroke="#3FD07F" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M31 40h30c-6 5-9 12-9 20v32H29a7 7 0 0 1-7-7.5L25 46a6 6 0 0 1 6-6z" fill="#25B865"/><path d="M61 92V66c0-13 8-21 21-21h7v13h-5c-6 0-10 3-10 11v23z" fill="#fff"/></svg>`;
const lotus=(s=14,c='#0E7C45')=>`<svg width="${s}" height="${s}" viewBox="0 0 24 24"><path d="M12 4c2.2 2.3 2.9 5.4 0 9.5C9.1 9.4 9.8 6.3 12 4z" fill="${c}"/><path d="M3.5 9.5c3.3.2 6.4 2 8.5 6.5-4.4.6-7.6-1.6-8.5-6.5zM20.5 9.5c-.9 4.9-4.1 7.1-8.5 6.5 2.1-4.5 5.2-6.3 8.5-6.5z" fill="${c}" opacity=".8"/></svg>`;
let _k=0;
function kite(c1,c2,s=40,rot=0,lot=false){const id='k'+(_k++);return `<svg width="${s}" height="${s*1.35}" viewBox="-42 -56 84 114" style="transform:rotate(${rot}deg);overflow:visible;display:block"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><path d="M0-54 40-10 0 46-38-10z" fill="url(#${id})"/><path d="M0-54-38-10 0 46z" fill="#fff" opacity=".16"/><path d="M0-54V46M-38-10H40" stroke="#fff" stroke-opacity=".55" stroke-width="1.4"/>${lot?`<g transform="translate(-10 -21) scale(.85)">${lotus(24,'rgba(14,90,50,.75)').replace(/<\/?svg[^>]*>/g,'')}</g>`:''}<path d="M0 46-9 58 11 56z" fill="${c2}"/></svg>`}
function sunburst(size,stroke,kites=[]){let g='';[34,62,90].forEach(r=>g+=`<circle r="${r}" fill="none" stroke="${stroke}" stroke-width=".5"/>`);for(let a=0;a<360;a+=30){const t=a*Math.PI/180;g+=`<line x1="0" y1="0" x2="${Math.cos(t)*100}" y2="${Math.sin(t)*100}" stroke="${stroke}" stroke-width=".35"/>`}
 kites.forEach(([r,a,sc,c])=>{const t=a*Math.PI/180;g+=`<path transform="translate(${Math.cos(t)*r} ${Math.sin(t)*r}) rotate(${a+90}) scale(${sc})" d="M0-9 5.5 0 0 11-5.5 0z" fill="${c}"/>`});
 return `<svg width="${size}" height="${size}" viewBox="-100 -100 200 200" style="display:block">${g}</svg>`}
const fmt=n=>n.toLocaleString('en-IN');
const subs30=[10,4,9,5,5,5,2,1,5,6,1,4,7,1,5,5,1,5,6,7,8,5,3,2,4,5,1,3,8,3];
const subsCum=subs30.reduce((r,v,i)=>(r.push((r[i-1]||1581)+v),r),[]);
const sent30=[12,8,15,9,11,6,14,10,9,13,16,8,12,7,10,15,9,11,13,8,10,14,12,9,46,58,1706,22,18,15];
function smooth(pts){let d=`M${pts[0][0]},${pts[0][1]}`;for(let i=0;i<pts.length-1;i++){const p0=pts[i-1]||pts[i],p1=pts[i],p2=pts[i+1],p3=pts[i+2]||p2;d+=` C${p1[0]+(p2[0]-p0[0])/6},${p1[1]+(p2[1]-p0[1])/6} ${p2[0]-(p3[0]-p1[0])/6},${p2[1]-(p3[1]-p1[1])/6} ${p2[0]},${p2[1]}`}return d}
function area(v,{c='#25B865',h=180,fillOp=.22,stroke=2.2,lo,hi,dots=false}={}){const W=1000,H=300;lo=lo??Math.min(...v);hi=hi??Math.max(...v);const pts=v.map((x,i)=>[i/(v.length-1)*W,10+(1-(x-lo)/((hi-lo)||1))*(H-20)]);const d=smooth(pts);const id='a'+(_k++);
 return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:${h}px;display:block;overflow:visible"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity="${fillOp}"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="${d} L${W},${H} L0,${H}z" fill="url(#${id})"/><path d="${d}" fill="none" stroke="${c}" stroke-width="${stroke}" vector-effect="non-scaling-stroke" stroke-linecap="round"/></svg>`}

// ---- app shell + pages ----
const NAV=[['','',[['home','Overview','home']]],['Engage','var(--m)',[['campaigns','Campaigns','mega'],['automations','Automations','zap','3 off'],['popups','Popups','win']]],['Audience','var(--k)',[['subscribers','Subscribers','users'],['segments','Segments','layers'],['contacts','Contacts','card']]],['Insights','var(--p)',[['analytics','Analytics','chart']]],['Account','var(--ink)',[['plan','Plan & billing','bill'],['settings','Settings','sliders']]]];
const TITLE={home:'Overview',campaigns:'Campaigns',creator:'New campaign',automations:'Automations',popups:'Popups',subscribers:'Subscribers',segments:'Segments',contacts:'Contacts',analytics:'Analytics',plan:'Plan & billing',settings:'Settings'};
const GRP={campaigns:'Engage',creator:'Campaigns',automations:'Engage',popups:'Engage',subscribers:'Audience',segments:'Audience',contacts:'Audience',analytics:'Insights',plan:'Account',settings:'Account'};
function shell(r,body,o={}){const act=r==='creator'?'campaigns':r;
 return `<div class="app">
 <aside class="side ${o.menu?'open':''}">
  <div class="brand">${logo(26)}<b>retner</b><em>SmartPush</em></div>
  <div class="store"><div class="av">2X</div><div><b>2X Nutrition</b><small>2xnutrition.com</small></div><span style="margin-left:auto;color:var(--ink3)">${I('down',15)}</span></div>
  <nav class="nav">${NAV.map(([g,c,it])=>(g?`<div class="grp"><i style="background:${c}"></i>${g}</div>`:'')+it.map(([k,l,ic,b])=>`<a href="#${k}" class="${act===k?'on':''}">${I(ic)}${l}${b?`<span class="b">${b}</span>`:''}</a>`).join('')).join('')}</nav>
  <div class="trial"><small>Free trial</small><b>11 days left</b><div class="bar"><i></i></div><a href="#plan">Choose a plan ${I('arr',14)}</a></div>
 </aside>${o.menu?'<div class="scrim"></div>':''}
 <div class="main">
  <header class="top"><button class="ib mb">${I('menu')}</button><div class="crumb">${GRP[r]?`${GRP[r]} ${I('chev',13)}`:''}<b>${TITLE[r]}</b></div>
   <div class="s">${I('search',15)}<span>Search or jump to…</span><kbd>⌘K</kbd></div><button class="ib mb sp">${I('search')}</button>
   <button class="ib">${I('bell')}<i></i></button><div class="me">RK</div></header>
  <main class="page">${body}</main>
 </div>
 <nav class="bnav"><a href="#home" class="${act==='home'?'on':''}">${I('home',20)}</a><a href="#campaigns" class="${act==='campaigns'?'on':''}">${I('mega',20)}</a><a href="#creator" class="plus">${I('plus',22)}</a><a href="#subscribers" class="${['subscribers','segments','contacts'].includes(act)?'on':''}">${I('users',20)}</a><a class="${['automations','popups','analytics','plan','settings'].includes(act)?'on':''}">${I('menu',20)}</a></nav>
 ${o.cmd?cmdPal():''}
 </div>`}
function cmdPal(){return `<div class="cmd-bg"><div class="cmd"><div class="in">${I('search',18)}<span>cart</span><kbd style="font-size:11px;border:1px solid var(--line2);border-radius:6px;padding:0 6px">esc</kbd></div>
 <div class="gl">Go to</div>
 <div class="it on"><span class="tile sm tp">${img('bag',22)}</span>Analytics › Cart recovery<small>↵</small></div>
 <div class="it"><span class="tile sm tg">${img('alarm',22)}</span>Automations › Abandoned cart<small>Running</small></div>
 <div class="it"><span class="tile sm tm">${img('coupon',22)}</span>Segments › Added to cart recently<small>79 people</small></div>
 <div class="gl">Actions</div>
 <div class="it"><span class="tile sm tm">${img('megaphone',22)}</span>New campaign from “Cart reminder”<small>C</small></div>
 <div class="it"><span class="tile sm tp">${img('ticket',22)}</span>Turn on Price drop<small></small></div><div style="height:10px"></div></div></div>`}
const hello=(h,p,r='',back='')=>`<div class="hello"><div>${back}<h1>${h}</h1>${p?`<p>${p}</p>`:''}</div>${r?`<div class="r">${r}</div>`:''}</div>`;
const band=(cls,ic,stats)=>`<section class="band ${cls}"><div class="ob">${img(ic,92)}</div>${stats.map(s=>`<div class="st"><div class="lb">${s[0]}</div><b class="num">${s[1]}</b><small>${s[2]}</small></div>`).join('')}</section>`;
const range=`<div class="seg"><button>7d</button><button class="on">30d</button><button>90d</button></div>`;
const sent=`<span class="chip ok" style="height:24px">Sent ✓</span>`;

/* ---------- OVERVIEW ---------- */
const SY=x=>36+7*Math.sin(x/1000*Math.PI*2);
function stringSvg(){const L=548,R=612;let d='';for(let x=0;x<=L;x+=6)d+=(x?' L':'M')+x+' '+SY(x).toFixed(1);
 const y1=SY(L),y2=SY(R);
 d+=` C ${L+26} ${y1+2}, ${L+48} ${y1+14}, ${L+44} ${y1+34} C ${L+40} ${y1+54}, ${L+6} ${y1+52}, ${L+6} ${y1+32} C ${L+6} ${y1+12}, ${L+34} ${y2-1}, ${R} ${y2}`;
 for(let x=R+6;x<=1000;x+=6)d+=' L'+x+' '+SY(x).toFixed(1);
 return `<svg class="st" viewBox="0 0 1000 262" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="#202923" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`}
function home(){
 const H=[['phone','tg','1,717','Subscribers','','',9],['bottle','tg','145','Visited the store','8% of subscribers','#E3F5EA',28],['bag','tp','93','Started a cart','','',46],['plane','tm','74','Got a reminder','80% of carts','#FFF1CC',71],['coins','tg','4','Came back and bought','4% of carts','#E3F5EA',90]];
 return hello('Good afternoon, <em>2X Nutrition.</em>','Here’s who came back in the last 30 days — and who’s still out there.',`${range}<a class="btn k" href="#creator">${I('plus',15)}New campaign</a>`)+`
 <section class="grid g-a">
  <div class="coral">
   <div class="halo"></div><div class="obj">${img('bag',180,'filter:drop-shadow(0 24px 24px rgba(120,20,40,.25))')}</div>
   <div style="position:relative;z-index:1">
    <div class="lbl">Open carts · last 30 days</div>
    <div class="big num">₹1,83,132</div>
    <p>is still sitting in 47 open carts. 74 of 93 carts got a reminder, and 4 shoppers came back to buy.</p>
    <div class="chips"><span class="chip" style="background:#fff;color:var(--pd)">4 recovered ✓</span><span class="chip" style="background:rgba(255,255,255,.2);color:#fff">47 still open</span></div>
    <div class="cta"><a class="btn w" href="#creator">${I('send',15)}Send a cart reminder</a><a class="btn line" href="#analytics">View open carts</a></div>
   </div>
  </div>
  <div class="subs">
   <div class="ph">${img('phone',92,'filter:drop-shadow(0 16px 20px rgba(14,124,69,.2))')}</div>
   <div class="lbl" style="color:var(--kd)">Subscribers</div>
   <div class="v2 num">1,717</div>
   <div class="d"><span>+136</span>in 30 days · 108 active this week</div>
   <div class="ch">${area(subsCum,{c:'#25B865',h:150,fillOp:.28})}</div>
  </div>
 </section>
 <section class="card toran mt">
  <div class="hd" style="padding:0"><h3>The customer <em>journey.</em></h3><p>Last 30 days · from subscribe to purchase</p><a class="r btn sm o" href="#analytics">Open analytics ${I('arr',13)}</a></div>
  <div class="string-wrap">${stringSvg()}
   ${H.map(h=>`<div class="hang" style="left:${h[6]}%;top:${SY(h[6]*10)}px"><span class="cord" style="height:${[44,38,50,38,44][H.indexOf(h)]}px"></span><span class="bub ${h[1]}">${img(h[0],60)}</span><span class="n num">${h[2]}</span><small>${h[3]}</small>${h[4]?`<span class="pct" style="background:${h[5]}">${h[4]}</span>`:''}</div>`).join('')}
  </div>
 </section>
 <section class="jobs">
  <a class="job j1" href="#campaigns"><span class="lbl">Marketing</span><span class="o">${img('megaphone',92)}</span><h3>Campaigns</h3><p>7 sent · 2,586 delivered all time</p><div class="jf"><span class="chip data">Last: Black Friday · 1,706</span>${I('arr',16)}</div></a>
  <a class="job j2" href="#analytics"><span class="lbl">Sales</span><span class="o">${img('coupon',92)}</span><h3>Cart recovery</h3><p>47 open carts · ₹1,83,132</p><div class="jf"><span class="chip rec">4 recovered</span>${I('arr',16)}</div></a>
  <a class="job j3" href="#automations"><span class="lbl">Engagement</span><span class="o">${img('alarm',88)}</span><h3>Automations</h3><p>4 of 7 running · 243 sent this month</p><div class="jf"><span class="chip cv">3 to switch on</span>${I('arr',16)}</div></a>
  <a class="job j4" href="#segments"><span class="lbl">Retention</span><span class="o">${img('medal',88)}</span><h3>Win-back</h3><p>1,572 inactive for 30+ days</p><div class="jf"><span class="chip ok">Set up in 1 min</span>${I('arr',16)}</div></a>
 </section>
 <section class="grid g-a mt">
  <div class="card"><div class="hd"><h3>Recent campaigns</h3><a class="r link" href="#campaigns">View all ${I('arr',14)}</a></div>
   ${CAMP.slice(0,3).map(campRow).join('')}</div>
  <div class="card"><div class="hd"><h3>Live</h3><span class="r link" style="color:var(--kd)"><span style="width:7px;height:7px;border-radius:50%;background:var(--k)"></span>Streaming</span></div>
   ${LIVE.slice(0,3).map(liveRow).join('')}</div>
 </section>`}
const CAMP=[['megaphone','tm','Black Friday Sale Live 🖤','Massive price drop + free gifts, only till 30th November','27 Nov, 2:24 pm','All subscribers',1706,7,'0.4%',1],['bag','tp','It is back in stock 📦','The product you were waiting for is available again','26 Nov, 1:38 am','New this week',28,0,'0%'],['ticket','tm','Rang Barsao, free gifts le jao!','Grab your free gift from Rang Barse Sale today','28 Feb, 11:19 am','All subscribers',197,'—','—'],['ticket','tm','Rang Barse Sale live 🎨','Up to 25% off + free gift','27 Feb, 1:48 pm','All subscribers',205,'—','—'],['alarm','tp','Last 6 hours of Fit Bharat Sale','Stop thinking and start shopping!','27 Jan, 4:14 pm','All subscribers',168,'—','—',1],['alarm','tp','Fit Bharat Sale ends tonight','Last call to claim your free gift','27 Jan, 12:03 pm','All subscribers',168,'—','—'],['megaphone','tm','Live: Fit Bharat Sale 🇮🇳','Up to 26% off + free gift for 77 hours only','24 Jan, 11:00 am','All subscribers',114,'—','—']];
const campRow=r=>`<div class="row"><span class="tile ${r[1]}">${img(r[0],30)}</span><div class="t"><b>${r[2]}</b><small>${r[4].split(',')[0]} · ${r[5]}</small></div>${r[9]?'<span class="chip data" style="height:24px;font-size:12px">⚡ Flash</span>':''}${sent}<div class="v num">${fmt(r[6])}<small style="display:block">${r[8]==='—'?'—':r[8]+' CTR'}</small></div></div>`;
const LIVE=[['plane','tm','Cart reminder sent','Subscriber #21993','3 min'],['bottle','tg','Visited the store','Subscriber #25037','29 min'],['plane','tm','Browse reminder sent','Subscriber #13307','38 min'],['bottle','tg','Viewed RealGainz Mass Gainer','Subscriber #26232','1 h'],['coins','tg','Placed an order · ₹2,300','Subscriber #3904','6 h'],['bag','tp','Updated cart · PowerHouse Pre-workout','Subscriber #3904','6 h']];
const liveRow=r=>`<div class="row"><span class="tile ${r[1]}">${img(r[0],28)}</span><div class="t"><b>${r[2]}</b><small>${r[3]}</small></div><span class="muted" style="font-size:12px">${r[4]}</span></div>`;

/* ---------- CAMPAIGNS ---------- */
function campaigns(){return hello('Campaigns','Every notification you’ve sent or scheduled.',`<button class="btn o">${I('ref'in P?'ref':'spark',15)}Process pending</button><a class="btn k" href="#creator">${I('plus',15)}New campaign</a>`)+
 band('b-m','megaphone',[['Campaigns sent','7','2 this month'],['Delivered','2,586','all time'],['Avg. click rate','0.3%','typical range 1–3%'],['Attributed revenue','₹0','0 orders']])+`
 <section class="card mt" style="overflow:hidden">
  <div class="hd"><div class="seg"><button class="on">All<span>7</span></button><button>Sent<span>7</span></button><button>Scheduled<span>0</span></button><button>Drafts<span>0</span></button></div><div class="r"><div class="inp" style="width:260px">${I('search',14)}Search campaigns</div></div></div>
  <table class="tbl"><thead><tr><th>Campaign</th><th>Audience</th><th>Sent on</th><th class="r">Delivered</th><th class="r">Clicks</th><th class="r">CTR</th><th>Status</th></tr></thead><tbody>
  ${CAMP.map(r=>`<tr><td class="full"><div class="tt"><span class="tile ${r[1]}">${img(r[0],28)}</span><div style="min-width:0"><b>${r[2]} ${r[9]?'<span class="chip data" style="height:22px;font-size:11.5px;margin-left:4px">⚡ Flash</span>':''}</b><small>${r[3]}</small></div></div></td><td class="hm"><span class="chip" style="background:var(--sunk);height:24px;font-size:12px">${r[5]}</span></td><td class="muted num" style="font-size:13px;white-space:nowrap">${r[4]}</td><td class="r num serif" style="font-size:18px">${fmt(r[6])}</td><td class="r num hm">${r[7]}</td><td class="r num hm">${r[8]}</td><td class="hm">${sent}</td></tr>`).join('')}
  </tbody></table></section>`}

/* ---------- CREATOR ---------- */
function creator(){
 const T=[['megaphone','Black Friday',1],['ticket','Weekend sale'],['bag','Back in stock'],['spark','New arrival'],['bag','Cart reminder'],['alarm','Last hours'],['coins','Order thank-you'],['coupon','Price drop'],['scooter','Free shipping'],['bottle','Reorder reminder'],['medal','We miss you'],['cash','Payday treat'],['chart','Review request'],['ticket','Bundle offer'],['medal','VIP early access'],['alarm','Low stock']];
 const A=[['phone','tg','All subscribers','1,717',1],['bottle','tg','Active · 7 days','108'],['bottle','tg','Active · 30 days','145'],['phone','tm','New this week','22'],['medal','tg','Inactive 30+ days','1,572'],['bag','tp','Added to cart','79'],['coins','tm','Bought recently','15'],['chart','ti','Chrome','1,699'],['phone','ti','Safari / iPhone','6']];
 return hello('New <em>campaign.</em>','Write once, preview on every device, then send or schedule.',`<a class="btn o" href="#campaigns">Save draft</a><button class="btn o">${I('bell',15)}Send test to me</button>`,`<a class="back" href="#campaigns">${I('arr',13).replace('M5 12h14M13 6l6 6-6 6','M19 12H5M11 6l-6 6 6 6')}Campaigns</a>`)+`
 <section class="grid g-cr" style="align-items:start">
  <div class="card">
   <div class="step"><span class="no tm">01</span><div><h4>Pick a template</h4><div class="sub">Or write your own. Seasonal templates come first.</div><div class="tchips">${T.map(t=>`<span class="tchip ${t[2]?'on':''}">${t[0]==='spark'?`<span style="width:24px;height:24px;display:grid;place-items:center">${I('spark',16)}</span>`:img(t[0],24)}${t[1]}</span>`).join('')}</div></div></div>
   <div class="step"><span class="no tp">02</span><div><h4>Write the message</h4><div class="sub">Short text never gets cut off on any device.</div>
    <div class="opts" style="margin-bottom:16px"><div class="opt"><span class="rd"></span><div><b>Regular</b><small>Standard broadcast</small></div></div><div class="opt on"><span class="rd"></span><div><b>Flash sale</b><small>Stops after an end time</small></div></div></div>
    <div style="display:flex;flex-direction:column;gap:14px">
     <div class="f"><label>Title <span>28 / 50</span></label><div class="fld fo">Black Friday early access 🖤</div></div>
     <div class="f"><label>Message <span>55 / 120</span></label><div class="fld" style="min-height:70px">Our biggest prices of the year, 24 hours early for you.</div></div>
     <div class="grid g2" style="gap:14px"><div class="f"><label>Link</label><div class="fld ph">yourstore.com/collections/sale</div><span class="hint">UTM tags are added for you</span></div><div class="f"><label>Discount code <span>Optional</span></label><div class="fld ph">e.g. BF20</div><span class="hint">Pick from your Shopify codes</span></div></div>
     <div class="grid g2" style="gap:14px"><div class="f"><label>Image <span>2:1 · 1350 × 675</span></label><div class="drop"><span class="tile tm">${img('ticket',26)}</span><span><b style="color:var(--ink);font-weight:500">Upload</b> or choose from library</span></div></div><div class="f"><label>Buttons <span>Up to 2</span></label><div class="fld">Shop deals</div><a class="link" style="font-size:12.5px">${I('plus',13)}Add button</a></div></div>
    </div></div></div>
   <div class="step"><span class="no tg">03</span><div><h4>Choose who gets it</h4><div class="sub">Live counts. Only subscribers with notifications on.</div>
    <div class="aud">${A.map(a=>`<div class="${a[4]?'on':''}"><span class="tile sm ${a[1]}">${img(a[0],24)}</span><b>${a[2]}</b><span class="num">${a[3]}</span></div>`).join('')}</div></div></div>
   <div class="step"><span class="no tg">04</span><div><h4>Send or schedule</h4><div class="sub">Goes out within 5 minutes of the time you pick.</div>
    <div class="opts"><div class="opt on"><span class="rd"></span><div><b>Send now</b><small>As soon as you confirm</small></div></div><div class="opt"><span class="rd"></span><div><b>Schedule</b><small>Pick a date and time</small></div></div></div>
    <div class="f mt"><label>Flash sale ends</label><div class="fld" style="background:var(--mt);border-color:#F6E2A8">Pick an end time</div><span class="hint">Shoppers who come online after this won’t receive it.</span></div></div></div>
  </div>
  <div class="pv">
   <div class="hd" style="padding:0 0 12px"><h3>Live <em>preview.</em></h3><div class="r seg"><button class="on">Android</button><button>Windows</button><button>Mac</button><button>iOS</button></div></div>
   <div class="stage"><div class="device"><div class="screen"><div class="clock">2:43</div><div class="date">Monday, 30 November</div>
    <div class="ntf"><div class="src"><i>2X</i>Chrome · 2xnutrition.com · now</div><b>Black Friday early access 🖤</b><p>Our biggest prices of the year, 24 hours early for you.</p><div class="im">${img('megaphone',80)}</div><div class="a"><span>Shop deals</span><span>Settings</span></div></div></div></div></div>
   <div class="card mt" style="padding:18px 20px">
    ${[['Audience','All subscribers'],['Recipients','1,717'],['Delivery','Now']].map(x=>`<div style="display:flex;justify-content:space-between;padding:6px 0;font-size:13.5px;color:var(--ink2)"><span>${x[0]}</span><b style="font-weight:500;color:var(--ink)">${x[1]}</b></div>`).join('')}
    <button class="btn k" style="width:100%;margin-top:12px;height:46px">${I('send',15)}Send to 1,717 subscribers</button>
   </div>
  </div>
 </section>`}

/* ---------- AUTOMATIONS ---------- */
function automations(){
 const A=[['phone','tg','Welcome','Thank new subscribers the moment they say yes.',['Subscribes','Push right away'],['22','1','4.5%'],1,'4,283 sent all time'],
 ['bag','tp','Abandoned cart','Bring shoppers back with the product photo and a one-tap cart link.',['Leaves a cart','Up to 3 reminders'],['154','3','1.9%'],1,'47 open carts'],
 ['bottle','tg','Browse abandonment','Remind shoppers of a product they viewed but didn’t add.',['Views a product','Push reminder'],['55','1','1.8%'],1,''],
 ['coins','tm','Order thank-you','Thank buyers after checkout, optionally with a code.',['Places an order','Push + code'],['12','0','0%'],1,''],
 ['coupon','tp','Price drop','Tell shoppers when a product they viewed gets cheaper.',['Price falls','Push'],['0','0','—'],0,''],
 ['ticket','tm','Back in stock','Tell shoppers when a sold-out product they viewed returns.',['Restocked','Push'],['0','0','—'],0,''],
 ['medal','tg','Win-back','Bring back subscribers who stopped visiting.',['30 days inactive','Push + code'],['0','0','—'],0,'1,572 eligible']];
 return hello('Automations','Set them up once — they run on their own every 5 minutes.',`<span class="chip cv" style="height:30px">● Engine ran 2 min ago</span><button class="btn o">Refresh</button>`)+
 band('b-g','alarm',[['Running','4 of 7','3 switched off'],['Sent this month','243','across automations'],['Clicks','5','2.1% click rate'],['Carts recovered','4','of 93 tracked']])+`
 <div class="hd" style="padding:24px 0 14px"><div class="seg"><button class="on">All<span>7</span></button><button>Running<span>4</span></button><button>Off<span>3</span></button></div></div>
 <section class="grid g3">
 ${A.map(a=>`<div class="card auto ${a[6]?'':'off'}"><div class="h2"><span class="tile ${a[1]}" style="width:52px;height:52px;border-radius:16px">${img(a[0],38)}</span><div><b>${a[2]} ${a[6]?'<span class="chip ok" style="height:22px;font-size:11.5px">On</span>':'<span class="chip" style="height:22px;font-size:11.5px;background:var(--sunk);color:var(--ink2)">Off</span>'}</b><p>${a[3]}</p></div></div>
  <div class="flow"><span class="chip">${a[4][0]}</span>${I('arr')}<span class="chip">${a[4][1]}</span></div>
  <div class="ast"><div><b class="num">${a[5][0]}</b><small>Sent · 30 days</small></div><div><b class="num">${a[5][1]}</b><small>Clicks</small></div><div><b class="num">${a[5][2]}</b><small>Click rate</small></div></div>
  <div class="ft"><span class="sw ${a[6]?'on':''}"></span>${a[6]?'Running':'Off'}${a[7]?`<span class="muted" style="font-size:12px">· ${a[7]}</span>`:''}<a class="btn sm ${a[6]?'o':'k'}">${a[6]?'Edit':'Set up'}</a></div></div>`).join('')}
  <div class="card auto" style="border-style:dashed;background:transparent"><div class="h2"><span class="tile ti" style="width:52px;height:52px;border-radius:16px">${img('scooter',38)}</span><div><b>Shipping updates <span class="chip data" style="height:22px;font-size:11.5px">Coming soon</span></b><p>Shipped, out for delivery and delivered notifications.</p></div></div><p class="hint" style="margin-top:auto">Waiting for Shopify approval — we’ll switch it on for you.</p></div>
 </section>`}

/* ---------- POPUPS ---------- */
function popups(){
 const D=[['Clean','#fff','#0E7C45',1],['Midnight','#202923','#FFB21E'],['Soft','#FAFAF7','#25B865'],['Bold','#F4637A','#fff'],['Luxe','#151A17','#C9A646'],['Fresh','#E3F5EA','#25B865'],['Festive','#FFF1CC','#F25C0C'],['Top bar','#fff','#202923']];
 return hello('Popups','Two popups on your store: one asks for notification permission, the other for a phone number or email.',`<button class="btn o">${I('spark',15)}Preview on store</button><button class="btn k">Publish changes</button>`)+`
 <section class="grid g2" style="margin-bottom:18px">
  <div class="notice b-g" style="background:var(--mint);border:1px solid #D7EEDF"><span class="tile" style="background:#fff">${img('phone',30)}</span><div style="flex:1"><b style="font-weight:500">Subscribe popup</b><div class="muted" style="font-size:12.5px">Live · 5 s after page load · 25 new subscribers this week</div></div><span class="sw on"></span></div>
  <div class="notice" style="background:#fff;border:1px solid var(--line)"><span class="tile tm">${img('ticket',30)}</span><div style="flex:1"><b style="font-weight:500">Lead popup</b><div class="muted" style="font-size:12.5px">Off · asks for a phone or email after the subscribe step</div></div><span class="sw"></span></div>
 </section>
 <section class="grid g-pp" style="align-items:start">
  <div>
   <div class="card"><div class="hd"><h3>Design</h3><p>Keeps your logo, text and timing</p></div>
    <div class="thumbs" style="padding:0 24px 24px">${D.map(d=>`<div class="thumb ${d[3]?'on':''}"><div class="p"><div style="background:${d[1]};color:${['#202923','#151A17','#F4637A'].includes(d[1])?'#fff':'#202923'}"><i></i><i></i><em style="background:${d[2]}"></em></div></div><div class="m">${d[0]}${d[3]?'<span class="chip ok" style="height:20px;font-size:11px;padding:0 8px">In use</span>':''}</div></div>`).join('')}</div></div>
   <div class="card mt"><div class="hd"><h3>Content</h3></div><div style="padding:0 24px 24px;display:flex;flex-direction:column;gap:14px">
    <div class="f"><label>Title</label><div class="fld">Stay in the loop 🔔</div></div>
    <div class="f"><label>Message</label><div class="fld">Exclusive deals, restocks and flash sales — first.</div></div>
    <div class="grid g2" style="gap:12px"><div class="f"><label>Allow button</label><div class="fld">Allow notifications</div></div><div class="f"><label>Dismiss button</label><div class="fld">Later</div></div></div>
    <div class="f"><label>Offer badge <span>Optional</span></label><div class="fld">Subscribers get early access to sales</div></div></div>
    <div class="acc">${[['Look','Brand colour · 16 px corners'],['Timing','5 s after load · all pages'],['After “Later”','Hide for 3 days']].map(x=>`<div class="row"><b>${x[0]}</b><small>${x[1]}</small>${I('chev',15)}</div>`).join('')}</div></div>
  </div>
  <div class="pv"><div class="hd" style="padding:0 0 12px"><h3>Live on your <em>store.</em></h3><div class="r seg"><button class="on">Desktop</button><button>Mobile</button></div></div>
   <div class="storev"><div class="bar3"><i></i><i></i><i></i><span>2xnutrition.com</span></div><div class="nv"><b>2X</b><span>Protein</span><span>Pre-workout</span><span>Offers</span></div>
    <div class="gr"><div></div><div></div><div></div><div></div><div></div><div></div></div>
    <div class="pop"><div class="top2">${img('phone',44)}<b>Stay in the loop 🔔</b></div><div class="bd">Exclusive deals, restocks and flash sales — first.<div style="margin-top:10px"><span class="chip data" style="height:24px;font-size:12px">🎁 Subscribers get early access</span></div><div class="bt"><span style="background:var(--kd);color:#fff">Allow notifications</span><span style="border:1px solid var(--line2)">Later</span></div><div class="pw">${logo(12)}Powered by Retner</div></div></div>
   </div></div>
 </section>`}

/* ---------- SUBSCRIBERS ---------- */
function subscribers(){
 const R=[['#27361','29 Nov','Chrome','16 h ago',1],['#27360','29 Nov','Chrome','18 h ago',1],['#27359','29 Nov','Chrome','20 h ago',1],['#27357','29 Nov','Chrome','20 h ago',1],['#27346','28 Nov','Chrome','2 d ago',1],['#27325','27 Nov','Safari','3 d ago',1],['#27144','25 Nov','Chrome','6 d ago',0],['#27086','24 Nov','Chrome','6 d ago',1]];
 return hello('Subscribers','Who said yes to your notifications, and how that’s growing.',`<button class="btn o">${I('down',15)}Export</button><a class="btn k" href="#popups">Grow with popups</a>`)+
 band('b-g','phone',[['Subscribers','1,717','2,751 all time'],['Gained · 7 days','+25','<span class="neg">−24%</span> vs previous week'],['Active · 7 days','108','visited with notifications on'],['Unsubscribed','1,034','all time']])+`
 <section class="grid g-a mt">
  <div class="card"><div class="hd"><h3>Growth</h3><p>Total subscribers · last 30 days</p><div class="r">${range}</div></div><div style="padding:0 24px">${area(subsCum,{c:'#25B865',h:220,fillOp:.22})}</div><div class="xl"><span>1 Nov</span><span>8 Nov</span><span>15 Nov</span><span>22 Nov</span><span>30 Nov</span></div></div>
  <div class="card"><div class="hd"><h3>By browser</h3><a class="r link" href="#segments">Segments ${I('arr',14)}</a></div>
   ${[['chart','Chrome',1699],['phone','Safari / iPhone',6],['bottle','Firefox',5],['coins','Edge',1],['plane','Other',6]].map(b=>`<div class="row"><div class="t"><b>${b[1]}</b></div><div class="bar2"><i style="width:${Math.max(b[2]/1717*100,2)}%"></i></div><span class="serif num" style="font-size:18px;min-width:52px;text-align:right">${fmt(b[2])}</span></div>`).join('')}</div>
 </section>
 <section class="card mt" style="overflow:hidden"><div class="hd"><h3>All subscribers</h3><div class="r"><div class="seg"><button class="on">All</button><button>Active</button><button>Unsubscribed</button></div><div class="inp" style="width:200px">${I('search',14)}Search ID</div></div></div>
  <table class="tbl"><thead><tr><th>Subscriber</th><th>Subscribed</th><th>Browser</th><th>Last seen</th><th>Status</th></tr></thead><tbody>
  ${R.map(r=>`<tr><td><div class="tt"><span class="tile sm ${r[4]?'tg':'ti'}">${img('phone',22)}</span><b>Subscriber ${r[0]}</b></div></td><td class="hm muted">${r[1]}</td><td class="hm muted">${r[2]}</td><td class="muted">${r[3]}</td><td class="full">${r[4]?'<span class="chip cv" style="height:24px">Active</span>':'<span class="chip" style="height:24px;background:var(--sunk);color:var(--ink2)">Unsubscribed</span>'}</td></tr>`).join('')}
  </tbody></table><div class="pager"><span>1–8 of 2,751</span><div style="display:flex;gap:6px"><button class="btn sm o">Previous</button><button class="btn sm o">Next</button></div></div></section>`}

/* ---------- SEGMENTS ---------- */
function segments(){
 const B=[['phone','var(--mint)','All subscribers','Everyone with notifications on',1717],['bottle','var(--mint)','Active · 7 days','Visited your store this week',108],['bottle','var(--mint)','Active · 30 days','Visited your store this month',145],['phone','var(--mango)','New this week','Subscribed in the last 7 days',22],['medal','linear-gradient(165deg,#DDF5E7,#BDE9CE)','Inactive 30+ days','Good for a win-back offer',1572],['bag','var(--blush)','Added to cart','In the last 30 days',79],['coins','var(--mango)','Bought recently','Ordered in the last 30 days',15]];
 const D=[['chart','Chrome','Android and desktop',1699],['phone','Safari / iPhone','Apple devices',6],['bottle','Firefox','',5],['coins','Edge','',1]];
 const card=s=>`<div class="segc" style="background:${s[1]}"><span class="o">${img(s[0],70)}</span><b>${s[2]}</b><small>${s[3]}</small><div class="n num">${fmt(s[4])}<span>${Math.round(s[4]/1717*100)}% of all</span></div><div class="ft"><div class="bar2" style="background:rgba(255,255,255,.7)"><i style="width:${Math.max(s[4]/1717*100,2)}%"></i></div><a class="btn sm w" style="margin-left:auto" href="#creator">${I('send',13)}Send</a></div></div>`;
 return hello('Segments','Ready-made audiences, counted live. Pick one to send a targeted campaign.',`<button class="btn o">Refresh</button><a class="btn k" href="#creator">${I('plus',15)}New campaign</a>`)+`
 <div class="hd" style="padding:0 0 14px"><h3>By <em>behaviour.</em></h3><p>Visits, carts and orders · updated 2:43 pm</p></div>
 <section class="grid g4">${B.map(card).join('')}</section>
 <section class="card mt" style="overflow:hidden"><div class="hd"><h3>By <em>browser & device.</em></h3><p>When an image or offer only works on some devices</p></div>
  ${D.map(d=>`<div class="row"><span class="tile ti">${img(d[0],28)}</span><div class="t"><b>${d[1]}</b><small>${d[2]||'&nbsp;'}</small></div><div class="bar2"><i style="width:${Math.max(d[3]/1717*100,2)}%"></i></div><span class="serif num" style="font-size:20px;min-width:60px;text-align:right">${fmt(d[3])}</span><a class="btn sm o" href="#creator">${I('send',13)}Send</a></div>`).join('')}</section>`}

/* ---------- CONTACTS ---------- */
function contacts(){
 const R=[['Customer 8158499176505','#2087 · S-25037','28 min ago'],['Customer 31459028697145','#2521 · S-26232','1 h ago'],['Anonymous subscriber','#2759 · S-27361','2 h ago'],['Anonymous subscriber','#2758 · S-27360','2 h ago'],['Customer 9410906357817','#233 · S-2052','4 h ago'],['Customer 9948635562041','#1285 · S-16716','16 h ago']];
 const c=`<span style="display:inline-flex;gap:4px;flex-wrap:wrap"><span class="chip cv" style="height:22px;font-size:11.5px">Push</span><span class="chip" style="height:22px;font-size:11.5px;background:var(--sunk);color:var(--ink4)">WhatsApp</span><span class="chip" style="height:22px;font-size:11.5px;background:var(--sunk);color:var(--ink4)">SMS</span><span class="chip" style="height:22px;font-size:11.5px;background:var(--sunk);color:var(--ink4)">Email</span></span>`;
 return hello('Contacts','One row per person — every device, plus the phone, email and orders we’ve learned.',`<button class="btn o">${I('down',15)}Export CSV</button><a class="btn k" href="#popups">Collect phone & email</a>`)+
 band('b-p','bag',[['Contacts','2,756','people across all devices'],['With phone','0','0 WhatsApp opt-ins'],['With email','0','—'],['Buyers','0','0 new in 7 days']])+`
 <div class="notice mt" style="background:var(--mango)"><span class="tile" style="background:#fff">${img('ticket',30)}</span><div style="flex:1;min-width:220px"><b style="font-weight:500">No phone numbers or emails yet</b><div style="font-size:12.5px;color:var(--ink2)">The Lead popup asks for a number in exchange for a reward code, so you can reach shoppers on WhatsApp and SMS too.</div></div><a class="btn ink" href="#popups">Turn on Lead popup</a></div>
 <section class="card mt" style="overflow:hidden"><div class="hd"><div class="seg"><button class="on">All<span>2,756</span></button><button>Phone or email</button><button>WhatsApp opt-in</button><button>Buyers</button></div><div class="r"><div class="inp" style="width:280px">${I('search',14)}Name, phone, email or ID</div></div></div>
  <table class="tbl"><thead><tr><th>Contact</th><th>Phone</th><th>Email</th><th>Consent</th><th class="r">Orders</th><th>Last seen</th></tr></thead><tbody>
  ${R.map(r=>`<tr><td><div class="tt"><span class="tile sm tg">${img('phone',22)}</span><div><b>${r[0]}</b><small>${r[1]}</small></div></div></td><td class="hm muted">—</td><td class="hm muted">—</td><td class="full">${c}</td><td class="r hm num">0</td><td class="muted">${r[2]}</td></tr>`).join('')}
  </tbody></table></section>`}

/* ---------- ANALYTICS ---------- */
function analytics(){
 const kp=(ic,t,l,v,s)=>`<div class="card kpi"><div class="h"><span class="tile sm ${t}">${img(ic,24)}</span>${l}</div><div class="n num">${v}</div><div class="s">${s}</div></div>`;
 return hello('Analytics','Real results from your subscribers · times in IST.',`${range}<button class="btn o">${I('down',15)}Export</button>`)+`
 <div class="seg" style="margin-bottom:18px"><button class="on">Overview</button><button>Cart recovery</button><button>Live events</button></div>
 <section class="grid g4">${kp('phone','tg','New subscribers','136','<span class="neg">−39%</span> vs previous 30 days')}${kp('plane','tm','Notifications sent','1,977','1,734 campaigns · 243 automated')}${kp('chart','tg','Click rate','0.6%','11 clicks')}${kp('coins','tp','Attributed revenue','₹0','0 orders attributed')}</section>
 <section class="card mt"><div class="hd"><h3>Notifications <em>sent.</em></h3><p>Daily · last 30 days</p><div class="r seg"><button class="on">Sent</button><button>Clicks</button><button>Subscribers</button></div></div>
  <div class="bars">${sent30.map(v=>`<i class="${v>1000?'pk':''}" style="height:${v>1000?100:Math.max(v/70*42,4)}%"></i>`).join('')}<span class="ann" style="left:${26.5/30*100}%;top:-14px">27 Nov · Black Friday · 1,706</span></div>
  <div class="xl"><span>1 Nov</span><span>8 Nov</span><span>15 Nov</span><span>22 Nov</span><span>30 Nov</span></div></section>
 <section class="card mt" style="overflow:hidden"><div class="hd"><span class="tile tp">${img('bag',30)}</span><div><h3>Cart <em>recovery.</em></h3><p>47 open carts right now, worth ₹1,83,132</p></div><a class="r link">All carts ${I('arr',14)}</a></div>
  <div class="fun" style="border-top:1px solid var(--line)">${[['Carts tracked',93,100,''],['Reminded',74,80,'80%'],['Clicked',3,3,'3%'],['Recovered',4,4,'4%']].map(f=>`<div><div class="lb"><span>${f[0]}</span><span class="muted">${f[3]}</span></div><b class="num">${f[1]}</b><div class="bar"><i style="width:${Math.max(f[2],3)}%"></i></div></div>`).join('')}<div style="background:var(--blush)"><div class="lb"><span>Recovered revenue</span></div><b class="num">₹0</b><div class="hint">Not attributed yet — check order tracking</div></div></div></section>
 <section class="grid g-a mt">
  <div class="card" style="overflow:hidden"><div class="hd"><h3>Automations</h3><p>Last 30 days</p></div>
   <table class="tbl"><thead><tr><th>Automation</th><th class="r">Sent</th><th class="r">Clicks</th><th class="r">CTR</th><th class="r">Revenue</th></tr></thead><tbody>
   ${[['bag','tp','Abandoned cart',154,3,'1.9%'],['bottle','tg','Browse abandonment',55,1,'1.8%'],['phone','tg','Welcome',22,1,'4.5%'],['coins','tm','Order thank-you',12,0,'0%']].map(r=>`<tr><td><div class="tt"><span class="tile sm ${r[1]}">${img(r[0],22)}</span><b>${r[2]}</b></div></td><td class="r num">${r[3]}</td><td class="r num hm">${r[4]}</td><td class="r num">${r[5]}</td><td class="r num hm muted">₹0</td></tr>`).join('')}</tbody></table></div>
  <div class="card"><div class="hd"><h3>Live</h3><span class="r link" style="color:var(--kd)"><span style="width:7px;height:7px;border-radius:50%;background:var(--k)"></span>Streaming</span></div>${LIVE.map(liveRow).join('')}</div>
 </section>`}

/* ---------- PLAN ---------- */
function plan(){
 const PL=[['Free','$0','',['1,000 impressions / month','Unlimited subscribers','All popup designs','Campaigns & automations','“Powered by Retner” badge'],'Move to Free'],
 ['Starter','$15','/ month',['10,000 impressions / month','Remove “Powered by Retner”','Segments: cart, inactive, buyers','Email support'],'Choose Starter'],
 ['Growth','$59','/ month',['50,000 impressions / month','Lead popup with reward code','Contacts & CSV export','WhatsApp opt-in filter','Priority support'],'Choose Growth',1],
 ['Custom','Custom','',['Custom impression allowance','Everything in Growth','Custom integrations','Dedicated account manager'],'Contact us']];
 return hello('Plan & billing','Your trial, this month’s usage, and the plans you can move to.')+`
 <section class="grid g-a">
  <div class="trialhero"><div class="o">${img('medal',150,'filter:drop-shadow(0 20px 24px rgba(120,20,40,.25))')}</div><div style="position:relative;max-width:520px"><div style="font-size:12.5px;opacity:.9">Current plan · Free trial</div><h2 style="margin-top:12px">Unlimited,<br><em>until 11 Dec.</em></h2><p>Everything is unlocked. After the trial your store moves to Growth unless you choose another plan. Billing runs through Shopify.</p>
   <div style="display:flex;align-items:center;gap:12px;margin-top:22px"><div style="width:220px;height:4px;background:rgba(255,255,255,.3);border-radius:4px"><i style="display:block;height:100%;width:63%;background:#fff;border-radius:4px"></i></div><span style="font-size:12.5px;opacity:.9">19 of 30 days used</span></div></div></div>
  <div class="card"><div class="hd"><h3>This <em>month.</em></h3><p>Resets 1 Dec</p></div>
   ${[['megaphone','tm','Campaign impressions','1,734'],['alarm','tg','Automation impressions','243'],['plane','tp','Total used','1,977'],['coins','tg','Remaining','Unlimited']].map(r=>`<div class="row"><span class="tile sm ${r[1]}">${img(r[0],22)}</span><div class="t"><b>${r[2]}</b></div><span class="serif num" style="font-size:20px">${r[3]}</span></div>`).join('')}</div>
 </section>
 <div class="hd" style="padding:30px 0 14px"><h3 style="font-size:26px">Choose a <em>plan.</em></h3><div class="r seg"><button class="on">Monthly</button><button>Yearly · 2 months free</button></div></div>
 <section class="plans">${PL.map(p=>`<div class="plan ${p[5]?'rec':''}"><h4>${p[0]}${p[5]?'<span class="chip ok" style="height:24px;font-size:11.5px">After trial</span>':''}</h4><div class="pr">${p[1]}<span> ${p[2]}</span></div><ul>${p[3].map(f=>`<li>${I('check')}${f}</li>`).join('')}</ul><button class="btn ${p[5]?'k':'o'}" style="width:100%">${p[4]}</button></div>`).join('')}</section>`}

/* ---------- SETTINGS ---------- */
function settings(){
 return hello('Settings','Your store details, logo and dashboard login.')+`
 <section class="set"><nav class="setnav"><a class="on">${I('home',16)}Store</a><a>${I('sliders',16)}Login & security</a><a>${I('bell',16)}Notification defaults</a><a>${I('users',16)}Team</a><a>${I('bill',16)}Billing</a></nav>
  <div><div class="card">
   <div class="srow"><div><h4>Store name</h4><p>Shown to shoppers in notifications</p></div><div class="fld" style="max-width:440px">2X Nutrition</div></div>
   <div class="srow"><div><h4>Logo</h4><p>The notification icon when a campaign has none</p></div><div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap"><div class="store" style="margin:0;padding:0;border:0;background:none"><div class="av" style="width:52px;height:52px;font-size:15px;border-radius:14px">2X</div></div><button class="btn sm o">Replace</button><button class="btn sm" style="color:var(--pd)">Remove</button></div></div>
   <div class="srow"><div><h4>Contact email</h4><p>Sent to push services as the sender contact</p></div><div class="fld" style="max-width:440px">sargamgera@2xnutrition.com</div></div>
   <div class="srow"><div><h4>Skip the custom popup</h4><p>Show the browser’s own permission prompt straight away</p></div><span class="sw"></span></div>
   <div style="display:flex;justify-content:flex-end;gap:8px;padding:18px 24px;border-top:1px solid var(--line)"><button class="btn o">Discard</button><button class="btn k">Save changes</button></div></div>
  <div class="card mt"><div class="srow"><div><h4>Dashboard password</h4><p>Sign in without opening Shopify. At least 10 characters.</p></div><div style="display:flex;gap:10px;max-width:440px;flex-wrap:wrap"><div class="fld ph" style="flex:1;min-width:200px">New password</div><button class="btn o">Set password</button></div></div></div></div>
 </section>`}

const PAGES={home,campaigns,creator,automations,popups,subscribers,segments,contacts,analytics,plan,settings};
function render(){const q=new URLSearchParams(location.search);const r=location.hash.slice(1)||'home';document.getElementById('root').innerHTML=shell(r,(PAGES[r]||home)(),{cmd:q.has('cmd'),menu:q.has('menu')});scrollTo(0,0)}
addEventListener('hashchange',render);render();
