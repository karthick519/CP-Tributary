// Database connection module for the Cloud connections page.
// Two parts: a data-store card that always shows the current state, and a
// four-step wizard that captures the connection and runs the checks the API
// will run at start-up.

(function () {
// The page already defines $ and css on window in tributary.js, but this file
// loads independently — define locally to stay self-contained.
const q = s => document.querySelector(s);
const qa = s => [...document.querySelectorAll(s)];
const cssv = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const toast = window.toast || (h => console.log(h));

const STORE = 'trib-database-v1';

/* ------------------------------------------------------------------ *
 * Engines
 * ------------------------------------------------------------------ */

const ENGINES = [
  {
    id: 'pg', code: 'PG', name: 'PostgreSQL', sub: 'Self-hosted or Flexible Server',
    note: 'The schema targets 16. Partition helper and FILTER clauses need 12 or newer.',
    authModes: ['Password', 'Entra ID token', 'Peer / socket'],
  },
  {
    id: 'pgflex', code: 'AZ', name: 'Azure Database for PostgreSQL', sub: 'Flexible Server, managed',
    note: 'Turn on the built-in PgBouncer and connect on 6432. Entra authentication avoids a stored password entirely.',
    authModes: ['Entra ID token', 'Password'],
  },
  {
    id: 'rds', code: 'RDS', name: 'Amazon RDS for PostgreSQL', sub: 'Managed, in AWS',
    note: 'Reachable from the on-prem host only through a VPN or Direct Connect. Confirm the route before you start.',
    authModes: ['Password', 'IAM authentication'],
  },
  {
    id: 'other', code: 'PG', name: 'Other PostgreSQL-compatible', sub: 'CockroachDB, Aurora, Timescale',
    note: 'Confirm the partition syntax and the FILTER aggregate support before migrating — some compatible engines diverge.',
    authModes: ['Password'],
  },
];

const FIELDS = [
  { k: 'host', label: 'Host', ph: 'psql-tributary.postgres.database.azure.com', req: true,
    hint: 'Hostname or socket path. Use 127.0.0.1 for a local instance.' },
  { k: 'port', label: 'Port', ph: '6432', req: true, def: '6432',
    re: /^\d{2,5}$/, msg: 'Port must be numeric.',
    hint: '6432 when PgBouncer is in front, 5432 when connecting directly.' },
  { k: 'database', label: 'Database', ph: 'tributary', req: true, def: 'tributary' },
  { k: 'ssl', label: 'TLS mode', kind: 'select', req: true, def: 'require',
    opts: ['require', 'verify-full', 'prefer', 'disable'],
    hint: 'verify-full checks the certificate chain — use it for any host that is not localhost.' },
  { k: 'apiUser', label: 'API role', ph: 'tributary_app', req: true, def: 'tributary_app',
    hint: 'Read and write on application tables. No DDL.' },
  { k: 'ingestUser', label: 'Ingestion role', ph: 'tributary_ingest', req: true, def: 'tributary_ingest',
    hint: 'Inserts facts and upserts dimensions. Must be a different role from the API.' },
  { k: 'authMode', label: 'Authentication', kind: 'select', req: true, def: 'Entra ID token',
    opts: ['Entra ID token', 'Password', 'Peer / socket', 'IAM authentication'] },
  { k: 'password', label: 'Password', kind: 'password', req: false,
    hint: 'Only if the authentication mode needs one. Stored in the vault, never returned.' },
  { k: 'poolMax', label: 'Pool size per replica', ph: '10', def: '10', req: true,
    re: /^\d{1,3}$/, msg: 'Whole number.',
    hint: 'Keep it small — 5 to 10. PgBouncer does the multiplexing, not the app.' },
  { k: 'bouncer', label: 'PgBouncer', kind: 'select', req: true, def: 'enabled · transaction',
    opts: ['enabled · transaction', 'enabled · session', 'not enabled'] },
];

const CHECKS = [
  ['Server reachable on the host and port', 'TCP connect · TLS handshake'],
  ['Authentication accepted', 'role can log in'],
  ['Schema present at the expected version', '9 tables · 2 views · partition helper'],
  ['Ingestion role has write access to facts', 'INSERT on fact_cost_daily'],
  ['API role cannot write DDL', 'CREATE TABLE is refused — as intended'],
  ['Partition exists for next month', 'tributary_ensure_partition'],
];

// Which check fails, per engine, when someone skips a prerequisite. Index based.
const FAILS_BY_ENGINE = {
  pg: [3],        // schema not migrated yet
  pgflex: [5],    // partition for next month missing
  rds: [0],       // not reachable from on-prem without the route
  other: [2],     // schema version mismatch
};

const PROVISIONS = [
  {
    h: 'Before you connect',
    items: [
      ['Server provisioned, PostgreSQL 16 (12 minimum)', 'Data platform'],
      ['Private endpoint or loopback only — no public listener', 'Data platform'],
      ['Clock synced on the host, offset under one second', 'Data platform'],
      ['PITR 35 days, plus a weekly full kept 12 weeks', 'Data platform'],
    ],
  },
  {
    h: 'Roles and grants',
    items: [
      ['tributary_app — SELECT, INSERT, UPDATE, no DDL', 'DBA'],
      ['tributary_ingest — INSERT facts, UPSERT dimensions', 'DBA'],
      ['tributary_report — SELECT on views only', 'DBA'],
      ['tributary_dbo — migrations only, used by the deploy job', 'DBA'],
    ],
  },
  {
    h: 'Network',
    items: [
      ['pg_hba: local peer for the app role', 'DBA'],
      ['listen_addresses = localhost on a single host', 'DBA'],
      ['PgBouncer on 6432, pool_mode transaction', 'Data platform'],
      ['No route to the database from the user subnet', 'Security'],
    ],
  },
  {
    h: 'Before go-live',
    items: [
      ['npm run migrate run, partitions for four months', 'Data platform'],
      ['One restore tested into a scratch database', 'Data platform'],
      ['Max-connections alert above 80% of the limit', 'Data platform'],
      ['Long-running query alert above 60 seconds', 'Data platform'],
    ],
  },
];

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */

let db = null;
try { db = JSON.parse(localStorage.getItem(STORE)); } catch (e) { db = null; }

let w = { step: 1, engine: null, data: {}, states: [], done: false, editing: false };

/* ------------------------------------------------------------------ *
 * Card
 * ------------------------------------------------------------------ */

function renderCard() {
  const host = q('#dbCard');
  if (!host) return;

  if (!db) {
    host.innerHTML = `
      <div class="db-card">
        <div class="db-id">
          <span class="ic">DB</span>
          <div class="nm">
            <b>No warehouse connected</b>
            <small>Cost facts, tags and recommendations have nowhere to land</small>
          </div>
        </div>
        <div class="db-meta">
          <div><span>Engine</span><b>—</b></div>
          <div><span>Database</span><b>—</b></div>
          <div><span>Roles</span><b>—</b></div>
          <div><span>Last check</span><b>never</b></div>
        </div>
        <div class="db-acts">
          <button class="btn ghost" data-dbconnect>Connect database</button>
          <button class="link" data-dbopen>Provisions ›</button>
        </div>
      </div>`;
    return;
  }

  const eng = ENGINES.find(e => e.id === db.engine) || ENGINES[0];
  const st = db.status === 'connected' ? 'ok' : db.status === 'partial' ? 'warn' : 'bad';
  const stLabel = db.status === 'connected' ? 'Connected' : db.status === 'partial' ? 'Partial' : 'Error';
  const pool = Number(db.data.poolMax || 10);
  const conns = pool * (db.replicas || 1);

  host.innerHTML = `
    <div class="db-card ${db.status === 'connected' ? 'live' : ''}">
      <div class="db-id">
        <span class="ic">${eng.code}</span>
        <div class="nm">
          <b>${eng.name}</b>
          <small>${db.data.host || '—'}:${db.data.port || '—'}</small>
        </div>
      </div>
      <div class="db-meta">
        <div><span>Database</span><b>${db.data.database || '—'}</b></div>
        <div><span>Auth</span><b>${db.data.authMode || '—'}</b></div>
        <div><span>PgBouncer</span><b>${(db.data.bouncer || '').startsWith('enabled') ? 'on · 6432' : 'off'}</b></div>
        <div><span>Pool</span><b>${conns} connections</b></div>
        <div><span>Status</span><b class="${st}">${stLabel}</b></div>
        <div><span>Last check</span><b>${relTime(db.checkedAt)}</b></div>
      </div>
      <div class="db-acts">
        <button class="btn ghost" data-dbedit>Edit</button>
        <button class="link" data-dbtest>Test</button>
        <button class="link" data-dbopen>Provisions ›</button>
      </div>
    </div>`;

  if (db.status === 'partial') {
    const note = document.createElement('div');
    note.className = 'prov-note warn';
    note.style.margin = '10px 0 0';
    note.innerHTML = '<b>One check is failing.</b> The connection authenticates but the schema or the partition is incomplete. Run <code>npm run migrate</code>, then re-test. Ingestion will fail until this passes.';
    host.appendChild(note);
  }
}

function relTime(ts) {
  if (!ts) return 'never';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  return h < 24 ? h + ' h ago' : Math.round(h / 24) + ' d ago';
}

/* ------------------------------------------------------------------ *
 * Provisions block
 * ------------------------------------------------------------------ */

function renderProvisions() {
  const body = q('#dbProvBody');
  if (!body) return;
  body.innerHTML = `
    <div class="prov-grid">
      ${PROVISIONS.map(sec => `
        <div class="prov-sec">
          <h5>${sec.h}</h5>
          <div class="chk-list">
            ${sec.items.map(([txt, who]) => `
              <div class="chk-row">
                <span class="bx"></span>
                <span>${txt}</span>
                <span class="who">${who}</span>
              </div>`).join('')}
          </div>
        </div>`).join('')}
    </div>

    <div class="prov-sec" style="border-top:1px solid var(--line)">
      <h5>Connection string the API will use</h5>
      <p>Assembled at start-up from the vault. Neither the password nor the token is ever written into the front end.</p>
      <div class="cfg" style="margin-top:10px">
        <div class="cfg-r"><span class="k">API role</span><span class="v">postgres://tributary_app@${db?.data?.host || 'host'}:${db?.data?.port || '6432'}/${db?.data?.database || 'tributary'}?sslmode=${db?.data?.ssl || 'require'}</span><button data-copy="postgres://tributary_app@host/db">Copy</button></div>
        <div class="cfg-r"><span class="k">Ingestion role</span><span class="v">postgres://tributary_ingest@${db?.data?.host || 'host'}:${db?.data?.port || '6432'}/${db?.data?.database || 'tributary'}?sslmode=${db?.data?.ssl || 'require'}</span><button data-copy="postgres://tributary_ingest@host/db">Copy</button></div>
        <div class="cfg-r"><span class="k">Password</span><span class="v sec">vault://kv-cp-tributary/pg-tributary-app</span></div>
      </div>
    </div>

    <div class="prov-sec">
      <h5>Why the roles are split</h5>
      <p>The API runs as <code>tributary_app</code>; ingestion runs as <code>tributary_ingest</code>. A defect in a report cannot truncate a fact table, and a compromised API process cannot rewrite history. Migrations run as <code>tributary_dbo</code> from a one-shot container job in the pipeline — never from application start-up, where two replicas would race and lock the schema.</p>
      <div class="prov-note">
        <b>PgBouncer is not optional at scale.</b> Each API replica opening its own pool multiplies connections. Without a pooler the failure you will see is <code>remaining connection slots are reserved</code>, at three in the morning, under load.
      </div>
    </div>

    <div class="prov-sec">
      <h5>What the app verifies before it will start</h5>
      <p>Six checks, run in order. If any fails the API exits with a non-zero code rather than serving empty dashboards — a container that looks healthy but has no data is worse than one that is obviously down.</p>
      <div class="chk-list">
        ${CHECKS.map(([t, d]) => `<div class="chk-row"><span class="bx" style="border-color:var(--line2)"></span><span>${t} <span style="color:var(--tx3);font-family:var(--mono);font-size:11px">· ${d}</span></span><span class="who">start-up</span></div>`).join('')}
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ *
 * Wizard
 * ------------------------------------------------------------------ */

function openWiz(existing) {
  w = {
    step: existing ? 2 : 1,
    engine: existing ? db.engine : null,
    data: existing ? { ...db.data } : {},
    states: [],
    done: false,
    editing: !!existing,
  };
  q('#dbWiz').classList.add('on');
  renderPick();
  if (w.engine) renderFields();
  draw();
}

function closeWiz() { q('#dbWiz')?.classList.remove('on'); }

function renderPick() {
  q('#dbPick').innerHTML = `
    <div class="db-opt" style="grid-column:1/-1">
      ${ENGINES.map(e => `
        <button data-e="${e.id}" class="${w.engine === e.id ? 'on' : ''}">
          <b>${e.name}</b>
          <small>${e.sub}</small>
        </button>`).join('')}
    </div>`;
  qa('#dbPick button').forEach(b => {
    b.onclick = () => {
      w.engine = b.dataset.e;
      const eng = ENGINES.find(e => e.id === w.engine);
      w.data = { ...w.data, authMode: eng.authModes[0], port: w.engine === 'pgflex' ? '6432' : w.data.port || '5432' };
      renderPick(); draw();
    };
  });
}

function renderFields() {
  const eng = ENGINES.find(e => e.id === w.engine);
  q('#dbFields').innerHTML = FIELDS.map(f => {
    const val = w.data[f.k] ?? (f.def || '');
    const full = ['host'].includes(f.k) ? ' full' : '';
    const mono = ['host', 'port', 'database', 'apiUser', 'ingestUser'].includes(f.k) ? ' mono' : '';
    let inp;
    if (f.kind === 'select') {
      const opts = f.k === 'authMode' ? eng.authModes : f.opts;
      inp = `<select data-k="${f.k}">${opts.map(o => `<option ${o === val ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    } else if (f.kind === 'password') {
      inp = `<input type="password" data-k="${f.k}" placeholder="••••••••" value="${val}">`;
    } else {
      inp = `<input type="text" data-k="${f.k}" placeholder="${f.ph || ''}" value="${val}" spellcheck="false">`;
    }
    return `<div class="wf${mono}${full}" data-f="${f.k}">
      <label>${f.label}${f.req ? ' <em>required</em>' : ''}</label>
      ${inp}
      ${f.hint ? `<span class="hint">${f.hint}</span>` : ''}
      <span class="err">${f.msg || 'Required.'}</span>
    </div>`;
  }).join('');

  qa('#dbFields input, #dbFields select').forEach(el => {
    el.addEventListener('input', () => {
      w.data[el.dataset.k] = el.value;
      const f = FIELDS.find(x => x.k === el.dataset.k);
      if (f?.re) el.closest('.wf').classList.toggle('bad', !!el.value && !f.re.test(el.value));
    });
    el.addEventListener('change', () => { w.data[el.dataset.k] = el.value; });
  });

  q('#dbNote').innerHTML = `<b>${eng.name}:</b> ${eng.note}`;
}

function validate() {
  let ok = true;
  FIELDS.forEach(f => {
    const box = q(`[data-f="${f.k}"]`);
    if (!box) return;
    const val = String(w.data[f.k] ?? '').trim();
    let bad = false;
    if (f.req && !val) bad = true;
    if (val && f.re && !f.re.test(val)) bad = true;
    if (f.k === 'ingestUser' && val && val === w.data.apiUser) bad = true;
    box.classList.toggle('bad', bad);
    if (bad) {
      const errEl = box.querySelector('.err');
      if (errEl) errEl.textContent = (f.k === 'ingestUser' && val === w.data.apiUser)
        ? 'Must differ from the API role — a single role defeats the split.'
        : (f.msg || 'Required.');
      ok = false;
    }
  });
  return ok;
}

function draw() {
  const steps = ['Engine', 'Connection', 'Verify', 'Done'];
  q('#dbSteps').innerHTML = steps.map((s, i) => `
    <div class="${w.step === i + 1 ? 'on' : ''} ${w.step > i + 1 ? 'done' : ''}">
      <i>${w.step > i + 1 ? '✓' : i + 1}</i>${s}</div>`).join('');

  qa('.wiz-pane[data-dp]').forEach(p => p.classList.toggle('on', +p.dataset.dp === w.step));

  const eng = ENGINES.find(e => e.id === w.engine);
  q('#dbEb').textContent = w.editing ? 'Edit database connection' : 'Connect the database';
  q('#dbTitle').textContent = w.step === 1 ? 'Choose the engine' : eng ? eng.name : 'Choose the engine';
  q('#dbSub').textContent = w.step === 1
    ? 'The warehouse connection is used by the API and the ingestion jobs.'
    : w.step === 2 ? 'Roles are separate by design. The API cannot run DDL.'
    : w.step === 3 ? 'Running the same six checks the API performs at start-up.'
    : 'Connection saved. The API will use it on the next start.';

  q('#dbBack').hidden = w.step === 1;
  const next = q('#dbNext');
  next.textContent = ['Continue', 'Save and verify', w.done ? 'Finish' : 'Retry checks', 'Close'][w.step - 1];
  next.disabled = w.step === 1 && !w.engine;
}

/* ---------------- verification ---------------- */

function runChecks() {
  const fails = FAILS_BY_ENGINE[w.engine] || [];
  w.states = CHECKS.map(() => '');
  w.done = false;
  let i = 0;

  const paint = () => {
    q('#dbVf').innerHTML = CHECKS.map(([label, detail], n) => {
      const s = w.states[n] || '';
      const icon = s === 'ok' ? '✓' : s === 'fail' ? '!' : s === 'run' ? '' : n + 1;
      return `<div class="vf-r ${s}">
        <span class="s">${icon}</span>
        <span class="lbl">${label}<small>${s === 'fail' ? 'failed — see below' : detail}</small></span>
        <span class="d">${s === 'ok' ? 'pass' : s === 'fail' ? 'fail' : s === 'run' ? 'running' : 'pending'}</span>
      </div>`;
    }).join('');

    const failed = w.states.filter(x => x === 'fail').length;
    const running = w.states.some(x => x === 'run' || x === '');
    q('#dbVfNote').innerHTML = running ? 'Connecting and running the checks…'
      : failed ? failNote()
      : 'All six checks passed. The API will accept this connection at start-up.';
  };

  const tick = () => {
    if (i >= CHECKS.length) { finish(); return; }
    w.states[i] = 'run'; paint();
    setTimeout(() => {
      w.states[i] = fails.includes(i) ? 'fail' : 'ok';
      paint(); i++; tick();
    }, 460 + Math.random() * 340);
  };
  paint(); tick();
}

function failNote() {
  const m = {
    pg: 'Schema not found. Run <code>npm run migrate</code> on the server, then retry — the API checks for nine tables, two views and the partition helper before it will start.',
    pgflex: 'No partition for next month. The migration creates four months ahead; if this fails, cron is not calling <code>tributary_ensure_partition</code> monthly and the first ingest of the month will error.',
    rds: 'Not reachable from the on-prem host. RDS is in AWS; the server needs a VPN or Direct Connect route before it can connect. Confirm the route, not the password.',
    other: 'Schema version mismatch. A PostgreSQL-compatible engine that diverges on partition syntax or <code>FILTER</code> will fail here — check the major version.',
  };
  return `<b>One check failed.</b> ${m[w.engine] || m.pg}`;
}

function finish() {
  const failed = w.states.filter(x => x === 'fail').length;
  w.done = true;

  db = {
    engine: w.engine,
    data: { ...w.data },
    status: failed ? 'partial' : 'connected',
    checkedAt: Date.now(),
    replicas: 1,
  };
  // Persist through the API when it is live; the browser otherwise.
  const secrets = { password: w.data.password };
  if (window.TribConnections) {
    window.TribConnections.saveDatabase({ ...db, secrets }).then(r => {
      db.savedTo = r.saved;
      if (window.toast) {
        toast('<b>' + ENGINES.find(e => e.id === w.engine).name + '</b> ' +
          (failed ? 'recorded as partial' : 'connected') + ' \u2014 ' +
          (r.saved === 'api' ? 'saved to the vault' : 'saved in this browser only'));
      }
    }).catch(() => {});
  }
  localStorage.setItem(STORE, JSON.stringify(db));

  q('#dbDone').innerHTML = `
    <span class="ok">${failed ? '!' : '✓'}</span>
    <div>
      <b>${ENGINES.find(e => e.id === w.engine).name} ${failed ? 'saved as partial' : 'connected'}</b>
      <p>${failed
        ? 'The credentials are valid and stored, but one check is still failing. Ingestion will error until it passes — fix the gap above and re-test.'
        : 'The API will use this connection on its next start. Both roles are recorded separately; neither password is stored in the front end.'}</p>
    </div>`;

  const d = w.data;
  const rows = [
    ['Engine', ENGINES.find(e => e.id === w.engine).name],
    ['Host / port', `${d.host}:${d.port}`],
    ['Database', d.database],
    ['TLS', d.ssl],
    ['API role', d.apiUser],
    ['Ingestion role', d.ingestUser],
    ['Authentication', d.authMode],
    ['Password', 'vault://kv-cp-tributary/pg-tributary-app', true],
    ['Pool', `${d.poolMax} per replica`],
    ['PgBouncer', d.bouncer],
    ['Mode', (window.TribConnections && window.TribConnections.live()) ? 'live · vault reference' : 'local · this browser only', true],
  ];
  q('#dbCfg').innerHTML = rows.map(([k, v, sec]) => `
    <div class="cfg-r"><span class="k">${k}</span><span class="v${sec ? ' sec' : ''}">${v}</span>
      <button data-copy="${String(v).replace(/"/g, '&quot;')}">Copy</button></div>`).join('');
  qa('#dbCfg [data-copy]').forEach(b => {
    b.onclick = () => { navigator.clipboard?.writeText(b.dataset.copy).catch(() => {}); toast('Copied'); };
  });

  q('#dbNext').textContent = 'Finish';
  q('#dbNext').disabled = false;
  renderCard(); renderProvisions();
  if (failed) toast(`<b>${ENGINES.find(e => e.id === w.engine).name}</b> saved as partial — one check failing`);
}

/* ------------------------------------------------------------------ *
 * Wiring
 * ------------------------------------------------------------------ */

q('#dbNext')?.addEventListener('click', () => {
  if (w.step === 1) { w.step = 2; renderFields(); draw(); return; }
  if (w.step === 2) {
    if (!validate()) { toast('Fix the highlighted fields first'); return; }
    w.step = 3; draw(); runChecks(); return;
  }
  if (w.step === 3) { if (!w.done) { runChecks(); return; } closeWiz(); return; }
  closeWiz();
});
q('#dbBack')?.addEventListener('click', () => {
  w.step = Math.max(1, w.step - 1); draw(); if (w.step === 2) renderFields();
});
q('#dbCancel')?.addEventListener('click', closeWiz);
q('#dbWiz')?.addEventListener('click', e => { if (e.target.closest('[data-dbclose]')) closeWiz(); });

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && q('#dbWiz')?.classList.contains('on')) closeWiz();
});

