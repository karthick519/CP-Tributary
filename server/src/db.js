// Database access. One pool for the API (tributary_app), one for ingestion
// (tributary_ingest) so a bug in a report cannot write to a fact table.

import pg from 'pg';

const { Pool } = pg;

const base = {
  host: process.env.PGHOST || '/var/run/postgresql',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'tributary',
  max: Number(process.env.PGPOOL_MAX || 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: 'tributary-api',
<<<<<<< HEAD
=======
  // Azure Database for PostgreSQL requires TLS. Set PGSSLMODE=require in App Service.
  ssl: process.env.PGSSLMODE === 'require'
    ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== 'false' }
    : undefined,
>>>>>>> 58fa6d5 (first commit)
};

export const pool = new Pool({ ...base, user: process.env.PGUSER || 'tributary_app' });

export const ingestPool = new Pool({
  ...base,
  user: process.env.INGEST_PGUSER || process.env.PGUSER || 'tributary_ingest',
  max: 4,
  application_name: 'tributary-ingest',
});

export const query = (text, params) => pool.query(text, params);
export const ingestQuery = (text, params) => ingestPool.query(text, params);

/** Run a function inside a transaction on the ingestion pool. */
export async function withIngestTx(fn) {
  const client = await ingestPool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Job ledger: record start, finish and outcome so staleness is visible. */
export async function startJob(job) {
  const { rows } = await pool.query(
    'INSERT INTO job_run (job) VALUES ($1) RETURNING id, started_at',
    [job]
  );
  return rows[0].id;
}

export async function finishJob(id, { rows = null, status = 'ok', error = null, watermark = null } = {}) {
  await pool.query(
    `UPDATE job_run SET finished_at = now(), rows = $2, status = $3, error = $4, source_watermark = $5
      WHERE id = $1`,
    [id, rows, status, error, watermark]
  );
}

export async function latestJob(job) {
  const { rows } = await pool.query(
    `SELECT job, started_at, finished_at, rows, status, error, source_watermark
       FROM job_run WHERE job = $1 ORDER BY started_at DESC LIMIT 1`,
    [job]
  );
  return rows[0] || null;
}

export async function audit(actor, action, entity, before = null, after = null) {
  await pool.query(
    'INSERT INTO fact_audit (actor, action, entity, before, after) VALUES ($1,$2,$3,$4,$5)',
    [actor, action, entity, before, after]
  );
}

export async function closePools() {
  await Promise.allSettled([pool.end(), ingestPool.end()]);
}
