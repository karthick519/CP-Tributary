-- =====================================================================
--  Tributary — complete database setup
--  PostgreSQL 16 · Changepond Cloud CoE · v1.1 · December 2026
--
--  ALL QUERIES, NOTHING ELSE. Runs top to bottom in one go, in any client:
--      psql -h <host> -U <admin> -d tributary -f tributary_all_queries.sql
--  or paste the whole file into pgAdmin / DBeaver / Azure Data Studio.
--
--  • Wrapped in a single transaction — it either installs completely or
--    rolls back, leaving nothing half-built.
--  • Idempotent — running it twice is safe.
--  • No psql meta-commands, so a GUI client can execute it.
--  • pg_trgm is optional; if the server blocks extensions the install
--    continues and only the inventory search index is skipped.
--  • Replace every CHANGE_ME before running.
-- =====================================================================


BEGIN;

-- =====================================================================
--  1.  EXTENSIONS
-- =====================================================================
--  pg_trgm makes the inventory search (resource_id ILIKE '%q%') indexable.
--  It is the only extension required; everything else is built in.

DO $trgm$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm unavailable (%) - continuing without the trigram search index', SQLERRM;
END $trgm$;

-- =====================================================================
--  2.  ROLES
-- =====================================================================
--  Four roles, because a single role defeats the whole point of the split.
--  The API cannot write DDL; ingestion cannot delete; reports can only read.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tributary_dbo') THEN
    CREATE ROLE tributary_dbo LOGIN PASSWORD 'CHANGE_ME_dbo';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tributary_app') THEN
    CREATE ROLE tributary_app LOGIN PASSWORD 'CHANGE_ME_app';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tributary_ingest') THEN
    CREATE ROLE tributary_ingest LOGIN PASSWORD 'CHANGE_ME_ingest';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tributary_report') THEN
    CREATE ROLE tributary_report LOGIN PASSWORD 'CHANGE_ME_report';
  END IF;
END $$;

COMMENT ON ROLE tributary_dbo    IS 'Migrations and DDL only. Used by the deployment job.';
COMMENT ON ROLE tributary_app    IS 'API service. Read and write on data, never DDL.';
COMMENT ON ROLE tributary_ingest IS 'Ingestion jobs. Writes facts and dimensions.';
COMMENT ON ROLE tributary_report IS 'Reports and BI. Read-only on views.';

-- =====================================================================
--  3.  DATABASE-LEVEL PRIVILEGES
-- =====================================================================

GRANT CONNECT ON DATABASE tributary
  TO tributary_dbo, tributary_app, tributary_ingest, tributary_report;

GRANT USAGE ON SCHEMA public
  TO tributary_app, tributary_ingest, tributary_report;

-- Nobody gets CREATE on public. Only the dbo role creates objects,
-- and only from the migration job.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT  CREATE ON SCHEMA public TO tributary_dbo;

-- =====================================================================
--  4.  DIMENSIONS
-- =====================================================================

