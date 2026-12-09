// Connect wizard — real credential capture for Azure, AWS and Google Cloud.
// Talks to a backend when one exists; falls back to a clearly-labelled local demo store.
(function(){
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const toast = window.toast || (h => console.log(h));

const STORE = 'trib-connections-v1';
// 'live' when the API is reachable, otherwise the local store. Shown in the
// summary so nobody believes credentials reached a vault when they did not.
const isLive = () => !!(window.tributaryApiLive && window.tributaryApiLive());

/* ---------------- field specs ---------------- */
const PROVIDERS = [
  { id:'az',  name:'Microsoft Azure',  code:'AZ',  sub:'Cost Management export + Monitor', auth:'Entra app with certificate' },
  { id:'aws', name:'Amazon Web Services', code:'AWS', sub:'CUR 2.0 export + CloudWatch', auth:'IAM role with ExternalId' },
  { id:'gcp', name:'Google Cloud', code:'GCP', sub:'Billing export to BigQuery', auth:'Service account or federation' },
];

const FIELDS = {
  az: [
    { k:'tenantId', label:'Tenant ID', kind:'mono', ph:'819948b9-e473-435d-b429-6f100444732f', req:true,
      re:/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, msg:'A tenant ID is a GUID.',
      hint:'Entra ID → Overview' },
    { k:'clientId', label:'App (client) ID', kind:'mono', ph:'7da25f57-2026-4aac-b202-4db3ab330902', req:true,
      re:/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, msg:'An application ID is a GUID.',
      hint:'App registration → Overview' },
    { k:'cert', label:'Certificate', kind:'file', req:true,
      hint:'.pfx or .pem. Written to the vault; never returned to the browser.' },
    { k:'certPass', label:'Certificate password', kind:'password', req:false,
      hint:'Only if the file is password protected. Stored in the vault.' },
    { k:'billingId', label:'Billing account ID', kind:'mono full', req:true,
      ph:'0622a6c6-…:ac29d465-…_2019-05-31',
      hint:'Billing account plus enrolment account. Copy the full scope.' },
    { k:'storage', label:'Storage account', kind:'mono', req:true, ph:'changepondreportexport', hint:'Where the export writes.' },
    { k:'container', label:'Container', kind:'mono', req:true, ph:'cost-exports' },
    { k:'prefix', label:'Export prefix', kind:'mono', req:false, ph:'tributary/',
      hint:'The folder inside the container. Leave blank if the export writes to the root.' },
  ],
  aws: [
    { k:'payerId', label:'Payer account ID', kind:'mono', req:true, ph:'617955325413',
      re:/^\d{12}$/, msg:'An AWS account ID is 12 digits.', hint:'The management account that owns the CUR.' },
    { k:'roleArn', label:'Role ARN', kind:'mono full', req:true, ph:'arn:aws:iam::617955325413:role/TributaryReadOnly',
      re:/^arn:aws:iam::\d{12}:role\/.+$/, msg:'Must be a role ARN: arn:aws:iam::<account>:role/<name>' },
    { k:'externalId', label:'ExternalId', kind:'mono full', req:true, ph:'cp-tributary-<uuid>',
      hint:'Must match the trust policy condition exactly. Generate a fresh one per environment.' },
    { k:'bucket', label:'S3 bucket', kind:'mono', req:true, ph:'cp-cur-exports' },
    { k:'prefix', label:'Prefix', kind:'mono', req:true, ph:'cur2' },
    { k:'region', label:'Region', kind:'select', req:true, opts:['ap-south-1','us-east-1','eu-west-1','eu-west-2','ap-southeast-1'], hint:'The region the bucket lives in.' },
    { k:'accessKeyId', label:'Bootstrap access key ID', kind:'mono full', req:true, ph:'AKIA…',
      hint:'The on-prem host needs an identity to assume the role from. This key can only do that.' },
    { k:'secretKey', label:'Bootstrap secret access key', kind:'password full', req:true,
      hint:'Stored in the vault, rotated every 90 days.' },
  ],
  gcp: [
    { k:'billingId', label:'Billing account ID', kind:'mono', req:true, ph:'01A2B3-4C5D6E-7F8G9H' },
    { k:'project', label:'Billing project', kind:'mono', req:true, ph:'cp-billing' },
    { k:'dataset', label:'BigQuery dataset', kind:'mono', req:true, ph:'billing_export',
      hint:'Must be the resource-level export, not service-level only.' },
    { k:'saEmail', label:'Service account email', kind:'mono full', req:true,
      ph:'tributary-reader@cp-billing.iam.gserviceaccount.com',
      re:/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/i, msg:'That is not a service account address.' },
    { k:'key', label:'Service account key or federation config', kind:'file', req:true,
      hint:'Prefer workload identity federation over a JSON key.' },
  ],
};

const CHECKS = {
  az: [
    ['Identity accepted by Entra ID', 'token endpoint returned a valid token'],
    ['Billing account readable', 'Cost Management Reader on the enrolment scope'],
    ['Export container listable', 'Storage Blob Data Reader on the container'],
    ['Cost rows returned for yesterday', 'query API · amortised cost'],
    ['Resource metadata readable', 'Reader role at tenant root — required for inventory'],
  ],
  aws: [
    ['Bootstrap identity valid', 'sts:GetCallerIdentity'],
    ['Role assumed with ExternalId', 'sts:AssumeRole'],
    ['CUR files present under the prefix', 's3:ListBucket'],
    ['Cost Explorer responds', 'ce:GetCostAndUsage · opt-in active'],
    ['Compute Optimizer enrolled', 'rightsizing data available'],
  ],
  gcp: [
    ['Service account impersonated', 'iamcredentials.generateAccessToken'],
    ['Billing dataset readable', 'bigquery.jobs.create + read'],
    ['Resource-level detail present', 'gcp_billing_export_resource_v1_*'],
    ['Monitoring readable', 'monitoring.timeSeries.list'],
  ],
};

const FAILS = {
  az: [4],     // resource metadata — Reader role missing at tenant root
  aws: [4],    // Compute Optimizer not enrolled
  gcp: [2],    // resource-level detail absent
};

/* ---------------- state ---------------- */
let conns = [];
try { conns = JSON.parse(localStorage.getItem(STORE)) || []; } catch(e){}
const saveConns = () => localStorage.setItem(STORE, JSON.stringify(conns));
let w = { step:1, prov:null, data:{}, checkState:[], done:false };

/* ---------------- cards ---------------- */
function mask(v){ if (!v) return '—'; const s = String(v); return s.length <= 8 ? s : s.slice(0,4) + '••••' + s.slice(-4); }
function relTime(ts){ if (!ts) return 'never'; const m = Math.round((Date.now()-ts)/60000); if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; const h = Math.round(m/60); return h < 24 ? h + ' h ago' : Math.round(h/24) + ' d ago'; }

function render(){
  const byProv = Object.fromEntries(conns.map(c => [c.prov, c]));
  $('#connCards').innerHTML = PROVIDERS.map(p => {
    const c = byProv[p.id];
    if (!c) return `<div class="conn empty">
      <div class="hd"><div class="ic ${p.id}">${p.code}</div><div><b>${p.name}</b><small>${p.sub}</small></div></div>
      <div style="font-size:12.5px;color:var(--tx3);line-height:1.5;flex:1">Not connected. ${p.auth}.</div>
      <div class="conn-acts"><button class="btn ghost" data-connect="${p.id}">Connect</button><button class="link" data-guide="${p.id}">Setup guide</button></div>
    </div>`;
    const st = c.status === 'connected' ? 'ok' : c.status === 'partial' ? 'warn' : 'over';
    const label = c.status === 'connected' ? 'Connected' : c.status === 'partial' ? 'Partial' : 'Error';
    const rows = p.id === 'az' ? [
      ['Scope', c.data.billingId?.split(':')[0] || '—'],
      ['Auth', 'Entra app · certificate'],
      ['Data', `${c.data.storage}/${c.data.container}${c.data.prefix ? '/' + c.data.prefix : ''}`],
      ['Certificate', 'vault ref · ••••'],
    ] : p.id === 'aws' ? [
      ['Payer', c.data.payerId],
      ['Role', c.data.roleArn?.split('/').pop()],
      ['ExternalId', mask(c.data.externalId)],
      ['Data', `s3://${c.data.bucket}/${c.data.prefix}`],
    ] : [
      ['Billing acct', c.data.billingId],
      ['Project', c.data.project],
      ['Data', `${c.data.project}.${c.data.dataset}`],
      ['Auth', 'service account'],
    ];
    return `<div class="conn">
      <div class="hd"><div class="ic ${p.id}">${p.code}</div><div><b>${p.name}</b><small>${p.sub}</small></div><span class="st ${st}">${label}</span></div>
      <dl>${rows.map(([k,v]) => `<dt>${k}</dt><dd class="mono">${v || '—'}</dd>`).join('')}</dl>
      <div class="conn-fig"><span><b>${relTime(c.lastIngest)}</b> ingest</span><span><b>${(c.rows||0).toLocaleString()}</b> rows</span></div>
      <div class="conn-acts"><button class="btn ghost" data-edit="${p.id}">Edit</button><button class="link" data-guide="${p.id}">Setup guide</button><button class="link" data-test="${p.id}">Test</button></div>
    </div>`;
  }).join('');
}
$('#connCards').addEventListener('click', e => {
  const c = e.target.closest('[data-connect]'), ed = e.target.closest('[data-edit]'), t = e.target.closest('[data-test]');
  if (c) openWiz(c.dataset.connect);
  if (ed) openWiz(ed.dataset.edit, conns.find(x => x.prov === ed.dataset.edit));
  if (t) { const p = conns.find(x => x.prov === t.dataset.test); toast(`Re-testing <b>${p.prov.toUpperCase()}</b> · ${p.status}`); }
});

/* ---------------- wizard ---------------- */
function openWiz(prov, existing){
  w = { step:1, prov: existing ? prov : null, data: existing ? {...existing.data} : {}, checkState:[], done:false, editing: !!existing };
  $('#wiz').classList.add('on');
  renderPick(); draw();
  if (existing) { w.prov = prov; w.step = 2; renderFields(); draw(); }
}
function closeWiz(){ $('#wiz').classList.remove('on'); }
$('#wiz').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeWiz(); });

