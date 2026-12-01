# AI 酒馆专项升级计划：AI 角色与故事背景多轮对话共创工坊

> 本文档为 AI 酒馆（Tavern）`ai-assist` 模块增量演进计划，基于当前已完成的代码库（Migration v8 `cloud_hosting_and_shield` 已落地）编写，严格按 **AC-1 → AC-4** 顺序执行，零破坏升级现有 `data/tavern.db`。

---

## 1. 目标、现状痛点与设计原则（Overview & Principles）

### 1.1 现状痛点
目前 [AiCreatorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/ai-assist/AiCreatorModal.tsx) 与 [routes/ai-assist.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/ai-assist.ts) 仅支持**单轮无状态生成**：
- 点“生成草案”后只能干等整份 JSON 吐完；
- 对故事背景、性格或开场白不满意时无法接着和 AI 讨论微调，点“返回修改灵感”会直接丢弃当前草案；
- 无法把现有的角色卡和世界书导入 AI 助手进行二次深挖与扩写。

### 1.2 目标形态：**「左对话打磨 + 右实时结构化草案」双栏共创工坊**
1. **流式多轮共创**：像 Canvas / Artifacts 一样，左边和 AI 用自然语言流式讨论创意、追问设定细节或发出局部修改指令；右边实时接收增量补丁并高亮更新对应字段。
2. **人工改稿与字段锁定（Lock）**：用户在右边手动修改的文字会在下一轮自动同步给 AI；对已经满意的字段可一键 **🔒 锁定**，服务端强制拦截 AI 覆写。
3. **持久化草稿箱 + 历史快照回退**：共创对话与每轮草案快照持久化到 SQLite（Migration v9），刷新页面或关闭弹窗不丢失进度，支持一键回退到任意一轮的历史草案。
4. **“从零共创”与“打磨已有角色”双入口**：支持从零生成角色卡/世界书，也支持从角色详情抽屉一键载入现有角色卡与世界书继续打磨故事背景。
5. **100% 向后兼容**：保留既有单轮 `POST /api/ai-assist/character` 与 `POST /api/ai-assist/lorebook` 接口零破坏；`TAVERN_MODE=cloud` 下保持仅管理员可访问（玩家返回 `403`）。

---

## 2. 数据库迁移设计（Database Schema — Migration v9）

基于当前已到 `version = 8` 的 [migrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/migrations.ts)，新增幂等 **Migration v9 (`ai_creator_sessions`)**：

```sql
-- Migration v9: ai_creator_sessions
CREATE TABLE IF NOT EXISTS ai_creator_sessions (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT,                             -- cloud 模式记录创建者管理员 ID
  kind TEXT NOT NULL DEFAULT 'character',         -- 'character' | 'lorebook'
  title TEXT NOT NULL,
  target_character_id TEXT,                       -- 打磨已有角色或保存后关联的角色 ID
  target_lorebook_id TEXT,                        -- 扩写目标世界书 ID
  language TEXT NOT NULL DEFAULT 'zh',            -- 'zh' | 'en'
  provider_id TEXT,
  model_override TEXT,
  with_lorebook INTEGER NOT NULL DEFAULT 1,       -- 0 | 1
  locked_fields_json TEXT NOT NULL DEFAULT '[]',  -- 如 ["name", "first_mes"]
  current_draft_json TEXT NOT NULL DEFAULT '{}',  -- 最新结构化草案（含手动编辑）
  status TEXT NOT NULL DEFAULT 'draft',           -- 'draft' | 'saved'
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (target_character_id) REFERENCES characters(id) ON DELETE SET NULL,
  FOREIGN KEY (target_lorebook_id) REFERENCES lorebooks(id) ON DELETE SET NULL,
  FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_creator_sessions_updated
  ON ai_creator_sessions(kind, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_creator_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,                             -- 'user' | 'assistant'
  content TEXT NOT NULL,                          -- 自然语言对话正文（已剥离 <tavern_draft>）
  draft_snapshot_json TEXT,                       -- nullable: 该轮合并后的完整草案快照
  changed_fields_json TEXT NOT NULL DEFAULT '[]', -- 本轮实际变更字段名列表
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES ai_creator_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_creator_turns_session_seq
  ON ai_creator_turns(session_id, seq ASC);
```

