import { DEFAULT_SAMPLER_PARAMS, providerInputSchema } from '@tavern/shared';
import type { ProviderConfig } from '@tavern/shared';
import { expect, test } from 'vitest';
import { openaiAdapter } from '../core/providers/openai.js';
import { playerModels } from '../core/shield/sanitize.js';
import { publicProvider } from '../routes/providers.js';

function provider(fields: Record<string, unknown> = {}): ProviderConfig {
  return { ...providerInputSchema.parse({ name: 'Qwen fixture', type: 'openai_compatible', base_url: 'https://fixture.invalid/v1', api_key: 'private-test-key', ...fields }),
    id: 'qwen-provider', created_at: '', updated_at: '', models_cache: [], models_meta: [] };
}
async function consume(config: ProviderConfig, model: string, status = 200) {
  const bodies: Record<string, unknown>[] = [];
  const adapter = openaiAdapter(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    if (status !== 200) return Response.json({ error: { message: 'Unsupported enable_thinking parameter' } }, { status });
    return new Response('data: {"choices":[{"delta":{"reasoning_content":"thought","content":"answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const events = [];
  let error: unknown;
  try {
    for await (const event of adapter.streamChat({ provider: config, model, messages: [{ role: 'user', content: 'hello' }], sampler: DEFAULT_SAMPLER_PARAMS, signal: new AbortController().signal })) events.push(event);
  } catch (caught) { error = caught; }
  return { bodies, events, error };
}

test('old configuration defaults to auto and validates enum values', () => {
  expect(provider()).toMatchObject({ qwen_thinking_mode: 'auto', qwen_thinking_transport: 'chat_template' });
  for (const fields of [{ qwen_thinking_mode: 'secret-invalid' }, { qwen_thinking_transport: 'secret-invalid' }]) {
    expect(() => provider(fields)).toThrow();
  }
});

test.each([undefined, 'auto'] as const)('auto/omitted thinking adds no wire fields (%s)', async (mode) => {
  const config = provider({ qwen_thinking_mode: mode, qwen_thinking_transport: 'native' });
  delete config.qwen_thinking_mode; // Exercise a truly old in-memory DTO as well.
  if (mode) config.qwen_thinking_mode = mode;
  const { bodies } = await consume(config, 'vendor/Qwen_3.8_27B_Uncensored');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toHaveProperty('enable_thinking');
  expect(bodies[0]).not.toHaveProperty('chat_template_kwargs');
});

test.each(['qwen3', 'qwen3-32b', 'vendor/Qwen_3.8_27B_Uncensored', 'vendor/qwen-3.8-27b'])('both dialects preserve exact Qwen model IDs: %s', async (model) => {
  for (const mode of ['enabled', 'disabled'] as const) {
    for (const transport of ['native', 'chat_template'] as const) {
      const { bodies, events } = await consume(provider({ qwen_thinking_mode: mode, qwen_thinking_transport: transport }), model);
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toMatchObject({ model, stream: true, max_tokens: DEFAULT_SAMPLER_PARAMS.max_tokens });
      if (transport === 'native') {
        expect(bodies[0]).toHaveProperty('enable_thinking', mode === 'enabled');
        expect(bodies[0]).not.toHaveProperty('chat_template_kwargs');
      } else {
        expect(bodies[0]).toHaveProperty('chat_template_kwargs', { enable_thinking: mode === 'enabled' });
        expect(bodies[0]).not.toHaveProperty('enable_thinking');
      }
      // Upstream reasoning still flows; this setting is not a display filter.
      expect(events).toContainEqual({ type: 'reasoning', text: 'thought' });
    }
  }
});

test.each(['qwen2.5-72b', 'gpt-4o', 'claude-sonnet-4', 'notqwen3-model'])('explicit thinking does not affect other models: %s', async (model) => {
  const { bodies } = await consume(provider({ qwen_thinking_mode: 'disabled' }), model);
  expect(bodies[0]).not.toHaveProperty('enable_thinking');
  expect(bodies[0]).not.toHaveProperty('chat_template_kwargs');
});

test('missing dialect uses chat_template and unsupported dialect is not retried', async () => {
  const config = provider({ qwen_thinking_mode: 'disabled' });
  delete config.qwen_thinking_transport;
  expect((await consume(config, 'qwen3')).bodies[0]).toHaveProperty('chat_template_kwargs', { enable_thinking: false });
  const result = await consume(config, 'qwen3', 400);
  expect(result.error).toBeDefined();
  expect(result.bodies).toHaveLength(1);
});

test('admin sees non-secret settings while player model projection strips settings and credentials', () => {
  const config = provider({ qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native', default_model: 'qwen3' });
  const admin = publicProvider(config);
  expect(admin).toMatchObject({ qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' });
  expect(admin).not.toHaveProperty('api_key');
  expect(admin).not.toHaveProperty('extra_headers');
  const player = playerModels([config]);
  expect(player).toHaveLength(1);
  expect(JSON.stringify(player)).not.toMatch(/qwen_thinking|private-test-key|fixture.invalid/);
});
