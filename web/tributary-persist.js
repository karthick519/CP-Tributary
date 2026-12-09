// Connection persistence. Writes to the API when it is reachable, and falls
// back to a clearly-labelled local store when it is not — so the UI never
// silently implies credentials were saved somewhere they weren't.
//
// Endpoints:  POST/PATCH /api/connections/:provider
//             POST/PATCH /api/connections/database
// Secrets go to the vault server-side; the browser only ever sends them once.

(function () {
  const LS_KEY = 'trib-connections-v1';
  const LS_DB = 'trib-database-v1';

  function api() { return window.tribApi || null; }
  function live() { return !!(api() && api().state && api().state().live); }

  /** Persist a provider connection. Returns { saved: 'api'|'local', record }. */
  async function saveProvider(record) {
    if (live()) {
      try {
        const body = {
          provider: record.prov,
          data: record.data,
          status: record.status,
          // Secrets travel once, over TLS. The API writes them to the vault and
          // returns only a reference — it never echoes them back.
          secrets: record.secrets || {},
        };
        const out = await api().api(`/connections/${record.prov}`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        // Replace any local material with what the server acknowledges.
        const stored = { ...record, secrets: undefined, savedTo: 'api', reference: out.reference };
        localMerge(record.prov, stored);
        return { saved: 'api', record: stored };
      } catch (err) {
        console.warn('[tributary] connection save failed, keeping local copy:', err.message);
      }
    }
    localMerge(record.prov, { ...record, savedTo: 'local' });
    return { saved: 'local', record: { ...record, savedTo: 'local' } };
  }

  function localMerge(prov, record) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(LS_KEY)) || []; } catch (e) { list = []; }
    list = list.filter(c => c.prov !== prov).concat([record]);
    localStorage.setItem(LS_KEY, JSON.stringify(list));
  }

  async function saveDatabase(record) {
    if (live()) {
      try {
        const out = await api().api('/connections/database', {
          method: 'POST',
          body: JSON.stringify({
            engine: record.engine,
            data: record.data,
            status: record.status,
            secrets: record.secrets || {},
          }),
        });
        const stored = { ...record, secrets: undefined, savedTo: 'api', reference: out.reference };
        localStorage.setItem(LS_DB, JSON.stringify(stored));
        return { saved: 'api', record: stored };
      } catch (err) {
        console.warn('[tributary] database save failed, keeping local copy:', err.message);
      }
    }
    const stored = { ...record, savedTo: 'local' };
    localStorage.setItem(LS_DB, JSON.stringify(stored));
    return { saved: 'local', record: stored };
  }

  window.TribConnections = { saveProvider, saveDatabase, live };
})();
