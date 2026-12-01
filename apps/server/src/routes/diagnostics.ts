import { clientDiagnosticsIngestSchema, diagnosticsQuerySchema } from '@tavern/shared';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { cloudScope } from '../core/cloud/scope.js';
import { getRequestId } from '../core/diagnostics/context.js';
import type { DiagnosticsService } from '../core/diagnostics/index.js';
import { requestIp } from '../core/proxy.js';
import { isPlayer } from '../core/shield/sanitize.js';
import { ApiError, parse, readJson, requireFound } from './http.js';

const MAX_INGEST_BYTES = 32 * 1024;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 30;
const MAX_RATE_BUCKETS = 2000;

const resolvedPatchSchema = z.object({ resolved: z.boolean() });
const telemetryQuerySchema = z.object({
  hours: z.coerce.number().int().min(1).max(168).default(24),
});
const aiBundleQuerySchema = z.object({
  eventId: z.string().trim().max(64).optional().transform((val) => (val ? val : undefined)),
  hours: z.coerce.number().int().min(1).max(168).default(24),
  format: z.enum(['json', 'markdown']).default('json'),
});
const clearScopeQuerySchema = z.object({
  scope: z.enum(['all', 'events', 'telemetry']).default('all'),
});

async function readBoundedText(c: Context, maxBytes: number): Promise<string> {
  const headerLength = Number(c.req.header('content-length'));
  if (Number.isFinite(headerLength) && headerLength > maxBytes) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Diagnostics payload exceeds 32 KB limit');
  }
  const reader = c.req.raw.body?.getReader();
  if (!reader) {
    const text = await c.req.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Diagnostics payload exceeds 32 KB limit');
    }
    return text;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Diagnostics payload exceeds 32 KB limit');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

function assertAdmin() {
  if (isPlayer()) {
    throw new ApiError(403, 'FORBIDDEN', 'Administrator access required');
  }
}

/** REST routes for client diagnostics ingestion, event querying, telemetry, and AI debug bundles. */
export function diagnosticsRoutes(diagnostics: DiagnosticsService, trustProxy: boolean) {
  const rateBuckets = new Map<string, number[]>();

  function checkRateLimit(key: string) {
    const now = Date.now();
    const cutoff = now - RATE_WINDOW_MS;
    const active = (rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (active.length >= RATE_LIMIT) {
      rateBuckets.set(key, active);
      throw new ApiError(429, 'RATE_LIMITED', 'Too many diagnostics reports');
    }
    active.push(now);
    rateBuckets.set(key, active);
    if (rateBuckets.size > MAX_RATE_BUCKETS) {
      for (const [bucketKey, timestamps] of rateBuckets) {
        const kept = timestamps.filter((ts) => ts > cutoff);
        if (kept.length === 0) rateBuckets.delete(bucketKey);
        else rateBuckets.set(bucketKey, kept);
      }
      while (rateBuckets.size > MAX_RATE_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey === undefined) break;
        rateBuckets.delete(oldestKey);
      }
    }
  }

  return new Hono()
    .use('*', async (c, next) => {
      c.header('Cache-Control', 'no-store');
      await next();
    })
    .post('/ingest', async (c) => {
      const rawText = await readBoundedText(c, MAX_INGEST_BYTES);
      const user = cloudScope.getStore()?.user;
      const rateKey = user?.id || requestIp(c, trustProxy);
      checkRateLimit(rateKey);

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawText) as unknown;
      } catch {
        throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON');
      }
      const payload = parse(clientDiagnosticsIngestSchema, rawJson);
      const userId = user?.id ?? null;
      const userRole = user?.role ?? 'local';

      let accepted_events = 0;
      for (const event of payload.events) {
        const saved = diagnostics.recordEvent({
          level: event.level,
          source: event.source,
          request_id: event.request_id ?? null,
          code: event.code,
          message: event.message,
          stack: event.stack ?? null,
          route: event.route ?? null,
          method: event.method ?? null,
          status_code: event.status_code ?? null,
          duration_ms: event.duration_ms ?? null,
          user_id: userId,
          user_role: userRole,
          client_meta: event.client_meta,
          breadcrumbs: event.breadcrumbs,
          context: event.context,
        });
        if (saved) accepted_events++;
      }

      let accepted_metrics = 0;
      for (const metric of payload.metrics) {
        const saved = diagnostics.recordMetric({
          kind: metric.kind,
          name: metric.name,
          request_id: metric.request_id ?? null,
          ok: metric.ok,
          duration_ms: metric.duration_ms,
          meta: metric.meta,
        });
        if (saved) accepted_metrics++;
      }

      return c.json({ ok: true, accepted_events, accepted_metrics });
    })
    .get('/events', (c) => {
      assertAdmin();
      const query = parse(diagnosticsQuerySchema, c.req.query());
      return c.json(diagnostics.queryEvents(query));
    })
    .get('/events/:id', (c) => {
      assertAdmin();
      return c.json(requireFound(diagnostics.getEventDetail(c.req.param('id')), 'Diagnostic event'));
    })
    .patch('/events/:id', async (c) => {
      assertAdmin();
      const { resolved } = parse(resolvedPatchSchema, await readJson(c));
      return c.json(requireFound(diagnostics.setResolved(c.req.param('id'), resolved), 'Diagnostic event'));
    })
    .get('/telemetry', (c) => {
      assertAdmin();
      const { hours } = parse(telemetryQuerySchema, c.req.query());
      return c.json(diagnostics.getTelemetrySummary(hours));
    })
    .get('/ai-bundle', (c) => {
      assertAdmin();
      const { eventId, hours, format } = parse(aiBundleQuerySchema, c.req.query());
      const bundle = diagnostics.buildAiDebugBundle({ eventId, hours });
      if (format === 'markdown') {
        return c.body(bundle.markdown, 200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="tavern-ai-debug-bundle.md"',
        });
      }
      return c.json(bundle);
    })
    .post('/test-error', (c) => {
      assertAdmin();
      diagnostics.invalidateSecrets();
      const user = cloudScope.getStore()?.user;
      const requestId = getRequestId() ?? null;
      const syntheticError = new Error('[TEST] Diagnostics pipeline verification event');
      const event = diagnostics.recordEvent({
        level: 'error',
        source: 'server_http',
        request_id: requestId,
        code: 'DIAGNOSTICS_TEST_ERROR',
        message: '[TEST] Diagnostics pipeline verification event',
        stack: syntheticError.stack ?? null,
        route: '/api/diagnostics/test-error',
        method: 'POST',
        status_code: 500,
        duration_ms: 1,
        user_id: user?.id ?? null,
        user_role: user?.role ?? 'local',
        context: { synthetic: true },
      });
      diagnostics.recordMetric({
        kind: 'api_request',
        name: '[TEST] diagnostics-pipeline-check',
        request_id: requestId,
        status_code: 500,
        ok: false,
        duration_ms: 1,
        error_code: 'DIAGNOSTICS_TEST_ERROR',
        meta: { synthetic: true },
      });
      return c.json({ ok: true, event });
    })
    .delete('/', (c) => {
      assertAdmin();
      const { scope } = parse(clearScopeQuerySchema, c.req.query());
      diagnostics.clearAll(scope);
      return c.json({ ok: true });
    });
}
