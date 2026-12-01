import { UpstreamError } from './adapter.js';

export interface SSEFrame {
  event: string;
  data: string;
}

const frameLimit = 2 * 1024 * 1024;

export async function* parseSSE(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<SSEFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let line = '';
  let event = '';
  let data: string[] = [];
  let size = 0;
  let escapedLineFeed = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });

  function finishFrame() {
    const frame = data.length ? { event: event || 'message', data: data.join('\n') } : undefined;
    event = '';
    data = [];
    size = 0;
    return frame;
  }

  function finishLine(value: string) {
    if (!value) return finishFrame();
    const colon = value.indexOf(':');
    const field = colon === -1 ? value : value.slice(0, colon);
    const content = colon === -1 ? '' : value.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = content;
    if (field === 'data') {
      size += content.length + 1;
      if (size > frameLimit) throw new UpstreamError();
      data.push(content);
    }
  }

  function* consume(text: string) {
    if (!text.length) return;
    const skipLineFeed = escapedLineFeed && text.startsWith('\n');
    escapedLineFeed = text.endsWith('\r');
    if (skipLineFeed) text = text.slice(1);
    if (!text.length) return;
    const lines = (line + text).split(/\r\n|\r|\n/);
    line = lines.pop()!;
    if (line.length > frameLimit) throw new UpstreamError();
    for (const complete of lines) {
      if (complete.length > frameLimit) throw new UpstreamError();
      const frame = finishLine(complete);
      if (frame) yield frame;
    }
  }

  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      yield* consume(decoder.decode(value, { stream: true }));
    }
    yield* consume(decoder.decode());
    if (line.length) finishLine(line);
    const final = finishFrame();
    if (final) yield final;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function* upstreamSSE(response: Response, signal: AbortSignal) {
  if (!response.body) throw new UpstreamError();
  yield* parseSSE(response.body, signal);
}
