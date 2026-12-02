# Tavern 便捷管理（删除/重命名/批量清理）与角色/世界 AI 生图升级计划（Migration v10）

> 本文档面向实现与测试阶段（Codex 可直接按里程碑逐步落地）。严格延续现有工程约定：Node.js v24 内置 `node:sqlite` + `npm` workspaces + Hono + Zod v4 + `fflate` + React 19 + Radix UI；严禁引入 `better-sqlite3`、`pnpm`、`axios`、`window.confirm` / `window.alert` / `window.prompt`。

---

## 1. 目标与核心设计原则

### 1.1 需求背景与范围总览
- **模块 A：便捷删除与生命周期管理**
  - 解决当前管理操作分散或受阻的痛点：
    - 角色卡片缺少直接删除入口（需点进编辑抽屉 → 第 4 个 Tab），且角色处于群聊时仅直接返回 `409 CHARACTER_IN_GROUP` 而无影响预览与引导清理；
    - 侧边栏会话缺少快捷重命名与批量勾选删除，手机端聊天顶栏缺少快速管理当前会话的菜单，2 人群聊移除成员触发 `409 MIN_GROUP_SIZE` 时缺少一键解散/删除入口；
    - 世界书列表与词条缺少快捷删除、`delete-impact` 提示与批量勾选删除；
    - 核对并补齐人设卡与 AI 共创工坊历史草稿的快捷删除确认流。
- **模块 B：角色与世界 AI 生图（拓展 `image-gen`）**
  - 复用 Phase 6 已建立的 `image_providers`（支持 `openai_compatible` / `gemini` / `comfyui` + DNS 钉扎 SSRF 防护 `downloadImage` + `detectImage` 魔数校验 + `CredentialFilter` 与 API Key 脱敏），将 AI 生图从“仅单条消息 CG 插画”全面拓展到：
    1. **角色生图**：头像（`avatar`）、视觉小说主立绘（`portrait`）、表情差分立绘（`expression`，直接写入 `characters.assets` 兼容既有 `embedded://` 资产机制与视觉小说剧场）；
    2. **世界书生图**：世界封面（`cover`）、世界场景画廊（`scene`）、单条词条插画（`entry`），并支持一键推广保存到通用聊天背景库或直接用于聊天背景；
    3. **多轮 AI 共创工坊预生图**：在未正式保存角色卡或世界书前即可针对当前草稿生图预览，点击「应用保存」时自动随草稿迁移为角色头像或世界书封面。

### 1.2 工程铁律
1. **默认极简 + 无服务隐身**：角色卡、侧边栏、世界书列表默认仅保留紧凑的 `...` 更多菜单与按需开启的「批量管理」开关，避免卡片按钮堆砌；未配置 `image_providers` 时默认主界面保持零噪音，仅在编辑器或主动点击「AI 生图」入口时展示简洁提示卡片并一键直达「系统设置 → 媒体与生图」。
2. **零禁用依赖与零原生弹窗**：所有确认交互统一使用 `ConfirmDialog` 或自定义 `Dialog`，严禁 `window.confirm` / `window.alert` / `window.prompt`。
3. **云端多用户严格隔离 (`TAVERN_MODE=local | cloud`)**：
   - `player` 仅可重命名、删除、批量删除自己 `owner_user_id` 名下的会话与人设；
   - 角色删除、世界书删除、角色/世界/共创生图严格限定 `local` 模式或云端 `admin`；
   - 云端 `player` 禁止访问 `/api/assets/lorebooks/*` 与 `/api/assets/creator-drafts/*`（防止受保护世界书或未发布草稿信息泄露）；已发布角色的立绘与表情差分资产继续通过 `canReadCharacterAsset()` 自动放行，无缝服务视觉小说剧场。
4. **零孤儿文件与零悬空引用**：删除角色、会话、世界书、词条、共创会话或单张美术资源时，必须在事务提交后同步清理对应的磁盘物理文件，并清空所有引用该路径的 `chat.visual_config.background_path` / `chat.visual_config.portrait_asset_path`。

---

## 2. 数据库迁移：Migration v10 (`management_and_world_character_art`)

### 2.1 `apps/server/src/db/migrations.ts`
- 将 `export const schemaVersion = 9;` 升级为 `10`。
- 新增 `managementAndArtSql` 并在 `migrate(db)` 末尾追加版本 `10` 分支：
  ```sql
  ALTER TABLE lorebooks ADD COLUMN cover_path TEXT;
  ALTER TABLE lorebooks ADD COLUMN assets_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE lorebook_entries ADD COLUMN image_path TEXT;
  ALTER TABLE ai_creator_sessions ADD COLUMN draft_art_path TEXT;
  ```
- 记录迁移元数据：
  ```ts
  if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 10)) {
    db.exec(managementAndArtSql);
    run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 10, 'management_and_world_character_art', new Date().toISOString());
  }
  ```

### 2.2 备份恢复校验同步 (`apps/server/src/core/backup/index.ts`)
- 在 `validate(db, current = true)` 块内补充 v10 列校验探针：
  ```ts
  db.prepare('SELECT cover_path, assets_json FROM lorebooks LIMIT 0');
  db.prepare('SELECT image_path FROM lorebook_entries LIMIT 0');
  db.prepare('SELECT draft_art_path FROM ai_creator_sessions LIMIT 0');
  ```
- `exportBackup()` 已递归遍历 `data/assets/**` 且执行 `safeBackupPath()` 校验，新增目录 `data/assets/lorebooks/**` 与 `data/assets/creator-drafts/**` 将自动随 ZIP 全量导出并安全恢复。

### 2.3 仓储层同步
- `apps/server/src/db/repositories/lorebook.repo.ts`：
  - 将 `lorebooks` 的 `records()` 配置更新为 `json: { extensions: {}, assets: [] }`，保证 `assets_json` ↔ `assets` 自动序列化与默认值解析；
  - 确认 `cover_path`（在 `lorebooks` 表）与 `image_path`（在 `lorebook_entries` 表）通过 `lorebookSchema` / `loreEntrySchema` 正常存取。
- `apps/server/src/db/repositories/ai-creator.repo.ts`：
  - 确认 `draft_art_path` 字段随 `aiCreatorSessionSchema` 正常写入与读取。

---

## 3. 共享协议与 Zod Schema (`packages/shared`)

### 3.1 世界书 Schema 扩展 (`packages/shared/src/schemas/lorebook.ts`)
- 新增 `lorebookAssetSchema`：
  ```ts
  export const lorebookAssetSchema = z.object({
    id: idSchema,
    title: z.string().trim().min(1).max(120).default('世界场景'),
    prompt: z.string().max(4000).default(''),
    style: z.string().max(60).default('anime'),
    aspect_ratio: z.enum(['1:1', '3:4', '16:9']).default('16:9'),
    asset_path: z.string().min(1),
    created_at: z.string(),
  });
  ```
