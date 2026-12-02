# Tavern 全站持久化异步生图任务队列实施计划（Migration v13）

> 本文档面向实现与测试阶段（直接交付执行）。严格延续现有工程约定：Node.js v24 内置 `node:sqlite` + `npm` workspaces（`packages/shared`、`apps/server`、`apps/web`）+ Hono + Zod v4 + React 19 + Radix UI + Zustand + `sharp` + Vitest；严禁引入 Redis、外部队列中间件、`better-sqlite3`、`pnpm`、`axios`、`window.confirm` / `window.alert` / `window.prompt`。

---

## 1. 目标、现状痛点与工程约束

### 1.1 现状痛点

1. **生图全链路绑定单次 HTTP 长连接**：
   - 目前 4 类生图入口（[illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L219)、[character-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/character-art.ts#L62-L71)、[world-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/world-art.ts#L76)、[ai-creator.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/ai-creator.ts#L213)）全部以同步 HTTP `POST` 执行。
   - 浏览器刷新页面、关闭标签页、手机息屏或切后台断网时，`c.req.raw.signal` 会立即 abort，不仅直接丢弃已经完成大半或正在生成的画作，还会白白消耗上游付费生图额度。
2. **仅对话 CG 实现了纯前端内存态非阻塞，角色/世界书仍阻塞弹窗**：
   - [illustration-jobs.store.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/stores/illustration-jobs.store.ts) 目前只存在前端内存中，页面一刷新即清空任务视图，且不知道服务端刚才是否已落盘；
   - [ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx#L63) 在卸载时会主动执行 `active.current?.abort()`，导致角色头像/立绘、世界书封面/场景、AI 创作者配图无法真正后台化。

### 1.2 核心设计原则

1. **持久化状态机与请求解耦**：
   - 服务端新增 SQLite 持久化表 `image_jobs`（Migration v13），任务执行使用独立 `AbortController`（与触发请求的 `c.req.raw.signal` 解耦）；`POST /api/image-jobs` 校检验通过、防重入、入队后**立即返回 `202 Accepted`**。
   - 统一托管全部 4 类生图：`chat_illustration`、`character_art`、`world_art`、`creator_art`。
2. **向后兼容零破坏**：
   - 原有同步生成接口（`/api/chats/:chatId/messages/:messageId/illustrate`、`/api/characters/:id/art/generate`、`/api/lorebooks/:id/art/generate`、`/api/ai-assist/sessions/:id/art/generate`）保持完整兼容，不破坏既有后端集成测试与调用方。
3. **安全与系统整合**：
   - `TAVERN_MODE=cloud` 下严格保持权限隔离：`/api/image-jobs*` 仅供本地模式或管理员使用，**不得**加入 [playerRouteAllowed](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/sanitize.ts#L110)；
   - 入库 `request_json` 前彻底剥离任何敏感凭证或额外高风险字段；错误记录沿用 [imageUpstreamContext](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/image-upstream.ts#L14-L20) 与密钥脱敏；
   - 接入 [backup/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/backup/index.ts) 热恢复门禁（存在活跃生图任务时返回 `409 RESTORE_BUSY`，脱敏导出清空瞬态任务表）以及 [app.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/app.ts) 的优雅停机清理。

---

## 2. 数据库迁移：Migration v13（`async_image_jobs`）

### 2.1 `apps/server/src/db/migrations.ts`

- 将 `export const schemaVersion = 12;` 升级为 `13`。
- 新增 `imageJobsSql` 并追加版本 `13` 分支：
  ```sql
  CREATE TABLE IF NOT EXISTS image_jobs (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    target_id TEXT NOT NULL,
    target_label TEXT NOT NULL DEFAULT '',
    request_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT NULL,
    error_code TEXT NULL,
    error_message TEXT NULL,
    started_at TEXT NULL,
    finished_at TEXT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_image_jobs_status_updated ON image_jobs(status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_image_jobs_dedupe ON image_jobs(dedupe_key, status);
  CREATE INDEX IF NOT EXISTS idx_image_jobs_target ON image_jobs(kind, target_id, created_at DESC);
  ```

### 2.2 备份兼容性（[apps/server/src/core/backup/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/backup/index.ts)）

- 在 `exportBackup(db, assets, includeSecrets)` 的 `!includeSecrets` 清理语句中补充：
  ```sql
  DELETE FROM image_jobs;
  ```
  （已成功生成的图片均已正式写入 `characters` / `lorebooks` / `message_illustrations` / `ai_creator_sessions` 表，瞬态任务记录无需随脱敏备份外泄。）
- 在 `validate(db, migrated)` 的 `if (migrated)` 列探针中补充：
  ```ts
  db.prepare('SELECT id, kind, status, dedupe_key, target_id, request_json, result_json, error_code FROM image_jobs LIMIT 0');
  ```

### 2.3 仓储层（新建 `apps/server/src/db/repositories/image-job.repo.ts`）

- 注册到 [repositories/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/repositories/index.ts) 为 `repos.imageJobs`。
- 核心方法：
  - `insert(record)` / `get(id)` / `update(id, fields)` / `remove(id)`
  - `findActiveByDedupeKey(dedupeKey: string)`：查询 `status IN ('queued', 'prompting', 'rendering')` 的任务。
  - `listRecent(options?: { kind?: ImageJobKind; targetId?: string; windowMinutes?: number; limit?: number })`：返回**全部活跃任务** + 最近 `windowMinutes`（默认 `30` 分钟）内终态任务，按 `created_at DESC` 排序。
  - `markOrphanedFailed()`：服务启动或数据库切换恢复后，将遗留的 `status IN ('queued', 'prompting', 'rendering')` 统一标记为 `status = 'failed'`、`error_code = 'SERVER_RESTARTED'`、`error_message = '服务已重启，生图任务已中断'`、`finished_at = now`。
  - `pruneExpired(retentionDays = 7)`：清理超过 7 天的终态历史记录，防止表膨胀。

---

## 3. 共享协议扩展（`packages/shared`）

新建 `packages/shared/src/schemas/image-job.ts` 并在 [packages/shared/src/index.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/index.ts) 导出：

```ts
export const imageJobKindSchema = z.enum([
  'chat_illustration',
  'character_art',
  'world_art',
  'creator_art',
]);

export const imageJobStatusSchema = z.enum([
  'queued',
  'prompting',
  'rendering',
  'succeeded',
  'failed',
  'cancelled',
]);

export const createImageJobRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('chat_illustration'),
    chat_id: idSchema,
    message_id: idSchema,
    auto_prompt: z.boolean().default(true),
    args: generateIllustrationRequestSchema,
  }),
  z.object({
    kind: z.literal('character_art'),
    character_id: idSchema,
    args: characterArtGenerateRequestSchema,
  }),
  z.object({
    kind: z.literal('world_art'),
    lorebook_id: idSchema,
    args: worldArtGenerateRequestSchema,
  }),
  z.object({
    kind: z.literal('creator_art'),
    session_id: idSchema,
    args: creatorDraftArtGenerateRequestSchema,
  }),
]);

export const imageJobResultSchema = z.object({
  asset_path: z.string(),
  prompt: z.string(),
  negative_prompt: z.string().optional(),
  dialect: imagePromptDialectSchema.optional(),
  fallback: z.boolean().optional(),
  extracted_anchor: z.string().optional(),
  illustration_id: idSchema.optional(),
  swipe_index: z.int().nonnegative().optional(),
  target: z.string().optional(),
  uri: z.string().optional(),
  entry_id: idSchema.optional(),
});

export const imageJobSchema = z.object({
  id: idSchema,
  kind: imageJobKindSchema,
  status: imageJobStatusSchema,
  dedupe_key: z.string(),
  target_id: idSchema,
  target_label: z.string(),
  request: z.record(z.string(), z.unknown()).default({}),
  result: imageJobResultSchema.nullable().default(null),
  error_code: z.string().nullable().default(null),
  error_message: z.string().nullable().default(null),
  started_at: z.string().nullable().default(null),
  finished_at: z.string().nullable().default(null),
  created_at: z.string(),
  updated_at: z.string(),
});
```

---

## 4. 服务端持久化任务调度引擎与 API

### 4.1 持久化动作抽取（消除同步路由与异步 Runner 重复代码）

将同步路由中「生图成功后的事务写盘 + 业务表更新 + 孤儿文件回滚清理」抽取为共享领域服务（与现有路由共调用）：
- **角色美术落盘**（复用 [character-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/character-art.ts#L65-L85)）：`saveCharacterArtResult(...)`——含 `hasTransparency` 检测、`saveCharacterArtFile`、`detachedAvatar` 旧头像回收。
- **世界书美术落盘**（复用 [world-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/world-art.ts#L37-L63)）：`saveWorldArtResult(...)`——含 `cover` / `scene`（50 张上限校验）/ `entry` 更新与旧图回收。
- **创作者草稿落盘**（复用 [ai-creator.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/ai-creator.ts#L215-L220)）：`saveCreatorDraftArtResult(...)`——校验会话仍存在，写盘更新并删除旧草稿配图。
- **对话 CG 落盘**（复用 [illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L243-L253)）：`saveChatIllustrationResult(...)`——校验 `latest.swipes` 及目标消息文本未变，否则销毁临时图片并报 `SWIPE_CHANGED`。

### 4.2 任务调度引擎（新建 `apps/server/src/core/image-gen/job-runner.ts`）

- **`createImageJobRunner(deps)`** 核心参数：
  - `maxConcurrent = 2`：同时最多跑 2 个生图任务（避免压垮本地 ComfyUI 或触发上游并发限流）；
  - `maxQueued = 12`：等待队列满时直接抛 `429 IMAGE_JOB_QUEUE_FULL`；
  - `jobTimeoutMs = 150_000`：单任务总超时上限；
  - 启动初始化时立即调用 `repos.imageJobs.markOrphanedFailed()` 与 `repos.imageJobs.pruneExpired(7)`。
- **`dedupeKey` 规则**：
  - `chat_illustration`：`chat:${chat_id}:${message_id}:${args.swipeIndex ?? activeSwipeIndex}`
  - `character_art`：`character:${character_id}:${args.target}:${args.expression_name ?? ''}`
  - `world_art`：`world:${lorebook_id}:${args.target}:${args.entry_id ?? ''}`
  - `creator_art`：`creator:${session_id}`
- **`enqueue(input, options?: { ownerUserId?: string | null })` 执行流程**：
  1. 校验目标记录存在、生图 Provider 已配置、`quiescing` 非备份恢复中（否则 `409 RESTORE_BUSY`）。
  2. 检查 `repos.imageJobs.findActiveByDedupeKey(dedupeKey)`：若已有活跃任务，抛出 `409 IMAGE_JOB_ACTIVE`（响应附带 `{ existingJob }`）。
  3. 检查队列长度与脱敏后的 `request_json`（通过 `redactArtText` 过滤所有 API Key），写入数据库 `status = 'queued'`，推入内存执行队列并立即返回创建好的 `ImageJob`。
- **独立生命周期执行体 `runJob(jobId)`**：
  1. 创建独立 `AbortController` 并记录进 `runningControllers = new Map<string, AbortController>()`（**不监听**客户端 HTTP 断开信号）；
  2. 若需要 AI 提炼提示词（`chat_illustration` 且 `auto_prompt && !args.prompt`；或 `character_art` / `world_art` / `creator_art` 且 `!args.prompt`）：
     - 更新数据库 `status = 'prompting', started_at = now`；
     - 调用对应的 `buildSceneIllustrationPrompt` / `buildCharacterArtPrompt` / `buildWorldArtPrompt`，产出 `prompt`、`negative_prompt`、`dialect`、`extracted_anchor`。
  3. 切换 `status = 'rendering', started_at ??= now`，调用 `generateImage(...)` 并记录 `diagnostics.recordMetric({ kind: 'image_gen', ... })`。
  4. 落盘前再执行一次 `signal.throwIfAborted()`，随后调用对应持久化函数写入数据库与资产目录（若期间目标角色/消息/世界书已被删除，立刻删除刚生成的磁盘文件并标为 `failed`，`error_code: 'TARGET_DELETED'`）。
  5. 成功则更新 `status = 'succeeded', result_json = ..., finished_at = now`。
  6. 若捕获中断（`controller.signal.aborted` 且原因属于 `cancel` 或停机）：
     - 若由 `cancel(id)` 发起：`status = 'cancelled', finished_at = now`（不计入诊断错误）；
     - 若由 `shutdown()` 发起：`status = 'failed', error_code = 'SERVER_RESTARTED'`。
  7. 若由上游异常失败：使用 [toImageUpstreamApiError](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/image-upstream.ts#L22-L35) 与 [imageUpstreamContext](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/image-upstream.ts#L14-L20) 写入诊断日志与脱敏的 `error_code` / `error_message`，更新 `status = 'failed', finished_at = now`。
- **显式取消 `cancel(jobId)`**：
  - 若任务在 `queued` 等待队列中：直接从等待数组移除并置为 `cancelled`；
  - 若正在运行：调用 `runningControllers.get(jobId)?.abort('USER_CANCELLED')`；
  - 若已是终态：幂等返回当前记录（不抛错）。
- **优雅停机 & 备份集成（[app.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/app.ts#L178-L198)）**：
  - 向 `app.ts` 暴露 `imageJobRunner.activeCount` 与 `imageJobRunner.shutdown()`；
  - `backupRoutes` 的前置守卫由 `apiRequests > 1 || active.size || summaries.size || creatorStreams.size` 扩展为同时检查 `imageJobRunner.activeCount > 0`（返回 `409 RESTORE_BUSY`）；
  - `closeDatabase()` 回调内调用 `imageJobRunner.shutdown()`。

### 4.3 HTTP 路由（新建 `apps/server/src/routes/image-jobs.ts`）

在 [app.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/app.ts) 挂载 `app.route('/api/image-jobs', imageJobRoutes(...))`：
- `GET /api/image-jobs`：可选查询参数 `kind`、`target_id`、`window_minutes`（默认 `30`），返回 `{ jobs: ImageJob[] }`。
- `POST /api/image-jobs`：解析 `createImageJobRequestSchema`，调用 `runner.enqueue(...)`，返回 `202` `{ job }`（遇到 `409 IMAGE_JOB_ACTIVE` 时可在响应体 `error.details.job` 中顺带返回已存在的活跃任务供前端直接复用）。
- `GET /api/image-jobs/:id`：查询单个任务 `{ job }`。
- `POST /api/image-jobs/:id/cancel`：显式取消并返回 `{ job }`。
- `DELETE /api/image-jobs/:id`：仅当任务为终态（`succeeded | failed | cancelled`）时允许删除（若仍在运行返回 `409 IMAGE_JOB_ACTIVE`）。

---

## 5. 前端全局任务中心与断线重连（`apps/web`）

### 5.1 API 客户端（新建 `apps/web/src/api/image-jobs.ts`）

```ts
export const imageJobsApi = {
  list: (params?: { kind?: ImageJobKind; target_id?: string }) => ...,
  create: (input: CreateImageJobRequest) => json<{ job: ImageJob }>('/image-jobs', 'POST', input),
  get: (id: string) => json<{ job: ImageJob }>('/image-jobs/' + segment(id)),
  cancel: (id: string) => json<{ job: ImageJob }>('/image-jobs/' + segment(id) + '/cancel', 'POST'),
  remove: (id: string) => json('/image-jobs/' + segment(id), 'DELETE'),
};
```

### 5.2 全局 Store 升级（`apps/web/src/stores/image-jobs.store.ts`）

统一升级原 [illustration-jobs.store.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/stores/illustration-jobs.store.ts) 为全站任务管理 Store（可保留兼容导出避免遗漏引用）：
- **状态结构**：
  - `jobs: Record<string, ImageJob>`（按 `job.id` 存储，同时提供 selector 按 `dedupe_key` / `target_id` / `kind` 查找最新活跃任务或刚完成的任务）；
  - `initialized: boolean`；
  - `pollTimer?: number`。
- **自动同步与省电自适应轮询**：
  - **`sync()`**：调 `imageJobsApi.list()` 拉取服务端所有活跃任务 + 最近 30 分钟终态任务，与本地前一次快照比对：
    - 当某个任务从 `queued | prompting | rendering` 变为 `succeeded` 时触发一次**终态回调与数据刷新**：
      - `chat_illustration`：若当前正在对应会话，调用 `useChat.getState().load(job.target_id)`；提示 `toast.success('剧情插画已生成', { action: { label: '查看', ... } })`；
      - `character_art`：调用 `useCatalog.getState().refresh('characters')`；并通知已打开的相关抽屉/回调刷新详情；提示 `toast.success('角色配图已生成')`；
      - `world_art`：调用 `useCatalog.getState().refresh('lorebooks', 'chats')`；提示 `toast.success('世界美术已生成')`；
      - `creator_art`：触发 `creator_art` 刷新订阅或 toast 提示。
    - 当某个任务从活跃变为 `failed` 时：弹出 `toast.error(job.error_message || '生图任务失败')`。
  - **自适应轮询**：只要 `Object.values(jobs)` 中存在至少 1 个活跃状态任务（`queued | prompting | rendering`），每 `1500ms` 轮询一次 `sync()`（处于 `document.hidden === true` 时暂停定时器，避免手机后台空耗电）；一旦所有任务进入终态自动停止定时器。
  - **断线重连入口**（挂在 [App.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/App.tsx)）：
    - `!player` 鉴权通过进入工作台时立即执行一次 `useImageJobs.getState().sync()`；
    - 监听 `document` `visibilitychange`（切回前台时立即 `sync()`）和 `window` `online` 事件（网络恢复时立即 `sync()`）。
- **入队去重无缝衔接**：调用 `enqueue(request)` 时，若服务端返回 `409 IMAGE_JOB_ACTIVE` 并带回 `existingJob`，直接把 `existingJob` 写入本地 store 并开启轮询，而不是把用户卡死在报错提示上。

### 5.3 改造全站生图入口

1. **对话 CG（[IllustrationControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/IllustrationControls.tsx)）**：
   - 点「生成插画」与灯箱「一句话微调重画」改为调用 `useImageJobs.getState().enqueue({ kind: 'chat_illustration', chat_id, message_id, auto_prompt: canDescribe && !manual, args })`；
   - 通过 `dedupeKey = chat:${chat.id}:${message.id}:${message.active_swipe_index}` 订阅服务端持久化任务状态：`queued` 显示「排队中…」，`prompting` 显示「① 正在提炼画面…」，`rendering` 显示「② 正在绘制插画…」，计时使用 `Date.parse(job.started_at ?? job.created_at)`，刷新页面回来计时和进度依然无缝衔接！
2. **角色 / 世界书 / 创作者配图弹窗（[ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx)）**：
   - **移除弹窗卸载时的生图请求中止**（保留 `AI 润色提示词` 短请求的取消，但「开始生图」走服务端异步任务，弹窗随时可点遮罩或「后台继续」按钮关闭）；
   - 重开同一个 `character` / `world` / `creator` 的 `ArtGeneratorModal` 时：
     - 若存在匹配的活跃任务，自动恢复「正在排队 / 提炼 / 绘制中（已用 Xs）」遮罩与「取消生成」按钮；
     - 若该任务在后台期间刚刚变成 `succeeded`，自动回显其 `result.asset_path`、`result.prompt`、`result.negative_prompt`、`result.extracted_anchor`，并刷新对应宿主数据（`onGenerated`）。
3. **全局后台生图任务指示器（[TopBar.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/layout/TopBar.tsx)）**：
   - 当 `!player` 且存在活跃或未清除的近期生图任务时，在 TopBar 右侧展示紧凑状态胶囊（如旋转图标 + `生图中 1`）；
   - 点击展开轻量 Radix Popover 任务列表：展示每张图的 `target_label`、类型徽标、当前阶段、已用时、取消按钮、失败原因与直达跳转按钮（「去查看」），以及清除已完成记录按钮。

---

## 6. 里程碑拆分与验收测试清单

### 6.1 推荐执行节奏

| 里程碑 | 范围 | 独立门禁 |
| :--- | :--- | :--- |
| **Milestone A1（服务端持久化队列与路由）** | Migration v13、`image-job.repo.ts`、备份校验、`image-job.ts` 共享 schema、`job-runner.ts`、持久化辅助抽离、`routes/image-jobs.ts`、`app.ts` 接入 | 服务端全量测试 + A1 新增测试全过，`typecheck` + `build` 通过 |
| **Milestone A2（前端全局 Store + 对话 CG 持久化对接）** | `api/image-jobs.ts`、`stores/image-jobs.store.ts`、`App.tsx` 恢复同步监听、改造 `IllustrationControls.tsx` | 前后端全量测试 + A2 单测全过，`typecheck` + `build` 通过 |
| **Milestone A3（全站弹窗异步化 + 全局任务浮层 + E2E）** | 改造 `ArtGeneratorModal.tsx`（可关窗后台跑、重开自动吸附结果）、TopBar 任务中心浮层、端到端实机验证 | 全部测试通过 + 浏览器刷新续传实测通过 |

### 6.2 自动化测试补充

1. **服务端测试（新建 `apps/server/src/__tests__/image-jobs.test.ts`）**：
   - 4 类任务（`chat_illustration`、`character_art`、`world_art`、`creator_art`）提交后立即返回 `202` 与 `queued`，并在后台异步流转完 `prompting` → `rendering` → `succeeded`、正式写入目标表并生成文件；
   - **客户端提前断开 HTTP 请求**（提交后不保持长连接 / 立即 abort 提交侧请求）时，服务端任务照常完成且成功落盘；
   - 全局并发上限（`maxConcurrent = 2`）与满队保护（`429 IMAGE_JOB_QUEUE_FULL`）；
   - 目标去重拦截（同一 `dedupe_key` 返回 `409 IMAGE_JOB_ACTIVE`）；
   - 显式 `POST /api/image-jobs/:id/cancel` 分别测试「排队中取消」与「生成中取消」均可中止上游且不残留孤儿文件、不记录错误诊断；
   - 生图完成前目标消息/角色被删除或 swipe 变更时，清理临时文件并正确标 `failed`；
   - 服务启动时 `markOrphanedFailed()` 将遗留活跃任务标为 `SERVER_RESTARTED`；
   - `TAVERN_MODE=cloud` 下 `player` 访问 `/api/image-jobs*` 被 `403 FORBIDDEN` 拦截；
   - 活跃生图任务运行期间调用 `POST /api/backup/restore` 返回 `409 RESTORE_BUSY`，且脱敏备份导出会清理 `image_jobs`。
2. **前端测试（`apps/web/src/__tests__/`）**：
   - `image-jobs.store.test.ts`：验证初始化/切回前台 `sync()`、仅在活跃时轮询（终态停表）、终态转场自动触发对应数据源刷新、收到 `409 IMAGE_JOB_ACTIVE` 自动吸附已有任务。

### 6.3 门禁与实机浏览器验收

```bash
npm run typecheck
npm test
npm run build
```

实机浏览器（`http://localhost:3001`）必测场景：
1. 在聊天消息点「画插画」提交后，**立刻按浏览器 F5 刷新页面**（或关闭标签页重开该对话）：刷新后原消息下方继续显示进度卡片，等待约 30 秒后自动刷新出完整 CG。
2. 在角色卡「AI 生图」点击「开始生图」后直接点「后台继续」关闭弹窗去聊天，通过 TopBar 胶囊查看后台绘制进度；完成后点击「去查看」打开角色抽屉能看到刚生成好的立绘，重开弹窗还能一键保存自动提取的视觉锚点。
3. 提交生图后在任务浮层点击「取消」，确认任务立即转为已取消且不报错误提示。
