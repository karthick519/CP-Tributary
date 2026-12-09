# Tributary API

The engine behind the portal. Real calls to Azure, AWS and Google Cloud; real
PostgreSQL storage; deterministic recommendations with stored evidence.

The front end already talks to it. If this service answers on `/api`, the UI
renders live figures and shows a **Live** badge in the topbar. If it does not,
the UI keeps its seeded sample data and shows **Sample data** — it never
pretends.

---

## What is real and what still isn't

| Module | Status |
|---|---|
| Azure cost query, Resource Graph, metrics | **Real** — certificate auth, no secret |
| AWS CUR read, Cost Explorer, CloudWatch | **Real** — role assumption with ExternalId |
| Google Cloud BigQuery billing, Monitoring | **Real** — service account |
| Daily cost facts, resource + tag inventory | **Real** — written to PostgreSQL |
| Recommendations | **Real** — six deterministic rules, evidence stored |
| Approval → database + audit trail | **Real** |
| Project end-date extension | **Real** in the database; the cloud tag write is queued |
| Portal sign-in | **Real** — Entra ID token verification, app roles |
| SLOs, deploys, incidents, service health signals | **Not yet** — need a monitoring source. The endpoints exist and return empty. |
| Reports PDF rendering | **Not yet** — CSV is served from the API data |
| Connection wizard → vault | **Not yet** — the wizard stores locally; wire `POST /api/connections` |

Being honest about the last four matters more than the count of working ones.

---

## Install

```bash
sudo -u tributary git clone <repo> /opt/tributary/app
cd /opt/tributary/app/server
sudo -u tributary npm ci --omit=dev
```

Node 20 or newer. No build step.

## Configure

```bash
sudo install -m 640 -o root -g tributary .env.example /etc/tributary/env
sudo -u tributary nano /etc/tributary/env      # or copy the values from the runbook
```

Secrets are read from `SECRET_SOURCE`:

- `file` — `/etc/tributary/secrets/<name>`, mode 600. **Use this on the Ubuntu host.**
- `vault` — Azure Key Vault through the managed identity. Requires Azure Arc.
- `env` — last resort, for local development only.

The files the app expects in `SECRET_DIR`:

```
aws-bootstrap-key-id
aws-bootstrap-secret
aws-external-id
```

Plus the certificate at `AZURE_CERT_PATH` and, on Google Cloud, `GCP_KEY_PATH`.

## Migrate

```bash
sudo -u tributary npm run migrate -- --seed-users
```

Creates the schema, guarantees partitions for the current and next three
months, and optionally seeds five users so you can sign in before Entra ID is
wired.

## Test the connections before trusting them

```bash
sudo -u tributary npm run test:conn -- az
sudo -u tributary npm run test:conn -- aws
sudo -u tributary npm run test:conn -- gcp
```

Each prints a pass or fail per check, with the reason. These are the same
checks the Connect wizard runs, so a failure here is the failure you would see
in the UI.

On the current Changepond setup, expect **one failure per cloud**:

- **Azure** — *Resource metadata readable*. The `Reader` role is not granted at
  tenant root. Cost Management Reader does not include
  `Microsoft.Resources/resources/read`, and Tag Contributor deliberately grants
  tag access without access to the entity.
- **AWS** — *Compute Optimizer enrolled*. Set `AWS_OPTIMIZER_ENROLLED=true` once
  enrolment is confirmed at organization level.
- **Google Cloud** — *Resource-level detail present*. Only the service-level
  export is enabled.

## Run

```bash
sudo systemctl enable --now tributary-api
sudo systemctl status tributary-api
curl -s localhost:8080/api/health
```

## Ingest

```bash
npm run ingest:billing                 # yesterday, all three clouds
npm run ingest:billing -- 2026-12-01 2026-12-07   # backfill a week
npm run ingest:metrics                 # last 24h of CPU and memory
npm run score                       # recompute recommendations
```

Cron, as installed by the runbook:

```
30 2  * * *  tributary  node /opt/tributary/app/server/src/jobs/ingest-billing.js
*/15 * * * * tributary  node /opt/tributary/app/server/src/jobs/ingest-metrics.js
15 3  * * *  tributary  node /opt/tributary/app/server/src/jobs/score-rules.js
```

Every run writes a row to `job_run`, so `/api/ops/jobs` can report staleness.
An export that stops moving is the highest-impact failure in a tool like this,
and it is the one that fails silently.

---

## API

