// cloud/src/backup/index.ts
// HTTP routes, status summary, and account-deletion token revocation for Google Drive backup.

import type { CloudBackupCounts, CloudBackupView } from '../../../lib/account/contracts';
import { googleEnabled } from '../google';
import { currentAccount } from '../sessions';
import { cookie, cookieName, hash, json, randomToken, readCookie, type Env } from '../security';
import { decryptBackupToken, encryptBackupToken } from '../vault';
import {
  DRIVE_CALLBACK_PATH,
  driveAuthorizationUrl,
  driveFolderUrl,
  exchangeDriveCode,
  type DriveTransport,
} from './drive';
import { isFakeBackupEnabled } from './fake';
import { BACKUP_ROOT_FOLDER, ensureRootFolder, transportFor, type BackupRow } from './runner';

export { runBackupPass } from './runner';

interface BackupOAuthAttempt {
  user_id: string;
  provider: 'google-drive';
  verifier: string;
}

function redirect(location: string, cookies: string[]) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  cookies.forEach(value => headers.append('Set-Cookie', value));
  return new Response(null, { status: 303, headers });
}

function backupAvailable(env: Env): boolean {
  return googleEnabled(env) || isFakeBackupEnabled(env);
}

/** Read live library counts + skipped items scoped to the active backup connection. */
async function backupCounts(env: Env, userId: string, connectionId: string, now: number): Promise<CloudBackupCounts> {
  const live = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN i.connection_id = ? AND i.state = 'copied' AND i.verify_needed = 0 THEN 1 ELSE 0 END), 0) AS copied,
       COALESCE(SUM(CASE WHEN i.connection_id = ? AND i.state = 'failed' THEN 1 ELSE 0 END), 0) AS failed
     FROM account_assets a
     LEFT JOIN account_asset_retention r ON r.asset_id = a.id
     LEFT JOIN account_backup_items i ON i.user_id = a.user_id AND i.asset_id = a.id
     WHERE a.user_id = ? AND a.deleted = 0 AND (r.expires_at IS NULL OR r.expires_at > ?)`,
  ).bind(connectionId, connectionId, userId, now).first<{ total: number; copied: number; failed: number }>();

  const skippedRow = await env.DB.prepare(
    `SELECT COUNT(*) AS skipped FROM account_backup_items
     WHERE user_id = ? AND connection_id = ? AND state = 'skipped'`,
  ).bind(userId, connectionId).first<{ skipped: number }>();

  const total = Number(live?.total ?? 0);
  const copied = Number(live?.copied ?? 0);
  const failed = Number(live?.failed ?? 0);
  const waiting = Math.max(0, total - copied - failed);
  return { total, copied, waiting, failed, skipped: Number(skippedRow?.skipped ?? 0) };
}

export async function readBackupStatus(env: Env, userId: string, now = Date.now()): Promise<CloudBackupView> {
  const available = backupAvailable(env);
  const fakeBackup = isFakeBackupEnabled(env);
  const row = await env.DB.prepare('SELECT * FROM account_backups WHERE user_id = ?').bind(userId).first<BackupRow>();
  if (!row) {
    return { accountId: userId, available, ...(fakeBackup ? { fakeBackup: true } : {}), connection: null };
  }
  const counts = await backupCounts(env, userId, row.connection_id, now);
  return {
    accountId: userId,
    available,
    ...(fakeBackup ? { fakeBackup: true } : {}),
    connection: {
      provider: row.provider,
      email: row.drive_email,
      status: row.status,
      folderUrl: driveFolderUrl(row.root_folder_id),
      lastError: row.last_error,
      lastCopiedAt: row.last_copied_at,
      nextRetryAt: row.next_retry_at,
      counts,
    },
  };
}

async function saveBackupConnection(
  env: Env,
  userId: string,
  email: string,
  refreshToken: string,
  accessToken: string,
  transport: DriveTransport,
  now: number,
) {
  const existing = await env.DB.prepare('SELECT * FROM account_backups WHERE user_id = ?').bind(userId).first<BackupRow>();
  const sameDriveAccount = existing && existing.drive_email.toLowerCase() === email.toLowerCase();
  const connectionId = sameDriveAccount ? existing.connection_id : crypto.randomUUID();
  const encrypted = await encryptBackupToken(env, userId, 'google-drive', refreshToken);

  const row: BackupRow = {
    user_id: userId,
    connection_id: connectionId,
    provider: 'google-drive',
    drive_email: email,
    ciphertext: encrypted.ciphertext,
    nonce: encrypted.nonce,
    key_version: encrypted.key_version,
    root_folder_id: sameDriveAccount ? existing.root_folder_id : null,
    month_folders_json: sameDriveAccount ? existing.month_folders_json : '{}',
    status: 'active',
    last_error: null,
    next_retry_at: null,
    consecutive_failures: 0,
    last_copied_at: sameDriveAccount ? existing.last_copied_at : null,
    created_at: sameDriveAccount ? existing.created_at : now,
    updated_at: now,
  };

  // Switching to a different Google Drive account clears prior Drive file IDs so
  // the newly connected Drive receives every library file from scratch.
  const statements = [
    env.DB.prepare(
      `INSERT INTO account_backups
         (user_id, connection_id, provider, drive_email, ciphertext, nonce, key_version,
          root_folder_id, month_folders_json, status, last_error, next_retry_at,
          consecutive_failures, last_copied_at, created_at, updated_at)
       VALUES (?, ?, 'google-drive', ?, ?, ?, ?, ?, ?, 'active', NULL, NULL, 0, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         connection_id = excluded.connection_id,
         drive_email = excluded.drive_email,
         ciphertext = excluded.ciphertext,
         nonce = excluded.nonce,
         key_version = excluded.key_version,
         root_folder_id = excluded.root_folder_id,
         month_folders_json = excluded.month_folders_json,
         status = 'active',
         last_error = NULL,
         next_retry_at = NULL,
         consecutive_failures = 0,
         last_copied_at = excluded.last_copied_at,
         updated_at = excluded.updated_at`,
    ).bind(
      row.user_id,
      row.connection_id,
      row.drive_email,
      row.ciphertext,
      row.nonce,
      row.key_version,
      row.root_folder_id,
      row.month_folders_json,
      row.last_copied_at,
      row.created_at,
      row.updated_at,
    ),
  ];
  if (!sameDriveAccount) {
    statements.push(env.DB.prepare('DELETE FROM account_backup_items WHERE user_id = ?').bind(userId));
  }
  await env.DB.batch(statements);

  // Best-effort folder creation so "Open folder" works immediately after connect.
  // If Drive is momentarily unreachable, the next scheduled pass creates it.
  try {
    await ensureRootFolder(env, row, accessToken, transport, { root: false }, () => {}, now);
  } catch {
    // Non-fatal: runner will create `BACKUP_ROOT_FOLDER` on the next pass.
    void BACKUP_ROOT_FOLDER;
  }
}

/**
 * Best-effort token revocation called BEFORE `DELETE FROM account_users` cascades
 * `account_backups` away. Never throws so a Google outage cannot block deletion.
 */
export async function revokeBackupOnAccountDelete(env: Env, userId: string, transportOverride?: DriveTransport): Promise<void> {
  try {
    const row = await env.DB.prepare('SELECT * FROM account_backups WHERE user_id = ?').bind(userId).first<BackupRow>();
    if (!row) return;
    const refreshToken = await decryptBackupToken(env, userId, row.provider, row);
    await transportFor(env, transportOverride).revokeToken(refreshToken);
  } catch {
    // Best-effort revocation only.
  }
}

export async function cleanupBackupOAuth(env: Env, now = Date.now()) {
  await env.DB.prepare('DELETE FROM account_backup_oauth WHERE expires_at <= ?').bind(now).run();
}

export async function backupRoutes(
  request: Request,
  env: Env,
  options: { transport?: DriveTransport; exchangeCode?: typeof exchangeDriveCode } = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== '/api/account/backup' && !path.startsWith('/api/account/backup/')) return null;

  // OAuth callback: verifies state + HttpOnly backup_oauth cookie + active signed-in user.
  if (path === DRIVE_CALLBACK_PATH && request.method === 'GET') {
    const clearCookie = cookie(env, 'backup_oauth', '', 0);
    const fail = (reason = 'failed') => redirect(`${env.APP_ORIGIN}/account?backup=${reason}`, [clearCookie]);
    if (!googleEnabled(env)) return fail();
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const oauthError = url.searchParams.get('error');
    const binding = readCookie(request, cookieName(env, 'backup_oauth'));
    if (!state || state.length > 128 || !binding) return fail();

    // Consume atomically before exchanging with Google so callbacks cannot be replayed.
    const attempt = await env.DB.prepare(
      `DELETE FROM account_backup_oauth
       WHERE state_hash = ? AND binding_hash = ? AND expires_at > ?
       RETURNING user_id, provider, verifier`,
    ).bind(await hash(state), await hash(binding), Date.now()).first<BackupOAuthAttempt>();
    if (!attempt) return fail();
    if (oauthError) return fail(oauthError === 'access_denied' ? 'cancelled' : 'failed');
    if (!code) return fail();

    const account = await currentAccount(request, env);
    if (!account || account.id !== attempt.user_id) return fail('account-changed');

    try {
      const exchange = options.exchangeCode ?? exchangeDriveCode;
      const transport = transportFor(env, options.transport);
      const tokens = await exchange(env, code, attempt.verifier);
      const about = await transport.getAbout(tokens.accessToken);
      await saveBackupConnection(env, account.id, about.email, tokens.refreshToken, tokens.accessToken, transport, Date.now());
      return redirect(`${env.APP_ORIGIN}/account?backup=connected`, [clearCookie]);
    } catch {
      return fail();
    }
  }

  const account = await currentAccount(request, env);
  if (!account) return json({ error: 'Sign in to manage cloud backup.' }, 401);

  if (path === '/api/account/backup' && request.method === 'GET') {
    return json(await readBackupStatus(env, account.id));
  }

  if (path === '/api/account/backup/google-drive/start' && request.method === 'POST') {
    if (!backupAvailable(env)) {
      return json({ error: 'Google Drive backup is not configured yet.' }, 503);
    }
    if (isFakeBackupEnabled(env) && !options.transport) {
      const now = Date.now();
      const email = `drive-${account.email}`;
      const transport = transportFor(env);
      await saveBackupConnection(env, account.id, email, `fake-refresh:${email}`, `fake-access:${email}`, transport, now);
      return json({ connected: true, backup: await readBackupStatus(env, account.id, now) });
    }
    const state = randomToken();
    const binding = randomToken();
    const verifier = randomToken();
    await env.DB.prepare(
      `INSERT INTO account_backup_oauth (state_hash, binding_hash, user_id, provider, verifier, expires_at)
       VALUES (?, ?, ?, 'google-drive', ?, ?)`,
    ).bind(await hash(state), await hash(binding), account.id, verifier, Date.now() + 600_000).run();
    return json(
      { url: await driveAuthorizationUrl(env, state, verifier) },
      200,
      [cookie(env, 'backup_oauth', binding, 600)],
    );
  }

  if (path === '/api/account/backup/pause' && request.method === 'POST') {
    const row = await env.DB.prepare('SELECT status FROM account_backups WHERE user_id = ?').bind(account.id).first<{ status: BackupRow['status'] }>();
    if (!row) return json({ error: 'Google Drive is not connected.' }, 404);
    if (row.status === 'auth_error') return json({ error: 'Reconnect Google Drive first.' }, 409);
    await env.DB.prepare(
      `UPDATE account_backups SET status = 'paused', next_retry_at = NULL, updated_at = ? WHERE user_id = ?`,
    ).bind(Date.now(), account.id).run();
    return json(await readBackupStatus(env, account.id));
  }

  if (path === '/api/account/backup/resume' && request.method === 'POST') {
    const row = await env.DB.prepare('SELECT status FROM account_backups WHERE user_id = ?').bind(account.id).first<{ status: BackupRow['status'] }>();
    if (!row) return json({ error: 'Google Drive is not connected.' }, 404);
    if (row.status === 'auth_error') return json({ error: 'Reconnect Google Drive to resume.' }, 409);
    const now = Date.now();
    // For drive_full ("Check now"), keep status='drive_full' with next_retry_at=0 or set active
    // so the next pass immediately re-probes quota / uploads. Setting active lets uploads retry right away.
    await env.DB.prepare(
      `UPDATE account_backups
       SET status = 'active', last_error = NULL, next_retry_at = NULL, consecutive_failures = 0, updated_at = ?
       WHERE user_id = ?`,
    ).bind(now, account.id).run();
    return json(await readBackupStatus(env, account.id, now));
  }

  if (path === '/api/account/backup/resync' && request.method === 'POST') {
    const row = await env.DB.prepare('SELECT connection_id, status FROM account_backups WHERE user_id = ?')
      .bind(account.id).first<{ connection_id: string; status: BackupRow['status'] }>();
    if (!row) return json({ error: 'Google Drive is not connected.' }, 404);
    if (row.status === 'auth_error') return json({ error: 'Reconnect Google Drive first.' }, 409);
    const now = Date.now();
    await env.DB.batch([
      // Verify copied items before re-uploading so intact Drive files are never duplicated.
      env.DB.prepare(
        `UPDATE account_backup_items
         SET verify_needed = 1, claimed_until = NULL, next_retry_at = NULL, updated_at = ?
         WHERE user_id = ? AND connection_id = ? AND state = 'copied'`,
      ).bind(now, account.id, row.connection_id),
      env.DB.prepare(
        `UPDATE account_backup_items
         SET state = 'waiting', verify_needed = 0, attempts = 0, next_retry_at = NULL,
             claimed_until = NULL, last_error = NULL, upload_uri = NULL, uploaded_bytes = 0, updated_at = ?
         WHERE user_id = ? AND connection_id = ? AND state = 'failed'`,
      ).bind(now, account.id, row.connection_id),
      env.DB.prepare(
        `UPDATE account_backups
         SET status = 'active', last_error = NULL, next_retry_at = NULL, consecutive_failures = 0, updated_at = ?
         WHERE user_id = ?`,
      ).bind(now, account.id),
    ]);
    return json(await readBackupStatus(env, account.id, now));
  }

  if (path === '/api/account/backup/retry-failed' && request.method === 'POST') {
    const row = await env.DB.prepare('SELECT connection_id, status FROM account_backups WHERE user_id = ?')
      .bind(account.id).first<{ connection_id: string; status: BackupRow['status'] }>();
    if (!row) return json({ error: 'Google Drive is not connected.' }, 404);
    if (row.status === 'auth_error') return json({ error: 'Reconnect Google Drive first.' }, 409);
    const now = Date.now();
    await env.DB.prepare(
      `UPDATE account_backup_items
       SET state = 'waiting', attempts = 0, next_retry_at = NULL, claimed_until = NULL,
           last_error = NULL, upload_uri = NULL, uploaded_bytes = 0, updated_at = ?
       WHERE user_id = ? AND connection_id = ? AND state = 'failed'`,
    ).bind(now, account.id, row.connection_id).run();
    return json(await readBackupStatus(env, account.id, now));
  }

  if (path === '/api/account/backup' && request.method === 'DELETE') {
    await revokeBackupOnAccountDelete(env, account.id, options.transport);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM account_backup_items WHERE user_id = ?').bind(account.id),
      env.DB.prepare('DELETE FROM account_backups WHERE user_id = ?').bind(account.id),
    ]);
    return json(await readBackupStatus(env, account.id));
  }

  return json({ error: 'Not found.' }, 404);
}
