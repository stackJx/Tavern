import { stateEnabled, stripStateBlock } from '@tavern/shared/state-utils';
import type { Character, ChatDetail, Message, VisualConfig } from '@tavern/shared';

export interface PortraitItem { path: string; name: string; hasAlpha?: boolean }
const image = /\.(?:png|jpe?g|webp|gif)$/i;
const safe = (path: string) => image.test(path) && !/[\\:\x00-\x1f]/.test(path)
  && path.split('/').every((part) => part && part !== '..' && part !== '.');

export function portraitOptions(character: Character): PortraitItem[] {
  const pictures = new Map<string, PortraitItem>();
  for (const asset of character.assets) {
    if (!asset.uri.startsWith('embedded://')) continue;
    try {
      const relative = decodeURIComponent(asset.uri.slice('embedded://'.length)).replace(/^\.\//, '');
      if (safe(relative)) {
        const path = character.id + '/' + relative;
        pictures.set(path, { path, name: asset.name || relative.split('/').at(-1)!,
          hasAlpha: typeof asset.has_alpha === 'boolean' ? asset.has_alpha : undefined });
      }
    } catch { /* An invalid resource URI cannot point to local media. */ }
  }
  if (character.avatar_path && !pictures.has(character.avatar_path)) {
    pictures.set(character.avatar_path, { path: character.avatar_path, name: '主头像' });
  }
  return [...pictures.values()];
}

export function portraitFrameClass(mode: VisualConfig['portrait_frame'], item: PortraitItem) {
  if (mode === 'card') return ' vn-portrait-card';
  if (mode === 'soft' || (mode === 'auto' && !item.hasAlpha)) return ' vn-portrait-soft';
  return '';
}

export function chosenPortrait(chat: ChatDetail, stage = false, message?: Message) {
  const visual = chat.visual_config;
  if (!stage && visual.portrait_mode === 'off') return;
  const pictures = portraitOptions(chat.character);
  if (visual.auto_expression) {
    const content = (message ?? chat.messages.findLast(({ role }) => role === 'assistant'))?.content.toLowerCase() ?? '';
    const options = pictures.filter((item) => item.name !== '主头像' && item.name.trim());
    let last: PortraitItem | undefined;
    let position = -1;
    for (const item of options) {
      const match = content.lastIndexOf('[' + item.name.trim().toLowerCase() + ']');
      if (match > position) { position = match; last = item; }
    }
    if (last) return last;
    const words = new Set(content.split(/[^\p{L}\p{N}_-]+/u));
    const recognized = options.find(({ name }) => words.has(name.toLowerCase())
      || (/\p{Script=Han}/u.test(name) && content.includes(name)));
    if (recognized) return recognized;
  }
  const selected = visual.portrait_asset_path;
  if (selected?.startsWith(chat.character.id + '/')) return pictures.find(({ path }) => path === selected) ?? { path: selected, name: '立绘' };
  const avatar = pictures.find(({ path }) => path === chat.character.avatar_path);
  return (stage ? pictures.findLast(({ name }) => /portrait|sprite|立绘/i.test(name)) : undefined) ?? avatar;
}


export function activeSpeaker(chat: ChatDetail, message: Message) {
  return chat.chat_mode === 'group' && message.speaker_character_id ? chat.speakers?.[message.speaker_character_id] : chat.character;
}

export function displayPath(chat: ChatDetail) {
  const config = chat.character.state_config;
  const hideProtocol = stateEnabled(config, null) && config.hide_state_block;
  const group = chat.chat_mode === 'group';
  if (!hideProtocol && !group) return chat.messages;
  return chat.messages.map((message) => {
    const id = message.speaker_character_id;
    const own = group && id ? chat.speakers?.[id]?.state_config : undefined;
    const hide = own ? stateEnabled(own, null) && own.hide_state_block : hideProtocol || (group && Boolean(id));
    return message.role === 'assistant' && hide ? { ...message, content: stripStateBlock(message.content) } : message;
  });
}

const fenceOpening = (line: string) => line.trimStart().match(/^(`{3,}|~{3,})/);

function isIsolatedPunctuation(fragment: string): boolean {
  const compact = fragment.replace(/\s+/g, '');
  return compact.length > 0 && compact.length < 4 && !/[\p{L}\p{N}]/u.test(compact);
}

/** Split narrative markdown into paragraph beats without breaking fenced code blocks. */
export function splitStoryBeats(markdown: string): string[] {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const rawBeats: string[] = [];
  let current: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLength = 0;

  for (const line of normalized.split('\n')) {
    const trimmed = line.trimStart();
    if (fenceChar === null) {
      const match = fenceOpening(line);
      if (match) {
        fenceChar = match[1][0] as '`' | '~';
        fenceLength = match[1].length;
      }
    } else {
      const closing = trimmed.match(/^([`~]+)\s*$/);
      if (closing && closing[1][0] === fenceChar && closing[1].length >= fenceLength) {
        fenceChar = null;
        fenceLength = 0;
      }
    }

    if (fenceChar === null && line.trim() === '') {
      if (current.length > 0) {
        rawBeats.push(current.join('\n').trim());
        current = [];
      }
      continue;
    }

    current.push(line);
  }

  if (current.length > 0) {
    rawBeats.push(current.join('\n').trim());
  }

  const beats: string[] = [];
  for (const part of rawBeats) {
    if (!part) continue;
    if (beats.length > 0 && isIsolatedPunctuation(part)) {
      const compact = part.replace(/\s+/g, '');
      const prev = beats[beats.length - 1];
      const endsWithFence = /(?:^|\n)\s*(?:`{3,}|~{3,})\s*$/.test(prev);
      const isRuleOrMarker = /^(?:[-*_]{3,}|#{1,6})$/.test(compact);
      beats[beats.length - 1] = endsWithFence || isRuleOrMarker ? `${prev}\n\n${part}` : `${prev}${part}`;
      continue;
    }
    beats.push(part);
  }

  return beats;
}
