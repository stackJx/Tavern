import { GifFormatControls } from './GifFormatControls';
import { PromptPolishBar, usePromptVersions } from './PromptPolishBar';
import { ART_STYLE_OPTIONS } from '@tavern/shared';
import type { ArtOutputFormat, ChatDetail, GenerateIllustrationRequest, ImageJob, ImagePromptDialect, Message, MessageIllustration } from '@tavern/shared';
import { Copy, Download, Image, ImagePlus, LoaderCircle, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { assetUrl } from '../../api/client';
import { imageApi } from '../../api/illustrations';
import { copyText, reportError, useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { activeImageJob, latestJob, useImageJobs } from '../../stores/image-jobs.store';
import { Field } from '../Field';
import { Badge, Button, ConfirmDialog, Dialog, Input, Select, Textarea, Tooltip, buttonClass } from '../ui';
import { PreviewImage } from './ArtPreview';
import { useElapsedSeconds } from './use-elapsed-seconds';

export const styles = [...ART_STYLE_OPTIONS];
const ratios = [{ value: '16:9', label: '16:9 横屏' }, { value: '3:4', label: '3:4 竖屏' }, { value: '1:1', label: '1:1 方形' }] as const;

function Generate({ chat, message, regenerate, close }: { chat: ChatDetail; message: Message; regenerate?: MessageIllustration; close: () => void }) {
  const list = useCatalog((state) => state.imageProviders) ?? [];
  const canDescribe = Boolean(chat.model && chat.provider);
  const [providerId, setProvider] = useState(list.find(({ is_default }) => is_default)?.id ?? list[0]?.id ?? '');
  const [style, setStyle] = useState(regenerate?.style ?? list.find(({ id }) => id === providerId)?.default_style ?? 'anime');
  const [aspectRatio, setRatio] = useState<NonNullable<GenerateIllustrationRequest['aspectRatio']>>('16:9');
  const [userNotes, setUserNotes] = useState('');
  const versions = usePromptVersions(regenerate?.prompt_used);
  const {prompt, setPrompt, negativePrompt, setNegativePrompt} = versions;
  const autoSeeded = useRef(false);
  const [dialect, setDialect] = useState<ImagePromptDialect>();
  const [manual, setManual] = useState(Boolean(regenerate) || !canDescribe);
  const [outputFormat, setOutputFormat] = useState<ArtOutputFormat>('static');
  const [frameCount, setFrameCount] = useState(9);
  const [frameDurationMs, setFrameDurationMs] = useState(200);
  const promptAction = useAction();
  const abort = useRef<AbortController>(undefined);
  useEffect(() => () => abort.current?.abort(), []);

  const selectedProvider = list.find(({ id }) => id === providerId);
  const effectiveFormat: ArtOutputFormat = selectedProvider?.type === 'openai_compatible' ? outputFormat : 'static';
  const base: GenerateIllustrationRequest & { swipeIndex: number } = {
    swipeIndex: message.active_swipe_index,
    style,
    aspectRatio,
    providerId: providerId || undefined,
    userNotes: userNotes.trim() || undefined,
    ...(effectiveFormat === 'gif' && { outputFormat: 'gif' as const, frameCount, frameDurationMs }),
  };
  const busy = promptAction.busy;
  const autoPrompt = canDescribe && !manual;
  const showNegative = Boolean(dialect === 'booru_tags' || selectedProvider?.type === 'comfyui' || negativePrompt.trim());
  function assist(fromScratch = false) {
    if (!canDescribe || !providerId || abort.current) return;
    autoSeeded.current = true;
    const controller = new AbortController();
    abort.current = controller;
    setManual(true);
    void promptAction.run(async () => {
      try {
        const result = await imageApi.prompt(chat.id, message.id, {
          ...base, basePrompt: fromScratch ? undefined : prompt.trim() || undefined,
          baseNegativePrompt: fromScratch ? undefined : negativePrompt.trim() || undefined,
          refineInstruction: fromScratch ? undefined : versions.instruction.trim() || undefined,
        }, controller.signal);
        if (controller.signal.aborted) return;
        versions.accept({prompt:result.prompt, negativePrompt:result.negativePrompt ?? ''}, fromScratch, result.changeNote);
        setDialect(result.dialect);
      } catch (error) { if (!controller.signal.aborted) throw error; }
      finally { abort.current = undefined; }
    });
  }
  useEffect(() => {
    if (manual && canDescribe && providerId && !regenerate && !prompt.trim() && !autoSeeded.current && !busy) assist(true);
  }, [manual, canDescribe, providerId, regenerate, prompt, busy]);
  return <Dialog open title="画插画" onOpenChange={(open) => { if (!open) close(); }} className="phase5-dialog">
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      void useImageJobs.getState().enqueue({
        kind: 'chat_illustration',
        chat_id: chat.id,
        message_id: message.id,
        auto_prompt: autoPrompt,
        args: {
          ...base,
          prompt: manual ? prompt.trim() || undefined : undefined,
          negativePrompt: manual ? negativePrompt.trim() || undefined : undefined,
        },
      }).then(close).catch(reportError);
    }}>
      <div className="field-grid single-phone">
        <Field label="生图服务">{(id) => <Select id={id} label="生图服务" value={providerId} options={list.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(value) => {
            setProvider(value);
            setDialect(undefined);
            const chosen = list.find(({ id }) => id === value);
            if (chosen?.type !== 'openai_compatible') setOutputFormat('static');
            setStyle(chosen?.default_style ?? 'anime');
          }} disabled={busy} />}</Field>
        <Field label="画风">{(id) => <Select id={id} label="画风" value={style} disabled={busy}
          options={styles.some(({ value }) => value === style) ? styles : [...styles, { value: style, label: style }]} onChange={setStyle} />}</Field>
        <Field label="画面比例">{(id) => <Select id={id} label="画面比例" value={aspectRatio} disabled={busy}
          options={ratios} onChange={setRatio} />}</Field>
      </div>
      <GifFormatControls provider={selectedProvider} outputFormat={effectiveFormat} frameCount={frameCount} frameDurationMs={frameDurationMs}
        disabled={busy} onOutputFormatChange={setOutputFormat} onFrameCountChange={setFrameCount} onFrameDurationChange={setFrameDurationMs} />
      <div className="toolbar" role="group" aria-label="生成方式">
        {canDescribe && <Button aria-pressed={autoPrompt} variant={autoPrompt ? 'primary' : 'secondary'} disabled={busy}
          onClick={() => setManual(false)}><Sparkles />智能一键生成</Button>}
        <Button aria-pressed={manual} variant={manual ? 'primary' : 'secondary'} disabled={busy}
          onClick={() => setManual(true)}>调整与润色提示词</Button>
        {dialect === 'booru_tags' && <Badge variant="info">Tag 模式</Badge>}
      </div>
      {autoPrompt && <>
        <p className="muted text-sm">自动结合角色锚点、在场人物与世界书提炼镜头并绘制。提交后可关闭弹窗继续聊。</p>
        <Field label="补充画面要求（可选，支持中文）">{(id) =>
          <Input id={id} maxLength={500} value={userNotes} disabled={busy}
            placeholder="例如：镜头拉近一点、雨夜灯火、突出人物手上的怀表"
            onChange={(event) => setUserNotes(event.target.value)} />}</Field>
      </>}
      {manual && <>
        <Field label="画面描述" hint="留空时使用当前消息正文。">{(id) =>
          <Textarea id={id} rows={5} maxLength={8000} value={prompt} disabled={busy} onChange={(event) => setPrompt(event.target.value)} />}</Field>
        {canDescribe && <PromptPolishBar versions={versions} busy={busy} disabled={!providerId} outputFormat={effectiveFormat} onRun={assist} onCancel={()=>abort.current?.abort()}/>}
        {showNegative && <Field label="负向提示词">{(id) =>
          <Textarea id={id} rows={2} maxLength={2000} value={negativePrompt} disabled={busy} onChange={(event) => setNegativePrompt(event.target.value)} />}</Field>}
      </>}
      <div className="toolbar">
        {autoPrompt && <Button loading={busy} disabled={!providerId} onClick={()=>assist(true)}><Sparkles />先预览画面描述</Button>}
        <Button type="submit" variant="primary" disabled={busy || !providerId}><ImagePlus />生成插画</Button>
      </div>
    </form>
  </Dialog>;
}

