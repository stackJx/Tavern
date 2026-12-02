import { findSceneCuePreset, SCENE_CUE_TYPE_META, type SceneCueInput, type SceneCueMeta } from '@tavern/shared';
import { ApiError } from '../../routes/http.js';

const guides = {
  time_skip: '自然承接时间推移，从新的时刻开始回应。',
  scene_change: '交代新场景的环境，让角色在此处继续互动。',
  character_prompt: '让当前回应角色用一个具体动作或一句台词表现引导意图。',
  event: '让突发事件进入当前场景，并呈现角色的即时反应。',
};

export function resolveSceneCue(input: SceneCueInput, options: { isPlayer: boolean; targetSpeakerName?: string }) {
  const preset = findSceneCuePreset(input.presetId);
  if (
    options.isPlayer &&
    (!preset?.playerSafe ||
      preset.type !== input.type ||
      [input.text, input.location, input.atmosphere].some((value) => value !== undefined))
  ) {
    throw new ApiError(403, 'FORBIDDEN', 'Custom director instructions require administrator access');
  }
  const category = SCENE_CUE_TYPE_META[input.type];
  const details = [input.location, input.atmosphere, input.text].filter(Boolean);
  const loreText = [preset?.summary, ...details].filter(Boolean).join(' · ');
  const meta: SceneCueMeta = {
    type: input.type,
    presetId: preset?.id,
    label: category.label,
    summary: loreText.slice(0, 240),
    targetSpeakerName: options.targetSpeakerName?.slice(0, 120),
  };
  const actor = meta.targetSpeakerName;
  return {
    meta,
    loreText,
    recordInHistory: input.recordInHistory ?? category.defaultRecordInHistory,
    dividerContent:
      '【' + (actor && input.type === 'character_prompt' ? '引导 · ' + actor : meta.label) + '】' + meta.summary,
    directive: [
      guides[input.type],
      actor && '回应角色：' + actor,
      preset?.directive,
      ...details,
      '不要代演玩家的人设或替玩家作决定。',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
export type ResolvedSceneCue = ReturnType<typeof resolveSceneCue>;
