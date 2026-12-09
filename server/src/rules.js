// Rules engine. Deterministic, evidence-carrying recommendations.
// No model is involved: every figure can be recomputed from the rows that
// produced it, which is what finance and audit will ask for.

import { query, ingestQuery, withIngestTx } from '../db.js';

const HOURS_LOOKBACK = 14 * 24;

/**
 * Rule 1 — idle compute. A resource averaging under 5% CPU for 14 days with
 * no trend upward is a candidate for termination or scheduling.
 */
async function ruleIdleCompute() {
  const { rows } = await query(`
    SELECT f.resource_id,
           r.cloud, r.type, r.region,
           avg(f.cpu_pct)::numeric(6,2)          AS avg_cpu,
           min(f.cpu_pct)::numeric(6,2)          AS min_cpu,
           max(f.cpu_pct)::numeric(6,2)          AS max_cpu,
           count(*)                              AS samples,
           coalesce(cost.monthly, 0)             AS monthly_cost,
           t.tag_value                           AS project_name
      FROM fact_metric_hourly f
      JOIN dim_resource r ON r.resource_id = f.resource_id
      LEFT JOIN LATERAL (
        SELECT sum(billed_cost) / 30 AS monthly
          FROM fact_cost_daily fc
         WHERE fc.resource_id = f.resource_id
           AND fc.usage_date >= CURRENT_DATE - 30
      ) cost ON true
      LEFT JOIN bridge_tag t ON t.resource_id = f.resource_id AND t.tag_key = 'project_name'
     WHERE f.metric_hour >= now() - interval '${HOURS_LOOKBACK} hours'
     GROUP BY f.resource_id, r.cloud, r.type, r.region, cost.monthly, t.tag_value
    HAVING avg(f.cpu_pct) < 5 AND max(f.cpu_pct) < 12 AND count(*) > 100
       AND coalesce(cost.monthly, 0) > 5
  `);

  return rows.map(r => ({
    rule_id: 'idle-compute',
    resource_id: r.resource_id,
    project_name: r.project_name,
    title: `Terminate idle ${shortName(r.resource_id)}`,
    detail: `${r.avg_cpu}% CPU averaged over 14 days · max ${r.max_cpu}% · ${r.region || r.cloud}`,
    monthly_saving: Number(r.monthly_cost),
    risk: 'low',
    impact: Number(r.monthly_cost) > 500 ? 'high' : 'med',
    evidence: { avg_cpu: r.avg_cpu, min_cpu: r.min_cpu, max_cpu: r.max_cpu, samples: r.samples, monthly_cost: r.monthly_cost },
  }));
}

/**
 * Rule 2 — rightsizing. Sustained CPU between 5% and 25% with adequate memory
 * headroom suggests one size down recovers roughly 35% of the run cost.
 */
async function ruleRightsize() {
  const { rows } = await query(`
    SELECT f.resource_id, r.cloud, r.region, r.type,
           avg(f.cpu_pct)::numeric(6,2) AS avg_cpu,
           avg(f.mem_pct)::numeric(6,2) AS avg_mem,
           coalesce(cost.monthly, 0)    AS monthly_cost,
           t.tag_value                  AS project_name
      FROM fact_metric_hourly f
      JOIN dim_resource r ON r.resource_id = f.resource_id
      LEFT JOIN LATERAL (
        SELECT sum(billed_cost) / 30 AS monthly FROM fact_cost_daily fc
         WHERE fc.resource_id = f.resource_id AND fc.usage_date >= CURRENT_DATE - 30
      ) cost ON true
      LEFT JOIN bridge_tag t ON t.resource_id = f.resource_id AND t.tag_key = 'project_name'
     WHERE f.metric_hour >= now() - interval '${HOURS_LOOKBACK} hours'
     GROUP BY f.resource_id, r.cloud, r.region, r.type, cost.monthly, t.tag_value
    HAVING avg(f.cpu_pct) BETWEEN 5 AND 25 AND avg(f.mem_pct) < 55
       AND coalesce(cost.monthly, 0) > 20
  `);

  return rows.map(r => ({
    rule_id: 'rightsize',
    resource_id: r.resource_id,
    project_name: r.project_name,
    title: `Rightsize ${shortName(r.resource_id)} one size down`,
    detail: `${r.avg_cpu}% CPU, ${r.avg_mem}% memory over 14 days · ${r.region || r.cloud}`,
    monthly_saving: Number(r.monthly_cost) * 0.35,
    risk: 'low',
    impact: Number(r.monthly_cost) * 0.35 > 400 ? 'high' : 'med',
    evidence: { avg_cpu: r.avg_cpu, avg_mem: r.avg_mem, monthly_cost: r.monthly_cost, factor: 0.35 },
  }));
}

