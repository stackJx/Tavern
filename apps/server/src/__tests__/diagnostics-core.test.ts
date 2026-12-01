import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import {
  clientDiagnosticsIngestSchema,
  diagnosticsQuerySchema,
  providerInputSchema,
} from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { exportBackup, stageBackup, unpackBackup } from '../core/backup/index.js';
import { createDiagnostics } from '../core/diagnostics/index.js';
import { computeFingerprint, createRedactor, normalizeRoute } from '../core/diagnostics/redact.js';
import { all, one, openDatabase, run } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate, schemaVersion } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { readEnv } from '../env.js';

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-diag-test-'));
  db = openDatabase(join(dir, 'tavern.db'));
  migrate(db);
});

afterEach(() => {
  try { db.close(); } catch { /* already closed in some tests */ }
  rmSync(dir, { recursive: true, force: true });
});

test('readEnv validates DIAGNOSTICS_RETENTION_DAYS and DIAGNOSTICS_SLOW_MS', () => {
  expect(readEnv({})).toMatchObject({ diagnosticsRetentionDays: 14, diagnosticsSlowMs: 1500 });
  expect(readEnv({ DIAGNOSTICS_RETENTION_DAYS: '30', DIAGNOSTICS_SLOW_MS: '800' })).toMatchObject({
    diagnosticsRetentionDays: 30,
    diagnosticsSlowMs: 800,
  });
  for (const bad of ['', '0', '366', 'abc', '7.5']) {
    expect(() => readEnv({ DIAGNOSTICS_RETENTION_DAYS: bad })).toThrow(/DIAGNOSTICS_RETENTION_DAYS/);
  }
  for (const bad of ['', '49', '60001', 'fast', '100.5']) {
    expect(() => readEnv({ DIAGNOSTICS_SLOW_MS: bad })).toThrow(/DIAGNOSTICS_SLOW_MS/);
  }
});

test('v10 upgrades in place to v11 with diagnostic_events, telemetry_metrics, and all 6 indexes', () => {
  expect(schemaVersion).toBeGreaterThanOrEqual(11);
  const repos = createRepositories(db);
  const provider = repos.providers.insert({
    ...providerInputSchema.parse({
      name: 'Existing',
      type: 'openai_compatible',
      base_url: 'https://example.test',
      api_key: 'kept-v10-key',
    }),
    models_cache: [],
    models_meta: [],
  });

  db.exec(`
    DROP TABLE diagnostic_events;
    DROP TABLE telemetry_metrics;
    DELETE FROM schema_migrations WHERE version = 11;
  `);

  migrate(db);
  migrate(db);

  expect(one(db, 'SELECT name FROM schema_migrations WHERE version = 11')?.name).toBe('diagnostics_and_telemetry');
  expect(repos.providers.get(provider.id)?.api_key).toBe('kept-v10-key');

  const indexes = all(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('diagnostic_events', 'telemetry_metrics')",
  ).map((row) => String(row.name));
  expect(indexes).toEqual(
    expect.arrayContaining([
      'idx_diagnostic_events_created_at',
      'idx_diagnostic_events_fingerprint',
      'idx_diagnostic_events_request_id',
      'idx_diagnostic_events_resolved_level',
      'idx_telemetry_metrics_created_at',
      'idx_telemetry_metrics_kind_name',
    ]),
  );
});