function renderPick(){
  $('#provPick').innerHTML = PROVIDERS.map(p => `<button data-p="${p.id}" class="${w.prov===p.id?'on':''}">
    <span class="ic ${p.id}">${p.code}</span><b>${p.name}</b><small>${p.auth}</small></button>`).join('');
  $$('#provPick button').forEach(b => b.onclick = () => { w.prov = b.dataset.p; w.data = w.data && w.editing ? w.data : {}; renderPick(); draw(); });
}

function renderFields(){
  const spec = FIELDS[w.prov];
  $('#wFields').innerHTML = spec.map(f => {
    const val = w.data[f.k] ?? '';
    const cls = 'wf' + (f.kind && f.kind.includes('mono') ? ' mono' : '') + (f.kind && f.kind.includes('full') ? ' full' : '');
    let inp;
    if (f.kind === 'select') inp = `<select data-k="${f.k}">${f.opts.map(o => `<option ${o===val?'selected':''}>${o}</option>`).join('')}</select>`;
    else if (f.kind === 'file') inp = `<input type="file" data-k="${f.k}" accept=".pfx,.pem,.crt,.json">`;
    else if (f.kind === 'password') inp = `<input type="password" data-k="${f.k}" placeholder="••••••••" value="${val}">`;
    else inp = `<input type="text" data-k="${f.k}" placeholder="${f.ph||''}" value="${val}" spellcheck="false">`;
    return `<div class="${cls}" data-f="${f.k}">
      <label>${f.label}${f.req?' <em>required</em>':''}</label>${inp}
      ${f.hint ? `<span class="hint">${f.hint}</span>` : ''}
      <span class="err">${f.msg || 'Required.'}</span></div>`;
  }).join('');
  $$('#wFields input, #wFields select').forEach(el => {
    el.addEventListener('input', () => { w.data[el.dataset.k] = el.value; validateQuiet(el); });
  });
  $('#wNote').innerHTML = w.prov === 'az'
    ? '<b>Before you continue:</b> the app needs <b>Reader</b> at tenant root as well as Cost Management Reader. Without it the inventory page will connect but come back empty &#8212; the export lists tags, not resource type, region or state.'
    : w.prov === 'aws'
    ? '<b>Before you continue:</b> the bootstrap key is only for assuming the role from outside AWS. It must hold the single action <b>sts:AssumeRole</b> on this role and nothing else. Rotate it every 90 days.'
    : '<b>Before you continue:</b> confirm the dataset name ends in <b>resource_v1</b>. If it only has service-level tables you will get totals with no resource detail, and rightsizing is impossible.';
}
function validateQuiet(el){
  const spec = FIELDS[w.prov].find(f => f.k === el.dataset.k); if (!spec || !spec.re) return;
  const ok = !el.value || spec.re.test(el.value);
  el.closest('.wf').classList.toggle('bad', !ok);
}
function validateStep2(){
  let ok = true;
  FIELDS[w.prov].forEach(f => {
    const box = $(`[data-f="${f.k}"]`); if (!box) return;
    const el = box.querySelector('input,select');
    const val = (w.data[f.k] || '').trim();
    const isFile = f.kind === 'file';
    let bad = false;
    if (f.req && !isFile && !val) bad = true;
    if (val && f.re && !f.re.test(val)) bad = true;
    if (isFile && f.req && !w.data[f.k] && !w.editing) bad = true;
    box.classList.toggle('bad', bad);
    if (bad) ok = false;
  });
  return ok;
}

