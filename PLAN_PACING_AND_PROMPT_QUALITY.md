# Tavern 剧情单回合节奏控制、回复长度治理与 AI 角色/世界书提示词优化计划（Migration v12）

> 本文档面向实现与测试阶段（Codex 或子模型可直接按里程碑落地）。严格延续现有工程约定：Node.js v24 内置 `node:sqlite` + `npm` workspaces + Hono + Zod v4 + React 19 + Radix UI；严禁引入 `better-sqlite3`、`pnpm`、`axios`、`window.confirm` / `window.alert` / `window.prompt`。

---

## 1. 问题诊断与优化目标

### 1.1 现状三大根因
1. **剧情推进过快 / 抢话 (`Rushing Plot & Godmodding`)**
   - [preset.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/preset.ts) 默认 `main` 提示词仅有泛泛一句 `"advance the scene naturally, and leave the user in control"`，且近因权重最高的 `post_history` 默认为空，缺乏 SillyTavern / RisuAI / Kindroid 验证有效的 **Depth 0「一回合一拍（One Beat Per Turn）+ 禁替 `{{user}}` 说话/行动」** 结构化约束。
2. **回复过长 / 截断断尾 / 剧场文字墙**
   - 默认 `sampler_params.max_tokens` 高达 `2048`，缺少面向普通玩家的回复篇幅档位（`short / medium / long / auto`）；
   - 当回复因触达上限（`finishReason === 'length'`）被砍断时，缺少 `Trim Incomplete Sentences` 智能残句修剪；
   - 缺少单条消息「精简重写 / 放慢一拍」快捷 Swipe，难以及时打断模型的“长文镜像滚雪球效应”；
   - [VisualNovelStage.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx) 一次渲染整条回复，缺少 Galgame 式的“按段逐拍推进”。
3. **AI 生成角色与世界书提示词过于单薄**
   - [co-creator.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/ai-assist/co-creator.ts) 与 [ai-assist.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/ai-assist.ts) 主要在约束 JSON 协议，缺少角色卡和世界书写作工艺：
     - 容易生成千字长 `first_mes`、甚至在开场白里替 `{{user}}` 行动（直接污染后续整场对话的节奏和篇幅）；
     - 容易堆砌“嘴角勾起一抹弧度”“眼神闪过一丝复杂情绪”等 AI 陈词滥调；
     - 世界书容易单条写成大百科或使用 `"世界"` / `"他"` 等高频泛词作为触发 `keys`，导致误触发或上下文爆炸。

### 1.2 工程铁律
1. **双模式与云端玩家友好 (`TAVERN_MODE=local | cloud`)**：
   - 云端 `player` 可在自己的会话内自由切换 `pacing_config`（节奏模式、回复篇幅、防抢话、残句修剪、剧场分拍）及使用白名单枚举的快捷重写；
   - 绝不向玩家暴露受保护预设、角色提示词或自由文本提示词注入入口。
2. **思考/推理模型保护 (`supports_reasoning`)**：
   - 推理模型（如 Gemini Thinking、DeepSeek R1、Claude Thinking）的思维链与正文共享 `max_tokens`。对其绝不强压 `max_tokens`，仅靠 Depth 0 软提示控制正文长度，避免“思考吃光输出预算导致正文空白”。
3. **状态栏协议块保护 (`state_enabled`)**：
   - 开启状态栏时，非思考模型的有效输出上限自动叠加协议缓冲（`+280` tokens），且残句修剪器不得误切完整闭合的 `<tavern_state>...</tavern_state>`。
4. **不破坏既有预设与体验**：
   - 新会话默认开启 `beat`（一回合一拍）+ `medium`（适中 2~3 段），同时允许用户一键切回 `auto` / `off` 或通过自定义 Preset 接管。

---

## 2. 数据库迁移：Migration v12 (`pacing_and_prompt_quality`)

### 2.1 `apps/server/src/db/migrations.ts`
- 将 `export const schemaVersion = 11;` 升级为 `12`。
- 新增 `pacingSql` 并在 `migrate(db)` 末尾追加版本 `12` 分支：
  ```sql
  ALTER TABLE chats ADD COLUMN pacing_config_json TEXT NOT NULL DEFAULT '{}';
  ```
- 写入版本记录：
  ```ts
  if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 12)) {
    db.exec(pacingSql);
    run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 12, 'pacing_and_prompt_quality', new Date().toISOString());
  }
  ```

### 2.2 备份校验与仓储层同步
- `apps/server/src/core/backup/index.ts`：
  - 在 `validate(db, true)` 对 `chats` 表的列探针中补充 `pacing_config_json`：
    ```ts
    db.prepare('SELECT id, memory_config_json, visual_config_json, active_leaf_message_id, chat_mode, group_config_json, vault_config_json, owner_user_id, pacing_config_json FROM chats LIMIT 0');
    ```
