# AI 酒馆 Phase 6 实施计划：跨会话长期回忆库 + 沉浸视觉小说剧场（CG 生图 / 剧场模式 / 氛围音）

> 本文档为 AI 酒馆（Tavern）Phase 6 增量演进工程规范，承接 **Phase 5（Migration v6）**，严格按 **P6-1 → P6-5** 顺序执行，零破坏升级现有 `data/tavern.db`。

---

## 1. 目标、前提与设计原则（Overview & Principles）

### 1.1 前提基线与核心互补关系
- Phase 2 的「上下文压缩记忆（`chat_memories`）」解决的是**单个会话窗口内 100 轮的工作记忆**；
- Phase 6 的两块能力则把酒馆推向“**连载级互动叙事与沉浸视觉小说体验**”：
  1. **跨会话长期回忆库（Hybrid Memory Vault）**：把重要剧情事件、角色锁定事实、未解约定沉淀为可跨会话/跨章节检索召回的永久情景记忆；利用 Node.js 24 内置 SQLite **`FTS5` `trigram` 分词**（零 C++ 编译依赖、开箱支持中文）+ 可选 Embedding 向量融合排序，实现离线零配置可用、联网更精准。
  2. **沉浸视觉小说剧场（Immersive Visual Novel Theater）**：按需生成绑定 `(message_id, swipe_index)` 的剧情插画 CG（随抽卡与分支精准切换）、一键进入经典 Galgame 剧场舞台（全屏 CG/背景 + 立绘差分 + 半透明磨砂台词框 + 联动 TTS），以及柔和淡入淡出的氛围 BGM/白噪音。

### 1.2 极简体验铁律（必须遵守）
- **未启用功能彻底隐身**：未配置生图 Provider 时消息栏绝不显示「画插画」按钮；
- **默认阅读体验零破坏**：默认依然保持干净的聊天阅读模式，视觉小说剧场模式由用户主动一键切换；
- **氛围音默认静音**：绝不违背浏览器自动播放策略突兀出声，仅在用户主动点击开启后淡入播放；
- **长期回忆零配置即用**：即使不配置任何 Embedding 模型，内置 SQLite FTS5 + 关键词兜底依然正常工作。

---

## 2. 数据库迁移设计（Database Schema — Migration v7）

在 [migrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/migrations.ts) 新增幂等 **Migration v7 (`long_term_memory_and_vn_theater`)**：

```sql
-- Migration v7: long_term_memory_and_vn_theater
CREATE TABLE IF NOT EXISTS memory_vault (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  source_chat_id TEXT,
  source_message_id TEXT,
  scope TEXT NOT NULL DEFAULT 'character', -- 'character' (跨会话继承) | 'chat' (仅当前会话)
  kind TEXT NOT NULL DEFAULT 'episode',    -- 'episode' | 'fact' | 'promise' | 'relationship'
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  keywords_json TEXT NOT NULL DEFAULT '[]',
  importance INTEGER NOT NULL DEFAULT 3,   -- 1 ~ 5
  pinned INTEGER NOT NULL DEFAULT 0,       -- 0 | 1 (常驻优先注入)
  embedding_json TEXT,                     -- nullable JSON number[]
  embedding_model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  FOREIGN KEY (source_chat_id) REFERENCES chats(id) ON DELETE SET NULL,
  FOREIGN KEY (source_message_id) REFERENCES messages(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_vault_char_rank
  ON memory_vault(character_id, scope, pinned DESC, importance DESC, updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_vault_fts USING fts5(
  memory_id UNINDEXED,
  title,
  content,
  keywords,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS image_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL, -- 'openai_compatible' | 'gemini' | 'comfyui'
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  default_style TEXT NOT NULL DEFAULT 'anime',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS message_illustrations (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  swipe_index INTEGER NOT NULL DEFAULT 0,
  chat_id TEXT NOT NULL,
  asset_path TEXT NOT NULL,
  prompt_used TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT '',
  provider_name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_message_illustrations_msg_swipe
  ON message_illustrations(message_id, swipe_index);

CREATE INDEX IF NOT EXISTS idx_message_illustrations_chat
  ON message_illustrations(chat_id);

ALTER TABLE chats ADD COLUMN vault_config_json TEXT NOT NULL DEFAULT '{}';
```

