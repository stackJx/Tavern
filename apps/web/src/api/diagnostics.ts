import type {
  AiDebugBundle,
  ClientDiagnosticsIngest,
  DiagnosticEvent,
  DiagnosticEventDetail,
  DiagnosticsListResponse,
  DiagnosticsQuery,
  TelemetrySummary,
} from '@tavern/shared';
import { apiPath, json, segment } from './client';

/**
 * Send buffered client errors and metrics directly via bare `fetch`,
 * bypassing `client.ts` `request()` and ignoring errors to prevent infinite loops.
 */
export async function ingestDiagnostics(payload: ClientDiagnosticsIngest, keepalive = false): Promise<void> {
  if (typeof fetch !== 'function') return;
  try {
    await fetch(apiPath('/diagnostics/ingest'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive,
    });
  } catch {
    // Intentionally swallow diagnostics transport failures to avoid recursive capture.
  }
}

function buildQuery(params: Record<string, unknown>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

export function listEvents(query: Partial<DiagnosticsQuery> = {}) {
  return json<DiagnosticsListResponse>(
    '/diagnostics/events'
    + buildQuery({
      level: query.level,
      source: query.source,
      resolved: query.resolved,
      q: query.q,
      requestId: query.requestId,
      fingerprint: query.fingerprint,
      limit: query.limit,
      offset: query.offset,
    }),
  );
}

export function getEvent(id: string) {
  return json<DiagnosticEventDetail>(`/diagnostics/events/${segment(id)}`);
}

export function resolveEvent(id: string, resolved: boolean) {
  return json<DiagnosticEvent>(`/diagnostics/events/${segment(id)}`, 'PATCH', { resolved });
}

export function telemetry(hours = 24) {
  return json<TelemetrySummary>(`/diagnostics/telemetry${buildQuery({ hours })}`);
}

export function aiBundle(params: { eventId?: string; hours?: number } = {}) {
  return json<AiDebugBundle>(
    '/diagnostics/ai-bundle'
    + buildQuery({
      eventId: params.eventId,
      hours: params.hours,
      format: 'json',
    }),
  );
}

export function bundleDownloadUrl(params: { eventId?: string; hours?: number } = {}) {
  return apiPath(
    '/diagnostics/ai-bundle'
    + buildQuery({
      eventId: params.eventId,
      hours: params.hours,
      format: 'markdown',
    }),
  );
}

export function triggerTestError() {
  return json<{ ok: boolean; event: DiagnosticEvent | null }>('/diagnostics/test-error', 'POST');
}

export function clear(scope: 'all' | 'events' | 'telemetry' = 'all') {
  return json<{ ok: boolean }>(`/diagnostics${buildQuery({ scope })}`, 'DELETE');
}

export const diagnosticsApi = {
  listEvents,
  getEvent,
  resolveEvent,
  telemetry,
  aiBundle,
  bundleDownloadUrl,
  triggerTestError,
  clear,
};
