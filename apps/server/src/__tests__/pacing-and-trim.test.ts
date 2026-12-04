import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_PROMPT_BLOCKS,
  DEFAULT_SAMPLER_PARAMS,
  PRESET_TEMPLATES,
  characterInputSchema,
  chatInputSchema,
  pacingConfigSchema,
  presetInputSchema,
  streamRequestSchema,
} from '@tavern/shared';
import { afterEach, describe, expect, test } from 'vitest';
import { exportBackup, stageBackup, unpackBackup } from '../core/backup/index.js';
import {
  buildPacingDirective,
  buildStopSequences,
  resolveEffectiveMaxTokens,
} from '../core/prompt/pacing.js';
import { trimIncompleteSentence } from '../core/prompt/trim.js';
import { one, openDatabase, run } from '../db/connection.js';
import { migrate, schemaVersion } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('P-1 schema, defaults, and preset templates', () => {
  test('pacingConfigSchema and chatInputSchema provide expected defaults and validation bounds', () => {
    const defaults = pacingConfigSchema.parse({});
    expect(defaults).toEqual({
      pacing_mode: 'beat',
      reply_length: 'medium',
      anti_godmodding: true,
      auto_stop_sequences: true,
      trim_incomplete: true,
      soft_max_tokens: null,
      vn_paragraph_paging: true,
      dialogue_density: 'balanced',
      anti_repetition: true,
      avoid_phrases: [],
      dialogue_prefill: false,
    });

    const parsedChat = chatInputSchema.parse({ title: 'Test', character_id: 'char-1' });
    expect(parsedChat.pacing_config).toEqual(defaults);

    expect(() => pacingConfigSchema.parse({ soft_max_tokens: 119 })).toThrow();
    expect(() => pacingConfigSchema.parse({ soft_max_tokens: 4097 })).toThrow();
    expect(pacingConfigSchema.parse({ soft_max_tokens: 480 }).soft_max_tokens).toBe(480);

    expect(streamRequestSchema.parse({ mode: 'regenerate', hint: 'slower' })).toMatchObject({
      mode: 'regenerate',
      strategy: 'auto',
      hint: 'slower',
    });
    expect(() => streamRequestSchema.parse({ mode: 'regenerate', hint: 'ignore_rules' })).toThrow();
  });

  test('DEFAULT_SAMPLER_PARAMS and DEFAULT_PROMPT_BLOCKS reflect P-1 tuning', () => {
    expect(DEFAULT_SAMPLER_PARAMS.max_tokens).toBe(1024);
    const main = DEFAULT_PROMPT_BLOCKS.find((block) => block.identifier === 'main');
    expect(main?.content).toContain('show, don\'t tell');
    expect(main?.content).toContain('Rule of Three');
  });

  test('all 5 PRESET_TEMPLATES validate cleanly with presetInputSchema and have unique block IDs', () => {
    expect(PRESET_TEMPLATES).toHaveLength(5);
    expect(PRESET_TEMPLATES.map((t) => t.name)).toEqual([
      '沉浸单拍 · 默认均衡',
      '轻快对话 · 快节奏互动',
      '去 AI 味 · 硬核白描',
      '文学慢热 · 细腻长文',
      '自然口语 · 对白优先',
    ]);
    expect(PRESET_TEMPLATES.map((t) => t.sampler_params.max_tokens)).toEqual([1024, 512, 850, 1600, 640]);

    for (const template of PRESET_TEMPLATES) {
      const validated = presetInputSchema.parse(template);
      expect(validated.name).toBe(template.name);
      expect(validated.prompt_blocks.length).toBeGreaterThan(0);
      const ids = validated.prompt_blocks.map((block) => block.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('P-1 migration v12 and backup verification', () => {
  test('v11 upgrades in place to v12 and hydrates default pacing_config on existing chats', () => {
    const db = openDatabase();
    try {
      migrate(db);
      expect(schemaVersion).toBe(15);
      const repos = createRepositories(db);
      const character = repos.characters.insert(characterInputSchema.parse({ name: 'Guide' }));
      const chat = repos.chats.insert(chatInputSchema.parse({ title: 'v11 chat', character_id: character.id }));
      const msg = repos.chats.addMessage(chat.id, 'assistant', 'Opening line.');

      db.exec('ALTER TABLE chats DROP COLUMN pacing_config_json;');
      run(db, 'DELETE FROM schema_migrations WHERE version = ?', 12);

      migrate(db);
      migrate(db);

      expect(one(db, 'SELECT name FROM schema_migrations WHERE version = 12')?.name).toBe('pacing_and_prompt_quality');
      const hydrated = repos.chats.get(chat.id);
      expect(hydrated?.pacing_config).toEqual(pacingConfigSchema.parse({}));
      expect(repos.chats.listMessages(chat.id)).toEqual([msg]);

      const updated = repos.chats.update(chat.id, {
        pacing_config: pacingConfigSchema.parse({ pacing_mode: 'story', reply_length: 'long', soft_max_tokens: 1400 }),
      });
      expect(updated?.pacing_config).toMatchObject({
        pacing_mode: 'story',
        reply_length: 'long',
        soft_max_tokens: 1400,
      });
    } finally {
      db.close();
    }
  });

  test('backup export and stageBackup verify pacing_config_json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tavern-pacing-backup-'));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, 'tavern.db'));
    try {
      migrate(db);
      const repos = createRepositories(db);
      const character = repos.characters.insert(characterInputSchema.parse({ name: 'Guide' }));
      const chat = repos.chats.insert(chatInputSchema.parse({
        title: 'Backup Chat',
        character_id: character.id,
        pacing_config: pacingConfigSchema.parse({ reply_length: 'short', pacing_mode: 'balanced' }),
      }));

      const exported = exportBackup(db, join(dir, 'assets'), false);
      const stagedDir = stageBackup(dir, unpackBackup(Buffer.from(exported.bytes)));
      tempDirs.push(stagedDir);

      const restored = openDatabase(join(stagedDir, 'tavern.db'));
      try {
        expect(createRepositories(restored).chats.get(chat.id)?.pacing_config).toMatchObject({
          reply_length: 'short',
          pacing_mode: 'balanced',
        });
      } finally {
        restored.close();
      }

      db.exec('ALTER TABLE chats DROP COLUMN pacing_config_json;');
      const brokenExport = exportBackup(db, join(dir, 'assets'), false);
      expect(() => stageBackup(dir, unpackBackup(Buffer.from(brokenExport.bytes)))).toThrow(/pacing_config_json/);
    } finally {
      db.close();
    }
  });
});

describe('P-1 pacing directive, stop sequences, and max tokens', () => {
  test('buildPacingDirective handles off/auto bypass, modes, overrides, anti-slop, and group nudge', () => {
    const offConfig = pacingConfigSchema.parse({
      pacing_mode: 'off',
      reply_length: 'auto',
      anti_godmodding: false,
    });
    expect(buildPacingDirective(offConfig)).toBeUndefined();
    expect(buildPacingDirective(offConfig, { isGroup: true })).toBeUndefined();

    const defaultDirective = buildPacingDirective(pacingConfigSchema.parse({}))!;
    expect(defaultDirective).toContain('Single-beat pacing');
    expect(defaultDirective).toContain('Never speak, act, decide, or narrate inner thoughts for {{user}}');
    expect(defaultDirective).toContain('2 to 3 focused paragraphs');
    expect(defaultDirective).toContain('Rule of Three');
    expect(defaultDirective).not.toContain('[Group Nudge:');

    const slowerDirective = buildPacingDirective(
      pacingConfigSchema.parse({ pacing_mode: 'balanced', reply_length: 'medium' }),
      { regenerateHint: 'slower' },
    )!;
    expect(slowerDirective).toContain('Measured pacing');
    expect(slowerDirective).toContain('Override: slow the pacing significantly');

    const shorterFromLong = buildPacingDirective(
      pacingConfigSchema.parse({ pacing_mode: 'story', reply_length: 'long' }),
      { regenerateHint: 'shorter' },
    )!;
    expect(shorterFromLong).toContain('Fluid narrative pacing');
    expect(shorterFromLong).toContain('2 to 3 focused paragraphs');

    const moreDetailFromLong = buildPacingDirective(
      pacingConfigSchema.parse({ pacing_mode: 'off', reply_length: 'long', anti_godmodding: false }),
      { regenerateHint: 'more_detail' },
    )!;
    expect(moreDetailFromLong).toContain('3 to 5 paragraphs');
    expect(moreDetailFromLong).toContain('Override: expand with richer sensory detail');

    const groupDirective = buildPacingDirective(pacingConfigSchema.parse({}), { isGroup: true })!;
    expect(groupDirective.endsWith(
      '[Group Nudge: Next speaker is {{char}}. Reply ONLY as {{char}}; never write dialogue, reactions, or narration for other group characters or {{user}}.]',
    )).toBe(true);
  });

  test('buildStopSequences deduplicates, skips short/newline names, and enforces maxStops = 4 cap', () => {
    const basePacing = pacingConfigSchema.parse({});

    expect(buildStopSequences({
      baseStops: ['END', 'END', '\nUser:'],
      pacing: basePacing,
      userName: 'User',
      otherGroupNames: ['Alice', 'Bob'],
    })).toEqual(['END', '\nUser:', '\nUser：', '\nAlice:']);

    expect(buildStopSequences({
      pacing: basePacing,
      userName: 'A',
      otherGroupNames: ['我', 'Line\nBreak', '  ', 'Bob', 'Carol', 'Dave', 'Eve'],
    })).toEqual(['\nBob:', '\nCarol:', '\nDave:', '\nEve:']);

    expect(buildStopSequences({
      baseStops: ['[STOP]'],
      pacing: pacingConfigSchema.parse({ anti_godmodding: false }),
      userName: 'Alice',
      otherGroupNames: ['Bob'],
    })).toEqual(['[STOP]']);

    expect(buildStopSequences({
      baseStops: ['[STOP]'],
      pacing: pacingConfigSchema.parse({ auto_stop_sequences: false }),
      userName: 'Alice',
      otherGroupNames: ['Bob'],
    })).toEqual(['[STOP]']);

    expect(buildStopSequences({
      pacing: basePacing,
      userName: 'Mira',
      otherGroupNames: ['Luna'],
      maxStops: 2,
    })).toEqual(['\nMira:', '\nMira：']);
  });

  test('resolveEffectiveMaxTokens protects reasoning models and applies caps and state buffer', () => {
    const medium = pacingConfigSchema.parse({ reply_length: 'medium' });
    const short = pacingConfigSchema.parse({ reply_length: 'short' });
    const long = pacingConfigSchema.parse({ reply_length: 'long' });
    const auto = pacingConfigSchema.parse({ reply_length: 'auto' });

    expect(resolveEffectiveMaxTokens({
      baseMaxTokens: 4096,
      pacing: short,
      modelInfo: { supports_reasoning: true },
      stateEnabled: true,
      regenerateHint: 'shorter',
    })).toBe(4096);

    expect(resolveEffectiveMaxTokens({ baseMaxTokens: 1024, pacing: short })).toBe(450);
    expect(resolveEffectiveMaxTokens({ baseMaxTokens: 1024, pacing: medium })).toBe(850);
    expect(resolveEffectiveMaxTokens({ baseMaxTokens: 1024, pacing: long })).toBe(1024);
    expect(resolveEffectiveMaxTokens({ baseMaxTokens: 2048, pacing: long })).toBe(1600);
    expect(resolveEffectiveMaxTokens({ baseMaxTokens: 2048, pacing: auto })).toBe(2048);

    expect(resolveEffectiveMaxTokens({
      baseMaxTokens: 2048,
      pacing: medium,
      stateEnabled: true,
    })).toBe(1130);
    expect(resolveEffectiveMaxTokens({
      baseMaxTokens: 2048,
      pacing: auto,
      stateEnabled: true,
    })).toBe(2048);

    expect(resolveEffectiveMaxTokens({
      baseMaxTokens: 2048,
      pacing: pacingConfigSchema.parse({ soft_max_tokens: 700 }),
    })).toBe(700);
    expect(resolveEffectiveMaxTokens({
      baseMaxTokens: 2048,
      pacing: pacingConfigSchema.parse({ soft_max_tokens: 700 }),
      regenerateHint: 'shorter',
    })).toBe(480);

    expect(resolveEffectiveMaxTokens({
      baseMaxTokens: 80,
      pacing: short,
    })).toBe(120);
  });
});

describe('P-1 trimIncompleteSentence', () => {
  test('preserves already complete Chinese and English endings including quotes and asterisks', () => {
    for (const text of [
      '她轻轻推开木门。',
      '“你确定要这么做吗？”',
      '*她转身望向窗外，没有说话……*',
      'She smiled softly. "Are you ready?"',
      'Wait for the signal!',
    ]) {
      expect(trimIncompleteSentence(text)).toEqual({ content: text, trimmed: false });
    }
  });

  test('trims trailing incomplete fragments back to the last complete sentence boundary', () => {
    expect(trimIncompleteSentence('她抬起头看了看窗外的雨。接着她伸手去拿桌上的'))
      .toEqual({ content: '她抬起头看了看窗外的雨。', trimmed: true });

    expect(trimIncompleteSentence('“真的吗？”她压低声音问。随后她又补充道：“其实'))
      .toEqual({ content: '“真的吗？”她压低声音问。', trimmed: true });

    expect(trimIncompleteSentence('The lantern flickered once. "Stay close," she whispered before'))
      .toEqual({ content: 'The lantern flickered once.', trimmed: true });

    expect(trimIncompleteSentence('She checked the gauge at 3.14 seconds. Then she opened the'))
      .toEqual({ content: 'She checked the gauge at 3.14 seconds.', trimmed: true });
    expect(trimIncompleteSentence('此时气温只有3.5度，她裹紧了外衣然后'))
      .toEqual({ content: '此时气温只有3.5度，她裹紧了外衣然后', trimmed: false });
  });

  test('preserves closed tavern_state and strips unclosed tavern_state fragments', () => {
    const withClosedState = '门外传来脚步声。她立刻吹灭了桌上的\n<tavern_state>{"ops":[{"op":"set","key":"mood","value":"警惕"}]}</tavern_state>';
    expect(trimIncompleteSentence(withClosedState)).toEqual({
      content: '门外传来脚步声。\n<tavern_state>{"ops":[{"op":"set","key":"mood","value":"警惕"}]}</tavern_state>',
      trimmed: true,
    });

    const completeWithClosedState = '门外传来脚步声。\n<tavern_state>{"ops":[]}</tavern_state>';
    expect(trimIncompleteSentence(completeWithClosedState)).toEqual({
      content: completeWithClosedState,
      trimmed: false,
    });

    const withUnclosedState = '她把钥匙放进抽屉里。\n<tavern_state>{"ops":[{"op":"add"';
    expect(trimIncompleteSentence(withUnclosedState)).toEqual({
      content: '她把钥匙放进抽屉里。',
      trimmed: true,
    });

    const incompleteAndUnclosedState = '第一句已经说完了。第二句才写了一半\n<tavern_state>{"ops":[';
    expect(trimIncompleteSentence(incompleteAndUnclosedState)).toEqual({
      content: '第一句已经说完了。',
      trimmed: true,
    });
  });

  test('skips sentence slicing for unclosed code fences and respects short-text retention guard', () => {
    const unclosedCode = '她打开终端敲下命令。\n```ts\nconst reply = "hello';
    expect(trimIncompleteSentence(unclosedCode)).toEqual({
      content: unclosedCode,
      trimmed: false,
    });

    const unclosedCodeAndUnclosedState = '她打开终端。\n```ts\nconst a = 1\n<tavern_state>{"ops":[';
    expect(trimIncompleteSentence(unclosedCodeAndUnclosedState)).toEqual({
      content: '她打开终端。\n```ts\nconst a = 1',
      trimmed: true,
    });

    const closedCodeWithIncompleteTail = '先看这段代码：\n```ts\nconsole.log(1)\n```\n然后她接着';
    expect(trimIncompleteSentence(closedCodeWithIncompleteTail)).toEqual({
      content: closedCodeWithIncompleteTail,
      trimmed: false,
    });

    const tinyPrefixLongTail = '哦。' + '这是一段非常长而且一直没有句号也没有其他结束标点的连续描述文本直到最后被截断';
    expect(trimIncompleteSentence(tinyPrefixLongTail)).toEqual({
      content: tinyPrefixLongTail,
      trimmed: false,
    });
  });
});
