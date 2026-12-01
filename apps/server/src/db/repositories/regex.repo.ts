import { regexScriptSchema } from '@tavern/shared';
import type { RegexScript } from '@tavern/shared';
import type { Database } from '../connection.js';
import { records } from './record.js';

const order = 'ORDER BY sort_order, created_at, id';
export function regexRepository(db: Database) {
  const store = records(db, 'regex_scripts', regexScriptSchema, {
    json: { trim_strings: [], extensions: {} },
    booleans: ['apply_to_user', 'apply_to_ai', 'apply_to_display', 'apply_to_prompt', 'enabled'],
  });
  return {
    ...store,
    filtered(scope?: RegexScript['scope'], character?: string) {
      if (scope === 'global') return store.list("WHERE scope = 'global' " + order);
      if (character) return store.list("WHERE scope = 'character' AND character_id = ? " + order, character);
      if (scope === 'character') return store.list("WHERE scope = 'character' " + order);
      return store.list(order);
    },
    active(character: string) {
      return store.list("WHERE enabled = 1 AND (scope = 'global' OR (scope = 'character' AND character_id = ?)) " + order, character);
    },
  };
}
