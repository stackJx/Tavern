# AI 酒馆 Phase 5 实施计划：AI 创作助手 + TTS 语音朗读 + 多角色群聊剧场

> 本文档为 AI 酒馆（Tavern）Phase 5 增量演进工程规范，承接 **Phase 4（Migration v5）**，严格按 **P5-1 → P5-5** 顺序执行，零破坏升级现有 `data/tavern.db`。

---

## 1. 目标、前提与设计原则（Overview & Principles）

### 1.1 本阶段三大扩展模块
1. **AI 创作助手**：输入一句话灵感即可生成完整角色卡（含开场白与配套世界书词条），或基于现有角色/世界观批量扩写世界书条目。
2. **TTS 语音朗读**：后端安全代理多种语音合成服务（OpenAI 兼容 TTS / 硅基流动 / Fish Audio / 浏览器零配置语音），支持按角色绑定独立音色、本地音频缓存与台词过滤。
3. **多角色群聊剧场（Group Chat）**：支持在一个房间内拉入多位角色共同演出，提供轮询、权重随机与 `@点名` 触发调度，并完美兼容 Phase 2 的 Swipe 抽卡、分支树与上下文压缩记忆。

### 1.2 极简体验铁律
- **单聊与无语音用户零感知**：
  - 未配置任何 TTS 服务且未开启浏览器语音时，消息栏**绝不出现**多余喇叭按钮；
  - 普通 1v1 单人会话界面保持 100% 不变，仅在群聊会话中出现角色排班条与发言人头像区；
  - AI 创卡功能作为角色库 / 世界书顶部的轻量「AI 生成」按钮弹窗，不常驻占屏。

---

## 2. 数据库迁移设计（Database Schema — Migration v6）

在 [migrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/migrations.ts) 新增幂等 **Migration v6 (`tts_and_group_chats`)**：

```sql
-- Migration v6: tts_and_group_chats
CREATE TABLE IF NOT EXISTS tts_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL, -- 'openai_compatible' | 'siliconflow' | 'fish_audio' | 'browser'
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  default_voice TEXT NOT NULL DEFAULT '',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE characters ADD COLUMN voice_config_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE chats ADD COLUMN chat_mode TEXT NOT NULL DEFAULT 'single'; -- 'single' | 'group'
ALTER TABLE chats ADD COLUMN group_config_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE messages ADD COLUMN speaker_character_id TEXT;

CREATE TABLE IF NOT EXISTS chat_participants (
  chat_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  talkativeness REAL NOT NULL DEFAULT 0.6, -- 0.0 ~ 1.0 发言权重
  muted INTEGER NOT NULL DEFAULT 0,        -- 0 | 1 暂时禁言
  created_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, character_id),
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_participants_chat_order
  ON chat_participants(chat_id, sort_order ASC);
```

---

## 3. 共享 Schema 与类型扩展（`@tavern/shared`）

### 3.1 `packages/shared/src/schemas/tts.ts`
- `ttsProviderTypeSchema = z.enum(['openai_compatible', 'siliconflow', 'fish_audio', 'browser'])`
- `ttsProviderInputSchema`、`ttsProviderSchema`、`publicTtsProviderSchema`（**强制脱敏，仅返回 `has_api_key` 与 `api_key_masked`，永不返回明文密钥**）。
- `characterVoiceConfigSchema`：`{ enabled: boolean (default true), tts_provider_id: idSchema.nullable().default(null), voice_id: z.string().default(''), model: z.string().default(''), speed: z.number().min(0.5).max(2.0).default(1.0), speak_mode: z.enum(['all', 'dialogue_only']).default('all') }`。
- `ttsSynthesizeRequestSchema`：`{ messageId?: idSchema, chatId?: idSchema, characterId?: idSchema, text: z.string().min(1).max(8000), providerId?: idSchema, voice?: z.string().optional(), speed?: z.number().min(0.5).max(2.0).optional() }`。

### 3.2 `packages/shared/src/schemas/ai-assist.ts`
- `aiGenerateCharacterRequestSchema`：`{ idea: z.string().min(2).max(2000), style?: z.string().default(''), language: z.enum(['zh', 'en']).default('zh'), with_lorebook: z.boolean().default(true), provider_id?: idSchema, model_override?: string }`。
- `aiGenerateLorebookRequestSchema`：`{ topic: z.string().min(2).max(2000), character_id?: idSchema, count: z.int().min(1).max(10).default(5), language: z.enum(['zh', 'en']).default('zh'), provider_id?: idSchema, model_override?: string }`。

