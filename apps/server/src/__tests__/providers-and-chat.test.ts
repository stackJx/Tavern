import { buildPolishDraftInstructions } from '../core/ai-assist/polish-draft.js';
import { DEFAULT_SAMPLER_PARAMS, providerInputSchema } from '@tavern/shared';
import type { PromptMessage, ProviderConfig, ProviderType } from '@tavern/shared';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createApp } from '../app.js';
import type { Fetch } from '../core/providers/adapter.js';
import { createAdapters } from '../core/providers/index.js';
import { parseSSE } from '../core/providers/sse-parser.js';
import { openDatabase } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

const key = 'sk-test-secret-1234';
const encoder = new TextEncoder();
const sse = (data: unknown) => 'data: ' + (typeof data === 'string' ? data : JSON.stringify(data)) + '\r\n\r\n';
const openAiChunk = (delta: object, finish_reason?: string) => ({ choices: [{ delta, finish_reason }] });

function chunkedText(text: string, size = 7) {
  const bytes = encoder.encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}
function streamResponse(text: string) {
  return new Response(chunkedText(text), { headers: { 'Content-Type': 'text/event-stream' } });
}
function config(type: ProviderType, base_url = 'https://provider.test/'): ProviderConfig {
  return {
    ...providerInputSchema.parse({ name: 'Test', type, base_url, api_key: key, default_model: 'fictional' }),
    id: 'provider', models_cache: [], models_meta: [], created_at: '', updated_at: '',
  };
}
const messages: PromptMessage[] = [
  { role: 'system', content: 'Rule 1' }, { role: 'assistant', content: 'Opening' },
  { role: 'system', content: 'Rule 2' }, { role: 'assistant', content: 'More' },
  { role: 'user', content: 'First' }, { role: 'user', content: 'Second' },
];
const signal = () => new AbortController().signal;

