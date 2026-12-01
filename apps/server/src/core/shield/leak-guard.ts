const letters = (raw: string) => raw.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const headers = ['Roleplay instructions', '【前情提要与记忆】', '## 核心事实与锁定设定', '【长期剧情回忆】', '【保密约束】'];

export function buildProtectionFingerprints(privateTexts: readonly string[], publicTexts: readonly string[]) {
  const exempt = publicTexts.map(letters);
  const keys = new Set<string>();
  function add(key: string) {
    if (key && keys.size < 35_000 && !exempt.some((text) => text.includes(key))) keys.add(key);
  }
  for (const header of headers) add(letters(header));
  for (const text of privateTexts) {
    if (!text.trim() || keys.size >= 35_000) continue;
    const english = /^[\x00-\x7f\p{P}\p{Z}]*$/u.test(text);
    if (english) {
      const words = text.normalize('NFKD').toLowerCase().match(/[a-z0-9]+/g) ?? [];
      for (let i = 0; i + 4 < words.length; i++) {
        const key = words.slice(i, i + 5).join('');
        if (key.length >= 15 && key.length <= 220) add(key);
      }
    } else {
      const chars = Array.from(letters(text));
      for (let i = 0; i + 17 < chars.length; i++) add(chars.slice(i, i + 18).join(''));
    }
  }
  return keys;
}

type Node = { edges: Map<string, number>; fail: number; depth: number; hit: boolean };

export class PromptLeakGuard {
  readonly lookahead = 40;
  blocked = false;
  private readonly nodes: Node[] = [{ edges: new Map(), fail: 0, depth: 0, hit: false }];
  private readonly maxLength: number;
  private state = 0;
  private position = 0;
  private sent = 0;
  private raw: string[] = [];
  private offsets: number[];

  constructor(fingerprints: ReadonlySet<string>) {
    let max = 1;
    for (const pattern of fingerprints) {
      let cursor = 0;
      for (const char of pattern) {
        const parent = this.nodes[cursor];
        let next = parent.edges.get(char);
        if (next === undefined) {
          next = this.nodes.length;
          parent.edges.set(char, next);
          this.nodes.push({ edges: new Map(), fail: 0, depth: parent.depth + 1, hit: false });
        }
        cursor = next;
      }
      this.nodes[cursor].hit = true;
      max = Math.max(max, this.nodes[cursor].depth);
    }
    this.maxLength = max;
    this.offsets = Array(max).fill(0);
    const queue = [...this.nodes[0].edges.values()];
    for (let i = 0; i < queue.length; i++) {
      const parent = this.nodes[queue[i]];
      for (const [char, childId] of parent.edges) {
        const child = this.nodes[childId];
        child.fail = this.transition(parent.fail, char);
        child.hit ||= this.nodes[child.fail].hit;
        queue.push(childId);
      }
    }
  }

  private transition(start: number, char: string) {
    let index = start;
    while (index && !this.nodes[index].edges.has(char)) index = this.nodes[index].fail;
    return this.nodes[index].edges.get(char) ?? 0;
  }

  write(chunk: string) {
    if (this.blocked) return '';
    for (const char of chunk) {
      const offset = this.sent + this.raw.length;
      this.raw.push(char);
      for (const normalized of letters(char)) {
        this.offsets[this.position++ % this.maxLength] = offset;
        this.state = this.transition(this.state, normalized);
        if (this.nodes[this.state].hit) { this.blocked = true; this.raw = []; return ''; }
      }
      if (this.raw.length > 2048 && this.nodes[this.state].depth
        && offset - this.offsets[(this.position - this.nodes[this.state].depth) % this.maxLength] > 2048) {
        this.blocked = true;
        this.raw = [];
        return '';
      }
    }
    let count = Math.max(0, this.raw.length - this.lookahead);
    const size = this.nodes[this.state].depth;
    if (size) count = Math.min(count, this.offsets[(this.position - size) % this.maxLength] - this.sent);
    count = Math.max(0, count);
    const text = this.raw.splice(0, count).join('');
    this.sent += count;
    return text;
  }

  flush() {
    const text = this.blocked ? '' : this.raw.join('');
    this.raw = [];
    return text;
  }
}
