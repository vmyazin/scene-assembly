/**
 * What a background job will cost, before it runs.
 *
 * Not a second price list: it is `buildAccountSpendEntry` — the function that
 * files the finished job in the ledger — applied to the result a job of this
 * shape produces (one output, nothing the provider reports afterwards). So an
 * agent's budget is charged the number the ledger will show wherever the ledger
 * prices from a published rate, and `unknown` exactly where the ledger waits for
 * the provider to say (Runware) or never learns (Kie, Cloudflare, Pollinations).
 */
import type { CloudJobRequest } from '../account/contracts';
import { providerLabel, sampleRequest, type AgentProvider, type ModelDescriptor } from '../account/model-schema';
import { buildAccountSpendEntry, catalogRateFigure } from './account';
import { kieImageListUsd } from './rates';
import { unknownFigure, type SpendFigure } from './resolve';

const UNKNOWN_NOTES: Partial<Record<CloudJobRequest['provider'], string>> = {
  runware: 'Runware reports the price only after the run.',
  kie: 'Kie does not report a per-job price.',
  cloudflare: 'Cloudflare does not report a per-job price.',
  pollinations: 'Pollinations does not report a per-job price.',
};
const GEMINI_NOTE = 'Gemini bills by tokens. This uses its published per-image rate; the final figure comes from the run and can be slightly higher.';

/**
 * `at` is the instant priced: a dated sale applies only inside its window
 * (`withModelSale`). Callers that hold a clock (the MCP tools' `ctx.now`) pass
 * it, so an estimate and the route chosen from it agree on which sale is open.
 */
export function estimateCloudJob(request: CloudJobRequest, at = Date.now()): SpendFigure {
  const entry = buildAccountSpendEntry({ jobId: 'estimate', request, result: { sources: [{}] }, at });
  if (!entry) return unknownFigure('catalog-rate', 'This job cannot be priced.');
  const figure: SpendFigure = {
    costUsd: entry.costUsd, confidence: entry.confidence, source: entry.source,
    ...(entry.quantity ? { quantity: entry.quantity } : {}), ...(entry.note ? { note: entry.note } : {}),
  };
  if (figure.confidence === 'unknown') return { ...figure, costUsd: null, note: UNKNOWN_NOTES[request.provider] ?? figure.note ?? 'This run has no published price.' };
  if (request.provider === 'gemini') return { ...figure, note: GEMINI_NOTE };
  return figure;
}

export interface UnknownPriceProvider { provider: AgentProvider; label: string; scope: 'all' | 'some' }

/** Providers a default grant refuses, for the consent screen's "Affects:" line. */
export function unknownPriceProviders(models: ModelDescriptor[]): UnknownPriceProvider[] {
  const tally = new Map<AgentProvider, { unknown: number; total: number }>();
  for (const model of models) for (const mode of model.modes) {
    const counts = tally.get(model.provider) ?? { unknown: 0, total: 0 };
    counts.total += 1;
    if (estimateCloudJob(sampleRequest(model, mode)).confidence === 'unknown') counts.unknown += 1;
    tally.set(model.provider, counts);
  }
  return [...tally]
    .filter(([, counts]) => counts.unknown > 0)
    .map(([provider, counts]) => ({ provider, label: providerLabel(provider), scope: counts.unknown === counts.total ? 'all' : 'some' }));
}

/**
 * What the agent router compares routes by (cloud/src/mcp/routing).
 *
 * - `estimate`: `estimateCloudJob`, the figure the agent's budget books and
 *   the ledger files. Always preferred.
 * - `list`: the provider's published list price, read through the same catalog
 *   resolver, for a route whose ledger figure waits for the provider (Runware
 *   reports its cost only after the run; Kie never reports one). It ranks the
 *   route; it is never booked against a budget, which still books `budget`.
 * - `unknown`: no published price at all. Ranked after every priced route.
 */
export type RoutePriceBasis = 'estimate' | 'list' | 'unknown';
export interface RoutePrice { usd: number | null; basis: RoutePriceBasis; budget: SpendFigure }

export function routePrice(request: CloudJobRequest, at = Date.now()): RoutePrice {
  const budget = estimateCloudJob(request, at);
  if (budget.costUsd !== null) return { usd: budget.costUsd, basis: 'estimate', budget };
  const list = listPriceUsd(request, at);
  return list === null ? { usd: null, basis: 'unknown', budget } : { usd: list, basis: 'list', budget };
}

/** One output's published list price where the ledger has no figure before the run. */
function listPriceUsd(request: CloudJobRequest, at: number): number | null {
  if (request.provider === 'runware') {
    const figure = catalogRateFigure({ ...request, provider: 'runware' }, 1, at);
    return figure.costUsd;
  }
  if (request.provider === 'kie' && request.mediaType === 'image') {
    return kieImageListUsd(request.modelId, typeof request.values.resolution === 'string' ? request.values.resolution : undefined);
  }
  return null;
}
