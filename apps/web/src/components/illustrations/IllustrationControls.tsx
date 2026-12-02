import type { ChatDetail, GenerateIllustrationRequest, Message, MessageIllustration } from '@tavern/shared';
import { Image, ImagePlus, LoaderCircle, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { imageApi } from '../../api/illustrations';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { illustrationJobKey, useIllustrationJobs } from '../../stores/illustration-jobs.store';
import type { IllustrationJob } from '../../stores/illustration-jobs.store';
import { Field } from '../Field';
import { Button, ConfirmDialog, Dialog, Select, Textarea, Tooltip } from '../ui';
import { PreviewImage } from './ArtPreview';
import { useElapsedSeconds } from './use-elapsed-seconds';

export const styles = [
  { value: 'anime', label: '二次元' }, { value: 'cinematic', label: '电影光影' },
  { value: 'watercolor', label: '水彩手绘' }, { value: 'noir', label: '暗调霓虹' },
];
const ratios = [{ value: '16:9', label: '16:9 横屏' }, { value: '3:4', label: '3:4 竖屏' }, { value: '1:1', label: '1:1 方形' }] as const;

function Generate({ chat, message, regenerate, close }: { chat: ChatDetail; message: Message; regenerate?: MessageIllustration; close: () => void }) {
  const list = useCatalog((state) => state.imageProviders) ?? [];
  const canDescribe = Boolean(chat.model && chat.provider);
  const [providerId, setProvider] = useState(list.find(({ is_default }) => is_default)?.id ?? list[0]?.id ?? '');
  const [style, setStyle] = useState(regenerate?.style ?? list.find(({ id }) => id === providerId)?.default_style ?? 'anime');
  const [aspectRatio, setRatio] = useState<NonNullable<GenerateIllustrationRequest['aspectRatio']>>('16:9');
  const [prompt, setPrompt] = useState(regenerate?.prompt_used ?? '');
  const [manual, setManual] = useState(Boolean(regenerate) || !canDescribe);
  const promptAction = useAction();
  const abort = useRef<AbortController>(undefined);
  useEffect(() => () => abort.current?.abort(), []);

  const base = { swipeIndex: message.active_swipe_index, style, aspectRatio, providerId: providerId || undefined };
  const busy = promptAction.busy;
  const autoPrompt = canDescribe && !manual;
  return <Dialog open title="画插画" onOpenChange={(open) => { if (!open) close(); }} className="phase5-dialog">
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      const started = useIllustrationJobs.getState().startJob({ chatId: chat.id, messageId: message.id, autoPrompt: canDescribe,
        request: { ...base, prompt: manual ? prompt.trim() || undefined : undefined } });
      if (started) close();
    }}>
      <div className="field-grid single-phone">
        <Field label="生图服务">{(id) => <Select id={id} label="生图服务" value={providerId} options={list.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(value) => { setProvider(value); setStyle(list.find(({ id }) => id === value)?.default_style ?? 'anime'); }} disabled={busy} />}</Field>
        <Field label="画风">{(id) => <Select id={id} label="画风" value={style} disabled={busy}
          options={styles.some(({ value }) => value === style) ? styles : [...styles, { value: style, label: style }]} onChange={setStyle} />}</Field>
        <Field label="画面比例">{(id) => <Select id={id} label="画面比例" value={aspectRatio} disabled={busy}
          options={ratios} onChange={setRatio} />}</Field>
      </div>
      <div className="toolbar" role="group" aria-label="生成方式">
        {canDescribe && <Button aria-pressed={autoPrompt} variant={autoPrompt ? 'primary' : 'secondary'} disabled={busy}
          onClick={() => setManual(false)}><Sparkles />智能一键生成</Button>}
        <Button aria-pressed={manual} variant={manual ? 'primary' : 'secondary'} disabled={busy}
          onClick={() => setManual(true)}>手动调整提示词</Button>
      </div>
      {autoPrompt && <p className="muted text-sm">自动提炼画面并绘制。提交后可关闭弹窗继续聊。</p>}
      {manual && <Field label="画面描述" hint={canDescribe ? '可先预览并修改 AI 提炼的描述。留空时自动提炼。' : '留空时使用当前消息正文。'}>{(id) =>
        <Textarea id={id} rows={5} maxLength={8000} value={prompt} disabled={busy} onChange={(event) => setPrompt(event.target.value)} />}</Field>}
      <div className="toolbar">
        {canDescribe && <Button loading={busy} disabled={!providerId} onClick={() => {
          const controller = new AbortController();
          abort.current = controller;
          setManual(true);
          void promptAction.run(async () => {
            try {
              const { prompt } = await imageApi.prompt(chat.id, message.id, base, controller.signal);
              if (!controller.signal.aborted) setPrompt(prompt);
            } catch (error) { if (!controller.signal.aborted) throw error; }
          });
        }}><Sparkles />先预览画面描述</Button>}
        <Button type="submit" variant="primary" disabled={busy || !providerId}><ImagePlus />生成插画</Button>
      </div>
    </form>
  </Dialog>;
}

