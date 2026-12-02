# AI 酒馆 Phase 2 实施计划：Swipe 多版本抽卡 + 剧情分支 + 分支感知上下文压缩记忆

> 本文档为 AI 酒馆（Tavern）Phase 2 增量演进工程规范，直接基于当前已完成并验证通过的代码库（Node.js 24 `node:sqlite` + Hono + Zod v4 + React 19 + Tailwind CSS v4 + `radix-ui` + Zustand，现有 8 个测试文件 70 项测试全绿）编写，请严格按 **P2-1 → P2-5** 顺序执行。

---

## 1. 目标与设计原则（Overview & Principles）

本阶段在**零破坏升级现有 `data/tavern.db`** 的前提下，完整落地两大高频核心能力：
1. **Swipe 多版本抽卡 + 剧情分支（Branching & Swipes）**
2. **分支感知上下文压缩记忆（Branch-Aware Context Compaction）**——借鉴 Claude Code / Codex 等成熟 Agent 的上下文压缩（Compaction）机制，而非简单粗暴的“每 N 轮强行摘要”。

### 三大核心设计原则
1. **树形分支与 Swipe 正交解耦**：
   - **叶子节点助手消息重生成** = 追加 **Swipe**（轻量抽卡，不弹窗、不丢失原回复、在同一楼层左右翻页切换）。
   - **非叶子节点重生成 / 编辑历史用户消息并分叉** = 在同一 `parent_id` 下创建**同级兄弟分支节点**（原有剧情树 100% 保留，随时可切换回来或另存为新会话）。
2. **成熟 Agent 级上下文压缩机制（Context Compaction）**：
   - **水位触发（保前缀缓存）**：以有效上下文占用率（默认 **72%**）为主触发条件，并在滑窗即将硬裁历史前兜底触发；避免固定短轮数频繁改写记忆导致模型端 Prompt Cache 命中率归零、延迟升高。
   - **边界截断（零双重 Token 消耗）**：压缩检查点（Compaction Checkpoint）严格锚定到 `covered_until_message_id`；后续组装 Prompt 时 `chat_history` **仅发送检查点之后的原文消息**（前端聊天记录仍 100% 保留全部历史，并在边界处显示克制的压缩分割线）。
   - **结构化迭代防漂移 + 超长分块折叠**：采用 4 段结构化检查点（核心锁定事实 / 当前场景状态 / 剧情脉络 / 未解伏笔与约定），迭代合并时严禁丢弃核心锁定设定，**彻底剥离 `reasoning` 思考链**，并在待压缩历史过长时自动分块折叠防止炸窗。
   - **分支严格隔离 + 过期标脏 + 版本回退**：检查点按消息树路径匹配（分支 A 的记忆绝不污染分支 B）；用户修改早于检查点的历史消息时自动标记 `is_stale` 提醒重压，且支持一键回退到上一个检查点版本。
3. **坚持“默认极简 + 进阶折叠”体验**：
   - 会话未分叉时，界面不出现任何多余分支树图标或噪音；
   - 末尾消息抽卡点击即生成，不弹二次确认框；
   - 上下文压缩默认开箱即用，触发水位、保留原文条数、专用压缩模型、自定义压缩指令统一收进折叠高级设置区。

---

## 2. 数据库迁移设计（Database Schema — Migration v3）

基于 [migrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/migrations.ts) 现有 `version = 1`（`initial_schema`）和 `version = 2`（`provider_model_metadata`），新增幂等 **Migration v3 (`branching_and_memory`)**。

### 2.1 迁移 SQL
```sql
-- Migration v3: branching_and_memory
ALTER TABLE chats ADD COLUMN active_leaf_message_id TEXT;
ALTER TABLE chats ADD COLUMN memory_config_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_messages_chat_parent
  ON messages(chat_id, parent_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS chat_memories (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  covered_until_message_id TEXT,
  covered_message_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'auto', -- 'auto' | 'manual'
  model TEXT NOT NULL DEFAULT '',
  token_count INTEGER NOT NULL DEFAULT 0,
  saved_tokens INTEGER NOT NULL DEFAULT 0,
  is_stale INTEGER NOT NULL DEFAULT 0, -- 0 | 1 (检查点前原文被编辑时标脏)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (covered_until_message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_memories_chat_created
  ON chat_memories(chat_id, created_at DESC);
```

### 2.2 既有表与字段语义兼容说明
- **`chats.active_leaf_message_id`**：可空（`NULL`）。升级既有数据库时所有旧会话该列均为 `NULL`；读取激活路径时若为 `NULL` 或指向已被删除的消息，自动回退为该会话 `ORDER BY seq DESC LIMIT 1` 的最新消息，实现零数据修复无缝迁移。
- **`chat_memories` 版本化检查点表**：每次自动压缩或手动覆盖会保留历史检查点记录（同路径按深度与时间排列），支持随时 `rollback` 回退到上一版检查点。
- **`messages.metadata_json.swipeMeta`**：为保证每个 Swipe 拥有独立的思考过程与状态信息，`metadata_json` 新增可选字典字段：
  ```ts
  type SwipeMetaItem = {
    reasoning?: string;
    model?: string;
    status?: 'completed' | 'aborted' | 'error';
    usage?: Usage;
    finishReason?: string;
    createdAt?: string;
  };
  // metadata.swipeMeta?: Record<string, SwipeMetaItem> （key 为 String(swipeIndex)）
  ```
  - 当激活某条 Swipe 时，同步将该 Swipe 对应的 `reasoning / model / status / usage / finishReason` 镜像到消息顶层 `metadata`，前端现有渲染逻辑无需拆解嵌套字段即可直接读取；
  - 对于升级前的旧消息（`swipes` 长度为 1 且尚无 `swipeMeta`），读取 `swipeMeta['0']` 时平滑回退到顶层 `metadata`。

