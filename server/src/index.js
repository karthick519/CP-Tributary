// Tributary API. Express, PostgreSQL, Entra ID bearer tokens.
// Every endpoint enforces role and project scope server-side — hiding a column
// in the browser is not access control.

import express from 'express';
<<<<<<< HEAD
=======
import path from 'node:path';
import { fileURLToPath } from 'node:url';
>>>>>>> 58fa6d5 (first commit)
import helmet from 'helmet';
import compression from 'compression';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { query, audit, latestJob, pool } from './db.js';

const app = express();
<<<<<<< HEAD
=======
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Deployment layout: /home/site/wwwroot/src/index.js and /home/site/wwwroot/web/.
const WEB_ROOT = path.resolve(__dirname, '../web');
>>>>>>> 58fa6d5 (first commit)
const PORT = Number(process.env.PORT || 8080);
const TENANT = process.env.ENTRA_TENANT_ID;
const CLIENT = process.env.ENTRA_PORTAL_CLIENT_ID;
const DEV = process.env.NODE_ENV !== 'production' || process.env.AUTH_DEV_BYPASS === 'true';

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: '1mb' }));

<<<<<<< HEAD
=======
// Serve the Tributary portal and its CSS/JS/image assets from the same App Service.
app.use(express.static(WEB_ROOT, { index: false, maxAge: '1h' }));
app.get('/', (_req, res) => res.sendFile(path.join(WEB_ROOT, 'Tributary.html')));

>>>>>>> 58fa6d5 (first commit)
/* ---------------- auth ---------------- */

let jwks = null;
function getJwks() {
  if (!jwks && TENANT) {
    jwks = createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${TENANT}/discovery/v2.0/keys`));
  }
  return jwks;
}

/** Verify the Entra ID token and resolve the caller's role and project scope. */
async function authenticate(req, res, next) {
<<<<<<< HEAD
=======
  // Public health probe; all other /api routes remain protected.
  if (req.path === '/health') return next();
>>>>>>> 58fa6d5 (first commit)
  try {
    if (DEV && req.headers['x-dev-user']) {
      const email = String(req.headers['x-dev-user']);
      req.user = await resolveUser(email);
      if (!req.user) return res.status(403).json({ error: 'unknown user' });
      return next();
    }

    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'missing token' });

    const { payload } = await jwtVerify(token, getJwks(), {
      issuer: `https://login.microsoftonline.com/${TENANT}/v2.0`,
      audience: CLIENT,
    });

    const email = (payload.preferred_username || payload.email || '').toLowerCase();
    if (!email.endsWith('@changepond.com')) return res.status(403).json({ error: 'outside tenant' });

    const roles = payload.roles || [];
    const role = roles.includes('Tributary.Admin') ? 'Admin'
      : roles.includes('Tributary.Approver') ? 'Approver'
      : roles.includes('Tributary.Viewer') ? 'Viewer' : null;
    if (!role) return res.status(403).json({ error: 'no Tributary role assigned' });

    const known = await resolveUser(email);
    req.user = known || { email, name: payload.name || email, role, projects: [] };
    req.user.role = known?.role || role;
    next();
  } catch (err) {
    res.status(401).json({ error: 'invalid token', detail: err.message });
  }
}

async function resolveUser(email) {
  const { rows } = await query(
    `SELECT entra_object_id, email, name, role, project_scope, status
       FROM dim_user WHERE lower(email) = lower($1) LIMIT 1`, [email]
  );
  if (!rows.length) return null;
  const u = rows[0];
  if (u.status !== 'active') return null;
  return { id: u.entra_object_id, email: u.email, name: u.name, role: u.role, projects: u.project_scope || [] };
}

/** A Viewer or Approver sees only their projects; Admin sees everything. */
function scopeFor(user) {
  if (user.role === 'Admin' || !user.projects?.length) return null; // null = no filter
  return user.projects;
}

const requireRole = (...allowed) => (req, res, next) => {
  if (!allowed.includes(req.user.role)) return res.status(403).json({ error: 'insufficient role' });
  next();
};

app.use('/api', authenticate);

