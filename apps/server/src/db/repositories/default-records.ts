import { ownerId } from '../../core/cloud/scope.js';
import type { z } from 'zod';
import type { Database } from '../connection.js';
import { run, transaction } from '../connection.js';
import { records } from './record.js';

export function defaultRecords<T extends { id: string; is_default: boolean }>(
  db: Database, table: string, schema: z.ZodType<T>, json: Record<string, unknown> = {}, booleans: string[] = [], ownerScoped = false,
) {
  const storage = records(db, table, schema, { json, booleans: ['is_default', ...booleans], ownerScoped });
  type Fields = Omit<T, 'id' | 'created_at' | 'updated_at'>;
  const clearDefault = () => {
    const uid = ownerScoped && ownerId();
    if (uid) run(db, `UPDATE ${table} SET is_default = 0 WHERE is_default = 1 AND owner_user_id = ?`, uid);
    else run(db, `UPDATE ${table} SET is_default = 0 WHERE is_default = 1`);
  };
  return {
    ...storage,
    list: () => storage.list('ORDER BY is_default DESC, created_at, id'),
    getDefault: () => storage.list('ORDER BY is_default DESC, created_at, id LIMIT 1')[0],
    insert(fields: Fields, id?: string) {
      return transaction(db, () => {
        if (fields.is_default) clearDefault();
        return storage.insert(fields, id);
      });
    },
    update(id: string, fields: Partial<Fields>) {
      return transaction(db, () => {
        if (!storage.get(id)) return;
        if (fields.is_default) clearDefault();
        return storage.update(id, fields);
      });
    },
  };
}
