// cloud/src/mcp/routing/fallback.ts
/**
 * The one move an agent's job may make: from its chosen route to the fallback
 * generate recorded, when the chosen provider fails to accept the submission.
 *
 * Only at submission, and only for a failure where the provider never reached
 * a decision (`isRetryableFailure`: no response, 408, 425, 429, 5xx, and never
 * a content-policy refusal). That is the line the browser's own auto-retry
 * already draws, and it is the only point where "the first provider ran
 * nothing and billed nothing" is a safe reading. A task the provider accepted
 * and later failed is not moved: its failure text cannot tell a bad setting
 * from an outage, and a provider that accepted a task may bill for it, so a
 * second paid run elsewhere could charge twice. Such a job stops as before and
 * `resume_job` decides.
 *
 * The job row and the agent's charge move in one D1 batch. The row moves only
 * if the fallback still fits the agent's 24-hour limit (the same sum
 * `reserveCharge` checks, with this job's own reservation swapped out), and
 * the charge follows only if the row moved, so the budget never holds both
 * routes and never holds neither. Spend then settles from the moved row's
 * request: the ledger prices the route that actually ran.
 */
import type { CloudJobRequest } from '../../../../lib/account/contracts';
import { routeStatus } from '../../../../lib/providers/route-error';
import { isRetryableFailure } from '../../../../lib/providers/retryable-failure';
import { getJob, type JobRow } from '../../jobs';
import { adapterFor } from '../../providers';
import type { Env } from '../../security';
import { toMicros } from '../agents';
import { BUDGET_WINDOW_MS, USED_MICROS } from '../budget';
import { parseRouting, type RoutingRecord } from './record';

/** A short, fixed word for why the chosen route failed; never vendor text. */
export function fallbackReason(error: unknown): string {
  const status = routeStatus(error);
  if (status === 429) return 'rate_limited';
  if (status === 408 || status === 504) return 'timeout';
  if (status !== undefined && status >= 500) return 'provider_error';
  if (status === 425) return 'not_ready';
  return 'unreachable';
}

/**
 * Moves `job` (state `submitting`, nothing submitted) to its fallback route and
 * returns the moved row, or null when it does not move: not an agent job, no
 * fallback recorded, already moved once, a failure that is not retryable, or
 * the fallback can no longer run (provider disabled, key removed, agent gone,
 * no room left in the limit, an unpriced route the agent may no longer run).
 */
export async function moveToFallback(env: Env, job: JobRow, error: unknown, now = Date.now()): Promise<JobRow | null> {
  if (!job.agent_id || !job.routing_json) return null;
  const record = parseRouting(job.routing_json);
  if (!record?.fallback || record.attempt) return null;
  if (!isRetryableFailure(error)) return null;
  const target: CloudJobRequest = record.fallback.request;
  if (target.provider === job.provider) return null;
  try {
    adapterFor(env, target.provider);
  } catch {
    return null;
  }
  const connection = await env.DB.prepare('SELECT id, revision FROM account_connections WHERE user_id = ? AND provider = ?')
    .bind(job.user_id, target.provider).first<{ id: string; revision: number }>();
  if (!connection) return null;
  const agent = await env.DB.prepare('SELECT id, allow_unknown_cost, revoked_at FROM account_agents WHERE id = ? AND user_id = ?')
    .bind(job.agent_id, job.user_id).first<{ id: string; allow_unknown_cost: number; revoked_at: number | null }>();
  if (!agent || agent.revoked_at) return null;
  const estimate = record.fallback.estimate;
  const micros = estimate.costUsd === null || estimate.confidence === 'unknown' ? null : toMicros(estimate.costUsd);
  if (micros === null && !agent.allow_unknown_cost) return null;

  const from = JSON.parse(job.request_json) as CloudJobRequest;
  const moved: RoutingRecord = {
    ...record,
    attempt: {
      fallbackUsed: true, at: now, reason: fallbackReason(error), status: routeStatus(error) ?? null,
      from: { provider: job.provider as RoutingRecord['chosen']['provider'], modelId: from.modelId, request: from },
      to: { provider: target.provider as RoutingRecord['chosen']['provider'], modelId: target.modelId },
    },
  };
  // This job's own live reservation, swapped out of the window's sum.
  const held = 'COALESCE((SELECT estimate_micros FROM account_agent_charges WHERE job_id = ? AND released = 0), 0)';
  await env.DB.batch([
    env.DB.prepare(`UPDATE account_jobs SET provider = ?, connection_id = ?, connection_revision = ?, request_json = ?, routing_json = ?, updated_at = ?
      WHERE id = ? AND deleted = 0 AND state = 'submitting' AND provider = ? AND provider_task IS NULL AND result_json IS NULL
        AND (? IS NULL OR ? <= ${held} OR (${USED_MICROS}) - ${held} + ? <= (SELECT budget_micros FROM account_agents WHERE id = ?))`)
      .bind(target.provider, connection.id, connection.revision, JSON.stringify(target), JSON.stringify(moved), now,
        job.id, job.provider,
        micros, micros, job.id, agent.id, now - BUDGET_WINDOW_MS, job.id, micros, agent.id),
    env.DB.prepare(`UPDATE account_agent_charges SET estimate_micros = ?, confidence = ? WHERE job_id = ? AND released = 0
      AND EXISTS (SELECT 1 FROM account_jobs WHERE id = ? AND provider = ? AND json_valid(routing_json) AND json_extract(routing_json, '$.attempt.fallbackUsed') = 1)`)
      .bind(micros, estimate.confidence, job.id, job.id, target.provider),
  ]);
  const after = await getJob(env, job.id);
  return after && after.provider === target.provider && parseRouting(after.routing_json)?.attempt ? after : null;
}
