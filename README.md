# Tributary — complete application source

Multi-cloud cost and operations portal for Changepond. Azure, AWS and Google Cloud
billing, utilisation, recommendations and service health in one place.

This is the **entire application**: frontend, backend, database, pipeline and docs.

---

## What is in here

```
tributary-app/
├── web/                      the portal — no build step, plain HTML/CSS/JS
│   ├── Tributary.html        shell: login, 8 views, modals, drawers, wizards
│   ├── styles.css            design tokens + base components
│   ├── tributary*.css        6 stylesheets, one per surface
│   ├── tributary.js          data, state, KPIs, charts, routing  ← load first
│   ├── tributary-*.js        9 scripts, loaded in a fixed order
│   └── assets/               Changepond wordmark
│
├── server/                   the API — Express + PostgreSQL
│   ├── src/index.js          20 endpoints, Entra token verification, RBAC
│   ├── src/normalise.js      FOCUS mapping for three clouds
│   ├── src/rules.js          six deterministic recommendation rules
│   ├── src/azure|aws|gcp/    one connector per cloud
│   ├── src/jobs/             billing ingest, metrics ingest, scoring, connection test
│   ├── src/schema.sql        tables, views, partitions
│   └── .env.example          every setting, documented
│
├── sql/                      standalone database scripts
│   ├── tributary_all_queries.sql   run this — one file, one go
│   └── tributary_db_setup.sql      same, sectioned, for reference
│
├── pipelines/
│   └── azure-pipelines.yml   validate → build → migrate → deploy → smoke
│
├── docs/                     printable guides (add these yourself)
└── .gitignore
```

---

## Quick start

### 1. Database

```bash
createdb tributary
psql -h localhost -U postgres -d tributary -f sql/tributary_all_queries.sql
```

Creates 10 tables, 5 views, 4 roles, month partitions and seed data. Idempotent —
safe to run twice. Change the four `CHANGE_ME_*` passwords and five
`CHANGE_ME-*-object-id` values first.

### 2. API

```bash
<<<<<<< HEAD
cd server
=======
>>>>>>> 58fa6d5 (first commit)
npm install                  # creates package-lock.json — commit it
cp .env.example /etc/tributary/env
# edit: credentials, then chmod 640, chown root:tributary
npm run migrate              # idempotent; also ensures partitions
npm run test:conn -- az      # six checks, names the missing grant
npm start                    # → http://localhost:8080/api/health
```

### 3. Portal

```bash
cd web
python3 -m http.server 3000   # any static server works
# → http://localhost:3000/Tributary.html
```

Sign in with `arun.kumar@changepond.com`, any password of 6+ characters, code `246810`.

To point the portal at the API, edit the one line in `Tributary.html`:

```html
window.TRIBUTARY_API = "/api";     <!-- or http://host:8080/api -->
```

The badge in the topbar tells you which mode you are in: **Live** (lime) when the API
answers, **Sample data** (amber) when it does not.

---

## How the pieces fit

```
   web/  ──fetch──▶  server/  ──▶  PostgreSQL
   static            Express        facts, tags, recommendations
                     │
                     ├──▶ Azure   Cost Management, Resource Graph, Monitor
                     ├──▶ AWS     CUR 2.0 on S3, Cost Explorer, CloudWatch
                     └──▶ GCP     BigQuery billing export, Monitoring
```

The portal is deliberately dependency-free — no bundler, no framework. It reads
`/api/bootstrap` on load and re-renders every view from real rows. If the API is
unreachable it keeps its seeded sample data and says so, rather than showing
invented numbers as if they were real.

---

## What works, and what does not

| Area | Status |
|---|---|
| Azure / AWS / GCP connectors | **Real** — live API calls, read-only |
| Cost facts, resources, tags | **Real** — written to PostgreSQL |
| Six recommendation rules | **Real** — evidence stored for every figure |
| Approvals, tag edits, end-date extension | **Real** — persisted and audited |
| RBAC | **Real** in the API (SQL-level scope) and in the UI (CSS-gated) |
| Cloud + database connection wizards | **Real** — write to the API; secrets to the vault |
| Service health SLOs / deploys / incidents | **Seeded** — needs a monitoring source |
| PDF export | **Not implemented** — CSV works |
| Sign-in | **Simulated** — replace with MSAL before production |

---

## Before production

1. **Rotate the credentials shared during development.** The Azure certificate
   password and AWS ExternalId were pasted in plain text. Both need regenerating.
2. **Replace the simulated login** with an MSAL redirect. The role must come from
   the Entra app-role claim, never from the client.
3. **Grant `Reader` on Azure** at tenant root — Cost Management Reader does not
   include `resources/read`, and the inventory page is empty without it.
4. **Enable AWS Compute Optimizer** at the organisation level.
5. **Confirm the Google Cloud detailed billing export** — service-level only
   makes rightsizing impossible.
6. **Commit `server/package-lock.json`.** It does not exist yet; the pipeline
   refuses to deploy without it.

---

## Script load order matters

`tributary.js` defines the helpers every later file uses — `$`, `css()`, `fmt()`,
`toast()`, `PROV`, `BUS`, `PROJECT_END`, `route()`, `renderShowback()`. Load in this
order, or half the page silently fails to render:

```
tributary.js → widgets → reports → admin → inventory → ops
  → connect → db → api → persist
```

`tributary-admin.js` defines `applyAccess()`, which the router depends on.
`tributary-persist.js` depends on `tributary-api.js` having set `window.tribApi`.

---

## Documentation

The three printable guides and the architecture document live alongside this code:

- **Configuration Guide** — cloud connection setup, full permission matrix
- **Deployment Runbook** — Azure portal clicks, on-prem Ubuntu install
- **Database Setup** — schema reference, companion to `sql/`
- **Architecture and Readiness** — print-ready A4, for access approvals

---

## Conventions

- **Asset versioning:** every CSS and JS reference carries `?v=N`. A stale
  stylesheet looks like a broken layout, and it bit us twice. Bump on every
  release.
- **Component CSS is scoped.** A global `.hd` rule once restyled the connection
  cards into a vertical stack; keep selectors scoped to their surface.
- **Role gating is CSS-first** (`body[data-role]`), because rows are re-rendered
  from templates. Inline `display:none` is lost on every re-render — that was a
  real permission leak.
- **Server-side scope is the real control.** Hiding a column is not access control.
