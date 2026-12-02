import { createHash } from 'node:crypto';
import type { DiagnosticBreadcrumb, DiagnosticSource } from '@tavern/shared';
import { all, one } from '../../db/connection.js';
import type { Database } from '../../db/connection.js';

const SECRET_CACHE_TTL_MS = 10_000;
const SENSITIVE_KEY_RE =
  /password|passcode|api_?key|authorization|cookie|secret|token|invite_?code|system_?prompt|first_mes|mes_example|raw_prompt/i;

const STATIC_ROUTE_SEGMENTS = new Set([
  'api',
  'chats',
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
  'diagnostics',
  'ingest',
  'events',
  'telemetry',
  'ai-bundle',
  'test-error',
  'health',
  'auth',
  'admin',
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
  'personas',
  'lorebooks',
  'characters',
  'presets',
  'providers',
  'discover',
  'tts',
  'image-providers',
  'regex',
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
]);

export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_STACK_LENGTH = 8000;
export const MAX_CONTEXT_JSON_LENGTH = 4000;
export const MAX_BREADCRUMBS = 30;

/** Truncate a string cleanly without exceeding `maxLength`. */
export function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= 3) return value.slice(0, maxLength);
  return value.slice(0, maxLength - 3) + '...';
}

/** Collapse dynamic IDs in HTTP routes to `:id` while preserving static route segments. */
export function normalizeRoute(path: string | null | undefined): string {
  if (!path) return '/';
  const withoutQuery = path.split('?')[0]?.split('#')[0]?.trim() ?? '';
  if (!withoutQuery || withoutQuery === '/') return '/';
  const ensured = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  const segments = ensured.split('/').filter(Boolean);
  if (segments.length === 0) return '/';
  return '/' + segments.map((segment) => (STATIC_ROUTE_SEGMENTS.has(segment) ? segment : ':id')).join('/');
}

function extractStackFrame(stack: string): string | undefined {
  const lines = stack.split(/\r?\n/);
  let fallbackFrame: string | undefined;
  for (const line of lines) {
    if (!/^\s*at\s+/.test(line)) continue;
    const normalized = line
      .trim()
      .replace(/^at\s+/, '')
      .replace(/:(\d+):\d+(\)?)$/, ':$1$2');
    if (!fallbackFrame) fallbackFrame = normalized;
    if (!normalized.includes('node:internal') && !normalized.includes('(internal/') && !normalized.includes('node_modules')) {
      return normalized;
    }
  }
  return fallbackFrame;
}

function normalizeMessageForFingerprint(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '#')
    .replace(/0x[0-9a-f]+/gi, '#')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Compute a stable 16-char SHA-256 fingerprint for grouping similar diagnostic events. */
export function computeFingerprint(input: {
  source: DiagnosticSource | string;
  code?: string | null;
  route?: string | null;
  stack?: string | null;
  message: string;
}): string {
  const normalizedRoute = input.route ? normalizeRoute(input.route) : '';
  const frameOrMessage = (input.stack ? extractStackFrame(input.stack) : undefined)
    ?? normalizeMessageForFingerprint(input.message);
  const raw = [input.source, input.code ?? '', normalizedRoute, frameOrMessage].join('|');
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function addSecret(set: Set<string>, value: unknown, minLength: number) {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (trimmed.length >= minLength) set.add(trimmed);
}

function collectProviderSecrets(db: Database, target: Set<string>, table: 'providers' | 'tts_providers' | 'image_providers') {
  try {
    const rows = all(db, `SELECT api_key, extra_headers_json FROM ${table}`);
    for (const row of rows) {
      addSecret(target, row.api_key, 3);
      if (typeof row.extra_headers_json === 'string' && row.extra_headers_json.trim()) {
        try {
          const parsed = JSON.parse(row.extra_headers_json) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            for (const headerVal of Object.values(parsed)) addSecret(target, headerVal, 4);
          }
        } catch { /* ignore malformed headers json */ }
      }
    }
  } catch { /* ignore when table missing or DB closed/quiescing */ }
}

function collectEmbeddingSecret(db: Database, target: Set<string>) {
  try {
    const row = one(db, "SELECT value_json FROM app_settings WHERE key = 'embedding_config'");
    if (typeof row?.value_json === 'string' && row.value_json.trim()) {
      const parsed = JSON.parse(row.value_json) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') addSecret(target, parsed.api_key, 3);
    }
  } catch { /* ignore when setting missing or DB closed/quiescing */ }
}

