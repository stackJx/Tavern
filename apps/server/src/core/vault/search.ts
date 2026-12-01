import { tokenCounter } from '@tavern/shared';
import type { ChatVaultConfig, VaultRecall } from '@tavern/shared';
import { all } from '../../db/connection.js';
import type { Database } from '../../db/connection.js';
import { vaultOrder, vaultWhere } from '../../db/repositories/memory.repo.js';
import type { VaultFilter } from '../../db/repositories/memory.repo.js';

export const quoteMatch = (term: string) => '"' + term.replaceAll('"', '""') + '"';
const likePattern = (term: string) => '%' + term.replace(/[!%_]/g, '!$&') + '%';

export function queryTerms(text: string) {
  const long = new Set<string>();
  const short = new Set<string>();
  for (const match of text.normalize('NFC').toLowerCase().slice(0, 2400).matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu)) {
    const word = Array.from(match[0]);
    if (word.length < 2) continue;
    if (/^\p{Script=Han}/u.test(word[0])) {
      for (let i = 0; i < word.length - 1; i++) {
        if (short.size < 56) short.add(word.slice(i, i + 2).join(''));
        if (long.size < 112) for (let span = Math.min(6, word.length - i); span >= 3; span--) long.add(word.slice(i, i + span).join(''));
      }
    } else if (word.length === 2) {
      if (short.size < 56) short.add(match[0]);
    } else if (long.size < 112) long.add(word.slice(0, 40).join(''));
  }
  return { long: [...long], short: [...short] };
}

export function lexicalHits(db: Database, filter: VaultFilter, text: string) {
  const { long, short } = queryTerms(text);
  const { sql, params } = vaultWhere(filter);
  const hits = new Map<string, { id: string; bm25: number; trigram: boolean; keyword: boolean; relevance: number }>();
  if (long.length) {
    const rows = all(db, `SELECT v.id, v.title, v.content, v.keywords_json, bm25(memory_vault_fts, 0, 4, 1, 5) AS rank
      FROM memory_vault_fts JOIN memory_vault v ON v.id=memory_vault_fts.memory_id
      WHERE memory_vault_fts MATCH ? AND ${sql} ORDER BY rank, v.id LIMIT 300`, long.map(quoteMatch).join(' OR '), ...params);
    for (const row of rows) hits.set(String(row.id), {
      id: String(row.id), bm25: Number(row.rank), trigram: true, keyword: false, relevance: relevance(row, long),
    });
  }
  if (short.length) {
    const rows = all(db, `SELECT v.id, v.title, v.content, v.keywords_json FROM memory_vault v
      WHERE ${sql} AND EXISTS(SELECT 1 FROM json_each(?) AS token WHERE
        v.title LIKE token.value ESCAPE '!' OR v.content LIKE token.value ESCAPE '!' OR v.keywords_json LIKE token.value ESCAPE '!')
      ORDER BY ${vaultOrder}`, ...params, JSON.stringify(short.map(likePattern)));
    for (const row of rows) {
      const id = String(row.id);
      const hit = hits.get(id);
      const score = relevance(row, short);
      hits.set(id, { id, bm25: hit?.bm25 ?? 0, trigram: hit?.trigram ?? false, keyword: true, relevance: (hit?.relevance ?? 0) + score });
    }
  }
  return [...hits.values()].sort((a, b) => b.relevance - a.relevance || a.bm25 - b.bm25 || a.id.localeCompare(b.id)).slice(0, 100);
}

function relevance(row: { title?: unknown; content?: unknown; keywords_json?: unknown }, terms: string[]) {
  const title = String(row.title).toLowerCase();
  const content = String(row.content).toLowerCase();
  const raw: unknown = JSON.parse(String(row.keywords_json));
  const keywords = Array.isArray(raw) ? raw.map((word) => String(word).toLowerCase()) : [];
  return terms.reduce((sum, term) => {
    const weight = keywords.includes(term) ? 10 : title.includes(term) ? 5 : content.includes(term) ? 1 : 0;
    return sum + weight * (Array.from(term).length - 1);
  }, 0);
}

const header = '【长期剧情回忆】\n';
export function packRecall(rows: VaultRecall[], config: ChatVaultConfig) {
  const lines: string[] = [];
  const trace = rows.map((item): VaultRecall => {
    if (lines.length >= config.max_recall_items) return { ...item, skipped: 'item_limit' };
    const { title, content } = item.entry;
    const line = '- ' + title.replace(/\s+/g, ' ') + '：' + content.replace(/\s+/g, ' ');
    if (tokenCounter.countMessage({ role: 'system', content: header + [...lines, line].join('\n') }) > config.max_recall_tokens) {
      return { ...item, skipped: 'token_budget' };
    }
    lines.push(line);
    return item;
  });
  return { content: lines.length ? header + lines.join('\n') : '', trace };
}
