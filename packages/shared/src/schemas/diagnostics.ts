import { z } from 'zod';

export const diagnosticLevelSchema = z.enum(['warn', 'error', 'fatal']);
export const diagnosticSourceSchema = z.enum([
  'server_http',
  'server_sse',
  'server_process',
  'server_background',
  'server_upstream',
  'client_render',
  'client_runtime',
  'client_promise',
  'client_api',
  'client_sse',
]);
export const clientDiagnosticSourceSchema = z.enum([
  'client_render',
  'client_runtime',
  'client_promise',
  'client_api',
  'client_sse',
]);
export const telemetryKindSchema = z.enum([
  'api_request',
  'sse_stream',
  'llm_upstream',
  'image_gen',
  'web_vital',
  'client_action',
]);

export const diagnosticBreadcrumbSchema = z.object({
  ts: z.string().max(40),
  type: z.enum(['nav', 'action', 'api', 'sse', 'console']),
  label: z.string().max(200),
  detail: z.string().max(300).optional(),
  status: z.int().optional(),
  duration_ms: z.number().nonnegative().optional(),
});

export const diagnosticEventSchema = z.object({
  id: z.string().min(1),
  created_at: z.string(),
  level: diagnosticLevelSchema,
  source: diagnosticSourceSchema,
  fingerprint: z.string().min(1),
  request_id: z.string().nullable(),
  code: z.string(),
  message: z.string(),
  stack: z.string().nullable(),
  route: z.string().nullable(),
  method: z.string().nullable(),
  status_code: z.int().nullable(),
  duration_ms: z.number().nonnegative().nullable(),
  user_id: z.string().nullable(),
  user_role: z.string(),
  client_meta: z.record(z.string(), z.unknown()),
  breadcrumbs: z.array(diagnosticBreadcrumbSchema),
  context: z.record(z.string(), z.unknown()),
  resolved: z.boolean(),
});

export const telemetryMetricSchema = z.object({
  id: z.string().min(1),
  created_at: z.string(),
  kind: telemetryKindSchema,
  name: z.string(),
  request_id: z.string().nullable(),
  status_code: z.int().nullable(),
  ok: z.boolean(),
  duration_ms: z.number().nonnegative(),
  ttfb_ms: z.number().nonnegative().nullable(),
  error_code: z.string().nullable(),
  meta: z.record(z.string(), z.unknown()),
});

const scalarMetaValueSchema = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
const scalarContextValueSchema = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

export const clientEventInputSchema = z.object({
  level: diagnosticLevelSchema.default('error'),
  source: clientDiagnosticSourceSchema,
  request_id: z.string().max(64).nullable().optional(),
  code: z.string().max(80).default(''),
  message: z.string().trim().min(1).max(2000),
  stack: z.string().max(8000).nullable().optional(),
  route: z.string().max(300).nullable().optional(),
  method: z.string().max(16).nullable().optional(),
  status_code: z.int().min(0).max(999).nullable().optional(),
  duration_ms: z.number().nonnegative().max(3_600_000).nullable().optional(),
  client_meta: z.record(z.string().max(40), scalarMetaValueSchema).default({}),
  breadcrumbs: z.array(diagnosticBreadcrumbSchema).max(30).default([]),
  context: z.record(z.string().max(60), scalarContextValueSchema).default({}),
});

export const clientMetricInputSchema = z.object({
  kind: z.enum(['web_vital', 'client_action']),
  name: z.string().trim().min(1).max(120),
  request_id: z.string().max(64).nullable().optional(),
  ok: z.boolean().default(true),
  duration_ms: z.number().nonnegative().max(3_600_000),
  meta: z.record(z.string().max(40), scalarMetaValueSchema).default({}),
});

export const clientDiagnosticsIngestSchema = z.object({
  events: z.array(clientEventInputSchema).max(20).default([]),
  metrics: z.array(clientMetricInputSchema).max(30).default([]),
});

