// cloud/src/mcp/routing/families.ts
/**
 * A model family is one model as several providers sell it: Nano Banana 3 on
 * Atlas, CometAPI, fal.ai, Gemini, Kie.ai and Runware is one family with six
 * routes.
 *
 * The family is read from the catalog's own label, never from a hand-written
 * table, because each catalog already names its entry after the model it sells
 * ("Nano Banana 3") and a second list would drift the first time a model is
 * added. An "… Edit" entry is the same family: Atlas sells Nano Banana 3's
 * image-to-image route as its own model, "Nano Banana 3 Edit". Two entries
 * whose labels differ ("Kling VIDEO 4.0 Flash" on Runware, "Kling 4.0 Flash" on
 * Atlas) stay apart until a catalog says they are the same model: routing an
 * agent to a different model because it was cheaper would be a silent swap.
 */
import { describeModels, type AgentProvider, type InputMode, type ModelDescriptor } from '../../../../lib/account/model-schema';
import { ENGINES } from '../../../../lib/engines/registry';

/**
 * Two labels for one model, when a catalog's own notes say so. Empty today:
 * no catalog entry states that a differently named entry elsewhere is the same
 * model. Add `slug: canonicalSlug` with the note that says it.
 */
export const FAMILY_ALIASES: Readonly<Record<string, string>> = {};

/** "Nano Banana 3 Edit" → "nano-banana-3"; "FLUX.1 [schnell]" → "flux-1-schnell". */
export function familyKey(label: string): string {
  const slug = label.replace(/\s+edit$/i, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return FAMILY_ALIASES[slug] ?? slug;
}

export const familyOf = (model: Pick<ModelDescriptor, 'label'>) => familyKey(model.label);

/** The studio's provider order (`ENGINES`), the tie-break after price and reliability. */
export function providerRank(provider: AgentProvider): number {
  const index = ENGINES.findIndex(engine => engine.id === provider);
  return index < 0 ? ENGINES.length : index;
}

export interface FamilyMatch {
  family: string;
  /** Every route in the family on the given providers, for this media type, in provider order. */
  routes: ModelDescriptor[];
}

/**
 * The family `modelId` names: a provider's model id (as `list_models` gives it)
 * or a family id (`list_models` `family`). Null when it names neither.
 */
export function findFamily(modelId: string, mediaType: 'image' | 'video', providers: readonly AgentProvider[], at = Date.now()): FamilyMatch | null {
  const models = describeModels(providers, at).filter(model => model.mediaType === mediaType);
  const exact = models.find(model => model.modelId === modelId);
  const family = exact ? familyOf(exact) : familyKey(modelId);
  const routes = models.filter(model => familyOf(model) === family)
    .sort((a, b) => providerRank(a.provider) - providerRank(b.provider));
  return routes.length ? { family, routes } : null;
}

/**
 * One route per provider for a mode: the first of a provider's family entries
 * that takes it, or `prefer` (the model id the agent named) where that provider
 * has it. Current entries before deprecated ones.
 */
export function routesForMode(routes: readonly ModelDescriptor[], mode: InputMode, prefer?: string): ModelDescriptor[] {
  const seen = new Set<AgentProvider>();
  const weight = (route: ModelDescriptor) => (route.modelId === prefer ? 0 : 2) + (route.deprecated ? 1 : 0);
  const ordered = [...routes].sort((a, b) => providerRank(a.provider) - providerRank(b.provider) || weight(a) - weight(b));
  return ordered.filter(route => {
    if (seen.has(route.provider) || !route.modes.some(candidate => candidate.mode === mode)) return false;
    seen.add(route.provider);
    return true;
  });
}