---

## 3. 共享 Schema 与类型扩展（`@tavern/shared`）

在 [packages/shared/src/schemas/ai-assist.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/ai-assist.ts) 中保留既有导出并新增以下 Schema（严格 Zod v4 写法）：

```ts
export const creatorKindSchema = z.enum(['character', 'lorebook']);
export const creatorLockableFieldSchema = z.enum([
  'name', 'description', 'personality', 'scenario', 'first_mes',
  'alternate_greetings', 'tags', 'system_prompt', 'post_history_instructions', 'lore_entries',
]);

export const creatorLoreEntrySchema = aiLoreEntrySchema.extend({
  id: idSchema,
  selected: z.boolean().default(true),
});

/** 共创过程中的宽松草案（允许早期部分字段暂为空） */
export const creatorCharacterDraftSchema = z.object({
  name: z.string().max(300).default(''),
  description: z.string().max(12000).default(''),
  personality: z.string().max(6000).default(''),
  scenario: z.string().max(6000).default(''),
  first_mes: z.string().max(8000).default(''),
  alternate_greetings: z.array(z.string().max(8000)).max(8).default([]),
  tags: z.array(z.string().max(100)).max(16).default([]),
  system_prompt: z.string().max(6000).default(''),
  post_history_instructions: z.string().max(6000).default(''),
  lore_entries: z.array(creatorLoreEntrySchema).max(16).default([]),
});

export const creatorLorebookDraftSchema = z.object({
  entries: z.array(creatorLoreEntrySchema).max(24).default([]),
});

export const creatorLoreOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), entry: aiLoreEntrySchema }),
  z.object({ op: z.literal('update'), id: idSchema, entry: aiLoreEntrySchema.partial() }),
  z.object({ op: z.literal('remove'), id: idSchema }),
  z.object({ op: z.literal('replace_all'), entries: z.array(aiLoreEntrySchema).max(16) }),
]);

export const creatorDraftPatchSchema = z.object({
  patch: z.object({
    name: z.string().max(300).optional(),
    description: z.string().max(12000).optional(),
    personality: z.string().max(6000).optional(),
    scenario: z.string().max(6000).optional(),
    first_mes: z.string().max(8000).optional(),
    alternate_greetings: z.array(z.string().max(8000)).max(8).optional(),
    tags: z.array(z.string().max(100)).max(16).optional(),
    system_prompt: z.string().max(6000).optional(),
    post_history_instructions: z.string().max(6000).optional(),
  }).optional(),
  lore_ops: z.array(creatorLoreOpSchema).max(20).optional(),
});
```

其余共享类型与请求 Schema：
- `aiCreatorCreateSessionSchema`：`{ kind, title?, seed_character_id?, target_lorebook_id?, language?, provider_id?, model_override?, with_lorebook? }`
- `aiCreatorUpdateSessionSchema`：`{ title?, language?, provider_id?, model_override?, with_lorebook?, locked_fields?, current_draft? }`
- `aiCreatorTurnStreamRequestSchema`：`{ content: string (min 1, max 4000), current_draft?: unknown, locked_fields?: CreatorLockableField[], provider_id?: idSchema | null, model_override?: string | null }`
- `aiCreatorSessionSchema`、`aiCreatorTurnSchema`、`aiCreatorSessionDetailSchema`（含 `turns[]`）
- `AiCreatorSseEvents`：
  - `start`: `{ userTurnId: string; assistantTurnId: string }`
  - `reasoning`: `{ text: string }`
  - `delta`: `{ text: string }`（仅自然语言讨论回复，已剥离 `<tavern_draft>`）
  - `draft_updating`: `{ active: true }`（检测到模型开始输出结构化草案块时通知前端）
  - `draft`: `{ draft: CreatorCharacterDraft | CreatorLorebookDraft; changedFields: string[]; warning?: string }`
  - `done`: `{ turn: AiCreatorTurn; session: AiCreatorSession }`
  - `error`: `{ code: string; message: string }`

