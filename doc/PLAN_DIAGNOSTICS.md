# Tavern 全链路异常捕获、操作面包屑、性能埋点与 AI 调试系统计划（Migration v11）

> 本文档面向实现与测试阶段（Codex 可直接按里程碑逐步落地）。严格延续现有工程约定：Node.js v24 内置 `node:sqlite` / `node:crypto` + `npm` workspaces + Hono + Zod v4 + React 19 + Radix UI + 原生浏览器 `PerformanceObserver`；严禁引入 Sentry / Winston / Pino / `better-sqlite3` / `axios` / `window.confirm`。

---

## 1. 目标与核心设计原则

### 1.1 范围总览（全链路异常 + 埋点性能监控）
1. **全链路异常捕获**：
   - **后端**：HTTP 请求中间件未捕获异常与业务异常、SSE 流式生成异常、上游 LLM / 生图 / TTS 请求异常、`backgroundWork()` 后台任务静默异常、Node.js 进程级 `uncaughtException` / `unhandledRejection`。
   - **前端**：React 全局 `ErrorBoundary` 渲染崩溃、`window.onerror` 运行时/资源错误、`unhandledrejection`、API `request()` 与 SSE `consumeEvents()` 网络或解析异常。
   - **链路关联**：每次 `/api/*` 请求在入口生成唯一 `X-Request-Id`（12 位 `nanoid`），同时回传给前端 `ApiError.requestId` 并写入后端日志，AI 排查时可一秒把“前端报错”与“后端完整堆栈”配对。
2. **操作面包屑与本地 JSONL 日志**：
   - 前端内存环形缓冲区实时记录最近 `30` 条脱敏轨迹（路由切换、关键交互动作、API/SSE 状态与耗时）；一旦异常发生立即连同面包屑一起上报；
   - 后端将异常事件双写至 **SQLite** 与 **轮转本地文件 `data/logs/diagnostics.jsonl`**，方便开发者或 AI 助手（Codex / Antigravity）直接读盘检索。
3. **性能与接口耗时埋点**：
   - 采集 `/api/*` 请求耗时、状态码与慢请求标记；SSE 流首字到达延迟（`ttfb_ms`）与总耗时；生图 / 上游模型调用耗时；
   - 前端通过原生 `PerformanceObserver` 采集 `largest-contentful-paint`（LCP）、`layout-shift`（CLS）、`longtask`（不支持的浏览器自动跳过）；
   - 提供过去 `1h / 24h / 7d` 的 P50 / P75 / P95 延迟、接口错误率与慢请求 Top 榜。
4. **AI 调试优先体验**：
   - 一键生成结构化、低噪声的 **「AI 调试诊断包」**（Markdown 格式：运行环境快照 + 同 `requestId` 前后端关联异常 + 操作面包屑时间轴 + 脱敏堆栈 + 慢接口/错误率摘要 + 本地日志文件路径）；
   - Toast 报错附带「复制诊断」快捷动作、React 崩溃降级页提供「一键复制 AI 调试报告」、工作台独立提供「诊断与性能」面板。

### 1.2 工程铁律
1. **零外部重依赖**：仅使用 Node.js 内置模块与浏览器原生 API，不引入 Sentry、Pino、Winston、OpenTelemetry SDK。
2. **绝不泄露敏感凭证或受保护提示词**：
   - 内置统一脱敏器 `createRedactor(db)`，擦除所有模型/TTS/生图/Embedding 的 `api_key` 与 `extra_headers` 值、`Bearer` Token、`sk-...`、`AIza...`、口令哈希、Invite Code 等；
   - 上下文字段严格禁止保存聊天消息正文、角色 `system_prompt` / `first_mes` 或世界书 `content`。
3. **永不引发级联崩溃或无限递归**：
   - 所有诊断落库、写文件、性能上报必须由外层 `try/catch` 完全隔离，任何日志自身失败不得影响正常业务请求；
   - `/api/diagnostics/*` 路由不触发埋点记录，前端 `/api/diagnostics/ingest` 失败绝不再次进入上报队列；
   - 数据库备份恢复 (`quiescing`) 或关闭期间静默跳过写库（仅保留 JSONL）。
4. **云端安全隔离 (`TAVERN_MODE=local | cloud`)**：
   - 仅 `local` 模式与云端 `admin` 可访问诊断查询、性能统计、AI 调试包导出与日志清理接口；
   - 云端 `player` 允许调用受 32 KB 包大小限制和每分钟限流保护的 `POST /api/diagnostics/ingest` 上报前端故障，但严禁 `GET`/`PATCH`/`DELETE /api/diagnostics/*`，前端对玩家隐藏诊断工作台与错误堆栈细节。

---

## 2. 数据库迁移：Migration v11 (`diagnostics_and_telemetry`)

