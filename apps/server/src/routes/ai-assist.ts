import {
  aiCharacterDraftSchema, aiGenerateCharacterRequestSchema, aiGenerateLorebookRequestSchema, aiLoreEntrySchema,
} from '@tavern/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { generateDraft, InvalidDraft } from '../core/ai-assist/index.js';
import { characterCraftGuidelines, loreEntryCraftGuidelines, worldbookCraftGuidelines } from '../core/ai-assist/craft-guidelines.js';
import type { createAdapters } from '../core/providers/index.js';
import type { Repositories } from '../db/repositories/index.js';
import { ApiError, parse, readJson, requireFound } from './http.js';

const entry = '{ "name": string, "keys": [string, ...], "content": string, "position": "after_char" | "before_char" | "top" | "bottom" | "at_depth" }';
const languageName = { zh: 'Simplified Chinese', en: 'English' };

export function aiAssistRoutes(repos: Repositories, adapters: ReturnType<typeof createAdapters>) {
  async function draft<T>(
    schema: z.ZodType<T>, instructions: string, input: unknown,
    options: { provider_id?: string; model_override?: string; chat_id?: string }, signal: AbortSignal,
  ) {
    const chat = options.chat_id ? requireFound(repos.chats.get(options.chat_id), 'Chat') : undefined;
    const provider = options.provider_id ? requireFound(repos.providers.get(options.provider_id), 'Provider')
      : (chat?.provider_id ? repos.providers.get(chat.provider_id) : undefined) ?? repos.providers.getDefault();
    const model = options.model_override || (!options.provider_id ? chat?.model_override : undefined) || provider?.default_model;
    if (!provider || !model) throw new ApiError(409, 'PROVIDER_REQUIRED', 'Configure a provider and model first');
    try {
      return await generateDraft({ adapter: adapters[provider.type], provider, model, schema, instructions, input,
        signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]) });
    } catch (error) {
      if (error instanceof InvalidDraft) throw new ApiError(502, 'INVALID_AI_DRAFT', 'The model could not produce a valid draft');
      throw new ApiError(502, 'AI_ASSIST_UPSTREAM', 'Draft generation failed with the selected provider');
    }
  }
  return new Hono()
    .post('/character', async (c) => {
      const input = parse(aiGenerateCharacterRequestSchema, await readJson(c));
      const { idea, style, language, with_lorebook } = input;
      const schema = with_lorebook ? aiCharacterDraftSchema : aiCharacterDraftSchema.extend({ lore_entries: z.tuple([]).default([]) });
      const instructions = [
        'Create a playable roleplay character in ' + languageName[language]
          + '. Output keys name, description, personality, scenario, first_mes (all nonempty strings), alternate_greetings and tags (string arrays). '
          + (with_lorebook ? 'Include 1–5 lore_entries using objects ' + entry : 'Leave lore_entries empty.'),
        characterCraftGuidelines(language),
        ...(with_lorebook ? [loreEntryCraftGuidelines(language)] : []),
      ].join('\n');
      const result = await draft(schema, instructions, { idea, style }, input, c.req.raw.signal);
      return c.json(result);
    })
    .post('/lorebook', async (c) => {
      const input = parse(aiGenerateLorebookRequestSchema, await readJson(c));
      const { topic, count, language, character_id } = input;
      const card = character_id ? requireFound(repos.characters.get(character_id), 'Character') : undefined;
      const background = card && { name: card.name, description: card.description.slice(0, 4000), scenario: card.scenario.slice(0, 2000) };
      const schema = z.object({ entries: z.array(aiLoreEntrySchema).length(count) });
      const instructions = [
        'Write exactly ' + count + ' worldbook entries in ' + languageName[language]
          + '. Use the key entries with an array of ' + entry,
        worldbookCraftGuidelines(language),
      ].join('\n');
      return c.json(await draft(schema, instructions, { topic, background }, input, c.req.raw.signal));
    });
}