---

## 4. 核心后端引擎规格（`apps/server/src/core/ai-assist/`）

### 4.1 双段流式共创协议（`co-creator.ts`）
1. **多轮上下文组装**：
   - **System 块**：定义 AI 为「角色卡与互动故事策划师」，明确输出规范：
     - 先用自然、有帮助的语言与用户讨论构思、回答问题，或说明本次修改了什么并提出 2–3 个可继续深挖的方向；
     - **仅当本轮需要新增或修改设定时**，在回复末尾另起一行输出增量结构化块：
       ```text
       <tavern_draft>{"patch":{"scenario":"..."},"lore_ops":[{"op":"add","entry":{...}}]}</tavern_draft>
       ```
     - 只输出本轮要改动的字段（增量 `patch`），无需重复原封不动的大段文本；若用户只是单纯探讨构思尚未定稿，可省略 `<tavern_draft>` 块；
     - 在系统块中注入：**当前最新完整草案 JSON（含用户所有手动修改）**、**已锁定严禁修改的字段列表 `locked_fields`**、以及输出语言（简体中文 / English）。
   - **History 块**：注入最近共创对话 `turns`（保留最近 16 条以防上下文过长；由于最新完整草案始终在 System 块内，即使早期讨论超出 16 条也不会丢失任何已确认设定）。
   - **User 输入**：追加本轮用户输入。
2. **流式前瞻拦截与密钥过滤（防标签闪烁）**：
   - 所有文本均先经过 `CredentialFilter(provider.api_key)` 过滤；
   - 实现一个带 `16` 字符前瞻缓冲的流式分离器：
     - 检测到 `<tavern_draft>` 之前的内容实时通过 `event: delta` 下发至前端气泡；
     - 一旦匹配到 `<tavern_draft>` 起始标签，立刻发出 `event: draft_updating`，停止向 `delta` 发送后续内容，静默缓冲完整 `<tavern_draft>...</tavern_draft>` 文本直到结束（保证前端气泡**绝不闪现原始 JSON 标签**）。

### 4.2 确定性草案合并、锁字段强制拦截与修复重试（`merge.ts`）
1. **提取与容错修复**：
   - 从缓冲块提取 `<tavern_draft>` 内容，剥离 Markdown 代码块围栏并用 `creatorDraftPatchSchema` 校验；
   - 若 JSON 解析或 Zod 校验失败，**自动发起 1 次低温度（`0.15`）轻量修复请求**（仅修复该 `<tavern_draft>` JSON 块，不重跑前文对话）；
   - 若修复后仍无效：保留已流式发送的自然语言回复，不修改当前草案，在 `event: draft` 中附带 `warning: '本轮结构化草案解析失败，已保留原草案不变'`。
2. **服务端强制锁字段保护（关键红线）**：
   - 合并 `patch` 前，过滤删除 `locked_fields` 中列出的所有键；若 `locked_fields` 包含 `'lore_entries'`，直接跳过 `lore_ops`；
   - 在 `event: draft` 返回时对比合并前后字段差异，生成精确的 `changedFields` 列表（例如 `['scenario', 'first_mes', 'lore_entries']`）。
3. **原子落库**：
   - 事务内顺序写入用户 `ai_creator_turns` 与助手 `ai_creator_turns`（保存剥离标签后的正文 `content`、`draft_snapshot_json`、`changed_fields_json`），并更新 `ai_creator_sessions.current_draft_json` 与 `updated_at`。

### 4.3 版本回退、应用落库与并发保护
- **回退版本（`revertSessionTurn`）**：
  - 校验目标 `turnId` 属于该会话且 `draft_snapshot_json` 非空；
  - 将 `current_draft_json` 恢复为该轮快照，并追加一条系统/助手提示轮次或直接更新当前草案返回最新 `session`（不销毁已有对话历史，随时可再切回）。
