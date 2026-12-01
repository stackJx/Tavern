import {
  asList, asRecord, connectionTester, endpoint, fetchUpstream, normalizeTurns, numberValue,
  providerHeaders, stringValue, upstreamStreamError,
} from './adapter.js';
import type { Fetch, LLMProviderAdapter } from './adapter.js';
import { capabilities, modelEntries, positiveLimit, withCatalog } from './model-info.js';
import { upstreamSSE } from './sse-parser.js';

const auth = (apiKey: string) => ({ 'x-goog-api-key': apiKey });
const url = (base: string, path: string) => endpoint(base, 'v1beta', path, ['models']);

export function geminiAdapter(fetcher: Fetch): LLMProviderAdapter {
  const discoverModels: LLMProviderAdapter['discoverModels'] = async (provider, signal) => {
    const models = [];
    const target = url(provider.base_url, 'models');
    for (let page = 0; page < 5; page++) {
      const response = await fetchUpstream(fetcher, target, providerHeaders(provider, auth(provider.api_key)), signal);
      const result = asRecord(await response.json());
      models.push(...modelEntries(result.models, (entry) => {
        const methods = asList(entry.supportedGenerationMethods);
        const id = stringValue(entry.name)?.replace(/^models\//, '').trim();
        if (!id || (methods.length && !methods.includes('generateContent'))) return;
        return {
          id, name: stringValue(entry.displayName)?.trim() || undefined,
          context_window: positiveLimit(entry.inputTokenLimit), max_output_tokens: positiveLimit(entry.outputTokenLimit),
          supports_reasoning: typeof entry.thinking === 'boolean' ? entry.thinking : undefined,
          supports_vision: capabilities(entry.inputModalities, ['image', 'video']),
        };
      }));
      const next = stringValue(result.nextPageToken);
      if (!next || next === target.searchParams.get('pageToken')) break;
      target.searchParams.set('pageToken', next);
    }
    return withCatalog(models);
  };

  return {
    discoverModels,
    testConnection: connectionTester(discoverModels),
    async *streamChat({ provider, model, messages, sampler, signal }) {
      const { system, turns } = normalizeTurns(messages);
      const target = url(provider.base_url, 'models/' + encodeURIComponent(model.replace(/^models\//, '')) + ':streamGenerateContent');
      target.searchParams.set('alt', 'sse');
      const response = await fetchUpstream(fetcher, target, providerHeaders(provider, auth(provider.api_key), true), signal, {
        systemInstruction: system.length ? { parts: [{ text: system.join('\n\n') }] } : undefined,
        contents: turns.map(({ role, content }) => ({
          role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }],
        })),
        generationConfig: {
          maxOutputTokens: sampler.max_tokens, temperature: sampler.temperature,
          topP: sampler.top_p, topK: sampler.top_k, presencePenalty: sampler.presence_penalty,
          frequencyPenalty: sampler.frequency_penalty,
          stopSequences: sampler.stop_sequences.length ? sampler.stop_sequences : undefined,
        },
      });
      let finishReason: string | undefined;
      for await (const frame of upstreamSSE(response, signal)) {
        if (frame.data.trim() === '[DONE]') {
          yield { type: 'done', finishReason };
          return;
        }
        const data = asRecord(JSON.parse(frame.data));
        if (data.error || frame.event === 'error' || asRecord(data.promptFeedback).blockReason) {
          yield upstreamStreamError;
          return;
        }
        const candidate = asRecord(asList(data.candidates)[0]);
        for (const part of asList(asRecord(candidate.content).parts)) {
          const entry = asRecord(part);
          const text = stringValue(entry.text);
          if (text) yield { type: entry.thought === true ? 'reasoning' : 'delta', text };
        }
        finishReason = stringValue(candidate.finishReason) ?? finishReason;
        if (data.usageMetadata) {
          const usage = asRecord(data.usageMetadata);
          yield {
            type: 'usage', promptTokens: numberValue(usage.promptTokenCount),
            completionTokens: numberValue(usage.candidatesTokenCount), totalTokens: numberValue(usage.totalTokenCount),
          };
        }
      }
      if (finishReason) yield { type: 'done', finishReason };
      else yield upstreamStreamError;
    },
  };
}
