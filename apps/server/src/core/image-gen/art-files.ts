import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { nanoid } from 'nanoid';
import type { CharacterArtTarget, WorldArtTarget } from '@tavern/shared';
import type { Repositories } from '../../db/repositories/index.js';
import { safeAssetPath } from '../card-parser/charx.js';
import { validateAvatar } from '../card-parser/media.js';
import { cloudScope } from '../cloud/scope.js';

export const validArtId = (value: string) => /^[A-Za-z0-9_-]+$/.test(value);
export const artFilename = (value: string) => /^[A-Za-z0-9_-]+\.(?:png|jpe?g|webp|gif)$/i.test(value);

function checkedPath(root: string, parts: string[], create = false, directory = false) {
  if (!safeAssetPath(parts.join('/'))) throw new Error('Invalid art path');
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 });
  let path = realpathSync(root);
  for (const part of directory ? parts : parts.slice(0, -1)) {
    path = join(path, part);
    if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 });
    if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) throw new Error('Invalid art directory');
  }
  return directory ? path : join(path, parts.at(-1)!);
}

function save(root: string, parts: string[], ext: string, bytes: Buffer) {
  const filename = parts.at(-1) + '.' + ext;
  if (!artFilename(filename)) throw new Error('Invalid image extension');
  const relative = [...parts.slice(0, -1), filename];
  validateAvatar(bytes, filename);
  writeFileSync(checkedPath(root, relative, true), bytes, { mode: 0o600, flag: 'wx' });
  return relative.join('/');
}

function remove(root: string, relative: string, directory = false) {
  try {
    const path = checkedPath(root, relative.split('/'), false, directory);
    rmSync(path, { force: true, recursive: directory });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not remove a local art asset');
  }
}

function id(value: string) {
  if (!validArtId(value)) throw new Error('Invalid art owner');
  return value;
}

export function saveCharacterArtFile(root: string, characterId: string, target: CharacterArtTarget, ext: string, bytes: Buffer, expressionName = '') {
  const parts = [id(characterId)];
  if (target === 'avatar') parts.push('avatar-ai-' + nanoid());
  if (target === 'portrait') parts.push('assets', 'portraits', 'portrait-' + nanoid());
  if (target === 'expression') {
    const slug = expressionName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'expression';
    parts.push('assets', 'emotions', slug + '-' + nanoid());
  }
  return save(root, parts, ext, bytes);
}

export function removeCharacterRelativeAsset(root: string, characterId: string, relative: string) {
  remove(root, id(characterId) + '/' + relative);
}

export function saveLorebookArt(root: string, lorebookId: string, kind: WorldArtTarget, ext: string, bytes: Buffer, entryId?: string) {
  const name = kind === 'entry' ? 'entry-' + id(entryId ?? '') : kind;
  return save(root, ['lorebooks', id(lorebookId), name + '-' + nanoid()], ext, bytes);
}

export function removeLorebookArtFiles(root: string, paths: readonly string[]) {
  for (const path of new Set(paths)) {
    if (/^lorebooks\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(png|jpe?g|webp|gif)$/i.test(path)) remove(root, path);
  }
}

export function removeLorebookDir(root: string, lorebookId: string) {
  remove(root, 'lorebooks/' + id(lorebookId), true);
}

export function saveCreatorDraftArt(root: string, sessionId: string, ext: string, bytes: Buffer) {
  return save(root, ['creator-drafts', id(sessionId), 'art-' + nanoid()], ext, bytes);
}

export function removeCreatorDraftDir(root: string, sessionId: string) {
  remove(root, 'creator-drafts/' + id(sessionId), true);
}

export function removeCreatorDraftArtFile(root: string, path: string) {
  if (/^creator-drafts\/[A-Za-z0-9_-]+\/art-[A-Za-z0-9_-]+\.(png|jpe?g|webp|gif)$/i.test(path)) remove(root, path);
}

function readArt(root: string, relative: string, category: 'creator-drafts' | 'lorebooks') {
  const parts = relative.split('/');
  if (parts.length !== 3 || parts[0] !== category || !validArtId(parts[1]) || !artFilename(parts[2])) throw new Error('Invalid art source');
  const path = checkedPath(root, parts);
  if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw new Error('Invalid art source');
  return { ext: extname(path).slice(1).toLowerCase(), bytes: readFileSync(path) };
}

export function copyCreatorArtToCharacter(root: string, source: string, characterId: string) {
  const { ext, bytes } = readArt(root, source, 'creator-drafts');
  return saveCharacterArtFile(root, characterId, 'avatar', ext, bytes);
}

export function copyCreatorArtToLorebook(root: string, source: string, lorebookId: string) {
  const { ext, bytes } = readArt(root, source, 'creator-drafts');
  return saveLorebookArt(root, lorebookId, 'cover', ext, bytes);
}

export function promoteLorebookArtToBackground(root: string, source: string) {
  const { ext, bytes } = readArt(root, source, 'lorebooks');
  const path = save(root, ['backgrounds', nanoid()], ext, bytes);
  return { name: path.split('/')[1], path };
}

export function clearDanglingVisualPaths(repos: Repositories, removed: readonly string[]) {
  if (!removed.length) return;
  const matches = (path: string | null) => path && removed.some((entry) => entry.endsWith('/') ? path.startsWith(entry) : path === entry);
  // Asset cleanup is global even when the initiating request belongs to one signed-in account.
  cloudScope.exit(() => {
    for (const { id: chatId, visual_config: visual } of repos.chats.list()) {
      const background_path = matches(visual.background_path) ? null : visual.background_path;
      const portrait_asset_path = matches(visual.portrait_asset_path) ? null : visual.portrait_asset_path;
      if (background_path !== visual.background_path || portrait_asset_path !== visual.portrait_asset_path) {
        repos.chats.update(chatId, { visual_config: { ...visual, background_path, portrait_asset_path } });
      }
    }
  });
}