- **应用落库（`applyCreatorSession`）**：
  - `kind === 'character'`：
    - 使用 `aiCharacterDraftSchema` 对当前草案执行入库前强校验（若名字/描述/性格/故事背景/开场白为空，返回 `400 DRAFT_INCOMPLETE` 并明确提示缺少哪些字段）；
    - 仅取 `selected === true` 的 `lore_entries`；
    - 若无 `target_character_id`：事务创建新角色卡与配套内嵌世界书，更新会话 `status = 'saved'`、`target_character_id = created.id`；
    - 若已有 `target_character_id`（二次打磨已有角色）：事务更新角色对应字段，并对其内嵌世界书（无则新建并绑定）增量合并勾选词条。
  - `kind === 'lorebook'`：将勾选词条批量写入 `target_lorebook_id`（或新建世界书），标记 `status = 'saved'`。
- **并发与恢复保护**：
  - 在 `app.ts` 维护 `ActiveCreatorStreams = Map<string, AbortController>`，同一共创会话流式生成期间禁止并发写入（`409 CREATOR_STREAM_ACTIVE`），支持 `/abort` 中止（中止后保留已流式收到的自然回复，不破坏原草案）；
  - 将 `ActiveCreatorStreams` 同步纳入整库备份恢复的忙碌保护。

---

## 5. REST & SSE API 契约（API Specification）

> 以下路由挂载于 `/api/ai-assist`，均遵守现有权限规则：`TAVERN_MODE=cloud` 下仅管理员可用（`player` 返回 `403`）。

| 方法与路径 | 说明 |
| :--- | :--- |
| `POST /api/ai-assist/character` | **保留既有**单轮生成接口（向后兼容） |
| `POST /api/ai-assist/lorebook` | **保留既有**单轮生成接口（向后兼容） |
| `GET /api/ai-assist/sessions` | 列出共创会话列表（支持 `?kind=character\|lorebook`） |
| `POST /api/ai-assist/sessions` | 创建新共创会话（可传 `seed_character_id` 载入已有角色与内嵌世界书，或传 `target_lorebook_id`） |
| `GET /api/ai-assist/sessions/:id` | 获取会话详情、当前草案与全部 `turns` |
| `PATCH /api/ai-assist/sessions/:id` | 更新标题、模型/语言设置、锁定字段 `locked_fields` 与用户在右侧手动修改的 `current_draft` |
| `DELETE /api/ai-assist/sessions/:id` | 删除共创草稿会话 |
| `POST /api/ai-assist/sessions/:id/turn/stream` | SSE 多轮共创对话流（支持携带 `current_draft` 同步前端最新手改内容再生成） |
| `POST /api/ai-assist/sessions/:id/abort` | 中止当前轮次流式生成 |
| `POST /api/ai-assist/sessions/:id/revert` | `{ turnId }` 恢复该轮次的草案快照为当前草案 |
| `POST /api/ai-assist/sessions/:id/apply` | 校验并保存为新角色卡 / 更新现有角色 / 导入世界书 |

---

## 6. 前端 UI/UX 设计规格（双栏共创工坊）

### 6.1 入口与窗口形态
- 角色库顶部「AI 生成角色」与世界书「AI 扩写词条」直接打开升级后的多轮共创工坊弹窗（桌面端宽屏 `w-[min(1120px,96vw)] h-[min(840px,92dvh)]`，移动端全屏自适应）。
- **新增二次打磨入口**：在 [CharacterDetailDrawer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/characters/CharacterDetailDrawer.tsx) 顶部操作区增加「**AI 多轮打磨**」按钮，点击自动创建带 `seed_character_id` 的共创会话并载入现有设定与世界书。
- 弹窗顶部提供紧凑控制栏：新建空白共创 +「近期草稿」下拉切换（不丢历史进度）+ 默认折叠的「语言与模型」选择。

