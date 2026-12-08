// lib/providers/model-promotions.ts
/**
 * Dated vendor sales, resolved at call time.
 *
 * The catalog stores list prices. A sale lives here as a window with the rates
 * it replaces, and `withModelSale` hands back a re-priced copy of the model
 * only while that window is open. A Worker loaded during a sale outlives it,
 * so nothing may read a sale rate at import: every price surface (picker,
 * button estimate, ledger, agent `list_models`) calls `withModelSale` with the
 * time it is pricing for, and a saved job passes its submission time so a clip
 * started during the sale keeps the sale rate when it finishes after it.
 *
 * Runware's Kling VIDEO 4.0 Flash sale keeps its own module
 * (`kling-4-flash-promo.ts`); `withModelSale` applies it too, so call sites
 * need one function.
 *
 * `startsAt` is the first day the offer was read on the vendor's page, not the
 * day it began: a later read must not invent a discount for an older job.
 */
import { KLING_4_FLASH_PROMOTION, withKling4FlashSale } from './kling-4-flash-promo';
import type { ProviderModel, ProviderRate } from './types';

export interface ModelPromotion {
  /** Vendor model ids the offer covers, verbatim. */
  modelIds: readonly string[];
  startsAt: number;
  /** Exclusive: the first instant list price applies again. */
  endsAt: number;
  /** Replaces `price`. */
  price: string;
  rate: ProviderRate;
  /** Replaces `referenceRate` on a model that has one. */
  referenceRate?: ProviderRate;
  /** Appended to the model's note while the offer runs. */
  note: string;
}

export const HEYGEN_VIDEO_MODEL = 'heygen:video@1.0';

/**
 * Read 2026-11-19 from https://runware.ai/docs/models/heygen-video-1-0:
 * "50% OFF until November 30, 2026", with every rate on the page halved.
 *
 * The visible text names no timezone, and until 2026-11-23 this window ran to
 * December 1, 00:00 UTC on that reading. The page does carry the instant: the
 * script beside the notice removes it once `expiresAt =
 * "2026-11-30T23:00:00.000Z"` has passed (midnight in UTC+1). That instant is
 * used as published, the same rule as Atlas's countdown below. It is an hour
 * earlier, so the last hour of Nov 30 UTC estimates at list, never under it.
 */
export const HEYGEN_VIDEO_PROMOTION: ModelPromotion = {
  modelIds: [HEYGEN_VIDEO_MODEL],
  startsAt: Date.parse('2026-11-19T00:00:00Z'),
  endsAt: Date.parse('2026-11-30T23:00:00Z'),
  price: '$0.01 / s @ 480p · $0.018 @ 768p · $0.05 @ 1080p and 2K',
  rate: { usdByResolution: { '480p': 0.01, '768p': 0.018, '1080p': 0.05, '2K': 0.05 }, per: 'second' },
  referenceRate: {
    usdByResolution: { '480p': 0.035, '768p': 0.05, '1080p': 0.09, '2K': 0.09 },
    per: 'second',
    extraInputImageUsd: 0.02,
    includedInputImages: 2,
  },
  note: '50% off through Nov 30: $0.01 / s at 480p, $0.018 at 768p, $0.05 at 1080p and 2K; from references $0.035, $0.05 and $0.09, plus $0.02 for each image after the first two.',
};

export const ATLAS_SEEDANCE_25_FLASH_MODELS = [
  'bytedance/seedance-2.5-flash/text-to-video',
  'bytedance/seedance-2.5-flash/image-to-video',
  'bytedance/seedance-2.5-flash/reference-to-video',
] as const;

/**
 * Read 2026-11-19 from https://www.atlascloud.ai/ ("Get 35% off Seedance 2.5
 * Flash — up from 20%, through Nov 30") and the calculator, which returns
 * `discount: "65"` on every Flash quote: $0.1589/s at 720p and $0.0734/s at
 * 480p for the largest frame, against the list prices in the catalog.
 *
 * Atlas does name the end: the banner's countdown runs to `endAt:
 * 1796054340000`, which is 2026-11-30 15:59:00 UTC (23:59 in UTC+8). That
 * instant is used as published. It is earlier than the end of the UTC day, so
 * the last hours of Nov 30 estimate at list, never under it.
 *
 * What follows the sale is not published ("up from 20%" suggests a smaller
 * discount may return). Until it is read, list is the estimate.
 */
export const ATLAS_SEEDANCE_25_FLASH_PROMOTION: ModelPromotion = {
  modelIds: ATLAS_SEEDANCE_25_FLASH_MODELS,
  startsAt: Date.parse('2026-11-19T00:00:00Z'),
  endsAt: 1_796_054_340_000,
  price: '$0.0734 / s @ 480p · $0.1589 @ 720p',
  rate: { usdByResolution: { '480p': 0.0734, '720p': 0.1589 }, per: 'second' },
  note: '35% off through Nov 30: about $0.0734 / s at 480p and $0.1589 at 720p.',
};

