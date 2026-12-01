import {
  asRecord, connectionTester, endpoint, fetchUpstream, normalizeTurns, numberValue,
  providerHeaders, stringValue, upstreamStreamError,
} from './adapter.js';
import type { Fetch, LLMProviderAdapter } from './adapter.js';
import { discoverCompatible, withCatalog } from './model-info.js';
import { upstreamSSE } from './sse-parser.js';

const auth = (apiKey: string) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' });
const url = (base: string, path: string) => endpoint(base, 'v1', path, ['messages', 'models']);

export function anthropicAdapter(fetcher: Fetch): LLMProviderAdapter {
  const discoverModels: LLMProviderAdapter['discoverModels'] = async (provider, signal) => {
    const models = [];
    const target = url(provider.base_url, 'models');
    for (let page = 0; page < 5; page++) {
      const response = await fetchUpstream(fetcher, target, providerHeaders(provider, auth(provider.api_key)), signal);
      const result = asRecord(await response.json());
      models.push(...discoverCompatible(result.data, 'display_name'));
      const after = stringValue(result.last_id);
      if (!result.has_more || !after || after === target.searchParams.get('after_id')) break;
      target.searchParams.set('after_id', after);
    }
    return withCatalog(models);
  };
  return {
    discoverModels,
    testConnection: connectionTester(discoverModels),
    async *streamChat({ provider, model, messages, sampler, signal }) {
      const { system, turns } = normalizeTurns(messages);
      const response = await fetchUpstream(fetcher, url(provider.base_url, 'messages'),
        providerHeaders(provider, auth(provider.api_key), true), signal, {
          model, stream: true, messages: turns, system: system.length ? system.join('\n\n') : undefined,
          max_tokens: sampler.max_tokens, temperature: Math.min(1, sampler.temperature),
          top_k: sampler.top_k, stop_sequences: sampler.stop_sequences.length ? sampler.stop_sequences : undefined,
        });
      let finishReason: string | undefined;
      let promptTokens: number | undefined;
      let completionTokens: number | undefined;
      for await (const frame of upstreamSSE(response, signal)) {
        const data = asRecord(JSON.parse(frame.data));
        const type = stringValue(data.type) ?? frame.event;
        if (type === 'error') {
          yield upstreamStreamError;
          return;
        }
        if (type === 'content_block_delta' || type === 'content_block_start') {
          const block = asRecord(data.delta ?? data.content_block);
          if (block.type === 'thinking_delta' || block.type === 'thinking') {
            const text = stringValue(block.thinking);
            if (text) yield { type: 'reasoning', text };
          }
          if (block.type === 'text_delta' || block.type === 'text') {
            const text = stringValue(block.text);
            if (text) yield { type: 'delta', text };
          }
        }
        if (type === 'message_start' || type === 'message_delta') {
          const usage = asRecord(asRecord(data.message).usage ?? data.usage);
          promptTokens = numberValue(usage.input_tokens) ?? promptTokens;
          completionTokens = numberValue(usage.output_tokens) ?? completionTokens;
          finishReason = stringValue(asRecord(data.delta).stop_reason) ?? finishReason;
          if (promptTokens !== undefined || completionTokens !== undefined) {
            yield {
              type: 'usage', promptTokens, completionTokens,
              totalTokens: promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined,
            };
          }
        }
        if (type === 'message_stop') {
          yield { type: 'done', finishReason };
          return;
        }
      }
      yield upstreamStreamError;
    },
  };
}
