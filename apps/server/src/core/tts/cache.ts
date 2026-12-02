import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const maxTtsCacheBytes = 100 * 1024 * 1024;
export function speechCacheKey(providerId: string, model: string, voice: string, speed: number, text: string, instructions = '') {
  return createHash('sha256').update(JSON.stringify([providerId, model, voice, speed, text, instructions])).digest('hex');
}

export function audioCache(dir: string, ceiling = maxTtsCacheBytes) {
  const pending = new Map<string, Promise<Buffer>>();
  function reserve(bytes: number) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const entries = readdirSync(dir).flatMap((name) => {
      if (!/^[0-9a-f]{64}\.(?:mp3|tmp)$/.test(name)) return [];
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (!stat.isFile()) return [];
      if (name.endsWith('.tmp')) {
        rmSync(path, { force: true });
        return [];
      }
      return [{ path, bytes: stat.size, lastUse: Math.max(stat.atimeMs, stat.mtimeMs) }];
    }).sort((a, b) => a.lastUse - b.lastUse);
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    for (const entry of entries) {
      if (total + bytes <= ceiling) break;
      rmSync(entry.path, { force: true });
      total -= entry.bytes;
    }
  }
  return async (key: string, load: () => Promise<Buffer>) => {
    const path = join(dir, key + '.mp3');
    try {
      reserve(0);
      const stat = lstatSync(path);
      if (stat.isFile() && stat.size > 0 && stat.size <= ceiling) {
        const bytes = readFileSync(path);
        const now = new Date();
        utimesSync(path, now, stat.mtime);
        return { bytes, hit: true };
      }
    } catch { /* A missing or unwritable cache does not prevent synthesis. */ }
    let loading = pending.get(key);
    const hit = Boolean(loading);
    if (!loading) {
      loading = load().then((bytes) => {
        if (bytes.length <= ceiling) {
          const temporary = join(dir, key + '.tmp');
          try {
            reserve(bytes.length);
            writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
            renameSync(temporary, path);
          } catch {
            try { rmSync(temporary, { force: true }); } catch { /* Cache may be read-only. */ }
          }
        }
        return bytes;
      }).finally(() => pending.delete(key));
      pending.set(key, loading);
    }
    return { bytes: await loading, hit };
  };
}
