import type { Role } from '../schemas/common.js';

export interface TokenCounter {
  countText(text: string): number;
  countMessage(message: { role: Role; content: string }): number;
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;

export class HeuristicTokenCounter implements TokenCounter {
  countText(text: string): number {
    let cjkCount = 0;
    let otherCount = 0;
    for (const character of text) {
      if (cjk.test(character)) cjkCount++;
      else otherCount++;
    }
    return Math.ceil(cjkCount / 1.5 + otherCount / 4);
  }

  countMessage(message: { role: Role; content: string }): number {
    return 4 + this.countText(message.content);
  }
}

export const tokenCounter = new HeuristicTokenCounter();
