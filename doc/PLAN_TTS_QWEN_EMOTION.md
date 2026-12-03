# Qwen Audio 3.1 TTS Plus 适配、仅读台词与当前情绪演绎实施计划

> **前置基准**：基于 `main` 最新提交 `1b83740`，当前数据库 `schemaVersion = 13`（**零数据库迁移**）。
> **核心定位**：
> 1. **厂商中立的协议与模型适配（支持 `qwen-audio-3.1-tts-plus` 及其他 OpenAI 兼容指令型 TTS）**：在任意标准 `openai_compatible`（`POST /v1/audio/speech`）服务下（服务地址与密钥均由用户自行填写），提供 `qwen-audio-3.1-tts-plus` 模型快捷选择与 4 个系统音色快选标签，按模型能力标准透传 `instructions` 语气指令，同时兼容 MP3 与 WAV（含流式 RIFF 长度修复）二进制音频响应。
> 2. **TTS 默认仅读台词（`dialogue_only`）**：全链路默认切换为 `dialogue_only`，只将人物说出的台词送入语音合成，旁白动作仅用于提取演技情绪；保留单条消息更多菜单与角色语音设置手动切回 `all`（`朗读全文`）的能力。
> 3. **带当前情绪演绎台词**：`input` 中**只放提取出的纯台词**，同时综合剧情状态快照（`mood` / `emotion` / `心情` / `情绪`）、消息表情标记、旁白神态动作、标点节奏与角色基础声线气质生成精炼中文 `instructions`，让 `qwen-audio-3.1-tts-plus` 等支持指令的模型按当前剧情情绪自然演绎（提供零延迟规则推导 + 可选 LLM 精细情绪导演并带超时回退）。

---

## 一、硬性约束与兼容边界

