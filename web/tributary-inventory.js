// Cloud inventory — relies on globals from tributary.js (BUS, PROJECT_END, saveProjectEnd, endInfo, endChip, TODAY, PROV, fmt, fmtFull, rng, toast, $)
(function(){
const INV_KEY = 'trib-inventory-v1';
const PROJECTS = BUS.filter(b => b[0] !== 'Unallocated');
const OWNER = Object.fromEntries(PROJECTS.map(b => [b[0], b[2]]));

const TYPES = {
  az:  [['Virtual Machine','VM','vm',140,620],['SQL Database','SQL','sql',180,900],['AKS Cluster','AKS','aks',600,2400],['Storage Account','STG','st',20,340],['App Service','APP','app',60,280],['Managed Disk','DSK','disk',8,90],['Public IP','IP','pip',3,4]],
  aws: [['EC2 Instance','EC2','ec2',90,700],['RDS Instance','RDS','rds',160,1100],['EKS Cluster','EKS','eks',500,2200],['S3 Bucket','S3','s3',10,420],['Lambda Function','LMB','fn',2,60],['EBS Volume','EBS','vol',6,110],['Load Balancer','ELB','alb',18,40]],
  gcp: [['Compute Engine VM','GCE','vm',110,640],['Cloud SQL','SQL','sql',150,800],['GKE Cluster','GKE','gke',450,2000],['Cloud Storage','GCS','gcs',8,380],['BigQuery Dataset','BQ','bq',90,3200],['Persistent Disk','PD','pd',6,80]],
};
const REGIONS = { az:['centralindia','southindia','westeurope'], aws:['ap-south-1','us-east-1','eu-west-2'], gcp:['asia-south1','us-central1'] };
const ENVS = ['prod','prod','uat','dev'];
const slug = p => p.split(' ')[0].toLowerCase();

function seed(){
  const r = rng(2026), out = [];
  let id = 1;
  PROJECTS.forEach(([pn, share]) => {
    ['az','aws','gcp'].forEach(p => {
      const n = Math.round(share[p] * 34);
      for (let i = 0; i < n; i++){
        const t = TYPES[p][Math.floor(r() * TYPES[p].length)];
        const env = ENVS[Math.floor(r()*ENVS.length)];
        const name = `cp-${slug(pn)}-${env}-${t[2]}-${String(i+1).padStart(2,'0')}`;
        const cost = t[3] + r() * (t[4] - t[3]);
        const state = r() < .1 ? 'stopped' : r() < .14 ? 'idle' : 'running';
        const tags = { Project_Name: pn, Project_Owner: OWNER[pn], End_Date: PROJECT_END[pn] };
        const miss = r();
        if (miss < .05) delete tags.Project_Name, delete tags.Project_Owner, delete tags.End_Date;
        else if (miss < .10) delete tags.End_Date;
        else if (miss < .14) delete tags.Project_Owner;
        out.push({ id: id++, p, type: t[0], short: t[1], name, region: REGIONS[p][Math.floor(r()*REGIONS[p].length)], env, state, cost, tags,
          rid: p === 'aws' ? `arn:aws:${t[2]}:…:${name}` : p === 'az' ? `/subscriptions/…/resourceGroups/rg-cp-${slug(pn)}-${env}/…/${name}` : `projects/cp-${slug(pn)}-${env}/…/${name}`,
          created: new Date(2025, Math.floor(r()*12), 1 + Math.floor(r()*27)) });
      }
    });
  });
  return out;
}
let INV;
try { const raw = JSON.parse(localStorage.getItem(INV_KEY)); if (Array.isArray(raw)) INV = raw.map(x => ({...x, created: new Date(x.created)})); } catch(e){}
if (!INV) INV = seed();
const saveInv = () => localStorage.setItem(INV_KEY, JSON.stringify(INV));
let EXT_LOG = {};
try { EXT_LOG = JSON.parse(localStorage.getItem('trib-ext-log') || '{}'); } catch(e){}

const MANDATORY = ['Project_Name','Project_Owner','End_Date'];
const missing = x => MANDATORY.filter(k => !x.tags[k]);
const effEnd = x => x.tags.End_Date || '';
const f = { q:'', p:'all', proj:'all', type:'all', tag:'all', sort:'cost', asc:false, page:0 };
const PER = 15;

function filtered(){
  const q = f.q.toLowerCase();
  return INV.filter(x => {
    if (f.p !== 'all' && x.p !== f.p) return false;
    if (f.proj !== 'all' && (x.tags.Project_Name || 'Unallocated') !== f.proj) return false;
    if (f.type !== 'all' && x.type !== f.type) return false;
    const m = missing(x).length, e = endInfo(effEnd(x));
    if (f.tag === 'ok' && m) return false;
    if (f.tag === 'missing' && !m) return false;
    if (f.tag === 'ending' && !(e.days != null && e.days >= 0 && e.days <= 45)) return false;
    if (f.tag === 'expired' && !(e.days != null && e.days < 0)) return false;
    if (q && !(x.name + x.rid + (x.tags.Project_Name||'') + (x.tags.Project_Owner||'') + x.type).toLowerCase().includes(q)) return false;
    return true;
  }).sort((a,b) => {
    const k = f.sort;
    const va = k === 'cost' ? a.cost : MANDATORY.includes(k) ? (a.tags[k]||'') : a[k];
    const vb = k === 'cost' ? b.cost : MANDATORY.includes(k) ? (b.tags[k]||'') : b[k];
    return (va > vb ? 1 : va < vb ? -1 : 0) * (f.asc ? 1 : -1);
  });
}

function renderKpis(){
  const tot = INV.length, comp = INV.filter(x => !missing(x).length).length;
  const ending = INV.filter(x => { const e = endInfo(effEnd(x)); return e.days != null && e.days >= 0 && e.days <= 45; });
  const expired = INV.filter(x => { const e = endInfo(effEnd(x)); return e.days != null && e.days < 0; });
  const expCost = expired.reduce((a,x)=>a+x.cost,0);
  const untagged = INV.filter(x => missing(x).length);
  $('#invKpis').innerHTML = `
    <div class="panel"><div class="lbl">Resources</div><div class="val">${tot}</div><div class="s">${fmt(INV.reduce((a,x)=>a+x.cost,0))}/mo across 3 clouds</div></div>
    <div class="panel"><div class="lbl">Tag compliance</div><div class="val" style="color:${comp/tot>.95?'var(--acc)':'var(--warn)'}">${Math.round(comp/tot*100)}%</div><div class="s">${untagged.length} missing a mandatory tag</div></div>
    <div class="panel"><div class="lbl">Ending ≤ 45 days</div><div class="val" style="color:var(--warn)">${ending.length}</div><div class="s">${fmt(ending.reduce((a,x)=>a+x.cost,0))}/mo to review</div></div>
    <div class="panel"><div class="lbl">Past End_Date</div><div class="val" style="color:${expired.length?'var(--bad)':'var(--acc)'}">${expired.length}</div><div class="s">${expired.length ? fmt(expCost) + '/mo still running' : 'nothing overdue'}</div></div>`;
  $('#navInvTag').textContent = expired.length || '';
}

function renderProjects(){
  const rows = PROJECTS.map(([pn]) => {
    const res = INV.filter(x => x.tags.Project_Name === pn);
    return { pn, own: OWNER[pn], end: PROJECT_END[pn], n: res.length, cost: res.reduce((a,x)=>a+x.cost,0) };
  }).sort((a,b) => (a.end||'9') > (b.end||'9') ? 1 : -1);
  const un = INV.filter(x => !x.tags.Project_Name);
  $('#projStrip').innerHTML = rows.map(r => {
    const e = endInfo(r.end);
    const pct = e.days == null ? 0 : Math.max(4, Math.min(100, 100 - e.days / 365 * 100));
    const col = e.cls === 'over' ? 'var(--bad)' : e.cls === 'warn' ? 'var(--warn)' : 'var(--acc)';
    const hist = EXT_LOG[r.pn] || [];
    return `<div class="pj ${f.proj===r.pn?'on':''} ${e.cls==='over'?'over':''}" data-pj="${r.pn}" role="button" tabindex="0">
      <div class="top"><div><b>${r.pn}</b><div class="own">${r.own}</div></div><span class="st ${e.cls}">${e.txt}</span></div>
      <div class="tl" title="Time elapsed toward End_Date"><i style="width:${pct}%;background:${col}"></i></div>
      <div class="meta"><span class="mono">End ${e.label}</span><span>${r.n} res · ${fmt(r.cost)}/mo</span></div>
      <div class="meta"><span class="ext-hist">${hist.length ? 'extended ' + hist.length + '×' : 'original date'}</span><button class="ext" data-ext="${r.pn}" data-approve-only>Extend</button></div>
    </div>`;
  }).join('') + (un.length ? `<div class="pj ${f.proj==='Unallocated'?'on':''} over" data-pj="Unallocated" role="button" tabindex="0">
      <div class="top"><div><b>Unallocated</b><div class="own">no project tag</div></div><span class="st over">fix tags</span></div>
      <div class="tl"><i style="width:100%;background:var(--bad);opacity:.4"></i></div>
      <div class="meta"><span class="mono">—</span><span>${un.length} res · ${fmt(un.reduce((a,x)=>a+x.cost,0))}/mo</span></div>
      <div class="meta"><span class="ext-hist">click to review</span></div></div>` : '');
}

function renderTable(){
  const rows = filtered(), pages = Math.max(1, Math.ceil(rows.length / PER));
  f.page = Math.min(f.page, pages - 1);
  const pg = rows.slice(f.page * PER, f.page * PER + PER);
  const tagCell = (x, k) => x.tags[k] ? `<span>${x.tags[k]}</span>` : '<span class="miss">missing</span>';
  $('#invBody').innerHTML = pg.length ? pg.map(x => `
    <tr data-id="${x.id}">
      <td><div class="res"><span class="pi ${x.p}">${x.short}</span><div><b title="${x.name}">${x.name}</b><small>${x.env} · ${PROV[x.p].name}</small></div></div></td>
      <td style="color:var(--tx2);white-space:nowrap">${x.type}</td>
      <td class="hide-md mono nowrap" style="font-size:12px;color:var(--tx2)">${x.region}</td>
      <td class="nowrap">${tagCell(x,'Project_Name')}</td>
      <td class="hide-sm nowrap" style="color:var(--tx2)">${tagCell(x,'Project_Owner')}</td>
      <td>${x.tags.End_Date ? endChip(x.tags.End_Date) : '<span class="miss">missing</span>'}</td>
      <td class="hide-md"><span class="rstate ${x.state}"><i></i>${x.state}</span></td>
      <td class="num">${fmtFull(x.cost)}</td>
    </tr>`).join('') : '<tr><td colspan="8" class="empty">No resources match these filters.</td></tr>';
  $('#invCount').textContent = `${rows.length} resources · ${fmtFull(rows.reduce((a,x)=>a+x.cost,0))}/mo · page ${f.page+1} of ${pages}`;
  let pb = `<button data-pg="prev" ${f.page===0?'disabled':''}>‹</button>`;
  for (let i = 0; i < pages; i++) if (pages <= 7 || Math.abs(i - f.page) <= 2 || i === 0 || i === pages-1) pb += `<button data-pg="${i}" class="${i===f.page?'on':''}">${i+1}</button>`;
  pb += `<button data-pg="next" ${f.page>=pages-1?'disabled':''}>›</button>`;
  $('#invPager').innerHTML = pb;
  document.querySelectorAll('.inv-t th[data-sort]').forEach(th => { th.classList.toggle('sorted', th.dataset.sort === f.sort); th.classList.toggle('asc', th.dataset.sort === f.sort && f.asc); });
}

function renderSelects(){
  $('#invProj').innerHTML = '<option value="all">All projects</option>' + PROJECTS.map(b=>`<option>${b[0]}</option>`).join('') + '<option value="Unallocated">Unallocated (no tag)</option>';
  $('#invProj').value = f.proj;
  const types = [...new Set(INV.map(x=>x.type))].sort();
  $('#invType').innerHTML = '<option value="all">All resource types</option>' + types.map(t=>`<option>${t}</option>`).join('');
  $('#invType').value = f.type;
}

window.renderInventory = function(){
  if (document.querySelector('[data-view="inventory"]').hidden) { renderKpis(); return; }
  renderKpis(); renderProjects(); renderTable();
};
function refreshOthers(){ try { renderShowback(); } catch(e){} window.renderReports && window.renderReports(); }

// ---- filters ----
$('#invSearch').addEventListener('input', e => { f.q = e.target.value; f.page = 0; renderTable(); });
$('#invProv').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; f.p = b.dataset.p; f.page = 0; document.querySelectorAll('#invProv button').forEach(x=>x.classList.toggle('on',x===b)); renderTable(); });
$('#invTagF').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; f.tag = b.dataset.t; f.page = 0; document.querySelectorAll('#invTagF button').forEach(x=>x.classList.toggle('on',x===b)); renderTable(); });
$('#invProj').addEventListener('change', e => { f.proj = e.target.value; f.page = 0; renderProjects(); renderTable(); });
$('#invType').addEventListener('change', e => { f.type = e.target.value; f.page = 0; renderTable(); });
document.querySelector('.inv-t thead').addEventListener('click', e => { const th = e.target.closest('th[data-sort]'); if (!th) return; if (f.sort === th.dataset.sort) f.asc = !f.asc; else { f.sort = th.dataset.sort; f.asc = th.dataset.sort !== 'cost'; } renderTable(); });
$('#invPager').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.disabled) return; const v = b.dataset.pg; f.page = v === 'prev' ? f.page-1 : v === 'next' ? f.page+1 : +v; renderTable(); });
$('#projStrip').addEventListener('click', e => {
  const ex = e.target.closest('[data-ext]'); if (ex) { e.stopPropagation(); openExtend(ex.dataset.ext); return; }
  const pj = e.target.closest('[data-pj]'); if (!pj) return;
  f.proj = f.proj === pj.dataset.pj ? 'all' : pj.dataset.pj; f.page = 0; $('#invProj').value = f.proj; renderProjects(); renderTable();
});
$('#invExport').addEventListener('click', () => {
  const head = 'Cloud,Resource,Type,Region,Project_Name,Project_Owner,End_Date,State,Cost_per_month,Resource_ID';
  const csv = [head, ...filtered().map(x => [PROV[x.p].name,x.name,x.type,x.region,x.tags.Project_Name||'',x.tags.Project_Owner||'',x.tags.End_Date||'',x.state,x.cost.toFixed(2),x.rid].map(v=>`"${v}"`).join(','))].join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv'})); a.download = 'tributary-inventory.csv'; a.click();
  toast('Inventory exported');
});

