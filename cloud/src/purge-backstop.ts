// cloud/src/purge-backstop.ts
/**
 * The scheduled half of the library auto-purge (cloud/src/purge.ts).
 *
 * A result that still landed in 24-hour temporary overflow — the purge could not make its
 * room when it was saved, perhaps because the oldest files were then under a day old — is
 * given another chance every pass: purge for it, promote it with the existing
 * `promoteTemporaryAsset`, and once a `storage_full` job has no temporary result left,
 * resume it through `resumeJob`, the same call as the account page's Resume button.
 *
 * Resuming here cannot pay twice: a `storage_full` job always has `result_json`, and the
 * Workflow's submit step returns without calling the provider when it does. The re-run
 * only finds its outputs already permanent and finishes the job `saved`. `resumeJob`'s own
 * limits (recoverable reason, `MAX_RESUME_ATTEMPTS`) still apply, and a job is resumed only
 * once nothing about its save is left to fail on room.
 *
 * Temporaries of a job that is no longer live (tracking stopped, cancelled) cannot be
 * promoted by the existing mechanics (`AVAILABLE_CAPACITY` requires a live job), so they
 * are left to expire as before.
 */
import type { Env } from './security';
import { getJob } from './jobs';
import { promoteTemporaryAsset } from './retention';
import { resumeJob } from './job-routes';
import { freeRoomForResult } from './purge';

/** Temporary results looked at per pass. */
const BACKSTOP_LIMIT = 20;

export async function runPurgeBackstop(env: Env, now = Date.now()) {
  const temporaries = await env.DB.prepare(`SELECT a.id, a.bytes, a.job_id FROM account_assets a
    JOIN account_asset_retention r ON r.asset_id=a.id JOIN account_jobs j ON j.id=a.job_id
    WHERE a.deleted=0 AND r.expires_at>? AND r.promoting=0 AND j.deleted=0 AND j.state='needs_attention' AND j.error_code='storage_full'
    ORDER BY r.expires_at, a.id LIMIT ${BACKSTOP_LIMIT}`).bind(now).all<{ id: string; bytes: number; job_id: string }>();
  const jobs = new Set<string>();
  for (const asset of temporaries.results) {
    try {
      const job = await getJob(env, asset.job_id);
      if (!job) continue;
      await freeRoomForResult(env, job.id, asset.bytes, 'scheduled');
      await promoteTemporaryAsset(env, job, asset.id, asset.bytes);
      jobs.add(job.id);
    } catch { /* The next pass retries; one account must not stop the others. */ }
  }
  for (const jobId of jobs) {
    try {
      const job = await getJob(env, jobId);
      if (!job || job.state !== 'needs_attention' || job.error_code !== 'storage_full' || !job.result_json) continue;
      const left = await env.DB.prepare('SELECT 1 FROM account_asset_retention r JOIN account_assets a ON a.id=r.asset_id WHERE a.job_id=? AND a.deleted=0 LIMIT 1').bind(jobId).first();
      if (left) continue;
      await resumeJob(env, job, job.user_id);
    } catch { /* resumeJob refuses (attempts used up, state moved on): leave it to the person. */ }
  }
}