### 3.3 `packages/shared/src/schemas/chat.ts`
- `chatModeSchema = z.enum(['single', 'group'])`
- `groupConfigSchema = z.object({ activation_strategy: z.enum(['round_robin', 'random', 'manual']).default('round_robin'), allow_self_reply: z.boolean().default(false), auto_continue_count: z.int().min(1).max(3).default(1) })`
- `chatParticipantSchema`：`{ chat_id, character_id, sort_order, talkativeness, muted, character?: Character }`
- `messageSchema` 增加 `speaker_character_id: idSchema.nullable().default(null)`（单聊保持 `null`）。
- `streamRequestSchema` 扩展：
  - `mode: 'send'` 新增可选 `speakerCharacterId?: string`（群聊时可发送消息并立即点名某角色回复）；
  - 新增 `mode: 'group_next'`（`{ mode: 'group_next', speakerCharacterId?: string }`）：在群聊中不新增用户消息，直接调度下一位（或指定）角色接着当前剧情发言。

---

## 4. 核心引擎规格（Core Engine Specifications）

### 4.1 AI 创作助手引擎（`apps/server/src/core/ai-assist/`）
1. **复用现有适配器与安全过滤**：
   - 使用会话/默认或用户指定 `provider` + `model` 调用 `adapters[provider.type].streamChat()`，输出经 `CredentialFilter` 过滤。
2. **结构化 JSON 提取与容错**：
   - 引导模型输出纯 JSON（剥离 ```json 代码块围栏），通过 Zod 校验；若首次格式损坏，自动发起 1 次轻量修复重试。
3. **两大能力**：
   - **创卡生成**：输出完整角色草案 `{ name, description, personality, scenario, first_mes, alternate_greetings, tags, lore_entries?: [...] }`，前端展示可编辑预览弹窗，由用户微调确认后再调用现有入库接口保存（若含 `lore_entries` 则自动创建并绑定内嵌世界书）；
   - **世界书扩写**：可关联现有角色卡设定作为背景上下文，生成 `count` 条结构化条目（含 `name`, `keys`, `content`, `position`），前端支持逐条勾选导入目标世界书。

### 4.2 TTS 语音朗读代理与音频缓存（`apps/server/src/core/tts/`）
1. **文本清洗器（`cleanForSpeech`）**：
   - 自动剥离 `<tavern_state>...</tavern_state>` 标签、Markdown 符号（`**`、`##`、链接语法、代码块）及可选剔除 `*动作旁白*`（当 `speak_mode === 'dialogue_only'` 时仅提取引号内的台词）；
   - 若清洗后为空白字符串，返回 `400 EMPTY_SPEECH_TEXT` 提示无需朗读。
2. **三大服务端适配器 + 浏览器零配置兜底**：
   - `openai_compatible`：`POST ${endpoint}/audio/speech`（Bearer 鉴权，`{ model, input, voice, speed, response_format: 'mp3' }`，兼容 OpenAI TTS、SiliconFlow TTS 及本地 Kokoro / Edge-TTS 兼容代理）；
   - `siliconflow`：支持 `FunAudioLLM/CosyVoice2-0.5B` 等内置中文音色参数规范；
   - `fish_audio`：`POST ${base_url}/v1/tts`（`reference_id` 音色与 `format: 'mp3'`）；
   - `browser`：不经过服务端音频流，前端直接调用 Web Speech API `window.speechSynthesis`（零费用零后端配置）。
3. **轻量音频缓存（`data/cache/tts/`）**：
   - 按 `sha256(providerId + '|' + model + '|' + voice + '|' + speed + '|' + cleanedText)` 缓存合成后的音频文件；
   - 设置磁盘总容量上限（默认 `100MB`），超出时按文件 `atime/mtime` 自动清理最旧缓存；重听同一句台词瞬间响应且零额外费用。

### 4.3 多角色群聊调度与防串戏引擎（`apps/server/src/core/group-chat/`）
1. **发言人调度算法（`selectNextSpeaker`）**：
   - 过滤出所有 `muted === false` 的在场角色；若全部静音则返回 `409 NO_ACTIVE_SPEAKER`。
   - 优先级如下：
     1. 请求显式传入 `speakerCharacterId` → 直接选中；
     2. 在刚发送的用户消息中检测到 `@角色名` 提及（如 `@艾莉娅`）→ 选中被点名的在场角色；
     3. `strategy === 'round_robin'`：找到最后一条 `assistant` 消息的 `speaker_character_id` 在列表中的位置，取下一位（闭环轮转）；
     4. `strategy === 'random'`：按 `talkativeness` 权重随机抽选；若 `!allow_self_reply` 且在场人数 `>= 2`，排除上一条发言角色。
