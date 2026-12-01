# AI 酒馆 Phase 4 实施计划：游戏化状态栏 HUD & 分支同步结构化状态机 + 安全沙箱前端卡

> 本文档为 AI 酒馆（Tavern）Phase 4 增量演进工程规范，承接 **Phase 3（Migration v4）**，严格按 **P4-1 → P4-5** 顺序执行，零破坏升级现有 `data/tavern.db`。

---

## 1. 目标、前提与设计原则（Overview & Principles）

### 1.1 解决的核心痛点
原版 SillyTavern 的“前端卡 / 数值状态栏”存在三大公认顽疾：
1. **AI 算错账 / 擅自篡改**：让模型每轮重输出完整 JSON 或自己加减，经常漏字段或把好感度从 10 直接写成 100；
2. **Swipe 抽卡与切分支状态错乱**：重生成或回滚楼层后，全局状态变量还是上一轮的脏数据，剧情与数值彻底脱节；
3. **DOM 注入不安全且卡顿**：直接向主页面注入脚本容易引起样式冲突、内存泄漏与 XSS 风险。

### 1.2 Phase 4 解决方案与极简铁律
1. **节点级快照（`message_states`）**：状态以 `(message_id, swipe_index)` 为复合主键存储。**切换 Swipe、删除 Swipe、切换剧情分支、级联删子树、克隆新会话时，状态自动随节点精确同步回档，零漂移**。
2. **确定性增量结算（Deterministic Ops）**：模型只输出语义化变更指令（`add` / `sub` / `set` / `push` / `remove`），**由服务端代码执行运算、类型校验与 `min/max/max_delta` 范围钳位**。
3. **极简呈现铁律**：未启用状态栏的角色卡（`mode: 'none'`）在聊天界面**完全不显示任何状态栏或额外图标**；启用后支持开箱即用的「原生声明式 HUD」与隔离安全的「`iframe sandbox` 自定义前端卡」。

---

## 2. 数据库迁移设计（Database Schema — Migration v5）

在 [migrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/db/migrations.ts) 新增幂等 **Migration v5 (`state_hud_and_sandbox`)**：

```sql
-- Migration v5: state_hud_and_sandbox
ALTER TABLE characters ADD COLUMN state_config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE chats ADD COLUMN state_enabled INTEGER; -- NULL=跟随角色卡, 0=关闭, 1=开启

CREATE TABLE IF NOT EXISTS message_states (
  message_id TEXT NOT NULL,
  swipe_index INTEGER NOT NULL DEFAULT 0,
  chat_id TEXT NOT NULL,
  state_json TEXT NOT NULL DEFAULT '{}',
  delta_json TEXT NOT NULL DEFAULT '{}',
  errors_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'initial', -- 'initial' | 'auto' | 'manual'
  updated_at TEXT NOT NULL,
  PRIMARY KEY (message_id, swipe_index),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_message_states_chat
  ON message_states(chat_id);
```

> **天然一致性保障**：由于 `message_id` 设有 `FOREIGN KEY ... ON DELETE CASCADE`，当树形级联删除某一剧情分支时，该分支所有状态快照自动清理；切换分支时按新路径查最后一个有状态节点，永不串台。

---

## 3. 共享 Schema 与类型扩展（`@tavern/shared`）

### 3.1 `packages/shared/src/schemas/state.ts`
```ts
export const stateFieldTypeSchema = z.enum(['number', 'string', 'boolean', 'enum', 'list']);

export const stateFieldSchema = z.object({
  key: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/),
  label: z.string().min(1).max(40),
  type: stateFieldTypeSchema,
  default_value: z.union([z.number(), z.string(), z.boolean(), z.array(z.string())]),
  min: z.number().optional(),
  max: z.number().optional(),
  max_delta: z.number().positive().optional(), // 单轮允许最大增减幅度，防数值崩坏
  unit: z.string().max(12).optional(),
  display: z.enum(['number', 'bar', 'badge', 'hidden']).default('number'),
  options: z.array(z.string()).default([]),    // type === 'enum' 时使用
  description: z.string().max(200).default(''),
});

export const characterStateConfigSchema = z.object({
  mode: z.enum(['none', 'declarative', 'sandbox']).default('none'),
  fields: z.array(stateFieldSchema).max(32).default([]),
  update_instruction: z.string().default(''),
  sandbox_html: z.string().default(''),
  hide_state_block: z.boolean().default(true),
  hud_position: z.enum(['top', 'drawer']).default('top'),
});

export const statePatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set'), key: z.string(), value: z.union([z.number(), z.string(), z.boolean(), z.array(z.string())]) }),
  z.object({ op: z.literal('add'), key: z.string(), value: z.number() }),
  z.object({ op: z.literal('sub'), key: z.string(), value: z.number() }),
  z.object({ op: z.literal('push'), key: z.string(), value: z.string() }),
  z.object({ op: z.literal('remove'), key: z.string(), value: z.string() }),
]);

export const messageStateSchema = z.object({
  message_id: idSchema,
  swipe_index: z.int().nonnegative(),
  chat_id: idSchema,
  state: z.record(z.string(), z.unknown()),
  delta: z.record(z.string(), z.unknown()),
  errors: z.array(z.string()),
  source: z.enum(['initial', 'auto', 'manual']),
  updated_at: z.string(),
});
```

