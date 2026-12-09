// Google Cloud reader. Service account (or federation) with BigQuery and
// Monitoring read. Billing export rows are queried directly from the dataset.

import { BigQuery } from '@google-cloud/bigquery';
import { requireEnv } from '../../secrets.js';

let bqClient = null;

export async function bigquery() {
  if (bqClient) return bqClient;
  const keyFilename = process.env.GCP_KEY_PATH;
  bqClient = new BigQuery({ projectId: requireEnv('GCP_BILLING_PROJECT'), ...(keyFilename ? { keyFilename } : {}) });
  return bqClient;
}

/** Total cost per day for a date range, straight from the billing export. */
export async function costByDay(from, to) {
  const bq = await bigquery();
  const dataset = requireEnv('GCP_BILLING_DATASET');
  const project = requireEnv('GCP_BILLING_PROJECT');
  const [rows] = await bq.query({
    query: `
      SELECT
        DATE(usage_start_time) AS usage_date,
        service.description    AS service,
        SUM(cost)              AS cost,
        currency
      FROM \`${project}.${dataset}.gcp_billing_export_resource_v1_*\`
      WHERE DATE(usage_start_time) BETWEEN @from AND @to
      GROUP BY usage_date, service, currency
      ORDER BY usage_date`,
    params: { from, to },
    types: { from: 'DATE', to: 'DATE' },
  });
  return rows;
}

/** Detailed rows including labels and resource names, for tag resolution. */
export async function detailedCost(from, to) {
  const bq = await bigquery();
  const dataset = requireEnv('GCP_BILLING_DATASET');
  const project = requireEnv('GCP_BILLING_PROJECT');
  const [rows] = await bq.query({
    query: `
      SELECT
        DATE(usage_start_time) AS usage_date,
        service.description    AS service,
        project.id             AS project_id,
        resource.name          AS resource_name,
        location.location      AS region,
        labels,
        cost,
        currency
      FROM \`${project}.${dataset}.gcp_billing_export_resource_v1_*\`
      WHERE DATE(usage_start_time) BETWEEN @from AND @to`,
    params: { from, to },
    types: { from: 'DATE', to: 'DATE' },
  });
  return rows;
}

/** Does the dataset contain the resource-level export? */
export async function hasResourceLevel() {
  const bq = await bigquery();
  const dataset = requireEnv('GCP_BILLING_DATASET');
  const [rows] = await bq.query({
    query: `SELECT table_name FROM \`${dataset}.INFORMATION_SCHEMA.TABLES\`
            WHERE table_name LIKE 'gcp_billing_export_resource_v1_%' LIMIT 1`,
  });
  return rows.length > 0;
}

/* ---------------- connection checks ---------------- */

export async function testConnection() {
  const checks = [];
  const push = async (label, fn) => {
    try { checks.push({ label, ok: true, detail: await fn() }); }
    catch (err) { checks.push({ label, ok: false, detail: err.message }); }
  };

  await push('Service account impersonated', async () => {
    const bq = await bigquery();
    await bq.getDatasets({ maxResults: 1 });
    return 'credentials accepted';
  });

  await push('Billing dataset readable', async () => {
    const bq = await bigquery();
    const dataset = requireEnv('GCP_BILLING_DATASET');
    const [meta] = await bq.dataset(dataset).getMetadata();
    return `${dataset} · ${meta.location}`;
  });

  await push('Resource-level detail present', async () => {
    if (!(await hasResourceLevel())) {
      throw new Error('only service-level export found — enable Detailed usage cost in Billing export');
    }
    return 'resource_v1 tables found';
  });

  await push('Cost rows returned for yesterday', async () => {
    const to = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const from = to;
    const rows = await costByDay(from, to);
    if (!rows.length) throw new Error('no rows for yesterday — export may have just been enabled');
    return `${rows.length} service rows`;
  });

  return checks;
}
