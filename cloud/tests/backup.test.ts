import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adapter } from './database';
import { memoryBucket } from './bucket';
import { LOCAL_SCHEMA } from '../src/schema';
import { createSession } from '../src/sessions';
import { decryptBackupToken, decryptSecret, encryptBackupToken, listConnections } from '../src/vault';
import { backupRoutes, readBackupStatus, revokeBackupOnAccountDelete } from '../src/backup';
import { DriveError, type DriveTransport } from '../src/backup/drive';
import { runBackupPass } from '../src/backup/runner';
import { deleteAccount } from '../src/lifecycle';
import type { Env } from '../src/security';

const ENC_KEYS = JSON.stringify({ '1': Buffer.alloc(32, 7).toString('base64') });

interface StoredDriveNode {
  id: string;
  name: string;
  parentId: string;
  kind: 'folder' | 'file';
  mimeType: string;
  trashed: boolean;
  bytes: Uint8Array;
}

function createMemoryDrive(options: {
  email?: string;
  quotaLimit?: number | null;
  quotaUsage?: number | null;
} = {}) {
  let seq = 1;
  let email = options.email ?? 'drive@example.test';
  let quotaLimit: number | null = options.quotaLimit ?? 10_000_000;
  let quotaUsage: number | null = options.quotaUsage ?? 1_000;
  let failSidecarOnce = false;
  let failChunkWith: DriveError | null = null;
  let failRefreshWith: DriveError | null = null;
  const nodes = new Map<string, StoredDriveNode>();
  const sessions = new Map<string, { name: string; parentId: string; mimeType: string; totalBytes: number; bytes: Uint8Array }>();
  const revoked: string[] = [];
  const uploadedOrder: string[] = [];

  const transport: DriveTransport = {
    async refreshAccessToken(_env, refreshToken) {
      if (failRefreshWith) throw failRefreshWith;
      return { accessToken: `access:${refreshToken}` };
    },
    async revokeToken(token) {
      revoked.push(token);
    },
    async getAbout() {
      return { email, quotaLimit, quotaUsage };
    },
    async getFileStatus(_token, fileId) {
      let node = nodes.get(fileId);
      if (!node) return 'missing';
      while (node) {
        if (node.trashed) return 'missing';
        if (node.parentId === 'root') break;
        node = nodes.get(node.parentId);
      }
      return 'ok';
    },
    async findFolder(_token, name, parentId = 'root') {
      for (const node of nodes.values()) {
        if (node.kind === 'folder' && !node.trashed && node.name === name && node.parentId === parentId) {
          return node.id;
        }
      }
      return null;
    },
    async createFolder(_token, name, parentId = 'root') {
      const id = `folder-${seq++}`;
      nodes.set(id, { id, name, parentId, kind: 'folder', mimeType: 'application/vnd.google-apps.folder', trashed: false, bytes: new Uint8Array() });
      return id;
    },
    async startResumableUpload(_token, { name, parentId, mimeType, totalBytes }) {
      const uploadUri = `https://upload.drive.test/session-${seq++}`;
      sessions.set(uploadUri, { name, parentId, mimeType, totalBytes, bytes: new Uint8Array(totalBytes) });
      return { uploadUri };
    },
    async uploadChunk(uploadUri, chunk, offset, totalBytes) {
      if (failChunkWith) {
        const err = failChunkWith;
        failChunkWith = null;
        throw err;
      }
      const session = sessions.get(uploadUri);
      if (!session || session.totalBytes !== totalBytes) throw new DriveError('not_found', 'Expired session', 404);
      session.bytes.set(chunk, offset);
      const nextOffset = offset + chunk.byteLength;
      if (nextOffset >= totalBytes) {
        sessions.delete(uploadUri);
        const id = `file-${seq++}`;
        nodes.set(id, { id, name: session.name, parentId: session.parentId, kind: 'file', mimeType: session.mimeType, trashed: false, bytes: session.bytes });
        uploadedOrder.push(session.name);
        return { done: true, fileId: id };
      }
      return { done: false, nextOffset };
    },
    async uploadJsonFile(_token, { name, parentId, body }) {
      if (failSidecarOnce) {
        failSidecarOnce = false;
        throw new DriveError('transient', 'Sidecar blip', 503);
      }
      const id = `sidecar-${seq++}`;
      nodes.set(id, { id, name, parentId, kind: 'file', mimeType: 'application/json', trashed: false, bytes: new TextEncoder().encode(body) });
      return { fileId: id };
    },
  };

  return {
    transport,
    nodes,
    revoked,
    uploadedOrder,
    setEmail(next: string) { email = next; },
    setQuota(limit: number | null, usage: number | null) { quotaLimit = limit; quotaUsage = usage; },
    failSidecarOnce() { failSidecarOnce = true; },
    failNextChunk(err: DriveError) { failChunkWith = err; },
    setRefreshError(err: DriveError | null) { failRefreshWith = err; },
  };
}

