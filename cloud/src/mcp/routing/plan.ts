// cloud/src/mcp/routing/plan.ts
/**
 * Cost-aware provider choice for generate and estimate_cost
 * (docs/claude/specs/2026-12-16-mcp-cost-routing.md).
 *
 * Every route is prepared by `prepareRequest` and priced by `routePrice`,
 * exactly as an explicit request is, so a route the router picks can never be
 * one the explicit path would have refused, and its price is the ledger's.
 *
 * - No `provider`: every connected provider selling the model's family is
 *   compared for the same output (settings.ts), and the cheapest runs. A
 *   fallback is chosen too, unless `allowFallback` is false.
 * - With `provider`: that route runs, exactly as before this module existed.
 *   The other routes are still priced, for the response only, and become a
 *   fallback only when `allowFallback` is true.
 */
import type { CloudJobRequest } from '../../../../lib/account/contracts';
import { providerLabel, sampleRequest, type AgentProvider, type ModeDescriptor, type ModelDescriptor } from '../../../../lib/account/model-schema';
import { resolveVideoInput } from '../../../../lib/providers/catalog';
import { modelPromotionAt } from '../../../../lib/providers/model-promotions';
import type { ProviderId } from '../../../../lib/providers/types';
import { routePrice } from '../../../../lib/spend/estimate';
import { AccountError } from '../../jobs';
import { enabledProviders } from '../../providers';
import { hash } from '../../security';
import { ToolError } from '../errors';
import type { ToolContext } from '../tool';
import { connectedProviders, prepareRequest, type PreparedRequest, type RequestInput } from '../tools/request';
import { priceEditSource } from '../tools/source-duration';
import { familyOf, findFamily, routesForMode } from './families';
import { recentProviderHealth, reliabilityOf, type ProviderHealth } from './reliability';
import { chooseFallback, choosePrimary, compareRoutes, FALLBACK_PRICE_CEILING, rankRoutes, type RouteOption } from './select';
import { readSpec, routingSpec, translateSpec, type OutputSpec } from './settings';

/** A route the router evaluated. Only a route that can run carries its prepared request. */
export interface Candidate extends RouteOption {
  prepared?: PreparedRequest;
  /** Priced and ready to submit (reference ids are placeholders until generate stages them). */
  request?: CloudJobRequest;
  /** The refusal behind `excluded`, kept to rethrow when no route can run. */
  error?: unknown;
}
export type RunnableCandidate = Candidate & { prepared: PreparedRequest; request: CloudJobRequest };

export interface RoutingPlan {
  mode: 'auto' | 'explicit';
  family: string;
  chosen: RunnableCandidate;
  /** Every route considered: the runnable ones cheapest first, then the rest. */
  options: Candidate[];
  passedOver?: { provider: AgentProvider; why: string };
  fallback: { enabled: boolean; route: RunnableCandidate | null; reason: string; maxPriceUsd: number | null; ceiling: number };
  /** The agent's request, hashed, for an auto-routed idempotency key (see jobs.ts). */
  intent?: string;
}

const CONNECTION_CODES = new Set(['connection_required', 'provider_unavailable']);

function promotionAt(modelId: string, at: number): RouteOption['promotion'] {
  const promotion = modelPromotionAt(modelId, at);
  return promotion ? { note: promotion.note, endsAt: new Date(promotion.endsAt).toISOString() } : undefined;
}

/** How a reference-mode prompt names its images on this route (`@Image1`, `<<<image_1>>>`…). */
function referenceSyntax(route: Pick<ModelDescriptor, 'provider' | 'modelId' | 'mediaType'>, mode: ModeDescriptor['mode']): string | undefined {
  if (route.mediaType !== 'video' || !['runware', 'atlas', 'comet', 'piapi'].includes(route.provider)) return undefined;
  return resolveVideoInput(route.provider as ProviderId, route.modelId, mode)?.promptSyntax;
}

