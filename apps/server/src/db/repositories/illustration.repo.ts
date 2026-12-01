import { messageIllustrationSchema } from '@tavern/shared';
import type { MessageIllustration } from '@tavern/shared';
import { all, one, run } from '../connection.js';
import type { Database } from '../connection.js';

export function illustrationRepository(db: Database) {
  return {
    list(chatId: string) {
      return all(db, 'SELECT * FROM message_illustrations WHERE chat_id = ? ORDER BY created_at, rowid', chatId)
        .map((row) => messageIllustrationSchema.parse(row));
    },
    get(chatId: string, id: string) {
      const row = one(db, 'SELECT * FROM message_illustrations WHERE chat_id = ? AND id = ?', chatId, id);
      return row && messageIllustrationSchema.parse(row);
    },
    hasAsset(chatId: string, asset: string) {
      return Boolean(one(db, 'SELECT 1 FROM message_illustrations WHERE chat_id = ? AND asset_path = ?', chatId, asset));
    },
    insert(row: MessageIllustration) {
      run(db, `INSERT INTO message_illustrations
        (id, message_id, swipe_index, chat_id, asset_path, prompt_used, style, provider_name, model, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, row.id, row.message_id, row.swipe_index, row.chat_id,
        row.asset_path, row.prompt_used, row.style, row.provider_name, row.model, row.created_at);
      return row;
    },
    remove(chatId: string, id: string) {
      run(db, 'DELETE FROM message_illustrations WHERE chat_id = ? AND id = ?', chatId, id);
    },
    deleteSwipe(messageId: string, index: number) {
      run(db, 'DELETE FROM message_illustrations WHERE message_id = ? AND swipe_index = ?', messageId, index);
      run(db, 'UPDATE message_illustrations SET swipe_index = swipe_index - 1 WHERE message_id = ? AND swipe_index > ?', messageId, index);
    },
  };
}
