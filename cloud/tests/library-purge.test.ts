import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapter } from './database';
import { memoryBucket } from './bucket';
import { LIBRARY_PURGE_SCHEMA, LOCAL_SCHEMA, bootstrapLocalSchema } from '../src/schema';
import { freeLibrarySpace, purgeAssets, purgeCandidates, tryFreeLibrarySpace, type PurgedAsset } from '../src/purge';
import { runPurgeBackstop } from '../src/purge-backstop';
import { acceptJob, getJob, IMAGE_RESERVATION } from '../src/jobs';
import { captureResult, deleteAsset, writeOutput } from '../src/assets';
import { promoteTemporaryAsset } from '../src/retention';
import { beginImport } from '../src/imports';
import { reserveLibraryRoom } from '../src/youtube/library';
import { importYouTubeClip } from '../src/youtube/import';
import { runGeneration, type DurableStep } from '../src/generation-runner';
import { deleteAccount } from '../src/lifecycle';
import type { Env } from '../src/security';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { agentEnv, connectProvider, OWNER, seedAgent } from './agent-fixtures';
import { connectAgent, structured } from './mcp-harness';
import { CLIP_BYTES, clipOk, fakeImporter } from './youtube-fixtures';

const DAY = 86_400_000;
const local: CloudJobRequest = { provider: 'local-test', modelId: 'local-test', mediaType: 'image', inputMode: 'text', prompt: 'purge test', values: {}, referenceIds: [] };
let db: DatabaseSync, env: Env, objects: ReturnType<typeof memoryBucket>['objects'];