- `lorebookSchema` 扩展字段（保持 `lorebookInputSchema` 不直接暴露 `cover_path` / `assets` 写入，防止客户端伪造相对路径）：
  - `cover_path: z.string().nullable().default(null)`
  - `assets: z.array(lorebookAssetSchema).default([])`
- `loreEntrySchema` 扩展字段（同样不放入 `loreEntryInputSchema`）：
  - `image_path: z.string().nullable().default(null)`
- 导出类型 `LorebookAsset = z.infer<typeof lorebookAssetSchema>`。

### 3.2 共创会话 Schema 扩展 (`packages/shared/src/schemas/ai-creator.ts`)
- `aiCreatorSessionSchema` 增加：
  - `draft_art_path: z.string().nullable().default(null)`

### 3.3 新增生图与批量管理 Schema (`packages/shared/src/schemas/art.ts`)
新建该文件并从 `packages/shared/src/index.ts` 重新导出：
- 通用枚举与常量：
  - `artAspectRatioSchema = z.enum(['1:1', '3:4', '16:9'])`
  - `artStyleSchema = z.enum(['anime', 'cinematic', 'watercolor', 'noir'])`
  - `characterArtTargetSchema = z.enum(['avatar', 'portrait', 'expression'])`
  - `characterExpressionPresets = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'shy', 'smirk', 'thinking'] as const`
  - `worldArtTargetSchema = z.enum(['cover', 'scene', 'entry'])`
- 角色生图请求 Schema：
  - `characterArtPromptRequestSchema`:
    ```ts
    z.object({
      target: characterArtTargetSchema,
      expression_name: z.string().trim().min(1).max(40).optional(),
      style: artStyleSchema.default('anime'),
      extra_notes: z.string().max(1000).default(''),
      provider_id: idSchema.optional(),
      model_override: z.string().max(200).optional(),
    })
    ```
  - `characterArtGenerateRequestSchema`:
    ```ts
    z.object({
      target: characterArtTargetSchema,
      expression_name: z.string().trim().min(1).max(40).optional(),
      style: artStyleSchema.default('anime'),
      aspect_ratio: artAspectRatioSchema.default('3:4'),
      prompt: z.string().trim().max(4000).optional(),
      provider_id: idSchema.optional(),
      set_as_avatar: z.boolean().default(false),
    })
    ```
- 世界书生图请求 Schema：
  - `worldArtPromptRequestSchema`:
    ```ts
    z.object({
      target: worldArtTargetSchema,
      entry_id: idSchema.optional(),
      title: z.string().trim().max(120).optional(),
      style: artStyleSchema.default('anime'),
      extra_notes: z.string().max(1000).default(''),
      provider_id: idSchema.optional(),
      model_override: z.string().max(200).optional(),
    })
    ```
  - `worldArtGenerateRequestSchema`:
    ```ts
    z.object({
      target: worldArtTargetSchema,
      entry_id: idSchema.optional(),
      title: z.string().trim().max(120).optional(),
      style: artStyleSchema.default('anime'),
      aspect_ratio: artAspectRatioSchema.default('16:9'),
      prompt: z.string().trim().max(4000).optional(),
      provider_id: idSchema.optional(),
    })
    ```
  - `worldArtDeleteRequestSchema`:
    ```ts
    z.object({
      target: worldArtTargetSchema,
      asset_id: idSchema.optional(),
      entry_id: idSchema.optional(),
    })
    ```
- 共创工坊生图请求 Schema：
  - `creatorDraftArtPromptRequestSchema`: `{ style, extra_notes, provider_id?, model_override? }`
  - `creatorDraftArtGenerateRequestSchema`: `{ style, aspect_ratio, prompt?, provider_id? }`
- 批量删除与影响分析 Schema：
  - `batchDeleteIdsSchema = z.object({ ids: z.array(idSchema).min(1).max(100) })`
  - `batchDeleteCharactersSchema = batchDeleteIdsSchema.extend({ force: z.boolean().default(false), delete_embedded_lorebooks: z.boolean().default(false) })`
  - `characterDeleteImpactSchema`、`lorebookDeleteImpactSchema`、`batchDeleteResultSchema`（`{ deleted_ids: string[], skipped: Array<{ id: string, code: string, message: string, details?: unknown }> }`）

---

## 4. 后端核心实现设计

### 4.1 统一物理文件安全助手 (`apps/server/src/core/image-gen/art-files.ts`)
集中管理三类目录，全部校验 `realpathSync(root)` 防符号链接逃逸，目录权限 `0o700`、文件权限 `0o600`、`flag: 'wx'` 防止覆写：
1. **角色生图资产目录 (`<assetRoot>/<charId>/`)**：
   - `avatar`：`avatar-ai-<nanoid>.<ext>`（写入 `characters.avatar_path = "<charId>/avatar-ai-<nanoid>.<ext>"`）
   - `portrait`：`assets/portraits/portrait-<nanoid>.<ext>`（写入 `characters.assets`，`type: 'portrait'`，`uri: 'embedded://assets/portraits/portrait-<nanoid>.<ext>'`）
   - `expression`：`assets/emotions/<slug>-<nanoid>.<ext>`（写入 `characters.assets`，`type: 'emotion'`，`name: expressionName`，`uri: 'embedded://assets/emotions/<slug>-<nanoid>.<ext>'`，其中 `<slug>` 仅保留安全 ASCII / 字母数字连字符）
2. **世界书美术资产目录 (`<assetRoot>/lorebooks/<lorebookId>/`)**：
   - `cover`：`cover-<nanoid>.<ext>`（相对路径 `lorebooks/<lorebookId>/cover-<nanoid>.<ext>`）
   - `scene`：`scene-<nanoid>.<ext>`（相对路径 `lorebooks/<lorebookId>/scene-<nanoid>.<ext>`）
   - `entry`：`entry-<entryId>-<nanoid>.<ext>`（相对路径 `lorebooks/<lorebookId>/entry-<entryId>-<nanoid>.<ext>`）
3. **共创工坊临时配图目录 (`<assetRoot>/creator-drafts/<sessionId>/`)**：
   - 预览图：`art-<nanoid>.<ext>`（相对路径 `creator-drafts/<sessionId>/art-<nanoid>.<ext>`）

