// AWS reader. The on-prem host has no native AWS identity, so it bootstraps
// with a narrowly-scoped key that can only assume TributaryReadOnly.

import { S3Client, ListObjectsV2Command, GetObjectCommand } from '@aws-sdk/client-s3';
import { STSClient, AssumeRoleCommand, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
<<<<<<< HEAD
import { CostExplorerClient, GetCostAndUsageCommand } from '@aws-sdk/client-ce';
=======
import { CostExplorerClient, GetCostAndUsageCommand } from '@aws-sdk/client-cost-explorer';
>>>>>>> 58fa6d5 (first commit)
import { requireEnv } from '../../secrets.js';

let cached = { creds: null, exp: 0 };

export async function assumeRole() {
  if (cached.creds && Date.now() < cached.exp - 60_000) return cached.creds;

  const bootstrap = {
    accessKeyId: requireEnv('AWS_BOOTSTRAP_KEY_ID'),
    secretAccessKey: requireEnv('AWS_BOOTSTRAP_SECRET'),
  };
  const sts = new STSClient({ region: process.env.AWS_REGION || 'ap-south-1', credentials: bootstrap });

  const out = await sts.send(new AssumeRoleCommand({
    RoleArn: requireEnv('AWS_ROLE_ARN'),
    RoleSessionName: 'tributary-ingest',
    ExternalId: requireEnv('AWS_EXTERNAL_ID'),
    DurationSeconds: 3600,
  }));

  const c = out.Credentials;
  cached = {
    creds: { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken },
    exp: c.Expiration.getTime(),
  };
  return cached.creds;
}

export async function s3() {
  return new S3Client({ region: process.env.AWS_REGION || 'ap-south-1', credentials: await assumeRole() });
}
export async function ce() {
  return new CostExplorerClient({ region: 'us-east-1', credentials: await assumeRole() });
}

/** List CUR 2.0 part files for a given day, or the newest N. */
export async function listCurKeys(day) {
  const client = await s3();
  const bucket = requireEnv('AWS_CUR_BUCKET');
  const prefix = (process.env.AWS_CUR_PREFIX || 'cur2') + (day ? `/tributary-cur2/${day}/` : '/');
  const out = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 500 }));
  return (out.Contents || []).filter(o => o.Key.endsWith('.parquet') || o.Key.endsWith('.csv') || o.Key.endsWith('.csv.gz'));
}

export async function readCurObject(key) {
  const client = await s3();
  const bucket = requireEnv('AWS_CUR_BUCKET');
  const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const chunks = [];
  for await (const chunk of res.Body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * Fetch CUR rows as JSON. Real CUR 2.0 ships Parquet, so production should use
 * hyparquet or duckdb to read it. CSV is handled inline so a CSV export works
 * with no extra dependency.
 */
export function parseCurCsv(buf) {
  const text = (buf[0] === 0x1f && buf[1] === 0x8b)
    ? require('node:zlib').gunzipSync(buf).toString('utf8')
    : buf.toString('utf8');
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cols = splitCsvLine(head);
  return lines.map(line => {
    const vals = splitCsvLine(line);
    const row = {};
    cols.forEach((c, i) => { row[c] = vals[i]; });
    return row;
  });
}
function splitCsvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Cost Explorer totals for a day, used for reconciliation. */
export async function costForDay(day) {
  const client = await ce();
  const out = await client.send(new GetCostAndUsageCommand({
    TimePeriod: { Start: day, End: nextDay(day) },
    Granularity: 'DAILY',
    Metrics: ['AmortizedCost', 'UnblendedCost'],
  }));
  return out.ResultsByTime?.[0]?.Total || {};
}

const nextDay = d => {
  const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
};

/* ---------------- connection checks ---------------- */

export async function testConnection() {
  const checks = [];
  const push = async (label, fn) => {
    try { checks.push({ label, ok: true, detail: await fn() }); }
    catch (err) { checks.push({ label, ok: false, detail: err.message }); }
  };

  await push('Bootstrap identity valid', async () => {
    const sts = new STSClient({
      region: process.env.AWS_REGION || 'ap-south-1',
      credentials: {
        accessKeyId: requireEnv('AWS_BOOTSTRAP_KEY_ID'),
        secretAccessKey: requireEnv('AWS_BOOTSTRAP_SECRET'),
      },
    });
    const out = await sts.send(new GetCallerIdentityCommand({}));
    return `account ${out.Account}`;
  });

  await push('Role assumed with ExternalId', async () => {
    await assumeRole();
    return 'temporary credentials issued';
  });

  await push('CUR files present under the prefix', async () => {
    const keys = await listCurKeys(null);
    if (!keys.length) throw new Error('no CUR objects found — check Prefix and that the export is running');
    return `${keys.length} objects`;
  });

  await push('Cost Explorer responds', async () => {
    const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const t = await costForDay(day);
    const v = t.AmortizedCost?.Amount;
    if (v === undefined) throw new Error('no total returned — open Cost Explorer once in the console to opt in');
    return `${day} amortised $${Number(v).toFixed(2)}`;
  });

  await push('Compute Optimizer enrolled', async () => {
    // There is no cheap "is it on" call; enrollment is proven by enrolment
    // status per account. Surface the documented prerequisite instead of
    // pretending to check.
    if (process.env.AWS_OPTIMIZER_ENROLLED !== 'true') {
      throw new Error('set AWS_OPTIMIZER_ENROLLED=true once enrolment is confirmed at the organization level');
    }
    return 'enrolled';
  });

  return checks;
}