function refusalOf(error: unknown): { code: string; message: string } {
  if (error instanceof ToolError || error instanceof AccountError) return { code: error.code, message: error.message };
  return { code: 'unavailable', message: 'This route could not be prepared.' };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
}

/**
 * What the agent asked for, independent of where it ran. An auto-routed retry
 * with the same idempotency key matches on this, because the route itself may
 * differ between the two calls (a sale ended) or after a fallback.
 */
export async function routingIntent(args: RequestInput & { idempotencyKey?: string }): Promise<string> {
  const rest: Record<string, unknown> = { ...args };
  delete rest.idempotencyKey;
  return hash(`route:${canonical(rest)}`);
}

interface EvaluateContext {
  ctx: ToolContext;
  args: RequestInput;
  spec: OutputSpec;
  connected: ReadonlySet<string>;
  health: ReadonlyMap<string, ProviderHealth>;
  now: number;
  /** The model id the agent named; a deprecated route is compared only when named. */
  named?: string;
  /** A reference-mode prompt's image syntax; routes that spell it differently are left out. */
  syntax?: string;
}

async function evaluate(route: ModelDescriptor, scope: EvaluateContext): Promise<Candidate> {
  const { ctx, args, now } = scope;
  const mode = route.modes.find(candidate => candidate.mode === args.inputMode)!;
  const base: Candidate = {
    provider: route.provider, modelId: route.modelId, label: route.label,
    price: { usd: null, basis: 'unknown' }, budget: { costUsd: null, confidence: 'unknown' },
    reliability: reliabilityOf(route.provider, scope.health),
    ...(promotionAt(route.modelId, now) ? { promotion: promotionAt(route.modelId, now) } : {}),
  };
  const exclude = (code: string, message: string, error?: unknown): Candidate => ({ ...base, excluded: { code, message }, ...(error ? { error } : {}) });
  if (route.deprecated && route.modelId !== scope.named) return exclude('deprecated', `${route.label} on ${providerLabel(route.provider)} is deprecated.`);
  const translated = translateSpec(scope.spec, mode);
  if (!translated.ok) return exclude('unsupported_settings', translated.message, new ToolError('invalid_field', translated.message, { field: translated.field }));
  if (mode.mode === 'reference' && (args.references?.length ?? 0) > 0 && referenceSyntax(route, mode.mode) !== scope.syntax) {
    return exclude('reference_syntax', 'This route names reference images differently in the prompt.');
  }
  const values = { ...translated.values };
  // A soundtrack sets the length and is the sound (LTX-2.3 Pro): only an explicit value is the agent's.
  if ((args.referenceAudios?.length ?? 0) > 0 && mode.clips?.drivingAudio) {
    for (const key of ['durationSeconds', 'audio']) if (args.values?.[key] === undefined) delete values[key];
  }
  if (!scope.connected.has(route.provider)) {
    const sample = { ...sampleRequest(route, mode, values), referenceIds: (args.references ?? []).map((_, index) => `pending-reference-${index}`) };
    const price = routePrice(sample, now);
    return {
      ...exclude('connection_required', `No ${providerLabel(route.provider)} key is connected on this account.`),
      price: { usd: price.usd, basis: price.basis }, budget: { costUsd: price.budget.costUsd, confidence: price.budget.confidence },
    };
  }
  let prepared: PreparedRequest;
  let request: CloudJobRequest;
  try {
    prepared = await prepareRequest(ctx, { ...args, provider: route.provider, modelId: route.modelId, values });
    request = await priceEditSource(ctx, prepared.request, args.sourceVideo);
  } catch (error) {
    const refusal = refusalOf(error);
    return exclude(refusal.code, refusal.message, error);
  }
  return priced({ ...base, prepared, request }, ctx, now);
}

function priced(candidate: Candidate & { request: CloudJobRequest }, ctx: ToolContext, now: number): Candidate {
  const price = routePrice(candidate.request, now);
  const out: Candidate = { ...candidate, price: { usd: price.usd, basis: price.basis }, budget: { costUsd: price.budget.costUsd, confidence: price.budget.confidence } };
  if (price.budget.costUsd === null && !ctx.agent.allow_unknown_cost) {
    return { ...out, excluded: { code: 'cost_unknown', message: 'No published price this agent may run without; the person can allow it on their Scene Assembly account page.' } };
  }
  return out;
}

