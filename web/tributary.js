// ---------- helpers ----------
const $ = s => document.querySelector(s);
const fmt = n => n >= 1e6 ? '$' + (n/1e6).toFixed(2) + 'M' : n >= 1e3 ? '$' + (n/1e3).toFixed(n >= 1e5 ? 0 : 1) + 'k' : '$' + Math.round(n);
const fmtFull = n => '$' + Math.round(n).toLocaleString('en-US');
function rng(seed){ return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
function toast(html){ const t = $('#toast'); t.innerHTML = html; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(()=>t.classList.remove('on'), 2400); }
window.toast = toast;

const PROV = {
  aws: { name:'AWS', color:'--aws', base:3600, amp:700 },
  az:  { name:'Azure', color:'--az', base:4800, amp:850 },
  gcp: { name:'GCP', color:'--gcp', base:2100, amp:500 },
};
const KEYS = ['az','aws','gcp'];

// ---------- data: 180 days of daily cost ----------
const DAYS = 180;
const today = new Date(2026, 10, 16);
const series = [];
{
  const r = rng(42);
  for (let i = 0; i < DAYS; i++){
    const d = new Date(today); d.setDate(d.getDate() - (DAYS - 1 - i));
    const wk = [0,6].includes(d.getDay()) ? 0.82 : 1;
    const trend = 1 + i / DAYS * 0.18;
    const row = { date: d };
    KEYS.forEach((k, j) => {
      const p = PROV[k];
      let v = (p.base + Math.sin(i/9 + j) * p.amp * .35 + (r()-.5) * p.amp * .6) * wk * trend;
      if (k === 'gcp' && i === DAYS - 8) v *= 3.1; // anomaly Nov 9
      row[k] = v;
    });
    series.push(row);
  }
}

const SERVICES = {
  aws: [['EC2','compute',.38],['RDS','database',.17],['S3','storage',.12],['EKS','k8s',.11],['CloudFront','network',.07]],
  az:  [['Virtual Machines','compute',.36],['SQL Database','database',.18],['AKS','k8s',.14],['Blob Storage','storage',.10],['App Service','paas',.08]],
  gcp: [['Compute Engine','compute',.31],['BigQuery','analytics',.27],['GKE','k8s',.15],['Cloud Storage','storage',.09],['Cloud SQL','database',.07]],
};

const RESOURCES = [
  ['az','cp-erp-vmss', 62, 'normal'],
  ['az','cp-dev-sqlpool', 7, 'idle'],
  ['az','cp-ml-nc6', 91, 'hot'],
  ['aws','cp-portal-asg', 44, 'normal'],
  ['aws','cp-batch-etl', 18, 'spiky'],
  ['aws','cp-legacy-jump', 3, 'idle'],
  ['gcp','cp-gke-prod', 55, 'normal'],
  ['gcp','cp-analytics-n2', 12, 'over'],
];
const heatData = {};
{
  const r = rng(7);
  RESOURCES.forEach(([p,n,base,kind]) => {
    heatData[n] = Array.from({length:24}, (_,h) => {
      const day = h >= 8 && h <= 19 ? 1 : 0.55;
      let v = base * day + (r()-.5) * 14;
      if (kind === 'spiky') v = (h >= 1 && h <= 4) ? 88 + r()*10 : 4 + r()*6;
      if (kind === 'idle') v = 1 + r()*5;
      if (kind === 'hot') v = 82 + r()*16;
      return Math.max(0, Math.min(100, v));
    });
  });
}

const RECS = [
  { p:'aws', t:'Rightsize 14 × m5.2xlarge → m6g.xlarge', d:'cp-portal-asg · avg CPU 22%', team:'Atlas Customer Portal', s:4820, risk:'low', imp:'high' },
  { p:'az',  t:'Buy 1-yr Reserved Instances for D4s_v5', d:'cp-erp-vmss · 94% steady-state', team:'Phoenix ERP', s:3910, risk:'low', imp:'high' },
  { p:'gcp', t:'Partition & cluster analytics.events table', d:'BigQuery · 41 TB scanned/day', team:'Insight Analytics', s:3350, risk:'med', imp:'high' },
  { p:'aws', t:'Terminate idle instance cp-legacy-jump', d:'0.9% CPU for 38 days', team:'Nimbus Shared Infra', s:610, risk:'low', imp:'med' },
  { p:'az',  t:'Schedule cp-dev-sqlpool off nights & weekends', d:'Active 11% of hours', team:'Phoenix ERP', s:1480, risk:'low', imp:'med' },
  { p:'gcp', t:'Move cold buckets to Coldline', d:'62 TB untouched > 90 days', team:'Insight Analytics', s:1120, risk:'low', imp:'med' },
  { p:'aws', t:'Delete 212 unattached EBS volumes', d:'38 TB gp2 · ap-south-1', team:'Nimbus Shared Infra', s:2960, risk:'med', imp:'high' },
  { p:'gcp', t:'Committed use discount for n2 family', d:'cp-gke-prod · 88% baseline', team:'Atlas Customer Portal', s:2240, risk:'low', imp:'high' },
  { p:'az',  t:'Downgrade Premium SSD on 31 dev disks to Standard', d:'IOPS p95 under 300', team:'Sentinel QA Automation', s:1340, risk:'low', imp:'med' },
];
// Projects — derived from mandatory tags Project_Name / Project_Owner / End_Date
// [Project_Name, cloud share, Project_Owner, End_Date (default)]
const BUS = [
  ['Phoenix ERP',            {az:.40, aws:.04, gcp:.02}, 'Priya Raman',       '2027-06-30'],
  ['Atlas Customer Portal',  {az:.08, aws:.38, gcp:.10}, 'Arun Kumar',        '2027-03-31'],
  ['Insight Analytics',      {az:.04, aws:.08, gcp:.48}, 'Meera Subramanian', '2026-12-15'],
  ['Nimbus Shared Infra',    {az:.20, aws:.22, gcp:.06}, 'Vikram Nair',       '2027-12-31'],
  ['Sentinel QA Automation', {az:.12, aws:.08, gcp:.06}, 'Divya Lakshmanan',  '2026-11-20'],
  ['Orion Mobile',           {az:.10, aws:.14, gcp:.22}, 'Karthik Rajan',     '2027-01-10'],
  ['Unallocated',            {az:.06, aws:.06, gcp:.06}, '—',                 ''],
];
const TODAY = new Date(2026, 10, 30);
let PROJECT_END = {};
try { PROJECT_END = JSON.parse(localStorage.getItem('trib-proj-end') || '{}'); } catch(e){}
BUS.forEach(b => { if (b[3] && !PROJECT_END[b[0]]) PROJECT_END[b[0]] = b[3]; });
const saveProjectEnd = () => localStorage.setItem('trib-proj-end', JSON.stringify(PROJECT_END));
function endInfo(iso){
  if (!iso) return { cls:'missing', label:'missing', days:null };
  const [y,m,d] = iso.split('-').map(Number), dt = new Date(y, m-1, d);
  const days = Math.round((dt - TODAY) / 864e5);
  const label = dt.toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' });
  if (days < 0) return { cls:'over', label, days, txt: Math.abs(days) + 'd past' };
  if (days <= 45) return { cls:'warn', label, days, txt: days + 'd left' };
  return { cls:'ok', label, days, txt: days + 'd left' };
}
const endChip = iso => { const e = endInfo(iso); return e.cls === 'missing' ? '<span class="st over">End date missing</span>' : `<span class="end-chip"><span class="mono">${e.label}</span><span class="st ${e.cls}">${e.txt}</span></span>`; };

// ---------- state ----------
const state = { prov: 'all', range: 30, applied: new Set() };
try { Object.assign(state, JSON.parse(localStorage.getItem('trib-ui')||'{}'), { applied: new Set(JSON.parse(localStorage.getItem('trib-applied')||'[]')) }); } catch(e){}
const save = () => { localStorage.setItem('trib-ui', JSON.stringify({prov:state.prov, range:state.range, from:state.from, to:state.to})); localStorage.setItem('trib-applied', JSON.stringify([...state.applied])); };
const activeKeys = () => state.prov === 'all' ? KEYS : [state.prov];

// ---------- date range ----------
const DMIN = series[0].date, DMAX = series[series.length-1].date;
const iso = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
const parseIso = s => { const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); };
const dayIdx = d => Math.round((d - DMIN) / 864e5);
function rangeIdx(){
  if (state.range === 'custom' && state.from && state.to){
    let a = Math.max(0, dayIdx(parseIso(state.from))), b = Math.min(series.length - 1, dayIdx(parseIso(state.to)));
    if (b - a < 1) b = Math.min(series.length - 1, a + 1), a = b - 1;
    return [a, b + 1];
  }
  const n = +state.range || 30;
  return [series.length - n, series.length];
}
const curData = () => { const [a,b] = rangeIdx(); return series.slice(a, b); };
const prevData = () => { const [a,b] = rangeIdx(); return series.slice(Math.max(0, a - (b - a)), a); };
const shortD = d => d.toLocaleDateString('en-US', { month:'short', day:'numeric' });
function rangeLabel(){
  if (state.range === 'custom'){ const c = curData(); return shortD(c[0].date) + ' – ' + shortD(c[c.length-1].date); }
  return 'last ' + state.range + ' days';
}

