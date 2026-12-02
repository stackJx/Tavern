import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiError, consumeEvents, request } from '../api/client';
import { ingestDiagnostics } from '../api/diagnostics';
import {
  addBreadcrumb,
  captureClientError,
  flushDiagnostics,
  formatLocalAiReport,
  getBreadcrumbs,
  normalizeClientRoute,
  resetDiagnosticsForTest,
} from '../lib/diagnostics';

describe('frontend diagnostics SDK & client integration', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetDiagnosticsForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  test('maintains 30-entry circular breadcrumb buffer and scrubs secrets', () => {
    for (let i = 1; i <= 35; i++) {
      addBreadcrumb({
        type: 'action',
        label: `step-${i} Bearer sk-secret_token_1234567890`,
        detail: `https://example.com/path?api_key=my_secret_key&ok=1`,
      });
    }
    const crumbs = getBreadcrumbs();
    expect(crumbs).toHaveLength(30);
    expect(crumbs[0]?.label).toContain('step-6');
    expect(crumbs[29]?.label).toContain('step-35');
    expect(crumbs[29]?.label).toContain('Bearer [redacted]');
    expect(crumbs[29]?.label).not.toContain('sk-secret_token_1234567890');
    expect(crumbs[29]?.detail).toContain('api_key=[redacted]');
    expect(crumbs[29]?.detail).not.toContain('my_secret_key');
  });

  test('normalizes client and API routes safely', () => {
    expect(normalizeClientRoute('/chats/chat_abc123?token=xyz')).toBe('/chats/:id');
    expect(normalizeClientRoute('/api/chats/abc/messages/def/swipe')).toBe('/api/chats/:id/messages/:id/swipe');
    expect(normalizeClientRoute('/api/providers/discover')).toBe('/api/providers/discover');
    expect(normalizeClientRoute('/diagnostics')).toBe('/diagnostics');
    expect(normalizeClientRoute('/')).toBe('/');
  });

  test('throttles duplicate errors in 10s window and ignores ingest/AbortError', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    for (let i = 0; i < 6; i++) {
      captureClientError({
        level: 'error',
        source: 'client_runtime',
        code: 'SAME_ERR',
        message: 'Repeated failure',
        route: '/chats/c1',
      });
    }
    captureClientError({
      level: 'error',
      source: 'client_api',
      code: 'INGEST_ERR',
      message: 'Failed posting /api/diagnostics/ingest',
      route: '/api/diagnostics/ingest',
    });
    captureClientError({
      level: 'error',
      source: 'client_api',
      code: 'ABORT_ERR',
      message: 'AbortError',
      route: '/chats/c1',
    });

    await flushDiagnostics(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.keepalive).toBe(true);
    const parsed = JSON.parse(String(init.body)) as { events: Array<{ code: string }> };
    expect(parsed.events).toHaveLength(3);
    expect(parsed.events.every((e) => e.code === 'SAME_ERR')).toBe(true);
  });

  test('keeps exact browser ResizeObserver notices as warnings without hiding genuine errors', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    for (const message of ['ResizeObserver loop completed with undelivered notifications.', 'ResizeObserver loop limit exceeded', 'ResizeObserver callback threw TypeError']) {
      captureClientError({ source: 'client_runtime', level: 'error', code: 'UNCAUGHT_ERROR', message });
    }
    captureClientError({ source: 'client_render', level: 'fatal', code: 'REACT_RENDER_ERROR', message: 'ResizeObserver loop limit exceeded' });
    await flushDiagnostics(true);
    const payload = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(payload.events.map(({ level, code }: { level: string; code: string }) => ({ level, code }))).toEqual([
      { level: 'warn', code: 'RESIZE_OBSERVER_LOOP' }, { level: 'warn', code: 'RESIZE_OBSERVER_LOOP' },
      { level: 'error', code: 'UNCAUGHT_ERROR' }, { level: 'fatal', code: 'REACT_RENDER_ERROR' },
    ]);
  });

  test('ingestDiagnostics swallows network/HTTP errors without throwing or recursing', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(ingestDiagnostics({ events: [], metrics: [] }, false)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('formatLocalAiReport includes ApiError requestId, status, and breadcrumbs', () => {
    addBreadcrumb({ type: 'nav', label: '切换到 chats', detail: 'record' });
    addBreadcrumb({ type: 'api', label: 'POST /api/chats/:id/messages', status: 500, duration_ms: 42 });
    const err = new ApiError('Server boom', 'INTERNAL_ERROR', 500, 'req_xyz123456');

    const report = formatLocalAiReport(err);
    expect(report).toContain('Server boom');
    expect(report).toContain('`INTERNAL_ERROR`');
    expect(report).toContain('`500`');
    expect(report).toContain('`req_xyz123456`');
    expect(report).toContain('POST /api/chats/:id/messages');
  });

  test('request() extracts X-Request-Id, records breadcrumbs, and captures 5xx without capturing 4xx', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/diagnostics/ingest') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === '/api/chats/c1') {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: 'req_body_99' } }),
          { status: 500, headers: { 'X-Request-Id': 'req_hdr_99' } },
        );
      }
      return new Response(
        JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Missing' } }),
        { status: 404, headers: { 'X-Request-Id': 'req_404_11' } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(request('/chats/c1', 'GET')).rejects.toMatchObject({
      name: 'Error',
      code: 'INTERNAL_ERROR',
      status: 500,
      requestId: 'req_body_99',
    });
    await expect(request('/characters/missing', 'GET')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      requestId: 'req_404_11',
    });

    await flushDiagnostics();
    const ingestCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/diagnostics/ingest');
    expect(ingestCall).toBeDefined();
    const body = JSON.parse(String(ingestCall?.[1]?.body)) as {
      events: Array<{ source: string; request_id: string | null; status_code: number | null }>;
    };
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({
      source: 'client_api',
      request_id: 'req_body_99',
      status_code: 500,
    });
    expect(getBreadcrumbs().map((b) => b.label)).toEqual([
      'GET /api/chats/:id',
      'GET /api/characters/:id',
    ]);
  });

  test('consumeEvents() captures abnormal stream interruption but ignores manual abort', async () => {
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/diagnostics/ingest') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('event: delta\ndata: {"text":"hi"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'X-Request-Id': 'req_sse_1' } });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const ac = new AbortController();
    await expect(
      consumeEvents<{ delta: { text: string }; done: { ok: boolean } }>(
        '/chats/c1/messages/stream',
        {},
        ac.signal,
        ['delta', 'done'],
        () => {},
        (frame) => frame.event === 'done',
      ),
    ).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', requestId: 'req_sse_1' });

    await flushDiagnostics();
    const ingestCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/diagnostics/ingest');
    expect(ingestCall).toBeDefined();
    const body = JSON.parse(String(ingestCall?.[1]?.body)) as {
      events: Array<{ source: string; code: string; request_id: string | null }>;
    };
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({
      source: 'client_sse',
      code: 'STREAM_INTERRUPTED',
      request_id: 'req_sse_1',
    });
  });
});
