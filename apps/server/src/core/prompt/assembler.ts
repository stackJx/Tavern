import { tokenCounter } from '@tavern/shared';
import type {
  Character, Chat, ChatMemory, InspectedMessage, LorePosition, LorebookWithEntries, Persona, Preset,
  PromptMessage, PromptPreview, PromptSource, ProviderModelInfo, RegexScript, TokenCounter,
} from '@tavern/shared';
import { labelGroupHistory } from '../group-chat/index.js';
import { runRegex } from '../regex/runner.js';
import { matchLorebooks } from '../lorebook/index.js';
import { resolveMacros } from './macros.js';
import type { MacroContext } from './macros.js';

interface AssemblyInput {
  character: Character;
  persona?: Persona;
  preset: Preset;
  chat: Pick<Chat, 'author_note' | 'author_note_depth' | 'author_note_role'> & Partial<Pick<Chat, 'memory_config'>>;
  memory?: ChatMemory | null;
  stateContext?: string;
  secrecy?: string;
  vault?: { content: string; trace: NonNullable<PromptPreview['vaultRecall']> };
  group?: { cast: string; speakerNames: (string | undefined)[] };
  coveredIndex?: number;
  history: readonly PromptMessage[];
  lorebooks: readonly LorebookWithEntries[];
  pacingDirective?: string;
  directorNote?: string;
  extraLoreText?: string;
  counter?: TokenCounter;
  modelInfo?: ProviderModelInfo;
  now?: Date;
  random?: () => number;
}

const loreSlots = {
  lore_top: 'top', lore_before_char: 'before_char', lore_after_char: 'after_char', lore_bottom: 'bottom',
} as const satisfies Partial<Record<PromptSource, LorePosition>>;

const MAX_EXAMPLE_TURNS = 12;
const MAX_EXAMPLE_TOKENS = 1500;

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Parse SillyTavern-style `<START>` / `user:` / `char:` example dialogue into real multi-turn Few-Shot messages. */
export function parseExampleDialogue(
  raw: string,
  charName: string,
  userName: string,
  counter: TokenCounter = tokenCounter,
): { role: 'user' | 'assistant'; content: string }[] | null {
  const userLabels = ['user', '<USER>', userName.trim()].filter(Boolean).map(escapeRegex);
  const charLabels = ['char', '<BOT>', charName.trim()].filter(Boolean).map(escapeRegex);
  const userRegex = new RegExp(`^(?:${userLabels.join('|')})\\s*[:：]\\s*(.*)$`, 'i');
  const charRegex = new RegExp(`^(?:${charLabels.join('|')})\\s*[:：]\\s*(.*)$`, 'i');

  const turns: { role: 'user' | 'assistant'; content: string }[] = [];
  let currentRole: 'user' | 'assistant' | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentRole) return;
    const content = currentLines.join('\n').trim();
    if (content) turns.push({ role: currentRole, content });
    currentRole = null;
    currentLines = [];
  };

  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (/^<START>$/i.test(trimmed)) {
      flush();
      continue;
    }
    const charMatch = trimmed.match(charRegex);
    const userMatch = userRegex.exec(trimmed);
    if (charMatch && (!userMatch || charName.trim().toLowerCase() !== 'user')) {
      flush();
      currentRole = 'assistant';
      if (charMatch[1]) currentLines.push(charMatch[1]);
      continue;
    }
    if (userMatch) {
      flush();
      currentRole = 'user';
      if (userMatch[1]) currentLines.push(userMatch[1]);
      continue;
    }
    if (currentRole) {
      currentLines.push(line);
    }
  }
  flush();

  if (!turns.some((turn) => turn.role === 'assistant')) return null;

  const bounded: { role: 'user' | 'assistant'; content: string }[] = [];
  let usedTokens = 0;
  for (const turn of turns) {
    if (bounded.length >= MAX_EXAMPLE_TURNS) break;
    const tokens = counter.countMessage(turn);
    if (bounded.length > 0 && usedTokens + tokens > MAX_EXAMPLE_TOKENS) break;
    bounded.push(turn);
    usedTokens += tokens;
  }
  return bounded.some((turn) => turn.role === 'assistant') ? bounded : null;
}

function sumTokens(messages: readonly InspectedMessage[]) {
  return messages.reduce((sum, message) => sum + message.tokens, 0);
}