提供关键工具函数：
- `saveCharacterArtFile(assetRoot, characterId, target, ext, bytes, expressionName?)`
- `removeCharacterRelativeAsset(assetRoot, characterId, relativeFromCharDir)`
- `saveLorebookArt(assetRoot, lorebookId, kind, ext, bytes, entryId?)`
- `removeLorebookArtFiles(assetRoot, relativePaths)` / `removeLorebookDir(assetRoot, lorebookId)`
- `saveCreatorDraftArt(assetRoot, sessionId, ext, bytes)` / `removeCreatorDraftDir(assetRoot, sessionId)` / `removeCreatorDraftArtFile(assetRoot, relativePath)`
- `copyCreatorArtToCharacter(assetRoot, sourceRelativePath, characterId)` -> 返回新 `avatar_path`（失败时清理新文件）
- `copyCreatorArtToLorebook(assetRoot, sourceRelativePath, lorebookId)` -> 返回新 `cover_path`
- `promoteLorebookArtToBackground(assetRoot, sourceRelativePath)` -> 复制至 `data/assets/backgrounds/<nanoid>.<ext>`，返回 `{ name, path }`
- `clearDanglingVisualPaths(repos, removedPathsOrPrefixes)`:
  - 遍历 `chats.list()`，当 `chat.visual_config.background_path` 或 `chat.visual_config.portrait_asset_path` 精确命中或以已删除目录前缀开头时，将其置 `null` 并持久化。

### 4.2 删除与批量管理升级

#### 4.2.1 角色影响分析、引导删除与批量删除 (`apps/server/src/routes/characters.ts` & `apps/server/src/app.ts`)
- 新增 `GET /api/characters/:id/delete-impact`（仅 `!isPlayer()`）：
  - 返回：
    ```ts
    {
      solo_chat_count: number,
      groups: Array<{ id: string; title: string; participant_count: number; will_delete_group: boolean }>,
      other_user_chat_count: number,
      exclusive_embedded_lorebook: { id: string; name: string } | null
    }
    ```
  - 其中 `will_delete_group = participant_count <= 2`（低于 2 人后群聊无法维持）；`exclusive_embedded_lorebook` 检查 `character.embedded_lorebook_id` 是否未被任何其他角色或群聊/外链独占。
- 升级 `DELETE /api/characters/:id` 支持查询参数 `?force=true&deleteEmbeddedLorebook=true`：
  - 将原先 `app.ts` 的简单 `beforeDelete(id)` 升级为结构化前置检查：
    1. 云端模式下若存在非当前管理员名下的会话（`other_user_chat_count > 0`），始终返回 `409 CHARACTER_IN_USE`（`details: { other_user_chat_count }`），即使 `force=true` 也不静默强删其他玩家会话，要求先下架或处理；
    2. 若角色存在于群聊且未传 `force=true`，返回 `409 CHARACTER_IN_GROUP` 并附带 `details: { groups }` 供前端展示具体受影响群聊；
    3. 当 `force=true`（或无群聊阻碍）时：收集全部受影响单聊和即将受影响/解散的群聊，全部调用 `requireIdle(active, chat.id)`（任一正在生成即返回 `409 GENERATION_ACTIVE`），对活跃摘要调用 `summaries.get(chat.id)?.abort()`；
    4. 事务内处理：
       - 对于 `participant_count >= 3` 的群聊：先移除该参与者，若 `chat.character_id === id` 则将 `chat.character_id` 顺位更新为首位剩余成员，保留群聊与历史消息；
       - 对于 `participant_count <= 2` 的群聊：收集其 CG 文件后执行 `chats.remove(group.id)`；
       - 清空记忆库索引 `memoryRepository(db).clearCharacterIndex(id)`、删除单聊并收集 CG 文件、执行 `characters.remove(id)`；
       - 若 `deleteEmbeddedLorebook=true` 且该内嵌世界书未被其他角色复用，删除该世界书并记录 `lorebooks/<bookId>/` 目录待清理；
       - 调用 `clearDanglingVisualPaths(...)`；
    5. 事务外使用 `.deleted-<nanoid>` 原子重命名+回滚模式清理角色目录、CG 文件及待删除的内嵌世界书资产目录。
- 新增 `POST /api/characters/batch-delete`（body `batchDeleteCharactersSchema`）：
  - 逐项复核权限、冲突与空闲状态：存在 `CHARACTER_IN_USE` / `CHARACTER_IN_GROUP`（未开启 `force`）/ `GENERATION_ACTIVE` / `NOT_FOUND` 的项记入 `skipped`，其余合法项执行完整事务与磁盘清理并返回 `deleted_ids`。

#### 4.2.2 会话重命名与批量删除 (`apps/server/src/routes/chats.ts`, `apps/server/src/app.ts`, `apps/server/src/core/shield/sanitize.ts`)
- 新增 `POST /api/chats/batch-delete`（body `batchDeleteIdsSchema`）：
  - 逐个通过 `repos.chats.get(id)` 检查存在性与访问归属（在云端 `cloudScope` 下，玩家仅能读取自己名下的会话；且需校验玩家对应角色仍为 `is_published`）；
  - 若 `active.has(id)`（正在生成流），记入 `skipped: [{ id, code: 'GENERATION_ACTIVE', message }]`；
  - 对其余合法会话中止 `summaries.get(id)?.abort()`，收集 `chats.illustrations.list(id)` 物理路径；
  - 事务内依次 `chats.remove(id)` 与 `clearDeletedIllustrationBackgrounds(repos, cgFiles)`；
  - 事务外调用 `removeIllustrationFiles(assetRoot, cgFiles)`，返回 `{ deleted_ids, skipped }`。
- **关键路由与云端守卫修复**：
  - `apps/server/src/app.ts` 第 86–87 行：`chatMatch` 资源 ID 提取逻辑必须同时排除 `'/api/chats/import'` 与 `'/api/chats/batch-delete'`，否则云端请求会被误当成不存在的 `chatId = "batch-delete"` 返回 `404`；
  - `apps/server/src/core/shield/sanitize.ts` `playerRouteAllowed()`：显式放行 `method === 'POST' && path === '/api/chats/batch-delete'`。

#### 4.2.3 世界书与词条删除升级 (`apps/server/src/routes/lorebooks.ts`)
- `lorebookRoutes(db, repos, assetRoot)` 新增 `assetRoot` 参数（同步更新 `app.ts` 调用）。
- 新增 `GET /api/lorebooks/:id/delete-impact`：返回 `{ bound_character_count, embedded_character_name, referenced_background_chat_count, entry_count }`。
- 升级 `DELETE /api/lorebooks/:id`：收集引用 `lorebooks/<id>/` 的悬空聊天背景并置空，事务删除世界书后调用 `removeLorebookDir(assetRoot, id)` 清理磁盘目录。
- 升级 `DELETE /api/lorebooks/:id/entries/:entryId`：删除词条时同时收集其 `image_path`，清理悬空聊天背景及对应物理文件。
- 新增：
  - `POST /api/lorebooks/batch-delete`（body `batchDeleteIdsSchema`）
  - `POST /api/lorebooks/:id/entries/batch-delete`（body `batchDeleteIdsSchema`）
  均执行事务删除、悬空背景清理、磁盘文件删除并返回 `{ deleted_ids, skipped }`。

