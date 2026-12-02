import { mkdir, open, readdir, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { canReadCharacterAsset, isPlayer } from '../core/shield/sanitize.js';
import { safeAssetPath } from '../core/card-parser/charx.js';
import { nanoid } from 'nanoid';
import { artFilename, validArtId } from '../core/image-gen/art-files.js';
import { hasLorebookArt } from '../core/image-gen/world-art.js';
import { illustrationFilename } from '../core/image-gen/files.js';
import { acceptsWebp, cachedLosslessWebp } from '../core/image-gen/compression.js';
import { mediaType, validateAvatar } from '../core/card-parser/media.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, readUpload } from './http.js';

export async function localAsset(assetRoot: string, id: string, resource: string, strict = false) {
  if (!/^[A-Za-z0-9_-]+$/.test(id) || !safeAssetPath(resource) || !mediaType(resource)) return;
  try {
    const root = await realpath(assetRoot);
    const path = await realpath(join(root, id, resource));
    if (strict ? path === join(root, id, resource) : path.startsWith(join(root, id) + sep)) return path;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

export function assetRoutes({ characters, personas, chats, lorebooks, aiCreator }: Repositories, assetRoot: string) {
  async function read(c: Context, root: string, id: string, prefixSegments: number, exists: (resource: string) => boolean, ranges = false) {
    const encodedPath = new URL(c.req.url).pathname.split('/').slice(prefixSegments).join('/');
    let resource: string;
    try { resource = decodeURIComponent(encodedPath); }
    catch { throw new ApiError(400, 'INVALID_ASSET_PATH', 'Invalid asset path'); }
    const privateArt = id === 'lorebooks' || id === 'creator-drafts';
    const path = exists(resource) && await localAsset(root, id, resource, privateArt);
    if (!path) throw new ApiError(404, 'NOT_FOUND', 'Asset not found');
    const file = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new ApiError(404, 'NOT_FOUND', 'Asset not found');
      throw error;
    });
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new ApiError(404, 'NOT_FOUND', 'Asset not found');
      const headers = new Headers({
        'Content-Type': mediaType(resource)!, 'Content-Length': String(info.size),
        'Cache-Control': privateArt ? 'private, no-store' : 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff',
      });
      // Negotiate only a display derivative, after all original asset ownership/path checks.
      // ?original=1 bypasses the derivative for downloads and metadata-sensitive consumers.
      if (!ranges && extname(resource).toLowerCase() === '.png') {
        headers.set('Vary', 'Accept');
        if (c.req.query('original') !== '1' && !c.req.header('range') && acceptsWebp(c.req.header('accept'))) {
          const compressed = await cachedLosslessWebp({
            source: path, size: info.size, mtimeMs: info.mtimeMs,
            trustedRoot: dirname(assetRoot),
            cacheRoot: join(dirname(assetRoot), 'cache', 'image-webp'),
            load: () => file.readFile(), cachedOnly: c.req.method === 'HEAD',
          });
          if (compressed) {
            await file.close();
            headers.set('Content-Type', 'image/webp');
            headers.set('Content-Length', String(compressed.length));
            return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(compressed), { headers });
          }
        }
      }
      const range = ranges && c.req.header('range');
      if (ranges) headers.set('Accept-Ranges', 'bytes');
      const bounds = range ? audioRange(range, info.size) : undefined;
      if (range && !bounds) {
        await file.close();
        headers.set('Content-Range', 'bytes */' + info.size);
        headers.set('Content-Length', '0');
        return new Response(null, { status: 416, headers });
      }
      if (bounds) {
        headers.set('Content-Range', 'bytes ' + bounds.start + '-' + bounds.end + '/' + info.size);
        headers.set('Content-Length', String(bounds.end - bounds.start + 1));
      }
      if (c.req.method === 'HEAD') {
        await file.close();
        return new Response(null, { status: bounds ? 206 : 200, headers });
      }
      const body = Readable.toWeb(file.createReadStream(bounds ?? { start: 0 })) as ReadableStream<Uint8Array>;
      return new Response(body, { status: bounds ? 206 : 200, headers });
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  const image = (name: string) => /^[A-Za-z0-9_-]+\.(?:png|jpe?g|webp|gif)$/i.test(name);
  const backgrounds = join(assetRoot, 'backgrounds');
  const ambience = join(assetRoot, 'ambience');
  return new Hono()
    .get('/ambience', async (c) => {
      const entries = await readdir(ambience, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      return c.json(entries.filter((entry) => entry.isFile() && ambienceFilename(entry.name)).map(({ name }) => ambienceItem(name))
        .sort((a, b) => a.label.localeCompare(b.label)));
    })
    .post('/ambience', async (c) => {
      const file = await readUpload(c, 20 * 1024 * 1024);
      const ext = extname(file.name).toLowerCase();
      const bytes = Buffer.from(await file.arrayBuffer());
      if (!validAmbience(bytes, ext)) throw new ApiError(400, 'INVALID_AMBIENCE', 'Expected MP3, OGG, WAV or M4A audio');
      const stem = Array.from(file.name.slice(0, -ext.length).normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '-')).slice(0, 42).join('') || 'audio';
      const name = stem + '--' + nanoid(10) + ext;
      await mkdir(ambience, { recursive: true, mode: 0o700 });
      if (await realpath(ambience) !== join(await realpath(assetRoot), 'ambience')) throw new ApiError(409, 'INVALID_ASSET_PATH', 'Audio directory is invalid');
      await writeFile(join(ambience, name), bytes, { flag: 'wx', mode: 0o600 });
      return c.json(ambienceItem(name), 201);
    })
    .get('/ambience/:name', (c) => read(c, assetRoot, 'ambience', 4, ambienceFilename, true))
    .delete('/ambience/:name', async (c) => {
      const name = c.req.param('name');
      const path = ambienceFilename(name) && await localAsset(assetRoot, 'ambience', name);
      if (!path || !(await stat(path)).isFile()) throw new ApiError(404, 'NOT_FOUND', 'Audio not found');
      await unlink(join(ambience, name));
      for (const chat of chats.list()) if (chat.visual_config.ambience_path === 'ambience/' + name) {
        chats.update(chat.id, { visual_config: { ...chat.visual_config, ambience_path: null } });
      }
      return c.json({ ok: true });
    })
    .get('/illustrations/:chatId/:name', (c) => {
      const chatId = c.req.param('chatId');
      return read(c, assetRoot, 'illustrations', 4, (resource) =>
        /^[A-Za-z0-9_-]+$/.test(chatId) && illustrationFilename(resource.slice(chatId.length + 1))
        && resource.startsWith(chatId + '/') && chats.illustrations.hasAsset(chatId, 'illustrations/' + resource));
    })
    .get('/backgrounds', async (c) => {
      const list = await readdir(backgrounds, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      return c.json(list.filter((item) => item.isFile() && image(item.name))
        .map(({ name }) => ({ name, path: 'backgrounds/' + name })).sort((a, b) => a.name.localeCompare(b.name)));
    })
    .post('/backgrounds', async (c) => {
      const file = await readUpload(c, 5 * 1024 * 1024);
      const bytes = Buffer.from(await file.arrayBuffer());
      try { validateAvatar(bytes, file.name); }
      catch { throw new ApiError(400, 'INVALID_BACKGROUND', 'Expected a PNG, JPG, WebP or GIF image'); }
      await mkdir(backgrounds, { recursive: true, mode: 0o700 });
      const root = await realpath(assetRoot);
      if (await realpath(backgrounds) !== join(root, 'backgrounds')) throw new ApiError(409, 'INVALID_BACKGROUND_PATH', 'Background directory is invalid');
      const name = nanoid() + extname(file.name).toLowerCase();
      await writeFile(join(backgrounds, name), bytes, { flag: 'wx', mode: 0o600 });
      return c.json({ name, path: 'backgrounds/' + name }, 201);
    })
    .get('/backgrounds/:name', (c) => read(c, assetRoot, 'backgrounds', 4, image))
    .delete('/backgrounds/:name', async (c) => {
      const name = c.req.param('name');
      const path = image(name) && await localAsset(assetRoot, 'backgrounds', name);
      if (!path || !(await stat(path)).isFile()) throw new ApiError(404, 'NOT_FOUND', 'Background not found');
      await unlink(join(backgrounds, name));
      for (const chat of chats.list()) if (chat.visual_config.background_path === 'backgrounds/' + name) {
        chats.update(chat.id, { visual_config: { ...chat.visual_config, background_path: null } });
      }
      return c.json({ ok: true });
    })
    .get('/personas/:personaId/*', (c) => {
      const id = c.req.param('personaId');
      return read(c, join(assetRoot, 'personas'), id, 5, (resource) =>
        personas.get(id)?.avatar_path === `personas/${id}/${resource}`);
    })
    .get('/lorebooks/:lorebookId/:name', (c) => {
      const { lorebookId, name } = c.req.param();
      if (isPlayer()) throw new ApiError(403, 'FORBIDDEN', 'Administrator access required');
      return read(c, assetRoot, 'lorebooks', 4, (resource) => validArtId(lorebookId) && artFilename(name)
        && resource === lorebookId + '/' + name && hasLorebookArt(lorebooks.detail(lorebookId), 'lorebooks/' + resource));
    })
    .get('/creator-drafts/:sessionId/:name', (c) => {
      const { sessionId, name } = c.req.param();
      if (isPlayer()) throw new ApiError(403, 'FORBIDDEN', 'Administrator access required');
      return read(c, assetRoot, 'creator-drafts', 4, (resource) => validArtId(sessionId) && artFilename(name)
        && resource === sessionId + '/' + name && aiCreator.get(sessionId)?.draft_art_path === 'creator-drafts/' + resource);
    })
    .get('/:characterId/*', (c) => {
      const id = c.req.param('characterId');
      return read(c, assetRoot, id, 4, (resource) => {
        const card = characters.get(id);
        return Boolean(card && (!isPlayer() || canReadCharacterAsset(card, resource)));
      });
    });
}


export const ambienceFilename = (name: string) => /^[\p{L}\p{N}_-]+\.(mp3|ogg|wav|m4a)$/ui.test(name);
const ambienceItem = (name: string) => ({ name, path: 'ambience/' + name, label: name.replace(/--[A-Za-z0-9_-]{10}\.[^.]+$/, '') });

function validAmbience(bytes: Buffer, ext: string) {
  if (bytes.length < 12) return false;
  const head = bytes.toString('ascii', 0, 12);
  if (ext === '.mp3') return head.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224);
  if (ext === '.ogg') return head.startsWith('OggS');
  if (ext === '.wav') return head.startsWith('RIFF') && head.slice(8) === 'WAVE';
  return ext === '.m4a' && head.slice(4, 8) === 'ftyp';
}

export function audioRange(input: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(input.trim());
  if (!match || !(match[1] || match[2]) || !size) return;
  const first = match[1] ? Number(match[1]) : undefined;
  const last = match[2] ? Number(match[2]) : undefined;
  if ((first !== undefined && !Number.isSafeInteger(first)) || (last !== undefined && !Number.isSafeInteger(last))) return;
  if (first === undefined) return last ? { start: Math.max(0, size - last), end: size - 1 } : undefined;
  if (first >= size || (last !== undefined && last < first)) return;
  return { start: first, end: Math.min(last ?? size - 1, size - 1) };
}