-- The six Changepond projects, plus Unallocated for untagged spend.
CREATE TABLE IF NOT EXISTS dim_project (
  project_name      text PRIMARY KEY,
  owner             text,
  end_date          date,
  end_date_history  jsonb NOT NULL DEFAULT '[]'::jsonb,
  cost_centre       text,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  dim_project            IS 'One row per project, driven by the Project_Name tag.';
COMMENT ON COLUMN dim_project.end_date   IS 'Project end date. Extendable; every change appends to end_date_history.';
COMMENT ON COLUMN dim_project.end_date_history IS 'Append-only audit of extensions: [{from,to,reason,by,at}].';

CREATE INDEX IF NOT EXISTS dim_project_end_date_idx
  ON dim_project (end_date) WHERE end_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS dim_project_owner_idx
  ON dim_project (owner);

-- =====================================================================
--  5.  RESOURCES
-- =====================================================================

CREATE TABLE IF NOT EXISTS dim_resource (
  resource_id  text PRIMARY KEY,
  cloud        text NOT NULL CHECK (cloud IN ('az','aws','gcp')),
  type         text,
  region       text,
  state        text,
  first_seen   timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now(),
  raw          jsonb
);

COMMENT ON TABLE  dim_resource        IS 'Every resource seen in a billing row, across all three clouds.';
COMMENT ON COLUMN dim_resource.cloud  IS 'az = Azure, aws = Amazon Web Services, gcp = Google Cloud.';
COMMENT ON COLUMN dim_resource.last_seen IS 'Updated on every ingest; used to detect deleted resources.';

CREATE INDEX IF NOT EXISTS dim_resource_cloud_idx   ON dim_resource (cloud);
CREATE INDEX IF NOT EXISTS dim_resource_type_idx    ON dim_resource (cloud, type);
CREATE INDEX IF NOT EXISTS dim_resource_lastseen_idx ON dim_resource (last_seen DESC);

-- Trigram index for the inventory search box. Skipped if the extension is absent.
DO $trgm$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS dim_resource_id_trgm_idx
      ON dim_resource USING gin (resource_id gin_trgm_ops);
  ELSE
    RAISE NOTICE 'skipping dim_resource_id_trgm_idx - pg_trgm not installed';
  END IF;
END $trgm$;

-- =====================================================================
--  6.  TAGS  —  the bridge that makes three clouds queryable as one
-- =====================================================================
--  Azure uses exact-case tags, AWS uses key/value pairs, Google Cloud uses
--  lowercase labels. All three are folded into (resource_id, tag_key,
--  tag_value) with the key lowercased, so one query answers for all clouds.

CREATE TABLE IF NOT EXISTS bridge_tag (
  resource_id  text NOT NULL
               REFERENCES dim_resource (resource_id) ON DELETE CASCADE,
  tag_key      text NOT NULL,
  tag_value    text,
  PRIMARY KEY (resource_id, tag_key)
);

COMMENT ON TABLE  bridge_tag          IS 'Tags normalised to a long shape. Keys are lowercased.';
COMMENT ON COLUMN bridge_tag.tag_key  IS 'project_name | project_owner | end_date | <other, lowercased>.';

CREATE INDEX IF NOT EXISTS bridge_tag_key_val_idx ON bridge_tag (tag_key, tag_value);
CREATE INDEX IF NOT EXISTS bridge_tag_project_idx ON bridge_tag (tag_value)
  WHERE tag_key = 'project_name';

-- =====================================================================
--  7.  USERS
-- =====================================================================

CREATE TABLE IF NOT EXISTS dim_user (
  entra_object_id  text PRIMARY KEY,
  email            text UNIQUE NOT NULL,
  name             text,
  role             text NOT NULL CHECK (role IN ('Admin','Approver','Viewer')),
  project_scope    text[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active','invited','suspended')),
  mfa              boolean NOT NULL DEFAULT false,
  last_active      timestamptz,
  added_at         timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  dim_user               IS 'Mirror of the Entra ID app-role assignments.';
COMMENT ON COLUMN dim_user.project_scope IS 'Empty array = all projects. Otherwise only these. Enforced in the API, not the UI.';
COMMENT ON COLUMN dim_user.role          IS 'Admin sees everything; Approver can approve; Viewer reads.';

CREATE INDEX IF NOT EXISTS dim_user_email_idx ON dim_user (lower(email));

-- =====================================================================
--  8.  FACTS  —  partitioned by month
-- =====================================================================
--  Two fact tables carry the volume. Both are RANGE-partitioned so a month
--  can be dropped or archived without touching the rest, and so the working
--  set stays small enough that indexes stay in memory.

CREATE TABLE IF NOT EXISTS fact_cost_daily (
  usage_date        date          NOT NULL,
  resource_id       text          NOT NULL,
  provider          text          NOT NULL CHECK (provider IN ('az','aws','gcp')),
  service           text          NOT NULL DEFAULT 'Unknown',
  service_category  text,
  billed_cost       numeric(18,6) NOT NULL DEFAULT 0,
  effective_cost    numeric(18,6) NOT NULL DEFAULT 0,
  usage_quantity    numeric(18,6),
  currency          text          NOT NULL DEFAULT 'USD',
  ingested_at       timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (usage_date, resource_id, provider, service)
) PARTITION BY RANGE (usage_date);

COMMENT ON TABLE  fact_cost_daily                 IS 'Daily cost per resource per service. Partitioned by month.';
COMMENT ON COLUMN fact_cost_daily.billed_cost     IS 'What the invoice shows (amortised where available).';
COMMENT ON COLUMN fact_cost_daily.effective_cost  IS 'What it actually costs after credits and discounts.';
COMMENT ON COLUMN fact_cost_daily.service_category IS 'compute | k8s | db | storage | ai | app | other.';

CREATE TABLE IF NOT EXISTS fact_metric_hourly (
  metric_hour  timestamptz  NOT NULL,
  resource_id  text         NOT NULL,
  cpu_pct      numeric(5,2),
  mem_pct      numeric(5,2),
  requests     bigint,
  errors       bigint,
  latency_p95  numeric(10,2),
  PRIMARY KEY (metric_hour, resource_id)
) PARTITION BY RANGE (metric_hour);

COMMENT ON TABLE fact_metric_hourly IS 'Hourly utilisation. Partitioned by month.';

-- =====================================================================
--  9.  RECOMMENDATIONS AND APPROVALS
-- =====================================================================

CREATE TABLE IF NOT EXISTS fact_recommendation (
  id              bigserial PRIMARY KEY,
  rule_id         text NOT NULL,
  resource_id     text,
  project_name    text,
  title           text NOT NULL,
  detail          text,
  monthly_saving  numeric(14,2) NOT NULL DEFAULT 0,
  risk            text NOT NULL DEFAULT 'low'  CHECK (risk IN ('low','med','high')),
  impact          text NOT NULL DEFAULT 'med'  CHECK (impact IN ('low','med','high')),
  evidence        jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','approved','rejected','applied','expired')),
  first_seen      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, resource_id)
);

COMMENT ON TABLE  fact_recommendation          IS 'Deterministic recommendations. No model is involved.';
COMMENT ON COLUMN fact_recommendation.evidence IS 'The rows that produced this figure, so any number can be re-derived for audit.';
COMMENT ON COLUMN fact_recommendation.rule_id  IS 'idle-compute | rightsize | unattached-storage | commitment-gap | project-end-date | untagged-spend.';

CREATE INDEX IF NOT EXISTS fact_rec_status_saving_idx
  ON fact_recommendation (status, monthly_saving DESC);
CREATE INDEX IF NOT EXISTS fact_rec_project_idx
  ON fact_recommendation (project_name, status);
CREATE INDEX IF NOT EXISTS fact_rec_evidence_idx
  ON fact_recommendation USING gin (evidence);

CREATE TABLE IF NOT EXISTS fact_approval (
  id                 bigserial PRIMARY KEY,
  recommendation_id  bigint NOT NULL
                     REFERENCES fact_recommendation (id) ON DELETE CASCADE,
  decided_by         text NOT NULL,
  decided_at         timestamptz NOT NULL DEFAULT now(),
  outcome            text NOT NULL CHECK (outcome IN ('approved','rejected','applied')),
  ticket_ref         text
);

COMMENT ON TABLE fact_approval IS 'Who decided what, when. Immutable once written.';

CREATE INDEX IF NOT EXISTS fact_approval_rec_idx ON fact_approval (recommendation_id);

-- =====================================================================
--  10.  AUDIT TRAIL
-- =====================================================================

CREATE TABLE IF NOT EXISTS fact_audit (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  actor   text,
  action  text NOT NULL,
  entity  text,
  before  jsonb,
  after   jsonb
);

COMMENT ON TABLE fact_audit IS 'Append-only. Every approval, tag edit, extension and user change lands here.';

CREATE INDEX IF NOT EXISTS fact_audit_at_idx     ON fact_audit (at DESC);
CREATE INDEX IF NOT EXISTS fact_audit_actor_idx  ON fact_audit (actor, at DESC);
CREATE INDEX IF NOT EXISTS fact_audit_action_idx ON fact_audit (action, at DESC);

-- =====================================================================
--  11.  JOB LEDGER
-- =====================================================================

CREATE TABLE IF NOT EXISTS job_run (
  id                bigserial PRIMARY KEY,
  job               text NOT NULL,
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  source_watermark  text,
  rows              bigint,
  status            text NOT NULL DEFAULT 'running'
                    CHECK (status IN ('running','ok','skipped','error','queued')),
  error             text
);

COMMENT ON TABLE job_run IS 'One row per ingest run. Drives the freshness alert — an export that stops moving is the highest-impact silent failure.';

CREATE INDEX IF NOT EXISTS job_run_job_idx ON job_run (job, started_at DESC);
CREATE INDEX IF NOT EXISTS job_run_status_idx ON job_run (status) WHERE status <> 'ok';

-- =====================================================================
--  12.  PARTITION HELPER
-- =====================================================================
--  Creates one monthly partition if absent. Idempotent, so cron can call it
--  on the first of every month without risk.

CREATE OR REPLACE FUNCTION tributary_ensure_partition(p_table text, p_month date)
RETURNS void
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_start date := date_trunc('month', p_month)::date;
  v_end   date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_name  text := format('%s_%s', p_table, to_char(v_start, 'YYYYMM'));
BEGIN
  IF p_table NOT IN ('fact_cost_daily','fact_metric_hourly') THEN
    RAISE EXCEPTION 'tributary_ensure_partition: unknown table %', p_table;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = v_name) THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
      v_name, p_table, v_start, v_end);
    RAISE NOTICE 'created partition %', v_name;
  END IF;