---

### 4.3 角色 AI 生图引擎 (`apps/server/src/core/image-gen/character-art.ts` + 路由挂载于 `characters.ts`)
- **两步式 Prompt 生成 (`buildCharacterArtPrompt`)**：
  - 读取 `character.name`, `character.description`, `character.personality`, `character.scenario`, `character.tags` + `target` + `expression_name` + `imageStyles[style]` + `extra_notes`：
    - `avatar`：强调聚焦人物头肩/半身构图、神态鲜明、细节丰富；
    - `portrait`：强调人物半身/立姿视觉小说立绘（clean background / simple studio backdrop 便于叠加剧场场景）；
    - `expression`：强调整体人设外形特征保持一致，重点刻画指定情绪 `expression_name`（如 `happy`、`shy`、`angry`）的眼神与表情变化；
  - 优先复用默认（或指定）文本 LLM + `generateDraft` 生成 60–120 词简洁英文生图 Prompt（不含任何秘钥与角色私有控制指令头）；
  - **无文本 LLM 确定性降级**：若用户仅配置了生图服务商而未配置文本 LLM（或 LLM 调用失败），自动使用干净的模板组合英文特征词与 `imageStyles[style]`（返回 `{ prompt, fallback: true }`），保证功能始终可用。
- **路由端点（挂载于 `/api/characters`）**：
  - `POST /api/characters/:id/art/prompt` -> `{ prompt, fallback }`
  - `POST /api/characters/:id/art/generate`：
    - 校验存在可用 `image_provider`（未配置时返回 `409 IMAGE_PROVIDER_REQUIRED`）；
    - 若 `target === 'expression'`，要求 `expression_name` 非空；
    - 使用传入 `prompt` 或自动调用 `buildCharacterArtPrompt`；
    - 调用现有 `generateImage(fetcher, imageProvider, finalPrompt, aspect_ratio, AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(90_000)]))`；
    - 调用 `saveCharacterArtFile(...)` 落盘；
    - 事务更新 `characters`：
      - `target === 'avatar'`：更新 `avatar_path` 并清理旧的非 `assets` 头像；
      - `target === 'portrait' | 'expression'`：在 `characters.assets` 末尾追加 `{ type: target === 'portrait' ? 'portrait' : 'emotion', name, uri: 'embedded://' + relFromCharDir, ext }`；若 `set_as_avatar: true` 同步更新 `avatar_path`；
    - 若 DB 更新失败，立即清理刚落盘的新图片；
    - 返回 `{ character: detail(id), asset: { target, uri, asset_path, name, prompt: finalPrompt, style, aspect_ratio } }`。
  - `POST /api/characters/:id/avatar-from-asset`（body `{ uri: string }`）：校验 `uri` 存在于该角色 `assets` 后直接切换为主头像 `avatar_path`。
  - `DELETE /api/characters/:id/assets`（body `{ uri: string }`）：从 `characters.assets` 移除项，清理引用它的 `avatar_path` 与聊天 `portrait_asset_path`，若磁盘文件无其他引用则物理删除。

---

### 4.4 世界书 AI 生图引擎 (`apps/server/src/core/image-gen/world-art.ts` + 路由挂载于 `lorebooks.ts`)
- **两步式 Prompt 生成 (`buildWorldArtPrompt`)**：
  - `cover`：提炼世界书 `name`、`description` 与前 8 条启用词条关键词/概述；
  - `scene`：围绕场景名称 `title`、`extra_notes` 与世界观基调，强约束“no text, no watermark, atmospheric environment illustration”；
  - `entry`：校验 `entry_id` 属于该世界书，结合 `entry.name`、`entry.keys`、`entry.content` 与世界书总体风格提炼环境/器物/势力概念图；
  - 同样提供 LLM 提炼 + 无文本模型确定性回退。
- **路由端点（挂载于 `/api/lorebooks`）**：
  - `POST /api/lorebooks/:id/art/prompt`
  - `POST /api/lorebooks/:id/art/generate`：
    - `target === 'cover'`：保存后更新 `lorebooks.cover_path`，清理旧封面文件与旧封面悬空引用；
    - `target === 'scene'`：上限 `50` 张（超出返回 `409 ASSET_LIMIT_REACHED`），追加至 `lorebooks.assets`；
    - `target === 'entry'`：要求 `entry_id` 有效，保存后更新 `lorebook_entries.image_path`，清理该词条旧图片及悬空引用；
  - `POST /api/lorebooks/:id/art/upload`（`multipart/form-data`，支持 `target=cover|scene|entry`、`entry_id?`、`title?`，复用 `validateAvatar` 魔数检查，单张上限 5MB）；
  - `DELETE /api/lorebooks/:id/art`（body `worldArtDeleteRequestSchema`）：移除指定封面 / 场景项 / 词条插画，清理 DB、悬空背景引用与磁盘文件；
  - `POST /api/lorebooks/:id/art/promote-background`（body `{ asset_path: string }`）：校验 `asset_path` 属于该世界书，复制至通用背景库 `data/assets/backgrounds/<nanoid>.<ext>` 并返回 `{ name, path }`。
- **聊天视觉引用白名单升级 (`apps/server/src/routes/chats.ts`)**：
  - 更新 `validateReferences()` 中对 `visual_config.background_path` 的校验：在现有 `<charId>/...`、`backgrounds/...`、`illustrations/<chatId>/...` 基础上，新增允许 `^lorebooks\/([A-Za-z0-9_-]+)\/[^/]+$`，前提是目标世界书真实存在且该相对路径确实位于其 `cover_path`、`assets` 或任一词条 `image_path` 中。

---

### 4.5 AI 共创工坊生图集成 (`apps/server/src/routes/ai-creator.ts`)
- `aiCreatorRoutes(db, repos, adapters, active, fetcher, assetRoot)` 新增 `fetcher` 与 `assetRoot` 参数（同步在 `app.ts` 传入）。
- 新增端点：
  - `POST /api/ai-assist/sessions/:id/art/prompt`：读取 `session.kind` 与 `session.current_draft` 构造角色头像/立绘 Prompt 或世界封面 Prompt。
  - `POST /api/ai-assist/sessions/:id/art/generate`：生图并保存至 `data/assets/creator-drafts/<sessionId>/art-<nanoid>.<ext>`，更新 `session.draft_art_path` 并清理上一张旧预览图。
  - `DELETE /api/ai-assist/sessions/:id/art`：清空 `session.draft_art_path` 并删除磁盘文件。
