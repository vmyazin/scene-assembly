// cloud/src/purge.ts
/**
 * Automatic purging of backed-up library files when the 1 GB quota needs room
 * (docs/claude/specs/2026-12-16-library-auto-purge.md).
 *
 * Every trigger asks for room first and falls back to what it did before when the room
 * cannot be made: job intake still refuses, a result still becomes a 24-hour temporary
 * one, an import still refuses, a YouTube clip still goes to a temporary input. Nothing
 * is purged unless the candidates add up to the whole shortfall, so a refusal never costs
 * a file, and every error in here is swallowed by `tryFreeLibrarySpace` so a purge can
 * never fail a request that would have succeeded without it.
 *
 * Candidates are live, permanent rows of `account_assets` only. Character views live in
 * their own table and are never candidates. Google Drive copies are never touched: the
 * backup is add-only and is the uncapped archive.
 */
import type { Env } from './security';
import { assetDeletionStatements } from './asset-deletion';
import { deleteQueuedObject } from './cleanup';

export type PurgeReason = 'job_intake' | 'result_save' | 'import' | 'youtube_clip' | 'scheduled';
/** Nothing younger than this is purged, measured from when the file was saved. */
export const PURGE_MIN_AGE_MS = 86_400_000;
/** Candidates considered per pass. A shortfall these cannot cover keeps today's refusal. */
export const PURGE_CANDIDATE_LIMIT = 200;
/** Assets per D1 batch (four statements each). */
const PURGE_BATCH = 25;
/** R2 deletes done inline; the rest are already queued for `cleanupObjects`. */
const INLINE_OBJECT_DELETES = 20;
/** A purge that lost races re-reads the quota and tries again, this many times at most. */
const PURGE_ROUNDS = 3;

export interface PurgedAsset { assetId: string; kind: string; bytes: number; reason: PurgeReason; purgedAt: number; createdAt: number; keptInDrive: boolean }
export interface PurgeOutcome { purged: PurgedAsset[]; freedBytes: number }
export interface PurgeOptions {
  reason: PurgeReason;
  /** The job the room is for: its outputs are never purged, and the audit names it. */
  triggerJobId?: string | null;
  /** Assets the triggering operation depends on. */
  protectAssetIds?: readonly string[];
  now?: number;
}
export interface PurgeNeed {
  /** Bytes the operation is about to add (a reservation, a result, an import, a clip). */
  bytes: number;
  /** Bytes already reserved for this same operation, counted once (a job's own reservation). */
  creditBytes?: number;
}

/**
 * Use the same joins to select candidates and insert the audit row, so a disconnect
 * or a change to the copy before deletion protects the asset. As in /account/storage,
 * any backup status counts as connected: a pause or error leaves prior copies intact.
 * A resync may discover a missing copy, so wait for verification to finish.
 *
 * Binds, in order: owner, age floor, now (backup lease), recent-job floor, protected job
 * id, protected asset ids (JSON), allow rated Good/Great (0 or 1).
 */
const ELIGIBLE_ASSETS = `FROM account_assets a
  JOIN account_backups b ON b.user_id=a.user_id
  JOIN account_backup_items i ON i.user_id=a.user_id AND i.asset_id=a.id AND i.connection_id=b.connection_id
  WHERE a.user_id=? AND a.deleted=0 AND a.created_at<=?
  AND i.state='copied' AND i.drive_file_id IS NOT NULL AND i.verify_needed=0
  AND (i.claimed_until IS NULL OR i.claimed_until<=?)
  AND NOT EXISTS (SELECT 1 FROM account_asset_retention r WHERE r.asset_id=a.id)
  AND (a.job_id IS NULL OR NOT EXISTS (SELECT 1 FROM account_jobs j WHERE j.id=a.job_id AND (j.state NOT IN ('saved','failed','cancelled') OR j.updated_at>?)))
  AND (a.job_id IS NULL OR a.job_id!=?)
  AND a.id NOT IN (SELECT value FROM json_each(?))
  AND (?=1 OR a.rating IS NULL OR a.rating NOT IN ('good','great'))`;

