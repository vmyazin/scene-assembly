// cloud/src/mcp/routing/select.ts
/**
 * Which route runs, and which one it may move to. Pure, so every rule here is
 * tested without a database.
 *
 * - Cheapest first, by `routePrice` (lib/spend/estimate.ts) at the moment of
 *   the request, so a dated sale wins while it runs and stops winning when it
 *   ends. A route with no published price ranks after every priced one.
 * - A provider that is `degraded` (reliability.ts) is passed over for the
 *   cheapest healthy route, but only within the fallback ceiling: being down
 *   recently does not justify paying any price.
 * - The fallback is the next route up the price list that costs at most
 *   FALLBACK_PRICE_CEILING times the chosen route and is at least as reliable.
 *   Nothing beyond the ceiling is ever chosen, and with no ceiling to check (an
 *   unpriced chosen route, or an unpriced alternative) there is no fallback.
 */
import type { AgentProvider } from '../../../../lib/account/model-schema';
import type { RoutePriceBasis } from '../../../../lib/spend/estimate';
import { providerRank } from './families';
import type { Reliability } from './reliability';

/**
 * The most a fallback route may cost, as a multiple of the route it replaces.
 * 1.5 means "a step more expensive": a 50% premium for a job that runs now
 * rather than one that stops and waits for the person. Raising it lets an
 * agent's job move to a costlier provider without asking; lowering it to 1
 * allows only equal-or-cheaper fallbacks.
 */
export const FALLBACK_PRICE_CEILING = 1.5;

export interface RouteOption {
  provider: AgentProvider;
  modelId: string;
  label: string;
  /** What routes are ranked by. */
  price: { usd: number | null; basis: RoutePriceBasis };
  /** What the agent's budget books for this route (estimateCloudJob). */
  budget: { costUsd: number | null; confidence: 'exact' | 'estimated' | 'unknown' };
  reliability: Reliability;
  /** A dated sale open at the moment of pricing. */
  promotion?: { note: string; endsAt: string };
  /** Why the route cannot run this request. Absent when it can. */
  excluded?: { code: string; message: string };
}

const priceKey = (route: RouteOption) => route.price.usd ?? Number.POSITIVE_INFINITY;

export function compareRoutes(a: RouteOption, b: RouteOption): number {
  return priceKey(a) - priceKey(b) || b.reliability.score - a.reliability.score || providerRank(a.provider) - providerRank(b.provider);
}

/** Routes that can run the request, cheapest first. */
export function rankRoutes(routes: readonly RouteOption[]): RouteOption[] {
  return routes.filter(route => !route.excluded).sort(compareRoutes);
}

export interface PrimaryChoice<R extends RouteOption> { route: R; passedOver?: { route: R; why: string } }

/** The cheapest route, unless it is degraded and a healthy one is within the ceiling. */
export function choosePrimary<R extends RouteOption>(ranked: readonly R[], ceiling = FALLBACK_PRICE_CEILING): PrimaryChoice<R> {
  const cheapest = ranked[0];
  if (!cheapest) throw new Error('No route to choose from');
  if (!cheapest.reliability.degraded || cheapest.price.usd === null) return { route: cheapest };
  const limit = cheapest.price.usd * ceiling;
  const healthy = ranked.find(route => !route.reliability.degraded && route.price.usd !== null && route.price.usd <= limit + 1e-9);
  if (!healthy) return { route: cheapest };
  return {
    route: healthy,
    passedOver: { route: cheapest, why: `${cheapest.reliability.recent.failures} of this account's last ${cheapest.reliability.recent.jobs} jobs on that provider failed on its side in the last day.` },
  };
}

export interface FallbackChoice<R extends RouteOption> { route: R | null; maxPriceUsd: number | null; reason: string }

export function chooseFallback<R extends RouteOption>(ranked: readonly R[], primary: R, ceiling = FALLBACK_PRICE_CEILING): FallbackChoice<R> {
  if (primary.price.usd === null) {
    return { route: null, maxPriceUsd: null, reason: 'The chosen route has no published price, so a fallback could not be held to the price ceiling.' };
  }
  const limit = primary.price.usd * ceiling;
  // Reported rounded; compared unrounded (with a float tolerance) so a route at exactly the ceiling qualifies.
  const maxPriceUsd = Math.round(limit * 1e8) / 1e8;
  const others = ranked.filter(route => route.provider !== primary.provider);
  if (!others.length) return { route: null, maxPriceUsd, reason: 'No other connected provider can run this request.' };
  const affordable = others.filter(route => route.price.usd !== null && route.price.usd <= limit + 1e-9);
  if (!affordable.length) return { route: null, maxPriceUsd, reason: `Every other route costs more than ${ceiling}× the chosen route.` };
  const trusted = affordable.filter(route => !route.reliability.degraded && route.reliability.score >= primary.reliability.score);
  if (!trusted.length) return { route: null, maxPriceUsd, reason: 'The routes within the price ceiling are less reliable than the chosen one.' };
  return { route: trusted[0], maxPriceUsd, reason: `The next cheapest route within ${ceiling}× of the chosen price, at least as reliable.` };
}
