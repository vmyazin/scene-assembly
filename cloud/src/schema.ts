export const JOB_OBJECT_CLEANUP_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_job_object_cleanup (
  job_id TEXT PRIMARY KEY REFERENCES account_jobs(id) ON DELETE CASCADE,
  next_check_at INTEGER,
  cleanup_until INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS account_job_object_cleanup_due
  ON account_job_object_cleanup(next_check_at);
`;

const BASE_LOCAL_SCHEMA = "CREATE TABLE IF NOT EXISTS account_users (\n  id TEXT PRIMARY KEY,\n  google_subject TEXT NOT NULL UNIQUE,\n  email TEXT NOT NULL,\n  name TEXT NOT NULL,\n  picture TEXT,\n  relaxed_consent_at INTEGER,\n  relaxed_policy_version INTEGER,\n  created_at INTEGER NOT NULL\n);\nCREATE TABLE IF NOT EXISTS account_sessions (\n  token_hash TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  expires_at INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions(expires_at);\nCREATE TABLE IF NOT EXISTS account_oauth (\n  state_hash TEXT PRIMARY KEY,\n  binding_hash TEXT NOT NULL,\n  verifier TEXT NOT NULL,\n  nonce TEXT NOT NULL,\n  return_to TEXT NOT NULL,\n  expires_at INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS account_oauth_expiry ON account_oauth(expires_at);\nCREATE TABLE IF NOT EXISTS account_connections (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  provider TEXT NOT NULL,\n  ciphertext TEXT NOT NULL,\n  nonce TEXT NOT NULL,\n  key_version TEXT NOT NULL,\n  revision INTEGER NOT NULL DEFAULT 1,\n  hint TEXT NOT NULL,\n  updated_at INTEGER NOT NULL,\n  UNIQUE(user_id, provider)\n);\nCREATE TABLE IF NOT EXISTS account_storage (\n  user_id TEXT PRIMARY KEY REFERENCES account_users(id) ON DELETE CASCADE,\n  limit_bytes INTEGER NOT NULL DEFAULT 1000000000,\n  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes >= 0),\n  reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK(reserved_bytes >= 0),\n  active_jobs INTEGER NOT NULL DEFAULT 0 CHECK(active_jobs >= 0)\n);\nCREATE TABLE IF NOT EXISTS account_jobs (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  request_token TEXT NOT NULL,\n  request_digest TEXT NOT NULL,\n  connection_id TEXT,\n  connection_revision INTEGER,\n  provider TEXT NOT NULL,\n  request_json TEXT NOT NULL,\n  state TEXT NOT NULL DEFAULT 'queued',\n  provider_task TEXT,\n  result_json TEXT,\n  error_code TEXT,\n  failure_reason TEXT,\n  failure_detail TEXT,\n  agent_id TEXT,\n  reservation_bytes INTEGER NOT NULL,\n  reservation_accounted INTEGER NOT NULL DEFAULT 0,\n  workflow_attempt INTEGER NOT NULL DEFAULT 0,\n  dispatched INTEGER NOT NULL DEFAULT 0,\n  deleted INTEGER NOT NULL DEFAULT 0,\n  created_at INTEGER NOT NULL,\n  updated_at INTEGER NOT NULL,\n  UNIQUE(user_id, request_token)\n);\nCREATE INDEX IF NOT EXISTS account_jobs_owner ON account_jobs(user_id, created_at DESC);\nCREATE INDEX IF NOT EXISTS account_jobs_dispatch ON account_jobs(dispatched, state);\nCREATE TABLE IF NOT EXISTS account_assets (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  job_id TEXT REFERENCES account_jobs(id) ON DELETE SET NULL,\n  object_key TEXT NOT NULL UNIQUE,\n  kind TEXT NOT NULL,\n  mime_type TEXT NOT NULL,\n  bytes INTEGER NOT NULL,\n  metadata_json TEXT NOT NULL,\n  deleted INTEGER NOT NULL DEFAULT 0,\n  created_at INTEGER NOT NULL,\n  rating TEXT CHECK (rating IN ('down','good','great'))\n);\nCREATE INDEX IF NOT EXISTS account_assets_owner ON account_assets(user_id, created_at DESC);\nCREATE TABLE IF NOT EXISTS account_uploads (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  object_key TEXT NOT NULL UNIQUE,\n  mime_type TEXT NOT NULL,\n  expected_bytes INTEGER NOT NULL,\n  state TEXT NOT NULL DEFAULT 'pending',\n  created_at INTEGER NOT NULL,\n  expires_at INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS account_uploads_owner ON account_uploads(user_id, state, expires_at);\nCREATE TABLE IF NOT EXISTS account_job_inputs (\n  job_id TEXT NOT NULL REFERENCES account_jobs(id) ON DELETE CASCADE,\n  upload_id TEXT NOT NULL REFERENCES account_uploads(id) ON DELETE CASCADE,\n  PRIMARY KEY (job_id, upload_id)\n);\nCREATE TABLE IF NOT EXISTS account_media_tokens (\n  token_hash TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  resource_id TEXT NOT NULL,\n  purpose TEXT NOT NULL,\n  job_id TEXT REFERENCES account_jobs(id) ON DELETE CASCADE,\n  expires_at INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS account_media_expiry ON account_media_tokens(expires_at);\n-- Written before the asset row inside the same D1 batch to classify quota\n-- overflow. No foreign key: the journal must precede that asset insert.\nCREATE TABLE IF NOT EXISTS account_asset_retention (\n  asset_id TEXT PRIMARY KEY,\n  expires_at INTEGER NOT NULL,\n  promoting INTEGER NOT NULL DEFAULT 0\n);\nCREATE INDEX IF NOT EXISTS account_retention_expiry ON account_asset_retention(expires_at);\nCREATE TABLE IF NOT EXISTS account_object_deletions (\n  object_key TEXT PRIMARY KEY,\n  created_at INTEGER NOT NULL\n);\n-- No user foreign key: this tombstone outlives the account it removes.\nCREATE TABLE IF NOT EXISTS account_deletions (\n  user_id TEXT PRIMARY KEY,\n  created_at INTEGER NOT NULL,\n  next_check_at INTEGER NOT NULL,\n  cursor TEXT\n);\nCREATE INDEX IF NOT EXISTS account_deletions_due ON account_deletions(next_check_at);\nCREATE TABLE IF NOT EXISTS account_imports (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  client_id TEXT NOT NULL,\n  request_digest TEXT NOT NULL,\n  object_key TEXT NOT NULL UNIQUE,\n  kind TEXT NOT NULL,\n  mime_type TEXT NOT NULL,\n  expected_bytes INTEGER NOT NULL,\n  metadata_json TEXT NOT NULL,\n  state TEXT NOT NULL DEFAULT 'pending',\n  reservation_accounted INTEGER NOT NULL DEFAULT 0,\n  upload_attempt INTEGER NOT NULL DEFAULT 1,\n  upload_token_hash TEXT,\n  upload_token_expires_at INTEGER,\n  created_at INTEGER NOT NULL,\n  updated_at INTEGER NOT NULL,\n  expires_at INTEGER NOT NULL,\n  UNIQUE(user_id, client_id)\n);\nCREATE INDEX IF NOT EXISTS account_imports_owner ON account_imports(user_id, created_at DESC);\nCREATE INDEX IF NOT EXISTS account_imports_expiry ON account_imports(state, expires_at);\nCREATE INDEX IF NOT EXISTS account_imports_upload_token ON account_imports(upload_token_hash);\nCREATE TABLE IF NOT EXISTS account_import_attempts (\n  import_id TEXT NOT NULL REFERENCES account_imports(id) ON DELETE CASCADE,\n  attempt INTEGER NOT NULL,\n  object_key TEXT NOT NULL UNIQUE,\n  state TEXT NOT NULL DEFAULT 'active',\n  cleanup_after INTEGER,\n  cleanup_until INTEGER,\n  PRIMARY KEY (import_id, attempt)\n);\nCREATE INDEX IF NOT EXISTS account_import_attempts_cleanup ON account_import_attempts(state, cleanup_after);\nCREATE TABLE IF NOT EXISTS account_spend (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,\n  job_id TEXT NOT NULL UNIQUE,\n  entry_json TEXT NOT NULL,\n  at INTEGER NOT NULL,\n  deleted INTEGER NOT NULL DEFAULT 0\n);\n-- Spend intentionally has no job foreign key: deleting job history must not\n-- erase its billing history. Account deletion still cascades through user_id.\nCREATE INDEX IF NOT EXISTS account_spend_owner ON account_spend(user_id, deleted, at DESC, id DESC);\nCREATE TABLE IF NOT EXISTS account_ingress_limits (\n  bucket TEXT PRIMARY KEY,\n  window_start INTEGER NOT NULL,\n  count INTEGER NOT NULL CHECK(count > 0),\n  expires_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS account_ingress_limits_expiry ON account_ingress_limits(expires_at);\n";

/** Agents connected over MCP (docs/claude/specs/2026-09-28-agent-mcp-design.md).
 *  Readable here rather than folded into the string above, and the same text as
 *  migrations/0013_agents.sql — tests/agent-schema.test.ts holds the two together.
 *  Part of LOCAL_SCHEMA because the job and asset lists join account_agents for
 *  the "via" name, so every database the Worker or a test opens needs it. */
export const AGENT_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  budget_micros INTEGER NOT NULL CHECK (budget_micros BETWEEN 500000 AND 500000000),
  allow_unknown_cost INTEGER NOT NULL DEFAULT 0,
  allow_delete INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS account_agents_user ON account_agents(user_id);
CREATE TABLE IF NOT EXISTS account_agent_authorizations (
  id TEXT PRIMARY KEY,
  consent_handle TEXT NOT NULL,
  description_json TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  redirect_host TEXT NOT NULL,
  decision TEXT CHECK (decision IN ('approved','denied')),
  user_id TEXT REFERENCES account_users(id) ON DELETE CASCADE,
  settings_json TEXT,
  -- One-time secret (hashed) for the approving browser, checked at /oauth/finish
  -- alongside the library's own binding cookie: the cookie proves which browser
  -- *started* the request, not which one *approved* it.
  finish_hash TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS account_agent_authorizations_expiry ON account_agent_authorizations(expires_at);
CREATE TABLE IF NOT EXISTS account_agent_charges (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES account_agents(id) ON DELETE CASCADE,
  job_id TEXT,
  estimate_micros INTEGER,
  actual_micros INTEGER,
  confidence TEXT NOT NULL,
  released INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS account_agent_charges_window ON account_agent_charges(agent_id, at);
CREATE INDEX IF NOT EXISTS account_agent_charges_job ON account_agent_charges(job_id);
`;

/** The character library (docs/codex/specs/2026-12-08-character-library-design.md).
 *  The same text as migrations/0016_characters.sql, held together by
 *  tests/character-schema.test.ts the way AGENT_SCHEMA is. Comments avoid the
 *  statement separator, because the local bootstrap splits this text on it. */
export const CHARACTER_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_characters (
  id TEXT PRIMARY KEY,
  -- The owner. Access is decided by canAccessCharacter in src/characters.ts and nowhere else.
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  -- Sharing groundwork with no sharing feature: every row is 'private' and no
  -- route or tool writes anything else. A later migration adds other values.
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility = 'private'),
  -- The browser character this was added from, or the id the creating browser
  -- chose. Unique per owner among live rows, which is what makes a retry safe.
  client_id TEXT NOT NULL,
  client_revision INTEGER,
  handle TEXT NOT NULL,
  -- Lower-cased handle: uniqueness per owner ignores case.
  handle_key TEXT NOT NULL,
  name TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('photos','one-image','text')),
  description TEXT NOT NULL DEFAULT '',
  description_locked_at INTEGER,
  master_view_id TEXT NOT NULL,
  master_locked_at INTEGER NOT NULL,
  real_person_consent_at INTEGER,
  voice_consent_at INTEGER,
  scorer TEXT,
  -- Every edit carries the revision it was made against, and a stale one is refused.
  revision INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS account_characters_owner ON account_characters(user_id, deleted, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS account_characters_handle ON account_characters(user_id, handle_key) WHERE deleted = 0;
CREATE UNIQUE INDEX IF NOT EXISTS account_characters_client ON account_characters(user_id, client_id) WHERE deleted = 0;
CREATE TABLE IF NOT EXISTS account_character_views (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES account_characters(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  -- The id the character's own fields use (master_view_id, a look's view_id).
  view_id TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('master','three-quarter-left','three-quarter-right','profile','full-body','look')),
  object_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  -- Reserved against the library quota while pending, counted as used once ready.
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('upload','ai-fill','result-frame')),
  -- Raw cosine to the master. NULL for the master and for a view that was not face-checked.
  match_cosine REAL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','uploading','ready')),
  claimed_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(character_id, view_id)
);
-- One master and one image per angle, enforced where two writers cannot race past it.
CREATE UNIQUE INDEX IF NOT EXISTS account_character_views_slot ON account_character_views(character_id, slot) WHERE deleted = 0 AND slot != 'look';
CREATE INDEX IF NOT EXISTS account_character_views_pending ON account_character_views(state, created_at) WHERE deleted = 0;
CREATE TABLE IF NOT EXISTS account_character_looks (
  character_id TEXT NOT NULL REFERENCES account_characters(id) ON DELETE CASCADE,
  look_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  view_id TEXT,
  PRIMARY KEY (character_id, look_id)
);
-- A result's face-match score per character. Its own table because a score is
-- written after the asset, by a different actor, and asset metadata stays a job
-- request. No character foreign key: a saved result keeps its score after the
-- character is deleted. No embedding is stored, only numbers.
CREATE TABLE IF NOT EXISTS account_asset_scores (
  asset_id TEXT NOT NULL REFERENCES account_assets(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('scored','pending','unavailable')),
  reason TEXT,
  scorer TEXT,
  cosine REAL,
  min_cosine REAL,
  min_at_seconds REAL,
  frames_with_face INTEGER,
  frames_sampled INTEGER,
  scored_by TEXT CHECK (scored_by IN ('browser','server')),
  scored_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (asset_id, character_id)
);
CREATE INDEX IF NOT EXISTS account_asset_scores_character ON account_asset_scores(user_id, character_id);
CREATE INDEX IF NOT EXISTS account_asset_scores_pending ON account_asset_scores(status, created_at);
`;

/** The provider media cache for account characters. The same text as
 *  migrations/0017_character_media.sql, held together by
 *  tests/character-schema.test.ts. Comments avoid the statement separator. */
export const CHARACTER_MEDIA_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_character_media (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL REFERENCES account_characters(id) ON DELETE CASCADE,
  -- The view the bytes came from. Removing the view or the character deletes the provider copy.
  view_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('runware')),
  -- account_connections.id and its revision. A replaced key is a new revision, and its old ids are never sent.
  connection_id TEXT NOT NULL,
  connection_revision INTEGER NOT NULL,
  -- Lower-case hex SHA-256 of the uploaded bytes. An id is only sent for exactly these bytes, on the view it came from.
  content_hash TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'media-uuid' CHECK (kind IN ('media-uuid')),
  remote_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(character_id, view_id, provider, connection_id, connection_revision, content_hash)
);
CREATE INDEX IF NOT EXISTS account_character_media_view ON account_character_media(character_id, view_id);
CREATE INDEX IF NOT EXISTS account_character_media_remote ON account_character_media(user_id, remote_id);
`;