test('backup scrubs diagnostic tables when includeSecrets=false, keeps them when true, and stageBackup validates v11 schema', () => {
  const diagnostics = createDiagnostics(db, dir);
  const event = diagnostics.recordEvent({
    level: 'error',
    source: 'server_http',
    request_id: 'req_backup_1',
    code: 'INTERNAL_ERROR',
    message: 'Secret diagnostic trace',
  })!;
  diagnostics.recordMetric({
    kind: 'api_request',
    name: 'GET /api/chats/:id',
    request_id: 'req_backup_1',
    status_code: 500,
    ok: false,
    duration_ms: 420,
  });

  const assetsDir = join(dir, 'assets');
  const scrubbedZip = exportBackup(db, assetsDir, false).bytes;
  const scrubbedFiles = unzipSync(scrubbedZip);
  const scrubbedDb = Buffer.from(scrubbedFiles['tavern.db']);
  expect(scrubbedDb.includes(Buffer.from(event.id))).toBe(false);
  expect(scrubbedDb.includes(Buffer.from('Secret diagnostic trace'))).toBe(false);

  const scrubbedStaged = stageBackup(dir, unpackBackup(Buffer.from(scrubbedZip)));
  const scrubbedRestored = openDatabase(join(scrubbedStaged, 'tavern.db'));
  try {
    expect(one(scrubbedRestored, 'SELECT COUNT(*) AS count FROM diagnostic_events')?.count).toBe(0);
    expect(one(scrubbedRestored, 'SELECT COUNT(*) AS count FROM telemetry_metrics')?.count).toBe(0);
  } finally {
    scrubbedRestored.close();
    rmSync(scrubbedStaged, { recursive: true, force: true });
  }

  const fullZip = exportBackup(db, assetsDir, true).bytes;
  const fullStaged = stageBackup(dir, unpackBackup(Buffer.from(fullZip)));
  const fullRestored = openDatabase(join(fullStaged, 'tavern.db'));
  try {
    expect(one(fullRestored, 'SELECT COUNT(*) AS count FROM diagnostic_events')?.count).toBe(1);
    expect(one(fullRestored, 'SELECT COUNT(*) AS count FROM telemetry_metrics')?.count).toBe(1);
  } finally {
    fullRestored.close();
    rmSync(fullStaged, { recursive: true, force: true });
  }

  // Missing v11 column should fail stageBackup validation
  db.exec('ALTER TABLE telemetry_metrics DROP COLUMN ttfb_ms');
  expect(() => stageBackup(dir, unpackBackup(Buffer.from(exportBackup(db, assetsDir, false).bytes)))).toThrow(/ttfb_ms/);
});

test('clientDiagnosticsIngestSchema enforces client_* sources and web_vital/client_action kinds', () => {
  const valid = clientDiagnosticsIngestSchema.parse({
    events: [
      {
        source: 'client_api',
        message: 'Network timeout',
        breadcrumbs: [{ ts: '2026-12-01T00:00:00.000Z', type: 'api', label: 'GET /api/chats' }],
      },
    ],
    metrics: [{ kind: 'web_vital', name: 'CLS', duration_ms: 0.04 }],
  });
  expect(valid.events[0].level).toBe('error');
  expect(valid.metrics[0].ok).toBe(true);

  expect(() =>
    clientDiagnosticsIngestSchema.parse({
      events: [{ source: 'server_http', message: 'Spoofed server event' }],
    }),
  ).toThrow();

  expect(() =>
    clientDiagnosticsIngestSchema.parse({
      metrics: [{ kind: 'api_request', name: 'GET /api/chats', duration_ms: 12 }],
    }),
  ).toThrow();

  expect(diagnosticsQuerySchema.parse({})).toEqual({
    resolved: 'all',
    limit: 50,
    offset: 0,
  });
});