### 2.1 `apps/server/src/db/migrations.ts`
- 将 `export const schemaVersion = 10;` 升级为 `11`。
- 新增 `diagnosticsSql` 并在 `migrate(db)` 末尾增加版本 `11` 分支：
  ```sql
  CREATE TABLE IF NOT EXISTS diagnostic_events (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    level TEXT NOT NULL,
    source TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    request_id TEXT,
    code TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL,
    stack TEXT,
    route TEXT,
    method TEXT,
    status_code INTEGER,
    duration_ms INTEGER,
    user_id TEXT,
    user_role TEXT NOT NULL DEFAULT 'local',
    client_meta_json TEXT NOT NULL DEFAULT '{}',
    breadcrumbs_json TEXT NOT NULL DEFAULT '[]',
    context_json TEXT NOT NULL DEFAULT '{}',
    resolved INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_diagnostic_events_created_at ON diagnostic_events(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_diagnostic_events_fingerprint ON diagnostic_events(fingerprint, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_diagnostic_events_request_id ON diagnostic_events(request_id);
  CREATE INDEX IF NOT EXISTS idx_diagnostic_events_resolved_level ON diagnostic_events(resolved, level, created_at DESC);

  CREATE TABLE IF NOT EXISTS telemetry_metrics (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    request_id TEXT,
    status_code INTEGER,
    ok INTEGER NOT NULL DEFAULT 1,
    duration_ms INTEGER NOT NULL,
    ttfb_ms INTEGER,
    error_code TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS idx_telemetry_metrics_created_at ON telemetry_metrics(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_telemetry_metrics_kind_name ON telemetry_metrics(kind, name, created_at DESC);
  ```
- 写入版本记录：
  ```ts
  if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 11)) {
    db.exec(diagnosticsSql);
    run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 11, 'diagnostics_and_telemetry', new Date().toISOString());
  }
  ```

### 2.2 备份校验与脱敏策略同步 (`apps/server/src/core/backup/index.ts`)
- 在 `validate(db, current)` 的 `required` 表列表末尾追加 `'diagnostic_events'`、`'telemetry_metrics'`。
- 在 `validate(db, current = true)` 中补充 v11 列校验探针：
  ```ts
  db.prepare('SELECT id, level, source, fingerprint, request_id, breadcrumbs_json, resolved FROM diagnostic_events LIMIT 0');
  db.prepare('SELECT id, kind, name, duration_ms, ttfb_ms, ok FROM telemetry_metrics LIMIT 0');
  ```
- 在 `exportBackup(..., includeSecrets = false)` 的脱敏清理 SQL 中加入：
  ```sql
  DELETE FROM diagnostic_events;
  DELETE FROM telemetry_metrics;
  ```
  （保证脱敏备份不会带出用户交互轨迹与服务端运行日志；完整备份 `includeSecrets=true` 保留完整诊断历史。）

### 2.3 本地 JSONL 轮转日志与保留配置
- **环境变量扩展 (`apps/server/src/env.ts`)**：
  - `DIAGNOSTICS_RETENTION_DAYS`：默认 `14`（合法正整数 `1..365`）
  - `DIAGNOSTICS_SLOW_MS`：默认 `1500`（慢接口判定阈值毫秒数）
- **JSONL 文件位置**：`join(dataDir, 'logs', 'diagnostics.jsonl')`（位于 `data/logs/`，彻底隔离于 `data/assets/`，不会被 `/api/assets/*` 暴露）。
  - 目录权限 `0o700`，文件权限 `0o600`；
  - 每次写入前检查大小，超过 `5 * 1024 * 1024`（5 MB）时原子重命名为 `diagnostics.prev.jsonl`（最多保留 2 份，上限约 10 MB）。
- **自动裁剪策略**：
  - 服务启动及每累加写入 `200` 条记录后执行轻量裁剪：清除早于保留天数的记录，并按 `created_at DESC` 维持 `diagnostic_events <= 2000` 条、`telemetry_metrics <= 10000` 条，防止 SQLite 体积无限膨胀。

---

## 3. 共享协议与 Zod Schema (`packages/shared`)

新建 `packages/shared/src/schemas/diagnostics.ts` 并从 `packages/shared/src/index.ts` 重新导出：

- **枚举与基础结构**：
  - `diagnosticLevelSchema = z.enum(['warn', 'error', 'fatal'])`
  - `diagnosticSourceSchema = z.enum(['server_http', 'server_sse', 'server_process', 'server_background', 'server_upstream', 'client_render', 'client_runtime', 'client_promise', 'client_api', 'client_sse'])`
  - `telemetryKindSchema = z.enum(['api_request', 'sse_stream', 'llm_upstream', 'image_gen', 'web_vital', 'client_action'])`
  - `diagnosticBreadcrumbSchema`:
    ```ts
    export const diagnosticBreadcrumbSchema = z.object({
      ts: z.string().max(40),
      type: z.enum(['nav', 'action', 'api', 'sse', 'console']),
      label: z.string().max(200),
      detail: z.string().max(300).optional(),
      status: z.int().optional(),
      duration_ms: z.number().nonnegative().optional(),
    });
    ```
  - `diagnosticEventSchema` & `telemetryMetricSchema`（完整匹配数据库映射字段）。
- **前端批量上报 Schema (`clientDiagnosticsIngestSchema`)**：
  ```ts
  export const clientEventInputSchema = z.object({
    level: diagnosticLevelSchema.default('error'),
    source: z.enum(['client_render', 'client_runtime', 'client_promise', 'client_api', 'client_sse']),
    request_id: z.string().max(64).nullable().optional(),
    code: z.string().max(80).default(''),
    message: z.string().trim().min(1).max(2000),
    stack: z.string().max(8000).nullable().optional(),
    route: z.string().max(300).nullable().optional(),
    method: z.string().max(16).nullable().optional(),
    status_code: z.int().min(0).max(999).nullable().optional(),
    duration_ms: z.number().nonnegative().max(3_600_000).nullable().optional(),
    client_meta: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).default({}),
    breadcrumbs: z.array(diagnosticBreadcrumbSchema).max(30).default([]),
    context: z.record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean(), z.null()])).default({}),
  });

  export const clientMetricInputSchema = z.object({
    kind: z.enum(['web_vital', 'client_action']),
    name: z.string().trim().min(1).max(120),
    request_id: z.string().max(64).nullable().optional(),
    ok: z.boolean().default(true),
    duration_ms: z.number().nonnegative().max(3_600_000),
    meta: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).default({}),
  });

  export const clientDiagnosticsIngestSchema = z.object({
    events: z.array(clientEventInputSchema).max(20).default([]),
    metrics: z.array(clientMetricInputSchema).max(30).default([]),
  });
  ```