// ---------- KPIs ----------
function count(el, to, f = fmt){
  const from = el._v || 0, t0 = performance.now();
  el._v = to;
  if (document.hidden) { el.textContent = f(to); return; } // rAF throttled when hidden
  const step = now => { const k = Math.min(1, (now - t0) / 500), e = 1 - Math.pow(1-k, 3); el.textContent = f(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function renderKPIs(){
  const ks = activeKeys();
  const cur = curData(), prev = prevData();
  const sum = arr => arr.reduce((a, r) => a + ks.reduce((b,k)=>b+r[k],0), 0);
  const s = sum(cur), ps = sum(prev), dpct = ps ? (s/ps - 1) * 100 : 0;
  count($('#kSpend'), s);
  const dEl = $('#kSpendD'); dEl.textContent = (dpct>=0?'+':'') + dpct.toFixed(1) + '%'; dEl.className = 'delta ' + (dpct>=0?'up':'down');
  const daily = sum(series.slice(-7)) / 7;
  const fc = daily * 30;
  const bud = ks.reduce((a,k)=>a + PROV[k].base * 30 * 1.2, 0);
  count($('#kFc'), fc);
  $('#kBud').textContent = fmt(bud);
  $('#kBudM').style.width = Math.min(100, fc/bud*100) + '%';
  $('#kBudM').style.background = fc/bud > .95 ? css('--warn') : css('--acc');

  const res = RESOURCES.filter(r => ks.includes(r[0]));
  const avg = res.reduce((a,r)=>a + heatData[r[1]].reduce((x,y)=>x+y,0)/24, 0) / res.length;
  count($('#kUtil'), avg, v => Math.round(v) + '%');

  const recs = RECS.filter(r => ks.includes(r.p));
  const total = recs.reduce((a,r)=>a+r.s,0);
  count($('#kSave'), total);
  const ap = recs.filter(r => state.applied.has(RECS.indexOf(r))).length;
  $('#kSaveS').textContent = `${ap} of ${recs.length} approved`;
}

// ---------- chart ----------
function renderChart(){
  const svg = $('#chartSvg'), box = $('#chart');
  const W = box.clientWidth, H = box.clientHeight, pl = 44, pr = 8, pt = 8, pb = 24;
  const ks = activeKeys(), data = curData();
  const stacks = data.map(r => { let acc = 0; return ks.map(k => { const y0 = acc; acc += r[k]; return [y0, acc]; }); });
  const max = Math.max(...stacks.map(s => s[s.length-1][1])) * 1.1;
  const x = i => pl + i / (data.length - 1) * (W - pl - pr);
  const y = v => pt + (1 - v / max) * (H - pt - pb);
  let g = '';
  // grid
  const ticks = 4;
  for (let i = 0; i <= ticks; i++){
    const v = max / ticks * i, yy = y(v);
    g += `<line x1="${pl}" x2="${W-pr}" y1="${yy}" y2="${yy}" stroke="${css('--line')}" stroke-dasharray="${i?'2 4':''}"/>`;
    g += `<text x="${pl-8}" y="${yy+4}" text-anchor="end" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="10">${fmt(v)}</text>`;
  }
  const step = Math.ceil(data.length / 6);
  data.forEach((r,i) => { if (i % step === 0) g += `<text x="${x(i)}" y="${H-6}" text-anchor="middle" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="10">${r.date.toLocaleDateString('en-US',{month:'short',day:'numeric'})}</text>`; });
  // areas
  ks.forEach((k, j) => {
    const col = css(PROV[k].color);
    const top = data.map((_,i) => `${x(i)},${y(stacks[i][j][1])}`);
    const bot = data.map((_,i) => `${x(i)},${y(stacks[i][j][0])}`).reverse();
    g += `<defs><linearGradient id="g${k}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".55"/><stop offset="1" stop-color="${col}" stop-opacity=".18"/></linearGradient></defs>`;
    g += `<polygon class="area" points="${top.join(' ')} ${bot.join(' ')}" fill="url(#g${k})"/>`;
    g += `<polyline points="${top.join(' ')}" fill="none" stroke="${col}" stroke-width="1.5"/>`;
  });
  g += `<line id="hair" y1="${pt}" y2="${H-pb}" stroke="${css('--tx2')}" stroke-dasharray="3 3" opacity="0"/>`;
  g += `<rect id="hit" x="${pl}" y="${pt}" width="${W-pl-pr}" height="${H-pt-pb}" fill="transparent"/>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = g;

  $('#legend').innerHTML = ks.map(k => `<span><span class="dot ${k}"></span>${PROV[k].name}</span>`).join('');

  const tip = $('#tip'), hair = svg.querySelector('#hair');
  svg.querySelector('#hit').addEventListener('mousemove', e => {
    const rect = svg.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const i = Math.max(0, Math.min(data.length-1, Math.round((mx - pl) / (W - pl - pr) * (data.length - 1))));
    const r = data[i], xx = x(i);
    hair.setAttribute('x1', xx); hair.setAttribute('x2', xx); hair.setAttribute('opacity', 1);
    const tot = ks.reduce((a,k)=>a+r[k],0);
    tip.innerHTML = `<div class="d">${r.date.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})}</div>` +
      ks.map(k => `<div class="r"><span><span class="dot ${k}"></span>${PROV[k].name}</span><b class="mono">${fmtFull(r[k])}</b></div>`).join('') +
      (ks.length > 1 ? `<div class="r t"><span>Total</span><span class="mono">${fmtFull(tot)}</span></div>` : '');
    tip.style.opacity = 1;
    const tw = tip.offsetWidth;
    tip.style.left = (xx + 14 + tw > W ? xx - tw - 14 : xx + 14) + 'px';
    tip.style.top = '10px';
  });
  svg.querySelector('#hit').addEventListener('mouseleave', () => { tip.style.opacity = 0; hair.setAttribute('opacity', 0); });
}

// ---------- services ----------
function renderServices(){
  const ks = activeKeys(), data = curData();
  let rows = [];
  ks.forEach(k => {
    const tot = data.reduce((a,r)=>a+r[k],0);
    SERVICES[k].forEach(([n,c,share]) => rows.push({ n, c, k, v: tot * share }));
  });
  rows.sort((a,b)=>b.v-a.v); rows = rows.slice(0, 6);
  const max = rows[0].v;
  $('#svc').innerHTML = rows.map(r => `
    <div class="svc-row">
      <span class="n"><span class="dot ${r.k}"></span>${r.n}<em>${r.c}</em></span>
      <span class="v">${fmt(r.v)}</span>
      <div class="bar"><i style="width:0;background:${css(PROV[r.k].color)}" data-w="${r.v/max*100}"></i></div>
    </div>`).join('');
  requestAnimationFrame(() => document.querySelectorAll('#svc .bar i').forEach(i => i.style.width = i.dataset.w + '%'));
  $('#svcSub').textContent = rangeLabel();
}

// ---------- heatmap ----------
function heatColor(v){
  if (v < 10) return 'oklch(0.28 0.03 250)';
  if (v < 30) return 'oklch(0.42 0.07 210)';
  if (v < 55) return 'oklch(0.60 0.11 180)';
  if (v < 75) return 'oklch(0.80 0.17 130)';
  if (v < 88) return 'oklch(0.82 0.15 85)';
  return 'oklch(0.68 0.18 30)';
}
function renderHeat(){
  const ks = activeKeys();
  const res = RESOURCES.filter(r => ks.includes(r[0]));
  let h = '<span></span>' + Array.from({length:24},(_,i)=>`<span class="hx">${i%6===0?String(i).padStart(2,'0'):''}</span>`).join('');
  res.forEach(([p,n]) => {
    h += `<span class="rl"><span class="dot ${p}" style="width:6px;height:6px;margin-right:6px"></span>${n}</span>`;
    h += heatData[n].map((v,i) => `<span class="c" style="background:${heatColor(v)}" title="${n} · ${String(i).padStart(2,'0')}:00 · ${Math.round(v)}% CPU"></span>`).join('');
  });
  $('#heat').innerHTML = h;
  const avgs = res.map(r => heatData[r[1]].reduce((a,b)=>a+b,0)/24);
  $('#uIdle').textContent = avgs.filter(a => a < 10).length;
  $('#uOver').textContent = avgs.filter(a => a >= 10 && a < 30).length;
  $('#uHot').textContent = avgs.filter(a => a > 85).length;
}

// ---------- recommendations ----------
function recRow(r){
  return `<div class="rec ${state.applied.has(r.i)?'done':''}" data-i="${r.i}">
      <div class="ic ${r.p}">${PROV[r.p].name.slice(0,3).toUpperCase()}</div>
      <div><div class="t">${r.t}</div><div class="m"><span>${r.d}</span><span class="team">→ ${r.team}</span><span class="tag ${r.imp==='high'?'high':''}">${r.imp} impact</span><span class="tag">${r.risk} risk</span></div></div>
      <div class="s">${fmt(r.s)}<small>/ month</small></div>
      <button class="apply" data-approve-only>${state.applied.has(r.i)?'Approved ✓':'Approve'}</button>
    </div>`;
}
function renderRecs(){
  const ks = activeKeys();
  const list = RECS.map((r,i)=>({...r,i})).filter(r => ks.includes(r.p)).sort((a,b)=>b.s-a.s).slice(0,5);
  $('#recs').innerHTML = list.map(recRow).join('');
  const rk = state.recProv === 'all' || !state.recProv ? KEYS : [state.recProv];
  const all = RECS.map((r,i)=>({...r,i})).filter(r => rk.includes(r.p)).sort((a,b)=>b.s-a.s);
  $('#recsAll').innerHTML = all.map(recRow).join('');
  document.querySelectorAll('#recSeg button').forEach(b => b.classList.toggle('on', b.dataset.p === (state.recProv||'all')));
  const open = RECS.filter((r,i)=>!state.applied.has(i));
  $('#rsOpen').textContent = open.length + ' · ' + fmt(open.reduce((a,r)=>a+r.s,0)) + '/mo';
  $('#navRecCnt').textContent = open.length;
  updateApplied();
}
function updateApplied(){
  const tot = [...state.applied].reduce((a,i)=>a+RECS[i].s,0);
  $('#applied').textContent = fmtFull(tot) + ' / mo';
  $('#rsAppr').textContent = fmtFull(tot);
  $('#rsYear').textContent = fmt(RECS.reduce((a,r)=>a+r.s,0)*12);
}
const onApprove = e => {
  const b = e.target.closest('.apply'); if (!b) return;
  const row = b.closest('.rec'), i = +row.dataset.i;
  if (state.applied.has(i)) { state.applied.delete(i); toast('Change reverted'); }
  else { state.applied.add(i); toast(`Sent to <b>${RECS[i].team}</b>. Saves ${fmtFull(RECS[i].s)}/mo`); }
  save(); renderRecs(); renderKPIs();
};
$('#recs').addEventListener('click', onApprove);
$('#recsAll').addEventListener('click', onApprove);
$('#recSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.recProv = b.dataset.p; renderRecs(); });

// ---------- controls ----------
function syncSeg(){
  document.querySelectorAll('#provSeg button').forEach(b => b.classList.toggle('on', b.dataset.p === state.prov));
  document.querySelectorAll('#rangeSeg button').forEach(b => b.classList.toggle('on', String(b.dataset.r) === String(state.range)));
  $('#customLbl').textContent = state.range === 'custom' ? rangeLabel() : 'Custom';
  $('#kSpendLbl').textContent = state.range === 'custom' ? 'Spend · ' + curData().length + ' days' : 'Spend · ' + state.range + 'd';
  $('#anomaly').style.display = (state.prov === 'all' || state.prov === 'gcp') ? '' : 'none';
}
function renderAll(){ syncSeg(); renderKPIs(); renderChart(); renderServices(); renderShowback(); renderHeat(); renderRecs(); window.renderWidgets && window.renderWidgets(); }
$('#provSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.prov = b.dataset.p; save(); renderAll(); });
$('#rangeSeg').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.r === 'custom'){ e.stopPropagation(); openRangePop(); return; }
  state.range = +b.dataset.r; closeRangePop(); save(); renderAll();
});
// custom range popover
function openRangePop(){
  const pop = $('#rangePop'), c = curData();
  $('#rpFrom').min = $('#rpTo').min = iso(DMIN); $('#rpFrom').max = $('#rpTo').max = iso(DMAX);
  $('#rpFrom').value = state.range === 'custom' && state.from ? state.from : iso(c[0].date);
  $('#rpTo').value = state.range === 'custom' && state.to ? state.to : iso(c[c.length-1].date);
  validateRange(); pop.classList.add('on');
}
function closeRangePop(){ $('#rangePop').classList.remove('on'); }
function validateRange(){
  const f = $('#rpFrom').value, t = $('#rpTo').value, msg = $('#rpMsg'), btn = $('#rpApply');
  let err = '';
  if (!f || !t) err = 'Pick both dates.';
  else if (parseIso(f) > parseIso(t)) err = 'Start date must be before end date.';
  else if (parseIso(f) < DMIN || parseIso(t) > DMAX) err = 'Data available ' + shortD(DMIN) + ' – ' + shortD(DMAX) + ', ' + DMAX.getFullYear() + '.';
  else if (dayIdx(parseIso(t)) - dayIdx(parseIso(f)) < 1) err = 'Choose at least 2 days.';
  msg.textContent = err || ((dayIdx(parseIso(t)) - dayIdx(parseIso(f)) + 1) + ' days selected · compared with the previous ' + (dayIdx(parseIso(t)) - dayIdx(parseIso(f)) + 1) + ' days');
  msg.classList.toggle('err', !!err); btn.disabled = !!err;
}
['#rpFrom','#rpTo'].forEach(id => $(id).addEventListener('input', () => { document.querySelectorAll('#rpPresets button').forEach(b=>b.classList.remove('on')); validateRange(); }));
$('#rpPresets').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const p = b.dataset.p, end = new Date(DMAX); let from, to = new Date(end);
  if (p === 'mtd') from = new Date(end.getFullYear(), end.getMonth(), 1);
  if (p === 'lm') { from = new Date(end.getFullYear(), end.getMonth()-1, 1); to = new Date(end.getFullYear(), end.getMonth(), 0); }
  if (p === 'qtd') from = new Date(end.getFullYear(), Math.floor(end.getMonth()/3)*3, 1);
  if (p === '180') from = new Date(DMIN);
  $('#rpFrom').value = iso(from); $('#rpTo').value = iso(to);
  document.querySelectorAll('#rpPresets button').forEach(x=>x.classList.toggle('on', x===b));
  validateRange();
});
$('#rpApply').addEventListener('click', () => {
  state.range = 'custom'; state.from = $('#rpFrom').value; state.to = $('#rpTo').value;
  closeRangePop(); save(); renderAll(); toast('Showing <b>' + rangeLabel() + '</b>');
});
$('#rpCancel').addEventListener('click', closeRangePop);
$('#rangePop').addEventListener('click', e => e.stopPropagation());
document.addEventListener('click', closeRangePop);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeRangePop(); });
let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(renderChart, 120); });


// ---------- showback ----------
function renderShowback(){
  const ks = activeKeys();
  const mtd = series.slice(-16);
  const tot = {}; KEYS.forEach(k => tot[k] = mtd.reduce((a,r)=>a+r[k],0));
  const rows = BUS.map(([n, sh, own]) => {
    const parts = KEYS.map(k => ks.includes(k) ? tot[k]*sh[k] : 0);
    const v = parts.reduce((a,b)=>a+b,0);
    const budget = KEYS.reduce((a,k)=>a + (ks.includes(k) ? PROV[k].base*30*1.15*sh[k] : 0), 0) * (n==='Insight Analytics'?.86: n==='Sentinel QA Automation'?1.2:1);
    return { n, own, parts, v, budget, fc: v / 16 * 30 };
  }).filter(r => r.v > 0);
  const named = rows.filter(r => r.n !== 'Unallocated').sort((a,b)=>b.v-a.v);
  const un = rows.find(r => r.n === 'Unallocated');
  const max = Math.max(...named.map(r=>r.v));
  let h = '<tr><th>Project</th><th>Project Owner</th><th>Cloud mix</th><th class="num">Spend MTD</th><th class="num">Forecast vs budget</th><th class="num">Status</th></tr>';
  named.forEach(r => {
    const p = r.budget ? r.fc / r.budget : 0;
    const st = p > 1 ? '<span class="st over">over</span>' : p > .9 ? '<span class="st warn">at risk</span>' : '<span class="st ok">on track</span>';
    const col = p > 1 ? css('--bad') : p > .9 ? css('--warn') : css('--acc');
    h += `<tr>
      <td style="font-weight:500">${r.n}</td>
      <td style="color:var(--tx2)">${r.own}</td>
      <td><div class="mix2" title="${KEYS.map((k,j)=>PROV[k].name+': '+fmtFull(r.parts[j])).join(' · ')}"><div style="width:${r.v/max*100}%">${KEYS.map((k,j)=>r.parts[j]?`<i style="flex:${r.parts[j]};background:${css(PROV[k].color)}"></i>`:'').join('')}</div></div></td>
      <td class="num">${fmtFull(r.v)}</td>
      <td class="num"><div class="bud"><span class="mono" style="color:var(--tx2)">${Math.round(p*100)}%</span><div class="meter"><i style="width:${Math.min(100,p*100)}%;background:${col}"></i></div></div></td>
      <td class="num">${st}</td></tr>`;
  });
  if (un) h += `<tr class="sb-un"><td colspan="3"><span class="miss-dot"></span> Unallocated <span style="color:var(--tx3)">· resources without a project tag</span></td><td class="num">${fmtFull(un.v)}</td><td colspan="2" class="num"><a href="#inventory" style="color:var(--bad);font-size:12px">Review in inventory →</a></td></tr>`;
  $('#sb').innerHTML = h;
}

// ---------- routing ----------
const ADMIN_ONLY_VIEWS = ['users', 'connections'];
function canSee(view){
  if (!ADMIN_ONLY_VIEWS.includes(view)) return true;
  return (window.TRIBUTARY_ROLE || document.body.dataset.role) === 'Admin';
}
function route(){
  const v = (location.hash.slice(1) || 'overview');
  let view = document.querySelector(`[data-view="${v}"]`) ? v : 'overview';

  // Route guard: an admin-only view is not reachable by hash for anyone else.
  if (!canSee(view)){
    view = 'overview';
    if (location.hash !== '#overview') { history.replaceState(null, '', '#overview'); }
    if (window.toast) toast('That area needs the Admin role');
  }

  document.querySelectorAll('[data-view]').forEach(s => s.hidden = s.dataset.view !== view);
  document.querySelectorAll('.side a[data-v]').forEach(a => a.classList.toggle('on', a.dataset.v === view));
  window.scrollTo(0,0);
  if (view === 'reports') window.renderReports && window.renderReports();
  if (view === 'inventory') window.renderInventory && window.renderInventory();
  if (view === 'ops') window.renderOps && window.renderOps();
  if (view === 'overview') { requestAnimationFrame(() => { renderChart(); window.renderWidgets && window.renderWidgets(); renderShowback(); }); }
  if (view === 'connections') window.renderDatabase && window.renderDatabase();
}
window.addEventListener('hashchange', route);

// ---------- guides ----------
function setGuide(g){
  document.querySelectorAll('#guideTabs button').forEach(b => b.classList.toggle('on', b.dataset.g === g));
  document.querySelectorAll('.guide').forEach(x => x.classList.toggle('on', x.dataset.g === g));
}
$('#guideTabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setGuide(b.dataset.g); });
document.querySelectorAll('[data-guide]').forEach(b => b.addEventListener('click', () => {
  setGuide(b.dataset.guide);
  const t = $('#guideTabs'); window.scrollTo({ top: t.getBoundingClientRect().top + window.scrollY - 70, behavior:'smooth' });
}));
document.querySelectorAll('pre.code .cp').forEach(b => b.addEventListener('click', () => {
  const txt = b.parentElement.innerText.replace(/^Copy\s*/, '');
  navigator.clipboard?.writeText(txt).catch(()=>{});
  toast('Copied to clipboard');
}));

route();
document.fonts.ready.then(() => { renderAll(); });
