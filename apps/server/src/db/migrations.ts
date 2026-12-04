import type { Database } from './connection.js';
import { one, run, transaction } from './connection.js';

const bootstrapSql = `
-- 1. 迁移记录表
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;

const initialSchema = `
CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT 'chara_card_v2', -- 'chara_card_v1' | 'chara_card_v2' | 'chara_card_v3' | 'custom'
  avatar_path TEXT,                           -- 相对 DATA_DIR/assets 的路径，如 '<charId>/avatar.png'
  description TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  scenario TEXT NOT NULL DEFAULT '',
  first_mes TEXT NOT NULL DEFAULT '',
  mes_example TEXT NOT NULL DEFAULT '',
  creator_notes TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  post_history_instructions TEXT NOT NULL DEFAULT '',
  alternate_greetings_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  creator TEXT NOT NULL DEFAULT '',
  character_version TEXT NOT NULL DEFAULT '',
  assets_json TEXT NOT NULL DEFAULT '[]',     -- CCv3 assets 元数据数组
  extensions_json TEXT NOT NULL DEFAULT '{}', -- 保留三方扩展字段以便无损导出
  embedded_lorebook_id TEXT,                  -- 若导入时携带 character_book 则自动创建并关联
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (embedded_lorebook_id) REFERENCES lorebooks(id) ON DELETE SET NULL
);

-- 3. 世界书表
CREATE TABLE IF NOT EXISTS lorebooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scan_depth INTEGER NOT NULL DEFAULT 4,
  token_budget INTEGER NOT NULL DEFAULT 2048,
  recursive_scanning INTEGER NOT NULL DEFAULT 0,   -- 0 | 1
  max_recursion_steps INTEGER NOT NULL DEFAULT 3,
  is_global INTEGER NOT NULL DEFAULT 0,            -- 1 表示所有对话默认启用
  extensions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 4. 世界书条目表
