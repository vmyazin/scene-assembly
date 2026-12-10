/**
 * The wizard's two paid steps, priced before the button is enabled (spec, "The
 * creation wizard": every paid step shows its price before the click, using
 * the same estimate the run-cost button uses).
 *
 * - The text start's portrait: an ordinary text-to-image run.
 * - The test shot: a short, cheap clip on a Model that takes the character.
 *
 * Both read only the catalog and `resolveCatalogRate`, the resolver the spend
 * ledger uses, through `withModelSale` so a dated sale is honoured and never
 * hard-coded. A Model with no published rate for the chosen settings has no
 * price, and is not offered: a paid button without a price stays disabled.
 */
import { PROVIDER_LABELS } from '@/lib/engines/registry';
import { hasRetired } from '@/lib/models/retired';
import { FLUX_31_IMAGE_MODEL, findModel, modeDuration, modelsFor } from '@/lib/providers/catalog';
import { withModelSale } from '@/lib/providers/model-promotions';
import type { ProviderId, ProviderModel } from '@/lib/providers/types';
import { resolveCatalogRate } from '@/lib/spend/resolve';

import { referenceModels } from './compile';

export interface PortraitOption {
  provider: ProviderId;
  modelId: string;
  /** "FLUX 3.1 Image · Runware" */
  label: string;
  /** The smallest size the Model lists, as its label, when it lists any. */
  size?: string;
  quality?: string;
  aspectRatio?: string;
  priceUsd: number;
}

/** A portrait wants a taller frame than a square when the Model offers one. */
const PORTRAIT_RATIOS = ['3:4', '2:3', '4:5', '1:1'];

function cheapestSize(model: ProviderModel, price: (size?: string) => number | null): string | undefined {
  const sizes = model.sizes ?? [];
  if (sizes.length === 0) return undefined;
  let best: { label: string; usd: number } | undefined;
  for (const size of sizes) {
    const usd = price(size.label);
    if (usd !== null && (!best || usd < best.usd)) best = { label: size.label, usd };
  }
  return best?.label ?? sizes[0].label;
}

function priced(figure: { costUsd: number | null }): number | null {
  return typeof figure.costUsd === 'number' && Number.isFinite(figure.costUsd) ? figure.costUsd : null;
}

/**
 * Text-to-image Models on the Providers this browser has a key for, cheapest
 * first, each with the settings it would run at and its price. Only Models
 * with a published price are offered.
 */
