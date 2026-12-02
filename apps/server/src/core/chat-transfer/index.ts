import { parseSceneCueMeta } from '@tavern/shared';
import type { ChatDetail, Message, Role } from '@tavern/shared';

export interface ImportedTurn {
  role: Role;
  content: string;
  swipes: string[];
  active_swipe_index: number;
  created_at?: string;
  metadata: Record<string, unknown>;
}

function parseObject(line: string, index: number): Record<string, unknown> {
  try {
    const data = JSON.parse(line);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* associate a malformed line with its index */ }
  throw new Error('Invalid JSONL object on line ' + index);
}

function importedDate(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return;
  const legacy = typeof value === 'string' && /^(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m\s*(\d{1,2})s(?:\s*(\d{1,3})ms)?/i.exec(value);
  const date = legacy
    ? new Date(Number(legacy[1]), Number(legacy[2]) - 1, Number(legacy[3]), Number(legacy[4]), Number(legacy[5]), Number(legacy[6]), Number(legacy[7] ?? 0))
    : new Date(value);
  return Number.isNaN(date.valueOf()) ? undefined : date.toISOString();
}

export function parseSillyTavernChat(text: string) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const turns: ImportedTurn[] = [];
  let title: string | undefined;
  let started = false;
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const row = parseObject(line, index + 1);
    if (!started && typeof row.mes !== 'string') {
      const meta = row.chat_metadata;
      const name = meta && typeof meta === 'object' && !Array.isArray(meta) ? (meta as Record<string, unknown>).title : undefined;
      const candidate = [name, row.chat_name, row.character_name].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
      title = candidate?.trim().slice(0, 300);
      started = true;
      continue;
    }
    started = true;
    if (typeof row.mes !== 'string') throw new Error('Missing message text on line ' + (index + 1));
    if (Array.isArray(row.swipes) && row.swipes.some((item) => typeof item !== 'string')) {
      throw new Error('Invalid Swipe text on line ' + (index + 1));
    }
    const swipes: string[] = Array.isArray(row.swipes) && row.swipes.length ? row.swipes : [row.mes];
    const selected = typeof row.swipe_id === 'number' && Number.isInteger(row.swipe_id) ? row.swipe_id : 0;
    const active_swipe_index = Math.min(swipes.length - 1, Math.max(0, selected));
    turns.push({
      role: row.is_system === true ? 'system' : row.is_user === true ? 'user' : 'assistant',
      content: swipes[active_swipe_index], swipes, active_swipe_index, created_at: importedDate(row.send_date),
      metadata: typeof row.name === 'string' && row.name.trim() ? { speaker: row.name.trim().slice(0, 300) } : {},
    });
  }
  if (!turns.length) throw new Error('The import has no messages');
  return { title, turns };
}

function stripReasoning(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripReasoning);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key.toLowerCase() !== 'reasoning' && key.toLowerCase() !== 'reasoning_content')
    .map(([key, child]) => [key, stripReasoning(child)]));
}

export function exportChat(detail: ChatDetail, nodes: Message[], format: 'markdown' | 'txt' | 'json') {
  if (format === 'json') {
    const { messages, provider: _provider, regex_scripts: _regex, ...chat } = detail;
    return stripReasoning({
      version: 1, chat, messages: nodes, activePath: messages.map(({ id }) => id),
    });
  }
  const markdown = format === 'markdown';
  const escape = (value: string) => markdown ? value.replace(/[\\*`_<>#\[\]]/g, '\\$&').replace(/[\r\n]+/g, ' ') : value;
  const persona = detail.persona?.name ?? 'User';
  const title = markdown ? '# ' + escape(detail.title) : detail.title;
  const header = `${title}\n\n角色：${escape(detail.character.name)}\n人设：${escape(persona)}`;
  const story = detail.messages.map((message) => {
    const cue = message.role === 'system' && parseSceneCueMeta(message.metadata);
    if (cue) {
      const title = '✦ ' + escape(cue.label) + ' · ' + escape(cue.summary);
      return markdown ? '---\n\n*' + title + '*\n\n---' : '--- ' + title + ' ---';
    }
    const defaultSpeaker = message.role === 'assistant' ? detail.character.name : message.role === 'user' ? persona : '系统';
    const speaker = escape(typeof message.metadata.speaker === 'string' ? message.metadata.speaker : defaultSpeaker) + '：';
    return `${markdown ? '**' + speaker + '**' : speaker}\n${message.content}`;
  });
  return [header, ...story, ''].join('\n\n');
}
