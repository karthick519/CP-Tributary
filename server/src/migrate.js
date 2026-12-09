// Migration runner. Applies schema.sql, then guarantees partitions for the
// current month and the next three so ingest never fails on a missing one.
//
//   npm run migrate
//   npm run migrate -- --seed-users   (also inserts the three bootstrap admins)

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pool } from './db.js';

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(join(here, 'schema.sql'), 'utf8');

const seed = process.argv.includes('--seed-users');
const SEED_USERS = [
  ['arun.kumar@changepond.com', 'Arun Kumar', 'Admin', []],
  ['vikram.nair@changepond.com', 'Vikram Nair', 'Admin', []],
  ['priya.raman@changepond.com', 'Priya Raman', 'Approver', ['Phoenix ERP']],
  ['meera.s@changepond.com', 'Meera Subramanian', 'Approver', ['Insight Analytics']],
  ['divya.l@changepond.com', 'Divya Lakshmanan', 'Viewer', ['Sentinel QA Automation']],
];

try {
  console.log('[migrate] applying schema…');
  await pool.query(sql);

  // Ensure partitions for this month and the next three.
  for (const table of ['fact_cost_daily', 'fact_metric_hourly']) {
    for (let m = 0; m < 4; m++) {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() + m);
      await pool.query('SELECT tributary_ensure_partition($1,$2)', [table, d.toISOString().slice(0, 10)]);
    }
  }
  console.log('[migrate] partitions ensured');

  if (seed) {
    for (const [email, name, role, projects] of SEED_USERS) {
      await pool.query(`
        INSERT INTO dim_user (entra_object_id, email, name, role, project_scope)
        VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (email) DO NOTHING`,
        [email, email, name, role, projects]);
    }
    console.log(`[migrate] seeded ${SEED_USERS.length} users`);
  }

  console.log('[migrate] done');
} catch (err) {
  console.error('[migrate] failed:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end().catch(() => {});
}