- **查询、统计与调试包 Schema**：
  - `diagnosticsQuerySchema`: `{ level?, source?, resolved?: z.enum(['all', 'open', 'resolved']).default('all'), q?, requestId?, fingerprint?, limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }`
  - `telemetrySummarySchema`:
    - `windowHours: number`
    - `totals: { requests, errors, errorRate, slowRequests, avgMs, p50Ms, p95Ms, sseAvgTtfbMs, sseP95TtfbMs }`
    - `endpoints: Array<{ name, kind, count, errorCount, errorRate, p50Ms, p95Ms, maxMs }>`
    - `slowest: TelemetryMetric[]`
    - `webVitals: Record<string, { count: number; p75: number; max: number }>`
  - `aiDebugBundleSchema`: `{ markdown, generatedAt, logFilePath, summary: { unresolvedErrors, totalRecentErrors, errorRate, p95Ms }, events }`

---

## 4. 后端核心实现设计 (`apps/server`)

### 4.1 统一脱敏与指纹引擎 (`apps/server/src/core/diagnostics/redact.ts`)
- **`createRedactor(db)`**：
  - 动态读取 `providers`、`tts_providers`、`image_providers` 的 `api_key` 与 `extra_headers_json` 值列表（缓存 10s 减少每次查库开销）；
  - 对任意字符串应用多层脱敏：
    1. 精确替换已知上游 Key / Header 值及 URL 内 `user:pass@` 为 `[redacted]`；
    2. 正则脱敏：`Bearer\s+\S+`、`sk-[A-Za-z0-9_-]{12,}`、`AIza[0-9A-Za-z_-]{20,}`、`[?&](?:key|token|secret|api_key)=[^&\s]+`；
    3. 敏感键名过滤（递归清洗 `context`、`client_meta`、`breadcrumbs`）：若键名匹配 `/password|passcode|api_?key|authorization|cookie|secret|token|invite_?code|system_?prompt|first_mes|mes_example|raw_prompt/i`，统一替换值为 `'[redacted]'`；
    4. 字符数上限截断：`message <= 2000`、`stack <= 8000`、序列化 `context_json <= 4000`。
- **`computeFingerprint({ source, code, route, stack, message })`**：
  - 提取 `stack` 首行有效工程栈帧（去掉列号 `:123:45` 或仅保留文件+行号），与 `source`、`code`、`normalizeRoute(route)` 拼接后做 `createHash('sha256').update(...).digest('hex').slice(0, 16)`，实现同类故障聚合统计。
- **`normalizeRoute(path: string)`**：
  - 将类似 `/api/chats/abc_123/messages/xyz_456/swipe` 归一化为 `/api/chats/:id/messages/:id/swipe`；保留已知静态子段（如 `import`、`batch-delete`、`stream`、`abort`、`art`、`prompt`、`generate`、`diagnostics`），避免把动态 ID 带入聚合指标。

### 4.2 诊断服务与 JSONL 写入器 (`apps/server/src/core/diagnostics/index.ts`)
`createDiagnostics(db, dataDir, options)` 提供：
- `setQuiescing(flag: boolean)`：与 `app.ts` 备份恢复流程联动，`quiescing === true` 时禁止操作 SQLite（只安全写 JSONL）。
- `invalidateSecrets()`：Provider / TTS / 生图 / 口令变动或测试调用后可主动刷新密钥缓存。
- `recordEvent(input)`：
  - 全函数包裹在 `try/catch` 中（永不向上抛错）；
  - 构造脱敏事件记录并生成 `id = nanoid()`、`fingerprint`；
  - 若非 `quiescing` 且 DB 打开：插入 `diagnostic_events`；
  - 追加一行 compact JSON 至 `data/logs/diagnostics.jsonl`（若单文件 >= 5MB 先 `renameSync` 为 `diagnostics.prev.jsonl`）；
  - 周期性触发 `prune()`。
- `recordMetric(input)`：
  - 将非 `/api/diagnostics/*`、`/api/health` 的请求、SSE、上游任务耗时写入 `telemetry_metrics`；若 `duration_ms >= slowMs`，自动在 `meta_json` 记录 `slow: true`。
- `queryEvents(query)`：返回 `{ items: DiagnosticEvent[], total: number, openCount: number, grouped: Array<{ fingerprint, count, latestAt, level, code, message, route }> }`。
- `getEventDetail(id)`：返回目标事件 + `correlated`（同 `request_id` 的其它前后端事件与埋点记录）。
- `setResolved(id, resolved)` & `clearAll()`（清空两张表并截断 `diagnostics.jsonl` + 删除 `diagnostics.prev.jsonl`）。
- `getTelemetrySummary(hours = 24)`：
  - 查询窗口内的 `telemetry_metrics`，精确计算 P50 / P75 / P95（排序分位数）、按 `(kind, name)` 聚合端点表（按 `p95Ms DESC, errorCount DESC` 排序，限制前 30 条）、`slowest` Top 20 慢请求、`webVitals`（`LCP`/`CLS`/`longtask`）统计。
