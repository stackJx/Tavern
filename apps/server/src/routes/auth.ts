import { requestIp } from '../core/proxy.js';
import { authLoginSchema, authSetupSchema } from '@tavern/shared';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  issueSession, loadAuth, loginLimiter, sessionCookie, sessionMaxAge, setPasscode, verifyPasscode, verifySession,
} from '../core/auth/index.js';
import { run } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { ApiError, parse, readJson } from './http.js';

const cookieOptions = { path: '/', httpOnly: true, sameSite: 'Lax' as const, maxAge: sessionMaxAge };

export function authRoutes(db: Database, trustProxy = false) {
  const allow = loginLimiter();
  function checkRate(c: Context) {
    if (!allow(requestIp(c, trustProxy))) {
      c.header('Retry-After', '60');
      throw new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Try again in a minute.');
    }
  }
  return new Hono()
    .use('*', async (c, next) => { await next(); c.res.headers.set('Cache-Control', 'no-store'); })
    .get('/status', (c) => {
      const config = loadAuth(db);
      return c.json({ enabled: Boolean(config?.enabled), authenticated: !config?.enabled || verifySession(config, getCookie(c, sessionCookie)) });
    })
    .post('/setup', async (c) => {
      const { passcode, currentPasscode } = parse(authSetupSchema, await readJson(c));
      const prior = loadAuth(db);
      if (prior?.enabled) {
        checkRate(c);
        if (!verifyPasscode(prior, currentPasscode)) throw new ApiError(401, 'INVALID_PASSCODE', 'Enter the current passcode to change it');
      }
      const config = setPasscode(db, passcode);
      setCookie(c, sessionCookie, issueSession(config), cookieOptions);
      return c.json({ enabled: true, authenticated: true });
    })
    .post('/login', async (c) => {
      const config = loadAuth(db);
      if (!config?.enabled) return c.json({ enabled: false, authenticated: true });
      checkRate(c);
      const { passcode } = parse(authLoginSchema, await readJson(c));
      if (!verifyPasscode(config, passcode)) throw new ApiError(401, 'INVALID_PASSCODE', 'Access passcode is incorrect');
      setCookie(c, sessionCookie, issueSession(config), cookieOptions);
      return c.json({ enabled: true, authenticated: true });
    })
    .post('/logout', (c) => {
      deleteCookie(c, sessionCookie, cookieOptions);
      const enabled = Boolean(loadAuth(db)?.enabled);
      return c.json({ enabled, authenticated: !enabled });
    })
    .post('/disable', async (c) => {
      const { passcode } = parse(authLoginSchema, await readJson(c));
      const config = loadAuth(db);
      if (config?.enabled) {
        checkRate(c);
        if (!verifyPasscode(config, passcode)) throw new ApiError(401, 'INVALID_PASSCODE', 'Enter the current passcode to disable access protection');
      }
      run(db, "DELETE FROM app_settings WHERE key = 'auth_config'");
      deleteCookie(c, sessionCookie, cookieOptions);
      return c.json({ enabled: false, authenticated: true });
    });
}
