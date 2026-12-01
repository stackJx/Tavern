import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { nanoid } from 'nanoid';
import {
  TAVERN_VERSION,
  diagnosticsQuerySchema,
} from '@tavern/shared';
import type {
  AiDebugBundle,
  DiagnosticBreadcrumb,
  DiagnosticEvent,
  DiagnosticEventDetail,
  DiagnosticLevel,
  DiagnosticsListResponse,
  DiagnosticSource,
  DiagnosticsQuery,
  GroupedDiagnostic,
  TelemetryEndpointSummary,
  TelemetryKind,
  TelemetryMetric,
  TelemetrySummary,
  TelemetryWebVitalSummary,
} from '@tavern/shared';
import { all, one, run } from '../../db/connection.js';
import type { Database, Row } from '../../db/connection.js';
import { schemaVersion } from '../../db/migrations.js';
import {
  computeFingerprint,
  createRedactor,
  MAX_MESSAGE_LENGTH,
  MAX_STACK_LENGTH,
  normalizeRoute,
} from './redact.js';

const DEFAULT_RETENTION_DAYS = 14;
const DEFAULT_SLOW_MS = 1500;
const DEFAULT_MAX_EVENTS = 2000;
const DEFAULT_MAX_METRICS = 10_000;
const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;
const PRUNE_EVERY_WRITES = 200;

export interface DiagnosticsOptions {
  retentionDays?: number;
  slowMs?: number;
  maxEvents?: number;
  maxMetrics?: number;
  maxLogBytes?: number;
  mode?: string;
}

export interface RecordEventInput {
  level?: DiagnosticLevel;
  source: DiagnosticSource;
  request_id?: string | null;
  code?: string;
  message: string;
  stack?: string | null;
  route?: string | null;
  method?: string | null;
  status_code?: number | null;
  duration_ms?: number | null;
  user_id?: string | null;
  user_role?: string;
  client_meta?: Record<string, unknown>;
  breadcrumbs?: DiagnosticBreadcrumb[];
  context?: Record<string, unknown>;
  created_at?: string;
  resolved?: boolean;
}

export interface RecordMetricInput {
  kind: TelemetryKind;
  name: string;
  request_id?: string | null;
  status_code?: number | null;
  ok?: boolean;
  duration_ms: number;
  ttfb_ms?: number | null;
  error_code?: string | null;
  meta?: Record<string, unknown>;
  created_at?: string;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseBreadcrumbs(raw: unknown): DiagnosticBreadcrumb[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DiagnosticBreadcrumb[]) : [];
  } catch {
    return [];
  }
}

function toEvent(row: Row): DiagnosticEvent {
  return {
    id: String(row.id),
    created_at: String(row.created_at),
    level: String(row.level) as DiagnosticLevel,
    source: String(row.source) as DiagnosticSource,
    fingerprint: String(row.fingerprint),
    request_id: row.request_id == null ? null : String(row.request_id),
    code: String(row.code ?? ''),
    message: String(row.message),
    stack: row.stack == null ? null : String(row.stack),
    route: row.route == null ? null : String(row.route),
    method: row.method == null ? null : String(row.method),
    status_code: row.status_code == null ? null : Number(row.status_code),
    duration_ms: row.duration_ms == null ? null : Number(row.duration_ms),
    user_id: row.user_id == null ? null : String(row.user_id),
    user_role: String(row.user_role ?? 'local'),
    client_meta: parseJsonObject(row.client_meta_json),
    breadcrumbs: parseBreadcrumbs(row.breadcrumbs_json),
    context: parseJsonObject(row.context_json),
    resolved: Number(row.resolved) === 1,
  };
}

