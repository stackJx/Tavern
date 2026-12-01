import { createHmac, timingSafeEqual } from 'node:crypto';
import { getCookie } from 'hono/cookie';
import type { Context } from 'hono';
import type { PublicUser } from '@tavern/shared';
import { forwardedHttps } from '../proxy.js';
import type { Accounts } from './accounts.js';

export const cloudCookie = 'tavern_account';
const maxAge = 30 * 86400;
const sign = (key: string, data: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(data).digest();

export function cloudSession(store: Accounts, config: { trustProxy: boolean; cookieSecure: 'auto' | 'true' | 'false' }) {
  return {
    cookieOptions(c: Context) {
      const secure = config.cookieSecure === 'true' || (config.cookieSecure === 'auto' && forwardedHttps(c, config.trustProxy));
      return { path: '/', httpOnly: true, sameSite: 'Lax' as const, maxAge, secure };
    },
    issue(user: PublicUser) {
      const iat = Math.floor(Date.now() / 1000);
      const data = Buffer.from(JSON.stringify({ uid: user.id, role: user.role, iat, exp: iat + maxAge })).toString('base64url');
      return data + '.' + sign(store.sessionKey(), data).toString('base64url');
    },
    read(c: Context) {
      const token = getCookie(c, cloudCookie);
      if (!token || token.length > 1024 || !/^[\w-]+\.[\w-]+$/.test(token)) return;
      const [data, signature] = token.split('.');
      const supplied = Buffer.from(signature, 'base64url');
      const expected = sign(store.sessionKey(), data);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return;
      try {
        const payload = JSON.parse(Buffer.from(data, 'base64url').toString()) as { uid: string; role: string; iat: number; exp: number };
        const now = Math.floor(Date.now() / 1000);
        if (typeof payload.uid !== 'string' || !Number.isSafeInteger(payload.iat) || payload.iat > now
          || payload.exp !== payload.iat + maxAge || payload.exp <= now) return;
        const user = store.get(payload.uid);
        return user?.role === payload.role ? user : undefined;
      } catch { return; }
    },
  };
}
export type CloudSession = ReturnType<typeof cloudSession>;
