import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { nanoid } from 'nanoid';
import { cloudSettingsSchema, publicUserSchema, registerSchema } from '@tavern/shared';
import type { CloudSettings, PublicUser } from '@tavern/shared';
import { all, one, run, transaction } from '../../db/connection.js';
import type { Database, Row } from '../../db/connection.js';

export function accounts(db: Database) {
  const admin = () => one(db, "SELECT id FROM users WHERE role = 'admin' ORDER BY created_at, id LIMIT 1");
  function add(input: Pick<PublicUser, 'username' | 'display_name' | 'role'> & { password: string }) {
    const id = nanoid(), now = new Date().toISOString();
    const salt = randomBytes(32).toString('hex');
    run(db, `INSERT INTO users (id, username, display_name, role, password_salt, password_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, input.username, input.display_name, input.role,
    salt, scryptSync(input.password, salt, 64).toString('hex'), now, now);
    return get(id)!;
  }
  function get(id: string) {
    const value = one(db, 'SELECT * FROM users WHERE id = ?', id);
    return value && publicUserSchema.parse(value);
  }
  function authenticate(username: string, password: string) {
    const row = one(db, 'SELECT * FROM users WHERE username = ?', username);
    const actual = scryptSync(password, row ? String(row.password_salt) : 'tavern-missing-user', 64);
    const expected = row ? Buffer.from(String(row.password_hash), 'hex') : Buffer.alloc(64);
    return row && expected.length === actual.length && timingSafeEqual(expected, actual) ? publicUserSchema.parse(row) : undefined;
  }
  function adopt(id: string) {
    run(db, 'UPDATE chats SET owner_user_id = ? WHERE owner_user_id IS NULL', id);
    run(db, 'UPDATE personas SET owner_user_id = ? WHERE owner_user_id IS NULL', id);
  }
  function setup(fields: { username: string; password: string; display_name: string }) {
    return transaction(db, () => {
      if (admin()) return;
      const user = add({ ...fields, role: 'admin' });
      adopt(user.id);
      return user;
    });
  }
  const writeSetting = (key: string, value: unknown) => run(db, `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`, key, JSON.stringify(value), new Date().toISOString());
  function setting(key: string) {
    const row = one(db, 'SELECT value_json FROM app_settings WHERE key = ?', key);
    try { return row ? JSON.parse(String(row.value_json)) as unknown : undefined; }
    catch { return undefined; }
  }
  return {
    admin, add, get, authenticate, setup, adopt, db,
    hasName: (name: string) => Boolean(one(db, 'SELECT 1 FROM users WHERE username = ?', name)),
    list: () => all(db, 'SELECT * FROM users ORDER BY created_at, id').map((row) => publicUserSchema.parse(row)),
    settings: () => cloudSettingsSchema.parse(setting('cloud_settings') ?? {}),
    saveSettings: (value: CloudSettings) => { writeSetting('cloud_settings', value); },
    sessionKey() {
      const stored = setting('cloud_session_secret');
      if (typeof stored === 'string' && /^[a-f0-9]{64}$/.test(stored)) return stored;
      return transaction(db, () => {
        const key = randomBytes(32).toString('hex');
        writeSetting('cloud_session_secret', key);
        return key;
      });
    },
    update(id: string, value: Pick<PublicUser, 'daily_message_limit' | 'daily_token_limit' | 'status'>) {
      run(db, 'UPDATE users SET daily_message_limit=?, daily_token_limit=?, status=?, updated_at=? WHERE id=?',
        value.daily_message_limit, value.daily_token_limit, value.status, new Date().toISOString(), id);
      return get(id);
    },
  };
}

export function initializeCloud(db: Database, username?: string, password?: string) {
  const store = accounts(db);
  const current = store.admin();
  if (current) store.adopt(String(current.id));
  else if (username && password) {
    store.setup(registerSchema.parse({ username, password, display_name: username }));
  }
  store.sessionKey();
  return store;
}
export type Accounts = ReturnType<typeof accounts>;
export type InviteRow = Row;
