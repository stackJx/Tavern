import { useEffect, useRef, useState } from 'react';
import { providersApi } from '../../api/providers';
import type { DiscoveryFields, DiscoveryResult } from '../../api/providers';

export function useDiscovery() {
  const [result, setResult] = useState<DiscoveryResult>();
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const request = useRef(0);

  function reset() {
    request.current++;
    pending.current?.abort();
    setLoading(false);
    setResult(undefined);
  }

  async function run(fields: DiscoveryFields) {
    const current = ++request.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setResult(undefined);
    try {
      const found = await providersApi.discover(fields, controller.signal);
      if (request.current !== current) return;
      setResult(found);
      return found;
    } catch {
      if (request.current === current) setResult({ ok: false, latencyMs: 0, models: [] });
    } finally {
      if (request.current === current) setLoading(false);
    }
  }

  useEffect(() => () => {
    request.current++;
    pending.current?.abort();
  }, []);
  return { result, loading, run, reset };
}
