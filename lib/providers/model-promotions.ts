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

export const FLUX_31_VIDEO_MODEL_ID = 'bfl:flux@3.1-video';

/**
 * Read 2026-12-10 from https://runware.ai/docs/models/bfl-flux-3-1-video:
 * "50% OFF until December 23, 2026", every rate on the page struck through
 * beside a lower one. The visible text names no zone; the model's
 * `schema.json` carries the instant, `info.x-pricing.sale.endsAt =
 * "2026-12-23T16:00:00Z"` (midnight Dec 24 in UTC+8), with `percentOff: 50`
 * and a `saleAmount` beside every rate. It is used as published, so the last
 * 8 hours of Dec 23 UTC estimate at list, never under it. Rates are the
 * page's own sale figures (here exactly half of list, to the tenth of a cent).
 *
 * The sale covers both rate rows: "T2V & I2V" (`rate`) and "References"
 * (`referenceRate`), each by `settings.mode` (`usdByQuality`). `saleCopy`
 * replaces each wholesale, so each carries both qualities.
 *
 * `startsAt` is the day the model launched (2026-12-09, `x-released-at`): the
 * sale ran from launch, and a job saved since then keeps its price.
 *
 * Second phase, checked 2026-12-14: BFL's release notes
 * (https://docs.bfl.ml/release-notes) list 25% off Dec 23 to Jan 6, 2027, but
 * Runware's `schema.json` and model page publish only this 50% window (`sale`
 * has one `endsAt`, and no rate carries a second `saleAmount`). No 25% window
 * is added until Runware publishes its exact instants and amounts; from
 * `endsAt` the estimate is list.
 */
export const FLUX_31_VIDEO_PROMOTION: ModelPromotion = {
  modelIds: [FLUX_31_VIDEO_MODEL_ID],
  startsAt: Date.parse('2026-12-09T00:00:00Z'),
  endsAt: Date.parse('2026-12-23T16:00:00Z'),
  price: '$0.06 / s @ quality 720p · $0.11 1080p · $0.14 2K · $0.205 4K · fast $0.05 · $0.10 · $0.13 · $0.195',
  rate: {
    per: 'second',
    usdByResolution: { '720p': 0.06, '1080p': 0.11, '2K': 0.14, '4K': 0.205 },
    usdByQuality: {
      quality: { '720p': 0.06, '1080p': 0.11, '2K': 0.14, '4K': 0.205 },
      fast: { '720p': 0.05, '1080p': 0.10, '2K': 0.13, '4K': 0.195 },
    },
  },
  referenceRate: {
    per: 'second',
    usdByResolution: { '720p': 0.065, '1080p': 0.115, '2K': 0.15, '4K': 0.22 },
    usdByQuality: {
      quality: { '720p': 0.065, '1080p': 0.115, '2K': 0.15, '4K': 0.22 },
      fast: { '720p': 0.055, '1080p': 0.105, '2K': 0.14, '4K': 0.21 },
    },
  },
  note: '50% off through Dec 23: Quality $0.06 / s at 720p, $0.11 at 1080p, $0.14 at 2K and $0.205 at 4K, Fast $0.05, $0.10, $0.13 and $0.195; with references Quality $0.065, $0.115, $0.15 and $0.22, Fast $0.055, $0.105, $0.14 and $0.21.',
};

/**
 * Atlas's "$1M AI Giveback", read 2026-12-08 from the campaign page and the
 * calculator (`POST https://api.atlascloud.ai/api/v1/model/calculate`), whose
 * `price` beside `origin_price` is the sale rate below and whose `origin_price`
 * is the list rate in the catalog. Three families are covered here:
 *
 * - Seedance 2.5 (text, image, reference), 33% off.
 * - Kling 4.0 (text, image, reference), 42% off. Its video-edit has no rate, so
 *   it has no sale either.
 * - Seedream 5.5 (text-to-image and edit), 30% off (`discount: "70"`), every
 *   input image of an edit included: 2048² with 1 reference is $0.0301 on an
 *   origin of $0.043, with 3 references $0.0413 on $0.059. The 3K tier Atlas
 *   added on 2026-12-03 ($0.079 list, read 2026-12-09) is in the same sale at
 *   $0.0553, plus the same $0.0056 per input image.
 *
 * The campaign page says "Promotional prices valid Dec 1 – Dec 31, 2026".
 * `startsAt` is still 2026-12-08, the first day the offer was read, so a job
 * saved Dec 1–7 is not priced at a rate nobody saw then (the module rule).
 * The page publishes no clock time or zone for the end, so it is Atlas's usual
 * cutoff, 23:59 in UTC+8 (2026-12-31T15:59:00Z), the instant the Seedance 2.5
 * Flash countdown carried above. The last hours of Dec 31 UTC then estimate at
 * list, never under it.
 *
 * Seedance 2.5 is billed by tokens (`estimate_reason: settles_on_usage`), so
 * its per-second figure drifts slightly with clip length. Live 720p quotes,
 * origin / price: 5 s $1.905427 / $1.276636, 10 s $3.7951 / $2.542717, 15 s
 * $5.684791 / $3.80881, 30 s $11.353846 / $7.607077. The 5-second figures are
 * used, list and sale alike: 5 s is the app's default length and the dearest
 * per second, so an estimate never understates the charge.
 *
 * `saleCopy` replaces `rate` wholesale, so the edit's sale rate carries its own
 * `inputImageUsd`: without it the copy would bill input images at nothing, and
 * with the list $0.008 it would overprice them. That is also why Seedream 5.5
 * text-to-image and edit are two windows: one rate cannot carry both.
 */