> **配置存储复用**：可选的全局 Embedding 模型配置存入 Phase 3 已建的 `app_settings` 表（`key = 'embedding_config'`，`api_key` 仅存服务端并强制脱敏）；`chats.visual_config_json` 向后兼容扩展 `vn_mode`, `ambience_path`, `ambience_volume`。

---

## 3. 共享 Schema 与类型扩展（`@tavern/shared`）

### 3.1 `packages/shared/src/schemas/vault.ts`
```ts
export const vaultScopeSchema = z.enum(['character', 'chat']);
export const vaultKindSchema = z.enum(['episode', 'fact', 'promise', 'relationship']);

export const vaultEntryInputSchema = z.object({
  character_id: idSchema,
  source_chat_id: idSchema.nullable().default(null),
  source_message_id: idSchema.nullable().default(null),
  scope: vaultScopeSchema.default('character'),
  kind: vaultKindSchema.default('episode'),
  title: nameSchema,
  content: z.string().min(1).max(4000),
  keywords: z.array(z.string().min(1).max(40)).max(24).default([]),
  importance: z.int().min(1).max(5).default(3),
  pinned: z.boolean().default(false),
});

export const chatVaultConfigSchema = z.object({
  enabled: z.boolean().default(true),
  inherit_character_vault: z.boolean().default(true),
  max_recall_items: z.int().min(1).max(12).default(4),
  max_recall_tokens: z.int().min(100).max(2000).default(600),
  auto_extract_on_compact: z.boolean().default(true),
});

export const embeddingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  type: z.enum(['openai_compatible', 'gemini']).default('openai_compatible'),
  base_url: z.string().trim().default('https://api.openai.com/v1'),
  api_key: z.string().trim().default(''),
  model: z.string().trim().default('text-embedding-3-small'),
});
```
- 同步定义 `publicEmbeddingConfigSchema`（脱敏，返回 `has_api_key` 与 `api_key_masked`，永不返回明文密钥）。

### 3.2 `packages/shared/src/schemas/illustration.ts`
- `imageProviderTypeSchema = z.enum(['openai_compatible', 'gemini', 'comfyui'])`
- `imageProviderInputSchema` / `imageProviderSchema` / `publicImageProviderSchema`（强制脱敏）
- `generateIllustrationRequestSchema`：`{ swipeIndex?: number, prompt?: string, style?: string, providerId?: idSchema, aspectRatio?: '16:9' | '3:4' | '1:1' }`
- `messageIllustrationSchema`：`{ id, message_id, swipe_index, chat_id, asset_path, prompt_used, style, provider_name, model, created_at }`

### 3.3 `packages/shared/src/schemas/chat.ts`
- `visualConfigSchema` 新增：
  - `vn_mode: z.boolean().default(false)`
  - `ambience_path: z.string().nullable().default(null)`
  - `ambience_volume: z.number().min(0).max(1).default(0.35)`
- `chatInputSchema` / `chatSchema` 新增 `vault_config: chatVaultConfigSchema.default(...)`。
- `PromptSource` 新增 `'memory_vault'`；`PromptPreview['stats']` 新增 `vaultTokens: number`。
- `ChatDetail` 新增 `illustrations: MessageIllustration[]`。

---

## 4. 核心引擎规格（Core Engine Specifications）

### 4.1 混合长期回忆召回引擎（`apps/server/src/core/vault/`）
1. **FTS5 `trigram` 同步与双字中文词兜底（`search.ts`）**：
   - `memoryRepository` 在插入、更新、删除 `memory_vault` 时，在同一事务中同步维护 `memory_vault_fts`；
   - **查询构建关键细节**：SQLite `FTS5` 的 `trigram` 分词器仅对长度 **`>= 3`** 的连续子串生效；对长度 `== 2` 的中文高频词（如“怀表”“雨夜”“戒指”）无法命中 `trigram`：
     - 从近期对话消息（最近 3 条）与用户输入提取候选关键词（中文 2–6 字词块及英文单词）；
     - 长度 `>= 3` 的词条经双引号转义（防 FTS5 语法注入）走 `memory_vault_fts MATCH`；
     - 长度 `== 2` 的词条自动补充参数化 `LIKE` 匹配 `title` / `content` / `keywords_json`，两者取并集并按命中次数与 `bm25` 排序。
