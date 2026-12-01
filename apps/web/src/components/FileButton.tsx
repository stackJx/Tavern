import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from './ui/Button';

export function FileButton({ accept, onFile, children, disabled }: { accept: string; onFile: (file: File) => void; children: ReactNode; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <input type="file" ref={ref} accept={accept} hidden onChange={(event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) onFile(file);
    }} />
    <Button disabled={disabled} onClick={() => ref.current?.click()}>{children}</Button>
  </>;
}