END
$fn$;

COMMENT ON FUNCTION tributary_ensure_partition(text, date)
  IS 'Creates a monthly partition if it does not exist. Call monthly from cron.';

-- =====================================================================
--  13.  VIEWS
-- =====================================================================

-- Cost with the project resolved from tags, ready for the Overview chart.
CREATE OR REPLACE VIEW v_cost_daily AS
SELECT c.usage_date,
       COALESCE(t.tag_value, 'Unallocated') AS project_name,
       c.provider,
       c.service_category,
       sum(c.billed_cost)::numeric(18,2)    AS billed_cost
  FROM fact_cost_daily c
  LEFT JOIN bridge_tag t
         ON t.resource_id = c.resource_id
        AND t.tag_key = 'project_name'
 GROUP BY 1, 2, 3, 4;

COMMENT ON VIEW v_cost_daily IS 'One row per day, project, provider and category. The basis of the Overview chart and showback.';

-- Per-project position, including how close the end date is.
CREATE OR REPLACE VIEW v_project_state AS
SELECT p.project_name,
       p.owner,
       p.end_date,
       (p.end_date - CURRENT_DATE)          AS days_left,
       COALESCE(sum(c.billed_cost)
                FILTER (WHERE c.usage_date >= date_trunc('month', CURRENT_DATE)), 0)
         ::numeric(18,2)                    AS mtd_cost
  FROM dim_project p
  LEFT JOIN bridge_tag t
         ON t.tag_key = 'project_name' AND t.tag_value = p.project_name
  LEFT JOIN fact_cost_daily c
         ON c.resource_id = t.resource_id
 GROUP BY p.project_name, p.owner, p.end_date;

