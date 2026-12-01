import type { ChatVaultConfig, VaultEntry, VaultRecall } from '@tavern/shared';
import type { Database } from '../../db/connection.js';
import { embeddingText, memoryRepository } from '../../db/repositories/memory.repo.js';
import type { VaultFilter } from '../../db/repositories/memory.repo.js';
import type { Fetch } from '../providers/adapter.js';
import { backgroundWork } from '../background-work.js';
import { embed, embeddingAvailable, embeddingModel, embeddingSettings } from './embedding.js';
import { lexicalHits, packRecall } from './search.js';

export function createVault(db: Database, fetcher: Fetch = fetch, work = backgroundWork()) {
  const repo = memoryRepository(db);
  const settings = embeddingSettings(db);
  const queue = new Map<string, VaultEntry>();
  let running = 0;
  function drain() {
    while (!work.paused && running < 4 && queue.size) {
      const entry = queue.values().next().value!;
      queue.delete(entry.id);
      running++;
      void work.run(async (signal) => {
        const config = settings.read();
        const vector = await embed(fetcher, config, embeddingText(entry), false, signal);
        if (!signal.aborted && vector && embeddingModel(settings.read()) === embeddingModel(config)) repo.writeEmbedding(entry, embeddingModel(config), vector);
      })?.finally(() => { running--; drain(); });
    }
  }
  function index(entry: VaultEntry) {
    if (work.paused) return;
    if (queue.size >= 512) queue.delete(queue.keys().next().value!);
    queue.set(entry.id, entry);
    drain();
  }
  async function search(filter: VaultFilter, query: string, includePinned = true): Promise<VaultRecall[]> {
    const lexical = lexicalHits(db, filter, query);
    const config = settings.read();
    const vectors = embeddingAvailable(config) && query.trim() ? repo.vectors(filter, embeddingModel(config)) : [];
    const queryVector = vectors.length ? await embed(fetcher, config, query.slice(0, 4000), true) : undefined;
    const ranked = queryVector ? vectors.flatMap(({ id, embedding_json }) => {
      try {
        const vector: unknown = JSON.parse(String(embedding_json));
        if (!Array.isArray(vector) || vector.length !== queryVector.length) return [];
        const cosine = queryVector.reduce((sum, weight, index) => sum + weight * Number(vector[index]), 0);
        return cosine > 0 && Number.isFinite(cosine) ? [{ id: String(id), cosine }] : [];
      } catch { return []; }
    }).sort((a, b) => b.cosine - a.cosine || a.id.localeCompare(b.id)).slice(0, 100) : [];
    const pinned = includePinned ? repo.list(filter).filter(({ pinned }) => pinned) : [];
    const ids = new Set([...lexical.map(({ id }) => id), ...ranked.map(({ id }) => id), ...pinned.map(({ id }) => id)]);
    const result: VaultRecall[] = [...ids].flatMap((id) => {
      const entry = repo.get(id);
      // Recheck scope after the asynchronous query embedding.
      if (!entry || (filter.characterId && filter.characterId !== entry.character_id)
        || (filter.kind && filter.kind !== entry.kind)
        || (filter.chatId && (filter.inherit === false || entry.scope === 'chat') && filter.chatId !== entry.source_chat_id)) return [];
      const wordIndex = lexical.findIndex((hit) => hit.id === id);
      const vectorIndex = ranked.findIndex((hit) => hit.id === id);
      const reasons: VaultRecall['reasons'] = [];
      if (entry.pinned) reasons.push('pinned');
      if (lexical[wordIndex]?.trigram) reasons.push('trigram');
      if (lexical[wordIndex]?.keyword) reasons.push('keyword');
      if (vectorIndex >= 0) reasons.push('embedding');
      const score = queryVector
        ? (wordIndex < 0 ? 0 : 1 / (61 + wordIndex)) + (vectorIndex < 0 ? 0 : 1 / (61 + vectorIndex)) + entry.importance * 0.05
        : wordIndex < 0 ? 0 : 1 / (1 + wordIndex);
      return [{ entry, reasons, score, ...(wordIndex >= 0 && { lexicalRank: wordIndex + 1 }), ...(vectorIndex >= 0 && { vectorRank: vectorIndex + 1 }) }];
    });
    return result.sort((a, b) => Number(includePinned && b.entry.pinned) - Number(includePinned && a.entry.pinned)
      || b.score - a.score || b.entry.importance - a.entry.importance || b.entry.updated_at.localeCompare(a.entry.updated_at));
  }
  return {
    repo, settings, index, search, clearQueue: () => queue.clear(),
    async recall(filter: VaultFilter, query: string, config: ChatVaultConfig) {
      if (!config.enabled) return { content: '', trace: [] as VaultRecall[] };
      return packRecall(await search(filter, query), config);
    },
  };
}
export type VaultService = ReturnType<typeof createVault>;
