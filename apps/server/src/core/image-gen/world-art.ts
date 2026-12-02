import type { LorebookWithEntries, WorldArtTarget } from '@tavern/shared';
import { refineArtPrompt } from './character-art.js';
import type { ArtPromptContext, ArtPromptOptions } from './character-art.js';

const compositions: Record<WorldArtTarget, string> = {
  cover: 'Environment-first wide establishing illustration for a fictional world, iconic architecture and geography, layered foreground-midground-background depth, calmer lower third for title readability, no unrequested foreground closeup portraits',
  scene: 'Wide cinematic atmospheric environment illustration, layered spatial depth, coherent natural or practical lighting, calm lower composition area suitable for dialogue overlay, no unrequested foreground closeup characters',
  entry: 'Focused concept illustration of a place, artifact, or faction emblem, strong central focal point, rich material textures and atmospheric surroundings',
};

export function buildWorldArtPrompt(
  context: ArtPromptContext,
  book: Pick<LorebookWithEntries, 'name' | 'description'> & {
    entries: (Pick<LorebookWithEntries['entries'][number], 'id' | 'name' | 'keys' | 'content'> & { enabled?: boolean })[];
  },
  options: ArtPromptOptions & { target: WorldArtTarget; title?: string; entry_id?: string },
) {
  const relevant = options.target === 'entry' ? book.entries.filter(({ id }) => id === options.entry_id)
    : book.entries.filter(({ enabled }) => enabled !== false).slice(0, 8);
  return refineArtPrompt(context, options, compositions[options.target], {
    world: book.name,
    overview: book.description.slice(0, 1500),
    scene: options.title ?? '',
    details: relevant.map(({ name, keys, content }) => [name, keys.join(', '), content.slice(0, 450)].join(' ')),
  }, 'world');
}

export function hasLorebookArt(book: LorebookWithEntries | undefined, path: string) {
  return Boolean(book && (book.cover_path === path || book.assets.some(({ asset_path }) => asset_path === path)
    || book.entries.some(({ image_path }) => image_path === path)));
}