- `apps/server/src/db/repositories/chat.repo.ts`：
  - 在 `records(db, 'chats', chatSchema, { json: { active_lorebook_ids: [], memory_config: {}, visual_config: {}, group_config: {}, vault_config: {}, pacing_config: {} }, ... })` 注册 `pacing_config`，让已有历史会话无缝按 Zod 默认值补齐配置。

---

## 3. 共享协议与默认预设优化 (`packages/shared`)

### 3.1 会话节奏协议扩展 (`packages/shared/src/schemas/chat.ts`)
- 新增枚举与配置 Schema：
  ```ts
  export const replyLengthSchema = z.enum(['short', 'medium', 'long', 'auto']);
  export const pacingModeSchema = z.enum(['beat', 'balanced', 'story', 'off']);
  export const regenerateHintSchema = z.enum(['shorter', 'slower', 'more_detail']);

  export const pacingConfigSchema = z.object({
    pacing_mode: pacingModeSchema.default('beat'),
    reply_length: replyLengthSchema.default('medium'),
    anti_godmodding: z.boolean().default(true),
    auto_stop_sequences: z.boolean().default(true),
    trim_incomplete: z.boolean().default(true),
    soft_max_tokens: z.int().min(120).max(4096).nullable().default(null),
    vn_paragraph_paging: z.boolean().default(true),
  });
  ```
- `chatInputSchema` 增加：
  - `pacing_config: pacingConfigSchema.default(() => pacingConfigSchema.parse({}))`
- `streamRequestSchema` 的 `regenerate` 分支增加可选白名单字段：
  - `hint: regenerateHintSchema.optional()`
- `PromptSource` 联合类型新增 `'pacing_control'`。
- `swipeMetaSchema` 新增 `trimmed: z.boolean().optional()`。
- 导出类型 `ReplyLength`、`PacingMode`、`RegenerateHint`、`PacingConfig`。

### 3.2 默认预设调优与内置预设模板库 (`packages/shared/src/schemas/preset.ts` / `presets/templates.ts`)
- `DEFAULT_SAMPLER_PARAMS`：`max_tokens` 默认值从 `2048` 调整为 `1024`（配合运行时按模型/篇幅联动，思考模型自动跳过硬上限挤压）。
- `DEFAULT_PROMPT_BLOCKS` 的 `main` 默认文案升级为简洁、重外显演出与结构性去 AI 味的基准指令（避免长段说教导致 Gemini 机械模仿或 DeepSeek 长文飘移）：
  ```text
  Write the next in-character reply as {{char}} in a collaborative roleplay with {{user}}. Ground every response in observable external actions, micro-expressions, and natural spoken dialogue (show, don't tell). Avoid the "Rule of Three" parallel sentence cadence, cliché metaphors, and moralizing wrap-up summaries; end on an action or spoken line that stays responsive to {{user}}.
  ```
  （具体的「单拍节奏 / 回复长度 / 禁抢话 / 群聊点名」由会话级的 Depth 0 `pacing_control` 动态注入，方便玩家随时无感切换而无需频繁改 Preset。）
- **内置 4 套开箱预设模板 (`PRESET_TEMPLATES`，从 `@tavern/shared` 导出)**：
  1. **沉浸单拍 · 默认均衡**（对应标准 2–3 段单拍 RP，`max_tokens: 1024`，含结构性去 AI 味规则）；
  2. **轻快对话 · 快节奏互动**（日常闲聊/文字聊天感，1–2 段快节奏，`max_tokens: 512`）；
  3. **去 AI 味 · 硬核白描**（零废话、严禁“三连排比/陈词滥调/说教升华结尾”，重动作潜台词）；
  4. **文学慢热 · 细腻长文**（重感官与氛围渲染，3–5 段慢热长叙事，`max_tokens: 1600`）。
  （前端「提示词预设」页可直接一键从模板创建新预设并存入现有 `POST /api/presets`，零额外表结构。）

---

## 4. 后端叙事节奏引擎、残句修剪与云端权限 (`apps/server`)