- `buildAiDebugBundle({ eventId?, hours = 24, limit = 10 })`：
  - 返回 `AiDebugBundle`，生成结构清晰、方便直接喂给 AI 的 Markdown 报告（见第 9 节格式示例）。

### 4.3 全链路采集接入点
1. **HTTP 请求上下文、耗时埋点与全局异常 (`apps/server/src/app.ts`)**：
   - 在 `/api/*` 中间件最外层生成 `requestId = nanoid(12)`，通过 `AsyncLocalStorage` (`diagnosticsScope` 或直接 `WeakMap<HonoContext, string>`) 保存并注入响应头 `X-Request-Id`；
   - 在 `finally` 中计算 `duration_ms = Math.round(performance.now() - start)`：对于非 `/api/health`、非 `/api/diagnostics/*`、非 SSE 流（`/messages/stream` 与 `/turn/stream` 由流处理器自行记录含 `ttfb_ms` 的 `sse_stream` 指标，避免重复统计）记录 `kind: 'api_request'`；
   - 升级 `app.onError(error, c)`：
     - 取出 `requestId`、归一化路径 `normalizeRoute(c.req.path)`、用户上下文 `cloudScope.getStore()?.user`；
     - `error instanceof ApiError`：
       - 若 `error.status >= 500` 记录 `level: 'error'`；
       - 若 `error.status >= 400 && ![401].includes(error.status)` 记录 `level: 'warn'`（避免未登录轮询 401 刷屏）；
       - 返回 `{ error: { code: error.code, message: error.message, details: error.details, requestId } }`；
     - 未知异常（非 `ApiError`）：
       - 记录 `level: 'error'`（含脱敏 `error.stack`、`requestId`、`route`、`method`）；
       - 仅返回安全响应 `{ error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId } }`，绝不把后端堆栈吐给客户端。
   - 与 `backupRoutes` 的 `quiescing` 回调联动：进入 `quiescing = true` 前调用 `diagnostics.setQuiescing(true)`，释放锁时调用 `diagnostics.setQuiescing(false)`。
2. **后台静默任务捕获 (`apps/server/src/core/background-work.ts`)**：
   - `backgroundWork(onError?: (error: unknown, name?: string) => void)`：
     - 将当前 `.catch(() => {})` 升级为：若 `!controller.signal.aborted`，调用 `onError?.(error, name)` 写入 `source: 'server_background'`；
     - 在 `app.ts` 初始化 `background = backgroundWork((error, name) => diagnostics.recordEvent({ level: 'error', source: 'server_background', code: 'BACKGROUND_TASK_FAILED', message: ..., stack: ..., context: { task: name } }))`，并在 `chats.ts` 调用 `background.run(..., 'vault_extract')`。
3. **SSE 流式接口与上游耗时 (`chats.ts`, `ai-creator.ts`, `art-render.ts`, `illustrations.ts`, `tts.ts`)**：
   - 在聊天流 `/api/chats/:chatId/messages/stream` 和共创流 `/api/ai-assist/sessions/:id/turn/stream` 中记录：
     - 流开始时间戳、首个 `delta` / `reasoning` 到达时间（计算 `ttfb_ms`）、流结束时间（计算 `duration_ms`）、是否正常结束 (`ok`)、`error_code`（如有）写入 `kind: 'sse_stream'`；
     - 流内部捕获到异常 emit `'error'` 时，同时调用 `diagnostics.recordEvent({ level: 'error', source: 'server_sse', request_id, code, message, context: { provider_type, model_id } })`。
   - 在 `art-render.ts`、`illustrations.ts`（图片生成）与 `tts.ts`（语音合成）中记录 `duration_ms` 与失败事件（`kind: 'image_gen'` / `'llm_upstream'`，`source: 'server_upstream'`）。
4. **进程级未捕获异常兜底 (`apps/server/src/index.ts`)**：
   - 注册 `process.on('unhandledRejection', reason => ...)` 与 `process.on('uncaughtException', error => ...)`：写入 `source: 'server_process'`（`level: 'error'` / `'fatal'`）到 SQLite 与 `diagnostics.jsonl`；针对 `uncaughtException` 完成落盘后优雅关闭服务器与数据库并退出（`process.exit(1)`），防止进程带着损坏状态继续服务。

### 4.4 诊断路由与限流 (`apps/server/src/routes/diagnostics.ts` & `sanitize.ts`)
- **路由端点（挂载于 `/api/diagnostics`）**：
  - `POST /api/diagnostics/ingest`：
    - **允许** `local`、`admin` 和**已登录 `player`** 调用（在 `apps/server/src/core/shield/sanitize.ts` `playerRouteAllowed()` 中显式放行 `method === 'POST' && path === '/api/diagnostics/ingest'`）；
    - **包体积与频控**：检查 `Content-Length` / 实际 body `<= 32 * 1024`（超限抛 `413 PAYLOAD_TOO_LARGE`）；对每个请求 IP / `user.id` 维护内存 60 秒滑动窗口计数，上限 `30` 次/分钟（超限返回 `429 RATE_LIMITED` 且不再写入诊断事件）；
    - 经 `clientDiagnosticsIngestSchema` 解析与脱敏器清洗后批量入库，附上当前登录用户 `user_id` / `user_role`。
  - **仅 `local` / 云端 `admin` 可调用**（`playerRouteAllowed` 默认拦截，路由内部再兜底 `if (isPlayer()) throw 403`）：
    - `GET /api/diagnostics/events`
    - `GET /api/diagnostics/events/:id`
    - `PATCH /api/diagnostics/events/:id`（更新 `resolved` 状态）
    - `GET /api/diagnostics/telemetry`（`?hours=24`）
    - `GET /api/diagnostics/ai-bundle`（`?eventId=&hours=24&format=json|markdown`）
    - `POST /api/diagnostics/test-error`（主动记录一条带 `[TEST]` 标签的模拟异常 + 耗时指标，便于运维确认上报、脱敏、落盘与提示词复制全链路正常）
    - `DELETE /api/diagnostics`（清空 `diagnostic_events` 和/或 `telemetry_metrics`，并清理本地 JSONL 日志文件）