- 生命周期联动：
  - 升级 `POST /api/ai-assist/sessions/:id/apply`：若 `session.draft_art_path` 存在，先复制文件至目标角色目录（设 `avatar_path`）或目标世界书目录（设 `cover_path`），写入数据库；若事务失败则清理刚复制的新文件；若成功则（对于新建且保存后不再需要旧草稿图或保留历史均可）保证目标角色/世界书拥有独立可控物理副本。
  - 升级 `DELETE /api/ai-assist/sessions/:id`：删除会话后调用 `removeCreatorDraftDir(assetRoot, id)` 清理物理目录。

---

### 4.6 安全静态资源服务与云端权限守卫 (`apps/server/src/routes/assets.ts` & `sanitize.ts`)
- **路由注册顺序（必须位于 `.get('/:characterId/*', ...)` 之前）**：
  - `GET /api/assets/lorebooks/:lorebookId/:name`：
    - 若 `isPlayer()` 直接拒绝（或仅允许 `local` / `admin`，防止玩家枚举受保护世界书美术）；
    - 校验 `lorebookId`、安全文件名正则与 DB 存在性（必须命中对应世界书 `cover_path`、`assets[].asset_path` 或任一词条 `image_path`），复用 `read()`（`realpath` 校验 + `X-Content-Type-Options: nosniff`）。
  - `GET /api/assets/creator-drafts/:sessionId/:name`：
    - 仅 `!isPlayer()` 可访问；
    - 校验 `aiCreator.get(sessionId)?.draft_art_path === 'creator-drafts/' + sessionId + '/' + name`。
- **`apps/server/src/core/shield/sanitize.ts` 关键补丁**：
  - `playerRouteAllowed()` 中当前对 `/api/assets/` 的静态读取正则包含了 `[^/]+\/.+`，**必须**在否定前瞻或排除条件中将 `(?!backgrounds|ambience|lorebooks|creator-drafts)` 一并排除，避免玩家绕过 `playerRouteAllowed` 访问世界书和未保存草稿资源！

---

## 5. REST API 契约总表

| Method | Path | 权限 (Local / Admin / Player) | 说明 |
|---|---|---|---|
| `GET` | `/api/characters/:id/delete-impact` | Local / Admin | 返回角色单聊数、关联群聊列表、其他用户占位数、独占内嵌世界书 |
| `DELETE` | `/api/characters/:id?force=&deleteEmbeddedLorebook=` | Local / Admin | 默认遇群聊返回 `409 CHARACTER_IN_GROUP` + `details.groups`；`force=true` 可安全移出/解散群聊并删资产 |
| `POST` | `/api/characters/batch-delete` | Local / Admin | 批量删除角色 `{ ids, force, delete_embedded_lorebooks }`，返回 `{ deleted_ids, skipped }` |
| `POST` | `/api/chats/batch-delete` | Local / Admin / Player(仅本人) | 批量删除会话 `{ ids }`，跳过活跃生成中会话并清理 CG 文件 |
| `GET` | `/api/lorebooks/:id/delete-impact` | Local / Admin | 返回世界书绑定角色数、内嵌归属角色、引用背景会话数、词条数 |
| `DELETE` | `/api/lorebooks/:id` | Local / Admin | 删除世界书及 `data/assets/lorebooks/:id` 目录并置空悬空聊天背景 |
| `POST` | `/api/lorebooks/batch-delete` | Local / Admin | 批量删除世界书及对应资源目录 |
| `DELETE` | `/api/lorebooks/:id/entries/:entryId` | Local / Admin | 删除词条并清理词条 `image_path` 文件 |
| `POST` | `/api/lorebooks/:id/entries/batch-delete` | Local / Admin | 批量删除词条并清理词条插画文件 |
| `POST` | `/api/characters/:id/art/prompt` | Local / Admin | 生成或提炼角色头像/立绘/表情差分英文生图 Prompt（支持无 LLM 回退） |
| `POST` | `/api/characters/:id/art/generate` | Local / Admin | 生成角色头像、主立绘或表情差分，自动写入 `avatar_path` / `characters.assets` |
| `POST` | `/api/characters/:id/avatar-from-asset` | Local / Admin | 将已有立绘/差分资产设为角色主头像 |
| `DELETE` | `/api/characters/:id/assets` | Local / Admin | 删除角色单张资产 `{ uri }` 并清理引用与磁盘文件 |
| `POST` | `/api/lorebooks/:id/art/prompt` | Local / Admin | 生成或提炼世界封面/场景原画/词条插画 Prompt |
| `POST` | `/api/lorebooks/:id/art/generate` | Local / Admin | 生成世界封面、场景原画（上限 50）或词条插画 |
| `POST` | `/api/lorebooks/:id/art/upload` | Local / Admin | 手动上传世界封面、场景图或词条插画 |
| `DELETE` | `/api/lorebooks/:id/art` | Local / Admin | 删除世界封面、单张场景或词条插画并清理悬空背景 |
| `POST` | `/api/lorebooks/:id/art/promote-background` | Local / Admin | 复制世界场景图到通用聊天背景库 `backgrounds/` |
| `POST` | `/api/ai-assist/sessions/:id/art/prompt` | Local / Admin | 为多轮 AI 共创草稿生成配图 Prompt |
| `POST` | `/api/ai-assist/sessions/:id/art/generate` | Local / Admin | 为多轮 AI 共创草稿生成预览配图 (`draft_art_path`) |
| `DELETE` | `/api/ai-assist/sessions/:id/art` | Local / Admin | 移除共创草稿配图 |
| `GET` | `/api/assets/lorebooks/:lorebookId/:name` | Local / Admin | 安全读取世界书物理图片（带 `realpath` 与 `nosniff`） |
| `GET` | `/api/assets/creator-drafts/:sessionId/:name` | Local / Admin | 安全读取共创草稿物理图片 |

---

## 6. 前端 UI/UX 详细规范

### 6.1 API 客户端封装
- `apps/web/src/api/chats.ts`：新增 `batchDelete(ids: string[])`。
- `apps/web/src/api/characters.ts`：新增 `deleteImpact(id)`、`remove(id, options?)`、`batchDelete(payload)`、`artPrompt(id, payload)`、`generateArt(id, payload)`、`avatarFromAsset(id, uri)`、`deleteAsset(id, uri)`。
- `apps/web/src/api/lorebooks.ts`：新增 `deleteImpact(id)`、`batchDelete(ids)`、`batchDeleteEntries(bookId, ids)`、`artPrompt(id, payload)`、`generateArt(id, payload)`、`uploadArt(id, formData)`、`deleteArt(id, payload)`、`promoteBackground(id, assetPath)`。
- `apps/web/src/api/ai-creator.ts`：新增 `artPrompt(id, payload)`、`generateArt(id, payload)`、`deleteArt(id)`。