### 4.1 叙事节奏指令生成器 (`apps/server/src/core/prompt/pacing.ts`)
- **`buildPacingDirective(config: PacingConfig, options?: { isGroup?: boolean; regenerateHint?: RegenerateHint }): string | undefined`**
  - 若 `pacing_mode === 'off'` 且 `reply_length === 'auto'` 且 `!anti_godmodding` 且 `!regenerateHint`，返回 `undefined`（零额外 token）。
  - 否则组装紧凑高密度结构化规则块（总长度控制在 ~60–115 tokens，避免冗余）：
    - **节奏规则 (`pacing_mode` + `regenerateHint === 'slower'`)**：
      - `beat`（默认）：“Strict turn-based pacing: advance the scene by only ONE immediate beat (one reaction, line of dialogue, or micro-action). Focus on the present moment; do NOT fast-forward time, resolve conflicts prematurely, or summarize future events. End on an open conversational or physical hook for {{user}}.”
      - `balanced`：“Measured pacing: develop the current interaction naturally without skipping across scenes or wrapping up major arcs in a single turn.”
      - `story`：“Fluid narrative pacing: advance the scene smoothly while leaving key decisions and reactions to {{user}}.”
      - `regenerateHint === 'slower'` 追加：“Override: slow the pacing significantly for this turn—stay within the current second and focus purely on a single micro-interaction.”
    - **防抢话 (`anti_godmodding`)**：
      - `true`（默认）：“Never speak, act, decide, or narrate inner thoughts for {{user}}. Control only {{char}} (and minor background details if needed). Stop immediately at the point where {{user}}'s reaction is required.”
    - **篇幅控制 (`reply_length` + `regenerateHint`)**：
      - 先计算有效长度：`shorter` 强制降一档或 `short`；`more_detail` 强制升至 `long`（若原本已 `long` 则额外强调细节）；
      - `short`：“Length constraint: concise and punchy—1 to 2 brief paragraphs (~80–180 Chinese characters / 50–120 English words). Skip decorative filler.”
      - `medium`（默认）：“Length constraint: balanced—2 to 3 focused paragraphs (~180–360 Chinese characters / 120–240 English words).”
      - `long`：“Length constraint: immersive literary prose—3 to 5 paragraphs (~400–750 Chinese characters / 260–480 English words) rich in atmosphere and subtext.”
    - **反结构性 AI 味规则（Structural Anti-Slop，轻量附带）**：
      - “Avoid listing three parallel physical reactions in a row (Rule of Three) and avoid philosophical/moralizing wrap-up sentences; convey emotion through concrete actions and spoken lines instead of abstract exposition.”
    - **群聊专属尾注 Group Nudge (`isGroup === true`)**：
      - 参考 SillyTavern / RisuAI 的 **Group Nudge**，置于 Depth 0 `pacing_control` 块最末一行，把当前轮次发言角色锁死在生成点正前方：
        `[Group Nudge: Next speaker is {{char}}. Reply ONLY as {{char}}; never write dialogue, reactions, or narration for other group characters or {{user}}.]`

- **`buildStopSequences({ baseStops, pacing, userName, otherGroupNames, maxStops = 4 }): string[]`**
  - 参考 SillyTavern `getStoppingStrings` 机制，在代码层通过上游 `stop_sequences` 对「抢话 / 替玩家或群友接话」做物理刹停：
    1. 保留用户/Preset 自定义的 `baseStops`（去重后优先占位）；
    2. 当 `pacing.anti_godmodding && pacing.auto_stop_sequences` 为 `true` 时，追加换行起头的防越权停词（仅当名称长度 `>= 2` 且非通用停用词，避免误截断正文）：
       - `'\n' + userName + ':'`、`'\\n' + userName + '：'`（自动规范化，保留有效不重复项）；
       - 若为群聊，再按需为活跃的非当前发言角色追加 `'\n' + otherName + ':'`；
    3. 全程严格限制返回数组长度 `<= maxStops`（默认 `4`，严格兼容 OpenAI / Anthropic / Gemini 上游最多 4 个 stop sequences 的硬限制，防止部分厂商返回 400）。

- **`resolveEffectiveMaxTokens({ baseMaxTokens, pacing, modelInfo, stateEnabled, regenerateHint }): number`**
  - 若 `modelInfo?.supports_reasoning === true`：直接返回 `baseMaxTokens`（绝不硬砍思考链预算！）。
  - 若为非思考模型：
    - 优先级 1：若 `pacing.soft_max_tokens !== null`，取 `pacing.soft_max_tokens`（遇到 `regenerateHint === 'shorter'` 再收紧为 `Math.min(..., 480)`）；
    - 优先级 2：按有效篇幅映射软上限：`short -> 450`、`medium -> 850`、`long -> 1600`、`auto -> Infinity`；
    - 状态栏缓冲：若 `stateEnabled === true` 且上限非 `Infinity`，追加 `+ 280` tokens 缓冲确保 `<tavern_state>` 闭合；
    - 返回 `Math.max(120, Math.min(baseMaxTokens, cap))`。