### 3.2 既有 Schema 扩展
- `packages/shared/src/schemas/character.ts`：`characterInputSchema` / `characterSchema` 增加 `state_config: characterStateConfigSchema.default(...)`。
- `packages/shared/src/schemas/chat.ts`：
  - `chatInputSchema` / `chatSchema` 增加 `state_enabled: z.boolean().nullable().default(null)`；
  - `ChatDetail` 增加 `state: MessageState | null`；
  - `ChatSseEvents['done']` 增加可选 `state?: MessageState`；
  - `PromptSource` 增加 `'state_context'`。
- 内置 3 套一键状态模板常量（`packages/shared/src/constants/state-templates.ts`）：
  1. `romance`（恋爱养成：好感度 0–100 条、心情、当前地点、时间）
  2. `fantasy_rpg`（奇幻冒险：生命 HP、法力 MP、金币、状态 Buff 列表、背包物品列表）
  3. `mystery`（悬疑推理：信任度、已掌握线索列表、时间、所在区域）

---

## 4. 核心引擎规格（Core Engine Specifications）

### 4.1 确定性状态机引擎（`apps/server/src/core/state/`）
1. **父节点快照解析（`resolvePathState`）**：
   - 沿当前 `activePath` 从最新消息向前查找最近一条存在于 `message_states`（匹配 `(msg.id, msg.active_swipe_index)`）的记录；
   - 若整条路径均无状态记录，则基于角色 `state_config.fields` 的 `default_value` 构建初始状态 `initialState`。
   - **重生成（Swipe/分支）关键点**：当为某条消息 `target` 生成回复时，继承基线必须是 **`target` 之前的历史路径状态（`pathBeforeTarget`）**，绝对不能继承被替换的旧 Swipe 自己的状态！
2. **Prompt 状态注入（`assembler.ts`）**：
   - 当会话启用状态栏（`(chat.state_enabled ?? (character.state_config.mode !== 'none')) === true` 且 `fields.length > 0`）：
   - 在 Prompt 中注入一条 `source: 'state_context'` 系统块（置于 `post_history` 之前）：
     - 展示当前真实状态 JSON 与各字段约束说明；
     - 下达简明协议要求：在正常剧情回复结束后，另起一行附加：
       ```text
       <tavern_state>{"ops":[{"op":"add","key":"affection","value":2},{"op":"set","key":"location","value":"咖啡馆"}]}</tavern_state>
       ```
3. **解析与确定性结算（`applyStateOps`）**：
   - 从模型完整回复中提取最后一个 `<tavern_state>([\s\S]*?)<\/tavern_state>` 块（容错去除 Markdown 代码块包裹）。
   - 若模型未输出或 JSON 解析失败：**绝不抛出 500 错误**，保持 `nextState = baseState`，在 `errors` 中记录友好提示，仍正常落库消息与状态快照。
   - 对每条合法 `op` 按字段定义执行确定性运算：
     - `number`：`add`/`sub`/`set`，按 `max_delta` 限制单轮变动幅度，再按 `[min, max]` 钳位；
     - `enum`：校验新值必须在 `options` 内，否则忽略并记 error；
     - `boolean`：仅接受布尔值；
     - `list`：`push` 去重追加（上限如 50 项），`remove` 精确移除；
   - 计算 `delta`（如数值字段记录 `+5` / `-3`，字符串/布尔记录前后变更），写入 `message_states(message_id, active_swipe_index, ...)`。
   - **支持「续写（Continue）」**：续写完成后重新对合并后的完整正文提取 `<tavern_state>` 并从 `pathBeforeTarget` 重算，保证一致性。
