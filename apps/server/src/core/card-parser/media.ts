import { extname } from 'node:path';
import { validatePng } from './png-chunks.js';

export const mediaTypes: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
};
export function mediaType(path: string) {
  return mediaTypes[extname(path).toLowerCase()];
}

export function validateAvatar(bytes: Buffer, path: string) {
  const type = mediaType(path);
  if (type === 'image/png') return validatePng(bytes);
  const head = bytes.toString('ascii', 0, 12);
  if (type === 'image/jpeg' && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return;
  if (type === 'image/gif' && /^(GIF87a|GIF89a)/.test(head)) return;
  if (type === 'image/webp' && head.startsWith('RIFF') && head.slice(8) === 'WEBP') return;
  throw new Error('Unsupported or invalid avatar image');
}
