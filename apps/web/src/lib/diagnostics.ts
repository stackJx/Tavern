import type {
  ClientDiagnosticsIngest,
  ClientEventInput,
  ClientMetricInput,
  DiagnosticBreadcrumb,
} from '@tavern/shared';
import { ingestDiagnostics } from '../api/diagnostics';

export const DIAGNOSTICS_CHANGED_EVENT = 'tavern:diagnostics-changed';

const MAX_BREADCRUMBS = 30;
const MAX_PENDING_EVENTS = 20;
const MAX_PENDING_METRICS = 30;
const ERROR_FLUSH_DELAY_MS = 300;
const METRIC_FLUSH_DELAY_MS = 5000;
const THROTTLE_WINDOW_MS = 10_000;
const THROTTLE_MAX_PER_KEY = 3;
const MAX_THROTTLE_BUCKETS = 200;

const SENSITIVE_KEY_RE =
  /password|passcode|api_?key|authorization|cookie|secret|token|invite_?code|system_?prompt|first_mes|mes_example|raw_prompt/i;

const STATIC_ROUTE_SEGMENTS = new Set([
  'api',
  'chats',
  'characters',
  'lorebooks',
  'presets',
  'personas',
  'providers',
  'discover',
  'regex',
  'tts',
  'media',
  'admin',
  'diagnostics',
  'messages',
  'import',
  'batch-delete',
  'stream',
  'abort',
  'art',
  'prompt',
  'generate',
  'upload',
  'promote-background',
  'delete-impact',
  'ingest',
  'events',
  'telemetry',
  'ai-bundle',
  'test-error',
  'health',
  'auth',
  'invites',
  'setup-admin',
  'login',
  'logout',
  'register',
  'me',
  'models',
  'available',
  'backup',
  'restore',
  'export',
  'tree',
  'branches',
  'switch',
  'clone',
  'swipe',
  'swipes',
  'state',
  'memory',
  'compact',
  'vault',
  'recall',
  'embedding',
  'participants',
  'illustrations',
  'backgrounds',
  'ambience',
  'image-providers',
  'ai-assist',
  'sessions',
  'revert',
  'apply',
  'turn',
  'avatar',
  'avatar-from-asset',
  'assets',
  'lore',
  'entries',
  'batch',
  'test',
  'settings',
  'users',
  'quota',
  'audit-logs',
  'status',
  'setup',
  'disable',
  'duplicate',
  'illustrate',
  'rollback',
  'synthesize',
  'character',
  'lorebook',
  'regenerate',
  'fork',
  'edit',
  'pin',
  'reindex',
  'clear',
  'stop',
  'stats',
  'new',
]);

interface ErrorSnapshot {
  message: string;
  code?: string;
  status?: number;
  requestId?: string;
  stack?: string;
  route?: string;
  source?: string;
}

const breadcrumbs: DiagnosticBreadcrumb[] = [];
const pendingEvents: ClientEventInput[] = [];
const pendingMetrics: ClientMetricInput[] = [];
const throttleMap = new Map<string, number[]>();

let errorFlushTimer: ReturnType<typeof setTimeout> | undefined;
let metricFlushTimer: ReturnType<typeof setTimeout> | undefined;
let lastErrorSnapshot: ErrorSnapshot | undefined;
let installed = false;

export function notifyDiagnosticsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DIAGNOSTICS_CHANGED_EVENT));
  }
}

export function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= 3) return value.slice(0, maxLength);
  return value.slice(0, maxLength - 3) + '...';
}

