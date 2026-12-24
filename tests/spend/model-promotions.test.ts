// tests/spend/model-promotions.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CloudJobRequest } from '@/lib/account/contracts';
import { describeModels } from '@/lib/account/model-schema';
import { providerImageSpecs, providerVideoSpecs } from '@/lib/models/listbox-specs';
import {
  ATLAS_NANO_BANANA_3_LIST_USD,
  findModel,
  KLING_IMAGE_40_QUOTED_USD,
  modelsFor,
  PROVIDER_MODELS,
} from '@/lib/providers/catalog';
import { KLING_4_FLASH_MODEL, KLING_4_FLASH_PROMOTION } from '@/lib/providers/kling-4-flash-promo';
import {
  ATLAS_GPT_IMAGE_26_EDIT_GIVEBACK_PROMOTION,
  ATLAS_GPT_IMAGE_26_EDIT_MODELS,
  ATLAS_GPT_IMAGE_26_GIVEBACK_PROMOTION,
  ATLAS_GPT_IMAGE_26_MODELS,
  ATLAS_KLING_40_GIVEBACK_PROMOTION,
  ATLAS_KLING_40_MODELS,
  ATLAS_NANO_BANANA_3_EDIT_GIVEBACK_PROMOTION,
  ATLAS_NANO_BANANA_3_EDIT_MODEL,
  ATLAS_NANO_BANANA_3_GIVEBACK_PROMOTION,
  ATLAS_NANO_BANANA_3_MODEL,
  ATLAS_SEEDANCE_25_FLASH_MODELS,
  ATLAS_SEEDANCE_25_FLASH_PROMOTION,
  ATLAS_SEEDANCE_25_GIVEBACK_PROMOTION,
  ATLAS_SEEDANCE_25_MODELS,
  ATLAS_SEEDREAM_55_EDIT_GIVEBACK_PROMOTION,
  ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION,
  HEYGEN_VIDEO_MODEL,
  HEYGEN_VIDEO_PROMOTION,
  MODEL_PROMOTIONS,
  modelPromotionAt,
  nextPromotionBoundary,
  withModelSale,
} from '@/lib/providers/model-promotions';
import { buildAccountSpendEntry } from '@/lib/spend/account';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const RUNWARE_FLASH = 'bytedance:seedance@2.5-flash';
const KLING_IMAGE = 'kwaivgi/kling-image-v4.0/text-to-image';
const ATLAS_KLING_FLASH = ['text', 'image', 'reference'].map((mode) => `kwaivgi/kling-v4.0-flash/${mode}-to-video`);

function textOf(cell: ReturnType<typeof providerVideoSpecs>[number]): string | string[] | boolean {
  if (cell.kind === 'text') return cell.value;
  if (cell.kind === 'shapes') return cell.ratios;
  return cell.on;
}

afterEach(() => vi.restoreAllMocks());

