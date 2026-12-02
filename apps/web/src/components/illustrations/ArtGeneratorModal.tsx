import { GifFormatControls } from './GifFormatControls';
import { PromptPolishBar, usePromptVersions } from './PromptPolishBar';
import { activeImageJob, latestJob, useImageJobs } from '../../stores/image-jobs.store';
import type {
  AiCreatorSession, ArtAspectRatio, ArtOutputFormat, ArtStyle, CharacterArtTarget, ImagePromptDialect, LorebookWithEntries, WorldArtTarget,
} from '@tavern/shared';
import { ART_STYLE_OPTIONS, characterExpressionPresets, visualAnchorMaxLength } from '@tavern/shared';
import { ImagePlus, Sparkles, Square } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { aiCreatorApi } from '../../api/ai-creator';
import { charactersApi } from '../../api/characters';
import type { CharacterDetail } from '../../api/characters';
import { lorebooksApi } from '../../api/lorebooks';
import { reportError, useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { Badge, Button, Dialog, EmptyState, Input, Select, Skeleton, Switch, Textarea } from '../ui';
import { PreviewImage } from './ArtPreview';
import { useElapsedSeconds } from './use-elapsed-seconds';

const SystemSettingsModal = lazy(() => import('../settings/SystemSettingsModal'));

type ArtContext =
  | { mode: 'character'; id: string; target?: CharacterArtTarget; onGenerated?: (character: CharacterDetail) => void | Promise<void> }
  | { mode: 'world'; id: string; target?: WorldArtTarget; entries?: { id: string; name: string }[]; entryId?: string;
    onGenerated?: (book: LorebookWithEntries) => void | Promise<void> }
  | { mode: 'creator'; session: AiCreatorSession; onGenerated: (session: AiCreatorSession) => void | Promise<void> };

const ratios = ['1:1', '3:4', '16:9'] as const;
const saveBehavior: Record<CharacterArtTarget | WorldArtTarget, string> = {
  avatar: '覆盖当前头像', cover: '覆盖当前封面', entry: '覆盖当前词条插画',
  scene: '新增一张场景图', portrait: '新增一张立绘', expression: '新增一张表情差分',
};
const framing = (target: CharacterArtTarget | WorldArtTarget) =>
  target === 'avatar' ? '1:1' : target === 'portrait' || target === 'expression' ? '3:4' : '16:9';

export default function ArtGeneratorModal({ close, ...context }: ArtContext & { close: () => void }) {
  const providers = useCatalog((state) => state.imageProviders);
  const refresh = useCatalog((state) => state.refresh);
  const [restored] = useState(() => {
    if (context.mode === 'creator') return;
    const recent = latestJob(useImageJobs.getState().jobs, item => {
      const args = item.request.args as { target?: string; entry_id?: string } | undefined;
      return item.kind === (context.mode === 'character' ? 'character_art' : 'world_art') && item.target_id === context.id
        && (!context.target || args?.target === context.target)
        && (context.mode !== 'world' || !context.entryId || args?.entry_id === context.entryId);
    });
    return recent?.request.args as {target?: CharacterArtTarget | WorldArtTarget; expression_name?: string; entry_id?: string} | undefined;
  });
  const [target, setTarget] = useState<CharacterArtTarget | WorldArtTarget>(
    context.mode === 'character' ? context.target ?? restored?.target ?? 'avatar' : context.mode === 'world' ? context.target ?? restored?.target ?? 'cover'
      : context.session.kind === 'character' ? 'avatar' : 'cover');
  const [ratio, setRatio] = useState<ArtAspectRatio>(() => framing(target));
  const [style, setStyle] = useState<ArtStyle>('anime');
  const [provider, setProvider] = useState('');
  const [entry, setEntry] = useState(context.mode === 'world' ? context.entryId ?? restored?.entry_id ?? '' : '');
  const [expression, setExpression] = useState(restored?.expression_name ?? '');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const versions = usePromptVersions();
  const {prompt, setPrompt, negativePrompt, setNegativePrompt} = versions;
  const [dialect, setDialect] = useState<ImagePromptDialect>();
  const [fallback, setFallback] = useState(false);
  const [preview, setPreview] = useState('');
  const [generatedAnchor, setGeneratedAnchor] = useState('');
  const [anchorSaved, setAnchorSaved] = useState(false);
  const anchorAction = useAction();
  const [submitting, setSubmitting] = useState<'prompt' | 'image'>();
  const targetId = context.mode === 'creator' ? context.session.id : context.id;
  const jobKey = context.mode === 'creator' ? 'creator:' + targetId
    : context.mode === 'world' ? `world:${targetId}:${target}:${target === 'entry' ? entry : ''}`
      : `character:${targetId}:${target}:${target === 'expression' ? expression.trim() : ''}`;
  const job = useImageJobs(state => latestJob(state.jobs, item => item.dedupe_key === jobKey));
  const running = job && activeImageJob(job);
  const status = running ? 'image' : submitting;
  const elapsed = useElapsedSeconds(running ? Date.parse(job.started_at ?? job.created_at) : undefined);
  const progress = job?.status === 'queued' ? '排队中' : job?.status === 'prompting' ? '正在提炼画面' : '正在绘制图片';
  const delivered = useRef('');
  const host = useRef(context);
  host.current = context;
  useEffect(() => {
    if (!job?.result || job.status !== 'succeeded' || delivered.current === job.id) return;
    delivered.current = job.id;
    const result = job.result;
    setPreview(result.asset_path); setPrompt(result.prompt); setNegativePrompt(result.negative_prompt ?? '');
    setDialect(result.dialect); setFallback(Boolean(result.fallback)); setAnchorSaved(false);
    setGeneratedAnchor(context.mode === 'character' && target !== 'expression'
      ? result.extracted_anchor || result.prompt.slice(0, visualAnchorMaxLength) : '');
    let live = true;
    const owner = host.current;
    async function reload() {
      if (owner.mode === 'character' && owner.onGenerated) {
        const card = await charactersApi.get(owner.id); if (live) await owner.onGenerated(card);
      } else if (owner.mode === 'world' && owner.onGenerated) {
        const book = await lorebooksApi.get(owner.id); if (live) await owner.onGenerated(book);
      } else if (owner.mode === 'creator') {
        const session = await aiCreatorApi.get(owner.session.id); if (live) await owner.onGenerated(session);
      }
    }
    void reload().catch(reportError);
    return () => { live = false; delivered.current = ''; };
  }, [job?.id, job?.status, context.mode, target]);
  const [settings, setSettings] = useState(false);
  const active = useRef<AbortController>(undefined);
  useEffect(() => { void refresh('imageProviders'); }, [refresh]);
  useEffect(() => () => active.current?.abort(), []);
  const valid = (target !== 'expression' || expression.trim()) && (target !== 'entry' || entry);
  const targets = context.mode === 'character' ? [
    { value: 'avatar', label: '头像' }, { value: 'portrait', label: '主立绘' }, { value: 'expression', label: '表情差分' },
  ] as const : [
    { value: 'cover', label: '世界封面' }, { value: 'scene', label: '场景原画' },
    ...((context.mode === 'world' && (context.entryId || context.entries?.length)) ? [{ value: 'entry', label: '词条插画' } as const] : []),
  ] as const;
  const selectedRatios = context.mode === 'creator' ? context.session.kind === 'character' ? ratios.slice(0, 2) : ratios.slice(2) : ratios;
  const changedTarget = (value: typeof target) => {
    setTarget(value); setRatio(framing(value)); versions.reset(); setDialect(undefined); setPreview(''); setFallback(false); setAsAvatar(false);
    setGeneratedAnchor(''); setAnchorSaved(false);
  };
  const [asAvatar, setAsAvatar] = useState(false);
  const [outputFormat, setOutputFormat] = useState<ArtOutputFormat>('static');
  const [frameCount, setFrameCount] = useState(9);
  const [frameDurationMs, setFrameDurationMs] = useState(200);
  const selectedProvider = provider ? providers?.find(({ id }) => id === provider) : providers?.find(({ is_default }) => is_default) ?? providers?.[0];
  const effectiveFormat: ArtOutputFormat = selectedProvider?.type === 'openai_compatible' ? outputFormat : 'static';
  const showNegative = Boolean(dialect === 'booru_tags' || selectedProvider?.type === 'comfyui' || negativePrompt.trim());

  async function request(kind: 'prompt' | 'image', fromScratch = false) {
    if (active.current || running || anchorAction.busy || !valid) return;
    const controller = new AbortController();
    active.current = controller;
    setSubmitting(kind);
    const signal = controller.signal;
    const world = { target: target as WorldArtTarget, entry_id: target === 'entry' ? entry : undefined, title: title.trim() || undefined };
    const character = { target: target as CharacterArtTarget, expression_name: target === 'expression' ? expression.trim() : undefined };
    try {
      const brief = { style, extra_notes: notes, image_provider_id: provider || undefined, aspect_ratio: ratio,
        ...(effectiveFormat === 'gif' && { output_format: 'gif' as const }),
        current_prompt: fromScratch ? undefined : prompt.trim() || undefined,
        current_negative_prompt: fromScratch ? undefined : negativePrompt.trim() || undefined,
        refine_instruction: fromScratch ? undefined : versions.instruction.trim() || undefined };
      const describe = () => context.mode === 'character' ? charactersApi.artPrompt(context.id, { ...character, ...brief }, signal)
        : context.mode === 'world' ? lorebooksApi.artPrompt(context.id, { ...world, ...brief }, signal)
          : aiCreatorApi.artPrompt(context.session.id, brief, signal);
      const prepared = kind === 'prompt' ? await describe() : undefined;
      if (prepared) {
        if (signal.aborted) return;
        versions.accept({ prompt: prepared.prompt, negativePrompt: prepared.negative_prompt ?? '' }, fromScratch, prepared.change_note);
        setFallback(prepared.fallback);
        if (prepared.dialect) setDialect(prepared.dialect);
        if (context.mode === 'character' && 'extracted_anchor' in prepared && typeof prepared.extracted_anchor === 'string' && prepared.extracted_anchor) {
          setGeneratedAnchor(prepared.extracted_anchor);
          setAnchorSaved(false);
        }
      }
      if (kind === 'prompt') return;
      const generate = {
        style,
        aspect_ratio: ratio,
        provider_id: provider || undefined,
        extra_notes: notes.trim() || undefined,
        prompt: prepared?.prompt || prompt.trim() || undefined,
        negative_prompt: (prepared?.negative_prompt ?? negativePrompt.trim()) || undefined,
        ...(effectiveFormat === 'gif' && { output_format: 'gif' as const, frame_count: frameCount, frame_duration_ms: frameDurationMs }),
      };
      await useImageJobs.getState().enqueue(context.mode === 'character'
        ? {kind:'character_art', character_id:context.id, args:{...generate,...character,set_as_avatar:asAvatar}}
        : context.mode === 'world' ? {kind:'world_art', lorebook_id:context.id, args:{...generate,...world}}
          : {kind:'creator_art', session_id:context.session.id, args:generate});
    } catch (error) { if (!signal.aborted) reportError(error); }
    finally { active.current = undefined; setSubmitting(undefined); }
  }

  const nextImage = context.mode === 'creator' ? '替换草稿配图' : saveBehavior[target];

  return <>
    <Dialog open title="AI 生图" onOpenChange={(open) => { if (!open && !anchorAction.busy) close(); }} className="art-dialog"
      footer={!!providers?.length && <>
        {status ? <>{status === 'image' && <Button onClick={close}>后台继续</Button>}
          <Button disabled={status === 'image' && !running} onClick={() => running ? void useImageJobs.getState().cancel(job.id).catch(reportError) : active.current?.abort()}><Square />取消生成</Button></>
          : <><Button disabled={!valid || anchorAction.busy} onClick={() => void request('prompt')}><Sparkles />AI 润色提示词</Button>
            <Button variant="primary" disabled={!valid || anchorAction.busy} onClick={() => void request('image')}><ImagePlus />{preview ? '再生成一张' : '开始生图'}</Button>
            {preview && <Button disabled={anchorAction.busy} onClick={close}>完成</Button>}</>}
      </>}>
      {!providers ? <Skeleton lines={3} /> : !providers.length ? <EmptyState icon={<ImagePlus />} title="尚未配置生图服务"
        description="添加生图服务后可生成图片。没有文本模型时，也可以使用模板提示词。"
        action={<Button variant="primary" onClick={() => setSettings(true)}>去配置生图服务</Button>} />
        : <div className="art-workspace">
          <div className="stack">
            {context.mode !== 'creator' && !(context.mode === 'world' && context.entryId)
              ? <Field label="生图目标">{(id) => <Select id={id} label="生图目标" value={target} options={targets}
                disabled={Boolean(status)} onChange={changedTarget} />}</Field>
              : <p className="muted text-sm">{target === 'entry' ? '词条插画' : target === 'avatar' ? '角色草稿头像' : '世界草稿封面'}</p>}
            {target === 'entry' && context.mode === 'world' && !context.entryId && <Field label="词条">{(id) =>
              <Select id={id} label="词条" value={entry} onChange={setEntry} disabled={Boolean(status)}
                options={(context.entries ?? []).map(({ id, name }) => ({ value: id, label: name || '未命名词条' }))} />}</Field>}
            {target === 'scene' && <Field label="场景标题">{(id) => <Input id={id} maxLength={120} disabled={Boolean(status)}
              value={title} onChange={(event) => setTitle(event.target.value)} />}</Field>}
            {target === 'expression' && <>
              <Field label="表情名称">{(id) => <Input id={id} maxLength={40} disabled={Boolean(status)} value={expression}
                onChange={(event) => setExpression(event.target.value)} />}</Field>
              <div className="toolbar">{characterExpressionPresets.map((value) =>
                <Button key={value} size="sm" disabled={Boolean(status)} aria-pressed={expression === value} onClick={() => setExpression(value)}>{value}</Button>)}</div>
            </>}
            <div className="field-grid">
              <Field label="画风">{(id) => <Select id={id} label="画风" value={style} options={[...ART_STYLE_OPTIONS]} onChange={setStyle} disabled={Boolean(status)} />}</Field>
              <Field label="画幅">{(id) => <Select id={id} label="画幅" value={ratio} options={selectedRatios.map((value) => ({ value, label: value }))}
                onChange={setRatio} disabled={Boolean(status)} />}</Field>
            </div>
            <Field label="生图服务商">{(id) => <Select id={id} label="生图服务商" value={provider}
              options={[{ value: '', label: '使用默认生图服务' }, ...providers.map(({ id, name }) => ({ value: id, label: name }))]}
              onChange={(value) => {
                setProvider(value);
                setDialect(undefined);
                const chosen = value ? providers.find(({ id }) => id === value) : providers.find(({ is_default }) => is_default) ?? providers[0];
                if (chosen?.type !== 'openai_compatible') setOutputFormat('static');
              }} disabled={Boolean(status)} />}</Field>
            <GifFormatControls provider={selectedProvider} outputFormat={effectiveFormat} frameCount={frameCount} frameDurationMs={frameDurationMs}
              disabled={Boolean(status)} onOutputFormatChange={setOutputFormat} onFrameCountChange={setFrameCount} onFrameDurationChange={setFrameDurationMs} />
            {context.mode === 'character' && target !== 'avatar' && <Switch label="同时设为头像" checked={asAvatar} onChange={setAsAvatar} disabled={Boolean(status)} />}
            <Field label="补充描写">{(id) => <Textarea id={id} rows={2} value={notes} maxLength={1000} disabled={Boolean(status)}
              onChange={(event) => setNotes(event.target.value)} />}</Field>
            <Field label="英文生图提示词" hint="默认由 AI 根据角色或世界设定生成，可在下方输入想法改写。">{(id) => <Textarea id={id} rows={4} value={prompt} maxLength={4000} disabled={Boolean(status)}
              onChange={(event) => setPrompt(event.target.value)} />}</Field>
            <PromptPolishBar versions={versions} busy={submitting === 'prompt'} disabled={!valid || status === 'image' || anchorAction.busy}
              outputFormat={effectiveFormat} onRun={fromScratch => void request('prompt', fromScratch)} onCancel={()=>active.current?.abort()} />
            {showNegative && <Field label="负向提示词">{(id) => <Textarea id={id} rows={2} value={negativePrompt} maxLength={2000} disabled={Boolean(status)}
              onChange={(event) => setNegativePrompt(event.target.value)} />}</Field>}
            <div className="toolbar">
              {dialect === 'booru_tags' && <Badge variant="info">Tag 模式</Badge>}
              {fallback && <Badge variant="info">使用模板提示词</Badge>}
            </div>
          </div>
          <div className="stack">
            <div className="art-preview">
              {preview ? <PreviewImage key={preview} path={preview} alt="生成结果" />
                : <div className="art-placeholder"><ImagePlus size={24} aria-hidden="true" />
                  <p>{status === 'image' ? progress + '（' + elapsed + 's）…'
                    : status === 'prompt' ? '正在准备提示词…' : '生成结果将在这里显示'}</p>
                </div>}
              {preview && status === 'image' && <div className="art-generating-overlay">
                {progress}（{elapsed}s）…
              </div>}
            </div>
            {preview && <p className="muted text-sm" role="status">
              已自动保存。再次生图会{nextImage}{asAvatar && context.mode === 'character' && target !== 'avatar' ? '，并更换头像' : ''}。
            </p>}
            {context.mode === 'character' && generatedAnchor && <Button disabled={Boolean(status) || anchorSaved}
              loading={anchorAction.busy} onClick={() => void anchorAction.run(async () => {
                const character = await charactersApi.saveVisualAnchor(context.id, generatedAnchor);
                setAnchorSaved(true);
                await context.onGenerated?.(character);
                await refresh('characters');
              }, '外观锚点已保存')}>{anchorSaved ? '已保存外观锚点' : '将此次人物特征存为外观锚点'}</Button>}
          </div>
        </div>}
    </Dialog>
    {settings && <Suspense fallback={null}><SystemSettingsModal onMediaClose={() => setSettings(false)} /></Suspense>}
  </>;
}
