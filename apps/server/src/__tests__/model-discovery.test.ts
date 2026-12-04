import { DEFAULT_SAMPLER_PARAMS, catalogModel, providerInputSchema } from '@tavern/shared';
import type { ProviderConfig, ProviderType } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import type { Fetch } from '../core/providers/adapter.js';
import { createAdapters } from '../core/providers/index.js';
import { one, openDatabase } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

const key = 'test-provider-secret-1234';
function provider(type: ProviderType, base_url = 'https://provider.test'): ProviderConfig {
  return {
    ...providerInputSchema.parse({ name: 'Discovery', type, base_url, api_key: key }),
    models_meta: [], models_cache: [], id: '', created_at: '', updated_at: '',
  };
}
const signal = () => new AbortController().signal;

test('OpenAI compatible discovery preserves API limits and modalities and fills in catalog windows', async () => {
  const fetcher: Fetch = async (url, options) => {
    expect(String(url)).toBe('https://provider.test/v1/models');
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer ' + key);
    return Response.json({ data: [
      { id: 'vendor/gpt-4o', name: 'Game model', max_model_len: 20000, architecture: { input_modalities: ['text'] },
        top_provider: { context_length: 128000, max_completion_tokens: 1700 }, supported_parameters: ['reasoning'] },
      { id: 'openrouter/deepseek-r1' }, { id: 'unknown' },
      { id: 'proxy-model', max_input_tokens: 62000, max_output_tokens: 5100 },
      { id: 'legacy-proxy', max_context_length: 40000, max_completion_tokens: 333 },
    ] });
  };
  const models = await createAdapters(fetcher).openai_compatible.discoverModels(provider('openai_compatible'), signal());
  expect(models).toMatchObject([
    { id: 'vendor/gpt-4o', name: 'Game model', context_window: 20000, max_output_tokens: 1700, supports_vision: false, supports_reasoning: true, source: 'api' },
    { id: 'openrouter/deepseek-r1', context_window: 65536, supports_reasoning: true, source: 'catalog' },
    { id: 'unknown', source: 'api' },
    { id: 'proxy-model', context_window: 62000, max_output_tokens: 5100, source: 'api' },
    { id: 'legacy-proxy', context_window: 40000, max_output_tokens: 333 },
  ]);
  expect(models[2]?.context_window).toBeUndefined();
});

test('Gemini and Anthropic discovery reads display names, metadata and pagination', async () => {
  const fetcher: Fetch = async (input, options) => {
    const url = new URL(String(input));
    const headers = new Headers(options?.headers);
    if (url.pathname === '/v1beta/models') {
      expect(headers.get('x-goog-api-key')).toBe(key);
      return url.searchParams.has('pageToken')
        ? Response.json({ models: [{ name: 'models/gemini-3-preview', supportedGenerationMethods: ['generateContent'] }] })
        : Response.json({ models: [
          { name: 'models/gemini-2.5-flash', displayName: 'Flash', inputTokenLimit: 200000, outputTokenLimit: 9100, thinking: false },
          { name: 'models/embedding-model', supportedGenerationMethods: ['embedContent'] },
        ], nextPageToken: 'next' });
    }
    expect(url.pathname).toBe('/v1/models');
    expect(headers.get('x-api-key')).toBe(key);
    return url.searchParams.has('after_id')
      ? Response.json({ data: [{ id: 'claude-3-7-sonnet' }] })
      : Response.json({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Sonnet', limits: {
        max_input_tokens: 100000, max_output_tokens: 7000,
      } }], has_more: true, last_id: 'cursor' });
  };
  const adapters = createAdapters(fetcher);
  expect(await adapters.gemini.discoverModels(provider('gemini'), signal())).toMatchObject([
    { id: 'gemini-2.5-flash', name: 'Flash', context_window: 200000, max_output_tokens: 9100, supports_reasoning: false, source: 'api' },
    { id: 'gemini-3-preview', context_window: 1048576, supports_vision: true, source: 'catalog' },
  ]);
  expect(await adapters.anthropic.discoverModels(provider('anthropic'), signal())).toMatchObject([
    { id: 'claude-sonnet-4-5', name: 'Sonnet', context_window: 100000, max_output_tokens: 7000, source: 'api' },
    { id: 'claude-3-7-sonnet', context_window: 200000, supports_reasoning: true, source: 'catalog' },
  ]);
});