function JobProgress({ job, compact }: { job: ImageJob; compact?: boolean }) {
  const elapsed = useElapsedSeconds(Date.parse(job.started_at ?? job.created_at));
  const phase = job.status === 'queued' ? '排队中…' : job.status === 'prompting' ? '① 正在提炼画面…' : '② 正在绘制插画…';
  const cancel = () => void useImageJobs.getState().cancel(job.id).catch(reportError);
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
  const key = `chat:${chat.id}:${message.id}:${message.active_swipe_index}`;
  const job = useImageJobs(state=>latestJob(state.jobs,job=>job.dedupe_key===key && activeImageJob(job)));
  const [opened, setOpened] = useState<MessageIllustration>();
  const [refineText, setRefineText] = useState('');
  const [generator, setGenerator] = useState<true | MessageIllustration>();
  const [confirm, setConfirm] = useState<MessageIllustration>();
  const { run, busy } = useAction();
  const enabled = Boolean(providers?.length);
  const canRefine = Boolean(enabled && chat.model && chat.provider);
  const images = illustrationsFor(chat, message);
  const latest = images.at(-1);
  if (!enabled && !images.length && !job) return null;
  return <div className={'illustration-tools' + (thumbnails ? ' illustration-in-reading' : '')}>
    {thumbnails && (images.length > 0 || job) && <div className="illustration-list">{images.map((art, index) =>
      <button type="button" className="illustration-thumbnail" key={art.id} aria-label={'查看剧情插画 ' + (index + 1)} onClick={() => { setRefineText(''); setOpened(art); }}>
        <PreviewImage path={art.asset_path} alt="" thumbnail />
      </button>)}{job && <JobProgress job={job} />}</div>}
    {!thumbnails && latest && <Tooltip label="查看剧情插画"><Button variant="ghost" size="icon" aria-label="查看剧情插画"
      onClick={() => { setRefineText(''); setOpened(latest); }}><Image /></Button></Tooltip>}
    {job && !thumbnails && <JobProgress job={job} compact />}
    {enabled && !job && <Tooltip label="画插画"><Button variant="ghost" size="icon" aria-label="画插画" disabled={locked || !message.content.trim()}
      onClick={() => setGenerator(true)}><ImagePlus /></Button></Tooltip>}
    {generator && !job && <Generate key={key} chat={chat} message={message}
      regenerate={generator === true ? undefined : generator} close={() => setGenerator(undefined)} />}
    <Dialog open={Boolean(opened)} onOpenChange={(open) => { if (!open) setOpened(undefined); }} title="剧情插画" className="illustration-lightbox">
      {opened && <div className="stack">
        <PreviewImage className="lightbox-image" path={opened.asset_path} alt="所选消息的剧情插画" />
        {canRefine && !job && <form className="lightbox-refine" onSubmit={(event) => {
          event.preventDefault();
          const instruction = refineText.trim();
          if (!instruction) return;
          void useImageJobs.getState().enqueue({
            kind: 'chat_illustration',
            chat_id: chat.id,
            message_id: message.id,
            auto_prompt: true,
            args: {
              swipeIndex: opened.swipe_index,
              style: opened.style,
              aspectRatio: '16:9',
              basePrompt: opened.prompt_used,
              refineInstruction: instruction,
            },
          }).then(()=>{setRefineText(''); setOpened(undefined);}).catch(reportError);
        }}>
          <Input aria-label="一句话微调重画" maxLength={500} value={refineText}
            placeholder="一句话微调（例如：镜头拉近一点、改成雨夜冷色调）"
            onChange={(event) => setRefineText(event.target.value)} />
          <Button type="submit" variant="secondary" disabled={!refineText.trim()}><Sparkles />微调重画</Button>
        </form>}
        <div className="toolbar">
          {opened.asset_path.endsWith('.gif') && <Badge variant="info">GIF 动图</Badge>}
          <Button disabled={busy || locked} onClick={() => void run(async () => {
            await patch(chat.id, { visual_config: { background_path: opened.asset_path } });
            setOpened(undefined);
          }, '已设为房间背景')}>设为当前房间背景</Button>
          {enabled && <Button disabled={locked || Boolean(job)} onClick={() => { setGenerator(opened); setOpened(undefined); }}>重画</Button>}
          {opened.prompt_used && <Button variant="ghost" onClick={() => void run(() => copyText(opened.prompt_used), '已复制生图提示词')}><Copy />复制提示词</Button>}
          <a className={buttonClass({ variant: 'ghost' })} href={assetUrl(opened.asset_path) + '?original=1'} download><Download />下载原图</a>
          <Button variant="ghost" aria-label="删除插画" onClick={() => { setConfirm(opened); setOpened(undefined); }}><Trash2 />删除</Button>
        </div>
      </div>}
    </Dialog>
    <ConfirmDialog confirm={confirm && {
      title: '删除剧情插画？', description: '这张图片将从对应消息版本中移除。', action: async () => { await imageApi.remove(chat.id, confirm.id); await load(chat.id); },
    }} onClose={() => setConfirm(undefined)} />
  </div>;
}
