import { lorebookSchema, loreEntrySchema } from '@tavern/shared';
import { one } from '../connection.js';
import type { Database } from '../connection.js';
import { records } from './record.js';

export function lorebookRepository(db: Database) {
  const storage = records(db, 'lorebooks', lorebookSchema, {
    json: { extensions: {} },
    booleans: ['recursive_scanning', 'is_global', 'is_protected'],
  });
  const entries = records(db, 'lorebook_entries', loreEntrySchema, {
    json: { keys: [], secondary_keys: [], extensions: {} },
    booleans: ['enabled', 'constant', 'selective', 'use_regex', 'case_sensitive', 'exclude_recursion', 'prevent_recursion'],
  });
  return {
    ...storage,
    entries,
    list() {
      return storage.list('ORDER BY updated_at DESC, id');
    },
    listGlobal() {
      return storage.list('WHERE is_global = 1 ORDER BY created_at, id');
    },
    detail(id: string) {
      const book = storage.get(id);
      return book && {
        ...book,
        entries: entries.list('WHERE lorebook_id = ? ORDER BY insertion_order, uid, id', id),
      };
    },
    nextUid(id: string) {
      return Number(one(db, 'SELECT COALESCE(MAX(uid) + 1, 0) AS uid FROM lorebook_entries WHERE lorebook_id = ?', id)?.uid);
    },
  };
}