---

## 5. REST API 契约总表

| Method | Path | 权限 (Local / Admin / Player) | 说明 |
|---|---|---|---|
| `POST` | `/api/diagnostics/ingest` | Local / Admin / Player(已登录) | 批量上报前端错误、面包屑与 Web Vitals / 动作耗时；限制 <=32KB & 30次/分钟 |
| `GET` | `/api/diagnostics/events` | Local / Admin | 分页查询错误事件列表、待处理总数与按指纹分组汇总 |
| `GET` | `/api/diagnostics/events/:id` | Local / Admin | 查看单条异常完整堆栈、面包屑及同 `request_id` 关联前后端记录 |
| `PATCH` | `/api/diagnostics/events/:id` | Local / Admin | 标记异常为已解决 / 重新打开 `{ resolved: boolean }` |
| `GET` | `/api/diagnostics/telemetry` | Local / Admin | 获取 `1h / 24h / 7d` 内 KPI、接口 P50/P95/错误率表、慢请求 Top 20、SSE TTFB 与 Web Vitals |
| `GET` | `/api/diagnostics/ai-bundle` | Local / Admin | 生成并导出结构化 AI 调试报告（支持 `format=json` 或 `format=markdown` 下载） |
| `POST` | `/api/diagnostics/test-error` | Local / Admin | 生成一条带脱敏验证的测试异常记录与测试指标 |
| `DELETE` | `/api/diagnostics` | Local / Admin | 清空诊断事件表、性能埋点表及 `data/logs/diagnostics*.jsonl` |

---

## 6. 前端异常捕获、面包屑与可视化面板 (`apps/web`)

### 6.1 API 客户端封装 (`apps/web/src/api/diagnostics.ts`)
- `ingest(payload)`（内部调用原始 `fetch('/api/diagnostics/ingest', { keepalive: ... })`，绕过业务 `request()` 以彻底杜绝递归上报）；
- `listEvents(params)`、`getEvent(id)`、`resolveEvent(id, resolved)`、`telemetry(hours)`、`aiBundle(params)`、`bundleUrl(params)`、`triggerTestError()`、`clear()`。

### 6.2 前端核心诊断 SDK (`apps/web/src/lib/diagnostics.ts`)
- **环形面包屑缓冲区（上限 30 条）**：
  - `addBreadcrumb({ type, label, detail?, status?, duration_ms? })`：自动附带 ISO 时间戳并对敏感字样（如 `Bearer` / 密码输入值）做前置截断脱敏；
  - `getBreadcrumbs()` 返回快照副本。
- **全局异常与性能监听 (`installGlobalDiagnostics()`)**：
  - 幂等初始化（`StrictMode` 下不重复注册监听）；
  - `window.addEventListener('error', ...)`: 捕获同步 JS 运行时报错（`event.error` 堆栈）以及 `<img>`/`<script>` 资源加载失败（取脱敏标签名与资源路径，不记录查询参数中的敏感 token）；
  - `window.addEventListener('unhandledrejection', ...)`: 忽略 `AbortError`，捕获其余未处理的异步 Promise 拒绝；
  - 原生 `PerformanceObserver`：按支持的 `entryTypes` 分别监听 `largest-contentful-paint`、`layout-shift`、`longtask`（仅在 `duration > 100ms` 时记一条长任务指标），包在 `try/catch` 内兼容所有浏览器。
- **去重、节流与防死循环上报器**：
  - 本地 10 秒指纹窗口节流：同一错误信息短时间最多入队 3 次；
  - 队列满 `20` 条错误或 `300ms` 后立即批量 flush；性能指标每 `5000ms` 合并上报一次；页面隐藏 (`visibilitychange === 'hidden'`) 或卸载 (`pagehide`) 时用 `keepalive: true` 触发最后一次发送；
  - 记录 `lastErrorBundle` 缓存与 `formatLocalAiReport(error)` 同步方法：即使在后端彻底宕机、断网或尚未配置管理员面板时，用户点击崩溃页按钮或 Toast「复制诊断」也能立即复制包含环境、错误堆栈、`requestId` 和操作面包屑的 AI 调试文本。

### 6.3 业务入口埋点接入
- **`apps/web/src/api/client.ts`**：
  - `ApiError` 增加 `readonly requestId?: string`；
  - `request()`：记录开始时间 `performance.now()`，无论成功还是失败均写入一条 `type: 'api'` 面包屑（仅含 `method`、归一化后的 `path`、状态码、`duration_ms`）；提取响应头 `X-Request-Id` 或错误响应体 `error.requestId`；当发生网络断连 (`TypeError`) 或 `status >= 500` 时立即调用 `captureClientError({ source: 'client_api', request_id, ... })`；
  - `consumeEvents()`：流正常/异常结束均记录一条 `type: 'sse'` 面包屑（含 `ttfb` 与总时长），除主动 `AbortError` 外一旦解析失败或异常中断立即调用 `captureClientError({ source: 'client_sse', ... })`。
