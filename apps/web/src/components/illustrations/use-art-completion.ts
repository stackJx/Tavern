import type { ImageJob, ImageJobKind } from '@tavern/shared';
import { useEffect, useRef } from 'react';
import { reportError } from '../../lib/actions';

export function useArtCompletion(
  kind: ImageJobKind,
  id: string | undefined,
  refresh: (alive: () => boolean) => Promise<void>,
) {
  const callback = useRef(refresh);
  callback.current = refresh;
  useEffect(() => {
    let live = true;
    const listener = (event: Event) => {
      const job = (event as CustomEvent<ImageJob>).detail;
      if (job.kind === kind && job.target_id === id) void callback.current(() => live).catch(reportError);
    };
    window.addEventListener('tavern:image-generated', listener);
    return () => {
      live = false;
      window.removeEventListener('tavern:image-generated', listener);
    };
  }, [kind, id]);
}
