// Recommendation scoring job.

import { pool, startJob, finishJob } from '../../db.js';
import { scoreAll } from '../../rules.js';

const jobId = await startJob('score-rules');
try {
  const n = await scoreAll();
  await finishJob(jobId, { rows: n, status: 'ok' });
  console.log(`[score-rules] ${n} recommendations`);
} catch (err) {
  await finishJob(jobId, { status: 'error', error: err.message.slice(0, 900) });
  console.error(`[score-rules] ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end().catch(() => {});
}
