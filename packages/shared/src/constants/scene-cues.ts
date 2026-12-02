export const SCENE_CUE_TYPE_META = {
  time_skip: { label: '切时间', defaultRecordInHistory: true },
  scene_change: { label: '切场景', defaultRecordInHistory: true },
  character_prompt: { label: '引导对方', defaultRecordInHistory: false },
  event: { label: '突发事件', defaultRecordInHistory: true },
} as const;

function preset<I extends string>(id: I, type: keyof typeof SCENE_CUE_TYPE_META, label: string, directive: string) {
  return { id, type, label, summary: label, directive, playerSafe: true } as const;
}
export const SCENE_CUE_PRESETS = [
  preset('time_moment_later', 'time_skip', '片刻之后', '片刻之后。'),
  preset('time_dusk', 'time_skip', '黄昏降临', '黄昏降临。'),
  preset('time_nightfall', 'time_skip', '夜幕降临', '夜幕降临。'),
  preset('time_next_morning', 'time_skip', '次日清晨', '次日清晨。'),
  preset('time_next_evening', 'time_skip', '次日傍晚', '次日傍晚。'),
  preset('time_few_days_later', 'time_skip', '数日之后', '数日之后。'),
  preset('scene_quiet_indoors', 'scene_change', '转场至安静的室内', '转场至安静的室内。'),
  preset('scene_rainy_street', 'scene_change', '转场至雨夜街头', '转场至雨夜街头。'),
  preset('scene_breezy_outdoors', 'scene_change', '转场至微风拂过的户外', '转场至微风拂过的户外。'),
  preset('scene_next_destination', 'scene_change', '启程前往下一处地点', '启程前往下一处地点。'),
  preset('char_break_silence', 'character_prompt', '主动打破沉默', '主动打破沉默。'),
  preset('char_show_hesitation', 'character_prompt', '流露一丝犹豫或动摇', '流露一丝犹豫或动摇。'),
  preset('char_slip_hidden_detail', 'character_prompt', '无意间提起刚才隐瞒的细节', '无意间提起刚才隐瞒的细节。'),
  preset('char_ask_user', 'character_prompt', '主动向主角发问并推进互动', '主动向主角发问并推进互动。'),
  preset('char_take_initiative', 'character_prompt', '率先做出一个具体行动', '率先做出一个具体行动。'),
  preset('event_sudden_rain', 'event', '窗外骤然下起大雨', '窗外骤然下起大雨。'),
  preset('event_urgent_knock', 'event', '门外响起一阵急促的敲门声', '门外响起一阵急促的敲门声。'),
  preset('event_lights_dim', 'event', '周围灯光忽然暗了下来', '周围灯光忽然暗了下来。'),
  preset('event_unexpected_message', 'event', '收到一条意料之外的消息', '收到一条意料之外的消息。'),
] as const;
type PresetId = typeof SCENE_CUE_PRESETS[number]['id'];
export const SCENE_CUE_PRESET_IDS = SCENE_CUE_PRESETS.map(item => item.id) as [PresetId, ...PresetId[]];
export const findSceneCuePreset = (id?: string) => SCENE_CUE_PRESETS.find(item => item.id === id);
export const presetsForSceneCueType = (type: keyof typeof SCENE_CUE_TYPE_META) => SCENE_CUE_PRESETS.filter(item => item.type === type);
