import { useId, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  findSceneCuePreset,
  presetsForSceneCueType,
  SCENE_CUE_TYPE_META,
  sceneCueInputSchema,
  type ChatDetail,
  type SceneCueInput,
} from '@tavern/shared';
import { X } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { Button, Input } from '../ui';

export type ArmedCue = { sceneCue: SceneCueInput; speakerCharacterId?: string; summaryLabel: string };
const placeholders = {
  time_skip: '时间跳到什么时候？',
  scene_change: '补充场景细节',
  character_prompt: '希望对方如何行动？',
  event: '将要发生什么？',
};
function preventFormEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    event.stopPropagation();
  }
}
export function SceneDirectorPanel({
  chat,
  player,
  ready,
  hasDraft,
  initial,
  onDirectRun,
  onAttach,
  onClose,
}: {
  chat: ChatDetail;
  player: boolean;
  ready: boolean;
  hasDraft: boolean;
  initial?: ArmedCue;
  onDirectRun: (cue: ArmedCue) => void;
  onAttach: (cue: ArmedCue) => void;
  onClose: () => void;
}) {
  const [cue, setCue] = useState<SceneCueInput>(initial?.sceneCue ?? { type: 'time_skip' });
  const [speaker, setSpeaker] = useState(initial?.speakerCharacterId ?? '');
  const id = useId();
  const change = (fields: Partial<SceneCueInput>) => setCue((previous) => ({ ...previous, ...fields }));
  const type = SCENE_CUE_TYPE_META[cue.type];
  const parsed = sceneCueInputSchema.safeParse(cue);
  function submit(action: (selection: ArmedCue) => void) {
    if (!ready || !parsed.success) return;
    const { presetId, location, atmosphere, text } = parsed.data;
    const summary = [findSceneCuePreset(presetId)?.summary, location, atmosphere, text].filter(Boolean).join(' · ');
    action({
      sceneCue: parsed.data,
      ...(speaker && { speakerCharacterId: speaker }),
      summaryLabel: type.label + ' · ' + summary,
    });
  }
  return (
    <section className="scene-director" aria-label="剧情导演面板">
      <Tabs.Root
        value={cue.type}
        onValueChange={(value) => setCue({ type: value as SceneCueInput['type'], recordInHistory: cue.recordInHistory })}
      >
        <div className="scene-director-head">
          <Tabs.List aria-label="导演指令分类" className="scene-director-tabs">
            {Object.entries(SCENE_CUE_TYPE_META).map(([key, meta]) => (
              <Tabs.Trigger key={key} value={key}>
                {meta.label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <Button size="icon" variant="ghost" className="scene-director-close" aria-label="收起导演面板" onClick={onClose}>
            <X />
          </Button>
        </div>
        <Tabs.Content value={cue.type} className="scene-director-presets">
          {presetsForSceneCueType(cue.type).map((preset) => (
            <Button
              key={preset.id}
              size="sm"
              aria-pressed={cue.presetId === preset.id}
              variant={cue.presetId === preset.id ? 'primary' : 'secondary'}
              onClick={() => change({ presetId: cue.presetId === preset.id ? undefined : preset.id })}
            >
              {preset.label}
            </Button>
          ))}
        </Tabs.Content>
      </Tabs.Root>
      {player ? (
        <p className="muted text-sm">云端游玩可使用快捷导演预设</p>
      ) : (
        <div className="scene-director-fields">
          {cue.type === 'scene_change' && (
            <>
              <Input
                aria-label="地点"
                placeholder="地点，例如图书馆二楼"
                maxLength={120}
                value={cue.location ?? ''}
                onKeyDown={preventFormEnter}
                onChange={(event) => change({ location: event.target.value })}
              />
              <Input
                aria-label="氛围与细节"
                placeholder="氛围与细节"
                maxLength={120}
                value={cue.atmosphere ?? ''}
                onKeyDown={preventFormEnter}
                onChange={(event) => change({ atmosphere: event.target.value })}
              />
            </>
          )}
          <Input
            aria-label="导演补充说明"
            maxLength={300}
            placeholder={placeholders[cue.type]}
            value={cue.text ?? ''}
            onKeyDown={preventFormEnter}
            onChange={(event) => change({ text: event.target.value })}
          />
        </div>
      )}
      <div className="scene-director-footer">
        {chat.chat_mode === 'group' && (
          <select aria-label="指定回应角色" value={speaker} onChange={(e) => setSpeaker(e.target.value)}>
            <option value="">自动轮换</option>
            {chat.participants
              ?.filter((m) => !m.muted && m.character)
              .map((m) => (
                <option key={m.character_id} value={m.character_id}>
                  {m.character?.name}
                </option>
              ))}
          </select>
        )}
        <label htmlFor={id} className="scene-director-record">
          <input
            id={id}
            type="checkbox"
            checked={cue.recordInHistory ?? type.defaultRecordInHistory}
            onChange={(event) => change({ recordInHistory: event.target.checked })}
          />
          <span>在对话中保留幕间分隔条</span>
        </label>
        <Button variant="primary" size="sm" disabled={!parsed.success || !ready} onClick={() => submit(onDirectRun)}>
          直接演这一幕
        </Button>
        <Button size="sm" disabled={!parsed.success || !ready} onClick={() => submit(onAttach)}>
          {hasDraft ? '随当前草稿发送' : '附带到下条消息'}
        </Button>
      </div>
    </section>
  );
}