function eligibleBinds(owner: string, options: PurgeOptions, now: number, allowRated: boolean) {
  return [owner, now - PURGE_MIN_AGE_MS, now, now - PURGE_MIN_AGE_MS, options.triggerJobId ?? '', JSON.stringify(options.protectAssetIds ?? []), allowRated ? 1 : 0];
}

export interface PurgeCandidate { id: string; bytes: number; rated: boolean }

/**
 * Videos first, then all non-videos. Within each group take unrated/Down before
 * Good/Great, oldest first in each tier. Even a Great video goes before an image.
 */
export async function purgeCandidates(env: Env, owner: string, options: PurgeOptions, now = options.now ?? Date.now()): Promise<PurgeCandidate[]> {
  const rows = await env.DB.prepare(`SELECT a.id, a.bytes, CASE WHEN a.rating IN ('good','great') THEN 1 ELSE 0 END AS rated
    ${ELIGIBLE_ASSETS}
    ORDER BY (a.kind='video') DESC, rated ASC, a.created_at ASC, a.id ASC LIMIT ${PURGE_CANDIDATE_LIMIT}`)
    .bind(...eligibleBinds(owner, options, now, true)).all<{ id: string; bytes: number; rated: number }>();
  return rows.results.map(row => ({ id: row.id, bytes: row.bytes, rated: row.rated === 1 }));
}

/**
 * Deletes the given candidates, each with its eligibility re-checked inside the batch.
 * The audit row is the batch's first statement and the gate on the other three, so it
 * exists exactly when that batch deleted the asset. A candidate picked from the unrated
 * tier is skipped if it has since been rated Good or Great.
 */
export async function purgeAssets(env: Env, owner: string, candidates: readonly PurgeCandidate[], options: PurgeOptions, now = options.now ?? Date.now()): Promise<PurgedAsset[]> {
  const ids: string[] = [];
  for (let start = 0; start < candidates.length; start += PURGE_BATCH) {
    const statements: D1PreparedStatement[] = [];
    for (const candidate of candidates.slice(start, start + PURGE_BATCH)) {
      const purgeId = crypto.randomUUID();
      ids.push(purgeId);
      statements.push(env.DB.prepare(`INSERT OR IGNORE INTO account_library_purges (id,user_id,asset_id,kind,bytes,asset_created_at,reason,trigger_job_id,drive_file_id,purged_at)
        SELECT ?,a.user_id,a.id,a.kind,a.bytes,a.created_at,?,?,i.drive_file_id,?
        ${ELIGIBLE_ASSETS} AND a.id=?`)
        .bind(purgeId, options.reason, options.triggerJobId ?? null, now, ...eligibleBinds(owner, options, now, candidate.rated), candidate.id));
      statements.push(...assetDeletionStatements(env.DB, candidate.id, owner, now, { sql: 'EXISTS (SELECT 1 FROM account_library_purges WHERE id=?)', binds: [purgeId] }));
    }
    await env.DB.batch(statements);
  }
  if (!ids.length) return [];
  const rows = await env.DB.prepare(`SELECT p.asset_id, p.kind, p.bytes, p.reason, p.purged_at, p.asset_created_at, p.drive_file_id, a.object_key
    FROM json_each(?) picked JOIN account_library_purges p ON p.id=picked.value JOIN account_assets a ON a.id=p.asset_id
    ORDER BY picked.key`)
    .bind(JSON.stringify(ids)).all<PurgeRow & { object_key: string }>();
  // The objects are already queued in account_object_deletions; this only makes the
  // common case immediate. A failure here is retried by the scheduled cleanupObjects.
  for (const row of rows.results.slice(0, INLINE_OBJECT_DELETES)) await deleteQueuedObject(env, row.object_key);
  return rows.results.map(purgedView);
}

interface PurgeRow { asset_id: string; kind: string; bytes: number; reason: PurgeReason; purged_at: number; asset_created_at: number; drive_file_id: string | null }
function purgedView(row: PurgeRow): PurgedAsset {
  return { assetId: row.asset_id, kind: row.kind, bytes: row.bytes, reason: row.reason, purgedAt: row.purged_at, createdAt: row.asset_created_at, keptInDrive: Boolean(row.drive_file_id) };
}