beforeEach(() => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google-owner','owner@example.test','Owner',1),('other','google-other','other@example.test','Other',1)");
  connectDrive(db);
  const bucket = memoryBucket(); objects = bucket.objects;
  env = { DB: adapter(db), ASSETS: bucket.bucket, APP_ORIGIN: 'http://localhost:3097', PUBLIC_WORKER_ORIGIN: 'http://localhost:8797' };
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

function connectDrive(database: DatabaseSync, owner = OWNER) {
  database.prepare(`INSERT INTO account_backups (user_id,connection_id,provider,drive_email,ciphertext,nonce,key_version,created_at,updated_at)
    VALUES (?,'conn','google-drive','drive@example.test','c','n','1',1,1)`).run(owner);
}
function recordCopy(database: DatabaseSync, id: string, owner = OWNER) {
  database.prepare(`INSERT INTO account_backup_items (user_id,asset_id,connection_id,state,drive_file_id,updated_at)
    VALUES (?,?,'conn','copied',?,1)`).run(owner, id, `drive-${id}`);
}
function disconnectDrive() {
  db.exec("DELETE FROM account_backup_items WHERE user_id='owner'; DELETE FROM account_backups WHERE user_id='owner'");
}
function storage(limit: number, owner = 'owner') {
  db.prepare('INSERT OR REPLACE INTO account_storage (user_id,limit_bytes,used_bytes,reserved_bytes,active_jobs) VALUES (?,?,0,0,0)').run(owner, limit);
}
/** A backed-up library file by default, counted in used_bytes unless temporary, with its bytes in R2. */
function asset(id: string, patch: { kind?: 'image' | 'video'; copied?: boolean; bytes?: number; age?: number; rating?: string | null; jobId?: string | null; temporary?: boolean; owner?: string } = {}) {
  const owner = patch.owner ?? 'owner', bytes = patch.bytes ?? 10, key = `accounts/${owner}/assets/${id}`;
  const kind = patch.kind ?? 'image', contentType = kind === 'video' ? 'video/mp4' : 'image/png';
  db.prepare('INSERT INTO account_assets (id,user_id,job_id,object_key,kind,mime_type,bytes,metadata_json,created_at,rating) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, owner, patch.jobId ?? null, key, kind, contentType, bytes, JSON.stringify({ ...local, mediaType: kind }), Date.now() - (patch.age ?? 2 * DAY), patch.rating ?? null);
  objects.set(key, { bytes: new Uint8Array(1), contentType });
  if (patch.copied !== false) recordCopy(db, id, owner);
  if (patch.temporary) db.prepare('INSERT INTO account_asset_retention (asset_id,expires_at) VALUES (?,?)').run(id, Date.now() + DAY);
  else db.prepare('UPDATE account_storage SET used_bytes=used_bytes+? WHERE user_id=?').run(bytes, owner);
  return key;
}
function job(id: string, state = 'saved', updatedAgo = 2 * DAY, extra: { result_json?: string; error_code?: string; reservation?: number } = {}) {
  const at = Date.now() - updatedAgo;
  db.prepare('INSERT INTO account_jobs (id,user_id,request_token,request_digest,provider,request_json,reservation_bytes,reservation_accounted,state,error_code,result_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, 'owner', `token-${id}-000000000000`, 'd', 'local-test', JSON.stringify(local), extra.reservation ?? 0, extra.reservation ? 1 : 0, state, extra.error_code ?? null, extra.result_json ?? null, at, at);
}
const used = (owner = 'owner') => (db.prepare('SELECT used_bytes FROM account_storage WHERE user_id=?').get(owner) as { used_bytes: number }).used_bytes;
const live = () => (db.prepare('SELECT id FROM account_assets WHERE deleted=0 ORDER BY id').all() as { id: string }[]).map(row => row.id);
const audits = () => db.prepare('SELECT asset_id,bytes,reason,trigger_job_id,drive_file_id,kind FROM account_library_purges ORDER BY purged_at, asset_id').all() as Record<string, unknown>[];
/** used_bytes is exactly the live permanent library: no drift either way. */
function expectAccounting(owner = 'owner') {
  const row = db.prepare('SELECT COALESCE(SUM(a.bytes),0) AS bytes FROM account_assets a WHERE a.user_id=? AND a.deleted=0 AND NOT EXISTS (SELECT 1 FROM account_asset_retention r WHERE r.asset_id=a.id)').get(owner) as { bytes: number };
  expect(used(owner)).toBe(row.bytes);
}
const ids = (purged: readonly PurgedAsset[]) => purged.map(item => item.assetId);

describe('migration 0021_library_purges', () => {
  const migrations = new URL('../migrations/', import.meta.url);
  const MIGRATION = '0021_library_purges.sql';
  it('follows 0020 and applies on top of every earlier migration', () => {
    const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
    expect(files[files.indexOf(MIGRATION) - 1]).toBe('0020_job_routing.sql');
    const fresh = new DatabaseSync(':memory:');
    for (const file of files) fresh.exec(readFileSync(new URL(file, migrations), 'utf8'));
    expect((fresh.prepare('PRAGMA table_info(account_library_purges)').all() as { name: string }[]).map(column => column.name))
      .toEqual(['id', 'user_id', 'asset_id', 'kind', 'bytes', 'asset_created_at', 'reason', 'trigger_job_id', 'drive_file_id', 'purged_at']);
  });
  it('is the same schema locally as in production, and a local database created before it catches up', async () => {
    const text = readFileSync(new URL(MIGRATION, migrations), 'utf8');
    for (const statement of LIBRARY_PURGE_SCHEMA.split(';').map(part => part.trim()).filter(Boolean)) expect(text).toContain(statement);
    const old = new DatabaseSync(':memory:');
    old.exec(LOCAL_SCHEMA.replace(LIBRARY_PURGE_SCHEMA, ''));
    expect(old.prepare("SELECT name FROM sqlite_master WHERE name='account_library_purges'").get()).toBeUndefined();
    await bootstrapLocalSchema(adapter(old));
    expect(old.prepare("SELECT name FROM sqlite_master WHERE name='account_library_purges'").get()).toEqual({ name: 'account_library_purges' });
  });
  it('keeps the audit when the asset row is gone, and erases it with the account', async () => {
    storage(100); asset('a', { bytes: 30 });
    await freeLibrarySpace(env, 'owner', { bytes: 80 }, { reason: 'scheduled' });
    db.exec("DELETE FROM account_assets WHERE id='a'");
    expect(audits()).toHaveLength(1);
    await deleteAccount(env, 'owner');
    expect(audits()).toHaveLength(0);
  });
});

describe('candidate selection', () => {
  it('takes all videos first, then images, protecting Good and Great within each group', async () => {
    storage(1000);
    asset('a-5d', { age: 5 * DAY }); asset('b-4d-great', { age: 4 * DAY, rating: 'great' }); asset('c-3d-down', { age: 3 * DAY, rating: 'down' });
    asset('d-2d-good', { age: 2 * DAY, rating: 'good' }); asset('e-6d', { age: 6 * DAY });
    asset('video-good', { kind: 'video', age: 5 * DAY, rating: 'good' });
    asset('video-plain', { kind: 'video', age: 2 * DAY });
    asset('video-down', { kind: 'video', age: 3 * DAY, rating: 'down' });
    asset('video-great', { kind: 'video', age: 4 * DAY, rating: 'great' });
    expect((await purgeCandidates(env, 'owner', { reason: 'scheduled' })).map(c => c.id)).toEqual([
      'video-down', 'video-plain', 'video-good', 'video-great',
      'e-6d', 'a-5d', 'c-3d-down', 'b-4d-great', 'd-2d-good',
    ]);
  });
  it('excludes temporary results, files under a day old, live backup claims, live or just-finished jobs, the triggering job, protected ids, deleted and other accounts', async () => {
    storage(1000); storage(1000, 'other'); connectDrive(db, 'other');
    asset('ok-plain');
    asset('temporary', { temporary: true });
    asset('young', { age: 23 * 3_600_000 });
    asset('leased'); db.prepare("UPDATE account_backup_items SET claimed_until=? WHERE asset_id='leased'").run(Date.now() + 60_000);
    asset('lease-expired'); db.prepare("UPDATE account_backup_items SET claimed_until=? WHERE asset_id='lease-expired'").run(Date.now() - 1);
    job('running', 'saving'); asset('of-running', { jobId: 'running' });
    job('attention', 'needs_attention'); asset('of-attention', { jobId: 'attention' });
    job('recent', 'saved', 3_600_000); asset('of-recent', { jobId: 'recent', age: 3 * DAY });
    job('old', 'saved'); asset('of-old', { jobId: 'old' });
    job('trigger', 'saved'); asset('of-trigger', { jobId: 'trigger' });
    asset('protected');
    asset('deleted'); db.exec("UPDATE account_assets SET deleted=1 WHERE id='deleted'");
    asset('theirs', { owner: 'other' });
    const candidates = await purgeCandidates(env, 'owner', { reason: 'scheduled', triggerJobId: 'trigger', protectAssetIds: ['protected'] });
    expect(candidates.map(c => c.id).sort()).toEqual(['lease-expired', 'of-old', 'ok-plain']);
  });
  it('never touches character views, whose bytes stay counted', async () => {
    storage(100);
    db.exec("INSERT INTO account_characters (id,user_id,client_id,handle,handle_key,name,origin,master_view_id,master_locked_at,created_at,updated_at) VALUES ('char','owner','c','mara','mara','Mara','photos','master',1,1,1)");
    db.prepare("INSERT INTO account_character_views (id,character_id,user_id,view_id,slot,object_key,mime_type,bytes,width,height,origin,state,added_at,created_at) VALUES ('view','char','owner','master','master','accounts/owner/characters/view','image/png',40,1,1,'upload','ready',1,1)").run();
    db.exec("UPDATE account_storage SET used_bytes=used_bytes+40 WHERE user_id='owner'");
    asset('a', { bytes: 30 });
    // Needs 60 of 100 with 70 used: the 30-byte file is enough; the 40-byte view is never a candidate.
    expect(ids((await freeLibrarySpace(env, 'owner', { bytes: 60 }, { reason: 'scheduled' })).purged)).toEqual(['a']);
    expect(db.prepare("SELECT deleted FROM account_character_views WHERE id='view'").get()).toEqual({ deleted: 0 });
    expect(used()).toBe(40);
    // And when only the view could make room, nothing is purged.
    expect((await freeLibrarySpace(env, 'owner', { bytes: 70 }, { reason: 'scheduled' })).purged).toEqual([]);
    expect(used()).toBe(40);
  });
});

describe('freeLibrarySpace', () => {
  it('purges just enough of the oldest files, through the delete accounting, with an audit row each', async () => {
    storage(100);
    const oldest = asset('a', { bytes: 30, age: 5 * DAY }); asset('b', { bytes: 30, age: 4 * DAY }); asset('c', { bytes: 30, age: 3 * DAY });
    const outcome = await freeLibrarySpace(env, 'owner', { bytes: 40 }, { reason: 'import' });
    expect(ids(outcome.purged)).toEqual(['a']);
    expect(outcome.freedBytes).toBe(30);
    expect(outcome.purged[0]).toMatchObject({ assetId: 'a', bytes: 30, reason: 'import', keptInDrive: true, kind: 'image' });
    expect(live()).toEqual(['b', 'c']);
    expect(used()).toBe(60);
    expectAccounting();
    expect(audits()).toEqual([{ asset_id: 'a', bytes: 30, reason: 'import', trigger_job_id: null, drive_file_id: 'drive-a', kind: 'image' }]);
    // Same R2 path as a person's delete: queued, then deleted at once.
    expect(objects.has(oldest)).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_object_deletions').get()).toEqual({ n: 0 });
  });
  it('protects Good or Great images until all other eligible images are gone', async () => {
    storage(100);
    asset('great-oldest', { bytes: 30, age: 9 * DAY, rating: 'great' }); asset('down', { bytes: 30, age: 3 * DAY, rating: 'down' }); asset('plain', { bytes: 30, age: 2 * DAY });
    expect(ids((await freeLibrarySpace(env, 'owner', { bytes: 70 }, { reason: 'scheduled' })).purged)).toEqual(['down', 'plain']);
    expect(ids((await freeLibrarySpace(env, 'owner', { bytes: 100 }, { reason: 'scheduled' })).purged)).toEqual(['great-oldest']);
    expectAccounting();
  });
  it('leaves old files alone without a connection, even if a stale copy record remains', async () => {
    storage(100);
    const key = asset('old', { kind: 'video', bytes: 80 });
    db.exec("DELETE FROM account_backups WHERE user_id='owner'");
    connectDrive(db, 'other');
    expect(await purgeCandidates(env, 'owner', { reason: 'scheduled' })).toEqual([]);
    expect(await freeLibrarySpace(env, 'owner', { bytes: 50 }, { reason: 'scheduled' })).toEqual({ purged: [], freedBytes: 0 });
    expect(live()).toEqual(['old']);
    expect(objects.has(key)).toBe(true);
    expect(audits()).toEqual([]);
    expectAccounting();
  });
  it.each(['active', 'paused', 'drive_full', 'auth_error'])('counts %s as connected and leaves the Drive copy untouched', async status => {
    storage(100);
    db.prepare('UPDATE account_backups SET status=?').run(status);
    asset('copied', { bytes: 30 });
    const { purged } = await freeLibrarySpace(env, 'owner', { bytes: 100 }, { reason: 'scheduled' });
    expect(purged.map(item => [item.assetId, item.keptInDrive])).toEqual([['copied', true]]);
    expect(audits().map(row => row.drive_file_id)).toEqual(['drive-copied']);
    expect(db.prepare("SELECT state,drive_file_id FROM account_backup_items WHERE asset_id='copied'").get()).toEqual({ state: 'copied', drive_file_id: 'drive-copied' });
  });
  it('only counts completed copies for this owner and connection, with a file ID and no pending verification', async () => {
    storage(100);
    asset('missing', { age: 5 * DAY, copied: false });
    for (const id of ['waiting', 'failed', 'skipped', 'previous', 'no-id', 'resync', 'other-owner']) {
      asset(id, { age: 5 * DAY, kind: 'video' });
    }
    db.exec(`UPDATE account_backup_items SET state=asset_id WHERE asset_id IN ('waiting','failed','skipped');
      UPDATE account_backup_items SET connection_id='previous' WHERE asset_id='previous';
      UPDATE account_backup_items SET drive_file_id=NULL WHERE asset_id='no-id';
      UPDATE account_backup_items SET verify_needed=1 WHERE asset_id='resync';
      UPDATE account_backup_items SET user_id='other' WHERE asset_id='other-owner'`);
    asset('ready', { bytes: 20 });
    expect((await purgeCandidates(env, 'owner', { reason: 'import' })).map(c => c.id)).toEqual(['ready']);
    // The library is full. Even one byte beyond the completed copy must leave it intact.
    expect((await freeLibrarySpace(env, 'owner', { bytes: 21 }, { reason: 'import' })).purged).toEqual([]);
    expect(used()).toBe(100);
    expect(ids((await freeLibrarySpace(env, 'owner', { bytes: 20 }, { reason: 'import' })).purged)).toEqual(['ready']);
    expect(used()).toBe(80);
    expectAccounting();
  });
  it.each([
    { bytes: 10, removed: ['old-video'] },
    { bytes: 20, removed: ['old-video', 'great-video'] },
    { bytes: 21, removed: ['old-video', 'great-video', 'old-image'] },
  ])('uses images only if videos cannot cover a $bytes byte shortfall', async ({ bytes, removed }) => {
    storage(40);
    asset('old-image', { age: 9 * DAY });
    asset('new-image', { age: 8 * DAY });
    asset('great-video', { kind: 'video', age: 5 * DAY, rating: 'great' });
    asset('old-video', { kind: 'video', age: 3 * DAY });
    expect(ids((await freeLibrarySpace(env, 'owner', { bytes }, { reason: 'scheduled' })).purged)).toEqual(removed);
    expect(used()).toBe(40 - removed.length * 10);
    expectAccounting();
  });
  it('purges nothing when even every candidate would not make the room', async () => {
    storage(100);
    asset('a', { bytes: 30 }); asset('young', { bytes: 60, age: 3_600_000 });
    expect((await freeLibrarySpace(env, 'owner', { bytes: 50 }, { reason: 'job_intake' })).purged).toEqual([]);
    expect(live()).toEqual(['a', 'young']);
    expect(used()).toBe(90);
    expect(audits()).toEqual([]);
  });
  it('purges nothing when the room is already there', async () => {
    storage(100); asset('a', { bytes: 30 });
    expect((await freeLibrarySpace(env, 'owner', { bytes: 70 }, { reason: 'scheduled' })).purged).toEqual([]);
    expect(live()).toEqual(['a']);
  });
  it('rolls the whole batch back rather than drive used_bytes negative, and tryFreeLibrarySpace reports no purge', async () => {
    storage(100); asset('a', { bytes: 30 });
    db.exec("UPDATE account_storage SET used_bytes=5, limit_bytes=10 WHERE user_id='owner'");
    await expect(freeLibrarySpace(env, 'owner', { bytes: 10 }, { reason: 'scheduled' })).rejects.toThrow();
    expect(await tryFreeLibrarySpace(env, 'owner', { bytes: 10 }, { reason: 'scheduled' })).toEqual({ purged: [], freedBytes: 0 });
    expect(live()).toEqual(['a']);
    expect(used()).toBe(5);
    expect(audits()).toEqual([]);
  });
});

describe('conditions re-checked inside the batch', () => {
  it.each([
    ['disconnect', 'DELETE FROM account_backups'],
    ['switch Drive account', "UPDATE account_backups SET connection_id='new'"],
    ['lose the item', 'DELETE FROM account_backup_items'],
    ['queue another upload', "UPDATE account_backup_items SET state='waiting'"],
    ['lose the file ID', 'UPDATE account_backup_items SET drive_file_id=NULL'],
    ['start resync', 'UPDATE account_backup_items SET verify_needed=1'],
  ])('leaves the asset, quota and R2 untouched after selection if we %s', async (_change, sql) => {
    storage(100);
    const key = asset('old', { kind: 'video', bytes: 80 });
    const candidates = await purgeCandidates(env, 'owner', { reason: 'scheduled' });
    expect(candidates).toHaveLength(1);
    db.exec(sql);
    expect(await purgeAssets(env, 'owner', candidates, { reason: 'scheduled' })).toEqual([]);
    expect(live()).toEqual(['old']);
    expect(used()).toBe(80);
    expect(objects.has(key)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_object_deletions').get()).toEqual({ n: 0 });
    expect(audits()).toEqual([]);
  });
  it('skips a candidate a person deleted meanwhile, subtracting its bytes once', async () => {
    storage(100); asset('a', { bytes: 30, age: 3 * DAY }); asset('b', { bytes: 30 });
    const candidates = await purgeCandidates(env, 'owner', { reason: 'scheduled' });
    await deleteAsset(env, 'a', 'owner');
    expect(ids(await purgeAssets(env, 'owner', candidates, { reason: 'scheduled' }))).toEqual(['b']);
    expect(used()).toBe(0);
    expect(audits().map(row => row.asset_id)).toEqual(['b']);
  });
  it('skips a candidate that became temporary, was rated Good, or was claimed by a backup pass meanwhile', async () => {
    storage(100); asset('temp', { bytes: 10, age: 4 * DAY }); asset('rated', { bytes: 10, age: 3 * DAY }); asset('claimed', { bytes: 10 });
    const candidates = await purgeCandidates(env, 'owner', { reason: 'scheduled' });
    expect(candidates.every(c => !c.rated)).toBe(true);
    db.prepare('INSERT INTO account_asset_retention (asset_id,expires_at) VALUES (?,?)').run('temp', Date.now() + DAY);
    db.exec("UPDATE account_storage SET used_bytes=used_bytes-10 WHERE user_id='owner'");
    db.exec("UPDATE account_assets SET rating='good' WHERE id='rated'");
    db.prepare("UPDATE account_backup_items SET claimed_until=? WHERE asset_id='claimed'").run(Date.now() + 60_000);
    expect(await purgeAssets(env, 'owner', candidates, { reason: 'scheduled' })).toEqual([]);
    expect(live()).toEqual(['claimed', 'rated', 'temp']);
    expect(used()).toBe(20);
    expect(audits()).toEqual([]);
    // Picked from the rated tier, the same file may go.
    expect(ids(await purgeAssets(env, 'owner', [{ id: 'rated', bytes: 10, rated: true }], { reason: 'scheduled' }))).toEqual(['rated']);
    expectAccounting();
  });
  it('never double-subtracts when a delete and a purge race for the same file', async () => {
    storage(100); asset('a', { bytes: 30, age: 3 * DAY }); asset('b', { bytes: 30 });
    await Promise.all([deleteAsset(env, 'a', 'owner'), freeLibrarySpace(env, 'owner', { bytes: 70 }, { reason: 'scheduled' }), deleteAsset(env, 'a', 'owner')]);
    expect(live()).not.toContain('a');
    expectAccounting();
    expect(used()).toBeGreaterThanOrEqual(0);
    const audited = audits().map(row => row.asset_id);
    expect(new Set(audited).size).toBe(audited.length);
  });
  it('keeps the books when a promotion and a purge race', async () => {
    storage(100);
    job('waiting', 'needs_attention', 0, { reservation: 10, error_code: 'storage_full' });
    db.exec("UPDATE account_storage SET reserved_bytes=10, active_jobs=1 WHERE user_id='owner'");
    asset('old', { bytes: 50, age: 3 * DAY }); asset('waiting-0', { bytes: 40, jobId: 'waiting', temporary: true, age: 0 });
    const waiting = (await getJob(env, 'waiting'))!;
    await Promise.all([promoteTemporaryAsset(env, waiting, 'waiting-0', 40), freeLibrarySpace(env, 'owner', { bytes: 40, creditBytes: 10 }, { reason: 'result_save', triggerJobId: 'waiting' }), promoteTemporaryAsset(env, waiting, 'waiting-0', 40)]);
    expectAccounting();
    expect(live()).toContain('waiting-0');
  });
});

describe('job intake', () => {
  it('keeps capacity refusals and temporary-only YouTube inputs when backup is disconnected', async () => {
    storage(100_000_000);
    asset('old', { bytes: 90_000_000 });
    disconnectDrive();
    await expect(acceptJob(env, 'owner', 'purge-disconnected-0001', local)).rejects.toMatchObject({ code: 'capacity' });
    await expect(beginImport(env, 'owner', { clientImportId: 'purge-disconnected-0002', bytes: 20_000_000, mimeType: 'image/png', metadata: local })).rejects.toMatchObject({ code: 'capacity' });
    expect(await reserveLibraryRoom(env, 'owner', 20_000_000)).toBe(false);
    expect(live()).toEqual(['old']);
    expect(audits()).toEqual([]);
    expectAccounting();
  });
  it('purges the oldest files to fit the reservation and records them against the job', async () => {
    storage(100_000_000);
    asset('a', { bytes: 40_000_000, age: 5 * DAY }); asset('b', { bytes: 40_000_000, age: 4 * DAY }); asset('young', { bytes: 10_000_000, age: 0 });
    const purged: PurgedAsset[] = [];
    const accepted = await acceptJob(env, 'owner', 'purge-intake-token-0001', local, null, null, purged);
    expect(accepted.state).toBe('queued');
    expect(ids(purged)).toEqual(['a', 'b']);
    expect(db.prepare('SELECT used_bytes,reserved_bytes FROM account_storage').get()).toEqual({ used_bytes: 10_000_000, reserved_bytes: IMAGE_RESERVATION });
    expect(audits().map(row => [row.asset_id, row.reason, row.trigger_job_id])).toEqual([['a', 'job_intake', accepted.id], ['b', 'job_intake', accepted.id]]);
  });
  it('refuses as before, purging nothing, when the room cannot be made', async () => {
    storage(100_000_000);
    asset('a', { bytes: 30_000_000, age: 5 * DAY }); asset('young', { bytes: 60_000_000, age: 0 });
    await expect(acceptJob(env, 'owner', 'purge-intake-token-0002', local)).rejects.toMatchObject({ code: 'capacity', status: 409 });
    expect(live()).toEqual(['a', 'young']);
    expect(audits()).toEqual([]);
  });
  it('purges nothing for a refusal that is not about room', async () => {
    storage(100_000_000);
    asset('a', { bytes: 90_000_000, age: 5 * DAY }); asset('temporary', { bytes: 1, temporary: true });
    await expect(acceptJob(env, 'owner', 'purge-intake-token-0003', local)).rejects.toMatchObject({ code: 'temporary_results' });
    expect(live()).toEqual(['a', 'temporary']);
    expect(audits()).toEqual([]);
  });
  it('lists the purge on the MCP generate response, on get_job, and in list_assets', async () => {
    const { db: agentDb, env: agentRuntime } = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'atlas', GENERATION: { create: vi.fn(async () => ({})), get: vi.fn() } as never });
    connectProvider(agentDb, 'atlas');
    agentDb.prepare('INSERT INTO account_storage (user_id,limit_bytes,used_bytes) VALUES (?,?,?)').run(OWNER, 100_000_000, 80_000_000);
    agentDb.prepare('INSERT INTO account_assets (id,user_id,job_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('old-kite', OWNER, null, `accounts/${OWNER}/assets/old-kite`, 'image', 'image/png', 80_000_000, JSON.stringify(local), Date.now() - 3 * DAY);
    connectDrive(agentDb);
    recordCopy(agentDb, 'old-kite');
    const client = await connectAgent(agentRuntime, await seedAgent(agentRuntime));
    const generated = await client.callTool({ name: 'generate', arguments: { provider: 'atlas', modelId: 'black-forest-labs/flux-schnell', mediaType: 'image', inputMode: 'text', prompt: 'a red kite', idempotencyKey: 'purge-kite' } });
    expect(generated.isError).toBeFalsy();
    const out = structured<{ job: { id: string }; purged: PurgedAsset[] }>(generated);
    expect(out.purged).toEqual([expect.objectContaining({ assetId: 'old-kite', bytes: 80_000_000, reason: 'job_intake', keptInDrive: true })]);
    expect(JSON.stringify(generated.content)).toContain('removed automatically to make room');
    const got = structured<{ purged: PurgedAsset[] }>(await client.callTool({ name: 'get_job', arguments: { jobId: out.job.id } }));
    expect(ids(got.purged)).toEqual(['old-kite']);
    const listed = structured<{ assets: unknown[]; recentlyPurged: PurgedAsset[] }>(await client.callTool({ name: 'list_assets', arguments: {} }));
    expect(listed.assets).toEqual([]);
    expect(ids(listed.recentlyPurged)).toEqual(['old-kite']);
    agentDb.close();
  });
});

describe('result save', () => {
  async function savingJob(token: string) {
    const accepted = await acceptJob(env, 'owner', token, local);
    // Small numbers: a 4-byte reservation in a 20-byte quota.
    db.prepare('UPDATE account_jobs SET reservation_bytes=4 WHERE id=?').run(accepted.id);
    db.exec("UPDATE account_storage SET reserved_bytes=4, limit_bytes=20 WHERE user_id='owner'");
    const key = `accounts/owner/jobs/${accepted.id}/0`;
    await writeOutput(env, key, new Uint8Array(8).fill(1), 'image/png');
    return { job: (await getJob(env, accepted.id))!, result: { sources: [{ objectKey: key, mimeType: 'image/png' }] } };
  }
  it('keeps overflow temporary through the scheduled retry when backup is disconnected', async () => {
    storage(1_000_000_000);
    const { job: saving, result } = await savingJob('purge-save-disconnected');
    asset('old', { bytes: 15 });
    disconnectDrive();
    await runGeneration(env, saving.id, { do: async (_name, _config, fn) => fn(), sleep: async () => {} }, { submit: async () => ({ result }), poll: async () => ({ state: 'running' }) });
    await runPurgeBackstop(env);
    expect(await getJob(env, saving.id)).toMatchObject({ state: 'needs_attention', error_code: 'storage_full', workflow_attempt: 0 });
    expect(db.prepare('SELECT asset_id FROM account_asset_retention').get()).toEqual({ asset_id: `${saving.id}-0` });
    expect(used()).toBe(15);
    expect(audits()).toEqual([]);
  });
  it('purges the oldest file so the result lands in the library, not in temporary overflow', async () => {
    storage(1_000_000_000);
    const { job: saving, result } = await savingJob('purge-save-token-0001');
    asset('old', { bytes: 15, age: 3 * DAY });
    await captureResult(env, saving, result);
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_asset_retention').get()).toEqual({ n: 0 });
    expect(live()).toEqual([`${saving.id}-0`]);
    expect(used()).toBe(8);
    expect(audits().map(row => [row.asset_id, row.reason, row.trigger_job_id])).toEqual([['old', 'result_save', saving.id]]);
  });
  it('saves through the Workflow to saved', async () => {
    storage(1_000_000_000);
    const { job: saving, result } = await savingJob('purge-save-token-0002');
    asset('old', { bytes: 15, age: 3 * DAY });
    const step: DurableStep = { do: async (_name, _config, fn) => fn(), sleep: async () => {} };
    await runGeneration(env, saving.id, step, { submit: async () => ({ result }), poll: async () => ({ state: 'running' }) });
    expect((await getJob(env, saving.id))?.state).toBe('saved');
    expect(live()).toEqual([`${saving.id}-0`]);
    expect(db.prepare('SELECT used_bytes,reserved_bytes FROM account_storage').get()).toEqual({ used_bytes: 8, reserved_bytes: 0 });
  });
  it('keeps the 24-hour temporary overflow, purging nothing, when the room cannot be made', async () => {
    storage(1_000_000_000);
    const { job: saving, result } = await savingJob('purge-save-token-0003');
    asset('young', { bytes: 15, age: 3_600_000 });
    await expect(captureResult(env, saving, result)).rejects.toMatchObject({ code: 'storage_full' });
    expect(db.prepare('SELECT asset_id FROM account_asset_retention').get()).toEqual({ asset_id: `${saving.id}-0` });
    expect(live()).toEqual([`${saving.id}-0`, 'young']);
    expect(used()).toBe(15);
    expect(audits()).toEqual([]);
  });
});

describe('browser import', () => {
  const metadata = { provider: 'local-test' as const, modelId: 'browser-original', mediaType: 'image' as const, inputMode: 'text' as const, prompt: 'Imported', values: {}, referenceIds: [] };
  const intent = (clientImportId: string, bytes: number) => ({ clientImportId, bytes, mimeType: 'image/png', metadata });
  it('purges the oldest files to make room for the import', async () => {
    storage(100); asset('old', { bytes: 80, age: 3 * DAY });
    const started = await beginImport(env, 'owner', intent('purge-import-0001', 50));
    expect(started.state).toBe('pending');
    expect(db.prepare('SELECT used_bytes,reserved_bytes FROM account_storage').get()).toEqual({ used_bytes: 0, reserved_bytes: 50 });
    expect(audits().map(row => [row.asset_id, row.reason])).toEqual([['old', 'import']]);
  });
  it('refuses as before, purging nothing, when the room cannot be made or room is not the obstacle', async () => {
    storage(100); asset('young', { bytes: 80, age: 0 });
    await expect(beginImport(env, 'owner', intent('purge-import-0002', 50))).rejects.toMatchObject({ code: 'capacity' });
    expect(live()).toEqual(['young']);
    // Three active imports: a full library is not what stops the fourth.
    db.exec("UPDATE account_storage SET limit_bytes=1000 WHERE user_id='owner'");
    asset('old', { bytes: 100, age: 3 * DAY });
    for (const id of ['purge-import-0003', 'purge-import-0004', 'purge-import-0005']) await beginImport(env, 'owner', intent(id, 1));
    db.exec("UPDATE account_storage SET limit_bytes=200 WHERE user_id='owner'");
    await expect(beginImport(env, 'owner', intent('purge-import-0006', 50))).rejects.toMatchObject({ code: 'capacity' });
    expect(live()).toEqual(['old', 'young']);
    expect(audits()).toEqual([]);
  });
});

describe('YouTube clip saved to the library', () => {
  it('reserves room after purging the oldest file, or returns false and purges nothing', async () => {
    storage(100); asset('old', { bytes: 80, age: 3 * DAY });
    expect(await reserveLibraryRoom(env, 'owner', 50)).toBe(true);
    expect(db.prepare('SELECT used_bytes,reserved_bytes FROM account_storage').get()).toEqual({ used_bytes: 0, reserved_bytes: 50 });
    expect(audits().map(row => [row.asset_id, row.reason])).toEqual([['old', 'youtube_clip']]);
    asset('young', { bytes: 40, age: 0 });
    expect(await reserveLibraryRoom(env, 'owner', 20)).toBe(false);
    expect(live()).toEqual(['young']);
  });
  it('saves the clip to the library instead of falling back to a temporary input', async () => {
    const { env: youtubeEnv, db: youtubeDb } = agentEnv({ YOUTUBE_IMPORTER: fakeImporter(() => clipOk()).namespace });
    youtubeDb.prepare('INSERT INTO account_storage (user_id,limit_bytes,used_bytes) VALUES (?,?,?)').run(OWNER, 4096, 3000);
    youtubeDb.prepare('INSERT INTO account_assets (id,user_id,job_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('old', OWNER, null, `accounts/${OWNER}/assets/old`, 'image', 'image/png', 3000, JSON.stringify(local), Date.now() - 3 * DAY);
    connectDrive(youtubeDb);
    recordCopy(youtubeDb, 'old');
    const clip = await importYouTubeClip(youtubeEnv, OWNER, { url: 'https://youtu.be/aqz-KE-bpKQ', startSeconds: 62, endSeconds: 74.4, edit: { provider: 'runware', modelId: 'bytedance:seedance@2.5' }, saveToLibrary: true });
    expect(clip).toMatchObject({ savedToLibrary: true, assetId: expect.any(String) });
    expect(youtubeDb.prepare('SELECT used_bytes,reserved_bytes FROM account_storage').get()).toEqual({ used_bytes: CLIP_BYTES.length, reserved_bytes: 0 });
    expect(youtubeDb.prepare('SELECT asset_id,reason FROM account_library_purges').all()).toEqual([{ asset_id: 'old', reason: 'youtube_clip' }]);
    youtubeDb.close();
  });
});

describe('scheduled backstop', () => {
  function overflowed() {
    storage(100);
    const result = JSON.stringify({ sources: [{ objectKey: 'accounts/owner/jobs/stuck/0', mimeType: 'image/png' }] });
    job('stuck', 'needs_attention', 3_600_000, { reservation: 10, error_code: 'storage_full', result_json: result });
    db.exec("UPDATE account_jobs SET provider_task=NULL, failure_reason='storage_full' WHERE id='stuck'");
    db.exec("UPDATE account_storage SET reserved_bytes=10, active_jobs=1 WHERE user_id='owner'");
    asset('stuck-0', { bytes: 40, jobId: 'stuck', temporary: true, age: 3_600_000 });
    objects.set('accounts/owner/jobs/stuck/0', { bytes: new Uint8Array(40), contentType: 'image/png' });
  }
  it('purges for a temporary result, promotes it, and resumes the job without submitting again', async () => {
    overflowed(); asset('old', { bytes: 80, age: 3 * DAY });
    await runPurgeBackstop(env);
    expect(audits().map(row => [row.asset_id, row.reason, row.trigger_job_id])).toEqual([['old', 'scheduled', 'stuck']]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_asset_retention').get()).toEqual({ n: 0 });
    expect(used()).toBe(40);
    expect(await getJob(env, 'stuck')).toMatchObject({ state: 'saving', workflow_attempt: 1, error_code: null });
    // The re-run finds the result already permanent; the provider is never called again.
    const submit = vi.fn(async () => { throw new Error('must not submit'); });
    await runGeneration(env, 'stuck', { do: async (_name, _config, fn) => fn(), sleep: async () => {} }, { submit, poll: async () => ({ state: 'running' }) });
    expect(submit).not.toHaveBeenCalled();
    expect(await getJob(env, 'stuck')).toMatchObject({ state: 'saved' });
    expect(db.prepare('SELECT used_bytes,reserved_bytes FROM account_storage').get()).toEqual({ used_bytes: 40, reserved_bytes: 0 });
  });
  it('leaves the job waiting and its result temporary when the room cannot be made', async () => {
    overflowed(); asset('young', { bytes: 80, age: 0 });
    await runPurgeBackstop(env);
    expect(audits()).toEqual([]);
    expect(db.prepare('SELECT asset_id FROM account_asset_retention').get()).toEqual({ asset_id: 'stuck-0' });
    expect(await getJob(env, 'stuck')).toMatchObject({ state: 'needs_attention', error_code: 'storage_full', workflow_attempt: 0 });
  });
});
