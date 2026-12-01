import type { ChatDetail, GenerateIllustrationRequest, Message, MessageIllustration } from '@tavern/shared';
import { Image, ImagePlus, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { assetUrl } from '../../api/client';
import { imageApi } from '../../api/illustrations';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { Field } from '../Field';
import { Button, ConfirmDialog, Dialog, Select, Textarea, Tooltip } from '../ui';

export const styles = [
  { value: 'anime', label: '二次元' }, { value: 'cinematic', label: '电影光影' },
  { value: 'watercolor', label: '水彩手绘' }, { value: 'noir', label: '暗调霓虹' },
];
const ratios = [{ value: '16:9', label: '16:9 横屏' }, { value: '3:4', label: '3:4 竖屏' }, { value: '1:1', label: '1:1 方形' }] as const;

function Generate({ chat, message, regenerate, close }: { chat: ChatDetail; message: Message; regenerate?: MessageIllustration; close: () => void }) {
  const list = useCatalog((state) => state.imageProviders) ?? [];
  const load = useChat((state) => state.load);
  const [providerId, setProvider] = useState(list.find(({ is_default }) => is_default)?.id ?? list[0]?.id ?? '');
  const [style, setStyle] = useState(regenerate?.style ?? list.find(({ id }) => id === providerId)?.default_style ?? 'anime');
  const [aspectRatio, setRatio] = useState<NonNullable<GenerateIllustrationRequest['aspectRatio']>>('16:9');
  const [prompt, setPrompt] = useState(regenerate?.prompt_used ?? '');
  const promptAction = useAction();
  const renderAction = useAction();
  const abort = useRef<AbortController>(undefined);
  useEffect(() => () => abort.current?.abort(), []);

  const base = { swipeIndex: message.active_swipe_index, style, aspectRatio, providerId: providerId || undefined };
  const busy = promptAction.busy || renderAction.busy;
  return <Dialog open title="画插画" onOpenChange={(open) => { if (!open) close(); }} className="phase5-dialog">
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      const controller = new AbortController();
      abort.current = controller;
      void renderAction.run(async () => {
        await imageApi.create(chat.id, message.id, { ...base, prompt: prompt.trim() || undefined }, controller.signal);
        await load(chat.id);
        close();
      }, '插画已生成');
    }}>
      <div className="field-grid single-phone">
        <Field label="生图服务">{(id) => <Select id={id} label="生图服务" value={providerId} options={list.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(value) => { setProvider(value); setStyle(list.find(({ id }) => id === value)?.default_style ?? 'anime'); }} disabled={busy} />}</Field>
        <Field label="画风">{(id) => <Select id={id} label="画风" value={style} disabled={busy}
          options={styles.some(({ value }) => value === style) ? styles : [...styles, { value: style, label: style }]} onChange={setStyle} />}</Field>
        <Field label="画面比例">{(id) => <Select id={id} label="画面比例" value={aspectRatio} disabled={busy}
          options={ratios} onChange={setRatio} />}</Field>
      </div>
      <Field label="画面描述" hint="可让 AI 提炼，也可自己填写。留空时使用当前消息正文。">{(id) =>
        <Textarea id={id} rows={5} maxLength={8000} value={prompt} disabled={busy} onChange={(event) => setPrompt(event.target.value)} />}</Field>
      <div className="toolbar">
        <Button loading={promptAction.busy} disabled={busy || !chat.model || !chat.provider} onClick={() => {
          const controller = new AbortController();
          abort.current = controller;
          void promptAction.run(async () => setPrompt((await imageApi.prompt(chat.id, message.id, base, controller.signal)).prompt));
        }}><Sparkles />AI 提炼描述</Button>
        <Button type="submit" variant="primary" disabled={busy || !providerId} loading={renderAction.busy}><ImagePlus />生成插画</Button>
      </div>
    </form>
  </Dialog>;
}

export function illustrationsFor(chat: ChatDetail, message: Message) {
  return (chat.illustrations ?? []).filter(({ message_id, swipe_index }) => message_id === message.id && swipe_index === message.active_swipe_index);
}

export function IllustrationControls({ chat, message, thumbnails = false }: { chat: ChatDetail; message: Message; thumbnails?: boolean }) {
  const providers = useCatalog((state) => state.imageProviders);
  const { patch, load, generation } = useChat();
  const [opened, setOpened] = useState<MessageIllustration>();
  const [generator, setGenerator] = useState<true | MessageIllustration>();
  const [confirm, setConfirm] = useState<MessageIllustration>();
  const { run, busy } = useAction();
  const enabled = Boolean(providers?.length);
  const locked = generation?.id === chat.id;
  const images = illustrationsFor(chat, message);
  const latest = images.at(-1);
  if (!enabled && !images.length) return null;
  return <div className={'illustration-tools' + (thumbnails ? ' illustration-in-reading' : '')}>
    {thumbnails && images.length > 0 && <div className="illustration-list">{images.map((art, index) =>
      <button type="button" className="illustration-thumbnail" key={art.id} aria-label={'查看剧情插画 ' + (index + 1)} onClick={() => setOpened(art)}>
        <img src={assetUrl(art.asset_path)} alt="" loading="lazy" decoding="async" />
      </button>)}</div>}
    {!thumbnails && latest && <Tooltip label="查看剧情插画"><Button variant="ghost" size="icon" aria-label="查看剧情插画"
      onClick={() => setOpened(latest)}><Image /></Button></Tooltip>}
    {enabled && <Tooltip label="画插画"><Button variant="ghost" size="icon" aria-label="画插画" disabled={locked || !message.content.trim()}
      onClick={() => setGenerator(true)}><ImagePlus /></Button></Tooltip>}
    {generator && <Generate key={message.id + ':' + message.active_swipe_index} chat={chat} message={message}
      regenerate={generator === true ? undefined : generator} close={() => setGenerator(undefined)} />}
    <Dialog open={Boolean(opened)} onOpenChange={(open) => { if (!open) setOpened(undefined); }} title="剧情插画" className="illustration-lightbox">
      {opened && <div className="stack">
        <img className="lightbox-image" src={assetUrl(opened.asset_path)} alt="所选消息的剧情插画" />
        <div className="toolbar">
          <Button disabled={busy || locked} onClick={() => void run(async () => {
            await patch(chat.id, { visual_config: { background_path: opened.asset_path } });
            setOpened(undefined);
          }, '已设为房间背景')}>设为当前房间背景</Button>
          {enabled && <Button disabled={locked} onClick={() => { setGenerator(opened); setOpened(undefined); }}>重画</Button>}
          <Button variant="ghost" aria-label="删除插画" onClick={() => { setConfirm(opened); setOpened(undefined); }}><Trash2 />删除</Button>
        </div>
      </div>}
    </Dialog>
    <ConfirmDialog confirm={confirm && {
      title: '删除剧情插画？', description: '这张图片将从对应消息版本中移除。', action: async () => { await imageApi.remove(chat.id, confirm.id); await load(chat.id); },
    }} onClose={() => setConfirm(undefined)} />
  </div>;
}
