import { lazy, Suspense, useEffect, useState } from 'react';
import type { InspectedMessage, PromptPreview } from '@tavern/shared';
import { contextLabel } from '../../lib/model-display';
import { chatsApi } from '../../api/chats';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { LoreDiagnostics } from '../lorebooks/LoreDiagnostics';
import { Badge, Button, Dialog, Skeleton, Tabs } from '../ui';

const RecallMatches = lazy(() => import('../vault/ChatVaultPanel').then((module) => ({ default: module.RecallMatches })));

function PromptRow({ message }: { message: InspectedMessage }) {
  const [expanded, setExpanded] = useState(false);
  const canExpand = message.content.split('\n').length > 4 || message.content.length > 180;
  return <article className="panel prompt-row">
    <div className="toolbar"><Badge variant="accent">{message.source === 'chat_memory' ? '剧情记忆' : message.source === 'memory_vault' ? '长期回忆' : message.source}</Badge><Badge>{message.role}</Badge><Badge className="mono">{message.tokens} tok</Badge></div>
    <p className={'pre-wrap' + (canExpand && !expanded ? ' prompt-preview' : '')}>{message.content}</p>
    {canExpand && <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '折叠' : '展开全文'}</Button>}
  </article>;
}

function TokenBar({ result, auto }: { result: PromptPreview; auto: boolean }) {
  const { stats, messages } = result;
  const persona = messages.filter((message) => message.source === 'persona').reduce((sum, message) => sum + message.tokens, 0);
  const parts = [
    { label: 'System', tokens: stats.totalTokens - persona - stats.loreTokens - stats.historyTokens - stats.memoryTokens - stats.vaultTokens, color: 'var(--accent)' },
    { label: 'Persona', tokens: persona, color: 'var(--info)' },
    { label: 'Lorebook', tokens: stats.loreTokens, color: 'var(--success)' },
    { label: '剧情记忆', tokens: stats.memoryTokens, color: 'var(--info)' },
    ...(stats.vaultTokens ? [{ label: '长期回忆', tokens: stats.vaultTokens, color: 'var(--vault-color)' }] : []),
    { label: 'History', tokens: stats.historyTokens, color: 'var(--text-secondary)' },
    { label: 'Reserved Output', tokens: stats.maxResponseTokens, color: 'var(--text-muted)' },
  ];
  const total = Math.max(stats.contextWindow, stats.totalTokens + stats.maxResponseTokens);
  return <div className="panel stack inspector-totals">
    <div className="toolbar"><strong className="mono">{stats.totalTokens.toLocaleString()} / {stats.contextWindow.toLocaleString()} tok</strong>
      <Badge variant={stats.contextSource === 'model' ? 'accent' : 'default'}>
        {stats.contextSource === 'model' ? '模型自动' : auto ? '预设上限 · 等待模型数据' : '预设手动'} · {contextLabel(stats.contextWindow)}
      </Badge>
      {stats.compactedMessagesCount > 0 && <Badge variant="info">已压缩跳过 {stats.compactedMessagesCount} 条原文</Badge>}
      <Badge variant={stats.droppedMessagesCount ? 'warning' : 'default'}>裁剪历史 {stats.droppedMessagesCount} 条</Badge></div>
    <div className="token-chart" aria-label="上下文 Token 占用条">{parts.map((part) => <span key={part.label} style={{ width: part.tokens / total * 100 + '%', background: part.color }} />)}</div>
    <div className="toolbar token-legend">{parts.map((part) => <span key={part.label}><i style={{ background: part.color }} />{part.label} <b className="mono">{part.tokens.toLocaleString()}</b></span>)}</div>
  </div>;
}

export function PromptInspectorModal({ id }: { id: string }) {
  const { inspector, setInspector } = useUI();
  const draft = useChat((state) => state.drafts[id] ?? '');
  const auto = useChat((state) => state.detail?.preset?.sampler_params.auto_context_window !== false);
  const memoryId = useChat((state) => state.detail?.memory?.id);
  const updated = useChat((state) => state.detail?.updated_at);
  const [result, setResult] = useState<PromptPreview>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!inspector || !id) return;
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    void chatsApi.preview(id, draft, controller.signal).then(setResult).catch((error: unknown) => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '无法加载 Prompt 预览');
    });
    return () => controller.abort();
  }, [id, inspector, draft, updated, memoryId, retry]);

  return <Dialog open={inspector} onOpenChange={setInspector} title="Prompt 检查器" description="预览本轮发送给模型的消息与世界书匹配结果。" className="prompt-inspector">
    {error ? <div className="stack"><p role="alert">{error}</p><Button onClick={() => setRetry((value) => value + 1)}>重试</Button></div> : result ? <div className="stack">
      <TokenBar result={result} auto={auto} />
      <Tabs label="Prompt 检查器视图" tabs={[
        { id: 'messages', label: '最终组装消息', content: <div className="stack">{result.messages.length ? result.messages.map((message, index) => <PromptRow message={message} key={index} />) : <p>当前没有组装消息</p>}</div> },
        ...(result.vaultRecall?.length ? [{ id: 'vault', label: '长期回忆召回', content: <Suspense fallback={<Skeleton lines={2} />}>
          <RecallMatches matches={result.vaultRecall} /></Suspense> }] : []),
        { id: 'lore', label: '世界书触发诊断', content: <LoreDiagnostics trace={result.loreTrace} /> },
      ]} />
    </div> : <Skeleton lines={6} />}
  </Dialog>;
}
