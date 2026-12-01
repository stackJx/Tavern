import type { ChatSseEvents } from '@tavern/shared';

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status?: number) {
    super(message);
  }
}

export const apiPath = (path: string) => '/api' + path;
export const segment = encodeURIComponent;
export const assetUrl = (path?: string | null) => path ? apiPath('/assets/' + path.split('/').map(segment).join('/')) : undefined;

export async function request(path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const form = body instanceof FormData;
  const res = await fetch(apiPath(path), {
    method, signal,
    ...(body === undefined ? {} : {
      body: form ? body : JSON.stringify(body),
      ...(form ? {} : { headers: { 'Content-Type': 'application/json' } }),
    }),
  });
  if (!res.ok) {
    const failure = await res.json().catch(() => undefined);
    if ((res.status === 401 && failure?.error?.code === 'AUTH_REQUIRED') || (res.status === 403 && failure?.error?.code === 'ACCOUNT_DISABLED' && path !== '/auth/me' && path !== '/auth/login')) {
      window.dispatchEvent(new CustomEvent('tavern:auth-status', { detail: { enabled: true, authenticated: false } }));
    }
    throw new ApiError(failure?.error?.message ?? '请求失败，请重试', failure?.error?.code ?? 'REQUEST_FAILED', res.status);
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
  const response = await request(path, 'POST', body, signal);
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError('无法读取生成流', 'STREAM_UNAVAILABLE');
  const decoder = new TextDecoder();
  let buffer = '';
  let previousCR = false;
  let event = '';
  let data: string[] = [];
  let finished = false;

  function dispatch() {
    if (!data.length) { event = ''; return; }
    if (events.some((name) => name === event)) {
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
      if (!finished) throw new ApiError('生成连接提前结束', 'STREAM_INTERRUPTED');
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
