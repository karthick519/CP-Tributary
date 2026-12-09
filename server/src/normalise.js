// FOCUS normaliser.
// Every cloud's billing row is mapped to the open FOCUS 1.x shape so one table
// serves every screen: ServiceCategory, BilledCost, EffectiveCost, and the tags
// collapsed to the three Changepond mandates.

export const CATEGORY = {
  // normalised service categories the UI filters on
  compute: 'compute', kubernetes: 'k8s', database: 'db', storage: 'storage',
  ai: 'ai', app: 'app', network: 'app', analytics: 'db', other: 'other',
};

const AZ_SERVICE_MAP = [
  [/virtual machines|vmss|cloud services/i, 'compute'],
  [/kubernetes/i, 'k8s'],
  [/sql database|cosmos|database for postgres|mysql|managed instance/i, 'db'],
  [/storage|disk|blob|files/i, 'storage'],
  [/machine learning|cognitive|openai|synapse/i, 'ai'],
  [/app service|functions|logic apps|container apps/i, 'app'],
  [/bandwidth|front door|load balancer|nat|vpn|dns/i, 'app'],
];

const AWS_SERVICE_MAP = [
  [/^Amazon Elastic Compute Cloud/i, 'compute'],
  [/^Amazon Elastic Container Service for Kubernetes|^Amazon Elastic Kubernetes/i, 'k8s'],
  [/^Amazon Relational Database|^Amazon DynamoDB|^Amazon Aurora/i, 'db'],
  [/^Amazon Simple Storage Service|^Amazon Elastic Block Store/i, 'storage'],
  [/^Amazon SageMaker|^Amazon Bedrock/i, 'ai'],
  [/^AWS Lambda|^Amazon API Gateway/i, 'app'],
  [/^Amazon CloudFront|^Amazon Route 53|^AWS Data Transfer/i, 'app'],
];

const GCP_SERVICE_MAP = [
  [/^Compute Engine/i, 'compute'],
  [/^Google Kubernetes Engine/i, 'k8s'],
  [/^Cloud SQL|^BigQuery|^Cloud Spanner|^Firestore/i, 'db'],
  [/^Cloud Storage|^Persistent Disk/i, 'storage'],
  [/^Vertex AI|^Cloud AI/i, 'ai'],
  [/^App Engine|^Cloud Run|^Cloud Functions/i, 'app'],
  [/^Cloud Load Balancing|^Cloud CDN|^Networking/i, 'app'],
];

function categorise(maps, service) {
  for (const [re, cat] of maps) if (re.test(service || '')) return cat;
  return 'other';
}

/** Pick the three mandated tags out of a free-form tag bag, case-insensitively. */
export function extractTags(bag) {
  const out = {};
  const lower = Object.entries(bag || {}).map(([k, v]) => [String(k).toLowerCase(), v]);
  for (const [k, v] of lower) {
    if (!v) continue;
    const val = String(v).trim();
    if (!val) continue;
    if (k === 'project_name') out.project_name = val;
    else if (k === 'project_owner') out.project_owner = val;
    else if (k === 'end_date') out.end_date = normaliseDate(val);
  }
  return out;
}

function normaliseDate(v) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/**
 * Azure Cost Management FOCUS export row → internal fact.
 * Column names vary by export type; we accept the FOCUS names first and fall
 * back to the legacy AmortizedCost names.
 */
export function normaliseAzure(row) {
  const service = row.ServiceName || row.MeterCategory || row.serviceName || 'Unknown';
  const resourceId = (row.ResourceId || row.instanceId || '').toLowerCase() || null;
  return {
    usage_date: (row.UsageDate || row.date || row.ChargePeriodStart || '').toString().slice(0, 10),
    resource_id: resourceId || 'unallocated:az',
    provider: 'az',
    service,
    service_category: categorise(AZ_SERVICE_MAP, service),
    billed_cost: num(row.BilledCost ?? row.CostInBillingCurrency ?? row.PreTaxCost ?? row.cost),
    effective_cost: num(row.EffectiveCost ?? row.CostInBillingCurrency ?? row.cost),
    currency: row.BillingCurrencyCode || row.currency || 'USD',
    tags: extractTags(parseJsonField(row.Tags)),
    region: row.ResourceLocation || row.resourceLocation || null,
    type: row.ResourceType || row.consumedService || null,
    state: null,
  };
}

/** AWS CUR 2.0 row → internal fact. Handles both CUR 2.0 and legacy CUR names. */
export function normaliseAws(row) {
  const service = row.line_item_product_code
    ? prettyAwsService(row.product_servicecode || row.line_item_product_code)
    : (row.Service || row.product_servicecode || 'Unknown');
  const tags = row.resource_tags
    ? Object.fromEntries(row.resource_tags.map(t => [t.key, t.value]))
    : parseJsonField(row.resourceTags);
  const resourceId = row.line_item_resource_id || row.resourceId || 'unallocated:aws';
  return {
    usage_date: (row.line_item_usage_start_date || row.usage_date || '').slice(0, 10),
    resource_id: resourceId,
    provider: 'aws',
    service,
    service_category: categorise(AWS_SERVICE_MAP, row.product_servicecode || service),
    billed_cost: num(row.line_item_unblended_cost ?? row.line_item_blended_cost ?? row.cost),
    effective_cost: num(row.line_item_unblended_cost ?? row.cost),
    currency: row.line_item_currency_code || 'USD',
    tags: extractTags(tags),
    region: row.product_region_code || row.region,
    type: row.line_item_product_code || null,
    state: null,
  };
}

/** BigQuery billing export row → internal fact. */
export function normaliseGcp(row) {
  const service = row.service?.description || row.service_description || 'Unknown';
  const labels = row.labels || row.resource?.labels || [];
  const bag = Array.isArray(labels)
    ? Object.fromEntries(labels.map(l => [l.key, l.value]))
    : labels;
  const project = row.project?.id || row.project_id || 'unknown';
  const resourceId = row.resource?.name || row.resource_name || `unallocated:gcp:${project}`;
  return {
    usage_date: (row.usage_start_time || row.usage_date || '').slice(0, 10),
    resource_id: resourceId,
    provider: 'gcp',
    service,
    service_category: categorise(GCP_SERVICE_MAP, service),
    billed_cost: num(row.cost ?? row.cost_at_list),
    effective_cost: num(row.cost ?? row.cost_at_list),
    currency: row.currency || 'USD',
    tags: extractTags(bag),
    region: row.location?.location || row.location,
    type: row.sku?.description || null,
    state: null,
  };
}

const num = v => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const prettyAwsService = code => {
  const map = {
    AmazonEC2: 'Amazon Elastic Compute Cloud', AmazonRDS: 'Amazon Relational Database Service',
    AmazonS3: 'Amazon Simple Storage Service', AmazonEKS: 'Amazon Elastic Kubernetes Service',
    AWSLambda: 'AWS Lambda', AmazonCloudFront: 'Amazon CloudFront',
  };
  return map[code] || code;
};
function parseJsonField(v) {
  if (!v) return {};
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return {}; }
}

/** Batch helper: drop rows that cannot be attributed to a date. */
export function keepValid(rows) {
  return rows.filter(r => r.usage_date && /^\d{4}-\d{2}-\d{2}$/.test(r.usage_date));
}
