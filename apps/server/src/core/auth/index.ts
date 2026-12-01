import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { one, run } from '../../db/connection.js';
import type { Database } from '../../db/connection.js';

export const sessionCookie = 'tavern_session';
export const sessionMaxAge = 30 * 24 * 60 * 60;
const authConfigSchema = z.object({
  enabled: z.boolean(),
  saltHex: z.string().regex(/^[0-9a-f]{32}$/),
  hashHex: z.string().regex(/^[0-9a-f]{128}$/),
  secretHex: z.string().regex(/^[0-9a-f]{64}$/),
});
type AuthConfig = z.infer<typeof authConfigSchema>;

export function loadAuth(db: Database) {
  if (!one(db, "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'app_settings'")) return;
  const value = one(db, "SELECT value_json FROM app_settings WHERE key = 'auth_config'")?.value_json;
  if (typeof value !== 'string') return;
  const result = authConfigSchema.safeParse(JSON.parse(value));
  if (!result.success) throw new Error('Invalid authentication configuration');
  return result.data;
}

export function setPasscode(db: Database, passcode: string) {
  const saltHex = randomBytes(16).toString('hex');
  const config: AuthConfig = {
    enabled: true, saltHex, hashHex: scryptSync(passcode, saltHex, 64).toString('hex'), secretHex: randomBytes(32).toString('hex'),
  };
  run(db, "INSERT OR REPLACE INTO app_settings (key,value_json,updated_at) VALUES ('auth_config',?,?)",
    JSON.stringify(config), new Date().toISOString());
  return config;
}

export function verifyPasscode(config: AuthConfig, passcode: string | undefined) {
  return Boolean(passcode && passcode.length <= 128
    && timingSafeEqual(Buffer.from(config.hashHex, 'hex'), scryptSync(passcode, config.saltHex, 64)));
}

function sign(config: AuthConfig, payload: string) {
  return createHmac('sha256', Buffer.from(config.secretHex, 'hex')).update(payload).digest();
}

export function issueSession(config: AuthConfig, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ expires: Math.floor(now / 1000) + sessionMaxAge, nonce: randomBytes(12).toString('hex') })).toString('base64url');
  return payload + '.' + sign(config, payload).toString('hex');
}

export function verifySession(config: AuthConfig, raw: string | undefined, now = Date.now()) {
  if (!raw || raw.length > 512) return false;
  const parts = /^([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/.exec(raw);
  if (!parts || !timingSafeEqual(sign(config, parts[1]), Buffer.from(parts[2], 'hex'))) return false;
  try {
    const { expires } = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return Number.isSafeInteger(expires) && expires > Math.floor(now / 1000);
  } catch { return false; }
}

export function loginLimiter(windowMs = 60_000, maxAttempts = 10) {
  const attempts = new Map<string, number[]>();
  return (ip: string, now = Date.now()) => {
    const cutoff = now - windowMs;
    if (attempts.size >= 4096) {
      for (const [key, last] of attempts) if (last.at(-1)! <= cutoff) attempts.delete(key);
      if (attempts.size >= 4096 && !attempts.has(ip)) return false;
    }
    const recent = (attempts.get(ip) ?? []).filter((time) => time > cutoff);
    if (recent.length >= maxAttempts) return false;
    attempts.set(ip, [...recent, now]);
    return true;
  };
}