All endpoints are under `/api` and require a bearer token in production.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness plus database ping |
| GET | `/bootstrap` | Everything the UI needs on first paint |
| GET | `/cost/daily?from&to` | Daily spend by provider |
| GET | `/cost/services?from&to` | Spend by service category |
| GET | `/showback?from&to` | Spend by project, split by cloud |
| GET | `/tags/compliance` | Tagged vs untagged resource counts |
| GET | `/recommendations?status` | Ranked recommendations |
| POST | `/recommendations/:id/approve` | Records approval and a ticket reference |
| POST | `/recommendations/:id/reject` | Records rejection |
| GET | `/inventory?q&cloud&limit&offset` | Resource list with resolved tags |
| PATCH | `/inventory/:resourceId/tags` | Writes the three mandatory tags |
| POST | `/projects/:project/extend` | Extends End Date on every resource in the project |
| GET | `/ops/jobs` | Job ledger plus freshness verdict |
| GET | `/users` · PATCH `/users/:email` | Admin only |
| GET | `/audit` | Admin only |

### Access control

Enforced in the API, not the interface.

- Role comes from the token's app roles: `Tributary.Admin`, `Tributary.Approver`,
  `Tributary.Viewer`.
- Project scope comes from `dim_user.project_scope`. An Admin or a user with an
  empty scope sees everything; anyone else sees only their projects, and every
  query filters on it.
- Approvals check scope before writing: an Approver cannot approve a
  recommendation outside their projects.

Hiding a column is not access control. Scope is applied in SQL.

### Development bypass

For local work only:

```bash
AUTH_DEV_BYPASS=true npm start
curl -H 'x-dev-user: arun.kumar@changepond.com' localhost:8080/api/bootstrap
```

`NODE_ENV=production` disables it regardless.

---

## Database

PostgreSQL 16. Nine tables, two partitioned fact tables, two reporting views.

```
dim_project · dim_resource · bridge_tag · dim_user
fact_cost_daily (monthly) · fact_metric_hourly (monthly)
fact_recommendation · fact_approval · fact_audit
job_run
```

`bridge_tag` is the important one: every cloud's tag bag is normalised to
`(resource_id, tag_key, tag_value)` with the key case-folded. Google Cloud's
lowercase labels, Azure's exact-case tags and AWS's key/value pairs all land in
the same three rows, which is why one query can answer for all three clouds.

Partition helper:

```sql
SELECT tributary_ensure_partition('fact_cost_daily', '2026-12-01');
```

Idempotent. The migration calls it for four months ahead; cron should call it
monthly, or a job will fail on the first day of a new month.

---

## The six rules

Every rule stores the rows that produced it in `evidence`, so any figure can be
recomputed. There is no model in this path, deliberately.

| Rule | Trigger | Saving |
|---|---|---|
| `idle-compute` | avg CPU < 5%, max < 12%, over 14 days | full monthly run cost |
| `rightsize` | avg CPU 5–25% and memory < 55% | 35% of run cost |
| `unattached-storage` | storage-category spend with no metric series for 30 days | full monthly cost |
| `commitment-gap` | steady compute or database spend above $3,000/mo | uncovered share × 28% |
| `project-end-date` | project within 45 days of, or past, its End Date | full cost once past |
| `untagged-spend` | spend with no Project Name | 0 — it is a hygiene prompt |

`COMMITMENT_COVERAGE` sets the assumed existing coverage (default 0.35). Set it
from the real number once you know it, or the commitment rule will overstate.

---

## Known gaps, in priority order

1. **AWS CUR is Parquet.** `parseCurCsv` handles CSV; production should read
   Parquet with `hyparquet` or DuckDB. Left explicit rather than hidden.
2. **CloudWatch is queried per resource.** Batch `GetMetricData` at 500 queries
   per call before pointing this at 46 accounts.
3. **Cloud tag writes are queued, not executed.** The database is updated and a
   `job_run` row records intent; the worker that calls Azure Tag API, AWS
   TagResources and GCP label update is the next piece.
4. **No SLO, deploy or incident feed.** Those screens need a monitoring source
   (Azure Monitor, or Prometheus if you prefer).
5. **`POST /api/connections` does not exist yet.** The wizard persists locally.
6. **No rate limiting.** Add it before exposing beyond the corporate network.

---

## Layout

```
server/
  package.json
  .env.example
  src/
    index.js              Express app, auth, all routes
    db.js                 pools, job ledger, audit
    schema.sql            tables, partitions, views
    migrate.js            runner
    secrets.js            vault → file → env resolution
    normalise.js          FOCUS mapping for three clouds
    rules.js              six deterministic rules
    azure/reader.js       certificate auth, cost, resource graph, metrics
    aws/reader.js         role assumption, S3 CUR, Cost Explorer
    gcp/reader.js         BigQuery billing, resource detail check
    jobs/
      ingest-billing.js
      ingest-metrics.js
      score-rules.js
      test-connection.js
```
