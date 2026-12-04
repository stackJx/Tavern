import { useSyncExternalStore } from 'react';

type Entry = { subscribe: (notify: () => void) => () => void; getSnapshot: () => boolean };
const cache = new Map<string, Entry>();
const serverEntry: Entry = { subscribe: () => () => {}, getSnapshot: () => false };

function entryFor(query: string): Entry {
  if (typeof matchMedia === 'undefined') return serverEntry;
  let entry = cache.get(query);
  if (entry) return entry;
  const list = matchMedia(query);
  const listeners = new Set<() => void>();
  const onChange = () => listeners.forEach((fn) => fn());
  entry = {
    subscribe(notify) {
      if (listeners.size === 0) list.addEventListener('change', onChange);
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
        if (listeners.size === 0) list.removeEventListener('change', onChange);
      };
    },
    getSnapshot: () => list.matches,
  };
  cache.set(query, entry);
  return entry;
}

export function useMedia(query: string) {
  const entry = entryFor(query);
  return useSyncExternalStore(entry.subscribe, entry.getSnapshot);
}
