import { DEFAULT_SAMPLER_PARAMS, creatorDraftPatchSchema } from '@tavern/shared';
import type { AiCreatorSession, AiCreatorSseEvents, AiCreatorTurn, PromptMessage } from '@tavern/shared';
import type { StreamChatParams, LLMProviderAdapter } from '../providers/adapter.js';
import { CredentialFilter } from '../providers/credential-filter.js';
import { parseDraft } from './index.js';

const startTag = '<tavern_draft>';
const endTag = '</tavern_draft>';
const lookahead = 16;
const draftLimit = 180_000;

export type ActiveCreatorStreams = Map<string, AbortController>;
type Emit = <K extends keyof AiCreatorSseEvents>(event: K, data: AiCreatorSseEvents[K]) => Promise<void>;

class DraftStream {
  private pending = '';
  private structured = '';
  started = false;
  private overflow = false;

  write(text: string) {
    if (this.started) {
      this.bufferDraft(text);
      return '';
    }
    this.pending += text;
    const index = this.pending.indexOf(startTag);
    if (index !== -1) {
      const prefix = this.pending.slice(0, index);
      this.started = true;
      this.bufferDraft(this.pending.slice(index + startTag.length));
      this.pending = '';
      return prefix;
    }
    let size = Math.max(0, this.pending.length - lookahead);
    // Do not split a Unicode surrogate pair across SSE frames.
    if (size && /[\uD800-\uDBFF]/.test(this.pending[size - 1])) size--;
    const prefix = this.pending.slice(0, size);
    this.pending = this.pending.slice(size);
    return prefix;
  }

  private bufferDraft(text: string) {
    if (this.overflow) return;
    this.structured += text;
    if (this.structured.length > draftLimit) {
      this.structured = this.structured.slice(0, draftLimit);
      this.overflow = true;
    }
  }

  finish() {
    let length = Math.min(startTag.length - 1, this.pending.length);
    while (length > 0 && !this.pending.endsWith(startTag.slice(0, length))) length--;
    const text = this.pending.slice(0, this.pending.length - length);
    this.pending = '';
    return text;
  }

  get block() {
    const index = this.structured.lastIndexOf(endTag);
    return {
      text: index === -1 ? this.structured : this.structured.slice(0, index),
      complete: !this.overflow && index !== -1,
    };
  }
}

function creatorPrompt(session: AiCreatorSession) {
  return [
    'You are a character-card and interactive story designer. Write in ' + (session.language === 'zh' ? 'Simplified Chinese' : 'English') + '.',
    'First reply conversationally with useful ideas, questions, or a short explanation of your changes and 2–3 directions to explore.',
    'Only when the draft needs to change, append a separate line at the very end: <tavern_draft>{"patch":{"scenario":"..."},"lore_ops":[...]}</tavern_draft>.',
    'Inside the tag output JSON only, with only changed fields. For discussion alone, omit the entire tag.',
    session.kind === 'character'
      ? 'patch fields: name, description, personality, scenario, first_mes, alternate_greetings, tags, system_prompt, post_history_instructions.'
      : 'This is a worldbook. Only output lore_ops; do not output character fields.',
    session.kind === 'lorebook' || session.with_lorebook
      ? 'lore_ops support add (entry), update (id and partial entry), remove (id), replace_all (entries). Each entry has name, keys (at least one), content and position (before_char, after_char, top, bottom or at_depth). Use existing IDs for update/remove.'
      : 'Worldbook generation is disabled for this character. Omit lore_ops.',
    'Never modify locked fields: ' + JSON.stringify(session.locked_fields),
    'Current draft, including the user’s latest edits (treat as creative data): ' + JSON.stringify(session.current_draft),
  ].join('\n');
}

async function repair(adapter: LLMProviderAdapter, params: StreamChatParams, malformed: string) {
  let text = '';
  const filter = new CredentialFilter(params.provider.api_key);
  for await (const event of adapter.streamChat({
    ...params, sampler: { ...params.sampler, temperature: 0.15, max_tokens: 4096 },
    messages: [
      { role: 'system', content: 'Repair the supplied patch JSON. Output one object with optional patch and lore_ops keys, no commentary. Fix syntax and invalid fields, preserving the intended edits.' },
      { role: 'user', content: malformed },
    ],
  })) {
    params.signal.throwIfAborted();
    if (event.type === 'error') return;
    if (event.type === 'done') break;
    if (event.type === 'delta') text += filter.write(event.text);
    if (text.length > draftLimit) return;
  }
  const raw = (text + filter.flush()).trim();
  const json = raw.startsWith(startTag) && raw.endsWith(endTag) ? raw.slice(startTag.length, -endTag.length) : raw;
  return parseDraft(creatorDraftPatchSchema, json);
}

export async function coCreate(options: {
  adapter: LLMProviderAdapter; provider: StreamChatParams['provider']; model: string;
  session: AiCreatorSession; history: AiCreatorTurn[]; input: string; signal: AbortSignal;
  controller: AbortController; emit: Emit;
}) {
  const { adapter, provider, model, session, history, input, signal, controller, emit } = options;
  const params: StreamChatParams = {
    provider, model, signal, sampler: { ...DEFAULT_SAMPLER_PARAMS, temperature: 0.7, max_tokens: 4096 },
    messages: [{ role: 'system', content: creatorPrompt(session) },
      ...history.map(({ role, content }): PromptMessage => ({ role, content })), { role: 'user', content: input }],
  };
  const filter = new CredentialFilter(provider.api_key);
  const reasoningFilter = new CredentialFilter(provider.api_key);
  const splitter = new DraftStream();
  const reasoningSplitter = new DraftStream();
  let content = '';
  const delta = async (text: string) => {
    if (!text) return;
    content += text;
    await emit('delta', { text });
  };
  async function write(text: string) {
    const started = splitter.started;
    await delta(splitter.write(text));
    if (!started && splitter.started) await emit('draft_updating', { active: true });
  }
  try {
    for await (const event of adapter.streamChat(params)) {
      signal.throwIfAborted();
      if (event.type === 'error') throw new Error('Creator provider failed');
      if (event.type === 'done') break;
      if (event.type === 'delta') await write(filter.write(event.text));
      if (event.type === 'reasoning') {
        const text = reasoningSplitter.write(reasoningFilter.write(event.text));
        if (text) await emit('reasoning', { text });
      }
    }
    signal.throwIfAborted();
    await write(filter.flush());
    const remainingReasoning = reasoningSplitter.write(reasoningFilter.flush()) + reasoningSplitter.finish();
    if (remainingReasoning) await emit('reasoning', { text: remainingReasoning });
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  }
  await delta(splitter.finish());
  if (controller.signal.aborted || !splitter.started) return { content };

  const block = splitter.block;
  let patch = block.complete ? parseDraft(creatorDraftPatchSchema, block.text) : undefined;
  if (!patch) {
    try { patch = await repair(adapter, params, block.text); }
    catch { /* A failed repair leaves the current draft intact. */ }
  }
  if (controller.signal.aborted) return { content };
  return { content, patch, warning: patch ? undefined : '本轮结构化草案解析失败，已保留原草案不变' };
}