---

## 3. 共享 Schema 与类型扩展（`@tavern/shared`）

### 3.1 `packages/shared/src/schemas/chat.ts`
新增与扩展以下 Zod Schema 及 TypeScript 类型（严格使用 Zod v4 写法）：

```ts
export const memoryConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(['auto', 'manual']).default('auto'),
  compact_threshold_ratio: z.number().min(0.4).max(0.92).default(0.72),
  min_messages_to_compact: z.int().min(4).max(100).default(8),
  keep_recent_messages: z.int().min(2).max(30).default(6),
  skip_compacted_history: z.boolean().default(true),
  provider_id: idSchema.nullable().default(null),
  model_override: z.string().trim().nullable().default(null),
  max_summary_tokens: z.int().min(200).max(2500).default(800),
  custom_prompt: z.string().default(''),
});
export type MemoryConfig = z.infer<typeof memoryConfigSchema>;

export const chatMemorySchema = z.object({
  id: idSchema,
  chat_id: idSchema,
  covered_until_message_id: idSchema.nullable(),
  covered_message_count: z.int().nonnegative(),
  summary: z.string(),
  source: z.enum(['auto', 'manual']),
  model: z.string(),
  token_count: z.int().nonnegative(),
  saved_tokens: z.int().nonnegative(),
  is_stale: z.boolean().default(false),
  ...timestamps,
});
export type ChatMemory = z.infer<typeof chatMemorySchema>;

export const branchInfoSchema = z.object({
  index: z.int().nonnegative(),
  count: z.int().positive(),
  siblingIds: z.array(idSchema),
});
export type BranchInfo = z.infer<typeof branchInfoSchema>;

export const chatTreeNodeSchema = z.object({
  id: idSchema,
  parent_id: idSchema.nullable(),
  seq: z.int().positive(),
  role: roleSchema,
  excerpt: z.string(),
  swipe_count: z.int().positive(),
  active_swipe_index: z.int().nonnegative(),
  is_on_active_path: z.boolean(),
  created_at: z.string(),
});
export type ChatTreeNode = z.infer<typeof chatTreeNodeSchema>;
```

扩展现有 Schema：
1. **`chatInputSchema` / `chatSchema`**：
   - `chatInputSchema` 新增 `memory_config: memoryConfigSchema.default(() => memoryConfigSchema.parse({}))`；
   - `chatSchema` 新增 `active_leaf_message_id: idSchema.nullable().default(null)`。
2. **`messageSchema`**：
   - 新增可选视图字段 `branch: branchInfoSchema.optional()`（仅在组装路径视图返回，不入数据库列）。
3. **`streamRequestSchema`**：
   ```ts
   export const streamRequestSchema = z.discriminatedUnion('mode', [
     z.object({
       mode: z.literal('send'),
       content: z.string().refine((content) => content.trim().length > 0),
       parentMessageId: idSchema.optional(),
     }),
     z.object({
       mode: z.literal('regenerate'),
       targetMessageId: idSchema.optional(),
       strategy: z.enum(['auto', 'swipe', 'branch']).default('auto'),
     }),
     z.object({ mode: z.literal('continue') }),
   ]);
   ```
4. **`ChatSseEvents['done']`**：
   ```ts
   done: {
     message: Message;
     usage?: Usage;
     memoryHint?: {
       needsCompact: boolean;
       reason: 'watermark' | 'dropped' | 'none';
       occupancyRatio: number;
       uncompactedCount: number;
     };
   };
   ```
5. **`PromptSource` 与 `PromptPreview['stats']`**：
   - `PromptSource` 增加 `'chat_memory'`；
   - `PromptPreview['stats']` 增加 `memoryTokens: number` 与 `compactedMessagesCount: number`（已被压缩检查点替代而跳过发送的原文条数）。
6. **`ChatDetail`**：
   - 新增字段：`memory: ChatMemory | null`、`has_branches: boolean`。
7. **新增请求校验 Schema**：
   - `swipeSwitchSchema = z.object({ index: z.int().nonnegative() }).strict()`
   - `branchSwitchSchema = z.object({ targetMessageId: idSchema }).strict()`
   - `branchCloneSchema = z.object({ untilMessageId: idSchema, title: nameSchema.optional() }).strict()`
   - `memoryUpdateSchema = z.object({ summary: z.string() }).strict()`
   - `memoryCompactRequestSchema = z.object({ force: z.boolean().default(false), fromScratch: z.boolean().default(false) }).strict()`

