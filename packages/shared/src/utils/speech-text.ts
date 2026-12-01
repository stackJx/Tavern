import { stripStateBlock } from './state-text.js';

export function cleanForSpeech(text: string, mode: 'all' | 'dialogue_only' = 'all') {
  const prose = stripStateBlock(text)
    .replace(/^[ \t]*(```|~~~)[^\r\n]*\r?\n[\s\S]*?(?:^[ \t]*\1[^\r\n]*|$(?![\s\S]))/gm, '')
    .replace(/![[^\]]*\]\([^\n]*?\)/g, '')
    .replace(/\[([^\]]+)\]\([^\n]*?\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '');
  const speech = mode === 'dialogue_only'
    ? Array.from(prose.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"\n]+)"|‘([^’]+)’/g),
      (match) => match.slice(1).find(Boolean) ?? '').join(' ')
    : prose;
  return speech.replace(/^\s{0,3}(?:#{1,6}|>|[-+*]|\d+\.)\s+/gm, '')
    .replace(/(^|\W)_{1,3}(?=\S)|(?<=\S)_{1,3}(?=\W|$)/g, '$1')
    .replace(/[*~`]/g, '').replace(/\s+/g, ' ').trim();
}