describe('the four models in the catalog', () => {
  it('lists every vendor id verbatim, once', () => {
    const runware = PROVIDER_MODELS.runware.map((model) => model.id);
    const atlas = PROVIDER_MODELS.atlas.map((model) => model.id);
    for (const id of [HEYGEN_VIDEO_MODEL, RUNWARE_FLASH, KLING_4_FLASH_MODEL]) expect(runware.filter((entry) => entry === id)).toHaveLength(1);
    for (const id of [...ATLAS_SEEDANCE_25_FLASH_MODELS, ...ATLAS_KLING_FLASH, KLING_IMAGE]) expect(atlas.filter((entry) => entry === id)).toHaveLength(1);
    expect(HEYGEN_VIDEO_MODEL).toBe('heygen:video@1.0');
    // Kling Image 4.0 is on Atlas only; Runware's copy is the documented alternative.
    expect(runware.some((id) => id.includes('kling-image'))).toBe(false);
    // Edit and image-set endpoints are not offered.
    expect(atlas).not.toContain('kwaivgi/kling-v4.0-flash/video-edit');
    expect(atlas).not.toContain('kwaivgi/kling-image-v4.0/image-set');
  });

  it('keeps file codes unique within each provider', () => {
    for (const provider of ['runware', 'atlas'] as const) {
      const codes = PROVIDER_MODELS[provider].map((model) => model.fileCode);
      expect(new Set(codes).size).toBe(codes.length);
    }
  });

  it('puts Atlas Kling 4.0 Flash right after the Kling 4.0 block', () => {
    const ids = PROVIDER_MODELS.atlas.map((model) => model.id);
    expect(ids.indexOf(ATLAS_KLING_FLASH[0])).toBe(ids.indexOf('kwaivgi/kling-v4.0/video-edit') + 1);
    expect(ids.indexOf(ATLAS_SEEDANCE_25_FLASH_MODELS[0])).toBe(ids.indexOf('bytedance/seedance-2.5/reference-to-video') + 1);
  });

  it('describes HeyGen with its modes, sizes and per-mode length', () => {
    const model = findModel('runware', HEYGEN_VIDEO_MODEL)!;
    expect(model).toMatchObject({
      kind: 'video', modes: ['text', 'image', 'reference'],
      duration: { type: 'range', min: 5, max: 30, default: 5 },
      maxSecondsByMode: { reference: 15 }, tierWithInputs: 'media',
    });
    expect(model.sizes).toHaveLength(16);
    expect(model.videoInputs?.reference).toMatchObject({ field: 'referenceImages', maxImages: 9 });
    expect(model.referenceClips).toBeUndefined();
    expect(model.supportsAudio).toBeUndefined();
  });

  it('describes Runware Seedance 2.5 Flash without draft, and leaves 2.5 draft alone', () => {
    const flash = findModel('runware', RUNWARE_FLASH)!;
    expect(flash.modes).toEqual(['text', 'image', 'frames', 'reference', 'edit']);
    expect(flash.draftPreview).toBeUndefined();
    expect(flash.videoEdit?.draftPreview).toBeUndefined();
    expect(flash.sizes?.every((size) => /^(480p|720p) /.test(size.label))).toBe(true);
    expect(flash.sizes).toHaveLength(12);
    expect(flash.referenceClips).toMatchObject({ video: { max: 5 }, audio: { max: 5 } });
    expect(flash.videoInputs?.reference?.maxImages).toBe(10);
    const full = findModel('runware', 'bytedance:seedance@2.5')!;
    expect(full.draftPreview).toBe(true);
    expect(full.videoEdit?.draftPreview).toBe(true);
    expect(full.tierWithInputs).toBeUndefined();
    expect(full.rate).toEqual({ usdByResolution: { '480p': 0.102, '720p': 0.23, '1080p': 0.614 }, per: 'second' });
  });

  it('describes the Atlas entries with the limits their schemas publish', () => {
    for (const id of ATLAS_SEEDANCE_25_FLASH_MODELS) {
      const model = findModel('atlas', id)!;
      expect(model.sizes?.map((size) => size.preset)).toEqual(['480p', '720p']);
      expect(model.duration).toEqual({ type: 'range', min: 4, max: 30, default: 5 });
      expect(model.draftPreview).toBeUndefined();
    }
    for (const id of ATLAS_KLING_FLASH) {
      const model = findModel('atlas', id)!;
      expect(model.sizes).toEqual([{ label: '720p', preset: '720p' }]);
      expect(model.duration).toEqual({ type: 'range', min: 3, max: 20, default: 10 });
    }
    expect(findModel('atlas', ATLAS_KLING_FLASH[1])).toMatchObject({ modes: ['image'], aspectRatios: [], maxInputImages: 1 });
    expect(findModel('atlas', KLING_IMAGE)).toMatchObject({ kind: 'image', modes: ['text', 'image'], maxInputImages: 10 });
    expect(modelsFor('atlas', 'image').map((model) => model.id)).toContain(KLING_IMAGE);
  });
});

describe('list prices stored in the catalog', () => {
  it('stores HeyGen at list, double the sale', () => {
    const model = findModel('runware', HEYGEN_VIDEO_MODEL)!;
    expect(model.rate).toEqual({ usdByResolution: { '480p': 0.02, '768p': 0.036, '1080p': 0.10, '2K': 0.10 }, per: 'second' });
    expect(model.referenceRate).toEqual({
      usdByResolution: { '480p': 0.07, '768p': 0.10, '1080p': 0.18, '2K': 0.18 }, per: 'second',
      extraInputImageUsd: 0.04, includedInputImages: 2,
    });
    for (const [tier, usd] of Object.entries(HEYGEN_VIDEO_PROMOTION.rate.usdByResolution!)) {
      expect(usd * 2).toBeCloseTo(model.rate!.usdByResolution![tier], 10);
    }
    for (const [tier, usd] of Object.entries(HEYGEN_VIDEO_PROMOTION.referenceRate!.usdByResolution!)) {
      expect(usd * 2).toBeCloseTo(model.referenceRate!.usdByResolution![tier], 10);
    }
    expect(model.note).not.toMatch(/50% off/);
  });

  it('stores Runware Seedance 2.5 Flash at the published figures, with no sale', () => {
    const model = findModel('runware', RUNWARE_FLASH)!;
    expect(model.rate).toEqual({ usdByResolution: { '480p': 0.0678, '720p': 0.152 }, per: 'second' });
    expect(model.videoEdit?.rate).toEqual({ per: 'second', usdByResolution: { '480p': 0.0833, '720p': 0.187 } });
    expect(modelPromotionAt(RUNWARE_FLASH, HEYGEN_VIDEO_PROMOTION.startsAt)).toBeUndefined();
  });

  it('stores Atlas Kling 4.0 Flash at the calculator price of $0.0857 for every variant with no promotion, because the discount has no end date', () => {
    for (const id of ATLAS_KLING_FLASH) {
      const model = findModel('atlas', id)!;
      expect(model.rate).toEqual({ per: 'second', usd: 0.0857 });
      expect(model.price).toBe('$0.0857 / s');
      expect(modelPromotionAt(id, Date.parse('2026-11-20T00:00:00Z'))).toBeUndefined();
      expect(withModelSale(model, Date.parse('2026-11-20T00:00:00Z'))).toBe(model);
      // 10 s at $0.0857, and 20 s: the estimate scales by the second.
      expect(resolveCatalogRate(model, 10, 1, { size: '720p' }).costUsd).toBeCloseTo(0.857, 8);
      expect(resolveCatalogRate(model, 20, 1, { size: '720p' }).costUsd).toBeCloseTo(1.714, 8);
    }
    // Full Kling 4.0 is in Atlas's Giveback; Flash is not, nor is Kling Image 4.0.
    const onSale = MODEL_PROMOTIONS.flatMap((promotion) => [...promotion.modelIds]);
    for (const id of [...ATLAS_KLING_FLASH, KLING_IMAGE]) expect(onSale).not.toContain(id);
  });

  it('stores Kling Image 4.0 at list and prices the size and reference count sent', () => {
    const model = findModel('atlas', KLING_IMAGE)!;
    const price = (controls: Parameters<typeof resolveCatalogRate>[3], outputs = 1) => resolveCatalogRate(model, undefined, outputs, controls).costUsd;
    expect(price({ size: '2K', inputImages: 0 })).toBeCloseTo(0.063, 8);
    expect(price({ size: '4K', inputImages: 0 })).toBeCloseTo(0.094, 8);
    // Atlas's calculator: one reference at 2K is $0.066 list, three are $0.072.
    expect(price({ size: '2K', inputImages: 1 })).toBeCloseTo(0.066, 8);
    expect(price({ size: '2K', inputImages: 3 })).toBeCloseTo(0.072, 8);
    expect(price({ size: '4K', inputImages: 10 })).toBeCloseTo(0.124, 8);
    expect(price({ size: '8K', inputImages: 0 })).toBeNull();
    expect(price({ size: '2K' })).toBeNull();
    expect(KLING_IMAGE_40_QUOTED_USD['2k']).toBeCloseTo(0.063 * 0.9, 8);
    expect(textOf(providerImageSpecs(model)[0])).toBe('$0.063/img');
    expect(modelPromotionAt(KLING_IMAGE, Date.parse('2026-11-20T00:00:00Z'))).toBeUndefined();
  });
});

