import type { ChatDetail, ChatVaultConfig, VaultRecall } from '@tavern/shared';
import { BookMarked, Search, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { vaultApi } from '../../api/vault';
import { useAction } from '../../lib/actions';
import { useChat } from '../../stores/chat.store';
import { Field } from '../Field';
import { Badge, Button, Collapsible, Input, Select, Switch, Textarea } from '../ui';

const reasons = { pinned: '置顶', trigram: '全文匹配', keyword: '双字词', embedding: '向量相似' } as const;
export function RecallMatches({ matches }: { matches: VaultRecall[] }) {
  return matches.length ? <div className="stack">{matches.map(({ entry, reasons: matched, lexicalRank, vectorRank, score, skipped }) =>
    <article key={entry.id} className="panel stack vault-entry">
      <div className="toolbar"><strong className="break-text">{entry.title}</strong>
        {matched.map((reason) => <Badge key={reason}>{reasons[reason]}</Badge>)}
        {skipped && <Badge variant="warning">{skipped === 'token_budget' ? '超出 Token 预算' : '达到条数上限'}</Badge>}</div>
      <p className="muted break-text">{entry.content}</p>
      <p className="mono muted text-xs">{lexicalRank && '词法 #' + lexicalRank + '　'}{vectorRank && '向量 #' + vectorRank + '　'}得分 {score.toFixed(4)}</p>
    </article>)}</div> : <p className="muted">暂无命中回忆。</p>;
}

export default function ChatVaultPanel({ chat }: { chat: ChatDetail }) {
  const generating = useChat((state) => state.generation?.id === chat.id);
  const { run, busy } = useAction();
  const [text, setText] = useState('');
  const [matches, setMatches] = useState<VaultRecall[]>();
  const config = chat.vault_config;
  const disabled = busy || generating;
  const save = (fields: Partial<ChatVaultConfig>) => void run(() => useChat.getState().patch(chat.id, { vault_config: fields }));
  return <Collapsible label="长期回忆" icon={<BookMarked size={16} />}>
    <div className="stack vault-settings">
      <Switch label="在对话中召回" checked={config.enabled} disabled={disabled} onChange={(enabled) => save({ enabled })} />
      {config.enabled && <>
        <Switch label="继承该角色历史回忆" checked={config.inherit_character_vault} disabled={disabled}
          onChange={(inherit_character_vault) => save({ inherit_character_vault })} />
        {!config.inherit_character_vault && <p className="muted text-sm">平行世界仅召回此会话保存的回忆。</p>}
        <Button disabled={disabled || !chat.messages.length} onClick={() => void run(async () => {
          const { entries } = await vaultApi.extract(chat.id);
          setMatches(entries.map((entry) => ({ entry, reasons: [], score: 0 })));
        })}><Sparkles />提取回忆</Button>
        <Collapsible label="召回测试与高级设置">
          <div className="stack">
            <Switch label="压缩后自动提取" checked={config.auto_extract_on_compact} disabled={disabled}
              onChange={(auto_extract_on_compact) => save({ auto_extract_on_compact })} />
            <Field label="最多召回条数">{(id) => <Select id={id} label="最多召回条数" value={String(config.max_recall_items)}
              options={Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))}
              onChange={(value) => save({ max_recall_items: Number(value) })} disabled={disabled} />}</Field>
            <Field label="召回 Token 上限">{(id) => <Input key={config.max_recall_tokens} id={id} type="number" min={100} max={2000}
              defaultValue={config.max_recall_tokens} disabled={disabled} onBlur={(event) => {
                if (event.target.validity.valid && event.target.value && event.target.valueAsNumber !== config.max_recall_tokens) {
                  save({ max_recall_tokens: event.target.valueAsNumber });
                }
              }} />}</Field>
            <Field label="测试台词">{(id) => <Textarea id={id} rows={2} maxLength={2000} value={text} onChange={(event) => setText(event.target.value)} />}</Field>
            <Button disabled={disabled || !text.trim()} onClick={() => void run(async () => {
              setMatches((await vaultApi.test(chat.id, text)).matches);
            })}><Search />测试召回</Button>
          </div>
        </Collapsible>
        {matches && <RecallMatches matches={matches} />}
      </>}
    </div>
  </Collapsible>;
}