test('sends the effective output cap using the native OpenAI reasoning parameter', async () => {
  const fetcher: Fetch = async (_input, options) => {
    const body = JSON.parse(String(options?.body));
    expect(body).toMatchObject({ model: 'gpt-5', max_completion_tokens: 888 });
    expect(body).not.toHaveProperty('max_tokens');
    expect(body).not.toHaveProperty('temperature');
    return new Response('data: [DONE]\n\n');
  };
  const adapter = createAdapters(fetcher).openai_compatible;
  const events = adapter.streamChat({
    provider: provider('openai_compatible', 'https://api.openai.com/v1'),
    model: 'gpt-5', messages: [{ role: 'user', content: 'Begin' }],
    sampler: { ...DEFAULT_SAMPLER_PARAMS, max_tokens: 888 }, signal: signal(),
  });
  expect(await events[Symbol.asyncIterator]().next()).toMatchObject({ value: { type: 'done' } });
});

test('Ollama supplements at most nine models with three concurrent same-host calls and degrades on failure', async () => {
  let active = 0;
  let peak = 0;
  let calls = 0;
  const fetcher: Fetch = async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname === '/v1/models') return Response.json({ data: Array.from({ length: 12 }, (_, i) => ({ id: 'llama3.2:' + i })) });
    expect(url.href).toBe('http://localhost:11434/api/show');
    expect(new Headers(options?.headers).has('authorization')).toBe(false);
    calls++;
    const sequence = calls;
    active++;
    peak = Math.max(active, peak);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return sequence === 2 ? new Response(null, { status: 404 }) : Response.json({
      model_info: { 'llama.context_length': 131072 }, parameters: 'num_ctx 4096', capabilities: ['thinking'],
    });
  };
  const models = await createAdapters(fetcher).openai_compatible.discoverModels(provider('openai_compatible', 'http://localhost:11434/v1'), signal());
  expect(calls).toBe(9);
  expect(peak).toBe(3);
  expect(models).toHaveLength(12);
  expect(models[0]).toMatchObject({ context_window: 4096, supports_reasoning: true, source: 'api' });
  expect(models[1]).toMatchObject({ context_window: 131072, source: 'catalog' });
});

test.each(['Qwen_3.8_27B_Uncensored', 'vendor/Qwen_3.8_27B_Uncensored', 'Qwen-3.8-27B', 'qwen3.8-27b'])(
  'recognizes the reasoning capability of serving alias %s without changing its ID', (id) => {
    expect(catalogModel(id)).toMatchObject({ id, supports_reasoning: true });
  },
);

test.each(['gpt-4o', 'gpt-4.1', 'gpt-5', 'o1', 'o3-mini', 'o4-mini', 'claude-3-5-sonnet', 'claude-3-7-sonnet', 'claude-sonnet-4-5',
  'gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-3-pro', 'qwen3-8b', 'GLM-4.5', 'Kimi-K2', 'meta-llama/Llama-3.1-8B', 'deepseek-ai/DeepSeek-V3'])(
  'has catalog limits and capabilities for %s', (id) => {
    expect(catalogModel(id)).toMatchObject({ id, context_window: expect.any(Number), supports_reasoning: expect.any(Boolean), source: 'catalog' });
  },
);

let db: Database;
beforeEach(() => { db = openDatabase(); migrate(db); seed(db); });
afterEach(() => db.close());

test('migrates an existing provider table without rewriting cached data', () => {
  db.exec("ALTER TABLE providers DROP COLUMN models_meta_json; DELETE FROM schema_migrations WHERE version = 2;");
  db.prepare("INSERT INTO providers (id,name,type,base_url,models_cache_json,created_at,updated_at) VALUES ('legacy','Old','openai_compatible','https://provider.test','[\"gpt-4o\"]','','')").run();
  migrate(db);
  migrate(db);
  expect(one(db, 'SELECT models_meta_json FROM providers WHERE id = ?', 'legacy')?.models_meta_json).toBe('[]');
  expect(createRepositories(db).providers.get('legacy')).toMatchObject({ models_cache: ['gpt-4o'], models_meta: [] });
});

