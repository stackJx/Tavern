import { CircleUserRound, Pencil, Plus, Star, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Persona } from '@tavern/shared';
import { toast } from 'sonner';
import { personasApi } from '../../api/personas';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useUI } from '../../stores/ui.store';
import { Avatar } from '../Avatar';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Input, Skeleton, Switch, Textarea } from '../ui';
import type { Confirm } from '../ui';

function PersonaEditor({ persona, close }: { persona?: Persona; close: () => void }) {
  const refresh = useCatalog((state) => state.refresh);
  const [current, setCurrent] = useState(persona);
  const [name, setName] = useState(persona?.name ?? '');
  const [description, setDescription] = useState(persona?.description ?? '');
  const [primary, setPrimary] = useState(persona?.is_default ?? false);
  const [avatar, setAvatar] = useState<File>();
  const [preview, setPreview] = useState('');
  const action = useAction();
  useEffect(() => {
    if (!avatar) return;
    const url = URL.createObjectURL(avatar);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [avatar]);

  return <form className="stack" onSubmit={(event) => {
    event.preventDefault();
    if (!name.trim()) return;
    void action.run(async () => {
      const fields = { name: name.trim(), description, is_default: primary };
      const saved = current ? await personasApi.update(current.id, fields) : await personasApi.create(fields);
      setCurrent(saved);
      if (avatar) await personasApi.avatar(saved.id, avatar);
      await refresh('personas');
      close();
    }, '人设已保存');
  }}>
    <div className="toolbar">
      {preview ? <span className="avatar avatar-preview"><img src={preview} alt="所选头像预览" /></span>
        : <Avatar name={name} path={current?.avatar_path} className="avatar-preview" />}
      <FileButton accept=".png,.jpg,.jpeg,.gif,.webp" disabled={action.busy} onFile={setAvatar}><Upload />选择头像</FileButton>
    </div>
    <Field label="人设名称">{(id) => <Input id={id} autoFocus required value={name} onChange={(event) => setName(event.target.value)} />}</Field>
    <Field label="人设描述" hint="这段描述会在提示词预设的 Persona 槽位中展开。">{(id) => <Textarea id={id} rows={5} value={description}
      onChange={(event) => setDescription(event.target.value)} />}</Field>
    <Switch label="设为默认人设" checked={primary} onChange={setPrimary} />
    <div className="toolbar justify-end"><Button onClick={close} disabled={action.busy}>取消</Button><Button type="submit" variant="primary" loading={action.busy}>保存人设</Button></div>
  </form>;
}

export default function PersonaManager({ id }: { id: string }) {
  const personas = useCatalog((s) => s.personas);
  const refresh = useCatalog.getState().refresh;
  const navigate = useUI((state) => state.navigate);
  const [confirm, setConfirm] = useState<Confirm>();
  const action = useAction();
  const current = personas?.find((persona) => persona.id === id);
  const create = () => navigate('personas', 'new');
  const close = () => navigate('personas');
  return <div className="view-scroll"><div className="view-container">
    <ViewHeading title="用户人设" description="给自己一个名字和设定，决定角色在对话中如何理解你。"
      actions={<Button variant="primary" onClick={create}><Plus />新建人设</Button>} />
    {!personas ? <Skeleton lines={5} /> : personas.length ? <div className="persona-grid">{personas.map((persona) => <article className="panel persona-card stack" key={persona.id}>
      <header><Avatar name={persona.name} path={persona.avatar_path} className="persona-avatar" defer />
        <div><h2>{persona.name}</h2>{persona.is_default && <Badge variant="accent"><Star size={12} />默认</Badge>}</div></header>
      <p className="persona-description">{persona.description || '未填写描述'}</p>
      <div className="toolbar">
        <Button variant="ghost" onClick={() => navigate('personas', persona.id)}><Pencil />编辑</Button>
        {!persona.is_default && <Button variant="ghost" disabled={action.busy} onClick={() => void action.run(async () => {
          await personasApi.update(persona.id, { is_default: true });
          await refresh('personas');
        }, '已设为默认人设')}><Star />设为默认</Button>}
        <Button variant="ghost" size="icon" aria-label={'删除人设 ' + persona.name} onClick={() => setConfirm({
          title: '删除人设？', description: `「${persona.name}」及其头像将被永久删除。`, action: async () => {
            await personasApi.remove(persona.id);
            await refresh('personas');
            if (id === persona.id) close();
            toast.success('人设已删除');
          },
        })}><Trash2 /></Button>
      </div>
    </article>)}</div> : <EmptyState icon={<CircleUserRound />} title="还没有人设" action={<Button onClick={create}>新建人设</Button>} />}
    </div>
    <Dialog open={id === 'new' || Boolean(current)} onOpenChange={(open) => { if (!open) close(); }} title={current ? '编辑人设' : '新建人设'}>
      {id && <PersonaEditor key={id} persona={current} close={close} />}
    </Dialog>
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </div>;
}