- **`apps/web/src/stores/ui.store.ts`**：
  - 在 `navigate(view, recordId)` 时写入 `addBreadcrumb({ type: 'nav', label: '切换到 ' + view, detail: recordId ? 'record' : '' })`。
- **`apps/web/src/lib/actions.ts`**：
  - `reportError(error)` 升级：
    - 非 `player` 模式下，当捕获到非主动取消的错误且属于 `status >= 500`、无 `status` 的未知运行时错误或带 `requestId` 的系统异常时，使用 `sonner` `toast.error(message, { action: { label: '复制诊断', onClick: () => void copyText(formatLocalAiReport(error)) } })`；
    - 保持原有对所有普通用户的友好中文错误提示，云端 `player` 不显示「复制诊断」按钮。

### 6.4 React 全局错误边界 (`apps/web/src/components/diagnostics/ErrorBoundary.tsx` & `main.tsx`)
- `apps/web/src/main.tsx` 启动最顶部调用 `installGlobalDiagnostics()`，并用 `<ErrorBoundary>` 包裹 `<AccountGate><App /></AccountGate>`。
- `ErrorBoundary`（Class 组件实现 `getDerivedStateFromError` + `componentDidCatch`）：
  - `componentDidCatch(error, info)` 立即调用 `captureClientError({ level: 'fatal', source: 'client_render', message: error.message, stack: error.stack, context: { componentStack: info.componentStack?.slice(0, 2000) ?? '' } })`；
  - 渲染友好的崩溃兜底页面（适配深/浅色主题 CSS 变量）：显示错误摘要、折叠的组件堆栈、**「一键复制 AI 调试报告」**、**「重新加载页面」**、**「重置视图回到首页」**。

### 6.5 「诊断与性能」工作台面板 (`apps/web/src/components/diagnostics/DiagnosticsView.tsx`)
- **导航入口 (`Sidebar.tsx`, `ui.store.ts`, `App.tsx`)**：
  - `ui.store.ts` `View` 类型新增 `'diagnostics'`；
  - `Sidebar.tsx` 在「工作台设置」区（仅 `!player` 可见）新增「诊断与性能」导航项；当存在未解决错误时在右侧显示小巧数字 `Badge`（进入 App 或打开页面时轻量拉取一次未解决数，不阻塞主渲染）。
- **页面布局与功能**：
  - **顶部工具栏**：时间窗口切换（`1 小时` / `24 小时` / `7 天`）、主按钮 **「复制 AI 调试包」**、次按钮 **「导出 .md」**、**「生成测试错误」**、危险按钮 **「清空日志」**（`ConfirmDialog` 二次确认）。
  - **Tab 1 — 异常日志**：
    - 筛选区：级别（全部 / `fatal` / `error` / `warn`）、来源（全部 / 后端 / 前端）、仅看未解决 `Switch`、搜索框（支持按 `requestId`、错误码或关键词搜索）；
    - 错误事件列表：支持展开或点击查看详情（`Dialog` 或右侧面板），展示：
      - 级别与来源徽章、错误代码、`request_id`、发生时间、路由与耗时；
      - 脱敏后等宽堆栈（`pre` 可滚动）、**同 `request_id` 关联事件**（直接把前端报错与后端 500 堆栈并排展示）、**操作面包屑时间轴**、上下文字段；
      - 操作按钮：`复制本条给 AI`、`标记已解决` / `重新打开`。
  - **Tab 2 — 性能与埋点**：
    - 顶部 KPI 概览网格（4~5 张卡片）：总请求数、请求错误率、接口 P95 延迟、慢请求数量、SSE 平均 / P95 首字延迟；
    - **接口性能明细表**：路由名称、类别（`api_request` / `sse_stream` / `image_gen`）、调用次数、错误率、P50、P95、最大耗时；支持按 `P95` / `错误率` / `调用量` 排序；
    - **慢请求 Top 20** 列表与 **前端 Web Vitals**（`LCP`、`CLS`、`longtask` P75 与最大值）摘要卡片。
  - **移动端 `390×844` 响应式要求**：表格外层包裹 `overflow-x: auto`，卡片操作区自动换行，所有交互控件触控高度 `>= 40px`，保证整页无横向溢出。

---

## 7. 分阶段实施里程碑（D-1 至 D-5）

### Milestone D-1：Migration v11 + 备份同步 + 共享 Schema + 脱敏/JSONL 日志引擎
- 修改：`apps/server/src/db/migrations.ts`、`apps/server/src/core/backup/index.ts`、`apps/server/src/env.ts`、`packages/shared/src/index.ts`
- 新增：`packages/shared/src/schemas/diagnostics.ts`、`apps/server/src/core/diagnostics/redact.ts`、`apps/server/src/core/diagnostics/index.ts`
- **单测要求**：
  - 覆盖 v10 → v11 原地升级与索引建立；
  - 覆盖脱敏备份自动清空 `diagnostic_events` / `telemetry_metrics`、完整备份保留数据、且 `stageBackup` 校验 v11 新表新列；
  - 覆盖 API Key、Header、`Bearer`、`system_prompt` 等敏感信息脱敏与超长截断；
  - 覆盖 `data/logs/diagnostics.jsonl` 超 5MB 自动轮转为 `diagnostics.prev.jsonl` 及保留期自动裁剪。

