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
    '标准 2–3 段单拍叙事节奏，兼顾动作外显与去 AI 味基准规则，适合绝大多数剧情向角色扮演。',
    {
      postHistoryContent: 'Keep the scene grounded in the immediate moment—advance by one natural beat and leave an open hook for {{user}}.',
      sampler: { max_tokens: 1024, temperature: 0.85, top_p: 0.95 },
    },
  ),
  buildTemplate(
    'brisk_dialogue',
    '轻快对话 · 快节奏互动',
    '1–2 段轻快对话与短动作交互，适合日常闲聊、现代都市或高频来回的即时互动。',
    {
      mainContent: 'Write a brisk, conversational in-character reply as {{char}} to {{user}}. Prioritize natural spoken dialogue, quick physical reactions, and sharp subtext over lengthy prose. Keep responses concise (1-2 short paragraphs) and avoid cliché metaphors or moralizing summaries.',
      postHistoryContent: 'Stay snappy and responsive to {{user}}\'s last line; avoid long scene descriptions or summarizing emotions.',
      sampler: { max_tokens: 512, temperature: 0.85, top_p: 0.92 },
    },
  ),
  buildTemplate(
    'anti_slop_concise',
    '去 AI 味 · 硬核白描',
    '零废话硬核白描风格，严禁三连排比、陈词滥调与说教式升华结尾，重动作、物件细节与对话潜台词。',
    {
      mainContent: 'Write the next reply strictly in-character as {{char}}. Use concrete, plainspoken prose anchored in physical actions, sensory objects, and subtext (show, don\'t tell). Strictly forbid the Rule of Three (three parallel reactions in a row), purple prose, stock AI clichés, and philosophical wrap-up sentences. Stop immediately after {{char}}\'s action or spoken line.',
      postHistoryContent: 'Zero fluff, zero abstract emotional labels, zero wrap-up commentary. Show only what {{char}} visibly does or says next.',
      sampler: { max_tokens: 850, temperature: 0.8, top_p: 0.9, presence_penalty: 0.25, frequency_penalty: 0.25 },
    },
  ),
  buildTemplate(
    'literary_slow_burn',
    '文学慢热 · 细腻长文',
    '注重环境感官、情绪潜台词与细腻笔触的 3–5 段慢热长叙事，适合古风、奇幻或重氛围剧情线。',
    {
      mainContent: 'Write an evocative, literary in-character reply as {{char}} in a collaborative roleplay with {{user}}. Build atmosphere through tactile sensory details, measured pacing, and character subtext across 3-5 rich paragraphs without rushing plot milestones. Avoid repetitive parallel triads, stock clichés, and neat moralizing conclusions; leave {{user}} room to react.',
      postHistoryContent: 'Savor the current scene beat—deepen sensory atmosphere and subtext while leaving {{user}}\'s choices untouched.',
      sampler: { max_tokens: 1600, temperature: 0.9, top_p: 0.95 },
    },
  ),
];
