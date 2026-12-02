import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  aiDebugBundleSchema,
  characterInputSchema,
  diagnosticsListResponseSchema,
  imageProviderInputSchema,
  providerInputSchema,
  telemetrySummarySchema,
  ttsProviderInputSchema,
} from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { backgroundWork } from '../core/background-work.js';
import type { Fetch } from '../core/providers/adapter.js';
import { all, openDatabase } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';
import { readEnv } from '../env.js';

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-diag-routes-'));
  db = openDatabase(join(dir, 'tavern.db'));
  migrate(db);
  seed(db);
});

afterEach(() => {
  try {
    db.close();
  } catch { /* already closed */ }
  rmSync(dir, { recursive: true, force: true });
});

test('validation diagnostics retain safe field labels and discovery route but never request values', async () => {
  const app = createApp(db, dir);
  try {
    const response = await app.request('/api/providers/discover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extra_headers: ['fixture-private-value'], base_url: 'not-a-url-private-value' }),
    });
    expect(response.status).toBe(400);
    const events = all(db, "SELECT route, context_json FROM diagnostic_events WHERE code = 'VALIDATION_ERROR'");
    expect(events).toHaveLength(1);
    expect(events[0].route).toBe('/api/providers/discover');
    const context = JSON.parse(String(events[0].context_json));
    expect(context.validation_fields).toContain('extra_headers');
    expect(context.validation_fields).toContain('base_url');
    expect(JSON.stringify(events)).not.toContain('fixture-private-value');
    expect(JSON.stringify(events)).not.toContain('not-a-url-private-value');
  } finally { app.closeDatabase(); }
});

const sseChunk = (data: unknown) => 'data: ' + (typeof data === 'string' ? data : JSON.stringify(data)) + '\n\n';
const cookie = (res: Response) => res.headers.get('Set-Cookie')!.split(';')[0]!;

test('assigns X-Request-Id, hides 500 stack/message in HTTP response, and persists redacted stack to SQLite and JSONL', async () => {
  const repos = createRepositories(db);
  repos.providers.insert({
    ...providerInputSchema.parse({
      name: 'SecretProvider',
      type: 'openai_compatible',
      base_url: 'https://secret.example.test/v1',
      api_key: 'provider-ultra-secret-9999',
      default_model: 'gpt-test',
    }),
    models_cache: [],
    models_meta: [],
  });

  const app = createApp(db, dir);
  app.get('/api/_boom-test', () => {
    throw new Error('Unhandled boom with provider-ultra-secret-9999 and sk-live-secret-abcdef123456');
  });

  try {
    const okRes = await app.request('/api/characters');
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('X-Request-Id')).toMatch(/^[A-Za-z0-9_-]{12}$/);

    const errRes = await app.request('/api/_boom-test');
    expect(errRes.status).toBe(500);
    const reqId = errRes.headers.get('X-Request-Id');
    expect(reqId).toMatch(/^[A-Za-z0-9_-]{12}$/);

    const body = await errRes.json();
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: reqId,
      },
    });
    expect(JSON.stringify(body)).not.toContain('Unhandled boom');
    expect(JSON.stringify(body)).not.toContain('provider-ultra-secret-9999');
    expect(JSON.stringify(body)).not.toContain('sk-live-secret');

    const eventsRes = await app.request('/api/diagnostics/events');
    expect(eventsRes.status).toBe(200);
    const eventsData = diagnosticsListResponseSchema.parse(await eventsRes.json());
    const recorded = eventsData.items.find((ev) => ev.request_id === reqId);
    expect(recorded).toBeDefined();
    expect(recorded?.level).toBe('error');
    expect(recorded?.source).toBe('server_http');
    expect(recorded?.code).toBe('INTERNAL_ERROR');
    expect(recorded?.route).toBe('/api/:id');
    expect(recorded?.message).toContain('[redacted]');
    expect(recorded?.message).not.toContain('provider-ultra-secret-9999');
    expect(recorded?.message).not.toContain('sk-live-secret-abcdef123456');
    expect(recorded?.stack).toContain('Error:');

    const jsonl = readFileSync(join(dir, 'logs', 'diagnostics.jsonl'), 'utf8');
    expect(jsonl).toContain(reqId!);
    expect(jsonl).not.toContain('provider-ultra-secret-9999');

    // 404 ApiError emits warn event with requestId, while /api/diagnostics/* does not emit recursive api_request metrics
    const notFoundRes = await app.request('/api/characters/missing-id');
    expect(notFoundRes.status).toBe(404);
    const notFoundReqId = notFoundRes.headers.get('X-Request-Id')!;
    const notFoundBody = await notFoundRes.json();
    expect(notFoundBody.error.requestId).toBe(notFoundReqId);

    const metrics = all(db, 'SELECT * FROM telemetry_metrics');
    expect(metrics.some((m) => m.request_id === reqId && m.kind === 'api_request' && Number(m.ok) === 0)).toBe(true);
    expect(metrics.some((m) => String(m.name).includes('/api/diagnostics'))).toBe(false);
  } finally {
    app.closeDatabase();
  }
});