async function readEvents<T>(stream: AsyncIterable<T>) {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

test('parses byte-split UTF-8, CRLF, blank separators, multiline data and EOF', async () => {
  const result = await readEvents(parseSSE(chunkedText(
    ': comment\r\nevent: delta\r\ndata: 你好\r\ndata: more\r\n\r\ndata: last',
    1,
  ), signal()));
  expect(result).toEqual([{ event: 'delta', data: '你好\nmore' }, { event: 'message', data: 'last' }]);
});

test('OpenAI emits reasoning, deltas, usage and finishes at DONE', async () => {
  const fetcher: Fetch = async (input, init) => {
    expect(String(input)).toBe('https://provider.test/api/v1/chat/completions');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`);
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'm', messages, stream: true, max_tokens: 1024 });
    return streamResponse(sse(openAiChunk({ reasoning_content: '思考' }))
      + sse(openAiChunk({ content: 'Hello' }, 'stop'))
      + sse({ usage: { prompt_tokens: 22, completion_tokens: 6, total_tokens: 28 } }) + sse('[DONE]'));
  };
  const result = await readEvents(createAdapters(fetcher).openai_compatible.streamChat({
    provider: config('openai_compatible', 'https://provider.test/api/v1/'), model: 'm', messages,
    sampler: DEFAULT_SAMPLER_PARAMS, signal: signal(),
  }));
  expect(result).toEqual([
    { type: 'reasoning', text: '思考' }, { type: 'delta', text: 'Hello' },
    { type: 'usage', promptTokens: 22, completionTokens: 6, totalTokens: 28 },
    { type: 'done', finishReason: 'stop' },
  ]);
});

test('OpenAI falls back to a single leading system message on HTTP 400 and caches per endpoint/model', async () => {
  const sentPayloads: PromptMessage[][] = [];
  const fetcher: Fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: PromptMessage[] };
    sentPayloads.push(body.messages);
    if (body.messages.some((message, index) => message.role === 'system' && index > 0)) {
      return Response.json({ error: { message: 'System message must be at the beginning.' } }, { status: 400 });
    }
    return streamResponse(sse(openAiChunk({ content: 'Normalized reply' }, 'stop')) + sse('[DONE]'));
  };
  const adapter = createAdapters(fetcher).openai_compatible;
  const provider = config('openai_compatible', 'https://strict.provider.test/v1');

  const first = await readEvents(adapter.streamChat({
    provider, model: 'strict-model', messages, sampler: DEFAULT_SAMPLER_PARAMS, signal: signal(),
  }));
  expect(first).toEqual([
    { type: 'delta', text: 'Normalized reply' },
    { type: 'done', finishReason: 'stop' },
  ]);

  const second = await readEvents(adapter.streamChat({
    provider, model: 'strict-model', messages, sampler: DEFAULT_SAMPLER_PARAMS, signal: signal(),
  }));
  expect(second).toEqual([
    { type: 'delta', text: 'Normalized reply' },
    { type: 'done', finishReason: 'stop' },
  ]);

  expect(sentPayloads).toHaveLength(3);
  expect(sentPayloads[0]).toEqual(messages);
  const expectedNormalized: PromptMessage[] = [
    { role: 'system', content: 'Rule 1\n\nRule 2' },
    { role: 'assistant', content: 'Opening' },
    { role: 'assistant', content: 'More' },
    { role: 'user', content: 'First' },
    { role: 'user', content: 'Second' },
  ];
  expect(sentPayloads[1]).toEqual(expectedNormalized);
  expect(sentPayloads[2]).toEqual(expectedNormalized);
});

test('Anthropic extracts system, alternates normalized turns and combines split usage', async () => {
  const fetcher: Fetch = async (input, init) => {
    expect(String(input)).toBe('https://provider.test/v1/messages');
    expect(new Headers(init?.headers).get('x-api-key')).toBe(key);
    expect(new Headers(init?.headers).get('anthropic-version')).toBe('2023-06-01');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      system: 'Rule 1\n\nRule 2', model: 'm', messages: [
        { role: 'user', content: 'Begin the roleplay.' },
        { role: 'assistant', content: 'Opening\n\nMore' }, { role: 'user', content: 'First\n\nSecond' },
      ],
    });
    return streamResponse(
      sse({ type: 'message_start', message: { usage: { input_tokens: 9 } } })
      + sse({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'plan' } })
      + sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'reply' } })
      + sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } })
      + sse({ type: 'message_stop' }),
    );
  };
  const result = await readEvents(createAdapters(fetcher).anthropic.streamChat({
    provider: config('anthropic'), model: 'm', messages, sampler: DEFAULT_SAMPLER_PARAMS, signal: signal(),
  }));
  expect(result).toMatchObject([
    { type: 'usage', promptTokens: 9 }, { type: 'reasoning', text: 'plan' }, { type: 'delta', text: 'reply' },
    { type: 'usage', promptTokens: 9, completionTokens: 3, totalTokens: 12 }, { type: 'done', finishReason: 'end_turn' },
  ]);
});

test('Gemini merges role parts, extracts system and emits thought, output and usage', async () => {
  const fetcher: Fetch = async (input, init) => {
    expect(String(input)).toBe('https://provider.test/v1beta/models/my-model:streamGenerateContent?alt=sse');
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(key);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      systemInstruction: { parts: [{ text: 'Rule 1\n\nRule 2' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Begin the roleplay.' }] },
        { role: 'model', parts: [{ text: 'Opening\n\nMore' }] },
        { role: 'user', parts: [{ text: 'First\n\nSecond' }] },
      ],
      generationConfig: { maxOutputTokens: 1024 },
    });
    return streamResponse(
      sse({ candidates: [{ content: { parts: [{ thought: true, text: 'idea' }, { text: 'story' }] } }] })
      + sse({ candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, totalTokenCount: 11 } }),
    );
  };
  const result = await readEvents(createAdapters(fetcher).gemini.streamChat({
    provider: config('gemini'), model: 'models/my-model', messages, sampler: DEFAULT_SAMPLER_PARAMS, signal: signal(),
  }));
  expect(result).toEqual([
    { type: 'reasoning', text: 'idea' }, { type: 'delta', text: 'story' },
    { type: 'usage', promptTokens: 8, completionTokens: 3, totalTokens: 11 }, { type: 'done', finishReason: 'STOP' },
  ]);
});

describe('Provider and chat APIs', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;
  let upstream: Fetch;

  beforeEach(() => {
    db = openDatabase();
    migrate(db);
    seed(db);
    upstream = async () => { throw new Error('Unexpected provider request'); };
    app = createApp(db, undefined, (...args) => upstream(...args));
  });
  afterEach(() => db.close());

  const request = (path: string, method = 'GET', input?: unknown, signal?: AbortSignal) => app.request('/api' + path, {
    method, signal, body: input === undefined ? undefined : JSON.stringify(input),
  });

  async function addProvider() {
    const response = await request('/providers', 'POST', {
      type: 'openai_compatible', base_url: 'http://localhost:11434/', name: 'Local',
      api_key: key, extra_headers: { 'X-Custom': 'header-secret' }, default_model: 'fiction', is_default: true,
    });
    expect(response.status).toBe(201);
    return response.json();
  }

  async function addChat() {
    const character = createRepositories(db).characters.list()[0];
    const response = await request('/chats', 'POST', { character_id: character.id });
    expect(response.status).toBe(201);
    return response.json();
  }

  async function collect(id: string, body: unknown) {
    const response = await request(`/chats/${id}/messages/stream`, 'POST', body);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    return readEvents(parseSSE(response.body!, signal()));
  }

  test('places the director instruction at the end of only the requested send and keeps it out of stored history', async () => {
    await addProvider();
    const { id } = await addChat();
    const batches: PromptMessage[][] = [];
    upstream = async (_url, init) => {
      batches.push(JSON.parse(String(init?.body)).messages);
      return streamResponse(sse(openAiChunk({ content: 'The door creaks.' }, 'stop')) + sse('[DONE]'));
    };
    const note = '让他注意到桌上的旧怀表';
    const events = await collect(id, { mode: 'send', content: 'I open the door.', directorNote: '  ' + note + '  ' });
    expect(events.map(({ event }) => event)).toContain('done');
    expect(batches[0].at(-1)).toEqual({ role: 'system', content: '【仅本轮生效的导演指令】\n' + note });
    expect(batches[0]).toContainEqual({ role: 'user', content: 'I open the door.' });
    expect(JSON.stringify(createRepositories(db).chats.listActivePath(id))).not.toContain(note);
    await collect(id, { mode: 'send', content: 'I look inside.' });
    expect(JSON.stringify(batches[1])).not.toContain(note);
  });

  test.each(['natural','concise','detailed','dialogue'] as const)('constrains %s polishing to the player’s turn', style => {
    const instructions = buildPolishDraftInstructions(style);
    for (const rule of ['ONLY the user', "partner's reaction, dialogue", 'narrative person', '@name', 'Do not invent outcomes']) {
      expect(instructions).toContain(rule);
    }
  });

  test('validates draft and provider and includes only public context', async () => {
    const { id, character_id } = await addChat();
    const endpoint = '/chats/' + id + '/polish-draft';
    expect((await request(endpoint,'POST',{draft:' '})).status).toBe(400);
    expect((await request(endpoint,'POST',{draft:'*试探*'})).status).toBe(409);
    await addProvider();
    const repos = createRepositories(db);
    repos.characters.update(character_id,{system_prompt:'hidden-system',description:'hidden-description',post_history_instructions:'hidden-phi'});
    repos.chats.addMessage(id,'assistant','公开的问候 <tavern_state>hidden-state</tavern_state>');
    upstream = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const data = JSON.parse(body.messages[1].content);
      expect(Object.keys(data).sort()).toEqual(['dialogue','draft','partner','persona','style']);
      expect(data).toMatchObject({persona:{name:'User'},partner:repos.characters.get(character_id)!.name,style:'natural',draft:'*试探* @邵迟 [redacted]'});
      expect(JSON.stringify(data)).toContain('公开的问候');
      expect(JSON.stringify(data)).not.toMatch(/hidden-|header-secret/);
      return streamResponse(sse(openAiChunk({content:JSON.stringify({polished:'*抬手* @邵迟 header-secret'})}))+sse('[DONE]'));
    };
    const response = await request(endpoint,'POST',{draft:'*试探* @邵迟 header-secret'});
    expect(await response.json()).toEqual({polished:'*抬手* @邵迟 [redacted]'});
  });

  test('generates reply suggestions from at most four cleaned public dialogue messages', async () => {
    await addProvider();
    const { id } = await addChat();
    const repo = createRepositories(db);
    repo.chats.addMessage(id, 'user', 'Older clue');
    repo.chats.addMessage(id, 'assistant', '*A sound*');
    repo.chats.addMessage(id, 'user', 'Anyone there?');
    repo.chats.addMessage(id, 'system', 'System history entry');
    repo.chats.addMessage(id, 'assistant', '「Yes.」 <tavern_state>{"hidden":true}</tavern_state>');
    repo.chats.addMessage(id, 'user', 'Are you hurt?');
    upstream = async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      expect(JSON.parse(messages[1].content).dialogue).toEqual([
        { role: 'assistant', content: 'A sound' }, { role: 'user', content: 'Anyone there?' },
        { role: 'assistant', content: '「Yes.」' }, { role: 'user', content: 'Are you hurt?' },
      ]);
      return streamResponse(sse(openAiChunk({ content: JSON.stringify({ suggestions: ['Step closer.', 'I was worried.', 'Look at the door.'] }) }))
        + sse('[DONE]'));
    };
    const response = await request('/chats/' + id + '/suggestions', 'POST');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ suggestions: ['Step closer.', 'I was worried.', 'Look at the door.'] });
  });

  test('provider CRUD masks secrets, preserves blank key patches, and tests/caches models', async () => {
    const provider = await addProvider();
    expect(provider).toMatchObject({ has_api_key: true, api_key_masked: 'sk-***1234', extra_header_names: ['X-Custom'] });
    expect(provider).not.toHaveProperty('api_key');
    expect(JSON.stringify(provider)).not.toContain('header-secret');
    const url = '/providers/' + provider.id;
    expect(provider).toMatchObject({ qwen_thinking_mode: 'auto', qwen_thinking_transport: 'chat_template' });
    const thinking = await request(url, 'PATCH', { qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' });
    expect(await thinking.json()).toMatchObject({ qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native', has_api_key: true });
    expect((await request(url, 'PATCH', { qwen_thinking_mode: 'invalid-value' })).status).toBe(400);
    expect((await request(url, 'PATCH', { qwen_thinking_transport: 'invalid-value' })).status).toBe(400);
    const patched = await request(url, 'PATCH', { name: 'Renamed', api_key: '' });
    expect(await patched.json()).toMatchObject({ name: 'Renamed', api_key_masked: 'sk-***1234', qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' });
    upstream = async (input, init) => {
      expect(String(input)).toBe('http://localhost:11434/v1/models');
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer ' + key);
      expect(headers.get('x-custom')).toBe('header-secret');
      return Response.json({ data: [{ id: 'fiction' }, { id: 'fiction' }, { id: key }] });
    };
    expect(await (await request(url + '/test', 'POST')).json()).toMatchObject({ ok: true, latencyMs: expect.any(Number) });
    expect(await (await request(url + '/models')).json()).toEqual({ models: ['fiction'] });
    expect(await (await request('/providers')).json()).toMatchObject([{ id: provider.id, models_cache: ['fiction'] }]);
    upstream = async () => new Response(key, { status: 401 });
    const upstreamFailure = await request(url + '/models');
    expect(upstreamFailure.status).toBe(502);
    expect(await upstreamFailure.text()).not.toContain(key);
    expect(await (await request(url + '/test', 'POST')).json()).toMatchObject({ ok: false, message: 'Provider returned HTTP 401' });
    expect((await request(url, 'DELETE')).status).toBe(200);
    expect(await (await request('/providers')).json()).toEqual([]);
  });

  test('creates, switches greeting, renames, edits and deletes a chat with a public provider', async () => {
    await addProvider();
    const chat = await addChat();
    expect(chat.provider).not.toHaveProperty('api_key');
    expect(chat).toMatchObject({ model: 'fiction', messages: [{ role: 'assistant', seq: 1, metadata: { greetingIndex: 0 } }] });
    const path = '/chats/' + chat.id;
    const messagePath = path + '/messages/' + chat.messages[0].id;
    const opening = await (await request(messagePath, 'PATCH', { greetingIndex: 1 })).json();
    expect(opening).toMatchObject({ content: chat.character.alternate_greetings[0], metadata: { greetingIndex: 1 } });
    expect((await request(messagePath, 'PATCH', { greetingIndex: 999 })).status).toBe(400);
    expect(await (await request(path, 'PATCH', { title: 'A renamed chat', author_note: 'A note' })).json())
      .toMatchObject({ title: 'A renamed chat', author_note: 'A note' });
    expect(await (await request(messagePath, 'PATCH', { content: 'An edited opening' })).json())
      .toMatchObject({ content: 'An edited opening', swipes: ['An edited opening'] });
    const list = await (await request('/chats?characterId=' + chat.character_id)).json();
    expect(list).toHaveLength(1);
    expect((await request(messagePath + '?cascade=false', 'DELETE')).status).toBe(200);
    expect((await request(path, 'DELETE')).status).toBe(200);
    expect((await request(path)).status).toBe(404);
  });

  test('skips empty greetings unless alternate greetings are available', async () => {
    const card = await (await request('/characters', 'POST', { name: 'Silent', first_mes: '   ' })).json();
    const chat = await (await request('/chats', 'POST', { character_id: card.id })).json();
    expect(chat.messages).toEqual([]);
    await request('/characters/' + card.id, 'PATCH', { first_mes: '', alternate_greetings: ['Hello'] });
    const withAlternates = await (await request('/chats', 'POST', { character_id: card.id })).json();
    expect(withAlternates.messages).toMatchObject([{ content: '', role: 'assistant', metadata: { greetingIndex: 0 } }]);
  });

  test('send, regenerate and continue produce ordered SSE and persisted dialogue', async () => {
    await addProvider();
    const chat = await addChat();
    const generated = ['One', 'Replacement', ' more.'];
    const received: { messages: PromptMessage[] }[] = [];
    upstream = async (_input, init) => {
      received.push(JSON.parse(String(init?.body)));
      return streamResponse(sse(openAiChunk({ reasoning: 'thinking', content: generated.shift() }, 'stop'))
        + sse({ usage: { total_tokens: 41 } }) + sse('[DONE]'));
    };
    const first = await collect(chat.id, { mode: 'send', content: 'Tell me a story' });
    expect(first.map(({ event }) => event)).toEqual(['start', 'reasoning', 'delta', 'done']);
    const start = JSON.parse(first[0].data);
    expect(start).toMatchObject({ userMessageId: expect.any(String), assistantMessageId: expect.any(String) });
    expect(JSON.parse(first.at(-1)!.data)).toMatchObject({
      usage: { totalTokens: 41 }, message: {
        id: start.assistantMessageId, parent_id: start.userMessageId, content: 'One',
        metadata: { status: 'completed', reasoning: 'thinking' },
      },
    });

    const second = await collect(chat.id, { mode: 'regenerate', targetMessageId: start.assistantMessageId });
    const replacement = JSON.parse(second.at(-1)!.data).message;
    expect(replacement).toMatchObject({ content: 'Replacement', seq: 3 });
    expect(replacement.id).toBe(start.assistantMessageId);
    expect(replacement.swipes).toEqual(['One', 'Replacement']);
    const third = await collect(chat.id, { mode: 'continue' });
    expect(JSON.parse(third.at(-1)!.data).message).toMatchObject({
      id: replacement.id, content: 'Replacement more.', swipes: ['One', 'Replacement more.'],
    });
    expect(received[2].messages).toContainEqual({ role: 'assistant', content: 'Replacement' });
    expect(received[2].messages.at(-1)?.content).toContain('Continue');
    const saved = await (await request('/chats/' + chat.id)).json();
    expect(saved.messages.map(({ content }: { content: string }) => content))
      .toEqual([chat.messages[0].content, 'Tell me a story', 'Replacement more.']);
    expect(JSON.stringify(saved)).not.toContain(key);
  });

  test.each(['disconnect', 'abort endpoint'])('persists partial text and reasoning on %s', async (mode) => {
    await addProvider();
    const chat = await addChat();
    const path = '/chats/' + chat.id;
    let upstreamSignal: AbortSignal | null | undefined;
    upstream = async (_input, init) => {
      upstreamSignal = init?.signal;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(sse(openAiChunk({ reasoning_content: 'partial thought', content: 'partial reply' }))));
          upstreamSignal?.addEventListener('abort', () => {
            try { controller.error(upstreamSignal?.reason); } catch { /* The reader already canceled. */ }
          }, { once: true });
        },
      }));
    };

    const controller = new AbortController();
    const result = await request(path + '/messages/stream', 'POST', { mode: 'send', content: 'Hi' }, controller.signal);
    const reader = result.body!.getReader();
    let received = '';
    while (!received.includes('partial reply')) {
      const part = await reader.read();
      expect(part.done).toBe(false);
      received += new TextDecoder().decode(part.value);
    }
    expect((await request(path + '/messages/stream', 'POST', { mode: 'send', content: 'Again' })).status).toBe(409);
    expect((await request('/characters/' + chat.character_id, 'DELETE')).status).toBe(409);
    if (mode === 'disconnect') {
      controller.abort();
      await reader.cancel();
    } else {
      expect(await (await request(path + '/messages/abort', 'POST')).json()).toEqual({ ok: true, aborted: true });
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        received += new TextDecoder().decode(part.value);
      }
      expect(received).toContain('event: done');
    }
    await expect.poll(() => createRepositories(db).chats.listMessages(chat.id).at(-1)).toMatchObject({
      content: 'partial reply', metadata: { reasoning: 'partial thought', status: 'aborted' },
    });
    expect(upstreamSignal?.aborted).toBe(true);
  });

  test('redacts a key echoed over multiple SSE deltas and reports upstream failure safely', async () => {
    await addProvider();
    const chat = await addChat();
    upstream = async () => streamResponse(
      sse(openAiChunk({ content: 'prefix:' + key.slice(0, 6) }))
      + sse(openAiChunk({ content: key.slice(6) + ':suffix' }))
      + sse({ error: { message: key } }),
    );
    const events = await collect(chat.id, { mode: 'send', content: 'Begin' });
    expect(events.map(({ event }) => event)).toEqual(['start', 'delta', 'delta', 'error']);
    expect(events.filter(({ event }) => event === 'delta').map(({ data }) => JSON.parse(data).text).join('')).toBe('prefix:[redacted]:suffix');
    const saved = await (await request('/chats/' + chat.id)).json();
    expect(saved.messages.at(-1)).toMatchObject({ content: 'prefix:[redacted]:suffix', metadata: { status: 'error' } });
    expect(JSON.stringify(saved)).not.toContain(key);
  });
});
