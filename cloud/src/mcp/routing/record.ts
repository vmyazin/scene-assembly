// cloud/src/mcp/routing/record.ts
/**
 * What an agent reads about routing, and what a job keeps of it
 * (`account_jobs.routing_json`, migrations/0020_job_routing.sql).
 *
 * The record is written once, by generate, and changed once at most: by the
 * generation Workflow when the job moves to its fallback (fallback.ts), which
 * adds `attempt`. It holds the fallback's full request because the Workflow has
 * no catalog choice to make: the route was priced, checked and budgeted before
 * the job was accepted.
 */
import type { CloudJobRequest } from '../../../../lib/account/contracts';
import { providerLabel, type AgentProvider } from '../../../../lib/account/model-schema';
import type { RoutePriceBasis } from '../../../../lib/spend/estimate';
import { formatUsd } from '../../../../lib/spend/format';
import type { Candidate, RoutingPlan } from './plan';
import type { RouteOption } from './select';

export interface RouteSummary { provider: AgentProvider; modelId: string; priceUsd: number | null; priceBasis: RoutePriceBasis }

export interface RoutingRecord {
  v: 1;
  mode: 'auto' | 'explicit';
  family: string;
  intent?: string;
  ceiling: number;
  chosen: RouteSummary;
  alternatives: (RouteSummary & { rank?: number; excluded?: string })[];
  /** Ready to submit: staged reference ids, checked by assertProviderInputs. */
  fallback: (RouteSummary & { request: CloudJobRequest; estimate: { costUsd: number | null; confidence: 'exact' | 'estimated' | 'unknown' } }) | null;
  fallbackReason: string;
  passedOver?: { provider: AgentProvider; why: string };
  /** Set by the Workflow when the chosen route failed at submission and the job moved. */
  attempt?: {
    fallbackUsed: true; at: number; reason: string; status: number | null;
    from: { provider: AgentProvider; modelId: string; request: CloudJobRequest };
    to: { provider: AgentProvider; modelId: string };
  };
}

const summary = (route: Pick<RouteOption, 'provider' | 'modelId' | 'price'>): RouteSummary =>
  ({ provider: route.provider, modelId: route.modelId, priceUsd: route.price.usd, priceBasis: route.price.basis });

export function parseRouting(json: string | null | undefined): RoutingRecord | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as RoutingRecord;
    return parsed && parsed.v === 1 ? parsed : null;
  } catch {
    return null;
  }
}

/** The record generate stores. `fallbackRequest` is the staged request, or null when the route was dropped. */
export function routingRecord(plan: RoutingPlan, fallbackRequest: CloudJobRequest | null, fallbackReason: string): RoutingRecord {
  const ranked = plan.options.filter(option => !option.excluded);
  const fallback = plan.fallback.route;
  return {
    v: 1, mode: plan.mode, family: plan.family, ...(plan.intent ? { intent: plan.intent } : {}), ceiling: plan.fallback.ceiling,
    chosen: summary(plan.chosen),
    alternatives: plan.options.map(option => ({
      ...summary(option),
      ...(option.excluded ? { excluded: option.excluded.code } : { rank: ranked.indexOf(option) + 1 }),
    })),
    fallback: fallback && fallbackRequest ? { ...summary(fallback), request: fallbackRequest, estimate: fallback.budget } : null,
    fallbackReason,
    ...(plan.passedOver ? { passedOver: plan.passedOver } : {}),
  };
}

function routeView(option: Candidate, rank: number | undefined, marks: { chosen?: boolean; fallback?: boolean }) {
  return {
    ...(rank !== undefined ? { rank } : {}),
    provider: option.provider, providerLabel: providerLabel(option.provider), modelId: option.modelId, label: option.label,
    priceUsd: option.price.usd, priceBasis: option.price.basis,
    budgetEstimateUsd: option.budget.costUsd, confidence: option.budget.confidence,
    reliability: option.reliability.tier,
    ...(option.reliability.degraded ? { degraded: true, recentProviderFailures: option.reliability.recent.failures } : {}),
    ...(option.promotion ? { promotion: option.promotion } : {}),
    ...(marks.chosen ? { chosen: true } : {}),
    ...(marks.fallback ? { fallback: true } : {}),
    ...(option.excluded ? { excluded: option.excluded } : {}),
  };
}

const priceText = (option: Pick<RouteOption, 'price'>) => option.price.usd === null
  ? 'no published price'
  : `${option.price.basis === 'list' ? 'list price ' : 'about '}${formatUsd(option.price.usd)}`;