export function portraitOptions(connected: readonly ProviderId[], now = Date.now()): PortraitOption[] {
  const options: PortraitOption[] = [];
  for (const provider of connected) {
    for (const listed of modelsFor(provider, 'image')) {
      const model = withModelSale(listed, now);
      if (!model.modes.includes('text') || model.deprecated || hasRetired(model, now)) continue;
      const quality = model.qualities?.default;
      const price = (size?: string) =>
        priced(resolveCatalogRate(model, undefined, 1, { inputMode: 'text', inputImages: 0, pricedAt: now, ...(size ? { size } : {}), ...(quality ? { quality } : {}) }));
      const size = cheapestSize(model, price);
      const usd = price(size);
      if (usd === null) continue;
      const aspectRatio = PORTRAIT_RATIOS.find((ratio) => model.aspectRatios?.includes(ratio));
      options.push({
        provider,
        modelId: model.id,
        label: `${model.label} · ${PROVIDER_LABELS[provider]}`,
        ...(size ? { size } : {}),
        ...(quality ? { quality } : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
        priceUsd: usd,
      });
    }
  }
  return options.sort((a, b) => a.priceUsd - b.priceUsd || a.label.localeCompare(b.label));
}

export interface TestShotPlan {
  provider: ProviderId;
  modelId: string;
  /** "Wan 3.0 · Runware" */
  label: string;
  durationSeconds?: number;
  size?: string;
  /** Images the character would send: its identity views, up to what the Model takes. */
  images: number;
  priceUsd: number;
}

/** The starting default on Runware, as the research note recommends. */
export const DEFAULT_TEST_SHOT_MODEL = { provider: 'runware' as ProviderId, modelId: 'alibaba:wan@3.0' };

function shortestSeconds(model: ProviderModel): number | undefined {
  const duration = modeDuration(model, 'reference');
  if (duration?.type === 'range') return duration.min;
  if (duration?.type === 'options' && duration.values.length) return Math.min(...duration.values);
  if (model.durations?.length) return Math.min(...model.durations);
  return undefined;
}

/**
 * The test shot to offer: Wan 3.0 on Runware when that key is here, otherwise
 * the cheapest priced reference-image Model on a Provider with a key. Shortest
 * length, cheapest size. Null when no connected Provider has one.
 */
export function testShotPlan(connected: readonly ProviderId[], identityViews: number, now = Date.now()): TestShotPlan | null {
  const plans: TestShotPlan[] = [];
  for (const support of referenceModels()) {
    if (!connected.includes(support.provider)) continue;
    const listed = findModel(support.provider, support.modelId);
    if (!listed || listed.deprecated || hasRetired(listed, now)) continue;
    const model = withModelSale(listed, now);
    const images = Math.max(1, Math.min(identityViews, support.capacity));
    const seconds = shortestSeconds(model);
    const price = (size?: string) =>
      priced(resolveCatalogRate(model, seconds, 1, { inputMode: 'reference', inputImages: images, pricedAt: now, ...(size ? { size } : {}) }));
    const size = cheapestSize(model, price);
    const usd = price(size);
    if (usd === null) continue;
    plans.push({
      provider: support.provider,
      modelId: support.modelId,
      label: `${model.label} · ${PROVIDER_LABELS[support.provider]}`,
      ...(seconds !== undefined ? { durationSeconds: seconds } : {}),
      ...(size ? { size } : {}),
      images,
      priceUsd: usd,
    });
  }
  const preferred = plans.find((plan) => plan.provider === DEFAULT_TEST_SHOT_MODEL.provider && plan.modelId === DEFAULT_TEST_SHOT_MODEL.modelId);
  if (preferred) return preferred;
  return plans.sort((a, b) => a.priceUsd - b.priceUsd)[0] ?? null;
}

export interface FillOption {
  provider: ProviderId;
  modelId: string;
  /** "FLUX 3.1 Image · Runware" */
  label: string;
  size?: string;
  quality?: string;
  /** References the run sends: the master and the views so far, up to what the Model takes. */
  references: number;
  priceUsd: number;
}

/** The spec's default for Fill with AI: up to 10 references, Quality keeps many references consistent. */
export const DEFAULT_FILL_MODEL = { provider: 'runware' as ProviderId, modelId: FLUX_31_IMAGE_MODEL };

/**
 * Image Models that can draw a new angle from the master and the views so
 * far: an image-to-image Mode that takes two or more references, on a
 * Provider this browser has a key for, with a published price for the run.
 * FLUX 3.1 Image on Runware first when that key is here (Quality, its
 * default), then cheapest first. The price is read through `withModelSale`,
 * never from a constant, so the launch sale shows until it ends.
 */
export function fillOptions(connected: readonly ProviderId[], views: number, now = Date.now()): FillOption[] {
  const options: FillOption[] = [];
  for (const provider of connected) {
    for (const listed of modelsFor(provider, 'image')) {
      const model = withModelSale(listed, now);
      const takes = model.maxInputImages ?? 0;
      if (!model.modes.includes('image') || takes < 2 || model.deprecated || hasRetired(model, now)) continue;
      const references = Math.max(1, Math.min(views, takes));
      const quality = model.qualities?.default;
      const price = (size?: string) =>
        priced(resolveCatalogRate(model, undefined, 1, { inputMode: 'image', inputImages: references, pricedAt: now, ...(size ? { size } : {}), ...(quality ? { quality } : {}) }));
      const size = cheapestSize(model, price);
      const usd = price(size);
      if (usd === null) continue;
      options.push({
        provider,
        modelId: model.id,
        label: `${model.label} · ${PROVIDER_LABELS[provider]}`,
        ...(size ? { size } : {}),
        ...(quality ? { quality } : {}),
        references,
        priceUsd: usd,
      });
    }
  }
  const preferred = (option: FillOption) => option.provider === DEFAULT_FILL_MODEL.provider && option.modelId === DEFAULT_FILL_MODEL.modelId;
  return options.sort((a, b) => Number(preferred(b)) - Number(preferred(a)) || a.priceUsd - b.priceUsd || a.label.localeCompare(b.label));
}

/** "$0.03", or "$0.015" when a third digit carries information. */
export function formatPrice(usd: number): string {
  const cents = usd.toFixed(2);
  return Math.abs(Number(cents) - usd) > 1e-9 ? `$${usd.toFixed(3)}` : `$${cents}`;
}
