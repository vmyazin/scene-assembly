// tests/providers/p-image-2.test.ts
/**
 * P-Image-2 (Pruna) on Runware (`prunaai:p-image@2`), read 2026-12-17 from
 * https://runware.ai/docs/models/prunaai-p-image-2 and its schema.json.
 * Every Runware call here is a mocked fetch; nothing is generated or billed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/generate/route';
import type { CloudJobRequest } from '@/lib/account/contracts';
import { describeModels } from '@/lib/account/model-schema';
import {
  DEFAULT_MODELS,
  P_IMAGE_2_LIST_USD,
  P_IMAGE_2_MODEL,
  PROVIDER_MODELS,
  findModel,
  imageSizesForQuality,
  modelsFor,
  resolveImageQuality,
} from '@/lib/providers/catalog';
import {
  MODEL_PROMOTIONS,
  P_IMAGE_2_MODEL_ID,
  P_IMAGE_2_PROMOTION,
  modelPromotionAt,
  nextPromotionBoundary,
  withModelSale,
} from '@/lib/providers/model-promotions';
import { RUNWARE_P_IMAGE_2_DIMENSIONS, imageDimensions, runwareDimensionTable } from '@/lib/providers/output-size';
import { pImage2DimensionsError, pImage2PromptError, pImage2SettingsError, pImage2SizeLabels } from '@/lib/providers/p-image-2';
import { runwareCreateImage, runwareGenerateImage } from '@/lib/providers/runware';
import type { ImageRequest } from '@/lib/providers/types';
import { routePrice } from '@/lib/spend/estimate';
import { catalogRateFigure } from '@/lib/spend/account';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const MODEL = 'prunaai:p-image@2';
const model = findModel('runware', MODEL)!;
const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
const REF = (n: number) => `data:image/png;base64,REF${n}`;
const MODES = ['cost', 'speed', 'quality', 'max'] as const;
const TIERS = ['0.5k', '0.75k', '1k', '1.5k', '2k', '2.5k'] as const;
const LABEL: Record<string, string> = { '0.5k': '0.5K', '0.75k': '0.75K', '1k': '1K', '1.5k': '1.5K', '2k': '2K', '2.5k': '2.5K' };

const SALE_START = Date.parse('2026-12-16T00:00:00Z');
const SALE_END = Date.parse('2026-12-30T17:00:00Z');
const DURING = Date.parse('2026-12-20T12:00:00Z');

/** The schema's `saleAmount` beside every rate. */
const SALE_USD: Record<(typeof MODES)[number], Record<(typeof TIERS)[number], number>> = {
  quality: { '0.5k': 0.0025, '0.75k': 0.00325, '1k': 0.004, '1.5k': 0.007, '2k': 0.0125, '2.5k': 0.0175 },
  speed: { '0.5k': 0.0015, '0.75k': 0.00225, '1k': 0.003, '1.5k': 0.0045, '2k': 0.0075, '2.5k': 0.0125 },
  cost: { '0.5k': 0.0005, '0.75k': 0.00075, '1k': 0.0015, '1.5k': 0.003, '2k': 0.006, '2.5k': 0.011 },
  max: { '0.5k': 0.0175, '0.75k': 0.0175, '1k': 0.0175, '1.5k': 0.02, '2k': 0.025, '2.5k': 0.03 },
};

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function mockRunware() {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.png', cost: 0.004 }] }) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The task Runware would receive, without sending anything. */
async function task(request: Omit<ImageRequest, 'apiKey' | 'prompt' | 'model'> & { prompt?: string }) {
  const fetchMock = mockRunware();
  await runwareGenerateImage({ apiKey: 'rw-key', prompt: 'A pipe organ voicer at the bench', model: MODEL, imageInput: 'reference', ...request });
  return (JSON.parse(fetchMock.mock.calls[0][1].body as string) as Array<Record<string, unknown>>)[0];
}

async function refused(request: Omit<ImageRequest, 'apiKey' | 'prompt' | 'model'> & { prompt?: string }) {
  const fetchMock = mockRunware();
  const error = await runwareGenerateImage({ apiKey: 'rw-key', prompt: 'A pipe organ voicer', model: MODEL, ...request }).then(() => null, (caught: Error) => caught);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(error).not.toBeNull();
  return error!.message;
}

describe('P-Image-2 in the catalog', () => {
  it('uses the vendor id verbatim and offers text plus an image mode', () => {
    expect(P_IMAGE_2_MODEL).toBe(MODEL);
    expect(P_IMAGE_2_MODEL_ID).toBe(MODEL);
    expect(model).toMatchObject({
      label: 'P-Image-2', fileCode: 'p-image-2', kind: 'image', modes: ['text', 'image'],
      imageInput: 'reference', maxInputImages: 10, maxPromptLength: 3000,
    });
    expect(model.sizes?.map((size) => size.label)).toEqual(['1K', '0.5K', '0.75K', '1.5K', '2K', '2.5K']);
  });

  it('comes after the older Runware image models, only Muse Image 2 and Qwen-Image-3.5 (newer) behind it, and the default does not move', () => {
    const images = modelsFor('runware', 'image').map((entry) => entry.id);
    expect(images.at(-3)).toBe(MODEL);
    expect(images.at(-2)).toBe('meta:muse@image-2');
    expect(images.at(-1)).toBe('alibaba:qwen-image@3.5');
    expect(DEFAULT_MODELS.runware.image).toBe('runware:z-image@turbo');
  });

  it('offers all four modes as settings.mode, Quality the default', () => {
    expect(model.qualities).toMatchObject({ default: 'quality', field: 'mode', label: 'Mode' });
    expect(model.qualities?.options.map((option) => option.value)).toEqual(['cost', 'speed', 'quality', 'max']);
    expect(resolveImageQuality(model)).toBe('quality');
    expect(resolveImageQuality(model, 'cost')).toBe('cost');
    expect(resolveImageQuality(model, 'fast')).toBe('quality');
  });

  it('offers an auto or transparent background and three uses for an attached image', () => {
    expect(model.backgrounds?.map((option) => option.value)).toEqual(['auto', 'transparent']);
    expect(model.referenceUses).toMatchObject({ default: 'reference', label: 'Use images as' });
    expect(model.referenceUses?.options.map((option) => option.value)).toEqual(['reference', 'precise', 'style']);
  });
});

describe('P-Image-2 sizes', () => {
  it('keeps every pair on the 32-pixel grid, 256–3584 px, under 4,403,200 pixels, inside its tier on both MP readings', () => {
    const MB = 1 << 20;
    const bands: Record<string, [number, number]> = {
      '0.5k': [0, 300_000], '0.75k': [0.3 * MB, 600_000], '1k': [0.6 * MB, 1_200_000], '1.5k': [1.2 * MB, 2_400_000], '2k': [2.4 * MB, 4_403_200],
    };
    expect(Object.keys(RUNWARE_P_IMAGE_2_DIMENSIONS)).toEqual(Object.keys(bands));
    for (const [tier, [low, high]] of Object.entries(bands)) {
      expect(Object.keys(RUNWARE_P_IMAGE_2_DIMENSIONS[tier]).sort()).toEqual([...RATIOS].sort());
      for (const ratio of RATIOS) {
        const [width, height] = RUNWARE_P_IMAGE_2_DIMENSIONS[tier][ratio];
        expect(pImage2DimensionsError(width, height), `${tier} ${ratio}`).toBeNull();
        expect(width * height, `${tier} ${ratio}`).toBeGreaterThan(low);
        expect(width * height, `${tier} ${ratio}`).toBeLessThanOrEqual(high);
        const [a, b] = ratio.split(':').map(Number);
        expect(Math.abs(width / height / (a / b) - 1), `${tier} ${ratio}`).toBeLessThan(0.03);
      }
    }
    // The page's own billed examples.
    expect(RUNWARE_P_IMAGE_2_DIMENSIONS['1k']['1:1']).toEqual([1024, 1024]);
    expect(RUNWARE_P_IMAGE_2_DIMENSIONS['1.5k']['3:2']).toEqual([1536, 1024]);
    expect(runwareDimensionTable(MODEL, '2K')).toBe(RUNWARE_P_IMAGE_2_DIMENSIONS['2k']);
    expect(runwareDimensionTable(MODEL, undefined)).toBe(RUNWARE_P_IMAGE_2_DIMENSIONS['1k']);
    expect(imageDimensions('runware', MODEL, '16:9', '0.75K')).toEqual([960, 544]);
  });

  it('refuses a pair off the grid, outside 256–3584, or over the area cap', () => {
    expect(pImage2DimensionsError(256, 3584)).toBeNull();
    expect(pImage2DimensionsError(224, 1024)).toMatch(/256–3584/);
    expect(pImage2DimensionsError(1024, 3616)).toMatch(/256–3584/);
    expect(pImage2DimensionsError(1000, 1024)).toMatch(/32-pixel grid/);
    expect(pImage2DimensionsError(2112, 2112)).toMatch(/4,403,200/);
    expect(pImage2DimensionsError(2080, 2112)).toBeNull();
  });

  it('lists the sizes each run can send', () => {
    const labels = (run: Parameters<typeof imageSizesForQuality>[2]) => imageSizesForQuality(model, 'quality', run)?.map((size) => size.label);
    expect(labels({ references: 0 })).toEqual(['1K', '0.5K', '0.75K', '1.5K', '2K']);
    expect(labels(undefined)).toEqual(['1K', '0.5K', '0.75K', '1.5K', '2K']);
    expect(labels({ references: 1 })).toEqual(['1K', '1.5K', '2K', '2.5K']);
    expect(labels({ references: 1, referenceUse: 'style' })).toEqual(['1K', '1.5K', '2K']);
    expect(labels({ references: 2, background: 'transparent' })).toEqual(['1K', '1.5K', '2K']);
    expect(pImage2SizeLabels({ kind: 'precise' })).toEqual([]);
    // Other models are untouched by the run argument.
    const flux = findModel('runware', 'bfl:flux@3.1-image')!;
    expect(imageSizesForQuality(flux, 'quality', { references: 1, background: 'transparent' })).toBe(flux.sizes);
  });
});

describe('P-Image-2 text-to-image payload', () => {
  it('sends the pair for the size and shape, settings.mode, and nothing it was not asked for', async () => {
    const sent = await task({});
    expect(sent).toMatchObject({ taskType: 'imageInference', model: MODEL, width: 1024, height: 1024, numberResults: 1, includeCost: true, settings: { mode: 'quality' } });
    expect(sent.resolution).toBeUndefined();
    expect(sent.inputs).toBeUndefined();
    expect(sent.outputFormat).toBeUndefined();
    expect(JSON.stringify(sent)).not.toMatch(/promptUpsampling|creativity|precision|seed|safetyFilter|copyrightFilter/);
    expect(await task({ resolution: '1.5K', aspectRatio: '3:2' })).toMatchObject({ width: 1536, height: 1024 });
    expect(await task({ resolution: '0.5k', aspectRatio: '21:9' })).toMatchObject({ width: 736, height: 320 });
    expect(await task({ resolution: '2K', aspectRatio: '9:16' })).toMatchObject({ width: 1536, height: 2720 });
  });

  it('writes every mode as settings.mode, and never promptUpsampling (refused beside cost)', async () => {
    for (const mode of MODES) {
      const sent = await task({ quality: mode, resolution: '0.75K' });
      expect(sent.settings).toEqual({ mode });
    }
    expect((await task({ quality: 'medium' })).settings).toEqual({ mode: 'quality' });
  });

  it('refuses 2.5K without an image, and a size it does not publish', async () => {
    expect(await refused({ resolution: '2.5K' })).toMatch(/upscale of a reference run/);
    expect(await refused({ resolution: '4K' })).toMatch(/does not render 4K/);
  });

  it('holds the prompt to 3,000 characters, each non-ASCII one counting three', async () => {
    expect(pImage2PromptError('a'.repeat(3000))).toBeNull();
    expect(pImage2PromptError('a'.repeat(3001))).toMatch(/3,000/);
    expect(pImage2PromptError('é'.repeat(1000))).toBeNull();
    expect(pImage2PromptError('é'.repeat(1001))).toMatch(/non-ASCII/);
    expect(pImage2PromptError(`${'a'.repeat(1500)}${'ж'.repeat(501)}`)).toMatch(/non-ASCII/);
    expect(pImage2PromptError(`${'a'.repeat(1500)}${'ж'.repeat(500)}`)).toBeNull();
    expect(await refused({ prompt: '漢'.repeat(1200) })).toMatch(/non-ASCII/);
  });
});

describe('P-Image-2 transparent background', () => {
  it('sends settings.background and forces PNG output', async () => {
    const sent = await task({ background: 'transparent', quality: 'cost', resolution: '1K' });
    expect(sent).toMatchObject({ outputFormat: 'PNG', settings: { mode: 'cost', background: 'transparent' }, width: 1024, height: 1024 });
    const auto = await task({ background: 'auto' });
    expect(auto.outputFormat).toBeUndefined();
    expect((auto.settings as Record<string, unknown>).background).toBeUndefined();
    // An opaque background is not one this model publishes, so it is not sent.
    expect((await task({ background: 'opaque' })).outputFormat).toBeUndefined();
  });

  it('refuses Max mode and the 2.5K preset', async () => {
    expect(await refused({ background: 'transparent', quality: 'max' })).toMatch(/not Max/);
    expect(await refused({ background: 'transparent', images: [REF(1)], resolution: '2.5K' })).toMatch(/stops at 2K/);
    const sent = await task({ background: 'transparent', images: [REF(1)], resolution: '2K' });
    expect(sent).toMatchObject({ resolution: '2K', outputFormat: 'PNG' });
  });
});

describe('P-Image-2 reference images', () => {
  it('sends 1–10 references with the resolution preset and no pair', async () => {
    const ten = Array.from({ length: 10 }, (_, index) => REF(index));
    const sent = await task({ images: ten, resolution: '2.5K', quality: 'speed' });
    expect(sent).toMatchObject({ inputs: { referenceImages: ten }, resolution: '2.5K', settings: { mode: 'speed' } });
    expect(sent.width).toBeUndefined();
    expect(sent.height).toBeUndefined();
    expect(await task({ images: [REF(1)], referenceUse: 'reference' })).toMatchObject({ resolution: '1K' });
    expect(await refused({ images: [...ten, REF(11)] })).toMatch(/up to 10/);
  });

  it('refuses the text-only 0.5K and 0.75K tiers with an image', async () => {
    expect(await refused({ images: [REF(1)], resolution: '0.5K' })).toMatch(/text-to-image size/);
    expect(await refused({ images: [REF(1)], resolution: '0.75K' })).toMatch(/text-to-image size/);
  });

  it('refuses a use it does not know', async () => {
    expect(await refused({ images: [REF(1)], referenceUse: 'inpaint' })).toMatch(/not a way P-Image-2 uses an image/);
  });
});

describe('P-Image-2 precise edit and mask', () => {
  it('sends one reference with settings.precision high and no size at all', async () => {
    const sent = await task({ images: [REF(1)], referenceUse: 'precise', resolution: '2K', aspectRatio: '16:9' });
    expect(sent).toMatchObject({ inputs: { referenceImages: [REF(1)] }, settings: { mode: 'quality', precision: 'high' } });
    expect(sent.width).toBeUndefined();
    expect(sent.height).toBeUndefined();
    expect(sent.resolution).toBeUndefined();
  });

  it('refuses another mode, a transparent background, or more than one image', async () => {
    for (const mode of ['cost', 'speed', 'max']) {
      expect(await refused({ images: [REF(1)], referenceUse: 'precise', quality: mode })).toMatch(/Quality mode only/);
    }
    expect(await refused({ images: [REF(1)], referenceUse: 'precise', background: 'transparent' })).toMatch(/Background to Auto/);
    expect(await refused({ images: [REF(1), REF(2)], referenceUse: 'precise' })).toMatch(/exactly one image/);
  });

  it('carries a mask only beside a precise edit', async () => {
    const sent = await task({ images: [REF(1)], referenceUse: 'precise', maskImage: 'data:image/png;base64,MASK' });
    expect(sent).toMatchObject({ inputs: { referenceImages: [REF(1)], maskImage: 'data:image/png;base64,MASK' }, settings: { precision: 'high', mode: 'quality' } });
    expect(await refused({ images: [REF(1)], maskImage: 'data:image/png;base64,MASK' })).toMatch(/precise edit/);
    expect(await refused({ maskImage: 'data:image/png;base64,MASK' })).toMatch(/precise edit/);
  });
});

describe('P-Image-2 style image', () => {
  it('sends the one image as inputs.styleImage, never beside referenceImages, with the size’s pair', async () => {
    const sent = await task({ images: [REF(1)], referenceUse: 'style', resolution: '1.5K', aspectRatio: '4:3', quality: 'cost' });
    expect(sent).toMatchObject({ inputs: { styleImage: REF(1) }, width: 1664, height: 1248, settings: { mode: 'cost' } });
    expect((sent.inputs as Record<string, unknown>).referenceImages).toBeUndefined();
    expect(sent.resolution).toBeUndefined();
  });

  it('refuses Max, a second image, and the sizes a pair cannot reach', async () => {
    expect(await refused({ images: [REF(1)], referenceUse: 'style', quality: 'max' })).toMatch(/not Max/);
    expect(await refused({ images: [REF(1), REF(2)], referenceUse: 'style' })).toMatch(/exactly one image/);
    expect(await refused({ images: [REF(1)], referenceUse: 'style', resolution: '2.5K' })).toMatch(/2.5K/);
    expect(await refused({ images: [REF(1)], referenceUse: 'style', resolution: '0.5K' })).toMatch(/text-to-image size/);
  });

  it('names one reason for each combination the vendor refuses', () => {
    expect(pImage2SettingsError({ references: 0 })).toBeNull();
    expect(pImage2SettingsError({ references: 1, referenceUse: 'style', quality: 'speed', background: 'transparent', size: '2K' })).toBeNull();
    expect(pImage2SettingsError({ references: 1, referenceUse: 'precise', quality: 'quality', background: 'auto' })).toBeNull();
    expect(pImage2SettingsError({ references: 0, quality: 'max', background: 'transparent' })).toMatch(/not Max/);
  });
});

describe('P-Image-2 through the studio route', () => {
  it('carries mode, size, shape, background and image use to the adapter', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.png', cost: 0.0015 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png' }), arrayBuffer: async () => new Uint8Array(200).fill(7).buffer });
    vi.stubGlobal('fetch', fetchMock);
    const response = await POST(new Request('http://localhost/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'A cut-out of a foghorn', config: { aspectRatio: '16:9', imageSize: '2K', quality: 'cost', background: 'transparent', referenceUse: 'precise' } }),
    }) as never);
    expect(response.status).toBe(200);
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    // No image attached, so the use is not sent and this is a text run.
    expect(sent).toMatchObject({ model: MODEL, width: 2720, height: 1536, outputFormat: 'PNG', settings: { mode: 'cost', background: 'transparent' } });
    expect(sent.settings.precision).toBeUndefined();
  });

  it('sends the style image from the browser route', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.png', cost: 0.007 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/jpeg' }), arrayBuffer: async () => new Uint8Array(200).fill(7).buffer });
    vi.stubGlobal('fetch', fetchMock);
    const response = await POST(new Request('http://localhost/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'A tidal lock', images: ['AAAA'], config: { aspectRatio: '4:3', imageSize: '1K', referenceUse: 'style' } }),
    }) as never);
    expect(response.status).toBe(200);
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent).toMatchObject({ inputs: { styleImage: 'data:image/png;base64,AAAA' }, width: 1184, height: 896, settings: { mode: 'quality' } });
  });

  it('answers 400 with the reason for a combination the vendor refuses', async () => {
    const fetchMock = mockRunware();
    const response = await POST(new Request('http://localhost/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'A bell', config: { quality: 'max', background: 'transparent' } }),
    }) as never);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/not Max/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('submits the same task asynchronously for a background job', async () => {
    const fetchMock = mockRunware();
    await runwareCreateImage({ apiKey: 'rw-key', model: MODEL, prompt: 'p', images: [REF(1)], referenceUse: 'precise' });
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent).toMatchObject({ deliveryMethod: 'async', settings: { precision: 'high', mode: 'quality' } });
  });
});