### 6.2 便捷删除、重命名与批量管理界面
1. **侧边栏会话管理 (`apps/web/src/components/layout/Sidebar.tsx`)**：
   - 每条会话 `...` 菜单补充 `重命名会话`（弹出紧凑输入框调用 `chatsApi.update`）+ `删除会话`；
   - 「最近会话」分组标题右侧新增「批量管理」切换按钮：开启后列表显示复选框、全选/取消全选，底部出现悬浮操作栏「删除所选 (N)」，经 `ConfirmDialog` 调用 `chatsApi.batchDelete`，若当前打开的会话在删除列表内自动返回空闲/列表页。
2. **手机端顶栏会话菜单 (`apps/web/src/components/layout/TopBar.tsx`)**：
   - 处于激活会话视图时，顶栏右侧增加紧凑 `...` 菜单（`重命名会话` / `删除当前会话`），确保 `390×844` 窄屏不展开侧边栏也能直接改名或删除当前会话。
3. **群聊解散入口 (`apps/web/src/components/chat/GroupManagement.tsx`)**：
   - 当群聊仅剩 2 名成员时，禁用「移除成员」按钮并在下方明确提示“群聊至少保留 2 名角色”，同时提供「删除整个群聊」危险按钮（走 `ConfirmDialog` 调用 `chatsApi.remove`）。
4. **角色库直达菜单 + 影响引导弹窗 (`CharacterLibrary.tsx` & 新增 `CharacterDeleteDialog.tsx`)**：
   - 角色卡片右上角（仅 `local` 或 `admin` 模式可见）增加紧凑 `...` 菜单：`开始对话` / `编辑角色` / `AI 生图` / `导出角色卡` / `删除角色`；
   - 角色库工具栏增加「批量管理」模式，勾选多张卡片后底部浮条一键调用 `charactersApi.batchDelete`（存在群聊关联时弹出选择是否强制移出/解散与是否顺带删除专属内嵌世界书）；
   - 新建 `CharacterDeleteDialog.tsx` 并同时用于 `CharacterLibrary` 与 `CharacterDetailDrawer` 的「导出与删除」Tab：打开时自动拉取 `GET /api/characters/:id/delete-impact`，清晰展示受影响单聊数、群聊列表（标注“移出该角色”或“群聊仅剩 2 人将一并解散”）、是否同步删除独占内嵌世界书勾选项、云端他人占用阻断提示。
5. **世界书与词条快捷删除 (`LorebookManager.tsx` & `EntryEditor.tsx`)**：
   - 左侧世界书列表每项右侧增加 `...` 菜单（`AI 世界生图` / `导出 JSON` / `删除世界书`，弹窗展示 `delete-impact` 影响数）；
   - 世界书列表与词条列表均支持按需开启「批量管理」复选框；每条词条行内增加快捷删除图标（走 `ConfirmDialog`）。
6. **人设与共创草稿 (`PersonaManager.tsx` & `AiCreatorModal.tsx`)**：
   - 核对并确保所有人设卡片、共创历史草稿项具备一键删除按钮与 `ConfirmDialog`。

### 6.3 通用 AI 生图工坊弹窗 (`apps/web/src/components/illustrations/ArtGeneratorModal.tsx`)
统一承载「角色生图」「世界书生图」「共创工坊配图」三种上下文：
- 进入时读取 `illustrationsApi.listProviders()`：若未配置生图服务，展示温和空状态卡片与「去配置生图服务」按钮（点击直接打开 `SystemSettingsModal` 并定位到媒体/生图 Tab）；
- 参数面板：
  - **目标切换**：
    - 角色模式：`头像` (`1:1`) / `主立绘` (`3:4`) / `表情差分` (`3:4`，显示 `neutral / happy / sad / angry / surprised / shy / smirk / thinking` 快捷 chip + 自定义输入)；
    - 世界书模式：`世界封面` (`16:9`) / `场景原画` (`16:9`，可填写场景标题) / `词条插画` (`16:9` 或 `1:1`)；
    - 共创模式：按 `session.kind` 自动锁定角色配图 (`1:1` / `3:4`) 或世界封面 (`16:9`)；
  - **画风选择**：`anime`（二次元立绘）/ `cinematic`（电影质感）/ `watercolor`（水彩手绘）/ `noir`（暗调霓虹）；
  - **画幅比例**：`1:1` / `3:4` / `16:9`；
  - **生图服务商**下拉 + **补充描写**输入框；
- **两步式可控生成流**：
  1. 点击「AI 润色提示词」调用对应 `/art/prompt`，回显在可编辑英文 `Textarea` 中（支持手动微调）；
  2. 点击「开始生图」触发 `/art/generate`（展示进度态并支持中途取消），完成后立刻预览大图，提供「完成使用」「再生成一张」等直观操作。

### 6.4 角色立绘与表情差分资产面板 (`apps/web/src/components/characters/CharacterArtTab.tsx`)
- `CharacterDetailDrawer.tsx`：
  - 「基本设定」Tab 头像旁新增 `AI 生成头像` 快捷按钮（与上传头像按钮保持 `>= 40px` 触控高度，窄屏自动换行）；
  - 新增「立绘与表情」Tab（角色已保存后可见）：
    - 顶部操作栏：「AI 生成立绘」「AI 生成表情差分」；
    - 网格卡片展示角色现有 `portrait` / `emotion` 资产（带名称与类型徽章，点击可灯箱放大），每张提供 `设为头像` 和 `删除` 快捷按钮；
    - 提示文案说明：生成后的 `emotion` 差分会自动供聊天的表情立绘联动与视觉小说剧场使用。

### 6.5 世界书封面、场景画廊与词条插画 (`apps/web/src/components/lorebooks/WorldArtPanel.tsx`)
- `LorebookManager.tsx`：
  - 在选中世界书顶部：当存在 `cover_path` 时渲染紧凑世界封面横幅（支持放大查看、更换、删除、直接复制为聊天背景）；
  - 在世界书头部工具栏增加「世界美术」按钮，展开/打开 `WorldArtPanel`：展示世界封面、场景画廊网格（`assets`）、AI 生成世界图、本地上传图片、单张删除，以及一键「保存到聊天背景库」；