const runnable = (candidate: Candidate): candidate is RunnableCandidate => Boolean(candidate.prepared && candidate.request);

/** Runnable routes first, cheapest first; then the rest, priced ones first. */
function ordered(options: Candidate[]): Candidate[] {
  return [...rankRoutes(options), ...options.filter(option => option.excluded).sort(compareRoutes)];
}

function fallbackFor(chosen: RunnableCandidate, ranked: Candidate[], enabled: boolean, disabledReason: string): RoutingPlan['fallback'] {
  const off = (reason: string) => ({ enabled: false, route: null, reason, maxPriceUsd: chosen.price.usd === null ? null : Math.round(chosen.price.usd * FALLBACK_PRICE_CEILING * 1e8) / 1e8, ceiling: FALLBACK_PRICE_CEILING });
  if (!enabled) return off(disabledReason);
  // A cast is compiled for one model's slots and tokens, and a chained frame is
  // staged for it: the same scene on another model is a different prompt.
  if (chosen.prepared.scene || chosen.prepared.chain) return off('A scene with characters or a chained shot is compiled for one model, so it does not fall back.');
  const choice = chooseFallback(ranked.filter(runnable), chosen);
  return { enabled: true, route: choice.route, reason: choice.reason, maxPriceUsd: choice.maxPriceUsd, ceiling: FALLBACK_PRICE_CEILING };
}

