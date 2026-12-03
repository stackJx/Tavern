import { stripStateBlock } from '@tavern/shared';
import type { PromptMessage } from '@tavern/shared';

interface ClichéPattern {
  label: string;
  regex: RegExp;
  lang: 'zh' | 'en';
}

const CLICHE_PATTERNS: readonly ClichéPattern[] = [
  { label: '不是…而是…', regex: /(?:不是|不仅仅是?)[^。！？\n]{1,18}[，,]?而是/g, lang: 'zh' },
  { label: '与其说…不如说…', regex: /与其说[^。！？\n]{1,16}[，,]?不如说/g, lang: 'zh' },
  { label: '空气仿佛凝固', regex: /空气仿佛凝固|空气瞬间安静/g, lang: 'zh' },
  { label: '嘴角勾起', regex: /嘴角勾起|唇角微勾|勾起一抹/g, lang: 'zh' },
  { label: '眸色/眼底套话', regex: /眸色一沉|眼底闪过|眼神微暗|漆黑的眸子/g, lang: 'zh' },
  { label: '声音低了几分', regex: /声音低了?半|声线微沉|嗓音低沉/g, lang: 'zh' },
  { label: '眼皮都没抬', regex: /眼皮都没抬|头也没抬/g, lang: 'zh' },
  { label: '指节/喉结套话', regex: /指节泛白|喉结滚动|骨节分明/g, lang: 'zh' },
  { label: '带着几分/话音未落', regex: /带着几分|话音未落/g, lang: 'zh' },
  { label: 'not X, but Y', regex: /\bnot\s+[^.!?\n]{1,30},\s*but\b/gi, lang: 'en' },
  { label: 'a dance of', regex: /\ba\s+dance\s+of\b/gi, lang: 'en' },
  { label: 'testament to', regex: /\btestament\s+to\b/gi, lang: 'en' },
  { label: 'tapestry', regex: /\btapestry\b/gi, lang: 'en' },
  { label: 'shiver down', regex: /\bshivers?\s+down\b/gi, lang: 'en' },
  { label: 'palpable', regex: /\bpalpable\b/gi, lang: 'en' },
];

const ZH_STOP_MOTIFS = new Set([
  '了一下', '了一口', '了起来', '的时候', '自己的', '有什么', '没有说', '不知道', '怎么会', '看起来',
  '开口说', '轻声说', '低声说', '摇摇头', '点点头', '看着你', '看了一眼', '顿了顿', '沉默了',
  '什么', '没有', '不是', '只是', '就是', '还是', '已经', '现在', '这里', '那里', '这样', '那样',
  '觉得', '突然', '然后', '因为', '所以', '不过', '如果', '一个', '一样', '有些', '好像', '仿佛',
]);

const EN_STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'not', 'but', 'you', 'your', 'are', 'was',
  'were', 'his', 'her', 'she', 'him', 'they', 'their', 'there', 'what', 'when', 'just', 'like', 'into',
  'onto', 'over', 'back', 'then', 'only', 'very', 'more', 'some', 'about', 'could', 'would', 'should',
]);

