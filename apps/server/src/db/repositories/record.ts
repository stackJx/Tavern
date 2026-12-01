import { nanoid } from 'nanoid';
import type { SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import { ownerId } from '../../core/cloud/scope.js';
import { all, one, run } from '../connection.js';
import type { Database, Row } from '../connection.js';

type Mapping = {
  json?: Record<string, unknown>;
  booleans?: readonly string[];
  nullableBooleans?: readonly string[];
  ownerScoped?: boolean;
};

function parseJson(value: unknown, fallback: unknown) {
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return fallback;
  }
}

/** Table names and DTO fields come from the repository definitions. */
export function records<T extends { id: string }>(db: Database, table: string, schema: z.ZodType<T>, mapping: Mapping = {}) {
  const json = Object.entries(mapping.json ?? {});
  const owner = () => mapping.ownerScoped ? ownerId() : undefined;
  const booleans = mapping.booleans ?? [];
  const decode = (row: Row): T => {
    const fields: Record<string, unknown> = { ...row };
    for (const [name, fallback] of json) fields[name] = parseJson(row[name + '_json'], fallback);
    for (const name of booleans) fields[name] = row[name] === 1;
    for (const name of mapping.nullableBooleans ?? []) fields[name] = row[name] == null ? null : row[name] === 1;
    return schema.parse(fields);
  };

  function encode(fields: Record<string, unknown>) {
    const data = new Map<string, SQLInputValue | undefined>();
    for (const [key, value] of Object.entries(fields)) {
      if (json.some(([field]) => field === key)) data.set(key + '_json', JSON.stringify(value));
      else if (typeof value === 'boolean') data.set(key, Number(value));
      else if (value == null || typeof value === 'string' || typeof value === 'number') {
        data.set(key, value as SQLInputValue | undefined);
      } else throw new Error(`Unsupported persisted field: ${key}`);
    }
    return data;
  }

  function get(id: string): T | undefined {
    const uid = owner();
    const row = uid ? one(db, `SELECT * FROM ${table} WHERE id = ? AND owner_user_id = ?`, id, uid)
      : one(db, `SELECT * FROM ${table} WHERE id = ?`, id);
    return row && decode(row);
  }

  return {
    get,
    list(suffix = '', ...params: SQLInputValue[]) {
      const uid = owner();
      const rows = uid ? all(db, `SELECT * FROM (SELECT * FROM ${table} WHERE owner_user_id = ?) ${suffix}`, uid, ...params)
        : all(db, `SELECT * FROM ${table} ${suffix}`, ...params);
      return rows.map(decode);
    },
    insert(fields: Omit<T, 'id' | 'created_at' | 'updated_at'>, id = nanoid(), now = new Date().toISOString()): T {
      const uid = owner();
      const data = encode({ ...fields, ...(uid && { owner_user_id: uid }), id, created_at: now, updated_at: now });
      const placeholders = [...data].map(() => '?');
      run(db, `INSERT INTO ${table} (${[...data.keys()].join(', ')}) VALUES (${placeholders.join(', ')})`, ...data.values());
      return get(id)!;
    },
    update(id: string, fields: Partial<Omit<T, 'id' | 'created_at' | 'updated_at'>>) {
      const uid = owner();
      const data = encode({ ...fields, ...(uid && { owner_user_id: uid }), updated_at: new Date().toISOString() });
      const assignments = [...data.keys()].map((key) => `${key} = ?`);
      const filter = uid ? ' AND owner_user_id = ?' : '';
      run(db, `UPDATE ${table} SET ${assignments.join(', ')} WHERE id = ?${filter}`, ...data.values(), id, ...(uid ? [uid] : []));
      return get(id);
    },
    remove(id: string) {
      const uid = owner();
      return Boolean(uid ? run(db, `DELETE FROM ${table} WHERE id = ? AND owner_user_id = ?`, id, uid).changes
        : run(db, `DELETE FROM ${table} WHERE id = ?`, id).changes);
    },
  };
}