describe('P-Image-2 pricing: list in the catalog, 50% off until 2026-12-30T17:00:00Z', () => {
  it('stores the list prices and a window ending at the schema’s instant', () => {
    expect(P_IMAGE_2_LIST_USD.quality['1k']).toBe(0.008);
    expect(model.rate?.usdByQuality).toEqual(P_IMAGE_2_LIST_USD);
    expect(model.rate?.usdByResolution).toEqual(P_IMAGE_2_LIST_USD.quality);
    expect(MODEL_PROMOTIONS).toContain(P_IMAGE_2_PROMOTION);
    expect(P_IMAGE_2_PROMOTION).toMatchObject({ modelIds: [MODEL], startsAt: SALE_START, endsAt: SALE_END });
    expect(P_IMAGE_2_PROMOTION.rate.usdByQuality).toEqual(SALE_USD);
    for (const mode of MODES) for (const tier of TIERS) expect(SALE_USD[mode][tier]).toBeCloseTo(P_IMAGE_2_LIST_USD[mode][tier] / 2, 10);
  });

  it('prices every mode and tier at the sale inside the window and at list outside it', () => {
    for (const mode of MODES) for (const tier of TIERS) {
      const size = LABEL[tier];
      const at = (instant: number) => resolveCatalogRate(withModelSale(model, instant), undefined, 1, { quality: mode, size, inputMode: 'text' }).costUsd;
      expect(at(DURING), `${mode} ${tier}`).toBe(SALE_USD[mode][tier]);
      expect(at(SALE_START), `${mode} ${tier} start`).toBe(SALE_USD[mode][tier]);
      expect(at(SALE_END - 1), `${mode} ${tier} last ms`).toBe(SALE_USD[mode][tier]);
      expect(at(SALE_END), `${mode} ${tier} end`).toBe(P_IMAGE_2_LIST_USD[mode][tier]);
      expect(at(SALE_START - 1), `${mode} ${tier} before`).toBe(P_IMAGE_2_LIST_USD[mode][tier]);
    }
  });

  it('prices the default (Quality, 1K) at $0.004 during the sale and $0.008 after', () => {
    expect(resolveCatalogRate(withModelSale(model, DURING), undefined, 1, { size: '1K' }).costUsd).toBe(0.004);
    expect(resolveCatalogRate(withModelSale(model, SALE_END), undefined, 1, { size: '1K' }).costUsd).toBe(0.008);
    expect(withModelSale(model, DURING).price).toMatch(/^\$0\.004 \/ image @ quality 1K/);
    expect(withModelSale(model, DURING).note).toMatch(/50% off through Dec 30/);
    expect(withModelSale(model, SALE_END)).toBe(model);
    expect(modelPromotionAt(MODEL, SALE_END)).toBeUndefined();
    expect(nextPromotionBoundary(SALE_END - 1)).toBe(SALE_END);
  });

  it('prices a precise edit from the image’s pixels, unmeasured at the dearest tier it can reach', () => {
    const sale = withModelSale(model, DURING);
    const precise = (outputPixels?: number) => resolveCatalogRate(sale, undefined, 1, { inputMode: 'image', ...(outputPixels ? { outputPixels } : {}) }).costUsd;
    expect(precise(1024 * 1024)).toBe(0.004);
    expect(precise(1_500_000)).toBe(0.007);
    expect(precise(4_000_000)).toBe(0.0125);
    expect(precise()).toBe(0.0125);
    expect(resolveCatalogRate(model, undefined, 1, { inputMode: 'image', outputPixels: 1024 * 1024 }).costUsd).toBe(0.008);
  });

  it('gives agent routing the sale-aware list price for the mode and size it will send', () => {
    const base: CloudJobRequest = { provider: 'runware', modelId: MODEL, mediaType: 'image', inputMode: 'text', prompt: 'p', values: {}, referenceIds: [] };
    expect(catalogRateFigure({ ...base, provider: 'runware' }, 1, DURING).costUsd).toBe(0.004);
    expect(catalogRateFigure({ ...base, provider: 'runware', values: { quality: 'cost', resolution: '0.5K' } }, 1, DURING).costUsd).toBe(0.0005);
    expect(catalogRateFigure({ ...base, provider: 'runware', values: { quality: 'max', resolution: '2K' } }, 1, SALE_END).costUsd).toBe(0.05);
    const precise = { ...base, provider: 'runware' as const, inputMode: 'image' as const, referenceIds: ['a'], values: { referenceUse: 'precise', resolution: '1K' } };
    expect(catalogRateFigure(precise, 1, DURING).costUsd).toBe(0.0125);
    const route = routePrice({ ...base, values: { quality: 'cost' } }, DURING);
    // Runware reports its price after the run, so the budget waits; the route ranks on list.
    expect(route).toMatchObject({ usd: 0.0015, basis: 'list' });
    expect(route.budget.costUsd).toBeNull();
  });

  it('is the cheapest priced image route in the app during the sale: Cost at 1K, and Quality at 1K below all but FLUX.1 [schnell]', () => {
    const at = (entry: (typeof PROVIDER_MODELS)['runware'][number], quality?: string) => {
      const sale = withModelSale(entry, DURING);
      const named = quality ?? sale.qualities?.default;
      return resolveCatalogRate(sale, undefined, 1, { inputMode: 'text', inputImages: 0, ...(sale.sizes?.[0] ? { size: sale.sizes[0].label } : {}), ...(named ? { quality: named } : {}) }).costUsd;
    };
    const others = Object.values(PROVIDER_MODELS).flat()
      .filter((entry) => entry.kind === 'image' && entry.modes.includes('text') && !entry.deprecated && entry.id !== MODEL)
      .map((entry) => ({ id: entry.id, usd: at(entry) }))
      .filter((entry): entry is { id: string; usd: number } => entry.usd !== null);
    expect(others.length).toBeGreaterThan(10);
    expect(at(model, 'cost')).toBe(0.0015);
    expect(others.every((entry) => entry.usd > 0.0015)).toBe(true);
    // Quality, the default, undercuts every priced route except Atlas's
    // FLUX.1 [schnell] draft model ($0.003).
    expect(at(model)).toBe(0.004);
    expect(others.filter((entry) => entry.usd < 0.004).map((entry) => entry.id)).toEqual(['black-forest-labs/flux-schnell']);
  });
});

