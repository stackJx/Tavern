import { useState } from 'react';
import { cn } from '../lib/cn';
import { assetUrl } from '../api/client';

export function Avatar({ name, path, className, defer = false }: { name: string; path?: string | null; className?: string; defer?: boolean }) {
  const [failed, setFailed] = useState<string>();
  const url = assetUrl(path);
  return <span className={cn('avatar', className)} aria-hidden="true">
    {url && failed !== url ? <img src={url} alt="" loading={defer ? 'lazy' : 'eager'} onError={() => setFailed(url)} /> : Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '·'}
  </span>;
}
