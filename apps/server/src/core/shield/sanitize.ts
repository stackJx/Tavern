import { parseSceneCueMeta } from '@tavern/shared';
import { enrichModel, playerCharacterSchema, playerModelOptionSchema } from '@tavern/shared';
import type { Character, Chat, ChatDetail, Message, PlayerModelOption, ProviderConfig, SwipeMetaItem } from '@tavern/shared';
import { swipeMetaSchema } from '@tavern/shared';
import { safeAssetPath } from '../card-parser/charx.js';
import { mediaType } from '../card-parser/media.js';
import { cloudScope } from '../cloud/scope.js';
import type { Repositories } from '../../db/repositories/index.js';
import { ApiError } from '../../routes/http.js';

export const isPlayer = () => cloudScope.getStore()?.user.role === 'player';

export function sanitizeCharacterForPlayer(character: Character) {
  const assets = character.assets.filter(({ uri }) => {
    if (!uri.startsWith('embedded://')) return false;
    try { const path = decodeURIComponent(uri.slice(11)); return safeAssetPath(path) && mediaType(path)?.startsWith('image/'); }
    catch { return false; }
  });
  return playerCharacterSchema.parse({ ...character, assets });
}
export function canReadCharacterAsset(character: Character, resource: string) {
  const pub = sanitizeCharacterForPlayer(character);
  return character.is_published && (pub.avatar_path === character.id + '/' + resource || pub.assets.some(({ uri }) =>
    decodeURIComponent(uri.slice(11)) === resource));
}

function safeLabel(provider: ProviderConfig, name: string) {
  return [provider.api_key, provider.base_url, ...Object.values(provider.extra_headers)].filter(Boolean)
    .reduce((label, secret) => label.replaceAll(secret, '[redacted]'), name).replace(/https?:\/\/\S+/gi, '[redacted]');
}
export function playerModels(providers: ProviderConfig[]): PlayerModelOption[] {
  return providers.filter(({ exposed_to_players }) => exposed_to_players).flatMap((provider) => {
    const allowed = provider.allowed_models.length ? provider.allowed_models
      : [provider.default_model, ...provider.models_cache, ...provider.models_meta.map(({ id }) => id)];
    return [...new Set(allowed)].filter((id) => id && safeLabel(provider, id) === id).map((id) => {
      const raw = provider.models_meta.find((model) => model.id === id);
      const meta = enrichModel(raw ?? { id });
      return playerModelOptionSchema.parse({
        providerId: provider.id, providerLabel: safeLabel(provider, provider.name), modelId: id,
        modelName: safeLabel(provider, raw?.name ?? id), context_window: meta.context_window, max_output_tokens: meta.max_output_tokens,
        supports_reasoning: meta.supports_reasoning,
      });
    });
  });
}
export function playerModelChoice(repos: Repositories, providerId?: string | null, modelId?: string | null) {
  const entries = playerModels(repos.providers.list());
  return entries.find((model) => (!providerId || providerId === model.providerId) && (!modelId || modelId === model.modelId));
}
export function requirePlayerModel(repos: Repositories, providerId?: string | null, modelId?: string | null) {
  const model = playerModelChoice(repos, providerId, modelId);
  if (!model) throw new ApiError(409, 'MODEL_NOT_AVAILABLE', 'The requested model is unavailable');
  return model;
}