### 4.2 Prompt 组装器接入 (`apps/server/src/core/prompt/assembler.ts`)
- `AssemblyInput` 新增可选字段 `pacingDirective?: string`。
- 若 `input.pacingDirective?.trim()` 非空：
  - 将其作为 `depthEntries` 在 **Depth `0`**（最接近最新一条历史消息、即生成点前夕，仅位于最末尾 `prompt_shield` 之前）以 `role: 'system'`、`source: 'pacing_control'` 插入。
  - 确保纳入 `depthTokens` 预算计算，历史消息裁剪绝不会挤掉 `pacing_control`。

### 4.3 智能残句修剪器 (`apps/server/src/core/prompt/trim.ts`)
- **`trimIncompleteSentence(raw: string): { content: string; trimmed: boolean }`**
  - 由 `chats.ts` 在流结束、未主动中止、无报错、且 `finishReason` 匹配 `/^(length|max_tokens|max_output_tokens)$/i` 且 `chat.pacing_config.trim_incomplete` 为 `true` 时执行。
  - 精确处理边界，避免破坏状态栏和 Markdown 格式：
    1. 分离末尾状态块：若存在完整闭合 `<tavern_state>...</tavern_state>`，先暂存并在正文修剪后再拼回；若末尾存在**未闭合的 `<tavern_state>...`** 残片，直接截除该未闭合标签；
    2. 未闭合 fenced code block 检测（正文出现奇数个 ```` ``` ````）或列表/无正文情况：若裁剪会破坏代码块，则跳过正文句末修剪（仅保留状态块修复）；
    3. 末尾已完整结束判定：去除尾部空白后，若正文已以 `。！？…!?.`（可后接成对闭合引号/括号/星号 `*`、`」』”’")）】》]`）结尾，则直接返回原内容（`trimmed: false`）；
    4. 向前回溯寻找最后一个完整句末边界正则（匹配 `句末标点 + 可选后续闭合引号/括号/星号`），要求保留部分长度 `>= Math.min(20, Math.floor(body.length * 0.35))` 才执行裁剪并返回 `trimmed: true`（防止整段仅有一句长句时被删光）。

### 4.4 `chats.ts` 与 `sanitize.ts` 接入与云端权限
- `apps/server/src/routes/chats.ts`：
  - `POST /api/chats` 与 `PATCH /api/chats/:chatId` 的 `selectPlayerFields` 增加 `'pacing_config'`；
  - `PATCH /api/chats/:chatId` 中对 `pacing_config` 做对象局部合并：`{ ...existing.pacing_config, ...incoming }`（确保玩家只修改 `reply_length` 时不丢失其余设置）；
  - `promptFor(chat, path, draft, context, regenerateHint?)`：传入 `pacingDirective = buildPacingDirective(chat.pacing_config, { isGroup: chat.chat_mode === 'group', regenerateHint })`；
  - `POST /:chatId/messages/stream`：
    - 读取 `hint = input.mode === 'regenerate' ? input.hint : undefined`；
    - 通过 `resolveEffectiveMaxTokens(...)` 计算 `max_tokens`，通过 `buildStopSequences(...)` 合并动态防抢话 `stop_sequences`（传入 `persona?.name ?? 'User'` 与群聊其余成员名，封顶 4 条）送入 `streamChat`；
    - 在 `done` 落库前：当因 `length` 截断或命中 `stop_sequences` 造成末尾残句、且 `chat.pacing_config.trim_incomplete` 为 `true` 时，执行 `trimIncompleteSentence`，把修剪后的正文及 `trimmed: true` 写入 `swipeMeta` 并在 SSE `done` 帧返回更新后的 `message`。
- `apps/server/src/core/shield/sanitize.ts`：
  - `sanitizeChatForPlayer()` 保留 `pacing_config`；
  - `sanitizeMessageForPlayer()` 在 `allowed()` metadata 过滤器中允许透传 `trimmed` 布尔值（如有）。

---

## 5. AI 生成角色与世界书提示词全面升级 (`apps/server/src/core/ai-assist/`)

### 5.1 新增写作工艺模块：`apps/server/src/core/ai-assist/craft-guidelines.ts`
导出精炼、按语言切换（`zh` / `en`）的两个提示词函数（控制每份约 240–360 tokens，避免挤占 `draft-budget.ts`）：