### 6.2 桌面左右双栏 & 移动端双 Tab 交互
- **桌面端（`>= 960px`）**：左 `45%` 对话打磨区 + 右 `55%` 实时结构化草案面板；
- **移动端（`< 960px`）**：顶部切换 `[ 对话打磨 | 实时草案 ]` 两个 Tab（当 AI 在后台更新草案时，右侧 Tab 徽章出现高亮数字提示更新了几个字段）。

#### 左栏：多轮对话打磨区
1. **流式对话气泡**：展示用户与 AI 的讨论消息（Markdown 渲染，含可选折叠 `reasoning`）；AI 正在更新 `<tavern_draft>` 时显示轻量提示「正在整理草案更新…」。
2. **轮次变动卡片 & 回退**：凡是更新了草案的 AI 回复底部，渲染紧凑条：`已更新：故事背景 · 开场白 · 世界书 (+2)` + 「恢复到此版」按钮。
3. **情境快捷打磨芯片**：输入框上方展示一行可横向滚动的快捷提示词按钮：
   - 草案为空时：`生成初稿`、`先聊聊角色定位`、`先搭世界观再写人设`；
   - 已有草案时：`扩写故事背景`、`增加性格反差与弱点`、`重写更有画面感的开场白`、`补充 3 条配套世界书`。
4. **输入区**：多行自适应输入框，Enter 发送 / Shift+Enter 换行，生成中切换为「停止生成」按钮。

#### 右栏：实时结构化草案区
1. **直接编辑 & 防抖同步**：所有字段（名称、角色描述、性格、故事背景 `scenario`、开场白、备选开场白、标签、`system_prompt`/`post_history` 折叠区、世界书词条勾选卡片）均为直接可编辑表单；手改后防抖 `PATCH` 持久化，且**发送下一轮消息时必携带最新前端草稿**，保证 AI 永远基于你刚刚修改的文字继续打磨。
2. **本轮更新高亮**：本轮被 AI 新修改的字段边框呈现柔和琥珀金脉冲高亮并附「本轮已更新」徽章（用户点击编辑或几秒后淡出）。
3. **🔒 字段锁定开关**：每个核心字段标题右侧配一个 `40×40` 触控热区的「锁定」图标，锁定后显示琥珀色锁徽章，下一轮 AI 绝对不会改动该字段。
4. **底部主操作栏**：`[保存草稿]` + 主按钮 `[保存并开始对话]`（二次打磨已有角色时显示 `[应用更新到角色]`；世界书模式显示 `[导入选中词条]`）。

---

## 7. 分阶段执行里程碑（Milestones AC-1 至 AC-4）

### AC-1：Migration v9 + `@tavern/shared` Schema + Repository
- **目标**：完成 `ai_creator_sessions` 与 `ai_creator_turns` 建表迁移、Shared Schema 定义及 `aiCreatorRepository`。
- **验证**：`npm run typecheck && npm run test`

### AC-2：多轮共创引擎、流式拦截解析与 `/sessions*` API（+ 单元测试）
- **目标**：实现 `co-creator.ts`、`merge.ts`、前瞻 `<tavern_draft>` 流式解析、JSON 修复重试、锁字段拦截、版本回退、应用落库及整库恢复锁集成。
- **必测用例**：
  1. 多轮连续对话先讨论设定再增量修改 `scenario` 与 `lore_entries`（`add`/`update`/`remove`），既有未改字段完整保留；
  2. 用户锁定 `first_mes` 后，即使 Mock 模型试图在 `<tavern_draft>` 中修改 `first_mes`，合并层强制丢弃该字段改动；
  3. 用户手动编辑草案后发送下一轮，AI 上下文能看到最新手改内容；
  4. `<tavern_draft>` JSON 损坏时自动触发 1 次修复重试并成功合并；二次仍失败时保留对话正文与原草案并给出 `warning`；
  5. `/revert` 精确恢复指定历史轮次快照；`/apply` 成功创建新角色或更新既有 `seed_character_id` 角色；
  6. 既有单轮 `/api/ai-assist/character` 与 `/lorebook` 保持 100% 通过；`cloud` 模式下玩家请求 `/sessions*` 返回 `403`。