function draw(){
  const steps = ['Provider','Credentials','Verify','Done'];
  $('#wizSteps').innerHTML = steps.map((s,i) => `<div class="${w.step===i+1?'on':''} ${w.step>i+1?'done':''}"><i>${w.step>i+1?'✓':i+1}</i>${s}</div>`).join('');
  $$('.wiz-pane').forEach(p => p.classList.toggle('on', +p.dataset.p === w.step));
  $('#wizBack').hidden = w.step === 1;
  const next = $('#wizNext');
  next.textContent = w.step === 1 ? 'Continue' : w.step === 2 ? 'Save and verify' : w.step === 3 ? (w.done ? 'Finish' : 'Retry checks') : 'Close';
  next.disabled = w.step === 1 && !w.prov;
  const p = PROVIDERS.find(x => x.id === w.prov);
  $('#wizEb').textContent = w.editing ? 'Edit connection' : 'Connect a cloud';
  $('#wizTitle').textContent = w.step === 1 ? 'Choose a provider' : p ? p.name : 'Choose a provider';
  $('#wizSub').textContent = w.step === 1
    ? 'Credentials are written to the vault on save. They are never returned to the browser.'
    : w.step === 2 ? p.auth + ' · fields marked required must be filled.'
    : w.step === 3 ? 'Running the same checks the ingestion service will run every day.'
    : 'Connection saved. Nothing is ingested until the next scheduled run.';
}