test('backgroundWork captures un-aborted task failures and ignores intentional pause aborts', async () => {
  const captured: Array<{ message: string; name?: string }> = [];
  const bg = backgroundWork((error, name) => {
    captured.push({ message: error instanceof Error ? error.message : String(error), name });
  });

  await bg.run(async () => {
    throw new Error('vault extraction failed');
  }, 'vault_extract');
  expect(captured).toEqual([{ message: 'vault extraction failed', name: 'vault_extract' }]);

  const throwingBg = backgroundWork(() => {
    throw new Error('reporter threw');
  });
  await throwingBg.run(async () => {
    throw new Error('primary failure');
  }, 'cleanup_check');
  await expect(throwingBg.pause()).resolves.toEqual([]);

  const abortCaptured: unknown[] = [];
  const abortBg = backgroundWork((err) => abortCaptured.push(err));
  abortBg.run(async (signal) => {
    await new Promise<void>((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  }, 'abortable_task');
  await abortBg.pause();
  expect(abortCaptured).toEqual([]);
});

test('chat and ai-creator SSE streams record sse_stream telemetry (with ttfb_ms & duration_ms) and server_sse events on upstream error', async () => {
  let failNextStream = false;
  const fetcher: Fetch = async () => {
    if (failNextStream) {
      throw new Error('Upstream crash containing sk-stream-secret-987654321');
    }
    return new Response(
      sseChunk({ choices: [{ delta: { content: 'Hello world' } }] }) + sseChunk('[DONE]'),
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  };

  const repos = createRepositories(db);
  const card = repos.characters.insert(
    characterInputSchema.parse({ name: 'Lyra', description: 'SECRET_PROMPT_DO_NOT_LOG', first_mes: 'Hi there.' }),
  );
  const provider = repos.providers.insert({
    ...providerInputSchema.parse({
      name: 'StreamMock',
      type: 'openai_compatible',
      base_url: 'https://stream.example.test/v1',
      api_key: 'sk-stream-secret-987654321',
      default_model: 'mock-model',
    }),
    models_cache: [],
    models_meta: [],
  });

  const app = createApp(db, dir, fetcher);
  try {
    const chatRes = await app.request('/api/chats', {
      method: 'POST',
      body: JSON.stringify({ character_id: card.id, provider_id: provider.id }),
    });
    expect(chatRes.status).toBe(201);
    const chat = await chatRes.json();

    // 1) Successful chat SSE stream
    const streamOkRes = await app.request(`/api/chats/${chat.id}/messages/stream`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'send', content: 'PRIVATE_USER_CHAT_TEXT' }),
    });
    expect(streamOkRes.status).toBe(200);
    await streamOkRes.text();
    const okReqId = streamOkRes.headers.get('X-Request-Id')!;

    // 2) Failed chat SSE stream
    failNextStream = true;
    const streamFailRes = await app.request(`/api/chats/${chat.id}/messages/stream`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'send', content: 'ANOTHER_PRIVATE_MESSAGE' }),
    });
    expect(streamFailRes.status).toBe(200);
    const failBody = await streamFailRes.text();
    expect(failBody).toContain('event: error');
    const failReqId = streamFailRes.headers.get('X-Request-Id')!;

    // 3) AI creator SSE stream (success then failure)
    const sessRes = await app.request('/api/ai-assist/sessions', {
      method: 'POST',
      body: JSON.stringify({ kind: 'character', provider_id: provider.id }),
    });
    expect(sessRes.status).toBe(201);
    const sess = await sessRes.json();

    failNextStream = false;
    const creatorOkRes = await app.request(`/api/ai-assist/sessions/${sess.id}/turn/stream`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Make a detective' }),
    });
    expect(creatorOkRes.status).toBe(200);
    await creatorOkRes.text();

    failNextStream = true;
    const creatorFailRes = await app.request(`/api/ai-assist/sessions/${sess.id}/turn/stream`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Trigger failure' }),
    });
    expect(creatorFailRes.status).toBe(200);
    const creatorFailBody = await creatorFailRes.text();
    expect(creatorFailBody).toContain('AI_ASSIST_UPSTREAM');

    const metrics = all(db, "SELECT * FROM telemetry_metrics WHERE kind = 'sse_stream'");
    expect(metrics.length).toBe(4);
    const chatOkMetric = metrics.find((m) => m.request_id === okReqId);
    expect(chatOkMetric).toBeDefined();
    expect(chatOkMetric?.name).toBe('POST /api/chats/:id/messages/stream');
    expect(Number(chatOkMetric?.ok)).toBe(1);
    expect(chatOkMetric?.ttfb_ms).not.toBeNull();
    expect(Number(chatOkMetric?.duration_ms)).toBeGreaterThanOrEqual(0);

    const chatFailMetric = metrics.find((m) => m.request_id === failReqId);
    expect(chatFailMetric).toBeDefined();
    expect(Number(chatFailMetric?.ok)).toBe(0);
    expect(chatFailMetric?.error_code).toBe('UPSTREAM_ERROR');

    // No duplicate api_request metric for SSE routes
    expect(all(db, "SELECT * FROM telemetry_metrics WHERE kind = 'api_request' AND name LIKE '%/stream'")).toHaveLength(0);

    const sseEvents = diagnosticsListResponseSchema.parse(
      await (await app.request('/api/diagnostics/events?source=server_sse')).json(),
    );
    expect(sseEvents.items.length).toBe(2);
    const serialized = JSON.stringify(sseEvents);
    expect(serialized).not.toContain('PRIVATE_USER_CHAT_TEXT');
    expect(serialized).not.toContain('ANOTHER_PRIVATE_MESSAGE');
    expect(serialized).not.toContain('SECRET_PROMPT_DO_NOT_LOG');
    expect(serialized).not.toContain('sk-stream-secret-987654321');
  } finally {
    app.closeDatabase();
  }
});

