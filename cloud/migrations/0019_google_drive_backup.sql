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