### 3.2 `packages/shared/src/schemas/preset.ts`
- 在 `blockIdentifiers` 中新增 `'chat_memory'`，置于 `'lore_after_char'` 之后、`'mes_example'` / `'chat_history'` 之前；
- `names` 映射新增 `chat_memory: '剧情记忆'`（同时在前端 `PresetManager.tsx` 的 `builtin` 汉化表同步登记）。

---

## 4. 核心引擎规格（Core Engine Specifications）

### 4.1 消息树与 Swipe 引擎（`core/chat-tree/` & `db/repositories/chat.repo.ts`）

#### 1) 激活路径与分支信息计算（`listActivePath`）
- 一次性从 `messages` 表读取该 `chatId` 全部节点（按 `created_at ASC, id ASC` 排序）。
- 确定当前叶子节点 `leaf`：
  - 若 `chat.active_leaf_message_id` 存在且在集合中，取该节点；
  - 否则回退取 `seq` 最大（同 `seq` 取最新 `created_at`）的节点。
- 从 `leaf` 沿 `parent_id` 向上回溯至 `null`（必须携带 `visited = new Set<string>()` 防止异常数据死循环），反转得到正序激活路径 `activePath`。
- 按 `parent_id ?? '__ROOT__'` 对全量消息建立同级孩子分组 `childrenMap`（组内按 `created_at ASC, id ASC` 稳定排序）：
  - 若某节点 `siblings.length > 1`，为其附加 `branch: { index: siblings.indexOf(node), count: siblings.length, siblingIds: siblings.map(s => s.id) }`；
  - 判断 `has_branches`：是否存在任意 `childrenMap` 分组长度 `> 1`。

#### 2) 切换分支与子树落叶解析（`resolveDescendantLeaf`）
- 当用户点击切换某个历史节点 `targetMessageId` 时，从 `targetMessageId` 开始沿 `childrenMap` 向下推进；
- 若某节点有多个子节点，选取子树中**最新交互时间（`updated_at DESC, created_at DESC, id DESC`）**的一支继续向下，直到叶子节点 `leafId`；
- 事务更新 `chats.active_leaf_message_id = leafId`，返回完整 `ChatDetail`（同时自动解析出新路径对应的 `memory`）。

#### 3) Swipe 操作规范
- **追加 Swipe（叶子节点重生成）**：
  - 当 `mode === 'regenerate'` 且目标消息是当前叶子节点（且 `strategy !== 'branch'`）时：
  - 保留原有 `swipes` 数组与 `metadata.swipeMeta`；
  - 先确保第 0 版的 `swipeMeta['0']` 已补齐当前顶层元信息；
  - 新生成起始写入 `newIndex = swipes.length`，流式结束后将内容追加/写入 `swipes[newIndex]`、`active_swipe_index = newIndex`、`content = finalContent`，同步更新 `swipeMeta[String(newIndex)]` 与顶层 `metadata`。
  - **中止/失败保护**：若追加 Swipe 时未收到任何文本即被用户立即中止或报错，保留状态标记且绝不能覆盖已有其他 Swipe 版本。
- **切换 Swipe（`switchMessageSwipe`）**：
  - 校验 `0 <= index < message.swipes.length`（否则返回 `400 INVALID_SWIPE_INDEX`）；
  - 更新 `active_swipe_index = index`、`content = swipes[index]`、`token_count = countMessage(...)`，并从 `swipeMeta[String(index)]` 还原 `reasoning / model / status / usage / finishReason` 到顶层 `metadata`。
- **编辑当前 Swipe（`updateMessage` 修复）**：
  - **关键修复**：当前 `chat.repo.ts` 的 `updateMessage` 会把 `swipes` 重置为 `[content]` 从而销毁其他抽卡版本。Phase 2 必须改为：**仅覆写 `swipes[active_swipe_index] = content`，保留其余 Swipe 版本与 `swipeMeta` 不变**。
- **删除指定 Swipe（`deleteMessageSwipe`）**：
  - 若 `swipes.length <= 1`，返回 `409 LAST_SWIPE`；
  - 删除指定下标，重新紧凑映射 `swipeMeta` 下标，若当前激活下标越界则回退至 `Math.min(active_swipe_index, nextSwipes.length - 1)` 并同步更新 `content`。

#### 4) 分支创建与安全级联删除
- **创建分支**：
  - **非叶子节点重生成**（`mode === 'regenerate'` 且目标不是叶子节点，或显式 `strategy: 'branch'`）：在 `target.parent_id` 下新建兄弟节点（`seq = target.seq`），更新 `chats.active_leaf_message_id = newAssistant.id`，并保留原节点及其全部后代不动。
  - **从指定父消息发送新分支**（`mode === 'send'` 且传入 `parentMessageId`）：在 `parentMessageId` 下插入新的 `user` 消息（`seq = parent.seq + 1`）并接续生成 `assistant` 回复，更新 `chats.active_leaf_message_id`。
