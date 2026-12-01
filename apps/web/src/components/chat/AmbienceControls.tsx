import type { ChatDetail } from '@tavern/shared';
import { Volume2, VolumeX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAction } from '../../lib/actions';
import { useAmbience } from '../../stores/ambience.store';
import { useChat } from '../../stores/chat.store';
import { Button, Tooltip } from '../ui';

export function AmbienceControls({ chat }: { chat: ChatDetail }) {
  const path = chat.visual_config.ambience_path;
  const stored = chat.visual_config.ambience_volume;
  const [volume, setVolume] = useState(stored);
  const active = useAmbience((state) => state.playing?.chatId === chat.id);
  const patch = useChat((state) => state.patch);
  const generation = useChat((state) => state.generation);
  const { run } = useAction();
  useEffect(() => { setVolume(stored); }, [stored]);
  useEffect(() => {
    if (!path || volume === stored || generation?.id === chat.id) return;
    const timer = setTimeout(() => void run(() => patch(chat.id, { visual_config: { ambience_volume: volume } })), 260);
    return () => clearTimeout(timer);
  }, [chat.id, path, volume, stored, patch, generation?.id]);

  if (!path) return null;
  const label = active ? '暂停氛围音' : '播放氛围音';
  return <div className="ambience-controls" aria-label="氛围音">
    <Tooltip label={label}><Button size="icon" variant="ghost" aria-label={label} aria-pressed={active}
      onClick={() => useAmbience.getState().toggle({ chatId: chat.id, path, volume })}>{active ? <Volume2 /> : <VolumeX />}</Button></Tooltip>
    <input type="range" min={0} max={100} step={1} value={Math.round(volume * 100)} aria-label="氛围音音量"
      onChange={(event) => {
        const updated = Number(event.target.value) / 100;
        setVolume(updated);
        useAmbience.getState().volume(chat.id, updated);
      }} />
  </div>;
}