COMMENT ON VIEW v_project_state IS 'Project, owner, end date, days remaining and month-to-date spend.';

-- Tag compliance per cloud, for the compliance ring.
CREATE OR REPLACE VIEW v_tag_compliance AS
SELECT r.cloud,
       count(*)::int                                              AS resources,
       count(*) FILTER (WHERE t.tag_value IS NOT NULL)::int        AS tagged,
       round(100.0 * count(*) FILTER (WHERE t.tag_value IS NOT NULL) / nullif(count(*),0), 1)
         AS pct_tagged
  FROM dim_resource r
  LEFT JOIN bridge_tag t
         ON t.resource_id = r.resource_id AND t.tag_key = 'project_name'
 GROUP BY r.cloud;

COMMENT ON VIEW v_tag_compliance IS 'Share of resources carrying a Project_Name, per cloud.';

-- Utilisation summary per resource, for the services table.
CREATE OR REPLACE VIEW v_resource_utilisation AS
SELECT m.resource_id,
       r.cloud,
       r.type,
       r.region,
       round(avg(m.cpu_pct), 2)  AS avg_cpu,
       round(avg(m.mem_pct), 2)  AS avg_mem,
       round(max(m.cpu_pct), 2)  AS peak_cpu,
       count(*)                  AS samples,
       max(m.metric_hour)        AS last_sample,
       max(t.tag_value) FILTER (WHERE t.tag_key = 'project_name') AS project_name
  FROM fact_metric_hourly m
  JOIN dim_resource r ON r.resource_id = m.resource_id
  LEFT JOIN bridge_tag t ON t.resource_id = m.resource_id
 WHERE m.metric_hour >= now() - interval '14 days'
 GROUP BY m.resource_id, r.cloud, r.type, r.region;

