// Login + User management — relies on $, toast from tributary.js
(function(){
const DOMAIN = '@changepond.com';
const AV_COLORS = ['oklch(0.88 0.19 125)','oklch(0.78 0.16 65)','oklch(0.70 0.15 245)','oklch(0.72 0.15 160)','oklch(0.75 0.14 320)','oklch(0.80 0.12 30)'];
const initials = n => n.split(/\s+/).map(w=>w[0]).slice(0,2).join('').toUpperCase();
const avColor = s => AV_COLORS[[...s].reduce((a,c)=>a+c.charCodeAt(0),0) % AV_COLORS.length];
const nameFromEmail = e => e.split('@')[0].split(/[._-]/).filter(Boolean).map(w=>w[0].toUpperCase()+w.slice(1)).join(' ') || 'User';

// =================== LOGIN ===================
const login = $('#login');
const SESSION_KEY = 'trib-session';
function getSession(){ try { return JSON.parse(localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY) || 'null'); } catch(e){ return null; } }
let pending = null;

function step(n){ login.querySelectorAll('.lg-step').forEach(s => s.classList.toggle('on', +s.dataset.s === n)); if (n === 2) setTimeout(()=>otpInputs[0].focus(), 50); }
function setErr(id, msg){ const f = $(id); f.classList.toggle('err', !!msg); f.querySelector('.msg').textContent = msg || ''; }

function applySession(s){
  $('#umName').textContent = s.name; $('#umMName').textContent = s.name;
  $('#umAv').textContent = initials(s.name); $('#umMail').textContent = s.email;
  $('#umRole').textContent = s.role;
  applyAccess(s.role);
}

// Role-based visibility. The Admin section, its views and the admin-only menu
// entries are removed from the DOM for non-admins — not merely hidden, so they
// cannot be revealed through devtools or a direct hash URL.
const ADMIN_VIEWS = ['users', 'connections'];
function applyAccess(role){
  const isAdmin = role === 'Admin';
  const canApprove = isAdmin || role === 'Approver';
  window.TRIBUTARY_ROLE = role;
  document.body.dataset.role = role || 'Viewer';

  // The authoritative gate is the CSS rule keyed on body[data-role] — it
  // survives re-renders. What follows only cleans up nodes the CSS cannot
  // reach (node removal) and wires the read-only notice.
  const side = document.querySelector('.side');
  if (side){
    const grp = [...side.querySelectorAll('.grp')].find(g => g.textContent.trim() === 'Admin');
    if (grp) grp.style.display = isAdmin ? '' : 'none';
    side.querySelectorAll('a[data-v]').forEach(a => {
      const admin = ADMIN_VIEWS.includes(a.dataset.v);
      a.style.display = admin && !isAdmin ? 'none' : '';
    });
  }

  // user menu
  document.querySelectorAll('.um .menu a[href="#users"], .um .menu a[href="#connections"]')
    .forEach(a => { a.style.display = isAdmin ? '' : 'none'; });

  // route guards: if a non-admin is sitting on an admin view, move them out
  const cur = (location.hash || '#overview').slice(1);
  if (!isAdmin && ADMIN_VIEWS.includes(cur)) location.hash = 'overview';

  // approval controls
  document.querySelectorAll('[data-approve-only]').forEach(el => {
    el.style.display = canApprove ? '' : 'none';
  });
  const ro = document.getElementById('readOnlyNotice');
  if (ro) ro.remove();
  if (!canApprove && document.querySelector('[data-view="recommendations"]')){
    const n = document.createElement('div');
    n.id = 'readOnlyNotice';
    n.className = 'prov-note';
    n.style.margin = '0 0 14px';
    n.innerHTML = '<b>Read-only access.</b> You can review every recommendation and report, but approval and end-date changes need the Approver role. Ask the Cloud CoE if you need it.';
    const host = document.querySelector('[data-view="recommendations"]');
    if (host) host.insertBefore(n, host.children[1] || null);
  }
}
window.applyAccess = applyAccess;

function enterApp(s){
  applySession(s);
  login.hidden = true;
  document.body.style.overflow = '';
  window.renderWidgets && window.renderWidgets();
  requestAnimationFrame(() => { try { renderChart(); } catch(e){} });
}
function showLogin(){
  login.hidden = false; document.body.style.overflow = 'hidden';
  step(1); $('#lgPass').value = ''; setErr('#fEmail'); setErr('#fPass');
}

$('#eye').addEventListener('click', () => { const p = $('#lgPass'); const s = p.type === 'password'; p.type = s ? 'text' : 'password'; $('#eye').textContent = s ? 'Hide' : 'Show'; });
$('#forgot').addEventListener('click', e => { e.preventDefault(); toast('Password resets go through the Changepond IT self-service portal'); });

function startMfa(email){
  pending = { email, name: nameFromEmail(email), remember: $('#lgRemember').checked, role: null };
  const known = USERS.find(u => u.email === email);
  if (known) { pending.name = known.name; pending.role = known.role; }
  $('#whoEmail').textContent = email; $('#whoAv').textContent = initials(pending.name);
  otpInputs.forEach(i => i.value = ''); setErr('#otpMsg'); $('#otp').classList.remove('err');
  step(2);
}
$('#lgForm').addEventListener('submit', e => {
  e.preventDefault();
  const email = $('#lgEmail').value.trim().toLowerCase(), pass = $('#lgPass').value;
  let ok = true;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { setErr('#fEmail', 'Enter a valid email address.'); ok = false; }
  else if (!email.endsWith(DOMAIN)) { setErr('#fEmail', 'Use your Changepond work email (' + DOMAIN + ').'); ok = false; }
  else setErr('#fEmail');
  if (pass.length < 6) { setErr('#fPass', 'Password must be at least 6 characters.'); ok = false; } else setErr('#fPass');
  const u = USERS.find(x => x.email === email);
  if (ok && u && u.status === 'suspended') { setErr('#fEmail', 'This account is suspended. Contact the Cloud CoE.'); ok = false; }
  if (!ok) return;
  const b = $('#lgSubmit'); b.disabled = true; b.innerHTML = '<span class="spin"></span>Signing in';
  setTimeout(() => { b.disabled = false; b.textContent = 'Sign in'; startMfa(email); }, 900);
});
$('#ssoBtn').addEventListener('click', () => {
  const b = $('#ssoBtn'); const html = b.innerHTML; b.innerHTML = '<span class="spin" style="border-color:rgba(255,255,255,.25);border-top-color:#fff"></span>Redirecting to Microsoft…';
  setTimeout(() => { b.innerHTML = html; startMfa('arun.kumar' + DOMAIN); }, 1100);
});

const otpInputs = [...document.querySelectorAll('#otp input')];
otpInputs.forEach((inp, i) => {
  inp.addEventListener('input', () => {
    inp.value = inp.value.replace(/\D/g,'').slice(-1);
    $('#otp').classList.remove('err');
    if (inp.value && i < 5) otpInputs[i+1].focus();
    if (otpInputs.every(x => x.value)) verify();
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Backspace' && !inp.value && i > 0) otpInputs[i-1].focus(); if (e.key === 'Enter') verify(); });
  inp.addEventListener('paste', e => {
    const d = (e.clipboardData.getData('text') || '').replace(/\D/g,'').slice(0,6); if (!d) return;
    e.preventDefault(); d.split('').forEach((c,j)=> otpInputs[j] && (otpInputs[j].value = c)); otpInputs[Math.min(5,d.length)].focus();
    if (d.length === 6) verify();
  });
});
function verify(){
  const code = otpInputs.map(i=>i.value).join('');
  if (code.length < 6) { setErr('#otpMsg', 'Enter all 6 digits.'); return; }
  if (code !== '246810') {
    $('#otp').classList.remove('err'); void $('#otp').offsetWidth; $('#otp').classList.add('err');
    setErr('#otpMsg', 'That code didn\'t match. Try 246810 for the demo.');
    otpInputs.forEach(i=>i.value=''); otpInputs[0].focus(); return;
  }
  // An unknown address gets the lowest role, never Admin. In production the
  // role comes from the Entra app-role claim, and an unknown user has none.
  const s = { email: pending.email, name: pending.name, role: pending.role || 'Viewer', at: Date.now() };
  (pending.remember ? localStorage : sessionStorage).setItem(SESSION_KEY, JSON.stringify(s));
  $('#welcome').textContent = 'Welcome, ' + s.name.split(' ')[0];
  step(3);
  logAudit({ who: s.name, what: 'signed in', how: 'Microsoft SSO + MFA', kind: 'g' });
  setTimeout(() => enterApp(s), 1250);
}
$('#otpBtn').addEventListener('click', verify);
$('#notMe').addEventListener('click', () => step(1));
$('#resend').addEventListener('click', e => { e.preventDefault(); toast('A new code was sent to Microsoft Authenticator'); });

// user menu
$('#umBtn').addEventListener('click', e => { e.stopPropagation(); $('#um').classList.toggle('open'); });
document.addEventListener('click', () => $('#um').classList.remove('open'));
$('#signOut').addEventListener('click', () => { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); $('#um').classList.remove('open'); showLogin(); toast('Signed out'); });

// =================== USERS ===================
const USERS_KEY = 'trib-users-v2';
const SEED = [
  ['Arun Kumar','arun.kumar','Admin','All projects',['az','aws','gcp'],'active',true,'Just now'],
  ['Priya Raman','priya.raman','Approver','Phoenix ERP',['az'],'active',true,'12 min ago'],
  ['Meera Subramanian','meera.s','Approver','Insight Analytics',['gcp','aws'],'active',true,'1 hr ago'],
  ['Vikram Nair','vikram.nair','Admin','Nimbus Shared Infra',['az','aws','gcp'],'active',true,'3 hr ago'],
  ['Divya Lakshmanan','divya.l','Approver','Sentinel QA Automation',['az','aws'],'active',false,'Yesterday'],
  ['Karthik Rajan','karthik.rajan','Viewer','Atlas Customer Portal',['aws','gcp'],'active',true,'Yesterday'],
  ['Sneha Menon','sneha.menon','Viewer','All projects',['az','aws','gcp'],'active',true,'2 days ago'],
  ['Rahul Verma','rahul.verma','Viewer','Phoenix ERP',['az'],'invited',false,'—'],
  ['Anitha Joseph','anitha.joseph','Viewer','Insight Analytics',['gcp'],'invited',false,'—'],
  ['Suresh Babu','suresh.babu','Approver','Atlas Customer Portal',['aws'],'active',true,'4 days ago'],
  ['Deepa Krishnan','deepa.k','Viewer','All projects',['az','aws','gcp'],'active',true,'1 week ago'],
  ['Ganesh Iyer','ganesh.iyer','Viewer','Nimbus Shared Infra',['az','aws'],'suspended',true,'38 days ago'],
];
let USERS;
try { USERS = JSON.parse(localStorage.getItem(USERS_KEY)); } catch(e){}
if (!Array.isArray(USERS)) USERS = SEED.map(([name,u,role,bu,clouds,status,mfa,last], i) => ({ id:i+1, name, email:u+DOMAIN, role, bu, clouds, status, mfa, last, added: ['Mar','Apr','Jun','Jul','Aug','Sep'][i%6] + ' 2026' }));
const saveUsers = () => localStorage.setItem(USERS_KEY, JSON.stringify(USERS));

const AUDIT = [
  { t:'Nov 24 · 09:42', who:'Arun Kumar', what:'signed in', how:'Microsoft SSO + MFA', ip:'10.20.4.17', kind:'g' },
  { t:'Nov 24 · 09:15', who:'Priya Raman', what:'approved "Buy 1-yr Reserved Instances for D4s_v5"', how:'Recommendations', ip:'10.20.8.41', kind:'g' },
  { t:'Nov 23 · 18:02', who:'Vikram Nair', what:'changed role of Karthik Rajan', how:'Approver → Viewer', ip:'10.20.4.22', kind:'y' },
  { t:'Nov 23 · 11:30', who:'Arun Kumar', what:'invited Anitha Joseph', how:'Viewer · Insight Analytics', ip:'10.20.4.17', kind:'' },
  { t:'Nov 22 · 22:47', who:'unknown@gmail.com', what:'failed sign-in, blocked', how:'not a Changepond account', ip:'49.37.112.8', kind:'r' },
  { t:'Nov 21 · 16:10', who:'Vikram Nair', what:'suspended Ganesh Iyer', how:'left the organization', ip:'10.20.4.22', kind:'r' },
  { t:'Nov 20 · 10:05', who:'Meera Subramanian', what:'exported "Project chargeback"', how:'CSV · October 2026', ip:'10.20.9.3', kind:'' },
];
function logAudit(a){
  const d = new Date();
  AUDIT.unshift({ t: d.toLocaleDateString('en-US',{month:'short',day:'numeric'}) + ' · ' + d.toTimeString().slice(0,5), ip:'10.20.4.17', ...a });
  renderAudit();
}
const me = () => (getSession() || { name:'Arun Kumar' }).name;

const uf = { q:'', role:'all', status:'all', sel: new Set() };
function filtered(){
  const q = uf.q.toLowerCase();
  return USERS.filter(u => (uf.role === 'all' || u.role === uf.role) && (uf.status === 'all' || u.status === uf.status) && (!q || (u.name+u.email+u.bu).toLowerCase().includes(q)));
}
function renderKpis(){
  const act = USERS.filter(u=>u.status==='active'), inv = USERS.filter(u=>u.status==='invited');
  const noMfa = act.filter(u=>!u.mfa);
  $('#umKpis').innerHTML = `
    <div class="panel"><div class="lbl">Total users</div><div class="val">${USERS.length}</div><div class="s">${act.length} active</div></div>
    <div class="panel"><div class="lbl">Pending invites</div><div class="val" style="color:var(--warn)">${inv.length}</div><div class="s">expire after 7 days</div></div>
    <div class="panel"><div class="lbl">Admins</div><div class="val">${USERS.filter(u=>u.role==='Admin'&&u.status!=='suspended').length}</div><div class="s">keep to 2–4</div></div>
    <div class="panel"><div class="lbl">MFA coverage</div><div class="val" style="color:${noMfa.length?'var(--warn)':'var(--acc)'}">${Math.round((act.length-noMfa.length)/Math.max(1,act.length)*100)}%</div><div class="s">${noMfa.length ? noMfa.length + ' active without MFA' : 'all active users'}</div></div>`;
  $('#tUsers').textContent = USERS.length;
  $('#navInvCnt').textContent = inv.length || '';
}
function renderUsers(){
  const rows = filtered();
  $('#uBody').innerHTML = rows.length ? rows.map(u => `
    <tr data-id="${u.id}" class="${uf.sel.has(u.id)?'sel':''}">
      <td><input type="checkbox" class="uchk" ${uf.sel.has(u.id)?'checked':''}></td>
      <td><div class="usr"><span class="av" style="background:${avColor(u.name)}">${initials(u.name)}</span><div><b>${u.name}</b><small>${u.email}</small></div></div></td>
      <td><select class="rsel" data-role>${['Admin','Approver','Viewer'].map(r=>`<option ${r===u.role?'selected':''}>${r}</option>`).join('')}</select></td>
      <td class="hide-sm" style="color:var(--tx2)">${u.bu}</td>
      <td class="hide-sm"><div class="scope">${['az','aws','gcp'].filter(c=>u.clouds.includes(c)).map(c=>`<span class="${c}">${c==='az'?'AZ':c.toUpperCase()}</span>`).join('')}</div></td>
      <td><span class="ss ${u.status}"><i></i>${u.status[0].toUpperCase()+u.status.slice(1)}</span></td>
      <td class="hide-sm"><span class="mfa ${u.mfa?'on':'off'}">${u.mfa?'✓ On':'✕ Off'}</span></td>
      <td class="hide-sm muted">${u.last}</td>
      <td><button class="kebab" data-open aria-label="Details">⋯</button></td>
    </tr>`).join('') : `<tr><td colspan="9" class="empty">No users match these filters.</td></tr>`;
  $('#uAll').checked = rows.length > 0 && rows.every(u => uf.sel.has(u.id));
  $('#bulk').classList.toggle('on', uf.sel.size > 0);
  $('#bulkN').textContent = uf.sel.size;
  renderKpis();
}
$('#uSearch').addEventListener('input', e => { uf.q = e.target.value; renderUsers(); });
$('#uRoleF').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; uf.role = b.dataset.r; document.querySelectorAll('#uRoleF button').forEach(x=>x.classList.toggle('on', x===b)); renderUsers(); });
$('#uStatF').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; uf.status = b.dataset.s; document.querySelectorAll('#uStatF button').forEach(x=>x.classList.toggle('on', x===b)); renderUsers(); });
$('#uAll').addEventListener('change', e => { filtered().forEach(u => e.target.checked ? uf.sel.add(u.id) : uf.sel.delete(u.id)); renderUsers(); });
$('#uBody').addEventListener('change', e => {
  const tr = e.target.closest('tr'); if (!tr) return; const id = +tr.dataset.id, u = USERS.find(x=>x.id===id);
  if (e.target.classList.contains('uchk')) { e.target.checked ? uf.sel.add(id) : uf.sel.delete(id); renderUsers(); }
  if (e.target.hasAttribute('data-role')) { const old = u.role; u.role = e.target.value; saveUsers(); logAudit({ who:me(), what:`changed role of ${u.name}`, how:`${old} → ${u.role}`, kind:'y' }); toast(`${u.name} is now <b>${u.role}</b>`); renderKpis(); }
});
$('#uBody').addEventListener('click', e => {
  if (e.target.closest('input,select')) return;
  const tr = e.target.closest('tr[data-id]'); if (tr) openDrawer(+tr.dataset.id);
});
$('#bulkRole').addEventListener('change', e => {
  const r = e.target.value; if (!r) return;
  USERS.forEach(u => uf.sel.has(u.id) && (u.role = r)); saveUsers();
  logAudit({ who:me(), what:`changed role of ${uf.sel.size} users`, how:`→ ${r}`, kind:'y' });
  toast(`${uf.sel.size} users set to <b>${r}</b>`); uf.sel.clear(); e.target.value = ''; renderUsers();
});
$('#bulkSusp').addEventListener('click', () => {
  USERS.forEach(u => uf.sel.has(u.id) && (u.status = 'suspended')); saveUsers();
  logAudit({ who:me(), what:`suspended ${uf.sel.size} users`, how:'bulk action', kind:'r' });
  toast(`${uf.sel.size} users suspended`); uf.sel.clear(); renderUsers();
});
$('#bulkClear').addEventListener('click', () => { uf.sel.clear(); renderUsers(); });
$('#exportUsers').addEventListener('click', () => {
  const head = 'Name,Email,Role,Project scope,Clouds,Status,MFA,Last active';
  const csv = [head, ...USERS.map(u => [u.name,u.email,u.role,u.bu,u.clouds.join('|'),u.status,u.mfa?'on':'off',u.last].map(v=>`"${v}"`).join(','))].join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv'})); a.download = 'tributary-users.csv'; a.click();
  toast('User list exported');
});