/**
 * Rule 3 — unattached storage. No metric series and a storage-shaped service
 * means the disk is billed but doing nothing.
 */
async function ruleUnattachedDisk() {
  const { rows } = await query(`
    SELECT c.resource_id, c.provider, c.service,
           sum(c.billed_cost) / 30 AS monthly_cost,
           t.tag_value AS project_name
      FROM fact_cost_daily c
      LEFT JOIN fact_metric_hourly m ON m.resource_id = c.resource_id
      LEFT JOIN bridge_tag t ON t.resource_id = c.resource_id AND t.tag_key = 'project_name'
     WHERE c.usage_date >= CURRENT_DATE - 30
       AND c.service_category = 'storage'
       AND m.resource_id IS NULL
     GROUP BY c.resource_id, c.provider, c.service, t.tag_value
    HAVING sum(c.billed_cost) / 30 > 2
  `);

  return rows.map(r => ({
    rule_id: 'unattached-storage',
    resource_id: r.resource_id,
    project_name: r.project_name,
    title: `Delete unattached ${r.service} volume`,
    detail: `billed ${money(r.monthly_cost)}/mo with no metrics for 30 days · ${r.provider.toUpperCase()}`,
    monthly_saving: Number(r.monthly_cost),
    risk: 'med',
    impact: Number(r.monthly_cost) > 300 ? 'high' : 'med',
    evidence: { monthly_cost: r.monthly_cost, service: r.service, months_observed: 1 },
  }));
}

/**
 * Rule 4 — commitment coverage. Steady-state compute with no reservation is
 * the largest single lever. Assumes a 28% discount for a one-year term.
 */
async function ruleCommitmentGap() {
  const { rows } = await query(`
    WITH steady AS (
      SELECT c.provider, t.tag_value AS project_name,
             sum(c.billed_cost) AS monthly
        FROM fact_cost_daily c
        LEFT JOIN bridge_tag t ON t.resource_id = c.resource_id AND t.tag_key = 'project_name'
       WHERE c.usage_date >= CURRENT_DATE - 30
         AND c.service_category IN ('compute','db')
       GROUP BY c.provider, t.tag_value
      HAVING sum(c.billed_cost) > 3000
    )
    SELECT * FROM steady
  `);
  const coverage = Number(process.env.COMMITMENT_COVERAGE || 0.35);
  return rows.map(r => ({
    rule_id: 'commitment-gap',
    resource_id: `commitment:${r.provider}:${r.project_name || 'unallocated'}`,
    project_name: r.project_name,
    title: `Buy a 1-year commitment for ${r.project_name || r.provider.toUpperCase()} compute`,
    detail: `${money(r.monthly)}/mo steady-state across compute and database · ${Math.round(coverage * 100)}% already covered`,
    monthly_saving: Number(r.monthly) * (1 - coverage) * 0.28,
    risk: 'low',
    impact: 'high',
    evidence: { monthly_run_rate: r.monthly, coverage, discount: 0.28, provider: r.provider },
  }));
}

/**
 * Rule 5 — expiring project. Not a cost saving but an operational one: a
 * project past its End_Date is either extended or decommissioned.
 */
