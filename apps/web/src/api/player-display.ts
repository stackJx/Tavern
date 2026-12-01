import { pacingConfigSchema } from '@tavern/shared';
import type { Character, ChatDetail, PlayerCharacter, PublicProvider } from '@tavern/shared';

// UI defaults for the shared transcript components. The player wire DTO remains
// the server's projected type, with no creator settings or upstream credentials.
export function playerCard(card: PlayerCharacter): Character {
  return {
    ...card, description: '', personality: '', scenario: '', mes_example: '', system_prompt: '',
    post_history_instructions: '', embedded_lorebook_id: null, extensions: {}, hide_reasoning_for_players: true,
    voice_config: { enabled: false, tts_provider_id: null, voice_id: '', model: '', speed: 1, speak_mode: 'all' },
    state_config: { mode: 'none', fields: [], update_instruction: '', sandbox_html: '', hide_state_block: true, hud_position: 'top' },
  };
}

function playerProvider(provider: Pick<PublicProvider, 'id' | 'name'>, model: string | null): PublicProvider {
  return { id: provider.id, name: provider.name, type: 'openai_compatible', base_url: '', default_model: model ?? '',
    models_cache: [], models_meta: [], exposed_to_players: true, allowed_models: [], is_default: false,
    created_at: '', updated_at: '', has_api_key: false, api_key_masked: null, extra_header_names: [] };
}

export function chatDisplay(detail: ChatDetail): ChatDetail {
  if ('visual_config' in detail) return detail;
  const data = detail as ChatDetail;
  return {
    ...data, character: playerCard(data.character), provider: data.provider ? playerProvider(data.provider, data.model) : null, preset: null,
    owner_user_id: null, preset_id: null, author_note: '', author_note_depth: 2, author_note_role: 'system', active_lorebook_ids: [],
    state_enabled: false, memory: null,
    pacing_config: data.pacing_config ?? pacingConfigSchema.parse({}),
    vault_config: { enabled: false, inherit_character_vault: false, max_recall_items: 4, max_recall_tokens: 600, auto_extract_on_compact: false },
    visual_config: { vn_mode: false, ambience_path: null, ambience_volume: 0.35,
      background_path: null, background_blur: 6, background_dim: 0.68, portrait_mode: 'off', portrait_asset_path: null, auto_expression: false },
    memory_config: { enabled: false, mode: 'manual', compact_threshold_ratio: 0.72, min_messages_to_compact: 8,
      keep_recent_messages: 6, skip_compacted_history: true, provider_id: null, model_override: null, max_summary_tokens: 800, custom_prompt: '' },
    ...(data.speakers && { speakers: Object.fromEntries(Object.entries(data.speakers).map(([id, card]) => [id, playerCard(card)])) }),
    ...(data.participants && { participants: data.participants.map((member) => ({ ...member, character: member.character && playerCard(member.character) })) }),
  };
}