export const diagnosticsQuerySchema = z.object({
  level: diagnosticLevelSchema.optional(),
  source: diagnosticSourceSchema.optional(),
  resolved: z.enum(['all', 'open', 'resolved']).default('all'),
  q: z.string().trim().max(200).optional(),
  requestId: z.string().trim().max(64).optional(),
  fingerprint: z.string().trim().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const groupedDiagnosticSchema = z.object({
  fingerprint: z.string(),
  count: z.int().nonnegative(),
  latestAt: z.string(),
  level: diagnosticLevelSchema,
  source: diagnosticSourceSchema,
  code: z.string(),
  message: z.string(),
  route: z.string().nullable(),
});

export const diagnosticsListResponseSchema = z.object({
  items: z.array(diagnosticEventSchema),
  total: z.int().nonnegative(),
  openCount: z.int().nonnegative(),
  grouped: z.array(groupedDiagnosticSchema),
});

export const diagnosticEventDetailSchema = z.object({
  event: diagnosticEventSchema,
  correlatedEvents: z.array(diagnosticEventSchema),
  correlatedMetrics: z.array(telemetryMetricSchema),
});

export const telemetryEndpointSummarySchema = z.object({
  name: z.string(),
  kind: telemetryKindSchema,
  count: z.int().nonnegative(),
  errorCount: z.int().nonnegative(),
  errorRate: z.number().nonnegative(),
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
  maxMs: z.number().nonnegative(),
});

export const telemetryWebVitalSummarySchema = z.object({
  count: z.int().nonnegative(),
  p75: z.number().nonnegative(),
  max: z.number().nonnegative(),
});

export const telemetrySummarySchema = z.object({
  windowHours: z.number().positive(),
  totals: z.object({
    requests: z.int().nonnegative(),
    errors: z.int().nonnegative(),
    errorRate: z.number().nonnegative(),
    slowRequests: z.int().nonnegative(),
    avgMs: z.number().nonnegative(),
    p50Ms: z.number().nonnegative(),
    p95Ms: z.number().nonnegative(),
    sseAvgTtfbMs: z.number().nonnegative(),
    sseP95TtfbMs: z.number().nonnegative(),
  }),
  endpoints: z.array(telemetryEndpointSummarySchema),
  slowest: z.array(telemetryMetricSchema),
  webVitals: z.record(z.string(), telemetryWebVitalSummarySchema),
});

export const aiDebugBundleSchema = z.object({
  markdown: z.string(),
  generatedAt: z.string(),
  logFilePath: z.string(),
  summary: z.object({
    unresolvedErrors: z.int().nonnegative(),
    totalRecentErrors: z.int().nonnegative(),
    errorRate: z.number().nonnegative(),
    p95Ms: z.number().nonnegative(),
  }),
  events: z.array(diagnosticEventSchema),
});

export type DiagnosticLevel = z.infer<typeof diagnosticLevelSchema>;
export type DiagnosticSource = z.infer<typeof diagnosticSourceSchema>;
export type ClientDiagnosticSource = z.infer<typeof clientDiagnosticSourceSchema>;
export type TelemetryKind = z.infer<typeof telemetryKindSchema>;
export type DiagnosticBreadcrumb = z.infer<typeof diagnosticBreadcrumbSchema>;
export type DiagnosticEvent = z.infer<typeof diagnosticEventSchema>;
export type TelemetryMetric = z.infer<typeof telemetryMetricSchema>;
export type ClientEventInput = z.input<typeof clientEventInputSchema>;
export type ClientMetricInput = z.input<typeof clientMetricInputSchema>;
export type ClientDiagnosticsIngest = z.input<typeof clientDiagnosticsIngestSchema>;
export type DiagnosticsQuery = z.input<typeof diagnosticsQuerySchema>;
export type GroupedDiagnostic = z.infer<typeof groupedDiagnosticSchema>;
export type DiagnosticsListResponse = z.infer<typeof diagnosticsListResponseSchema>;
export type DiagnosticEventDetail = z.infer<typeof diagnosticEventDetailSchema>;
export type TelemetryEndpointSummary = z.infer<typeof telemetryEndpointSummarySchema>;
export type TelemetryWebVitalSummary = z.infer<typeof telemetryWebVitalSummarySchema>;
export type TelemetrySummary = z.infer<typeof telemetrySummarySchema>;
export type AiDebugBundle = z.infer<typeof aiDebugBundleSchema>;
