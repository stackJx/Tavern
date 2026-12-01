import { unzipSync } from 'fflate';
import { mediaType, validateAvatar } from './media.js';
import { normalizeCard } from './normalize.js';
import { validateZipPayload, zipDirectory } from './zip-directory.js';

export const maxCharxBytes = 50 * 1024 * 1024;
export const maxEntryBytes = 20 * 1024 * 1024;
const maxEntries = 2048;

export function safeAssetPath(path: string): boolean {
  return path.length > 0 && path.length <= 1024
    && !/[\\:\x00-\x1f\x7f]/.test(path)
    && path.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function zipPath(path: string) {
  const normalized = path.replace(/^\.\//, '').replace(/\/$/, '');
  if (!safeAssetPath(normalized) || normalized.includes('..') || normalized === '__proto__') throw new Error('Unsafe .charx entry path');
  return normalized;
}

export function assetUri(uri: string) {
  if (!uri.startsWith('embedded://')) return;
  try {
    return zipPath(decodeURIComponent(uri.slice('embedded://'.length)));
  } catch {
    return;
  }
}

export function parseCharx(input: Buffer) {
  if (input.length > maxCharxBytes) throw new Error('.charx archive is too large');
  const directory = zipDirectory(input, maxEntries);
  const seen = new Map<string, number>();
  let index = 0;
  let totalBytes = 0;
  const archive = unzipSync(input, {
    filter(entry) {
      const path = zipPath(entry.name);
      const directoryEntry = directory[index++];
      if (!directoryEntry || entry.size !== directoryEntry.size || entry.originalSize !== directoryEntry.originalSize
        || entry.compression !== directoryEntry.compression) throw new Error('Invalid .charx directory entry');
      const bytes = Math.max(entry.originalSize, entry.compression === 0 ? entry.size : 0);
      totalBytes += bytes;
      const uniquePath = path.normalize('NFC').toLowerCase();
      if (seen.has(uniquePath)) throw new Error('Duplicate .charx entry path');
      seen.set(uniquePath, entry.originalSize);
      if (bytes > maxEntryBytes || totalBytes > maxCharxBytes) throw new Error('.charx exceeds the extraction limit');
      const extract = !entry.name.endsWith('/') && (path.toLowerCase() === 'card.json' || Boolean(mediaType(path)));
      if (extract) validateZipPayload(input, directoryEntry);
      return extract;
    },
  });

  const files = new Map<string, Buffer>();
  for (const [name, bytes] of Object.entries(archive)) {
    const path = zipPath(name);
    if (bytes.length !== seen.get(path.normalize('NFC').toLowerCase())) throw new Error('Invalid .charx entry size');
    files.set(path, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  }
  const cardJson = [...files].find(([name]) => name.toLowerCase() === 'card.json')?.[1];
  if (!cardJson) throw new Error('.charx is missing its root card.json');
  const card = normalizeCard(JSON.parse(cardJson.toString('utf8').replace(/^\uFEFF/, '')));
  if (card.character.spec !== 'chara_card_v3') throw new Error('.charx requires a CCv3 character');
  const assetPaths = new Set(card.character.assets.flatMap(({ uri }) => {
    const path = assetUri(uri);
    return path ? [path] : [];
  }));
  const assets = new Map([...files].filter(([path]) => mediaType(path) && (path.startsWith('assets/') || assetPaths.has(path))));
  const icon = card.character.assets.find(({ type, name }) => type === 'icon' && name === 'main');
  const iconPath = icon && assetUri(icon.uri);
  const isImage = (path: string) => {
    const bytes = assets.get(path);
    if (!bytes || !mediaType(path)?.startsWith('image/')) return false;
    try { validateAvatar(bytes, path); return true; }
    catch { return false; }
  };
  const avatar = iconPath && isImage(iconPath) ? iconPath : [...assets.keys()].find(isImage);
  return { ...card, assets, avatar };
}