- **验证**：`npm run typecheck && npm run test`

### AC-3：前端双栏共创工坊 UI 与已有角色「AI 多轮打磨」入口
- **目标**：升级 `AiCreatorModal.tsx` 为双栏流式共创工作台，接入 `CharacterDetailDrawer.tsx` 二次打磨入口与草稿恢复功能；检查 `1440px` 桌面与 `390×844` 移动端零横向溢出、触控热区 `>= 40px`。
- **验证**：`npm run typecheck && npm run test && npm run build`

### AC-4：端到端冒烟验证与 `README.md` 更新
- **目标**：生产态跑通「一句话生成初稿 -> 多轮扩写故事背景 -> 锁定开场白防覆写 -> 手改字段后继续对话 -> 刷新恢复草稿 -> 回退历史版本 -> 保存并直接开聊」，更新 `README.md` 说明。
- **验证**：`npm run typecheck && npm run test && npm run build`

---

## 8. 关键避坑清单（Guardrails）

1. **绝不破坏现有单轮接口**：`POST /api/ai-assist/character` 和 `/lorebook` 必须保持原有请求与响应契约不变。
2. **流式 `<tavern_draft>` 解析必须带前瞻缓冲**：绝不能把半截 `<tavern_d` 或原始 JSON 块泄漏到聊天对话气泡中。
3. **锁字段必须在服务端合并层强制生效**：不能仅在 Prompt 提示模型“不要改”，必须在 `mergeDraftPatch` 代码层硬剔除。
4. **前端手改内容必须优先于后端旧快照**：用户发下一轮消息时直接随请求提交最新 `current_draft`（或先 await 未完成的防抖保存），绝不能让 AI 基于过期草案覆盖用户的手工编辑。
5. **失败不毁草案且过滤密钥**：草案解析失败或用户点击中止时，必须完好保留上一轮草案；全部输出均经 `CredentialFilter`。
6. **纳入恢复锁与 Cloud 权限边界**：`ActiveCreatorStreams` 接入 `backup` 忙碌保护；`cloud` 模式下 `player` 严禁访问所有 `/api/ai-assist/*` 端点。

---

## 9. 可直接发给 Codex 的执行指令

```text
请先完整阅读当前目录的 PLAN_AI_CREATOR_MULTITURN.md，严格按照其中的 Migration v9（ai_creator_sessions / ai_creator_turns）、共享 Schema、流式双段共创引擎、确定性草案合并与锁字段保护、REST/SSE API 契约、双栏共创工坊 UI 规范以及 AC-1 至 AC-4 里程碑，将 AI 角色与故事背景生成升级为多轮对话共创模式。

核心要求：
1. 严格按 AC-1 -> AC-4 顺序推进，每完成一个里程碑运行 `npm run typecheck && npm run test`（前端阶段加跑 `npm run build`），全绿后再进入下一阶段。
2. 严守第 8 节 6 条避坑红线：保留既有单轮 `/api/ai-assist/character` 与 `/lorebook` 兼容；流式 `<tavern_draft>` 必须带前瞻缓冲避免原始 JSON 标签闪烁进对话气泡；锁定字段在服务端合并层强制拦截；发下一轮前同步用户手改草案；解析失败保留原草案；所有测试 100% 通过且不破坏已有 local/cloud 行为。
3. 前端需落地「左流式对话 + 右实时高亮草案」双栏工坊（含字段锁定、快捷打磨芯片、历史版本回退、草稿箱恢复与角色详情「AI 多轮打磨」入口），桌面与 390×844 移动端均无横向溢出且触控热区 >= 40px。
4. 全部完成后运行 `npm run typecheck && npm run test && npm run build` 并做生产态冒烟验证，向我汇报各里程碑实现与测试结果。
```
