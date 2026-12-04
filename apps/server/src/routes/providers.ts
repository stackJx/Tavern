import { catalogModel, enrichModel, providerDiscoverySchema, providerInputSchema, providerModelInfoSchema } from '@tavern/shared';
import type { Chat, ProviderConfig, ProviderModelInfo, PublicProvider } from '@tavern/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { UpstreamError } from '../core/providers/adapter.js';
import type { createAdapters } from '../core/providers/index.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, readObject, requireFound } from './http.js';

export function redactKey(text: string, key: string) {
  return key ? text.replaceAll(key, '[redacted]') : text;
}

export function publicChat(chat: Chat, providers: Repositories['providers']): Chat {
  const provider = (chat.provider_id && providers.get(chat.provider_id)) || providers.getDefault();
  const memoryProvider = (chat.memory_config.provider_id && providers.get(chat.memory_config.provider_id)) || provider;
  const memoryModel = chat.memory_config.model_override;
  return {
    ...chat,
    model_override: chat.model_override && redactKey(chat.model_override, provider?.api_key ?? ''),
    memory_config: { ...chat.memory_config, model_override: memoryModel && redactKey(memoryModel, memoryProvider?.api_key ?? '') },
  };
}

const metadataSchema = z.array(providerModelInfoSchema).max(5000);

function safeModels(models: ProviderModelInfo[], key: string): ProviderModelInfo[] {
  const unique = new Map<string, ProviderModelInfo>();
  for (const model of models) {
    if (unique.has(model.id) || (key && model.id.includes(key))) continue;
    unique.set(model.id, { ...model, name: model.name && redactKey(model.name, key) });
  }
  return [...unique.values()].slice(0, 5000);
}

export function publicProvider(provider: ProviderConfig): PublicProvider {
  const { api_key, extra_headers, ...details } = provider;
  const redacted = (text: string) => redactKey(text, api_key);
  const shortened = api_key.length >= 12 ? `${api_key.startsWith('sk-') ? 'sk-' : ''}***${api_key.slice(-4)}` : '***';
  const discovered = new Set(details.models_meta.map((model) => model.id));
  const fallback = [...new Set([...details.models_cache, details.default_model])].flatMap((id) => {
    const profile = discovered.has(id) ? undefined : catalogModel(id);
    return profile ? [profile] : [];
  });
  return {
    ...details,
    models_meta: safeModels([...details.models_meta.map((model) => ({ ...enrichModel(model), source: model.source })), ...fallback], api_key),
    name: redacted(details.name), base_url: redacted(details.base_url),
    default_model: redacted(details.default_model), models_cache: details.models_cache.map(redacted),
    has_api_key: Boolean(api_key), api_key_masked: api_key ? shortened : null,
    extra_header_names: Object.keys(extra_headers).map(redacted),
  };
}

