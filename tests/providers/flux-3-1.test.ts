// tests/providers/flux-3-1.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/generate/route';
import { describeModels } from '@/lib/account/model-schema';
import { providerImageSpecs } from '@/lib/models/listbox-specs';
import { FLUX_31_IMAGE_MODEL, FLUX_31_LIST_USD, findModel, imageSizesForQuality, resolveImageQuality } from '@/lib/providers/catalog';
import {
  FLUX_31_IMAGE_MODEL_ID,
  FLUX_31_IMAGE_PROMOTION,
  MODEL_PROMOTIONS,
  modelPromotionAt,
  nextPromotionBoundary,
  withModelSale,
} from '@/lib/providers/model-promotions';
import { imageDimensions, RUNWARE_FLUX_31_DIMENSIONS, runwareDimensionTable } from '@/lib/providers/output-size';
import { runwareCreateImage, runwareGenerateImage } from '@/lib/providers/runware';
import type { ImageRequest } from '@/lib/providers/types';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
const TIER_CAPS: Record<string, number> = { '1k': 1 << 20, '1.5k': 2 << 20, '2k': 4 << 20, '2.5k': 8 << 20, '3.5k': 12 << 20, '4k': 16 << 20 };
const REFS = Array.from({ length: 11 }, (_, index) => `data:image/png;base64,REF${index}`);

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** The task Runware would receive, without sending anything. */
async function task(request: Omit<ImageRequest, 'apiKey' | 'prompt' | 'model'> & { prompt?: string; model?: string }) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.jpg', cost: 0.03 }] }) });
  vi.stubGlobal('fetch', fetchMock);
  await runwareGenerateImage({ apiKey: 'rw-key', prompt: 'A bell foundry at dawn', model: FLUX_31_IMAGE_MODEL, ...request });
  const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Array<Record<string, unknown>>;
  return sent;
}

const model = findModel('runware', FLUX_31_IMAGE_MODEL)!;
const SALE_END = Date.parse('2026-12-17T16:00:00Z');
const DURING = Date.parse('2026-12-10T12:00:00Z');

describe('FLUX 3.1 Image in the catalog', () => {
  it('uses the vendor id verbatim and lists text plus an edit from references', () => {
    expect(FLUX_31_IMAGE_MODEL).toBe('bfl:flux@3.1-image');
    expect(FLUX_31_IMAGE_MODEL_ID).toBe(FLUX_31_IMAGE_MODEL);
    expect(model).toMatchObject({
      label: 'FLUX 3.1 Image', fileCode: 'flux-3_1-image', kind: 'image', modes: ['text', 'image'],
      imageInput: 'reference', maxInputImages: 10, maxPromptLength: 10_000,
    });
    expect(model.sizes?.map((size) => size.label)).toEqual(['1K', '1.5K', '2K', '2.5K', '3.5K', '4K']);
    expect(model.aspectRatios).toBeUndefined();
  });

  it('offers Fast and Quality, defaulting to the vendor default (quality), sent as settings.mode', () => {
    expect(model.qualities).toMatchObject({ default: 'quality', field: 'mode', label: 'Mode' });
    expect(model.qualities?.options).toEqual([{ label: 'Fast', value: 'fast' }, { label: 'Quality', value: 'quality' }]);
    expect(resolveImageQuality(model)).toBe('quality');
    expect(resolveImageQuality(model, 'fast')).toBe('fast');
    expect(resolveImageQuality(model, 'medium')).toBe('quality');
    expect(imageSizesForQuality(model, 'fast')?.map((size) => size.label)).toEqual(['1K', '1.5K', '2K', '2.5K', '3.5K', '4K']);
  });

  it('stores Runware’s list prices, not the sale', () => {
    expect(FLUX_31_LIST_USD.quality).toEqual({ '1k': 0.03, '1.5k': 0.042, '2k': 0.06, '2.5k': 0.13, '3.5k': 0.203, '4k': 0.28 });
    expect(FLUX_31_LIST_USD.fast).toEqual({ '1k': 0.015, '1.5k': 0.024, '2k': 0.04, '2.5k': 0.066, '3.5k': 0.089, '4k': 0.11 });
    expect(model.rate?.usdByQuality).toEqual(FLUX_31_LIST_USD);
    expect(model.price).toMatch(/^\$0\.03 \/ image @ quality 1K/);
  });

  it('is reachable by agents with the mode and a tier, and says nothing about retirement', () => {
    const descriptor = describeModels(['runware']).find((entry) => entry.modelId === FLUX_31_IMAGE_MODEL)!;
    expect(descriptor.retiresAt).toBeUndefined();
    const fields = descriptor.modes.find((mode) => mode.mode === 'text')!.fields;
    expect(fields.map((field) => field.key)).toEqual(expect.arrayContaining(['aspectRatio', 'resolution', 'quality']));
    expect(descriptor.modes.find((mode) => mode.mode === 'image')!.references.max).toBe(10);
  });
});

