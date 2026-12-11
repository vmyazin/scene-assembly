import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { adapter } from './database';
import { BACKUP_SCHEMA, LOCAL_SCHEMA, bootstrapLocalSchema } from '../src/schema';

const migrations = new URL('../migrations/', import.meta.url);
const columns = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(column => column.name);
const normalize = (sql: string) => sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();
let db: DatabaseSync | undefined;

afterEach(() => {
  try { db?.close(); } catch {} finally { db = undefined; }
});

describe('google drive backup schema (0019)', () => {
  const MIGRATION = '0019_google_drive_backup.sql';

  it('is the next migration and applies cleanly on top of every earlier production migration', () => {
    db = new DatabaseSync(':memory:');
    const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
    expect(files[files.indexOf(MIGRATION) - 1]).toBe('0018_agent_character_edits.sql');
    for (const file of files) {
      db.exec(readFileSync(new URL(file, migrations), 'utf8'));
    }
    expect(columns(db, 'account_backup_oauth')).toEqual(expect.arrayContaining(['state_hash', 'binding_hash', 'user_id', 'provider', 'verifier', 'expires_at']));
    expect(columns(db, 'account_backups')).toEqual(expect.arrayContaining(['user_id', 'connection_id', 'drive_email', 'ciphertext', 'nonce', 'key_version', 'root_folder_id', 'month_folders_json', 'status', 'next_retry_at', 'last_copied_at']));
    expect(columns(db, 'account_backup_items')).toEqual(expect.arrayContaining(['user_id', 'asset_id', 'connection_id', 'state', 'verify_needed', 'drive_file_id', 'drive_sidecar_id', 'upload_uri', 'uploaded_bytes', 'claimed_until']));
  });

  it('keeps BACKUP_SCHEMA word-for-word identical to the migration', () => {
    const migration = readFileSync(new URL(MIGRATION, migrations), 'utf8');
    expect(migration.trim()).toBe(BACKUP_SCHEMA.trim());
    for (const statement of BACKUP_SCHEMA.split(';').map(normalize).filter(Boolean)) {
      expect(normalize(migration)).toContain(statement);
    }
  });

  it('upgrades an existing local database without losing accounts or assets', async () => {
    db = new DatabaseSync(':memory:');
    db.exec(LOCAL_SCHEMA.replace(BACKUP_SCHEMA, ''));
    db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','g','o@example.test','Owner',1)");
    await bootstrapLocalSchema(adapter(db));
    await bootstrapLocalSchema(adapter(db));
    expect(columns(db, 'account_backups')).toContain('connection_id');
    expect(columns(db, 'account_backup_items')).toContain('verify_needed');
    expect(db.prepare('SELECT id FROM account_users').get()).toEqual({ id: 'owner' });
  });
});
