// Reports section — relies on globals from tributary.js
(function(){
const BU_NAMES = BUS.map(b => b[0]);
const REPORTS = [
  { id:'exec', name:'Executive cost summary', aud:'Leadership', desc:'Total spend, trend, forecast and savings delivered. One page for the CXO review.', chart:'trend' },
  { id:'bu', name:'Project chargeback', aud:'Finance', desc:'Spend allocated to each project by the Project_Name tag, with the unallocated pool. Feeds the monthly journal.', chart:'bu' },
  { id:'svc', name:'Service & provider breakdown', aud:'Cloud CoE', desc:'Spend by cloud and service category, compared with the previous period.', chart:'svc' },
  { id:'sav', name:'Savings realized', aud:'Leadership · CoE', desc:'Approved recommendations and their verified savings against the plan.', chart:'sav' },
  { id:'budget', name:'Budget variance', aud:'Project owners', desc:'Forecast vs budget per project, with End_Date and overrun drivers called out.', chart:'budget' },
  { id:'util', name:'Utilization & rightsizing', aud:'Engineering', desc:'Average CPU and memory per workload, plus idle and oversized resources.', chart:'util' },
];
const SCHED = [
  { r:'exec', to:'cxo-office@changepond.com', f:'Monthly · 2nd business day', fmt:'PDF', on:true },
  { r:'bu', to:'finance-ops@changepond.com', f:'Monthly · 1st', fmt:'CSV + PDF', on:true },
  { r:'budget', to:'Project owners (6)', f:'Weekly · Monday 09:00 IST', fmt:'PDF', on:true },
  { r:'util', to:'#cloud-coe (Teams)', f:'Weekly · Friday', fmt:'Link', on:false },
];
const PERIODS = { oct:{label:'October 2026', days:31, end:16+31, mult:1}, nov:{label:'November 2026 (MTD)', days:16, end:0, mult:1}, q3:{label:'Q3 FY27 (Oct–Dec)', days:47, end:0, mult:1}, ytd:{label:'FY27 YTD (Apr–Nov)', days:180, end:0, mult:1.38} };
const rs = { id: localStorage.getItem('trib-report') || 'exec', period:'nov', bu:'all' };

function periodData(){
  const p = PERIODS[rs.period];
  const endIdx = series.length - p.end;
  const cur = series.slice(Math.max(0,endIdx - p.days), endIdx);
  const prev = series.slice(Math.max(0,endIdx - 2*p.days), endIdx - p.days);
  const buShare = rs.bu === 'all' ? null : BUS.find(b => b[0] === rs.bu)[1];
  const val = (r,k) => r[k] * (buShare ? buShare[k] : 1) * p.mult;
  return { p, cur, prev, val };
}
const sumK = (rows, val, k) => rows.reduce((a,r)=>a+val(r,k),0);
const sumAll = (rows, val) => KEYS.reduce((a,k)=>a+sumK(rows,val,k),0);

function kpis(arr){ $('#rpKpis').innerHTML = arr.map(([l,v,s]) => `<div><span>${l}</span><b>${v}</b><small>${s||''}</small></div>`).join(''); }

function drawBars(groups, series2, opts={}){
  // groups: labels; series2: [{name,color,vals:[]}] stacked
  const svg = $('#rpSvg'), W = svg.parentElement.clientWidth, H = svg.parentElement.clientHeight;
  const pl = 52, pr = 8, pt = 10, pb = 26;
  const tot = groups.map((_,i)=>series2.reduce((a,s)=>a+s.vals[i],0));
  const max = Math.max(...tot, ...(opts.line||[0])) * 1.12;
  const bw = (W-pl-pr)/groups.length, y = v => pt + (1-v/max)*(H-pt-pb);
  let g = '';
  for (let i=0;i<=4;i++){ const v=max/4*i; g+=`<line x1="${pl}" x2="${W-pr}" y1="${y(v)}" y2="${y(v)}" stroke="${css('--line')}" ${i?'stroke-dasharray="2 4"':''}/><text x="${pl-8}" y="${y(v)+4}" text-anchor="end" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="10">${opts.pct?Math.round(v)+'%':fmt(v)}</text>`; }
  groups.forEach((lab,i)=>{
    let acc = 0; const x = pl + i*bw + bw*.2, w = bw*.6;
    series2.forEach(s => { const v = s.vals[i]; g += `<rect x="${x}" y="${y(acc+v)}" width="${w}" height="${Math.max(0,y(acc)-y(acc+v))}" fill="${s.color}" rx="2"><title>${lab} · ${s.name}: ${opts.pct?Math.round(v)+'%':fmtFull(v)}</title></rect>`; acc += v; });
    g += `<text x="${x+w/2}" y="${H-8}" text-anchor="middle" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="10">${lab}</text>`;
  });
  if (opts.line){ const pts = opts.line.map((v,i)=>`${pl+i*bw+bw/2},${y(v)}`).join(' '); g += `<polyline points="${pts}" fill="none" stroke="${css('--tx')}" stroke-width="1.5" stroke-dasharray="4 3"/>`; opts.line.forEach((v,i)=> g+=`<circle cx="${pl+i*bw+bw/2}" cy="${y(v)}" r="3" fill="${css('--tx')}"/>`); }
  if (opts.target!=null){ g += `<line x1="${pl}" x2="${W-pr}" y1="${y(opts.target)}" y2="${y(opts.target)}" stroke="${css('--acc')}" stroke-dasharray="5 4"/><text x="${W-pr}" y="${y(opts.target)-5}" text-anchor="end" fill="${css('--acc')}" font-family="JetBrains Mono" font-size="10">${opts.targetLabel}</text>`; }
  svg.setAttribute('viewBox',`0 0 ${W} ${H}`); svg.innerHTML = g;
}
const provSeries = (fn) => KEYS.map(k => ({ name:PROV[k].name, color:css(PROV[k].color), vals:fn(k) }));
function table(head, rows){ $('#rpTable').innerHTML = `<tr>${head.map((h,i)=>`<th class="${i?'num':''}">${h}</th>`).join('')}</tr>` + rows.map(r=>`<tr>${r.map((c,i)=>`<td class="${i?'num':''}">${c}</td>`).join('')}</tr>`).join(''); }
const pctD = (a,b) => { const d = (a/b-1)*100; return `<span class="delta ${d>=0?'up':'down'}">${d>=0?'+':''}${d.toFixed(1)}%</span>`; };

const BUILD = {
  exec(){
    const { cur, prev, val } = periodData(), s = sumAll(cur,val), ps = sumAll(prev,val);
    const saved = [...state.applied].reduce((a,i)=>a+RECS[i].s,0) + 8400;
    kpis([['Total spend',fmt(s),pctD(s,ps)+' vs prior'],['Forecast · month',fmt(sumAll(series.slice(-7),val)/7*30),'at current run-rate'],['Savings delivered',fmt(saved),'per month, verified'],['Unit cost',`$${(s/ (cur.length*1840)).toFixed(2)}`,'per active user / day']]);
    // weekly buckets
    const wk = []; for (let i=0;i<cur.length;i+=7) wk.push(cur.slice(i,i+7));
    const labels = wk.map(w=>w[0].date.toLocaleDateString('en-US',{month:'short',day:'numeric'}));
    drawBars(labels, provSeries(k => wk.map(w=>sumK(w,val,k))));
    table(['Provider','Spend','Prior period','Change','Share'], KEYS.map(k=>{ const a=sumK(cur,val,k), b=sumK(prev,val,k); return [`<span class="dot ${k}"></span> ${PROV[k].name}`, fmtFull(a), fmtFull(b), pctD(a,b), (a/s*100).toFixed(1)+'%']; }).concat([[ '<b>Total</b>', `<b>${fmtFull(s)}</b>`, fmtFull(ps), pctD(s,ps), '100%' ]]));
  },
  bu(){
    const { cur, val } = periodData();
    const rows = BUS.filter(b => rs.bu==='all' || b[0]===rs.bu).map(([n,sh,own]) => ({ n, own, parts: KEYS.map(k => sumK(cur,(r,kk)=>r[kk]*PERIODS[rs.period].mult,k)*sh[k]) }));
    const tot = rows.reduce((a,r)=>a+r.parts.reduce((x,y)=>x+y,0),0);
    const unal = rows.find(r=>r.n==='Unallocated');
    kpis([['Allocated spend',fmt(tot-(unal?unal.parts.reduce((a,b)=>a+b,0):0)),'tagged with a project'],['Unallocated',unal?fmt(unal.parts.reduce((a,b)=>a+b,0)):'—','shared-cost pool'],['Projects',rows.filter(r=>r.n!=='Unallocated').length,''],['Allocation rate',unal?((1-unal.parts.reduce((a,b)=>a+b,0)/tot)*100).toFixed(1)+'%':'100%','target 100%']]);
    drawBars(rows.map(r=>r.n.split(' ')[0]), KEYS.map((k,j)=>({name:PROV[k].name,color:css(PROV[k].color),vals:rows.map(r=>r.parts[j])})));
    table(['Project Name','Project Owner','Azure','AWS','GCP','Total','End Date'], rows.map((r,i)=>{ const t=r.parts.reduce((a,b)=>a+b,0); return [r.n, r.own, ...r.parts.map(fmtFull), `<b>${fmtFull(t)}</b>`, r.n==='Unallocated'?'—':`<span class="mono">${PROJECT_END[r.n]||'—'}</span>`]; }));
  },
  svc(){
    const { cur, prev, val } = periodData();
    const rows = []; KEYS.forEach(k => { const a=sumK(cur,val,k), b=sumK(prev,val,k); SERVICES[k].forEach(([n,c,sh],i)=>rows.push({k,n,c,a:a*sh,b:b*sh*(1+((i*7)%5-2)*.03)})); });
    rows.sort((x,y)=>y.a-x.a);
    const cats = {}; rows.forEach(r => { cats[r.c] = cats[r.c] || {az:0,aws:0,gcp:0}; cats[r.c][r.k] += r.a; });
    const cl = Object.keys(cats).sort((a,b)=>KEYS.reduce((s,k)=>s+cats[b][k],0)-KEYS.reduce((s,k)=>s+cats[a][k],0));
    const s = sumAll(cur,val);
    kpis([['Total spend',fmt(s),''],['Top category',cl[0],fmt(KEYS.reduce((a,k)=>a+cats[cl[0]][k],0))],['Services tracked',rows.length,'across 3 clouds'],['Largest mover',rows[2].n,pctD(rows[2].a,rows[2].b)]]);
    drawBars(cl, provSeries(k => cl.map(c=>cats[c][k])));
    table(['Service','Category','Spend','Prior','Change'], rows.slice(0,10).map(r=>[`<span class="dot ${r.k}"></span> ${r.n}`, r.c, fmtFull(r.a), fmtFull(r.b), pctD(r.a,r.b)]));
  },
  sav(){
    const months = ['Jun','Jul','Aug','Sep','Oct','Nov'];
    const real = [6200, 9800, 14100, 18900, 24600, 24600 + [...state.applied].reduce((a,i)=>a+RECS[i].s,0)*.6 + 4300];
    const plan = [8000, 12000, 16000, 20000, 24000, 28000];
    kpis([['Realized · Nov',fmt(real[5]),'per month'],['Plan · Nov',fmt(plan[5]),pctD(real[5],plan[5])+' vs plan'],['FY27 cumulative',fmt(real.reduce((a,b)=>a+b,0)),'since Jun'],['Approved, pending',state.applied.size,'recommendations']]);
    drawBars(months, [
      { name:'Rightsizing', color:css('--acc'), vals: real.map(v=>v*.42) },
      { name:'Commitments', color:css('--az'), vals: real.map(v=>v*.33) },
      { name:'Cleanup & scheduling', color:css('--gcp'), vals: real.map(v=>v*.25) },
    ], { line: plan });
    const rows = RECS.map((r,i)=>({...r,i})).sort((a,b)=>b.s-a.s);
    table(['Recommendation','Team','Cloud','Monthly','Status'], rows.map(r=>[r.t, r.team, PROV[r.p].name, fmtFull(r.s), state.applied.has(r.i)?'<span class="st ok">approved</span>':'<span class="st warn">open</span>']));
  },
  budget(){
    const mtd = series.slice(-16);
    const rows = BUS.filter(b=>b[0]!=='Unallocated' && (rs.bu==='all'||b[0]===rs.bu)).map(([n,sh,own])=>{
      const v = KEYS.reduce((a,k)=>a+mtd.reduce((x,r)=>x+r[k],0)*sh[k],0);
      const budget = KEYS.reduce((a,k)=>a+PROV[k].base*30*1.15*sh[k],0) * (n==='Insight Analytics'?.86: n==='Sentinel QA Automation'?1.2:1);
      return { n, own, v, fc: v/16*30, budget };
    });
    const over = rows.filter(r=>r.fc>r.budget);
    kpis([['Total budget',fmt(rows.reduce((a,r)=>a+r.budget,0)),'November'],['Forecast',fmt(rows.reduce((a,r)=>a+r.fc,0)),''],['Projects over budget',over.length,over.map(o=>o.n.split(' ')[0]).join(', ')||'none'],['Largest variance',over[0]?fmt(over[0].fc-over[0].budget):'—',over[0]?over[0].n:'']]);
    drawBars(rows.map(r=>r.n.split(' ')[0]), [{name:'Forecast % of budget', color:css('--az'), vals: rows.map(r=>r.fc/r.budget*100)}], { pct:true, target:100, targetLabel:'BUDGET 100%' });
    table(['Project Name','Project Owner','End Date','Budget','Forecast','Variance','Status'], rows.map(r=>{ const p=r.fc/r.budget; return [r.n, r.own, endChip(PROJECT_END[r.n]), fmtFull(r.budget), fmtFull(r.fc), (r.fc>r.budget?'+':'')+fmtFull(r.fc-r.budget), p>1?'<span class="st over">over</span>':p>.9?'<span class="st warn">at risk</span>':'<span class="st ok">on track</span>']; }));
  },
  util(){
    const rows = RESOURCES.map(([p,n,base,kind])=>{ const cpu = heatData[n].reduce((a,b)=>a+b,0)/24; return { p,n,cpu, mem: Math.min(96, cpu*.8+18), kind }; });
    const avg = rows.reduce((a,r)=>a+r.cpu,0)/rows.length;
    kpis([['Avg CPU',Math.round(avg)+'%','weighted'],['Idle resources',rows.filter(r=>r.cpu<10).length,'< 10% CPU'],['Oversized',rows.filter(r=>r.cpu>=10&&r.cpu<30).length,'10–30% CPU'],['Hot',rows.filter(r=>r.cpu>85).length,'> 85% CPU']]);
    drawBars(rows.map(r=>r.n.replace('cp-','')), [{name:'Avg CPU', color:css('--acc'), vals: rows.map(r=>r.cpu)}], { pct:true, target:60, targetLabel:'TARGET 60%' });
    const act = r => r.cpu<10?'Terminate / schedule':r.cpu<30?'Rightsize down':r.cpu>85?'Scale up / out':'OK';
    table(['Workload','Cloud','Avg CPU','Avg memory','Suggested action'], rows.map(r=>[`<span class="mono">${r.n}</span>`, PROV[r.p].name, Math.round(r.cpu)+'%', Math.round(r.mem)+'%', act(r)]));
  },
};

function renderLib(){
  $('#rpLib').innerHTML = REPORTS.map(r => `<button class="rp-item ${r.id===rs.id?'on':''}" data-id="${r.id}">
    <div class="top"><b>${r.name}</b></div><p>${r.desc}</p><span class="aud">${r.aud}</span></button>`).join('');
}
function renderSched(){
  $('#rpSchedT').innerHTML = '<tr><th>Report</th><th>Recipients</th><th>Frequency</th><th>Format</th><th class="num">Active</th></tr>' +
    SCHED.map((s,i)=>`<tr><td>${REPORTS.find(r=>r.id===s.r).name}</td><td class="mono" style="font-size:12px;color:var(--tx2)">${s.to}</td><td style="color:var(--tx2)">${s.f}</td><td><span class="tag">${s.fmt}</span></td><td class="num"><button class="tgl ${s.on?'on':''}" data-s="${i}" aria-label="toggle"></button></td></tr>`).join('');
}
window.renderReports = function(){
  if (document.querySelector('[data-view="reports"]').hidden) return;
  const r = REPORTS.find(x=>x.id===rs.id) || REPORTS[0];
  renderLib();
  $('#rpKicker').textContent = r.aud;
  $('#rpTitle').textContent = r.name;
  $('#rpMeta').textContent = `${PERIODS[rs.period].label} · ${rs.bu==='all'?'All projects':rs.bu} · generated ${new Date(2026,10,17).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})} 06:00 IST`;
  BUILD[r.id]();
  renderSched();
};

// controls
$('#rpBu').innerHTML += BU_NAMES.filter(n=>n!=='Unallocated').map(n=>`<option>${n}</option>`).join('');
$('#rpLib').addEventListener('click', e => { const b = e.target.closest('.rp-item'); if (!b) return; rs.id = b.dataset.id; localStorage.setItem('trib-report', rs.id); window.renderReports(); });
$('#rpPeriod').addEventListener('change', e => { rs.period = e.target.value; window.renderReports(); });
$('#rpBu').addEventListener('change', e => { rs.bu = e.target.value; window.renderReports(); });
$('#rpSchedT').addEventListener('click', e => { const b = e.target.closest('.tgl'); if (!b) return; const s = SCHED[+b.dataset.s]; s.on = !s.on; renderSched(); toast(s.on?'Schedule enabled':'Schedule paused'); });
$('#rpPdf').addEventListener('click', () => toast(`Generating <b>${$('#rpTitle').textContent}</b> PDF…`));
$('#rpSched').addEventListener('click', () => { const id = rs.id; if (!SCHED.find(s=>s.r===id)) SCHED.push({ r:id, to:'you@changepond.com', f:'Monthly · 1st', fmt:'PDF', on:true }); renderSched(); toast('Added to scheduled deliveries'); });
$('#rpCsv').addEventListener('click', () => {
  const rows = [...document.querySelectorAll('#rpTable tr')].map(tr => [...tr.children].map(td => '"' + td.innerText.replace(/"/g,'""').trim() + '"').join(','));
  const blob = new Blob([rows.join('\n')], {type:'text/csv'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `tributary-${rs.id}-${rs.period}.csv`; a.click();
  toast('CSV exported');
});
let rz3; window.addEventListener('resize', () => { clearTimeout(rz3); rz3 = setTimeout(window.renderReports, 140); });
document.fonts.ready.then(window.renderReports);
})();
