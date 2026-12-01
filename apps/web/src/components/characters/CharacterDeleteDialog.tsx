import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { charactersApi } from '../../api/characters';
import { useCatalog } from '../../stores/catalog.store';
import { Button, ConfirmDialog, Skeleton, Switch } from '../ui';
import { reportBatchDelete } from '../ui/BatchManagement';
import { characterDeleteOptions, loadCharacterDeleteImpacts } from './character-delete-impact';

type Target = { id: string; name: string };

export function CharacterDeleteDialog({ targets, onClose, onDeleted, batch = false }: {
  targets: Target[]; batch?: boolean; onClose: () => void; onDeleted?: (ids: string[]) => void;
}) {
  const [impacts, setImpacts] = useState<Awaited<ReturnType<typeof loadCharacterDeleteImpacts>>>();
  const [retry, setRetry] = useState(0);
  const [force, setForce] = useState(false);
  const [removeBook, setRemoveBook] = useState(false);
  const refresh = useCatalog((state) => state.refresh);
  useEffect(() => {
    const controller = new AbortController();
    setImpacts(undefined);
    void loadCharacterDeleteImpacts(targets, charactersApi.deleteImpact, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setImpacts(result); })
      .catch(() => { if (!controller.signal.aborted) setImpacts(targets.map((target) => ({ target, missing: false }))); });
    return () => controller.abort();
  }, [targets, retry]);

  const single = targets.length === 1;
  const { disabled, grouped, exclusive } = characterDeleteOptions(impacts ?? [], force);
  const canRetry = impacts?.some((row) => !('impact' in row) && !row.missing);

  return <ConfirmDialog onClose={onClose} disabled={disabled} confirm={{
    title: single ? '删除角色？' : '批量删除角色？',
    description: single ? `「${targets[0].name}」和受影响的资源将被永久删除。` : `将处理选中的 ${targets.length} 个角色。`,
    action: async () => {
      let ids: string[];
      if (single && !batch) {
        await charactersApi.remove(targets[0].id, { force, deleteEmbeddedLorebook: removeBook });
        ids = [targets[0].id];
        toast.success('角色已删除');
      } else {
        const checkedIds = (impacts ?? []).flatMap((row) => 'impact' in row ? [row.target.id] : []);
        const result = await charactersApi.batchDelete({ ids: checkedIds, force, delete_embedded_lorebooks: removeBook });
        ids = result.deleted_ids;
        reportBatchDelete(result);
      }
      await refresh('characters', 'chats', 'lorebooks');
      onDeleted?.(ids);
    },
  }}>
    {!impacts ? <Skeleton lines={3} /> : <div className="stack">
      <div className={single ? 'stack' : 'stack character-delete-impact-list'} role="region" aria-label="角色删除影响"
        tabIndex={single ? undefined : 0}>
        {impacts.map((row) => <div key={row.target.id} className="panel stack break-text">
          {!single && <strong>{row.target.name}</strong>}
          {'impact' in row ? <>
            <p>单聊 {row.impact.solo_chat_count} 场 · 群聊 {row.impact.groups.length} 场</p>
            {!!row.impact.other_user_chat_count && <p className="form-error">其他用户仍有 {row.impact.other_user_chat_count} 场相关会话，无法删除。可先下架该角色。</p>}
            {row.impact.groups.map((group) => <p key={group.id}>{group.title} · {group.will_delete_group ? '2 人群聊将一并解散' : '移出该角色，保留群聊历史'}</p>)}
            {row.impact.exclusive_embedded_lorebook && <p className="muted">专属内嵌世界书「{row.impact.exclusive_embedded_lorebook.name}」</p>}
          </> : <p className="muted">{row.missing ? '角色已不存在，将跳过。' : '暂时无法读取删除影响，将跳过。'}</p>}
        </div>)}
      </div>
      {canRetry && <Button onClick={() => setRetry((n) => n + 1)}>重试读取删除影响</Button>}
      {grouped && <Switch label="移出关联群聊，并解散不足两人的群聊" checked={force} onChange={setForce} />}
      {exclusive && <Switch label="同时删除专属内嵌世界书" checked={removeBook} onChange={setRemoveBook} />}
    </div>}
  </ConfirmDialog>;
}
