import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { adapter } from './database';
import { CHARACTER_MEDIA_SCHEMA, CHARACTER_SCHEMA, LOCAL_SCHEMA, bootstrapLocalSchema } from '../src/schema';

const migrations = new URL('../migrations/', import.meta.url);
const columns = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(column => column.name);
const normalize = (sql: string) => sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();
const TABLES = ['account_characters', 'account_character_views', 'account_character_looks', 'account_asset_scores'];
let db: DatabaseSync;
afterEach(() => { try { db?.close(); } catch {} });

function production() {
  db = new DatabaseSync(':memory:');
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','g','o@example.test','Owner',1),('other','g2','x@example.test','Other',1)");
  return db;
}
const insertCharacter = (id: string, user: string, handle: string, extra: Record<string, unknown> = {}) => {
  const row = { id, user_id: user, client_id: id, handle, handle_key: handle.toLowerCase(), name: handle, origin: 'text', master_view_id: 'm', master_locked_at: 1, created_at: 1, updated_at: 1, ...extra };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO account_characters (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(row) as []);
};
const insertView = (id: string, character: string, slot: string, extra: Record<string, unknown> = {}) => {
  const row = { id, character_id: character, user_id: 'owner', view_id: id, slot, object_key: `k/${id}`, mime_type: 'image/webp', bytes: 3, width: 1, height: 1, origin: 'upload', added_at: 1, created_at: 1, ...extra };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO account_character_views (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(row) as []);
};

describe('character schema', () => {
  it('applies on top of every earlier production migration', () => {
    production();
    expect(columns(db, 'account_characters')).toEqual(expect.arrayContaining(['user_id', 'visibility', 'client_id', 'client_revision', 'handle', 'handle_key', 'name', 'origin', 'description', 'description_locked_at', 'master_view_id', 'master_locked_at', 'real_person_consent_at', 'voice_consent_at', 'scorer', 'revision', 'deleted']));
    expect(columns(db, 'account_character_views')).toEqual(expect.arrayContaining(['character_id', 'view_id', 'slot', 'object_key', 'mime_type', 'bytes', 'width', 'height', 'origin', 'match_cosine', 'state', 'deleted']));
    expect(columns(db, 'account_character_looks')).toEqual(expect.arrayContaining(['character_id', 'look_id', 'label', 'description', 'view_id']));
    expect(columns(db, 'account_asset_scores')).toEqual(expect.arrayContaining(['asset_id', 'character_id', 'status', 'scorer', 'cosine', 'min_cosine', 'min_at_seconds', 'frames_with_face', 'frames_sampled', 'scored_by', 'scored_at']));
  });

  it('keeps the local schema and the migration describing the same tables', () => {
    const migration = normalize(readFileSync(new URL('0016_characters.sql', migrations), 'utf8'));
    const statements = CHARACTER_SCHEMA.split(';').map(normalize).filter(Boolean);
    expect(statements.length).toBeGreaterThan(TABLES.length);
    for (const statement of statements) expect(migration).toContain(statement);
  });

  // 0016 becomes immutable once production applies it, so its comments are
  // permanent: word for word the same in both texts, and safe to split on.
  it('keeps the comments identical, and free of the statement separator', () => {
    const migration = readFileSync(new URL('0016_characters.sql', migrations), 'utf8');
    expect(migration).toContain(CHARACTER_SCHEMA.trim());
    for (const comment of CHARACTER_SCHEMA.match(/--.*$/gm) ?? []) expect(comment).not.toContain(';');
    for (const text of [migration, CHARACTER_SCHEMA]) expect(text).not.toMatch(/fix round|finding \d/i);
  });

  it('is additive: it creates tables and indexes and touches nothing that exists', () => {
    const migration = normalize(readFileSync(new URL('0016_characters.sql', migrations), 'utf8'));
    for (const statement of migration.split(';').map(part => part.trim()).filter(Boolean)) expect(statement).toMatch(/^CREATE (TABLE|INDEX|UNIQUE INDEX) IF NOT EXISTS /);
  });

  it('gives a fresh local database the character tables', () => {
    db = new DatabaseSync(':memory:');
    db.exec(LOCAL_SCHEMA);
    for (const table of TABLES) expect(columns(db, table).length).toBeGreaterThan(0);
  });

  it('upgrades a local database created before characters without losing its assets', async () => {
    db = new DatabaseSync(':memory:');
    db.exec(LOCAL_SCHEMA.replace(CHARACTER_SCHEMA, ''));
    expect(columns(db, 'account_characters')).toEqual([]);
    db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','g','o@example.test','Owner',1)");
    db.exec("INSERT INTO account_assets (id,user_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES ('asset-1','owner','k','image','image/png',1,'{}',1)");
    await bootstrapLocalSchema(adapter(db));
    await bootstrapLocalSchema(adapter(db)); // a second start must be a no-op
    for (const table of TABLES) expect(columns(db, table).length).toBeGreaterThan(0);
    expect(db.prepare('SELECT id FROM account_assets').get()).toEqual({ id: 'asset-1' });
  });

  it('defaults visibility to private and refuses any other value', () => {
    production();
    insertCharacter('c1', 'owner', 'Mara');
    expect(db.prepare("SELECT visibility FROM account_characters WHERE id='c1'").get()).toEqual({ visibility: 'private' });
    for (const visibility of ['link', 'shared', 'public', '']) {
      expect(() => insertCharacter(`c-${visibility}`, 'owner', `h${visibility}`, { visibility })).toThrow(/CHECK/i);
      expect(() => db.prepare("UPDATE account_characters SET visibility=? WHERE id='c1'").run(visibility)).toThrow(/CHECK/i);
    }
  });

  it('keeps a handle and a client id unique per owner among live characters only', () => {
    production();
    insertCharacter('c1', 'owner', 'Mara');
    expect(() => insertCharacter('c2', 'owner', 'MARA')).toThrow(/UNIQUE/i); // case does not make it a different handle
    insertCharacter('c3', 'other', 'Mara'); // another owner is another namespace
    db.exec("UPDATE account_characters SET deleted=1 WHERE id='c1'");
    insertCharacter('c4', 'owner', 'mara', { client_id: 'c1' }); // a deleted character frees both
    expect(() => insertCharacter('c5', 'owner', 'tomas', { client_id: 'c1' })).toThrow(/UNIQUE/i);
  });

  it('allows one master and one image per angle, and any number of outfit images', () => {
    production();
    insertCharacter('c1', 'owner', 'Mara');
    insertView('v1', 'c1', 'master');
    expect(() => insertView('v2', 'c1', 'master')).toThrow(/UNIQUE/i);
    insertView('v3', 'c1', 'profile');
    expect(() => insertView('v4', 'c1', 'profile')).toThrow(/UNIQUE/i);
    insertView('v5', 'c1', 'look');
    insertView('v6', 'c1', 'look');
    db.exec("UPDATE account_character_views SET deleted=1 WHERE id='v3'");
    insertView('v7', 'c1', 'profile'); // a removed angle frees its slot
    expect(() => insertView('v8', 'c1', 'sideways')).toThrow(/CHECK/i);
  });

  it('removes characters with their account, and keeps a score after its character is gone', () => {
    production();
    db.exec('PRAGMA foreign_keys = ON');
    insertCharacter('c1', 'owner', 'Mara');
    insertView('v1', 'c1', 'master');
    db.exec("INSERT INTO account_character_looks (character_id,look_id,position,label) VALUES ('c1','l1',0,'Coat')");
    db.exec("INSERT INTO account_assets (id,user_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES ('asset-1','owner','k','image','image/png',1,'{}',1)");
    db.exec("INSERT INTO account_asset_scores (asset_id,character_id,user_id,created_at) VALUES ('asset-1','c1','owner',1)");
    expect(db.prepare('SELECT status FROM account_asset_scores').get()).toEqual({ status: 'pending' });
    db.exec("DELETE FROM account_characters WHERE id='c1'");
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_character_views').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_asset_scores').get()).toEqual({ n: 1 });
    insertCharacter('c2', 'owner', 'Tomas');
    db.exec("DELETE FROM account_users WHERE id='owner'");
    for (const table of TABLES) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  });
});

