import { vaultEntrySchema } from '@tavern/shared';
import type { VaultEntry } from '@tavern/shared';
import type { SQLInputValue } from 'node:sqlite';
import { all, run, transaction } from '../connection.js';
import type { Database } from '../connection.js';
import { records } from './record.js';

export type VaultFilter = { characterId?: string; chatId?: string; inherit?: boolean; kind?: VaultEntry['kind'] };

export function vaultWhere(filter: VaultFilter) {
  const clauses = ['1'];
  const params: SQLInputValue[] = [];
  if (filter.characterId) { clauses.push('v.character_id = ?'); params.push(filter.characterId); }
  if (filter.chatId) {
    clauses.push(filter.inherit === false ? 'v.source_chat_id = ?' : "(v.scope = 'character' OR v.source_chat_id = ?)");
    params.push(filter.chatId);
  }
  if (filter.kind) { clauses.push('v.kind = ?'); params.push(filter.kind); }
  return { sql: clauses.join(' AND '), params };
}

export const vaultOrder = 'v.pinned DESC, v.importance DESC, v.updated_at DESC, v.id';

export function memoryRepository(db: Database) {
  const storage = records(db, 'memory_vault', vaultEntrySchema, { json: { keywords: [] }, booleans: ['pinned'] });
  function index(entry: VaultEntry) {
    run(db, 'DELETE FROM memory_vault_fts WHERE memory_id = ?', entry.id);
    run(db, 'INSERT INTO memory_vault_fts (memory_id, title, content, keywords) VALUES (?, ?, ?, ?)',
      entry.id, entry.title, entry.content, entry.keywords.join(' '));
  }
  return {
    get: storage.get,
    list(filter: VaultFilter = {}) {
      const { sql, params } = vaultWhere(filter);
      return storage.list('AS v WHERE ' + sql + ' ORDER BY ' + vaultOrder + ' LIMIT 500', ...params);
    },
    insert(fields: Parameters<typeof storage.insert>[0]) {
      return transaction(db, () => {
        const entry = storage.insert(fields);
        index(entry);
        return entry;
      });
    },
    update(id: string, fields: Parameters<typeof storage.update>[1]) {
      return transaction(db, () => {
        const before = storage.get(id);
        if (!before) return;
        const entry = storage.update(id, fields)!;
        if (embeddingText(before) !== embeddingText(entry)) {
          index(entry);
          run(db, "UPDATE memory_vault SET embedding_json = NULL, embedding_model = '' WHERE id = ?", id);
        }
        return entry;
      });
    },
    remove(id: string) {
      return transaction(db, () => {
        run(db, 'DELETE FROM memory_vault_fts WHERE memory_id = ?', id);
        return storage.remove(id);
      });
    },
    clearCharacterIndex(id: string) {
      run(db, 'DELETE FROM memory_vault_fts WHERE memory_id IN (SELECT id FROM memory_vault WHERE character_id = ?)', id);
    },
    writeEmbedding(entry: VaultEntry, model: string, vector: number[]) {
      const current = storage.get(entry.id);
      if (current && embeddingText(current) === embeddingText(entry)) {
        run(db, 'UPDATE memory_vault SET embedding_json = ?, embedding_model = ? WHERE id = ?', JSON.stringify(vector), model, entry.id);
      }
    },
    vectors(filter: VaultFilter, model: string) {
      const { sql, params } = vaultWhere(filter);
      return all(db, 'SELECT v.id, v.embedding_json FROM memory_vault AS v WHERE ' + sql
        + ' AND v.embedding_model = ? AND v.embedding_json IS NOT NULL ORDER BY ' + vaultOrder + ' LIMIT 1500', ...params, model);
    },
  };
}

export function embeddingText({ title, content, keywords }: Pick<VaultEntry, 'title' | 'content' | 'keywords'>) {
  return [title, content, keywords.join(' ')].join('\n');
}