// Production uses migrations; local dev bootstraps on first request.
/** The "Allow changing characters" switch, as migrations/0018_agent_character_edits.sql adds it.
 *  A column added after account_agents' first creation, so it is its own statement: 0013 stays as production applied it. */
export const AGENT_CHARACTER_EDITS_SCHEMA = 'ALTER TABLE account_agents ADD COLUMN allow_character_edits INTEGER NOT NULL DEFAULT 0;';

/** An agent job's routing record (cost-aware provider choice and its one fallback).
 *  The same statement as migrations/0020_job_routing.sql. */
export const JOB_ROUTING_SCHEMA = 'ALTER TABLE account_jobs ADD COLUMN routing_json TEXT;';

/** Audit of automatic library purges (cloud/src/purge.ts). The same statements as
 *  migrations/0021_library_purges.sql, held together by tests/library-purge.test.ts.
 *  A new table, so `CREATE TABLE IF NOT EXISTS` in the bootstrap is its own catch-up. */
export const LIBRARY_PURGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_library_purges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  asset_created_at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('job_intake','result_save','import','youtube_clip','scheduled')),
  trigger_job_id TEXT,
  drive_file_id TEXT,
  purged_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS account_library_purges_owner ON account_library_purges(user_id, purged_at DESC);
CREATE INDEX IF NOT EXISTS account_library_purges_trigger ON account_library_purges(trigger_job_id);
`;

/** Automatic Google Drive backup (docs/claude/specs/2026-12-11-google-drive-backup-design.md).
 *  The same text as migrations/0019_google_drive_backup.sql, held together by
 *  tests/backup-schema.test.ts. Comments avoid the statement separator. */
export const BACKUP_SCHEMA = `
-- Automatic Google Drive backup for the cloud library (docs/claude/specs/2026-12-11-google-drive-backup-design.md).
-- Separate from account_oauth and account_connections so backup OAuth never crosses sign-in
-- and Drive tokens never appear in provider-key lists.
CREATE TABLE IF NOT EXISTS account_backup_oauth (
  state_hash TEXT PRIMARY KEY,
  binding_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google-drive')),
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS account_backup_oauth_expiry ON account_backup_oauth(expires_at);
CREATE TABLE IF NOT EXISTS account_backups (
  user_id TEXT PRIMARY KEY REFERENCES account_users(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('google-drive')),
  drive_email TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_version TEXT NOT NULL,
  root_folder_id TEXT,
  month_folders_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','drive_full','auth_error')),
  last_error TEXT,
  next_retry_at INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_copied_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS account_backups_status ON account_backups(status, next_retry_at);
CREATE TABLE IF NOT EXISTS account_backup_items (
  user_id TEXT NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES account_assets(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','copied','failed','skipped')),
  verify_needed INTEGER NOT NULL DEFAULT 0,
  drive_file_id TEXT,
  drive_sidecar_id TEXT,
  upload_uri TEXT,
  uploaded_bytes INTEGER NOT NULL DEFAULT 0,
  upload_filename TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at INTEGER,
  claimed_until INTEGER,
  last_error TEXT,
  copied_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, asset_id)
);
CREATE INDEX IF NOT EXISTS account_backup_items_due ON account_backup_items(user_id, state, next_retry_at, claimed_until);
CREATE INDEX IF NOT EXISTS account_backup_items_conn ON account_backup_items(user_id, connection_id, state);
`;

/** Every CREATE statement; `bootstrapLocalSchema` runs these on each start, then adds the later columns one by one. */
const CREATE_LOCAL_SCHEMA = `${BASE_LOCAL_SCHEMA}\n${AGENT_SCHEMA}\n${CHARACTER_SCHEMA}\n${CHARACTER_MEDIA_SCHEMA}\n${BACKUP_SCHEMA}\n${LIBRARY_PURGE_SCHEMA}`;
/** A fresh database, as every test opens one: the tables, then the columns added since. */
export const LOCAL_SCHEMA = `${CREATE_LOCAL_SCHEMA}\n${AGENT_CHARACTER_EDITS_SCHEMA}\n${JOB_ROUTING_SCHEMA}`;

/** Upgrade existing local databases without resetting accounts or saved work.
 *  `CREATE TABLE IF NOT EXISTS` above is a no-op on a database that already has
 *  the table, so every column added after its first creation needs its own
 *  catch-up here — mirroring the migration that adds it in production. */
export async function bootstrapLocalSchema(db: D1Database) {
  await db.batch(`${CREATE_LOCAL_SCHEMA}\n${JOB_OBJECT_CLEANUP_SCHEMA}`.split(';').filter(s => s.trim()).map(s => db.prepare(s)));
  const users = await db.prepare('PRAGMA table_info(account_users)').all<{ name: string }>();
  if (!users.results.some(column => column.name === 'picture')) {
    await db.prepare('ALTER TABLE account_users ADD COLUMN picture TEXT').run();
  }
  if (!users.results.some(column => column.name === 'relaxed_consent_at')) {
    await db.prepare('ALTER TABLE account_users ADD COLUMN relaxed_consent_at INTEGER').run();
    await db.prepare('ALTER TABLE account_users ADD COLUMN relaxed_policy_version INTEGER').run();
  }
  const jobs = await db.prepare('PRAGMA table_info(account_jobs)').all<{ name: string }>();
  if (!jobs.results.some(column => column.name === 'failure_reason')) {
    await db.prepare('ALTER TABLE account_jobs ADD COLUMN failure_reason TEXT').run();
    await db.prepare('ALTER TABLE account_jobs ADD COLUMN failure_detail TEXT').run();
  }
  if (!jobs.results.some(column => column.name === 'agent_id')) {
    await db.prepare('ALTER TABLE account_jobs ADD COLUMN agent_id TEXT').run();
  }
  if (!jobs.results.some(column => column.name === 'routing_json')) {
    await db.prepare(JOB_ROUTING_SCHEMA.replace(/;$/, '')).run();
  }
  const assets = await db.prepare('PRAGMA table_info(account_assets)').all<{ name: string }>();
  if (!assets.results.some(column => column.name === 'rating')) {
    await db.prepare("ALTER TABLE account_assets ADD COLUMN rating TEXT CHECK (rating IN ('down','good','great'))").run();
  }
  const authorizations = await db.prepare('PRAGMA table_info(account_agent_authorizations)').all<{ name: string }>();
  if (!authorizations.results.some(column => column.name === 'finish_hash')) {
    await db.prepare('ALTER TABLE account_agent_authorizations ADD COLUMN finish_hash TEXT').run();
  }
  const agents = await db.prepare('PRAGMA table_info(account_agents)').all<{ name: string }>();
  if (!agents.results.some(column => column.name === 'allow_character_edits')) {
    await db.prepare(AGENT_CHARACTER_EDITS_SCHEMA.replace(/;$/, '')).run();
  }
}
