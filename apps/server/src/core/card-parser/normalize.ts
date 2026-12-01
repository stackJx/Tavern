import { cardAssetSchema, characterInputSchema, characterStateConfigSchema } from '@tavern/shared';
import type { Character, CharacterInput } from '@tavern/shared';

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function normalizeCard(raw: unknown) {
  const root = asObject(raw);
  if (!root) throw new Error('A character card must be an object');
  const wrapped = asObject(root.data);
  const spec = root.spec === 'chara_card_v3' ? 'chara_card_v3'
    : root.spec === 'chara_card_v2' || wrapped ? 'chara_card_v2' : 'chara_card_v1';
  if ((spec === 'chara_card_v3' || root.spec === 'chara_card_v2') && !wrapped) throw new Error('Missing character card data');
  const data = wrapped ?? root;
  const strings = Object.fromEntries([
    'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes',
    'system_prompt', 'post_history_instructions', 'creator', 'character_version',
  ].map((field) => [field, typeof data[field] === 'string' ? data[field] : '']));
  const alternateGreetings = Array.isArray(data.alternate_greetings) ? data.alternate_greetings.filter((v) => typeof v === 'string') : [];
  const tags = Array.isArray(data.tags) ? data.tags.filter((v) => typeof v === 'string') : [];
  const assets = Array.isArray(data.assets) ? data.assets.flatMap((asset) => {
    const parsed = cardAssetSchema.safeParse(asset);
    return parsed.success ? [parsed.data] : [];
  }) : [];
  const preserved = Object.fromEntries(
    ['nickname', 'source', 'creation_date', 'modification_date', 'group_only_greetings', 'creator_notes_multilingual']
      .filter((field) => data[field] !== undefined).map((field) => [field, data[field]]),
  );
  const extensions = asObject(data.extensions) ?? {};
  const stateConfig = characterStateConfigSchema.safeParse(data.state_config);
  const character: CharacterInput = characterInputSchema.parse({
    ...strings, name: data.name, spec, assets,
    state_config: stateConfig.success ? stateConfig.data : undefined,
    alternate_greetings: alternateGreetings, tags,
    extensions: Object.keys(preserved).length
      ? { ...extensions, tavern_ccv3: { ...asObject(extensions.tavern_ccv3), ...preserved } }
      : extensions,
  });
  return { character, characterBook: asObject(data.character_book) };
}

export function exportCard(character: Character, characterBook?: object) {
  const {
    id: _id, spec: _spec, avatar_path: _avatar, created_at: _createdAt, updated_at: _updatedAt,
    embedded_lorebook_id: _book, assets, extensions, state_config, voice_config: _voice, is_protected: _protected, is_published: _published, hide_reasoning_for_players: _hidden, ...data
  } = character;
  return {
    spec: 'chara_card_v2', spec_version: '2.0',
    data: {
      ...data,
      ...(state_config.mode !== 'none' || state_config.fields.length || state_config.sandbox_html || state_config.update_instruction
        ? { state_config } : {}),
      extensions: assets.length
        ? { ...extensions, tavern_ccv3: { ...asObject(extensions.tavern_ccv3), assets } }
        : extensions,
      ...(characterBook ? { character_book: characterBook } : {}),
    },
  } as const;
}
