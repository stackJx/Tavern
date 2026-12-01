import { Braces, CircleAlert } from 'lucide-react';
import type { LoreTrace } from '@tavern/shared';
import { positionLabels } from '../../lib/options';
import { Badge, Collapsible, EmptyState } from '../ui';

export function LoreDiagnostics({ trace }: { trace: LoreTrace }) {
  const dropped = new Set(trace.droppedEntries.map(({ entry }) => entry.id));
  if (!trace.triggeredEntries.length && !trace.warnings.length) return <EmptyState icon={<Braces />} title="本轮没有命中条目" description="可调整测试消息或条目中的关键词后重试。" />;
  return <div className="stack">
    <div className="toolbar"><Badge variant="success">已注入 {trace.triggeredEntries.length - dropped.size}</Badge>
      <Badge variant={dropped.size ? 'warning' : 'default'}>预算淘汰 {dropped.size}</Badge>
      <Badge className="mono">{trace.totalTokens} tok</Badge></div>
    {trace.triggeredEntries.map(({ entry, matchedKeys, matchedSecondaryKeys, recursionStep, tokens }) => <div className="panel stack" key={entry.id}>
      <div className="toolbar"><strong className="break-text">{entry.name || entry.comment || `条目 ${entry.uid}`}</strong>
        <Badge variant={dropped.has(entry.id) ? 'warning' : 'info'}>{dropped.has(entry.id) ? '预算淘汰' : positionLabels[entry.position]}</Badge>
        <Badge>{entry.constant ? '常驻' : recursionStep ? `递归第 ${recursionStep} 轮` : '关键词命中'}</Badge>
        <Badge className="mono">{tokens} tok</Badge></div>
      {matchedKeys.length > 0 && <div className="toolbar"><span className="muted text-sm">命中主关键词</span>{matchedKeys.map((key, index) => <Badge key={key + index}>{key}</Badge>)}</div>}
      {matchedSecondaryKeys.length > 0 && <div className="toolbar"><span className="muted text-sm">命中次关键词</span>{matchedSecondaryKeys.map((key, index) => <Badge key={key + index}>{key}</Badge>)}</div>}
      {entry.content && <Collapsible label="查看条目正文"><p className="pre-wrap">{entry.content}</p></Collapsible>}
    </div>)}
    {trace.warnings.map(({ entryId, key, message }, index) => <div className="notice" key={entryId + index}>
      <CircleAlert size={17} /><div><strong>正则告警</strong><p className="pre-wrap">{key} · {message}</p></div>
    </div>)}
  </div>;
}
