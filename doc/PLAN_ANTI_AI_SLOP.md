# 对话去 AI 味与自然拟人表达系统化升级计划

> **前置基准**：基于当前 `main` 工作区状态，保持数据库 `schemaVersion = 13`（**零数据库迁移**，所有新增会话节奏配置通过 `chats.pacing_config_json` 与 Zod `.default(...)` 平滑 hydrated）。
> **核心定位**：结合业界角色扮演产品与社区（SillyTavern / RisuAI / 星野 / 猫箱 / 2025–2026 Anti-Slop 工程实践）的成熟经验，直接消除 Tavern 当前对话中**“全英文提示词导致的英译中腔”**、**“每轮强制微动作 + 强行抛反问钩子的剧本杀流水线味”**、**“示例对话未被拆成真实 Few-Shot”**与**“近几轮高频套话滚动复读”**，让角色回复更像真实人类在开口对话（并与现有 `dialogue_only` + 情绪演绎 TTS 无缝协同）。

---

## 一、硬性约束与兼容边界

1. **零数据库迁移**：保持 `schemaVersion = 13` 不变；所有新增节奏字段均挂载于 [chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts#L100-L108) 的 `pacingConfigSchema` 并附带向后兼容默认值。
2. **厂商与模型中立、接口安全兼容**：
   - 不绑定或硬编码任何第三方服务商域名与真实密钥。
   - **采样参数与 Prefill 安全边界**：Anthropic 适配器不接收 `presence_penalty` / `frequency_penalty`，OpenAI 原生推理模型（`gpt-[56]` / `o[134]`）与开启 `supports_reasoning` 的模型不传非兼容参数、且跳过 `dialogue_prefill`；Gemini 适配器跳过 trailing `assistant` prefill。
3. **不触发「负面提示词反噬（Pink Elephant 效应）」**：
   - 主提示词与常规节奏规则中**禁止堆砌长串禁词表**（避免反而在上下文高权激活这些词）；
   - 仅当动态检测抓到最近几轮确实重复出现某套话、动作词或连续反问时，才在当轮精准注入 1–2 句极短纠偏提醒。
4. **保持已有测试契约与云端权限**：
   - 保留 `characterCraftGuidelines`（[craft-guidelines.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/craft-guidelines.test.ts)）原有接口与行为，不无故打断既有测试。
   - `player` 角色继续通过已允许的 `PATCH /api/chats/:id` 与重写菜单操作会话节奏，不改 [sanitize.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/sanitize.ts#L112-L122) 权限边界。
5. **禁止原生浏览器弹窗与无关文件改动**：严禁使用 `window.confirm` / `window.alert` / `window.prompt`；严禁改动 `.openidea/` 及无关未提交文件。

---

## 二、共享契约与中文原生预设模板（`packages/shared`）

### 2.1 扩展节奏、对白密度与重写提示 Schema（[packages/shared/src/schemas/chat.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/chat.ts#L95-L113)）
1. 新增对白密度枚举并导出类型：
   ```ts
   export const dialogueDensitySchema = z.enum(['dialogue_first', 'balanced', 'descriptive']);
   export type DialogueDensity = z.infer<typeof dialogueDensitySchema>;
   ```
2. 扩展 `regenerateHintSchema`：
   ```ts
   export const regenerateHintSchema = z.enum(['shorter', 'slower', 'more_detail', 'natural']);
   ```
   - 新增 `'natural'` 用于一键「去 AI 味重写」。
3. 扩展 `pacingConfigSchema`（全部提供向后兼容默认值）：
   - `dialogue_density: dialogueDensitySchema.default('balanced')`
   - `anti_repetition: z.boolean().default(true)`
   - `avoid_phrases: z.array(z.string().trim().min(1).max(40)).max(20).default([])`
   - `dialogue_prefill: z.boolean().default(false)`

### 2.2 精炼默认主提示词（[packages/shared/src/schemas/preset.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/preset.ts#L53-L65)）
- 保持 `DEFAULT_SAMPLER_PARAMS`（`max_tokens: 1024`, `temperature: 0.85`, `top_p: 0.95`）稳定。
- 调整 `DEFAULT_PROMPT_BLOCKS` 中 `main` 的写法：保留简洁明确的 `show, don't tell` 与 `Rule of Three` 提醒（兼容 [pacing-and-trim.test.ts#L64-L66](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/pacing-and-trim.test.ts#L64-L66)），但**移除每轮强制动作微表情与每轮必须抛反问钩子的八股约束**，改为鼓励地道口语、自然停顿与“说完即可收尾”。

### 2.3 升级并扩充预设模板（[packages/shared/src/presets/templates.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/presets/templates.ts)）
1. **将 4 套已有模板的 `mainContent` / `postHistoryContent` 全面改为原生中文表达（按其风格精准控制）**，彻底去掉“每轮必写微动作、必留提问钩子”引起的英译中与剧本杀流水账感：
   - `immersive_beat`（`沉浸单拍 · 默认均衡`）：日常感自然叙述，动作只在真正影响当前互动时出现一笔；说完就停，不强行说教或反问。
   - `brisk_dialogue`（`轻快对话 · 快节奏互动`）：短句口语优先，1–2 短段快节奏接话；`max_tokens: 512`。
   - `anti_slop_concise`（`去 AI 味 · 硬核白描`）：
     - 正向白描约束 + **1 组高信噪比正反示范（对 DeepSeek/Claude 实测最有效）**：
       - `❌ AI 腔`：“他眸色一沉，空气仿佛凝固。这不仅仅是一次修理，而是命运的试探。”
       - `✔️ 人话`：“他低头拧紧表冠，‘行了，明天来拿。’”
     - 保留防 `Rule of Three` 提醒与 `{ max_tokens: 850, temperature: 0.88, top_p: 0.9, presence_penalty: 0.2, frequency_penalty: 0.25 }`。
   - `literary_slow_burn`（`文学慢热 · 细腻长文`）：重材质、声音、光线与人物潜台词，禁用抒情总结收尾。
2. **新增第 5 套预设模板 `natural_spoken_zh`（`自然口语 · 对白优先`）**：
   - `description`: `'高口语对白比重、极轻旁白与松弛停顿，去掉剧本杀式动作流水账与反问钩子，日常闲聊及配合语音朗读最佳。'`
   - `mainContent`：以 `{{char}}` 的口吻直接开口接话；对话口语化、有生活烟火气，允许停顿、简短敷衍、打岔或半句话留白；极少用旁白（仅在必要时用极短一笔动作），严禁心理分析长文、“不是……而是……”对偶句和说教总结。
   - `postHistoryContent`：只接当下这半拍的话头，像真人开口一样自然说完就停。
   - `sampler`: `{ max_tokens: 640, temperature: 0.92, top_p: 0.9, presence_penalty: 0.2, frequency_penalty: 0.25 }`。

---

## 三、服务端提示词引擎升级（`apps/server/src/core/prompt/`）

### 3.1 语言自适应与去公式化节奏指令（[apps/server/src/core/prompt/pacing.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/pacing.ts)）
1. 新增并导出语言检测函数：
   ```ts
   export function detectPromptLanguage(input: {
     character: Pick<Character, 'name' | 'description' | 'personality' | 'first_mes'>;
     history?: readonly PromptMessage[];
   }): 'zh' | 'en';
   ```
   - 汇总角色卡文本与最近 3 条 `history` 消息，统计汉字（`\p{Script=Han}`）与拉丁字母数量；当汉字数 `>= 12` 或汉字占比 `>= 0.2` 时判定为 `'zh'`，否则返回 `'en'`。
2. 扩展 `buildPacingDirective(config, options?: { isGroup?: boolean; regenerateHint?: RegenerateHint; language?: 'zh' | 'en' })`：
   - 缺省 `language` 时保持 `'en'`，确保直接调用 `buildPacingDirective` 的既有底层单测向后兼容；对话组装链路中传入检测到的 `language`。
   - 当 `language === 'zh'` 时，输出**精炼简洁的中文指令**（控制整块 Depth-0 提示词在 ~80–160 Tokens 内，避免把模型压成写作文心态）：
     - **`PACING_RULES_ZH`**：
       - `beat`：`单拍节奏：只推进眼下这一句对话或一个即时反应，不跳时间、不总结后续。说完或做完当下动作即可自然停下，不必每轮强行抛反问或引导钩子。`
       - `balanced`：`自然推进：顺着当前互动接话，不跨场景跳步，也不一口气收束整段矛盾。`
       - `story`：`剧情展开：顺滑推演当前场景，把关键选择和反应留给 {{user}}。`
     - **新增 `DIALOGUE_DENSITY_RULES`（按中英文分别定义）**：
       - `dialogue_first`：中文下要求**口语对白占 80% 以上**，能用语气停顿和口语台词表达的绝不另写动作旁白；只在改变场景或肢体意图时写极短 0–1 笔动作。
       - `balanced`：自然穿插对白与必要动作，不为每句台词硬配微表情或动作字幕。
       - `descriptive`：保留细腻感官、环境质感与肢体动作，但仍用具体物件细节替代抽象心理词。
     - **放松与改写去 AI 味原则（替代旧的高压说教）**：
       - 将英文 `ANTI_SLOP_RULE` 与 `zh` 版本解耦：中文强调“说地道中文大白话，允许口语省略与停顿；不用‘不是……而是……’‘与其说……不如说……’等翻译腔和说教收尾；禁用三连排比”；英文保留 `'Rule of Three'` 规则以维持既有单测清晰稳定。
     - **新增 `regenerateHint === 'natural'` 改写覆盖指令**：
       - 中文：`重写要求（去 AI 味）：保持剧情事实与人设不变，去掉翻译腔、套路微动作（如推眼镜/勾嘴角/低半个调）、“不是…而是…”句式和升华结尾，改成真正像本人日常开口说的人话。`
       - 英文：对应自然口语去套话指令（`Rewrite naturally...`）。

### 3.2 新建 Prompt 层动态防复读模块（`` `apps/server/src/core/prompt/anti-repetition.ts` ``）
针对商业 API 不支持 DRY/XTC 采样器的现实限制，实现零延迟、平时零额外 Token 的 **Prompt-Level DRY**：
```ts
export function buildAntiRepetitionNote(input: {
  history: readonly PromptMessage[];
  avoidPhrases?: readonly string[];
  language?: 'zh' | 'en';
  ignoreNames?: readonly string[];
}): string | undefined;
```
1. **采样范围**：仅取最近 4 条 `assistant` 回复，先经 `stripStateBlock` 清理协议块。
2. **三类精准检测**：
   - **高频 AI 腔句式/套话**：统计近期重复命中 `>= 2` 次（或最近一轮单独出现 `>= 2` 次）的模板：
     - 中文：`不是[^。！？\n]{1,16}[，,]?而是`、`与其说[^。！？\n]{1,16}不如说`、`空气仿佛凝固`、`嘴角勾起`、`眸色一沉`、`眼底闪过`、`声音低了?半`、`眼皮都没抬`、`指节泛白`、`喉结滚动`、`带着几分`、`话音未落`；
     - 英文：`not [^.!?\n]{1,30}, but `、`a dance of`、`testament to`、`tapestry`、`shiver down`、`palpable`。
   - **近几轮重复意象/动作 n-gram**：提取不同 `assistant` 轮次间跨轮反复出现的 2–5 字中文动作/物件短语（过滤常用虚词与 `ignoreNames` 中的角色名/用户名）或英文 2-gram，最多取前 3 个高频词。
   - **开头与结尾单一化**：检测是否连续 `>= 2` 轮都以问号（`？` / `?`）结尾，或连续 `>= 2` 轮使用完全相同的句首 3 字起手式。
3. **合并用户个人避雷词**：汇总 `avoidPhrases`（过滤换行/控制符，最多 20 条）。
4. **严格防反噬规则**：
   - **若历史干净未检测到重复且 `avoidPhrases` 为空，直接返回 `undefined`**，不在上下文塞任何负面提示！
   - 若命中任意一项，生成 1 句 `<= 140` 字符的超紧凑中文（或英文）提醒，例如：
     `【防复读】前几轮已重复出现「不是…而是…」「镊子」且连续反问结尾；本轮请换用直接陈述与全新表达，自然收尾。`
5. 在 [apps/server/src/core/prompt/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/index.ts) 导出 `detectPromptLanguage` 与 `buildAntiRepetitionNote`。

### 3.3 `mes_example` 真实多轮 Few-Shot 解析（[apps/server/src/core/prompt/assembler.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/assembler.ts#L138-L143)）
1. 新增辅助函数 `parseExampleDialogue(raw: string, charName: string, userName: string): { role: 'user' | 'assistant'; content: string }[] | null`：
   - 先按可选 `<START>` 分段。
   - 在调用 `render(slots.mes_example)` 之后（此时 `{{char}}`/`{{user}}` 已替换为角色名与用户名），按行识别以下说话人前缀（忽略大小写，兼容中文全角冒号 `：` 与英文冒号 `:`）：
     - User 行：`^(?:user|<USER>|<userName>)\s*[:：]\s*(.*)$`
     - Char 行：`^(?:char|<BOT>|<charName>)\s*[:：]\s*(.*)$`
   - 支持单个发言跨多行延续（直到下一个说话人前缀或 `<START>`）。
   - **降级与边界保护**：
     - 仅当 `block.content.trim()` 为空且至少成功解析出 1 条非空 `assistant` 示例发言时，才将 `mes_example` 展开为多条 `{ role: 'user' | 'assistant', source: 'mes_example', ... }` 消息（保留在原本 `mes_example` 槽位所在位置，不打乱前后区块顺序）；
     - 若用户为 `mes_example` 块写了自定义外框模板，或 `mes_example` 本身是不分说话人的纯散文，则**自动回退为原本的单条 `block.role` 消息**，100% 兼容既有预设与 [prompt-assembler.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/prompt-assembler.test.ts)。
   - 为避免超大角色卡挤爆聊天历史预算，对展开后的示例轮次设置稳妥上限（如最多保留最近 12 条消息且总计不超过 `1500` Tokens）。

### 3.4 可选且兼容安全的对话直出 Prefill + 路由联动（[apps/server/src/routes/chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts#L189-L224)）
1. **在 `promptFor(...)` 接入语言检测与动态防复读**：
   - 使用 `detectPromptLanguage({ character: context.character, history })` 算出 `language`。
   - 调用 `buildPacingDirective(chat.pacing_config, { isGroup: chat.chat_mode === 'group', regenerateHint, language })`。
   - 当 `chat.pacing_config.anti_repetition || chat.pacing_config.avoid_phrases.length` 时，调用 `buildAntiRepetitionNote(...)` 并将其与 `pacingDirective` **合并为同一条 Depth-0 指令**（防止增加 `system` 消息碎片数）。
2. **安全可控的 `dialogue_prefill` 机制**：
   - 在 [pacing.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/prompt/pacing.ts) 导出 `resolveDialoguePrefill(input)`：
     - 若 `!enabled`、`continuation === true`、`modelInfo?.supports_reasoning === true`、`provider.type === 'gemini'`，或 `provider.type === 'openai'` 指向 `api.openai.com` 推理/标准不兼容后缀，则返回 `undefined`。
     - 对支持的 `anthropic` 与常规 `openai_compatible` 非推理模型，中文返回 `'“'`、英文返回 `'"'`。
   - 在 [chats.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/chats.ts) 流式生成主流程中：
     - 若计算出 `prefill`：向发给 `adapter.streamChat` 的 `messages` 末尾追加 `{ role: 'assistant', content: prefill }`，将初始累计 `text` 设为 `prefill` 并先向前端推送一帧 `delta(prefill)`。
     - **防双引号保护**：若模型首帧仍回吐了同款左引号（例如连续以 `“` 开头），仅剥掉重复的第一个字符，避免输出 `““你好`；流结束后的 `trimIncompleteSentence` 等修剪逻辑无缝接续完整 `text`。
3. 检查 `PATCH /api/chats/:id` 对 `pacing_config` 的局部合并，确保 `dialogue_density`、`anti_repetition`、`avoid_phrases`、`dialogue_prefill` 在单改其中一个字段时不会丢失其他字段。

---

## 四、前端交互与可控体验（`apps/web`）

### 4.1 一键「去 AI 味重写」（[apps/web/src/components/chat/MessageBubble.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx#L41-L45)）
- 引入 `Sparkles` 图标，在 `rewrites` 快捷重写菜单中增加第一项或高频项：
  ```ts
  { label: '去 AI 味重写', icon: <Sparkles size={15} />, disabled: Boolean(generation), select: () => rewrite('natural') }
  ```
- 既出现在最新助手消息的「快捷重写」按钮菜单，也同步复用在所有历史助手消息的「更多消息操作」菜单中，方便随时清洗跑偏的回复、阻断历史污染。

### 4.2 节奏抽屉与输入框快捷切换（[PacingControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/PacingControls.tsx)、[Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx#L15-L17,L240-L251)）
1. **[PacingControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/PacingControls.tsx)**：
   - 新增 `对白密度` `<Select>`（`dialogue_first`: `口语对白为主（适配语音）`、`balanced`: `对白与动作均衡（默认）`、`descriptive`: `画面描写为主`）。
   - 新增 `动态防复读纠偏` `<Switch>`（`anti_repetition`）。
   - 复用 `<TagInput>` 增加 `个人避雷词（可选）`（`avoid_phrases`，上限 20 个词，输入词条后回车添加，如 `空气凝固`、`不是…而是…`）。
   - 新增 `对白直出预填充（实验）` `<Switch>`（`dialogue_prefill`，附简要说明：跳过铺垫直接开口；推理模型与不支持接口会自动跳过）。
2. **[Composer.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/Composer.tsx#L15-L17,L240-L251)**：
   - 在输入框下方现有 `Popover` 菜单内增加第 3 组 `<ComposerChoices label="对白密度" ... />`（选项简标：`口语对白` / `均衡` / `画面描写`），方便聊天过程中一键切换。

### 4.3 预设模板展示对齐（[apps/web/src/components/presets/PresetManager.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/presets/PresetManager.tsx#L145-L150)）
- 更新 `templateTags`，为新增的 `natural_spoken_zh` 补充卡片标签：
  ```ts
  natural_spoken_zh: ['口语对白', '极轻旁白', 'max 640'],
  ```
- 校验 `PresetManager` 从模板列表创建第 5 套模板与已有 4 套完全顺畅。

---

## 五、既有测试调整、新增测试与验收清单

### 5.1 既有测试同步检查（Codex 需重点关注）
1. **[apps/server/src/__tests__/pacing-and-trim.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/pacing-and-trim.test.ts)**：
   - 第 37–45 行：`pacingConfigSchema.parse({})` 期望对象补齐 `dialogue_density: 'balanced'`、`anti_repetition: true`、`avoid_phrases: []`、`dialogue_prefill: false`。
   - 第 69–78 行：`PRESET_TEMPLATES` 数量更新为 `5`，名称列表末尾增加 `'自然口语 · 对白优先'`，`max_tokens` 数组更新为 `[1024, 512, 850, 1600, 640]`。
   - 第 62–67 行与第 164–195 行：保持默认英文 `buildPacingDirective` 测试语义稳定，并补充中文模式验证。
2. **[apps/server/src/__tests__/craft-guidelines.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/craft-guidelines.test.ts)** 与 **[prompt-assembler.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/prompt-assembler.test.ts)**：
   - 保持全部现有断言零破坏通过。

### 5.2 新增测试用例
1. **服务端测试（建议新建 `` `apps/server/src/__tests__/anti-ai-slop.test.ts` ``）**：
   - `detectPromptLanguage`：准确识别纯中文角色/历史、中英混排角色与纯英文角色。
   - `buildPacingDirective`：`language: 'zh'` 下输出紧凑中文规则、不包含“强行抛钩子”要求、正确反映 `dialogue_first` / `balanced` / `descriptive`，以及 `regenerateHint: 'natural'` 改写指令。
   - `buildAntiRepetitionNote`：
     - 最近几轮无复读且无 `avoidPhrases` 时**严格返回 `undefined`**（不污染上下文）；
     - 检测到连续 `不是…而是…` / `空气凝固`、高频动作词复读或连续 `？` 结尾时生成简洁纠偏；
     - 忽略角色名/用户名，不被名字本身误触发，且正确融合用户自定义 `avoidPhrases`。
   - `parseExampleDialogue` 与 `assemblePrompt`：
     - 将 `<START>` + `{{user}}:` / `{{char}}:` 拆分为真实多轮 `{ role: 'user' | 'assistant', source: 'mes_example' }` 消息；
     - 非对话格式的散文示例与带自定义模板内容的 `mes_example` 区块优雅回退为原单条系统/角色块。
   - `resolveDialoguePrefill` 与 `/api/chats/:id/messages/stream`：
     - 推理模型 / Gemini / 续写模式跳过 prefill；
     - 支持的模型下将 `“` 预填到请求末尾与返回流首段，且首包带引号时自动去重、不出现 `““`；
     - `{ mode: 'regenerate', hint: 'natural' }` 正确注入去 AI 味重写指令，且 `PATCH /api/chats/:id` 支持局部更新 `avoid_phrases` 与 `dialogue_density` 而不丢原有字段。
2. **前端测试（建议新建 `` `apps/web/src/__tests__/anti-ai-slop.test.tsx` ``）**：
   - `MessageBubble` 快捷重写与更多菜单包含 `去 AI 味重写`，点击调用 `generate(..., { mode: 'regenerate', targetMessageId, hint: 'natural' })`。
   - `PacingControls` 可切换 `dialogue_density`、开关 `anti_repetition` / `dialogue_prefill` 并增删 `avoid_phrases`。
   - `Composer` 底部节奏气泡弹窗可快捷切换 `dialogue_density`。

### 5.3 实施顺序建议（供 Codex 分步执行）
1. `packages/shared`：更新 `schemas/chat.ts`、`schemas/preset.ts`、`presets/templates.ts`。
2. `apps/server/src/core/prompt`：新增 `anti-repetition.ts`，更新 `pacing.ts`、`assembler.ts` 与 `index.ts`。
3. `apps/server/src/routes/chats.ts`：接入语言自适应、`anti-repetition` 合并、`dialogue_prefill` 与安全防双引号处理。
4. `apps/web`：更新 `MessageBubble.tsx`、`PacingControls.tsx`、`Composer.tsx`、`PresetManager.tsx`。
5. 更新 `pacing-and-trim.test.ts` 并新建前后端测试，运行全量校验：
   ```bash
   npm run typecheck && npm test && npm run build
   ```
   全部通过后再交付验证。
