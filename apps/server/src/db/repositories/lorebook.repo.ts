import { lorebookSchema, loreEntrySchema } from '@tavern/shared';
import { one } from '../connection.js';
import type { Database } from '../connection.js';
import { records } from './record.js';

export function lorebookRepository(db: Database) {
  const storage = records(db, 'lorebooks', lorebookSchema, {
    json: { extensions: {}, assets: [] },
    booleans: ['recursive_scanning', 'is_global', 'is_protected'],
  });
  const entries = records(db, 'lorebook_entries', loreEntrySchema, {
    json: { keys: [], secondary_keys: [], extensions: {} },
    booleans: ['enabled', 'constant', 'selective', 'use_regex', 'case_sensitive', 'exclude_recursion', 'prevent_recursion'],
  });
  return {
    ...storage,
    insert(fields: Omit<Parameters<typeof storage.insert>[0], 'cover_path' | 'assets'>, id?: string) {
      return storage.insert({ cover_path: null, assets: [], ...fields }, id);
    },
    entries: {
      ...entries,
      insert(fields: Omit<Parameters<typeof entries.insert>[0], 'image_path'>, id?: string) {
        return entries.insert({ image_path: null, ...fields }, id);
      },
    },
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