describe('HeyGen Video 1.0 sale', () => {
  const model = findModel('runware', HEYGEN_VIDEO_MODEL)!;
  const { startsAt, endsAt } = HEYGEN_VIDEO_PROMOTION;
  const cost = (at: number, seconds: number, controls: Parameters<typeof resolveCatalogRate>[3]) =>
    resolveCatalogRate(withModelSale(model, at), seconds, 1, controls).costUsd;

  it('ends at the instant the page publishes, 2026-11-30 23:00 UTC', () => {
    expect(endsAt).toBe(Date.parse('2026-11-30T23:00:00Z'));
    expect(modelPromotionAt(HEYGEN_VIDEO_MODEL, startsAt - 1)).toBeUndefined();
    expect(modelPromotionAt(HEYGEN_VIDEO_MODEL, startsAt)).toBe(HEYGEN_VIDEO_PROMOTION);
    expect(modelPromotionAt(HEYGEN_VIDEO_MODEL, endsAt - 1)).toBe(HEYGEN_VIDEO_PROMOTION);
    expect(modelPromotionAt(HEYGEN_VIDEO_MODEL, endsAt)).toBeUndefined();
  });

  it('returns the catalog object outside the window and one cached copy inside it', () => {
    expect(withModelSale(model, startsAt - 1)).toBe(model);
    expect(withModelSale(model, endsAt)).toBe(model);
    expect(withModelSale(model, startsAt)).not.toBe(model);
    expect(withModelSale(model, startsAt)).toBe(withModelSale(model, endsAt - 1));
    expect(withModelSale(undefined, startsAt)).toBeUndefined();
  });

  it('halves a text run during the sale and charges list at the boundary', () => {
    const controls = { inputMode: 'text', size: '768p · 16:9', inputImages: 0 };
    expect(cost(endsAt - 1, 10, controls)).toBeCloseTo(0.18, 8);
    expect(cost(endsAt, 10, controls)).toBeCloseTo(0.36, 8);
    expect(cost(endsAt - 1, 30, { ...controls, size: '2K · 9:16' })).toBeCloseTo(1.5, 8);
    expect(cost(endsAt, 30, { ...controls, size: '2K · 9:16' })).toBeCloseTo(3, 8);
    expect(cost(endsAt - 1, 5, { ...controls, inputMode: 'image', size: '480p · 1:1', inputImages: 1 })).toBeCloseTo(0.05, 8);
  });

  it('prices references at their own rate, with the first two images included', () => {
    const controls = { inputMode: 'reference', size: '768p · 16:9' };
    expect(cost(endsAt - 1, 10, { ...controls, inputImages: 2 })).toBeCloseTo(0.5, 8);
    expect(cost(endsAt - 1, 10, { ...controls, inputImages: 5 })).toBeCloseTo(0.5 + 3 * 0.02, 8);
    expect(cost(endsAt, 10, { ...controls, inputImages: 2 })).toBeCloseTo(1, 8);
    expect(cost(endsAt, 10, { ...controls, inputImages: 5 })).toBeCloseTo(1 + 3 * 0.04, 8);
    expect(cost(endsAt, 10, controls)).toBeNull();
  });

  it('shows the sale in the picker, the note and list_models only while it runs', () => {
    expect(providerVideoSpecs(withModelSale(model, startsAt)).map(textOf)).toEqual(['30s', '2K', expect.any(Array), '$0.01/s']);
    expect(providerVideoSpecs(withModelSale(model, endsAt)).map(textOf)[3]).toBe('$0.02/s');
    expect(providerVideoSpecs(withModelSale(model, startsAt), 'reference').map(textOf).filter((_, index) => index !== 2)).toEqual(['15s', '2K', '$0.035/s']);
    expect(providerVideoSpecs(withModelSale(model, endsAt), 'reference').map(textOf)[3]).toBe('$0.07/s');
    expect(withModelSale(model, startsAt).note).toMatch(/50% off through Nov 30/);
    expect(withModelSale(model, endsAt).note).not.toMatch(/50% off/);
    const listed = () => describeModels(['runware']).find((entry) => entry.modelId === HEYGEN_VIDEO_MODEL)?.price;
    vi.spyOn(Date, 'now').mockReturnValue(endsAt - 1);
    expect(listed()).toBe('$0.01 / s @ 480p · $0.018 @ 768p · $0.05 @ 1080p and 2K');
    vi.mocked(Date.now).mockReturnValue(endsAt);
    expect(listed()).toBe('$0.02 / s @ 480p · $0.036 @ 768p · $0.10 @ 1080p and 2K');
  });
});