- **克隆分支为独立会话（`cloneBranch`）**：
  - 传入 `{ untilMessageId, title? }`，提取从根到 `untilMessageId` 的整条路径消息，以及该路径上最新的一条有效 `chat_memories`，在事务中创建全新 `chats` 记录（保留人设/预设/模型/世界书/Author's Note/记忆配置），顺序写入消息与克隆记忆，返回新 `ChatDetail`。
- **树形安全级联删除（关键防坑）**：
  - 当 `deleteMessages(chatId, messageId, cascade = true)` 时，**严禁再执行 `DELETE FROM messages WHERE chat_id = ? AND seq >= ?`**（这会把同楼层其他分支全部误删！）；
  - 必须通过 BFS 收集 `messageId` 及其所有后代节点 ID 集合，仅删除该子树（`chat_memories.covered_until_message_id` 会因外键 `ON DELETE CASCADE` 自动同步清理锚定在被删分支上的记忆）；
  - 若当前 `active_leaf_message_id` 落在被删子树中：优先检查被删节点是否还有同 `parent_id` 兄弟节点，若有则切换到相邻兄弟的最新后代叶子；若无兄弟节点则回退至 `deleted.parent_id`（或 `null`）。

---

### 4.2 分支感知上下文压缩引擎（`apps/server/src/core/memory/`）

#### 1) 有效检查点解析与历史栈（`resolveActiveMemory`）
- 输入：`chatId`、当前 `activePath: Message[]`、数据库内该会话的 `chat_memories` 列表；
- 构造 `pathIndexMap = new Map(activePath.map((m, i) => [m.id, i]))`；
- 过滤出合法检查点：`memory.covered_until_message_id === null`（手动根检查点）或 `pathIndexMap.has(memory.covered_until_message_id)`；
- 排序规则：按覆盖深度 `covered_until_message_id ? pathIndexMap.get(...) : -1` **降序**，同深度按 `updated_at DESC, created_at DESC` 排序；
- 返回：`{ activeMemory, coveredIndex, pathHistory }`（`pathHistory` 供版本回退与历史查看）。

#### 2) 水位触发判定（`evaluateCompactionTrigger`）
- 读取 `chat.memory_config`（与 `memoryConfigSchema` 默认值合并）；
- 若 `!config.enabled` 或 `activePath.length <= config.keep_recent_messages`，返回 `{ needsCompact: false, reason: 'none', occupancyRatio: 0, uncompactedCount: 0, eligibleEndIndex: -1 }`；
- 计算有效输入预算与当前占用率：
  - `effectiveBudget = Math.max(1, promptStats.contextWindow - promptStats.maxResponseTokens)`
  - `occupancyRatio = promptStats.totalTokens / effectiveBudget`
- 计算待压缩边界：
  - `eligibleEndIndex = activePath.length - 1 - config.keep_recent_messages`
  - `uncompactedCount = Math.max(0, eligibleEndIndex - coveredIndex)`
- 触发判定（必须同时满足 `uncompactedCount >= config.min_messages_to_compact`）：
  1. **水位触发**（`reason: 'watermark'`）：`occupancyRatio >= config.compact_threshold_ratio`（默认 `0.72`）；
  2. **裁剪兜底**（`reason: 'dropped'`）：`promptStats.droppedMessagesCount > 0`（历史消息即将被滑窗硬裁掉时强制提前压缩，确保零静默遗忘）。

#### 3) 输入清洗与超长分块折叠（Chunked Folding）
- 提取待压缩片段：`activePath.slice(startIndex, eligibleEndIndex + 1)`（正常增量压缩时 `startIndex = coveredIndex + 1`；若传入 `fromScratch: true` 则 `startIndex = 0` 且不带旧摘要）。
- **思考链剥离**：只拼接每条消息的 `role` 与正文 `content`，**彻底忽略 `metadata.reasoning`**，不把模型内心推理废话压进剧情记忆。
- **单条超长保护**：若单条消息超过压缩模型有效窗口的 `25%`，做头尾保留截断，防止单条粘贴长文把压缩请求直接撑爆。
- **分块折叠（Chunked Folding）**：估算压缩模型可用输入额度（默认模型上下文窗口的 `60%`）；若当前待压缩切片超出额度，自动拆分为多个连续 Chunk，按顺序循环执行：
  `Chunk 1 + 旧摘要 → 中间检查点 → Chunk 2 + 中间检查点 → 最终检查点`，绝不因历史积压过多报 `400 context_length_exceeded`。

#### 4) 4 段结构化防漂移压缩 Prompt（Iterative Update）
- 默认中文 RP 结构化压缩系统指令（若用户配置了 `memory_config.custom_prompt` 则优先采用）：
  要求模型用第三人称、高信息密度输出以下 4 段 Markdown，并严格遵守“**已锁定的核心事实除非后续剧情明确推翻，严禁删除；严禁编造对话中未出现的剧情**”：
  ```markdown
  ## 核心事实与锁定设定
  - 人物身份秘密、关键道具归属、永久性伤势/状态或不可逆设定变化

  ## 当前场景与即时状态
  - 当前时间、地点、在场人物、情绪氛围与正在进行的动作

  ## 剧情脉络
  - 按时间线合并压缩过往事件，旧事件高度概括，近期事件保留关键因果

  ## 未解伏笔与约定
  - 尚未解决的冲突、秘密、承诺或角色下一步行动目标
  ```