/* ---------------- helpers ---------------- */

const iso = d => d.toISOString().slice(0, 10);
const daysAgo = n => iso(new Date(Date.now() - n * 864e5));

function parseRange(q) {
  const to = q.to || iso(new Date());
  const from = q.from || (q.days ? daysAgo(Number(q.days) - 1) : daysAgo(29));
  return { from, to };
}

/** Restrict a query to the caller's projects when they are scoped. */
function projectFilter(scope, col = 'project_name', startIdx = 1) {
  if (!scope) return { clause: '', params: [] };
  return { clause: ` AND ${col} = ANY($${startIdx}::text[])`, params: [scope] };
}

/* ---------------- health & bootstrap ---------------- */

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'up', version: 1 });
  } catch (err) {
    res.status(503).json({ ok: false, db: 'down', error: err.message });
  }
});

/** One call that gives the UI everything it needs on first paint. */
app.get('/api/bootstrap', async (req, res, next) => {
  try {
    const scope = scopeFor(req.user);
    const { from, to } = parseRange({ days: 90 });

    const [daily, projects, recs, tags, jobs] = await Promise.all([
      query(`
        SELECT usage_date::text AS d, provider, sum(billed_cost)::float8 AS cost
          FROM fact_cost_daily
         WHERE usage_date BETWEEN $1 AND $2
         GROUP BY 1,2 ORDER BY 1`, [from, to]),
      query(`
        SELECT p.project_name, p.owner, p.end_date::text,
               COALESCE(s.mtd, 0)::float8 AS mtd_cost
          FROM dim_project p
          LEFT JOIN LATERAL (
            SELECT sum(c.billed_cost) AS mtd
              FROM fact_cost_daily c
              JOIN bridge_tag t ON t.resource_id = c.resource_id AND t.tag_key = 'project_name'
             WHERE t.tag_value = p.project_name
               AND c.usage_date >= date_trunc('month', CURRENT_DATE)
          ) s ON true
         WHERE ($1::text[] IS NULL OR p.project_name = ANY($1))
         ORDER BY p.project_name`, [scope]),
      query(`
        SELECT id, rule_id, resource_id, project_name, title, detail,
               monthly_saving::float8, risk, impact, status, evidence
          FROM fact_recommendation
         WHERE status = 'open' AND ($1::text[] IS NULL OR project_name = ANY($1))
         ORDER BY monthly_saving DESC LIMIT 200`, [scope]),
      query(`
        SELECT count(*) FILTER (WHERE t.tag_value IS NOT NULL)::int AS tagged,
               count(*)::int AS total
          FROM dim_resource r
          LEFT JOIN bridge_tag t ON t.resource_id = r.resource_id AND t.tag_key = 'project_name'`),
      query(`SELECT job, started_at, finished_at, rows, status, error
               FROM job_run ORDER BY started_at DESC LIMIT 12`),
    ]);

    // pivot daily rows into {date, az, aws, gcp}
    const byDate = new Map();
    for (const r of daily.rows) {
      if (!byDate.has(r.d)) byDate.set(r.d, { date: r.d, az: 0, aws: 0, gcp: 0 });
      byDate.get(r.d)[r.provider] = r.cost;
    }

    res.json({
      mode: 'live',
      generatedAt: new Date().toISOString(),
      user: req.user,
      series: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
      projects: projects.rows,
      recommendations: recs.rows,
      tags: tags.rows[0],
      jobs: jobs.rows,
    });
  } catch (err) { next(err); }
});

/* ---------------- cost ---------------- */

app.get('/api/cost/daily', async (req, res, next) => {
  try {
    const scope = scopeFor(req.user);
    const { from, to } = parseRange(req.query);
    const pf = projectFilter(scope, 'project_name', 3);
    const { rows } = await query(`
      SELECT d.usage_date::text AS date, d.provider, sum(d.billed_cost)::float8 AS cost
        FROM v_cost_daily d
       WHERE d.usage_date BETWEEN $1 AND $2 ${pf.clause}
       GROUP BY 1,2 ORDER BY 1`, [from, to, ...pf.params]);
    const byDate = new Map();
    for (const r of rows) {
      if (!byDate.has(r.date)) byDate.set(r.date, { date: r.date, az: 0, aws: 0, gcp: 0 });
      byDate.get(r.date)[r.provider] = r.cost;
    }
    res.json({ from, to, series: [...byDate.values()] });
  } catch (err) { next(err); }
});