describe('Atlas Seedance 2.5 Flash sale', () => {
  const { startsAt, endsAt } = ATLAS_SEEDANCE_25_FLASH_PROMOTION;

  it('ends at the instant Atlas publishes, 2026-11-30 15:59 UTC', () => {
    expect(new Date(endsAt).toISOString()).toBe('2026-11-30T15:59:00.000Z');
    for (const id of ATLAS_SEEDANCE_25_FLASH_MODELS) {
      expect(modelPromotionAt(id, startsAt - 1)).toBeUndefined();
      expect(modelPromotionAt(id, endsAt - 1)).toBe(ATLAS_SEEDANCE_25_FLASH_PROMOTION);
      expect(modelPromotionAt(id, endsAt)).toBeUndefined();
    }
    // The full Seedance 2.5 is a different id. Its own offer, Atlas's
    // Giveback, opens on Dec 8, after this window closed.
    expect(modelPromotionAt('bytedance/seedance-2.5/text-to-video', endsAt - 1)).toBeUndefined();
    expect(modelPromotionAt('bytedance/seedance-2.5/text-to-video', endsAt)).toBeUndefined();
  });

  it('is 35% under list, as the calculator quotes', () => {
    const list = findModel('atlas', ATLAS_SEEDANCE_25_FLASH_MODELS[0])!.rate!.usdByResolution!;
    const sale = ATLAS_SEEDANCE_25_FLASH_PROMOTION.rate.usdByResolution!;
    expect(sale['720p'] / list['720p']).toBeCloseTo(0.65, 2);
    expect(sale['480p'] / list['480p']).toBeCloseTo(0.65, 2);
  });

  it.each(ATLAS_SEEDANCE_25_FLASH_MODELS)('estimates %s on sale inside the window and at list after it', (id) => {
    const model = findModel('atlas', id)!;
    const cost = (at: number, size: string) => resolveCatalogRate(withModelSale(model, at), 10, 1, { size, inputImages: 0 }).costUsd;
    expect(cost(endsAt - 1, '720p')).toBeCloseTo(1.589, 8);
    expect(cost(endsAt, '720p')).toBeCloseTo(2.445, 8);
    expect(cost(endsAt - 1, '480p')).toBeCloseTo(0.734, 8);
    expect(cost(endsAt, '480p')).toBeCloseTo(1.13, 8);
    expect(cost(endsAt, '1080p')).toBeNull();
    expect(providerVideoSpecs(withModelSale(model, endsAt - 1)).map(textOf)[3]).toBe('$0.0734/s');
    expect(providerVideoSpecs(withModelSale(model, endsAt)).map(textOf)[3]).toBe('$0.113/s');
  });

  it('prices a saved account job from its submission time, not its finish time', () => {
    const request: CloudJobRequest = {
      provider: 'atlas', modelId: ATLAS_SEEDANCE_25_FLASH_MODELS[0], mediaType: 'video', inputMode: 'text',
      prompt: 'A lighthouse', values: { size: '720p', durationSeconds: 8 }, referenceIds: [],
    };
    const entry = (at: number, pricedAt?: number) => buildAccountSpendEntry({ jobId: 'job', request, result: { sources: [{}] }, at, ...(pricedAt === undefined ? {} : { pricedAt }) });
    expect(entry(endsAt + 60_000, endsAt - 1)?.costUsd).toBeCloseTo(0.1589 * 8, 8);
    expect(entry(endsAt + 60_000, endsAt)?.costUsd).toBeCloseTo(0.2445 * 8, 8);
    expect(entry(endsAt + 60_000)?.costUsd).toBeCloseTo(0.2445 * 8, 8);
  });
});