- **模型选择与安全过滤**：
  - 优先使用 `memory_config.provider_id` + `memory_config.model_override`，留空则回退会话当前 `provider` + `model`；
  - 通过现有 `adapters[provider.type].streamChat()`（`temperature: 0.3`, `max_tokens: config.max_summary_tokens`）生成，**输出必须经过 `CredentialFilter(provider.api_key)` 过滤**；
  - **失败保护**：若上游返回空文本或出错，直接抛出/返回错误，**严禁覆写旧检查点或推进 `covered_until_message_id`**；
  - **节省估算**：计算本次被压缩原文估算 Token 减去新摘要 Token 的差值记入 `saved_tokens`（最小为 `0`），落库 `chat_memories`（`is_stale = 0`）。

#### 5) 历史修改过期标脏（Stale Detection）
- 当用户通过 `PATCH /:chatId/messages/:messageId` 编辑某条消息正文时：
  - 检查该 `messageId` 在当前路径上的位置是否满足 `editedIndex <= coveredIndex`；
  - 若是，自动将该激活路径上的检查点标记 `is_stale = 1`（**不清空用户已有记忆**），让前端展示“较早消息已修改，可点击重压”的温和提示。

#### 6) 并发控制与非阻塞执行
- 在 `app.ts` 维护独立的 `ActiveSummaries = Map<string, AbortController>`，**不与聊天生成的 `ActiveGenerations` 互斥**；
- 若同一 `chatId` 已有压缩任务在跑，新的 `/memory/compact` 请求返回 `409 COMPACTION_ACTIVE`；
- 在聊天 SSE `done` 事件中返回 `memoryHint`；当 `memory_config.enabled && memory_config.mode === 'auto' && memoryHint.needsCompact` 时，前端 `chat.store.ts` 在后台非阻塞调用 `POST /api/chats/:chatId/memory/compact`，静默刷新检查点状态。

---

### 4.3 Prompt 组装器边界截断集成（`apps/server/src/core/prompt/assembler.ts`）

- `AssemblyInput` 新增可选参数 `memory?: ChatMemory | null` 与 `coveredIndex?: number`（或在调用前已解析）。
- **边界截断（防双重 Token 消费）**：
  - 当存在有效检查点 `memory?.summary.trim()`、且 `chat.memory_config.skip_compacted_history !== false`、且 `coveredIndex !== undefined && coveredIndex >= 0` 时：
  - 送入 `assemblePrompt` 的 `history` **仅取 `activePath.slice(coveredIndex + 1)`**，并记录 `compactedMessagesCount = coveredIndex + 1`；
  - 注意：`coveredIndex` 之前至少保留了 `keep_recent_messages`（默认 6 条）在 `activePath.slice(coveredIndex + 1)` 中，因此**世界书依然正常扫描近期对话**，不会丢失近景上下文。
- **注入与旧预设兼容**：
  - 若 `memory?.summary.trim()` 非空，将内容填入 `slots.chat_memory`；
  - 若预设 `prompt_blocks` 中包含启用的 `chat_memory` 块，按块位置展开（块正文为空时默认包装为 `【前情提要与记忆（已压缩前序对话）】\n${rendered}`，非空时走 `{{content}}` 模板）；
  - **旧预设自动兼容**：若当前预设 `prompt_blocks` 中**不存在** `chat_memory` 块，自动在 `'history'` 标记之前插入一条 `source: 'chat_memory'` 系统消息；若预设里显式存在 `chat_memory` 且被用户手动关闭（`enabled: false`），则尊重用户设置不注入。
- `PromptPreview['stats']` 精确统计 `memoryTokens` 与 `compactedMessagesCount`。

---

## 5. REST API 新增与变更契约（API Specification）