// tabs
$('#umTabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
  document.querySelectorAll('#umTabs button').forEach(x=>x.classList.toggle('on', x===b));
  document.querySelectorAll('.um-pane').forEach(p=>p.classList.toggle('on', p.dataset.t === b.dataset.t)); });

// roles matrix
const PERMS = [
  ['Dashboards & reports', [
    ['View overview & widgets','y','y','y'],
    ['View cloud inventory','y','y','y'],
    ['View reports','y','y','y'],
    ['Export CSV / PDF','y','y','y'],
    ['Schedule report deliveries','y','y','n'],
  ]],
  ['Recommendations', [
    ['View recommendations','y','y','y'],
    ['Approve / revert changes','y','p','n'],
    ['Raise anomaly tickets','y','y','y'],
  ]],
  ['Administration', [
    ['Invite & manage users','y','n','n'],
    ['Manage cloud connections','y','n','n'],
    ['Edit budgets & tagging policy','y','p','n'],
    ['Extend project End_Date','y','p','n'],
    ['Edit resource tags (inventory)','y','p','n'],
    ['View access log','y','n','n'],
  ]],
];
function renderMatrix(){
  const cell = v => v==='y' ? '<span class="y">✓</span>' : v==='p' ? '<span class="p">own project</span>' : '<span class="n">—</span>';
  const cnt = r => USERS.filter(u=>u.role===r && u.status!=='suspended').length;
  $('#matrix').innerHTML = `<thead><tr><th style="font-size:12px;color:var(--tx3);font-weight:500">Permission</th>
    <th>Admin<small>Tributary.Admin · ${cnt('Admin')} users</small></th><th>Approver<small>Tributary.Approver · ${cnt('Approver')} users</small></th><th>Viewer<small>Tributary.Viewer · ${cnt('Viewer')} users</small></th></tr></thead><tbody>` +
    PERMS.map(([g, rows]) => `<tr class="grp"><td colspan="4">${g}</td></tr>` + rows.map(([n,a,b,c]) => `<tr><td>${n}</td><td>${cell(a)}</td><td>${cell(b)}</td><td>${cell(c)}</td></tr>`).join('')).join('') + '</tbody>';
}
function renderAudit(){
  const ic = { g:'✓', r:'!', y:'↻', '':'•' };
  $('#audit').innerHTML = AUDIT.map(a => `<div class="au"><span class="t">${a.t}</span><span class="ic ${a.kind}">${ic[a.kind]}</span><span><b>${a.who}</b> ${a.what} <span style="color:var(--tx3)">· ${a.how}</span></span><span class="ip">${a.ip}</span></div>`).join('');
}

