import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { BatchDeleteResult } from '@tavern/shared';
import { Button } from './Button';

export function useBatchSelection(available: string[], resetVersion?: number) {
  const [enabled, setEnabled] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const clear = useCallback(() => { setSelected([]); setEnabled(false); }, []);
  useEffect(() => { if (resetVersion) clear(); }, [clear, resetVersion]);
  const ids = selected.filter((id) => available.includes(id));
  const all = available.length > 0 && ids.length === Math.min(100, available.length);
  return {
    enabled, ids, all,
    toggle() { setEnabled(!enabled); setSelected([]); },
    selectAll() { setSelected(all ? [] : available.slice(0, 100)); },
    select(id: string) {
      setSelected((value) => {
        const visible = value.filter((key) => available.includes(key));
        if (visible.includes(id)) return visible.filter((key) => key !== id);
        return visible.length < 100 ? [...visible, id] : visible;
      });
    },
    clear,
  };
}

export function SelectForBatch({ label, selected, onChange }: { label: string; selected: boolean; onChange: () => void }) {
  return <label className="management-check"><input type="checkbox" aria-label={'选择 ' + label} checked={selected} onChange={onChange} /></label>;
}

export function BatchControls({ selection, onDelete }: { selection: ReturnType<typeof useBatchSelection>; onDelete: (ids: string[]) => void }) {
  if (!selection.enabled) return null;
  return <div className="management-controls">
    <Button variant="ghost" onClick={selection.selectAll}>{selection.all ? '取消全选' : '全选'}</Button>
    <Button variant="danger" disabled={!selection.ids.length} onClick={() => onDelete(selection.ids)}>删除所选 ({selection.ids.length})</Button>
  </div>;
}

export function reportBatchDelete(result: BatchDeleteResult) {
  if (result.deleted_ids.length) toast.success(`已删除 ${result.deleted_ids.length} 项`);
  if (result.skipped.length) toast.warning(`跳过 ${result.skipped.length} 项 · ${result.skipped[0].message}`);
}