| 模块 | 方法与路径 | 请求 / 响应要点 |
| :--- | :--- | :--- |
| **会话** | `GET /api/chats/:chatId` | `ChatDetail` 扩展返回 `active_leaf_message_id`、`memory_config`、`memory`（当前分支有效检查点或 `null`）、`has_branches`，`messages[]` 按激活路径输出并带 `branch` 字段 |
| | `PATCH /api/chats/:chatId` | 新增支持更新 `memory_config`（校验专用压缩 Provider 引用存在性） |
| | `POST /api/chats/:chatId/preview-prompt` | 组装时自动纳入当前分支有效检查点并跳过已压缩原文，返回 `stats.memoryTokens` 与 `stats.compactedMessagesCount` |
| **Swipe** | `PATCH /api/chats/:chatId/messages/:messageId/swipe` | 请求体 `{ index }`；生成中返回 `409 GENERATION_ACTIVE`；返回更新后的 `Message` |
| | `DELETE /api/chats/:chatId/messages/:messageId/swipes/:index` | 删除指定版本（剩 1 版时返回 `409 LAST_SWIPE`）；返回更新后的 `Message` |
| **分支** | `GET /api/chats/:chatId/tree` | 返回 `{ active_leaf_message_id, has_branches, nodes: ChatTreeNode[] }` |
| | `POST /api/chats/:chatId/branches/switch` | 请求体 `{ targetMessageId }`；生成中返回 `409`；切换激活叶子并返回最新 `ChatDetail` |
| | `POST /api/chats/:chatId/branches/clone` | 请求体 `{ untilMessageId, title? }`；克隆路径消息与有效记忆为新会话，返回 `201 ChatDetail` |
| **记忆压缩** | `GET /api/chats/:chatId/memory` | 返回 `{ memory, coveredIndex, uncompactedCount, compacting, occupancyRatio, history: ChatMemory[] }` |
| | `PUT /api/chats/:chatId/memory` | 请求体 `{ summary }`；手动保存/覆写当前分支检查点（`source: 'manual'`，清除 `is_stale`） |
| | `DELETE /api/chats/:chatId/memory` | 清空当前激活路径上的检查点，恢复全量原文进入上下文 |
| | `POST /api/chats/:chatId/memory/compact` | 请求体 `{ force?: boolean, fromScratch?: boolean }`；执行（分块）上下文压缩并落库，返回 `{ memory, uncompactedCount: 0 }` |
| | `POST /api/chats/:chatId/memory/rollback` | 删除当前路径最新检查点，自动恢复上一个历史检查点（或未压缩态），返回 `{ memory }` |
| | `POST /api/chats/:chatId/memory/abort` | 中止正在运行的压缩任务，返回 `{ ok: true, aborted }` |

---

## 6. 前端 UI/UX 增量设计规格（坚持“默认极简 + 进阶折叠”）

### 6.1 Swipe 多版本抽卡（`MessageBubble.tsx` & `chat.store.ts`）
- **零弹窗末尾抽卡**：当一条助手消息是当前会话的**最后一条消息（叶子节点）**时，点击 `RefreshCw`（再刷一版 / 换个回答）**直接发起流式生成并追加到 `swipes[]`**，不再弹出 `ConfirmDialog` 打断节奏；
- **Swipe 翻页器**：只要 `message.swipes.length > 1`，在消息底栏展示紧凑的 `< 2 / 4 >` 翻页控件（左右按钮热区 `>= 40px`），切换时即时显示对应版本的正文、`reasoning` 思考过程与模型标识；
- **删除当前版本**：仅当 `message.swipes.length > 1` 时，在消息「更多操作」菜单中提供「删除当前抽卡版本」（经 `ConfirmDialog` 确认）。

### 6.2 剧情分支与分支图（无分叉时零视觉噪音）
- **非叶子重生成自动分叉**：点击中间历史楼层助手消息的 `RefreshCw` 时，以「新开剧情分支」方式在同位置生成兄弟回复（不覆盖原剧情，Toast 提示「已开启新分支，可随时切回原剧情」），新消息成为新激活分支；
- **编辑历史用户消息支持分叉**：点击非末尾用户消息的「编辑」按钮时，除了「保存修改」（原地修正错别字），旁边提供次要按钮「**从这里新开分支发送**」（触发 `mode: 'send', parentMessageId: target.parent_id`）；
- **楼层分支切换器**：**仅当某条消息 `message.branch && message.branch.count > 1` 时**，在消息元数据行或操作栏出现紧凑徽章 `< 分支 1 / 2 >`，点击左右箭头一键切换到兄弟分支（自动加载该分支后续对话与对应检查点记忆）；
- **另存为新会话**：在每条消息的操作菜单中增加「从此处另存为新会话」（调用 `/branches/clone` 并直接跳入新会话）；
- **轻量分支图抽屉（`BranchTreeDrawer.tsx`）**：**仅当 `chat.has_branches === true` 时**，在聊天顶栏或右侧设置抽屉顶部显示「分支图」按钮；打开右侧滑出 `Drawer`，以缩进时间线卡片形式展示所有节点摘要（当前激活路径高亮琥珀金竖线，分支点显示分叉标记），点击任意节点即可一键切换过去。

### 6.3 上下文压缩分割线与记忆面板（`ChatView.tsx` & `ContextDrawer.tsx` & `PromptInspectorModal.tsx`）
- **聊天流内极简压缩分割线**：
  - 当激活路径存在 `memory?.covered_until_message_id` 且 `skip_compacted_history !== false` 时，在该消息气泡正下方插入一条克制细分割线：
    `── ✦ 以上 N 条对话已压缩为剧情记忆（约省 X.XK tok）· 查看 ──`
  - 若 `memory.is_stale === true`，分割线右侧附加柔和提醒按钮「较早对话已改 · 重压」；
  - 历史消息依然完整保留在界面上方，随时可上滑重读；点击分割线直接打开右侧抽屉定位到「剧情记忆」面板。
