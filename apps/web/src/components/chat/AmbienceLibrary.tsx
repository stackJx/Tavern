import type { ChatDetail } from '@tavern/shared';
import { Headphones, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ambienceApi } from '../../api/system';
import type { AmbienceAsset } from '../../api/system';
import { reportError, useAction } from '../../lib/actions';
import { useChat } from '../../stores/chat.store';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { Button, Collapsible, ConfirmDialog, Select } from '../ui';
import { AmbienceControls } from './AmbienceControls';

export function AmbienceLibrary({ chat, locked }: { chat: ChatDetail; locked: boolean }) {
  const [open, setOpen] = useState(false);
  const [assets, setAssets] = useState<AmbienceAsset[]>([]);
  const [remove, setRemove] = useState<AmbienceAsset>();
  const { run, busy } = useAction();
  const selected = assets.find(({ path }) => path === chat.visual_config.ambience_path);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    void ambienceApi.list(abort.signal).then(setAssets).catch((error) => { if (!abort.signal.aborted) reportError(error); });
    return () => abort.abort();
  }, [open]);
  const change = (ambience_path: string | null) => useChat.getState().patch(chat.id, { visual_config: { ambience_path } });
  return <Collapsible label="氛围音资源" icon={<Headphones size={16} />} open={open} onOpenChange={setOpen}>
    <div className="stack">
      <Field label="氛围音曲目">{(id) => <Select id={id} label="氛围音曲目" value={selected?.path ?? ''}
        options={[{ value: '', label: '无氛围音' }, ...assets.map(({ path, label }) => ({ value: path, label }))]}
        disabled={locked || busy} onChange={(path) => void run(() => change(path || null))} />}</Field>
      <div className="toolbar">
        <FileButton accept=".mp3,.ogg,.wav,.m4a" disabled={busy || locked} onFile={(file) => void run(async () => {
          const item = await ambienceApi.upload(file);
          setAssets((current) => [...current, item]);
          await change(item.path);
        }, '氛围音已上传')}><Upload />上传氛围音</FileButton>
        {selected && <Button variant="ghost" disabled={busy || locked} onClick={() => setRemove(selected)}><Trash2 />删除曲目</Button>}
      </div>
      <AmbienceControls chat={chat} />
    </div>
    <ConfirmDialog confirm={remove && {
      title: '删除氛围音？', description: remove.label, action: async () => {
        await ambienceApi.remove(remove.name);
        setAssets((current) => current.filter(({ name }) => name !== remove.name));
        await useChat.getState().load(chat.id);
      },
    }} onClose={() => setRemove(undefined)} />
  </Collapsible>;
}
