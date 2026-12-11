// cloud/src/backup/runner.ts
// Bounded, resumable scheduled backup runner for Google Drive.
// Leaves capture paths untouched; discovers live assets lazily, prioritizes
// soonest-to-expire temporary overflow assets, leases claimed rows across
// overlapping 5-minute cron ticks, and streams R2 bytes in 8 MiB ranged chunks.

import { backupAssetFilenames, buildBackupSidecar, type BackupAssetDescriptor } from '../../../lib/account/backup-name';
import { assetView, type AssetRow } from '../assets';
import type { Env } from '../security';
import { decryptBackupToken, encryptBackupToken } from '../vault';
import { DriveError, googleDriveTransport, type DriveTransport } from './drive';
import { fakeDriveTransport, isFakeBackupEnabled } from './fake';

export const BACKUP_ROOT_FOLDER = 'Scene Assembly';
/** Google Drive resumable upload chunks must be multiples of 256 KiB. */
export const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024;
export const DEFAULT_LEASE_MS = 10 * 60_000;
export const DEFAULT_MAX_FILES_PER_PASS = 12;
export const DEFAULT_MAX_FILES_PER_ACCOUNT = 4;
export const DEFAULT_MAX_BYTES_PER_PASS = 64 * 1024 * 1024;
export const DEFAULT_MAX_SUBREQUESTS_PER_PASS = 80;
export const DEFAULT_MAX_WALL_MS = 25_000;
export const DEFAULT_MAX_ATTEMPTS = 6;
export const DRIVE_FULL_PROBE_MS = 60 * 60_000;
export const BASE_RETRY_MS = 5 * 60_000;
const MAX_RETRY_MS = 4 * 60 * 60_000;

export interface BackupRunOptions {
  now?: number;
  transport?: DriveTransport;
  chunkBytes?: number;
  leaseMs?: number;
  maxFilesPerPass?: number;
  maxFilesPerAccount?: number;
  maxBytesPerPass?: number;
  maxSubrequestsPerPass?: number;
  maxWallMs?: number;
  maxAttempts?: number;
}

export interface BackupRow {
  user_id: string;
  connection_id: string;
  provider: 'google-drive';
  drive_email: string;
  ciphertext: string;
  nonce: string;
  key_version: string;
  root_folder_id: string | null;
  month_folders_json: string;
  status: 'active' | 'paused' | 'drive_full' | 'auth_error';
  last_error: string | null;
  next_retry_at: number | null;
  consecutive_failures: number;
  last_copied_at: number | null;
  created_at: number;
  updated_at: number;
}

interface CandidateAssetRow extends AssetRow {
  item_state: 'waiting' | 'copied' | 'failed' | 'skipped' | null;
  item_connection_id: string | null;
  drive_file_id: string | null;
  drive_sidecar_id: string | null;
  upload_uri: string | null;
  uploaded_bytes: number | null;
  upload_filename: string | null;
  attempts: number | null;
}

interface VerifyItemRow {
  asset_id: string;
  drive_file_id: string | null;
  drive_sidecar_id: string | null;
}

export function transportFor(env: Env, override?: DriveTransport): DriveTransport {
  if (override) return override;
  return isFakeBackupEnabled(env) ? fakeDriveTransport : googleDriveTransport;
}

function retryDelayMs(attempts: number, retryAfterSeconds?: number): number {
  const backoff = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * Math.pow(2, Math.max(0, attempts - 1)));
  if (retryAfterSeconds && retryAfterSeconds > 0) {
    return Math.min(MAX_RETRY_MS, Math.max(backoff, retryAfterSeconds * 1000));
  }
  return backoff;
}