test('createRedactor scrubs provider keys, headers, Bearer, sk-, AIza, URL creds, sensitive keys, and enforces length caps', () => {
  const repos = createRepositories(db);
  repos.providers.insert({
    ...providerInputSchema.parse({
      name: 'OpenAI',
      type: 'openai_compatible',
      base_url: 'https://api.example.test/v1',
      api_key: 'MY_CUSTOM_LLM_SECRET_999',
      extra_headers: { 'X-Custom-Auth': 'HEADER_SECRET_TOKEN_XYZ' },
    }),
    models_cache: [],
    models_meta: [],
  });
  repos.ttsProviders.insert({
    name: 'TTS',
    type: 'openai_compatible',
    base_url: 'https://tts.example.test',
    api_key: 'TTS_SECRET_KEY_888',
    extra_headers: { 'X-TTS-Key': 'TTS_HEADER_VAL_777' },
    default_model: 'tts-1',
    default_voice: 'alloy',
    is_default: true,
  });
  repos.imageProviders.insert({
    name: 'Img',
    type: 'gemini',
    base_url: 'https://img.example.test',
    api_key: 'IMG_SECRET_KEY_666',
    extra_headers: {},
    default_model: 'img-1',
    default_style: 'anime',
    is_default: true,
  });
  run(
    db,
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES ('embedding_config', ?, ?)`,
    JSON.stringify({ api_key: 'EMBED_SECRET_KEY_555' }),
    new Date().toISOString(),
  );

  const redactor = createRedactor(db);
  const dirty = [
    'p=MY_CUSTOM_LLM_SECRET_999',
    'h=HEADER_SECRET_TOKEN_XYZ',
    't=TTS_SECRET_KEY_888',
    'th=TTS_HEADER_VAL_777',
    'i=IMG_SECRET_KEY_666',
    'e=EMBED_SECRET_KEY_555',
    'url=https://admin:superpass@proxy.example.test/v1?api_key=querySecret&token=abc',
    'auth=Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    'openai=sk-proj1234567890abcdef',
    'google=AIzaSyD1234567890abcdefghijk',
    'word=task-1234567890abcdef',
  ].join(' ');

  const cleaned = redactor.scrubString(dirty);
  expect(cleaned).not.toContain('MY_CUSTOM_LLM_SECRET_999');
  expect(cleaned).not.toContain('HEADER_SECRET_TOKEN_XYZ');
  expect(cleaned).not.toContain('TTS_SECRET_KEY_888');
  expect(cleaned).not.toContain('TTS_HEADER_VAL_777');
  expect(cleaned).not.toContain('IMG_SECRET_KEY_666');
  expect(cleaned).not.toContain('EMBED_SECRET_KEY_555');
  expect(cleaned).not.toContain('superpass');
  expect(cleaned).not.toContain('querySecret');
  expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  expect(cleaned).not.toContain('sk-proj1234567890abcdef');
  expect(cleaned).not.toContain('AIzaSyD1234567890abcdefghijk');
  expect(cleaned).toContain('https://[redacted]@proxy.example.test/v1?api_key=[redacted]&token=[redacted]');
  expect(cleaned).toContain('Bearer [redacted]');
  expect(cleaned).toContain('word=task-1234567890abcdef');

  // Test cache invalidation picks up new provider secrets immediately
  repos.providers.insert({
    ...providerInputSchema.parse({
      name: 'New',
      type: 'anthropic',
      base_url: 'https://anthropic.example.test',
      api_key: 'ROTATED_FRESH_KEY_321',
    }),
    models_cache: [],
    models_meta: [],
  });
  expect(redactor.scrubString('ROTATED_FRESH_KEY_321')).toBe('ROTATED_FRESH_KEY_321');
  redactor.invalidate();
  expect(redactor.scrubString('ROTATED_FRESH_KEY_321')).toBe('[redacted]');

  const scrubbedCtx = redactor.scrubContext({
    system_prompt: 'You are a secret AI',
    first_mes: 'Hello player',
    mes_example: '<START>',
    password: 'pw',
    invite_code: 'INV123',
    nested: { authorization: 'Bearer xyz', safe: 'ok' },
    huge: 'x'.repeat(5000),
  });
  expect(scrubbedCtx.value.system_prompt).toBe('[redacted]');
  expect(scrubbedCtx.value.first_mes).toBe('[redacted]');
  expect(scrubbedCtx.value.mes_example).toBe('[redacted]');
  expect(scrubbedCtx.value.password).toBe('[redacted]');
  expect(scrubbedCtx.value.invite_code).toBe('[redacted]');
  expect(scrubbedCtx.value.nested).toEqual({ authorization: '[redacted]', safe: 'ok' });
  expect(scrubbedCtx.json.length).toBeLessThanOrEqual(4000);
  expect(() => JSON.parse(scrubbedCtx.json)).not.toThrow();

  const diagnostics = createDiagnostics(db, dir);
  const longBreadcrumbs = Array.from({ length: 35 }, (_, idx) => ({
    ts: `2026-12-01T00:00:${String(idx).padStart(2, '0')}.000Z`,
    type: 'action' as const,
    label: `Action ${idx} Bearer secretToken${idx}`,
  }));
  const recorded = diagnostics.recordEvent({
    source: 'server_http',
    message: 'm'.repeat(2500),
    stack: 'Error: x\n    at fn (/app/src/a.ts:1:1)\n' + 's'.repeat(9000),
    breadcrumbs: longBreadcrumbs,
    context: { system_prompt: 'hidden', okField: 'visible' },
  })!;
  expect(recorded.message.length).toBeLessThanOrEqual(2000);
  expect(recorded.stack!.length).toBeLessThanOrEqual(8000);
  expect(recorded.breadcrumbs).toHaveLength(30);
  expect(recorded.breadcrumbs[0].label).toContain('Action 5 Bearer [redacted]');
  expect(recorded.context).toEqual({ system_prompt: '[redacted]', okField: 'visible' });
});

test('normalizeRoute and computeFingerprint group equivalent errors cleanly', () => {
  expect(normalizeRoute('/api/chats/abc123/messages/xyz789/swipe?foo=bar')).toBe('/api/chats/:id/messages/:id/swipe');
  expect(normalizeRoute('/api/characters/char_1/art/generate')).toBe('/api/characters/:id/art/generate');
  expect(normalizeRoute('/api/ai-assist/sessions/s1/turn/stream')).toBe('/api/ai-assist/sessions/:id/turn/stream');
  expect(normalizeRoute('/api/lorebooks/book1/entries/e2')).toBe('/api/lorebooks/:id/entries/:id');
  expect(normalizeRoute('/api/diagnostics/ai-bundle')).toBe('/api/diagnostics/ai-bundle');

  const fp1 = computeFingerprint({
    source: 'server_http',
    code: 'INTERNAL_ERROR',
    route: '/api/chats/chat_1/messages/msg_1',
    stack: 'Error: boom\n    at sendChat (/app/apps/server/src/routes/chats.ts:88:12)',
    message: 'boom for chat_1',
  });
  const fp2 = computeFingerprint({
    source: 'server_http',
    code: 'INTERNAL_ERROR',
    route: '/api/chats/chat_999/messages/msg_999',
    stack: 'Error: boom\n    at sendChat (/app/apps/server/src/routes/chats.ts:88:34)',
    message: 'boom for chat_999',
  });
  const fpDifferent = computeFingerprint({
    source: 'server_sse',
    code: 'INTERNAL_ERROR',
    route: '/api/chats/chat_999/messages/msg_999',
    stack: 'Error: boom\n    at sendChat (/app/apps/server/src/routes/chats.ts:88:34)',
    message: 'boom',
  });

  expect(fp1).toMatch(/^[0-9a-f]{16}$/);
  expect(fp1).toBe(fp2);
  expect(fp1).not.toBe(fpDifferent);
});

test('writes rotating JSONL logs, guards quiescing/closed DB, and skips diagnostics/health metrics', () => {
  const diagnostics = createDiagnostics(db, dir, { maxLogBytes: 350 });

  for (let i = 0; i < 4; i++) {
    diagnostics.recordEvent({
      source: 'server_http',
      code: 'E_ROTATE',
      message: `Rotation event ${i} with payload ${'x'.repeat(120)}`,
    });
  }

  expect(existsSync(diagnostics.logFilePath)).toBe(true);
  expect(existsSync(diagnostics.prevLogFilePath)).toBe(true);
  expect(statSync(join(dir, 'logs')).mode & 0o777).toBe(0o700);
  expect(statSync(diagnostics.logFilePath).mode & 0o777).toBe(0o600);

  const currentLines = readFileSync(diagnostics.logFilePath, 'utf8').trim().split('\n');
  expect(currentLines.length).toBeGreaterThanOrEqual(1);
  expect(() => JSON.parse(currentLines[0])).not.toThrow();

  // Quiescing writes JSONL only and skips DB writes
  diagnostics.setQuiescing(true);
  const duringQuiescing = diagnostics.recordEvent({
    source: 'server_process',
    code: 'QUIESCE_TEST',
    message: 'During restore',
  });
  expect(duringQuiescing?.code).toBe('QUIESCE_TEST');
  expect(diagnostics.recordMetric({ kind: 'api_request', name: 'GET /api/chats', duration_ms: 10 })).toBeUndefined();
  expect(one(db, "SELECT COUNT(*) AS count FROM diagnostic_events WHERE code = 'QUIESCE_TEST'")?.count).toBe(0);
  diagnostics.setQuiescing(false);

  // Skips /api/health and /api/diagnostics/*
  expect(diagnostics.recordMetric({ kind: 'api_request', name: 'GET /api/health', duration_ms: 5 })).toBeUndefined();
  expect(diagnostics.recordMetric({ kind: 'api_request', name: 'GET /api/diagnostics/events', duration_ms: 5 })).toBeUndefined();

  // Never throws if DB is closed
  db.close();
  expect(() => diagnostics.recordEvent({ source: 'server_process', message: 'After close' })).not.toThrow();
  expect(() => diagnostics.recordMetric({ kind: 'api_request', name: 'GET /api/chats', duration_ms: 5 })).not.toThrow();
});

test('prunes expired rows and enforces maxEvents / maxMetrics caps', () => {
  const diagnostics = createDiagnostics(db, dir, {
    retentionDays: 14,
    maxEvents: 3,
    maxMetrics: 3,
  });

  const oldTs = new Date(Date.now() - 20 * 86_400_000).toISOString();
  diagnostics.recordEvent({ source: 'server_http', message: 'Expired event', created_at: oldTs });
  diagnostics.recordMetric({ kind: 'api_request', name: 'GET /api/old', duration_ms: 10, created_at: oldTs });

  for (let i = 1; i <= 5; i++) {
    diagnostics.recordEvent({
      source: 'server_http',
      message: `Fresh event ${i}`,
      created_at: new Date(Date.now() + i * 1000).toISOString(),
    });
    diagnostics.recordMetric({
      kind: 'api_request',
      name: `GET /api/fresh/${i}`,
      duration_ms: i * 10,
      created_at: new Date(Date.now() + i * 1000).toISOString(),
    });
  }

  diagnostics.prune();

  const keptEvents = all(db, 'SELECT message FROM diagnostic_events ORDER BY created_at ASC').map((r) => r.message);
  expect(keptEvents).toEqual(['Fresh event 3', 'Fresh event 4', 'Fresh event 5']);

  const keptMetrics = all(db, 'SELECT duration_ms FROM telemetry_metrics ORDER BY created_at ASC').map((r) => r.duration_ms);
  expect(keptMetrics).toEqual([30, 40, 50]);
});

test('computes telemetry percentiles, correlation, resolved state, clearAll, and AI debug bundle', () => {
  const diagnostics = createDiagnostics(db, dir, { slowMs: 1000 });

  const serverErr = diagnostics.recordEvent({
    level: 'error',
    source: 'server_sse',
    request_id: 'req_corr_123',
    code: 'SSE_UPSTREAM_TIMEOUT',
    message: 'Upstream provider timed out',
    route: '/api/chats/c1/messages/stream',
    method: 'POST',
    status_code: 502,
    duration_ms: 15000,
    stack: 'TimeoutError: aborted\n    at streamChat (/app/apps/server/src/routes/chats.ts:210:11)',
    context: { provider_type: 'openai_compatible', system_prompt: 'MUST_NOT_LEAK' },
  })!;

  const clientErr = diagnostics.recordEvent({
    level: 'error',
    source: 'client_sse',
    request_id: 'req_corr_123',
    code: 'STREAM_INTERRUPTED',
    message: 'Connection closed early',
    breadcrumbs: [
      { ts: '2026-12-01T05:49:40.102Z', type: 'nav', label: '切换到 chats' },
      { ts: '2026-12-01T05:49:58.448Z', type: 'sse', label: 'POST /api/chats/:id/messages/stream', status: 502, duration_ms: 15000 },
    ],
  })!;

  // 20 API/SSE requests with predictable latency distribution
  for (let i = 1; i <= 18; i++) {
    diagnostics.recordMetric({
      kind: 'api_request',
      name: 'GET /api/chats/chat_a',
      status_code: 200,
      ok: true,
      duration_ms: i * 10,
    });
  }
  const slowMetric = diagnostics.recordMetric({
    kind: 'sse_stream',
    name: 'POST /api/chats/chat_a/messages/stream',
    request_id: 'req_corr_123',
    status_code: 502,
    ok: false,
    duration_ms: 15000,
    ttfb_ms: 1800,
    error_code: 'SSE_UPSTREAM_TIMEOUT',
  })!;
  diagnostics.recordMetric({
    kind: 'sse_stream',
    name: 'POST /api/chats/chat_a/messages/stream',
    status_code: 200,
    ok: true,
    duration_ms: 2000,
    ttfb_ms: 200,
  });

  // Web vitals (including float CLS)
  diagnostics.recordMetric({ kind: 'web_vital', name: 'LCP', duration_ms: 1200 });
  diagnostics.recordMetric({ kind: 'web_vital', name: 'LCP', duration_ms: 2400 });
  diagnostics.recordMetric({ kind: 'web_vital', name: 'LCP', duration_ms: 1800 });
  diagnostics.recordMetric({ kind: 'web_vital', name: 'LCP', duration_ms: 3000 });
  diagnostics.recordMetric({ kind: 'web_vital', name: 'CLS', duration_ms: 0.05 });

  expect(slowMetric.meta.slow).toBe(true);
  expect(slowMetric.name).toBe('POST /api/chats/:id/messages/stream');

  const detail = diagnostics.getEventDetail(serverErr.id)!;
  expect(detail.correlatedEvents.map((e) => e.id)).toEqual([clientErr.id]);
  expect(detail.correlatedMetrics.map((m) => m.id)).toEqual([slowMetric.id]);

  const queried = diagnostics.queryEvents({ source: 'server_sse', q: 'timed out' });
  expect(queried.total).toBe(1);
  expect(queried.openCount).toBe(2);
  expect(queried.grouped[0]).toMatchObject({ fingerprint: serverErr.fingerprint, count: 1 });

  const summary = diagnostics.getTelemetrySummary(24);
  expect(summary.totals.requests).toBe(20);
  expect(summary.totals.errors).toBe(1);
  expect(summary.totals.errorRate).toBe(0.05);
  expect(summary.totals.slowRequests).toBe(2);
  expect(summary.totals.p50Ms).toBe(100);
  expect(summary.totals.p95Ms).toBe(2000);
  expect(summary.totals.sseAvgTtfbMs).toBe(1000);
  expect(summary.totals.sseP95TtfbMs).toBe(1800);
  expect(summary.endpoints[0].name).toBe('POST /api/chats/:id/messages/stream');
  expect(summary.slowest[0].duration_ms).toBe(15000);
  expect(summary.webVitals.LCP).toEqual({ count: 4, p75: 2400, max: 3000 });
  expect(summary.webVitals.CLS).toEqual({ count: 1, p75: 0.05, max: 0.05 });

  const bundle = diagnostics.buildAiDebugBundle({ eventId: serverErr.id, hours: 24 });
  expect(bundle.markdown).toContain('# Tavern AI 调试诊断包');
  expect(bundle.markdown).toContain('req_corr_123');
  expect(bundle.markdown).toContain('SSE_UPSTREAM_TIMEOUT');
  expect(bundle.markdown).toContain('STREAM_INTERRUPTED');
  expect(bundle.markdown).toContain('切换到 chats');
  expect(bundle.markdown).not.toContain('MUST_NOT_LEAK');
  expect(bundle.summary.unresolvedErrors).toBe(2);
  expect(bundle.events.map((e) => e.id)).toEqual([serverErr.id, clientErr.id]);

  const resolved = diagnostics.setResolved(serverErr.id, true)!;
  expect(resolved.resolved).toBe(true);
  expect(diagnostics.queryEvents({ resolved: 'open' }).openCount).toBe(1);

  diagnostics.clearAll();
  expect(diagnostics.queryEvents({}).total).toBe(0);
  expect(diagnostics.getTelemetrySummary(24).totals.requests).toBe(0);
  expect(existsSync(diagnostics.logFilePath)).toBe(false);
  expect(existsSync(diagnostics.prevLogFilePath)).toBe(false);
});