export function scrubSensitiveText(value: string, maxLength?: number): string {
  let scrubbed = value
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/([?&](?:key|token|secret|api_?key|passcode|password|invite_?code)=)[^&\s#]+/gi, '$1[redacted]')
    .replace(/(https?:\/\/)[^:\s/@]+:[^@\s/@]+@/gi, '$1[redacted]@')
    .replace(
      /("(?:password|passcode|api_?key|authorization|cookie|secret|token|invite_?code|system_?prompt|first_mes|mes_example|raw_prompt)"\s*:\s*")[^"]*(")/gi,
      '$1[redacted]$2',
    );
  if (maxLength !== undefined) scrubbed = truncateText(scrubbed, maxLength);
  return scrubbed;
}

function scrubScalarMap(
  record: Record<string, string | number | boolean | null> | undefined,
  maxValueLength: number,
): Record<string, string | number | boolean | null> {
  if (!record) return {};
  const result: Record<string, string | number | boolean | null> = {};
  for (const [rawKey, rawVal] of Object.entries(record)) {
    const key = truncateText(rawKey, 40);
    if (SENSITIVE_KEY_RE.test(key)) {
      result[key] = '[redacted]';
      continue;
    }
    if (typeof rawVal === 'string') {
      result[key] = scrubSensitiveText(rawVal, maxValueLength);
    } else if (typeof rawVal === 'number' || typeof rawVal === 'boolean' || rawVal === null) {
      result[key] = rawVal;
    }
  }
  return result;
}

/** Normalize client or API route paths by collapsing dynamic IDs to `:id` and stripping query params. */
export function normalizeClientRoute(path: string | null | undefined): string {
  if (!path) return '/';
  let pathname = path.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      // Fall back to string splitting below.
    }
  }
  const withoutQuery = pathname.split('?')[0]?.split('#')[0]?.trim() ?? '';
  if (!withoutQuery || withoutQuery === '/') return '/';
  const ensured = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  const segments = ensured.split('/').filter(Boolean);
  if (segments.length === 0) return '/';
  return '/' + segments.map((seg) => (STATIC_ROUTE_SEGMENTS.has(seg) ? seg : ':id')).join('/');
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return 'name' in error && (error as { name?: unknown }).name === 'AbortError';
}

function isDiagnosticsIngestTarget(value: string | null | undefined): boolean {
  return Boolean(value && value.includes('/api/diagnostics/ingest'));
}

/** Add a scrubbed entry to the 30-item circular breadcrumb buffer. */
export function addBreadcrumb(
  input: Omit<DiagnosticBreadcrumb, 'ts'> & { ts?: string },
): void {
  const entry: DiagnosticBreadcrumb = {
    ts: truncateText(input.ts ?? new Date().toISOString(), 40),
    type: input.type,
    label: scrubSensitiveText(input.label, 200),
    ...(input.detail !== undefined && input.detail !== ''
      ? { detail: scrubSensitiveText(input.detail, 300) }
      : {}),
    ...(input.status !== undefined && Number.isFinite(input.status)
      ? { status: Math.trunc(input.status) }
      : {}),
    ...(input.duration_ms !== undefined && Number.isFinite(input.duration_ms) && input.duration_ms >= 0
      ? { duration_ms: Math.round(input.duration_ms) }
      : {}),
  };
  breadcrumbs.push(entry);
  while (breadcrumbs.length > MAX_BREADCRUMBS) breadcrumbs.shift();
}

/** Return a snapshot copy of the current breadcrumb buffer. */
export function getBreadcrumbs(): DiagnosticBreadcrumb[] {
  return breadcrumbs.map((item) => ({ ...item }));
}

function defaultClientMeta(): Record<string, string | number | boolean | null> {
  const meta: Record<string, string | number | boolean | null> = {};
  if (typeof navigator !== 'undefined' && navigator.userAgent) {
    meta.ua = truncateText(navigator.userAgent, 200);
  }
  if (typeof window !== 'undefined') {
    meta.viewport = `${window.innerWidth}x${window.innerHeight}`;
  }
  return meta;
}

function isThrottled(key: string): boolean {
  const now = Date.now();
  const cutoff = now - THROTTLE_WINDOW_MS;
  const recent = (throttleMap.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= THROTTLE_MAX_PER_KEY) {
    throttleMap.set(key, recent);
    return true;
  }
  recent.push(now);
  throttleMap.set(key, recent);
  if (throttleMap.size > MAX_THROTTLE_BUCKETS) {
    for (const [bucketKey, timestamps] of throttleMap) {
      const kept = timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) throttleMap.delete(bucketKey);
      else throttleMap.set(bucketKey, kept);
    }
  }
  return false;
}

