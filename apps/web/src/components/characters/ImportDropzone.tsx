import { CloudUpload, LoaderCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../ui';

export function ImportDropzone({ onImport, busy, stage }: { onImport: (file: File) => void; busy: boolean; stage?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return <div className={'import-zone' + (dragging ? ' is-dragging' : '')}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={(event) => {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer.files[0];
      if (file && !busy) onImport(file);
    }}>
    <div className="import-icon" aria-hidden="true">{busy ? <LoaderCircle size={23} className="animate-spin" /> : <CloudUpload size={24} strokeWidth={1.65} />}</div>
    <div className="import-copy"><strong>{stage ? '拖入角色卡，即刻开聊' : '导入即开聊'}</strong><p>支持 PNG、JSON、CHARX。</p></div>
    <input ref={ref} type="file" accept=".png,.json,.charx" hidden onChange={(event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) onImport(file);
    }} />
    <Button loading={busy} onClick={() => ref.current?.click()}>选择文件</Button>
  </div>;
}