### Milestone D-2：后端全链路采集、进程兜底与诊断 REST 路由
- 修改：`apps/server/src/app.ts`、`apps/server/src/index.ts`、`apps/server/src/core/background-work.ts`、`apps/server/src/core/shield/sanitize.ts`、`apps/server/src/routes/chats.ts`、`apps/server/src/routes/ai-creator.ts`、`apps/server/src/routes/art-render.ts`、`apps/server/src/routes/illustrations.ts`、`apps/server/src/routes/tts.ts`
- 新增：`apps/server/src/routes/diagnostics.ts`
- **单测要求**：
  - 校验 `/api/*` 自动生成 `X-Request-Id`，500 未知错误不泄露后端堆栈给响应体但完整写入 `diagnostic_events` 与 `diagnostics.jsonl`；
  - 校验 `backgroundWork` 异步任务抛错自动被捕获记录（主动 `abort` 不误报）；
  - 校验 SSE 对话流生成记入 `sse_stream` 的 `ttfb_ms` 与 `duration_ms`；
  - 校验云端 `player` 可 `POST /api/diagnostics/ingest` 上报客户端崩溃（含 32KB 包上限与限流返回 `429`），但访问 `GET`/`PATCH`/`DELETE /api/diagnostics/*` 一律返回 `403`；
  - 校验 `/api/diagnostics/ai-bundle` 生成合法脱敏的 Markdown 诊断包，且 `/api/diagnostics/*` 自身不产生循环埋点。

### Milestone D-3：前端异常捕获 SDK + ErrorBoundary + API/面包屑联动
- 新增：`apps/web/src/api/diagnostics.ts`、`apps/web/src/lib/diagnostics.ts`、`apps/web/src/components/diagnostics/ErrorBoundary.tsx`
- 修改：`apps/web/src/main.tsx`、`apps/web/src/api/client.ts`、`apps/web/src/lib/actions.ts`、`apps/web/src/stores/ui.store.ts`
- 重点验证：
  - `/api/diagnostics/ingest` 失败不递归上报；
  - `ApiError.requestId` 与面包屑完整保留，Toast「复制诊断」输出完整结构化信息；
  - 模拟组件抛错触发 `ErrorBoundary`，可一键复制 AI 调试报告并点击恢复。

### Milestone D-4：「诊断与性能」工作台面板 UI
- 新增：`apps/web/src/components/diagnostics/DiagnosticsView.tsx`
- 修改：`apps/web/src/stores/ui.store.ts`、`apps/web/src/components/layout/Sidebar.tsx`、`apps/web/src/App.tsx`、`apps/web/src/styles/index.css`

### Milestone D-5：全量回归测试与构建验收
- 执行验收命令：
  ```bash
  npm run typecheck
  npm test
  npm run build
  ```
- **冒烟与权限检查**：
  - 本地模式 (`local`) 点击「生成测试错误」验证 Toast 复制、面板列表展示、AI 调试包导出、性能 KPI 与 `data/logs/diagnostics.jsonl` 落盘；
  - 云端模式 (`cloud`) 验证 `admin` 可见诊断工作台，`player` 侧边栏与 Toast 隐藏诊断信息但前端异常仍能安全上报给管理员；
  - `390×844` 移动端视口零横向溢出。

---

## 8. 关键陷阱与安全红线 (Pitfalls & Guardrails)

1. **严防日志风暴与死循环**：
   - 前端 `/api/diagnostics/ingest` 失败绝不再次进入上报队列；同指纹 10s 内限报 3 次；
   - 服务端 `/api/diagnostics/*` 不写入 `telemetry_metrics`，且 `recordEvent` / `recordMetric` 内部绝不向业务请求抛异常。
2. **绝不泄露提示词、聊天正文与密钥**：
   - 诊断上下文字段禁止记录对话内容、系统提示词、世界书正文及上游密钥；
   - `app.onError` 返回客户端的 500 响应仅携带 `code: 'INTERNAL_ERROR'` 与 `requestId`，禁止返回 `error.stack` 或 `error.message`。
3. **备份恢复 `quiescing` 窗口保护**：
   - `backup/restore` 切换数据库期间会短暂关闭 SQLite 连接；`diagnostics.setQuiescing(true)` 期间只允许安全写 `diagnostics.jsonl` 或跳过写库，禁止触发 `Database is not open` 未捕获异常。
4. **日志文件禁止放在 `data/assets/`**：
   - 必须置于 `data/logs/`，防止通过静态资源路由暴露日志，也避免脱敏备份不小心打包运维记录。
5. **路由归一化防指标爆炸**：
   - 写入 `telemetry_metrics.name` 前必须通过 `normalizeRoute()` 把动态 ID 折叠为 `:id`，防止百万级不同会话 ID 撑爆聚合表。
6. **`backup/index.ts` 与 `auth-backup.test.ts` 同步**：
   - `validate()` 的表和列必须与 Migration v11 严丝合缝，且脱敏备份清空日志表。

---

## 9. AI 调试包示例模板

````markdown
# Tavern AI 调试诊断包
- 生成时间: 2026-12-01T05:50:12.000Z
- 版本: 0.1.0 | Schema: v11 | 模式: local | Node: v24.22.2 | 平台: darwin arm64
- 本地日志文件: data/logs/diagnostics.jsonl