// ---- resource drawer ----
let curId = null;
const scrimOn = () => $('#scrim').classList.add('on');
function closeInv(){ $('#invDrawer').classList.remove('on'); $('#extModal').classList.remove('on'); if (!document.querySelector('.drawer.on,.modal.on')) $('#scrim').classList.remove('on'); }
$('#invBody').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) openRes(+tr.dataset.id); });
function setFE(id, m){ $(id).classList.toggle('err', !!m); $(id).querySelector('.msg').textContent = m || ''; }
function openRes(id){
  const x = INV.find(r => r.id === id); if (!x) return; curId = id;
  $('#idIc').textContent = x.short; $('#idIc').className = 'av inv-av pi ' + x.p;
  $('#idName').textContent = x.name; $('#idType').textContent = `${x.type} · ${PROV[x.p].name} · ${x.region}`;
  $('#idPn').innerHTML = '<option value="">— not set —</option>' + PROJECTS.map(b=>`<option ${b[0]===x.tags.Project_Name?'selected':''}>${b[0]}</option>`).join('');
  $('#idPo').value = x.tags.Project_Owner || ''; $('#idEd').value = x.tags.End_Date || '';
  ['#idPnF','#idPoF','#idEdF'].forEach(i => setFE(i));
  const other = { Environment: x.env, ManagedBy: x.p === 'gcp' ? 'terraform' : 'terraform', CostCenter: 'CP-' + (4100 + PROJECTS.findIndex(b=>b[0]===x.tags.Project_Name)*10) };
  $('#idOther').innerHTML = Object.entries(other).map(([k,v]) => `<span><b>${k}=</b>${v}</span>`).join('');
  $('#idInfo').innerHTML = `<dt>State</dt><dd><span class="rstate ${x.state}"><i></i>${x.state}</span></dd><dt>Cost / month</dt><dd class="mono">${fmtFull(x.cost)}</dd><dt>Created</dt><dd>${x.created.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}</dd><dt>Resource ID</dt><dd class="mono" style="font-size:11px;word-break:break-all;color:var(--tx2)">${x.rid}</dd>`;
  scrimOn(); $('#invDrawer').classList.add('on');
}
$('#idPn').addEventListener('change', e => { const pn = e.target.value; if (pn) { if (!$('#idPo').value) $('#idPo').value = OWNER[pn]; if (!$('#idEd').value) $('#idEd').value = PROJECT_END[pn]; } });
$('#idSave').addEventListener('click', () => {
  const pn = $('#idPn').value, po = $('#idPo').value.trim(), ed = $('#idEd').value;
  let ok = true;
  if (!pn) { setFE('#idPnF', 'Project Name is mandatory.'); ok = false; } else setFE('#idPnF');
  if (po.length < 2) { setFE('#idPoF', 'Project Owner is mandatory.'); ok = false; } else setFE('#idPoF');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ed)) { setFE('#idEdF', 'End Date is mandatory.'); ok = false; } else setFE('#idEdF');
  if (!ok) return;
  const x = INV.find(r => r.id === curId);
  x.tags = { ...x.tags, Project_Name: pn, Project_Owner: po, End_Date: ed };
  saveInv(); closeInv(); renderKpis(); renderProjects(); renderTable(); refreshOthers();
  toast(`Tags written to <b>${x.name}</b>`);
});
$('#idX').addEventListener('click', closeInv);
$('#idCancel').addEventListener('click', closeInv);

