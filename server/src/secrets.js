// Secrets loader. In production these come from Key Vault or from files in
// /etc/tributary/secrets (mode 600). Never from the repository.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const env = process.env;
const SECRET_SOURCE = env.SECRET_SOURCE || 'file';
const SECRET_DIR = env.SECRET_DIR || '/etc/tributary/secrets';

const fileCache = new Map();

function readSecretFile(name) {
  const p = join(SECRET_DIR, name);
  if (!existsSync(p)) return null;
  if (!fileCache.has(p)) fileCache.set(p, readFileSync(p, 'utf8').trim());
  return fileCache.get(p);
}

/** Read a secret by logical name. Order: vault → file → env. */
export async function getSecret(name) {
  if (SECRET_SOURCE === 'vault' && env.KEYVAULT_URI) {
    const { getVaultSecret } = await import('./azure/vault.js');
    const v = await getVaultSecret(name);
    if (v) return v;
  }
  if (SECRET_SOURCE === 'file') {
    const v = readSecretFile(name);
    if (v) return v;
  }
  return env[name.replace(/-/g, '_').toUpperCase()] || null;
}

export function requireEnv(name) {
  const v = env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}