1. **`characterCraftGuidelines(language: 'zh' | 'en')`**
   - **人设结构化与可表演性**：
     - `description`：用具体视觉锚点（外貌特征、衣着细节、随身物件）、身份立场与隐藏矛盾组织，避免空洞形容词堆砌；
     - `personality`：写成“行为模式与交互风格”——口吻/语速/习惯动作、面对试探或危机时的本能反应、底线与软肋，不要只列 dry adjectives；
     - `scenario`：只交代当下这一刻的时间、地点、双方关系与眼前悬念，**不要剧透或提前演完后续剧情**。
   - **`first_mes`（开场白黄金法则 — 决定整场 RP 节奏与篇幅）**：
     - 严格控制在 **180–360 字 / 2–3 个自然段**（英文 120–240 words），杜绝开篇千字小作文；
     - **严禁替 `{{user}}` 说话、做动作、做心理描写或替 `{{user}}` 做决定**；
     - 聚焦此时此地单个切片瞬间，结尾必须停在一个**清晰的开放互动钩子**（一句话、一个动作停顿或递出的问题），把下一拍自然交还 `{{user}}`。
   - **`alternate_greetings`**：若提供，每条切入不同场景/关系张力，同样严格遵守 2–3 段、禁抢话与开放钩子原则。
   - **`system_prompt` & `post_history_instructions`**：只放该角色**独有**的口吻、规则或叙事约定（极简 1–3 句或留空），不要复制通用对话模板。
   - **去 AI 味（词汇 + 结构双约束）**：
     - 词汇层面避开陈词滥调（中文避开“嘴角勾起一抹不易察觉的弧度”“眼中闪过一丝复杂”“空气仿佛凝固”“指节发白”；英文避开 "a smirk played on his lips", "shivers down the spine", "a testament to", "tapestry"）；
     - 结构层面：**禁止“三连排比（Rule of Three）”**式描写（如“心跳加速、呼吸一滞、指节发白”）、**禁止段末说教/升华总结**、坚持 **外显演出（Show, don't tell）**——用具体动作、微表情与带潜台词的对白取代抽象心理总结。

2. **`worldbookCraftGuidelines(language: 'zh' | 'en')`**
   - **原子化条目**：每条只聚焦**1 个明确概念**（地点 / 势力 / 法则 / 器物 / NPC），篇幅 **120–350 字**高密度信息，拒绝把整部世界史写成单条长文。
   - **高信噪比触发词 (`keys`)**：提供 **3–8 个专属名词、简称、别称或行话**；严禁使用 `"世界"`, `"地方"`, `"男人"`, `"女人"`, `"他们"`, `"the"`, `"world"` 等高频泛词，防止无关轮次误触发浪费上下文。
   - **精准 `position` 分层**：全局背景法则 → `before_char` / `top`；具体地点/势力/NPC → `after_char`；即时环境规则 → `at_depth`。
   - **可玩性钩子**：除背景事实外，附带 1–2 个感官细节、潜在利益冲突或传闻悬念，触发后能直接服务角色互动而非百科词条。

### 5.2 接入多轮共创与单轮生成
- **`apps/server/src/core/ai-assist/co-creator.ts`**：
  - `creatorPrompt(session)` 中根据 `session.kind` 拼接 `characterCraftGuidelines(session.language)`（若 `session.with_lorebook` 则一并附带简化版世界书条目准则）或 `worldbookCraftGuidelines(session.language)`；
  - 引导 AI 在对话阶段先帮用户收拢“当下开场瞬间与核心反差”，并在落稿时严守 `first_mes` 篇幅与禁抢话规范。
- **`apps/server/src/routes/ai-assist.ts`**：
  - `POST /character` 与 `POST /lorebook` 同样注入对应 `craftGuidelines`，保证单轮快速生成与多轮共创工坊产出水准一致。

---

## 6. REST API 契约变动总表

本次无需新增冗余路径，均在现有接口上平滑扩展并向后兼容：

| Method | Path | 权限 (Local / Admin / Player) | 变动说明 |
|---|---|---|---|
| `POST` | `/api/chats` | Local / Admin / Player | 请求体可选传入 `pacing_config`；云端 `player` 可用，响应返回完整 `pacing_config` |
| `PATCH` | `/api/chats/:chatId` | Local / Admin / Player(本人) | 支持局部更新 `pacing_config`（如仅改 `reply_length` 或 `pacing_mode`） |
| `POST` | `/api/chats/:chatId/messages/stream` | Local / Admin / Player(本人) | `mode: 'regenerate'` 新增可选 `hint: 'shorter' \| 'slower' \| 'more_detail'`；截断修剪时返回 `metadata.trimmed: true` |
| `POST` | `/api/chats/:chatId/prompt-preview` | Local / Admin | 预览消息列表包含 `source: 'pacing_control'` 的 Depth 0 动态节奏指令 |

---

## 7. 前端 UI/UX 详细规范 (`apps/web`)

