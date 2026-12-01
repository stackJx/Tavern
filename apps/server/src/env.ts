import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDirectory = fileURLToPath(new URL('../../../', import.meta.url));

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
  return { mode, cookieSecure, adminUsername: env.ADMIN_USERNAME, adminPassword: env.ADMIN_PASSWORD, port, host: env.HOST || '0.0.0.0', dataDir, trustProxy: env.TRUST_PROXY === 'true' } as const;
}
