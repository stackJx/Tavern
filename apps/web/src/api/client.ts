import type { ChatSseEvents } from '@tavern/shared';
import {
  addBreadcrumb,
  captureClientError,
  isAbortError,
  normalizeClientRoute,
} from '../lib/diagnostics';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const apiPath = (path: string) => '/api' + path;
export const segment = encodeURIComponent;
export const assetUrl = (path?: string | null) => path ? apiPath('/assets/' + path.split('/').map(segment).join('/')) : undefined;

export async function request(path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const form = body instanceof FormData;
  const startedAt = performance.now();
  const normalizedPath = normalizeClientRoute(apiPath(path));
  const skipDiagnostics = path.startsWith('/diagnostics/ingest');

  let res: Response;
  try {
    res = await fetch(apiPath(path), {
      method, signal,
      ...(body === undefined ? {} : {
        body: form ? body : JSON.stringify(body),
        ...(form ? {} : { headers: { 'Content-Type': 'application/json' } }),
      }),
    });
  } catch (error) {
    const duration_ms = Math.round(performance.now() - startedAt);
    if (!skipDiagnostics && !isAbortError(error)) {
      addBreadcrumb({
        type: 'api',
        label: `${method} ${normalizedPath}`,
        detail: error instanceof Error ? error.message : 'Network error',
        status: 0,
        duration_ms,
      });
      if (error instanceof TypeError || error instanceof Error) {
        captureClientError({
          level: 'error',
          source: 'client_api',
          code: 'NETWORK_ERROR',
          message: error.message || 'Network request failed',
          stack: error.stack ?? null,
          route: normalizedPath,
          method,
          duration_ms,
        });
      }
    }
    throw error;
  }

  const duration_ms = Math.round(performance.now() - startedAt);
  const headerRequestId = res.headers.get('X-Request-Id') ?? undefined;

  if (!res.ok) {
    const failure = await res.json().catch(() => undefined);
    const requestId = (typeof failure?.error?.requestId === 'string' ? failure.error.requestId : undefined) ?? headerRequestId;
    if (!skipDiagnostics) {
      addBreadcrumb({
        type: 'api',
        label: `${method} ${normalizedPath}`,
        detail: typeof failure?.error?.code === 'string' ? failure.error.code : undefined,
        status: res.status,
        duration_ms,
      });
      if (res.status >= 500) {
        captureClientError({
          level: 'error',
          source: 'client_api',
          request_id: requestId ?? null,
          code: failure?.error?.code ?? 'REQUEST_FAILED',
          message: failure?.error?.message ?? `HTTP ${res.status}`,
          route: normalizedPath,
          method,
          status_code: res.status,
          duration_ms,
        });
      }
    }
    if ((res.status === 401 && failure?.error?.code === 'AUTH_REQUIRED') || (res.status === 403 && failure?.error?.code === 'ACCOUNT_DISABLED' && path !== '/auth/me' && path !== '/auth/login')) {
      window.dispatchEvent(new CustomEvent('tavern:auth-status', { detail: { enabled: true, authenticated: false } }));
    }
    throw new ApiError(failure?.error?.message ?? '请求失败，请重试', failure?.error?.code ?? 'REQUEST_FAILED', res.status, requestId, failure?.error?.details);
  }

  if (!skipDiagnostics) {
    addBreadcrumb({
      type: 'api',
      label: `${method} ${normalizedPath}`,
      status: res.status,
      duration_ms,
    });
  }
  return res;
}

export async function json<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await request(path, method, body, signal)).json();
}

export function upload<T>(path: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  return json<T>(path, 'POST', form);
}

export type EventFrame<T> = { [K in keyof T & string]: { event: K; data: T[K] } }[keyof T & string];

export function consumeStream(path: string, body: unknown, signal: AbortSignal, receive: (frame: EventFrame<ChatSseEvents>) => void) {
  return consumeEvents<ChatSseEvents>(path, body, signal, ['start', 'reasoning', 'delta', 'done', 'error'], receive,
    (frame) => (frame.event === 'done' && !frame.data.hasMore) || frame.event === 'error');
}

export async function consumeEvents<T>(path: string, body: unknown, signal: AbortSignal, events: (keyof T & string)[],
  receive: (frame: EventFrame<T>) => void, terminal: (frame: EventFrame<T>) => boolean) {
  const startedAt = performance.now();
  const normalizedPath = normalizeClientRoute(apiPath(path));
  const response = await request(path, 'POST', body, signal);
  const requestId = response.headers.get('X-Request-Id') ?? undefined;
  let ttfbMs: number | undefined;
  const reader = response.body?.getReader();
  if (!reader) {
    const duration_ms = Math.round(performance.now() - startedAt);
    addBreadcrumb({
      type: 'sse',
      label: `POST ${normalizedPath}`,
      detail: 'STREAM_UNAVAILABLE',
      status: response.status,
      duration_ms,
    });
    captureClientError({
      level: 'error',
      source: 'client_sse',
      request_id: requestId ?? null,
      code: 'STREAM_UNAVAILABLE',
      message: '无法读取生成流',
      route: normalizedPath,
      method: 'POST',
      status_code: response.status,
      duration_ms,
    });
    throw new ApiError('无法读取生成流', 'STREAM_UNAVAILABLE', response.status, requestId);
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let previousCR = false;
  let event = '';
  let data: string[] = [];
  let finished = false;

  function dispatch() {
    if (!data.length) { event = ''; return; }
    if (events.some((name) => name === event)) {
      if (ttfbMs === undefined) ttfbMs = Math.round(performance.now() - startedAt);
      const frame = { event, data: JSON.parse(data.join('\n')) } as EventFrame<T>;
      receive(frame);
      if (terminal(frame)) finished = true;
    }
    event = '';
    data = [];
  }

  function feed(text: string) {
    for (const char of text) {
      if (previousCR && char === '\n') { previousCR = false; continue; }
      previousCR = char === '\r';
      if (char !== '\n' && char !== '\r') { buffer += char; continue; }
      if (!buffer) dispatch();
      else if (buffer.startsWith('event:')) event = buffer.slice(6).trim();
      else if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /, ''));
      buffer = '';
    }
  }

  try {
    while (!finished) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      feed(decoder.decode(value, { stream: true }));
    }
    if (!finished) {
      feed(decoder.decode() + '\n\n');
      if (!finished) throw new ApiError('生成连接提前结束', 'STREAM_INTERRUPTED', response.status, requestId);
    }
    addBreadcrumb({
      type: 'sse',
      label: `POST ${normalizedPath}`,
      detail: ttfbMs !== undefined ? `ttfb ${ttfbMs}ms` : undefined,
      status: response.status,
      duration_ms: Math.round(performance.now() - startedAt),
    });
  } catch (error) {
    const duration_ms = Math.round(performance.now() - startedAt);
    if (!signal.aborted && !isAbortError(error)) {
      addBreadcrumb({
        type: 'sse',
        label: `POST ${normalizedPath}`,
        detail: error instanceof Error ? error.message : 'Stream failed',
        status: response.status,
        duration_ms,
      });
      captureClientError({
        level: 'error',
        source: 'client_sse',
        request_id: requestId ?? null,
        code: error instanceof ApiError ? error.code : 'SSE_STREAM_ERROR',
        message: error instanceof Error ? error.message : '生成连接异常中断',
        stack: error instanceof Error ? (error.stack ?? null) : null,
        route: normalizedPath,
        method: 'POST',
        status_code: response.status,
        duration_ms,
        context: ttfbMs !== undefined ? { ttfb_ms: ttfbMs } : {},
      });
    }
    throw error;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
