// Extra overview widgets — relies on globals from tributary.js
(function(){
const svgNS = (w,h) => `viewBox="0 0 ${w} ${h}"`;

// ---------- Budget burn (cumulative MTD vs budget line + projection) ----------
function renderBurn(){
  const ks = activeKeys(), box = $('#burn'), svg = $('#burnSvg');
  const W = box.clientWidth, H = box.clientHeight; if (!W) return;
  const pl = 44, pr = 10, pt = 10, pb = 22, DIM = 30, mtdN = 16;
  const mtd = series.slice(-mtdN).map(r => ks.reduce((a,k)=>a+r[k],0));
  const cum = []; mtd.reduce((a,v,i)=> (cum[i] = a + v), 0);
  const avg7 = mtd.slice(-7).reduce((a,b)=>a+b,0)/7;
  const proj = [cum[mtdN-1]]; for (let d = mtdN; d < DIM; d++) proj.push(proj[proj.length-1] + avg7);
  const budget = ks.reduce((a,k)=>a + PROV[k].base*30*1.2, 0);
  const max = Math.max(budget, proj[proj.length-1]) * 1.08;
  const x = d => pl + d/(DIM-1)*(W-pl-pr), y = v => pt + (1 - v/max)*(H-pt-pb);
  let g = '';
  for (let i = 0; i <= 3; i++){ const v = max/3*i; g += `<line x1="${pl}" x2="${W-pr}" y1="${y(v)}" y2="${y(v)}" stroke="${css('--line')}" ${i?'stroke-dasharray="2 4"':''}/><text x="${pl-8}" y="${y(v)+4}" text-anchor="end" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="10">${fmt(v)}</text>`; }
  [1,8,15,22,30].forEach(d => g += `<text x="${x(d-1)}" y="${H-5}" text-anchor="middle" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="10">Nov ${d}</text>`);
  // ideal pace
  g += `<line x1="${x(0)}" y1="${y(0)}" x2="${x(DIM-1)}" y2="${y(budget)}" stroke="${css('--tx3')}" stroke-dasharray="4 4"/>`;
  g += `<line x1="${pl}" x2="${W-pr}" y1="${y(budget)}" y2="${y(budget)}" stroke="${css('--bad')}" stroke-width="1" opacity=".7"/>`;
  g += `<text x="${W-pr}" y="${y(budget)-6}" text-anchor="end" fill="${css('--bad')}" font-family="JetBrains Mono" font-size="10">BUDGET ${fmt(budget)}</text>`;
  const act = cum.map((v,i)=>`${x(i)},${y(v)}`).join(' ');
  g += `<polygon points="${x(0)},${y(0)} ${act} ${x(mtdN-1)},${y(0)}" fill="${css('--acc')}" opacity=".12"/>`;
  g += `<polyline points="${act}" fill="none" stroke="${css('--acc')}" stroke-width="2"/>`;
  const over = proj[proj.length-1] > budget;
  g += `<polyline points="${proj.map((v,i)=>`${x(mtdN-1+i)},${y(v)}`).join(' ')}" fill="none" stroke="${over?css('--warn'):css('--acc')}" stroke-width="2" stroke-dasharray="5 4"/>`;
  g += `<circle cx="${x(mtdN-1)}" cy="${y(cum[mtdN-1])}" r="4" fill="${css('--acc')}" stroke="${css('--bg2')}" stroke-width="2"/>`;
  g += `<text x="${x(mtdN-1)+8}" y="${y(cum[mtdN-1])+14}" fill="${css('--tx2')}" font-family="JetBrains Mono" font-size="10">TODAY</text>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = g;
  const end = proj[proj.length-1], pct = end/budget*100;
  $('#burnFoot').innerHTML = `
    <span><i class="k" style="background:${css('--acc')}"></i>Actual MTD<b>${fmt(cum[mtdN-1])}</b></span>
    <span><i class="k" style="background:${over?css('--warn'):css('--acc')}"></i>Projected month end<b>${fmt(end)}</b></span>
    <span>vs budget<b style="color:${over?css('--warn'):css('--acc')}">${pct.toFixed(0)}%</b></span>
    <span>Daily run-rate<b>${fmt(avg7)}</b></span>`;
  $('#burnSub').textContent = over ? `on pace to exceed by ${fmt(end-budget)}` : `${fmt(budget-end)} headroom`;
}

// ---------- Commitment coverage ----------
const COV = { az:[71,'RIs + Savings Plan'], aws:[58,'Savings Plans + RIs'], gcp:[42,'CUDs'] };
const COV_TARGET = 70;
function renderCov(){
  const ks = activeKeys();
  let h = ks.map(k => {
    const [p] = COV[k], col = p >= COV_TARGET ? css('--acc') : p >= 55 ? css('--warn') : css('--bad');
    return `<div class="cov-row"><span class="name"><span class="dot ${k}"></span>${PROV[k].name}</span>
      <div class="track"><i style="width:${p}%;background:${col}"></i><span class="tgt" style="left:${COV_TARGET}%" title="Target ${COV_TARGET}%"></span></div>
      <span class="pct">${p}%</span></div>`;
  }).join('');
  const gap = ks.reduce((a,k)=>a + Math.max(0, COV_TARGET - COV[k][0]) / 100 * PROV[k].base * 30 * .55 * .3, 0);
  h += `<div class="cov-note">Target <span class="mono" style="color:var(--tx)">${COV_TARGET}%</span> of eligible steady-state compute. Closing the gap would save about <b>${fmt(gap)}/mo</b>.</div>`;
  $('#cov').innerHTML = h;
}

// ---------- Cost movers ----------
const MOVERS = [
  ['gcp','BigQuery','cp-analytics-prod', 1.42],
  ['az','AKS','cp-erp-prod', 1.18],
  ['aws','NAT Gateway','cp-portal-prod', 1.27],
  ['aws','EC2','cp-batch', 0.81],
  ['az','SQL Database','cp-dev', 0.74],
  ['gcp','Cloud Storage','cp-media', 1.09],
];
function spark(seed, up){
  const r = rng(seed); const pts = Array.from({length:14},(_,i)=> .5 + (up-1)*(i/13)*1.4 + (r()-.5)*.25);
  const mn = Math.min(...pts), mx = Math.max(...pts);
  return pts.map((v,i)=>`${i/13*70},${20 - (v-mn)/(mx-mn||1)*18}`).join(' ');
}
function renderMovers(){
  const ks = activeKeys();
  const rows = MOVERS.filter(m => ks.includes(m[0])).map((m,i)=>{
    const base = PROV[m[0]].base * 7 * (.08 + (i%3)*.05);
    return { p:m[0], s:m[1], proj:m[2], f:m[3], delta: base*(m[3]-1), seed:i+11 };
  }).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta)).slice(0,5);
  $('#movers').innerHTML = rows.map(r => {
    const up = r.delta > 0, col = up ? css('--bad') : css('--acc');
    return `<div class="mv"><span class="n"><span class="dot ${r.p}"></span><span>${r.s}<small>${r.proj}</small></span></span>
      <svg viewBox="0 0 70 22"><polyline points="${spark(r.seed, r.f)}" fill="none" stroke="${col}" stroke-width="1.5"/></svg>
      <span class="v" style="color:${col}">${up?'+':'−'}${fmt(Math.abs(r.delta))}</span>
      <span class="delta ${up?'up':'down'}" style="text-align:center">${up?'+':''}${((r.f-1)*100).toFixed(0)}%</span></div>`;
  }).join('');
}

// ---------- Waste ----------
const WASTE = [
  { n:'Idle VMs & instances', p:['az','aws'], c:17, v:2310 },
  { n:'Unattached disks', p:['aws','az'], c:243, v:3480 },
  { n:'Orphaned snapshots', p:['aws','gcp'], c:1180, v:1260 },
  { n:'Unused public IPs', p:['az','aws','gcp'], c:38, v:140 },
  { n:'Idle load balancers', p:['aws','gcp'], c:6, v:390 },
  { n:'Oversized DB tiers', p:['az','gcp'], c:9, v:2050 },
];
function renderWaste(){
  const ks = activeKeys();
  const rows = WASTE.map(w => { const share = w.p.filter(p=>ks.includes(p)).length / w.p.length; return {...w, c:Math.round(w.c*share), v:w.v*share}; }).filter(w => w.c > 0);
  const tot = rows.reduce((a,w)=>a+w.v,0);
  $('#wasteSub').textContent = `${fmt(tot)}/mo recoverable`;
  $('#waste').innerHTML = rows.map(w => `<div class="wst" onclick="location.hash='recommendations'">
      <div class="top"><span>${w.n}</span><em>${w.c.toLocaleString()}</em></div>
      <b>${fmt(w.v)}<span style="font-size:12px;color:var(--tx3);font-weight:400"> /mo</span></b>
      <div class="m">${w.p.filter(p=>ks.includes(p)).map(p=>`<span class="dot ${p}" style="width:6px;height:6px"></span>`).join('')}</div>
    </div>`).join('');
}

// ---------- Tag compliance ----------
const TAGS = { az:{bu:.95,owner:.90,env:.88}, aws:{bu:.92,owner:.86,env:.83}, gcp:{bu:.89,owner:.81,env:.77} }; // bu=Project_Name, owner=Project_Owner, env=End_Date
function renderTags(){
  const ks = activeKeys(), w = ks.map(k=>PROV[k].base), W = w.reduce((a,b)=>a+b,0);
  const avg = key => ks.reduce((a,k,i)=>a + TAGS[k][key]*w[i],0)/W;
  const bu = avg('bu'), ow = avg('owner'), env = avg('env'), all = (bu+ow+env)/3 - .04;
  const R = 50, C = 2*Math.PI*R;
  const col = all > .9 ? css('--acc') : all > .8 ? css('--warn') : css('--bad');
  const unalloc = ks.reduce((a,k)=>a + (1-TAGS[k].bu)*PROV[k].base*30,0);
  $('#tagc').innerHTML = `
    <div class="ring"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="${R}" fill="none" stroke="${css('--line')}" stroke-width="10"/>
      <circle cx="60" cy="60" r="${R}" fill="none" stroke="${col}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C*all} ${C}"/></svg>
      <div><span><b>${Math.round(all*100)}%</b><small>FULLY TAGGED</small></span></div></div>
    <ul><li>Project Name <b>${Math.round(bu*100)}%</b></li><li>Project Owner <b>${Math.round(ow*100)}%</b></li><li>End Date <b>${Math.round(env*100)}%</b></li>
      <li>Policy <b>mandatory</b></li></ul>
    <div class="gap"><b>${fmt(unalloc)}</b> of monthly spend has no project tag. <a href="#inventory" style="text-decoration:underline;color:var(--tx2)">Fix in inventory</a></div>`;
}

// ---------- Regions ----------
const REGIONS = [
  ['az','Central India',.52],['az','South India',.22],['az','West Europe',.26],
  ['aws','ap-south-1 Mumbai',.61],['aws','us-east-1 N. Virginia',.27],['aws','eu-west-2 London',.12],
  ['gcp','asia-south1 Mumbai',.70],['gcp','us-central1 Iowa',.30],
];
function renderRegions(){
  const ks = activeKeys(), data = curData();
  const rows = REGIONS.filter(r=>ks.includes(r[0])).map(([p,n,s]) => ({p,n,v:data.reduce((a,r)=>a+r[p],0)*s})).sort((a,b)=>b.v-a.v).slice(0,6);
  const max = rows[0].v;
  $('#regions').innerHTML = rows.map(r => `<div class="svc-row"><span class="n"><span class="dot ${r.p}"></span>${r.n}</span><span class="v">${fmt(r.v)}</span>
    <div class="bar"><i style="width:${r.v/max*100}%;background:${css(PROV[r.p].color)}"></i></div></div>`).join('');
}

// ---------- Expiring commitments ----------
const EXP = [
  { p:'aws', d:new Date(2026,10,29), t:'Compute Savings Plan · 1yr', s:'$18.4/hr commit', v:13250 },
  { p:'az',  d:new Date(2026,11,12), t:'Reserved VM · 24× D8s_v5', s:'Central India', v:9870 },
  { p:'gcp', d:new Date(2027,0,6),   t:'CUD · n2-standard 96 vCPU', s:'asia-south1', v:4420 },
  { p:'az',  d:new Date(2027,0,28),  t:'SQL DB reserved · 32 vCore', s:'South India', v:6110 },
  { p:'aws', d:new Date(2027,1,9),   t:'RDS RI · 6× db.r6g.xlarge', s:'ap-south-1', v:3380 },
];
function renderExp(){
  const ks = activeKeys(), now = new Date(2026,10,17);
  const rows = EXP.filter(e=>ks.includes(e.p)).slice(0,4);
  $('#exp').innerHTML = rows.length ? rows.map(e => {
    const days = Math.round((e.d - now)/864e5);
    return `<div class="ex"><div class="d ${days<=30?'soon':''}"><b>${e.d.getDate()}</b><small>${e.d.toLocaleDateString('en-US',{month:'short'})}</small></div>
      <div class="t"><div><span class="dot ${e.p}" style="width:6px;height:6px;margin-right:6px"></span>${e.t}</div><small>${e.s} · in ${days} days</small></div>
      <div class="v">${fmt(e.v)}<small>/mo at risk</small></div></div>`;
  }).join('') : '<div style="color:var(--tx3);font-size:13px">No commitments expiring.</div>';
}

window.renderWidgets = function(){
  if (document.querySelector('[data-view="overview"]').hidden) return;
  renderBurn(); renderCov(); renderMovers(); renderWaste(); renderTags(); renderRegions(); renderExp();
};
let rz2; window.addEventListener('resize', () => { clearTimeout(rz2); rz2 = setTimeout(window.renderWidgets, 140); });
document.fonts.ready.then(window.renderWidgets);
})();