function chosenReason(plan: RoutingPlan, runnableCount: number): string {
  if (plan.mode === 'explicit') return 'You named this provider.';
  if (plan.passedOver) return `The cheapest healthy route; ${providerLabel(plan.passedOver.provider)} was cheaper but ${plan.passedOver.why}`;
  return runnableCount > 1 ? `The cheapest of ${runnableCount} routes that run these settings.` : 'The only route that runs these settings on this account.';
}

/** `routing` in estimate_cost and generate. */
export function routingView(plan: RoutingPlan) {
  const ranked = plan.options.filter(option => !option.excluded);
  const fallback = plan.fallback.route;
  return {
    mode: plan.mode,
    family: plan.family,
    chosen: routeView(plan.chosen, ranked.indexOf(plan.chosen) + 1 || undefined, { chosen: true }),
    reason: chosenReason(plan, ranked.length),
    alternatives: plan.options.map(option => routeView(option, option.excluded ? undefined : ranked.indexOf(option) + 1, {
      chosen: option === plan.chosen,
      fallback: Boolean(fallback && option.provider === fallback.provider && option.modelId === fallback.modelId),
    })),
    fallback: {
      enabled: plan.fallback.enabled,
      ceilingMultiplier: plan.fallback.ceiling,
      maxPriceUsd: plan.fallback.maxPriceUsd,
      route: fallback ? { provider: fallback.provider, providerLabel: providerLabel(fallback.provider), modelId: fallback.modelId, priceUsd: fallback.price.usd, priceBasis: fallback.price.basis } : null,
      reason: plan.fallback.reason,
    },
    fallbackOccurred: false,
  };
}

export function routingSentence(plan: RoutingPlan): string {
  const chosen = plan.chosen;
  const runnable = plan.options.filter(option => !option.excluded).length;
  const head = plan.mode === 'auto'
    ? `Routed to ${providerLabel(chosen.provider)} (${chosen.label}, ${priceText(chosen)}${runnable > 1 ? `, cheapest of ${runnable} routes` : ''}).`
    : `Running on ${providerLabel(chosen.provider)} as named.${cheaperNote(plan)}`;
  const fallback = plan.fallback.route
    ? ` If ${providerLabel(chosen.provider)} cannot accept the job, it moves once to ${providerLabel(plan.fallback.route.provider)} (${priceText(plan.fallback.route)}).`
    : plan.fallback.enabled ? ` No fallback: ${plan.fallback.reason}` : '';
  return `${head}${fallback}`;
}

function cheaperNote(plan: RoutingPlan): string {
  const cheapest = plan.options.find(option => !option.excluded);
  if (!cheapest || cheapest === plan.chosen || cheapest.price.usd === null || plan.chosen.price.usd === null || cheapest.price.usd >= plan.chosen.price.usd) return '';
  return ` ${providerLabel(cheapest.provider)} runs it for ${priceText(cheapest)}; leave out provider to route by price.`;
}

/** `routing` in get_job, from what the job kept. */
export function recordView(record: RoutingRecord, currentProvider: string) {
  return {
    mode: record.mode,
    family: record.family,
    chosen: { ...record.chosen, providerLabel: providerLabel(record.chosen.provider) },
    alternatives: record.alternatives,
    fallback: {
      ceilingMultiplier: record.ceiling,
      route: record.fallback ? { provider: record.fallback.provider, providerLabel: providerLabel(record.fallback.provider), modelId: record.fallback.modelId, priceUsd: record.fallback.priceUsd, priceBasis: record.fallback.priceBasis } : null,
      reason: record.fallbackReason,
    },
    fallbackOccurred: Boolean(record.attempt?.fallbackUsed),
    ...(record.attempt ? {
      fallbackDetail: {
        from: { provider: record.attempt.from.provider, modelId: record.attempt.from.modelId },
        to: record.attempt.to,
        reason: record.attempt.reason,
        ...(record.attempt.status !== null ? { status: record.attempt.status } : {}),
        at: new Date(record.attempt.at).toISOString(),
      },
    } : {}),
    runningOn: currentProvider,
  };
}

export function recordSentence(record: RoutingRecord): string {
  if (!record.attempt) return '';
  return ` ${providerLabel(record.attempt.from.provider)} could not accept it (${record.attempt.reason}${record.attempt.status !== null ? `, HTTP ${record.attempt.status}` : ''}), so it moved to ${providerLabel(record.attempt.to.provider)}.`;
}