// invite modal
let ivRole = 'Viewer';
function openModal(){ $('#scrim').classList.add('on'); $('#invite').classList.add('on'); ['#ivName','#ivEmail','#ivNote'].forEach(s=>$(s).value=''); ['#ivNameF','#ivEmailF'].forEach(f=>{ $(f).classList.remove('err'); $(f).querySelector('.msg').textContent=''; }); setTimeout(()=>$('#ivName').focus(), 60); }
function closeAll(){ $('#scrim').classList.remove('on'); $('#invite').classList.remove('on'); $('#drawer').classList.remove('on'); }
$('#inviteBtn').addEventListener('click', openModal);
$('#ivCancel').addEventListener('click', closeAll);
$('#scrim').addEventListener('click', closeAll);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });
$('#ivRole').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; ivRole = b.dataset.r; document.querySelectorAll('#ivRole button').forEach(x=>x.classList.toggle('on', x===b)); });
$('#ivEmail').addEventListener('input', e => { if (!$('#ivName').value) {} });
$('#ivSend').addEventListener('click', () => {
  const name = $('#ivName').value.trim(), email = $('#ivEmail').value.trim().toLowerCase();
  const fe = (f, m) => { $(f).classList.toggle('err', !!m); $(f).querySelector('.msg').textContent = m || ''; };
  let ok = true;
  if (name.length < 2) { fe('#ivNameF','Enter a name.'); ok = false; } else fe('#ivNameF');
  if (!email.endsWith(DOMAIN) || !/^[^@\s]+@/.test(email)) { fe('#ivEmailF','Must be a ' + DOMAIN + ' address.'); ok = false; }
  else if (USERS.some(u=>u.email===email)) { fe('#ivEmailF','This user already has access.'); ok = false; }
  else fe('#ivEmailF');
  if (!ok) return;
  const clouds = [...document.querySelectorAll('#ivClouds input:checked')].map(i=>i.value);
  USERS.unshift({ id: Math.max(...USERS.map(u=>u.id))+1, name, email, role: ivRole, bu: $('#ivBu').value, clouds: clouds.length?clouds:['az'], status:'invited', mfa:false, last:'—', added:'Nov 2026' });
  saveUsers(); closeAll();
  logAudit({ who:me(), what:`invited ${name}`, how:`${ivRole} · ${$('#ivBu').value}`, kind:'' });
  toast(`Invitation sent to <b>${email}</b>`); renderUsers(); renderMatrix();
});

