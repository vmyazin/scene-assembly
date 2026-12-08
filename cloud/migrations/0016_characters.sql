-- Character library: docs/codex/specs/2026-12-08-character-library-design.md.
-- Additive (new tables only), so it is safe to apply before the Worker that reads it.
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
