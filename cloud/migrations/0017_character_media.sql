-- Provider media cache for account characters: docs/codex/specs/2026-12-08-character-library-design.md, "Provider cache".
-- Additive (one new table and its indexes), so it is safe to apply before the Worker that reads it.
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