test('image generation and TTS upstream routes record image_gen / llm_upstream metrics and redacted server_upstream events', async () => {
  let failUpstream = false;
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const fetcher: Fetch = async (input) => {
    const url = String(input);
    if (failUpstream) {
      throw new Error(`Upstream failed at ${url} with Bearer img-tts-secret-5555`);
    }
    if (url.includes('/images/')) {
      return new Response(JSON.stringify({ data: [{ b64_json: png1x1.toString('base64') }] }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(Buffer.from('ID3mockmp3'), { headers: { 'Content-Type': 'audio/mpeg' } });
  };

  const repos = createRepositories(db);
  const card = repos.characters.insert(
    characterInputSchema.parse({ name: 'ArtCard', description: 'Portrait subject', first_mes: 'Hello.' }),
  );
  const imgProvider = repos.imageProviders.insert(
    imageProviderInputSchema.parse({
      name: 'ImgMock',
      type: 'openai_compatible',
      base_url: 'https://img.example.test/v1',
      api_key: 'img-secret-key-4444',
      default_model: 'gpt-image-1',
      is_default: true,
    }),
  );
  const ttsProvider = repos.ttsProviders.insert(
    ttsProviderInputSchema.parse({
      name: 'TtsMock',
      type: 'openai_compatible',
      base_url: 'https://tts.example.test/v1',
      api_key: 'tts-secret-key-5555',
      default_model: 'tts-1',
      default_voice: 'alloy',
      is_default: true,
    }),
  );

  const app = createApp(db, dir, fetcher);
  try {
    // Success image provider test, character art renderArt, & TTS synthesize
    const imgOk = await app.request(`/api/image-providers/${imgProvider.id}/test`, { method: 'POST' });
    expect(imgOk.status).toBe(200);
    const charArtOk = await app.request(`/api/characters/${card.id}/art/generate`, {
      method: 'POST',
      body: JSON.stringify({ target: 'avatar', style: 'anime', aspect_ratio: '1:1', prompt: 'A calm portrait' }),
    });
    expect(charArtOk.status).toBe(201);
    const ttsOk = await app.request('/api/tts/synthesize', {
      method: 'POST',
      body: JSON.stringify({ providerId: ttsProvider.id, text: '“Hello audio test.”' }),
    });
    expect(ttsOk.status).toBe(200);

    // Failures
    failUpstream = true;
    const imgFail = await app.request(`/api/image-providers/${imgProvider.id}/test`, { method: 'POST' });
    expect(imgFail.status).toBe(502);
    const charArtFail = await app.request(`/api/characters/${card.id}/art/generate`, {
      method: 'POST',
      body: JSON.stringify({ target: 'avatar', style: 'anime', aspect_ratio: '1:1', prompt: 'A calm portrait' }),
    });
    expect(charArtFail.status).toBe(502);
    const ttsFail = await app.request(`/api/tts/providers/${ttsProvider.id}/test`, { method: 'POST' });
    expect(ttsFail.status).toBe(502);

    const imgMetrics = all(db, "SELECT * FROM telemetry_metrics WHERE kind = 'image_gen'");
    expect(imgMetrics).toHaveLength(4);
    expect(imgMetrics.filter((m) => Number(m.ok) === 1)).toHaveLength(2);
    expect(imgMetrics.filter((m) => Number(m.ok) === 0 && m.error_code === 'IMAGE_UPSTREAM')).toHaveLength(2);

    const ttsMetrics = all(db, "SELECT * FROM telemetry_metrics WHERE kind = 'llm_upstream'");
    expect(ttsMetrics).toHaveLength(2);
    expect(ttsMetrics.some((m) => Number(m.ok) === 1)).toBe(true);
    expect(ttsMetrics.some((m) => Number(m.ok) === 0 && m.error_code === 'TTS_UPSTREAM')).toBe(true);

    const upstreamEvents = diagnosticsListResponseSchema.parse(
      await (await app.request('/api/diagnostics/events?source=server_upstream')).json(),
    );
    expect(upstreamEvents.items.length).toBe(3);
    expect(JSON.stringify(upstreamEvents)).not.toContain('img-tts-secret-5555');
  } finally {
    app.closeDatabase();
  }
});

test('cloud mode enforces player ingest limits/rate-limit, blocks player admin diagnostics access, and produces redacted AI markdown bundle', async () => {
  const cloudConfig = readEnv({
    TAVERN_MODE: 'cloud',
    TRUST_PROXY: 'true',
    COOKIE_SECURE: 'auto',
    DATA_DIR: dir,
  });
  const baseHeaders = {
    Origin: 'https://tavern.example.test',
    'X-Forwarded-Host': 'tavern.example.test',
    'X-Forwarded-Proto': 'https',
    'X-Forwarded-For': '192.0.2.99',
  };

  const repos = createRepositories(db);
  repos.providers.insert({
    ...providerInputSchema.parse({
      name: 'CloudKey',
      type: 'openai_compatible',
      base_url: 'https://cloud.example.test/v1',
      api_key: 'cloud-top-secret-key-777',
      default_model: 'gpt-4o',
    }),
    models_cache: [],
    models_meta: [],
  });

  const app = createApp(db, dir, undefined, undefined, cloudConfig);
  const req = (path: string, method = 'GET', body?: unknown, token?: string) =>
    app.request('/api' + path, {
      method,
      headers: { ...baseHeaders, ...(token && { Cookie: token }) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });

  try {
    const adminSetup = await req('/auth/setup-admin', 'POST', {
      username: 'admin',
      display_name: 'Admin',
      password: 'very-long-admin-password',
    });
    expect(adminSetup.status).toBe(201);
    const adminToken = cookie(adminSetup);

    const inviteRes = await req('/admin/invites', 'POST', {}, adminToken);
    const inviteCode = (await inviteRes.json()).code as string;
    const playerReg = await req('/auth/register', 'POST', {
      username: 'player1',
      display_name: 'Player One',
      password: 'very-long-player-password',
      invite_code: inviteCode,
    });
    expect(playerReg.status).toBe(201);
    const playerToken = cookie(playerReg);
    const playerId = (await playerReg.json()).user.id as string;

    // 1) Player cannot access any admin diagnostics endpoints
    const forbiddenChecks: Array<[string, string, unknown?]> = [
      ['GET', '/diagnostics/events'],
      ['GET', '/diagnostics/events/some-id'],
      ['PATCH', '/diagnostics/events/some-id', { resolved: true }],
      ['GET', '/diagnostics/telemetry'],
      ['GET', '/diagnostics/ai-bundle'],
      ['POST', '/diagnostics/test-error'],
      ['DELETE', '/diagnostics'],
    ];
    for (const [method, path, body] of forbiddenChecks) {
      const res = await req(path, method, body, playerToken);
      expect(res.status, `${method} ${path}`).toBe(403);
    }

    // 2) Player cannot spoof server_http source
    const spoofRes = await req('/diagnostics/ingest', 'POST', {
      events: [{ source: 'server_http', message: 'spoofed' }],
    }, playerToken);
    expect(spoofRes.status).toBe(400);

    // 3) Payload > 32KB returns 413
    const hugePayload = JSON.stringify({
      events: [{ source: 'client_runtime', message: 'A'.repeat(33 * 1024) }],
    });
    const tooLargeRes = await req('/diagnostics/ingest', 'POST', hugePayload, playerToken);
    expect(tooLargeRes.status).toBe(413);

    // 4) Player can ingest valid client_api & web_vital reports (with secret redaction)
    const ingestRes = await req('/diagnostics/ingest', 'POST', {
      events: [{
        source: 'client_api',
        level: 'error',
        request_id: 'req_correlated_1',
        code: 'HTTP_500',
        message: 'Client saw failure with cloud-top-secret-key-777',
        breadcrumbs: [{ ts: '2026-12-01T00:00:00.000Z', type: 'api', label: 'POST /api/chats', status: 500, duration_ms: 42 }],
      }],
      metrics: [{ kind: 'web_vital', name: 'LCP', duration_ms: 412 }],
    }, playerToken);
    expect(ingestRes.status).toBe(200);
    expect(await ingestRes.json()).toEqual({ ok: true, accepted_events: 1, accepted_metrics: 1 });

    // 5) Rate limit (>30 requests/min) returns 429 and does NOT flood diagnostic_events
    // Note: spoofRes (1) + ingestRes (1) already consumed 2 slots in the 60s window.
    for (let i = 0; i < 28; i++) {
      const ok = await req('/diagnostics/ingest', 'POST', { events: [], metrics: [] }, playerToken);
      expect(ok.status).toBe(200);
    }
    const rateLimited = await req('/diagnostics/ingest', 'POST', { events: [], metrics: [] }, playerToken);
    expect(rateLimited.status).toBe(429);

    // Verify 400/413/429 on /api/diagnostics/* did NOT flood diagnostic_events and /api/diagnostics/* did NOT record metrics
    const eventsAfterAbuse = diagnosticsListResponseSchema.parse(
      await (await req('/diagnostics/events', 'GET', undefined, adminToken)).json(),
    );
    expect(eventsAfterAbuse.items).toHaveLength(1);
    expect(eventsAfterAbuse.items[0]?.user_id).toBe(playerId);
    expect(eventsAfterAbuse.items[0]?.user_role).toBe('player');
    expect(eventsAfterAbuse.items[0]?.message).not.toContain('cloud-top-secret-key-777');
    expect(all(db, "SELECT * FROM telemetry_metrics WHERE name LIKE '%/api/diagnostics%'")).toHaveLength(0);

    // 6) Admin can trigger POST /test-error, inspect detail, patch resolved, query telemetry, and export Markdown AI bundle
    const testErrRes = await req('/diagnostics/test-error', 'POST', undefined, adminToken);
    expect(testErrRes.status).toBe(200);
    const testErrReqId = testErrRes.headers.get('X-Request-Id')!;
    const testErrBody = await testErrRes.json();
    expect(testErrBody.ok).toBe(true);
    expect(testErrBody.event.code).toBe('DIAGNOSTICS_TEST_ERROR');
    expect(testErrBody.event.request_id).toBe(testErrReqId);

    const detailRes = await req(`/diagnostics/events/${testErrBody.event.id}`, 'GET', undefined, adminToken);
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.correlatedMetrics.some((m: { request_id: string }) => m.request_id === testErrReqId)).toBe(true);

    const patchRes = await req(`/diagnostics/events/${testErrBody.event.id}`, 'PATCH', { resolved: true }, adminToken);
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).resolved).toBe(true);

    const telemetryRes = await req('/diagnostics/telemetry?hours=24', 'GET', undefined, adminToken);
    expect(telemetryRes.status).toBe(200);
    const telemetry = telemetrySummarySchema.parse(await telemetryRes.json());
    expect(telemetry.webVitals.LCP?.count).toBe(1);

    const jsonBundleRes = await req(`/diagnostics/ai-bundle?eventId=${testErrBody.event.id}&format=json`, 'GET', undefined, adminToken);
    expect(jsonBundleRes.status).toBe(200);
    const jsonBundle = aiDebugBundleSchema.parse(await jsonBundleRes.json());
    expect(jsonBundle.events.some((e) => e.id === testErrBody.event.id)).toBe(true);

    const mdBundleRes = await req(`/diagnostics/ai-bundle?eventId=${testErrBody.event.id}&format=markdown`, 'GET', undefined, adminToken);
    expect(mdBundleRes.status).toBe(200);
    expect(mdBundleRes.headers.get('Content-Type')).toContain('text/markdown');
    const markdown = await mdBundleRes.text();
    expect(markdown).toContain('# Tavern AI 调试诊断包');
    expect(markdown).toContain(testErrReqId);
    expect(markdown).toContain('DIAGNOSTICS_TEST_ERROR');
    expect(markdown).not.toContain('cloud-top-secret-key-777');

    // 7) Admin can clear diagnostics
    const clearRes = await req('/diagnostics?scope=all', 'DELETE', undefined, adminToken);
    expect(clearRes.status).toBe(200);
    const afterClear = diagnosticsListResponseSchema.parse(
      await (await req('/diagnostics/events', 'GET', undefined, adminToken)).json(),
    );
    expect(afterClear.total).toBe(0);
  } finally {
    app.closeDatabase();
  }
});
