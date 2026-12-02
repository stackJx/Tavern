import { QWEN_AUDIO_31_VOICES } from '@tavern/shared';
import { Button } from '../ui';

export function QwenVoiceChoices({ voice, choose }: { voice: string; choose: (voice: string) => void }) {
  return <div className="toolbar" role="group" aria-label="Qwen 音色快选">
    {QWEN_AUDIO_31_VOICES.map(({ id, label, hint }) => <Button key={id} type="button" size="sm"
      variant={voice === id ? 'primary' : 'secondary'} aria-pressed={voice === id} title={hint}
      onClick={() => choose(id)}><span className="break-text">{label} · {id}</span></Button>)}
  </div>;
}