export function sanitizeMessageForPlayer(message: Message, hideReasoning: boolean): Message {
  const { metadata } = message;
  const sceneCue = message.role === 'system' && parseSceneCueMeta(metadata);
  const allowed = (source: unknown): SwipeMetaItem => {
    const parsed = swipeMetaSchema.safeParse(source);
    if (!parsed.success) return {};
    const { model, status, usage, createdAt, reasoning, trimmed } = parsed.data;
    return {
      model, status, usage, createdAt,
      ...(!hideReasoning && { reasoning }),
      ...(typeof trimmed === 'boolean' && { trimmed }),
    };
  };
  const map = typeof metadata.swipeMeta === 'object' && metadata.swipeMeta && !Array.isArray(metadata.swipeMeta)
    ? Object.fromEntries(Object.entries(metadata.swipeMeta).filter(([key]) => /^\d+$/.test(key)).map(([key, value]) => [key, allowed(value)]))
    : undefined;
  return {
    id: message.id, chat_id: message.chat_id, parent_id: message.parent_id, seq: message.seq, role: message.role,
    content: message.content, swipes: message.swipes, active_swipe_index: message.active_swipe_index,
    token_count: message.token_count, speaker_character_id: message.speaker_character_id, branch: message.branch,
    created_at: message.created_at, updated_at: message.updated_at,
    metadata: { ...allowed(metadata), ...(sceneCue && { sceneCue }), ...(map && { swipeMeta: map }),
      ...(typeof metadata.greetingIndex === 'number' && { greetingIndex: metadata.greetingIndex }),
      ...(typeof metadata.speaker === 'string' && { speaker: metadata.speaker }) },
  };
}

export function sanitizeChatForPlayer(chat: Chat) {
  return {
    id: chat.id, title: chat.title, character_id: chat.character_id, persona_id: chat.persona_id,
    provider_id: chat.provider_id, model_override: chat.model_override, chat_mode: chat.chat_mode, group_config: chat.group_config,
    pacing_config: chat.pacing_config,
    active_leaf_message_id: chat.active_leaf_message_id, created_at: chat.created_at, updated_at: chat.updated_at,
  };
}

export function sanitizeDetailForPlayer(chat: ChatDetail, hide: (message: Message) => boolean,
  model: PlayerModelOption | undefined) {
  const speakers = chat.speakers && Object.fromEntries(Object.entries(chat.speakers)
    .filter(([, character]) => character.is_published).map(([id, card]) => [id, sanitizeCharacterForPlayer(card)]));
  return {
    ...sanitizeChatForPlayer(chat), character: sanitizeCharacterForPlayer(chat.character),
    persona: chat.persona,
    preset: chat.preset ? { id: chat.preset.id, name: chat.preset.name, description: chat.preset.description, is_default: chat.preset.is_default } : null,
    provider: model ? { id: model.providerId, name: model.providerLabel } : null,
    model: model?.modelId ?? null, lorebooks: [], memory: null, state: null,
    messages: chat.messages.map((message) => sanitizeMessageForPlayer(message, hide(message))),
    has_branches: chat.has_branches, illustrations: chat.illustrations.map(({ id, chat_id, message_id, swipe_index, asset_path, created_at }) =>
      ({ id, chat_id, message_id, swipe_index, asset_path, created_at })),
    ...(speakers && { speakers }), ...(chat.participants && {
      participants: chat.participants.filter(({ character }) => character?.is_published).map(({ character, ...record }) =>
        ({ ...record, character: character && sanitizeCharacterForPlayer(character) })),
    }),
  };
}

export function playerRouteAllowed(path: string, method: string) {
  if (method === 'POST' && path === '/api/diagnostics/ingest') return true;
  if (method === 'POST' && path === '/api/chats/batch-delete') return true;
  if (method === 'POST' && /^\/api\/chats\/[^/]+\/(?:suggestions|polish-draft)$/.test(path)) return true;
  if (method === 'GET' && /^\/api\/(?:models\/available|characters(?:\/[^/]+)?|presets)$/.test(path)) return true;
  if (/^\/api\/personas(?:\/[^/]+(?:\/avatar)?)?$/.test(path)) return true;
  if (['GET', 'HEAD'].includes(method) && /^\/api\/assets\/(?:personas\/[^/]+\/.+|illustrations\/[^/]+\/[^/]+|[^/]+\/.+)$/.test(path)
    && !/^\/api\/assets\/(?:backgrounds|ambience|lorebooks|creator-drafts)\//.test(path)) return true;
  if (/^\/api\/chats(?:\/[^/]+)?$/.test(path) && path !== '/api/chats/import') return true;
  return /^\/api\/chats\/[^/]+\/(?:tree|branches\/(?:switch|clone)|messages\/(?:stream|abort|[^/]+(?:\/swipe|\/swipes\/\d+)?)|illustrations\/[^/]+)$/.test(path);
}
