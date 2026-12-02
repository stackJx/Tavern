# Tavern 对话体验与生图用户体验优化实施计划（面向 Codex）

> 本文档可直接交付 Codex 按里程碑顺序（M1 → M6）落地实施。严格延续现有工程约定：Node.js v24 内置 `node:sqlite` + `npm` workspaces（`packages/shared`、`apps/server`、`apps/web`）+ Hono + Zod v4 + React 19 + Radix UI + Zustand + `sharp` + Vitest；严禁引入 `better-sqlite3`、`pnpm`、`axios`、`window.confirm` / `window.alert` / `window.prompt`。

---

## 1. 文档定位、问题根因与工程约束

### 1.1 实测暴露的核心痛点

1. **生图配置门槛与报错黑盒**
   - [MediaSettings.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/MediaSettings.tsx#L46-L47) 的「默认生图模型」仅提供纯文本输入，留空默认填 `gpt-image-1`。实测接入 OpenAI 兼容聚合端点时，若服务端不支持 `gpt-image-1`（实际模型列表在 `GET /v1/models` 中），[fetchUpstream](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/providers/adapter.ts#L31-L42) 会直接 `cancel()` 并丢弃响应体，仅抛 `Provider returned HTTP 400`；[illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L101) 与 [art-render.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/art-render.ts#L64) 又将其统一包装为 `502 The provider did not return a valid image`，导致用户和 `/diagnostics` 均看不到具体原因。
2. **生图等待阻塞且预览闪黑**
   - [IllustrationControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/IllustrationControls.tsx#L28-L63) 将 `AbortController` 绑定在弹窗生命周期上，且缺少「提炼描述 → 生图」一键直出；用户每次点击「画插画」必须在弹窗内干等 30–40 秒，关窗即取消。
   - [ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx#L159-L163) 在生成返回 `201` 后立即切入 `<img>`，在 1.3–1.8 MB 图像解码完成前预览区会短暂闪黑；同时第 131 行「生图目标」`<Select>` 缺少 `<Field>` 标签。
3. **对话首字前无响应感、RP 高频操作偏深**
   - [chat.store.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/stores/chat.store.ts#L148-L151) 等到 SSE `start` 帧才清空草稿并将用户消息插入消息列表（实测首字 TTFB 平均 ~2.1s / P95 ~3.3s），发送后出现明显“点击无效错觉”。
   - [Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx#L81-L89) 左侧仅「续写」按钮，本轮节奏/篇幅速切、一次性 OOC 导演指令、卡词灵感、快捷包裹 `*动作*` 缺失；「精简重写 / 放慢一拍 / 展开细节」折叠在 [MessageBubble.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx#L112-L116) 二级菜单中。
4. **VN 剧场视觉割裂与长线画风/外貌漂移**
   - [VisualNovelStage.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx#L123-L126) 的 `.vn-portrait` 对无透明通道的实底立绘直接做原样叠加，在暗色 CG/场景背景上形成突兀矩形边界；缺少纯赏图隐藏 UI，分拍末尾主按钮默认「重看第 1 拍」而非直达输入。
   - [AppearancePanel.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/AppearancePanel.tsx#L83-L87) 背景模糊与暗度需点「保存外观」才生效，缺少实时调节反馈。
   - 角色头像/立绘/差分/CG 每次独立抽取设定生成提示词，缺乏固定视觉锚点（`visual_anchor`），跨图容易换脸换装。
   - [DiagnosticsView.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/diagnostics/DiagnosticsView.tsx#L518-L565) 性能明细表中 `P50 / P95 / 最大耗时` 的 `ms` 单位会折成两行。

### 1.2 工程铁律与零迁移原则

1. **零数据库迁移优先**：
   - 当前数据库 `schemaVersion` 为 `12`（[migrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/migrations.ts)）。本计划 **M1–M6 新增持久化字段全部落入既有 JSON 列**（`chats.visual_config_json`、`characters.extensions_json`、`characters.assets_json`），由 Zod `.default(...)` 向下兼容老数据，**无需新增 SQL migration**。
2. **双模式与云端玩家安全隔离（`TAVERN_MODE=local | cloud`）**：
   - `player` 角色不得触发自由文本提示词注入（如 `directorNote`），不得接收任何模型底层系统提示词或上游凭证/内部密钥细节；任何回传客户端或写入 `diagnostics` 的上游报错文本必须经由密钥脱敏。
   - 保持对 CharaCard v2 / v3 导入导出的完全兼容（`extensions` 与 `cardAssetSchema` 本身均为松散可扩展结构）。
3. **测试先行与逐阶段门禁**：
   - 推荐交付顺序：**Phase 0（M1 → M2 → M3）→ Phase 1（M4 → M5）→ Phase 2（M6）**。每个里程碑完成后必须独立通过：
     - `npm run typecheck`
     - `npm test`
     - `npm run build`

---

## 2. Phase 0（P0）：配置纠错、非阻塞生图与对话跟手度

### M1：生图模型自动拉取 + 上游报错透传 + 测试缩略图回显

#### M1.1 上游错误细节安全提取（`apps/server/src/core/providers/adapter.ts`）
- 扩展 `UpstreamError`：
  ```ts
  export class UpstreamError extends Error {
    constructor(readonly status?: number, readonly detail?: string) {
      super(status
        ? `Provider returned HTTP ${status}${detail ? `: ${detail}` : ''}`
        : 'Could not read the provider response');
    }
  }
  ```
- 修改 `fetchUpstream(fetcher, url, headers, signal, body)`：
  - 当 `!response.ok` 时，先以**有界流读取**（最多读取 `4096` 字节，防止上游异常返回超大页面或流式阻塞）并立即取消剩余流；
  - 尝试解析 JSON，按优先级提取 `parsed?.error?.message ?? parsed?.message ?? parsed?.detail`，若非 JSON 则退化为纯文本摘要；
  - 清洗为单行字符串（去控制字符、压缩空白、截断至 `<= 240` 字符），作为 `detail` 传入 `new UpstreamError(response.status, detail)`。
  - **注意兼容性**：检查既有用例中对 `UpstreamError` 或 `'Provider returned HTTP ...'` 的断言（用 `toContain` 或前缀匹配保持既有 LLM/embedding 测试通过）。

#### M1.2 生图模型发现（`apps/server/src/core/image-gen/index.ts`）
- 新增 `ImageModelOption` 类型与 `discoverImageModels(fetcher, provider, signal)`：
  ```ts
  export interface ImageModelOption {
    id: string;
    label?: string;
    isImage?: boolean;
  }
  ```
- 分厂商解析：
  - `openai_compatible`：请求 `GET ${endpoint(provider.base_url, 'v1', 'models', ['images/generations', 'models'])}`，使用 Bearer Auth；读取 JSON `data[]`，提取 `{ id, label: item.name || undefined, isImage: item.type === 'image' || IMAGE_MODEL_RE.test(id) }`，按 `isImage` 降序排序（确保像 `gpt-image-2.5-lite`、`novelai-v4.5`、`qwen-image-2.1` 等生图模型置顶，同时保留其余文本/视频模型可搜或标记）。
  - `gemini`：请求 `GET ${endpoint(provider.base_url, 'v1beta', 'models', ['models'])}`，使用 `x-goog-api-key`，筛选 `id` 或 `supportedGenerationMethods` 含生图/Imagen 能力的模型。
  - `comfyui`：请求 `GET ${comfyEndpoint(provider.base_url, 'object_info/CheckpointLoaderSimple')}`，读取 `CheckpointLoaderSimple.input.required.ckpt_name[0]` 数组映射为 `{ id: name, isImage: true }`。
- 复用 [boundedResponse](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/download.ts) 限制响应大小（如 `2 MB`），`AbortSignal.timeout(15_000)`，严禁重定向。

#### M1.3 生图接口错误分类透传、模型拉取路由与测试缩略图
- 新增共享 schema（[packages/shared/src/schemas/illustration.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/illustration.ts)）：
  - `imageProviderModelDiscoverySchema`：校验 `{ type, base_url, api_key?, provider_id? }`。
  - `imageModelOptionSchema`：`{ id, label?, isImage? }`。
- 新增辅助函数（可放在 `apps/server/src/routes/art-render.ts` 或 `apps/server/src/core/image-gen/index.ts` 供 `illustrations.ts` 与 `art-render.ts` 共用）：
  - `toImageUpstreamApiError(error: unknown, provider: Pick<ImageProvider, 'api_key'>)`：
    - 若本身是 `ApiError` 直接返回；
    - 读取并经 `redact` 脱敏 `UpstreamError.detail`；
    - 映射规则：
      - `status === 400 || status === 422` → `new ApiError(400, 'IMAGE_UPSTREAM_INVALID', detail ? `生图参数或模型被上游拒绝：${detail}` : '生图参数或模型不被上游支持')`
      - `status === 401 || status === 403` → `new ApiError(502, 'IMAGE_UPSTREAM_AUTH', detail ? `生图服务鉴权失败或额度不足：${detail}` : '生图服务鉴权失败或额度不足')`
      - `status === 404` → `new ApiError(502, 'IMAGE_UPSTREAM_NOT_FOUND', detail ? `生图接口地址或模型不存在：${detail}` : '生图接口地址或模型不存在')`
      - `status === 429` → `new ApiError(429, 'IMAGE_UPSTREAM_RATE_LIMIT', detail ? `生图服务请求过于频繁：${detail}` : '生图服务请求过于频繁，请稍后再试')`
      - 其它 → `new ApiError(502, 'IMAGE_UPSTREAM', detail ? `生图上游异常：${detail}` : 'The provider did not return a valid image')`
  - 诊断上下文同步增强：在 [illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L87-L99)、[illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L227-L241) 与 [art-render.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/art-render.ts#L50-L60) 记录事件时，附加 `context: { provider_type: provider.type, upstream_status: error instanceof UpstreamError ? error.status : undefined, upstream_message: detail ? redact(provider, detail) : undefined }`。
- 新增接口 `POST /api/image-providers/models`（在 [illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts) `imageProviderRoutes`）：
  - 若传入 `provider_id` 且前端未传新 `api_key`，在 `safeProviderUrl(base_url)` 与已存 `provider.base_url` `origin` 一致时复用数据库中已保存的 `api_key` 与 `extra_headers`（遵循 [providers.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/providers.ts) 的安全同源密钥复用规则）。
  - 返回 `{ models: ImageModelOption[] }`。
- 升级 `POST /api/image-providers/:id/test` 返回体：
  - 使用 `sharp(image.bytes).resize({ width: 256, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer()` 生成缩略图 Data URL（失败时仅省略 `previewDataUrl` 不影响测试结果），返回：
    `{ ok: true, format: image.ext, bytes: image.bytes.length, durationMs, previewDataUrl }`。

#### M1.4 前端模型下拉选择与测试回显（`apps/web`）
- [apps/web/src/api/illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/illustrations.ts)：
  - 新增 `discoverModels(input)`；
  - 更新 `testProvider` 返回类型 `{ ok: boolean; format: string; bytes: number; durationMs?: number; previewDataUrl?: string }`。
- [MediaSettings.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/MediaSettings.tsx)：
  - `ImageEditor` 内在 `默认生图模型 / Checkpoint 文件名` 字段旁增加「拉取模型」按钮，复用或对齐文本提供方的 [ModelPicker.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/providers/ModelPicker.tsx) 交互：展示可筛选模型列表（优先标识生图模型）同时始终支持手动输入任意模型 ID；
  - 当 `type !== 'comfyui'` 且 `default_model` 为空时展示提示文案（如「留空默认 `gpt-image-1`；如使用聚合服务建议先点右侧拉取模型确认模型名」）；
  - 在 `MediaSettings` 列表中保存最近一次 `testProvider` 结果（按 provider `id` 存组件 state），展示测试生成的小缩略图、格式、字节大小与耗时。

---

### M2：非阻塞后台生图 + 一键智能配图 + 预览防闪黑

#### M2.1 对话插画后台任务状态（新建 `apps/web/src/stores/illustration-jobs.store.ts`）
- 使用 Zustand 建立轻量后台生图任务队列，按 `key = `${chatId}:${messageId}:${swipeIndex}`` 管理：
  ```ts
  export interface IllustrationJob {
    key: string;
    chatId: string;
    messageId: string;
    swipeIndex: number;
    phase: 'prompt' | 'image';
    startedAt: number;
    controller: AbortController;
  }
  ```
- 提供动作：`startJob(params)`、`cancelJob(key)`。
- 关键流程：
  - 提交后立即写入 store 并脱离弹窗生命周期（卸载弹窗不再触发 `abort()`）；
  - 若启用「自动提炼画面并生图」且用户未手填 `prompt`：先置 `phase: 'prompt'` 调 `imageApi.prompt(...)`，成功后再切 `phase: 'image'` 调 `imageApi.create(...)`；
  - 结束后自动清理任务：若成功，调用 `useChat.getState().load(chatId)`（仅当用户仍在该会话或后台刷新详情）并弹出 `toast.success('剧情插画已生成')`；若非手动取消失败，弹出带具体原因的错误提示。

#### M2.2 聊天区 & VN 剧场非阻塞生图交互（[IllustrationControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/IllustrationControls.tsx)）
- 修改 `Generate` 弹窗：
  - 提供「智能一键生成（自动提炼画面并绘制）」与「手动调整提示词后生成」清晰入口；当对话模型可用且提示词留空时，点主按钮「生成插画」可直接后台串行执行提炼与生图，并**立即关闭弹窗**；
  - 保留「先预览/修改画面描述」按钮（在弹窗内执行 `imageApi.prompt` 填入文本框供精修）。
- 修改 `IllustrationControls` 展示：
  - 若当前消息存在活跃 `IllustrationJob`：
    - 在消息正文下方的 `.illustration-list` 渲染带流光动效的占位卡片，实时显示阶段文案（`① 正在提炼画面…` / `② 正在绘制插画…`）、已用秒数计时器及「取消」按钮；
    - 在 VN 剧场精简按钮区显示带旋转加载指示的状态按钮，支持悬停查看阶段与点击取消；
  - 新缩略图落盘出现时采用渐显过渡（`opacity` + 解码完成前保持骨架底）。

#### M2.3 通用生图弹窗表单补全与解码防闪黑（[ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx) & [ArtPreview.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtPreview.tsx)）
- 修复标签缺失：将 `ArtGeneratorModal.tsx` 第 131 行裸 `<Select label="生图目标" ... />` 包裹进 `<Field label="生图目标">{(id) => <Select id={id} ... />}</Field>`（第 133 行词条选择器同理补齐 `<Field label="词条">`）。
- 生成计时反馈：当 `status === 'image'` 时显示动态耗时计时（如 `正在生成图片（14s）…`，每 1s 刷新）。
- **彻底解决切换结果时的黑屏闪烁**：
  - 在 `ArtGeneratorModal` 右侧 `.art-preview`（以及 `ArtPreview.tsx` 的 `ArtThumbnail` / `ArtLightbox`）维护 `loadedSrc` 状态；
  - 当 `preview` 更新后 `loadedSrc !== preview` 时，同时渲染底层 `<img src={assetUrl(preview)} onLoad={() => setLoadedSrc(preview)} onError={() => setLoadedSrc(preview)} />` 与上层遮罩占位（骨架流光 + `图片已生成，正在加载预览…`），待浏览器完成图像解码触发 `onLoad` 后平滑隐藏遮罩，避免 1.3–1.8 MB 图像解码期间露黑底。

---

### M3：对话乐观发送 + 首字前阶段提示 + Composer RP 快捷条

#### M3.1 协议与服务端接口（`packages/shared` & `apps/server`）
- 修改 [packages/shared/src/schemas/chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts#L168-L173)：
  - 为 `streamRequestSchema` 的 `mode: 'send'` 分支新增可选字段 `directorNote: z.string().trim().max(500).optional()`；
  - 新增 `replySuggestionsResponseSchema = z.object({ suggestions: z.array(z.string().trim().min(1).max(200)).max(3) })`。
- 修改 [apps/server/src/routes/chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts)（以及 `prompt-builder` 调用处）：
  - **临时导演指令（OOC）处理**：当 `mode === 'send'` 携带 `directorNote` 时，**仅在当前这 1 轮组装上下文的 Depth 0（post-history 末尾）以临时系统条目注入**，不写入数据库消息记录、不污染历史上下文；
  - **安全校验**：若运行于 `cloud` 模式且当前用户为 `player`（非本地/管理员或只读发布角色访问者），禁止使用 `directorNote`（返回 `403 FORBIDDEN` 或忽略，推荐明确校验拦截并在测试验证）。
  - **新增 `POST /api/chats/:id/suggestions`**：
    - 读取最近 4 条有效对话（经 `cleanForSpeech` / 去 `<tavern_state>` 清洗）、角色公开名称与用户人设名称，调用 [generateDraft](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/ai-assist/index.ts)（`20s` 超时）输出 3 条短行动/台词建议（分别对应「推进试探 / 情绪回应 / 换个视角」），严格不暴露角色隐藏提示词或系统指令，本地与云端 `player` 均可调用。

#### M3.2 前端乐观发送与阶段状态（[apps/web/src/stores/chat.store.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/stores/chat.store.ts)）
- 扩展 `Generation` 接口：
  ```ts
  interface Generation {
    id: string;
    controller: AbortController;
    assistantId?: string;
    phase: 'preparing' | 'thinking' | 'streaming';
  }
  ```
- 修改 `generate(id, input)`：
  - 当 `input.mode === 'send'` 时，在发网络请求前**同步执行乐观更新**：
    - 保存一份 `rollbackDraft = input.content`；
    - 构造 `__optimistic_user__`（用户消息）与 `__optimistic_assistant__`（空助手占位消息），立即写入 `detail.messages`，并清空 `drafts[id]`；
    - `generation` 置为 `{ id, controller, assistantId: '__optimistic_assistant__', phase: 'preparing' }`；
  - 当 SSE 收到 `start` 事件：将临时 ID 平滑替换为服务端返回的 `userMessageId` / `assistantMessageId`（保持 React key 过渡平滑或直接原地替换 ID 与字段）；
  - 当收到 `reasoning` 帧：将 `phase` 更新为 `'thinking'`；收到首个 `delta` 帧：更新为 `'streaming'`；
  - 若请求在 `start` 之前抛出异常或中断：移除乐观插入的两条临时消息，将 `rollbackDraft` 恢复到 `drafts[id]`（仅在当前草稿仍为空时恢复，避免覆盖用户新输入），并弹出错误提示。
- [MessageBubble.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx#L82)：
  - 当 `flowing && !displayContent` 时，根据 `generation.phase` 与 `reasoning` 状态展示清晰的阶段胶囊与跳动光标：`正在整理上下文与回忆…` → `正在构思与推理…` → `等待模型首字…`。

#### M3.3 Composer RP 快捷条与编辑辅助（[Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx)）
- 在 `.composer-left`（紧邻现有「续写」按钮）新增轻量 RP 工具条：
  1. **本轮节奏/篇幅速切胶囊**：显示当前设置缩写（如 `一拍 · 适中`），点击展开浮层，内含紧凑 `推进节奏` 与 `回复篇幅` 单选组，复用 `useChat().patch(chat.id, { pacing_config: ... })` 即时保存。
  2. **本轮 OOC 导演指令开关**（`!player` 时显示）：点击在输入框上方展开单行轻量条（Placeholder：`仅本轮生效的导演提示，例如“让他注意到桌上的旧怀表”，发完自动清空`），发送时随 `directorNote` 传递并在发送后自动清空及收起。
  3. **灵感建议按钮（`灵感`）**：点击调用 `chatsApi.suggestions(chat.id)`，在输入区上方展示 3 个可点击胶囊，点击后将建议追加/填入草稿并聚焦输入框（不自动发送，允许用户修改后再发）。
- **快捷格式包裹**：在 `Textarea` 的 `onKeyDown` 中监听 `*`、`"`、`「`：当 `selectionStart !== selectionEnd`（有选中文字）且非输入法组合态时，自动用成对符号（`*选区*`、`「选区」`、`“选区”`）包裹选区并保留光标位置。

### 2.5 Phase 0 Review 修补项（M3.5，与 Phase 1 一并完成）

- **R1. `PreviewImage` 解码兜底与遮罩文案修正**（[ArtPreview.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtPreview.tsx#L15-L24)）：
  - `onLoad` 中调用 `currentTarget.decode()` 若被浏览器 reject（如部分动图/特殊编码），检查 `currentTarget.naturalWidth > 0 ? setLoadedSrc(src) : setFailedSrc(src)`，避免图像已成功加载却误显示「图片加载失败」；
  - 非缩略图加载遮罩文案从 `图片已生成，正在加载预览…` 改为通用的 `正在加载预览…`（因为 `ArtLightbox` 查看历史旧图也复用该组件）。
- **R2. `ArtGeneratorModal` 生图期预览提示收拢**（[ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx#L165-L171)）：
  - 首次生图期间将 `正在生成图片（${elapsed}s）…` 放回 `.art-placeholder` 框内居中展示；
  - 已有 `preview` 点击「再生成一张」时，在 `.art-preview` 上叠加半透明加载蒙层显示计时（`正在生成新图片（${elapsed}s）…`），避免旧图静默不变、计时文字孤立出现在框外。
- **R3. `Composer` 灵感按钮并发与收起优化**（[Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx#L45-L120)）：
  - `ready` 不再受 `!suggestionAction.busy` 限制：请求灵感期间用户仍可随时发送自己写好的消息（调用 `send()` 时顺手 `suggestAbort.current?.abort()` 中止未完成的灵感请求）；
  - `.composer-suggestions` 增加一个显式的关闭按钮（`×` / 收起），不采用建议时可手动关闭。
- **R4. 修复 macOS `compression.ts` 缓存目录软链误判导致 5 条测试失败**（[compression.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/compression.ts#L39-L42)）：
  - 现状 `await realpath(directory) !== resolve(directory)` 在 macOS 上会因 `os.tmpdir()`（`/var/folders/...` → `/private/var/folders/...`）系统父路径为软链而抛出 `'Invalid image cache directory'`，导致 `image-compression.test.ts` 与 `image-compression-routes.test.ts` 共 5 条用例失败；
  - 改为仅检查缓存目录自身（及其相对受控层级）是否为软链（例如 `!(await lstat(directory)).isSymbolicLink()` 且目录真实解析后位于同一受控缓存根内），既保持防目录穿越/软链替换的安全性，又兼容 macOS 系统 `/var -> /private/var` 软链。

---

## 3. Phase 1（P1）：VN 质感融合、外观实时调节与长线防换脸

### M4：VN 立绘透明通道检测与融合框 + 纯赏图模式 + 分拍末直达输入

#### M4.1 立绘透明通道检测与展示模式协议
- 修改 [packages/shared/src/schemas/chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts#L80-L90)：
  - `visualConfigSchema` 新增：
    `portrait_frame: z.enum(['auto', 'none', 'soft', 'card']).default('auto')`。
- 修改 [apps/server/src/routes/character-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/character-art.ts#L64-L66)：
  - 保存 `portrait` / `expression` 资源时，通过 `sharp(image.bytes).metadata()`（可配合小范围边缘 alpha 像素采样判定真实透明度，因为部分模型输出 RGBA PNG 但 alpha 全为 255），将 `has_alpha: boolean` 写入 `assets[]` 条目（[character.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/character.ts#L24-L29) 中 `cardAssetSchema` 为 `z.looseObject`，天然支持该扩展字段）。
- 可选增强：提供读取现有立绘文件元数据的兼容兜底，或前端对未标记 `has_alpha` 的资源（例如历史上生成的 AI 实底立绘）在 `portrait_frame === 'auto'` 时按约定默认走融合样式（透明 PNG/GIF 走无框，AI 生成的无标记实底图走 `soft` 融合）。

#### M4.2 VN 剧场立绘融合、纯赏图隐藏 UI 与分拍末直达输入（[VisualNovelStage.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx) & [index.css](file:///Users/stackbug/Desktop/Tavern/apps/web/src/styles/index.css)）
- **立绘融合样式**：
  - 在 `chat-visuals.ts` 的 `PortraitItem` 中透传 `hasAlpha?: boolean`；
  - `VisualNovelStage` 与 `ChatView`（侧边/叠加立绘）根据 `visual_config.portrait_frame` 计算样式类：
    - `none`（或 `auto` 且确认含透明通道）：维持纯透底展示；
    - `soft`（或 `auto` 且实底/未带 alpha 标记的立绘）：添加 `.vn-portrait-soft`——圆角顶边、柔和半透明边框投影、底部线性遮罩渐隐融入对话框边缘（`mask-image: linear-gradient(to bottom, #000 78%, transparent 100%)`），消除硬矩形块割裂感；
    - `card`：显式展示带磨砂暗底卡片框。
  - 在 [AppearancePanel.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/AppearancePanel.tsx#L71-L79) 增加「立绘融合边框」选择器（`自动适配 / 无边框透明 / 柔光羽化 / 角色立绘卡`）。
- **纯赏图（隐藏界面）模式**：
  - 在 `VisualNovelStage` 动作栏增加「隐藏界面」按钮（图标 `EyeOff` / `Maximize2`），并绑定全局 `H` 键切换（输入控件、对话框打开时不触发）与 `Escape` 退出隐藏；
  - 隐藏期间隐去 `.vn-dialogue`、`.vn-corner` 与下方 `Composer`，仅保留全幅 CG/背景、立绘与右下角半透明「点击任意处或按 H 恢复对话」轻提示。
- **分拍末尾直达输入**：
  - 当 `pagingActive && isLastBeat` 时，主按钮由「重看第 1 拍」调整为「去回复」（点击聚焦下方 `.composer-input`），同时保留次要幽灵按钮「重看第 1 拍」，贴合阅读后立刻接戏的自然流。
- **VN 剧场模式支持显示顶部状态栏（HUD）**（[VisualNovelStage.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx) & [index.css](file:///Users/stackbug/Desktop/Tavern/apps/web/src/styles/index.css)）：
  - 当 `stateEnabled(chat.character.state_config, chat.state_enabled) && chat.character.state_config.hud_position === 'top'` 且未处于「隐藏界面」纯赏图态时，在 `.vn-scene` 顶部紧凑挂载 `<StateHudPanel chat={chat} />`（支持半透明磨砂条或默认折叠摘要，避免遮挡立绘主体和对话框）。

---

### M5：角色视觉锚点（防换脸）+ 外观实时预览 + 快捷重写/抽卡 + 滚动锁与诊断表修复

#### M5.1 角色固定外观锚点（`tavern_visual_anchor`）
- 数据约定：读取/写入 `character.extensions.tavern_visual_anchor`（字符串，建议英文外观 tag，上限 `600` 字符）。
- 提示词注入：
  - [character-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/character-art.ts#L47-L54)：当 `card.extensions?.tavern_visual_anchor` 非空时，将其经 `cleanVisualText` + `redactArtText` 清洗后作为高优先级 `visual_anchor` 字段传给 `refineArtPrompt`，在 `instructions` 中明确要求模型逐字保留核心发色/瞳色/服饰/特征锚点（同时仍执行脱敏，且严格不把任何设定指令误当作可执行 prompt）。
  - [illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L140-L147)：在对话 `illustrate/prompt` 中同样附带出场角色 `card?.extensions?.tavern_visual_anchor`，确保剧情 CG 与立绘人物外形一致。
- 前端管理（[CharacterArtTab.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/characters/CharacterArtTab.tsx) & [ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx)）：
  - 在 `CharacterArtTab` 顶部提供可折叠的「固定外观锚点（防跨图换脸）」输入框与保存按钮（调用 `charactersApi.update(card.id, { extensions: { ...card.extensions, tavern_visual_anchor } })`）；
  - 在 `ArtGeneratorModal` 生成角色头像或主立绘成功后，提供一键「将此次人物特征存为外观锚点」按钮（前端截留本次英文提示词或调保存写入 `tavern_visual_anchor`）。

#### M5.2 外观面板实时预览与防抖保存（[AppearancePanel.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/AppearancePanel.tsx)）
- 拖动「背景模糊（0–24）」「遮罩暗度（10–95%）」，或切换「聊天背景 / 桌面立绘 / 立绘素材 / 立绘边框 / 自动切换表情」时：
  - 立即通过前端 store（如 `useChat.getState().previewVisual(chat.id, fields)` 或本地派生覆盖）实时刷新 `.chat-visual-background` 与立绘显示，做到**所见即所得**；
  - 滑块使用 `300ms` 防抖自动调用 `patch(chat.id, { visual_config })` 持久化，切换类选项即时持久化，去掉冗长的「保存外观」手动按钮（若需防并发与生成锁冲突，在 `generation` 进行时对持久化和界面同样做好禁用或队列保护）。

#### M5.3 快捷重写前置、抽卡快捷键、滚动锁稳定性与诊断表排版
- **最新消息快捷重写与偏长提示**（[MessageBubble.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx)）：
  - 对最后一条助手消息，在原有「再刷一版」旁增加紧凑触发器（或分段按钮菜单）快速直达 `精简重写` / `放慢一拍` / `展开细节`；
  - 当最新一条助手消息 `message.metadata.trimmed === true` 或纯正文长度 `> 900` 字且未生成时，在消息底部轻量显示提示芯片「觉得太长或跳步？一键精简重写」，降低长文滚雪球效应。
- **抽卡（Swipe）键盘快捷键**：
  - 在非剧场常规聊天视图（`!detail.visual_config.vn_mode`），当焦点不在 `INPUT / TEXTAREA / SELECT / contentEditable` 且无弹窗开启时，支持按 `ArrowLeft` / `ArrowRight` 快速切换最后一条助手消息的抽卡版本（有多个 swipe 且非流式生成中时生效）。
- **消息流自动滚底稳定性**（[ChatView.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/ChatView.tsx#L53-L78)）：
  - 在 `Transcript` 中区分「用户主动上滑离开底部（`wheel` 向上 / `touchmove` / 滚动条回拉）」与「异步图片解码导致 `scrollHeight` 增高」，并在缩略图加载完成时若用户原本处于底锚状态（`anchor.current === true`）自动维持底端贴合，防止生成图片后页面跳动或被意外判为脱锁。
- **诊断明细表 `ms` 单位防折行**（[DiagnosticsView.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/diagnostics/DiagnosticsView.tsx#L555-L590) & [index.css](file:///Users/stackbug/Desktop/Tavern/apps/web/src/styles/index.css)）：
  - 为 `接口与流性能明细` 表格中 `调用量 / 错误率 / P50 / P95 / 最大耗时` 数据列添加 `white-space: nowrap` 和右对齐数字等宽风格，修复截图实测中的 `8605\nms` 两行折行问题；第一列路由名设置合理最大宽度与断词。
- **会话抽屉状态栏（HUD）未启用时提供入口引导**（[ContextDrawer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/layout/ContextDrawer.tsx#L90-L97)）：
  - 当前角色卡尚未开启状态栏（`!player && !stateEnabled(stateConfig, null)`）时，不再整块隐藏状态栏区域，而是展示紧凑的「状态栏（未开启）」折叠项：说明状态栏需在角色卡内启用模板（恋爱养成 / 奇幻 RPG / 悬疑推理）或自定义沙箱，并提供「去角色卡开启」快捷按钮（点击直接跳转至对应角色编辑/打开角色详情抽屉的 `状态栏` 标签页）。

---

## 4. Phase 2（P2）：抽卡对比、灯箱改图与对话×视觉深度联动

### M6：候选画廊、灯箱微调与场景/表情自动协议

1. **头像/封面多图历史对比（[ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx)）**
   - 在单次打开弹窗内保留最近 3–5 次生成结果缩略条，允许对比回看（或对头像/封面增加「仅预览对比，点击应用再覆盖」可选模式），减少“再抽一张把满意的旧图直接覆盖掉”的挫败感。
2. **插画灯箱「一句话微调重画」（[IllustrationControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/IllustrationControls.tsx) & [illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts)）**
   - 在 `剧情插画` 灯箱内：
     - 补充「复制提示词」与「下载原图（`?original=1`）」快捷操作；
     - 增加单行输入「一句话微调（例如：改成雨夜、镜头拉近）」→ 调用 `illustrate/prompt`（传入可选 `basePrompt` 与 `refineInstruction`）结合当前消息画面定向改写英文提示词后直接进入后台重画。
3. **世界书场景命中自动切换背景**
   - 在 `visualConfigSchema` 新增 `auto_scene_background: z.boolean().default(false)`。
   - 在 `chats.ts` 一轮对话完成时，检查本轮激活的世界书词条是否绑定了世界美术图（`lorebook_entries` 关联的 `entry-*` 资源路径）；若存在最高优先级命中词条配图且开启开关，将其路径附带在 SSE `done` 元数据或自动更新会话 `background_path`（非 `player` 模式下直接持久化，或仅触发前端会话视觉平滑淡入切换）。
4. **常用表情差分一键批量补全与轻量表情标签协议**
   - 在 [CharacterArtTab.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/characters/CharacterArtTab.tsx) 增加「批量生成常用表情（微笑 / 严肃 / 惊讶 / 羞赧）」引导按钮（按串行队列逐张生成并展示总进度，继承角色 `tavern_visual_anchor` 保持画风五官一致）。
   - 当会话开启 `visual_config.auto_expression` 且角色存在至少 1 张 `emotion` 资源时，在 Depth 0 注入轻量协议提示可选表情标签列表（如 `[微笑]`/`[严肃]`），并在 [chat-visuals.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/chat-visuals.ts#L50-L61) `displayPath` 渲染层提供清洗或角标化处理，让正文中无需残留生硬方括号即可驱动立绘动态切换。

---

## 5. 测试与验收标准（Codex 自检清单）

### 5.1 自动化测试补充

1. **服务端测试（`apps/server/src/__tests__/`）**
   - `illustration-and-ambience.test.ts`：
     - 模拟上游生图返回 `400 {"error":{"message":"不支持的模型：gpt-image-1"}}`、`401`、`429`，验证 `POST /api/image-providers/:id/test`、`POST .../illustrate` 透传具体中文分级错误、正确脱敏 API Key，且写入 `diagnostics.jsonl` 的 `context.upstream_message`；
     - 验证 `POST /api/image-providers/models` 对 `openai_compatible`（生图模型优先排序）、`comfyui`（读取 Checkpoint）、同源复用存储 Key 与跨源拒绝复用 Key 的行为；
     - 验证 `POST /api/image-providers/:id/test` 成功返回 `durationMs` 与合法 `data:image/webp;base64,` 缩略图；
     - 验证 `POST .../illustrate/prompt` 自动包含角色 `extensions.tavern_visual_anchor`。
   - `management-art-routes.test.ts`：
     - 验证保存带透明通道与不带透明通道的 PNG 立绘时，写入 `CardAsset` 的 `has_alpha` 布尔值准确；
     - 验证 `buildCharacterArtPrompt` 正确注入 `tavern_visual_anchor`。
   - `providers-and-chat.test.ts`：
     - 验证 `mode: 'send'` 传入 `directorNote` 时仅在本轮 Depth 0 注入且不入库；在 `TAVERN_MODE=cloud` + `player` 角色下调用会被拒绝；
     - 验证 `POST /api/chats/:id/suggestions` 返回 `<= 3` 条合法建议且不泄露受保护角色内部系统提示词。

2. **前端测试（`apps/web/src/__tests__/`）**
   - `illustration-jobs.test.ts`：验证后台生图任务在切走或弹窗卸载后不被 abort、可手动取消、阶段切换正常；
   - `chat-optimistic.test.ts`：验证发送消息乐观上屏清空草稿，失败回滚时恢复原草稿；
   - `vn-stage.test.ts`：验证 `H` 键与按钮切换纯赏图隐藏 UI、非透明立绘自动附加 `.vn-portrait-soft` 类名、分拍末尾展示「去回复」聚焦按钮，以及开启 `hud_position === 'top'` 时正常挂载状态栏且纯赏图模式下隐藏。

3. **Phase 0 Review 修补与 macOS 兼容验证**
   - `apps/server/src/__tests__/image-compression.test.ts` 与 `image-compression-routes.test.ts` 在 macOS（`/var` 软链到 `/private/var`）下全量通过，保证 `npm test` 双端 100% 绿灯；
   - `PreviewImage`、`ArtGeneratorModal`、`Composer`（R1–R3）在界面与单测中行为符合预期。

### 5.2 构建与全量回归验证命令

```bash
npm run typecheck
npm test
npm run build
```

### 5.3 本地实机浏览器验证清单（基于 `http://localhost:3001`）

1. `/media`：添加 `openai_compatible` 生图服务，点击「拉取模型」能列出上游模型并点选；故意填错误模型名点「测试生图」能看到具体上游拒绝原因；填正确模型名测试通过后页面显示测试缩略图与耗时。
2. 角色库与世界书「AI 生图」：表单所有下拉框均有标签；首次/再次生图期间预览区有框内计时蒙层，生成大体积图片返回成功时平滑过渡无黑屏闪动；角色抽屉支持填写/保存「固定外观锚点」。
3. 对话视图：发消息立即上屏并显示阶段状态；Composer 可快速调整本轮节奏/篇幅、展开「本轮导演指令」、点击「灵感」填入或关闭建议（等待灵感时仍可直接发消息）；点击消息「画插画」选择一键生成并关闭弹窗后，可在当前消息卡片看实时耗时并继续发消息或切页，完成后缩略图自动出现。
4. VN 剧场、HUD 与外观面板：未开启 HUD 时右侧会话抽屉可见角色卡引导入口，开启并设为顶部后在 VN 剧场模式也能正常展示；拖动模糊/暗度滑块画面实时变化并自动保存；实底立绘自动呈现融合边缘；按 `H` 进入/退出纯赏图模式；分拍阅读到达最后一拍可一键直达输入框。
5. `/diagnostics`：「接口与流性能明细」表中所有 `ms` 数值单行对齐不折行；`0` 控制台未捕获报错。