4. **展示剥离工具（`stripStateBlock`）**：
   - 当 `hide_state_block === true` 时，前端渲染 Markdown 与 TTS 朗读前自动剥离 `<tavern_state>[\s\S]*?(?:<\/tavern_state>|$)`（含流式输出末尾刚出现半截 `<tavern_state` 标签时的预览抑制），让玩家只看到纯净小说文本。
5. **Swipe / Branch / Clone 同步（`chat.repo.ts`）**：
   - **切换 Swipe**：返回 `(messageId, nextIndex)` 对应的 `message_states`（若该 Swipe 恰好是历史旧消息无对应状态则沿路径回退最近祖先状态）；
   - **删除 Swipe**：在事务中删除 `message_states(messageId, index)` 并把 `swipe_index > index` 的记录 `swipe_index - 1` 对齐重排；
   - **克隆分支**：将路径中涉及的 `(oldMsgId, activeSwipe)` 状态快照一并克隆映射到新会话消息。

### 4.2 安全沙箱前端卡协议（`apps/web/src/components/state/SandboxHud.tsx`）
当角色 `state_config.mode === 'sandbox'` 且包含 `sandbox_html` 时，必须遵守以下安全隔离规范：
1. **严格隔离属性**：
   - 使用 `<iframe sandbox="allow-scripts" title="角色状态卡" ... />`；
   - **严禁开启 `allow-same-origin`、`allow-top-navigation`、`allow-forms`、`allow-popups`**，确保沙箱脚本绝对无法读取主站 `localStorage`、Cookie 或调用 `/api/*`。
2. **强制 CSP 头部**：
   - 服务端/前端在组装 `srcDoc` 时强制在 `<head>` 顶部注入：
     ```html
     <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:;">
     ```
   - 阻断一切外网 `fetch`/`XHR`/图片外链泄露隐私的可能。
3. **最小化 `postMessage` 通信桥**：
   - 宿主机 → 沙箱：仅当状态、主题（`dark`/`light`）或消息变化时推送 `{ type: 'tavern:state', state, delta, theme, characterName, userName }`；
   - 沙箱 → 宿主机（校验 `event.source === iframe.contentWindow`）：
     - `{ type: 'tavern:resize', height: number }`：安全钳位高度（`80px–420px`）自适应面板高度；
     - `{ type: 'tavern:action', promptText: string }`：允许前端卡按钮把预设行动词填入聊天输入框（由用户确认发送，不自动私自调 API 发消息）。

---

## 5. REST API 契约（API Specification）

| 模块 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **角色状态配置** | `PATCH /api/characters/:id` | 支持更新 `state_config` |
| **会话状态** | `PATCH /api/chats/:chatId` | 支持更新 `state_enabled`（覆写是否开启状态栏） |
| | `GET /api/chats/:chatId` | `ChatDetail` 附带当前有效 `state: MessageState | null` |
| | `GET /api/chats/:chatId/state` | 返回 `{ enabled, config, state, historyDelta }` |
| | `PUT /api/chats/:chatId/messages/:messageId/state` | 手动修正指定消息与 Swipe 的状态值（`source: 'manual'`，不触发 AI） |
| | `POST /api/chats/:chatId/state/reset` | 将当前激活节点状态重置为角色初始默认值 |

---

## 6. 前端 UI/UX 增量规格（UI/UX Specification）

1. **原生声明式状态栏 HUD（`components/state/StateHudPanel.tsx`）**：
   - **无配置彻底隐身**：普通纯对话角色不渲染任何 HUD；
   - **聊天顶部紧凑状态条（`hud_position: 'top'`）**：可一键折叠为单行胶囊，展开显示数值进度条（`number + bar`）、紧凑状态徽章与物品列表 Tag；数值刚变化时在旁边短暂显示 `+3` / `-5` 变化徽章；
   - **所见即改（上帝模式）**：点击任一数值或属性项，弹出轻量编辑框直接修改并调用 `PUT /messages/:id/state` 保存。
2. **受控沙箱渲染器（`components/state/SandboxHud.tsx`）**：
   - 自动向 `srcDoc` 注入当前主题 CSS 变量（`--bg-surface`, `--text-primary`, `--accent` 等），让自定义前端卡在暗/亮双主题下都不刺眼。