export function providerRoutes(db: Database, { providers }: Repositories, adapters: ReturnType<typeof createAdapters>, diagnostics?: DiagnosticsService) {
  const get = (id: string) => requireFound(providers.get(id), 'Provider');
  const timeout = (signal: AbortSignal, ms = 10000) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  const modelsFor = async (provider: ProviderConfig, signal: AbortSignal) =>
    safeModels(await adapters[provider.type].discoverModels(provider, signal), provider.api_key);
  function sameDestination(saved: ProviderConfig, type: string, baseUrl: string) {
    return type === saved.type && new URL(baseUrl).origin === new URL(saved.base_url).origin;
  }
  function matchesCredentials(a: ProviderConfig, b: ProviderConfig) {
    return a.type === b.type && a.base_url === b.base_url && a.api_key === b.api_key
      && JSON.stringify(a.extra_headers) === JSON.stringify(b.extra_headers);
  }
  function cacheModels(id: string, provider: ProviderConfig, models: ProviderModelInfo[]) {
    const current = get(id);
    if (!matchesCredentials(current, provider)) {
      throw new ApiError(409, 'PROVIDER_CHANGED', 'Provider configuration changed during model discovery');
    }
    providers.update(id, { models_cache: models.map(({ id }) => id), models_meta: models });
  }
  return new Hono()
    .get('/', (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(providers.list().map(publicProvider));
    })
    .post('/discover', async (c) => {
      const input = await readObject(c);
      const draft = parse(providerDiscoverySchema, input);
      const saved = draft.provider_id ? get(draft.provider_id) : undefined;
      const type = draft.type ?? saved?.type;
      const base_url = draft.base_url ?? saved?.base_url;
      const reuse = saved && type && base_url && sameDestination(saved, type, base_url);
      const fields = parse(providerInputSchema, {
        type, base_url, name: draft.name ?? saved?.name ?? 'Model discovery',
        api_key: draft.api_key || (reuse ? saved.api_key : ''),
        extra_headers: input.extra_headers !== undefined ? draft.extra_headers : reuse ? saved.extra_headers : {},
      });
      const provider = {
        models_cache: [], models_meta: [], created_at: '', updated_at: '', id: '', ...saved, ...fields,
      };
      const started = performance.now();
      const latency = () => Math.round(performance.now() - started);
      c.header('Cache-Control', 'no-store');
      let models: ProviderModelInfo[];
      try {
        models = await modelsFor(provider, timeout(c.req.raw.signal));
      } catch {
        return c.json({ ok: false, latencyMs: latency(), models: [] });
      }
      if (saved && matchesCredentials(saved, provider)) cacheModels(saved.id, provider, models);
      return c.json({ ok: true, latencyMs: latency(), models });
    })
    .post('/', async (c) => {
      const input = await readObject(c);
      const fields = parse(providerInputSchema, input);
      const draft: ProviderConfig = { ...fields, id: '', created_at: '', updated_at: '', models_cache: [], models_meta: [] };
      const models = input.models_meta === undefined
        ? await modelsFor(draft, timeout(c.req.raw.signal, 3500)).catch(() => [])
        : safeModels(parse(metadataSchema, input.models_meta), fields.api_key);
      const provider = providers.insert({ ...fields, models_cache: models.map(({ id }) => id), models_meta: models });
      diagnostics?.invalidateSecrets();
      c.header('Cache-Control', 'no-store');
      return c.json(publicProvider(provider), 201);
    })
    .patch('/:id', async (c) => {
      const id = c.req.param('id');
      const input = await readObject(c);
      const current = get(id);
      const fields = parse(providerInputSchema, { ...current, ...input, api_key: input.api_key ?? '' });
      const reuse = sameDestination(current, fields.type, fields.base_url);
      const api_key = fields.api_key || (reuse ? current.api_key : '');
      const extra_headers = !reuse && input.extra_headers === undefined ? {} : fields.extra_headers;
      const clearCache = !matchesCredentials(current, { ...current, ...fields, api_key, extra_headers });
      const models = input.models_meta !== undefined ? safeModels(parse(metadataSchema, input.models_meta), api_key)
        : clearCache ? [] : current.models_meta;
      const updated = requireFound(providers.update(id, {
        ...fields, api_key, extra_headers, models_meta: models,
        models_cache: input.models_meta !== undefined ? models.map(({ id }) => id) : clearCache ? [] : current.models_cache,
      }), 'Provider');
      diagnostics?.invalidateSecrets();
      c.header('Cache-Control', 'no-store');
      return c.json(publicProvider(updated));
    })
    .delete('/:id', (c) => {
      const id = c.req.param('id');
      transaction(db, () => {
        const current = get(id);
        providers.remove(id);
        if (current.is_default) {
          const fallback = providers.getDefault();
          if (fallback) providers.update(fallback.id, { is_default: true });
        }
      });
      diagnostics?.invalidateSecrets();
      return c.json({ ok: true });
    })
    .post('/:id/test', async (c) => {
      const provider = get(c.req.param('id'));
      const result = await adapters[provider.type].testConnection(provider, timeout(c.req.raw.signal));
      return c.json(result);
    })
    .get('/:id/models', async (c) => {
      const provider = get(c.req.param('id'));
      let models: ProviderModelInfo[];
      try {
        models = await modelsFor(provider, timeout(c.req.raw.signal));
      } catch (error) {
        throw new ApiError(502, 'UPSTREAM_ERROR', error instanceof UpstreamError ? error.message : 'Could not list provider models');
      }
      cacheModels(provider.id, provider, models);
      c.header('Cache-Control', 'no-store');
      return c.json({ models: models.map(({ id }) => id) });
    });
}
