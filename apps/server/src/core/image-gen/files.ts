import { copyFileSync, constants, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { nanoid } from 'nanoid';
import type { MessageIllustration } from '@tavern/shared';

export const illustrationFilename = (name: string) => /^[A-Za-z0-9_-]+\.(?:png|jpg|webp|gif)$/.test(name);
const validPath = (relative: string) => /^illustrations\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(?:png|jpg|webp|gif)$/.test(relative);

function checkedPath(root: string, relative: string, create = false) {
  if (!validPath(relative)) throw new Error('Invalid illustration path');
  const dir = join(root, dirname(relative));
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const canonical = realpathSync(root);
  if (realpathSync(dir) !== join(canonical, dirname(relative))) throw new Error('Invalid illustration directory');
  return join(canonical, relative);
}

export function saveIllustration(root: string, chatId: string, id: string, ext: string, bytes: Buffer) {
  const relative = 'illustrations/' + chatId + '/' + id + '.' + ext;
  const file = checkedPath(root, relative, true);
  writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
  return relative;
}

export function removeIllustrationFiles(root: string, paths: readonly string[]) {
  for (const relative of new Set(paths)) {
    try { rmSync(checkedPath(root, relative), { force: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not remove a local illustration');
    }
  }
}

export function cloneIllustration(root: string, art: MessageIllustration, chatId: string, messageId: string) {
  const id = nanoid();
  const asset_path = 'illustrations/' + chatId + '/' + id + extname(art.asset_path);
  const before = checkedPath(root, art.asset_path);
  if (realpathSync(before) !== before || !illustrationFilename(basename(before))) throw new Error('Invalid illustration source');
  copyFileSync(before, checkedPath(root, asset_path, true), constants.COPYFILE_EXCL);
  return { ...art, id, chat_id: chatId, message_id: messageId, asset_path };
}
