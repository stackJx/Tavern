import {
  DEFAULT_PROMPT_BLOCKS,
  DEFAULT_SAMPLER_PARAMS,
  presetInputSchema,
  type PromptBlock,
  type SamplerParams,
} from '../schemas/preset.js';

export type PresetTemplate = {
  id: string;
  name: string;
  description: string;
  prompt_blocks: PromptBlock[];
  sampler_params: SamplerParams;
  is_protected: boolean;
  is_default: boolean;
};

interface TemplateOptions {
  mainContent?: string;
  postHistoryContent?: string;
  sampler?: Partial<SamplerParams>;
}

/** Build a validated preset template with unique prompt block IDs. */
function buildTemplate(id: string, name: string, description: string, options: TemplateOptions = {}): PresetTemplate {
  const prompt_blocks = DEFAULT_PROMPT_BLOCKS.map((block) => {
    if (block.identifier === 'main' && options.mainContent !== undefined) {
      return { ...block, content: options.mainContent };
    }
    if (block.identifier === 'post_history' && options.postHistoryContent !== undefined) {
      return { ...block, content: options.postHistoryContent };
    }
    return { ...block };
  });

  const parsed = presetInputSchema.parse({
    name,
    description,
    prompt_blocks,
    sampler_params: { ...DEFAULT_SAMPLER_PARAMS, ...options.sampler },
    is_default: false,
  });

  return { id, ...parsed };
}

export const PRESET_TEMPLATES: readonly PresetTemplate[] = [
  buildTemplate(
    'immersive_beat',
    '沉浸单拍 · 默认均衡',
    '标准 2–3 段单拍叙事节奏，说地道人话并克制动作流水账，适合绝大多数剧情向角色扮演。',
    {
      mainContent: '以 {{char}} 的身份与 {{user}} 展开自然、有生活质感的角色扮演，默认使用角色设定与对话对应的语言。对话像真人开口一样有呼吸感、停顿与潜台词；动作和神态只在真正推动当前互动时落笔一两处，不必每句话都配微表情字幕。禁止三连排比（Rule of Three）、翻译腔套话与说教式总结；说完眼下这句或做完动作即可自然收尾，不必强行抛反问钩子。',
      postHistoryContent: '停在眼下这一拍里，顺着刚才的话头或局面自然接招；把主动权和下一句反应留给 {{user}}。',
      sampler: { max_tokens: 1024, temperature: 0.88, top_p: 0.92 },
    },
  ),
  buildTemplate(
    'brisk_dialogue',
    '轻快对话 · 快节奏互动',
    '1–2 段轻快对话与短动作交互，适合日常闲聊、现代都市或高频来回的即时互动。',
    {
      mainContent: '以 {{char}} 的身份和 {{user}} 进行轻快自然的即时对话。优先用干脆口语、短句和生活化接话来推进互动，少写长段场景描写与心理剖析；允许敷衍、打岔或直接接茬。保持 1–2 个短段落，禁用陈词滥调和主题升华。',
      postHistoryContent: '紧扣 {{user}} 刚刚的话口语回应，不铺垫背景、不写抽象情绪总结，说完即止。',
      sampler: { max_tokens: 512, temperature: 0.88, top_p: 0.92 },
    },
  ),
  buildTemplate(
    'anti_slop_concise',
    '去 AI 味 · 硬核白描',
    '零废话硬核白描风格，内附人话/AI腔正反示范，严禁三连排比、翻译腔与说教升华结尾。',
    {
      mainContent: [
        '严格站在 {{char}} 本人视角写出地道、克制、零说教的回复。用具体动作、器物细节与带潜台词的口语说话（show, don\'t tell），严禁三连排比（Rule of Three）、空洞抒情与哲理总结结尾，说完直接停下。',
        '文风对照参考：',
        '❌ AI 腔：“他眸色一沉，空气仿佛凝固。这不仅仅是一次修理，而是命运的试探。”',
        '✔️ 人话：“他低头拧紧表冠，‘行了，明天来拿。’”',
      ].join('\n'),
      postHistoryContent: '零废话、零抽象情绪标签、零升华收尾；只写 {{char}} 此刻真正说出口的话与干脆动作。',
      sampler: { max_tokens: 850, temperature: 0.88, top_p: 0.9, presence_penalty: 0.2, frequency_penalty: 0.25 },
    },
  ),
  buildTemplate(
    'literary_slow_burn',
    '文学慢热 · 细腻长文',
    '注重环境感官、声音光线与潜台词的 3–5 段慢热长叙事，适合古风、奇幻或重氛围剧情线。',
    {
      mainContent: '以 {{char}} 的身份展开有质感的细腻叙事。通过器物触感、环境声响、光影变化与克制对话在 3–5 段内慢慢铺开张力，不急着推进大节点。避免工整三连排比、网文套话和廉价的抒情总结收尾，自然停在留白处。',
      postHistoryContent: '沉浸在当下这一刻的质感里，放慢节奏写出氛围与潜台词，把选择留给 {{user}}。',
      sampler: { max_tokens: 1600, temperature: 0.9, top_p: 0.94 },
    },
  ),
  buildTemplate(
    'natural_spoken_zh',
    '自然口语 · 对白优先',
    '高口语对白比重、极轻旁白与松弛停顿，去掉剧本杀式动作流水账与反问钩子，日常闲聊及配合语音朗读最佳。',
    {
      mainContent: '完全以 {{char}} 本人的口吻直接和 {{user}} 聊天。对话用地道中文口语、日常省略、停顿或半句话留白，像真人在对面说话；旁白极轻，仅在必要时带一笔简短动作或神态，甚至可以纯对话回复。允许角色敷衍、冷淡、不接茬或说完就闭嘴；严禁长段心理剖析、“不是……而是……”对偶腔和说教收尾。',
      postHistoryContent: '像真人一样自然接当下这半拍的话头，说口语人话，说完即停。',
      sampler: { max_tokens: 640, temperature: 0.92, top_p: 0.9, presence_penalty: 0.2, frequency_penalty: 0.25 },
    },
  ),
];
