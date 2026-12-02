# Scene Director（转场与剧情引导面板）实施计划

> **前置基准**：基于 `main` 最新提交 `df7befd`（已包含草稿润色、异步生图任务、剧情树分支、云端玩家隔离与视觉小说剧场）。
> **核心目标**：将当前聊天输入区仅限本地/管理员使用的单行 `directorNote`，升级为支持 **切时间 / 切场景 / 引导对方 / 突发事件** 四类能力的「剧情导演面板（Scene Director）」，既支持**不发用户消息直接演这一幕**，也支持**附带用户草稿一起发送**；并在云端游玩模式下以**服务端安全预设白名单**向玩家开放，零数据库迁移。

---

## 一、背景与设计原则

### 1.1 当前缺口
1. 现有输入区（[Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx#L156-L160)、[Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx#L241-L243)）只有 `!player` 可见的单行输入框 `directorNote`，必须附带在 `mode: 'send'` 的用户消息中才能触发（[chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L689-L691)、[chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L740)）。
2. 玩家想让 AI 主动打破沉默、推进一步动作，或想“切时间 / 切地点 / 触发突发事件”时，往往不想由自己（Persona）先说一段话。
3. 场景或时间切换目前无法在对话流里留下干净的“幕间分隔条”，回看上下文或切分支时缺少视觉锚点。

### 1.2 核心设计原则
1. **零数据库迁移**：保持当前 `schemaVersion = 13` 不变。直接复用 `messages` 表已支持的 `role = 'system'`（[common.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/common.ts)）与 `metadata_json`，将可选的幕间分隔条持久化为对话树上的 `role: 'system'` 节点，天然兼容分支切换、分叉克隆、上下文记忆压缩与聊天导出。
2. **双触发方式 + 四类导演指令**：
   - **独立触发「直接演这一幕」（`mode: 'scene_cue'`）**：无需用户输入消息即可直接驱动角色回应；不清空输入框里尚未发送的用户草稿。
   - **组合触发「随消息附带 / 暂存附带」（`mode: 'send'` + `sceneCue`）**：用户发送自己的发言时同时生效，先落盘可选幕间条，再落盘用户消息并生成角色回应。
3. **跨模型/跨格式严格兼容**：显式处理 OpenAI / Anthropic / Gemini 对对话流中 `role: 'system'` 节点及结尾非 `user` 回合的差异（见第三节 3.3）。
4. **双模式安全边界（Local vs Cloud）**：
   - **本地模式 & 云端管理员**：可使用安全预设、纯自定义文案，或“预设 + 补充细节”。
   - **云端玩家（`player`）**：开放导演面板并支持**仅限服务端白名单的安全预设（`presetId`）**；任何自定义文本/地点/氛围字段或旧版 `directorNote` 一律返回 `403 FORBIDDEN`，严防提示词注入与越狱；同时避免白名单预设文案误触发防泄密护盾（[context.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/context.ts#L16-L18)）。
5. **向后兼容与技术栈约束**：
   - 保留 `mode: 'send'` 的现有 `directorNote` 字段，确保现有测试（[providers-and-chat.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/providers-and-chat.test.ts#L184)、[cloud.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/cloud.test.ts#L77)）100% 继续通过。
   - 严格遵循项目规范：Node.js `node:sqlite`、npm workspaces、Hono、Zod v4、React 19、Radix UI、Zustand、Vitest；禁止使用 `window.confirm` / `window.alert` / `window.prompt`。

---

## 二、共享契约与白名单预设（`packages/shared`）

### 2.1 新建预设常量模块 `` `packages/shared/src/constants/scene-cues.ts` ``
在 [packages/shared/src/index.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/index.ts#L1-L26) 中导出该文件，定义前后端与服务端安全校验共用的唯一预设来源（Single Source of Truth）。

1. **四大分类元信息 `SCENE_CUE_TYPE_META`**：
   - `time_skip`（`label: '切时间'`，`defaultRecordInHistory: true`）
   - `scene_change`（`label: '切场景'`，`defaultRecordInHistory: true`）
   - `character_prompt`（`label: '引导对方'`，`defaultRecordInHistory: false` — 默认作为 Depth 0 静默导演指令，不插幕间条，可手动勾选保留）
   - `event`（`label: '突发事件'`，`defaultRecordInHistory: true`）

2. **安全预设表 `SCENE_CUE_PRESETS`**（每项包含 `{ id, type, label, summary, directive, playerSafe: true }`）：
   - `time_skip`（6 项）：
     - `time_moment_later`：片刻之后
     - `time_dusk`：黄昏降临
     - `time_nightfall`：夜幕降临
     - `time_next_morning`：次日清晨
     - `time_next_evening`：次日傍晚
     - `time_few_days_later`：数日之后
   - `scene_change`（4 项）：
     - `scene_quiet_indoors`：转场至安静的室内
     - `scene_rainy_street`：转场至雨夜街头
     - `scene_breezy_outdoors`：转场至微风拂过的户外
     - `scene_next_destination`：启程前往下一处地点
   - `character_prompt`（5 项）：
     - `char_break_silence`：主动打破沉默
     - `char_show_hesitation`：流露一丝犹豫或动摇
     - `char_slip_hidden_detail`：无意间提起刚才隐瞒的细节
     - `char_ask_user`：主动向主角发问并推进互动
     - `char_take_initiative`：率先做出一个具体行动
   - `event`（4 项）：
     - `event_sudden_rain`：窗外骤然下起大雨
     - `event_urgent_knock`：门外响起一阵急促的敲门声
     - `event_lights_dim`：周围灯光忽然暗了下来
     - `event_unexpected_message`：收到一条意料之外的消息

3. **辅助导出**：
   - `SCENE_CUE_PRESET_IDS`（供 Zod enum 使用的元组）
   - `findSceneCuePreset(id)`、`presetsForSceneCueType(type)`

### 2.2 扩展聊天 Schema（[packages/shared/src/schemas/chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts#L169-L245)）
1. **新增输入与元数据 Schema**：
   - `sceneCueTypeSchema = z.enum(['time_skip', 'scene_change', 'character_prompt', 'event'])`
   - `sceneCuePresetIdSchema = z.enum(SCENE_CUE_PRESET_IDS)`
   - `sceneCueInputSchema`：
     ```ts
     z.object({
       type: sceneCueTypeSchema,
       presetId: sceneCuePresetIdSchema.optional(),
       text: z.string().trim().max(300).optional(),
       location: z.string().trim().max(120).optional(),
       atmosphere: z.string().trim().max(120).optional(),
       recordInHistory: z.boolean().optional(),
     }).strict().superRefine(...)
     ```
     - 校验 `presetId`、`text`、`location`、`atmosphere` 至少一项非空；若传了 `presetId`，校验其所属 `type` 与 `input.type` 一致。
   - `sceneCueMetaSchema`（存入 `message.metadata.sceneCue`）：
     ```ts
     z.object({
       type: sceneCueTypeSchema,
       presetId: sceneCuePresetIdSchema.optional(),
       label: z.string().trim().min(1).max(32),
       summary: z.string().trim().min(1).max(240),
       targetSpeakerName: z.string().trim().max(120).optional(),
     })
     ```
   - 导出 `parseSceneCueMeta(metadata: Record<string, unknown>)` 安全解析工具供前后端及导出逻辑复用。
2. **扩展 `streamRequestSchema`（[chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts#L169-L175)）**：
   - `mode: 'send'` 增加可选字段 `sceneCue: sceneCueInputSchema.optional()`，与现有 `directorNote` 并存。
   - 新增分支：
     ```ts
     z.object({
       mode: z.literal('scene_cue'),
       sceneCue: sceneCueInputSchema,
       parentMessageId: idSchema.nullable().optional(),
       speakerCharacterId: idSchema.optional(),
     })
     ```
3. **扩展 `ChatSseEvents['start']`（[chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts#L238-L244)）**：
   - 增加可选字段 `cueMessage?: Message`，用于在启用幕间记录时向前端实时同步已入库的 `system` 分隔条。

---

## 三、服务端核心引擎、安全隔离与路由集成（`apps/server`）

### 3.1 新建纯解析引擎 `` `apps/server/src/core/prompt/scene-cue.ts` ``
通过 [apps/server/src/core/prompt/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/index.ts#L1-L4) 导出。提供纯函数 `resolveSceneCue(input: SceneCueInput, options: { isPlayer: boolean; targetSpeakerName?: string })`：

1. **云端玩家白名单校验**：
   - 当 `options.isPlayer === true` 时：
     - 必须存在有效且 `preset.type === input.type`、`preset.playerSafe === true` 的 `presetId`。
     - 若 `text`、`location`、`atmosphere` 任一字段非空，抛出 `ApiError(403, 'FORBIDDEN', 'Custom director instructions require administrator access')`。
     - `summary`、`dividerContent`、`directive`、`loreText` **完全由服务端预设字典生成**，不拼接任何客户端文本。
2. **本地 / 管理员组装**：
   - 支持单选预设、纯自定义字段（如 `location` + `atmosphere` 或 `text`），或预设 + 自定义补充。
   - 若同时提供 `location` 与 `atmosphere`，组合为可读摘要（如 `港口旧码头 · 细雨微雾`）。
3. **输出结构 `ResolvedSceneCue`**：
   - `meta: SceneCueMeta`（写入 `message.metadata.sceneCue`）
   - `recordInHistory: boolean`（`input.recordInHistory ?? SCENE_CUE_TYPE_META[input.type].defaultRecordInHistory`）
   - `dividerContent: string`（如 `【切时间】次日清晨`、`【切场景】港口旧码头 · 细雨微雾`、`【引导 · 艾琳】主动打破沉默`、`【突发事件】窗外骤然下起大雨`）
   - `loreText: string`（喂入世界书匹配引擎，确保切场景/突发事件立刻触发相关词条）
   - `directive: string`（仅本轮 Depth 0 导演提示词，按 4 种 `type` 分别约束 AI：自然承接时间推移/新场景环境/突发事件/或做出被引导的反应，并遵守防代演 `Persona` 原则；若群聊指定了 `targetSpeakerName`，明确点明执行角色）

### 3.2 Prompt 组装增强（[apps/server/src/core/prompt/assembler.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/assembler.ts#L12-L55)）
1. 在 `AssemblyInput` 新增可选字段 `extraLoreText?: string`。
2. 在第 50 行调用 `matchLorebooks(...)` 时传入：
   ```ts
   const loreMessages = input.extraLoreText?.trim() ? [...history, input.extraLoreText] : history;
   const loreTrace = matchLorebooks(lorebooks, loreMessages, counter);
   ```
   保证即使 `recordInHistory === false`（静默引导）或当前是 `scene_cue` 首轮，也能命中场景词、事件词对应的世界书设定。
3. 保留第 154 行 `source: 'director_note'` 的 Depth 0 注入格式；当 `mode: 'send'` 同时存在 `resolvedCue` 和 `directorNote` 时按顺序合并为一条 `directorNote` 注入。

### 3.3 Provider 协议适配（Anthropic / Gemini / OpenAI 兼容 — 关键）
目前 [adapter.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/providers/adapter.ts#L135-L150) 中的 `normalizeTurns()`（被 [anthropic.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/providers/anthropic.ts#L30) 与 [gemini.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/providers/gemini.ts#L41) 使用）会把所有 `role === 'system'` 消息抽取到顶层 `systemInstruction`。若不处理，已落盘的历史场景分隔条会失去时间顺序；且当 `mode: 'scene_cue'` 接在 `assistant` 消息之后触发时，部分上游（Anthropic / Gemini）不支持以 `assistant` 结尾的 `turns` 数组。

在 [apps/server/src/routes/chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L730-L784) 的 `prepareReply()` 中构建 `upstreamMessages` 时统一处理：
1. 若 `provider.type === 'anthropic' || provider.type === 'gemini'`，将 `preview.messages` 中 `source === 'history' && role === 'system'` 的历史幕间分隔条转换为 `{ role: 'user', content: '[场景转场] ' + content }`，确保它们严格留在时间线原地进入 `turns[]`。
2. 当请求为 `mode: 'scene_cue'` 时，检查 `upstreamMessages` 中最后一条非 `system` 消息：若不是 `role === 'user'`（例如开场白后直接切时间、或角色刚回复完触发静默引导），在 `director_note` 之前（或非 OpenAI `turns` 末尾）追加一条**仅本轮发给模型、不落库**的引导回合：
   `{ role: 'user', content: '[导演指令触发] 请承接上文并严格按本轮导演指令直接演出下一段回应。' }`。
   该消息不会写入数据库，也不会污染对话历史。

### 3.4 路由与流式主流程（[apps/server/src/routes/chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L189-L220), [chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L632-L1030)）
1. **群聊说话人校验**：
   - 第 695 行扩展校验：`!group && (input.mode === 'group_next' || ((input.mode === 'send' || input.mode === 'scene_cue') && input.speakerCharacterId))` -> `409 GROUP_REQUIRED`。
   - 第 785 行允许 `mode: 'scene_cue'` 使用 `input.speakerCharacterId` 指定回复角色。
2. **分支分叉支持**：
   - `input.mode === 'scene_cue'` 复用与 `mode: 'send'` 相同的 `parentMessageId` 处理逻辑：校验 `parentId` 在同一对话中（不存在则 404），若 `parentId !== undefined && parentId !== tree.leaf?.id` 则标记 `strategy = 'branch'`。
3. **`resolveSceneCue` 与 `promptFor`**：
   - 在确定 `speaker` 后解析 `resolvedCue`（若为群聊则传入目标角色名 `characters.get(speaker)?.name`）。
   - `promptFor` 新增可选参数 `extraLoreText?: string`；当 `resolvedCue?.recordInHistory` 为 `true` 时，在送给 `assemblePromptWithRegex` 的临时历史列表末尾追加 `{ id: 'pending-cue', role: 'system', content: resolvedCue.dividerContent, ... }`（位于 `draft` 之前），让世界书和上下文准确感知即将插入的幕间条。
4. **事务落库与 SSE `start`（[chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L812-L883)）**：
   - 事务内严格链式落库：
     - 若 `resolvedCue?.recordInHistory`：先插入 `cueMessage = chats.addMessage(id, 'system', resolvedCue.dividerContent, { sceneCue: resolvedCue.meta }, parentId)`，并将 `chainParentId = cueMessage.id`。
     - 若 `input.mode === 'send'`：再以 `chainParentId` 为父节点插入 `userMessage`，更新 `chainParentId = userMessage.id`。
     - 最后以 `chainParentId` 为父节点插入 `assistant` 占位消息（或 `continue` / `swipe`）。
   - `emit('start', ...)` 附带 `cueMessage: cueMessage ? (player ? sanitizeMessageForPlayer(cueMessage, false) : cueMessage) : undefined`。
5. **群聊多轮自动接龙（[chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L1012)）**：
   - 将 `input.mode === 'scene_cue'` 纳入自动连说资格（`chat.group_config.activation_strategy !== 'manual'`）；第 1 轮接收完整的 Depth 0 `directorNote`，后续自动轮次不重复注入 `directorNote`，而是直接从已落盘的历史消息（含幕间条）延续演出。
6. **云端玩家禁止编辑 `system` 节点（[chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L632-L647)）**：
   - 在 `PATCH /:chatId/messages/:messageId` 中增加保护：`if (isPlayer() && message.role === 'system') throw new ApiError(403, 'FORBIDDEN', 'System scene markers cannot be edited by players');`，防止玩家通过编辑历史 `system` 分隔条注入自定义提示词。

### 3.5 防泄密与云端净化适配
1. **[apps/server/src/core/shield/sanitize.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/sanitize.ts#L55-L79)**：
   - 在 `sanitizeMessageForPlayer` 中使用 `parseSceneCueMeta(metadata)` 校验并透传 `sceneCue` 字段（仅保留白名单结构字段），确保云端玩家刷新会话后仍可正常渲染幕间分隔条。
   - 在 [sanitize.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/sanitize.ts#L110-L120) 中确认 `POST /api/chats/:id/messages/stream` 已被 `playerRouteAllowed` 放行，无需新增额外路由。
2. **[apps/server/src/core/shield/context.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/context.ts#L16-L18)**：
   - 第 17 行改为 `if (row.role === 'system' && row.source !== 'history' && row.source !== 'director_note') sensitive.push(row.content);`。
   - **原因**：`director_note` 包含玩家自己选中的安全预设短语（如“次日清晨”、“雨夜街头”），若被加入泄密指纹，AI 回复一旦自然写出这些时间/场景词汇就会被 `PromptLeakGuard` 误判拦截。

### 3.6 聊天导出与记忆压缩兼容
1. **[apps/server/src/core/chat-transfer/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/chat-transfer/index.ts#L71-L89)**：
   - 导出 Markdown 时，若 `parseSceneCueMeta(message.metadata)` 存在，输出为 `---\n\n*✦ ${cue.label} · ${cue.summary}*\n\n---`；导出 TXT 时输出为 `--- ✦ ${cue.label} · ${cue.summary} ---`。
2. **[apps/server/src/core/memory/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/memory/index.ts#L60-L62)**：
   - `recordText` 现已按 `system: 【切时间】次日清晨` 格式序列化 `role === 'system'`，可直接帮助长程记忆压缩捕捉时间跳跃与换场节点，无需额外改动。

---

## 四、前端界面、状态流与剧场适配（`apps/web`）

### 4.1 API 与状态管理
1. **[apps/web/src/api/chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/chats.ts#L13-L18)**：`ChatStreamInput` 已由 `@tavern/shared` 的 `StreamRequest` 联合类型自动覆盖 `mode: 'scene_cue'` 与 `mode: 'send'` 的 `sceneCue` 字段，确保类型引用同步。
2. **[apps/web/src/stores/chat.store.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/stores/chat.store.ts#L216-L305)**：
   - 在 `generate(id, input)` 中支持 `input.mode === 'scene_cue'`：
     - 发起前不清空 `drafts[id]`；若传了 `parentMessageId`（预留分叉调用）在 `start` 时按 `sendHistory` 切齐前置消息。
     - 当收到 SSE `start` 事件且存在 `frame.data.cueMessage` 时，若当前 `messages` 中尚无该 `id`，将其按顺序插入到 `userMessageId`（如有）和 `assistantMessageId` 之前，使流式回复一开始就能在画面上看到“次日清晨”等幕间分隔条与后续生成的角色气泡。

### 4.2 新建组件 `` `apps/web/src/components/chat/SceneDirectorPanel.tsx` ``
设计紧凑、符合移动端与桌面端操作直觉的四合一导演控制区：
- **四分类 Tab（`role="tablist"`）**：`切时间` / `切场景` / `引导对方` / `突发事件`。
- **快捷预设按钮区**：渲染 `presetsForSceneCueType(type)` 的 Chip 列表，点击切换选中状态。
- **自定义区（仅 `!player` 显示）**：
  - `scene_change`：两个轻量输入框 `地点`（如 `图书馆二楼阅览室`，`maxLength={120}`）与 `氛围与细节`（如 `暴雨敲窗，台灯微亮`，`maxLength={120}`），加可选补充说明。
  - `time_skip` / `character_prompt` / `event`：单行或两行输入框（`maxLength={300}`），按 Tab 显示对应占位提示。
  - 若 `player` 为 `true`：隐藏所有自由输入框，展示简明提示 `云端游玩可使用快捷导演预设`。
- **群聊目标选择（仅 `chat.chat_mode === 'group'` 显示）**：`<select aria-label="指定回应角色">`（默认 `自动轮换` + 未静音群成员列表）。
- **幕间条开关**：勾选框 `在对话中保留幕间分隔条`（切换 Tab 时自动跟随各分类的 `defaultRecordInHistory`，用户手动点选后保留手动选择直到重置）。
- **双触发底部按钮**：
  - 主按钮 **「直接演这一幕」**（`variant="primary"`，在已选中有效指令且 `ready && !streaming` 时可点）：不发用户消息，直接调用 `onDirectRun(sceneCue, speakerCharacterId)`。
  - 次按钮 **「附带到下条消息」**（当输入框草稿非空时文案切换为 **「随当前草稿发送」**）：若草稿为空则将本次指令暂存为草稿上方的附带标记并收起面板；若草稿非空则直接将草稿与该导演指令一并发送。

### 4.3 升级输入栏（[apps/web/src/components/chat/Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx#L35-L260)）
1. 移除原第 156 行与第 241 行的 `!player &&` 限制，使 **所有角色（含云端玩家）都能使用 `<Clapperboard />导演` 按钮**；生成中禁用，面板打开或已暂存指令时按钮呈现 `secondary` 高亮态。
2. 状态精简为 `directorOpen` 与 `armedCue?: { sceneCue: SceneCueInput; speakerCharacterId?: string; summaryLabel: string }`，移除原有的单行 `directorNote` 输入态。
3. 当 `armedCue` 已暂存且面板收起时，在文本域上方渲染紧凑提示条 `.composer-cue-banner`（例：`✦ 将随下条消息触发：切时间 · 次日清晨` + `修改` + `取消` 按钮）。
4. **保持既有发送契约**：
   - `send()` 时仅当 `armedCue` 存在才传入 `sceneCue: armedCue.sceneCue`（以及 `speakerCharacterId`）；未附带导演指令时仍严格传递 `{ mode: 'send', content: draft }`，确保现有测试（[composer-review.test.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/__tests__/composer-review.test.tsx#L29)）继续精确匹配。
   - 发送或“直接演这一幕”触发时，中止挂起的灵感/润色请求，并在发起流式生成后清空 `armedCue` 与收起面板；“直接演这一幕”**不修改** `draft`。

### 4.4 对话幕间分隔条渲染（[apps/web/src/components/chat/MessageBubble.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx#L21-L168)）
1. 通过 `parseSceneCueMeta(message.metadata)` 识别导演幕间节点：
   ```tsx
   const sceneCue = message.role === 'system' ? parseSceneCueMeta(message.metadata) : undefined;
   ```
2. 当 `sceneCue` 存在时，渲染为**居中剧场分隔条** `<article className="message message-scene-cue">` 而非普通气泡：
   - 不显示头像、TTS 朗读、插画控件与“重写/再刷一版”按钮。
   - 居中展示左右发丝线 + 分类徽标（如 `切时间` / `切场景` / `突发事件`）+ `sceneCue.summary`（以及可选 `targetSpeakerName`）+ 时间戳（`time`）。
   - 操作栏仅在悬停/聚焦或编辑时可见：支持本地/管理员编辑内容、所有用户从此处截断（`Scissors`）、另存为新会话，以及同一楼层的剧情分支切换器（`branch-pager`）。
   - 对于历史兼容的无 `sceneCue` 元数据的普通 `system` 消息，维持既有回退逻辑不变。

### 4.5 视觉小说剧场适配（[apps/web/src/components/chat/VisualNovelStage.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx#L41-L227)）
1. 更新 `speakerName()`：若当前消息携带 `parseSceneCueMeta(message.metadata)`，返回 `cue.label`（如 `切时间`、`切场景`、`突发事件`），避免只显示冷冰冰的 `系统`。
2. 在剧场头部状态区 `.vn-dialogue-head` 中计算 `activeSceneCue`（截至当前浏览索引 `index` 最近的一条 `sceneCue`），渲染简洁的当前幕次小徽标 `<Badge className="vn-scene-badge">✦ {activeSceneCue.summary}</Badge>`，让玩家在剧场里随时知道当前时间与地点。
3. 当用户翻看某条 `sceneCue` 节点本身时，给 `.vn-dialogue` 加上 `is-scene-cue` 样式类使其呈现剧场幕间字幕排版，右侧仍可直接点「下一轮」翻到角色应对的演出段落。

### 4.6 样式补全（[apps/web/src/styles/index.css](file:///Users/stackbug/Desktop/Tavern/apps/web/src/styles/index.css#L232-L290)）
基于现有 `--bg-surface`、`--bg-elevated`、`--border-subtle`、`--accent-soft`、`--action-text`、`--serif` 等主题 Token，补充：
- `.scene-director` 面板容器、`.scene-director-tabs`、`.scene-director-presets` 芯片排布、`.scene-director-fields` 表单区、`.scene-director-footer` 对齐与移动端响应式折行。
- `.composer-cue-banner` 暂存提示条样式（对齐 `.composer-polish` 风格）。
- `.message-scene-cue` 居中分割线样式（左右 `::before` / `::after` 细线渐变、微弱衬线体摘要、默认收纳操作栏以保持沉浸阅读）。
- `.vn-scene-badge` 与 `.vn-dialogue.is-scene-cue` 剧场高亮样式，兼顾深浅双色主题。

---

## 五、分阶段实施里程碑（Milestones）

### Milestone D1：共享契约、服务端核心引擎与安全防线
- 修改：[packages/shared/src/index.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/index.ts)、[packages/shared/src/schemas/chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts)
- 新增：`` `packages/shared/src/constants/scene-cues.ts` ``
- 新增：`` `apps/server/src/core/prompt/scene-cue.ts` ``
- 修改：[apps/server/src/core/prompt/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/index.ts)、[apps/server/src/core/prompt/assembler.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/assembler.ts)、[apps/server/src/routes/chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts)、[apps/server/src/core/shield/sanitize.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/sanitize.ts)、[apps/server/src/core/shield/context.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/context.ts)、[apps/server/src/core/chat-transfer/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/chat-transfer/index.ts)
- 新增服务端单测与集成测试：`` `apps/server/src/__tests__/scene-director.test.ts` ``，并在 [cloud.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/cloud.test.ts) 中补充玩家安全预设放行与越权拦截测试。

### Milestone D2：前端导演面板、幕间分隔条与剧场适配
- 新增：`` `apps/web/src/components/chat/SceneDirectorPanel.tsx` ``
- 修改：[apps/web/src/stores/chat.store.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/stores/chat.store.ts)、[apps/web/src/components/chat/Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx)、[apps/web/src/components/chat/MessageBubble.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx)、[apps/web/src/components/chat/VisualNovelStage.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx)、[apps/web/src/styles/index.css](file:///Users/stackbug/Desktop/Tavern/apps/web/src/styles/index.css)
- 新增前端组件与状态测试：`` `apps/web/src/__tests__/scene-director.test.tsx` ``。

---

## 六、验证清单与验收标准

### 6.1 自动化检查命令
```bash
npm run typecheck
npm test
npm run build
```
要求全部退出码为 `0`，无跳过断言。

### 6.2 核心测试用例矩阵
1. **独立切时间/切场景（`mode: 'scene_cue'` + `recordInHistory: true`）**：
   - 验证在事务内插入 `role: 'system'` 且带 `metadata.sceneCue` 的消息节点，随后生成 `assistant` 回应；
   - 验证 SSE `start` 事件返回 `cueMessage` 与 `assistantMessageId`；
   - 验证切场景的地点关键词可命中对应世界书（`loreTrace.triggeredEntries` 非空）。
2. **静默引导对方（`mode: 'scene_cue'` + `character_prompt` + `recordInHistory: false`）**：
   - 验证**不向数据库插入 `system` 节点**，但模型收到的 Prompt 中包含 Depth 0 导演指令与非落库 `[导演指令触发]` 末尾回合，回复正常流式完成。
3. **Anthropic / Gemini 协议时序测试**：
   - 验证当历史对话中间存在已落盘的 `role: 'system'` 场景分隔条时，发往 Anthropic / Gemini 的 `turns[]` 仍按精确时间顺序包含 `[场景转场] ...`，不会被提前揉进顶部 `systemInstruction`。
   - 验证紧随 `assistant` 后执行 `mode: 'scene_cue'` 时，发给 Anthropic / Gemini 的 `turns[]` 末尾一定是 `role: 'user'`，不会触发上游拒答。
4. **组合模式与分叉（`mode: 'send'` + `sceneCue`）**：
   - 验证落库父子链严格为 `parentId -> cueMessage -> userMessage -> assistantMessage`；传入旧 `parentMessageId` 时正确分叉（`strategy: 'branch'`）。
5. **群聊指定说话人与连说**：
   - 验证 `mode: 'scene_cue'` + `speakerCharacterId` 在单聊中返回 `409 GROUP_REQUIRED`；在群聊中由指定角色回复，开启多轮自动接龙时仅第 1 轮带 Depth 0 指令，第 2 轮不重复注入。
6. **云端安全隔离（`TAVERN_MODE=cloud`）**：
   - `player` 使用合法白名单 `presetId`（`mode: 'scene_cue'` 与 `mode: 'send'`）正常流式返回，且模型回复复述“次日清晨”时**不会**被 `PromptLeakGuard` 误拦截；
   - `player` 传入任意 `text` / `location` / `atmosphere`、错误匹配类型的 `presetId`、旧版 `directorNote`，或尝试 `PATCH` 修改 `role: 'system'` 幕间消息时，一律返回 `403 FORBIDDEN`（类型不匹配返回 400）；
   - `sanitizeMessageForPlayer` 正确保留 `metadata.sceneCue` 字段。
7. **聊天导出**：
   - 验证 Markdown 与 TXT 导出格式能够正确格式化带 `sceneCue` 的 `system` 分隔条。
8. **前端 Vitest 验证**：
   - `Composer` 对本地与云端 `player` 均展示「导演」按钮，`player` 下隐藏自定义输入框只显示预设；
   - 点击「直接演这一幕」触发 `mode: 'scene_cue'` 并保留未发送草稿；
   - 暂存指令后显示 `.composer-cue-banner`，再点击发送将 `sceneCue` 随 `mode: 'send'` 发出并在发送后清空；普通未附带导演指令的发送仍精确发出 `{ mode: 'send', content }`；
   - `MessageBubble` 渲染 `.message-scene-cue` 居中分隔条且不含头像与朗读按钮；
   - `VisualNovelStage` 在剧场头部展示 `.vn-scene-badge`。

### 6.3 浏览器端手工 / E2E 验收点
1. 在普通对话与群聊中分别测试「次日清晨」「切场景」「引导对方：主动打破沉默」「突发事件：急促敲门声」，检查流式加载时幕间条即时出现且用户未发送草稿不丢失。
2. 切换到视觉小说剧场（VN Mode），确认底部输入区可打开导演面板、剧场顶部可看到当前幕次徽标，且深浅两套主题下居中分隔条与面板对比度清晰、移动端不溢出。
