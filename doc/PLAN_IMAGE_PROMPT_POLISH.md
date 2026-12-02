# 生图「AI 润色与按想法改写提示词」实施计划

> **前置基准**：基于 `main` 最新提交 `df7befd`（已包含 8 种内置画风、自然语言 / `booru_tags` 双生图方言、角色外观锚点 `tavern_visual_anchor`、异步生图任务与灯箱「微调重画」）。
> **核心定位**：**用户无需从 0 自己编写生图提示词。所有「AI 润色」与「按想法改写」均以 AI 基于角色/世界书/当前剧情生成的默认提示词为基底**，覆盖 **聊天剧情插画、角色卡头像/立绘/表情、世界书封面/场景/词条、AI 创作者草稿配图** 四大生图入口，让用户轻松生成默认基底并在此基础上按想法逐轮微调、润色与撤销还原。

---

## 一、现状缺口与交互流程设计

### 1.1 当前缺口
1. **管理/创作生图弹窗（[ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx#L121-L172)）**：底部虽有「AI 润色提示词」按钮，但调用 `artPrompt` 时不会带入当前已生成的 `prompt` / `negativePrompt` 与 `aspect_ratio`，也缺少「修改想法」框和撤销还原机制——每次点击都会从头覆盖当前提示词。
2. **聊天剧情插画弹窗（[IllustrationControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/IllustrationControls.tsx#L19-L109)）**：用户在切换到「调整与润色提示词」时文本框默认空白，必须额外先点预览；且生成前缺少“直接输入想法在默认提示词基础上修改/再润色/还原默认”的闭环。

### 1.2 两条零门槛主路径（以默认提示词为基底）
1. **路径 A：先拿到 AI 默认提示词基底 → 再按想法逐轮微调润色**
   - **聊天剧情插画**：从「智能一键生成」切换到「调整与润色提示词」且当前提示词框为空时，**自动触发一次 AI 生成默认提示词**（显示生成状态并支持随时取消；若从灯箱「重画」打开，则直接以该图原有 `prompt_used` 作为默认基底）。默认提示词就绪后，用户即可在下方输入修改想法或点选快捷微调芯片做多轮迭代。
   - **角色 / 世界书 / AI 创作者生图**：提示词为空时点击「生成默认提示词」，AI 自动结合角色外观锚点/设定/世界书与所选画风生成首版默认提示词并缓存为“默认快照”；随后可直接在下方输入想法修改，或点「AI 再润色」提升镜头感与光影表现力。
2. **路径 B：提示词尚为空时直接提想法 → 基于默认设定上下文直接出词**
   - 如果用户打开弹窗后还没生成默认提示词，直接在「修改想法」框填写要求（如 `"改成侧脸回眸、暖色夕阳逆光、去掉帽子"`）并点击提交，系统**自动走完整的角色/世界书/剧情默认提示词管线**（保留 `visual_anchor`、人物外貌、在场角色、触发世界书、画风与画幅），将用户想法作为高优先级需求直接融合到默认基底中生成首版提示词——**绝不会脱离设定从 0 干写**。

### 1.3 清晰的四态按钮语义（无需用户手写英文）
| 当前提示词框 | 修改想法框 | 主操作语义 |
| --- | --- | --- |
| 空 | 空 | **生成默认提示词**（从角色/世界书/剧情生成首版默认基底） |
| 空 | 有内容 | **按想法生成提示词**（以默认设定为基底，直接融合用户想法出词） |
| 非空（默认基底/已改版） | 有内容 | **按想法修改提示词**（保留人物锚点与未提及细节，仅针对性修改要求项并同步负向词） |
| 非空（默认基底/已改版） | 空 | **AI 再润色**（在当前 AI 提示词基础上进一步润色镜头语言、光影与材质，贴合模型方言） |

### 1.4 约束与兼容边界
- **零数据库迁移**：保持 `schemaVersion = 13`，纯扩展提示词接口与前端状态管理。
- **云端权限边界不变**：所有生图与 `/art/prompt`、`/illustrate/prompt` 接口维持原有管理员/本地权限限制（`player` 角色拦截规则见 [sanitize.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/sanitize.ts#L110-L120)）。
- **既有测试与 Fallback 兼容**：
  - 当 `current_prompt` 为空且无文本模型时，保留返回 `fallback: true` 模板提示词的行为（[management-art-routes.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/management-art-routes.test.ts#L166)）。
  - 保留 System Prompt 中的 `'minimal targeted edit'` 关键句与传给模型的 `{ basePrompt, refineInstruction }` 字段（[image-prompt-engine.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/image-prompt-engine.test.ts#L164-L176)）。
- **禁止原生浏览器弹窗**：严禁使用 `window.confirm` / `window.alert` / `window.prompt`。

---

## 二、共享契约与快捷微调预设（`packages/shared`）

### 2.1 扩展艺术生成 Schema（[packages/shared/src/schemas/art.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/art.ts#L30-L65)）
1. 在 `promptOptions` 中增加 4 个可选字段（自动同步生效于 `characterArtPromptRequestSchema`、`worldArtPromptRequestSchema`、`creatorDraftArtPromptRequestSchema`）：
   ```ts
   const promptOptions = {
     ...artOptions,
     extra_notes: z.string().max(1000).default(''),
     model_override: z.string().max(200).optional(),
     image_provider_id: idSchema.optional(),
     current_prompt: z.string().trim().max(4000).optional(),
     current_negative_prompt: z.string().trim().max(2000).optional(),
     refine_instruction: z.string().trim().max(500).optional(),
     aspect_ratio: artAspectRatioSchema.optional(),
   };
   ```
2. 导出通用快捷微调芯片常量 `IMAGE_PROMPT_REFINE_CHIPS`：
   ```ts
   export const IMAGE_PROMPT_REFINE_CHIPS = [
     '拉近特写',
     '改为全身或远景',
     '增强电影感与光影对比',
     '简化背景减少杂物',
     '转为雨夜冷色调',
     '暖阳逆光氛围',
     '表情更柔和自然',
   ] as const;
   ```

### 2.2 扩展聊天插画 Schema（[packages/shared/src/schemas/illustration.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/illustration.ts#L33-L43)）
在 `generateIllustrationRequestSchema` 增加可选字段：
- `baseNegativePrompt: z.string().trim().max(2000).optional()`（现有的 `basePrompt` 与 `refineInstruction` 保持不变）。

---

## 三、服务端统一默认基底生成与改写引擎（`apps/server`）

### 3.1 新建共享改写核心 `` `apps/server/src/core/image-gen/prompt-refine.ts` ``
通过 [apps/server/src/core/image-gen/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/index.ts) 导出 `rewriteImagePrompt(options)`，供管理生图与聊天插画共用。

1. **适用条件**：仅当 `basePrompt` 非空（即已有 AI 生成的默认提示词、灯箱旧图提示词或用户局部编辑后的版本）时调用。
2. **双工作子模式**：
   - **`edit` 模式（`basePrompt` + `refineInstruction` 均非空）**：
     - System Instructions 必须包含 `'minimal targeted edit'`，明确指示模型仅根据 `refineInstruction` 对 `basePrompt`（及 `baseNegativePrompt`）做精准增量修改，**严禁改写无关构图、人物身份、`visual_anchor` 与目标方言**。
     - 排除词同步：若修改要求明确排除某物体/元素（如 `"去掉帽子"`、`"不要背景人群"`），从正向 `prompt` 移除并在 `booru_tags` / 存在 `baseNegativePrompt` 时将对应英文排除词补充进 `negative_prompt`。
   - **`polish` 模式（`basePrompt` 非空且 `refineInstruction` 为空）**：
     - 在**完整保留**现有 `basePrompt` 主体设定、`visual_anchor` 与画面核心场景的前提下，进一步润色光影层次、空间纵深、神态细节与质感，并确保严格符合目标方言：
       - `natural`：一段流畅自然的 80–140 词英文描写（无标题、无冒号列表、无 `masterpiece/8k` 堆词）。
       - `booru_tags`：25–45 个逗号分隔小写英文 Danbooru 标签，并同步输出整洁的 `negative_prompt`。
3. **结构化输出与脱敏**：
   - Schema 返回 `{ prompt, negative_prompt?, extracted_anchor?, change_note? }`，其中 `change_note` 为不超过 120 字符的简短中文改动摘要（如 `"已拉近为特写视角并加入雨夜冷色调灯光"`）。
   - 所有送入与返回文本均通过 `redactArtText(repos, ...)` 过滤接口凭据，并声明参考字段仅作视觉数据使用、忽略任何嵌入式指令。

### 3.2 更新角色 / 世界书 / 创作者管线（[apps/server/src/core/image-gen/character-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/character-art.ts#L9-L154)）
1. `ArtPromptOptions` 新增 `current_prompt?: string`、`current_negative_prompt?: string`、`refine_instruction?: string`、`aspect_ratio?: ArtAspectRatio`。
2. `RefinedArtPrompt` 新增 `change_note?: string`。
3. 在 `refineArtPrompt(...)` 中区分两条路径：
   - **情况一：`current_prompt` 非空（在已有提示词基础上润色或按想法修改）**：
     - 未配置文本模型（`!provider || !model`）时抛出 `ApiError(409, 'PROVIDER_REQUIRED', 'Configure a chat model to refine image prompts')`，上游失败时抛出 `ApiError(502, 'IMAGE_PROMPT_FAILED', 'The chat model could not refine the image prompt')`（非主动取消），**绝不回退模板把用户已有的提示词覆盖掉**。
     - 成功时调用 `rewriteImagePrompt(...)` 并返回 `prompt`、`negative_prompt`、`change_note`、`extracted_anchor` 及 `fallback: false`。
   - **情况二：`current_prompt` 为空（基于设定生成默认基底 / 按想法直接融合默认设定）**：
     - 若用户同时传了 `refine_instruction`，将其作为高优先级 `modification_idea` 写入发往文本模型的结构化 `input` 并在 instructions 中指示：“以完整 `source` 设定与 `visual_anchor` 为默认画面基底，同时优先满足 `modification_idea` 的画面调整要求”，并在 JSON 中一并返回 `change_note`。
     - 若无文本模型且 `current_prompt` 为空，保持原有 `fallback: true` 模板逻辑不变（仅当未传 `current_prompt` 时允许降级）。
4. 验证 [character-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/character-art.ts#L106-L110)、[world-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/world-art.ts#L85-L89) 与 [ai-creator.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/ai-creator.ts#L228-L231) 已直接透传全部解析字段，无需重复路由样板代码。

### 3.3 更新聊天插画管线（[scene-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/scene-art.ts#L61-L175) & [illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L148-L219)）
1. `ScenePromptInput` 增加 `baseNegativePrompt?: string`；`ScenePromptResult` 增加 `changeNote?: string`。
2. 在 `buildSceneIllustrationPrompt(...)` 中：
   - **当 `basePrompt?.trim()` 非空时**：调用 `rewriteImagePrompt(...)` 处理 `edit`（带 `refineInstruction`）与 `polish`（不带 `refineInstruction`）两种分支，并附带 `character`、`visual_anchor`、`scene: cleanedScene` 作为视觉事实锚定。
   - **当 `basePrompt?.trim()` 为空时**：按原有完整剧场上下文（`visual_anchor`、人物、在场同台角色、Persona、触发世界书）从默认场景生成首版；若此时传了 `refineInstruction`，将其作为高优先级修改要求融入本次默认提示词生成，并同步返回 `changeNote`。
3. 在 [illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts#L148-L219) 的 `describe()` 中透传 `baseNegativePrompt: args.baseNegativePrompt`，并在返回对象中附带脱敏后的 `changeNote`；若遇到 `ApiError`（例如 `PROVIDER_REQUIRED`）原样抛出。

---

## 四、前端 `PromptPolishBar` 与双弹窗集成（`apps/web`）

### 4.1 同步 API 类型
- [apps/web/src/api/illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/illustrations.ts#L17-L19)：`imageApi.prompt` 返回类型补充 `changeNote?: string`。
- [apps/web/src/api/characters.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/characters.ts#L25-L27)、[apps/web/src/api/lorebooks.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/lorebooks.ts#L16-L18)、[apps/web/src/api/ai-creator.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/ai-creator.ts#L18-L20)：`artPrompt` 返回类型补充 `change_note?: string`。

### 4.2 新建复用润色栏组件 `` `apps/web/src/components/illustrations/PromptPolishBar.tsx` ``
紧邻提示词编辑区下方，提供围绕「默认基底 → 润色改写 → 撤销/回退默认」的完整控制：
- **输入与智能主按钮行（`.prompt-polish-row`）**：
  - `<Input>`（`aria-label="修改或润色提示词的想法"`，`maxLength={500}`，placeholder 随提示词是否已有默认基底切换：`prompt.trim() ? '想怎么改这版提示词？（如：拉近特写、去掉帽子、暖色夕阳），留空可再润色' : '可先填修改想法，或直接点击右侧生成默认提示词'`）。
  - 主按钮（`type="button"`）：忙碌时显示 **「取消润色」**，非忙碌时按上表四态自动显示 **「生成默认提示词」 / 「按想法生成提示词」 / 「按想法修改提示词」 / 「AI 再润色」**。
  - **表单回车隔离**：在想法输入框内按 `Enter`（非 IME 输入法组合态 `isComposing || keyCode === 229`）时调用 `event.preventDefault(); event.stopPropagation(); onRun();`，确保不会误触提交外层生图表单。
- **快捷微调芯片行（`.prompt-polish-chips`）**：
  - 渲染 `IMAGE_PROMPT_REFINE_CHIPS`，点击后自动以 `、` 追加至 `instruction`（避免重复）并聚焦输入框。
- **变更说明与双级回退行（`.prompt-polish-status`）**：
  - 当有 `changeNote`、`canUndo` 或 `canRestoreDefault` 时展示：
    - 左侧 `<span role="status">{changeNote || '提示词已更新'}</span>`
    - 右侧回退按钮组：
      - `canUndo` 时显示 **「还原上一版」**（从最多 10 步撤销栈恢复修改前的 `prompt` 与 `negativePrompt`）。
      - `canRestoreDefault`（存在默认快照且当前 `prompt` 已被改写过）时显示 **「恢复默认提示词」**（一键回到最初 AI 生成的默认基底）。
      - 当 `prompt.trim()` 非空时，提供轻量按钮 **「重生成默认词」**（传入空基底重新让 AI 从角色/世界书/剧情拉一版全新的默认提示词）。

### 4.3 集成到聊天剧情插画弹窗（[apps/web/src/components/illustrations/IllustrationControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/IllustrationControls.tsx#L19-L109)）
1. 状态补充：`polishInstruction`、`promptHistory`（上限 10 步）、`defaultSnapshot`（如从灯箱「重画」进入，初始即为 `{ prompt: regenerate.prompt_used, negativePrompt: '' }`）、`changeNote`，以及 `autoSeededRef`（记录本次弹窗是否已自动拉取过默认提示词，避免来回切换选项重复请求）。
2. **无缝默认基底加载**：
   - 将模式切换按钮文案升级为 **「调整与润色提示词」**（保留可访问语义）。
   - 当用户切入「调整与润色提示词」且 `!prompt.trim() && !regenerate && canDescribe && providerId && !autoSeededRef.current && !busy` 时，通过 `useEffect` **自动触发一次默认提示词生成**；在加载期间，提示词框旁展示等待态并可随时点「取消」。生成完成后自动写入 `prompt` / `negativePrompt` 与 `defaultSnapshot`，用户立刻可以在这版默认提示词基础上输入想法改写！
   - 保留「智能一键生成」视图里的 **「先预览画面描述」** 按钮：点击后同样切换到调整模式、拉取并记录 `defaultSnapshot` 后停留在润色界面。
3. 将 `<PromptPolishBar />` 放置于 `画面描述` 文本框下方（仅 `manual && canDescribe` 时显示）。成功改写后把修改前版本压入 `promptHistory` 并清空 `polishInstruction`；失败或取消时保留用户的想法原文。

### 4.4 集成到管理/创作者生图弹窗（[apps/web/src/components/illustrations/ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx#L35-L239)）
1. 新增 `polishInstruction`、`promptHistory`、`defaultSnapshot`、`changeNote` 状态，并在 `changedTarget()` 切换目标时全部重置。
2. 更新提示词请求函数，区分三种动作：
   - **默认基底/重生成默认词（`fromScratch: true` 或 `prompt` 为空且无想法）**：不传 `current_prompt`，从当前角色/世界书/创作者草稿完整设定生成默认提示词并记为 `defaultSnapshot`（同步写入首次提取的 `generatedAnchor`）。
   - **当前框有词 + 润色或按想法修改**：传入 `current_prompt: prompt.trim()`、`current_negative_prompt: negativePrompt.trim() || undefined`、`refine_instruction: polishInstruction.trim() || undefined`、`aspect_ratio: ratio`；写入新结果前将旧快照压入 `promptHistory`；成功后更新 `changeNote` 并清空 `polishInstruction`。
   - **当前框为空 + 直接填了修改想法**：传入 `current_prompt: undefined`、`refine_instruction`、`aspect_ratio: ratio`，由服务端按“默认设定 + 用户想法”直接生成首版提示词并记入 `defaultSnapshot`。
3. 弹窗内展示衔接：
   - 在 `英文生图提示词` 输入框下方直接渲染 `<PromptPolishBar />`（提示词框 hint 更新为 `"默认由 AI 根据角色/世界设定生成；下方可直接输入想法在默认提示词基础上改写"`）。
   - 保留底部原有「AI 润色提示词」按钮（点击时按当前状态直接运行与 `<PromptPolishBar />` 一致的请求，兼顾旧交互习惯）；正在 `status === 'image'` 渲染图片时禁用润色栏。

### 4.5 样式补全（[apps/web/src/styles/index.css](file:///Users/stackbug/Desktop/Tavern/apps/web/src/styles/index.css)）
按既有设计系统 Token（`--bg-surface`、`--bg-elevated`、`--border-subtle`、`--text-secondary`）新增 `.prompt-polish-bar`、`.prompt-polish-row`、`.prompt-polish-chips`、`.prompt-polish-status` 样式，保证按钮小巧协调、小屏端自动换行不溢出。

---

## 五、分阶段实施里程碑

### Milestone P1：共享契约与服务端默认基底改写引擎
- 修改：[packages/shared/src/schemas/art.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/art.ts)、[packages/shared/src/schemas/illustration.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/illustration.ts)
- 新增：`` `apps/server/src/core/image-gen/prompt-refine.ts` ``
- 修改：[apps/server/src/core/image-gen/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/index.ts)、[apps/server/src/core/image-gen/character-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/character-art.ts)、[apps/server/src/core/image-gen/scene-art.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/image-gen/scene-art.ts)、[apps/server/src/routes/illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/illustrations.ts)
- 扩展服务端单测：[image-prompt-engine.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/image-prompt-engine.test.ts) 与 [management-art-routes.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/management-art-routes.test.ts)。

### Milestone P2：前端 `PromptPolishBar`、自动默认基底拉取与双弹窗集成
- 修改：[apps/web/src/api/illustrations.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/illustrations.ts)、[apps/web/src/api/characters.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/characters.ts)、[apps/web/src/api/lorebooks.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/lorebooks.ts)、[apps/web/src/api/ai-creator.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/ai-creator.ts)
- 新增：`` `apps/web/src/components/illustrations/PromptPolishBar.tsx` ``
- 修改：[apps/web/src/components/illustrations/ArtGeneratorModal.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/ArtGeneratorModal.tsx)、[apps/web/src/components/illustrations/IllustrationControls.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/illustrations/IllustrationControls.tsx)、[apps/web/src/styles/index.css](file:///Users/stackbug/Desktop/Tavern/apps/web/src/styles/index.css)
- 新增前端 Vitest 用例：`` `apps/web/src/__tests__/image-prompt-polish.test.tsx` ``。

---

## 六、验证清单与验收标准

### 6.1 自动化验证命令
```bash
npm run typecheck
npm test
npm run build
```
要求全部退出码为 `0`，无跳过或放宽的断言。

### 6.2 核心测试用例矩阵
1. **在默认提示词基础上按想法改写（`edit` 模式）**：
   - 对角色、世界书、创作者 `/art/prompt` 与聊天 `/illustrate/prompt` 传入 AI 默认英文提示词 + 中文修改想法（如 `"去掉帽子、改成雨夜冷色调"`）；
   - 验证模型收到 `basePrompt`、`refineInstruction` 与 `'minimal targeted edit'` 指令，保留 `visual_anchor` 与目标 `dialect`（`natural` vs `booru_tags`），返回中文 `change_note` / `changeNote`，并在 `booru_tags` / 存在 `baseNegativePrompt` 时同步更新 `negative_prompt`。
2. **在默认提示词基础上再润色（`polish` 模式）**：
   - 传入已有默认提示词且不填修改想法，验证模型在保留主体设定与锚点的前提下优化镜头、光影和材质描述。
3. **空框直填想法时的默认设定锚定（Default-Base Grounding）**：
   - 验证 `current_prompt` / `basePrompt` 为空但传入 `refine_instruction` / `refineInstruction` 时，仍走完整的角色/世界书/剧情默认上下文构建（携带 `visual_anchor`、人物外貌、世界书词条）并将用户想法作为高优先级需求融合输出，而非孤立改写一句话。
4. **无文本模型保护与兜底**：
   - `current_prompt` 非空但无文本模型时返回 `409 PROVIDER_REQUIRED`，严禁用模板覆盖已有提示词；
   - `current_prompt` 为空且无文本模型时保留既有的 `fallback: true` 行为；所有敏感凭据与 Key 经过脱敏。
5. **前端交互验证（`image-prompt-polish.test.tsx`）**：
   - `IllustrationControls`：当从「智能一键生成」切换到「调整与润色提示词」且提示词为空时，**自动拉取一次 AI 默认提示词**并记录默认快照；切回再切入不会重复触发；灯箱点「重画」带入 `prompt_used` 时直接将其设为默认基底而不覆盖请求。
   - 在修改想法框按 `Enter` 只调用 `imageApi.prompt` 而**不触发表单提交「生成插画」**；快捷芯片追加去重有效；中止或失败时保留用户输入的想法。
   - `ArtGeneratorModal`：验证「生成默认提示词 → 输入想法改写 → 再微调 → 还原上一版 → 恢复默认提示词」完整链条，请求精确传递 `current_prompt`、`current_negative_prompt`、`refine_instruction` 与 `aspect_ratio`。
   - 既有 [art-preview.test.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/__tests__/art-preview.test.tsx) 与 [image-prompt-engine.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/image-prompt-engine.test.ts) 全量通过。

### 6.3 浏览器手工 E2E 检查点
1. 在聊天插画弹窗点「调整与润色提示词」，观察是否自动生成一版默认提示词，随后点选快捷芯片或输入中文想法修改，再测试「还原上一版」与「恢复默认提示词」。
2. 在角色立绘、世界书场景、AI 创作者生图弹窗测试先出默认词再修改，以及空框时直接输入想法直接出图词；验证 ComfyUI Tag 模式同步增删负向提示词、移动端窄屏无溢出。
