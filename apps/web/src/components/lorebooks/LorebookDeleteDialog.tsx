import type { LorebookDeleteImpact } from '@tavern/shared';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { lorebooksApi } from '../../api/lorebooks';
import { ConfirmDialog, Skeleton } from '../ui';

export function LorebookDeleteDialog({ book, onClose, onDeleted }: {
  book: { id: string; name: string }; onClose: () => void; onDeleted: () => Promise<void>;
}) {
  const [impact, setImpact] = useState<LorebookDeleteImpact>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void lorebooksApi.deleteImpact(book.id).then((result) => { if (live) setImpact(result); })
      .catch((failure: Error) => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [book.id]);
  return <ConfirmDialog onClose={onClose} disabled={!impact} confirm={{
    title: '删除世界书？', description: `「${book.name}」的条目及图片将被永久删除。`,
    action: async () => {
      await lorebooksApi.remove(book.id);
      await onDeleted();
      toast.success('世界书已删除');
    },
  }}>
    {error ? <p role="alert" className="form-error">{error}</p> : impact ? <div className="stack">
      <p>{impact.entry_count} 条词条 · {impact.bound_character_count} 个绑定角色 · {impact.referenced_background_chat_count} 场会话引用其图片</p>
      {impact.embedded_character_name && <p>内嵌于「{impact.embedded_character_name}」。</p>}
    </div> : <Skeleton lines={2} />}
  </ConfirmDialog>;
}
