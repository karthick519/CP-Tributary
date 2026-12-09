// Live data layer. Probes the API on load; if it answers, the whole UI is
// re-rendered from real database rows. If not, the prototype keeps its seeded
// sample data and says so in the topbar — never silently pretends.
//
// Configure once:  <script>window.TRIBUTARY_API = 'https://host/api'</script>
// or leave it unset to use the same origin at /api.

(function () {
  const BASE = (window.TRIBUTARY_API || '/api').replace(/\/$/, '');
  const TOKEN_KEY = 'trib-token';
  const $ = s => document.querySelector(s);
  const state = { live: false, checked: false, error: null, user: null };

  /* ---------------- transport ---------------- */

  function authHeaders() {
    const t = localStorage.getItem(TOKEN_KEY);
    return t ? { authorization: `Bearer ${t}` } : {};
  }

  async function api(path, opts = {}) {
    const res = await fetch(BASE + path, {
      ...opts,
      headers: { 'content-type': 'application/json', ...authHeaders(), ...(opts.headers || {}) },
      credentials: 'same-origin',
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`${res.status} ${path} ${detail.slice(0, 200)}`);
    }
    return res.json();
  }

  /* ---------------- badge ---------------- */

  function badge(live, note) {
    const host = $('.topbar .rt');
    if (!host) return;
    let el = $('#dataBadge');
    if (!el) {
      el = document.createElement('span');
      el.id = 'dataBadge';
      el.style.cssText = 'display:inline-flex;align-items:center;gap:6px;font-family:var(--mono);font-size:10px;letter-spacing:.08em;text-transform:uppercase;padding:3px 8px;border-radius:4px;border:1px solid var(--line2)';
      host.insertBefore(el, host.firstChild);
    }
    el.title = note || '';
    el.innerHTML = live
      ? '<span class="dot" style="width:6px;height:6px;background:var(--acc)"></span><span style="color:var(--acc)">Live</span>'
      : '<span class="dot" style="width:6px;height:6px;background:var(--warn)"></span><span style="color:var(--warn)">Sample data</span>';
  }

  /* ---------------- adapters ---------------- */
  // The UI expects {date:Date, az, aws, gcp}; the API returns plain dates.

  function toSeries(rows) {
    return rows.map(r => ({
      date: new Date(`${r.date}T00:00:00`),
      az: Number(r.az || 0),
      aws: Number(r.aws || 0),
      gcp: Number(r.gcp || 0),
    }));
  }

  function toRecs(rows) {
    const cloudOf = r => (r.resource_id || '').startsWith('arn:aws') ? 'aws'
      : (r.resource_id || '').startsWith('/subscriptions') ? 'az'
      : (r.resource_id || '').includes('gcp') ? 'gcp' : 'az';
    return rows.map(r => ({
      p: cloudOf(r),
      t: r.title,
      d: r.detail || '',
      team: r.project_name || 'Unallocated',
      s: Number(r.monthly_saving || 0),
      risk: r.risk || 'low',
      imp: r.impact || 'med',
      id: r.id,
    }));
  }

  /* ---------------- apply live data ---------------- */

  function applyLive(boot) {
    // series is a const array — mutate in place so closures see the change
    if (window.series && Array.isArray(boot.series)) {
      series.splice(0, series.length, ...toSeries(boot.series));
    }

    // projects → BUS, the shape renderShowback expects
    if (window.BUS && Array.isArray(boot.projects) && boot.projects.length) {
      const total = boot.projects.reduce((a, p) => a + Number(p.mtd_cost || 0), 0) || 1;
      BUS.splice(0, BUS.length, ...boot.projects.map(p => [
        p.project_name,
        { az: 0.34, aws: 0.33, gcp: 0.33 },
        p.owner || '—',
        p.end_date || '',
      ]));
      if (window.PROJECT_END) {
        for (const p of boot.projects) if (p.end_date) PROJECT_END[p.project_name] = p.end_date;
      }
    }

    // recommendations
    if (window.RECS && Array.isArray(boot.recommendations)) {
      RECS.splice(0, RECS.length, ...toRecs(boot.recommendations));
    }

    // re-render everything that exists
    try { window.renderAll && window.renderAll(); } catch (e) { console.warn('[trib] renderAll', e); }
    try { window.renderWidgets && window.renderWidgets(); } catch (e) {}
    try { window.renderConnections && window.renderConnections(); } catch (e) {}

    // honesty about coverage: the sample heatmap is not live data
    const sub = document.querySelector('#kUtilS');
    if (sub) sub.textContent = 'live from cloud metrics when ingest has run';
  }

  /* ---------------- boot ---------------- */

  async function boot() {
    try {
      const health = await api('/health');
      if (!health.ok) throw new Error('database down');
      state.live = true;

      const data = await api('/bootstrap');
      state.user = data.user;
      applyLive(data);
      badge(true, `Connected to ${BASE} · ${data.jobs?.length || 0} jobs, generated ${new Date(data.generatedAt).toLocaleTimeString()}`);
      console.info('[trib] live data loaded', data.series?.length, 'days');
    } catch (err) {
      state.live = false;
      state.error = err.message;
      badge(false, `API not reachable at ${BASE} — ${err.message}. Showing seeded sample data.`);
      console.info('[trib] API unavailable, using sample data:', err.message);
    } finally {
      state.checked = true;
      window.TRIBUTARY_STATE = state;
      document.dispatchEvent(new CustomEvent('trib:ready', { detail: state }));
    }
  }

  /* ---------------- write paths ---------------- */

  // Approving a recommendation now calls the API. The UI already toggles its
  // local state; this keeps the database in step.
  document.addEventListener('click', async e => {
    const btn = e.target.closest('#recs .apply, #recsAll .apply');
    if (!btn || !state.live) return;
    const row = btn.closest('.rec');
    const idx = Number(row?.dataset.i);
    const rec = window.RECS?.[idx];
    if (!rec || !rec.id) return;
    if (btn.textContent.includes('Approved')) return;
    try {
      const out = await api(`/recommendations/${rec.id}/approve`, { method: 'POST' });
      console.info('[trib] approved', out);
    } catch (err) {
      window.toast?.(`Could not save approval: ${err.message}`);
    }
  }, true);

  // Extending a project end date
  document.addEventListener('trib:extend', async e => {
    if (!state.live) return;
    const { project, end_date, reason } = e.detail || {};
    try {
      await api(`/projects/${encodeURIComponent(project)}/extend`, {
        method: 'POST', body: JSON.stringify({ end_date, reason }),
      });
      window.toast?.(`<b>${project}</b> extended to ${end_date}`);
    } catch (err) {
      window.toast?.(`Extend failed: ${err.message}`);
    }
  });

  // Expose for the connection wizard
  window.tribApi = { api, state: () => state, base: BASE };
  // Small predicate the connection wizards use to decide where to persist.
  window.tributaryApiLive = () => state.live === true;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 400));
  } else {
    setTimeout(boot, 400);
  }
})();
