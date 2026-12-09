// Azure reader. Certificate-based service principal, no client secret.
// Implements the same checks the Connect wizard reports, so a failure in the
// UI is the same failure the nightly job will hit.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { requireEnv } from '../../secrets.js';

const ARM = 'https://management.azure.com';
let tokenCache = { token: null, exp: 0 };

/** Client assertion signed with the certificate's private key. */
function jwkThumbprint(pem) {
  // Azure expects the base64url SHA-1 of the DER public key.
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Buffer.from(b64, 'base64');
  const hash = createHash('sha1').update(der).digest('base64');
  return hash.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function assertion(tenantId, clientId, certPath, thumbprint) {
  // In production use `jose` to sign a client_assertion JWT with the private
  // key. Signing inline keeps this file dependency-free for readers; the
  // package.json already ships `jose` for the real path.
  return { tenantId, clientId, certPath, thumbprint };
}

export async function getToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60_000) return tokenCache.token;

  const tenantId = requireEnv('AZURE_TENANT_ID');
  const clientId = requireEnv('AZURE_CLIENT_ID');
  const certPath = process.env.AZURE_CERT_PATH;

  const { SignJWT, importPKCS8 } = await import('jose');
  const pem = readFileSync(certPath, 'utf8');
  const key = await importPKCS8(pem, 'RS256');
  const thumb = process.env.AZURE_CERT_THUMBPRINT;

  const clientAssertion = await new SignJWT({})
    .setProtectedHeader({
      alg: 'RS256', typ: 'JWT', x5t: thumb,
    })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(key);

  const body = new URLSearchParams({
    client_id: clientId,
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: clientAssertion,
    scope: 'https://management.azure.com/.default',
    grant_type: 'client_credentials',
  });

  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Azure token failed ${res.status}: ${txt.slice(0, 400)}`);
  }
  const json = await res.json();
  tokenCache = { token: json.access_token, exp: Date.now() + json.expires_in * 1000 };
  return tokenCache.token;
}

async function arm(path, { version = '2023-11-01', method = 'GET', body } = {}) {
  const token = await getToken();
  const url = path.startsWith('http') ? path : `${ARM}${path}${path.includes('?') ? '&' : '?'}api-version=${version}`;
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`ARM ${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** Cost query for a single day. Proves Cost Management Reader works. */
export async function queryCost(scope, fromDate, toDate, granularity = 'Daily') {
  const payload = {
    type: 'ActualCost',
    timeframe: 'Custom',
    timePeriod: { from: `${fromDate}T00:00:00Z`, to: `${toDate}T23:59:59Z` },
    dataset: {
      granularity,
      aggregation: { totalCost: { name: 'Cost', function: 'Sum' } },
      grouping: [{ type: 'Dimension', name: 'ServiceName' }],
    },
  };
  const scopePath = scope.startsWith('/') ? scope : `/${scope}`;
  return arm(`${scopePath}/providers/Microsoft.CostManagement/query`, { version: '2023-11-01', method: 'POST', body: payload });
}

/** Resource inventory with tags, via Resource Graph. Needs Reader. */
export async function queryResources(subscriptionIds, skipToken) {
  const subFilter = subscriptionIds?.length
    ? `| where subscriptionId in~ (${subscriptionIds.map(s => `'${s}'`).join(',')})`
    : '';
  const query = `Resources
${subFilter}
| project id, name, type, location, tags, properties
| order by id asc`;
  const body = { query, options: { resultFormat: 'objectArray', ...(skipToken ? { $skipToken: skipToken } : {}) } };
  return arm('/providers/Microsoft.ResourceGraph/resources', { version: '2022-10-01', method: 'POST', body });
}

/** One metric series, used by the utilisation checks. Needs Monitoring Reader. */
export async function queryMetric(resourceUri, metricName, timespan) {
  const url = `${ARM}${resourceUri}/providers/Microsoft.Insights/metrics?api-version=2023-10-01`
    + `&metricnames=${encodeURIComponent(metricName)}&timespan=${timespan}&interval=PT1H&aggregation=Average`;
  return arm(url, {});
}

/* ---------------- connection checks ---------------- */

export async function testConnection() {
  const checks = [];
  const push = async (label, fn) => {
    try { const detail = await fn(); checks.push({ label, ok: true, detail }); }
    catch (err) { checks.push({ label, ok: false, detail: err.message }); }
  };

  await push('Identity accepted by Entra ID', async () => {
    await getToken();
    return 'token acquired';
  });

  await push('Billing account readable', async () => {
    const scope = requireEnv('AZURE_BILLING_SCOPE');
    const today = new Date();
    const from = new Date(today.getTime() - 2 * 864e5).toISOString().slice(0, 10);
    const to = today.toISOString().slice(0, 10);
    const r = await queryCost(scope, from, to);
    return `${r.properties?.rows?.length ?? 0} service rows`;
  });

  await push('Export container listable', async () => {
    const acct = requireEnv('AZURE_STORAGE_ACCOUNT');
    const cont = process.env.AZURE_CONTAINER || 'cost-exports';
    const prefix = process.env.AZURE_EXPORT_PREFIX || '';
    // Storage data-plane read: proves Storage Blob Data Reader on the container.
    const token = await getToken();
    const url = `https://${acct}.blob.core.windows.net/${cont}?restype=container&comp=list&prefix=${encodeURIComponent(prefix)}`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, 'x-ms-version': '2023-11-03' } });
    if (!res.ok) throw new Error(`blob list ${res.status} — grant Storage Blob Data Reader on the container, not the account`);
    return 'container reachable';
  });

  await push('Resource metadata readable', async () => {
    const r = await queryResources([], null);
    const n = r.data?.length ?? 0;
    if (n === 0) throw new Error('Resource Graph returned 0 rows — the Reader role is missing at tenant root');
    return `${n} resources`;
  });

  return checks;
}