test('discovers an unsaved draft and a saved provider, caches metadata and safeguards credentials', async () => {
  const fetcher: Fetch = async (input, options) => {
    const headers = new Headers(options?.headers);
    if (String(input).startsWith('https://other.test')) {
      expect(headers.get('authorization')).toBeNull();
      expect(headers.get('x-secret')).toBeNull();
    } else {
      expect(headers.get('authorization')).toBe('Bearer ' + key);
    }
    return Response.json({ data: [{ id: 'gpt-4o', name: 'Label ' + key }, { id: key }] });
  };
  const app = createApp(db, undefined, fetcher);
  const discovery = async (input: object) => app.request('/api/providers/discover', { method: 'POST', body: JSON.stringify(input) });
  const request = (path: string, input: object, method = 'POST') => app.request('/api' + path, { method, body: JSON.stringify(input) });
  const fields = { type: 'openai_compatible', base_url: 'https://provider.test', api_key: key, extra_headers: { 'X-Secret': 'hidden' } };
  const draft = await discovery(fields);
  expect(draft.status).toBe(200);
  const text = await draft.text();
  expect(text).not.toContain(key);
  expect(JSON.parse(text)).toMatchObject({ ok: true, latencyMs: expect.any(Number), models: [
    { id: 'gpt-4o', name: 'Label [redacted]', source: 'catalog' },
  ] });
  expect(createRepositories(db).providers.list()).toHaveLength(0);

  const response = await request('/providers', { ...fields, name: 'Saved' });
  expect(response.status).toBe(201);
  const saved = await response.json();
  expect(saved).toMatchObject({ models_cache: ['gpt-4o'], models_meta: [{ id: 'gpt-4o', context_window: 128000 }] });
  expect(await (await discovery({ provider_id: saved.id })).json()).toMatchObject({ ok: true });
  expect(await (await discovery({ provider_id: saved.id, base_url: 'https://other.test' })).json()).toMatchObject({ ok: true });
  expect(createRepositories(db).providers.get(saved.id)).toMatchObject({ api_key: key });
  const changed = await request('/providers/' + saved.id, { base_url: 'https://other.test' }, 'PATCH');
  expect(await changed.json()).toMatchObject({ has_api_key: false, extra_header_names: [] });
});

test('saves when auto-discovery fails and skips another lookup if metadata is provided', async () => {
  let attempts = 0;
  const fetcher: Fetch = async () => { attempts++; return new Response(key, { status: 401 }); };
  const app = createApp(db, undefined, fetcher);
  const base = { name: 'Fallback', type: 'openai_compatible', base_url: 'https://provider.test', api_key: key };
  const create = (extra: object) => app.request('/api/providers', { method: 'POST', body: JSON.stringify({ ...base, ...extra }) });
  expect((await create({})).status).toBe(201);
  expect((await create({ models_meta: [{ id: 'supplied', source: 'api' }] })).status).toBe(201);
  expect(attempts).toBe(1);
});

test('uses the selected model window and output cap for inspector and generation with manual window override', async () => {
  let requestBody: Record<string, unknown> | undefined;
  const fetcher: Fetch = async (_url, options) => {
    requestBody = JSON.parse(String(options?.body));
    return new Response('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n');
  };
  const app = createApp(db, undefined, fetcher);
  const call = (path: string, input: object, method = 'POST') => app.request('/api' + path, { method, body: JSON.stringify(input) });
  const saved = await (await call('/providers', {
    type: 'openai_compatible', name: 'API', base_url: 'https://provider.test', default_model: 'test-story', is_default: true,
    models_meta: [{ id: 'test-story', context_window: 128000, max_output_tokens: 740, source: 'api' }],
  })).json();
  const repos = createRepositories(db);
  const { id } = await (await call('/chats', { character_id: repos.characters.list()[0].id, provider_id: saved.id })).json();
  const path = '/chats/' + id;
  const inspect = async () => (await call(path + '/preview-prompt', { draftUserMessage: 'Hello' })).json();
  expect(await inspect()).toMatchObject({ stats: { contextSource: 'model', contextWindow: 128000, maxResponseTokens: 740 } });
  const preset = repos.presets.getDefault()!;
  expect((await call('/presets/' + preset.id, { sampler_params: { auto_context_window: false, context_window: 4096 } }, 'PATCH')).status).toBe(200);
  expect(await inspect()).toMatchObject({ stats: { contextSource: 'preset', contextWindow: 4096, maxResponseTokens: 740 } });
  expect(await (await call(path + '/messages/stream', { mode: 'send', content: 'Hello' })).text()).toContain('event: done');
  expect(requestBody?.max_tokens).toBe(740);
  await call(path, { model_override: 'gpt-4.1' }, 'PATCH');
  await call('/presets/' + preset.id, { sampler_params: { auto_context_window: true } }, 'PATCH');
  expect(await inspect()).toMatchObject({ stats: { contextSource: 'model', contextWindow: 1047576 } });
});
