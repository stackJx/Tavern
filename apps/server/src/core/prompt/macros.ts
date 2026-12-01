import type { Character, Persona, PromptMessage } from '@tavern/shared';

export interface MacroContext {
  character: Character;
  persona?: Persona;
  history: readonly PromptMessage[];
  now?: Date;
  random?: () => number;
  content?: string;
}

export function resolveMacros(text: string, context: MacroContext): string {
  const { character, persona, history, content, now = new Date(), random = Math.random } = context;
  const definitions: Record<string, string | undefined> = {
    char: character.name,
    user: persona?.name ?? 'User',
    persona: persona?.description ?? '',
    description: character.description,
    personality: character.personality,
    scenario: character.scenario,
    system: character.system_prompt,
    lastmessage: history.at(-1)?.content ?? '',
    lastusermessage: history.findLast((message) => message.role === 'user')?.content ?? '',
    lastcharmessage: history.findLast((message) => message.role === 'assistant')?.content ?? '',
    content,
  };
  return text.replace(/\{\{([^{}]+)\}\}/g, (literal, body: string) => {
    const [key, ...options] = body.trim().split('::');
    const name = key.trim().toLowerCase();
    if (name === 'random' && options.length) return options[Math.floor(random() * options.length)].trim();
    if (options.length) return literal;
    if (name === 'time') return now.toLocaleTimeString();
    if (name === 'date') return now.toLocaleDateString();
    if (name === 'weekday') return now.toLocaleDateString(undefined, { weekday: 'long' });
    return Object.hasOwn(definitions, name) ? definitions[name] ?? literal : literal;
  });
}
