import { cloudSettingsSchema, loginSchema, registerSchema, userAdminPatchSchema } from '@tavern/shared';
import type { PublicUser } from '@tavern/shared';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { loginLimiter } from '../core/auth/index.js';
import type { Accounts } from '../core/cloud/accounts.js';
import { audit } from '../core/cloud/quota.js';
import type { Quota } from '../core/cloud/quota.js';
import { cloudCookie } from '../core/cloud/session.js';
import type { CloudSession } from '../core/cloud/session.js';
import { cloudScope } from '../core/cloud/scope.js';
import { requestIp } from '../core/proxy.js';
import { all, one, run, transaction } from '../db/connection.js';
import { ApiError, parse, readJson, requireFound } from './http.js';

export function cloudAuthRoutes(store: Accounts, session: CloudSession, quota: Quota, trustProxy: boolean) {
  const allow = loginLimiter();
  function limit(c: Context) {
    const ip = requestIp(c, trustProxy);
    if (!allow(ip)) {
      c.header('Retry-After', '60');
      throw new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Try again in a minute.');
    }
    return ip;
  }
  function me(user?: PublicUser) {
    return { mode: 'cloud' as const, needsAdminSetup: !store.admin(), user: user ?? null, quota: user ? quota.status(user) : null };
  }
  function login(c: Context, user: PublicUser, code: 200 | 201) {
    setCookie(c, cloudCookie, session.issue(user), session.cookieOptions(c));
    return c.json(me(user), code);
  }
  const active = (user?: PublicUser) => {
    if (user?.status === 'disabled') throw new ApiError(403, 'ACCOUNT_DISABLED', 'This account is disabled');
    return user;
  };
  return new Hono()
    .get('/me', (c) => c.json(me(active(session.read(c)))))
    .get('/quota', (c) => {
      const user = active(session.read(c));
      if (!user) throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in to continue');
      return c.json(quota.status(user));
    })
    .post('/setup-admin', async (c) => {
      if (store.admin()) throw new ApiError(409, 'ADMIN_ALREADY_SETUP', 'An administrator already exists');
      limit(c);
      const fields = parse(registerSchema, await readJson(c));
      const user = store.setup(fields);
      if (!user) throw new ApiError(409, 'ADMIN_ALREADY_SETUP', 'An administrator already exists');
      return login(c, user, 201);
    })
    .post('/register', async (c) => {
      limit(c);
      const fields = parse(registerSchema, await readJson(c));
      const user = transaction(store.db, () => {
        if (!store.admin()) throw new ApiError(409, 'SETUP_REQUIRED', 'An administrator must finish setup first');
        if (!store.settings().allow_open_registration || fields.invite_code) {
          const used = run(store.db, `UPDATE invite_codes SET used_count=used_count+1 WHERE code=? AND used_count<max_uses
            AND (expires_at IS NULL OR expires_at>?)`, fields.invite_code, new Date().toISOString());
          if (!used.changes) throw new ApiError(400, 'INVALID_INVITE', 'The invitation is invalid, expired, or used up');
        }
        if (store.hasName(fields.username)) throw new ApiError(409, 'USERNAME_UNAVAILABLE', 'This username is unavailable');
        return store.add({ ...fields, role: 'player' });
      });
      return login(c, user, 201);
    })
    .post('/login', async (c) => {
      const ip = limit(c);
      const { username, password } = parse(loginSchema, await readJson(c));
      const user = active(store.authenticate(username, password));
      if (!user) {
        audit(store, 'login_failed', ip);
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Username or password is incorrect');
      }
      return login(c, user, 200);
    })
    .post('/logout', (c) => {
      deleteCookie(c, cloudCookie, session.cookieOptions(c));
      return c.json(me());
    });
}

const inviteInput = z.object({
  max_uses: z.int().min(1).max(1000).default(1),
  expires_at: z.iso.datetime({ offset: true }).nullable().default(null),
  note: z.string().max(250).default(''),
});
export function adminRoutes(store: Accounts, quota: Quota) {
  const db = store.db;
  return new Hono()
    .get('/users', (c) => c.json(store.list().map((user) => ({ ...user, quota: quota.status(user) }))))
    .patch('/users/:id', async (c) => {
      const fields = parse(userAdminPatchSchema, await readJson(c));
      const user = requireFound(store.get(c.req.param('id')), 'Account');
      if (user.role === 'admin' && fields.status === 'disabled') throw new ApiError(409, 'ADMIN_CANNOT_DISABLE', 'Administrator accounts cannot be disabled');
      const updated = store.update(user.id, { ...user, ...fields })!;
      return c.json({ ...updated, quota: quota.status(updated) });
    })
    .get('/invites', (c) => c.json(all(db, 'SELECT * FROM invite_codes ORDER BY created_at DESC, code')))
    .post('/invites', async (c) => {
      const fields = parse(inviteInput, await readJson(c, true));
      const row = { ...fields, expires_at: fields.expires_at ? new Date(fields.expires_at).toISOString() : null,
        code: nanoid(24), created_by: cloudScope.getStore()!.user.id, created_at: new Date().toISOString(), used_count: 0 };
      run(db, `INSERT INTO invite_codes (code,created_by,max_uses,expires_at,note,created_at) VALUES (?,?,?,?,?,?)`,
        row.code, row.created_by, row.max_uses, row.expires_at, row.note, row.created_at);
      return c.json(row, 201);
    })
    .delete('/invites/:code', (c) => {
      requireFound(run(db, 'DELETE FROM invite_codes WHERE code=?', c.req.param('code')).changes ? true : undefined, 'Invitation');
      return c.json({ ok: true });
    })
    .get('/audit-logs', (c) => {
      const page = parse(z.coerce.number().int().min(1).max(100000), c.req.query('page') ?? 1);
      const size = parse(z.coerce.number().int().min(1).max(100), c.req.query('pageSize') ?? 25);
      const rows = all(db, 'SELECT * FROM security_audit_logs ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?', size, (page - 1) * size);
      const total = Number(one(db, 'SELECT COUNT(*) AS count FROM security_audit_logs')?.count);
      return c.json({ page, pageSize: size, total, items: rows.map(({ detail_json, ...row }) => ({ ...row, detail: JSON.parse(String(detail_json)) })) });
    })
    .get('/settings', (c) => c.json(store.settings()))
    .put('/settings', async (c) => {
      const incoming = parse(cloudSettingsSchema.partial(), await readJson(c));
      const settings = cloudSettingsSchema.parse({ ...store.settings(), ...incoming });
      store.saveSettings(settings);
      return c.json(settings);
    });
}