export interface Redactor {
  invalidate: () => void;
  scrubString: (input: string, maxLength?: number) => string;
  scrubValue: (value: unknown, depth?: number) => unknown;
  scrubRecord: (record: Record<string, unknown>) => Record<string, unknown>;
  scrubBreadcrumbs: (breadcrumbs: DiagnosticBreadcrumb[]) => DiagnosticBreadcrumb[];
  scrubContext: (context: Record<string, unknown>) => { value: Record<string, unknown>; json: string };
}

/** Create a cached secret-scrubbing redactor backed by provider and embedding settings in SQLite. */
export function createRedactor(db: Database): Redactor {
  let cachedSecrets: string[] = [];
  let cachedAt = 0;

  function loadSecrets(): string[] {
    const now = Date.now();
    if (now - cachedAt < SECRET_CACHE_TTL_MS && cachedAt > 0) return cachedSecrets;
    const secrets = new Set<string>();
    collectProviderSecrets(db, secrets, 'providers');
    collectProviderSecrets(db, secrets, 'tts_providers');
    collectProviderSecrets(db, secrets, 'image_providers');
    collectEmbeddingSecret(db, secrets);
    cachedSecrets = Array.from(secrets).sort((a, b) => b.length - a.length);
    cachedAt = now;
    return cachedSecrets;
  }

  function scrubString(input: string, maxLength?: number): string {
    let text = input;
    for (const secret of loadSecrets()) {
      if (text.includes(secret)) text = text.replaceAll(secret, '[redacted]');
    }
    text = text
      .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/g, '$1[redacted]@')
      .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
      .replace(/(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{12,}/g, '$1[redacted]')
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
      .replace(/([?&](?:key|token|secret|api_key)=)[^&\s"'`]+/gi, '$1[redacted]');
    return maxLength !== undefined ? truncateText(text, maxLength) : text;
  }

  function scrubValue(value: unknown, depth = 0): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return scrubString(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (depth >= 6) return '[truncated]';
    if (Array.isArray(value)) return value.slice(0, 50).map((item) => scrubValue(item, depth + 1));
    if (typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        result[key] = SENSITIVE_KEY_RE.test(key) ? '[redacted]' : scrubValue(entry, depth + 1);
      }
      return result;
    }
    return scrubString(String(value));
  }

  function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
    const clean = scrubValue(record, 0);
    return clean && typeof clean === 'object' && !Array.isArray(clean) ? (clean as Record<string, unknown>) : {};
  }

  function scrubBreadcrumbs(breadcrumbs: DiagnosticBreadcrumb[]): DiagnosticBreadcrumb[] {
    return breadcrumbs.slice(-MAX_BREADCRUMBS).map((item) => {
      const cleaned: DiagnosticBreadcrumb = {
        ts: truncateText(scrubString(item.ts), 40),
        type: item.type,
        label: truncateText(scrubString(item.label), 200),
      };
      if (item.detail !== undefined) cleaned.detail = truncateText(scrubString(item.detail), 300);
      if (item.status !== undefined) cleaned.status = item.status;
      if (item.duration_ms !== undefined) cleaned.duration_ms = item.duration_ms;
      return cleaned;
    });
  }

  function scrubContext(context: Record<string, unknown>): { value: Record<string, unknown>; json: string } {
    const clean = scrubRecord(context);
    let json = JSON.stringify(clean);
    if (json.length <= MAX_CONTEXT_JSON_LENGTH) return { value: clean, json };

    const shrunk: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(clean)) {
      const candidateVal = typeof entry === 'string' ? truncateText(entry, 200) : entry;
      const next = { ...shrunk, [key]: candidateVal };
      if (JSON.stringify(next).length <= MAX_CONTEXT_JSON_LENGTH - 32) {
        shrunk[key] = candidateVal;
      } else {
        shrunk._truncated = true;
        break;
      }
    }
    json = JSON.stringify(shrunk);
    if (json.length <= MAX_CONTEXT_JSON_LENGTH) return { value: shrunk, json };

    const fallback = { _truncated: true, preview: truncateText(json, MAX_CONTEXT_JSON_LENGTH - 64) };
    return { value: fallback, json: JSON.stringify(fallback) };
  }

  return {
    invalidate: () => {
      cachedSecrets = [];
      cachedAt = 0;
    },
    scrubString,
    scrubValue,
    scrubRecord,
    scrubBreadcrumbs,
    scrubContext,
  };
}
