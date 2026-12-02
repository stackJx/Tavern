# AI 酒馆 Phase 3 实施计划：生态兼容（Regex 正则 + 对话导入导出）+ 立绘与沉浸背景 + 自托管安全与备份

> 本文档为 AI 酒馆（Tavern）Phase 3 增量演进工程规范，承接 **Phase 2（Migration v3，81 项测试全绿）**，严格按 **P3-1 → P3-5** 顺序执行，零破坏升级现有 `data/tavern.db`。

---

## 1. 目标、前提与设计原则（Overview & Principles）

### 1.1 前提基线
- 已有 Migration `1`（`initial_schema`）、`2`（`provider_model_metadata`）、`3`（`branching_and_memory`）。
- 运行环境：Node.js `>= 24.0.0`（内置 `node:sqlite`、`node:crypto`、`node:zlib`）、`npm` workspaces、Hono、Zod v4（`^4.6.0`）、`fflate`、React 19、Tailwind CSS v4、`radix-ui`、Zustand、`sonner`。

### 1.2 本阶段核心范围
1. **Regex 正则清洗引擎**：兼容导入 SillyTavern Regex JSON，区分「展示态替换（不改库原文）」与「发送态替换（清洗模型输入上下文）」，支持全局与角色绑定。
2. **对话导出与 ST `.jsonl` 导入**：一键将当前分支导出为小说排版 Markdown / TXT / JSON（自动剔除思考链），支持导入 SillyTavern `.jsonl` 聊天记录并完整保留 `swipes`。
3. **`.charx` 立绘差分与沉浸背景**：启用已解压的 `.charx` 资源做侧边立绘/表情差分展示 + 聊天背景图（带磨砂与暗度遮罩保障文字可读性）。
4. **自托管安全与一键整库备份**：可选局域网访问口令锁（`scrypt` 哈希 + HMAC HttpOnly Cookie）与整库 `.zip` 一键导出/恢复（默认脱敏 `api_key`）。
5. **小瑕疵收尾**：
   - 修复 [chat-memory.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chat-memory.ts#L140) 增量压缩 `saved_tokens` 计算偏差（改为按完整覆盖前缀 `estimatedTokens(source) - tokens` 统计）；
   - 在 `.gitignore` 补充 `.DS_Store`。

### 1.3 极简体验铁律（必须遵守）
- **未启用的功能在日常聊天界面彻底隐身**：未配置正则规则时零弹窗零徽章；未开启访问口令时免登录直进；立绘与背景默认关闭（`off`），仅在用户在右侧「外观与立绘」打开时展示。

---

## 2. 数据库迁移设计（Database Schema — Migration v4）

在 [migrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/migrations.ts) 新增幂等 **Migration v4 (`regex_visuals_and_security`)**：

```sql
-- Migration v4: regex_visuals_and_security
CREATE TABLE IF NOT EXISTS regex_scripts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global', -- 'global' | 'character'
  character_id TEXT,
  find_regex TEXT NOT NULL,
  replace_string TEXT NOT NULL DEFAULT '',
  trim_strings_json TEXT NOT NULL DEFAULT '[]',
  apply_to_user INTEGER NOT NULL DEFAULT 0,    -- 0 | 1
  apply_to_ai INTEGER NOT NULL DEFAULT 1,      -- 0 | 1
  apply_to_display INTEGER NOT NULL DEFAULT 1, -- 0 | 1 (仅前端展示态替换，不改原文)
  apply_to_prompt INTEGER NOT NULL DEFAULT 0,  -- 0 | 1 (发送给模型组装历史时替换)
  min_depth INTEGER,                           -- nullable: 仅应用于距末尾 >= min_depth 的消息
  max_depth INTEGER,                           -- nullable: 仅应用于距末尾 <= max_depth 的消息
  enabled INTEGER NOT NULL DEFAULT 1,          -- 0 | 1
  sort_order INTEGER NOT NULL DEFAULT 100,
  extensions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_regex_scripts_scope_order
  ON regex_scripts(scope, character_id, sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE chats ADD COLUMN visual_config_json TEXT NOT NULL DEFAULT '{}';
```

---

## 3. 共享 Schema 与类型扩展（`@tavern/shared`）

### 3.1 `packages/shared/src/schemas/regex.ts`
```ts
export const regexScopeSchema = z.enum(['global', 'character']);

export const regexScriptInputSchema = z.object({
  name: nameSchema,
  scope: regexScopeSchema.default('global'),
  character_id: idSchema.nullable().default(null),
  find_regex: z.string().min(1),
  replace_string: z.string().default(''),
  trim_strings: z.array(z.string()).default([]),
  apply_to_user: z.boolean().default(false),
  apply_to_ai: z.boolean().default(true),
  apply_to_display: z.boolean().default(true),
  apply_to_prompt: z.boolean().default(false),
  min_depth: z.int().nonnegative().nullable().default(null),
  max_depth: z.int().nonnegative().nullable().default(null),
  enabled: z.boolean().default(true),
  sort_order: z.int().default(100),
  extensions: extensionsSchema.default({}),
}).refine((v) => v.scope === 'global' ? v.character_id === null : Boolean(v.character_id), {
  message: 'Character-scoped regex requires character_id',
});

export const regexScriptSchema = regexScriptInputSchema.extend({ id: idSchema, ...timestamps });

export const regexTestRequestSchema = z.object({
  sample: z.string(),
  role: z.enum(['user', 'assistant']).default('assistant'),
  depth: z.int().nonnegative().default(0),
  find_regex: z.string().min(1),
  replace_string: z.string().default(''),
  trim_strings: z.array(z.string()).default([]),
  apply_to_user: z.boolean().default(false),
  apply_to_ai: z.boolean().default(true),
  min_depth: z.int().nonnegative().nullable().default(null),
  max_depth: z.int().nonnegative().nullable().default(null),
});
```

### 3.2 `packages/shared/src/schemas/chat.ts`
新增 `visualConfigSchema` 并加入 `chatInputSchema` / `chatSchema`：
```ts
export const visualConfigSchema = z.object({
  background_path: z.string().nullable().default(null), // e.g. 'backgrounds/xxx.webp' 或 '<charId>/assets/bg.png'
  background_blur: z.int().min(0).max(24).default(6),
  background_dim: z.number().min(0.1).max(0.95).default(0.68),
  portrait_mode: z.enum(['off', 'side', 'overlay']).default('off'),
  portrait_asset_path: z.string().nullable().default(null),
  auto_expression: z.boolean().default(false),
});
export type VisualConfig = z.infer<typeof visualConfigSchema>;
```

### 3.3 `packages/shared/src/schemas/security.ts`
```ts
export const authStatusSchema = z.object({
  enabled: z.boolean(),
  authenticated: z.boolean(),
});

export const authSetupSchema = z.object({
  passcode: z.string().min(4).max(128),
  currentPasscode: z.string().optional(),
});

export const authLoginSchema = z.object({
  passcode: z.string().min(1),
});
```

---

## 4. 核心引擎规格（Core Engine Specifications）

### 4.1 Regex 正则清洗引擎（`apps/server/src/core/regex/`）
1. **ST Regex JSON 兼容导入（`normalize.ts`）**：
   - 支持单条对象 `{ scriptName, findRegex, replaceString, trimStrings, placement, disabled, markdownOnly, promptOnly, minDepth, maxDepth }` 或数组形式（以及角色卡 `extensions.regex_scripts` 内嵌数组）。
   - `placement` 映射：`1` -> `apply_to_user = true`；`2` -> `apply_to_ai = true`。
   - `markdownOnly` / `promptOnly` 映射：
     - 若 `markdownOnly === true && !promptOnly` -> `apply_to_display = true, apply_to_prompt = false`；
     - 若 `promptOnly === true && !markdownOnly` -> `apply_to_display = false, apply_to_prompt = true`；
     - 默认若两者皆 false -> `apply_to_display = true, apply_to_prompt = false`（安全默认：不破坏发给模型的原文）。
   - `enabled = !disabled`。
2. **安全正则执行（`runner.ts`）**：
   - 解析 `/pattern/flags` 格式（无斜杠包裹时默认按 `gm` 处理）。
   - **安全防坑**：
     - 使用 `try/catch` 包裹 `new RegExp()`，非法正则记录 warning 并跳过，绝不中断对话；
     - 限制输入最大长度（如超过 `200_000` 字符跳过或截断）与单会话激活规则上限（如 100 条），并跳过零长度无限匹配风险；
     - 执行 `trim_strings`：从匹配到的子串中先移除 `trim_strings` 列表内的字符串，再支持替换模板中的 `{{match}}` 占位符。
   - **两条独立执行管线**：
     - **展示管线（Display）**：前端对收到的消息正文渲染 Markdown 前按顺序应用 `apply_to_display = true` 规则（**不修改数据库与编辑态原文**，用户点“编辑消息”时仍看到原始正文）；
     - **发送管线（Prompt）**：在 `assemblePrompt` 组装 `history` 消息时，应用 `apply_to_prompt = true` 规则（按消息倒数深度校验 `min_depth` / `max_depth`）。

### 4.2 对话导出与 ST `.jsonl` 导入（`apps/server/src/core/chat-transfer/`）
1. **导出接口 `GET /api/chats/:chatId/export?format=markdown|txt|json`**：
   - 仅导出当前激活分支路径（`listActivePath`），并按 `Content-Disposition` 安全文件名下载：
   - `markdown`：标题（`# <chat.title>`）+ 角色与人设元信息 + 逐条剧情段落（`**角色名：**\n正文`，**自动跳过 `metadata.reasoning` 思考链**）；
   - `txt`：纯文本小说阅读版；
   - `json`：包含会话配置、完整消息树节点与激活检查点记忆的完整导出包。
2. **ST `.jsonl` 导入 `POST /api/chats/import`**：
   - `multipart/form-data` 上传 `.jsonl`（大小限制 20MB）并传 `character_id`；
   - 第 1 行读取会话元信息（`chat_metadata` / `character_name`），后续每行解析 `is_user`, `is_system`, `name`, `mes`, `swipes`, `swipe_id`, `send_date`；
   - 若行内包含 `swipes` 数组，完整写入 `messages.swipes_json` 与 `active_swipe_index`（钳位至合法下标），并按顺序串联 `parent_id` 与 `active_leaf_message_id`。

### 4.3 `.charx` 立绘差分与沉浸背景（`routes/assets.ts` + `routes/chats.ts`）
1. **背景图上传与访问**：
   - 新增 `POST /api/assets/backgrounds`（复用 `validateAvatar` 校验 PNG/JPG/WebP/GIF 格式与 5MB 上限）存储至 `data/assets/backgrounds/<id>.<ext>`；
   - 新增 `GET /api/assets/backgrounds` 列出可用背景图，及 `GET /api/assets/backgrounds/:filename` 与 `DELETE /api/assets/backgrounds/:filename`（严格使用 `realpath` 校验防穿越）。
2. **角色立绘与表情差分匹配**：
   - 在 `GET /api/characters/:id` 或前端直接利用 `character.assets`（过滤出图片类型 `.png/.jpg/.webp/.gif`）提供立绘清单；
   - 当 `visual_config.portrait_mode !== 'off'` 且开启 `auto_expression` 时，前端/辅助函数根据最后一条助手消息内容中出现的表情关键词或 `[表情名]` 标记（例如匹配 `asset.name` 如 `happy`、`sad`、`angry`），平滑切换侧边立绘，找不到匹配时回退 `portrait_asset_path` 或主头像。

### 4.4 可选局域网访问口令锁（`apps/server/src/core/auth/` + `app.ts`）
1. **存储与哈希**：
   - 口令配置保存在 `app_settings`（`key = 'auth_config'`）：`{ enabled: boolean, saltHex: string, hashHex: string, secretHex: string }`。
   - 使用 Node 内置 `crypto.scryptSync(passcode, saltHex, 64)` 生成不可逆哈希，比对时使用 `crypto.timingSafeEqual`。
2. **无状态签名 Cookie**：
   - 登录成功下发 `Set-Cookie: tavern_session=<payloadB64>.<hmacHex>; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`（**注意：为兼容局域网 `http://<LAN_IP>:3001` 手机访问，不要强加 `Secure` 属性**）。
3. **中间件放行白名单与限流**：
   - 若 `auth_config.enabled !== true`：直接 `next()`；
   - 若已开启：仅放行 `GET /api/health`、`/api/auth/*` 及前端静态页面/JS/CSS 入口；其余 `/api/*` 未通过 Cookie 校验统一返回 `401 AUTH_REQUIRED`；
   - `/api/auth/login` 增加内存滑动窗口限流（单 IP 1 分钟最多尝试 10 次，超出返回 `429 RATE_LIMITED`）。

### 4.5 一键整库备份与恢复（`apps/server/src/core/backup/`）
1. **导出整库 `GET /api/backup/export?includeSecrets=false`**：
   - 在临时目录执行 SQLite `VACUUM INTO '<tmp>/tavern.db'` 获取一致性热备快照；
   - 若 `includeSecrets !== 'true'`（默认安全脱敏），在临时快照库中执行 `UPDATE providers SET api_key = '', extra_headers_json = '{}'` 脱敏，以及清除 `app_settings` 中的 `auth_config`，防止用户把带密钥的备份误分享给别人；
   - 使用 `fflate.zipSync` 将快照 `tavern.db` + `data/assets/` 下所有资源打包，附带 `manifest.json`（版本号、导出时间、是否含密钥），以 `tavern-backup-YYYYMMDD-HHmm.zip` 下载返回。
2. **恢复整库 `POST /api/backup/restore`**：
   - 先通过 `fflate.unzipSync` 校验体积上限（如 200MB）与 Zip Slip；
   - 检查必须存在 `tavern.db`（验证前 16 字节 SQLite 魔数 `"SQLite format 3\0"` 且能通过 `SELECT name FROM sqlite_master` 读取核心表 `characters`, `chats`, `messages`）；
   - 先将当前 `data/tavern.db` 与 `data/assets` 移动为回滚备份，写入恢复文件后**立即执行 `migrate(newDb)`** 自动兼容旧版备份（如从 v2/v3 备份恢复到 v4），切换 DB 单例引用并清理临时目录；若任一步失败自动回滚。

### 4.6 顺手修复 2 处小细节
1. [chat-memory.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chat-memory.ts#L140)：将增量压缩 `saved_tokens` 从 `Math.max(0, estimatedTokens(pending) - tokens)` 修正为 `Math.max(0, estimatedTokens(source) - tokens)`，与全量覆盖口径统一。
2. `.gitignore`：追加 `.DS_Store`。

---

## 5. REST API 契约（API Specification）

| 模块 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **Regex** | `GET /api/regex` | 支持 `?scope=global\|character&characterId=` 过滤 |
| | `POST /api/regex` / `PATCH /api/regex/:id` / `DELETE /api/regex/:id` | 正则规则 CRUD |
| | `POST /api/regex/import` | 导入 ST Regex JSON（单条或数组），支持指定 `scope` 与 `character_id` |
| | `GET /api/regex/export` | 导出 ST 兼容 Regex JSON 数组 |
| | `POST /api/regex/test` | 实时测试正则匹配与替换结果（含耗时与 warning） |
| **导出/导入** | `GET /api/chats/:chatId/export` | `?format=markdown\|txt\|json` 导出当前激活分支或完整树 |
| | `POST /api/chats/import` | 上传 ST `.jsonl` 导入为新会话（需传 `character_id`） |
| **背景资源** | `GET /api/assets/backgrounds` | 列出已上传通用背景图列表 |
| | `POST /api/assets/backgrounds` | 上传新背景图 |
| | `GET /api/assets/backgrounds/:name` / `DELETE ...` | 读取或删除背景图 |
| **安全口令** | `GET /api/auth/status` | 返回 `{ enabled, authenticated }` |
| | `POST /api/auth/setup` | 首次设置或修改访问口令 |
| | `POST /api/auth/login` / `POST /api/auth/logout` | 登录写 Cookie / 登出清 Cookie |
| | `POST /api/auth/disable` | 验证当前口令后关闭口令锁 |
| **整库备份** | `GET /api/backup/export` | `?includeSecrets=false\|true` 导出 `.zip` 完整备份 |
| | `POST /api/backup/restore` | 上传 `.zip` 校验并原子恢复整库与资源 |

---

## 6. 前端 UI/UX 增量规格（UI/UX Specification）

1. **正则管理视图（`components/regex/RegexManager.tsx`）**：
   - 收纳在左侧栏底部「工作台设置」中（与世界书/预设并列，不占顶部主导航）。
   - 支持按全局 / 指定角色筛选、开关启停、上下排序、一键导入 ST Regex JSON，以及右侧/弹窗「实时测试器」。
2. **对话导出与导入**：
   - 聊天页面右上角 `...` 菜单增加「导出对话（Markdown / TXT / JSON）」；
   - 角色详情或新建对话区增加「导入 ST `.jsonl` 记录」。
3. **沉浸视觉（`ChatView.tsx` & `ContextDrawer.tsx`）**：
   - 右侧 `ContextDrawer` 新增默认折叠的「外观与立绘」卡片：选择/上传背景图、调节模糊度/遮罩暗度滑块、开关桌面侧边立绘（支持从当前角色 `.charx` 资源选图 + 开启自动表情差分）。
   - 仅桌面端在聊天阅读区旁优雅渲染半透明侧边立绘（`pointer-events-none`，移动端自动隐藏立绘或缩为头像，确保 `390×844` 阅读区宽敞不遮挡）。
4. **访问口令锁与整库备份（`components/settings/SystemSettingsModal.tsx` + `AuthGate.tsx`）**：
   - 在左侧栏底部设置区新增「安全与备份」入口弹窗：一键设置/关闭访问口令、下载脱敏或完整 `.zip` 备份、上传 `.zip` 恢复；
   - 仅当服务端返回 `enabled && !authenticated`（或接口返回 `401`）时展示全屏极简毛玻璃口令解锁框。

---

## 7. 分阶段执行里程碑（Milestones P3-1 至 P3-5）

### P3-1：Migration v4 + `@tavern/shared` Schema + 2 处细节修复
- 修复 `chat-memory.ts` 增量 `saved_tokens` 计算与 `.gitignore`；完成 Migration v4、`regex`/`security`/`visual_config` Schema。
- 验证：`npm run typecheck && npm run test`

### P3-2：Regex 引擎与对话导入导出（+ 单元测试）
- 实现 `core/regex/`（ST JSON 导入、展示/发送管线分离、深度过滤、非法正则容错）与 `core/chat-transfer/`（Markdown/TXT/JSON 导出 + ST `.jsonl` 导入保留 `swipes`），以及 `prompt/assembler.ts` 发送态正则接入。
- 验证：`npm run typecheck && npm run test`

### P3-3：访问口令鉴权、背景资源与整库 `.zip` 备份恢复（+ 单元测试）
- 实现 `core/auth/`（`scrypt` + HMAC Cookie + 限流）、`routes/assets.ts` 背景上传读取、`core/backup/`（`VACUUM INTO` + `fflate` 脱敏备份与原子恢复校验）。
- 重点测试：未开锁全放行；开锁后 `/api/health` 放行而 `/api/chats` 拦截 401；导出默认不带 `api_key`；非法/Zip Slip 备份包被拒绝。
- 验证：`npm run typecheck && npm run test`

### P3-4：前端 Regex、导出导入、立绘背景、安全备份 UI 落地
- 实现前端全部页面与组件，保证默认极简（未配置功能不露面）、移动端 `390×844` 零横向溢出、触控热区 `>= 40px`。
- 验证：`npm run typecheck && npm run test && npm run build`

### P3-5：全链路端到端冒烟验证与 `README.md` 更新
- 验证口令开启/登录/登出、Regex 展示清洗不改库原文、导出 Markdown 与恢复备份、生产态静态服务。
- 验证：`npm run typecheck && npm run test && npm run build`

---

## 8. 关键避坑清单（Guardrails）

1. **Regex 展示替换严禁改写数据库或编辑器原文**：点编辑消息必须还原原始文本。
2. **Cookie 鉴权严禁强加 `Secure` 旗标**：局域网手机通过 `http://192.168.x.x:3001` 访问，强加 `Secure` 会导致浏览器拒收 Cookie 无法登录。
3. **备份导出默认必须脱敏 `api_key` 与 `auth_config`**：避免用户分享备份文件意外泄露个人密钥。
4. **备份恢复必须做原子回滚与 Zip Slip / SQLite 头校验**：禁止直接覆盖正在写入的 WAL 数据库而未切换连接或回滚保护。
5. **严禁破坏既有 Phase 1–2 81 项测试**：保持已有接口契约 100% 向后兼容。

---

## 9. 可直接发给 Codex 的执行指令

```text
请先完整阅读当前目录的 PLAN_PHASE3.md，严格按照其中的 Migration v4、共享 Schema、Regex 引擎、对话导出与 ST .jsonl 导入、背景与立绘、局域网访问口令、整库 .zip 备份恢复以及 P3-1 至 P3-5 里程碑，在现有 AI 酒馆代码库上增量实现 Phase 3 功能。

核心要求：
1. 严格按 P3-1 -> P3-5 顺序推进，每完成一个里程碑运行 `npm run typecheck && npm run test`（前端阶段加跑 `npm run build`），全绿再进入下一阶段。
2. 严守第 8 节 5 条避坑红线：Regex 展示清洗绝不修改数据库原文；Session Cookie 不强制 Secure 以兼容局域网 HTTP；备份导出默认脱敏 API Key；备份恢复需校验 SQLite 合法性并支持失败回滚。
3. 坚持“默认极简 + 未启用功能彻底隐身”原则：未开启口令免登录；未启用立绘/背景时零界面干扰；桌面与 390×844 移动端均无横向溢出且触控热区 >= 40px。
4. 全部完成后运行 `npm run typecheck && npm run test && npm run build` 并做生产态冒烟验证，向我汇报各里程碑实现与测试结果。
```
