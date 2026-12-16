// cloud/src/mcp/routing/reliability.ts
/**
 * How far a route can be trusted to accept and finish a job.
 *
 * There is no measured success rate to read: the provider ranking
 * (docs/codex/specs/2026-10-26-provider-ranking.md) says so in as many words,
 * and nothing records per-provider uptime. So the signal has two honest parts:
 *
 * 1. A static tier per provider, from that ranking's documented operational
 *    notes. Editorial, not measured. fal.ai is `high` for its documented
 *    durable queue and retry contract; Pollinations is `low` for its documented
 *    shared-service busy failures; everyone else is `standard`, because nothing
 *    on record separates them. TODO: replace with measured success rates once
 *    the jobs table can answer "this provider, all accounts, last day" without
 *    a full scan (it is indexed by owner, not by provider and time).
 * 2. This account's own recent record (`account_jobs`, last 24 hours, indexed
 *    by owner): failures that are the provider's side — it could not be
 *    reached, never confirmed a submission, or never finished — and fallbacks
 *    away from it. Two or more such failures making up at least half of that
 *    provider's jobs mark it `degraded`, one step down.
 *
 * A route's own content-policy or validation refusals are not counted: they
 * say nothing about the provider being up.
 */
import type { AgentProvider } from '../../../../lib/account/model-schema';
import type { Env } from '../../security';

export type ReliabilityTier = 'high' | 'standard' | 'low';

/** Editorial baseline; see the module comment for the evidence and the TODO. */
export const PROVIDER_RELIABILITY: Readonly<Record<AgentProvider, ReliabilityTier>> = {
  fal: 'high',
  atlas: 'standard', gemini: 'standard', kie: 'standard', runware: 'standard',
  piapi: 'standard', comet: 'standard', cloudflare: 'standard',
  pollinations: 'low',
};

export const RECENT_WINDOW_MS = 86_400_000;
/** Provider-side failures in the window before a provider can be `degraded`. */
export const DEGRADED_MIN_FAILURES = 2;
/** …and the share of its jobs they must be. */
export const DEGRADED_FAILURE_SHARE = 0.5;
/** Reasons that are the provider's side, from lib/account/job-failure.ts. */
export const PROVIDER_SIDE_FAILURES = ['provider_unreachable', 'provider_timeout', 'submit_unconfirmed'] as const;

const TIER_SCORE: Record<ReliabilityTier, number> = { high: 3, standard: 2, low: 1 };

export interface ProviderHealth { jobs: number; failures: number }
export interface Reliability {
  tier: ReliabilityTier;
  /** Tier score, one less when degraded. Higher is more reliable. */
  score: number;
  degraded: boolean;
  recent: ProviderHealth;
}

export function reliabilityOf(provider: AgentProvider, health: ReadonlyMap<string, ProviderHealth>): Reliability {
  const tier = PROVIDER_RELIABILITY[provider] ?? 'standard';
  const recent = health.get(provider) ?? { jobs: 0, failures: 0 };
  const degraded = recent.failures >= DEGRADED_MIN_FAILURES && recent.failures >= DEGRADED_FAILURE_SHARE * Math.max(recent.jobs, 1);
  return { tier, score: TIER_SCORE[tier] - (degraded ? 1 : 0), degraded, recent };
}

/**
 * This account's provider-side failures and fallbacks in the last day. Never
 * throws: a read that fails leaves every provider at its baseline, because a
 * health check must not be the reason a job cannot start.
 */
export async function recentProviderHealth(env: Env, userId: string, now: number): Promise<Map<string, ProviderHealth>> {
  const health = new Map<string, ProviderHealth>();
  const add = (provider: string | null, jobs: number, failures: number) => {
    if (!provider) return;
    const current = health.get(provider) ?? { jobs: 0, failures: 0 };
    health.set(provider, { jobs: current.jobs + jobs, failures: current.failures + failures });
  };
  try {
    const since = now - RECENT_WINDOW_MS;
    const reasons = PROVIDER_SIDE_FAILURES.map(reason => `'${reason}'`).join(',');
    const rows = await env.DB.prepare(`SELECT provider, COUNT(*) AS jobs, SUM(CASE WHEN failure_reason IN (${reasons}) THEN 1 ELSE 0 END) AS failures
      FROM account_jobs WHERE user_id = ? AND created_at > ? GROUP BY provider`).bind(userId, since).all<{ provider: string; jobs: number; failures: number }>();
    for (const row of rows.results) add(row.provider, row.jobs, row.failures ?? 0);
    // A job that moved to its fallback carries the new provider; the one it left is in routing_json.
    const moved = await env.DB.prepare(`SELECT json_extract(routing_json, '$.attempt.from.provider') AS provider, COUNT(*) AS failures
      FROM account_jobs WHERE user_id = ? AND created_at > ? AND routing_json IS NOT NULL AND json_valid(routing_json)
        AND json_extract(routing_json, '$.attempt.fallbackUsed') = 1 GROUP BY 1`).bind(userId, since).all<{ provider: string | null; failures: number }>();
    for (const row of moved.results) add(row.provider, row.failures, row.failures);
  } catch {
    health.clear();
  }
  return health;
}
