import { unlink } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Context } from 'hono';
import { nanoid } from 'nanoid';
import { maxEntryBytes, safeAssetPath } from '../core/card-parser/charx.js';
import { validateAvatar } from '../core/card-parser/media.js';
import { localAsset } from './assets.js';
import { ApiError, readUpload } from './http.js';

export async function readAvatar(c: Context) {
  const file = await readUpload(c, maxEntryBytes);
  const bytes = Buffer.from(await file.arrayBuffer());
  try { validateAvatar(bytes, file.name); }
  catch { throw new ApiError(400, 'INVALID_AVATAR', 'Unsupported or invalid avatar image'); }
  return { bytes, filename: `avatar-${nanoid()}${extname(file.name).toLowerCase()}` };
}

export async function removeOwnedAvatar(root: string, id: string, relative: string | null) {
  if (!relative?.startsWith(id + '/')) return;
  const resource = relative.slice(id.length + 1);
  if (!safeAssetPath(resource) || !await localAsset(root, id, resource)) return;
  try { await unlink(join(root, id, resource)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