### 7.1 会话节奏与篇幅控制组件 (`apps/web/src/components/chat/PacingControls.tsx`)
- 统一封装，同时支持管理员与云端玩家：
  - **推进节奏**：分段或 `Select`（`一回合一拍（默认）` / `自然推进` / `剧情展开` / `关闭`）
  - **回复篇幅**：`简短（1~2段）` / `适中（2~3段，默认）` / `详细（小说风）` / `自由`
  - **实用开关**：
    - `禁止替我说话或行动`（`anti_godmodding`）
    - `自动注入防抢话停止词`（`auto_stop_sequences`，随防抢话展示）
    - `超长截断时自动修剪残句`（`trim_incomplete`）
    - `剧场模式按段逐拍推进`（`vn_paragraph_paging`）
  - （非 `player` 可选输入）自定义单轮 Token 上限（留空按篇幅自动适配；旁注“推理模型仅受字数提示约束，不硬砍思考额度”）。
- **双入口挂载**：
  1. [ContextDrawer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/layout/ContextDrawer.tsx)：在「会话设置」内新增默认展开或紧邻「对话配置」的「节奏与篇幅」折叠区（`Collapsible`）；
  2. [TopBar.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/layout/TopBar.tsx)：在会话中提供一个紧凑的「节奏与篇幅」快捷按钮（点击弹出 `Dialog` 渲染 `<PacingControls />`），**尤其让云端 `player`（无右侧 `ContextDrawer`）和手机端用户也能随时一键调节篇幅与一回合一拍**！

### 7.2 单条消息快捷重写与截断提示 (`MessageBubble.tsx` & `chat.store.ts` & `api/chats.ts`)
- `apps/web/src/api/chats.ts` 与 `apps/web/src/stores/chat.store.ts`：`StreamRequest` 已共享自 `@tavern/shared`，确保透传 `hint`。
- [MessageBubble.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx)：
  - 助手消息 `...` 菜单新增三个高实用快捷重写项：
    - `精简重写（更短）` (`hint: 'shorter'`)
    - `放慢一拍重写` (`hint: 'slower'`)
    - `展开细节重写` (`hint: 'more_detail'`)
  - 当 `message.metadata.trimmed === true` 时，在消息头显示低调徽章 `已修剪尾句`（用户若想接着往下听，点击现有「继续生成」即可）。