function scheduleFlush(kind: 'event' | 'metric') {
  if (kind === 'event') {
    if (errorFlushTimer) return;
    errorFlushTimer = setTimeout(() => {
      errorFlushTimer = undefined;
      void flushDiagnostics(false);
    }, ERROR_FLUSH_DELAY_MS);
  } else {
    if (metricFlushTimer) return;
    metricFlushTimer = setTimeout(() => {
      metricFlushTimer = undefined;
      void flushDiagnostics(false);
    }, METRIC_FLUSH_DELAY_MS);
  }
}

export async function flushDiagnostics(keepalive = false): Promise<void> {
  if (errorFlushTimer) {
    clearTimeout(errorFlushTimer);
    errorFlushTimer = undefined;
  }
  if (metricFlushTimer) {
    clearTimeout(metricFlushTimer);
    metricFlushTimer = undefined;
  }
  if (pendingEvents.length === 0 && pendingMetrics.length === 0) return;

  const events = pendingEvents.splice(0, MAX_PENDING_EVENTS);
  const metrics = pendingMetrics.splice(0, MAX_PENDING_METRICS);
  const payload: ClientDiagnosticsIngest = { events, metrics };

  await ingestDiagnostics(payload, keepalive);
  if (events.length > 0) notifyDiagnosticsChanged();

  if (pendingEvents.length > 0) scheduleFlush('event');
  if (pendingMetrics.length > 0) scheduleFlush('metric');
}

/** Queue a client diagnostic error for deduplicated, bounded ingestion. */
export function captureClientError(input: ClientEventInput): void {
  try {
    if (isDiagnosticsIngestTarget(input.route) || isDiagnosticsIngestTarget(input.message)) return;
    if (input.code === 'ABORT_ERR' || input.message === 'AbortError') return;

    const message = scrubSensitiveText(input.message.trim() || 'Unknown client error', 2000);
    const route = input.route !== undefined && input.route !== null
      ? normalizeClientRoute(input.route)
      : (typeof location !== 'undefined' ? normalizeClientRoute(location.pathname) : '/');
    // Browser layout delivery notifications are not uncaught application exceptions.
    // Keep them visible as warnings; only these two exact browser messages are reclassified.
    const layoutNotice = input.source === 'client_runtime' && input.code === 'UNCAUGHT_ERROR'
      && (message === 'ResizeObserver loop completed with undelivered notifications.'
        || message === 'ResizeObserver loop limit exceeded');
    const code = layoutNotice ? 'RESIZE_OBSERVER_LOOP' : scrubSensitiveText(input.code ?? '', 80);
    const stack = input.stack ? scrubSensitiveText(input.stack, 8000) : null;
    const throttleKey = `${input.source}|${code}|${route}|${message.slice(0, 120)}`;
    if (isThrottled(throttleKey)) return;

    lastErrorSnapshot = {
      message,
      code: code || undefined,
      status: input.status_code ?? undefined,
      requestId: input.request_id ?? undefined,
      stack: stack ?? undefined,
      route,
      source: input.source,
    };

    const event: ClientEventInput = {
      level: layoutNotice ? 'warn' : input.level ?? 'error',
      source: input.source,
      request_id: input.request_id ?? null,
      code,
      message,
      stack,
      route,
      method: input.method ? truncateText(input.method, 16) : null,
      status_code: input.status_code ?? null,
      duration_ms: input.duration_ms !== undefined && input.duration_ms !== null && Number.isFinite(input.duration_ms)
        ? Math.max(0, Math.min(3_600_000, Math.round(input.duration_ms)))
        : null,
      client_meta: {
        ...defaultClientMeta(),
        ...scrubScalarMap(input.client_meta, 200),
      },
      breadcrumbs: input.breadcrumbs ?? getBreadcrumbs(),
      context: scrubScalarMap(input.context, 500),
    };

    if (pendingEvents.length >= MAX_PENDING_EVENTS) {
      pendingEvents.shift();
    }
    pendingEvents.push(event);

    if (pendingEvents.length >= MAX_PENDING_EVENTS) {
      void flushDiagnostics(false);
    } else {
      scheduleFlush('event');
    }
  } catch {
    // Diagnostics capture must never throw back into application code.
  }
}