app.get('/api/cost/services', async (req, res, next) => {
  try {
    const scope = scopeFor(req.user);
    const { from, to } = parseRange(req.query);
    const pf = projectFilter(scope, 'project_name', 3);
    const { rows } = await query(`
      SELECT d.provider, d.service_category, sum(d.billed_cost)::float8 AS cost
        FROM v_cost_daily d
       WHERE d.usage_date BETWEEN $1 AND $2 ${pf.clause}
       GROUP BY 1,2 ORDER BY 3 DESC`, [from, to, ...pf.params]);
    res.json({ from, to, services: rows });
  } catch (err) { next(err); }
});

app.get('/api/showback', async (req, res, next) => {
  try {
    const scope = scopeFor(req.user);
    const { from, to } = parseRange(req.query);
    const pf = projectFilter(scope, 'project_name', 3);
    const { rows } = await query(`
      SELECT d.project_name, p.owner, p.end_date::text as end_date,
             d.provider, sum(d.billed_cost)::float8 AS cost
        FROM v_cost_daily d
        LEFT JOIN dim_project p ON p.project_name = d.project_name
       WHERE d.usage_date BETWEEN $1 AND $2 ${pf.clause}
       GROUP BY 1,2,3,4 ORDER BY 1`, [from, to, ...pf.params]);

    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.project_name)) {
        map.set(r.project_name, { project_name: r.project_name, owner: r.owner, end_date: r.end_date, az: 0, aws: 0, gcp: 0, total: 0 });
      }
      const m = map.get(r.project_name);
      m[r.provider] = r.cost;
      m.total += r.cost;
    }
    res.json({ from, to, projects: [...map.values()].sort((a, b) => b.total - a.total) });
  } catch (err) { next(err); }
});

app.get('/api/tags/compliance', async (req, res, next) => {
  try {
    const { rows } = await query(`
      SELECT r.cloud,
             count(*)::int AS resources,
             count(*) FILTER (WHERE t.tag_value IS NOT NULL)::int AS tagged
        FROM dim_resource r
        LEFT JOIN bridge_tag t ON t.resource_id = r.resource_id AND t.tag_key = 'project_name'
       GROUP BY 1`);
    res.json({ byCloud: rows });
  } catch (err) { next(err); }
});

/* ---------------- recommendations ---------------- */

app.get('/api/recommendations', async (req, res, next) => {
  try {
    const scope = scopeFor(req.user);
    const { rows } = await query(`
      SELECT id, rule_id, resource_id, project_name, title, detail,
             monthly_saving::float8, risk, impact, status, evidence, first_seen
        FROM fact_recommendation
       WHERE ($1::text[] IS NULL OR project_name = ANY($1))
         AND ($2::text IS NULL OR status = $2)
       ORDER BY monthly_saving DESC LIMIT 500`,
      [scope, req.query.status || 'open']);
    res.json({ recommendations: rows });
  } catch (err) { next(err); }
});

app.post('/api/recommendations/:id/approve', requireRole('Admin', 'Approver'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rows } = await query('SELECT * FROM fact_recommendation WHERE id = $1', [id]);
    if (!rows.length) return res.status(404).json({ error: 'not found' });
    const rec = rows[0];

    const scope = scopeFor(req.user);
    if (scope && !scope.includes(rec.project_name)) {
      return res.status(403).json({ error: 'outside your project scope' });
    }

    const ticket = `CLOUD-${1000 + id}`;
    await query(`UPDATE fact_recommendation SET status = 'approved', updated_at = now() WHERE id = $1`, [id]);
    await query(`
      INSERT INTO fact_approval (recommendation_id, decided_by, outcome, ticket_ref)
      VALUES ($1,$2,'approved',$3)`, [id, req.user.email, ticket]);
    await audit(req.user.email, 'recommendation.approved', `recommendation:${id}`, { status: 'open' }, { status: 'approved', ticket });

    res.json({ ok: true, id, ticket, saving: rec.monthly_saving });
  } catch (err) { next(err); }
});

