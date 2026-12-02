import { stripStateBlock } from './state-text.js';

export interface ExtractedSpeechParts {
  dialogue: string;
  narration: string;
  segments: string[];
  expressionTags: string[];
}

function speechProse(text: string, expressionTags: string[] = []) {
  return stripStateBlock(text)
    .replace(/^[ \t]*(```|~~~)[^\r\n]*\r?\n[\s\S]*?(?:^[ \t]*\1[^\r\n]*|$(?![\s\S]))/gm, '')
    .replace(/!\[[^\]]*\]\([^\n]*?\)/g, '')
    .replace(/\[([^\]]+)\]\([^\n]*?\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\[([\p{L}][\p{L}\p{N}_-]*)\]/gu, (_, tag: string) => {
      expressionTags.push(tag);
      return '';
    });
}

function cleanProse(speech: string) {
  return speech.replace(/^\s{0,3}(?:#{1,6}|>|[-+*]|\d+\.)\s+/gm, '')
    .replace(/(^|\W)_{1,3}(?=\S)|(?<=\S)_{1,3}(?=\W|$)/g, '$1')
    .replace(/[*~`]/g, '').replace(/\s+/g, ' ').trim();
}

export function extractDialogueAndNarration(text: string): ExtractedSpeechParts {
  const expressionTags: string[] = [];
  const segments: string[] = [];
  const prose = speechProse(text, expressionTags);
  const narration = prose.replace(/“([^”]+)”|「([^」]+)」|『([^』]+)』|＂([^＂\n]+)＂|"([^"\n]+)"|‘([^’\n]+)’/g,
    (_, ...groups: Array<string | undefined>) => {
      const segment = cleanProse(groups.slice(0, 6).find(Boolean) ?? '');
      if (segment) segments.push(segment);
      return ' ';
    });
  const dialogue = segments.map((segment, index) => {
    if (index === segments.length - 1 || /[。！？!?…—,.，；;：:]$/.test(segment)) return segment;
    return segment + (/\p{Script=Han}/u.test(segment) ? '。' : '.');
  }).join(' ');
  return { dialogue, narration: cleanProse(narration), segments, expressionTags };
}

export function cleanForSpeech(text: string, mode: 'all' | 'dialogue_only' = 'all') {
  return mode === 'dialogue_only' ? extractDialogueAndNarration(text).dialogue : cleanProse(speechProse(text));
}