COMMENT ON VIEW v_resource_utilisation IS '14-day CPU and memory per resource, with its project. Drives rightsizing.';

-- Freshness: the check that matters most.
CREATE OR REPLACE VIEW v_ingest_freshness AS
SELECT j.job,
       max(j.finished_at) AS last_success,
       round(EXTRACT(EPOCH FROM (now() - max(j.finished_at))) / 3600.0, 1) AS hours_ago,
       CASE WHEN max(j.finished_at) IS NULL THEN true
            WHEN now() - max(j.finished_at) > interval '26 hours' THEN true
            ELSE false END AS is_stale
  FROM job_run j
 WHERE j.status = 'ok'
 GROUP BY j.job;

COMMENT ON VIEW v_ingest_freshness IS 'Hours since each job last succeeded. Alert when is_stale is true.';

-- =====================================================================
--  14.  GRANTS
-- =====================================================================

-- Default privileges: anything the dbo creates later inherits these,
-- so a new table is not accidentally world-writable.
ALTER DEFAULT PRIVILEGES FOR ROLE tributary_dbo IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tributary_app;
ALTER DEFAULT PRIVILEGES FOR ROLE tributary_dbo IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO tributary_ingest;
ALTER DEFAULT PRIVILEGES FOR ROLE tributary_dbo IN SCHEMA public
  GRANT SELECT ON TABLES TO tributary_report;
ALTER DEFAULT PRIVILEGES FOR ROLE tributary_dbo IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO tributary_app, tributary_ingest;

-- --- API role: read and write data, no DDL ---
GRANT SELECT, INSERT, UPDATE, DELETE ON
  dim_project, dim_resource, bridge_tag, dim_user,
  fact_recommendation, fact_approval, fact_audit, job_run
  TO tributary_app;
GRANT SELECT ON fact_cost_daily, fact_metric_hourly TO tributary_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tributary_app;
GRANT SELECT ON v_cost_daily, v_project_state, v_tag_compliance,
                v_resource_utilisation, v_ingest_freshness
  TO tributary_app, tributary_report;

-- Ingestion must not delete history, and must not touch users.
REVOKE DELETE ON fact_cost_daily, fact_metric_hourly FROM tributary_ingest;
GRANT SELECT, INSERT, UPDATE ON
  dim_project, dim_resource, bridge_tag, fact_recommendation, job_run
  TO tributary_ingest;
GRANT SELECT, INSERT ON fact_cost_daily, fact_metric_hourly TO tributary_ingest;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tributary_ingest;

-- Reports are strictly read-only, and only through views.
GRANT SELECT ON v_cost_daily, v_project_state, v_tag_compliance,
                v_resource_utilisation, v_ingest_freshness
  TO tributary_report;

-- --- Explicit denials: the split only works if these hold ---
REVOKE CREATE ON SCHEMA public FROM tributary_app, tributary_ingest, tributary_report;
REVOKE ALL ON dim_user FROM tributary_report;

-- =====================================================================
--  15.  SEED DATA
-- =====================================================================

INSERT INTO dim_project (project_name, owner, end_date, cost_centre) VALUES
  ('Phoenix ERP',            'Priya Raman',       '2027-06-30', 'CC-4100'),
  ('Atlas Customer Portal',  'Arun Kumar',        '2027-03-31', 'CC-4110'),
  ('Insight Analytics',      'Meera Subramanian', '2026-12-15', 'CC-4120'),
  ('Nimbus Shared Infra',    'Vikram Nair',       '2027-12-31', 'CC-4130'),
  ('Sentinel QA Automation', 'Divya Lakshmanan',  '2026-11-20', 'CC-4140'),
  ('Orion Mobile',           'Karthik Rajan',     '2027-01-10', 'CC-4150'),
  ('Unallocated',            NULL,                NULL,         NULL)
