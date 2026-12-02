import type { ArtStyle, ImagePromptDialect, ImageProvider } from '@tavern/shared';

export interface StyleProfile {
  natural: string;
  booru_tags: string;
}

/** Rich, anti-plastic art direction profiles for each built-in visual style. */
export const STYLE_PROFILES: Readonly<Record<ArtStyle, StyleProfile>> = {
  anime: {
    natural: 'refined Japanese visual novel illustration, crisp expressive linework, luminous cel-and-soft shading, delicate eye detail, cohesive atmospheric color grading, natural non-plastic skin rendering',
    booru_tags: 'anime style, visual novel CG, clean lineart, soft cel shading, detailed eyes, atmospheric lighting, cohesive color palette',
  },
  painterly: {
    natural: 'semi-impasto fantasy illustration, visible expressive brushwork, soft volumetric lighting, rich fabric and surface texture, layered atmospheric depth',
    booru_tags: 'painterly, semi-impasto, fantasy illustration, visible brushstrokes, soft volumetric lighting, rich textures',
  },
  cinematic: {
    natural: '35mm cinema still, authentic natural skin texture, practical atmospheric film lighting, shallow anamorphic depth of field, restrained natural color grading, subtle film grain',
    booru_tags: 'cinematic film still, 35mm photography, natural skin texture, practical lighting, shallow depth of field, subtle film grain',
  },
  watercolor: {
    natural: 'hand-painted watercolor illustration, cold-press paper texture, translucent layered pigment washes, organic soft blooms, delicate ink accents',
    booru_tags: 'watercolor medium, hand-painted, soft granular washes, paper texture, delicate ink lines, translucent colors',
  },
  ink_wash: {
    natural: 'modern Chinese gongbi and ink-wash illustration, refined brush linework, mineral pigment accents, poetic negative space, misty atmospheric elegance',
    booru_tags: 'chinese ink wash, gongbi lineart, mineral pigment palette, poetic negative space, misty atmosphere, traditional brushwork',
  },
  noir: {
    natural: 'atmospheric neo-noir cinematic illustration, dramatic chiaroscuro rim lighting, wet urban reflections, deep shadows, restrained moody neon highlights',
    booru_tags: 'noir atmosphere, dramatic chiaroscuro, low-key lighting, rain reflections, restrained neon highlights, deep shadows',
  },
  gothic: {
    natural: 'classical dark romantic oil painting, baroque chiaroscuro lighting, rich textured canvas brushwork, antique muted palette, dramatic fabric drapery',
    booru_tags: 'gothic oil painting, baroque chiaroscuro, classical brushwork, antique muted palette, textured canvas, dramatic shadows',
  },
  retro_cel: {
    natural: '1990s theatrical anime cel animation still, hand-painted gouache background, crisp vintage cel shading, warm halation highlights, subtle analog film grain',
    booru_tags: '1990s retro anime, cel animation, hand-painted background, vintage color palette, subtle film grain',
  },
};

export const imageStyles: Readonly<Record<string, string>> = Object.fromEntries(
  (Object.entries(STYLE_PROFILES) as [ArtStyle, StyleProfile][]).map(([key, profile]) => [key, profile.natural]),
);

const booruModelPattern = /novelai|illustrious|pony|animagine|sdxl|noobai|checkpoint|wai[-_]?nsfw|flux[-_.]?anime/i;

/** Infer whether an image provider expects Danbooru-style tags or natural-language framing. */
export function resolvePromptDialect(provider?: Pick<ImageProvider, 'type' | 'default_model'>): ImagePromptDialect {
  if (!provider) return 'natural';
  if (provider.type === 'comfyui') return 'booru_tags';
  if (provider.type === 'openai_compatible' && booruModelPattern.test(provider.default_model)) return 'booru_tags';
  return 'natural';
}

export function stylePromptFor(style: string, dialect: ImagePromptDialect = 'natural'): string {
  const profile = (STYLE_PROFILES as Partial<Record<string, StyleProfile>>)[style];
  if (profile) return profile[dialect];
  return style.trim() || STYLE_PROFILES.anime[dialect];
}

export function defaultNegativePrompt(dialect: ImagePromptDialect, scope: 'character' | 'world' | 'scene' = 'scene'): string {
  if (dialect !== 'booru_tags') {
    return 'text, captions, speech bubbles, comic panels, borders, frames, logos, signatures, watermarks';
  }
  const base = 'lowres, bad anatomy, bad hands, extra fingers, missing fingers, text, watermark, signature, speech bubble, comic panel, border, cropped head, blurry, plastic skin';
  if (scope === 'character') return `${base}, multiple people, crowd`;
  if (scope === 'world') return `${base}, foreground closeup portrait, character sheet`;
  return base;
}