async function ruleExpiringProject() {
  const { rows } = await query(`
    SELECT p.project_name, p.owner, p.end_date, p.end_date - CURRENT_DATE AS days_left,
           COALESCE((
             SELECT sum(c.billed_cost) FROM fact_cost_daily c
               JOIN bridge_tag t ON t.resource_id = c.resource_id AND t.tag_key = 'project_name'
              WHERE t.tag_value = p.project_name AND c.usage_date >= CURRENT_DATE - 30
           ), 0) / 30 AS monthly_cost
      FROM dim_project p
     WHERE p.end_date IS NOT NULL AND p.end_date - CURRENT_DATE <= 45
  `);
  return rows.map(r => ({
    rule_id: 'project-end-date',
    resource_id: `project:${r.project_name}`,
    project_name: r.project_name,
    title: r.days_left < 0
      ? `${r.project_name} is past its end date — extend or decommission`
      : `${r.project_name} ends in ${r.days_left} days`,
    detail: `${money(r.monthly_cost)}/mo still running · owner ${r.owner || 'unassigned'}`,
    monthly_saving: r.days_left < 0 ? Number(r.monthly_cost) : 0,
    risk: 'low',
    impact: r.days_left < 0 ? 'high' : 'med',
    evidence: { end_date: r.end_date, days_left: r.days_left, monthly_cost: r.monthly_cost },
  }));
}

/** Tag hygiene: spend that cannot be charged to a project. */
async function ruleUntaggedSpend() {
  const { rows } = await query(`
    SELECT c.provider, sum(c.billed_cost)/30 AS monthly_cost
      FROM fact_cost_daily c
      LEFT JOIN bridge_tag t ON t.resource_id = c.resource_id AND t.tag_key = 'project_name'
     WHERE c.usage_date >= CURRENT_DATE - 30 AND (t.tag_value IS NULL OR t.tag_value = '')
     GROUP BY c.provider HAVING sum(c.billed_cost)/30 > 200
  `);
  return rows.map(r => ({
    rule_id: 'untagged-spend',
    resource_id: `untagged:${r.provider}`,
    project_name: null,
    title: `Tag ${money(r.monthly_cost)}/mo of unallocated ${r.provider.toUpperCase()} spend`,
    detail: 'rows with no Project_Name tag — invisible to showback until tagged',
    monthly_saving: 0,
    risk: 'low',
    impact: 'med',
    evidence: { monthly_cost: r.monthly_cost, provider: r.provider },
  }));
}

/* ---------------- runner ---------------- */

export async function scoreAll() {
  const rules = [
    ['idle-compute', ruleIdleCompute],
    ['rightsize', ruleRightsize],
    ['unattached-storage', ruleUnattachedDisk],
    ['commitment-gap', ruleCommitmentGap],
    ['project-end-date', ruleExpiringProject],
    ['untagged-spend', ruleUntaggedSpend],
  ];

  const found = [];
  for (const [name, fn] of rules) {
    try {
      const out = await fn();
      found.push(...out);
    } catch (err) {
      console.error(`[rules] ${name} failed: ${err.message}`);
    }
  }

  await withIngestTx(async client => {
    for (const rec of found) {
      await client.query(`
        INSERT INTO fact_recommendation
          (rule_id, resource_id, project_name, title, detail, monthly_saving, risk, impact, evidence, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open')
        ON CONFLICT (rule_id, resource_id) DO UPDATE
           SET title = EXCLUDED.title,
               detail = EXCLUDED.detail,
               monthly_saving = EXCLUDED.monthly_saving,
               risk = EXCLUDED.risk,
               impact = EXCLUDED.impact,
               evidence = EXCLUDED.evidence,
               updated_at = now()
         WHERE fact_recommendation.status = 'open'
      `, [rec.rule_id, rec.resource_id, rec.project_name, rec.title, rec.detail,
          rec.monthly_saving.toFixed(2), rec.risk, rec.impact, rec.evidence]);
    }

    // Expire recommendations that no longer reproduce.
    const keys = found.map(r => `${r.rule_id}|${r.resource_id}`);
    if (keys.length) {
      await client.query(`
        UPDATE fact_recommendation
           SET status = 'expired', updated_at = now()
         WHERE status = 'open'
           AND (rule_id || '|' || resource_id) <> ALL($1::text[])
      `, [keys]);
    }
  });

  return found.length;
}

const money = v => '$' + Math.round(Number(v)).toLocaleString('en-US');
const shortName = id => {
  const parts = String(id).split('/');
  const last = parts[parts.length - 1] || id;
  return last.length > 44 ? last.slice(0, 41) + '…' : last;
};