describe('FLUX 3.1 Image request building', () => {
  it('writes settings.mode, always, and never settings.quality', async () => {
    expect((await task({ aspectRatio: '1:1' })).settings).toEqual({ mode: 'quality' });
    expect((await task({ aspectRatio: '1:1', quality: 'fast' })).settings).toEqual({ mode: 'fast' });
    // An unlisted value (Ideogram's "medium" carried over) falls back to the default.
    expect((await task({ aspectRatio: '1:1', quality: 'medium' })).settings).toEqual({ mode: 'quality' });
  });

  it('sends the tier’s width and height for text-to-image, and no resolution', async () => {
    const sent = await task({ aspectRatio: '16:9', resolution: '2K', quality: 'fast' });
    expect(sent).toMatchObject({ taskType: 'imageInference', model: FLUX_31_IMAGE_MODEL, width: 2720, height: 1536, numberResults: 1, includeCost: true });
    expect(sent.resolution).toBeUndefined();
    expect(sent.inputs).toBeUndefined();
    const four = await task({ aspectRatio: '1:1', resolution: '4K' });
    expect([four.width, four.height]).toEqual([4096, 4096]);
    // No size named: 1K, the vendor default.
    const bare = await task({ aspectRatio: '1:1' });
    expect([bare.width, bare.height]).toEqual([1024, 1024]);
  });

  it('sends references as inputs.referenceImages with a tier, never seedImage and never width/height beside resolution', async () => {
    const sent = await task({ aspectRatio: '3:2', resolution: '1.5K', images: REFS.slice(0, 3), imageInput: 'reference', quality: 'quality' });
    expect(sent.inputs).toEqual({ referenceImages: REFS.slice(0, 3) });
    expect(sent.resolution).toBe('1.5K');
    expect(sent.width).toBeUndefined();
    expect(sent.height).toBeUndefined();
    expect(sent.settings).toEqual({ mode: 'quality' });
    expect((sent.inputs as Record<string, unknown>).seedImage).toBeUndefined();
    expect((sent.inputs as Record<string, unknown>).maskImage).toBeUndefined();
    expect(sent.settings).not.toHaveProperty('boundingBoxes');
  });

  it('takes up to ten references and drops the rest', async () => {
    const sent = await task({ aspectRatio: '1:1', images: REFS, imageInput: 'reference' });
    expect((sent.inputs as { referenceImages: string[] }).referenceImages).toHaveLength(10);
  });

  it('never writes grounding, safety tolerance or a mask, so nothing unpriced is requested', async () => {
    const sent = await task({ aspectRatio: '1:1', images: REFS.slice(0, 1), imageInput: 'reference' });
    expect(JSON.stringify(sent)).not.toMatch(/grounding|safetyTolerance|maskImage|boundingBoxes/);
  });

  it('submits an async background task with the same body', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    await runwareCreateImage({ apiKey: 'rw-key', model: FLUX_31_IMAGE_MODEL, prompt: 'A sign', aspectRatio: '9:16', resolution: '2.5K', quality: 'fast' });
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent).toMatchObject({ model: FLUX_31_IMAGE_MODEL, width: 2160, height: 3840, deliveryMethod: 'async', settings: { mode: 'fast' } });
  });

  it('carries the mode and tier from the browser route to the adapter', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.jpg', cost: 0.015 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/jpeg' }), arrayBuffer: async () => new Uint8Array(200).fill(7).buffer });
    vi.stubGlobal('fetch', fetchMock);
    const response = await POST(new Request('http://localhost/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'runware', apiKey: 'rw-key', model: FLUX_31_IMAGE_MODEL, prompt: 'A bell', config: { aspectRatio: '4:3', imageSize: '2K', quality: 'fast' } }),
    }) as never);
    expect(response.status).toBe(200);
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent).toMatchObject({ model: FLUX_31_IMAGE_MODEL, width: 2352, height: 1760, settings: { mode: 'fast' } });
  });

  it('does not change the other Runware models', async () => {
    const klein = await task({ model: 'bfl:flux@3-image-klein', aspectRatio: '1:1' });
    expect(klein.settings).toBeUndefined();
    expect(klein.resolution).toBeUndefined();
    const ideogram = await task({ model: 'ideogram:4.6@0', aspectRatio: '1:1', resolution: '2K', quality: 'low' });
    expect(ideogram.settings).toEqual({ quality: 'low' });
  });
});