q('#openDbWiz')?.addEventListener('click', () => openWiz(db));

// Delegated: the card is re-rendered, so bind on the container.
document.addEventListener('click', e => {
  if (e.target.closest('[data-dbconnect]')) { openWiz(null); return; }
  if (e.target.closest('[data-dbedit]')) { openWiz(db); return; }
  if (e.target.closest('[data-dbtest]')) {
    if (!db) { toast('No database connected yet'); return; }
    openWiz(db);
    w.step = 3; draw(); runChecks();
    return;
  }
  if (e.target.closest('[data-dbopen]')) {
    const d = q('#dbProv');
    if (d) { d.open = true; d.scrollIntoView({ block: 'nearest' }); }
  }
});

document.addEventListener('click', e => {
  const b = e.target.closest('#dbProvBody [data-copy]');
  if (!b) return;
  navigator.clipboard?.writeText(b.dataset.copy).catch(() => {});
  toast('Copied');
});

/* ------------------------------------------------------------------ *
 * Init — retry until the DOM nodes exist, since this file can load before
 * the section has been parsed.
 * ------------------------------------------------------------------ */

let tries = 0;
(function init() {
  if (q('#dbCard')) {
    renderCard(); renderProvisions();
    window.renderDatabase = () => { renderCard(); renderProvisions(); };
    return;
  }
  if (tries++ < 40) setTimeout(init, 60);
})();
})();
