-- Tributary schema — PostgreSQL 16
-- Applied by `npm run migrate`. Idempotent.

CREATE TABLE IF NOT EXISTS dim_project (
  project_name      text PRIMARY KEY,
  owner             text,
  end_date          date,
  end_date_history  jsonb NOT NULL DEFAULT '[]'::jsonb,
  cost_centre       text,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dim_resource (
  resource_id   text PRIMARY KEY,
  cloud         text NOT NULL CHECK (cloud IN ('az','aws','gcp')),
  type          text,
  region        text,
  state         text,
  first_seen    timestamptz NOT NULL DEFAULT now(),
  last_seen     timestamptz NOT NULL DEFAULT now(),
  raw           jsonb
);
CREATE INDEX IF NOT EXISTS dim_resource_cloud_idx ON dim_resource (cloud);

-- Tags normalised to a long shape so one query serves every cloud.
CREATE TABLE IF NOT EXISTS bridge_tag (
  resource_id text NOT NULL,
  tag_key     text NOT NULL,          -- project_name | project_owner | end_date | other
  tag_value   text,
  PRIMARY KEY (resource_id, tag_key)
);
CREATE INDEX IF NOT EXISTS bridge_tag_key_val_idx ON bridge_tag (tag_key, tag_value);

CREATE TABLE IF NOT EXISTS dim_user (
  entra_object_id text PRIMARY KEY,
  email           text UNIQUE NOT NULL,
  name            text,
  role            text NOT NULL CHECK (role IN ('Admin','Approver','Viewer')),
  project_scope   text[] NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'active',
  mfa             boolean NOT NULL DEFAULT false,
  last_active     timestamptz,
  added_at        timestamptz NOT NULL DEFAULT now()
);

-- ---------- facts ----------
CREATE TABLE IF NOT EXISTS fact_cost_daily (
  usage_date     date        NOT NULL,
  resource_id    text        NOT NULL,
  provider       text        NOT NULL,
  service        text,
  service_category text,
  billed_cost    numeric(18,6) NOT NULL DEFAULT 0,
  effective_cost numeric(18,6) NOT NULL DEFAULT 0,
  usage_quantity numeric(18,6),
  currency       text NOT NULL DEFAULT 'USD',
  PRIMARY KEY (usage_date, resource_id, provider, service)
) PARTITION BY RANGE (usage_date);

CREATE TABLE IF NOT EXISTS fact_metric_hourly (
  metric_hour  timestamptz NOT NULL,
  resource_id  text        NOT NULL,
  cpu_pct      numeric(5,2),
  mem_pct      numeric(5,2),
  requests     bigint,
  errors       bigint,
  latency_p95  numeric(10,2),
  PRIMARY KEY (metric_hour, resource_id)
) PARTITION BY RANGE (metric_hour);

CREATE TABLE IF NOT EXISTS fact_recommendation (
  id             bigserial PRIMARY KEY,
  rule_id        text NOT NULL,
  resource_id    text,
  project_name   text,
  title          text NOT NULL,
  detail         text,
  monthly_saving numeric(14,2) NOT NULL DEFAULT 0,
  risk           text NOT NULL DEFAULT 'low',
  impact         text NOT NULL DEFAULT 'med',
  evidence       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','rejected','applied','expired')),
  first_seen     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, resource_id)
);
CREATE INDEX IF NOT EXISTS fact_rec_status_idx ON fact_recommendation (status, monthly_saving DESC);

CREATE TABLE IF NOT EXISTS fact_approval (
  id                bigserial PRIMARY KEY,
  recommendation_id bigint NOT NULL REFERENCES fact_recommendation(id) ON DELETE CASCADE,
  decided_by        text NOT NULL,
  decided_at        timestamptz NOT NULL DEFAULT now(),
  outcome           text NOT NULL,
  ticket_ref        text
);

CREATE TABLE IF NOT EXISTS fact_audit (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  actor   text,
  action  text NOT NULL,
  entity  text,
  before  jsonb,
  after   jsonb
);
CREATE INDEX IF NOT EXISTS fact_audit_at_idx ON fact_audit (at DESC);

CREATE TABLE IF NOT EXISTS job_run (
  id             bigserial PRIMARY KEY,
  job            text NOT NULL,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  source_watermark text,
  rows           bigint,
  status         text NOT NULL DEFAULT 'running',
  error          text
);
CREATE INDEX IF NOT EXISTS job_run_job_idx ON job_run (job, started_at DESC);

-- ---------- partitions ----------
-- Creates a monthly partition if it does not exist. Safe to call repeatedly.
CREATE OR REPLACE FUNCTION tributary_ensure_partition(p_table text, p_month date)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  start_date date := date_trunc('month', p_month)::date;
  end_date   date := (date_trunc('month', p_month) + interval '1 month')::date;
  part_name  text := format('%s_%s', p_table, to_char(start_date, 'YYYYMM'));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = part_name) THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
      part_name, p_table, start_date, end_date);
  END IF;
END $$;

-- Reporting views: one row per project per day, provider columns split.
CREATE OR REPLACE VIEW v_cost_daily AS
SELECT c.usage_date,
       COALESCE(t.tag_value, 'Unallocated')                AS project_name,
       c.provider,
       c.service_category,
       sum(c.billed_cost)::numeric(18,2)                    AS billed_cost
  FROM fact_cost_daily c
  LEFT JOIN bridge_tag t
         ON t.resource_id = c.resource_id AND t.tag_key = 'project_name'
 GROUP BY 1, 2, 3, 4;

CREATE OR REPLACE VIEW v_project_state AS
SELECT p.project_name, p.owner, p.end_date,
       p.end_date - CURRENT_DATE AS days_left,
       COALESCE(sum(c.billed_cost) FILTER (WHERE c.usage_date >= date_trunc('month', CURRENT_DATE)), 0) AS mtd_cost
  FROM dim_project p
  LEFT JOIN bridge_tag t ON t.tag_key = 'project_name' AND t.tag_value = p.project_name
  LEFT JOIN fact_cost_daily c ON c.resource_id = t.resource_id
 GROUP BY p.project_name, p.owner, p.end_date;


-- ---------- connections ----------
-- Secrets are never stored here. secret_refs holds where each one lives
-- (a Key Vault URI or a 0600 file path), never the value itself.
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

COMMENT ON TABLE  cloud_connection            IS 'Cloud and database connections. Admin only.';
COMMENT ON COLUMN cloud_connection.secret_refs IS 'Where each secret lives: vault:// or file://. Never the value.';

GRANT SELECT, INSERT, UPDATE ON cloud_connection TO tributary_app;