let db: DatabaseSync | undefined;

function setup() {
  db = new DatabaseSync(':memory:');
  db.exec(LOCAL_SCHEMA);
  const { bucket, objects } = memoryBucket();
  const env: Env = {
    DB: adapter(db),
    ASSETS: bucket,
    APP_ORIGIN: 'https://sceneassembly.mzork.com',
    GOOGLE_CLIENT_ID: 'client-id',
    GOOGLE_CLIENT_SECRET: 'client-secret',
    ACCOUNT_ENCRYPTION_KEYS: ENC_KEYS,
    ACCOUNT_ENCRYPTION_VERSION: '1',
  };
  return { db, env, objects };
}

async function seedUser(env: Env, subject = 'g-1', email = 'creator@example.test') {
  const cookieHeader = await createSession(env, { subject, email, name: 'Creator' });
  const cookiePair = cookieHeader.split(';')[0];
  const row = await env.DB.prepare('SELECT id FROM account_users WHERE google_subject = ?').bind(subject).first<{ id: string }>();
  return { userId: row!.id, cookiePair };
}

async function seedAsset(
  env: Env,
  objects: Map<string, { bytes: Uint8Array; contentType: string }>,
  args: {
    id: string;
    userId: string;
    prompt: string;
    createdAt: number;
    bytes?: Uint8Array;
    kind?: 'image' | 'video';
    mimeType?: string;
    provider?: string;
    modelId?: string;
    expiresAt?: number;
    rating?: 'down' | 'good' | 'great';
  },
) {
  const bytes = args.bytes ?? new Uint8Array([1, 2, 3, 4]);
  const kind = args.kind ?? 'image';
  const mimeType = args.mimeType ?? (kind === 'image' ? 'image/png' : 'video/mp4');
  const key = `accounts/${args.userId}/assets/${args.id}`;
  objects.set(key, { bytes, contentType: mimeType });
  const metadata = {
    provider: args.provider ?? 'gemini',
    modelId: args.modelId ?? 'gemini-3-pro-image-preview',
    mediaType: kind,
    inputMode: 'text',
    prompt: args.prompt,
    values: { aspectRatio: '16:9' },
    referenceIds: ['internal-ref-1'],
  };
  await env.DB.prepare(
    `INSERT INTO account_assets (id, user_id, job_id, object_key, kind, mime_type, bytes, metadata_json, created_at, rating)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(args.id, args.userId, key, kind, mimeType, bytes.byteLength, JSON.stringify(metadata), args.createdAt, args.rating ?? null).run();
  if (args.expiresAt !== undefined) {
    await env.DB.prepare('INSERT INTO account_asset_retention (asset_id, expires_at) VALUES (?, ?)').bind(args.id, args.expiresAt).run();
  }
  return key;
}

async function connectViaOAuth(env: Env, cookiePair: string, drive: ReturnType<typeof createMemoryDrive>, refreshToken = 'refresh-token-1') {
  const startRes = await backupRoutes(
    new Request('https://sceneassembly.mzork.com/api/account/backup/google-drive/start', {
      method: 'POST',
      headers: { cookie: cookiePair, origin: env.APP_ORIGIN },
    }),
    env,
    { transport: drive.transport },
  );
  expect(startRes?.status).toBe(200);
  const startJson = await startRes!.json() as { url: string };
  const authUrl = new URL(startJson.url);
  expect(authUrl.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
  expect(authUrl.searchParams.get('access_type')).toBe('offline');
  expect(authUrl.searchParams.get('prompt')).toBe('consent select_account');

  const oauthCookie = startRes!.headers.get('set-cookie')!.split(';')[0];
  expect(oauthCookie).toContain('sa_backup_oauth=');

  const state = authUrl.searchParams.get('state')!;
  const cbRes = await backupRoutes(
    new Request(`https://sceneassembly.mzork.com/api/account/backup/google-drive/callback?state=${encodeURIComponent(state)}&code=auth-code`, {
      method: 'GET',
      headers: { cookie: `${cookiePair}; ${oauthCookie}` },
    }),
    env,
    {
      transport: drive.transport,
      exchangeCode: async () => ({ accessToken: 'access-initial', refreshToken }),
    },
  );
  expect(cbRes?.status).toBe(303);
  expect(cbRes?.headers.get('location')).toBe('https://sceneassembly.mzork.com/account?backup=connected');
  return { state, oauthCookie };
}

