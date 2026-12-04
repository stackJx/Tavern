import { Image, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ChatDetail, VisualConfig } from '@tavern/shared';
import { backgroundsApi } from '../../api/system';
import type { Background } from '../../api/system';
import { reportError, useAction } from '../../lib/actions';
import { useChat } from '../../stores/chat.store';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { Button, Collapsible, ConfirmDialog, Select, Skeleton, Slider, Switch } from '../ui';
import type { Confirm } from '../ui';
import { AmbienceLibrary } from './AmbienceLibrary';
import { portraitOptions } from './chat-visuals';

export default function AppearancePanel({ chat }: { chat: ChatDetail }) {
  const generating = useChat((state) => state.generation?.id === chat.id);
  const preview = useChat((state) => state.visualPreviews[chat.id]);
  const [open, setOpen] = useState(false);
  const [assets, setAssets] = useState<Background[]>();
  const visual = { ...chat.visual_config, ...preview };
  const [confirm, setConfirm] = useState<Confirm>();
  const { run, busy } = useAction();
  const locked = busy || generating;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void backgroundsApi.list(controller.signal).then((value) => { if (!controller.signal.aborted) setAssets(value); })
      .catch((error) => { if (!controller.signal.aborted) reportError(error); });
    return () => controller.abort();
  }, [open]);
  const update = (fields: Partial<VisualConfig>, debounce = false) => useChat.getState().previewVisual(chat.id, fields, debounce);
  const portraits = portraitOptions(chat.character);
  const background = assets?.find(({ path }) => path === visual.background_path);
  const samples = [...(assets?.map(({ name, path }) => ({ label: name, value: path })) ?? []),
    ...(chat.visual_config.background_path?.startsWith('lorebooks/') ? [{ label: '世界书场景', value: chat.visual_config.background_path }] : []),
    ...(chat.illustrations ?? []).map(({ id, asset_path }) => ({ label: '剧情插画 · ' + id.slice(0, 6), value: asset_path })),
    ...portraits.map((item) => ({ label: item.name, value: item.path }))];
  const unique = [...new Map(samples.map((item) => [item.value, item])).values()];
  const save = (fields: Partial<VisualConfig>, notice = '聊天外观已保存') =>
    run(() => useChat.getState().patch(chat.id, { visual_config: fields }), notice);

  return <>
    <Collapsible label="外观与立绘" icon={<Image size={16} />} open={open} onOpenChange={setOpen}>
      <div className="stack appearance-fields">
        <Field label="聊天背景">{(id) => <Select id={id} label="聊天背景" value={visual.background_path ?? ''} disabled={locked}
          options={[{ value: '', label: '关闭背景' }, ...unique]}
          onChange={(value) => update({ background_path: value || null })} />}</Field>
        {!assets && <Skeleton lines={1} />}
        <div className="toolbar">
          <FileButton accept=".png,.jpg,.jpeg,.webp,.gif" disabled={locked} onFile={(file) => void run(async () => {
            const uploaded = await backgroundsApi.upload(file);
            setAssets((before) => [...(before ?? []), uploaded]);
            update({ background_path: uploaded.path });
          }, '背景已上传')}><Upload />上传背景</FileButton>
          {background && <Button variant="ghost" disabled={locked} onClick={() => setConfirm({
            title: '删除这个背景？', description: '该背景将从素材列表移除。', label: '删除背景', action: async () => {
              await backgroundsApi.remove(background.name);
              setAssets((before) => before?.filter(({ name }) => name !== background.name));
              if (useChat.getState().id === chat.id) await useChat.getState().load(chat.id);
            },
          })}><Trash2 />删除背景</Button>}
        </div>
        {visual.background_path && <>
          <Slider label="背景模糊" min={0} max={24} value={visual.background_blur} disabled={locked}
            onChange={(value) => { if (value !== undefined) update({ background_blur: value }, true); }} />
          <Slider label="遮罩暗度（%）" min={10} max={95} value={Math.round(visual.background_dim * 100)} disabled={locked}
            onChange={(value) => { if (value !== undefined) update({ background_dim: value / 100 }, true); }} />
        </>}
        <Field label="桌面立绘">{(id) => <Select id={id} label="桌面立绘" value={visual.portrait_mode} disabled={locked}
          options={[{ value: 'off', label: '关闭' }, { value: 'side', label: '侧边立绘' }, { value: 'overlay', label: '叠加立绘' }]}
          onChange={(portrait_mode) => update({ portrait_mode })} />}</Field>
        {(visual.portrait_mode !== 'off' || visual.vn_mode) && <>
          <Field label="立绘素材">{(id) => <Select id={id} label="立绘素材" value={visual.portrait_asset_path ?? ''} disabled={locked}
            options={[{ value: '', label: '使用主头像' }, ...portraits.map(({ name, path }) => ({ label: name, value: path }))]}
            onChange={(value) => update({ portrait_asset_path: value || null })} />}</Field>
          <Switch label="自动切换表情差分" checked={visual.auto_expression} disabled={locked} onChange={(auto_expression) => update({ auto_expression })} />
        </>}
        <Field label="立绘融合边框">{(id) => <Select id={id} label="立绘融合边框" value={visual.portrait_frame} disabled={locked}
          options={[{ value: 'auto', label: '自动适配' }, { value: 'none', label: '无边框透明' },
            { value: 'soft', label: '柔光羽化' }, { value: 'card', label: '角色立绘卡' }]}
          onChange={(portrait_frame) => update({ portrait_frame })} />}</Field>
        <Switch label="视觉小说剧场" checked={chat.visual_config.vn_mode} disabled={locked}
          onChange={(vn_mode) => void save({ vn_mode })} />
        <AmbienceLibrary chat={chat} locked={locked} />
      </div>
    </Collapsible>
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </>;
}
