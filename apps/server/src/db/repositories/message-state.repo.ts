import { messageStateSchema } from '@tavern/shared';
import type { MessageState } from '@tavern/shared';
import { all, one, run } from '../connection.js';
import type { Database, Row } from '../connection.js';

function decode(row: Row) {
  return messageStateSchema.parse({
    ...row, state: JSON.parse(String(row.state_json)), delta: JSON.parse(String(row.delta_json)),
    errors: JSON.parse(String(row.errors_json)),
  });
}

export function messageStateRepository(db: Database) {
  function save(snapshot: Omit<MessageState, 'updated_at'> & { updated_at?: string }) {
    const saved = { ...snapshot, updated_at: snapshot.updated_at ?? new Date().toISOString() };
    run(db, `INSERT INTO message_states (message_id, swipe_index, chat_id, state_json, delta_json, errors_json, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (message_id, swipe_index) DO UPDATE SET
      state_json = excluded.state_json, delta_json = excluded.delta_json,
      errors_json = excluded.errors_json, source = excluded.source, updated_at = excluded.updated_at`,
      saved.message_id, saved.swipe_index, saved.chat_id, JSON.stringify(saved.state), JSON.stringify(saved.delta),
      JSON.stringify(saved.errors), saved.source, saved.updated_at);
    return saved;
  }
  return {
    save,
    get(messageId: string, index: number) {
      const row = one(db, 'SELECT * FROM message_states WHERE message_id = ? AND swipe_index = ?', messageId, index);
      return row && decode(row);
    },
    deleteSwipe(messageId: string, index: number) {
      run(db, 'DELETE FROM message_states WHERE message_id = ? AND swipe_index = ?', messageId, index);
      const rows = all(db, 'SELECT swipe_index FROM message_states WHERE message_id = ? AND swipe_index > ? ORDER BY swipe_index', messageId, index);
      for (const row of rows) {
        const old = Number(row.swipe_index);
        run(db, 'UPDATE message_states SET swipe_index = ? WHERE message_id = ? AND swipe_index = ?', old - 1, messageId, old);
      }
    },
    cloneMessage(messageId: string, targetId: string, chatId: string) {
      for (const row of all(db, 'SELECT * FROM message_states WHERE message_id = ?', messageId)) {
        save({ ...decode(row), message_id: targetId, chat_id: chatId });
      }
    },
  };
}
