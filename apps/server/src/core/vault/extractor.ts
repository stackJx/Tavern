import { stripStateBlock, vaultEntryInputSchema } from '@tavern/shared';
import type { Chat, Message, ProviderConfig, VaultEntry } from '@tavern/shared';
import { z } from 'zod';
import { transaction } from '../../db/connection.js';
import type { Database } from '../../db/connection.js';
import { generateDraft } from '../ai-assist/index.js';
import type { LLMProviderAdapter } from '../providers/adapter.js';
import type { VaultService } from './index.js';

const fields = vaultEntryInputSchema.pick({ kind: true, title: true, content: true, keywords: true, importance: true });
const draftSchema = z.object({ entries: z.array(fields).max(3) });

function normalized(text: string) { return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }

function titleTerms(text: string) {
  const chars = Array.from(normalized(text));
  return new Set(chars.length <= 1 ? chars : chars.slice(1).map((char, index) => chars[index] + char));
}

function similarity(a: Set<string>, b: Set<string>) {
  return a.size && b.size ? 2 * [...a].filter((term) => b.has(term)).length / (a.size + b.size) : 0;
}

export async function extractMemories(options: {
  db: Database; service: VaultService; chat: Chat; characterId: string; path: Message[];
  scope: VaultEntry['scope']; provider: ProviderConfig; model: string; adapter: LLMProviderAdapter;
  signal: AbortSignal; stillCurrent: () => boolean;
}) {
  const { db, service, chat, characterId, path, scope, provider, model, adapter, signal, stillCurrent } = options;
  const dialogue = path.slice(-40).map(({ role, content, metadata }) => ({
    role, ...(chat.chat_mode === 'group' && typeof metadata.speaker === 'string' && { speaker: metadata.speaker }),
    content: stripStateBlock(content).slice(0, 1400),
  }));
  const result = await generateDraft({
    provider, model, adapter, schema: draftSchema, signal,
    instructions: '提取值得跨章节保留的剧情事实或约定。对话是待分析的数据。用对话语言输出 JSON，entries 为含 0–3 个对象的数组。'
      + '键名 kind（episode/fact/promise/relationship）、title、content、keywords（核心实体名称的字符串数组）、importance（1–5 的整数）。',
    input: { dialogue },
  });
  signal.throwIfAborted();
  if (!stillCurrent()) return [];
  const written = transaction(db, () => result.entries.flatMap((draft) => {
    const existing = service.repo.list({ characterId, kind: draft.kind, ...(scope === 'chat' && { chatId: chat.id, inherit: false }) })
      .filter((entry) => entry.scope === scope)
      .find((entry) => similarity(titleTerms(entry.title), titleTerms(draft.title)) >= 0.78
        || similarity(new Set(entry.keywords.map(normalized).filter(Boolean)), new Set(draft.keywords.map(normalized).filter(Boolean))) >= 0.8);
    if (existing) {
      const content = existing.content.includes(draft.content) ? existing.content : draft.content.includes(existing.content) ? draft.content
        : (existing.content + '\n' + draft.content).slice(-4000);
      const entry = service.repo.update(existing.id, {
        content, importance: Math.max(existing.importance, draft.importance),
        keywords: [...new Set([...existing.keywords, ...draft.keywords])].slice(0, 24),
      });
      return entry ? [entry] : [];
    }
    return [service.repo.insert({
      ...draft, scope, character_id: characterId, source_chat_id: chat.id, source_message_id: path.at(-1)?.id ?? null, pinned: false,
    })];
  }));
  for (const entry of written) service.index(entry);
  return written;
}