export function assemblePrompt(input: AssemblyInput): PromptPreview {
  const { character, persona, preset, chat, lorebooks, counter = tokenCounter } = input;
  const summary = input.memory?.summary.trim() ?? '';
  const compactedMessagesCount = summary && chat.memory_config?.skip_compacted_history !== false
    ? Math.min(input.history.length, (input.coveredIndex ?? -1) + 1) : 0;
  const rawHistory = input.history.slice(compactedMessagesCount);
  const history = input.group ? rawHistory.map((message, index) => labelGroupHistory(message,
    input.group?.speakerNames[compactedMessagesCount + index])) : rawHistory;
  const ctx: MacroContext = { character, persona, history, now: input.now ?? new Date(), random: input.random };
  const loreTrace = matchLorebooks(lorebooks, input.extraLoreText?.trim() ? [...history, input.extraLoreText] : history, counter);
  const sampler = preset.sampler_params;
  const modelWindow = sampler.auto_context_window !== false ? input.modelInfo?.context_window : undefined;
  const contextWindow = modelWindow ?? sampler.context_window;
  const contextSource = modelWindow ? 'model' : 'preset';
  const maxResponseTokens = Math.min(sampler.max_tokens, input.modelInfo?.max_output_tokens ?? Infinity,
    modelWindow ? Math.max(1, modelWindow - 1) : Infinity);
  const slots: Partial<Record<PromptSource, string>> = {
    persona: persona?.description ?? '',
    char_description: character.description,
    char_personality: character.personality,
    char_scenario: character.scenario,
    char_system: character.system_prompt,
    mes_example: character.mes_example,
    post_history: character.post_history_instructions,
  };

  const blocks: (InspectedMessage | 'history')[] = [];
  const depthEntries: { depth: number; message: InspectedMessage }[] = [];
  const createMessage = (role: PromptMessage['role'], content: string, source: PromptSource) => ({
    role, content, source, tokens: counter.countMessage({ role, content }),
  });

  const render = (template: string, content?: string) => resolveMacros(template, { ...ctx, content });
  const addDepth = (role: PromptMessage['role'], text: string, source: PromptSource, depth: number) => {
    const content = render(text);
    if (content.trim()) depthEntries.push({ depth, message: createMessage(role, content, source) });
  };
  for (const entry of loreTrace.buckets.at_depth) addDepth(entry.role, entry.content, 'lore_at_depth', entry.depth);
  addDepth(chat.author_note_role, chat.author_note, 'author_note', chat.author_note_depth);

  const legacyMemorySlot = !preset.prompt_blocks.some((block) => block.identifier === 'chat_memory');
  const formattedMemory = (text: string) => '【前情提要与记忆（已压缩前序对话）】\n' + text;
  let includeHistory = false;
  let stateInserted = false;
  let castInserted = false;
  const insertCast = () => {
    if (!castInserted && input.group) blocks.push(createMessage('system', render(input.group.cast), 'group_cast'));
    castInserted = true;
  };
  let vaultInserted = false;
  const insertVault = () => {
    if (!vaultInserted && input.vault?.content) blocks.push(createMessage('system', input.vault.content, 'memory_vault'));
    vaultInserted = true;
  };
  const insertState = () => {
    if (!stateInserted && input.stateContext) blocks.push(createMessage('system', input.stateContext, 'state_context'));
    stateInserted = true;
  };
  for (const block of preset.prompt_blocks) {
    const source = block.identifier;
    if (source === 'chat_memory' || (legacyMemorySlot && source === 'chat_history')) insertVault();
    if (!block.enabled) continue;
    if (source === 'post_history') insertState();
    if (source === 'chat_memory') {
      if (summary) {
        const content = block.content.trim() ? render(block.content, summary) : formattedMemory(summary);
        if (content.trim()) blocks.push(createMessage(block.role, content, 'chat_memory'));
      }
      continue;
    }
    if (source === 'chat_history') {
      insertCast();
      if (!includeHistory) {
        if (block.content.trim()) {
          const content = render(block.content);
          if (content.trim()) blocks.push(createMessage(block.role, content, source));
        }
        if (legacyMemorySlot && summary) blocks.push(createMessage('system', formattedMemory(summary), 'chat_memory'));
        blocks.push('history');
      }
      includeHistory = true;
      continue;
    }
    if (source === 'custom' && block.injection_position === 'at_depth') {
      addDepth(block.role, block.content, 'custom', block.injection_depth ?? 0);
      continue;
    }
    if (source === 'lore_top' || source === 'lore_before_char' || source === 'lore_after_char' || source === 'lore_bottom') {
      const bucket = loreTrace.buckets[loreSlots[source]];
      for (const entry of bucket) {
        const value = render(entry.content);
        const content = block.content.trim() ? render(block.content, value) : value;
        if (content.trim()) blocks.push(createMessage(entry.role, content, source));
      }
      continue;
    }
    const value = slots[source];
    const rendered = value === undefined ? undefined : render(value);
    if (source === 'mes_example' && !block.content.trim() && rendered?.trim()) {
      const parsedTurns = parseExampleDialogue(rendered, character.name, persona?.name ?? 'User', counter);
      if (parsedTurns) {
        for (const turn of parsedTurns) {
          blocks.push(createMessage(turn.role, turn.content, 'mes_example'));
        }
        continue;
      }
    }
    const content = block.content.trim() ? render(block.content, rendered) : rendered ?? '';
    if (content.trim()) blocks.push(createMessage(block.role, content, source));
  }

  if (input.pacingDirective?.trim()) {
    addDepth('system', input.pacingDirective, 'pacing_control', 0);
  }

  // Preserve depth injections at their usual position if the history slot is disabled.
  if (!includeHistory && depthEntries.length) blocks.push('history');
  insertVault();
  insertCast();
  insertState();

  if (input.secrecy) blocks.push(createMessage('system', input.secrecy, 'prompt_shield'));
  if (input.directorNote) blocks.push(createMessage('system', '【仅本轮生效的导演指令】\n' + input.directorNote, 'director_note'));
  const fixedTokens = sumTokens(blocks.filter((block) => block !== 'history'));
  const depthTokens = sumTokens(depthEntries.map(({ message }) => message));
  const budget = Math.max(modelWindow ? 0 : 256, contextWindow - maxResponseTokens - fixedTokens - depthTokens);
  const kept: InspectedMessage[] = [];
  let historyTokens = 0;
  if (includeHistory) {
    for (let index = history.length - 1; index >= 0; index--) {
      const { role, content } = history[index];
      const message = createMessage(role, content, 'history');
      if (historyTokens + message.tokens > budget) break;
      kept.push(message);
      historyTokens += message.tokens;
    }
    const latestUser = history.findLast((message) => message.role === 'user');
    if (latestUser && !kept.some((message) => message.role === 'user')) {
      const message = createMessage(latestUser.role, latestUser.content, 'history');
      kept.push(message);
      historyTokens += message.tokens;
    }
    kept.reverse();
  }

  const insertions = new Map<number, InspectedMessage[]>();
  for (const { depth, message } of depthEntries) {
    const index = Math.max(0, kept.length - depth);
    const atIndex = insertions.get(index) ?? [];
    atIndex.push(message);
    insertions.set(index, atIndex);
  }
  const historyWithInjections = kept.flatMap((message, index) => [...(insertions.get(index) ?? []), message]);
  historyWithInjections.push(...(insertions.get(kept.length) ?? []));
  const messages = blocks.flatMap((block) => block === 'history' ? historyWithInjections : [block]);
  return {
    messages,
    stats: {
      totalTokens: sumTokens(messages),
      contextWindow,
      contextSource,
      maxResponseTokens,
      fixedTokens,
      historyTokens,
      vaultTokens: sumTokens(messages.filter(({ source }) => source === 'memory_vault')),
      memoryTokens: sumTokens(messages.filter((message) => message.source === 'chat_memory')),
      compactedMessagesCount,
      loreTokens: sumTokens(messages.filter((message) => message.source.startsWith('lore_'))),
      droppedMessagesCount: history.length - kept.length,
    },
    loreTrace,
    ...(input.vault?.trace.length ? { vaultRecall: input.vault.trace } : {}),
  };
}

export async function assemblePromptWithRegex(input: AssemblyInput, scripts: RegexScript[]) {
  const rules = scripts.filter((script) => script.apply_to_prompt);
  if (!rules.length) return assemblePrompt(input);
  const start = input.memory?.summary.trim() && input.chat.memory_config?.skip_compacted_history !== false
    ? Math.min(input.history.length, (input.coveredIndex ?? -1) + 1) : 0;
  const samples = input.history.slice(start).map((message, index, active) => ({
    ...message, depth: active.length - 1 - index,
  }));
  const { contents } = await runRegex({ samples, rules, mode: 'prompt' });
  const history = [...input.history.slice(0, start), ...samples.map((message, index) => ({ ...message, content: contents[index] }))];
  return assemblePrompt({ ...input, history });
}
