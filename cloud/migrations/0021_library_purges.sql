-- Automatic purging of the oldest cloud library files when the 1 GB quota needs room
-- (cloud/src/purge.ts, docs/claude/specs/2026-12-16-library-auto-purge.md).
-- One row per asset the purge removed, written in the same D1 batch as the deletion and
-- only when that batch actually deleted the asset, so the table is the audit of record.
-- No foreign key to account_assets on purpose: the history must outlive the asset row.
-- The user_id cascade is deliberate too: deleting the account erases its history with it.
-- drive_file_id is the Google Drive copy that existed at purge time (backup state 'copied'),
-- NULL when there was none. Drive copies are never deleted by the purge.
-- Additive, so it is safe to apply before the Worker that writes it deploys. That Worker
-- writes it whenever it purges, so this must be applied first.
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