2. **防串戏上下文组装（`assembler.ts` 扩展）**：
   - 群聊模式下以当前选中的 `speakerCharacter` 作为主 `{{char}}`（加载其设定、开场背景、绑定世界书与状态快照）；
   - 在角色设定之后自动注入一条紧凑「在场群成员档案」系统提示（仅列出其他未静音成员的名称与 1 句核心人设摘要，严格控制 Token）；
   - 历史消息中所有 `assistant` 消息若来自其他角色（`speaker_character_id !== currentSpeaker.id`），在发送给模型的文本前加上 `[${speakerName}]: ` 标识，并附加指令：“你只需扮演并输出 {{char}} 自己的动作与台词，严禁替其他角色代言”；
   - 记录 `messages.speaker_character_id = speakerCharacter.id`。
3. **群聊与 Phase 2–4 兼容性**：
   - **Swipe 抽卡**：对某条群聊消息重生成时保留其 `speaker_character_id`，仅针对该角色重新生成一版；
   - **压缩检查点**：群聊的压缩指令自动保留各角色发言人名称标识，确保长剧情群聊同样精准记忆；
   - **状态栏**：群聊中若某角色开启了状态栏，状态隔离/关联正常生效（或主视图展示当前焦点角色状态）。

---

## 5. REST API 契约（API Specification）

| 模块 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **AI 辅助** | `POST /api/ai-assist/character` | 一句话灵感生成角色卡草案与推荐世界书词条 |
| | `POST /api/ai-assist/lorebook` | 生成指定数量的结构化世界书词条草案 |
| **TTS** | `GET /api/tts/providers` | 列表（强制密钥脱敏） |
| | `POST /api/tts/providers` / `PATCH /:id` / `DELETE /:id` | TTS 服务商 CRUD |
| | `POST /api/tts/providers/:id/test` | 合成简短测试音频校验连通性 |
| | `POST /api/tts/synthesize` | 合成并返回音频流（支持缓存命中） |
| **群聊** | `POST /api/chats` | 新增支持 `chat_mode: 'group'` 与 `participant_ids: string[]` |
| | `POST /api/chats/:chatId/participants` | 向群聊添加新角色 |
| | `PATCH /api/chats/:chatId/participants/:characterId` | 更新成员排序、静音、`talkativeness` |
| | `DELETE /api/chats/:chatId/participants/:characterId` | 移出群聊成员（至少保留 2 人，或提示转单聊） |
| | `POST /api/chats/:chatId/messages/stream` | 支持群聊 `mode: 'send'` 与 `mode: 'group_next'`（SSE `start` 事件附带 `speakerCharacterId`） |

---

## 6. 前端 UI/UX 增量规格（UI/UX Specification）

1. **AI 创卡与扩写弹窗（`components/ai-assist/AiCreatorModal.tsx`）**：
   - 角色库顶部「新建角色」旁增加「AI 生成角色」按钮；世界书编辑区增加「AI 扩写词条」按钮；
   - 输入灵感与风格 → 展示生成进度 → 在弹窗内可直接微调名称/人设/开场白/词条勾选 → 点击「保存并开始对话」。
2. **TTS 语音控制**：
   - 仅当至少存在 1 个可用 TTS Provider 时，在每条角色消息底部操作栏显示紧凑「朗读 / 停止」图标按钮；支持局部切换「仅读台词 / 朗读全文」；
   - 工作台设置区新增「语音朗读（TTS）」面板；角色详情抽屉支持选择该角色的专属音色、语速与朗读模式。
3. **群聊剧场 UI（`components/chat/GroupRosterBar.tsx` + `NewChatDialog.tsx`）**：
   - 「新建对话」弹窗顶部增加 `[ 单人对话 | 多角色群聊 ]` 分段切换：群聊模式下支持勾选 2–6 位角色并自定房间名；
   - 群聊消息气泡动态显示真实发言角色的头像、角色名与专属音色；
   - 输入框上方**仅在群聊会话**展示紧凑的「在场角色头像排班条」：点击任一角色头像即可立刻触发 TA 发言（`group_next`），输入框输入 `@` 自动弹出在场角色补全；右侧 `ContextDrawer` 增加「群聊成员管理」折叠卡片（调整发言权重、静音或增减成员）。