export const FLUX_31_IMAGE_MODEL_ID = 'bfl:flux@3.1-image';

/**
 * Read 2026-12-07 from https://runware.ai/docs/models/bfl-flux-3-1-image:
 * "50% OFF until December 17, 2026", every rate on the page struck through
 * beside a lower one. The visible text names no zone, but the script beside
 * the notice carries the instant: `endsAt = "2026-12-17T16:00:00Z"` (midnight
 * Dec 18 in UTC+8). It is used as published, so the last 8 hours of Dec 17 UTC
 * estimate at list, never under it. Rates are the page's own sale figures,
 * which for 3.5K are not exactly half ($0.102 on $0.203, $0.0445 on $0.089).
 *
 * `startsAt` is the day the model launched (2026-12-03, the page's release
 * date): the sale ran from launch, and a job saved since then keeps its price.
 */
export const FLUX_31_IMAGE_PROMOTION: ModelPromotion = {
  modelIds: [FLUX_31_IMAGE_MODEL_ID],
  startsAt: Date.parse('2026-12-03T00:00:00Z'),
  endsAt: Date.parse('2026-12-17T16:00:00Z'),
  price: '$0.015 / image @ quality 1K · $0.021 1.5K · $0.03 2K · $0.065 2.5K · $0.102 3.5K · $0.14 4K · fast $0.0075 · $0.012 · $0.02 · $0.033 · $0.0445 · $0.055',
  rate: {
    per: 'image',
    usdByResolution: { '1k': 0.015, '1.5k': 0.021, '2k': 0.03, '2.5k': 0.065, '3.5k': 0.102, '4k': 0.14 },
    usdByQuality: {
      quality: { '1k': 0.015, '1.5k': 0.021, '2k': 0.03, '2.5k': 0.065, '3.5k': 0.102, '4k': 0.14 },
      fast: { '1k': 0.0075, '1.5k': 0.012, '2k': 0.02, '2.5k': 0.033, '3.5k': 0.0445, '4k': 0.055 },
    },
  },
  note: '50% off through Dec 17: Quality $0.015 at 1K, $0.03 at 2K and $0.14 at 4K; Fast $0.0075, $0.02 and $0.055.',
};

export const MODEL_PROMOTIONS: readonly ModelPromotion[] = [
  HEYGEN_VIDEO_PROMOTION,
  ATLAS_SEEDANCE_25_FLASH_PROMOTION,
  FLUX_31_IMAGE_PROMOTION,
];

/** The dated offer open for this model at `at`, or undefined. */
export function modelPromotionAt(modelId: string | undefined, at = Date.now()): ModelPromotion | undefined {
  if (!modelId) return undefined;
  return MODEL_PROMOTIONS.find((promotion) =>
    promotion.modelIds.includes(modelId) && at >= promotion.startsAt && at < promotion.endsAt);
}

/**
 * The next instant after `at` at which some model's price changes: a window
 * opening or closing. Undefined once every window is behind `at`. A screen
 * that shows a sale price uses it to draw again when the sale ends, because
 * nothing else re-renders a tab that is left open across that instant.
 */
export function nextPromotionBoundary(at = Date.now()): number | undefined {
  const instants = [
    ...MODEL_PROMOTIONS.flatMap((promotion) => [promotion.startsAt, promotion.endsAt]),
    KLING_4_FLASH_PROMOTION.startsAt,
    KLING_4_FLASH_PROMOTION.endsAt,
  ].filter((instant) => instant > at);
  return instants.length ? Math.min(...instants) : undefined;
}

const saleCopies = new WeakMap<ProviderModel, ProviderModel>();

function saleCopy(model: ProviderModel, promotion: ModelPromotion): ProviderModel {
  const cached = saleCopies.get(model);
  if (cached) return cached;
  const copy: ProviderModel = {
    ...model,
    price: promotion.price,
    rate: promotion.rate,
    ...(model.referenceRate && promotion.referenceRate ? { referenceRate: promotion.referenceRate } : {}),
    note: model.note ? `${model.note} ${promotion.note}` : promotion.note,
  };
  saleCopies.set(model, copy);
  return copy;
}

/**
 * The model as priced at `at`: a sale copy inside an open window, otherwise
 * the same catalog object. One model has at most one offer, so the copy is
 * cached per model: the workspace keys effects on the selected model's
 * identity, and a fresh object each render would re-run them.
 */
export function withModelSale<T extends ProviderModel | undefined>(model: T, at = Date.now()): T {
  if (!model) return model;
  const promotion = modelPromotionAt(model.id, at);
  if (promotion) return saleCopy(model, promotion) as T;
  return withKling4FlashSale(model, at);
}
