import { imageProviderSchema, ttsProviderSchema } from '@tavern/shared';
import { imageJobRepository } from './image-job.repo.js';
import { defaultRecords } from './default-records.js';
import { regexRepository } from './regex.repo.js';
import type { Database } from '../connection.js';
import { aiCreatorRepository } from './ai-creator.repo.js';
import { characterRepository } from './character.repo.js';
import { chatRepository } from './chat.repo.js';
import { lorebookRepository } from './lorebook.repo.js';
import { personaRepository } from './persona.repo.js';
import { presetRepository } from './preset.repo.js';
import { providerRepository } from './provider.repo.js';

export function createRepositories(db: Database) {
  return {
    imageJobs: imageJobRepository(db),
    aiCreator: aiCreatorRepository(db),
    regex: regexRepository(db),
    characters: characterRepository(db),
    chats: chatRepository(db),
    lorebooks: lorebookRepository(db),
    personas: personaRepository(db),
    presets: presetRepository(db),
    providers: providerRepository(db),
    imageProviders: defaultRecords(db, 'image_providers', imageProviderSchema, { extra_headers: {} }),
    ttsProviders: defaultRecords(db, 'tts_providers', ttsProviderSchema, { extra_headers: {} }),
  };
}

export type Repositories = ReturnType<typeof createRepositories>;
