import { extname } from 'node:path';
import { parseCharx } from './charx.js';
import { normalizeCard } from './normalize.js';
import { readPngCard, validatePng } from './png-chunks.js';

export function parseCharacterFile(filename: string, input: Buffer) {
  const extension = extname(filename).toLowerCase();
  if (extension === '.charx') return parseCharx(input);
  if (extension === '.png') {
    validatePng(input);
    return {
      ...normalizeCard(readPngCard(input)),
      assets: new Map([['avatar.png', input]]),
      avatar: 'avatar.png',
    };
  }
  if (extension === '.json') {
    return {
      ...normalizeCard(JSON.parse(input.toString('utf8').replace(/^\uFEFF/, ''))),
      assets: new Map<string, Buffer>(),
      avatar: undefined,
    };
  }
  throw new Error('Unsupported character card extension');
}

export { exportCard } from './normalize.js';
export { solidPng, writePngCard } from './png-chunks.js';