1. **严禁明文密钥入库**：代码、计划文档、单元测试与示例配置中**绝不允许**硬编码或提交任何真实 API Key（测试中统一使用假占位 token 如 `sk-test-token` / `private-upstream-token`）。
2. **零数据库迁移**：保持 `schemaVersion = 13` 不变；`characters.voice_config` 为 JSON 字段，所有新增字段通过 `characterVoiceConfigSchema` 的 Zod `.default(...)` 兼容历史老角色数据。
3. **不破坏已有通道与权限边界**：
   - `openai_compatible`（`tts-1`）、`siliconflow`（`FunAudioLLM/CosyVoice2-0.5B`）、`fish_audio`、`browser` 既有能力完全保留。
   - 保持 [apps/server/src/core/shield/sanitize.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/shield/sanitize.ts#L112-L122) 中的 `playerRouteAllowed` 规则与隐私红线不变；仅在角色对服务端可读且启用语音时按现有通道合成。
4. **禁止原生弹窗与无关文件改动**：严禁使用 `window.confirm` / `window.alert` / `window.prompt`；严禁修改或暂存 `.openidea/`。

---

## 二、共享契约与台词提取加固（`packages/shared`）

### 2.1 扩展 TTS Schema、模型常量与能力检测（[packages/shared/src/schemas/tts.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/tts.ts)）
1. 新增情绪模式 Schema 与厂商中立的 Qwen Audio 3.1 模型/音色常量：
   ```ts
   export const ttsEmotionModeSchema = z.enum(['auto', 'llm', 'off']);
   export type TtsEmotionMode = z.infer<typeof ttsEmotionModeSchema>;

   export const QWEN_AUDIO_31_MODEL = 'qwen-audio-3.1-tts-plus';

   export const QWEN_AUDIO_31_VOICES = [
     { id: 'longanhuan_v3.1', label: '龙安欢', hint: '活泼自然 · 默认推荐' },
     { id: 'longanlingxin_v3.1', label: '龙安灵心', hint: '柔和细腻 · 叙事倾诉' },
     { id: 'longanfengyue_v3.1', label: '龙安风月', hint: '清雅沉稳 · 御姐冷感' },
     { id: 'xunanchuan_v3.1', label: '寻安川', hint: '磁性男声 · 沉稳低语' },
   ] as const;

   export function supportsTtsInstructions(model: string) {
     return /qwen-audio-3\.[01]-tts-(?:plus|flash)|gpt-4o-mini-tts/i.test(model.trim());
   }
   ```
   > 说明：**不内置任何第三方供应商域名或预设**；仅导出标准模型 ID、音色列表与能力判断函数。检查 [packages/shared/src/index.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/index.ts#L17) 已全量 `export * from './schemas/tts.js'`，上述常量与类型会自动对 `server` 和 `web` 可见。
2. 更新 `characterVoiceConfigSchema`（[tts.ts#L20-L27](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/tts.ts#L20-L27)）：
   - `speak_mode`: 默认值从 `'all'` 改为 **`'dialogue_only'`**。
   - 新增 `emotion_mode: ttsEmotionModeSchema.default('auto')`。
   - 新增 `voice_style: z.string().trim().max(120).default('')`（角色基础声线气质，例如 `"清冷克制、语调偏缓"`）。
3. 更新 `ttsSynthesizeRequestSchema`（[tts.ts#L28-L33](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/schemas/tts.ts#L28-L33)）：
   - 新增 `instructions: z.string().trim().max(240).optional()`（允许调用方显式指定或覆盖）。
   - 新增 `emotion_mode: ttsEmotionModeSchema.optional()`。

### 2.2 加固台词提取与上下文分离（[packages/shared/src/utils/speech-text.ts](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/utils/speech-text.ts)）
> **关键兼容坑点**：[MessageBubble.tsx#L102](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx#L102) 与现有单测 [ai-and-tts.test.ts#L78](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/ai-and-tts.test.ts#L78) 调用 `cleanForSpeech(text)`（未传 `mode`）来计算正文长度/全文清理。因此 **`cleanForSpeech(text, mode = 'all')` 的默认形参必须继续保持 `'all'`**，而是把**所有 TTS 播放与合成入口的默认 `speak_mode` 改为 `'dialogue_only'`**。

1. 修复现有 Markdown 图片正则错误（[speech-text.ts#L6](file:///Users/stackbug/Desktop/Tavern/packages/shared/src/utils/speech-text.ts#L6)）：
   - 将 `/![[^\]]*\]\([^\n]*?\)/g` 修正为 `/!\[[^\]]*\]\([^\n]*?\)/g`。
2. 清理辅助：在剥离 `<tavern_state>`、围栏代码块、Markdown 图片、链接文本与 HTML 标签的同时，过滤形如 `[happy]` / `[shy]` / `[微笑]` 等纯标签式立绘表情标记，避免被当成口播文本或台词噪音（同时单独收集为 `expressionTags` 供情绪引擎读取）。
3. 新增并导出结构化提取函数 `extractDialogueAndNarration(text: string)`：
   ```ts
   export interface ExtractedSpeechParts {
     dialogue: string;
     narration: string;
     segments: string[];
     expressionTags: string[];
   }
   ```
   - **台词引号匹配范围**：同时识别 `“([^”]+)”`、`「([^」]+)」`、`『([^』]+)』`、`＂([^＂\n]+)＂`、`"(?:[^"\n]+)"`、`‘([^’\n]+)’`。
     - **严禁匹配英文半角单引号 `'...'`**，以免误把 `don't` / `I'm` / `it's` 截取为台词。
   - **多段台词自然停顿拼接**：将每段提取出的引号内文本单独做 Markdown/空白清理，过滤空段后拼接；若前一段尾部没有终止/停顿标点（`/[。！？!?…—,.，；;：:]$/`），中文内容补 `。`、纯拉丁内容补 `.`，再以空格分隔，防止两句独立对白连读无停顿。
   - **`narration` 与 `expressionTags`**：将整条消息去除引号对白段后得到的剩余旁白文本放入 `narration`，收集的 `[tag]` 列表放入 `expressionTags`，提供给服务端情绪引擎。
   - `cleanForSpeech(text, mode)` 直接复用上述清洗与 `extractDialogueAndNarration` 逻辑；当 `mode === 'dialogue_only'` 时返回 `dialogue`（无引号台词时返回 `''`）。

---

## 三、服务端当前情绪演绎引擎（`apps/server/src/core/tts/emotion.ts`）

新建模块 `` `apps/server/src/core/tts/emotion.ts` ``，导出核心函数：
```ts
export interface EmotionResolutionInput {
  rawText: string;
  dialogueText: string;
  mode: TtsEmotionMode;
  explicitInstructions?: string;
  voiceStyle?: string;
  stateValues?: Record<string, unknown>;
  llm?: {
    adapter: LLMProviderAdapter;
    provider: ProviderConfig;
    model: string;
  };
  signal: AbortSignal;
}

export interface EmotionResolution {
  instructions: string;
  emotionLabel: string;
  source: 'explicit' | 'llm' | 'heuristic' | 'style_only' | 'none';
}

export async function resolveSpeechEmotion(input: EmotionResolutionInput): Promise<EmotionResolution>;
```

### 3.1 四级优先级策略
1. **显式覆盖（`explicit`）**：若请求自带非空 `explicitInstructions`，清洗控制字符并截断至 `<= 160` 字符后直接返回（若设置了 `voiceStyle` 可适度前置融合）。
2. **关闭模式（`off`）**：仅当 `voiceStyle` 非空时返回精炼声线提示（`source: 'style_only'`），否则返回空字符串（`source: 'none'`）。
3. **Tier 1 规则引擎（`auto`，零延迟默认）**：综合以下 4 类信号，**绝不将旁白拼入台词 `input`**：
   - **信号 A：剧情状态快照心情字段**（来自 `repos.chats.states`）：
     - 在 `stateValues` 中匹配键名 `/^(?:mood|emotion|feeling|心情|情绪)$/i` 的字符串值，过滤空值与纯中性词（`平静`/`normal`/`neutral`/`none`/`无`）。
   - **信号 B：消息内立绘/表情标签**：从 `extractDialogueAndNarration(rawText).expressionTags` 匹配已知情绪词（如 `angry`/`sad`/`shy`/`happy`/`cry`/`害羞`/`委屈`/`生气`/`温柔`）。
   - **信号 C：旁白神态动作 + 标点节奏词典**：在 `narration` 及台词标点中评分匹配 9 类高频角色扮演演绎语气（覆盖中英文常见描述）：
     1. **低声耳语**：`耳语|轻声|压低声音|贴在耳边|喃喃|气音|whisper|murmur|hushed|under .* breath` → `轻声低语，气息贴近，语速略缓、音量放轻`
     2. **悲伤哽咽**：`哽咽|哭腔|红着眼|泪|抽泣|委屈|颤抖着说|sob|tear|cry|choke|whispered brokenly` → `委屈悲伤，略带哭腔与轻颤，语速稍慢、气息偏弱`
     3. **害羞慌乱**：`脸红|羞恼|支吾|结巴|别过脸|耳根发红|慌张|blush|stammer|flustered|shy` → `害羞慌乱，尾音微颤带些许迟疑与羞怯，语调略扬`
     4. **愤怒质问**：`冷喝|拍桌|咬牙|怒斥|厉声|瞪|愤怒|吼|snapped|yell|shout|furious|glare` → `情绪激动带怒意，重音干脆有力、节奏紧凑`
     5. **冷漠压迫**：`冷笑|嘲讽|嗤笑|面无表情|淡漠|冰冷|危险|smirk|mock|coldly|icy|sneer` → `冷淡克制带压迫感，字句清晰微挑，语气略带嘲弄`
     6. **紧张恐惧**：`发抖|惊恐|呼吸急促|紧张|退后|害怕|trembl|panic|nervous|gasp` → `紧张不安，呼吸略急促，句间略有紧绷停顿`
     7. **轻快调侃**：`轻笑|狡黠|眨眼|调侃|撒娇|雀跃|雀喜|giggle|tease|playful|wink|grin` → `轻快愉悦带笑意，语调灵动活泼`
     8. **温柔安抚**：`温柔|摸.*头|柔声|安抚|叹气|微笑着|gentle|softly|soothing|warm smile` → `温柔柔和，语气平稳舒缓、充满关切`
     9. **惊讶错愕**：`瞳孔|愣住|倒吸|惊讶|诧异|惊呼|shocked|surprised|startled` → `惊讶错愕，起音微扬带短暂怔愣感`
     - **标点补充**：未命中强动作词时，若台词含 `？！`/`?!` → 急切追问；多处 `……` → 若有所思且略缓；连续 `！` → 语气明亮加重。
   - **信号 D：角色基础声线气质（`voiceStyle`）**：若配置非空，与命中情绪合并输出一条 `<= 100` 字的自然中文指令，例如：
     - `基础声线：清冷克制；当前情绪为委屈难过，请用低沉柔和、略带哽咽且语速稍缓的语气自然演绎台词。`
4. **Tier 2 可选 LLM 情绪导演（`llm`）**：
   - 仅当 `mode === 'llm'` 且传入可用 `llm`（聊天 `provider` + `model` + `adapter`）时启用。
   - **防卡顿保护**：使用 `AbortSignal.any([signal, AbortSignal.timeout(2500)])` 严格限流 `2.5s` 超时；通过现有 [generateDraft](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/ai-assist/index.ts#L16-L63) 结构化返回 `{ emotion, instructions }`（`emotion` 2–16 字，`instructions` 15–60 字中文语气指导）。
   - **进程内有界 LRU 缓存**：缓存上限 500 条，键为 `[characterId ?? '', voiceStyle ?? '', JSON.stringify(stateValues ?? {}), rawText]` 的 SHA-256，防止同一句重试或重播反复消耗聊天 Token。
   - **无感降级**：超时、上游错误或 JSON 解析失败时**静默回退到 Tier 1（`heuristic`）**，绝不阻塞或导致音频合成失败。

---

## 四、服务端 TTS 核心适配、WAV/MP3 兼容与路由（`apps/server`）

### 4.1 扩展 TTS 请求与音频格式检测（[apps/server/src/core/tts/index.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/tts/index.ts)）
1. **向后兼容 `ttsDefaults`**：保持 `openai_compatible`、`siliconflow`、`fish_audio`、`browser` 默认地址/模型/音色，避免影响已有单测与存量服务配置。
2. **新增 `detectAndNormalizeAudio(bytes: Buffer)` 并导出**：
   - **MP3 识别**：`length >= 3 && (bytes.subarray(0, 3).toString('ascii') === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))` → 返回 `{ bytes, contentType: 'audio/mpeg' }`。
   - **WAV 识别与流式头部修复**：`length >= 44 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE'`：
     - 部分 OpenAI 兼容语音接口或流式 WAV 响应可能返回 `0xFFFFFFFF` 或 `0` 占位块大小。创建安全拷贝，修正 `RIFF` chunk size（offset `4` 写入 `bytes.length - 8`）并扫描查找 `data` subchunk 修正其 size，使 `<audio>` 标签在所有浏览器都能正确识别总时长并拖动进度条 → 返回 `{ bytes, contentType: 'audio/wav' }`。
   - 否则抛出 `Invalid audio payload`。
3. **更新 `requestAudio` 签名与请求体**：
   ```ts
   export async function requestAudio(
     fetcher: Fetch,
     provider: TtsProvider,
     model: string,
     voice: string,
     speed: number,
     text: string,
     signal: AbortSignal,
     instructions?: string,
   ): Promise<{ bytes: Buffer; contentType: 'audio/mpeg' | 'audio/wav' }>
   ```
   - **关键兼容修复（`Accept` 请求头）**：将现有硬编码的 `headers.set('Accept', 'audio/mpeg')` 改为 `headers.set('Accept', '*/*')`（与 `curl` / OpenAI 官方 SDK 默认一致）。原因：部分兼容网关会将 `Accept` 头透传至底层 JSON/SSE 音频合成后端，若只带 `audio/mpeg`（不含 `*/*`），上游会直接返回 HTTP 400（`Accept type just supports "application/json" ...`）。若用户未在 `extra_headers` 中自定义 `Accept`，默认发送 `*/*`。
   - 校验响应 `Content-Type`（允许 `audio/mpeg`、`audio/mp3`、`audio/wav`、`audio/x-wav`、`audio/wave`、`application/octet-stream`）。
   - 对于非 `fish_audio` 服务（即 `openai_compatible` / `siliconflow`），在 `body` 为 `{ model, voice, speed, input: text, response_format: 'mp3' }` 基础上：**仅当 `instructions?.trim()` 非空且 `supportsTtsInstructions(model)` 为 `true` 时，才附带 `instructions`**（不向不支持的旧接口乱传扩展字段）。
   - 保留凭据泄露拦截检查（`provider.api_key.length >= 8 && bytes.includes(Buffer.from(provider.api_key))`）并经 `detectAndNormalizeAudio(bytes)` 返回 `{ bytes, contentType }`。

### 4.2 更新缓存键与读取逻辑（[apps/server/src/core/tts/cache.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/core/tts/cache.ts)）
1. 扩展 `speechCacheKey`：
   ```ts
   export function speechCacheKey(
     providerId: string,
     model: string,
     voice: string,
     speed: number,
     text: string,
     instructions = '',
   ) {
     return createHash('sha256')
       .update(JSON.stringify([providerId, model, voice, speed, text, instructions]))
       .digest('hex');
   }
   ```
   - 确保**同一句台词在不同情绪指令下严格缓存隔离**，不会串播成上一轮情绪。
2. 保持缓存文件名 `.mp3` 扩展名约定不变（使 [ai-and-tts.test.ts#L123-L138](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/ai-and-tts.test.ts#L123-L138) 的并发合并与 LRU 驱逐测试保持零修改通过）；写入/读取均存取原始规范化字节，由路由根据幻数检测返回精确 `Content-Type`。

### 4.3 更新 TTS 路由与 App 装配（[apps/server/src/routes/tts.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/tts.ts)、[apps/server/src/app.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/app.ts#L173)）
1. 更新 `ttsRoutes` 签名：`ttsRoutes(repos, cacheDir, fetcher = fetch, diagnostics?, adapters?)`，并在 [apps/server/src/app.ts#L173](file:///Users/stackbug/Desktop/Tavern/apps/server/src/app.ts#L173) 传入 `adapters`。
2. **`POST /api/tts/synthesize` 改造（[tts.ts#L163-L182](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/tts.ts#L163-L182)）**：
   - 解析 `speakMode = input.speak_mode ?? voiceConfig?.speak_mode ?? 'dialogue_only'`（全局默认改为只读台词）。
   - 调用 `cleanForSpeech(input.text, speakMode)` 提取台词；为空时抛出 `ApiError(400, 'EMPTY_SPEECH_TEXT', speakMode === 'dialogue_only' ? 'No spoken dialogue found in this message' : 'There is no text to read')`。
   - 定位绑定角色后解析模型与音色；若 `provider.type === 'browser'`，照旧返回 `{ browser: true, text, voice, speed }`。
   - **读取当前情绪上下文**（仅当 `supportsTtsInstructions(model)` 时构造）：
     - 若存在 `chat`（且有 `message`），从 `repos.chats.states.get(message.id, message.active_swipe_index)` 读取该轮快照；未找到时可用 `resolvePathState(repos.chats.tree(chat.id).path, (id, idx) => repos.chats.states.get(id, idx))?.state` 兜底。
     - 若用户配置的 `emotion_mode === 'llm'`，取对话模型配置：`chat?.provider_id`（或 `repos.providers.getDefault()`）及 `chat?.model_override || chatProvider?.default_model`（通过 `adapters` 调用，并在云端模式下遵守权限校验，不可用则回退规则模式）。
     - 调用 `resolveSpeechEmotion(...)` 得到 `{ instructions, emotionLabel, source }`。
   - 使用含 `instructions` 的 `speechCacheKey` 读取或合成音频；返回 `Response` 时动态检测 `detectAndNormalizeAudio(result.bytes)` 确定 `Content-Type`（`audio/mpeg` 或 `audio/wav`），并附加：
     - `X-TTS-Cache`: `'HIT' | 'MISS'`
     - `X-TTS-Emotion`: `emotionLabel ? encodeURIComponent(emotionLabel) : ''`（仅非空时设置，兼容 HTTP header ASCII 规范）
     - `X-TTS-Emotion-Source`: `source`
3. **`POST /api/tts/providers/:id/test` 改造（[tts.ts#L114-L162](file:///Users/stackbug/Desktop/Tavern/apps/server/src/routes/tts.ts#L114-L162)）**：
   - 将试听语料改为带引号自然口语台词（如 `'欢迎来到 AI 酒馆，今晚想听点什么故事？'`），若 `supportsTtsInstructions(provider.default_model)` 为 `true`，附带一条友好的测试语气指令（`'语气自然亲切、略带笑意'`），并根据实际返回值输出 `audio/mpeg` 或 `audio/wav`。

---

## 五、前端配置与情绪播放体验（`apps/web`）

### 5.1 语音服务配置页（[apps/web/src/components/tts/VoiceSettings.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/tts/VoiceSettings.tsx)）
1. **模型与音色快捷填写（不绑定任何供应商地址/名称）**：
   - 当 `draft.type === 'openai_compatible'` 时，在「默认模型」旁或下方提供轻量级模型快填按钮（例如 `qwen-audio-3.1-tts-plus`）：点击后仅填入 `default_model: QWEN_AUDIO_31_MODEL`，若 `default_voice` 为空则顺便设为 `'longanhuan_v3.1'`，**完全保留用户自行填写的 `base_url`、`name` 与 `api_key`**。
2. **官方音色快选标签**：
   - 当 `draft.default_model.trim() === QWEN_AUDIO_31_MODEL` 时，在「默认音色」下方渲染 `QWEN_AUDIO_31_VOICES` 4 枚快捷选择按钮（展示中文名 + 音色 ID，选中高亮，点选即填入 `default_voice`），同时保留输入框供填写其他兼容音色。
3. **服务卡片信息展示**：在语音服务卡片上直观展示当前模型与默认音色徽标（若非空）。

### 5.2 角色语音设置面板（[apps/web/src/components/tts/CharacterVoicePanel.tsx](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/tts/CharacterVoicePanel.tsx)）
1. 解析**实际生效的服务与模型**：`effectiveProvider = provider ?? providers.find((item) => item.is_default) ?? providers[0]`，`effectiveModel = value.model.trim() || effectiveProvider?.default_model || ''`。
2. 当 `effectiveModel === QWEN_AUDIO_31_MODEL` 时，在「专属音色」旁渲染 4 个官方音色快选按钮。
3. 「朗读范围」下拉将 **`仅读台词`（`dialogue_only`）** 排在第一位，保留 `朗读全文`（`all`）作为第二选项。
4. 新增 **「情绪演绎」**（`emotion_mode`：`auto` 跟随当前状态与旁白自动演绎 / `llm` AI 精细情绪导演 / `off` 关闭）与 **「声线气质提示」**（`voice_style` 输入框，仅在开启情绪演绎或支持 `instructions` 的模型时显示，placeholder 如 `如：清冷克制、语调偏缓`）。

### 5.3 全链路默认仅读台词与情绪反馈提示
1. [CharacterDetailDrawer.tsx#L32](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/characters/CharacterDetailDrawer.tsx#L32)：改为 `voice_config: characterVoiceConfigSchema.parse({})`。
2. [player-display.ts#L10](file:///Users/stackbug/Desktop/Tavern/apps/web/src/api/player-display.ts#L10)：改为 `voice_config: { ...characterVoiceConfigSchema.parse({}), enabled: false }`。
3. [MessageBubble.tsx#L60-L66](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/MessageBubble.tsx#L60-L66)：
   - `speakMode = mode ?? voiceConfig?.speak_mode ?? 'dialogue_only'`。
   - 文案微调：按钮默认提示改为 `朗读台词` / `朗读全文`（跟随 `speakMode`），播放中若 `useSpeech` 返回了 `emotion`，tooltip 显示如 `停止朗读 · 情绪：委屈哽咽`；保留更多操作里的 `'切换为朗读全文' / '切换为仅读台词'` 切换项。
   - **注意保留 第 102 行 `cleanForSpeech(displayContent)` 不传第二参数**，确保长文重写提示逻辑不变。
4. [VisualNovelStage.tsx#L38](file:///Users/stackbug/Desktop/Tavern/apps/web/src/components/chat/VisualNovelStage.tsx#L38)：`speak_mode: config?.speak_mode ?? 'dialogue_only'`。
5. [apps/web/src/stores/speech.store.ts](file:///Users/stackbug/Desktop/Tavern/apps/web/src/stores/speech.store.ts)：
   - 在 Zustand store 状态中增加 `emotion?: string`（`stop()` 时重置为空）。
   - **前置纯旁白拦截**：在调用 `ttsApi.synthesize` 之前，对**所有类型（含远程 API 与浏览器语音）**先执行一次 `cleanForSpeech(input.text, input.speak_mode ?? 'dialogue_only')` 检查；若结果为空，直接抛出友好的中文提示 `该消息没有可朗读的台词`（触发 toast），避免对纯动作旁白发起无意义的网络请求。
   - 解析响应头 `X-TTS-Emotion`（使用 `decodeURIComponent`）存入 `emotion` 状态供界面提示展示。

---

## 六、测试影响、新增测试用例与验收清单

### 6.1 既有测试兼容说明（Codex 需同步调整）
1. [apps/server/src/__tests__/ai-and-tts.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/ai-and-tts.test.ts)：
   - **保持原样通过**：第 78 行 `expect(cleanForSpeech(input)).toBe(...)` 与第 123–138 行 `audioCache` 并发合并及 LRU 驱逐测试。
   - **因默认改为 `dialogue_only` 需更新的用例**：
     - 第 91–97 行：原先发送无引号的 `'**你好**'` / `'你好'`，改为发送 `'“**你好**”'` / `'“你好”'`（或显式传 `speak_mode: 'all'`）以符合默认只读台词语义。
     - 第 116 行与第 119 行：无引号 `'Fish request'` / `'**Browser**'` 改为带引号台词 `'“Fish request”'` / `'“**Browser**”'`（或显式 `speak_mode: 'all'`）。

### 6.2 新增测试覆盖
1. **服务端测试（建议新建 `` `apps/server/src/__tests__/tts-qwen-emotion.test.ts` `` + 补充 [ai-and-tts.test.ts](file:///Users/stackbug/Desktop/Tavern/apps/server/src/__tests__/ai-and-tts.test.ts)）**：
   - `extractDialogueAndNarration` & `cleanForSpeech(..., 'dialogue_only')`：验证双引号/直角引号/全角引号混合提取、英文缩写 `don't` 不被误切分、无标点多段对白自动补停顿、纯旁白返回空串。
   - `resolveSpeechEmotion`：
     - 验证 `mood` 状态字段 + 旁白动作词（如哭腔/低声耳语/愤怒质问）生成对应中文 `instructions`；
     - 验证 `emotion_mode: 'llm'` 成功调用返回 JSON 情绪指导并走缓存，以及超时/异常时静默回退规则引擎；
     - 验证 `emotion_mode: 'off'` 不下发情绪；
   - `/api/tts/synthesize`：
     - 未传 `speak_mode` 且角色使用默认配置时，**默认仅读台词**，`input` 不含旁白，纯旁白消息返回 `400 EMPTY_SPEECH_TEXT`；
     - 模型为 `qwen-audio-3.1-tts-plus` 时向上游 JSON 透传 `instructions` 并写入 `X-TTS-Emotion` 响应头，且不同情绪下不会错误命中旧音频缓存；
     - 模型为非指令型（如 `tts-1`）时不向 JSON 透传 `instructions`；
     - 验证 `requestAudio` 默认发送 `Accept: */*`（不再强发严格 `audio/mpeg`），确保兼容依赖 JSON/SSE 后端校验 `Accept` 的 OpenAI 兼容网关；
     - 上游返回流式占位长度的 WAV（`RIFF` + `WAVE`）时正确修正头部并返回 `Content-Type: audio/wav`。
2. **前端测试（建议新建 `` `apps/web/src/__tests__/tts-qwen-emotion.test.tsx` ``）**：
   - `VoiceSettings` 在 `openai_compatible` 下点击 `qwen-audio-3.1-tts-plus` 模型快捷按钮后自动填入默认模型与默认音色（不修改用户 `base_url` / `name`），并展示 4 个官方音色快选按钮；
   - `CharacterVoicePanel` 默认选中 `仅读台词` 与 `emotion_mode: 'auto'`，模型解析为 `qwen-audio-3.1-tts-plus` 时显示官方音色快选并能修改 `voice_style`；
   - `useSpeech.play` 遇到无台词的纯旁白消息时直接报错且不请求 `/api/tts/synthesize`，正常带台词返回时正确记录 `X-TTS-Emotion`。

### 6.3 实施顺序建议（供 Codex 分步执行）
1. `packages/shared`：修改 `schemas/tts.ts` 与 `utils/speech-text.ts`。
2. `apps/server/src/core/tts`：新增 `emotion.ts`，升级 `index.ts`（WAV/MP3 + `instructions`）与 `cache.ts`（缓存键）。
3. `apps/server/src/routes/tts.ts` 与 `apps/server/src/app.ts`：接入默认 `dialogue_only`、状态快照读取、情绪引擎与动态 `Content-Type`。
4. `apps/web`：更新 `VoiceSettings.tsx`、`CharacterVoicePanel.tsx`、`CharacterDetailDrawer.tsx`、`player-display.ts`、`MessageBubble.tsx`、`VisualNovelStage.tsx`、`speech.store.ts`。
5. 更新并新增测试，执行全量校验：
   ```bash
   npm run typecheck && npm test && npm run build
   ```
   全部通过后重启本地运行服务验证即可。