describe('FLUX 3.1 Image sizes', () => {
  it('has a pair for every ratio at every tier, on a 16-pixel grid, inside the vendor’s bounds and the tier’s nominal pixels', () => {
    expect(Object.keys(RUNWARE_FLUX_31_DIMENSIONS)).toEqual(['1k', '1.5k', '2k', '2.5k', '3.5k', '4k']);
    for (const [tier, table] of Object.entries(RUNWARE_FLUX_31_DIMENSIONS)) {
      expect(Object.keys(table).sort()).toEqual([...RATIOS].sort());
      for (const [ratio, [width, height]] of Object.entries(table)) {
        expect(width % 16, `${tier} ${ratio}`).toBe(0);
        expect(height % 16, `${tier} ${ratio}`).toBe(0);
        expect(width).toBeGreaterThanOrEqual(177);
        expect(height).toBeLessThanOrEqual(11_600);
        expect(width * height).toBeLessThanOrEqual(TIER_CAPS[tier]);
        // Close to half the nominal pixels at least, so a pair is never a smaller tier’s size.
        expect(width * height).toBeGreaterThan(TIER_CAPS[tier] / 2);
        const [a, b] = ratio.split(':').map(Number);
        expect(Math.abs(width / height - a / b) / (a / b)).toBeLessThan(0.005);
        // 0.25–16.82 MP and 1:8 to 8:1.
        expect(width * height).toBeLessThanOrEqual(16_820_000);
      }
    }
  });

  it('uses the sizes the vendor’s own examples bill at 1K', () => {
    expect(RUNWARE_FLUX_31_DIMENSIONS['1k']['1:1']).toEqual([1024, 1024]);
    expect(runwareDimensionTable(FLUX_31_IMAGE_MODEL, '2K')).toBe(RUNWARE_FLUX_31_DIMENSIONS['2k']);
    expect(runwareDimensionTable(FLUX_31_IMAGE_MODEL, undefined)).toBe(RUNWARE_FLUX_31_DIMENSIONS['1k']);
    expect(imageDimensions('runware', FLUX_31_IMAGE_MODEL, '16:9', '4K')).toEqual([5456, 3072]);
  });
});