describe('Atlas’s $1M AI Giveback', () => {
  const GIVEBACK = [
    ATLAS_SEEDANCE_25_GIVEBACK_PROMOTION,
    ATLAS_KLING_40_GIVEBACK_PROMOTION,
    ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION,
    ATLAS_SEEDREAM_55_EDIT_GIVEBACK_PROMOTION,
    ATLAS_NANO_BANANA_3_GIVEBACK_PROMOTION,
    ATLAS_NANO_BANANA_3_EDIT_GIVEBACK_PROMOTION,
    ATLAS_GPT_IMAGE_26_GIVEBACK_PROMOTION,
    ATLAS_GPT_IMAGE_26_EDIT_GIVEBACK_PROMOTION,
  ];
  const { startsAt, endsAt } = ATLAS_SEEDANCE_25_GIVEBACK_PROMOTION;

  it('runs from the day it was read to 23:59 on Dec 31 in UTC+8, Atlas’s usual cutoff', () => {
    for (const promotion of GIVEBACK) {
      expect(MODEL_PROMOTIONS).toContain(promotion);
      expect(new Date(promotion.startsAt).toISOString()).toBe('2026-12-08T00:00:00.000Z');
      expect(new Date(promotion.endsAt).toISOString()).toBe('2026-12-31T15:59:00.000Z');
      for (const id of promotion.modelIds) {
        expect(findModel('atlas', id)).toBeDefined();
        expect(modelPromotionAt(id, startsAt - 1)).toBeUndefined();
        expect(modelPromotionAt(id, startsAt)).toBe(promotion);
        expect(modelPromotionAt(id, endsAt - 1)).toBe(promotion);
        expect(modelPromotionAt(id, endsAt)).toBeUndefined();
      }
    }
  });

  it('covers text, image and reference of Seedance 2.5 and Kling 4.0, and not Kling 4.0 Edit, Flash or Seedance 2.0', () => {
    expect([...ATLAS_SEEDANCE_25_GIVEBACK_PROMOTION.modelIds]).toEqual(['text', 'image', 'reference'].map((mode) => `bytedance/seedance-2.5/${mode}-to-video`));
    expect([...ATLAS_KLING_40_GIVEBACK_PROMOTION.modelIds]).toEqual(['text', 'image', 'reference'].map((mode) => `kwaivgi/kling-v4.0/${mode}-to-video`));
    const inside = startsAt + 1;
    for (const id of ['kwaivgi/kling-v4.0/video-edit', ...ATLAS_KLING_FLASH, ...ATLAS_SEEDANCE_25_FLASH_MODELS]) {
      expect(modelPromotionAt(id, inside)).toBeUndefined();
    }
    const seedance20 = PROVIDER_MODELS.atlas.filter((model) => model.id.startsWith('bytedance/seedance-2.0'));
    expect(seedance20.length).toBeGreaterThan(0);
    for (const model of seedance20) expect(withModelSale(model, inside)).toBe(model);
    expect(findModel('atlas', 'kwaivgi/kling-v4.0/video-edit')!.price).toBe('price unknown');
  });

  // 5 s at each size: list from the calculator's `origin_price`, sale from
  // its `price`, 2026-12-08. Seedance 2.5 is token-metered; the per-second
  // rates are its 5-second figures.
  describe.each(ATLAS_SEEDANCE_25_MODELS)('Seedance 2.5 %s', (id) => {
    const model = findModel('atlas', id)!;
    const cost = (at: number, size: string) => resolveCatalogRate(withModelSale(model, at), 5, 1, { size, inputImages: 0 }).costUsd;

    it.each([
      ['480p', 0.1761, 0.1180],
      ['720p', 0.3811, 0.2553],
      ['1080p', 0.9433, 0.6320],
      ['1440p (upscaled)', 1.1148, 0.7469],
      ['4K (upscaled)', 2.6926, 1.8041],
    ])('prices %s at list before and after the window and on sale inside it', (size, list, sale) => {
      expect(cost(startsAt - 1, size)).toBeCloseTo(list * 5, 8);
      expect(cost(startsAt, size)).toBeCloseTo(sale * 5, 8);
      expect(cost(endsAt - 1, size)).toBeCloseTo(sale * 5, 8);
      expect(cost(endsAt, size)).toBeCloseTo(list * 5, 8);
      expect(cost(Date.parse('2027-01-15T00:00:00Z'), size)).toBeCloseTo(list * 5, 8);
    });

    it('matches the calculator’s live 5-second 720p quote, to the cent', () => {
      expect(cost(startsAt - 1, '720p')).toBeCloseTo(1.905427, 2);
      expect(cost(startsAt, '720p')).toBeCloseTo(1.276636, 2);
    });

    it('shows the sale in the picker, the price and the note only inside the window', () => {
      expect(providerVideoSpecs(withModelSale(model, startsAt)).map(textOf)[3]).toBe('$0.118/s');
      expect(providerVideoSpecs(withModelSale(model, endsAt)).map(textOf)[3]).toBe('$0.1761/s');
      expect(withModelSale(model, startsAt).price).toMatch(/^\$0\.118 \/ s @ 480p/);
      expect(withModelSale(model, startsAt).note).toMatch(/Giveback, 33% off through Dec 31/);
      expect(withModelSale(model, endsAt).note).not.toMatch(/Giveback/);
      expect(withModelSale(model, endsAt)).toBe(model);
    });
  });

  describe.each(ATLAS_KLING_40_MODELS)('Kling 4.0 %s', (id) => {
    const model = findModel('atlas', id)!;
    const cost = (at: number, size: string, seconds = 5) => resolveCatalogRate(withModelSale(model, at), seconds, 1, { size, inputImages: 0 }).costUsd;

    it.each([
      ['720p', 0.2041, 0.1184],
      ['1080p', 0.3055, 0.1772],
      ['1080p upscale', 0.26, 0.1508],
      ['2K upscale', 0.39, 0.2262],
      ['4K upscale', 0.52, 0.3016],
    ])('prices %s at list before and after the window and on sale inside it', (size, list, sale) => {
      expect(cost(startsAt - 1, size)).toBeCloseTo(list * 5, 8);
      expect(cost(startsAt, size)).toBeCloseTo(sale * 5, 8);
      expect(cost(endsAt - 1, size, 10)).toBeCloseTo(sale * 10, 8);
      expect(cost(endsAt, size)).toBeCloseTo(list * 5, 8);
    });

    it('shows the sale in the picker, the price and the note only inside the window', () => {
      expect(providerVideoSpecs(withModelSale(model, startsAt)).map(textOf)[3]).toBe('$0.1184/s');
      expect(providerVideoSpecs(withModelSale(model, endsAt)).map(textOf)[3]).toBe('$0.2041/s');
      expect(withModelSale(model, startsAt).note).toMatch(/Giveback, 42% off through Dec 31/);
      expect(withModelSale(model, endsAt).note ?? '').not.toMatch(/Giveback|30% off|no end date/);
    });
  });

  it('no longer quotes the old Kling 4.0 discount as its list price', () => {
    for (const id of ATLAS_KLING_40_MODELS) {
      const model = findModel('atlas', id)!;
      expect(`${model.price} ${model.note}`).not.toMatch(/0\.14287|0\.21385|30% off|no end date/);
    }
  });

  it('prices a saved Seedance 2.5 or Kling 4.0 account job from its submission time, not its finish time', () => {
    const entry = (modelId: string, size: string, at: number, pricedAt?: number) => buildAccountSpendEntry({
      jobId: 'job',
      request: {
        provider: 'atlas', modelId, mediaType: 'video', inputMode: 'text',
        prompt: 'A lighthouse', values: { size, durationSeconds: 8 }, referenceIds: [],
      },
      result: { sources: [{}] },
      at,
      ...(pricedAt === undefined ? {} : { pricedAt }),
    });
    const after = endsAt + 60_000;
    expect(entry(ATLAS_SEEDANCE_25_MODELS[0], '1080p', after, endsAt - 1)?.costUsd).toBeCloseTo(0.632 * 8, 8);
    expect(entry(ATLAS_SEEDANCE_25_MODELS[0], '1080p', after, endsAt)?.costUsd).toBeCloseTo(0.9433 * 8, 8);
    expect(entry(ATLAS_SEEDANCE_25_MODELS[0], '1080p', after)?.costUsd).toBeCloseTo(0.9433 * 8, 8);
    expect(entry(ATLAS_KLING_40_MODELS[0], '720p', after, startsAt)?.costUsd).toBeCloseTo(0.1184 * 8, 8);
    expect(entry(ATLAS_KLING_40_MODELS[0], '720p', after, startsAt - 1)?.costUsd).toBeCloseTo(0.2041 * 8, 8);
    // A job that finished inside the window with no pricedAt prices at `at`.
    expect(entry(ATLAS_KLING_40_MODELS[0], '720p', startsAt + 1)?.costUsd).toBeCloseTo(0.1184 * 8, 8);
  });

  it('tells an agent the sale price while it runs and list once it ends', () => {
    const listed = () => describeModels(['atlas']).find((entry) => entry.modelId === ATLAS_KLING_40_MODELS[0])!;
    vi.spyOn(Date, 'now').mockReturnValue(endsAt - 1);
    expect(JSON.stringify(listed())).toContain('0.1184');
    vi.mocked(Date.now).mockReturnValue(endsAt);
    expect(JSON.stringify(listed())).not.toContain('0.1184');
    expect(JSON.stringify(listed())).toContain('0.2041');
  });
});