## 1. 聚焦异常（同 Request ID 前后端关联）
- **Request ID**: `req_9kLmPq2x8A`
- **[后端 server_sse] SSE_UPSTREAM_TIMEOUT** (`2026-12-01T05:49:58.412Z`)
  - 路由: `POST /api/chats/:id/messages/stream` | 状态: `502` | 耗时: `15021ms`
  - 消息: `Upstream provider timed out while streaming chat response`
  - 上下文: `{"provider_type":"openai_compatible","model":"gpt-4o-mini"}`
  - 堆栈:
    ```
    TimeoutError: The operation was aborted due to timeout
        at ...
    ```
- **[前端 client_sse] STREAM_INTERRUPTED** (`2026-12-01T05:49:58.450Z`)
  - 消息: `生成连接提前结束`
  - 操作面包屑:
    1. `05:49:40.102` `[nav]` 切换到 chats
    2. `05:49:43.011` `[api]` `GET /api/chats/:id` -> `200` (24ms)
    3. `05:49:58.448` `[sse]` `POST /api/chats/:id/messages/stream` -> `502` (15029ms)

## 2. 最近未解决高频异常 (Top 10)
| 指纹 | 级别 | 来源 | 次数 | 最近路由 | 摘要 |
|---|---|---|---|---|---|
| `a3f91c20b18e4d12` | error | server_sse | 3 | POST /api/chats/:id/messages/stream | SSE_UPSTREAM_TIMEOUT |

## 3. 近 24 小时性能与慢请求摘要
- 总请求: `418` | 错误率: `1.2%` | P50: `18ms` | P95: `240ms` | 慢请求(>1500ms): `4`
- SSE 首字延迟: 平均 `620ms` | P95 `1840ms`
````

---

## 10. 可直接发给 Codex 的执行提示词

```text
请阅读并严格按照仓库根目录的 PLAN_DIAGNOSTICS.md 实现「全链路异常捕获、操作面包屑、性能埋点与 AI 调试系统（Migration v11）」，按 Milestone D-1 → D-5 顺序落地：

1. 数据库与基础引擎（D-1）：
   - 将 apps/server/src/db/migrations.ts 的 schemaVersion 升级为 11，新增 diagnostic_events 与 telemetry_metrics 表及索引；同步更新 apps/server/src/core/backup/index.ts 的 required 表清单、validate(db, true) 列探针，并在 includeSecrets=false 脱敏备份时清理两张诊断表。
   - 在 apps/server/src/env.ts 支持 DIAGNOSTICS_RETENTION_DAYS（默认 14）与 DIAGNOSTICS_SLOW_MS（默认 1500）。
   - 新增 packages/shared/src/schemas/diagnostics.ts 并导出全部 Zod Schema；实现 apps/server/src/core/diagnostics/redact.ts（动态脱敏 Provider/TTS/生图/Embedding 密钥、Header、Bearer Token 与提示词键，规范化动态路由为 :id，计算 SHA-256 错误指纹）与 apps/server/src/core/diagnostics/index.ts（SQLite + data/logs/diagnostics.jsonl 双写、5MB 自动轮转、quiescing 保护、保留期自动裁剪、P50/P75/P95 聚合与 AI 调试包 Markdown 生成器）。

2. 后端全链路采集与安全路由（D-2）：
   - 在 apps/server/src/app.ts 为每个 /api/* 请求分配 X-Request-Id、记录归一化后的 API 耗时指标，并升级 app.onError 落盘（500 响应仅返回 requestId，绝不向客户端暴露服务端堆栈），同时将 backup quiescing 与 diagnostics.setQuiescing() 联动。
   - 升级 apps/server/src/core/background-work.ts 的异常回调捕获静默后台任务失败；在 apps/server/src/index.ts 注册 uncaughtException / unhandledRejection 兜底落盘；在对话/共创 SSE 流及生图/TTS 路由补充 TTFB、耗时与失败事件埋点。
   - 实现 apps/server/src/routes/diagnostics.ts 并在 sanitize.ts playerRouteAllowed() 显式放行 POST /api/diagnostics/ingest（强制 32KB 包限制与滑动窗口限流），其余 GET/PATCH/DELETE 与 test-error 路由严格限定 local / admin。

3. 前端捕获 SDK、ErrorBoundary 与工作台面板（D-3 & D-4）：
   - 实现 apps/web/src/lib/diagnostics.ts（30 条操作面包屑环形缓冲、window error / unhandledrejection、PerformanceObserver Web Vitals、防死循环/节流上报与本地同步格式化的 formatLocalAiReport）。
   - 实现 ErrorBoundary.tsx 并接入 apps/web/src/main.tsx；升级 api/client.ts 提取 X-Request-Id 并记录 API/SSE 面包屑与异常；升级 stores/ui.store.ts 记录导航面包屑；在 lib/actions.ts 的 reportError 中对非 player 用户的系统/5xx 错误提供 Toast「复制诊断」按钮。
   - 实现 apps/web/src/components/diagnostics/DiagnosticsView.tsx 并在 Sidebar（仅 !player 可见）与 App.tsx 挂载「诊断与性能」页面（异常筛选/堆栈详情/同 requestId 关联/面包屑时间轴/一键复制 AI 调试包/性能 KPI/端点 P50 P95 明细/慢请求与 Web Vitals），保证 ConfirmDialog 确认、触控 >=40px 与 390x844 零横向溢出。

4. 测试与验收（D-5）：
   - 编写充分的单元与集成测试覆盖 Migration v11、备份脱敏校验、密钥擦除、JSONL 轮转、X-Request-Id 前后端关联、后台任务错漏捕获、云端 player 上报限流与越权拦截、AI 调试包生成。
   - 全部完成后运行 `npm run typecheck`、`npm test`、`npm run build` 验证全部通过并汇报改动。
```