/** Queue a client telemetry or Web Vital metric for batched ingestion. */
export function recordClientMetric(input: ClientMetricInput): void {
  try {
    if (!Number.isFinite(input.duration_ms) || input.duration_ms < 0) return;
    const metric: ClientMetricInput = {
      kind: input.kind,
      name: scrubSensitiveText(input.name.trim() || 'metric', 120),
      request_id: input.request_id ?? null,
      ok: input.ok ?? true,
      duration_ms: Math.min(3_600_000, input.kind === 'web_vital' ? input.duration_ms : Math.round(input.duration_ms)),
      meta: scrubScalarMap(input.meta, 200),
    };

    if (pendingMetrics.length >= MAX_PENDING_METRICS) {
      pendingMetrics.shift();
    }
    pendingMetrics.push(metric);

    if (pendingMetrics.length >= MAX_PENDING_METRICS) {
      void flushDiagnostics(false);
    } else {
      scheduleFlush('metric');
    }
  } catch {
    // Diagnostics metrics must never throw back into application code.
  }
}

function extractErrorDetails(error: unknown): ErrorSnapshot {
  if (!error) return lastErrorSnapshot ?? { message: '未知错误' };
  if (error instanceof Error) {
    const extra = error as Error & { code?: unknown; status?: unknown; requestId?: unknown };
    return {
      message: scrubSensitiveText(error.message || error.name || '未知错误', 2000),
      code: typeof extra.code === 'string' ? scrubSensitiveText(extra.code, 80) : lastErrorSnapshot?.code,
      status: typeof extra.status === 'number' ? extra.status : lastErrorSnapshot?.status,
      requestId: typeof extra.requestId === 'string' ? extra.requestId : lastErrorSnapshot?.requestId,
      stack: error.stack ? scrubSensitiveText(error.stack, 4000) : lastErrorSnapshot?.stack,
      route: lastErrorSnapshot?.route,
      source: lastErrorSnapshot?.source,
    };
  }
  if (typeof error === 'object') {
    const obj = error as Record<string, unknown>;
    return {
      message: scrubSensitiveText(typeof obj.message === 'string' ? obj.message : String(error), 2000),
      code: typeof obj.code === 'string' ? scrubSensitiveText(obj.code, 80) : lastErrorSnapshot?.code,
      status: typeof obj.status === 'number' ? obj.status : lastErrorSnapshot?.status,
      requestId: typeof obj.requestId === 'string' ? obj.requestId : lastErrorSnapshot?.requestId,
      stack: typeof obj.stack === 'string' ? scrubSensitiveText(obj.stack, 4000) : lastErrorSnapshot?.stack,
      route: lastErrorSnapshot?.route,
      source: lastErrorSnapshot?.source,
    };
  }
  return {
    message: scrubSensitiveText(String(error), 2000),
    code: lastErrorSnapshot?.code,
    status: lastErrorSnapshot?.status,
    requestId: lastErrorSnapshot?.requestId,
    stack: lastErrorSnapshot?.stack,
    route: lastErrorSnapshot?.route,
    source: lastErrorSnapshot?.source,
  };
}