describe('Atlas Giveback on Nano Banana 3 (50%) and GPT Image 2.6 (35%), read 2026-12-15', () => {
  const { startsAt, endsAt } = ATLAS_NANO_BANANA_3_GIVEBACK_PROMOTION;
  const text = findModel('atlas', ATLAS_NANO_BANANA_3_MODEL)!;
  const edit = findModel('atlas', ATLAS_NANO_BANANA_3_EDIT_MODEL)!;
  const cost = (model: typeof text, at: number, size: string, inputImages = 0) =>
    resolveCatalogRate(withModelSale(model, at), undefined, 1, { size, inputMode: inputImages ? 'image' : 'text', inputImages }).costUsd;

  it('shares the Giveback window: 2026-12-08 to the 2026-12-31T15:59Z end instant', () => {
    for (const promotion of [ATLAS_NANO_BANANA_3_GIVEBACK_PROMOTION, ATLAS_NANO_BANANA_3_EDIT_GIVEBACK_PROMOTION, ATLAS_GPT_IMAGE_26_GIVEBACK_PROMOTION, ATLAS_GPT_IMAGE_26_EDIT_GIVEBACK_PROMOTION]) {
      expect(promotion.startsAt).toBe(ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION.startsAt);
      expect(promotion.endsAt).toBe(Date.parse('2026-12-31T15:59:00Z'));
    }
    expect([...ATLAS_NANO_BANANA_3_GIVEBACK_PROMOTION.modelIds]).toEqual(['google/nano-banana-3/text-to-image']);
    expect([...ATLAS_NANO_BANANA_3_EDIT_GIVEBACK_PROMOTION.modelIds]).toEqual(['google/nano-banana-3/edit']);
    expect([...ATLAS_GPT_IMAGE_26_MODELS]).toEqual(['openai/gpt-image-2.6-sunburst/text-to-image', 'openai/gpt-image-2.6-flare/text-to-image']);
    expect([...ATLAS_GPT_IMAGE_26_EDIT_MODELS]).toEqual(['openai/gpt-image-2.6-sunburst/edit', 'openai/gpt-image-2.6-flare/edit']);
    // The window ends at 15:59Z, and the last minute before it is still the sale.
    expect(modelPromotionAt(edit.id, Date.parse('2026-12-31T15:58:59Z'))).toBe(ATLAS_NANO_BANANA_3_EDIT_GIVEBACK_PROMOTION);
    expect(modelPromotionAt(edit.id, Date.parse('2026-12-31T15:59:00Z'))).toBeUndefined();
    // Today, the day it was added, the sale is on.
    expect(modelPromotionAt(text.id, Date.parse('2026-12-15T12:00:00Z'))).toBe(ATLAS_NANO_BANANA_3_GIVEBACK_PROMOTION);
    // P-Image-2's launch sale closes first (2026-12-30T17:00Z), then this one.
    expect(nextPromotionBoundary(Date.parse('2026-12-24T00:00:00Z'))).toBe(Date.parse('2026-12-30T17:00:00Z'));
    expect(nextPromotionBoundary(Date.parse('2026-12-30T17:00:00Z'))).toBe(endsAt);
  });

  it('puts no window on routes the catalog does not list', () => {
    const inside = startsAt + 1;
    for (const id of ['google/nano-banana-3/reference-to-image', 'google/nano-banana-3/upscale', 'openai/gpt-image-2.5-sunburst/text-to-image', 'openai/gpt-image-2.5-flare/edit']) {
      expect(findModel('atlas', id)).toBeUndefined();
      expect(modelPromotionAt(id, inside)).toBeUndefined();
    }
    const onSale = MODEL_PROMOTIONS.flatMap((promotion) => [...promotion.modelIds]);
    for (const id of onSale) expect(PROVIDER_MODELS.atlas.some((model) => model.id === id) || PROVIDER_MODELS.runware.some((model) => model.id === id)).toBe(true);
  });

  it.each([
    ['1K', 0.049, 0.0245],
    ['2K', 0.065, 0.0325],
    ['4K', 0.128, 0.064],
    ['8K', 0.355, 0.1775],
  ])('prices NB3 %s at list outside the window and half inside it', (size, list, sale) => {
    expect(ATLAS_NANO_BANANA_3_LIST_USD[size.toLowerCase() as '1k']).toBe(list);
    for (const model of [text, edit]) {
      expect(cost(model, startsAt - 1, size)).toBeCloseTo(list, 8);
      expect(cost(model, startsAt, size)).toBeCloseTo(sale, 8);
      expect(cost(model, endsAt - 1, size)).toBeCloseTo(sale, 8);
      expect(cost(model, endsAt, size)).toBeCloseTo(list, 8);
    }
  });

  it('bills every NB3 edit input at $0.00168 list and $0.00084 on sale, as the calculator quotes', () => {
    // Calculator, 1K list: one reference $0.05068, three $0.05404.
    expect(cost(edit, endsAt, '1K', 1)).toBeCloseTo(0.05068, 8);
    expect(cost(edit, endsAt, '1K', 3)).toBeCloseTo(0.05404, 8);
    expect(cost(edit, endsAt - 1, '1K', 1)).toBeCloseTo(0.02534, 8);
    expect(cost(edit, endsAt - 1, '1K', 3)).toBeCloseTo(0.02702, 8);
    expect(cost(edit, endsAt - 1, '8K', 14)).toBeCloseTo(0.1775 + 14 * 0.00084, 8);
    // `saleCopy` replaces the rate wholesale, so the edit window carries its own input rate.
    expect(withModelSale(edit, startsAt).rate).toEqual({ usdByResolution: { '1k': 0.0245, '2k': 0.0325, '4k': 0.064, '8k': 0.1775 }, per: 'image', inputImageUsd: 0.00084 });
    expect(withModelSale(text, startsAt).rate?.inputImageUsd).toBeUndefined();
  });

  it('shows the NB3 sale in the picker, the price and the note only inside the window', () => {
    expect(textOf(providerImageSpecs(withModelSale(text, startsAt))[0])).toBe('$0.0245/img');
    expect(textOf(providerImageSpecs(withModelSale(text, endsAt))[0])).toBe('$0.049/img');
    expect(withModelSale(text, startsAt).price).toBe('$0.0245 / image @ 1K · $0.0325 @ 2K · $0.064 @ 4K · $0.1775 @ 8K');
    expect(withModelSale(edit, startsAt).price).toBe('$0.0245 / image @ 1K · $0.0325 @ 2K · $0.064 @ 4K · $0.1775 @ 8K + $0.00084 / input image');
    expect(withModelSale(edit, startsAt).note).toMatch(/Giveback, 50% off through Dec 31.*\$0\.00084 for each input image/);
    expect(withModelSale(edit, endsAt).note).not.toMatch(/Giveback/);
    expect(withModelSale(edit, endsAt)).toBe(edit);
  });

  it('prices a saved NB3 or GPT Image 2.6 account job from its submission time', () => {
    const entry = (modelId: string, values: Record<string, string | number | boolean>, referenceIds: string[], pricedAt: number) => buildAccountSpendEntry({
      jobId: 'job',
      request: { provider: 'atlas', modelId, mediaType: 'image', inputMode: referenceIds.length ? 'image' : 'text', prompt: 'p', values, referenceIds },
      result: { sources: [{}] },
      at: endsAt + 60_000,
      pricedAt,
    });
    expect(entry(ATLAS_NANO_BANANA_3_MODEL, { resolution: '4K' }, [], endsAt - 1)?.costUsd).toBeCloseTo(0.064, 8);
    expect(entry(ATLAS_NANO_BANANA_3_MODEL, { resolution: '4K' }, [], endsAt)?.costUsd).toBeCloseTo(0.128, 8);
    expect(entry(ATLAS_NANO_BANANA_3_EDIT_MODEL, { resolution: '2K' }, ['a', 'b'], endsAt - 1)?.costUsd).toBeCloseTo(0.0325 + 2 * 0.00084, 8);
    expect(entry(ATLAS_GPT_IMAGE_26_EDIT_MODELS[1], {}, ['a', 'b'], endsAt - 1)?.costUsd).toBeCloseTo(0.0315 + 2 * 0.0208, 8);
    expect(entry(ATLAS_GPT_IMAGE_26_EDIT_MODELS[1], {}, ['a', 'b'], endsAt)?.costUsd).toBeCloseTo(0.0485 + 2 * 0.032, 8);
  });

  it('tells an agent the NB3 sale price while it runs and list once it ends', () => {
    const listed = () => describeModels(['atlas']).find((entry) => entry.modelId === ATLAS_NANO_BANANA_3_MODEL)!;
    vi.spyOn(Date, 'now').mockReturnValue(endsAt - 1);
    expect(listed().price).toBe('$0.0245 / image @ 1K · $0.0325 @ 2K · $0.064 @ 4K · $0.1775 @ 8K');
    vi.mocked(Date.now).mockReturnValue(endsAt);
    expect(listed().price).toBe('$0.049 / image @ 1K · $0.065 @ 2K · $0.128 @ 4K · $0.355 @ 8K');
  });
});