3. **角色详情抽屉新增「状态栏」Tab（`CharacterDetailDrawer.tsx`）**：
   - 提供「关闭 / 极简原生状态栏 / 自定义 HTML 沙箱」三态开关；
   - 顶部提供 **3 个一键模板按钮**（恋爱养成 / 奇幻 RPG / 悬疑推理），点击直接生成可增删改的字段列表；
   - 沙箱 HTML 编辑器放在折叠区，自带「实时预览」面板。

---

## 7. 分阶段执行里程碑（Milestones P4-1 至 P4-5）

### P4-1：Migration v5 + `@tavern/shared` Schema 与模板常量
- 完成 Migration v5（`message_states` 表与 `state_config_json` / `state_enabled`）、`schemas/state.ts` 与 `state-templates.ts`。
- 验证：`npm run typecheck && npm run test`

### P4-2：确定性状态机引擎 + Swipe/分支快照同步（+ 单元测试）
- 实现 `core/state/`、`assembler.ts` 注入、流式完成/续写结算与 `chat.repo.ts` Swipe/分支/克隆状态联动。
- **必测用例**：
  1. 模型输出 `<tavern_state>` 后 `add`/`sub` 结算准确，`min/max` 与 `max_delta` 钳位生效；
  2. 非法 JSON 不崩溃，保留上一节点状态并记录 `errors`；
  3. **抽卡切 Swipe 后状态精确回切到对应 Swipe 快照**；
  4. **切换分支、删除分支子树后，各分支状态完全隔离不串台**；
  5. 删除某版 Swipe 后 `message_states.swipe_index` 正确重排。
- 验证：`npm run typecheck && npm run test`

### P4-3：前端声明式 HUD、沙箱渲染器与角色状态配置 Tab
- 实现 `StateHudPanel.tsx`、`SandboxHud.tsx`、`stripStateBlock`（含流式抑制）及 `CharacterDetailDrawer` 状态栏配置。
- 验证：`npm run typecheck && npm run test && npm run build`

### P4-4：端到端冒烟验证与文档更新
- 验证创建带模板状态栏的角色 -> 多轮对话数值增减 -> Swipe 抽卡数值回档 -> 切分支数值隔离 -> 手动编辑数值 -> 沙箱渲染与 `390×844` 移动端无溢出；更新 `README.md`。
- 验证：`npm run typecheck && npm run test && npm run build`

---

## 8. 关键避坑清单（Guardrails）

1. **严禁使用 `allow-same-origin` 运行沙箱 `iframe`**：`allow-scripts` + `allow-same-origin` 等于没有沙箱，前端卡脚本可以直接绕过隔离读取主站数据。
2. **禁止模型直接覆写未经钳位的数值**：所有数值 `add`/`sub`/`set` 必须由服务端代码执行校验与 `min`/`max`/`max_delta` 钳位。
3. **重生成时必须继承目标之前的祖先状态**：不能拿被替换的旧 Swipe 状态作为下一版抽卡的初始值。
4. **流式输出时处理半截 `<tavern_state` 标签**：正在生成尾部标签时前端需做预览截断抑制，防止页面闪现原始 JSON 代码。
5. **保持普通角色卡 100% 零感知**：未开启状态栏的角色卡不得多出额外 Prompt Token 消耗或界面占位。

---

## 9. 可直接发给 Codex 的执行指令

```text
请先完整阅读当前目录的 PLAN_PHASE4.md，严格按照其中的 Migration v5、共享 Schema、节点级状态快照表（message_states）、确定性状态机引擎、受控 iframe 沙箱协议、前端 HUD 规范以及 P4-1 至 P4-4 里程碑，在现有 AI 酒馆代码库上增量实现 Phase 4 功能。

核心要求：
1. 严格按 P4-1 -> P4-4 顺序推进，每完成一个里程碑运行 `npm run typecheck && npm run test`（前端阶段加跑 `npm run build`），全绿后再进入下一阶段。
2. 严守第 8 节 5 条避坑红线：状态快照必须与 `(message_id, swipe_index)` 绑定并随 Swipe/分支/删除精确同步回档；数值运算与钳位由服务端确定性执行；iframe 沙箱严禁使用 `allow-same-origin` 且必须强制 CSP 阻断外联；流式输出时抑制半截 `<tavern_state` 标签闪烁。
3. 未开启状态栏的角色卡在聊天页完全不显示 HUD 也不注入状态提示词；桌面与 390×844 移动端均无横向溢出且触控热区 >= 40px。
4. 全部完成后运行 `npm run typecheck && npm run test && npm run build` 并做生产态冒烟验证，向我汇报各里程碑实现与测试结果。
```