/** Synchronously format a Markdown AI debug report for immediate copy even offline or after React crash. */
export function formatLocalAiReport(error?: unknown): string {
  const info = extractErrorDetails(error);
  const route = typeof location !== 'undefined' ? normalizeClientRoute(location.pathname) : (info.route ?? '/');
  const rawPath = typeof location !== 'undefined' ? scrubSensitiveText(location.pathname, 200) : route;
  const ua = typeof navigator !== 'undefined' ? truncateText(navigator.userAgent, 200) : 'unknown';
  const viewport = typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown';
  const crumbs = getBreadcrumbs();

  const lines: string[] = [
    '# Tavern 前端故障调试报告',
    `- 时间: ${new Date().toISOString()}`,
    `- 页面路由: \`${rawPath}\` (归一化: \`${route}\`)`,
    `- 视口: ${viewport}`,
    `- User-Agent: ${ua}`,
    '',
    '## 错误摘要',
    `- 消息: ${info.message}`,
  ];
  if (info.code) lines.push(`- 错误码: \`${info.code}\``);
  if (info.status !== undefined) lines.push(`- HTTP 状态: \`${info.status}\``);
  if (info.requestId) lines.push(`- Request ID: \`${info.requestId}\``);
  if (info.source) lines.push(`- 来源: \`${info.source}\``);
  if (info.stack) {
    lines.push('', '## 堆栈信息', '```', info.stack, '```');
  }
  lines.push('', `## 最近操作面包屑 (${crumbs.length})`);
  if (crumbs.length === 0) {
    lines.push('- （暂无面包屑记录）');
  } else {
    crumbs.forEach((crumb, idx) => {
      const parts = [
        `${idx + 1}. \`${crumb.ts}\``,
        `\`[${crumb.type}]\``,
        crumb.label,
      ];
      if (crumb.status !== undefined) parts.push(`-> \`${crumb.status}\``);
      if (crumb.duration_ms !== undefined) parts.push(`(${crumb.duration_ms}ms)`);
      if (crumb.detail) parts.push(`- ${crumb.detail}`);
      lines.push(parts.join(' '));
    });
  }
  return lines.join('\n');
}

function sanitizeElementSource(element: Element): string {
  const attr = element.getAttribute('src') ?? element.getAttribute('href') ?? '';
  if (!attr) return '';
  const withoutQuery = attr.split('?')[0]?.split('#')[0] ?? '';
  return scrubSensitiveText(withoutQuery, 200);
}