---

## 7. 分阶段执行里程碑（Milestones P5-1 至 P5-5）

### P5-1：Migration v6 + `@tavern/shared` Schema 扩展
- 完成 Migration v6（`tts_providers`、`chat_participants`、`voice_config_json`、`chat_mode`、`group_config_json`、`speaker_character_id`）及 `tts`/`ai-assist`/`chat` Schema。
- 验证：`npm run typecheck && npm run test`

### P5-2：AI 创作助手与 TTS 代理缓存引擎（+ 单元测试）
- 实现 `core/ai-assist/`（JSON 围栏剥离、校验修复重试、密钥过滤）与 `core/tts/`（文本清洗、多适配器代理、SHA256 LRU 本地音频缓存、Provider 脱敏 CRUD）。
- 验证：`npm run typecheck && npm run test`

### P5-3：多角色群聊调度与防串戏 Prompt 引擎（+ 单元测试）
- 实现 `core/group-chat/`（`@点名`/轮询/权重随机/禁言跳过）、`assembler.ts` 群聊多角色档案与 `[角色名]:` 防串戏拼接、`chat.repo.ts` 成员 CRUD 与 `speaker_character_id` 持久化。
- 重点测试：轮询顺序正确跳过静音角色；`@角色名` 精确命中；Swipe 保留发言人身份；单聊会话 100% 零回归。
- 验证：`npm run typecheck && npm run test`

### P5-4：前端 AI 创卡、TTS 播放与群聊剧场 UI 落地
- 实现 `AiCreatorModal.tsx`、TTS 设置与消息朗读控制、群聊创建/排班条/`@` 补全与成员管理。
- 保证无 TTS / 非群聊时界面零额外噪音；桌面与 `390×844` 移动端无横向溢出、触控热区 `>= 40px`。
- 验证：`npm run typecheck && npm run test && npm run build`

### P5-5：全链路端到端冒烟与 `README.md` 更新
- 完成生产态冒烟（AI 创卡 -> 拉入群聊 -> `@点名` 与轮流发言 -> 抽卡 Swipe -> 语音合成与缓存复用），更新 `README.md`。
- 验证：`npm run typecheck && npm run test && npm run build`

---

## 8. 关键避坑清单（Guardrails）

1. **严禁破坏既有单聊逻辑**：所有 `speaker_character_id === null` 的既有消息在单聊与旧数据下必须平滑回退 `chat.character_id`。
2. **TTS 密钥与音频流安全**：`GET /api/tts/providers` 必须与 LLM Provider 同等严格脱敏，永不返回明文 `api_key`。
3. **群聊历史防串戏必须稳定**：不要直接把其他角色回复拼成模糊的 `assistant` 原文，必须带 `[角色名]:` 前缀或结构化归属标记，否则模型极易抢台词。
4. **AI 创卡必须经过人工确认再落库**：先返回结构化预览，防止上游模型输出不完整时直接污染用户角色库。
5. **音频缓存严格限制磁盘上限**：超过 `100MB` 自动清理最旧文件，避免长期使用把磁盘撑满。

---

## 9. 可直接发给 Codex 的执行指令

```text
请先完整阅读当前目录的 PLAN_PHASE5.md，严格按照其中的 Migration v6、共享 Schema、AI 创作助手引擎、TTS 语音代理与缓存引擎、多角色群聊调度引擎、REST API 契约、前端 UI 规范以及 P5-1 至 P5-5 里程碑，在现有 AI 酒馆代码库上增量实现 Phase 5 功能。

核心要求：
1. 严格按 P5-1 -> P5-5 顺序推进，每完成一个里程碑运行 `npm run typecheck && npm run test`（前端阶段加跑 `npm run build`），全绿后再进入下一阶段。
2. 严守第 8 节 5 条避坑红线：单聊 100% 零回归；TTS Provider 密钥强制脱敏；群聊历史必须带 `[角色名]:` 归属标记防串戏且兼容 Swipe/分支/压缩；AI 创卡先预览再由用户确认落库；音频缓存控制 100MB 上限。
3. 坚持“未启用功能彻底隐身”铁律：未配 TTS 时消息栏不显示朗读按钮；单聊不显示群成员排班条；桌面与 390×844 移动端均无横向溢出且触控热区 >= 40px。
4. 全部完成后运行 `npm run typecheck && npm run test && npm run build` 并做生产态冒烟验证，向我汇报各里程碑实现与测试结果。
```
