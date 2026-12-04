import { isIPv4 } from 'node:net';
import { isQwen3Model } from '@tavern/shared';
import type { PromptMessage, ProviderConfig } from '@tavern/shared';
import {
  asList, asRecord, connectionTester, endpoint, fetchUpstream, numberValue,
  providerHeaders, stringValue, UpstreamError, upstreamStreamError,
} from './adapter.js';
import type { Fetch, LLMProviderAdapter } from './adapter.js';
import { capabilities, discoverCompatible, positiveLimit, withCatalog } from './model-info.js';
import type { RawModel } from './model-info.js';
import { upstreamSSE } from './sse-parser.js';

const auth = (apiKey: string) => ({ Authorization: apiKey ? `Bearer ${apiKey}` : '' });
const url = (base: string, path: string) => endpoint(base, 'v1', path, ['chat/completions', 'models']);

export function normalizeOpenAiSystemMessages(messages: readonly PromptMessage[]): PromptMessage[] {
  const system: string[] = [];
  const rest: PromptMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content.trim()) system.push(message.content);
    } else {
      rest.push(message);
    }
  }
  return system.length ? [{ role: 'system', content: system.join('\n\n') }, ...rest] : rest;
}

function hasLaterSystemMessage(messages: readonly PromptMessage[]) {
  return messages.some((message, index) => message.role === 'system' && index > 0);
}

function isLeadingSystemError(error: unknown) {
  return error instanceof UpstreamError && error.status === 400
    && /system\b/i.test(error.detail ?? '')
    && /(?:begin|first|start|position|middle|after|only\s+one|multiple|leading|front|开头|最前|首条)/i.test(error.detail ?? '');
}

// Deliberately no transport probing/retry: a deployment must opt in to its supported dialect.
function qwenThinkingFields(provider: ProviderConfig, model: string) {
  const mode = provider.qwen_thinking_mode ?? 'auto';
  if (!isQwen3Model(model) || mode === 'auto') return {};
  const enable_thinking = mode === 'enabled';
  return provider.qwen_thinking_transport === 'native'
    ? { enable_thinking }
    : { chat_template_kwargs: { enable_thinking } };
}

export function openaiAdapter(fetcher: Fetch): LLMProviderAdapter {
  const leadingSystemOnly = new Set<string>();
  const discoverModels: LLMProviderAdapter['discoverModels'] = async (provider, signal) => {
    const response = await fetchUpstream(fetcher, url(provider.base_url, 'models'), providerHeaders(provider, auth(provider.api_key)), signal);
    const models = discoverCompatible(asRecord(await response.json()).data);
    const base = new URL(provider.base_url);
    if (isLocalOllama(base) && models.some((model) => !model.context_window)) {
      await supplementOllama(fetcher, base, models, signal);
    }
    return withCatalog(models);
  };
  return {
    discoverModels,
    testConnection: connectionTester(discoverModels),
    async *streamChat({ provider, model, messages, sampler, signal }) {
      const target = url(provider.base_url, 'chat/completions');
      const nativeReasoning = target.hostname === 'api.openai.com' && /^(?:gpt-[56]|o[134])(?:$|[-.])/.test(model);
      const sampling = nativeReasoning ? { max_completion_tokens: sampler.max_tokens } : {
        max_tokens: sampler.max_tokens, temperature: sampler.temperature, top_p: sampler.top_p,
        presence_penalty: sampler.presence_penalty, frequency_penalty: sampler.frequency_penalty,
        stop: sampler.stop_sequences.length ? sampler.stop_sequences : undefined,
      };
      const sendRequest = (payloadMessages: readonly PromptMessage[]) => fetchUpstream(
        fetcher, target, providerHeaders(provider, auth(provider.api_key), true), signal,
        { model, messages: payloadMessages, stream: true, ...sampling, ...qwenThinkingFields(provider, model) },
      );
      const cacheKey = `${target.origin}${target.pathname}::${model}`;
      const shouldNormalize = leadingSystemOnly.has(cacheKey);
      let response: Response;
      try {
        response = await sendRequest(shouldNormalize ? normalizeOpenAiSystemMessages(messages) : messages);
      } catch (error) {
        if (!shouldNormalize && hasLaterSystemMessage(messages) && isLeadingSystemError(error)) {
          if (leadingSystemOnly.size >= 500) leadingSystemOnly.clear();
          leadingSystemOnly.add(cacheKey);
          response = await sendRequest(normalizeOpenAiSystemMessages(messages));
        } else {
          throw error;
        }
      }
      let finishReason: string | undefined;
      for await (const frame of upstreamSSE(response, signal)) {
        if (frame.data.trim() === '[DONE]') {
          yield { type: 'done', finishReason };
          return;
        }
        const data = asRecord(JSON.parse(frame.data));
        if (data.error || frame.event === 'error') {
          yield upstreamStreamError;
          return;
        }
        const choice = asRecord(asList(data.choices)[0]);
        const delta = asRecord(choice.delta);
        const reasoning = stringValue(delta.reasoning_content) ?? stringValue(delta.reasoning);
        const content = stringValue(delta.content);
        if (reasoning) yield { type: 'reasoning', text: reasoning };
        if (content) yield { type: 'delta', text: content };
        finishReason = stringValue(choice.finish_reason) ?? finishReason;
        if (data.usage) {
          const usage = asRecord(data.usage);
          yield {
            type: 'usage', promptTokens: numberValue(usage.prompt_tokens),
            completionTokens: numberValue(usage.completion_tokens), totalTokens: numberValue(usage.total_tokens),
          };
        }
      }
      if (finishReason) yield { type: 'done', finishReason };
      else yield upstreamStreamError;
    },
  };
}

function isLocalOllama(base: URL) {
  if (base.port !== '11434') return false;
  const host = base.hostname.replace(/\.$/, '');
  return host === 'localhost' || host === '[::1]' || (isIPv4(host) && /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host));
}

async function supplementOllama(fetcher: Fetch, base: URL, models: RawModel[], signal: AbortSignal) {
  const queue = models.filter((model) => !model.context_window).slice(0, 9);
  const target = new URL('/api/show', base);
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(1400)]);
  const headers = new Headers({ 'Content-Type': 'application/json' });
  async function worker() {
    while (queue.length && !bounded.aborted) {
      const model = queue.shift()!;
      try {
        const response = await fetchUpstream(fetcher, target, headers, bounded, { model: model.id });
        const result = asRecord(await response.json());
        const context = Object.entries(asRecord(result.model_info)).find(([key]) => key.endsWith('.context_length'))?.[1];
        const configured = /(?:^|\n)num_ctx\s+(\d+)/.exec(stringValue(result.parameters) ?? '')?.[1];
        model.context_window = positiveLimit(Number(configured), context);
        model.supports_reasoning ??= capabilities(result.capabilities, ['thinking']);
        model.supports_vision ??= capabilities(result.capabilities, ['vision']);
      } catch { /* Keep the primary model list if the optional Ollama lookup fails. */ }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
}
