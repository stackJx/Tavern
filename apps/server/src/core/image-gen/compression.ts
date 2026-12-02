import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import sharp from 'sharp';

const maxInputBytes = 20 * 1024 * 1024;
const maxPixels = 16 * 1024 * 1024;
const cacheLimit = 128 * 1024 * 1024;
const cacheAge = 14 * 24 * 60 * 60 * 1000;
const pending = new Map<string, Promise<Buffer | undefined>>();
let active = 0;

export function acceptsWebp(accept = '') {
  return accept.split(',').some((part) => {
    const [type, ...params] = part.trim().toLowerCase().split(';');
    if (type.trim() !== 'image/webp') return false;
    const q = params.find((value) => value.trim().startsWith('q='));
    const quality = q === undefined ? 1 : Number(q.trim().slice(2));
    return Number.isFinite(quality) && quality > 0 && quality <= 1;
  });
}

/** Display derivative only: original PNG (including card metadata) is never replaced. */
export async function losslessWebp(bytes: Buffer): Promise<Buffer | undefined> {
  if (bytes.length < 12 || bytes.length > maxInputBytes || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return;
  const input = sharp(bytes, { limitInputPixels: maxPixels, failOn: 'warning' });
  const meta = await input.metadata();
  // Avoid reducing 16-bit precision, changing color-managed images, orientation or animation.
  if (meta.format !== 'png' || meta.depth !== 'uchar' || meta.icc || meta.orientation || (meta.pages ?? 1) > 1) return;
  const result = await input.clone().timeout({ seconds: 5 }).webp({ lossless: true, effort: 4, alphaQuality: 100 }).toBuffer();
  if (result.length >= bytes.length * 0.98) return;
  // Check decoded RGBA rather than trusting a codec option (including fully transparent RGB).
  const before = await input.clone().ensureAlpha().raw().toBuffer();
  const after = await sharp(result, { limitInputPixels: maxPixels }).ensureAlpha().raw().toBuffer();
  if (!before.equals(after)) return;
  return result;
}

async function cacheDirectory(root: string, directory: string) {
  const child = relative(root, directory);
  if (!child || isAbsolute(child) || child === '..' || child.startsWith('..' + sep)) {
    throw new Error('Invalid image cache directory');
  }
  const base = await realpath(root);
  let current = base;
  for (const segment of child.split(sep)) {
    current = join(current, segment);
    await mkdir(current, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(current)).isDirectory() || await realpath(current) !== current) {
      throw new Error('Invalid image cache directory');
    }
  }
  return current;
}

async function prune(directory: string, reserve: number) {
  const entries = await readdir(directory, { withFileTypes: true });
  const rows = await Promise.all(entries.filter((item) => item.isFile() && /^[a-f0-9]{64}\.(webp|skip)$/.test(item.name))
    .map(async (item) => { const path = join(directory, item.name); const info = await stat(path); return { path, size: info.size, time: info.mtimeMs }; }));
  let size = rows.reduce((sum, row) => sum + row.size, 0);
  for (const row of rows.sort((a, b) => a.time - b.time)) {
    if (Date.now() - row.time <= cacheAge && size + reserve <= cacheLimit) continue;
    await unlink(row.path).catch(() => {});
    size -= row.size;
  }
}

/** Cache keyed by source identity/stat signature; bounded concurrency and disk space. Errors fall back to original. */
export async function cachedLosslessWebp(options: {
  source: string; size: number; mtimeMs: number; cacheRoot: string;
  load: () => Promise<Buffer>; cachedOnly?: boolean; trustedRoot?: string;
}): Promise<Buffer | undefined> {
  if (options.size > maxInputBytes || options.size < 12) return;
  // Version plus identity/stat signature invalidates derivatives after source replacement.
  const key = createHash('sha256').update(JSON.stringify(['lossless-v1', options.source, options.size, options.mtimeMs])).digest('hex');
  const configured = resolve(options.cacheRoot);
  const root = resolve(options.trustedRoot ?? dirname(configured));
  try {
    const directory = await cacheDirectory(root, configured);
    const path = join(directory, key + '.webp');
    // Never follow a substituted cache symlink.
    if (await realpath(path).catch(() => '') === path) {
      const info = await stat(path);
      if (info.isFile() && info.size <= maxInputBytes && info.size < options.size) return await readFile(path);
    }
    const skip = join(directory, key + '.skip');
    if (await realpath(skip).catch(() => '') === skip) return;
    if (options.cachedOnly) return;
    const running = pending.get(path);
    if (running) return await running;
    // No unbounded queue: when saturated, serve the original immediately.
    if (active >= 2) return;
    active++;
    const task = (async () => {
      try {
        const bytes = await options.load();
        if (bytes.length !== options.size) return;
        const encoded = await losslessWebp(bytes);
        if (await cacheDirectory(root, configured) !== directory) return;
        await prune(directory, encoded?.length ?? 0);
        if (!encoded) {
          await writeFile(skip, '', { flag: 'wx', mode: 0o600 }).catch(() => {});
          return;
        }
        const temporary = path + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(temporary, encoded, { flag: 'wx', mode: 0o600 });
          await rename(temporary, path);
        } finally { await unlink(temporary).catch(() => {}); }
        return encoded;
      } catch { return; }
      finally { active--; pending.delete(path); }
    })();
    pending.set(path, task);
    return await task;
  } catch { return; }
}