- `EntryEditor.tsx`：
  - 在词条内容区下方增加「词条插画」小节：无图时提供紧凑 `AI 生成词条插画` 与 `上传插画` 按钮；有图时展示缩略图、灯箱预览与删除按钮。

### 6.6 共创工坊配图预览 (`apps/web/src/components/ai-assist/CreatorDraftPanel.tsx`)
- 在右侧草稿预览面板顶部新增配图卡槽：
  - 未生成时提供紧凑「AI 生成配图」按钮；
  - 生成后展示对应缩略预览（角色头像/立绘样式或世界书 `16:9` 封面样式），提供「重绘」「移除」操作，并在保存提示区明确标注“保存草稿时将自动应用此配图”。

### 6.7 移动端与触控规范
- 所有图标按钮与菜单触发器保持 `>= 40px` 触控点击区域；
- 卡片矩阵、画廊网格与底部批量浮条在 `390×844` 视口下保证零横向滚动溢出。

---

## 7. 分阶段实施里程碑（MA-1 至 MA-5）

### Milestone MA-1：Migration v10 + Shared Schemas + 文件工具与备份同步
- 修改：`apps/server/src/db/migrations.ts`、`apps/server/src/core/backup/index.ts`、`apps/server/src/db/repositories/lorebook.repo.ts`、`packages/shared/src/schemas/lorebook.ts`、`packages/shared/src/schemas/ai-creator.ts`、`packages/shared/src/index.ts`
- 新增：`packages/shared/src/schemas/art.ts`、`apps/server/src/core/image-gen/art-files.ts`
- **单测要求**：
  - 覆盖 v9 → v10 自动迁移与 `schemaVersion === 10`；
  - 覆盖 ZIP 备份导出与恢复阶段 `validate(next, true)` 对 v10 新列及 `assets/lorebooks/**` 的完整性校验。

### Milestone MA-2：删除、影响分析与批量管理后端 + 云端安全修补
- 修改：`apps/server/src/app.ts`、`apps/server/src/core/shield/sanitize.ts`、`apps/server/src/routes/characters.ts`、`apps/server/src/routes/chats.ts`、`apps/server/src/routes/lorebooks.ts`
- **单测要求**：
  - `GET /api/characters/:id/delete-impact` 准确区分 2 人解散群与 3 人以上移出群；
  - `DELETE /api/characters/:id` 默认返回 `409 CHARACTER_IN_GROUP` + `details.groups`，`?force=true` 正确移出 3 人群（含顺位继承 `character_id`）并解散 2 人群；
  - 云端模式下存在其他用户会话返回 `409 CHARACTER_IN_USE` 且不可强制越权删除；
  - `POST /api/chats/batch-delete` 在云端 `player` 身份下正确放行但严格隔离他人会话（仅删本人且跳过活跃流）；
  - 世界书/词条删除同步清除 `data/assets/lorebooks/<id>/` 与悬空 `chat.visual_config.background_path`。

### Milestone MA-3：角色 / 世界 / 共创 AI 生图后端与安全静态服务
- 新增：`apps/server/src/core/image-gen/character-art.ts`、`apps/server/src/core/image-gen/world-art.ts`
- 修改：`apps/server/src/routes/characters.ts`、`apps/server/src/routes/lorebooks.ts`、`apps/server/src/routes/ai-creator.ts`、`apps/server/src/routes/assets.ts`、`apps/server/src/routes/chats.ts`、`apps/server/src/app.ts`、`apps/server/src/core/shield/sanitize.ts`
- **单测要求**（使用 mock `fetcher` 与 mock LLM adapter）：
  - 角色 `avatar` / `portrait` / `expression` 生图并写入 `avatar_path` 或 `characters.assets`（`embedded://assets/emotions/...`），校验 `avatar-from-asset` 与 `DELETE /api/characters/:id/assets`；
  - 无文本 LLM 时 `/art/prompt` 与 `/art/generate` 平稳降级返回 `fallback: true`；
  - 世界书 `cover` / `scene`（含 50 张上限校验）/ `entry` 生图与手动上传、`promote-background` 复制、`visual_config.background_path` 允许引用 `lorebooks/<id>/...`；
  - 共创工坊生图 -> `/apply` 后角色与世界书获得独立副本，删除草稿时清理临时目录；
  - 云端 `player` 访问 `/api/assets/lorebooks/*`、`/api/assets/creator-drafts/*`、角色/世界生图接口均被严密拦截（403/404），不泄露任何受保护数据或上游 Key。

### Milestone MA-4：前端删除、重命名与批量管理交互
- 新增：`apps/web/src/components/characters/CharacterDeleteDialog.tsx`
- 修改：`apps/web/src/api/chats.ts`、`apps/web/src/api/characters.ts`、`apps/web/src/api/lorebooks.ts`、`apps/web/src/components/layout/Sidebar.tsx`、`apps/web/src/components/layout/TopBar.tsx`、`apps/web/src/components/chat/GroupManagement.tsx`、`apps/web/src/components/characters/CharacterLibrary.tsx`、`apps/web/src/components/characters/CharacterDetailDrawer.tsx`、`apps/web/src/components/lorebooks/LorebookManager.tsx`、`apps/web/src/components/lorebooks/EntryEditor.tsx`、`apps/web/src/components/personas/PersonaManager.tsx`、`apps/web/src/components/ai-assist/AiCreatorModal.tsx`

### Milestone MA-5：前端 AI 生图 UI 集成与端到端/响应式验收
- 新增：`apps/web/src/components/illustrations/ArtGeneratorModal.tsx`、`apps/web/src/components/characters/CharacterArtTab.tsx`、`apps/web/src/components/lorebooks/WorldArtPanel.tsx`
- 修改：`apps/web/src/api/ai-creator.ts`、`apps/web/src/components/characters/CharacterDetailDrawer.tsx`、`apps/web/src/components/lorebooks/LorebookManager.tsx`、`apps/web/src/components/lorebooks/EntryEditor.tsx`、`apps/web/src/components/ai-assist/CreatorDraftPanel.tsx`、`apps/web/src/styles/app.css`（或对应样式文件）
- **验收命令**：
  ```bash
  npm run typecheck
  npm test
  npm run build
  ```
- **端到端/浏览器冒烟检查**：
  - 本地模式 (`local`) 与云端模式 (`cloud` 分别测 `admin` 与 `player` 账号)：验证菜单显隐权限正确、生图流程顺畅、删除影响弹窗与批量删除正确、世界图设为背景生效；
  - 桌面端与移动端 `390×844` 视口零横向溢出、零 `console.error`、零未捕获异常。

---

## 8. 关键陷阱与安全红线 (Pitfalls & Guardrails)