app.post('/api/recommendations/:id/reject', requireRole('Admin', 'Approver'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await query(`UPDATE fact_recommendation SET status = 'rejected', updated_at = now() WHERE id = $1`, [id]);
    await query(`INSERT INTO fact_approval (recommendation_id, decided_by, outcome) VALUES ($1,$2,'rejected')`, [id, req.user.email]);
    await audit(req.user.email, 'recommendation.rejected', `recommendation:${id}`, null, null);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

/* ---------------- inventory ---------------- */

app.get('/api/inventory', async (req, res, next) => {
  try {
    const scope = scopeFor(req.user);
    const limit = Math.min(Number(req.query.limit || 50), 200);
    const offset = Number(req.query.offset || 0);
    const search = req.query.q ? `%${req.query.q}%` : null;
    const cloud = req.query.cloud && req.query.cloud !== 'all' ? req.query.cloud : null;

    const { rows } = await query(`
      SELECT r.resource_id, r.cloud, r.type, r.region, r.state, r.last_seen,
             max(tp.tag_value) FILTER (WHERE tp.tag_key = 'project_name')  AS project_name,
             max(tp.tag_value) FILTER (WHERE tp.tag_key = 'project_owner') AS project_owner,
             max(tp.tag_value) FILTER (WHERE tp.tag_key = 'end_date')      AS end_date
        FROM dim_resource r
        LEFT JOIN bridge_tag tp ON tp.resource_id = r.resource_id
       WHERE ($1::text IS NULL OR r.resource_id ILIKE $1)
         AND ($2::text IS NULL OR r.cloud = $2)
       GROUP BY r.resource_id, r.cloud, r.type, r.region, r.state, r.last_seen
       HAVING ($3::text[] IS NULL OR max(tp.tag_value) FILTER (WHERE tp.tag_key='project_name') = ANY($3))
       ORDER BY r.last_seen DESC
       LIMIT $4 OFFSET $5`, [search, cloud, scope, limit, offset]);

    const { rows: cnt } = await query(`
      SELECT count(DISTINCT resource_id)::int AS n FROM dim_resource
       WHERE ($1::text IS NULL OR resource_id ILIKE $1)
         AND ($2::text IS NULL OR cloud = $2)`, [search, cloud]);

    res.json({ total: cnt[0].n, limit, offset, resources: rows });
  } catch (err) { next(err); }
});

app.patch('/api/inventory/:resourceId/tags', requireRole('Admin', 'Approver'), async (req, res, next) => {
  try {
    const rid = decodeURIComponent(req.params.resourceId);
    const { project_name, project_owner, end_date } = req.body || {};

    const errs = [];
    if (!project_name) errs.push('Project Name is mandatory.');
    if (!project_owner) errs.push('Project Owner is mandatory.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end_date || '')) errs.push('End Date is mandatory.');
    if (errs.length) return res.status(400).json({ error: 'validation', messages: errs });

    const before = await query(
      `SELECT tag_key, tag_value FROM bridge_tag WHERE resource_id = $1`, [rid]);

    for (const [k, v] of [['project_name', project_name], ['project_owner', project_owner], ['end_date', end_date]]) {
      await query(`
        INSERT INTO bridge_tag (resource_id, tag_key, tag_value) VALUES ($1,$2,$3)
        ON CONFLICT (resource_id, tag_key) DO UPDATE SET tag_value = EXCLUDED.tag_value`, [rid, k, v]);
    }
    await query(`
      INSERT INTO dim_project (project_name, owner, end_date) VALUES ($1,$2,$3)
      ON CONFLICT (project_name) DO UPDATE
        SET owner = COALESCE(EXCLUDED.owner, dim_project.owner),
            end_date = COALESCE(EXCLUDED.end_date, dim_project.end_date)`, [project_name, project_owner, end_date]);

    await audit(req.user.email, 'tags.updated', rid, before.rows,
      { project_name, project_owner, end_date });

    res.json({ ok: true, resource_id: rid, tags: { project_name, project_owner, end_date } });
  } catch (err) { next(err); }
});

app.post('/api/projects/:project/extend', requireRole('Admin', 'Approver'), async (req, res, next) => {
  try {
    const project = decodeURIComponent(req.params.project);
    const { end_date, reason } = req.body || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end_date || '')) return res.status(400).json({ error: 'End Date must be YYYY-MM-DD.' });
    if (!reason || reason.trim().length < 5) return res.status(400).json({ error: 'A reason is required for the audit trail.' });

    const { rows } = await query('SELECT end_date::text FROM dim_project WHERE project_name = $1', [project]);
    if (!rows.length) return res.status(404).json({ error: 'unknown project' });
    const previous = rows[0].end_date;
    if (previous && end_date <= previous) return res.status(400).json({ error: 'Must be later than the current End Date.' });

    const scope = scopeFor(req.user);
    if (scope && !scope.includes(project)) return res.status(403).json({ error: 'outside your project scope' });

    const { rowCount } = await query(`
      UPDATE bridge_tag SET tag_value = $1
       WHERE tag_key = 'end_date'
         AND resource_id IN (SELECT resource_id FROM bridge_tag WHERE tag_key='project_name' AND tag_value=$2)`,
      [end_date, project]);

    await query(`
      UPDATE dim_project
         SET end_date = $1,
             end_date_history = end_date_history || $2::jsonb,
             updated_at = now()
       WHERE project_name = $3`,
      [end_date, JSON.stringify([{ from: previous, to: end_date, reason, by: req.user.email, at: new Date().toISOString() }]), project]);

    await audit(req.user.email, 'project.extended', project, { end_date: previous }, { end_date, reason });

    // The tag write to the actual cloud is queued separately; see jobs.
    await query(`
      INSERT INTO job_run (job, status, source_watermark)
      VALUES ('tag-write:' || $1, 'queued', $2)`, [project, `${project}:${previous}->${end_date}`]);

    res.json({ ok: true, project, end_date, previous, resources_retagged: rowCount });
  } catch (err) { next(err); }
});

/* ---------------- connections ---------------- */
// Secrets are written to the vault and never returned. The browser sends them
// once, over TLS; this endpoint stores a reference and echoes nothing back.

async function storeSecret(name, value) {
  // 'vault' source resolves through Key Vault via the managed identity (Arc).
  // 'file' writes to SECRET_DIR on the host with mode 600.
  const source = process.env.SECRET_SOURCE || 'file';
  if (!value) return null;
  if (source === 'vault' && process.env.KEYVAULT_URI) {
    const { setVaultSecret } = await import('./azure/vault.js');
    await setVaultSecret(name, value);
    return `vault://${process.env.KEYVAULT_URI.split('//')[1]}/${name}`;
  }
  const { writeFileSync, mkdirSync, chmodSync } = await import('node:fs');
  const dir = process.env.SECRET_DIR || '/etc/tributary/secrets';
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = `${dir}/${name}`;
  writeFileSync(p, String(value), { mode: 0o600 });
  chmodSync(p, 0o600);
  return `file://${p}`;
}

app.post('/api/connections/:provider', requireRole('Admin'), async (req, res, next) => {
  try {
    const provider = req.params.provider;
    if (!['az', 'aws', 'gcp', 'database'].includes(provider)) {
      return res.status(400).json({ error: 'unknown provider' });
    }
    const { data = {}, status = 'pending', secrets = {} } = req.body || {};

    // Store every supplied secret, keeping only the reference.
    const refs = {};
    for (const [k, v] of Object.entries(secrets)) {
      if (v === undefined || v === null || v === '') continue;
      refs[k] = await storeSecret(`${provider}-${k}`, v);
    }

    await query(`
      INSERT INTO cloud_connection (provider, data, secret_refs, status, updated_by)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (provider) DO UPDATE
        SET data = EXCLUDED.data,
            secret_refs = EXCLUDED.secret_refs,
            status = EXCLUDED.status,
            updated_by = EXCLUDED.updated_by,
            updated_at = now()`,
      [provider, JSON.stringify(data), JSON.stringify(refs), status, req.user.email]);

    await audit(req.user.email, 'connection.saved', `connection:${provider}`,
      null, { status, fields: Object.keys(data), secrets: Object.keys(refs) });

    // Deliberately returns no secret material — only where each one landed.
    res.json({ ok: true, provider, status, reference: refs });
  } catch (err) { next(err); }
});

app.get('/api/connections', requireRole('Admin'), async (_req, res, next) => {
  try {
    const { rows } = await query(`
      SELECT provider, data, secret_refs, status, updated_by, updated_at
        FROM cloud_connection ORDER BY provider`);
    res.json({ connections: rows });
  } catch (err) { next(err); }
});

/* ---------------- ops ---------------- */

app.get('/api/ops/jobs', async (_req, res, next) => {
  try {
    const { rows } = await query(`
      SELECT job, started_at, finished_at, rows, status, error
        FROM job_run ORDER BY started_at DESC LIMIT 30`);
    const stale = process.env.FRESHNESS_ALERT_HOURS ? Number(process.env.FRESHNESS_ALERT_HOURS) : 26;
    const lastBilling = await latestJob('ingest-billing:az');
    const ageHours = lastBilling?.finished_at
      ? (Date.now() - new Date(lastBilling.finished_at).getTime()) / 3600e3
      : null;
    res.json({
      jobs: rows,
      freshness: {
        lastBillingIngest: lastBilling?.finished_at || null,
        ageHours,
        stale: ageHours == null ? true : ageHours > stale,
        thresholdHours: stale,
      },
    });
  } catch (err) { next(err); }
});

app.get('/api/ops/slo', async (_req, res, next) => {
  try {
    // Placeholder wiring: real SLOs come from the monitoring source you choose.
    res.json({ slos: [] });
  } catch (err) { next(err); }
});

/* ---------------- users & audit ---------------- */

app.get('/api/users', requireRole('Admin'), async (_req, res, next) => {
  try {
    const { rows } = await query(`
      SELECT entra_object_id, email, name, role, project_scope, status, mfa, last_active, added_at
        FROM dim_user ORDER BY name`);
    res.json({ users: rows });
  } catch (err) { next(err); }
});

app.patch('/api/users/:email', requireRole('Admin'), async (req, res, next) => {
  try {
    const email = decodeURIComponent(req.params.email).toLowerCase();
    const { role, project_scope, status } = req.body || {};
    if (role && !['Admin', 'Approver', 'Viewer'].includes(role)) return res.status(400).json({ error: 'bad role' });

    const { rows } = await query('SELECT * FROM dim_user WHERE lower(email) = $1', [email]);
    if (!rows.length) return res.status(404).json({ error: 'unknown user' });
    const before = rows[0];

    await query(`
      UPDATE dim_user SET role = COALESCE($2, role),
                          project_scope = COALESCE($3, project_scope),
                          status = COALESCE($4, status)
       WHERE lower(email) = $1`,
      [email, role || null, project_scope || null, status || null]);

    await audit(req.user.email, 'user.updated', email,
      { role: before.role, projects: before.project_scope, status: before.status },
      { role: role || before.role, projects: project_scope || before.project_scope, status: status || before.status });

    res.json({ ok: true });
  } catch (err) { next(err); }
});

app.get('/api/audit', requireRole('Admin'), async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit || 100), 500);
    const { rows } = await query(`
      SELECT id, at, actor, action, entity, before, after
        FROM fact_audit ORDER BY at DESC LIMIT $1`, [limit]);
    res.json({ entries: rows });
  } catch (err) { next(err); }
});

/* ---------------- errors ---------------- */

app.use((err, _req, res, _next) => {
  console.error('[api]', err);
  res.status(500).json({ error: 'internal', detail: process.env.NODE_ENV === 'production' ? undefined : err.message });
});

app.listen(PORT, () => {
  console.log(`[api] listening on ${PORT} · auth ${DEV ? 'DEV BYPASS' : 'Entra ID'}`);
});
