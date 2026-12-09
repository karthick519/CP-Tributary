// Metrics ingest. Pulls hourly CPU and memory for the resources already known
// from billing, so utilisation only exists for things that cost money.
//
//   npm run ingest:metrics              → last 24 hours
//   npm run ingest:metrics -- 48        → last 48 hours

import { pool, ingestQuery, startJob, finishJob } from '../../db.js';
import * as azure from '../../azure/reader.js';
import * as aws from '../../aws/reader.js';

const hours = Number(process.argv[2] || 24);
const since = new Date(Date.now() - hours * 3600e3);

async function knownResources(cloud) {
  const { rows } = await pool.query(
    `SELECT resource_id, type, region FROM dim_resource WHERE cloud = $1 ORDER BY last_seen DESC LIMIT 5000`,
    [cloud]
  );
  return rows;
}

async function azureMetrics() {
  const resources = await knownResources('az');
  const out = [];
  const timespan = `${since.toISOString()}/${new Date().toISOString()}`;

  for (const r of resources) {
    if (!/virtualMachines|managedClusters|sql|servers/i.test(r.type || '')) continue;
    try {
      const m = await azure.queryMetric(r.resource_id, 'Percentage CPU', timespan);
      for (const series of m.value || []) {
        for (const point of series.timeseries?.[0]?.data ?? []) {
          if (point.average == null) continue;
          out.push({
            metric_hour: point.timeStamp,
            resource_id: r.resource_id,
            cpu_pct: clamp(point.average),
            mem_pct: null,
          });
        }
      }
    } catch { /* a resource without metrics is not an ingest failure */ }
  }
  return out;
}

async function awsMetrics() {
  // CloudWatch GetMetricData is batched in the real deployment (up to 500
  // queries per call). Kept per-resource here for clarity; see README.
  const resources = await knownResources('aws');
  const out = [];
  const start = new Date(since).toISOString();
  const end = new Date().toISOString();

  const { CloudWatchClient, GetMetricDataCommand } = await import('@aws-sdk/client-cloudwatch');
  const client = new CloudWatchClient({ region: process.env.AWS_REGION || 'ap-south-1', credentials: await aws.assumeRole() });

  for (let i = 0; i < resources.length; i += 400) {
    const batch = resources.slice(i, i + 400);
    const queries = batch.map((r, idx) => ({
      Id: `m${idx}`,
      MetricStat: {
        Metric: { Namespace: 'AWS/EC2', MetricName: 'CPUUtilization', Dimensions: [{ Name: 'InstanceId', Value: instanceOf(r.resource_id) }] },
        Period: 3600, Stat: 'Average',
      },
      ReturnData: true,
    })).filter(q => q.MetricStat.Metric.Dimensions[0].Value);

    if (!queries.length) continue;

    let nextToken;
    do {
      const res = await client.send(new GetMetricDataCommand({
        MetricDataQueries: queries,
        StartTime: new Date(start), EndTime: new Date(end),
        NextToken: nextToken,
      }));
      for (const series of res.MetricDataResults || []) {
        const idx = Number(series.Id.slice(1));
        const resource = batch[idx];
        (series.Timestamps || []).forEach((ts, j) => {
          out.push({ metric_hour: ts, resource_id: resource.resource_id, cpu_pct: clamp(series.Values[j]), mem_pct: null });
        });
      }
      nextToken = res.NextToken;
    } while (nextToken);
  }
  return out;
}

const instanceOf = id => (String(id).match(/i-[0-9a-f]+/) || [null])[0];
const clamp = v => Math.max(0, Math.min(100, Number(v) || 0));

async function main() {
  const jobId = await startJob('ingest-metrics');
  try {
    const rows = [...(await azureMetrics()), ...(await awsMetrics())];
    const months = new Set(rows.map(r => new Date(r.metric_hour).toISOString().slice(0, 7) + '-01'));
    for (const m of months) {
      await pool.query('SELECT tributary_ensure_partition($1,$2)', ['fact_metric_hourly', m]);
    }

    let written = 0;
    for (const r of rows) {
      await ingestQuery(`
        INSERT INTO fact_metric_hourly (metric_hour, resource_id, cpu_pct, mem_pct)
        VALUES ($1,$2,$3,$4)
        ON CONFLICT (metric_hour, resource_id) DO UPDATE SET cpu_pct = EXCLUDED.cpu_pct
      `, [r.metric_hour, r.resource_id, r.cpu_pct, r.mem_pct]);
      written++;
    }
    await finishJob(jobId, { rows: written, status: 'ok' });
    console.log(`[ingest-metrics] ${written} points`);
  } catch (err) {
    await finishJob(jobId, { status: 'error', error: err.message.slice(0, 900) });
    console.error(`[ingest-metrics] ${err.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => {});
  }
}
main();