describe('P-Image-2 for agents', () => {
  it('lists its mode, background, sizes per mode and image use, at the price in force', () => {
    vi.useFakeTimers();
    vi.setSystemTime(DURING);
    const descriptor = describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;
    expect(descriptor).toMatchObject({ label: 'P-Image-2', mediaType: 'image' });
    expect(descriptor.price).toMatch(/^\$0\.004 \/ image @ quality 1K/);
    const text = descriptor.modes.find((mode) => mode.mode === 'text')!;
    const image = descriptor.modes.find((mode) => mode.mode === 'image')!;
    const options = (mode: typeof text, key: string) => mode.fields.find((field) => field.key === key)?.options?.map((option) => option.value);
    expect(options(text, 'resolution')).toEqual(['1K', '0.5K', '0.75K', '1.5K', '2K']);
    expect(options(image, 'resolution')).toEqual(['1K', '1.5K', '2K', '2.5K']);
    expect(options(text, 'quality')).toEqual(['cost', 'speed', 'quality', 'max']);
    expect(options(text, 'background')).toEqual(['auto', 'transparent']);
    expect(options(text, 'referenceUse')).toBeUndefined();
    expect(image.fields.find((field) => field.key === 'referenceUse')).toMatchObject({ default: 'reference', options: [{ value: 'reference' }, { value: 'precise' }, { value: 'style' }] });
    expect(image.references).toEqual({ min: 1, max: 10 });
    vi.useRealTimers();
    expect(describeModels(['runware']).find((entry) => entry.modelId === MODEL)?.price).toMatch(/\$0\.00(4|8) \/ image @ quality 1K/);
  });
});