function toMetric(row: Row): TelemetryMetric {
  return {
    id: String(row.id),
    created_at: String(row.created_at),
    kind: String(row.kind) as TelemetryKind,
    name: String(row.name),
    request_id: row.request_id == null ? null : String(row.request_id),
    status_code: row.status_code == null ? null : Number(row.status_code),
    ok: Number(row.ok) === 1,
    duration_ms: Number(row.duration_ms),
    ttfb_ms: row.ttfb_ms == null ? null : Number(row.ttfb_ms),
    error_code: row.error_code == null ? null : String(row.error_code),
    meta: parseJsonObject(row.meta_json),
  };
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const index = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return sortedAsc[index] ?? 0;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function formatTimeShort(iso: string): string {
  const idx = iso.indexOf('T');
  return idx >= 0 ? iso.slice(idx + 1, idx + 13) : iso;
}

function formatEventSection(event: DiagnosticEvent): string[] {
  const lines: string[] = [];
  const headerCode = event.code || 'UNSPECIFIED';
  lines.push(`- **[${event.source}] ${headerCode}** (\`${event.created_at}\`)`);
  const metaParts: string[] = [];
  if (event.route) metaParts.push(`路由: \`${event.method ? `${event.method} ` : ''}${event.route}\``);
  if (event.status_code !== null) metaParts.push(`状态: \`${event.status_code}\``);
  if (event.duration_ms !== null) metaParts.push(`耗时: \`${event.duration_ms}ms\``);
  if (metaParts.length > 0) lines.push(`  - ${metaParts.join(' | ')}`);
  lines.push(`  - 消息: \`${event.message.replace(/`/g, "'")}\``);
  if (Object.keys(event.context).length > 0) {
    lines.push(`  - 上下文: \`${JSON.stringify(event.context)}\``);
  }
  if (event.stack) {
    lines.push('  - 堆栈:');
    lines.push('    ```');
    for (const stackLine of event.stack.split(/\r?\n/)) {
      lines.push(`    ${stackLine}`);
    }
    lines.push('    ```');
  }
  if (event.breadcrumbs.length > 0) {
    lines.push('  - 操作面包屑:');
    event.breadcrumbs.forEach((crumb, idx) => {
      const detail = crumb.detail ? ` ${crumb.detail}` : '';
      const status = crumb.status !== undefined ? ` -> \`${crumb.status}\`` : '';
      const duration = crumb.duration_ms !== undefined ? ` (${crumb.duration_ms}ms)` : '';
      lines.push(`    ${idx + 1}. \`${formatTimeShort(crumb.ts)}\` \`[${crumb.type}]\` ${crumb.label}${detail}${status}${duration}`);
    });
  }
  return lines;
}