CREATE TABLE IF NOT EXISTS lorebook_entries (
  id TEXT PRIMARY KEY,
  lorebook_id TEXT NOT NULL,
  uid INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  keys_json TEXT NOT NULL DEFAULT '[]',
  secondary_keys_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,              -- 0 | 1
  constant INTEGER NOT NULL DEFAULT 0,             -- 0 | 1 (常驻触发)
  selective INTEGER NOT NULL DEFAULT 1,            -- 0 | 1 (启用二级关键词)
  selective_logic TEXT NOT NULL DEFAULT 'and_any', -- 'and_any' | 'not_all' | 'not_any' | 'and_all'
  use_regex INTEGER NOT NULL DEFAULT 0,            -- 0 | 1
  case_sensitive INTEGER NOT NULL DEFAULT 0,       -- 0 | 1
  insertion_order INTEGER NOT NULL DEFAULT 100,    -- 同位置桶内升序排列
  priority INTEGER NOT NULL DEFAULT 100,           -- 预算竞争时降序保留
  position TEXT NOT NULL DEFAULT 'after_char',     -- 'before_char' | 'after_char' | 'top' | 'bottom' | 'at_depth'
  depth INTEGER NOT NULL DEFAULT 4,                -- 仅 position = 'at_depth' 时有效
  role TEXT NOT NULL DEFAULT 'system',             -- 'system' | 'user' | 'assistant'
  exclude_recursion INTEGER NOT NULL DEFAULT 0,    -- 1: 不被其他条目文本递归触发
  prevent_recursion INTEGER NOT NULL DEFAULT 0,    -- 1: 自身内容不触发后续递归
  extensions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (lorebook_id) REFERENCES lorebooks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lorebook_entries_book_order
  ON lorebook_entries(lorebook_id, insertion_order);

-- 5. 角色-世界书多对多绑定表（角色附加世界书）
CREATE TABLE IF NOT EXISTS character_lorebooks (
  character_id TEXT NOT NULL,
  lorebook_id TEXT NOT NULL,
  PRIMARY KEY (character_id, lorebook_id),
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  FOREIGN KEY (lorebook_id) REFERENCES lorebooks(id) ON DELETE CASCADE
);

-- 6. 提示词预设表
CREATE TABLE IF NOT EXISTS presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  prompt_blocks_json TEXT NOT NULL,   -- PromptBlock[] JSON
  sampler_params_json TEXT NOT NULL,  -- SamplerParams JSON
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 7. 模型 Provider 表
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,                 -- 'openai_compatible' | 'anthropic' | 'gemini'
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  models_cache_json TEXT NOT NULL DEFAULT '[]',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 8. 用户人设表
CREATE TABLE IF NOT EXISTS personas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar_path TEXT,
  description TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 9. 会话表
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  character_id TEXT NOT NULL,
  persona_id TEXT,
  preset_id TEXT,
  provider_id TEXT,
  model_override TEXT,
  author_note TEXT NOT NULL DEFAULT '',
  author_note_depth INTEGER NOT NULL DEFAULT 2,
  author_note_role TEXT NOT NULL DEFAULT 'system', -- 'system' | 'user' | 'assistant'
  active_lorebook_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE SET NULL,
  FOREIGN KEY (preset_id) REFERENCES presets(id) ON DELETE SET NULL,
  FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_chats_character_updated
  ON chats(character_id, updated_at DESC);

-- 10. 消息表（为 Phase 2 分支树与 Swipe 预留字段）
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  parent_id TEXT,                                 -- Phase 2 树形分支预留，MVP 指向前一条消息或 NULL
  seq INTEGER NOT NULL,                           -- MVP 线性楼层序号（1, 2, 3...）
  role TEXT NOT NULL,                             -- 'user' | 'assistant' | 'system'
  content TEXT NOT NULL,
  swipes_json TEXT NOT NULL DEFAULT '[]',         -- MVP 同步写入 [content]
  active_swipe_index INTEGER NOT NULL DEFAULT 0,  -- MVP 固定为 0
  token_count INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',       -- 存放 reasoning, model, usage 等
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_chat_seq
  ON messages(chat_id, seq ASC);
`;

const branchingAndMemorySql = `
-- Migration v3: branching_and_memory
ALTER TABLE chats ADD COLUMN active_leaf_message_id TEXT;
ALTER TABLE chats ADD COLUMN memory_config_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_messages_chat_parent
  ON messages(chat_id, parent_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS chat_memories (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  covered_until_message_id TEXT,
  covered_message_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'auto', -- 'auto' | 'manual'
  model TEXT NOT NULL DEFAULT '',
  token_count INTEGER NOT NULL DEFAULT 0,
  saved_tokens INTEGER NOT NULL DEFAULT 0,
  is_stale INTEGER NOT NULL DEFAULT 0, -- 0 | 1 (检查点前原文被编辑时标脏)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (covered_until_message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_memories_chat_created
  ON chat_memories(chat_id, created_at DESC);
`;

const regexVisualsAndSecuritySql = `
-- Migration v4: regex_visuals_and_security
CREATE TABLE IF NOT EXISTS regex_scripts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global', -- 'global' | 'character'
  character_id TEXT,
  find_regex TEXT NOT NULL,
  replace_string TEXT NOT NULL DEFAULT '',
  trim_strings_json TEXT NOT NULL DEFAULT '[]',
  apply_to_user INTEGER NOT NULL DEFAULT 0,    -- 0 | 1
  apply_to_ai INTEGER NOT NULL DEFAULT 1,      -- 0 | 1
  apply_to_display INTEGER NOT NULL DEFAULT 1, -- 0 | 1 (仅前端展示态替换，不改原文)
  apply_to_prompt INTEGER NOT NULL DEFAULT 0,  -- 0 | 1 (发送给模型组装历史时替换)
  min_depth INTEGER,                           -- nullable: 仅应用于距末尾 >= min_depth 的消息
  max_depth INTEGER,                           -- nullable: 仅应用于距末尾 <= max_depth 的消息
  enabled INTEGER NOT NULL DEFAULT 1,          -- 0 | 1
  sort_order INTEGER NOT NULL DEFAULT 100,
  extensions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_regex_scripts_scope_order
  ON regex_scripts(scope, character_id, sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE chats ADD COLUMN visual_config_json TEXT NOT NULL DEFAULT '{}';
`;

const stateHudAndSandboxSql = `
ALTER TABLE characters ADD COLUMN state_config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE chats ADD COLUMN state_enabled INTEGER;

CREATE TABLE IF NOT EXISTS message_states (
  message_id TEXT NOT NULL,
  swipe_index INTEGER NOT NULL DEFAULT 0,
  chat_id TEXT NOT NULL,
  state_json TEXT NOT NULL DEFAULT '{}',
  delta_json TEXT NOT NULL DEFAULT '{}',
  errors_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'initial',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (message_id, swipe_index),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_message_states_chat ON message_states(chat_id);
`;

const ttsAndGroupChatsSql = `
CREATE TABLE IF NOT EXISTS tts_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  default_voice TEXT NOT NULL DEFAULT '',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE characters ADD COLUMN voice_config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE chats ADD COLUMN chat_mode TEXT NOT NULL DEFAULT 'single';
ALTER TABLE chats ADD COLUMN group_config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE messages ADD COLUMN speaker_character_id TEXT;

CREATE TABLE IF NOT EXISTS chat_participants (
  chat_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  talkativeness REAL NOT NULL DEFAULT 0.6,
  muted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, character_id),
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chat_participants_chat_order ON chat_participants(chat_id, sort_order ASC);
`;

const longTermMemoryAndVnTheaterSql = `
CREATE TABLE IF NOT EXISTS memory_vault (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  source_chat_id TEXT,
  source_message_id TEXT,
  scope TEXT NOT NULL DEFAULT 'character',
  kind TEXT NOT NULL DEFAULT 'episode',
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  keywords_json TEXT NOT NULL DEFAULT '[]',
  importance INTEGER NOT NULL DEFAULT 3,
  pinned INTEGER NOT NULL DEFAULT 0,
  embedding_json TEXT,
  embedding_model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  FOREIGN KEY (source_chat_id) REFERENCES chats(id) ON DELETE SET NULL,
  FOREIGN KEY (source_message_id) REFERENCES messages(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_vault_char_rank
  ON memory_vault(character_id, scope, pinned DESC, importance DESC, updated_at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS memory_vault_fts USING fts5(
  memory_id UNINDEXED, title, content, keywords, tokenize='trigram'
);
CREATE TABLE IF NOT EXISTS image_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  default_style TEXT NOT NULL DEFAULT 'anime',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS message_illustrations (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  swipe_index INTEGER NOT NULL DEFAULT 0,
  chat_id TEXT NOT NULL,
  asset_path TEXT NOT NULL,
  prompt_used TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT '',
  provider_name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_message_illustrations_msg_swipe
  ON message_illustrations(message_id, swipe_index);
CREATE INDEX IF NOT EXISTS idx_message_illustrations_chat ON message_illustrations(chat_id);
ALTER TABLE chats ADD COLUMN vault_config_json TEXT NOT NULL DEFAULT '{}';
`;

const cloudHostingAndShieldSql = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'player',
  status TEXT NOT NULL DEFAULT 'active',
  daily_message_limit INTEGER,
  daily_token_limit INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS user_usage_daily (
  user_id TEXT NOT NULL,
  date_utc TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, date_utc),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS security_audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  ip TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  target_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_audit_created ON security_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_audit_user ON security_audit_logs(user_id, created_at DESC);
ALTER TABLE characters ADD COLUMN is_protected INTEGER NOT NULL DEFAULT 1;
ALTER TABLE characters ADD COLUMN is_published INTEGER NOT NULL DEFAULT 1;
ALTER TABLE characters ADD COLUMN hide_reasoning_for_players INTEGER NOT NULL DEFAULT 1;
ALTER TABLE lorebooks ADD COLUMN is_protected INTEGER NOT NULL DEFAULT 1;
ALTER TABLE presets ADD COLUMN is_protected INTEGER NOT NULL DEFAULT 1;
ALTER TABLE providers ADD COLUMN exposed_to_players INTEGER NOT NULL DEFAULT 1;
ALTER TABLE providers ADD COLUMN allowed_models_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE chats ADD COLUMN owner_user_id TEXT;
ALTER TABLE personas ADD COLUMN owner_user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_chats_owner_updated ON chats(owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_personas_owner ON personas(owner_user_id);
`;

const aiCreatorSql = `
CREATE TABLE IF NOT EXISTS ai_creator_sessions (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT,
  kind TEXT NOT NULL DEFAULT 'character',
  title TEXT NOT NULL,
  target_character_id TEXT,
  target_lorebook_id TEXT,
  language TEXT NOT NULL DEFAULT 'zh',
  provider_id TEXT,
  model_override TEXT,
  with_lorebook INTEGER NOT NULL DEFAULT 1,
  locked_fields_json TEXT NOT NULL DEFAULT '[]',
  current_draft_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (target_character_id) REFERENCES characters(id) ON DELETE SET NULL,
  FOREIGN KEY (target_lorebook_id) REFERENCES lorebooks(id) ON DELETE SET NULL,
  FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_creator_sessions_updated ON ai_creator_sessions(kind, updated_at DESC);
CREATE TABLE IF NOT EXISTS ai_creator_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  draft_snapshot_json TEXT,
  changed_fields_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES ai_creator_sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ai_creator_turns_session_seq ON ai_creator_turns(session_id, seq ASC);
`;

const managementAndArtSql = `
ALTER TABLE lorebooks ADD COLUMN cover_path TEXT;
ALTER TABLE lorebooks ADD COLUMN assets_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE lorebook_entries ADD COLUMN image_path TEXT;
ALTER TABLE ai_creator_sessions ADD COLUMN draft_art_path TEXT;
`;

const diagnosticsSql = `
CREATE TABLE IF NOT EXISTS diagnostic_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  level TEXT NOT NULL,
  source TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  request_id TEXT,
  code TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  stack TEXT,
  route TEXT,
  method TEXT,
  status_code INTEGER,
  duration_ms INTEGER,
  user_id TEXT,
  user_role TEXT NOT NULL DEFAULT 'local',
  client_meta_json TEXT NOT NULL DEFAULT '{}',
  breadcrumbs_json TEXT NOT NULL DEFAULT '[]',
  context_json TEXT NOT NULL DEFAULT '{}',
  resolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_diagnostic_events_created_at ON diagnostic_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_diagnostic_events_fingerprint ON diagnostic_events(fingerprint, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_diagnostic_events_request_id ON diagnostic_events(request_id);
CREATE INDEX IF NOT EXISTS idx_diagnostic_events_resolved_level ON diagnostic_events(resolved, level, created_at DESC);

CREATE TABLE IF NOT EXISTS telemetry_metrics (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  request_id TEXT,
  status_code INTEGER,
  ok INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER NOT NULL,
  ttfb_ms INTEGER,
  error_code TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_telemetry_metrics_created_at ON telemetry_metrics(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_telemetry_metrics_kind_name ON telemetry_metrics(kind, name, created_at DESC);
`;

const pacingSql = `
ALTER TABLE chats ADD COLUMN pacing_config_json TEXT NOT NULL DEFAULT '{}';
`;

const imageJobsSql = `
CREATE TABLE IF NOT EXISTS image_jobs (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL DEFAULT '',
  request_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT NULL,
  error_code TEXT NULL,
  error_message TEXT NULL,
  started_at TEXT NULL,
  finished_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_image_jobs_status_updated ON image_jobs(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_image_jobs_dedupe ON image_jobs(dedupe_key, status);
CREATE INDEX IF NOT EXISTS idx_image_jobs_target ON image_jobs(kind, target_id, created_at DESC);
`;

const qwenThinkingSql = `
ALTER TABLE providers ADD COLUMN qwen_thinking_mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE providers ADD COLUMN qwen_thinking_transport TEXT NOT NULL DEFAULT 'chat_template';
`;

const creatorJobsSql = `
CREATE TABLE IF NOT EXISTS creator_jobs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES ai_creator_sessions(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  input_json TEXT,
  snapshot_json TEXT,
  provider_id TEXT NOT NULL,
  provider_signature TEXT NOT NULL,
  model TEXT NOT NULL,
  base_revision TEXT NOT NULL,
  status TEXT NOT NULL,
  phase TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  warning TEXT,
  error_json TEXT,
  result_json TEXT,
  applied INTEGER NOT NULL DEFAULT 0,
  history_saved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(session_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_creator_jobs_session_created ON creator_jobs(session_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_creator_jobs_session_active ON creator_jobs(session_id)
  WHERE status IN ('queued', 'running', 'cancelling');
`;

export const schemaVersion = 15;

export function migrate(db: Database) {
  transaction(db, () => {
    db.exec(bootstrapSql);
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 1)) {
      db.exec(initialSchema);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 1, 'initial_schema', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 2)) {
      db.exec("ALTER TABLE providers ADD COLUMN models_meta_json TEXT NOT NULL DEFAULT '[]'");
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 2, 'provider_model_metadata', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 3)) {
      db.exec(branchingAndMemorySql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 3, 'branching_and_memory', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 4)) {
      db.exec(regexVisualsAndSecuritySql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 4, 'regex_visuals_and_security', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 5)) {
      db.exec(stateHudAndSandboxSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 5, 'state_hud_and_sandbox', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 6)) {
      db.exec(ttsAndGroupChatsSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 6, 'tts_and_group_chats', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 7)) {
      db.exec(longTermMemoryAndVnTheaterSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 7, 'long_term_memory_and_vn_theater', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 8)) {
      db.exec(cloudHostingAndShieldSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 8, 'cloud_hosting_and_shield', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 9)) {
      db.exec(aiCreatorSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 9, 'ai_creator_sessions', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 10)) {
      db.exec(managementAndArtSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 10, 'management_and_world_character_art', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 11)) {
      db.exec(diagnosticsSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 11, 'diagnostics_and_telemetry', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 12)) {
      db.exec(pacingSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 12, 'pacing_and_prompt_quality', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 13)) {
      db.exec(imageJobsSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 13, 'async_image_jobs', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 14)) {
      db.exec(qwenThinkingSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 14, 'qwen_thinking_control', new Date().toISOString());
    }
    if (!one(db, 'SELECT version FROM schema_migrations WHERE version = ?', 15)) {
      db.exec(creatorJobsSql);
      run(db, 'INSERT INTO schema_migrations VALUES (?, ?, ?)', 15, 'reliable_creator_jobs', new Date().toISOString());
    }
  });
}
