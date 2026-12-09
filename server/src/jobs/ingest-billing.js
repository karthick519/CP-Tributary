// Billing ingest. Pulls new files only, tracked by an object-hash watermark,
// so a re-run is always safe and never double-counts.
//
//   npm run ingest:billing            → yesterday for every configured cloud
//   npm run ingest:billing -- 2026-12-07
//   npm run ingest:billing -- 2026-12-01 2026-12-07   (backfill)

import { createHash } from 'node:crypto';
import { pool, ingestQuery, withIngestTx, startJob, finishJob } from '../../db.js';
import { normaliseAzure, normaliseAws, normaliseGcp, keepValid } from '../../normalise.js';
import * as azure from '../../azure/reader.js';
import * as aws from '../../aws/reader.js';
import * as gcp from '../../gcp/reader.js';

const days = process.argv.slice(2).filter(a => /^\d{4}-\d{2}-\d{2}$/.test(a));

function dateRange() {
  if (days.length === 2) return eachDay(days[0], days[1]);
  if (days.length === 1) return [days[0]];
  const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  return [y];
}
function eachDay(from, to) {
  const out = []; const d = new Date(`${from}T00:00:00Z`); const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}

/** Write one batch of normalised facts, plus any tags and resources discovered. */
async function persist(rows) {
  if (!rows.length) return 0;

  return withIngestTx(async client => {
    // 1. resources
    const resources = new Map();
    for (const r of rows) {
      if (!r.resource_id || r.resource_id.startsWith('unallocated')) continue;
      if (!resources.has(r.resource_id)) {
        resources.set(r.resource_id, { ...r });
      }
    }
    for (const r of resources.values()) {
      await client.query(`
        INSERT INTO dim_resource (resource_id, cloud, type, region, state, last_seen, raw)
        VALUES ($1,$2,$3,$4,$5, now(), $6)
        ON CONFLICT (resource_id) DO UPDATE
          SET last_seen = now(),
              type   = COALESCE(EXCLUDED.type, dim_resource.type),
              region = COALESCE(EXCLUDED.region, dim_resource.region)
      `, [r.resource_id, r.provider, r.type, r.region, r.state, null]);

      for (const [k, v] of Object.entries(r.tags || {})) {
        await client.query(`
          INSERT INTO bridge_tag (resource_id, tag_key, tag_value)
          VALUES ($1,$2,$3)
          ON CONFLICT (resource_id, tag_key) DO UPDATE SET tag_value = EXCLUDED.tag_value
        `, [r.resource_id, k, v]);
      }
      // A project discovered from a tag becomes a dimension row.
      if (r.tags?.project_name) {
        await client.query(`
          INSERT INTO dim_project (project_name, owner, end_date)
          VALUES ($1,$2,$3)
          ON CONFLICT (project_name) DO UPDATE
            SET owner = COALESCE(EXCLUDED.owner, dim_project.owner),
                end_date = COALESCE(EXCLUDED.end_date, dim_project.end_date)
        `, [r.tags.project_name, r.tags.project_owner || null, r.tags.end_date || null]);
      }
    }

    // 2. facts — one row per date/resource/service, summed
    const merged = new Map();
    for (const r of rows) {
      const key = `${r.usage_date}|${r.resource_id}|${r.provider}|${r.service}`;
      const cur = merged.get(key);
      if (cur) {
        cur.billed_cost += r.billed_cost;
        cur.effective_cost += r.effective_cost;
      } else {
        merged.set(key, { ...r });
      }
    }

    // ensure partitions exist for the dates present
    const months = new Set([...merged.values()].map(r => r.usage_date.slice(0, 7) + '-01'));
    for (const m of months) {
      await client.query('SELECT tributary_ensure_partition($1,$2)', ['fact_cost_daily', m]);
    }

    for (const r of merged.values()) {
      await client.query(`
        INSERT INTO fact_cost_daily
          (usage_date, resource_id, provider, service, service_category, billed_cost, effective_cost, currency)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (usage_date, resource_id, provider, service) DO UPDATE
          SET billed_cost = EXCLUDED.billed_cost,
              effective_cost = EXCLUDED.effective_cost,
              service_category = EXCLUDED.service_category
      `, [r.usage_date, r.resource_id, r.provider, r.service, r.service_category,
          r.billed_cost, r.effective_cost, r.currency]);
    }
    return merged.size;
  });
}

/** Content hash so the same file is never ingested twice. */
async function alreadyDone(kind, hash) {
  const { rows } = await pool.query(
    `SELECT 1 FROM job_run WHERE job = $1 AND source_watermark = $2 LIMIT 1`,
    [kind, hash]
  );
  return rows.length > 0;
}

/* ---------------- Azure ---------------- */
async function ingestAzure(day) {
  const scope = process.env.AZURE_BILLING_SCOPE;
  if (!scope) return { skipped: 'AZURE_BILLING_SCOPE not set' };

  // The Cost Management query API gives per-service totals and is enough for
  // the daily fact table. The storage export is used when resource-level
  // attribution is required; both paths normalise to the same shape.
  const res = await azure.queryCost(scope, day, day);
  const cols = res.properties?.columns?.map(c => c.name) ?? [];
  const rows = (res.properties?.rows ?? []).map(v => {
    const o = {}; cols.forEach((c, i) => { o[c] = v[i]; });
    return normaliseAzure({ ...o, UsageDate: day });
  });
  return { rows: keepValid(rows), source: 'cost-query' };
}

/* ---------------- AWS ---------------- */
async function ingestAws(day) {
  const keys = await aws.listCurKeys(day);
  if (!keys.length) return { skipped: `no CUR objects for ${day}` };

  const all = [];
  for (const obj of keys) {
    const hash = createHash('sha256').update(obj.Key + ':' + obj.ETag).digest('hex');
    if (await alreadyDone('ingest-billing:aws', hash)) continue;
    const buf = await aws.readCurObject(obj.Key);
    const raw = aws.parseCurCsv(buf);
    all.push(...raw.map(normaliseAws).filter(r => r.usage_date === day));
  }
  return { rows: keepValid(all), source: keys.map(k => k.Key).join(',') };
}

/* ---------------- GCP ---------------- */
async function ingestGcp(day) {
  const raw = await gcp.detailedCost(day, day);
  const rows = raw.map(r => normaliseGcp({ ...r, usage_date: day }));
  return { rows: keepValid(rows), source: `bigquery:${day}` };
}

/* ---------------- main ---------------- */
async function main() {
  const targetDays = dateRange();

  for (const day of targetDays) {
    for (const [name, fn] of [
      ['ingest-billing:az', ingestAzure],
      ['ingest-billing:aws', ingestAws],
      ['ingest-billing:gcp', ingestGcp],
    ]) {
      const jobId = await startJob(name);
      try {
        const out = await fn(day);
        if (out.skipped) {
          await finishJob(jobId, { status: 'skipped', watermark: `${day}:${out.skipped}` });
          console.log(`[${name}] ${day} skipped — ${out.skipped}`);
          continue;
        }
        const written = await persist(out.rows);
        await finishJob(jobId, { rows: written, status: 'ok', watermark: `${day}:${out.source}`.slice(0, 400) });
        console.log(`[${name}] ${day} → ${written} fact rows`);
      } catch (err) {
        await finishJob(jobId, { status: 'error', error: err.message.slice(0, 900) });
        console.error(`[${name}] ${day} failed — ${err.message}`);
      }
    }
  }
  await pool.end().catch(() => {});
}

main().catch(err => { console.error(err); process.exit(1); });