const ATLAS_GIVEBACK_STARTS_AT = Date.parse('2026-12-08T00:00:00Z');
const ATLAS_GIVEBACK_ENDS_AT = Date.parse('2026-12-31T15:59:00Z');

export const ATLAS_SEEDANCE_25_MODELS = [
  'bytedance/seedance-2.5/text-to-video',
  'bytedance/seedance-2.5/image-to-video',
  'bytedance/seedance-2.5/reference-to-video',
] as const;

export const ATLAS_SEEDANCE_25_GIVEBACK_PROMOTION: ModelPromotion = {
  modelIds: ATLAS_SEEDANCE_25_MODELS,
  startsAt: ATLAS_GIVEBACK_STARTS_AT,
  endsAt: ATLAS_GIVEBACK_ENDS_AT,
  price: '$0.118 / s @ 480p · $0.2553 @ 720p · $0.632 @ 1080p · $0.7469 @ 1440p upscaled · $1.8041 @ 4K upscaled',
  rate: {
    usdByResolution: { '480p': 0.1180, '720p': 0.2553, '1080p': 0.6320, '1440p-sr': 0.7469, '4k-esr': 1.8041 },
    per: 'second',
  },
  note: 'Atlas Giveback, 33% off through Dec 31: about $0.118 / s at 480p, $0.2553 at 720p, $0.632 at 1080p, $0.7469 at 1440p and $1.8041 at 4K.',
};

export const ATLAS_KLING_40_MODELS = [
  'kwaivgi/kling-v4.0/text-to-video',
  'kwaivgi/kling-v4.0/image-to-video',
  'kwaivgi/kling-v4.0/reference-to-video',
] as const;

export const ATLAS_KLING_40_GIVEBACK_PROMOTION: ModelPromotion = {
  modelIds: ATLAS_KLING_40_MODELS,
  startsAt: ATLAS_GIVEBACK_STARTS_AT,
  endsAt: ATLAS_GIVEBACK_ENDS_AT,
  price: '$0.1184 / s @ 720p · $0.1772 / s @ 1080p · $0.1508 / s @ 1080p upscale · $0.2262 / s @ 2K upscale · $0.3016 / s @ 4K upscale',
  rate: {
    per: 'second',
    usdByResolution: { '720p': 0.1184, '1080p': 0.1772, '1080p-esr': 0.1508, '2k-esr': 0.2262, '4k-esr': 0.3016 },
  },
  note: 'Atlas Giveback, 42% off through Dec 31: $0.1184 / s at 720p, $0.1772 at 1080p, $0.1508 at 1080p upscale, $0.2262 at 2K upscale and $0.3016 at 4K upscale.',
};

export const ATLAS_SEEDREAM_55_MODEL = 'bytedance/seedream-v5.5/text-to-image';
export const ATLAS_SEEDREAM_55_EDIT_MODEL = 'bytedance/seedream-v5.5/edit';

const SEEDREAM_55_GIVEBACK_USD = { '2k': 0.0245, '3k': 0.0553, '1.5k': 0.014, '1k': 0.014 };

export const ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION: ModelPromotion = {
  modelIds: [ATLAS_SEEDREAM_55_MODEL],
  startsAt: ATLAS_GIVEBACK_STARTS_AT,
  endsAt: ATLAS_GIVEBACK_ENDS_AT,
  price: '$0.014 / image @ 1K–1.5K · $0.0245 @ 2K · $0.0553 @ 3K',
  rate: { usdByResolution: SEEDREAM_55_GIVEBACK_USD, per: 'image' },
  note: 'Atlas Giveback, 30% off through Dec 31: $0.014 at 1K and 1.5K, $0.0245 at 2K, $0.0553 at 3K.',
};

export const ATLAS_SEEDREAM_55_EDIT_GIVEBACK_PROMOTION: ModelPromotion = {
  modelIds: [ATLAS_SEEDREAM_55_EDIT_MODEL],
  startsAt: ATLAS_GIVEBACK_STARTS_AT,
  endsAt: ATLAS_GIVEBACK_ENDS_AT,
  price: '$0.014 / image @ 1K–1.5K · $0.0245 @ 2K · $0.0553 @ 3K + $0.0056 / input image',
  rate: { usdByResolution: SEEDREAM_55_GIVEBACK_USD, per: 'image', inputImageUsd: 0.0056 },
  note: 'Atlas Giveback, 30% off through Dec 31: $0.014 at 1K and 1.5K, $0.0245 at 2K, $0.0553 at 3K, and $0.0056 for each input image.',
};

export const MODEL_PROMOTIONS: readonly ModelPromotion[] = [
  HEYGEN_VIDEO_PROMOTION,
  ATLAS_SEEDANCE_25_FLASH_PROMOTION,
  FLUX_31_IMAGE_PROMOTION,
  FLUX_31_VIDEO_PROMOTION,
  ATLAS_SEEDANCE_25_GIVEBACK_PROMOTION,
  ATLAS_KLING_40_GIVEBACK_PROMOTION,
  ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION,
  ATLAS_SEEDREAM_55_EDIT_GIVEBACK_PROMOTION,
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
