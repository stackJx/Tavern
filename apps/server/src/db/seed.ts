import { characterInputSchema, personaInputSchema, presetInputSchema } from '@tavern/shared';
import { one, run, transaction } from './connection.js';
import type { Database } from './connection.js';
import { createRepositories } from './repositories/index.js';

export function seed(db: Database) {
  transaction(db, () => {
    // Version 0 records the one-time seed without adding a table to the MVP schema.
    if (one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 0)) return;
    const { characters, personas, presets } = createRepositories(db);
    if (!presets.list().length) presets.insert(presetInputSchema.parse({ name: 'Default RP Preset', is_default: true }));
    if (!personas.list().length) personas.insert(personaInputSchema.parse({ name: 'User', is_default: true }));
    if (!characters.list().length) {
      characters.insert(characterInputSchema.parse({
        name: 'Tavern Guide',
        description: 'The friendly host of the Tavern.',
        personality: 'Warm, curious, and welcoming.',
        first_mes: '欢迎来到 AI 酒馆。先在「模型接入」里配置模型，再到「角色库」导入 .png、.json 或 .charx 角色卡。你也可以在会话设置里启用世界书，让设定随对话出现。',
        alternate_greetings: ['欢迎入座。今天想从哪段故事开始？'],
      }));
    }
    run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 0, 'initial_seed', new Date().toISOString());
  });
}
