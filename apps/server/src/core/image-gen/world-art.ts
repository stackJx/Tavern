import type { LorebookWithEntries, WorldArtTarget } from '@tavern/shared';
import { refineArtPrompt } from './character-art.js';
import type { ArtPromptContext, ArtPromptOptions } from './character-art.js';

const compositions = {
  cover: 'Wide establishing illustration for a fictional world, iconic geography, atmosphere and distinctive visual motifs',
  scene: 'Atmospheric environment illustration, wide cinematic composition, layered depth and coherent environmental lighting',
  entry: 'Concept illustration of a place, object or faction, clear focal point and atmospheric surroundings',
};

export function buildWorldArtPrompt(context: ArtPromptContext,
  book: Pick<LorebookWithEntries, 'name' | 'description'> & {
    entries: (Pick<LorebookWithEntries['entries'][number], 'id' | 'name' | 'keys' | 'content'> & { enabled?: boolean })[];
  }, options: ArtPromptOptions & { target: WorldArtTarget; title?: string; entry_id?: string }) {
  const relevant = options.target === 'entry' ? book.entries.filter(({ id }) => id === options.entry_id)
    : book.entries.filter(({ enabled }) => enabled !== false).slice(0, 8);
  return refineArtPrompt(context, options, compositions[options.target], {
    world: book.name, overview: book.description.slice(0, 1500), scene: options.title ?? '',
    details: relevant.map(({ name, keys, content }) => [name, keys.join(', '), content.slice(0, 450)].join(' ')),
  });
}

export function hasLorebookArt(book: LorebookWithEntries | undefined, path: string) {
  return Boolean(book && (book.cover_path === path || book.assets.some(({ asset_path }) => asset_path === path)
    || book.entries.some(({ image_path }) => image_path === path)));
}
