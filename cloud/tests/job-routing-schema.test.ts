import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { adapter } from './database';
import { JOB_ROUTING_SCHEMA, LOCAL_SCHEMA, bootstrapLocalSchema } from '../src/schema';

const migrations = new URL('../migrations/', import.meta.url);
const MIGRATION = '0020_job_routing.sql';
const columns = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(column => column.name);

describe('job routing column (0020)', () => {
  it('follows 0019 and applies on top of every earlier migration', () => {
    const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
    expect(files[files.indexOf(MIGRATION) - 1]).toBe('0019_google_drive_backup.sql');
    const db = new DatabaseSync(':memory:');
    for (const file of files) db.exec(readFileSync(new URL(file, migrations), 'utf8'));
    expect(columns(db, 'account_jobs')).toContain('routing_json');
  });

  it('is the same statement locally as in production', () => {
    expect(readFileSync(new URL(MIGRATION, migrations), 'utf8')).toContain(JOB_ROUTING_SCHEMA);
    const db = new DatabaseSync(':memory:');
    db.exec(LOCAL_SCHEMA);
    expect(columns(db, 'account_jobs')).toContain('routing_json');
  });

  it('upgrades a local database created before it, keeping its jobs', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(LOCAL_SCHEMA.replace(JOB_ROUTING_SCHEMA, ''));
    expect(columns(db, 'account_jobs')).not.toContain('routing_json');
    db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','g','o@example.test','Owner',1)");
    db.exec("INSERT INTO account_jobs (id,user_id,request_token,request_digest,provider,request_json,reservation_bytes,created_at,updated_at) VALUES ('job-1','owner','token-1234567890123','d','fal','{}',1,1,1)");
    await bootstrapLocalSchema(adapter(db));
    await bootstrapLocalSchema(adapter(db));
    expect(db.prepare('SELECT id, routing_json FROM account_jobs').get()).toEqual({ id: 'job-1', routing_json: null });
  });
});