function parseMonthFolders(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (/^\d{4}-\d{2}$/.test(k) && typeof v === 'string' && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

function sanitizeBackupError(error: unknown): string {
  if (error instanceof DriveError) return error.message;
  return 'Backup failed temporarily. It will try again automatically.';
}

async function persistAccountAuthError(env: Env, userId: string, connectionId: string, now: number) {
  await env.DB.prepare(
    `UPDATE account_backups
     SET status = 'auth_error', last_error = ?, next_retry_at = NULL, updated_at = ?
     WHERE user_id = ? AND connection_id = ?`,
  ).bind('Google stopped accepting the connection. Reconnect to resume.', now, userId, connectionId).run();
}

async function persistAccountDriveFull(env: Env, userId: string, connectionId: string, now: number) {
  await env.DB.prepare(
    `UPDATE account_backups
     SET status = 'drive_full', last_error = ?, next_retry_at = ?, updated_at = ?
     WHERE user_id = ? AND connection_id = ?`,
  ).bind('Google Drive is full. Free space and backup will resume automatically.', now + DRIVE_FULL_PROBE_MS, now, userId, connectionId).run();
}

async function persistAccountBackoff(env: Env, account: BackupRow, now: number, retryAfterSeconds?: number, message?: string) {
  const failures = account.consecutive_failures + 1;
  const delay = retryDelayMs(failures, retryAfterSeconds);
  await env.DB.prepare(
    `UPDATE account_backups
     SET consecutive_failures = ?, next_retry_at = ?, last_error = COALESCE(?, last_error), updated_at = ?
     WHERE user_id = ? AND connection_id = ?`,
  ).bind(failures, now + delay, message ?? null, now, account.user_id, account.connection_id).run();
}

/** Ensure `Scene Assembly/` exists and is not trashed; verifies cached ID at most once per pass. */
export async function ensureRootFolder(
  env: Env,
  account: BackupRow,
  accessToken: string,
  transport: DriveTransport,
  verified: { root: boolean },
  spendSubrequest: () => void,
  now: number,
): Promise<string> {
  if (account.root_folder_id) {
    if (verified.root) return account.root_folder_id;
    spendSubrequest();
    const status = await transport.getFileStatus(accessToken, account.root_folder_id);
    if (status === 'ok') {
      verified.root = true;
      return account.root_folder_id;
    }
    // Deleted or trashed: invalidate cached root and all month subfolders.
    account.root_folder_id = null;
    account.month_folders_json = '{}';
  }

  spendSubrequest();
  let folderId = await transport.findFolder(accessToken, BACKUP_ROOT_FOLDER);
  if (!folderId) {
    spendSubrequest();
    folderId = await transport.createFolder(accessToken, BACKUP_ROOT_FOLDER);
  }
  account.root_folder_id = folderId;
  account.month_folders_json = '{}';
  verified.root = true;
  await env.DB.prepare(
    'UPDATE account_backups SET root_folder_id = ?, month_folders_json = ?, updated_at = ? WHERE user_id = ? AND connection_id = ?',
  ).bind(folderId, '{}', now, account.user_id, account.connection_id).run();
  return folderId;
}

async function ensureMonthFolder(
  env: Env,
  account: BackupRow,
  rootFolderId: string,
  month: string,
  accessToken: string,
  transport: DriveTransport,
  verifiedMonths: Set<string>,
  spendSubrequest: () => void,
  now: number,
): Promise<string> {
  const folders = parseMonthFolders(account.month_folders_json);
  const existing = folders[month];
  if (existing) {
    if (verifiedMonths.has(month)) return existing;
    spendSubrequest();
    const status = await transport.getFileStatus(accessToken, existing);
    if (status === 'ok') {
      verifiedMonths.add(month);
      return existing;
    }
    delete folders[month];
  }

  spendSubrequest();
  let monthId = await transport.findFolder(accessToken, month, rootFolderId);
  if (!monthId) {
    spendSubrequest();
    monthId = await transport.createFolder(accessToken, month, rootFolderId);
  }
  folders[month] = monthId;
  const serialized = JSON.stringify(folders);
  account.month_folders_json = serialized;
  verifiedMonths.add(month);
  await env.DB.prepare(
    'UPDATE account_backups SET month_folders_json = ?, updated_at = ? WHERE user_id = ? AND connection_id = ?',
  ).bind(serialized, now, account.user_id, account.connection_id).run();
  return monthId;
}

/** Mark waiting items whose asset was deleted or expired as `skipped` so they never retry forever. */
async function skipRemovedAssets(env: Env, userId: string, connectionId: string, now: number) {
  await env.DB.prepare(
    `UPDATE account_backup_items
     SET state = 'skipped', verify_needed = 0, upload_uri = NULL, uploaded_bytes = 0,
         claimed_until = NULL, last_error = 'Removed before backup.', updated_at = ?
     WHERE user_id = ? AND connection_id = ? AND state = 'waiting'
       AND (claimed_until IS NULL OR claimed_until <= ?)
       AND EXISTS (
         SELECT 1 FROM account_assets a
         LEFT JOIN account_asset_retention r ON r.asset_id = a.id
         WHERE a.id = account_backup_items.asset_id
           AND (a.deleted = 1 OR (r.expires_at IS NOT NULL AND r.expires_at <= ?))
       )`,
  ).bind(now, userId, connectionId, now, now).run();
}

/** Atomically insert or claim one item row so overlapping 5-minute ticks cannot double-upload. */
async function claimItem(
  env: Env,
  userId: string,
  assetId: string,
  connectionId: string,
  now: number,
  leaseMs: number,
): Promise<boolean> {
  const leaseUntil = now + leaseMs;
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO account_backup_items
       (user_id, asset_id, connection_id, state, verify_needed, uploaded_bytes, attempts, claimed_until, updated_at)
     VALUES (?, ?, ?, 'waiting', 0, 0, 0, ?, ?)`,
  ).bind(userId, assetId, connectionId, leaseUntil, now).run();
  if ((inserted.meta?.changes ?? 0) > 0) return true;

  // Existing row for a previous connection: reset cleanly and claim.
  const reset = await env.DB.prepare(
    `UPDATE account_backup_items
     SET connection_id = ?, state = 'waiting', verify_needed = 0,
         drive_file_id = NULL, drive_sidecar_id = NULL, upload_uri = NULL,
         uploaded_bytes = 0, upload_filename = NULL, attempts = 0,
         next_retry_at = NULL, claimed_until = ?, last_error = NULL,
         copied_at = NULL, updated_at = ?
     WHERE user_id = ? AND asset_id = ? AND connection_id != ?
       AND (claimed_until IS NULL OR claimed_until <= ?)`,
  ).bind(connectionId, leaseUntil, now, userId, assetId, connectionId, now).run();
  if ((reset.meta?.changes ?? 0) > 0) return true;

  // Same connection: claim only if waiting, due, and unleased.
  const claimed = await env.DB.prepare(
    `UPDATE account_backup_items
     SET claimed_until = ?, updated_at = ?
     WHERE user_id = ? AND asset_id = ? AND connection_id = ? AND state = 'waiting'
       AND (next_retry_at IS NULL OR next_retry_at <= ?)
       AND (claimed_until IS NULL OR claimed_until <= ?)`,
  ).bind(leaseUntil, now, userId, assetId, connectionId, now, now).run();
  return (claimed.meta?.changes ?? 0) > 0;
}

async function releaseClaim(env: Env, userId: string, assetId: string, now: number) {
  await env.DB.prepare(
    'UPDATE account_backup_items SET claimed_until = NULL, updated_at = ? WHERE user_id = ? AND asset_id = ?',
  ).bind(now, userId, assetId).run();
}

function descriptorFromRow(row: CandidateAssetRow): BackupAssetDescriptor {
  const view = assetView(row);
  return {
    id: view.id,
    kind: view.kind,
    mimeType: view.mimeType,
    bytes: view.bytes,
    createdAt: view.createdAt,
    metadata: view.metadata,
    origin: view.origin,
    startedBy: view.startedBy,
    rating: view.rating,
  };
}

/**
 * Bounded scheduled backup pass. Safe to invoke from the 5-minute cron:
 * caps files, bytes, subrequests, and wall time, rotates across accounts,
 * and persists partial resumable uploads across ticks.
 */
export async function runBackupPass(env: Env, options: BackupRunOptions = {}): Promise<{
  copied: number;
  verified: number;
  progressed: number;
  skipped: number;
}> {
  const summary = { copied: 0, verified: 0, progressed: 0, skipped: 0 };
  if (!env.ASSETS) return summary;

  const now = options.now ?? Date.now();
  const startedAt = Date.now();
  const transport = transportFor(env, options.transport);
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const maxFilesPerPass = options.maxFilesPerPass ?? DEFAULT_MAX_FILES_PER_PASS;
  const maxFilesPerAccount = options.maxFilesPerAccount ?? DEFAULT_MAX_FILES_PER_ACCOUNT;
  const maxBytesPerPass = options.maxBytesPerPass ?? DEFAULT_MAX_BYTES_PER_PASS;
  const maxSubrequestsPerPass = options.maxSubrequestsPerPass ?? DEFAULT_MAX_SUBREQUESTS_PER_PASS;
  const maxWallMs = options.maxWallMs ?? DEFAULT_MAX_WALL_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

  let filesThisPass = 0;
  let bytesThisPass = 0;
  let subrequestsThisPass = 0;

  const hasBudget = () =>
    filesThisPass < maxFilesPerPass &&
    bytesThisPass < maxBytesPerPass &&
    subrequestsThisPass < maxSubrequestsPerPass &&
    (Date.now() - startedAt) < maxWallMs;

  const spendSubrequest = () => { subrequestsThisPass += 1; };

  const accounts = await env.DB.prepare(
    `SELECT * FROM account_backups
     WHERE status IN ('active', 'drive_full')
       AND (next_retry_at IS NULL OR next_retry_at <= ?)
     ORDER BY updated_at ASC
     LIMIT 25`,
  ).bind(now).all<BackupRow>();

  const perAccountLimit = accounts.results.length > 1 ? maxFilesPerAccount : maxFilesPerPass;

  for (const account of accounts.results) {
    if (!hasBudget()) break;

    let accessToken: string;
    try {
      const refreshToken = await decryptBackupToken(env, account.user_id, account.provider, account);
      spendSubrequest();
      const refreshed = await transport.refreshAccessToken(env, refreshToken);
      accessToken = refreshed.accessToken;
      if (refreshed.refreshToken && refreshed.refreshToken !== refreshToken) {
        const encrypted = await encryptBackupToken(env, account.user_id, account.provider, refreshed.refreshToken);
        await env.DB.prepare(
          'UPDATE account_backups SET ciphertext = ?, nonce = ?, key_version = ?, updated_at = ? WHERE user_id = ? AND connection_id = ?',
        ).bind(encrypted.ciphertext, encrypted.nonce, encrypted.key_version, now, account.user_id, account.connection_id).run();
      }
    } catch (error) {
      if (error instanceof DriveError && error.kind === 'auth_revoked') {
        await persistAccountAuthError(env, account.user_id, account.connection_id, now);
      } else {
        await persistAccountBackoff(env, account, now, error instanceof DriveError ? error.retryAfterSeconds : undefined, sanitizeBackupError(error));
      }
      continue;
    }

    // Drive-full probe: resume automatically once quota shows free space.
    if (account.status === 'drive_full') {
      try {
        spendSubrequest();
        const about = await transport.getAbout(accessToken);
        const stillFull = about.quotaLimit !== null && about.quotaUsage !== null && about.quotaUsage >= about.quotaLimit;
        if (stillFull) {
          await env.DB.prepare(
            'UPDATE account_backups SET next_retry_at = ?, updated_at = ? WHERE user_id = ? AND connection_id = ?',
          ).bind(now + DRIVE_FULL_PROBE_MS, now, account.user_id, account.connection_id).run();
          continue;
        }
        account.status = 'active';
        await env.DB.prepare(
          `UPDATE account_backups
           SET status = 'active', last_error = NULL, next_retry_at = NULL, consecutive_failures = 0, updated_at = ?
           WHERE user_id = ? AND connection_id = ?`,
        ).bind(now, account.user_id, account.connection_id).run();
      } catch (error) {
        if (error instanceof DriveError && error.kind === 'auth_revoked') {
          await persistAccountAuthError(env, account.user_id, account.connection_id, now);
        } else {
          await persistAccountBackoff(env, account, now, error instanceof DriveError ? error.retryAfterSeconds : undefined);
        }
        continue;
      }
    }

    await skipRemovedAssets(env, account.user_id, account.connection_id, now);

    // 1. Verify-then-fill pass ("Back up everything again"): only re-queue missing or trashed files.
    const toVerify = await env.DB.prepare(
      `SELECT i.asset_id, i.drive_file_id, i.drive_sidecar_id
       FROM account_backup_items i
       JOIN account_assets a ON a.id = i.asset_id AND a.deleted = 0
       WHERE i.user_id = ? AND i.connection_id = ? AND i.state = 'copied' AND i.verify_needed = 1
         AND (i.claimed_until IS NULL OR i.claimed_until <= ?)
       ORDER BY a.created_at ASC
       LIMIT 10`,
    ).bind(account.user_id, account.connection_id, now).all<VerifyItemRow>();

    let accountHalted = false;
    for (const item of toVerify.results) {
      if (!hasBudget()) break;
      const claim = await env.DB.prepare(
        `UPDATE account_backup_items SET claimed_until = ?, updated_at = ?
         WHERE user_id = ? AND asset_id = ? AND connection_id = ? AND verify_needed = 1
           AND (claimed_until IS NULL OR claimed_until <= ?)`,
      ).bind(now + leaseMs, now, account.user_id, item.asset_id, account.connection_id, now).run();
      if (!(claim.meta?.changes ?? 0)) continue;

      try {
        let fileOk = false;
        let sidecarOk = false;
        if (item.drive_file_id) {
          spendSubrequest();
          fileOk = (await transport.getFileStatus(accessToken, item.drive_file_id)) === 'ok';
        }
        if (item.drive_sidecar_id) {
          spendSubrequest();
          sidecarOk = (await transport.getFileStatus(accessToken, item.drive_sidecar_id)) === 'ok';
        }
        if (fileOk && sidecarOk) {
          await env.DB.prepare(
            'UPDATE account_backup_items SET verify_needed = 0, claimed_until = NULL, updated_at = ? WHERE user_id = ? AND asset_id = ?',
          ).bind(now, account.user_id, item.asset_id).run();
        } else {
          await env.DB.prepare(
            `UPDATE account_backup_items
             SET state = 'waiting', verify_needed = 0,
                 drive_file_id = ?, drive_sidecar_id = ?,
                 upload_uri = NULL, uploaded_bytes = 0, upload_filename = NULL,
                 attempts = 0, next_retry_at = NULL, claimed_until = NULL, last_error = NULL, updated_at = ?
             WHERE user_id = ? AND asset_id = ?`,
          ).bind(fileOk ? item.drive_file_id : null, sidecarOk ? item.drive_sidecar_id : null, now, account.user_id, item.asset_id).run();
        }
        summary.verified += 1;
      } catch (error) {
        await releaseClaim(env, account.user_id, item.asset_id, now);
        if (error instanceof DriveError && error.kind === 'auth_revoked') {
          await persistAccountAuthError(env, account.user_id, account.connection_id, now);
          accountHalted = true;
          break;
        }
        if (error instanceof DriveError && error.kind === 'rate_limit') {
          await persistAccountBackoff(env, account, now, error.retryAfterSeconds);
          accountHalted = true;
          break;
        }
      }
    }
    if (accountHalted || !hasBudget()) continue;

    // 2. Upload due assets (soonest-expiring temporary assets first, then permanent oldest-first).
    const candidates = await env.DB.prepare(
      `SELECT a.*, r.expires_at,
              i.state AS item_state, i.connection_id AS item_connection_id,
              i.drive_file_id, i.drive_sidecar_id, i.upload_uri,
              i.uploaded_bytes, i.upload_filename, i.attempts,
              ag.client_name AS agent_name
       FROM account_assets a
       LEFT JOIN account_asset_retention r ON r.asset_id = a.id
       LEFT JOIN account_backup_items i ON i.user_id = a.user_id AND i.asset_id = a.id
       LEFT JOIN account_jobs j ON j.id = a.job_id
       LEFT JOIN account_agents ag ON ag.id = j.agent_id
       WHERE a.user_id = ? AND a.deleted = 0
         AND (r.expires_at IS NULL OR r.expires_at > ?)
         AND (
           i.asset_id IS NULL
           OR i.connection_id != ?
           OR (
             i.state = 'waiting'
             AND (i.next_retry_at IS NULL OR i.next_retry_at <= ?)
             AND (i.claimed_until IS NULL OR i.claimed_until <= ?)
           )
         )
       ORDER BY
         CASE WHEN r.expires_at IS NOT NULL THEN 0 ELSE 1 END ASC,
         COALESCE(r.expires_at, a.created_at) ASC,
         a.id ASC
       LIMIT ?`,
    ).bind(account.user_id, now, account.connection_id, now, now, perAccountLimit).all<CandidateAssetRow>();

    if (!candidates.results.length) {
      // Touch updated_at only when errors cleared, keeping idle accounts from thrashing D1.
      if (account.consecutive_failures > 0) {
        await env.DB.prepare(
          'UPDATE account_backups SET consecutive_failures = 0, next_retry_at = NULL, last_error = NULL, updated_at = ? WHERE user_id = ? AND connection_id = ?',
        ).bind(now, account.user_id, account.connection_id).run();
      }
      continue;
    }

    const verifiedRoot = { root: false };
    const verifiedMonths = new Set<string>();
    let filesForAccount = 0;

    for (const candidate of candidates.results) {
      if (!hasBudget() || filesForAccount >= perAccountLimit) break;

      const claimed = await claimItem(env, account.user_id, candidate.id, account.connection_id, now, leaseMs);
      if (!claimed) continue;

      const sameConn = candidate.item_connection_id === account.connection_id;
      let driveFileId = sameConn ? candidate.drive_file_id : null;
      let driveSidecarId = sameConn ? candidate.drive_sidecar_id : null;
      let uploadUri = sameConn ? candidate.upload_uri : null;
      let uploadedBytes = sameConn ? (candidate.uploaded_bytes ?? 0) : 0;
      const attempts = sameConn ? (candidate.attempts ?? 0) : 0;

      try {
        // Verify R2 object still exists before creating folders or Drive sessions.
        const head = !driveFileId ? await env.ASSETS.head(candidate.object_key) : null;
        if (!driveFileId && (!head || head.size <= 0)) {
          await env.DB.prepare(
            `UPDATE account_backup_items
             SET state = 'skipped', verify_needed = 0, upload_uri = NULL, uploaded_bytes = 0,
                 claimed_until = NULL, last_error = 'File is no longer in cloud storage.', updated_at = ?
             WHERE user_id = ? AND asset_id = ?`,
          ).bind(now, account.user_id, candidate.id).run();
          summary.skipped += 1;
          continue;
        }
        const totalBytes = head?.size ?? candidate.bytes;

        const descriptor = descriptorFromRow(candidate);
        const names = backupAssetFilenames(descriptor);
        const mediaName = (sameConn && candidate.upload_filename) ? candidate.upload_filename : names.media;
        const sidecarName = mediaName.replace(/\.[^.]+$/, '.json');

        const rootFolderId = await ensureRootFolder(env, account, accessToken, transport, verifiedRoot, spendSubrequest, now);
        const monthFolderId = await ensureMonthFolder(env, account, rootFolderId, names.month, accessToken, transport, verifiedMonths, spendSubrequest, now);

        // Upload media in bounded 8 MiB ranged chunks.
        if (!driveFileId) {
          if (!uploadUri) {
            spendSubrequest();
            const started = await transport.startResumableUpload(accessToken, {
              name: mediaName,
              parentId: monthFolderId,
              mimeType: candidate.mime_type,
              totalBytes,
            });
            uploadUri = started.uploadUri;
            uploadedBytes = 0;
            await env.DB.prepare(
              `UPDATE account_backup_items
               SET upload_uri = ?, uploaded_bytes = 0, upload_filename = ?, updated_at = ?
               WHERE user_id = ? AND asset_id = ?`,
            ).bind(uploadUri, mediaName, now, account.user_id, candidate.id).run();
          }

          let pausedForBudget = false;
          while (uploadedBytes < totalBytes) {
            if (!hasBudget()) {
              pausedForBudget = true;
              break;
            }
            const length = Math.min(chunkBytes, totalBytes - uploadedBytes);
            const slice = await env.ASSETS.get(candidate.object_key, { range: { offset: uploadedBytes, length } });
            if (!slice?.body) {
              await env.DB.prepare(
                `UPDATE account_backup_items
                 SET state = 'skipped', upload_uri = NULL, uploaded_bytes = 0,
                     claimed_until = NULL, last_error = 'File was removed during backup.', updated_at = ?
                 WHERE user_id = ? AND asset_id = ?`,
              ).bind(now, account.user_id, candidate.id).run();
              summary.skipped += 1;
              pausedForBudget = true;
              break;
            }
            const chunk = await readStreamBytes(slice.body);
            if (chunk.byteLength === 0) {
              throw new DriveError('transient', 'Could not read asset bytes from storage.');
            }
            spendSubrequest();
            const chunkResult = await transport.uploadChunk(uploadUri, chunk, uploadedBytes, totalBytes, candidate.mime_type);
            bytesThisPass += chunk.byteLength;
            summary.progressed += 1;

            if (chunkResult.done) {
              driveFileId = chunkResult.fileId;
              uploadUri = null;
              uploadedBytes = totalBytes;
              await env.DB.prepare(
                `UPDATE account_backup_items
                 SET drive_file_id = ?, upload_uri = NULL, uploaded_bytes = ?, upload_filename = ?, updated_at = ?
                 WHERE user_id = ? AND asset_id = ?`,
              ).bind(driveFileId, totalBytes, mediaName, now, account.user_id, candidate.id).run();
              break;
            }

            uploadedBytes = chunkResult.nextOffset;
            await env.DB.prepare(
              'UPDATE account_backup_items SET uploaded_bytes = ?, updated_at = ? WHERE user_id = ? AND asset_id = ?',
            ).bind(uploadedBytes, now, account.user_id, candidate.id).run();
          }

          if (pausedForBudget) {
            await releaseClaim(env, account.user_id, candidate.id, now);
            break;
          }
        }

        // Upload companion JSON sidecar separately so a sidecar retry never duplicates media.
        if (driveFileId && !driveSidecarId) {
          if (!hasBudget()) {
            await releaseClaim(env, account.user_id, candidate.id, now);
            break;
          }
          spendSubrequest();
          const sidecarBody = JSON.stringify(buildBackupSidecar(descriptor), null, 2);
          const sidecar = await transport.uploadJsonFile(accessToken, {
            name: sidecarName,
            parentId: monthFolderId,
            body: sidecarBody,
          });
          driveSidecarId = sidecar.fileId;
        }

        if (driveFileId && driveSidecarId) {
          await env.DB.batch([
            env.DB.prepare(
              `UPDATE account_backup_items
               SET state = 'copied', verify_needed = 0, drive_file_id = ?, drive_sidecar_id = ?,
                   upload_uri = NULL, uploaded_bytes = ?, upload_filename = ?,
                   next_retry_at = NULL, claimed_until = NULL, last_error = NULL,
                   copied_at = ?, updated_at = ?
               WHERE user_id = ? AND asset_id = ?`,
            ).bind(driveFileId, driveSidecarId, totalBytes, mediaName, now, now, account.user_id, candidate.id),
            env.DB.prepare(
              `UPDATE account_backups
               SET last_copied_at = ?, consecutive_failures = 0, next_retry_at = NULL, last_error = NULL, updated_at = ?
               WHERE user_id = ? AND connection_id = ?`,
            ).bind(now, now, account.user_id, account.connection_id),
          ]);
          filesThisPass += 1;
          filesForAccount += 1;
          summary.copied += 1;
        }
      } catch (error) {
        if (error instanceof DriveError && error.kind === 'auth_revoked') {
          await releaseClaim(env, account.user_id, candidate.id, now);
          await persistAccountAuthError(env, account.user_id, account.connection_id, now);
          break;
        }
        if (error instanceof DriveError && error.kind === 'drive_full') {
          await releaseClaim(env, account.user_id, candidate.id, now);
          await persistAccountDriveFull(env, account.user_id, account.connection_id, now);
          break;
        }
        if (error instanceof DriveError && error.kind === 'rate_limit') {
          await releaseClaim(env, account.user_id, candidate.id, now);
          await persistAccountBackoff(env, account, now, error.retryAfterSeconds);
          break;
        }
        if (error instanceof DriveError && error.kind === 'not_found' && uploadUri) {
          // Resumable upload session expired (404/410): clear session URI and retry on next pass.
          await env.DB.prepare(
            `UPDATE account_backup_items
             SET upload_uri = NULL, uploaded_bytes = 0, claimed_until = NULL, next_retry_at = ?, updated_at = ?
             WHERE user_id = ? AND asset_id = ?`,
          ).bind(now + BASE_RETRY_MS, now, account.user_id, candidate.id).run();
          continue;
        }

        const nextAttempts = attempts + 1;
        const exhausted = nextAttempts >= maxAttempts || (error instanceof DriveError && error.kind === 'permanent');
        const nextRetry = exhausted ? null : now + retryDelayMs(nextAttempts, error instanceof DriveError ? error.retryAfterSeconds : undefined);
        await env.DB.prepare(
          `UPDATE account_backup_items
           SET state = ?, attempts = ?, next_retry_at = ?, claimed_until = NULL, last_error = ?, updated_at = ?
           WHERE user_id = ? AND asset_id = ?`,
        ).bind(exhausted ? 'failed' : 'waiting', nextAttempts, nextRetry, sanitizeBackupError(error), now, account.user_id, candidate.id).run();
      }
    }
  }

  return summary;
}