### 7.3 视觉小说剧场「按段逐拍推进」 (`VisualNovelStage.tsx` & `chat-visuals.ts`)
- 在 [chat-visuals.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/chat-visuals.ts) 新增纯函数 `splitStoryBeats(markdown: string): string[]`：
  - 按空行（`\n\s*\n`）拆分自然段，同时跟踪 fenced code block（```` ``` ````）避免拆断代码块；合并仅含孤立标点的过短片段。
- 在 [VisualNovelStage.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx)：
  - 当 `!streaming && chat.pacing_config.vn_paragraph_paging && beats.length > 1` 时：
    - 默认处于分拍阅读状态（`beatIndex` 初始为 `0`，随 `current?.id` / `active_swipe_index` 自动归零）；
    - 对话框正文区域显示当前拍内容；底部或角落显示 `第 1 / 3 拍` 与「下一拍」（已到最后一拍时显示已完/回到首拍或切换全文）以及一键切换「显示全文 / 分拍阅读」按钮；
    - 支持点击对话框空白处或按 `Space`/`ArrowRight` 推进下一拍（严格判断聚焦元素非 `INPUT`/`TEXTAREA`/`SELECT` 且无弹窗打开）。

### 7.4 预设模板快捷新建与 AI 共创工坊引导词升级 (`PresetManager.tsx` & `AiCreatorModal.tsx`)
- [PresetManager.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/presets/PresetManager.tsx)：在「新建预设」旁增加「从模板新建」选择面板/下拉，支持一键选用 `@tavern/shared` 内置的 4 套预设模板（沉浸单拍 / 轻快对话 / 去 AI 味白描 / 文学慢热）创建可编辑预设。
- [AiCreatorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/ai-assist/AiCreatorModal.tsx) 快捷 chips：
  - 角色：`['生成高质量初稿', '重写开场白（单拍+禁抢话）', '删掉 AI 套话，语言更自然', '补充 3 条高命中世界书词条']`
  - 世界书：`['生成世界观初稿', '拆分过长词条并精炼触发词', '补充 3 条地点与冲突钩子词条']`

### 7.5 移动端与交互红线
- 所有控件点击区 `>= 40px`，零 `window.confirm/alert/prompt`，`390×844` 视口零横向滚动。

---

## 8. 分阶段实施里程碑（P-1 至 P-5）

### Milestone P-1：Schema + Migration v12 + Backup 同步 + 节奏/停词/修剪纯函数
- 修改：`apps/server/src/db/migrations.ts`、`apps/server/src/core/backup/index.ts`、`apps/server/src/db/repositories/chat.repo.ts`、`packages/shared/src/schemas/chat.ts`、`packages/shared/src/schemas/preset.ts`、`packages/shared/src/index.ts`、`apps/server/src/__tests__/db.test.ts`、`apps/server/src/__tests__/management-art-files.test.ts`
- 新增：`packages/shared/src/presets/templates.ts`、`apps/server/src/core/prompt/pacing.ts`、`apps/server/src/core/prompt/trim.ts`、`apps/server/src/__tests__/pacing-and-trim.test.ts`
- **单测要求**：
  - 覆盖 v11 → v12 升级与历史会话默认值水合；
  - 覆盖 `backup/index.ts` `stageBackup` 校验 `pacing_config_json`；
  - 覆盖 `PRESET_TEMPLATES` 全部 4 套模板通过 `presetInputSchema` 校验；
  - 覆盖 `buildPacingDirective` 各节奏/篇幅/结构性去 AI 味/群聊 Group Nudge/`regenerateHint` 组合；
  - 覆盖 `buildStopSequences` 换行防抢话停词生成、过短/重复名称跳过与严格封顶 4 条；
  - 覆盖 `resolveEffectiveMaxTokens` 对思考模型不硬砍、非思考模型按档位映射及开启状态栏 `+280` 缓冲；
  - 覆盖 `trimIncompleteSentence` 中英文标点、引号、未闭合 `<tavern_state>` 剥离、已完整句不误裁、代码块不误裁、超短文本保护。

### Milestone P-2：Prompt 组装、Chat 流式集成与云端 Player 权限
- 修改：`apps/server/src/core/prompt/assembler.ts`、`apps/server/src/routes/chats.ts`、`apps/server/src/core/shield/sanitize.ts`
- 新增或扩展：`apps/server/src/__tests__/pacing-routes.test.ts`
- **集成测试要求**：
  - 验证 `prompt-preview` 返回 `source: 'pacing_control'` 且位于 Depth 0（群聊含 Group Nudge）；
  - 验证流式请求注入合并后的防抢话 `stop_sequences`（`<= 4` 条）；
  - 验证 `regenerate` 携带 `hint: 'shorter' | 'slower'` 时注入对应临时规则且 `supports_reasoning` 模型不被挤压 `max_tokens`；
  - 验证 `finishReason: 'length'` 时自动修剪残句并持久化 `metadata.trimmed = true`；
  - 验证云端 `player` 可 `PATCH` 修改自己的 `pacing_config` 并传白名单 `hint` 重生成，非法 `hint` 被 Zod 400 拒绝，且响应中绝不泄露系统提示词。

### Milestone P-3：AI 生成角色与世界书提示词工艺升级
- 新增：`apps/server/src/core/ai-assist/craft-guidelines.ts`、`apps/server/src/__tests__/craft-guidelines.test.ts`
- 修改：`apps/server/src/core/ai-assist/co-creator.ts`、`apps/server/src/routes/ai-assist.ts`
- **单测要求**：
  - 验证 `co-creator.ts`（character / lorebook / `with_lorebook=false`）与 `routes/ai-assist.ts`（`/character` / `/lorebook`）在中英文模式下均正确注入对应工艺规则（含结构性去 AI 味：禁三连排比、禁说教总结、外显演出）且不破坏现有 `creator-output.test.ts` / `ai-creator.test.ts`。

### Milestone P-4：前端控制面板、预设模板库、快捷重写与剧场分拍阅读
- 新增：`apps/web/src/components/chat/PacingControls.tsx`
- 修改：`apps/web/src/components/layout/ContextDrawer.tsx`、`apps/web/src/components/layout/TopBar.tsx`、`apps/web/src/components/chat/MessageBubble.tsx`、`apps/web/src/components/chat/chat-visuals.ts`、`apps/web/src/components/chat/VisualNovelStage.tsx`、`apps/web/src/components/presets/PresetManager.tsx`、`apps/web/src/components/ai-assist/AiCreatorModal.tsx`、`apps/web/src/styles/index.css`
- 新增前端单测：验证 `splitStoryBeats()`（普通段落、代码围栏保护、孤立标点合并）。

### Milestone P-5：全量回归测试与构建验收
- 执行验收命令：
  ```bash
  npm run typecheck
  npm test
  npm run build
  ```
- 核对零禁用 API（`window.confirm`/`alert`/`prompt`、`dangerouslySetInnerHTML`），冒烟检查本地与云端 `player` 模式下 `PacingControls`、模板建预设、快捷重写、剧场分拍与 `390×844` 零横向溢出。

---

## 9. 关键陷阱与安全红线 (Pitfalls & Guardrails)

1. **禁止硬砍思考模型的 `max_tokens`**：务必根据 `modelInfo?.supports_reasoning` 判断，思考模型交由 Depth 0 篇幅规则软约束，绝不截断思维链导致正文空白。
2. **保护 `<tavern_state>` 状态协议块**：`trimIncompleteSentence` 必须在剥离或保留完整 `<tavern_state>...</tavern_state>` 后再修剪正文，并清理末尾残缺标签；非思考模型开启状态栏时预留 `+280` tokens。
3. **上游 `stop_sequences` 数量上限与误截断保护**：OpenAI / Anthropic 等主流上游仅允许最多 **4 条** `stop_sequences`，`buildStopSequences` 必须严格封顶 `<= 4`（用户自定义优先）；同时仅匹配带换行起头的 `\n<Name>:` 且跳过长度 `< 2` 的泛化名字，避免正文出现人名就被腰斩。
4. **云端 `player` 严格枚举校验**：`regenerate` 的 `hint` 必须通过 `z.enum(['shorter', 'slower', 'more_detail'])` 在后端映射固定指令，严禁客户端直接传自定义 Prompt 碎片绕过防护。
5. **控制 AI 创作者提示词长度**：`craft-guidelines.ts` 应凝练在 ~240–360 tokens，避免挤占 `co-creator` 草案 JSON 输出预算。
6. **Migration v12 测试同步**：同步更新 `db.test.ts`、`management-art-files.test.ts` 与 `backup/index.ts`。

---

## 10. 可直接执行的提示词

```text
请阅读并严格按照仓库根目录的 PLAN_PACING_AND_PROMPT_QUALITY.md 实现「剧情单回合节奏控制、回复长度治理与 AI 角色/世界书提示词优化（Migration v12）」，按 Milestone P-1 → P-5 顺序落地：

