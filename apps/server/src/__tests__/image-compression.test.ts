import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import sharp from 'sharp';
import { acceptsWebp, cachedLosslessWebp, losslessWebp } from '../core/image-gen/compression.js';

const directories: string[] = [];
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });
const png = () => sharp({ create: { width: 128, height: 128, channels: 4, background: { r: 40, g: 80, b: 120, alpha: 0.5 } } }).png({ compressionLevel: 0 }).toBuffer();

test.each(['image/webp', 'image/avif,image/webp,*/*;q=0.8', 'IMAGE/WEBP; q=0.5'])('accepts explicit WebP: %s', (value) => {
  expect(acceptsWebp(value)).toBe(true);
});
test.each(['', '*/*', 'image/*', 'image/webp;q=0', 'image/webp;q=bad', 'image/webp;q=2'])('does not assume WebP support: %s', (value) => {
  expect(acceptsWebp(value)).toBe(false);
});
test('compresses PNG without changing any decoded RGBA pixels or original bytes', async () => {
  const bytes = await png(); const copy = Buffer.from(bytes);
  const result = await losslessWebp(bytes);
  expect(result).toBeDefined(); expect(result!.length).toBeLessThan(bytes.length);
  const before = await sharp(bytes).ensureAlpha().raw().toBuffer();
  const after = await sharp(result!).ensureAlpha().raw().toBuffer();
  expect(after.equals(before)).toBe(true); expect(bytes.equals(copy)).toBe(true);
});
test('does not transcode other formats or already optimized tiny images', async () => {
  const webp = await sharp(await png()).webp({ lossless: true }).toBuffer();
  expect(await losslessWebp(webp)).toBeUndefined();
  expect(await losslessWebp(Buffer.from('invalid'))).toBeUndefined();
});
test('cache avoids encoding on subsequent reads and invalidates changed source signature', async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), 'tavern-image-cache-')); directories.push(cacheRoot);
  const bytes = await png(); const load = vi.fn(async () => bytes);
  const options = { source: '/fixture/original.png', size: bytes.length, mtimeMs: 1, cacheRoot, load };
  const first = await cachedLosslessWebp(options);expect(first).toBeDefined();
  const second = await cachedLosslessWebp(options);expect(second!.equals(first!)).toBe(true);expect(load).toHaveBeenCalledTimes(1);
  await cachedLosslessWebp({ ...options, mtimeMs: 2 });expect(load).toHaveBeenCalledTimes(2);
  const files = await readdir(cacheRoot);expect(files.filter((name) => name.endsWith('.webp'))).toHaveLength(2);
  expect((await readFile(join(cacheRoot, files[0]))).length).toBeLessThan(bytes.length);
});
test('HEAD cache-only requests never load/encode a missing derivative', async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), 'tavern-image-head-'));directories.push(cacheRoot);
  const load = vi.fn(png);
  expect(await cachedLosslessWebp({ source: '/fixture.png', size: 5000, mtimeMs: 1, cacheRoot, load, cachedOnly: true })).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
});

test('accepts an alias above the trusted root and rejects links within the controlled cache path', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'tavern-image-link-')); directories.push(fixture);
  await mkdir(join(fixture, 'data'));
  await mkdir(join(fixture, 'outside'));
  await symlink(join(fixture, 'data'), join(fixture, 'alias'), 'dir');
  const root = join(fixture, 'alias');
  const cacheRoot = join(root, 'cache', 'image-webp');
  const bytes = await png();
  const load = vi.fn(async () => bytes);
  const options = { source: '/fixture.png', size: bytes.length, mtimeMs: 1, trustedRoot: root, cacheRoot, load };
  expect(await cachedLosslessWebp(options)).toBeDefined();
  expect(await cachedLosslessWebp(options)).toBeDefined();
  expect(load).toHaveBeenCalledTimes(1);
  await rm(cacheRoot, { recursive: true });
  await symlink(join(fixture, 'outside'), cacheRoot, 'dir');
  expect(await cachedLosslessWebp(options)).toBeUndefined();
  await rm(join(root, 'cache'), { recursive: true });
  await symlink(join(fixture, 'outside'), join(root, 'cache'), 'dir');
  expect(await cachedLosslessWebp(options)).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(1);
  expect(await readdir(join(fixture, 'outside'))).toEqual([]);
});
test('corrupt images and loader errors safely fall back to original', async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), 'tavern-image-error-'));directories.push(cacheRoot);
  const corrupt = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(20)]);
  expect(await cachedLosslessWebp({ source: '/corrupt.png', size: corrupt.length, mtimeMs: 1, cacheRoot, load: async () => corrupt })).toBeUndefined();
  expect(await cachedLosslessWebp({ source: '/error.png', size: 1024, mtimeMs: 1, cacheRoot, load: async () => { throw new Error('fixture'); } })).toBeUndefined();
});