function cleanSanitizedPhrase(raw: string): string {
  return raw.replace(/[\r\n\t\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function endsWithQuestion(text: string): boolean {
  const trimmed = text.replace(/[\s”’」』"'*）)]+$/g, '');
  return trimmed.endsWith('？') || trimmed.endsWith('?');
}

function extractOpeningPrefix(text: string, names: readonly string[]): string {
  let stripped = text.trim().replace(/^[“「『"'*（(\s]+/, '');
  for (const name of names) {
    if (name && stripped.startsWith(name)) {
      stripped = stripped.slice(name.length).replace(/^[:：\s]+/, '');
    }
  }
  const normalized = stripped.replace(/[\s，。！？,.!?“”「」『』"'*]+/g, '');
  return Array.from(normalized).slice(0, 4).join('');
}

function findRepeatedZhMotifs(recent: readonly string[], ignoreNames: readonly string[]): string[] {
  if (recent.length < 2) return [];
  const lowerIgnores = ignoreNames.map((item) => item.trim()).filter((item) => item.length >= 2);
  const turnMaps = recent.map((turn) => {
    const found = new Set<string>();
    const clean = turn.replace(/[^\p{Script=Han}\s]/gu, ' ');
    for (const chunk of clean.split(/\s+/)) {
      const chars = Array.from(chunk);
      if (chars.length < 2) continue;
      for (let len = 2; len <= 4; len++) {
        for (let i = 0; i <= chars.length - len; i++) {
          const gram = chars.slice(i, i + len).join('');
          if (ZH_STOP_MOTIFS.has(gram)) continue;
          if (/^[的是了着过这那和与及并而却就才把被让将向在从]|^[是这那不]$|[的是了这那不]$/.test(gram)) continue;
          if (lowerIgnores.some((name) => name.includes(gram) || gram.includes(name))) continue;
          if (/^(.)\1+$/.test(gram)) continue;
          found.add(gram);
        }
      }
    }
    return found;
  });

  const counts = new Map<string, number>();
  for (const set of turnMaps) {
    for (const gram of set) {
      counts.set(gram, (counts.get(gram) ?? 0) + 1);
    }
  }

  const candidates = [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]));

  const picked: string[] = [];
  for (const [gram] of candidates) {
    if (picked.some((existing) => existing.includes(gram) || gram.includes(existing))) continue;
    picked.push(gram);
    if (picked.length >= 3) break;
  }
  return picked;
}

function findRepeatedEnMotifs(recent: readonly string[], ignoreNames: readonly string[]): string[] {
  if (recent.length < 2) return [];
  const ignored = new Set(ignoreNames.map((name) => name.trim().toLowerCase()).filter(Boolean));
  const counts = new Map<string, number>();
  for (const turn of recent) {
    const words = turn.toLowerCase().match(/[a-z]{3,}/g) ?? [];
    const bigrams = new Set<string>();
    for (let i = 0; i < words.length - 1; i++) {
      const a = words[i];
      const b = words[i + 1];
      if (EN_STOP_WORDS.has(a) || EN_STOP_WORDS.has(b) || ignored.has(a) || ignored.has(b)) continue;
      bigrams.add(`${a} ${b}`);
    }
    for (const bigram of bigrams) {
      counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([bigram]) => bigram);
}

/** Build a compact Prompt-level DRY reminder only when recent assistant turns show actual repetition or custom avoid_phrases exist. */
export function buildAntiRepetitionNote(input: {
  history: readonly PromptMessage[];
  avoidPhrases?: readonly string[];
  language?: 'zh' | 'en';
  ignoreNames?: readonly string[];
}): string | undefined {
  const language = input.language ?? 'zh';
  const ignoreNames = (input.ignoreNames ?? []).map((name) => name.trim()).filter(Boolean);
  const recent = input.history
    .filter((message) => message.role === 'assistant')
    .slice(-4)
    .map((message) => stripStateBlock(message.content).trim())
    .filter(Boolean);

  const avoid: string[] = [];
  const seenAvoid = new Set<string>();
  for (const raw of input.avoidPhrases ?? []) {
    const cleaned = cleanSanitizedPhrase(raw);
    if (cleaned && !seenAvoid.has(cleaned)) {
      seenAvoid.add(cleaned);
      avoid.push(cleaned);
      if (avoid.length >= 20) break;
    }
  }

  const repeatedCliches: string[] = [];
  for (const pattern of CLICHE_PATTERNS) {
    if (pattern.lang !== language) continue;
    let totalHits = 0;
    let turnsHit = 0;
    for (const turn of recent) {
      const matches = turn.match(pattern.regex);
      if (matches?.length) {
        turnsHit++;
        totalHits += matches.length;
      }
    }
    const latestHits = recent.at(-1)?.match(pattern.regex)?.length ?? 0;
    if (turnsHit >= 2 || latestHits >= 2 || totalHits >= 3) {
      repeatedCliches.push(pattern.label);
      if (repeatedCliches.length >= 3) break;
    }
  }

  const repeatedMotifs = language === 'zh'
    ? findRepeatedZhMotifs(recent, ignoreNames)
    : findRepeatedEnMotifs(recent, ignoreNames);

  const questionStreak = recent.length >= 2 && recent.slice(-2).every(endsWithQuestion);
  const openingPrefixes = recent.slice(-2).map((turn) => extractOpeningPrefix(turn, ignoreNames));
  const repeatedOpening = openingPrefixes.length === 2
    && openingPrefixes[0].length >= 3
    && openingPrefixes[0] === openingPrefixes[1];

  const hasDetection = repeatedCliches.length > 0 || repeatedMotifs.length > 0 || questionStreak || repeatedOpening;
  if (!hasDetection && avoid.length === 0) {
    return undefined;
  }

  const quoted = (items: readonly string[]) => items.map((item) => (language === 'zh' ? `「${item}」` : `"${item}"`)).join('、');

  if (language === 'zh') {
    const cues: string[] = [];
    const repeatedItems = [...new Set([...repeatedCliches, ...repeatedMotifs])].slice(0, 4);
    if (repeatedItems.length) {
      cues.push(`前几轮已反复出现${quoted(repeatedItems)}`);
    }
    if (questionStreak) {
      cues.push('近两轮都以反问收尾');
    }
    if (repeatedOpening) {
      cues.push(`句首重复「${openingPrefixes[0]}」`);
    }
    if (avoid.length) {
      cues.push(`避开自定禁用表达${quoted(avoid.slice(0, 8))}`);
    }
    const action = questionStreak
      ? '本轮换用直接陈述或自然停顿收尾，别再套用重复动作或反问。'
      : '本轮换用更口语、新鲜的表达方式。';
    const note = `【防复读】${cues.join('，')}；${action}`;
    return note.length > 160 ? note.slice(0, 159) + '…' : note;
  }

  const enCues: string[] = [];
  const repeatedItems = [...new Set([...repeatedCliches, ...repeatedMotifs])].slice(0, 4);
  if (repeatedItems.length) {
    enCues.push(`recent turns repeated ${repeatedItems.map((item) => `"${item}"`).join(', ')}`);
  }
  if (questionStreak) {
    enCues.push('last turns both ended with questions');
  }
  if (repeatedOpening) {
    enCues.push(`repeated opening "${openingPrefixes[0]}"`);
  }
  if (avoid.length) {
    enCues.push(`avoid custom phrases: ${avoid.slice(0, 8).map((item) => `"${item}"`).join(', ')}`);
  }
  const enAction = questionStreak
    ? 'use fresh spoken phrasing and end with a grounded statement or quiet beat instead of a question.'
    : 'use fresh phrasing and vary sentence structure.';
  const note = `[Anti-Repetition] ${enCues.join('; ')}; ${enAction}`;
  return note.length > 220 ? note.slice(0, 219) + '…' : note;
}
