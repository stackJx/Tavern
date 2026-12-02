import type { PromptMessage, ProviderConfig, ProviderModelInfo, SamplerParams, Usage } from '@tavern/shared';

export type UnifiedStreamEvent =
  | { type: 'reasoning'; text: string }
  | { type: 'delta'; text: string }
  | ({ type: 'usage' } & Usage)
  | { type: 'done'; finishReason?: string }
  | { type: 'error'; code: string; message: string };

export interface StreamChatParams {
  provider: ProviderConfig;
  model: string;
  messages: PromptMessage[];
  sampler: SamplerParams;
  signal: AbortSignal;
}

export interface LLMProviderAdapter {
  streamChat(params: StreamChatParams): AsyncIterable<UnifiedStreamEvent>;
  testConnection(provider: ProviderConfig, signal: AbortSignal): Promise<{ ok: boolean; latencyMs: number; message: string }>;
  discoverModels(provider: ProviderConfig, signal: AbortSignal): Promise<ProviderModelInfo[]>;
}
export type Fetch = typeof globalThis.fetch;

export class UpstreamError extends Error {
  constructor(readonly status?: number, readonly detail?: string) {
    super(status ? `Provider returned HTTP ${status}${detail ? `: ${detail}` : ''}` : 'Could not read the provider response');
  }
}

export function redactUpstreamText(text: string, headers: Headers) {
  const secrets = Array.from(headers, ([name, value]) => ['accept', 'content-type'].includes(name)
    ? '' : name === 'authorization' ? value.replace(/^(?:Bearer|Basic)\s+/i, '') : value)
    .filter(Boolean).sort((a, b) => b.length - a.length);
  for (const secret of secrets) text = text.replaceAll(secret, '[redacted]');
  return text.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[\w-]{12,}|AIza[\w-]{20,})\b/g, '[redacted]')
    .replace(/([?&](?:key|token|secret|api_key)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@');
}

async function errorDetail(response: Response, headers: Headers, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) return;
  const limit = 4096;
  const bytes = new Uint8Array(limit);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
  const cancel = () => { void reader.cancel().catch(() => {}); };
  deadline.addEventListener('abort', cancel, { once: true });
  let size = 0;
  try {
    while (size < limit && !deadline.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = value.subarray(0, limit - size);
      bytes.set(part, size);
      size += part.length;
    }
    if (deadline.aborted) return;
    let detail = new TextDecoder().decode(bytes.subarray(0, size));
    try {
      const parsed = asRecord(JSON.parse(detail));
      detail = stringValue(asRecord(parsed.error).message ?? parsed.message ?? parsed.detail) ?? '';
    } catch {
      if (size === limit) detail = detail.replace(/\S+$/, '');
    }
    detail = redactUpstreamText(detail, headers).replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
    return detail.slice(0, 240) || undefined;
  } catch {
    return;
  } finally {
    deadline.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function fetchUpstream(fetcher: Fetch, url: URL, headers: Headers, signal: AbortSignal, body?: object) {
  const response = await fetcher(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers, signal, redirect: 'error',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    throw new UpstreamError(response.status, await errorDetail(response, headers, signal));
  }
  return response;
}

export function endpoint(baseUrl: string, version: string, path: string, suffixes: string[] = []) {
  const url = new URL(baseUrl);
  let prefix = url.pathname.replace(/\/+$/, '');
  for (const suffix of suffixes) {
    if (prefix.endsWith('/' + suffix)) {
      prefix = prefix.slice(0, -suffix.length - 1);
      break;
    }
  }
  if (!/\/v\d+(?:alpha\d*|beta\d*)?$/.test(prefix)) prefix += '/' + version;
  url.pathname = prefix + '/' + path;
  return url;
}

const blockedHeaders = new Set([
  'connection', 'content-length', 'cookie', 'expect', 'host', 'keep-alive', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);
export function providerHeaders(provider: Pick<ProviderConfig, 'extra_headers'>, auth: Record<string, string>, streaming = false) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(provider.extra_headers)) {
    if (!blockedHeaders.has(name.toLowerCase())) headers.set(name, value);
  }
  for (const [name, value] of Object.entries(auth)) if (value) headers.set(name, value);
  if (streaming) headers.set('Content-Type', 'application/json');
  headers.set('Accept', streaming ? 'text/event-stream' : 'application/json');
  return headers;
}

export function connectionTester(discoverModels: LLMProviderAdapter['discoverModels']): LLMProviderAdapter['testConnection'] {
  return async (provider, signal) => {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    try {
      await discoverModels(provider, signal);
      return { ok: true, latencyMs: elapsed(), message: 'Provider is reachable' };
    } catch (error) {
      return {
        ok: false, latencyMs: elapsed(),
        message: error instanceof UpstreamError ? new UpstreamError(error.status).message : 'Provider connection failed',
      };
    }
  };
}

export function normalizeTurns(messages: readonly PromptMessage[]) {
  const system: string[] = [];
  const turns: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const { role, content } of messages) {
    if (!content.trim()) continue;
    if (role === 'system') {
      system.push(content);
      continue;
    }
    const previous = turns.at(-1);
    if (previous?.role === role) previous.content += '\n\n' + content;
    else turns.push({ role, content });
  }
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', content: 'Begin the roleplay.' });
  return { system, turns };
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function stringValue(value: unknown) {
  return typeof value === 'string' ? value : undefined;
}

export function numberValue(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export const upstreamStreamError: UnifiedStreamEvent = {
  type: 'error', code: 'UPSTREAM_ERROR', message: 'The provider reported a generation error',
};
