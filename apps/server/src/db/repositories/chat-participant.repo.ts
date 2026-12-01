import { chatParticipantSchema } from '@tavern/shared';
import type { ChatParticipant } from '@tavern/shared';
import { all, run } from '../connection.js';
import type { Database } from '../connection.js';

export function chatParticipantRepository(db: Database) {
  const list = (chatId: string) => all(db,
    'SELECT * FROM chat_participants WHERE chat_id = ? ORDER BY sort_order, created_at, character_id', chatId)
    .map((row) => chatParticipantSchema.parse({ ...row, muted: row.muted === 1 }));
  return {
    list,
    add(chatId: string, characterId: string, order: number) {
      run(db, 'INSERT INTO chat_participants (chat_id, character_id, sort_order, created_at) VALUES (?, ?, ?, ?)',
        chatId, characterId, order, new Date().toISOString());
    },
    update(chatId: string, characterId: string, changes: Pick<ChatParticipant, 'sort_order' | 'talkativeness' | 'muted'>) {
      run(db, 'UPDATE chat_participants SET sort_order = ?, talkativeness = ?, muted = ? WHERE chat_id = ? AND character_id = ?',
        changes.sort_order, changes.talkativeness, Number(changes.muted), chatId, characterId);
    },
    remove(chatId: string, characterId: string) {
      run(db, 'DELETE FROM chat_participants WHERE chat_id = ? AND character_id = ?', chatId, characterId);
    },
    roomsFor(characterId: string) {
      return all(db, 'SELECT chat_id FROM chat_participants WHERE character_id = ?', characterId).map(({ chat_id }) => String(chat_id));
    },
  };
}