/** Install global runtime, promise, resource, lifecycle, and Web Vitals listeners once. */
export function installGlobalDiagnostics(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  let latestLcpMs: number | undefined;
  let lcpReported = false;
  let clsTotal = 0;
  let clsObserved = false;
  let clsReported = false;
  let vitalTimer: ReturnType<typeof setTimeout> | undefined;

  function flushWebVitals() {
    if (vitalTimer) {
      clearTimeout(vitalTimer);
      vitalTimer = undefined;
    }
    const route = typeof location !== 'undefined' ? normalizeClientRoute(location.pathname) : '/';
    if (latestLcpMs !== undefined && !lcpReported) {
      lcpReported = true;
      recordClientMetric({
        kind: 'web_vital',
        name: 'LCP',
        ok: true,
        duration_ms: Math.round(latestLcpMs),
        meta: { route },
      });
    }
    if (clsObserved && !clsReported) {
      clsReported = true;
      recordClientMetric({
        kind: 'web_vital',
        name: 'CLS',
        ok: true,
        duration_ms: Number(clsTotal.toFixed(4)),
        meta: { route },
      });
    }
  }

  function scheduleWebVitalFlush() {
    if (vitalTimer) clearTimeout(vitalTimer);
    vitalTimer = setTimeout(() => {
      flushWebVitals();
    }, 2500);
  }

  window.addEventListener(
    'error',
    (event: Event) => {
      const target = event.target;
      if (target && target !== window && target instanceof Element) {
        const tag = target.tagName.toLowerCase();
        const resource = sanitizeElementSource(target);
        if (isDiagnosticsIngestTarget(resource)) return;
        captureClientError({
          level: 'warn',
          source: 'client_runtime',
          code: 'RESOURCE_LOAD_ERROR',
          message: resource ? `资源加载失败: <${tag}> ${resource}` : `资源加载失败: <${tag}>`,
          route: location.pathname,
          context: { tag, resource },
        });
        return;
      }

      const errorEvent = event as ErrorEvent;
      if (isAbortError(errorEvent.error)) return;
      if (isDiagnosticsIngestTarget(errorEvent.filename) || isDiagnosticsIngestTarget(errorEvent.message)) return;

      const err = errorEvent.error instanceof Error ? errorEvent.error : undefined;
      const message = err?.message || errorEvent.message || 'Uncaught window error';
      const stack = err?.stack ?? (errorEvent.filename
        ? `${message}\n    at ${scrubSensitiveText(errorEvent.filename, 200)}:${errorEvent.lineno}:${errorEvent.colno}`
        : null);

      captureClientError({
        level: 'error',
        source: 'client_runtime',
        code: 'UNCAUGHT_ERROR',
        message,
        stack,
        route: location.pathname,
      });
    },
    true,
  );

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    if (isAbortError(reason)) return;
    const err = reason instanceof Error ? reason : undefined;
    const extra = reason && typeof reason === 'object' ? (reason as Record<string, unknown>) : undefined;
    const message = err?.message || (typeof extra?.message === 'string' ? extra.message : String(reason ?? 'Unhandled promise rejection'));
    if (isDiagnosticsIngestTarget(message)) return;

    captureClientError({
      level: 'error',
      source: 'client_promise',
      request_id: typeof extra?.requestId === 'string' ? extra.requestId : null,
      code: typeof extra?.code === 'string' ? extra.code : 'UNHANDLED_REJECTION',
      message,
      stack: err?.stack ?? (typeof extra?.stack === 'string' ? extra.stack : null),
      route: location.pathname,
      status_code: typeof extra?.status === 'number' ? extra.status : null,
    });
  });

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushWebVitals();
        void flushDiagnostics(true);
      }
    });
  }

  window.addEventListener('pagehide', () => {
    flushWebVitals();
    void flushDiagnostics(true);
  });

  if (typeof PerformanceObserver !== 'undefined') {
    const supported = Array.isArray(PerformanceObserver.supportedEntryTypes)
      ? PerformanceObserver.supportedEntryTypes
      : [];

    if (supported.length === 0 || supported.includes('largest-contentful-paint')) {
      try {
        const lcpObserver = new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const last = entries[entries.length - 1];
          if (last && !lcpReported) {
            latestLcpMs = last.startTime;
            scheduleWebVitalFlush();
          }
        });
        lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
      } catch {
        // Unsupported in this browser.
      }
    }

    if (supported.length === 0 || supported.includes('layout-shift')) {
      try {
        const clsObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
            if (!shift.hadRecentInput && typeof shift.value === 'number' && !clsReported) {
              clsObserved = true;
              clsTotal += shift.value;
              scheduleWebVitalFlush();
            }
          }
        });
        clsObserver.observe({ type: 'layout-shift', buffered: true });
      } catch {
        // Unsupported in this browser.
      }
    }

    if (supported.length === 0 || supported.includes('longtask')) {
      try {
        const longTaskObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.duration > 100) {
              recordClientMetric({
                kind: 'web_vital',
                name: 'longtask',
                ok: true,
                duration_ms: Math.round(entry.duration),
                meta: { route: normalizeClientRoute(location.pathname) },
              });
            }
          }
        });
        longTaskObserver.observe({ type: 'longtask', buffered: true });
      } catch {
        // Unsupported in this browser.
      }
    }
  }
}

export function resetDiagnosticsForTest(): void {
  breadcrumbs.length = 0;
  pendingEvents.length = 0;
  pendingMetrics.length = 0;
  throttleMap.clear();
  lastErrorSnapshot = undefined;
  if (errorFlushTimer) {
    clearTimeout(errorFlushTimer);
    errorFlushTimer = undefined;
  }
  if (metricFlushTimer) {
    clearTimeout(metricFlushTimer);
    metricFlushTimer = undefined;
  }
  installed = false;
}