describe('character media schema (0017)', () => {
  const MIGRATION = '0017_character_media.sql';

  it('applies on top of every earlier production migration', () => {
    production();
    expect(columns(db, 'account_character_media')).toEqual(['id', 'user_id', 'character_id', 'view_id', 'provider', 'connection_id', 'connection_revision', 'content_hash', 'kind', 'remote_id', 'created_at']);
  });

  it('keeps the local schema and the migration describing the same table, comments included', () => {
    const migration = readFileSync(new URL(MIGRATION, migrations), 'utf8');
    const statements = CHARACTER_MEDIA_SCHEMA.split(';').map(normalize).filter(Boolean);
    expect(statements).toHaveLength(3);
    for (const statement of statements) expect(normalize(migration)).toContain(statement);
    expect(migration).toContain(CHARACTER_MEDIA_SCHEMA.trim());
    for (const comment of CHARACTER_MEDIA_SCHEMA.match(/--.*$/gm) ?? []) expect(comment).not.toContain(';');
    expect(LOCAL_SCHEMA).toContain(CHARACTER_MEDIA_SCHEMA);
  });

  it('is additive: it creates a table and indexes and touches nothing that exists', () => {
    const migration = normalize(readFileSync(new URL(MIGRATION, migrations), 'utf8'));
    for (const statement of migration.split(';').map(part => part.trim()).filter(Boolean)) expect(statement).toMatch(/^CREATE (TABLE|INDEX|UNIQUE INDEX) IF NOT EXISTS /);
  });

  it('is the next migration number', () => {
    const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
    expect(files.at(-1)).toBe(MIGRATION);
    expect(files.at(-2)).toBe('0016_characters.sql');
  });

  it('holds one id per view, Connection revision and bytes, Runware only, and goes with its character', () => {
    production();
    insertCharacter('c1', 'owner', 'Mara');
    insertView('v1', 'c1', 'master');
    const insert = (id: string, extra: Record<string, unknown> = {}) => {
      const row = { id, user_id: 'owner', character_id: 'c1', view_id: 'v1', provider: 'runware', connection_id: 'conn', connection_revision: 1, content_hash: 'a'.repeat(64), remote_id: `r-${id}`, created_at: 1, ...extra };
      const keys = Object.keys(row);
      db.prepare(`INSERT INTO account_character_media (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(row) as []);
    };
    insert('m1');
    expect(() => insert('m2')).toThrow(/UNIQUE/);
    insert('m3', { connection_revision: 2 });
    expect(() => insert('m4', { provider: 'atlas', content_hash: 'b'.repeat(64) })).toThrow(/CHECK/);
    db.exec("DELETE FROM account_characters WHERE id='c1'");
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_character_media').get()).toEqual({ n: 0 });
  });
});