/** Bytes this operation is short of, on the same arithmetic every intake uses. */
async function shortfall(env: Env, owner: string, need: PurgeNeed) {
  const storage = await env.DB.prepare('SELECT used_bytes, reserved_bytes, limit_bytes FROM account_storage WHERE user_id=?').bind(owner)
    .first<{ used_bytes: number; reserved_bytes: number; limit_bytes: number }>();
  if (!storage) return 0;
  return storage.used_bytes + storage.reserved_bytes - (need.creditBytes ?? 0) + need.bytes - storage.limit_bytes;
}

/**
 * Purges just enough eligible files for `need` to fit. Purges nothing when even
 * every candidate would not be enough. Throws only on a database error; triggers call
 * `tryFreeLibrarySpace`.
 */
export async function freeLibrarySpace(env: Env, owner: string, need: PurgeNeed, options: PurgeOptions): Promise<PurgeOutcome> {
  const outcome: PurgeOutcome = { purged: [], freedBytes: 0 };
  for (let round = 0; round < PURGE_ROUNDS; round++) {
    const short = await shortfall(env, owner, need);
    if (short <= 0) break;
    const now = options.now ?? Date.now();
    const candidates = await purgeCandidates(env, owner, options, now);
    const picked: PurgeCandidate[] = [];
    let total = 0;
    for (const candidate of candidates) {
      if (total >= short) break;
      picked.push(candidate);
      total += candidate.bytes;
    }
    if (total < short) break;
    const purged = await purgeAssets(env, owner, picked, options, now);
    outcome.purged.push(...purged);
    outcome.freedBytes += purged.reduce((sum, item) => sum + item.bytes, 0);
    // Every pick landed, so the room is made (unless something else took it meanwhile,
    // which the re-read on the next round sees). A pick that lost a race means re-plan.
    if (!purged.length) break;
  }
  return outcome;
}

/** `freeLibrarySpace` that never throws: a failed purge is the same as no purge. */
export async function tryFreeLibrarySpace(env: Env, owner: string, need: PurgeNeed, options: PurgeOptions): Promise<PurgeOutcome> {
  try { return await freeLibrarySpace(env, owner, need, options); }
  catch { return { purged: [], freedBytes: 0 }; }
}

/**
 * Room for one result of `jobId`, on `AVAILABLE_CAPACITY`'s arithmetic (retention.ts):
 * the job's own reservation, while it still holds one, is counted once.
 */
export async function freeRoomForResult(env: Env, jobId: string, bytes: number, reason: PurgeReason = 'result_save'): Promise<PurgeOutcome> {
  try {
    const job = await env.DB.prepare("SELECT user_id, reservation_bytes, reservation_accounted FROM account_jobs WHERE id=? AND deleted=0 AND state NOT IN ('failed','cancelled')")
      .bind(jobId).first<{ user_id: string; reservation_bytes: number; reservation_accounted: number }>();
    if (!job) return { purged: [], freedBytes: 0 };
    return await freeLibrarySpace(env, job.user_id, { bytes, creditBytes: job.reservation_accounted ? job.reservation_bytes : 0 }, { reason, triggerJobId: jobId });
  } catch { return { purged: [], freedBytes: 0 }; }
}

/** Purges this job caused: for its reservation at intake and for its results. */
export async function purgesForJob(env: Env, owner: string, jobId: string): Promise<PurgedAsset[]> {
  const rows = await env.DB.prepare('SELECT asset_id, kind, bytes, reason, purged_at, asset_created_at, drive_file_id FROM account_library_purges WHERE user_id=? AND trigger_job_id=? ORDER BY purged_at, asset_id LIMIT 50')
    .bind(owner, jobId).all<PurgeRow>();
  return rows.results.map(purgedView);
}

export const RECENT_PURGE_WINDOW_MS = 7 * 86_400_000;
/** The account's purges in the last week, newest first. */
export async function recentPurges(env: Env, owner: string, now = Date.now(), limit = 20): Promise<PurgedAsset[]> {
  const rows = await env.DB.prepare('SELECT asset_id, kind, bytes, reason, purged_at, asset_created_at, drive_file_id FROM account_library_purges WHERE user_id=? AND purged_at>? ORDER BY purged_at DESC, asset_id LIMIT ?')
    .bind(owner, now - RECENT_PURGE_WINDOW_MS, limit).all<PurgeRow>();
  return rows.results.map(purgedView);
}
