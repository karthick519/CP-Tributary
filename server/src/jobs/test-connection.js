// Connection test job — the same checks the Connect wizard runs, from the CLI.
//   npm run test:conn -- az
//   npm run test:conn -- aws
//   npm run test:conn -- gcp
//   npm run test:conn            → all configured clouds

const which = processargv(2);

function processargv(i) { return process.argv[i]; }

const MODULES = { az: () => import('../azure/reader.js'), aws: () => import('../aws/reader.js'), gcp: () => import('../gcp/reader.js') };

async function runOne(key) {
  const mod = await MODULES[key]();
  const checks = await mod.testConnection();
  const failed = checks.filter(c => !c.ok);
  console.log(`\n${key.toUpperCase()}`);
  for (const c of checks) {
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.label}${c.detail ? ' — ' + c.detail : ''}`);
  }
  return failed.length;
}

const targets = which ? [which] : ['az', 'aws', 'gcp'];
let failures = 0;
for (const t of targets) {
  if (!MODULES[t]) { console.error(`unknown provider ${t}`); process.exit(2); }
  try { failures += await runOne(t); }
  catch (err) { failures++; console.error(`\n${t.toUpperCase()}\n  ERROR ${err.message}`); }
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
