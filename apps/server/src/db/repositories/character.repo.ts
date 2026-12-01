import { characterSchema } from '@tavern/shared';
import { all, run, transaction } from '../connection.js';
import type { Database } from '../connection.js';
import { records } from './record.js';

export function characterRepository(db: Database) {
  const storage = records(db, 'characters', characterSchema, {
    booleans: ['is_protected', 'is_published', 'hide_reasoning_for_players'],
    json: { alternate_greetings: [], tags: [], assets: [], extensions: {}, state_config: {}, voice_config: {} },
  });
  return {
    ...storage,
    list() {
      return storage.list('ORDER BY updated_at DESC, id');
    },
    bindings(id: string) {
      return all(db, 'SELECT lorebook_id FROM character_lorebooks WHERE character_id = ? ORDER BY lorebook_id', id)
        .map((row) => String(row.lorebook_id));
    },
    setBindings(id: string, lorebookIds: string[]) {
      transaction(db, () => {
        run(db, 'DELETE FROM character_lorebooks WHERE character_id = ?', id);
        for (const lorebookId of new Set(lorebookIds)) {
          run(db, 'INSERT INTO character_lorebooks VALUES (?, ?)', id, lorebookId);
        }
      });
    },
  };
}
