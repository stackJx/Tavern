import { expect, test } from 'vitest';
import { splitStoryBeats } from '../components/chat/chat-visuals';

test('returns empty array for empty or whitespace-only input', () => {
  expect(splitStoryBeats('')).toEqual([]);
  expect(splitStoryBeats('   \n\n  \t ')).toEqual([]);
});

test('keeps a single paragraph as a single trimmed beat', () => {
  expect(splitStoryBeats('  她把茶杯推到桌角，抬眼看过来。\n“坐。”  ')).toEqual([
    '她把茶杯推到桌角，抬眼看过来。\n“坐。”',
  ]);
});

test('splits normal paragraphs across blank lines and CRLF', () => {
  const input = '第一段动作。\r\n\r\n\r\n第二段对话。\n\n第三段尾声。';
  expect(splitStoryBeats(input)).toEqual([
    '第一段动作。',
    '第二段对话。',
    '第三段尾声。',
  ]);
});

test('preserves multi-line fenced code blocks with internal blank lines', () => {
  const backtickBlock = [
    '先看这段配置：',
    '',
    '```ts',
    'const pacing = "beat";',
    '',
    'const length = "medium";',
    '```',
    '',
    '继续往下。',
  ].join('\n');

  expect(splitStoryBeats(backtickBlock)).toEqual([
    '先看这段配置：',
    '```ts\nconst pacing = "beat";\n\nconst length = "medium";\n```',
    '继续往下。',
  ]);

  const tildeBlock = [
    '~~~markdown',
    'Line 1',
    '',
    '```inner',
    'not closing outer fence',
    '',
    '~~~',
    '',
    '结束。',
  ].join('\n');

  expect(splitStoryBeats(tildeBlock)).toEqual([
    '~~~markdown\nLine 1\n\n```inner\nnot closing outer fence\n\n~~~',
    '结束。',
  ]);
});

test('merges isolated punctuation fragments into the preceding beat', () => {
  expect(splitStoryBeats('她说：“今晚别走。\n\n”\n\n窗外起风了。')).toEqual([
    '她说：“今晚别走。”',
    '窗外起风了。',
  ]);

  expect(splitStoryBeats('她停下脚步。\n\n...\n\n然后回头。')).toEqual([
    '她停下脚步。...',
    '然后回头。',
  ]);

  expect(splitStoryBeats('「等一下。\n\n」')).toEqual(['「等一下。」']);
});

test('keeps thematic breaks separated after fenced code blocks', () => {
  const input = '```js\nconsole.log(1);\n```\n\n---\n\n下一节。';
  expect(splitStoryBeats(input)).toEqual([
    '```js\nconsole.log(1);\n```\n\n---',
    '下一节。',
  ]);
});
