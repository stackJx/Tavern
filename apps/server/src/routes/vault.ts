import { embeddingConfigSchema, idSchema, stripStateBlock, vaultEntryInputSchema, vaultKindSchema, vaultScopeSchema } from '@tavern/shared';
import type { Chat, Message } from '@tavern/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { embeddingAvailable, publicEmbedding } from '../core/vault/embedding.js';
import { extractMemories } from '../core/vault/extractor.js';
import type { VaultService } from '../core/vault/index.js';
import type { createAdapters } from '../core/providers/index.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, readObject, requireFound } from './http.js';

export const safeProviderUrl = (value: string) => {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    return url.toString();
  } catch { throw new ApiError(400, 'INVALID_PROVIDER_URL', 'Provide an HTTP or HTTPS provider base URL'); }
};

export const recallQuery = (path: readonly Message[], draft?: string) =>
  [draft, ...path.slice(-3).reverse().map(({ content }) => stripStateBlock(content).slice(-800))].filter(Boolean).join('\n');

function characterBelongs(repos: Repositories, chat: Chat, id: string) {
  return id === chat.character_id || repos.chats.participants.list(chat.id).some(({ character_id }) => character_id === id);
}

export function vaultRoutes(repos: Repositories, vault: VaultService) {
  const get = (id: string) => requireFound(vault.repo.get(id), 'Memory');
  function check(fields: z.infer<typeof vaultEntryInputSchema>) {
    requireFound(repos.characters.get(fields.character_id), 'Character');
    const chat = fields.source_chat_id ? requireFound(repos.chats.get(fields.source_chat_id), 'Chat') : undefined;
    const message = chat && fields.source_message_id ? requireFound(repos.chats.getMessage(chat.id, fields.source_message_id), 'Message') : undefined;
    if ((!chat && (fields.scope === 'chat' || fields.source_message_id))
      || (chat && !characterBelongs(repos, chat, fields.character_id) && message?.speaker_character_id !== fields.character_id)) {
      throw new ApiError(400, 'INVALID_VAULT_SOURCE', 'The memory needs a source in the selected conversation');
    }
  }

  return new Hono()
    .get('/', async (c) => {
      const query = parse(z.object({ characterId: idSchema.optional(), chatId: idSchema.optional(),
        q: z.string().trim().max(2000).optional(), kind: vaultKindSchema.optional() }), c.req.query());
      const chat = query.chatId ? requireFound(repos.chats.get(query.chatId), 'Chat') : undefined;
      const filter = { ...query, characterId: query.characterId ?? chat?.character_id, inherit: chat?.vault_config.inherit_character_vault };
      if (chat && filter.characterId && !characterBelongs(repos, chat, filter.characterId)) return c.json([]);
      return c.json(query.q ? (await vault.search(filter, query.q, false)).map(({ entry }) => entry) : vault.repo.list(filter));
    })
    .post('/', async (c) => {
      const fields = parse(vaultEntryInputSchema, await readJson(c));
      check(fields);
      const entry = vault.repo.insert(fields);
      vault.index(entry);
      return c.json(entry, 201);
    })
    .patch('/:id', async (c) => {
      const input = await readObject(c);
      const existing = get(c.req.param('id'));
      const fields = parse(vaultEntryInputSchema, { ...existing, ...input, character_id: existing.character_id });
      check(fields);
      const entry = vault.repo.update(existing.id, fields)!;
      vault.index(entry);
      return c.json(entry);
    })
    .delete('/:id', (c) => {
      const entry = get(c.req.param('id'));
      vault.repo.remove(entry.id);
      return c.json({ ok: true });
    });
}

export function embeddingRoutes(vault: VaultService) {
  return new Hono()
    .use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); })
    .get('/', (c) => c.json(publicEmbedding(vault.settings.read())))
    .put('/', async (c) => {
      const current = vault.settings.read();
      const input = await readObject(c);
      const draft = parse(embeddingConfigSchema, { ...current, ...input, api_key: input.api_key ?? '' });
      const base_url = safeProviderUrl(draft.base_url);
      const sameDestination = draft.type === current.type && new URL(base_url).origin === new URL(current.base_url).origin;
      const config = { ...draft, base_url, api_key: input.api_key !== undefined ? draft.api_key : sameDestination ? current.api_key : '' };
      vault.settings.write(config);
      if (embeddingAvailable(config) && (!embeddingAvailable(current) || current.base_url !== config.base_url || current.model !== config.model
        || current.type !== config.type || current.api_key !== config.api_key)) {
        for (const entry of vault.repo.list()) vault.index(entry);
      }
      return c.json(publicEmbedding(config));
    });
}

export function chatVaultRoutes(
  db: Database, repos: Repositories, vault: VaultService, adapters: ReturnType<typeof createAdapters>,
  focus: (chat: Chat, path: Message[]) => string,
) {
  const get = (id: string) => requireFound(repos.chats.get(id), 'Chat');
  return new Hono()
    .post('/:chatId/vault/test-recall', async (c) => {
      const { text, characterId } = parse(z.object({ text: z.string().trim().min(1).max(2000), characterId: idSchema.optional() }), await readJson(c));
      const chat = get(c.req.param('chatId'));
      const character = characterId ?? focus(chat, repos.chats.listActivePath(chat.id));
      if (!characterBelongs(repos, chat, character) && characterId) throw new ApiError(400, 'INVALID_PARTICIPANT', 'Choose a character in the conversation');
      const { content, trace } = await vault.recall({ characterId: character, chatId: chat.id, inherit: chat.vault_config.inherit_character_vault },
        text, chat.vault_config);
      return c.json({ enabled: chat.vault_config.enabled, content, matches: trace });
    })
    .post('/:chatId/vault/extract', async (c) => {
      const { startMessageId, endMessageId, scope } = parse(z.object({
        startMessageId: idSchema.optional(), endMessageId: idSchema.optional(), scope: vaultScopeSchema.optional(),
      }), await readJson(c, true));
      const chat = get(c.req.param('chatId'));
      const tree = repos.chats.tree(chat.id);
      const path = endMessageId ? tree.pathTo(endMessageId) : tree.activePath;
      const first = startMessageId ? path.findIndex(({ id }) => id === startMessageId) : 0;
      if (!path.length || first < 0) throw new ApiError(400, 'INVALID_VAULT_RANGE', 'Select a valid range on one branch');
      const provider = (chat.provider_id && repos.providers.get(chat.provider_id)) || repos.providers.getDefault();
      const model = chat.model_override || provider?.default_model;
      if (!provider || !model) throw new ApiError(409, 'PROVIDER_REQUIRED', 'Configure a provider and model first');
      try {
        const segment = path.slice(first);
        const entries = await extractMemories({
          db, service: vault, chat, characterId: focus(chat, path), path: segment,
          scope: scope ?? (chat.vault_config.inherit_character_vault ? 'character' : 'chat'),
          provider, model, adapter: adapters[provider.type], signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60_000)]),
          stillCurrent: () => {
            const current = repos.chats.tree(chat.id).pathTo(path.at(-1)!.id).slice(first);
            return current.length === segment.length && current.every((item, i) =>
              item.id === segment[i].id && item.active_swipe_index === segment[i].active_swipe_index && item.content === segment[i].content);
          },
        });
        return c.json({ entries });
      } catch { throw new ApiError(502, 'VAULT_EXTRACTION_FAILED', 'The model could not extract memories'); }
    });
}
