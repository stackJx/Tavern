import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDirectory = fileURLToPath(new URL('../../../', import.meta.url));

function parseIntEnv(raw: string | undefined, fallback: number, name: string, min: number, max: number) {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  const parsed = Number(trimmed);
  if (trimmed === '' || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

export function readEnv(env = process.env) {
  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || env.PORT === '') {
    throw new Error('PORT must be an integer between 0 and 65535');
  }
  const directory = env.DATA_DIR || 'data';
  const dataDir = isAbsolute(directory) ? directory : resolve(projectDirectory, directory);
  const mode = env.TAVERN_MODE ?? 'local';
  const cookieSecure = env.COOKIE_SECURE ?? 'auto';
  if (mode !== 'local' && mode !== 'cloud') throw new Error('TAVERN_MODE must be local or cloud');
  if (cookieSecure !== 'auto' && cookieSecure !== 'true' && cookieSecure !== 'false') throw new Error('COOKIE_SECURE must be auto, true or false');
  const diagnosticsRetentionDays = parseIntEnv(env.DIAGNOSTICS_RETENTION_DAYS, 14, 'DIAGNOSTICS_RETENTION_DAYS', 1, 365);
  const diagnosticsSlowMs = parseIntEnv(env.DIAGNOSTICS_SLOW_MS, 1500, 'DIAGNOSTICS_SLOW_MS', 50, 60000);
  return {
    mode,
    cookieSecure,
    adminUsername: env.ADMIN_USERNAME,
    adminPassword: env.ADMIN_PASSWORD,
    port,
    host: env.HOST || '0.0.0.0',
    dataDir,
    trustProxy: env.TRUST_PROXY === 'true',
    diagnosticsRetentionDays,
    diagnosticsSlowMs,
  } as const;
}