/** Create the diagnostics & telemetry engine backed by SQLite and rotating JSONL files. */
export function createDiagnostics(db: Database, dataDir: string, options: DiagnosticsOptions = {}) {
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const slowMs = options.slowMs ?? DEFAULT_SLOW_MS;
  const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
  const maxMetrics = options.maxMetrics ?? DEFAULT_MAX_METRICS;
  const maxLogBytes = options.maxLogBytes ?? DEFAULT_MAX_LOG_BYTES;
  const mode = options.mode ?? 'local';

  const logsDir = join(dataDir, 'logs');
  const logFilePath = join(logsDir, 'diagnostics.jsonl');
  const prevLogFilePath = join(logsDir, 'diagnostics.prev.jsonl');
  const redactor = createRedactor(db);

  let quiescing = false;
  let writeCount = 0;
  let prunedOnce = false;

  function writeJsonlLine(line: string) {
    try {
      mkdirSync(logsDir, { recursive: true, mode: 0o700 });
      if (existsSync(logFilePath) && statSync(logFilePath).size >= maxLogBytes) {
        renameSync(logFilePath, prevLogFilePath);
      }
      appendFileSync(logFilePath, line + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch { /* disk logging must never disrupt business flows */ }
  }

  function prune() {
    if (quiescing) return;
    try {
      const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
      run(db, 'DELETE FROM diagnostic_events WHERE created_at < ?', cutoff);
      run(db, 'DELETE FROM telemetry_metrics WHERE created_at < ?', cutoff);
      run(
        db,
        'DELETE FROM diagnostic_events WHERE id NOT IN (SELECT id FROM diagnostic_events ORDER BY created_at DESC, rowid DESC LIMIT ?)',
        maxEvents,
      );
      run(
        db,
        'DELETE FROM telemetry_metrics WHERE id NOT IN (SELECT id FROM telemetry_metrics ORDER BY created_at DESC, rowid DESC LIMIT ?)',
        maxMetrics,
      );
      prunedOnce = true;
    } catch { /* ignore when DB is uninitialized, quiescing, or closed */ }
  }

  function maybePrune() {
    if (!prunedOnce || ++writeCount >= PRUNE_EVERY_WRITES) {
      writeCount = 0;
      prune();
    }
  }

  prune();

  function recordEvent(input: RecordEventInput): DiagnosticEvent | undefined {
    try {
      const level: DiagnosticLevel = input.level ?? 'error';
      const code = redactor.scrubString(input.code ?? '', 80);
      const message = redactor.scrubString(input.message || 'Unknown error', MAX_MESSAGE_LENGTH) || 'Unknown error';
      const stack = input.stack ? redactor.scrubString(input.stack, MAX_STACK_LENGTH) : null;
      const route = input.route ? normalizeRoute(redactor.scrubString(input.route, 300)) : null;
      const method = input.method ? input.method.trim().slice(0, 16).toUpperCase() : null;
      const status_code =
        input.status_code != null && Number.isFinite(input.status_code) ? Math.trunc(input.status_code) : null;
      const duration_ms =
        input.duration_ms != null && Number.isFinite(input.duration_ms)
          ? Math.max(0, Math.round(input.duration_ms))
          : null;
      const client_meta = redactor.scrubRecord(input.client_meta ?? {});
      const breadcrumbs = redactor.scrubBreadcrumbs(input.breadcrumbs ?? []);
      const { value: context, json: contextJson } = redactor.scrubContext(input.context ?? {});
      const fingerprint = computeFingerprint({ source: input.source, code, route, stack, message });

      const event: DiagnosticEvent = {
        id: nanoid(),
        created_at: input.created_at ?? new Date().toISOString(),
        level,
        source: input.source,
        fingerprint,
        request_id: input.request_id ?? null,
        code,
        message,
        stack,
        route,
        method,
        status_code,
        duration_ms,
        user_id: input.user_id ?? null,
        user_role: input.user_role ? input.user_role.slice(0, 32) : 'local',
        client_meta,
        breadcrumbs,
        context,
        resolved: Boolean(input.resolved),
      };

      if (!quiescing) {
        try {
          run(
            db,
            `INSERT INTO diagnostic_events (
              id, created_at, level, source, fingerprint, request_id, code, message, stack,
              route, method, status_code, duration_ms, user_id, user_role,
              client_meta_json, breadcrumbs_json, context_json, resolved
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            event.id,
            event.created_at,
            event.level,
            event.source,
            event.fingerprint,
            event.request_id,
            event.code,
            event.message,
            event.stack,
            event.route,
            event.method,
            event.status_code,
            event.duration_ms,
            event.user_id,
            event.user_role,
            JSON.stringify(event.client_meta),
            JSON.stringify(event.breadcrumbs),
            contextJson,
            event.resolved ? 1 : 0,
          );
          maybePrune();
        } catch { /* skip DB failure while preserving JSONL */ }
      }

      writeJsonlLine(JSON.stringify(event));
      return event;
    } catch {
      return undefined;
    }
  }

  function recordMetric(input: RecordMetricInput): TelemetryMetric | undefined {
    try {
      if (quiescing) return undefined;

      let name = redactor.scrubString(input.name.trim(), 200);
      if (input.kind === 'api_request' || input.kind === 'sse_stream') {
        const methodPath = /^([A-Z]+)\s+(\/.*)$/.exec(name);
        const rawPath = methodPath ? methodPath[2] : name.startsWith('/') ? name : undefined;
        if (rawPath) {
          const cleanPath = normalizeRoute(rawPath);
          if (cleanPath === '/api/health' || cleanPath === '/api/diagnostics' || cleanPath.startsWith('/api/diagnostics/')) {
            return undefined;
          }
          name = methodPath ? `${methodPath[1]} ${cleanPath}` : cleanPath;
        }
      }

      const rawDuration = Number.isFinite(input.duration_ms) ? Math.max(0, input.duration_ms) : 0;
      const duration_ms = input.kind === 'web_vital' ? rawDuration : Math.round(rawDuration);
      const ttfb_ms =
        input.ttfb_ms != null && Number.isFinite(input.ttfb_ms) ? Math.max(0, Math.round(input.ttfb_ms)) : null;
      const status_code =
        input.status_code != null && Number.isFinite(input.status_code) ? Math.trunc(input.status_code) : null;
      const ok = input.ok ?? true;
      const error_code = input.error_code ? redactor.scrubString(input.error_code, 80) : null;

      const rawMeta: Record<string, unknown> = { ...(input.meta ?? {}) };
      if (input.kind !== 'web_vital' && duration_ms >= slowMs) {
        rawMeta.slow = true;
      }
      const meta = redactor.scrubRecord(rawMeta);

      const metric: TelemetryMetric = {
        id: nanoid(),
        created_at: input.created_at ?? new Date().toISOString(),
        kind: input.kind,
        name,
        request_id: input.request_id ?? null,
        status_code,
        ok,
        duration_ms,
        ttfb_ms,
        error_code,
        meta,
      };

      run(
        db,
        `INSERT INTO telemetry_metrics (
          id, created_at, kind, name, request_id, status_code, ok, duration_ms, ttfb_ms, error_code, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        metric.id,
        metric.created_at,
        metric.kind,
        metric.name,
        metric.request_id,
        metric.status_code,
        metric.ok ? 1 : 0,
        metric.duration_ms,
        metric.ttfb_ms,
        metric.error_code,
        JSON.stringify(metric.meta),
      );
      maybePrune();
      return metric;
    } catch {
      return undefined;
    }
  }

  function queryEvents(rawQuery: Partial<DiagnosticsQuery> = {}): DiagnosticsListResponse {
    const query = diagnosticsQuerySchema.parse(rawQuery);
    const clauses: string[] = [];
    const params: (string | number)[] = [];

    if (query.level) {
      clauses.push('level = ?');
      params.push(query.level);
    }
    if (query.source) {
      clauses.push('source = ?');
      params.push(query.source);
    }
    if (query.resolved === 'open') {
      clauses.push('resolved = 0');
    } else if (query.resolved === 'resolved') {
      clauses.push('resolved = 1');
    }
    if (query.requestId) {
      clauses.push('request_id = ?');
      params.push(query.requestId);
    }
    if (query.fingerprint) {
      clauses.push('fingerprint = ?');
      params.push(query.fingerprint);
    }
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      clauses.push("(message LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\' OR COALESCE(route, '') LIKE ? ESCAPE '\\' OR COALESCE(request_id, '') LIKE ? ESCAPE '\\' OR fingerprint LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const items = all(
      db,
      `SELECT * FROM diagnostic_events ${whereClause} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      ...params,
      query.limit,
      query.offset,
    ).map(toEvent);

    const total = Number(
      one(db, `SELECT COUNT(*) AS count FROM diagnostic_events ${whereClause}`, ...params)?.count ?? 0,
    );
    const openCount = Number(
      one(db, 'SELECT COUNT(*) AS count FROM diagnostic_events WHERE resolved = 0')?.count ?? 0,
    );

    const groupedRows = all(
      db,
      `WITH ranked AS (
        SELECT fingerprint, level, source, code, message, route, created_at,
               COUNT(*) OVER (PARTITION BY fingerprint) AS cnt,
               ROW_NUMBER() OVER (PARTITION BY fingerprint ORDER BY created_at DESC, rowid DESC) AS rn
        FROM diagnostic_events
        ${whereClause}
      )
      SELECT fingerprint, cnt AS count, created_at AS latestAt, level, source, code, message, route
      FROM ranked
      WHERE rn = 1
      ORDER BY count DESC, latestAt DESC
      LIMIT 20`,
      ...params,
    );

    const grouped: GroupedDiagnostic[] = groupedRows.map((row) => ({
      fingerprint: String(row.fingerprint),
      count: Number(row.count),
      latestAt: String(row.latestAt),
      level: String(row.level) as DiagnosticLevel,
      source: String(row.source) as DiagnosticSource,
      code: String(row.code ?? ''),
      message: String(row.message),
      route: row.route == null ? null : String(row.route),
    }));

    return { items, total, openCount, grouped };
  }

  function getEventDetail(id: string): DiagnosticEventDetail | undefined {
    const row = one(db, 'SELECT * FROM diagnostic_events WHERE id = ?', id);
    if (!row) return undefined;
    const event = toEvent(row);
    if (!event.request_id) {
      return { event, correlatedEvents: [], correlatedMetrics: [] };
    }
    const correlatedEvents = all(
      db,
      'SELECT * FROM diagnostic_events WHERE request_id = ? AND id != ? ORDER BY created_at ASC, rowid ASC LIMIT 50',
      event.request_id,
      event.id,
    ).map(toEvent);
    const correlatedMetrics = all(
      db,
      'SELECT * FROM telemetry_metrics WHERE request_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 50',
      event.request_id,
    ).map(toMetric);
    return { event, correlatedEvents, correlatedMetrics };
  }

  function setResolved(id: string, resolved: boolean): DiagnosticEvent | undefined {
    const updated = run(db, 'UPDATE diagnostic_events SET resolved = ? WHERE id = ?', resolved ? 1 : 0, id);
    if (!updated.changes) return undefined;
    const row = one(db, 'SELECT * FROM diagnostic_events WHERE id = ?', id);
    return row ? toEvent(row) : undefined;
  }

  function clearAll(scope: 'all' | 'events' | 'telemetry' = 'all') {
    if (!quiescing) {
      try {
        if (scope === 'all' || scope === 'events') run(db, 'DELETE FROM diagnostic_events');
        if (scope === 'all' || scope === 'telemetry') run(db, 'DELETE FROM telemetry_metrics');
      } catch { /* ignore when DB closed */ }
    }
    if (scope === 'all' || scope === 'events') {
      try {
        rmSync(logFilePath, { force: true });
        rmSync(prevLogFilePath, { force: true });
      } catch { /* ignore fs cleanup failures */ }
    }
  }

  function getTelemetrySummary(hours = 24): TelemetrySummary {
    const windowHours = Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 30) : 24;
    const cutoff = new Date(Date.now() - windowHours * 3_600_000).toISOString();
    const metrics = all(
      db,
      'SELECT * FROM telemetry_metrics WHERE created_at >= ? ORDER BY created_at DESC',
      cutoff,
    ).map(toMetric);

    const requestMetrics = metrics.filter((m) => m.kind === 'api_request' || m.kind === 'sse_stream');
    const nonVitalMetrics = metrics.filter((m) => m.kind !== 'web_vital');
    const requestDurations = requestMetrics.map((m) => m.duration_ms).sort((a, b) => a - b);
    const requestErrors = requestMetrics.filter((m) => !m.ok).length;
    const slowRequests = requestMetrics.filter((m) => m.duration_ms >= slowMs || m.meta.slow === true).length;
    const avgMs = requestMetrics.length > 0
      ? Math.round(requestDurations.reduce((sum, val) => sum + val, 0) / requestMetrics.length)
      : 0;

    const sseTtfb = requestMetrics
      .filter((m) => m.kind === 'sse_stream' && m.ttfb_ms !== null)
      .map((m) => m.ttfb_ms as number)
      .sort((a, b) => a - b);
    const sseAvgTtfbMs = sseTtfb.length > 0
      ? Math.round(sseTtfb.reduce((sum, val) => sum + val, 0) / sseTtfb.length)
      : 0;

    const endpointBuckets = new Map<string, { kind: TelemetryKind; name: string; items: TelemetryMetric[] }>();
    for (const metric of nonVitalMetrics) {
      const key = `${metric.kind}::${metric.name}`;
      let bucket = endpointBuckets.get(key);
      if (!bucket) {
        bucket = { kind: metric.kind, name: metric.name, items: [] };
        endpointBuckets.set(key, bucket);
      }
      bucket.items.push(metric);
    }

    const endpoints: TelemetryEndpointSummary[] = Array.from(endpointBuckets.values())
      .map((bucket) => {
        const sorted = bucket.items.map((m) => m.duration_ms).sort((a, b) => a - b);
        const errorCount = bucket.items.filter((m) => !m.ok).length;
        return {
          name: bucket.name,
          kind: bucket.kind,
          count: bucket.items.length,
          errorCount,
          errorRate: bucket.items.length > 0 ? Number((errorCount / bucket.items.length).toFixed(4)) : 0,
          p50Ms: percentile(sorted, 50),
          p95Ms: percentile(sorted, 95),
          maxMs: sorted[sorted.length - 1] ?? 0,
        };
      })
      .sort((a, b) => b.p95Ms - a.p95Ms || b.errorCount - a.errorCount || b.count - a.count)
      .slice(0, 30);

    const slowest = [...nonVitalMetrics]
      .sort((a, b) => b.duration_ms - a.duration_ms)
      .slice(0, 20);

    const vitalBuckets = new Map<string, number[]>();
    for (const metric of metrics) {
      if (metric.kind !== 'web_vital') continue;
      let list = vitalBuckets.get(metric.name);
      if (!list) {
        list = [];
        vitalBuckets.set(metric.name, list);
      }
      list.push(metric.duration_ms);
    }

    const webVitals: Record<string, TelemetryWebVitalSummary> = {};
    for (const [name, values] of vitalBuckets.entries()) {
      const sorted = [...values].sort((a, b) => a - b);
      webVitals[name] = {
        count: sorted.length,
        p75: percentile(sorted, 75),
        max: sorted[sorted.length - 1] ?? 0,
      };
    }

    return {
      windowHours,
      totals: {
        requests: requestMetrics.length,
        errors: requestErrors,
        errorRate: requestMetrics.length > 0 ? Number((requestErrors / requestMetrics.length).toFixed(4)) : 0,
        slowRequests,
        avgMs,
        p50Ms: percentile(requestDurations, 50),
        p95Ms: percentile(requestDurations, 95),
        sseAvgTtfbMs,
        sseP95TtfbMs: percentile(sseTtfb, 95),
      },
      endpoints,
      slowest,
      webVitals,
    };
  }

  function buildAiDebugBundle(params: { eventId?: string; hours?: number; limit?: number } = {}): AiDebugBundle {
    const windowHours = params.hours ?? 24;
    const limit = Math.min(Math.max(params.limit ?? 10, 1), 50);
    const generatedAt = new Date().toISOString();
    const telemetry = getTelemetrySummary(windowHours);
    const openEvents = queryEvents({ resolved: 'open', limit, offset: 0 });
    const cutoff = new Date(Date.now() - telemetry.windowHours * 3_600_000).toISOString();
    const totalRecentErrors = Number(
      one(db, 'SELECT COUNT(*) AS count FROM diagnostic_events WHERE created_at >= ?', cutoff)?.count ?? 0,
    );

    const focusedId = params.eventId ?? openEvents.items[0]?.id ?? queryEvents({ limit: 1, offset: 0 }).items[0]?.id;
    const focused = focusedId ? getEventDetail(focusedId) : undefined;

    const seen = new Set<string>();
    const includedEvents: DiagnosticEvent[] = [];
    const pushEvent = (ev: DiagnosticEvent | undefined) => {
      if (!ev || seen.has(ev.id)) return;
      seen.add(ev.id);
      includedEvents.push(ev);
    };
    if (focused) {
      pushEvent(focused.event);
      for (const correlated of focused.correlatedEvents) pushEvent(correlated);
    }
    for (const item of openEvents.items) {
      if (includedEvents.length >= limit) break;
      pushEvent(item);
    }

    const lines: string[] = [
      '# Tavern AI 调试诊断包',
      `- 生成时间: ${generatedAt}`,
      `- 版本: ${TAVERN_VERSION} | Schema: v${schemaVersion} | 模式: ${mode} | Node: ${process.version} | 平台: ${process.platform} ${process.arch}`,
      `- 本地日志文件: ${logFilePath}`,
      '',
      '## 1. 聚焦异常（同 Request ID 前后端关联）',
    ];

    if (focused) {
      lines.push(`- **Request ID**: \`${focused.event.request_id ?? 'N/A'}\``);
      lines.push(...formatEventSection(focused.event));
      for (const correlated of focused.correlatedEvents) {
        lines.push(...formatEventSection(correlated));
      }
    } else {
      lines.push('- 当前暂无异常记录。');
    }

    lines.push('', `## 2. 最近未解决高频异常 (Top ${limit})`);
    if (openEvents.grouped.length > 0) {
      lines.push('| 指纹 | 级别 | 来源 | 次数 | 最近路由 | 摘要 |');
      lines.push('|---|---|---|---|---|---|');
      for (const group of openEvents.grouped.slice(0, limit)) {
        const route = group.route ?? '-';
        const summary = (group.code || group.message).replace(/\|/g, '/').slice(0, 80);
        lines.push(`| \`${group.fingerprint}\` | ${group.level} | ${group.source} | ${group.count} | ${route} | ${summary} |`);
      }
    } else {
      lines.push('- 暂无未解决异常。');
    }

    const errorPct = (telemetry.totals.errorRate * 100).toFixed(1);
    lines.push(
      '',
      `## 3. 近 ${telemetry.windowHours} 小时性能与慢请求摘要`,
      `- 总请求: \`${telemetry.totals.requests}\` | 错误率: \`${errorPct}%\` | P50: \`${telemetry.totals.p50Ms}ms\` | P95: \`${telemetry.totals.p95Ms}ms\` | 慢请求(>${slowMs}ms): \`${telemetry.totals.slowRequests}\``,
      `- SSE 首字延迟: 平均 \`${telemetry.totals.sseAvgTtfbMs}ms\` | P95 \`${telemetry.totals.sseP95TtfbMs}ms\``,
    );

    if (telemetry.endpoints.length > 0) {
      lines.push('', '### 慢接口 / 高延迟端点 (Top 5)');
      for (const endpoint of telemetry.endpoints.slice(0, 5)) {
        lines.push(`- \`${endpoint.kind}\` \`${endpoint.name}\`: 调用 ${endpoint.count} 次, 错误 ${(endpoint.errorRate * 100).toFixed(1)}%, P50 ${endpoint.p50Ms}ms, P95 ${endpoint.p95Ms}ms, Max ${endpoint.maxMs}ms`);
      }
    }

    return {
      markdown: lines.join('\n'),
      generatedAt,
      logFilePath,
      summary: {
        unresolvedErrors: openEvents.openCount,
        totalRecentErrors,
        errorRate: telemetry.totals.errorRate,
        p95Ms: telemetry.totals.p95Ms,
      },
      events: includedEvents,
    };
  }

  return {
    logFilePath,
    prevLogFilePath,
    setQuiescing(flag: boolean) {
      quiescing = flag;
    },
    invalidateSecrets() {
      redactor.invalidate();
    },
    recordEvent,
    recordMetric,
    queryEvents,
    getEventDetail,
    setResolved,
    clearAll,
    getTelemetrySummary,
    buildAiDebugBundle,
    prune,
  };
}

export type DiagnosticsService = ReturnType<typeof createDiagnostics>;
