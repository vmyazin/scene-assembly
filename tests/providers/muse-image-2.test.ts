// tests/providers/muse-image-2.test.ts
/**
 * Muse Image 2 (Meta) on Runware (`meta:muse@image-2`), read 2026-12-21 from
 * https://runware.ai/docs/models/meta-muse-image-2 and its schema.json.
 * Every Runware call here is a mocked fetch; nothing is generated or billed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/generate/route';
import type { CloudJobRequest } from '@/lib/account/contracts';
import { describeModels } from '@/lib/account/model-schema';
import { DEFAULT_MODELS, MUSE_IMAGE_2_MODEL, PROVIDER_MODELS, findModel, imageSizesForQuality, modelsFor, resolveImageQuality } from '@/lib/providers/catalog';
import { modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import { RUNWARE_MUSE_IMAGE_2_DIMENSIONS, imageDimensions, museImage2DimensionsError, runwareDimensionTable } from '@/lib/providers/output-size';
import { runwareCreateImage, runwareGenerateImage } from '@/lib/providers/runware';
import type { ImageRequest } from '@/lib/providers/types';
import { catalogRateFigure } from '@/lib/spend/account';
import { routePrice } from '@/lib/spend/estimate';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const MODEL = 'meta:muse@image-2';
const model = findModel('runware', MODEL)!;
const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
const REF = (n: number) => `data:image/png;base64,REF${n}`;

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function mockRunware() {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.jpg', cost: 0.01 }] }) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const sentTask = (fetchMock: ReturnType<typeof vi.fn>) =>
  (JSON.parse(fetchMock.mock.calls[0][1].body as string) as Array<Record<string, unknown>>)[0];

async function task(request: Omit<ImageRequest, 'apiKey' | 'model' | 'prompt'> & { prompt?: string }) {
  const fetchMock = mockRunware();
  await runwareGenerateImage({ apiKey: 'rw-key', model: MODEL, prompt: 'A fog-signal concert poster', ...request });
  return sentTask(fetchMock);
}

describe('Muse Image 2 in the catalog', () => {
  it('uses the vendor id verbatim: text and up to 10 reference images', () => {
    expect(MUSE_IMAGE_2_MODEL).toBe(MODEL);
    expect(model).toMatchObject({
      label: 'Muse Image 2', fileCode: 'muse-image-2', kind: 'image', modes: ['text', 'image'],
      maxInputImages: 10, imageInput: 'reference', price: '$0.01 / image', rate: { per: 'image', usd: 0.01 },
      sizes: [{ label: '1K', preset: '1k' }, { label: '2K', preset: '2k' }],
    });
    expect(model.note).toMatch(/@Image1/);
    expect(model.backgrounds).toBeUndefined();
    expect(model.referenceUses).toBeUndefined();
  });

  it('comes after the older Runware image models, only Qwen-Image-3.5 (newer) behind it, and the default does not move', () => {
    const images = modelsFor('runware', 'image').map((entry) => entry.id);
    expect(images.at(-2)).toBe(MODEL);
    expect(images.at(-1)).toBe('alibaba:qwen-image@3.5');
    expect(images.filter((entry) => entry === MODEL)).toHaveLength(1);
    expect(DEFAULT_MODELS.runware.image).toBe('runware:z-image@turbo');
    const codes = PROVIDER_MODELS.runware.map((entry) => entry.fileCode);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('offers thinkingLevel as the quality control, High (the vendor default) selected', () => {
    expect(model.qualities).toMatchObject({ default: 'high', field: 'thinkingLevel', label: 'Thinking' });
    expect(model.qualities?.options.map((option) => option.value)).toEqual(['low', 'high']);
    expect(resolveImageQuality(model, undefined)).toBe('high');
    expect(resolveImageQuality(model, 'low')).toBe('low');
    expect(imageSizesForQuality(model, 'low')?.map((size) => size.label)).toEqual(['1K', '2K']);
  });
});

describe('Muse Image 2 sizes', () => {
  it('keeps every pair inside the schema’s edge, area and ratio limits, on the 16-pixel grid', () => {
    for (const [tier, table] of Object.entries(RUNWARE_MUSE_IMAGE_2_DIMENSIONS)) {
      expect(Object.keys(table).sort()).toEqual([...RATIOS].sort());
      for (const [width, height] of Object.values(table)) {
        expect(museImage2DimensionsError(width, height), `${tier} ${width}x${height}`).toBeNull();
        expect(width % 16).toBe(0);
        expect(height % 16).toBe(0);
        const pixels = width * height;
        if (tier === '1k') expect(pixels).toBeLessThan(1_300_000);
        else expect(pixels).toBeGreaterThan(4_000_000);
      }
    }
    expect(runwareDimensionTable(MODEL, '2K')).toBe(RUNWARE_MUSE_IMAGE_2_DIMENSIONS['2k']);
    expect(runwareDimensionTable(MODEL)).toBe(RUNWARE_MUSE_IMAGE_2_DIMENSIONS['1k']);
    expect(imageDimensions('runware', MODEL, '16:9', '2K')).toEqual([2720, 1536]);
  });

  it('refuses what the schema refuses, after rounding each side up to 16', () => {
    expect(museImage2DimensionsError(240, 1200)).toMatch(/241 to 4288/);
    expect(museImage2DimensionsError(4289, 1024)).toMatch(/241 to 4288/);
    expect(museImage2DimensionsError(480, 480)).toMatch(/262,144 and 4,608,000/);
    // 497 × 497 rounds up to 512 × 512 = 262,144, exactly the floor.
    expect(museImage2DimensionsError(497, 497)).toBeNull();
    expect(museImage2DimensionsError(496, 512)).toMatch(/262,144 and 4,608,000/);
    expect(museImage2DimensionsError(2400, 2400)).toMatch(/262,144 and 4,608,000/);
    expect(museImage2DimensionsError(4288, 1000)).toMatch(/1:4 and 4:1/);
    expect(museImage2DimensionsError(2048, 512)).toBeNull();
  });
});

describe('Muse Image 2 payload', () => {
  it('sends a text run with the size’s pair and settings.thinkingLevel, always written', async () => {
    const sent = await task({ aspectRatio: '3:2', resolution: '2K' });
    expect(sent).toMatchObject({ taskType: 'imageInference', model: MODEL, width: 2496, height: 1664, numberResults: 1, includeCost: true, settings: { thinkingLevel: 'high' } });
    expect(sent.inputs).toBeUndefined();
    expect(sent.outputFormat).toBeUndefined();
    expect(JSON.stringify(sent)).not.toMatch(/watermark|advancedFeatures/);
    expect((await task({ quality: 'low' })).settings).toEqual({ thinkingLevel: 'low' });
    expect(await task({ aspectRatio: '21:9' })).toMatchObject({ width: 1568, height: 672 });
  });

  it('sends up to 10 reference images as inputs.referenceImages, never a seed image', async () => {
    const ten = Array.from({ length: 10 }, (_, n) => REF(n));
    const sent = await task({ images: ten, imageInput: 'reference', aspectRatio: '4:3' });
    expect(sent).toMatchObject({ inputs: { referenceImages: ten }, width: 1184, height: 896 });
    expect((sent.inputs as Record<string, unknown>).seedImage).toBeUndefined();
    const eleven = await task({ images: [...ten, REF(10)], imageInput: 'reference' });
    expect((eleven.inputs as { referenceImages: unknown[] }).referenceImages).toHaveLength(10);
  });

  it('carries size, shape and thinking level through the studio route', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.jpg', cost: 0.01 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/jpeg' }), arrayBuffer: async () => new Uint8Array(200).fill(7).buffer });
    vi.stubGlobal('fetch', fetchMock);
    const response = await POST(new Request('http://localhost/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'Put @Image1 on a pier', images: ['AAAA'], config: { aspectRatio: '9:16', imageSize: '2K', quality: 'low' } }),
    }) as never);
    expect(response.status).toBe(200);
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent).toMatchObject({ model: MODEL, width: 1536, height: 2720, inputs: { referenceImages: ['data:image/png;base64,AAAA'] }, settings: { thinkingLevel: 'low' } });
  });

  it('submits the same task asynchronously for a background job', async () => {
    const fetchMock = mockRunware();
    await runwareCreateImage({ apiKey: 'rw-key', model: MODEL, prompt: 'p', images: [REF(1)], imageInput: 'reference' });
    expect(sentTask(fetchMock)).toMatchObject({ deliveryMethod: 'async', settings: { thinkingLevel: 'high' }, inputs: { referenceImages: [REF(1)] } });
  });
});

describe('Muse Image 2 pricing', () => {
  it('is $0.01 an image at every size, thinking level and input, with no sale', () => {
    for (const size of ['1K', '2K']) {
      for (const quality of ['low', 'high']) {
        for (const inputMode of ['text', 'image']) {
          expect(resolveCatalogRate(model, undefined, 1, { size, quality, inputMode, inputImages: inputMode === 'image' ? 10 : 0 }).costUsd).toBe(0.01);
        }
      }
    }
    expect(modelPromotionAt(MODEL, Date.parse('2026-12-21T12:00:00Z'))).toBeUndefined();
    expect(withModelSale(model, Date.parse('2026-12-21T12:00:00Z'))).toBe(model);
  });

  it('gives agent routing and the account ledger the same flat figure', () => {
    const base: CloudJobRequest & { provider: 'runware' } = { provider: 'runware', modelId: MODEL, mediaType: 'image', inputMode: 'text', prompt: 'p', values: {}, referenceIds: [] };
    expect(catalogRateFigure(base, 1).costUsd).toBe(0.01);
    expect(catalogRateFigure({ ...base, values: { resolution: '2K', quality: 'low' } }, 1).costUsd).toBe(0.01);
    expect(catalogRateFigure({ ...base, inputMode: 'image', referenceIds: ['a', 'b'] }, 1).costUsd).toBe(0.01);
    expect(routePrice(base).usd).toBe(0.01);
  });
});

describe('Muse Image 2 for agents', () => {
  it('lists the sizes, the thinking level and up to 10 references', () => {
    const descriptor = describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;
    expect(descriptor).toMatchObject({ label: 'Muse Image 2', mediaType: 'image', price: '$0.01 / image' });
    expect(descriptor.modes.map((mode) => mode.mode)).toEqual(['text', 'image']);
    const image = descriptor.modes.find((mode) => mode.mode === 'image')!;
    expect(image.references).toEqual({ min: 1, max: 10 });
    expect(image.fields.find((field) => field.key === 'resolution')).toMatchObject({ default: '1K' });
    expect(image.fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).toEqual(['1K', '2K']);
    expect(image.fields.find((field) => field.key === 'quality')).toMatchObject({ default: 'high' });
    expect(image.fields.find((field) => field.key === 'quality')?.options?.map((option) => option.value)).toEqual(['low', 'high']);
    expect(image.fields.find((field) => field.key === 'background')).toBeUndefined();
    expect(image.fields.find((field) => field.key === 'referenceUse')).toBeUndefined();
  });
});