describe('withModelSale and the older Kling VIDEO 4.0 Flash sale', () => {
  it('still applies the Runware Kling window that closed on Nov 11', () => {
    const model = findModel('runware', KLING_4_FLASH_MODEL)!;
    expect(withModelSale(model, KLING_4_FLASH_PROMOTION.endsAt - 1).rate).toEqual({ per: 'second', usd: 0.0799 });
    expect(withModelSale(model, KLING_4_FLASH_PROMOTION.endsAt)).toBe(model);
  });

  it('gives no model two offers at once', () => {
    // A model may have phases in a row (FLUX 3.1 Video: 50%, then 25%), but
    // never two windows open at the same instant: one may end where the next starts.
    for (const [index, a] of MODEL_PROMOTIONS.entries()) {
      for (const b of MODEL_PROMOTIONS.slice(index + 1)) {
        if (!a.modelIds.some((id) => b.modelIds.includes(id))) continue;
        expect(a.endsAt <= b.startsAt || b.endsAt <= a.startsAt, `${a.note} / ${b.note}`).toBe(true);
      }
    }
    const ids = MODEL_PROMOTIONS.flatMap((promotion) => promotion.modelIds);
    expect(ids).not.toContain(KLING_4_FLASH_MODEL);
    for (const promotion of MODEL_PROMOTIONS) expect(promotion.endsAt).toBeGreaterThan(promotion.startsAt);
  });
});