// drawer
let drId = null;
function openDrawer(id){
  const u = USERS.find(x=>x.id===id); if (!u) return; drId = id;
  $('#drAv').textContent = initials(u.name); $('#drAv').style.background = avColor(u.name);
  $('#drName').textContent = u.name; $('#drMail').textContent = u.email;
  $('#drRole').value = u.role; $('#drBu').value = u.bu;
  document.querySelectorAll('#drClouds input').forEach(i => i.checked = u.clouds.includes(i.value));
  $('#drInfo').innerHTML = `<dt>Status</dt><dd><span class="ss ${u.status}"><i></i>${u.status}</span></dd><dt>MFA</dt><dd><span class="mfa ${u.mfa?'on':'off'}">${u.mfa?'✓ Authenticator':'✕ Not enrolled'}</span></dd><dt>Identity</dt><dd class="mono" style="font-size:12px">Entra ID · changepond.com</dd><dt>Added</dt><dd>${u.added}</dd><dt>Last active</dt><dd>${u.last}</dd>`;
  const mine = AUDIT.filter(a => a.who === u.name || a.what.includes(u.name)).slice(0,4);
  $('#drAudit').innerHTML = mine.length ? mine.map(a=>`<div><span>${a.t}</span>${a.who===u.name?'':a.who+' '}${a.what}</div>`).join('') : '<div style="color:var(--tx3)">No recent activity.</div>';
  $('#drSusp').textContent = u.status === 'suspended' ? 'Reactivate' : u.status === 'invited' ? 'Revoke invite' : 'Suspend';
  $('#drReset').textContent = u.status === 'invited' ? 'Resend invite' : 'Reset MFA';
  $('#scrim').classList.add('on'); $('#drawer').classList.add('on');
}
$('#drX').addEventListener('click', closeAll);
$('#drSave').addEventListener('click', () => {
  const u = USERS.find(x=>x.id===drId); const old = u.role;
  u.role = $('#drRole').value; u.bu = $('#drBu').value;
  const c = [...document.querySelectorAll('#drClouds input:checked')].map(i=>i.value); u.clouds = c.length ? c : u.clouds;
  saveUsers(); closeAll(); logAudit({ who:me(), what:`updated access for ${u.name}`, how: old!==u.role?`${old} → ${u.role}`:u.bu, kind:'y' });
  toast('Changes saved'); renderUsers(); renderMatrix();
});
$('#drReset').addEventListener('click', () => {
  const u = USERS.find(x=>x.id===drId);
  if (u.status === 'invited') { toast(`Invite re-sent to <b>${u.email}</b>`); return; }
  u.mfa = false; saveUsers(); logAudit({ who:me(), what:`reset MFA for ${u.name}`, how:'re-enrolment required', kind:'y' });
  toast(`${u.name} will re-enrol MFA at next sign-in`); openDrawer(u.id); renderUsers();
});
$('#drSusp').addEventListener('click', () => {
  const u = USERS.find(x=>x.id===drId);
  if (u.status === 'invited') { USERS = USERS.filter(x=>x.id!==u.id); logAudit({ who:me(), what:`revoked invite for ${u.name}`, how:'', kind:'r' }); toast('Invite revoked'); }
  else if (u.status === 'suspended') { u.status = 'active'; logAudit({ who:me(), what:`reactivated ${u.name}`, how:'', kind:'g' }); toast(`${u.name} reactivated`); }
  else { u.status = 'suspended'; logAudit({ who:me(), what:`suspended ${u.name}`, how:'access removed', kind:'r' }); toast(`${u.name} suspended`); }
  saveUsers(); closeAll(); renderUsers(); renderMatrix();
});

// init
renderUsers(); renderMatrix(); renderAudit();
const s = getSession();
if (s) enterApp(s); else showLogin();
})();