- **右侧 `ContextDrawer.tsx` 新增折叠卡片「剧情记忆」**（标题右侧实时显示小徽章：关闭 / 压缩中… / `已压缩 N 条` / `待重压`）：
  1. 顶部一行：`启用自动压缩记忆` Switch + 当前水位与覆盖状态说明（例如「上下文已用 48%，72% 自动触发」）；
  2. 中部：4 段结构化「剧情记忆检查点」可编辑 `Textarea` + 紧凑操作行：「保存」「立即压缩」「回退上一版」（存在历史检查点时显示）「清空」；
  3. 底部嵌套默认折叠的「**压缩高级设置**」：
     - 自动压缩水位阈值（40%–92%，默认 `72%`）；
     - 保留最近原文条数（默认 `6` 条）；
     - 最小待压缩条数（默认 `8` 条）；
     - 跳过已压缩原文开关（默认开启，关闭则仅作为补充记忆）；
     - 压缩专用模型（可选 Provider + Model 下拉，默认“跟随当前会话模型”）；
     - 记忆最大长度（Token）与自定义压缩指令。
- **`PromptInspectorModal.tsx`**：
  - 顶部彩色 Token 堆叠进度条新增「剧情记忆（`memoryTokens`）」色段（`--info` 蓝色），并清晰标注 `已压缩跳过 N 条原文`；
  - 「最终组装消息」列表支持显示 `剧情记忆` 来源 Badge。

---

## 7. 分阶段执行里程碑（Milestones P2-1 至 P2-5）

### P2-1：数据库 Migration v3 与 `@tavern/shared` Schema 扩展
- **目标**：完成 Migration v3 建表与改表、`@tavern/shared` 新增类型/Schema（含 `memoryConfigSchema` 水位与压缩检查点字段）与 `preset` 新增 `'chat_memory'` 槽位。
- **涉及文件**：
  - `packages/shared/src/schemas/{chat,preset}.ts`, `packages/shared/src/index.ts`
  - `apps/server/src/db/migrations.ts`, `apps/server/src/db/repositories/chat.repo.ts`
  - `apps/server/src/__tests__/db.test.ts`
- **验收标准**：旧库升级至 v3 后原有会话、消息、预设读写 100% 兼容；`npm run typecheck && npm run test` 全绿。

### P2-2：消息树引擎、Swipe CRUD 与分支路由 + 单元测试
- **目标**：实现 `listActivePath`、`resolveDescendantLeaf`、Swipe 增删切、编辑保护、分支创建/切换/克隆以及**按子树安全级联删除**。
- **涉及文件**：
  - `apps/server/src/core/chat-tree/index.ts`
  - `apps/server/src/db/repositories/chat.repo.ts`, `apps/server/src/routes/chats.ts`
  - `apps/server/src/__tests__/branching-and-swipes.test.ts`
- **必测边界用例**：
  1. 叶子助手重生成连续追加 3 个 Swipe，各版本 `content` 与 `swipeMeta.reasoning` 互不污染；
  2. 编辑某 Swipe 正文时，其余 Swipe 完整保留；
  3. 删除最后一个 Swipe 返回 `409 LAST_SWIPE`；
  4. 非叶子节点重生成生成兄弟分支，原分支后代保持完整且可通过 `/branches/switch` 无损来回切换；
  5. **级联删除分支 A 的中间节点时，分支 B（同 `parent_id` 或更大 `seq`）绝对不被误删**；
  6. `/branches/clone` 成功生成独立新会话。
- **验证命令**：`npm run typecheck && npm run test`

### P2-3：分支感知上下文压缩引擎 + Prompt 组装器集成 + 单元测试
- **目标**：实现 `core/memory/`（水位触发 + 思考链剥离 + 超长分块折叠 + 4 段结构化检查点 + `is_stale` + 版本回退）、`assembler.ts` 边界截断及 `/api/chats/:chatId/memory*` 全部路由。
- **涉及文件**：
  - `apps/server/src/core/memory/index.ts`
  - `apps/server/src/core/prompt/assembler.ts`
  - `apps/server/src/app.ts`, `apps/server/src/routes/chats.ts`
  - `apps/server/src/__tests__/memory.test.ts`, `apps/server/src/__tests__/prompt-assembler.test.ts`
- **必测边界用例**：
  1. **跨分支记忆严格隔离**：分支 A 生成检查点后，切换到分支 B，读取 `/memory` 与 `/preview-prompt` 不得出现分支 A 的记忆，切回分支 A 后自动恢复；
  2. **72% 水位触发 & 裁剪兜底触发**：未达水位且未裁剪时不误压；达到水位或触发滑窗裁剪且满足最小条数时返回 `needsCompact: true`；
  3. **边界截断零双重计费**：开启 `skip_compacted_history` 后，`/preview-prompt` 仅发送检查点之后的消息原文，并正确统计 `compactedMessagesCount` 与 `memoryTokens`；
  4. **思考链剥离 & 超长分块折叠**：输入给压缩模型的消息不含 `reasoning`；模拟待压缩消息超过压缩模型窗口 60% 时自动分两轮以上折叠完成；
  5. **过期标脏与版本回退**：编辑 `covered_until_message_id` 之前的历史消息后 `is_stale === true`；调用 `/memory/rollback` 准确回退到上一版检查点；
  6. **失败保护与密钥过滤**：上游压缩报错时旧检查点完好无损；输出经过 `CredentialFilter` 过滤；并发触发返回 `409 COMPACTION_ACTIVE`。