2. **可选 Embedding 向量融合（RRF）**：
   - 若全局 `embedding_config.enabled === true` 且配置了 `api_key`/地址：
     - 新增/修改回忆时异步计算归一化向量存入 `embedding_json`（失败不阻断写入）；
     - 召回时对当前查询句生成向量，纯 TS 计算余弦相似度，与 FTS5 排名使用 **Reciprocal Rank Fusion（`1 / (60 + rank)`）** + `importance * 0.05` 融合打分；
     - 若未配置 Embedding 或上游请求超时/失败，**自动静默降级为纯 FTS5 + 关键词检索**，绝不阻塞聊天。
3. **自动沉淀与去重（`extractor.ts`）**：
   - 当上下文压缩完成（且 `auto_extract_on_compact === true`）或用户点击「提取回忆」时：
   - 复用 LLM 适配器从被压缩消息片段提炼 1–3 条结构化回忆卡片（`kind`, `title`, `content`, `keywords`, `importance`），经 `CredentialFilter` 过滤与 Zod 校验；
   - **去重防堆砌**：与该角色同 `kind` 既有回忆比较标题相似度或关键词重合度，若高度重合则更新合并原有条目而非盲目插入重复卡片。
4. **Prompt 组装集成（`assembler.ts`）**：
   - 读取范围：若 `vault_config.inherit_character_vault === true` 检索 `scope = 'character'` + 当前会话 `scope = 'chat'`；若为 `false`（平行世界隔离），仅检索 `source_chat_id = chat.id` 的回忆；
   - 优先纳入 `pinned === true` 回忆，再按融合得分顺次纳入直到达到 `max_recall_items` 或 `max_recall_tokens` 上限；
   - 以 `source: 'memory_vault'` 块注入（位于角色设定之后、`chat_memory` 之前），并在 `PromptPreview` 诊断中附带召回条目列表与命中原因。

### 4.2 按需剧情插画 CG 引擎（`apps/server/src/core/image-gen/`）
1. **两步出图管线**：
   - **Step 1（Prompt 提炼，`POST .../illustrate/prompt`）**：结合 `character.description`（外貌特征）、当前上下文与目标消息正文 + 画风预设（`anime` 二次元 / `cinematic` 电影光影 / `watercolor` 水彩手绘 / `noir` 暗调霓虹），调用 LLM 生成高描写力生图提示词供用户预览或微调；
   - **Step 2（调用生图服务，`POST .../illustrate`）**：支持 3 类适配器：
     - `openai_compatible`：`POST ${endpoint}/images/generations`（兼容 OpenAI / 硅基流动 Flux / OpenRouter / 本地代理，支持 `b64_json` 直接解码与安全下载 `url`）；
     - `gemini`：Google Imagen / Gemini 图像生成端点；
     - `comfyui`：向本地 ComfyUI `POST /prompt` 投递标准文生图工作流并轮询 `/history/:promptId` 拉取 `/view` 图像（带超时与 `AbortSignal` 中止）。
2. **远程下载安全与本地生命周期管理**：
   - 若上游返回图片 `url` 而非 base64，强制校验协议为 `http/https`、校验图片魔数（PNG/JPEG/WebP）与体积上限 `15MB`；
   - 文件保存至 `data/assets/illustrations/<chatId>/<id>.<ext>`，通过 `/api/assets/illustrations/:chatId/:filename` 安全读取；
   - **节点级联动清理**：当用户删除某条消息、删除某一版 Swipe 或删除整场会话时，同步删除关联 `message_illustrations` 记录及其本地图像文件，防止产生孤儿大图。

### 4.3 氛围音频 Range 托管（`routes/assets.ts`）
- 新增 `/api/assets/ambience` 列表/上传/删除（白名单 `.mp3/.ogg/.wav/.m4a`，上限 `20MB`）；
- 读取 `/api/assets/ambience/:filename` 必须支持标准 HTTP **`Range: bytes=...`（`206 Partial Content`）** 响应，确保长音频在桌面与手机 Safari/Chrome 上可流畅循环播放与拖拽。

---

## 5. REST API 契约（API Specification）