function JobProgress({ job, compact }: { job: IllustrationJob; compact?: boolean }) {
  const elapsed = useElapsedSeconds(job.startedAt);
  const phase = job.phase === 'prompt' ? '① 正在提炼画面…' : '② 正在绘制插画…';
  const cancel = () => useIllustrationJobs.getState().cancelJob(job.key);
  if (compact) return <Tooltip label={`${phase} ${elapsed}s，点击取消`}>
    <Button variant="ghost" size="icon" aria-label={`${phase} 点击取消`} onClick={cancel}>
      <LoaderCircle className="animate-spin" aria-hidden="true" />
    </Button>
  </Tooltip>;
  return <div className="illustration-job image-shimmer">
    <strong role="status">{phase}</strong>
    <span className="muted text-sm">已用 {elapsed}s</span>
    <Button size="sm" onClick={cancel}>取消</Button>
  </div>;
}

export function illustrationsFor(chat: ChatDetail, message: Message) {
  return (chat.illustrations ?? []).filter(({ message_id, swipe_index }) => message_id === message.id && swipe_index === message.active_swipe_index);
}

export function IllustrationControls({ chat, message, thumbnails = false }: { chat: ChatDetail; message: Message; thumbnails?: boolean }) {
  const providers = useCatalog((state) => state.imageProviders);
  const patch = useChat((state) => state.patch);
  const load = useChat((state) => state.load);
  const locked = useChat((state) => state.generation?.id === chat.id);
  const key = illustrationJobKey(chat.id, message.id, message.active_swipe_index);
  const job = useIllustrationJobs((state) => state.jobs[key]);
  const [opened, setOpened] = useState<MessageIllustration>();
  const [generator, setGenerator] = useState<true | MessageIllustration>();
  const [confirm, setConfirm] = useState<MessageIllustration>();
  const { run, busy } = useAction();
  const enabled = Boolean(providers?.length);
  const images = illustrationsFor(chat, message);
  const latest = images.at(-1);
  if (!enabled && !images.length && !job) return null;
  return <div className={'illustration-tools' + (thumbnails ? ' illustration-in-reading' : '')}>
    {thumbnails && (images.length > 0 || job) && <div className="illustration-list">{images.map((art, index) =>
      <button type="button" className="illustration-thumbnail" key={art.id} aria-label={'查看剧情插画 ' + (index + 1)} onClick={() => setOpened(art)}>
        <PreviewImage path={art.asset_path} alt="" thumbnail />
      </button>)}{job && <JobProgress job={job} />}</div>}
    {!thumbnails && latest && <Tooltip label="查看剧情插画"><Button variant="ghost" size="icon" aria-label="查看剧情插画"
      onClick={() => setOpened(latest)}><Image /></Button></Tooltip>}
    {job && !thumbnails && <JobProgress job={job} compact />}
    {enabled && !job && <Tooltip label="画插画"><Button variant="ghost" size="icon" aria-label="画插画" disabled={locked || !message.content.trim()}
      onClick={() => setGenerator(true)}><ImagePlus /></Button></Tooltip>}
    {generator && !job && <Generate key={key} chat={chat} message={message}
      regenerate={generator === true ? undefined : generator} close={() => setGenerator(undefined)} />}
    <Dialog open={Boolean(opened)} onOpenChange={(open) => { if (!open) setOpened(undefined); }} title="剧情插画" className="illustration-lightbox">
      {opened && <div className="stack">
        <PreviewImage className="lightbox-image" path={opened.asset_path} alt="所选消息的剧情插画" />
        <div className="toolbar">
          <Button disabled={busy || locked} onClick={() => void run(async () => {
            await patch(chat.id, { visual_config: { background_path: opened.asset_path } });
            setOpened(undefined);
          }, '已设为房间背景')}>设为当前房间背景</Button>
          {enabled && <Button disabled={locked || Boolean(job)} onClick={() => { setGenerator(opened); setOpened(undefined); }}>重画</Button>}
          <Button variant="ghost" aria-label="删除插画" onClick={() => { setConfirm(opened); setOpened(undefined); }}><Trash2 />删除</Button>
        </div>
      </div>}
    </Dialog>
    <ConfirmDialog confirm={confirm && {
      title: '删除剧情插画？', description: '这张图片将从对应消息版本中移除。', action: async () => { await imageApi.remove(chat.id, confirm.id); await load(chat.id); },
    }} onClose={() => setConfirm(undefined)} />
  </div>;
}