- **验证命令**：`npm run typecheck && npm run test`

### P2-4：前端 Swipe、分支与上下文压缩 UI 落地
- **目标**：完成前端 API/Store 扩展、Swipe 抽卡与翻页、分支切换/分叉/分支图抽屉、聊天内压缩分割线、剧情记忆面板与 Prompt Inspector 更新。
- **涉及文件**：
  - `apps/web/src/api/chats.ts`, `apps/web/src/stores/chat.store.ts`, `apps/web/src/styles/index.css`
  - `apps/web/src/components/chat/{MessageBubble,ChatView,BranchTreeDrawer,PromptInspectorModal}.tsx`
  - `apps/web/src/components/layout/{ContextDrawer,TopBar}.tsx`
  - `apps/web/src/components/presets/PresetManager.tsx`
- **实现要求**：
  - `chat.store.ts` 在流式 `done` 事件收到 `memoryHint.needsCompact === true` 且 `memory_config.mode === 'auto'` 时，后台非阻塞调用 `/memory/compact` 并静默刷新 `detail.memory`；
  - 保证 `390×844` 移动端下 `< 2 / 4 >` 翻页器、分支切换器、压缩分割线、分支图抽屉与记忆文本框无横向溢出，触控热区 `>= 40px`。
- **验证命令**：`npm run typecheck && npm run test && npm run build`

### P2-5：端到端冒烟验证与文档更新
- **目标**：启动生产服务完成全链路冒烟（导入角色 -> 多轮对话 -> 抽卡 Swipe -> 切分支 -> 自动/手动上下文压缩 -> Prompt 预览验证跳过已压缩原文与 `memoryTokens` -> 切分支验证记忆隔离 -> 回退检查点），更新 `README.md` 中的新功能说明。
- **验证命令**：`npm run typecheck && npm run test && npm run build`

---

## 8. 关键避坑清单（Guardrails）

1. **严禁再按 `seq >= current.seq` 级联删除**：树形对话中 `seq` 只代表层级深度，多个分支在相同深度拥有相同的 `seq`；级联删除必须按 `parent_id` 递归收集子树节点 ID。
2. **严禁 `updateMessage` 重置 `swipes`**：编辑消息正文时只更新当前 `swipes[active_swipe_index]`，不得丢失其他已抽卡的回复版本。
3. **严禁把压缩记忆存为全局单字段**：必须存储在版本化 `chat_memories` 表并绑定 `covered_until_message_id`，按当前激活路径祖先关系匹配。
4. **严禁跳过边界截断或喂入思考链**：压缩检查点生效后必须跳过检查点及之前的已压缩原文（`skip_compacted_history` 默认开启），压缩输入必须剔除 `reasoning`，且上游压缩失败时绝对不能覆写旧检查点。
5. **压缩不阻塞主聊天流、不共用生成锁**：聊天生成的 `ActiveGenerations` 与压缩的 `ActiveSummaries` 必须拆分为两个独立的 `Map`。
6. **压缩调用必须走密钥过滤与脱敏**：压缩模型返回同样要过 `CredentialFilter`，存入的 `model` 字段要经过 `redactKey`。
7. **严守旧库与既有测试零回归**：升级已有 SQLite 数据库后旧会话可正常读取、发送与预览；原有 70 项测试必须 100% 继续通过。

---

## 9. 可直接发给 Codex 的执行指令

```text
请先完整阅读当前目录的 PLAN_PHASE2.md，严格按照其中的数据库 Migration v3、共享 Schema、消息树与 Swipe 引擎、Agent 级分支感知上下文压缩引擎、REST API 契约、前端 UI 规范以及 P2-1 至 P2-5 里程碑，在现有 AI 酒馆代码库上增量实现 Phase 2 功能。

核心要求：
1. 严格按 P2-1 -> P2-2 -> P2-3 -> P2-4 -> P2-5 顺序推进，每完成一个里程碑立即运行 `npm run typecheck && npm run test`（前端阶段加跑 `npm run build`），全绿后再进入下一阶段。
2. 严守第 8 节 7 条避坑红线：必须改为按 `parent_id` 子树安全级联删除（绝不能再用 `seq >=`）；编辑消息不得覆写清空其他 Swipe；上下文压缩必须按水位（默认 72%）+ 裁剪兜底触发、默认跳过已压缩原文、剥离 `reasoning`、超长自动分块折叠、严格按 `covered_until_message_id ∈ activePath` 实现分支隔离，并支持编辑历史标脏（`is_stale`）与回退（`/memory/rollback`）。
3. 保持“默认极简 + 进阶折叠”体验：未分叉时不显示分支图和分支胶囊；叶子消息重生成直接追加 Swipe 不弹窗；聊天流内显示简洁的压缩分割线；压缩高级参数默认折叠；桌面与 390×844 移动端均无横向溢出且触控热区 >= 40px。
4. 全部完成后运行 `npm run typecheck && npm run test && npm run build` 并做生产态冒烟验证，向我汇报各里程碑实现情况与测试结果。
```