// ---- extend project End_Date ----
let extPn = null;
const isoD = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
function openExtend(pn){
  extPn = pn; const cur = PROJECT_END[pn], e = endInfo(cur);
  const n = INV.filter(x => x.tags.Project_Name === pn).length;
  $('#extSub').innerHTML = `<b style="color:var(--tx)">${pn}</b> · owner ${OWNER[pn]} · ${n} resources`;
  $('#extCur').value = `${e.label} (${e.txt})`;
  $('#extNew').value = ''; $('#extNew').min = isoD(new Date(Math.max(TODAY, new Date(cur)) + 864e5));
  $('#extWhy').value = '';
  setFE('#extNewF'); setFE('#extWhyF');
  document.querySelectorAll('#extQuick button').forEach(b => b.classList.remove('on'));
  updateExtNote();
  scrimOn(); $('#extModal').classList.add('on');
}
function updateExtNote(){
  const n = INV.filter(x => x.tags.Project_Name === extPn).length;
  const nv = $('#extNew').value;
  $('#extNote').innerHTML = nv
    ? `Updates the <code>End_Date</code> tag to <code>${nv}</code> on all <b>${n}</b> resources tagged <code>Project_Name=${extPn}</code>, in Azure, AWS and GCP. The change is logged.`
    : `Pick a new date. Tributary will rewrite the <code>End_Date</code> tag on every resource in this project.`;
}
$('#extQuick').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const [y,m,d] = PROJECT_END[extPn].split('-').map(Number);
  const base = new Date(Math.max(TODAY, new Date(y, m-1, d)));
  const nd = new Date(base.getFullYear(), base.getMonth() + +b.dataset.m, base.getDate());
  $('#extNew').value = isoD(nd);
  document.querySelectorAll('#extQuick button').forEach(x => x.classList.toggle('on', x === b));
  setFE('#extNewF'); updateExtNote();
});
$('#extNew').addEventListener('input', () => { document.querySelectorAll('#extQuick button').forEach(x => x.classList.remove('on')); updateExtNote(); });
$('#extSave').addEventListener('click', () => {
  const nv = $('#extNew').value, why = $('#extWhy').value.trim();
  let ok = true;
  if (!nv) { setFE('#extNewF', 'Choose a new end date.'); ok = false; }
  else if (nv <= PROJECT_END[extPn]) { setFE('#extNewF', 'Must be later than the current end date.'); ok = false; }
  else setFE('#extNewF');
  if (why.length < 5) { setFE('#extWhyF', 'A reason is required for the audit trail.'); ok = false; } else setFE('#extWhyF');
  if (!ok) return;
  const old = PROJECT_END[extPn];
  PROJECT_END[extPn] = nv; saveProjectEnd();
  let n = 0;
  INV.forEach(x => { if (x.tags.Project_Name === extPn) { x.tags.End_Date = nv; n++; } });
  saveInv();
  (EXT_LOG[extPn] = EXT_LOG[extPn] || []).push({ from: old, to: nv, why, at: Date.now() });
  localStorage.setItem('trib-ext-log', JSON.stringify(EXT_LOG));
  closeInv(); renderKpis(); renderProjects(); renderTable(); refreshOthers();
  toast(`<b>${extPn}</b> extended to ${nv} · ${n} resources re-tagged`);
});
$('#extCancel').addEventListener('click', closeInv);
$('#scrim').addEventListener('click', closeInv);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeInv(); });

renderSelects();
renderKpis();
window.renderInventory();
})();
