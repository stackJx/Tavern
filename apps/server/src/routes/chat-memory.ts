import { catalogModel, memoryCompactRequestSchema, memoryUpdateSchema, stripStateBlock, tokenCounter } from '@tavern/shared';
import type { Chat, Message, PromptPreview, ProviderConfig } from '@tavern/shared';
import { Hono } from 'hono';
import { labelGroupHistory } from '../core/group-chat/index.js';
import { evaluateCompactionTrigger, foldHistory, resolveActiveMemory } from '../core/memory/index.js';
import type { ActiveSummaries } from '../core/memory/index.js';
import type { createAdapters } from '../core/providers/index.js';
import type { Database } from '../db/connection.js';
import { transaction } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, requireFound } from './http.js';
import { redactKey } from './providers.js';

type ChatEvaluation = {
  provider?: ProviderConfig;
  model: string | null;
  preset?: { sampler_params: Parameters<typeof foldHistory>[0]['sampler'] };
  preview: PromptPreview | undefined;
};

export function chatMemoryRoutes(
  db: Database, repos: Repositories, adapters: ReturnType<typeof createAdapters>, active: ActiveSummaries,
  evaluate: (chat: Chat, path: Message[]) => Promise<ChatEvaluation>,
  afterCompact: (result: { chat: Chat; path: Message[]; provider: ProviderConfig; model: string; stillCurrent: () => boolean }) => void,
) {
  const { chats } = repos;
  const get = (id: string) => requireFound(chats.get(id), 'Chat');
  function state(chat: Chat) {
    const path = chats.listActivePath(chat.id);
    return { path, ...resolveActiveMemory(path, chats.memories.list(chat.id)) };
  }
  function requireIdle(id: string) {
    if (active.has(id)) throw new ApiError(409, 'COMPACTION_ACTIVE', 'A memory compaction is already running');
  }
  function eligibleIndex(chat: Chat, pathLength: number) {
    return Math.max(-1, pathLength - 1 - chat.memory_config.keep_recent_messages);
  }
  function estimatedTokens(messages: Message[]) {
    return messages.reduce((sum, message) => sum + tokenCounter.countMessage(message), 0);
  }

  return new Hono()
    .get('/:chatId/memory', async (c) => {
      const chat = get(c.req.param('chatId'));
      const { path, activeMemory, coveredIndex, pathHistory } = state(chat);
      const { preview } = await evaluate(chat, path);
      const ratio = preview ? preview.stats.totalTokens / Math.max(1, preview.stats.contextWindow - preview.stats.maxResponseTokens) : 0;
      return c.json({
        memory: activeMemory, coveredIndex, history: pathHistory, compacting: active.has(chat.id), occupancyRatio: ratio,
        uncompactedCount: Math.max(0, eligibleIndex(chat, path.length) - (activeMemory?.summary.trim() ? coveredIndex : -1)),
      });
    })
    .put('/:chatId/memory', async (c) => {
      const { summary } = parse(memoryUpdateSchema, await readJson(c));
      const chat = get(c.req.param('chatId'));
      requireIdle(chat.id);
      const { path, activeMemory, coveredIndex } = state(chat);
      const boundary = activeMemory ? coveredIndex : eligibleIndex(chat, path.length);
      const tokens = tokenCounter.countText(summary.trim());
      const memory = chats.memories.insert({
        chat_id: chat.id, covered_until_message_id: path[boundary]?.id ?? null, covered_message_count: boundary + 1,
        summary: summary.trim(), source: 'manual', model: '', token_count: tokens,
        saved_tokens: Math.max(0, estimatedTokens(path.slice(0, boundary + 1)) - tokens), is_stale: false,
      });
      return c.json({ memory });
    })
    .delete('/:chatId/memory', (c) => {
      const chat = get(c.req.param('chatId'));
      requireIdle(chat.id);
      const { pathHistory } = state(chat);
      transaction(db, () => { for (const memory of pathHistory) chats.memories.remove(memory.id); });
      return c.json({ ok: true, memory: null });
    })
    .post('/:chatId/memory/rollback', (c) => {
      const chat = get(c.req.param('chatId'));
      requireIdle(chat.id);
      const { pathHistory } = state(chat);
      if (pathHistory[0]) chats.memories.remove(pathHistory[0].id);
      return c.json({ memory: pathHistory[1] ?? null });
    })
    .post('/:chatId/memory/abort', (c) => {
      const chat = get(c.req.param('chatId'));
      const task = active.get(chat.id);
      task?.abort();
      return c.json({ ok: true, aborted: Boolean(task) });
    })
    .post('/:chatId/memory/compact', async (c) => {
      const { force, fromScratch } = parse(memoryCompactRequestSchema, await readJson(c, true));
      const chat = get(c.req.param('chatId'));
      requireIdle(chat.id);
      const config = chat.memory_config;
      const snapshot = state(chat);
      const { path, activeMemory, coveredIndex } = snapshot;
      const { provider: chatProvider, model: chatModel, preset, preview } = await evaluate(chat, path);
      if (!preset || !preview) throw new ApiError(409, 'PRESET_REQUIRED', 'Configure a prompt preset first');
      const appliedIndex = activeMemory?.summary.trim() ? coveredIndex : -1;
      const trigger = evaluateCompactionTrigger(config, path.length, appliedIndex, preview.stats);
      const boundary = eligibleIndex(chat, path.length);
      const rebuild = fromScratch || activeMemory?.is_stale;
      const start = rebuild ? 0 : appliedIndex + 1;
      if (!force && !fromScratch && (config.mode !== 'auto' || !trigger.needsCompact)) {
        return c.json({ memory: activeMemory, uncompactedCount: trigger.uncompactedCount });
      }
      if (boundary < coveredIndex) {
        throw new ApiError(409, 'COMPACTION_BOUNDARY', 'Roll back or clear the active checkpoint before increasing retained history');
      }
      if (start > boundary) throw new ApiError(409, 'NO_COMPACTION_INPUT', 'There are no messages before the retained dialogue');
      const dedicated = config.provider_id ? repos.providers.get(config.provider_id) : undefined;
      const provider = dedicated ?? chatProvider;
      const model = config.model_override || (dedicated ? dedicated.default_model : chatModel);
      if (!provider || !model) throw new ApiError(409, 'PROVIDER_REQUIRED', 'Configure a provider and model for compaction');
      const profile = provider.models_meta.find((option) => option.id === model) ?? catalogModel(model);
      const cap = path[boundary];
      const source = path.slice(0, boundary + 1);
      const pending = source.slice(start);
      const grouped = chat.chat_mode === 'group';
      const history = grouped ? pending.map((message) => labelGroupHistory(
        { role: message.role, content: message.role === 'assistant' ? stripStateBlock(message.content) : message.content },
        typeof message.metadata.speaker === 'string' ? message.metadata.speaker
          : repos.characters.get(message.speaker_character_id ?? chat.character_id)?.name ?? '已离场角色',
      )) : pending;
      requireIdle(chat.id);
      const controller = new AbortController();
      active.set(chat.id, controller);
      const signal = AbortSignal.any([controller.signal, c.req.raw.signal]);
      try {
        let summary: string;
        try {
          summary = await foldHistory({
            adapter: adapters[provider.type], provider, model, config, sampler: preset.sampler_params,
            contextWindow: profile?.context_window ?? preset.sampler_params.context_window,
            outputLimit: profile?.max_output_tokens, history, preserveSpeakers: grouped, previous: rebuild ? '' : activeMemory?.summary ?? '', signal,
          });
          signal.throwIfAborted();
        } catch {
          if (signal.aborted) throw new ApiError(409, 'COMPACTION_ABORTED', 'Memory compaction was stopped');
          throw new ApiError(502, 'COMPACTION_FAILED', 'The provider could not produce a memory checkpoint');
        }
        const memory = transaction(db, () => {
          const actual = chats.tree(chat.id).pathTo(cap.id);
          if (!chats.get(chat.id) || actual.length !== source.length
            || actual.some((message, index) => message.id !== source[index].id || message.content !== source[index].content)) {
            throw new ApiError(409, 'COMPACTION_PATH_CHANGED', 'Covered dialogue changed during compaction');
          }
          const tokens = tokenCounter.countText(summary);
          return chats.memories.insert({
            chat_id: chat.id, covered_until_message_id: cap.id, covered_message_count: boundary + 1,
            summary, source: force || fromScratch ? 'manual' : 'auto', model: redactKey(model, provider.api_key),
            token_count: tokens, saved_tokens: Math.max(0, estimatedTokens(source) - tokens), is_stale: false,
          });
        });
        afterCompact({
          chat, path: pending, provider, model,
          stillCurrent: () => {
            const current = chats.tree(chat.id).pathTo(cap.id);
            return chats.memories.list(chat.id).some(({ id, is_stale }) => id === memory.id && !is_stale)
              && current.length === source.length && current.every((message, index) =>
                message.id === source[index].id && message.content === source[index].content
                && message.active_swipe_index === source[index].active_swipe_index);
          },
        });
        return c.json({ memory, uncompactedCount: 0 });
      } finally {
        active.delete(chat.id);
      }
    });
}