describe('FLUX 3.1 Image pricing and the launch sale', () => {
  const cost = (at: number, mode: string, size: string, inputMode = 'text', images = 0) =>
    resolveCatalogRate(withModelSale(model, at), undefined, 1, { quality: mode, size, inputMode, inputImages: images }).costUsd;

  it('prices every mode and tier at the sale figures Runware’s page shows while the sale runs', () => {
    expect(cost(DURING, 'fast', '1K')).toBe(0.0075);
    expect(cost(DURING, 'quality', '1K')).toBe(0.015);
    expect(cost(DURING, 'quality', '2K')).toBe(0.03);
    expect(cost(DURING, 'fast', '1.5K')).toBe(0.012);
    expect(cost(DURING, 'quality', '1.5K')).toBe(0.021);
    expect(cost(DURING, 'fast', '2K')).toBe(0.02);
    expect(cost(DURING, 'fast', '2.5K')).toBe(0.033);
    expect(cost(DURING, 'quality', '2.5K')).toBe(0.065);
    expect(cost(DURING, 'fast', '3.5K')).toBe(0.0445);
    expect(cost(DURING, 'quality', '3.5K')).toBe(0.102);
    expect(cost(DURING, 'fast', '4K')).toBe(0.055);
    expect(cost(DURING, 'quality', '4K')).toBe(0.14);
  });

  it('prices every mode and tier at list from the sale’s last instant', () => {
    for (const [mode, table] of Object.entries(FLUX_31_LIST_USD)) {
      for (const [preset, usd] of Object.entries(table)) {
        expect(cost(SALE_END, mode, preset.toUpperCase())).toBe(usd);
      }
    }
    expect(cost(SALE_END, 'quality', '4K')).toBe(0.28);
  });

  it('ends at the instant Runware’s page script carries, to the millisecond', () => {
    expect(FLUX_31_IMAGE_PROMOTION.endsAt).toBe(Date.parse('2026-12-17T16:00:00Z'));
    expect(modelPromotionAt(FLUX_31_IMAGE_MODEL, SALE_END - 1)).toBe(FLUX_31_IMAGE_PROMOTION);
    expect(modelPromotionAt(FLUX_31_IMAGE_MODEL, SALE_END)).toBeUndefined();
    expect(withModelSale(model, SALE_END - 1)).not.toBe(model);
    expect(withModelSale(model, SALE_END)).toBe(model);
    expect(withModelSale(model, FLUX_31_IMAGE_PROMOTION.startsAt - 1)).toBe(model);
    expect(MODEL_PROMOTIONS).toContain(FLUX_31_IMAGE_PROMOTION);
  });

  it('prices an edit from references the same as text, at both ends', () => {
    expect(cost(DURING, 'quality', '1.5K', 'image', 3)).toBe(cost(DURING, 'quality', '1.5K', 'text'));
    expect(cost(SALE_END, 'quality', '1.5K', 'image', 3)).toBe(0.042);
  });

  it('flips with the real clock, with no argument, as the picker and the estimate do', () => {
    vi.useFakeTimers();
    vi.setSystemTime(SALE_END - 1000);
    const live = () => resolveCatalogRate(withModelSale(model), undefined, 1, { quality: 'fast', size: '1K', inputMode: 'text' }).costUsd;
    expect(live()).toBe(0.0075);
    expect(providerImageSpecs(withModelSale(model)).some((cell) => cell.kind === 'text' && cell.value.includes('0.0075'))).toBe(true);
    expect(withModelSale(model).price).toMatch(/^\$0\.015 \/ image @ quality 1K/);
    expect(withModelSale(model).note).toMatch(/50% off through Dec 17/);
    vi.setSystemTime(SALE_END);
    expect(live()).toBe(0.015);
    expect(providerImageSpecs(withModelSale(model)).some((cell) => cell.kind === 'text' && cell.value.includes('0.015'))).toBe(true);
    expect(providerImageSpecs(withModelSale(model)).some((cell) => cell.kind === 'text' && cell.value.includes('0.0075'))).toBe(false);
    expect(withModelSale(model).price).toBe(model.price);
    expect(withModelSale(model).note).not.toMatch(/50% off/);
  });

  it('keeps a job saved during the sale at the sale price after it ends', () => {
    const savedAt = DURING;
    const fig = resolveCatalogRate(withModelSale(model, savedAt), undefined, 1, { quality: 'quality', size: '2K', inputMode: 'text', pricedAt: savedAt });
    expect(fig.costUsd).toBe(0.03);
  });

  it('reports the sale end as the next price boundary, so open tabs redraw', () => {
    // P-Image-2's launch sale opens on Dec 16, before this one closes.
    expect(nextPromotionBoundary(DURING)).toBe(Date.parse('2026-12-16T00:00:00Z'));
    expect(nextPromotionBoundary(Date.parse('2026-12-16T00:00:00Z'))).toBe(SALE_END);
    // FLUX 3.1 Video's launch sale (to Dec 23 16:00 UTC) closes next, then
    // P-Image-2's (Dec 30 17:00 UTC), then Atlas's Giveback (Dec 8 – Dec 31 15:59 UTC).
    expect(nextPromotionBoundary(SALE_END)).toBe(Date.parse('2026-12-23T16:00:00Z'));
    expect(nextPromotionBoundary(Date.parse('2026-12-23T16:00:00Z'))).toBe(Date.parse('2026-12-30T17:00:00Z'));
    expect(nextPromotionBoundary(Date.parse('2026-12-30T17:00:00Z'))).toBe(Date.parse('2026-12-31T15:59:00Z'));
  });

  it('shows the cheapest figure in the picker: the sale’s fast 1K while it runs, list after', () => {
    const from = (at: number) => {
      const cell = providerImageSpecs(withModelSale(model, at)).find((entry) => entry.kind === 'text' && entry.value.startsWith('$'));
      return cell && cell.kind === 'text' ? cell.value : undefined;
    };
    expect(from(DURING)).toBe('$0.0075/img');
    expect(from(SALE_END)).toBe('$0.015/img');
  });
});