export async function planRoute(ctx: ToolContext, args: RequestInput): Promise<RoutingPlan> {
  const now = ctx.now();
  const enabled = enabledProviders(ctx.env).filter(provider => provider !== 'local-test') as AgentProvider[];
  const explicit = args.provider !== undefined;
  const wantsFallback = args.allowFallback ?? !explicit;

  if (explicit) {
    // Unchanged for an agent that names its provider: the same refusals, in the same order.
    const prepared = await prepareRequest(ctx, { ...args, provider: args.provider! });
    const request = await priceEditSource(ctx, prepared.request, args.sourceVideo);
    const health = await recentProviderHealth(ctx.env, ctx.agent.user_id, now);
    const promotion = promotionAt(prepared.model.modelId, now);
    const self = priced({
      provider: prepared.model.provider, modelId: prepared.model.modelId, label: prepared.model.label,
      price: { usd: null, basis: 'unknown' }, budget: { costUsd: null, confidence: 'unknown' },
      reliability: reliabilityOf(prepared.model.provider, health), ...(promotion ? { promotion } : {}), prepared, request,
    }, ctx, now);
    // The named route runs even when its price is unknown: the budget check refuses it as before.
    const chosen = { ...self, excluded: undefined, prepared, request } as RunnableCandidate;
    let family = familyOf(prepared.model);
    let others: Candidate[] = [];
    try {
      const match = findFamily(prepared.model.modelId, prepared.model.mediaType, enabled, now);
      if (match) {
        family = match.family;
        const connected = new Set(await connectedProviders(ctx.env, ctx.agent.user_id));
        const spec = routingSpec(readSpec(args.values ?? {}), readSpec(request.values));
        const routes = routesForMode(match.routes, args.inputMode).filter(route => route.provider !== prepared.model.provider);
        const scope: EvaluateContext = { ctx, args, spec, connected, health, now, syntax: referenceSyntax(prepared.model, prepared.mode.mode) };
        others = await Promise.all(routes.map(route => evaluate(route, scope)));
      }
    } catch {
      // Alternatives are advice on an explicit route; they never stop it.
      others = [];
    }
    const options = ordered([chosen, ...others]);
    return {
      mode: 'explicit', family, chosen, options,
      fallback: fallbackFor(chosen, rankRoutes(options), wantsFallback, 'You named a provider, so the job stays on it. Pass allowFallback: true to allow one fallback.'),
    };
  }

  const match = findFamily(args.modelId, args.mediaType, enabled, now);
  if (!match) {
    throw new ToolError('invalid_field', `No ${args.mediaType} model or model family "${args.modelId}" on the providers this service runs. Call list_models.`, { field: 'modelId' });
  }
  const routes = routesForMode(match.routes, args.inputMode, args.modelId);
  if (!routes.length) {
    throw new ToolError('invalid_field', `${match.routes[0].label} does not take ${args.inputMode} input on any provider.`, { field: 'inputMode', allowed: [...new Set(match.routes.flatMap(route => route.modes.map(mode => mode.mode)))] });
  }
  const connected = new Set(await connectedProviders(ctx.env, ctx.agent.user_id));
  const health = await recentProviderHealth(ctx.env, ctx.agent.user_id, now);
  // The anchor supplies the defaults every route is priced for: the model the
  // agent named, else the first connected route, else the first route, that
  // accepts the agent's settings.
  const explicitSpec = readSpec(args.values ?? {});
  const weight = (route: ModelDescriptor) => (route.modelId === args.modelId ? 0 : connected.has(route.provider) ? 1 : 2);
  let anchor: { route: ModelDescriptor; defaults: OutputSpec } | null = null;
  let firstRefusal: { field: string; message: string } | null = null;
  for (const route of [...routes].sort((a, b) => weight(a) - weight(b))) {
    const translated = translateSpec(explicitSpec, route.modes.find(mode => mode.mode === args.inputMode)!);
    if (translated.ok) { anchor = { route, defaults: readSpec(translated.values) }; break; }
    firstRefusal ??= translated;
  }
  if (!anchor) throw new ToolError('invalid_field', firstRefusal!.message, { field: firstRefusal!.field });
  const scope: EvaluateContext = {
    ctx, args, spec: routingSpec(explicitSpec, anchor.defaults), connected, health, now, named: args.modelId,
    syntax: referenceSyntax(anchor.route, args.inputMode),
  };
  const candidates = await Promise.all(routes.map(route => evaluate(route, scope)));
  const eligible = rankRoutes(candidates).filter(runnable);
  let ranked = eligible;
  if (!ranked.length) {
    // Only unpriced routes can run, and this agent may not: choose among them
    // anyway, so generate refuses with cost_unknown as it would for an explicit one.
    ranked = candidates.filter(candidate => candidate.excluded?.code === 'cost_unknown' && runnable(candidate))
      .map(candidate => ({ ...candidate, excluded: undefined })).sort(compareRoutes) as RunnableCandidate[];
  }
  if (!ranked.length) {
    const refused = candidates.find(candidate => candidate.excluded && !CONNECTION_CODES.has(candidate.excluded.code) && connected.has(candidate.provider) && candidate.error)
      ?? candidates.find(candidate => candidate.excluded && !CONNECTION_CODES.has(candidate.excluded.code) && candidate.error);
    if (refused) throw refused.error;
    const labels = [...new Set(routes.map(route => providerLabel(route.provider)))];
    throw new ToolError('connection_required', `Ask the person to connect a key for ${labels.join(' or ')} on their Scene Assembly account page to run ${routes[0].label}. Agents cannot add keys.`);
  }
  const primary = choosePrimary(ranked as RunnableCandidate[]);
  const chosen = primary.route;
  const options = ordered(candidates.map(candidate => (candidate.provider === chosen.provider && candidate.modelId === chosen.modelId ? chosen : candidate)));
  return {
    mode: 'auto', family: match.family, chosen, options,
    ...(primary.passedOver ? { passedOver: { provider: primary.passedOver.route.provider, why: primary.passedOver.why } } : {}),
    // Only routes this agent may run can stand in; the unpriced last resort above has none.
    fallback: fallbackFor(chosen, eligible, wantsFallback, 'allowFallback is false.'),
    intent: await routingIntent(args),
  };
}