| 模块 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **长期回忆库** | `GET /api/vault` | 支持 `?characterId=&chatId=&q=&kind=` 检索与列表 |
| | `POST /api/vault` / `PATCH /:id` / `DELETE /:id` | 手动新增、置顶、编辑、删除回忆条目（同步更新 FTS5 与 Embedding） |
| | `POST /api/chats/:chatId/vault/extract` | 从指定消息范围或当前历史提炼情景回忆 |
| | `POST /api/chats/:chatId/vault/test-recall` | 召回测试器：输入测试台词，返回命中回忆、得分构成与是否跳过 |
| | `GET /api/settings/embedding` / `PUT /api/settings/embedding` | 全局 Embedding 配置读写（强制密钥脱敏） |
| **生图与 CG** | `GET /api/image-providers` / `POST` / `PATCH /:id` / `DELETE /:id` | 生图服务商 CRUD（强制密钥脱敏） |
| | `POST /api/image-providers/:id/test` | 测试生图接口连通性 |
| | `POST /api/chats/:chatId/messages/:messageId/illustrate/prompt` | 生成/预览本楼层画面描述词 |
| | `POST /api/chats/:chatId/messages/:messageId/illustrate` | 生成 CG 并绑定 `(messageId, swipeIndex)` |
| | `DELETE /api/chats/:chatId/illustrations/:illustrationId` | 删除指定 CG 及其本地文件 |
| | `GET /api/assets/illustrations/:chatId/:filename` | 安全读取生成的 CG 图片 |
| **氛围音** | `GET /api/assets/ambience` / `POST` / `DELETE /:name` | 氛围音频资源管理 |
| | `GET /api/assets/ambience/:filename` | 支持 `206 Partial Content` Range 流式读取 |

---

## 6. 前端 UI/UX 增量规格（UI/UX Specification）

### 6.1 跨会话长期回忆库 UI
- **消息旁一键收藏**：每条消息操作菜单新增「收藏为永久回忆」，弹窗预填标题与内容并可选作用域（`跨会话通用` / `仅当前会话`）与置顶；
- **角色「长期回忆档案」Tab（`CharacterDetailDrawer.tsx`）& 会话控制**：
  - 支持按类型筛选、搜索、星标置顶（`pinned`）、直接编辑或手动新建；
  - 新建会话弹窗（或右侧抽屉）支持勾选「继承该角色历史回忆」或「开启平行世界（不继承）」。
- **Prompt 检查器**：新增 `长期回忆（vaultTokens）` 色段与本轮召回明细展示。

### 6.2 沉浸视觉小说剧场（`components/chat/VisualNovelStage.tsx`）
- **一键切换剧场模式**：聊天顶栏或右侧「外观与立绘」提供 `[ 阅读 | 剧场 ]` 模式切换；
- **剧场舞台构图**：
  - **背景层**：平滑淡入展示当前房间背景图或最近生成的剧情 CG；
  - **立绘层**：居中/微偏置渲染角色 `.charx` 立绘（支持表情差分自动切换，保持人物面部完整不被底部台词框裁切）；
  - **底部磨砂台词框**：显示当前发言角色名牌、流式/完整 Markdown 正文、紧凑悬浮控制条（`< 上一轮 / 下一轮 >`、重生成抽卡 `< 1/3 >`、TTS 朗读、生成 CG、查看对话记录弹窗、退出剧场模式）；
  - **移动端（`390×844`）自适应**：窄屏下自动调整立绘缩放与底部台词框高度占比（`max-h-[46dvh]` 内部可滚），保证上半屏角色清晰可见且零横向溢出。
- **普通阅读模式插画卡片 & 灯箱**：有 CG 的消息下方渲染圆角插画缩略卡片，点击放大灯箱支持「设为当前房间背景」「重画」「删除」；未配生图 Provider 时隐藏入口。
- **氛围 BGM 控制器**：右侧「外观与立绘」与剧场模式角落提供轻量化静音/播放开关与音量滑块，切换曲目时做 500ms 音量淡入淡出。

---

## 7. 分阶段执行里程碑（Milestones P6-1 至 P6-5）

### P6-1：Migration v7 + `@tavern/shared` Schema 扩展
- 完成 Migration v7（`memory_vault`、`memory_vault_fts`、`image_providers`、`message_illustrations`、`vault_config_json`）与 `vault`/`illustration`/`chat` Schema。
- 验证：`npm run typecheck && npm run test`