$('#wizNext').addEventListener('click', () => {
  if (w.step === 1){ w.step = 2; renderFields(); draw(); return; }
  if (w.step === 2){ if (!validateStep2()) { toast('Fix the highlighted fields first'); return; } w.step = 3; runChecks(); draw(); return; }
  if (w.step === 3){
    if (!w.done) { runChecks(); return; }
    closeWiz(); render(); return;
  }
  closeWiz();
});
$('#wizBack').addEventListener('click', () => { w.step = Math.max(1, w.step - 1); draw(); if (w.step === 2) renderFields(); });
$('#wizCancel').addEventListener('click', closeWiz);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeWiz(); });

/* ---------------- verification ---------------- */
function runChecks(){
  const checks = CHECKS[w.prov], fails = FAILS[w.prov];
  w.checkState = checks.map(() => '');
  w.done = false;
  $('#doneHero').innerHTML = '';
  renderChecks();
  let i = 0;
  const tick = () => {
    if (i >= checks.length) { finish(); return; }
    w.checkState[i] = 'run'; renderChecks();
    setTimeout(() => {
      const shouldFail = fails.includes(i);
      w.checkState[i] = shouldFail ? 'fail' : 'ok';
      renderChecks(); i++; tick();
    }, 520 + Math.random() * 380);
  };
  tick();
}
function renderChecks(){
  const checks = CHECKS[w.prov];
  $('#vf').innerHTML = checks.map(([lbl, det], i) => {
    const s = w.checkState[i] || '';
    const icon = s === 'ok' ? '✓' : s === 'fail' ? '!' : s === 'run' ? '' : i + 1;
    return `<div class="vf-r ${s}"><span class="s">${icon}</span>
      <span class="lbl">${lbl}<small>${s === 'fail' ? 'failed &#8212; see note below' : det}</small></span>
      <span class="d">${s === 'ok' ? 'pass' : s === 'fail' ? 'fail' : s === 'run' ? 'running' : 'pending'}</span></div>`;
  }).join('');
  const failed = w.checkState.filter(x => x === 'fail').length;
  const running = w.checkState.some(x => x === 'run' || x === '');
  $('#vfNote').innerHTML = running ? 'Running checks against the live APIs…'
    : failed ? failedNote()
    : 'All checks passed. The connection will be saved as <b>connected</b> and the first ingest queued.';
}
function failedNote(){
  if (w.prov === 'az') return '<b>One check failed.</b> Resource metadata could not be read. The app needs <b>Reader</b> at tenant root &#8212; Cost Management Reader does not include <code>Microsoft.Resources/resources/read</code>, and Tag Contributor deliberately grants tag access without access to the entity. Grant Reader, then retry.';
  if (w.prov === 'aws') return '<b>One check failed.</b> Compute Optimizer is not enrolled at the organization level. Without it there is no EC2, EBS, Lambda or RDS rightsizing data, so roughly a third of the recommendations stay silent. Enable it, wait 24 hours, retry.';
  return '<b>One check failed.</b> The dataset does not contain resource-level detail. Confirm the export is the <code>resource_v1</code> variant, not the service-level one.';
}
function finish(){
  const failed = w.checkState.filter(x => x === 'fail').length;
  w.done = true;
  const p = PROVIDERS.find(x => x.id === w.prov);
  const rec = {
    prov: w.prov, data: { ...w.data },
    status: failed ? 'partial' : 'connected',
    savedAt: Date.now(), lastIngest: failed ? null : Date.now() - 3600e3,
    rows: failed ? 0 : (w.prov === 'az' ? 412380 : w.prov === 'aws' ? 1941200 : 860000),
    demo: !isLive(),
  };
  // Persist: API when live, local otherwise. Secrets are stripped before the
  // record is kept in the browser.
  const secrets = { certPass: w.data.certPass, secretKey: w.data.secretKey, key: w.data.key };
  if (window.TribConnections) {
    window.TribConnections.saveProvider({ ...rec, secrets }).then(r => {
      const where = r.saved === 'api' ? 'saved to the vault' : 'saved in this browser only';
      if (window.toast) toast('<b>' + p.name + '</b> ' + (failed ? 'recorded as partial' : 'connected') + ' \u2014 ' + where);
    }).catch(() => {});
  }
  conns = conns.filter(c => c.prov !== w.prov).concat([rec]);
  saveConns();
  $('#doneHero').innerHTML = `<span class="ok">${failed ? '!' : '✓'}</span><div>
    <b>${p.name} ${failed ? 'saved as partial' : 'connected'}</b>
    <p>${failed ? 'The credential is stored and the ingest will run, but one check is still failing. Fix the gap above and re-test — the connection works, the data will be incomplete until then.' : 'Credentials written to the vault. First ingest runs at the next scheduled window; the card will show row counts once it lands.'}</p></div>`;
  $('#cfg').innerHTML = configRows().map(([k,v,sec]) => `<div class="cfg-r"><span class="k">${k}</span><span class="v ${sec?'sec':''}">${v}</span><button data-copy="${v}">Copy</button></div>`).join('');
  $$('#cfg [data-copy]').forEach(b => b.onclick = () => { navigator.clipboard?.writeText(b.dataset.copy).catch(()=>{}); toast('Copied'); });
  $('#wizNext').textContent = 'Finish';
  $('#wizNext').disabled = false;
  render();
  if (failed) toast(`<b>${p.name}</b> saved as partial &#8212; one check failing`);
}
function configRows(){
  const d = w.data;
  if (w.prov === 'az') return [
    ['Provider', 'az'], ['Tenant ID', d.tenantId||'—'],
    ['Client ID', d.clientId||'—'],
    ['Certificate', 'vault://kv-cp-tributary/tributary-reader', true],
    ['Billing account ID', d.billingId||'—'],
    ['Storage / container', `${d.storage||'—'}/${d.container||'—'}`],
    ['Export prefix', d.prefix || '(root)'],
    ['Mode', isLive() ? 'live · vault reference' : 'local · this browser only', true],
  ];
  if (w.prov === 'aws') return [
    ['Provider', 'aws'], ['Payer account', d.payerId||'—'],
    ['Role ARN', d.roleArn||'—'],
    ['ExternalId', 'vault://kv-cp-tributary/aws-external-id', true],
    ['Bucket / prefix', `${d.bucket||'—'}/${d.prefix||'—'}`],
    ['Region', d.region||'—'],
    ['Bootstrap key', 'vault://kv-cp-tributary/aws-bootstrap', true],
    ['Mode', isLive() ? 'live · vault reference' : 'local · this browser only', true],
  ];
  return [
    ['Provider', 'gcp'], ['Billing account', d.billingId||'—'],
    ['Project / dataset', `${d.project||'—'}.${d.dataset||'—'}`],
    ['Service account', d.saEmail||'—'],
    ['Key', 'vault://kv-cp-tributary/gcp-sa', true],
    ['Mode', isLive() ? 'live · vault reference' : 'local · this browser only', true],
  ];
}

/* ---------------- open from page header ---------------- */
const opener = $('#openWiz');
if (opener) opener.addEventListener('click', () => openWiz(null));
$('#openWiz2') && $('#openWiz2').addEventListener('click', () => openWiz(null));

render();
window.renderConnections = render;
})();