ON CONFLICT (project_name) DO NOTHING;

-- Bootstrap admins. Replace the object IDs with real Entra object IDs
-- before go-live; the API verifies tokens against them.
INSERT INTO dim_user (entra_object_id, email, name, role, project_scope, mfa) VALUES
  ('CHANGE_ME-arun-object-id',   'arun.kumar@changepond.com',  'Arun Kumar',        'Admin',    '{}',                 true),
  ('CHANGE_ME-vikram-object-id', 'vikram.nair@changepond.com', 'Vikram Nair',       'Admin',    '{}',                 true),
  ('CHANGE_ME-priya-object-id',  'priya.raman@changepond.com', 'Priya Raman',       'Approver', '{Phoenix ERP}',      true),
  ('CHANGE_ME-meera-object-id',  'meera.s@changepond.com',     'Meera Subramanian', 'Approver', '{Insight Analytics}',true),
  ('CHANGE_ME-karthik-object-id','karthik.rajan@changepond.com','Karthik Rajan',    'Viewer',   '{Orion Mobile}',     true)
ON CONFLICT (email) DO NOTHING;

-- =====================================================================
--  16.  PARTITIONS  —  current month and the next three
-- =====================================================================

SELECT tributary_ensure_partition('fact_cost_daily',    (date_trunc('month', CURRENT_DATE) + (n || ' month')::interval)::date)
  FROM generate_series(0,3) AS n;
SELECT tributary_ensure_partition('fact_metric_hourly', (date_trunc('month', CURRENT_DATE) + (n || ' month')::interval)::date)
  FROM generate_series(0,3) AS n;

COMMIT;

-- =====================================================================
--  CONNECTIONS
-- =====================================================================
--  Admin-managed cloud and database connections. Secrets live in the vault;
--  this table stores only where each one can be found.

CREATE TABLE IF NOT EXISTS cloud_connection (
  provider    text PRIMARY KEY CHECK (provider IN ('az','aws','gcp','database')),
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending','validating','connected','partial','error')),
  updated_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  cloud_connection             IS 'Cloud and database connections. Admin only.';
COMMENT ON COLUMN cloud_connection.secret_refs IS 'Where each secret lives: vault:// or file://. Never the value.';

GRANT SELECT, INSERT, UPDATE ON cloud_connection TO tributary_app;

-- =====================================================================
--  17.  VERIFICATION  —  run this; all counts should be as noted
-- =====================================================================

SELECT 'tables' AS check, count(*)::text AS value
  FROM information_schema.tables
 WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name NOT LIKE '%_20%'
UNION ALL
SELECT 'partitions', count(*)::text FROM pg_class
 WHERE relname ~ '^fact_(cost_daily|metric_hourly)_[0-9]{6}$'
UNION ALL
SELECT 'views', count(*)::text FROM information_schema.views WHERE table_schema='public'
UNION ALL
SELECT 'roles', count(*)::text FROM pg_roles WHERE rolname LIKE 'tributary_%'
UNION ALL
SELECT 'seed projects', count(*)::text FROM dim_project
UNION ALL
SELECT 'seed users', count(*)::text FROM dim_user;

-- Expected: tables 10 · partitions 8 · views 5 · roles 4 · seed projects 7 · seed users 5

-- =====================================================================
--  18.  ROLLBACK (commented — use only to reset a development database)
-- =====================================================================
--  DROP VIEW  IF EXISTS v_ingest_freshness, v_resource_utilisation,
--                        v_tag_compliance, v_project_state, v_cost_daily CASCADE;
--  DROP TABLE IF EXISTS job_run, fact_audit, fact_approval, fact_recommendation,
--                        fact_metric_hourly, fact_cost_daily,
--                        dim_user, bridge_tag, dim_resource, dim_project CASCADE;
--  DROP FUNCTION IF EXISTS tributary_ensure_partition(text, date);
--  DROP ROLE IF EXISTS tributary_report, tributary_ingest, tributary_app, tributary_dbo;

-- =====================================================================
--  End of script.
-- =====================================================================