1. 数据库、预设模板与基础算法（P-1）：
   - 将 apps/server/src/db/migrations.ts 的 schemaVersion 升级为 12，新增 chats.pacing_config_json；同步更新 backup/index.ts 列校验、chat.repo.ts JSON 映射及 db.test.ts / management-art-files.test.ts 版本断言。
   - 在 packages/shared/src/schemas/chat.ts 新增 pacingConfigSchema（默认 pacing_mode: 'beat'、reply_length: 'medium'、anti_godmodding: true、auto_stop_sequences: true、trim_incomplete: true、vn_paragraph_paging: true）、streamRequestSchema.regenerate.hint、PromptSource 'pacing_control' 与 swipeMetaSchema.trimmed；调优 preset.ts 默认 main（含结构性去 AI 味原则）与 max_tokens 默认值（1024），并在 packages/shared/src/presets/templates.ts 导出 4 套开箱预设模板。
   - 实现 apps/server/src/core/prompt/pacing.ts（Depth 0 单拍节奏/篇幅/防抢话/结构性去 AI 味/群聊 Group Nudge 指令、buildStopSequences 上限 4 条防抢话停词、思考模型安全的 resolveEffectiveMaxTokens）与 trim.ts（残句智能修剪，保护完整代码块与 <tavern_state>），并编写完备单测。

2. Prompt 组装与流式集成（P-2）：
   - 在 assembler.ts 注入 Depth 0 的 pacing_control 块；在 chats.ts 与 sanitize.ts 打通 local/admin/player 的 pacing_config 读写、动态注入 stop_sequences、regenerate hint 临时加权与截断残句修剪落库（含 trimmed 标记透传），补充集成测试。

3. AI 生成角色与世界书提示词工艺升级（P-3）：
   - 新增 apps/server/src/core/ai-assist/craft-guidelines.ts，并接入 co-creator.ts 与 routes/ai-assist.ts（强制 first_mes 2-3 段 + 单拍开放钩子 + 禁替 user 行动 + 词汇及结构性去 AI 味，世界书原子化拆分 + 高信噪比实体触发词 + 可玩性钩子），编写单测验证。

4. 前端控制面板、预设模板与剧场分拍体验（P-4 & P-5）：
   - 实现 PacingControls.tsx，同时接入 ContextDrawer.tsx 与 TopBar.tsx（确保云端 player 与移动端也可一键切换「一回合一拍 / 简短适中详细 / 防抢话停词」）。
   - 在 PresetManager.tsx 增加「从模板新建」一键应用 4 套内置预设；在 MessageBubble.tsx 增加「精简重写 / 放慢一拍重写 / 展开细节重写」与修剪提示；在 VisualNovelStage.tsx 与 chat-visuals.ts 实现 splitStoryBeats 按段逐拍推进与快捷切全文；更新 AiCreatorModal.tsx 快捷引导 chips 并补齐前端单测。
   - 全部完成后运行 `npm run typecheck`、`npm test`、`npm run build` 验证通过并汇报改动。
```