afterEach(() => {
  try { db?.close(); } catch {} finally { db = undefined; }
  vi.restoreAllMocks();
});

describe('google drive backup', () => {
  it('domain-separates backup tokens from provider connections in the vault', async () => {
    const { env } = setup();
    const { userId } = await seedUser(env);
    const envelope = await encryptBackupToken(env, userId, 'google-drive', 'rt-secret-123');
    expect(await decryptBackupToken(env, userId, 'google-drive', envelope)).toBe('rt-secret-123');
    await expect(decryptSecret(env, userId, 'gemini', envelope)).rejects.toThrow();
    expect(await listConnections(env, userId)).toEqual([]);
  });

  it('connects via separate OAuth, rejects callback replay and account swap', async () => {
    const { env } = setup();
    const user1 = await seedUser(env, 'g-1', 'one@example.test');
    const user2 = await seedUser(env, 'g-2', 'two@example.test');
    const drive = createMemoryDrive({ email: 'backup-box@gmail.com' });

    const { state, oauthCookie } = await connectViaOAuth(env, user1.cookiePair, drive);
    const status = await readBackupStatus(env, user1.userId);
    expect(status.connection?.email).toBe('backup-box@gmail.com');
    expect(status.connection?.folderUrl).toMatch(/^https:\/\/drive\.google\.com\/drive\/folders\/folder-/);
    // Provider connections table stays untouched.
    expect(await listConnections(env, user1.userId)).toEqual([]);

    // Replaying the same callback state fails.
    const replay = await backupRoutes(
      new Request(`https://sceneassembly.mzork.com/api/account/backup/google-drive/callback?state=${encodeURIComponent(state)}&code=auth-code`, {
        method: 'GET',
        headers: { cookie: `${user1.cookiePair}; ${oauthCookie}` },
      }),
      env,
      { transport: drive.transport, exchangeCode: async () => ({ accessToken: 'a', refreshToken: 'r' }) },
    );
    expect(replay?.headers.get('location')).toBe('https://sceneassembly.mzork.com/account?backup=failed');

    // Starting as user1 and completing callback signed in as user2 is rejected.
    const start2 = await backupRoutes(
      new Request('https://sceneassembly.mzork.com/api/account/backup/google-drive/start', {
        method: 'POST',
        headers: { cookie: user1.cookiePair, origin: env.APP_ORIGIN },
      }),
      env,
      { transport: drive.transport },
    );
    const url2 = new URL((await start2!.json() as { url: string }).url);
    const cookie2 = start2!.headers.get('set-cookie')!.split(';')[0];
    const swap = await backupRoutes(
      new Request(`https://sceneassembly.mzork.com/api/account/backup/google-drive/callback?state=${encodeURIComponent(url2.searchParams.get('state')!)}&code=c`, {
        method: 'GET',
        headers: { cookie: `${user2.cookiePair}; ${cookie2}` },
      }),
      env,
      { transport: drive.transport, exchangeCode: async () => ({ accessToken: 'a', refreshToken: 'r' }) },
    );
    expect(swap?.headers.get('location')).toBe('https://sceneassembly.mzork.com/account?backup=account-changed');
    expect((await readBackupStatus(env, user2.userId)).connection).toBeNull();
  });

  it('copies soonest-expiring temporary assets first, then permanent oldest-first, with clean JSON sidecars', async () => {
    const { env, objects } = setup();
    const { userId, cookiePair } = await seedUser(env);
    const drive = createMemoryDrive();
    await connectViaOAuth(env, cookiePair, drive);

    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    await seedAsset(env, objects, { id: 'perm-new', userId, prompt: 'Second permanent', createdAt: t0 + 20_000 });
    await seedAsset(env, objects, { id: 'perm-old', userId, prompt: 'First permanent', createdAt: t0 + 10_000, rating: 'great' });
    await seedAsset(env, objects, { id: 'temp-later', userId, prompt: 'Temp later', createdAt: t0 + 30_000, expiresAt: t0 + 500_000 });
    await seedAsset(env, objects, { id: 'temp-soon', userId, prompt: 'Temp soonest', createdAt: t0 + 40_000, expiresAt: t0 + 100_000 });

    const res = await runBackupPass(env, { now: t0 + 50_000, transport: drive.transport });
    expect(res.copied).toBe(4);
    expect(drive.uploadedOrder).toEqual([
      '2026-12-10_temp-soonest-gemini-3-pro-image_tempso.png',
      '2026-12-10_temp-later-gemini-3-pro-image_templa.png',
      '2026-12-10_first-permanent-gemini-3-pro-image_permol.png',
      '2026-12-10_second-permanent-gemini-3-pro-image_permne.png',
    ]);

    // Check companion JSON strips referenceIds and includes rating when present.
    const sidecarNode = [...drive.nodes.values()].find(n => n.name.includes('first-permanent') && n.name.endsWith('.json'))!;
    const sidecar = JSON.parse(new TextDecoder().decode(sidecarNode.bytes));
    expect(sidecar.prompt).toBe('First permanent');
    expect(sidecar.rating).toBe('great');
    expect(sidecar.referenceIds).toBeUndefined();
    expect(sidecar.assetId).toBe('perm-old');
  });

  it('resumes large chunked uploads across cron ticks and respects row leases', async () => {
    const { env, objects } = setup();
    const { userId, cookiePair } = await seedUser(env);
    const drive = createMemoryDrive();
    await connectViaOAuth(env, cookiePair, drive);

    const payload = new Uint8Array(25);
    for (let i = 0; i < payload.length; i++) payload[i] = i + 1;
    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    await seedAsset(env, objects, { id: 'big-vid', userId, prompt: 'Big clip', createdAt: t0, bytes: payload, kind: 'video', mimeType: 'video/mp4' });

    // Pass 1: budget allows only 10 bytes (1 chunk) — pauses mid-upload and persists offset.
    const pass1 = await runBackupPass(env, { now: t0 + 1_000, transport: drive.transport, chunkBytes: 10, maxBytesPerPass: 10 });
    expect(pass1.copied).toBe(0);
    expect(pass1.progressed).toBe(1);

    const midRow = await env.DB.prepare('SELECT state, uploaded_bytes, upload_uri, drive_file_id FROM account_backup_items WHERE asset_id = ?')
      .bind('big-vid').first<{ state: string; uploaded_bytes: number; upload_uri: string | null; drive_file_id: string | null }>();
    expect(midRow?.state).toBe('waiting');
    expect(midRow?.uploaded_bytes).toBe(10);
    expect(midRow?.upload_uri).toMatch(/^https:\/\/upload\.drive\.test\//);
    expect(midRow?.drive_file_id).toBeNull();

    // Simulate an active lease from another overlapping tick: runner must skip it.
    await env.DB.prepare('UPDATE account_backup_items SET claimed_until = ? WHERE asset_id = ?').bind(t0 + 600_000, 'big-vid').run();
    const overlapping = await runBackupPass(env, { now: t0 + 2_000, transport: drive.transport, chunkBytes: 10 });
    expect(overlapping.progressed).toBe(0);
    expect(overlapping.copied).toBe(0);

    // Clear lease and finish across remaining chunks.
    await env.DB.prepare('UPDATE account_backup_items SET claimed_until = NULL WHERE asset_id = ?').bind('big-vid').run();
    const pass2 = await runBackupPass(env, { now: t0 + 3_000, transport: drive.transport, chunkBytes: 10 });
    expect(pass2.copied).toBe(1);

    const uploadedMedia = [...drive.nodes.values()].find(n => n.name.endsWith('.mp4'))!;
    expect(uploadedMedia.bytes).toEqual(payload);
  });

  it('retries only the missing sidecar without re-uploading the media file', async () => {
    const { env, objects } = setup();
    const { userId, cookiePair } = await seedUser(env);
    const drive = createMemoryDrive();
    await connectViaOAuth(env, cookiePair, drive);

    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    await seedAsset(env, objects, { id: 'a1', userId, prompt: 'Sunset dunes', createdAt: t0 });
    drive.failSidecarOnce();

    const pass1 = await runBackupPass(env, { now: t0 + 1_000, transport: drive.transport });
    expect(pass1.copied).toBe(0);
    expect(drive.uploadedOrder).toHaveLength(1);

    // After backoff expires, pass 2 uploads ONLY the sidecar (media count stays 1).
    const pass2 = await runBackupPass(env, { now: t0 + 10 * 60_000, transport: drive.transport });
    expect(pass2.copied).toBe(1);
    expect(drive.uploadedOrder).toHaveLength(1);
    expect([...drive.nodes.values()].filter(n => n.name.endsWith('.json'))).toHaveLength(1);
  });

  it('detects a trashed Drive folder, recreates it, and verify-then-fill avoids duplicating intact files', async () => {
    const { env, objects } = setup();
    const { userId, cookiePair } = await seedUser(env);
    const drive = createMemoryDrive();
    await connectViaOAuth(env, cookiePair, drive);

    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    await seedAsset(env, objects, { id: 'keep-1', userId, prompt: 'Intact image', createdAt: t0 });
    await seedAsset(env, objects, { id: 'lost-2', userId, prompt: 'Deleted in drive', createdAt: t0 + 1_000 });
    await runBackupPass(env, { now: t0 + 2_000, transport: drive.transport });
    expect(drive.uploadedOrder).toHaveLength(2);

    // Delete just one media file in Drive and trigger "Back up everything again".
    const lostNode = [...drive.nodes.values()].find(n => n.name.includes('deleted-in-drive') && n.name.endsWith('.png'))!;
    lostNode.trashed = true;

    const resync = await backupRoutes(
      new Request('https://sceneassembly.mzork.com/api/account/backup/resync', {
        method: 'POST',
        headers: { cookie: cookiePair, origin: env.APP_ORIGIN },
      }),
      env,
      { transport: drive.transport },
    );
    expect(resync?.status).toBe(200);

    await runBackupPass(env, { now: t0 + 5_000, transport: drive.transport });
    // Intact file was verified and NOT re-uploaded; only the trashed file was re-uploaded.
    expect(drive.uploadedOrder).toHaveLength(3);
    expect(drive.uploadedOrder[2]).toContain('deleted-in-drive');

    // Now trash the entire root `Scene Assembly` folder and add a new asset:
    // runner must detect trashed root folder and create a fresh one.
    const rootRow = await env.DB.prepare('SELECT root_folder_id FROM account_backups WHERE user_id = ?').bind(userId).first<{ root_folder_id: string }>();
    const oldRootId = rootRow!.root_folder_id;
    drive.nodes.get(oldRootId)!.trashed = true;

    await seedAsset(env, objects, { id: 'after-trash', userId, prompt: 'After folder deleted', createdAt: t0 + 10_000 });
    await runBackupPass(env, { now: t0 + 11_000, transport: drive.transport });

    const newRootRow = await env.DB.prepare('SELECT root_folder_id FROM account_backups WHERE user_id = ?').bind(userId).first<{ root_folder_id: string }>();
    expect(newRootRow!.root_folder_id).not.toBe(oldRootId);
    expect(drive.nodes.get(newRootRow!.root_folder_id)?.trashed).toBe(false);
  });

  it('auto-resumes after Drive is full once space is freed, and pauses on revoked auth', async () => {
    const { env, objects } = setup();
    const { userId, cookiePair } = await seedUser(env);
    const drive = createMemoryDrive({ quotaLimit: 1000, quotaUsage: 1000 });
    await connectViaOAuth(env, cookiePair, drive);

    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    await seedAsset(env, objects, { id: 'a1', userId, prompt: 'Full test', createdAt: t0 });
    drive.failNextChunk(new DriveError('drive_full', 'Google Drive is full.', 403));

    await runBackupPass(env, { now: t0 + 1_000, transport: drive.transport });
    expect((await readBackupStatus(env, userId, t0 + 1_000)).connection?.status).toBe('drive_full');

    // Hourly probe while still full keeps status drive_full.
    await runBackupPass(env, { now: t0 + 61 * 60_000, transport: drive.transport });
    expect((await readBackupStatus(env, userId, t0 + 61 * 60_000)).connection?.status).toBe('drive_full');

    // User frees space in Google Drive -> next probe resumes automatically and copies the file.
    drive.setQuota(10_000, 1_000);
    const resumed = await runBackupPass(env, { now: t0 + 122 * 60_000, transport: drive.transport });
    expect(resumed.copied).toBe(1);
    expect((await readBackupStatus(env, userId, t0 + 122 * 60_000)).connection?.status).toBe('active');

    // Revoked refresh token transitions to auth_error.
    await seedAsset(env, objects, { id: 'a2', userId, prompt: 'Revoked test', createdAt: t0 + 123 * 60_000 });
    drive.setRefreshError(new DriveError('auth_revoked', 'invalid_grant', 401));
    await runBackupPass(env, { now: t0 + 124 * 60_000, transport: drive.transport });
    expect((await readBackupStatus(env, userId, t0 + 124 * 60_000)).connection?.status).toBe('auth_error');
  });

  it('marks assets missing from R2 as skipped and resets tracking when switching Google Drive accounts', async () => {
    const { env, objects } = setup();
    const { userId, cookiePair } = await seedUser(env);
    const drive = createMemoryDrive({ email: 'first@gmail.com' });
    await connectViaOAuth(env, cookiePair, drive, 'rt-first');

    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    await seedAsset(env, objects, { id: 'present', userId, prompt: 'Keep me', createdAt: t0 });
    const missingKey = await seedAsset(env, objects, { id: 'gone', userId, prompt: 'Missing bytes', createdAt: t0 + 1_000 });
    objects.delete(missingKey);

    const pass1 = await runBackupPass(env, { now: t0 + 2_000, transport: drive.transport });
    expect(pass1.copied).toBe(1);
    expect(pass1.skipped).toBe(1);

    // Reconnect a different Google account -> resets tracking so `present` backs up to the new Drive.
    drive.setEmail('second@gmail.com');
    await connectViaOAuth(env, cookiePair, drive, 'rt-second');
    const afterSwitch = await readBackupStatus(env, userId, t0 + 3_000);
    expect(afterSwitch.connection?.email).toBe('second@gmail.com');
    expect(afterSwitch.connection?.counts.copied).toBe(0);
    expect(afterSwitch.connection?.counts.waiting).toBe(2);

    const pass2 = await runBackupPass(env, { now: t0 + 4_000, transport: drive.transport });
    expect(pass2.copied).toBe(1);
    expect(drive.uploadedOrder).toHaveLength(2);
  });

  it('revokes token on disconnect and before account deletion cascades while leaving Drive files intact', async () => {
    const { env, objects } = setup();
    const { userId, cookiePair } = await seedUser(env);
    const drive = createMemoryDrive();
    await connectViaOAuth(env, cookiePair, drive, 'rt-to-revoke');

    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    await seedAsset(env, objects, { id: 'stay-in-drive', userId, prompt: 'Preserve me', createdAt: t0 });
    await runBackupPass(env, { now: t0 + 1_000, transport: drive.transport });
    const nodeCountBefore = drive.nodes.size;

    // Disconnect revokes token and leaves Drive files untouched.
    const del = await backupRoutes(
      new Request('https://sceneassembly.mzork.com/api/account/backup', {
        method: 'DELETE',
        headers: { cookie: cookiePair, origin: env.APP_ORIGIN },
      }),
      env,
      { transport: drive.transport },
    );
    expect(del?.status).toBe(200);
    expect(drive.revoked).toEqual(['rt-to-revoke']);
    expect(drive.nodes.size).toBe(nodeCountBefore);

    // Reconnect and delete the whole Scene Assembly account: token is revoked before cascade.
    await connectViaOAuth(env, cookiePair, drive, 'rt-on-delete');
    await revokeBackupOnAccountDelete(env, userId, drive.transport);
    expect(drive.revoked).toEqual(['rt-to-revoke', 'rt-on-delete']);

    await deleteAccount(env, userId);
    expect(await env.DB.prepare('SELECT 1 FROM account_backups WHERE user_id = ?').bind(userId).first()).toBeNull();
    expect(drive.nodes.size).toBe(nodeCountBefore);
  });
});
