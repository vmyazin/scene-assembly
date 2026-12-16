// cloud/src/mcp/routing/rankings.ts
/**
 * `families` in list_models: for each model sold by more than one of the
 * agent's providers, its routes cheapest first, priced at default settings
 * matched across providers (settings.ts) at the moment of the call. The same
 * ranking generate applies when the agent leaves out `provider`, before the
 * agent's own settings and references narrow it.
 */
import { checkValues, providerLabel, sampleRequest, type InputMode, type ModelDescriptor } from '../../../../lib/account/model-schema';
import { modelPromotionAt } from '../../../../lib/providers/model-promotions';
import { routePrice } from '../../../../lib/spend/estimate';
import { familyOf, routesForMode } from './families';
import { reliabilityOf, type ProviderHealth } from './reliability';
import { compareRoutes, type RouteOption } from './select';
import { readSpec, routingSpec, translateSpec } from './settings';

/** `allowUnknownCost`: the agent's grant. A route its budget cannot price is listed but not ranked without it, as generate would refuse it. */
export function familyRankings(models: readonly ModelDescriptor[], health: ReadonlyMap<string, ProviderHealth>, now: number, allowUnknownCost: boolean) {
  const groups = new Map<string, ModelDescriptor[]>();
  for (const model of models) {
    const key = `${model.mediaType}:${familyOf(model)}`;
    groups.set(key, [...(groups.get(key) ?? []), model]);
  }
  const rankings = [];
  for (const members of groups.values()) {
    if (new Set(members.map(model => model.provider)).size < 2) continue;
    const modes = [...new Set(members.flatMap(model => model.modes.map(mode => mode.mode)))];
    const mode: InputMode = modes.includes('text') ? 'text' : modes[0];
    const routes = routesForMode(members.filter(model => !model.deprecated), mode);
    if (routes.length < 2) continue;
    const anchor = checkValues(routes[0].modes.find(candidate => candidate.mode === mode)!, {});
    if (!anchor.ok) continue;
    const spec = routingSpec(readSpec({}), readSpec(anchor.values));
    const priced = routes.map(route => {
      const routeMode = route.modes.find(candidate => candidate.mode === mode)!;
      const promotion = modelPromotionAt(route.modelId, now);
      const base = {
        provider: route.provider, modelId: route.modelId, label: route.label, reliability: reliabilityOf(route.provider, health),
        ...(promotion ? { promotion: { note: promotion.note, endsAt: new Date(promotion.endsAt).toISOString() } } : {}),
      };
      const translated = translateSpec(spec, routeMode);
      if (!translated.ok) {
        const unsupported: RouteOption = { ...base, price: { usd: null, basis: 'unknown' }, budget: { costUsd: null, confidence: 'unknown' }, excluded: { code: 'unsupported_settings', message: translated.message } };
        return unsupported;
      }
      const price = routePrice(sampleRequest(route, routeMode, translated.values), now);
      const option: RouteOption = { ...base, price: { usd: price.usd, basis: price.basis }, budget: { costUsd: price.budget.costUsd, confidence: price.budget.confidence } };
      return price.budget.costUsd === null && !allowUnknownCost
        ? { ...option, excluded: { code: 'cost_unknown', message: 'This agent may not run models without a published price.' } }
        : option;
    });
    const ranked = priced.filter(route => !route.excluded).sort(compareRoutes);
    if (!ranked.length) continue;
    const view = (route: RouteOption, rank?: number) => ({
      ...(rank !== undefined ? { rank } : {}),
      provider: route.provider, providerLabel: providerLabel(route.provider), modelId: route.modelId,
      priceUsd: route.price.usd, priceBasis: route.price.basis, budgetEstimateUsd: route.budget.costUsd,
      reliability: route.reliability.tier, ...(route.reliability.degraded ? { degraded: true } : {}),
      ...(route.promotion ? { promotion: route.promotion } : {}),
      ...(route.excluded ? { excluded: route.excluded } : {}),
    });
    rankings.push({
      family: familyOf(routes[0]), label: routes[0].label.replace(/\s+edit$/i, ''), mediaType: routes[0].mediaType, mode,
      pricedAt: { ...(spec.resolution ? { resolution: spec.resolution } : {}), ...(spec.durationSeconds !== undefined ? { durationSeconds: spec.durationSeconds } : {}), ...(spec.aspect ? { aspect: spec.aspect } : {}), ...(spec.audio ? { audio: true } : {}) },
      cheapest: view(ranked[0]),
      routes: [...ranked.map((route, index) => view(route, index + 1)), ...priced.filter(route => route.excluded).sort(compareRoutes).map(route => view(route))],
    });
  }
  return rankings;
}
