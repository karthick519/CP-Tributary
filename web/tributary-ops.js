// Service health (formerly Cloud ops) — SRE dashboard across compute, k8s, DB, storage, AI, app services and networking.
(function(){
const $ = s => document.querySelector(s);
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const fmt = n => n >= 1e6 ? '$' + (n/1e6).toFixed(2) + 'M' : n >= 1e3 ? '$' + (n/1e3).toFixed(n >= 1e5 ? 0 : 1) + 'k' : '$' + Math.round(n);
function rng(seed){ return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
const toast = window.toast || (h => console.log(h));

/* ---------- categories ---------- */
const CATS = [
  { id:'compute',  name:'Compute',      tok:'--acc',  note:'VMs, VMs Scale Sets, EC2, GCE: CPU, memory and burst credit.' },
  { id:'k8s',      name:'Kubernetes',   tok:'--az',   note:'AKS, EKS, GKE: node saturation, pending pods, restarts, control-plane health.' },
  { id:'db',       name:'Databases',    tok:'--gcp',  note:'SQL, RDS, Cosmos, Spanner, BigQuery: connections, replication lag, storage growth.' },
  { id:'storage',  name:'Storage',      tok:'--warn', note:'Blob, S3, GCS, disks: throughput, hot/cold split, versioning and lifecycle.' },
  { id:'ai',       name:'AI & GPU',     tok:'--bad',  note:'GPU nodes, model endpoints, token throughput, queue depth and cold starts.' },
  { id:'app',      name:'App & Network',tok:'--tx2',  note:'App Service, Lambda, Cloud Run, load balancers, NAT, DNS and CDN.' },
];

/* name, cloud, cat, env, load%, error budget %, status, project, detail */
const SVCS = [
  ['cp-portal-api',        'aws','app',    'prod', 64, 92,'ok',   'Atlas Customer Portal','App Service/Lambda · 1.8k rps · p95 248ms'],
  ['cp-erp-web',           'az', 'app',    'prod', 71, 68,'watch','Phoenix ERP','Azure App Service · 980 rps · p95 412ms · memory 66%'],
  ['cp-erp-batch',         'az', 'compute','batch',38, 96,'right','Phoenix ERP','VM scale set · 24×7 · 38% CPU overnight idle'],
  ['cp-batch-etl',         'aws','compute','batch',46, 94,'right','Nimbus Shared Infra','EC2 fleet · spiky 01:00–04:00 · spot eligible'],
  ['cp-nimbus-net',        'az', 'app',    'shared',33,99,'ok',   'Nimbus Shared Infra','Front Door + NAT · 12.4k rps · 0.3% 5xx'],
  ['cp-orion-mobile',      'aws','app',    'prod',58, 84,'ok',   'Orion Mobile','ECS + ALB · 2.7k rps · p95 318ms'],
  ['cp-gke-prod',          'gcp','k8s',    'prod',72, 74,'watch','Insight Analytics','GKE 1.29 · 42 nodes · 3 pending pods · 6 restarts/24h'],
  ['cp-aks-erp',           'az', 'k8s',    'prod',66, 88,'ok',   'Phoenix ERP','AKS 1.30 · 18 nodes · 61% allocatable used'],
  ['cp-eks-portal',        'aws','k8s',    'prod',54, 93,'ok',   'Atlas Customer Portal','EKS 1.31 · 12 nodes · cluster autoscaler active'],
  ['cp-insight-stream',    'gcp','k8s',    'prod',88, 41,'scale','Insight Analytics','GKE pool · consumer lag 40min · 88% CPU'],
  ['cp-erp-sql',           'az', 'db',     'prod',62, 97,'ok',   'Phoenix ERP','Azure SQL Hyperscale · 4.2k conns · 18ms'],
  ['cp-portal-rds',        'aws','db',     'prod',57, 95,'ok',   'Atlas Customer Portal','Aurora PG · 2.1k conns · replica lag 240ms'],
  ['cp-catalog-cosmos',    'az', 'db',     'prod',44, 92,'right','Orion Mobile','Cosmos DB · RU 4.2k/s · 44% of provisioned'],
  ['cp-insight-bq',        'gcp','db',     'analytics',46,90,'ok', 'Insight Analytics','BigQuery · 41 TB scanned/day · slot 46%'],
  ['cp-sentinel-runner',   'az', 'compute','ci',  12, 88,'down', 'Sentinel QA Automation','VMSS · 12% CPU · 9 days idle'],
  ['cp-ml-train',          'az', 'ai',     'batch',91, 62,'scale','Insight Analytics','NC6s_v3 GPU · 91% util · queue 6 jobs'],
  ['cp-llm-endpoint',      'gcp','ai',     'prod',78, 71,'watch','Atlas Customer Portal','Vertex endpoint · 1.2k tok/s · p95 1.9s cold start'],
  ['cp-vision-infer',      'aws','ai',     'prod',55, 90,'ok',   'Orion Mobile','SageMaker · 340 inf/s · GPU memory 62%'],
  ['cp-media-gcs',         'gcp','storage','prod',41, 99,'ok',   'Orion Mobile','GCS · 62 TB · 4.1 GB/s egress peak'],
  ['cp-backup-blob',       'az', 'storage','prod',28, 97,'right','Nimbus Shared Infra','Blob · 140 TB · hot tier on cold data'],
  ['cp-cur-exports',       'aws','storage','billing',18, 99,'ok', 'Nimbus Shared Infra','S3 · 9 TB · CUR parquet, lifecycle 90d'],
];

const POOLS = [
  ['centralindia','az', 81, 12, 512],
  ['ap-south-1','aws', 74, 9, 420],
  ['asia-south1','gcp', 52, 6, 268],
  ['us-east-1','aws', 46, 3, 240],
  ['westeurope','az', 63, 7, 176],
];

/* per-category signals shown when a category is selected */
const SIGNALS = {
  compute: [['Avg CPU','54','%',54,80,'Across 212 instances · 34 below 20%'],['Memory','61','%',61,80,'No memory pressure detected'],['Burst credits','18','%',18,80,'3 instances depleted last week'],['Spot share','34','%',34,80,'60% target for batch workloads']],
  k8s: [['Node saturation','72','%',72,85,'4 nodes above 80% in ap-south-1'],['Pending pods','3','',3,10,'Unschedulable > 5 min in cp-gke-prod'],['Restarts · 24h','6','',6,20,'CrashLoopBackOff on analytics-worker'],['Cluster versions','1 of 3','',66,100,'cp-gke-prod on 1.29 · EOL in 2 releases']],
  db: [['Connections','62','%',62,85,'4.2k of 6.8k on Azure SQL'],['Replica lag','240','ms',24,80,'Aurora read replica in ap-south-1'],['Storage growth','+8.4','%/mo',84,80,'cp-insight-bq fastest growing'],['Slow queries','11','',22,40,'> 2s in the last hour']],
  storage: [['Capacity used','68','%',68,85,'118 TB of 174 TB provisioned'],['Egress','4.1','GB/s',41,80,'Peak on cp-media-gcs'],['Cold data in hot tier','140','TB',70,80,'$0.018/GB vs $0.004 cold'],['Lifecycle rules','2 of 3','',66,100,'cp-backup-blob missing']],
  ai: [['GPU utilization','81','%',81,85,'NC6s_v3 pool · queue 6'],['Token throughput','1.2','k/s',60,80,'Vertex endpoint p95 1.9s'],['Cold starts','7.4','%',74,20,'Scale-to-zero on 2 endpoints'],['Queue depth','6','jobs',30,40,'Training backlog, 3.2h each']],
  app: [['5xx rate','0.31','%',31,20,'Front Door · still under SLO'],['p95 latency','318','ms',64,80,'Orion mobile API above SLO'],['Failed requests','1.4','k/hr',28,40,'Retries absorbed most'],['Cert expiry','12','d',12,30,'*.changepond.com renews Dec 12']],
};

const st = { range: 14, prov: 'all', cat: null, svc: null, done: new Set(), series: ['cpu','mem'] };

/* ---------- series ---------- */
function series(n){
  const r = rng(n * 137 + st.range);
  return Array.from({length: st.range}, (_, d) => {
    const base = 48 + Math.sin(d / 3 + n) * 8 + (r() - .5) * 9;
    const wk = [0,6].includes((d + 1) % 7) ? .72 : 1;
    const cpu = Math.max(6, Math.min(97, base * wk * (n === 1 ? 1.35 : 1)));
    return { d, cpu, mem: Math.max(8, Math.min(96, (base + 9) * wk * (n === 2 ? 1.2 : 1))), gpu: n === 3 ? Math.max(4, Math.min(94, base * 1.15)) : 0, err: Math.max(.02, (r() * .6 + (base > 60 ? .3 : 0))) };
  });
}
const LINES = [['cpu','CPU','--acc'],['mem','Memory','--az'],['gpu','GPU','--gcp'],['err','5xx rate','--bad']];
const BY = { all: [0,1,2], az: [0], aws: [0], gcp: [2] };
const agg = k => { const sets = BY[st.prov].map(n => series(n)); return sets[0].map((_, d) => k === 'err' ? Math.max(...sets.map(s => s[d].err)) : sets.reduce((a,s)=>a+s[d][k],0)/sets.length); };

/* ---------- KPIs ---------- */
function kpis(){
  const cpu = agg('cpu'), mem = agg('mem'), avg = cpu.reduce((a,b)=>a+b,0)/cpu.length, avgM = mem.reduce((a,b)=>a+b,0)/mem.length;
  const svcs = visible();
  const hot = svcs.filter(s => s[4] > 80).length, idle = svcs.filter(s => s[4] < 20).length;
  const burning = svcs.filter(s => s[5] < 60).length;
  const okN = svcs.filter(s => s[6] === 'ok').length;
  $('#opsKpis').innerHTML = `
    <div class="panel"><div class="lbl">Fleet CPU · ${st.range}d</div><div class="val">${Math.round(avg)}%</div><div class="s">memory ${Math.round(avgM)}% · ${avg < 40 ? 'rightsizing room' : avg > 70 ? 'tight: watch peaks' : 'healthy band'}</div></div>
    <div class="panel"><div class="lbl">Services healthy</div><div class="val">${okN}<span style="font-size:18px;color:var(--tx3)">/${svcs.length}</span></div><div class="s">${hot} above 80% · ${idle} idle</div></div>
    <div class="panel"><div class="lbl">Budgets below 60%</div><div class="val" style="color:${burning?'var(--warn)':'var(--acc)'}">${burning}</div><div class="s">${burning ? 'deploy gates engaged' : 'all SLO budgets healthy'}</div></div>
    <div class="panel"><div class="lbl">Categories monitored</div><div class="val">6</div><div class="s">${svcs.length} services · 46 accounts</div></div>`;
}
const visible = () => SVCS.filter(s => (st.prov === 'all' || s[1] === st.prov) && (!st.cat || s[2] === st.cat));

/* ---------- category strip ---------- */
function strip(){
  $('#catStrip').innerHTML = CATS.map(c => {
    const list = SVCS.filter(s => s[2] === c.id && (st.prov === 'all' || s[1] === st.prov));
    const bad = list.filter(s => s[6] === 'scale' || s[6] === 'down').length;
    const cls = bad ? 'bad' : list.some(s => s[6] === 'watch') ? 'warn' : '';
    return `<button class="cat ${st.cat === c.id ? 'on' : ''} ${cls}" data-c="${c.id}">
      <span class="t"><i style="background:${css(c.tok)}"></i>${c.name}</span>
      <b>${list.length}</b><small>${list.length} service${list.length === 1 ? '' : 's'}${bad ? ' · ' + bad + ' need action' : ''}</small></button>`;
  }).join('');
}

/* ---------- fleet chart ---------- */
function chart(){
  const box = $('#utChart'), svg = $('#utSvg'), tip = $('#utTip');
  const W = box.clientWidth; if (!W) return;
  const H = box.clientHeight;
  const pl = 34, pr = 10, pt = 10, pb = 22;
  const keys = LINES.filter(([k]) => st.series.includes(k) && (k !== 'gpu' || st.prov !== 'aws'));
  const data = keys.map(([k]) => agg(k));
  const maxErr = Math.max(...data[keys.findIndex(k => k[0] === 'err')] || [1]);
  const scale = (k, v) => k === 'err' ? v / Math.max(.6, maxErr) * 100 : v;
  const x = i => pl + (st.range === 1 ? 0 : i / (st.range - 1)) * (W - pl - pr);
  const y = v => pt + (1 - v / 100) * (H - pt - pb);
  let g = '';
  [0,25,50,75,100].forEach(v => { g += `<line x1="${pl}" x2="${W-pr}" y1="${y(v)}" y2="${y(v)}" stroke="${css('--line')}" ${v ? 'stroke-dasharray="2 4"' : ''}/><text x="${pl-7}" y="${y(v)+4}" text-anchor="end" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="9">${v}%</text>`; });
  g += `<line x1="${pl}" x2="${W-pr}" y1="${y(80)}" y2="${y(80)}" stroke="${css('--tx2')}" stroke-dasharray="4 4" opacity=".55"/><text x="${W-pr-2}" y="${y(80)-5}" text-anchor="end" fill="${css('--tx2')}" font-family="JetBrains Mono" font-size="9" opacity=".8">TARGET 80%</text>`;
  const stepX = Math.max(1, Math.ceil(st.range / 7));
  for (let i = 0; i < st.range; i += stepX) g += `<text x="${x(i)}" y="${H-6}" text-anchor="middle" fill="${css('--tx3')}" font-family="JetBrains Mono" font-size="9">D${i+1}</text>`;
  keys.forEach(([k, label, tok], j) => {
    const col = css(tok), pts = data[j].map((v,i) => `${x(i)},${y(scale(k,v))}`).join(' ');
    if (k === 'cpu'){
      g += `<defs><linearGradient id="utg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".3"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>`;
      g += `<polygon points="${x(0)},${y(0)} ${pts} ${x(st.range-1)},${y(0)}" fill="url(#utg)"/>`;
    }
    g += `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2" stroke-dasharray="${k === 'gpu' || k === 'err' ? '4 3' : ''}" stroke-linejoin="round"/>`;
    data[j].forEach((v,i) => g += `<circle cx="${x(i)}" cy="${y(scale(k,v))}" r="2.4" fill="${css('--bg2')}" stroke="${col}" stroke-width="1.5"/>`);
  });
  g += `<line id="utHair" y1="${pt}" y2="${H-pb}" stroke="${css('--tx2')}" stroke-dasharray="3 3" opacity="0"/>`;
  g += `<rect id="utHit" x="${pl}" y="${pt}" width="${W-pl-pr}" height="${H-pt-pb}" fill="transparent"/>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = g;

  svg.querySelector('#utHit').addEventListener('mousemove', e => {
    const r = svg.getBoundingClientRect(), mx = e.clientX - r.left;
    const i = Math.max(0, Math.min(st.range-1, Math.round((mx-pl)/(W-pl-pr)*(st.range-1))));
    const hair = svg.querySelector('#utHair'); hair.setAttribute('x1', x(i)); hair.setAttribute('x2', x(i)); hair.setAttribute('opacity', 1);
    tip.innerHTML = `<div class="d">Day ${i+1}</div>` + keys.map(([k,label,tok], j) =>
      `<div class="r"><span><span class="dot" style="background:${css(tok)}"></span>${label}</span><b style="font-family:var(--mono)">${k === 'err' ? data[j][i].toFixed(2) + '%' : Math.round(data[j][i]) + '%'}</b></div>`).join('');
    tip.style.opacity = 1;
    const tw = tip.offsetWidth;
    tip.style.left = (x(i) + 14 + tw > W ? x(i) - tw - 14 : x(i) + 14) + 'px'; tip.style.top = '8px';
  });
  svg.querySelector('#utHit').addEventListener('mouseleave', () => { tip.style.opacity = 0; svg.querySelector('#utHair').setAttribute('opacity', 0); });

  const cpu = agg('cpu'), avg = cpu.reduce((a,b)=>a+b,0)/cpu.length, trend = cpu[cpu.length-1] - cpu[0];
  $('#utFoot').innerHTML = `<span><i class="k" style="background:${css('--acc')}"></i>Averaged<b>${Math.round(avg)}%</b></span>
    <span>Peak<b>${Math.round(Math.max(...cpu))}%</b></span><span>Trough<b>${Math.round(Math.min(...cpu))}%</b></span>
    <span>Trend<b style="color:${trend>4?css('--warn'):trend<-4?css('--bad'):css('--acc')}">${trend>0?'+':''}${Math.round(trend)} pts</b></span>`;
  $('#utSub').textContent = `last ${st.range} days · ${st.prov === 'all' ? 'all clouds' : PROV[st.prov].name}${st.cat ? ' · ' + CATS.find(c=>c.id===st.cat).name : ''}`;
  $('#utLeg').innerHTML = LINES.filter(([k]) => k !== 'gpu' || st.prov !== 'aws').map(([k,label,tok]) =>
    `<button data-k="${k}" class="${st.series.includes(k)?'on':''}"><i style="background:${css(tok)}"></i>${label}</button>`).join('');
}

/* ---------- headroom ---------- */
function headroom(){
  const pools = POOLS.filter(p => st.prov === 'all' || p[1] === st.prov);
  const rows = pools.map(([n, cl, cpu, g, hours]) => ({ n, cl, cpu, g, proj: Math.min(100, cpu + g), hours }));
  $('#hd').innerHTML = rows.map(r => {
    const col = r.cpu > 80 ? css('--bad') : r.cpu > 68 ? css('--warn') : css('--acc');
    return `<div class="hd-row"><span class="n"><span class="dot ${r.cl}"></span><b>${r.n}</b></span>
      <span class="v">${r.cpu}% → ${r.proj}%</span>
      <div class="tr"><div class="now" style="width:${r.cpu}%;background:${col}"></div><div class="proj" style="left:${r.cpu}%;width:${Math.max(0, r.proj - r.cpu)}%;border-radius:0 4px 4px 0"></div><div class="t80" style="left:80%"></div></div></div>`;
  }).join('');
  const over = rows.filter(r => r.proj >= 80);
  $('#hdNote').innerHTML = over.length
    ? `<b>${over.map(o=>o.n).join(', ')}</b> passes 80% within 30 days at ${Math.max(...over.map(o=>o.g))}%/mo growth. Add nodes or shift batch load off-peak.`
    : `All regions stay under 80% for 30 days. <b>centralindia</b> grows fastest at 12%/mo.`;
}

/* ---------- services table ---------- */
const ST_LABEL = { scale:['Scale out','--bad'], watch:['Watch','--warn'], right:['Rightsize','--acc'], down:['Downsize / off','--tx2'], ok:['Healthy','--acc'] };
function table(){
  const list = visible();
  $('#suBody').innerHTML = list.map(s => {
    const [n, cl, cat, env, load, budget, status] = s;
    const [label, tok] = ST_LABEL[status];
    const lcol = load > 80 ? css('--bad') : load > 68 ? css('--warn') : load < 20 ? css('--tx3') : css('--acc');
    const bcol = budget < 45 ? css('--bad') : budget < 70 ? css('--warn') : css('--acc');
    return `<tr data-n="${n}" class="${st.svc === n ? 'on' : ''}">
      <td class="nm"><b>${n}</b><small>${env}</small></td>
      <td><span class="dot ${cl}"></span></td>
      <td><span class="cat-t">${cat}</span></td>
      <td><div class="mbar"><div class="t"><i style="width:${load}%;background:${lcol}"></i></div><span>${load}%</span></div></td>
      <td><div class="mbar"><div class="t"><i style="width:${budget}%;background:${bcol}"></i></div><span>${budget}%</span></div></td>
      <td class="num verdict"><span style="color:${css(tok)}">${label}</span></td></tr>`;
  }).join('');
  $('#suSub').textContent = `${list.length} services${st.cat ? ' · ' + CATS.find(c=>c.id===st.cat).name : ''} · click a row for signals`;
}
function detail(){
  const box = $('#suDetail');
  if (!st.svc){ box.innerHTML = ''; return; }
  const s = SVCS.find(x => x[0] === st.svc); if (!s) return;
  const [n, cl, cat, env, load, budget, status, proj, meta] = s;
  const [label, tok] = ST_LABEL[status];
  const advice = {
    scale: `Load is ${load}%, the highest in ${CATS.find(c=>c.id===cat).name.toLowerCase()}. Add capacity now and expect the next peak within 48h; the error budget at ${budget}% will not survive another breach.`,
    watch: `Within limits but trending up. ${cat === 'k8s' ? 'Pending pods and restarts suggest node pressure: check requests/limits before the next deploy.' : 'Set a latency alert at p95 and review the instance family before the next growth step.'}`,
    right: `Utilization of ${load}% means you are paying for headroom you do not use. One size down holds the same p95 and recovers roughly ${fmt(240 + load * 6)} per month.`,
    down: `Only ${load}% load for ${env} work. ${cat === 'ci' ? 'Move to ephemeral runners spun up per job.' : 'Schedule off-peak and use spot.'} Saves about ${fmt(180 + load * 4)} per month.`,
    ok: `Inside the healthy band at ${load}% load with ${budget}% error budget. No action; re-check after the next release.`,
  }[status];
  box.innerHTML = `<div class="su-detail">
    <div class="hdt"><b>${n}</b><span class="cat-t">${cat}</span><span class="dot ${cl}"></span>
      <span style="font-family:var(--mono);font-size:11px;color:var(--tx3)">${PROV[cl].name} · ${env} · ${proj}</span>
      <span style="margin-left:auto;font-family:var(--mono);font-size:11px;color:${css(tok)}">${label}</span></div>
    <p>${advice}</p>
    <div class="kv">
      <div><span>Load</span><b>${load}%</b></div>
      <div><span>Error budget</span><b>${budget}%</b></div>
      <div><span>Owner</span><b style="font-size:12px;font-family:var(--sans);font-weight:500">${proj}</b></div>
      <div><span>Category</span><b style="font-size:12px;font-family:var(--sans);font-weight:500">${CATS.find(c=>c.id===cat).name}</b></div>
    </div>
    <div class="ops-note" style="margin-bottom:10px">${meta}</div>
    <div class="acts"><button class="pri2" data-act="${n}">${status === 'scale' ? 'Create scale action' : status === 'ok' ? 'Open runbook' : 'Raise for ' + proj}</button>
      <button data-open="inventory">Open in inventory</button><button data-mute="${n}">Mute 7d</button></div>
  </div>`;
}

/* ---------- proactive actions ---------- */
const ACTIONS = [
  { sev:'bad',  t:'Scale cp-insight-stream before the peak', d:'88% CPU · budget 41% · asia-south1', s:'avoids a SEV-2', cta:'Scale now', cat:'k8s' },
  { sev:'bad',  t:'Add GPU capacity for cp-ml-train queue', d:'91% GPU util · 6 jobs queued · centralindia', s:'clears a 4h backlog', cta:'Add node pool', cat:'ai' },
  { sev:'warn', t:'Archive 140 TB of cold data in cp-backup-blob', d:'hot tier on cold data · 140 TB', s:'$1,860/mo', cta:'Add lifecycle', cat:'storage' },
  { sev:'warn', t:'Rightsize cp-erp-batch to night spot', d:'38% CPU · runs 24×7 · centralindia', s:'$2,340/mo', cta:'Schedule', cat:'compute' },
  { sev:'warn', t:'Fix CrashLoopBackOff in cp-gke-prod', d:'6 restarts/24h · analytics-worker', s:'stops alert noise', cta:'Create ticket', cat:'k8s' },
  { sev:'ok',   t:'Retire cp-sentinel-runner VMSS', d:'12% CPU for 9 days · ephemeral runners fit', s:'$860/mo', cta:'Plan change', cat:'compute' },
  { sev:'ok',   t:'Renew *.changepond.com before Dec 12', d:'Azure Front Door certificate', s:'avoids downtime', cta:'Schedule renewal', cat:'app' },
];
function actions(){
  const list = ACTIONS.filter(a => (st.prov === 'all' || true) && (!st.cat || a.cat === st.cat)).slice(0, 6);
  const col = s => s === 'bad' ? css('--bad') : s === 'warn' ? css('--warn') : css('--acc');
  $('#pa').innerHTML = list.length ? list.map((a) => { const i = ACTIONS.indexOf(a); return `<div class="pa-i">
    <span class="dot2" style="background:${col(a.sev)}"></span>
    <div><div class="t">${a.t}</div><div class="m"><span>${a.d}</span></div>
      <div class="m"><span style="color:var(--acc)">${a.s}</span></div>
      <div class="acts"><button class="pri2" data-do="${i}">${st.done.has(i) ? 'Actioned ✓' : a.cta}</button><button data-mute2="${i}">Not now</button></div></div></div>`; }).join('')
    : '<div class="ops-note">No actions in this category. Everything is inside its band.</div>';
  $('#paSub').textContent = `${list.filter(a => !st.done.has(ACTIONS.indexOf(a))).length} open · ${st.cat ? CATS.find(c=>c.id===st.cat).name : 'all categories'}`;
}

/* ---------- signals ---------- */
function signals(){
  const cat = st.cat || 'compute';
  const c = CATS.find(x => x.id === cat);
  $('#sigTitle').textContent = c.name + ' signals';
  $('#sigSub').textContent = st.cat ? 'category selected' : 'pick a category above';
  const rows = SIGNALS[cat];
  $('#sig').innerHTML = rows.map(([n, v, unit, pct, bad, sub]) => {
    const cls = pct >= bad ? 'bad' : pct >= bad * .75 ? 'warn' : 'ok';
    const col = cls === 'bad' ? css('--bad') : cls === 'warn' ? css('--warn') : css('--acc');
    return `<div class="sig"><div class="top"><span>${n}</span><b style="color:${cls === 'ok' ? css('--tx') : col}">${v}<i>${unit}</i></b></div>
      <div class="sub">${sub}</div><div class="tr"><i style="width:${Math.min(100, pct)}%;background:${col}"></i></div></div>`;
  }).join('');
  $('#sigNote').innerHTML = `${c.note} Thresholds follow the service tier: prod incidents page on-call, non-prod raises a ticket.`;
}

/* ---------- reliability ---------- */
function reliability(){
  const slo = [['Portal API availability','99.98%',96],['ERP web availability','99.94%',82],['GKE pod readiness','99.4%',58],['Insight ingest freshness','98.6%',38],['Mobile API latency (p95)','99.1%',54]];
  $('#rel').innerHTML = slo.map(([n, v, b]) => {
    const col = b < 45 ? css('--bad') : b < 70 ? css('--warn') : css('--acc');
    return `<div class="rel-r"><span class="nm">${n}</span><div class="bud"><i style="width:${b}%;background:${col}"></i></div><span class="v">${v}</span></div>`;
  }).join('') + `<div class="rel-split">
    <div><h6>Incidents · 30d</h6><div><span>Total</span><span class="mono">9</span></div><div><span>SEV-1 / SEV-2</span><span class="mono">1 / 2</span></div><div><span>MTTR</span><span class="mono">42 min</span></div></div>
    <div><h6>Delivery · 14d</h6><div><span>Deploys</span><span class="mono">58</span></div><div><span>Failure rate</span><span class="mono">3.4%</span></div><div><span>Lead time</span><span class="mono">2.4 d</span></div></div>
  </div><div class="ops-note">Error budget left on the 30-day window. Below 40%, the owning project's deploy gate requires a rollback plan.</div>`;
}

/* ---------- events ---------- */
function events(){
  const ev = [
    ['06:02','g','cp-insight-stream CPU crossed 85%','2 alerts fired · GKE pool at 88%'],
    ['04:40','y','Deploy completed','cp-portal-api v2.18.4 · Atlas Customer Portal'],
    ['02:15','','Batch finished 40 min early','cp-erp-batch · Phoenix ERP'],
    ['00:30','r','Daily spend +8.2% vs trailing 7d','cp-insight-bq · Insight Analytics'],
    ['23:10','y','Node pool scaled 4 → 6','cp-orion-mobile · ap-south-1'],
    ['21:45','g','Patch baseline applied','cp-nimbus-net · Nimbus Shared Infra'],
    ['19:30','r','Replication lag 240ms on Aurora','cp-portal-rds · ap-south-1'],
    ['17:05','','Certificate renewed','erp.changepond.com · Key Vault'],
    ['14:20','y','GPU node pool drained for patching','cp-ml-train · centralindia'],
  ];
  $('#ev').innerHTML = ev.map(([t, k, a, b]) => `<div class="evr"><span class="t">${t}</span><span class="i ${k}">${k==='g'?'✓':k==='r'?'!':k==='y'?'↻':'•'}</span><div><b>${a}</b><small>${b}</small></div></div>`).join('');
}

function render(){
  if (document.querySelector('[data-view="ops"]').hidden) return;
  kpis(); strip(); chart(); headroom(); table(); detail(); actions(); signals(); reliability(); events();
}
window.renderOps = render;

/* events */
$('#opsRange').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.range = +b.dataset.r; document.querySelectorAll('#opsRange button').forEach(x=>x.classList.toggle('on',x===b)); render(); });
$('#opsProv').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.prov = b.dataset.p; document.querySelectorAll('#opsProv button').forEach(x=>x.classList.toggle('on',x===b)); render(); });
$('#catStrip').addEventListener('click', e => { const b = e.target.closest('.cat'); if (!b) return; st.cat = st.cat === b.dataset.c ? null : b.dataset.c; st.svc = null; render(); });
$('#utLeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.k; st.series = st.series.includes(k) ? st.series.filter(x=>x!==k) : [...st.series, k]; if (!st.series.length) st.series = ['cpu']; render(); });
$('#suBody').addEventListener('click', e => { const tr = e.target.closest('tr[data-n]'); if (!tr) return; st.svc = st.svc === tr.dataset.n ? null : tr.dataset.n; table(); detail(); });
$('#suDetail').addEventListener('click', e => {
  if (e.target.closest('[data-open]')) { location.hash = 'inventory'; return; }
  const a = e.target.closest('[data-act]'); if (a) toast(`Action created for <b>${a.dataset.act}</b> · assigned to the project owner`);
  const m = e.target.closest('[data-mute]'); if (m) toast('<b>' + m.dataset.mute + '</b> muted for 7 days');
});
$('#pa').addEventListener('click', e => {
  const d = e.target.closest('[data-do]'); if (d) { st.done.add(+d.dataset.do); actions(); toast('Queued. Project owner and on-call notified.'); return; }
  if (e.target.closest('[data-mute2]')) toast('Snoozed for 7 days');
});
let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(render, 140); });
document.fonts.ready.then(render);
})();