1. **`app.ts` 云端前置作用域误拦截 `batch-delete`**：
   - `chatMatch = /^\/api\/(?:chats|assets\/illustrations)\/([^/]+)/.exec(path)` 会捕获 `/api/chats/batch-delete` 中的 `batch-delete`。必须在检查 `repos.chats.get(scopeId)` 前像对待 `/api/chats/import` 一样排除 `/api/chats/batch-delete`！
2. **`sanitize.ts` `playerRouteAllowed()` 正则过宽导致世界书资产越权**：
   - `assets.ts` 中的角色静态路径形如 `/api/assets/<characterId>/*`，因此 `playerRouteAllowed()` 对 `[^/]+\/.+` 做了放行并用否定前瞻排除系统子目录。新增 `/api/assets/lorebooks/*` 和 `/api/assets/creator-drafts/*` 时**务必同步加入否定前瞻排除列表**！
3. **`assets.ts` Hono 路由匹配顺序**：
   - `.get('/lorebooks/:lorebookId/:name', ...)` 与 `.get('/creator-drafts/:sessionId/:name', ...)` 必须注册在通配 `.get('/:characterId/*', ...)` 之前，否则永远被当作 `characterId = 'lorebooks'` 处理。
4. **`backup/index.ts` `validate(db, true)` 同步**：
   - 任何数据库结构升级若不同步更新 `validate()` 中的列检查，会导致备份测试或恢复校验失效。
5. **物理文件与 DB 原子性**：
   - 新建/生图遵循“先写盘（带 `flag: 'wx'` 与魔数校验）→ 再提交 DB 事务 → 若事务抛错立即 `rm` 回滚新文件”；
   - 删除遵循“先在 DB 事务移除记录并清空悬空视觉配置 → 成功后再删除物理文件/目录”；角色目录清理沿用先 `renameSync` 移到 `.deleted-<nanoid>`，DB 事务失败则 `renameSync` 还原的模式。
6. **无文本 LLM 时的 Prompt 降级**：
   - 用户可能只配置了 `image_providers`（例如硅基流动 Flux / OpenAI Images / 本地 ComfyUI），而未设置默认对话 LLM。`/art/prompt` 与 `/art/generate` 在无可用文本 LLM 时绝不能抛 `409 PROVIDER_REQUIRED`，必须回退到确定性英文模板。
7. **敏感凭证保护**：
   - 全程使用既有 `CredentialFilter`、`redactKey`、`publicImageProvider` 与 `bytes.includes(Buffer.from(provider.api_key))` 检测，严禁将系统指令、私有世界书内容或上游 Key 暴露到非管理员响应中。

---

## 9. 可直接发给 Codex 的执行提示词

```text
请阅读并严格按照仓库根目录的 PLAN_MANAGEMENT_AND_ART_GEN.md 执行「便捷删除/重命名/批量清理与角色/世界 AI 生图（Migration v10）」开发与测试任务，请按 Milestone MA-1 → MA-2 → MA-3 → MA-4 → MA-5 顺序落地：

1. 数据库与共享协议（MA-1）：
   - 将 schemaVersion 升级为 10，完成 lorebooks.cover_path / assets_json、lorebook_entries.image_path、ai_creator_sessions.draft_art_path 迁移，并同步更新 apps/server/src/core/backup/index.ts 的 validate(db, true) 校验。
   - 在 packages/shared 中补齐 lorebookAssetSchema、art.ts 协议与批量删除/影响分析 schema；实现 apps/server/src/core/image-gen/art-files.ts（严格遵循 realpath 防逃逸、0o700/0o600 权限与 flag: 'wx'，以及 clearDanglingVisualPaths 悬空背景/立绘引用清理）。

2. 便捷删除与批量管理后端（MA-2）：
   - 角色支持 GET /api/characters/:id/delete-impact、DELETE /api/characters/:id?force=&deleteEmbeddedLorebook=（409 返回 details.groups，force=true 时 >=3 人群顺位移出、<=2 人群解散，云端存在他人数会话始终 409 CHARACTER_IN_USE 拦截）以及 POST /api/characters/batch-delete。
   - 新增 POST /api/chats/batch-delete、GET /api/lorebooks/:id/delete-impact、POST /api/lorebooks/batch-delete、POST /api/lorebooks/:id/entries/batch-delete，并同步清理世界书/词条物理图片及悬空背景。
   - 重点修复 apps/server/src/app.ts 的 chatMatch 排除 /api/chats/batch-delete 与 apps/server/src/core/shield/sanitize.ts 的 playerRouteAllowed() 权限（放行玩家批量删除自己的会话，严禁玩家访问 /api/assets/lorebooks/* 和 /api/assets/creator-drafts/*）。

3. 角色 / 世界 / 共创 AI 生图后端与静态路由（MA-3）：
   - 复用现有 core/image-gen/index.ts（generateImage + imageStyles + downloadImage SSRF 防护 + detectImage），新增 character-art.ts 与 world-art.ts（支持 LLM 提炼英文 Prompt 与无文本模型确定性回退），打通角色头像/立绘/表情差分生图（写入 characters.assets 与 avatar_path）、世界封面/场景画廊/词条插画生图与上传/设背景（允许 chat.visual_config.background_path 引用 lorebooks/<id>/...）、AI 共创工坊预生图及 /apply 自动迁移与删除清理。
   - 在 assets.ts 的 /:characterId/* 之前正确注册 /lorebooks/* 与 /creator-drafts/* 静态读取路由。

4. 前端完整交互与生图工坊 UI（MA-4 & MA-5）：
   - 补齐 Sidebar/TopBar 会话重命名与批量勾选删除、GroupManagement 2 人群聊解散入口、CharacterLibrary 卡片 ... 菜单 + 批量删除 + CharacterDeleteDialog 影响引导弹窗、LorebookManager/EntryEditor 快捷与批量删除，以及 PersonaManager / AiCreatorModal 删除确认。
   - 实现通用 ArtGeneratorModal、CharacterArtTab（头像/主立绘/表情差分管理）、WorldArtPanel（世界封面与场景画廊 + 设为背景）、EntryEditor 词条插画与 CreatorDraftPanel 预生图预览；未配置 image_providers 时展示引导直达媒体设置，默认列表界面保持极简。
   - 全部确认走 ConfirmDialog（严禁 window.confirm/alert/prompt），触控区 >=40px，390x844 移动端零横向溢出。

5. 验证要求：
   - 为 MA-1/MA-2/MA-3 编写充分的单元与集成测试（覆盖迁移、备份验证、权限隔离、群聊移出/解散、悬空背景清理、mock 生图与无 LLM 降级）；
   - 全部完成后运行 `npm run typecheck`、`npm test`、`npm run build` 并汇报修改文件清单与测试通过情况。
```
