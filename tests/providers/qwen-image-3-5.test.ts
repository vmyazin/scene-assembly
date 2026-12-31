// tests/providers/qwen-image-3-5.test.ts
/**
 * Qwen-Image-3.5 (Alibaba) on Runware (`alibaba:qwen-image@3.5`), read
 * 2026-12-31 from https://runware.ai/docs/models/alibaba-qwen-image-3-5 and
 * its schema.json. Every Runware call here is a mocked fetch; nothing is
 * generated or billed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/generate/route';
import type { CloudJobRequest } from '@/lib/account/contracts';
import { describeModels } from '@/lib/account/model-schema';
import { DEFAULT_MODELS, PROVIDER_MODELS, QWEN_IMAGE_35_MODEL, findModel, imageSizesForQuality } from '@/lib/providers/catalog';
import { modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import { RUNWARE_QWEN_IMAGE_35_DIMENSIONS, imageDimensions, runwareDimensionTable } from '@/lib/providers/output-size';
import {
  QWEN_IMAGE_35_1K_MAX_PIXELS,
  QWEN_IMAGE_35_LIST_USD,
  qwenImage35DimensionsError,
  qwenImage35PriceTier,
  qwenImage35SettingsError,
} from '@/lib/providers/qwen-image-3-5';
import { runwareCreateImage, runwareGenerateImage } from '@/lib/providers/runware';
import type { ImageRequest } from '@/lib/providers/types';
import { catalogRateFigure } from '@/lib/spend/account';
import { routePrice } from '@/lib/spend/estimate';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const MODEL = 'alibaba:qwen-image@3.5';
const model = findModel('runware', MODEL)!;
const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
const REF = (n: number) => `data:image/png;base64,REF${n}`;

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function mockRunware() {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.jpg', cost: 0.012 }] }) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const sentTask = (fetchMock: ReturnType<typeof vi.fn>) =>
  (JSON.parse(fetchMock.mock.calls[0][1].body as string) as Array<Record<string, unknown>>)[0];

async function task(request: Omit<ImageRequest, 'apiKey' | 'model' | 'prompt'> & { prompt?: string }) {
  const fetchMock = mockRunware();
  await runwareGenerateImage({ apiKey: 'rw-key', model: MODEL, prompt: 'A radish bunch cutout for a grocery catalog', ...request });
  return sentTask(fetchMock);
}

async function refused(request: Omit<ImageRequest, 'apiKey' | 'model' | 'prompt'> & { prompt?: string }) {
  const fetchMock = mockRunware();
  await expect(runwareGenerateImage({ apiKey: 'rw-key', model: MODEL, prompt: 'p', ...request })).rejects.toMatchObject({ status: 400 });
  expect(fetchMock).not.toHaveBeenCalled();
}

describe('Qwen-Image-3.5 in the catalog', () => {
  it('uses the vendor id verbatim: text and up to 10 reference images, 1K and 2K, opaque or transparent', () => {
    expect(QWEN_IMAGE_35_MODEL).toBe(MODEL);
    expect(model).toMatchObject({
      label: 'Qwen-Image-3.5', fileCode: 'qwen-image-3_5', kind: 'image', modes: ['text', 'image'],
      maxInputImages: 10, imageInput: 'reference', maxPromptLength: 7500,
      price: '$0.012 / image @ 1K · $0.024 @ 2K · +$0.008 per input image',
      rate: { per: 'image', usdByResolution: { '1k': 0.012, '2k': 0.024 }, inputImageUsd: 0.008 },
      sizes: [{ label: '1K', preset: '1k' }, { label: '2K', preset: '2k' }],
      backgrounds: [{ label: 'Opaque', value: 'opaque' }, { label: 'Transparent', value: 'transparent' }],
    });
    // Every input image is billed, not "after the first".
    expect(model.rate?.extraInputImageUsd).toBeUndefined();
    expect(model.referenceUses).toMatchObject({ default: 'reference', label: 'Use images as' });
    expect(model.referenceUses?.options.map((option) => option.value)).toEqual(['reference', 'consistent']);
    expect(model.qualities).toBeUndefined();
    expect(imageSizesForQuality(model, undefined)?.map((size) => size.label)).toEqual(['1K', '2K']);
    const codes = PROVIDER_MODELS.runware.map((entry) => entry.fileCode);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('is the newest Runware image model, the default does not move, and Qwen-Image-Edit-Plus is untouched', () => {
    expect(PROVIDER_MODELS.runware.filter((entry) => entry.kind === 'image').at(-1)?.id).toBe(MODEL);
    expect(DEFAULT_MODELS.runware.image).toBe('runware:z-image@turbo');
    expect(findModel('runware', 'runware:108@22')).toMatchObject({
      label: 'Qwen-Image-Edit-Plus', fileCode: 'qwen-image-edit-plus', modes: ['image'], maxInputImages: 3, imageInput: 'reference',
    });
  });
});

describe('Qwen-Image-3.5 sizes', () => {
  it('keeps every pair inside the schema bounds, 1K at or under 2,250,000 px and 2K above it', () => {
    for (const [tier, table] of Object.entries(RUNWARE_QWEN_IMAGE_35_DIMENSIONS)) {
      expect(Object.keys(table).sort()).toEqual([...RATIOS].sort());
      for (const [width, height] of Object.values(table)) {
        expect(qwenImage35DimensionsError(width, height), `${tier} ${width}x${height}`).toBeNull();
        expect(qwenImage35PriceTier(width, height), `${tier} ${width}x${height}`).toBe(tier);
        if (tier === '1k') expect(width * height).toBeLessThanOrEqual(QWEN_IMAGE_35_1K_MAX_PIXELS);
        else expect(width * height).toBeGreaterThan(QWEN_IMAGE_35_1K_MAX_PIXELS);
      }
    }
    expect(runwareDimensionTable(MODEL, '2K')).toBe(RUNWARE_QWEN_IMAGE_35_DIMENSIONS['2k']);
    expect(runwareDimensionTable(MODEL)).toBe(RUNWARE_QWEN_IMAGE_35_DIMENSIONS['1k']);
    expect(imageDimensions('runware', MODEL, '16:9', '2K')).toEqual([2560, 1440]);
  });

  it('refuses what the schema refuses: 182–7240 a side, 0.26–6.55 MP, 1:8 to 8:1', () => {
    expect(qwenImage35DimensionsError(181, 2000)).toMatch(/182 to 7240/);
    expect(qwenImage35DimensionsError(7241, 400)).toMatch(/182 to 7240/);
    expect(qwenImage35DimensionsError(1024.5, 1024)).toMatch(/182 to 7240/);
    expect(qwenImage35DimensionsError(511, 512)).toMatch(/262,144 and 6,553,600/);
    expect(qwenImage35DimensionsError(512, 512)).toBeNull();
    expect(qwenImage35DimensionsError(2560, 2560)).toBeNull();
    expect(qwenImage35DimensionsError(2561, 2560)).toMatch(/262,144 and 6,553,600/);
    expect(qwenImage35DimensionsError(2048, 256)).toBeNull();
    expect(qwenImage35DimensionsError(2304, 256)).toMatch(/1:8 and 8:1/);
    expect(qwenImage35DimensionsError(256, 2304)).toMatch(/1:8 and 8:1/);
  });

  it('bills the tier by area at the 2,250,000-pixel line, as the page’s four examples do', () => {
    expect(qwenImage35PriceTier(1500, 1500)).toBe('1k');
    expect(qwenImage35PriceTier(1501, 1500)).toBe('2k');
    // local-editing 1536×1152 ($0.02 with one image), transparent 1536×1536
    // ($0.024), text 2304×1536 ($0.024), reference 1536×2048 ($0.048, 3 images).
    expect(qwenImage35PriceTier(1536, 1152)).toBe('1k');
    expect(qwenImage35PriceTier(1536, 1536)).toBe('2k');
    expect(qwenImage35PriceTier(2304, 1536)).toBe('2k');
    expect(qwenImage35PriceTier(1536, 2048)).toBe('2k');
    const bill = (width: number, height: number, inputs: number) => QWEN_IMAGE_35_LIST_USD[qwenImage35PriceTier(width, height)] + inputs * QWEN_IMAGE_35_LIST_USD.inputImage;
    expect(bill(1536, 1152, 1)).toBeCloseTo(0.02, 10);
    expect(bill(1536, 1536, 0)).toBeCloseTo(0.024, 10);
    expect(bill(2304, 1536, 0)).toBeCloseTo(0.024, 10);
    expect(bill(1536, 2048, 3)).toBeCloseTo(0.048, 10);
  });
});

describe('Qwen-Image-3.5 rules', () => {
  it('refuses a consistent edit without an image or beside a transparent background, and more than 10 images', () => {
    expect(qwenImage35SettingsError({ references: 0 })).toBeNull();
    expect(qwenImage35SettingsError({ references: 0, background: 'transparent' })).toBeNull();
    expect(qwenImage35SettingsError({ references: 2, referenceUse: 'reference', background: 'transparent' })).toBeNull();
    expect(qwenImage35SettingsError({ references: 1, referenceUse: 'consistent', background: 'opaque' })).toBeNull();
    expect(qwenImage35SettingsError({ references: 0, referenceUse: 'consistent' })).toMatch(/Attach one/);
    expect(qwenImage35SettingsError({ references: 1, referenceUse: 'consistent', background: 'transparent' })).toMatch(/Set Background to Opaque/);
    expect(qwenImage35SettingsError({ references: 1, referenceUse: 'precise' })).toMatch(/not a way/);
    expect(qwenImage35SettingsError({ references: 11 })).toMatch(/up to 10/);
  });
});

describe('Qwen-Image-3.5 payload', () => {
  it('sends a text run with the size’s pair and no settings unless a background is chosen', async () => {
    const sent = await task({ aspectRatio: '3:2', resolution: '2K' });
    expect(sent).toMatchObject({ taskType: 'imageInference', model: MODEL, width: 2496, height: 1664, numberResults: 1, includeCost: true });
    expect(sent.inputs).toBeUndefined();
    expect(sent.settings).toBeUndefined();
    expect(sent.outputFormat).toBeUndefined();
    expect(JSON.stringify(sent)).not.toMatch(/promptExtend|thinking|consistentEdit|seed|watermark/);
    expect(await task({})).toMatchObject({ width: 1024, height: 1024 });
    expect(await task({ aspectRatio: '21:9', resolution: '1k' })).toMatchObject({ width: 1568, height: 672 });
  });

  it('sends a transparent background as settings.background with PNG, and opaque as the vendor default', async () => {
    const transparent = await task({ background: 'transparent', resolution: '2K' });
    expect(transparent).toMatchObject({ width: 2048, height: 2048, outputFormat: 'PNG', settings: { background: 'transparent' } });
    const opaque = await task({ background: 'opaque' });
    expect(opaque.settings).toEqual({ background: 'opaque' });
    expect(opaque.outputFormat).toBeUndefined();
    // GPT Image's `auto` is not a Qwen value; it is left off.
    expect((await task({ background: 'auto' })).settings).toBeUndefined();
  });

  it('sends up to 10 images as inputs.referenceImages, always with the pair, and a consistent edit as settings.consistentEdit', async () => {
    const ten = Array.from({ length: 10 }, (_, n) => REF(n));
    const references = await task({ images: ten, imageInput: 'reference', aspectRatio: '4:3' });
    expect(references).toMatchObject({ inputs: { referenceImages: ten }, width: 1152, height: 864 });
    expect((references.inputs as Record<string, unknown>).seedImage).toBeUndefined();
    expect(references.settings).toBeUndefined();
    const consistent = await task({ images: [REF(1)], imageInput: 'reference', referenceUse: 'consistent', aspectRatio: '4:3', background: 'opaque' });
    expect(consistent).toMatchObject({ width: 1152, height: 864, inputs: { referenceImages: [REF(1)] }, settings: { background: 'opaque', consistentEdit: true } });
    const cutout = await task({ images: [REF(1), REF(2)], imageInput: 'reference', referenceUse: 'reference', background: 'transparent', resolution: '2K' });
    expect(cutout).toMatchObject({ outputFormat: 'PNG', settings: { background: 'transparent' } });
    expect((cutout.settings as Record<string, unknown>).consistentEdit).toBeUndefined();
  });

  it('refuses what the schema refuses before anything is sent', async () => {
    await refused({ images: [REF(1)], referenceUse: 'consistent', background: 'transparent' });
    await refused({ referenceUse: 'consistent' });
    await refused({ images: [REF(1)], referenceUse: 'style' });
    await refused({ images: Array.from({ length: 11 }, (_, n) => REF(n)) });
    await refused({ resolution: '4K' });
    await refused({ prompt: 'x'.repeat(7501) });
  });

  it('carries size, shape, background and a consistent edit through the studio route', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.jpg', cost: 0.032 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers({ 'content-type': 'image/jpeg' }), arrayBuffer: async () => new Uint8Array(200).fill(7).buffer });
    vi.stubGlobal('fetch', fetchMock);
    const response = await POST(new Request('http://localhost/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'Paint the bollard safety orange', images: ['AAAA'], config: { aspectRatio: '9:16', imageSize: '2K', background: 'opaque', referenceUse: 'consistent' } }),
    }) as never);
    expect(response.status).toBe(200);
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent).toMatchObject({ model: MODEL, width: 1440, height: 2560, inputs: { referenceImages: ['data:image/png;base64,AAAA'] }, settings: { background: 'opaque', consistentEdit: true } });
  });

  it('submits the same task asynchronously for a background job', async () => {
    const fetchMock = mockRunware();
    await runwareCreateImage({ apiKey: 'rw-key', model: MODEL, prompt: 'p', images: [REF(1)], imageInput: 'reference', resolution: '2K', aspectRatio: '16:9' });
    expect(sentTask(fetchMock)).toMatchObject({ deliveryMethod: 'async', width: 2560, height: 1440, inputs: { referenceImages: [REF(1)] } });
  });
});

describe('Qwen-Image-3.5 pricing', () => {
  it('is $0.012 at 1K and $0.024 at 2K, plus $0.008 for every input image, with no sale', () => {
    const price = (size: string, inputImages: number, inputMode = inputImages ? 'image' : 'text') =>
      resolveCatalogRate(model, undefined, 1, { size, inputMode, inputImages }).costUsd!;
    expect(price('1K', 0)).toBeCloseTo(0.012, 10);
    expect(price('2K', 0)).toBeCloseTo(0.024, 10);
    expect(price('1K', 1)).toBeCloseTo(0.02, 10);
    expect(price('2K', 3)).toBeCloseTo(0.048, 10);
    expect(price('2K', 10)).toBeCloseTo(0.104, 10);
    // A size the model does not publish is never priced at the cheaper tier.
    expect(resolveCatalogRate(model, undefined, 1, { size: '4K', inputImages: 0 }).costUsd).toBeNull();
    expect(modelPromotionAt(MODEL, Date.parse('2026-12-31T12:00:00Z'))).toBeUndefined();
    expect(withModelSale(model, Date.parse('2026-12-31T12:00:00Z'))).toBe(model);
  });

  it('gives the workspace estimate, agent routing and the account ledger the same figure', () => {
    const base: CloudJobRequest & { provider: 'runware' } = { provider: 'runware', modelId: MODEL, mediaType: 'image', inputMode: 'text', prompt: 'p', values: {}, referenceIds: [] };
    // No size named: the first size (1K), which is also what the adapter sends.
    expect(catalogRateFigure(base, 1).costUsd).toBeCloseTo(0.012, 10);
    expect(catalogRateFigure({ ...base, values: { resolution: '2K', background: 'transparent' } }, 1).costUsd).toBeCloseTo(0.024, 10);
    const edit = { ...base, inputMode: 'image' as const, referenceIds: ['a', 'b', 'c'], values: { resolution: '2K', referenceUse: 'consistent' } };
    expect(catalogRateFigure(edit, 1).costUsd).toBeCloseTo(0.048, 10);
    expect(routePrice(edit).usd).toBeCloseTo(0.048, 10);
    // The workspace calls the same resolver with the size label and the image count.
    expect(resolveCatalogRate(model, undefined, 1, { inputMode: 'image', inputImages: 3, size: '2K' }).costUsd).toBeCloseTo(0.048, 10);
  });
});

describe('Qwen-Image-3.5 for agents', () => {
  it('lists the sizes, the backgrounds, up to 10 references and the image use in image mode only', () => {
    const descriptor = describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;
    expect(descriptor).toMatchObject({ label: 'Qwen-Image-3.5', mediaType: 'image', price: '$0.012 / image @ 1K · $0.024 @ 2K · +$0.008 per input image' });
    expect(descriptor.modes.map((mode) => mode.mode)).toEqual(['text', 'image']);
    const [text, image] = descriptor.modes;
    expect(image.references).toEqual({ min: 1, max: 10 });
    for (const mode of [text, image]) {
      expect(mode.fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).toEqual(['1K', '2K']);
      expect(mode.fields.find((field) => field.key === 'background')).toMatchObject({ default: 'opaque' });
      expect(mode.fields.find((field) => field.key === 'background')?.options?.map((option) => option.value)).toEqual(['opaque', 'transparent']);
    }
    expect(text.fields.find((field) => field.key === 'referenceUse')).toBeUndefined();
    expect(image.fields.find((field) => field.key === 'referenceUse')).toMatchObject({ default: 'reference' });
    expect(image.fields.find((field) => field.key === 'referenceUse')?.options?.map((option) => option.value)).toEqual(['reference', 'consistent']);
    expect(image.fields.find((field) => field.key === 'quality')).toBeUndefined();
  });
});