### P6-2：混合长期回忆库引擎与 Prompt 集成（+ 单元测试）
- 实现 `core/vault/`（FTS5 trigram + 双字中文兜底、可选 Embedding RRF 融合、自动提炼去重、跨会话继承控制）、`assembler.ts` 集成与 `/api/vault*` 路由。
- **必测用例**：
  1. 中文**双字词（如“怀表”）与三字以上长词（如“银色怀表”）**均可精准召回；
  2. FTS5 查询含特殊符号（引号/括号/`OR`）时安全转义不报 SQL 语法错误；
  3. 启用 Mock Embedding 时走 RRF 融合排序，Embedding 失败或禁用时无缝降级纯 FTS5；
  4. `inherit_character_vault: false` 时平行世界会话绝对不召回其他会话的回忆；
  5. `pinned: true` 优先注入且总 Token 受 `max_recall_tokens` 约束。
- 验证：`npm run typecheck && npm run test`

### P6-3：按需插画 CG 引擎与氛围音频托管（+ 单元测试）
- 实现 `core/image-gen/`（OpenAI 兼容 / Gemini / ComfyUI 适配、远程图魔数与 15MB 校验、脱敏 CRUD）、Swipe/分支联动清理插画文件以及 `/api/assets/ambience` Range 响应。
- 验证：`npm run typecheck && npm run test`

### P6-4：前端长期回忆档案、插画灯箱、剧场模式与氛围播放器
- 实现 `VaultManager` / 收藏弹窗、生图弹窗与灯箱、`VisualNovelStage.tsx`（桌面 + `390×844` 移动端适配）及氛围音频控制器。
- 验证：`npm run typecheck && npm run test && npm run build`

### P6-5：端到端冒烟验证与 `README.md` 更新
- 完成生产态全链路冒烟（角色开第 1 场会话沉淀回忆 -> 开第 2 场会话继承回忆并验证精准召回 -> 生成 CG 与切 Swipe 同步 -> 进入视觉小说剧场模式与开关氛围音），更新 `README.md`。
- 验证：`npm run typecheck && npm run test && npm run build`

---

## 8. 关键避坑清单（Guardrails）

1. **FTS5 `trigram` 必须补双字词兜底并严格转义查询**：直接把用户输入丢进 `MATCH` 会触发 FTS5 语法异常；`< 3` 字符查询必须走参数化 `LIKE`。
2. **未配 Embedding 必须 100% 离线可用**：不能把向量服务设为强依赖，也不得在 Embedding 报错时阻断聊天或写入。
3. **`image_providers` 与 `embedding_config` 密钥强制脱敏**：与 LLM/TTS Provider 同等安全标准，永不回传明文 `api_key`；远程图片 URL 下载必须校验魔数与 15MB 限制。
4. **插画文件随消息/Swipe/会话同步物理删除**：事务删库成功后清理磁盘上的对应图片，防止长期积累孤儿大文件。
5. **氛围音严禁自动突兀播放**：必须等待用户显式点击播放按钮后再启动 AudioContext/HTMLAudioElement，切歌使用淡入淡出过渡。
6. **严守现有 Phase 1–5 零回归**：默认保持干净聊天阅读模式，未配生图不显示生图入口。

---

## 9. 可直接发给 Codex 的执行指令

```text
请先完整阅读当前目录的 PLAN_PHASE6.md，严格按照其中的 Migration v7、共享 Schema、混合长期回忆库引擎（FTS5 trigram + 双字词兜底 + 可选 Embedding RRF）、按需插画 CG 引擎、氛围音频 Range 托管、REST API 契约、视觉小说剧场模式 UI 规范以及 P6-1 至 P6-5 里程碑，在现有 AI 酒馆代码库上增量实现 Phase 6 功能。

核心要求：
1. 严格按 P6-1 -> P6-5 顺序推进，每完成一个里程碑运行 `npm run typecheck && npm run test`（前端阶段加跑 `npm run build`），全绿后再进入下一阶段。
2. 严守第 8 节 6 条避坑红线：FTS5 必须安全转义并补齐中文双字词兜底；未配 Embedding 必须纯本地 FTS5 零报错可用；`image_providers` 与 `embedding_config` 密钥强制脱敏；插画严格绑定 `(message_id, swipe_index)` 并在删消息/Swipe 时同步清理本地文件；氛围音仅由用户主动点击触发且支持 HTTP Range。
3. 坚持“未启用功能彻底隐身”原则：未配生图服务不显示画图按钮；默认保持干净聊天阅读模式，剧场模式按需一键切换；桌面与 390×844 移动端均无横向溢出且触控热区 >= 40px。
4. 全部完成后运行 `npm run typecheck && npm run test && npm run build` 并做生产态冒烟验证，向我汇报各里程碑实现与测试结果。
```
