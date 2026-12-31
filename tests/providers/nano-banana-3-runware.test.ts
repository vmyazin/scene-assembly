// Nano Banana 3 on Runware: catalog, the imageInference task sent through a
// stubbed fetch, and the published rate. Nothing reaches Runware.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/generate/route';
import { describeModels } from '@/lib/account/model-schema';
import { modelFileCode } from '@/lib/download-name';
import { providerImageSpecs } from '@/lib/models/listbox-specs';
import { DEFAULT_MODELS, findModel, modelsFor } from '@/lib/providers/catalog';
import {
  RUNWARE_NANO_BANANA_3_DIMENSIONS,
  RUNWARE_NANO_BANANA_3_MODEL,
  imageDimensions,
  runwareDimensionTable,
} from '@/lib/providers/output-size';
import { runwareCreateImage, runwareGenerateImage } from '@/lib/providers/runware';
import type { ImageRequest } from '@/lib/providers/types';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const NB3 = 'google:gemini-nano-banana@3';
const model = findModel('runware', NB3)!;
const REFS = Array.from({ length: 15 }, (_, index) => `data:image/png;base64,REF${index}`);

afterEach(() => vi.unstubAllGlobals());

async function task(request: Partial<ImageRequest>) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.png', cost: 0.0336 }] }) });
  vi.stubGlobal('fetch', fetchMock);
  await runwareGenerateImage({ apiKey: 'rw-key', prompt: 'A banana planetarium', model: NB3, ...request });
  const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Array<Record<string, unknown>>;
  return sent;
}

describe('Nano Banana 3 in the Runware catalog', () => {
  it('uses the AIR verbatim, takes text and up to 14 references', () => {
    expect(RUNWARE_NANO_BANANA_3_MODEL).toBe(NB3);
    expect(model).toMatchObject({
      label: 'Nano Banana 3', fileCode: 'nano-banana-3', kind: 'image', modes: ['text', 'image'],
      imageInput: 'reference', maxInputImages: 14,
    });
    expect(model.sizes?.map((size) => size.label)).toEqual(['1K', '2K', '4K', '8K']);
    expect(model.backgrounds?.map((option) => option.value)).toEqual(['auto', 'opaque', 'transparent']);
    expect(model.deprecated).toBeUndefined();
    expect(modelFileCode('runware', NB3)).toBe('nano-banana-3');
  });

  it('comes after the older image models, only P-Image-2, Muse Image 2 and Qwen-Image-3.5 (newer) behind it, and does not move the default', () => {
    expect(modelsFor('runware', 'image').at(-4)?.id).toBe(NB3);
    expect(modelsFor('runware', 'image').at(-3)?.id).toBe('prunaai:p-image@2');
    expect(modelsFor('runware', 'image').at(-2)?.id).toBe('meta:muse@image-2');
    expect(modelsFor('runware', 'image').at(-1)?.id).toBe('alibaba:qwen-image@3.5');
    expect(DEFAULT_MODELS.runware.image).toBe('runware:z-image@turbo');
  });

  it('keeps 8K off every other Runware image model', () => {
    for (const other of modelsFor('runware', 'image').filter((entry) => entry.id !== NB3)) {
      expect(other.sizes?.some((size) => size.label === '8K') ?? false).toBe(false);
    }
  });
});

describe('Nano Banana 3 imageInference task', () => {
  it('sends the exact width/height pair for the tier and ratio, never resolution or seed', async () => {
    const sent = await task({ aspectRatio: '16:9', resolution: '8K' });
    expect(sent).toMatchObject({ taskType: 'imageInference', model: NB3, positivePrompt: 'A banana planetarium', width: 10880, height: 6120, numberResults: 1, includeCost: true });
    expect(sent).not.toHaveProperty('resolution');
    expect(sent).not.toHaveProperty('seed');
    expect(sent).not.toHaveProperty('settings');
    expect(sent).not.toHaveProperty('outputFormat');
    expect(JSON.stringify(sent)).not.toMatch(/"seed"|temperature/);
  });

  it('defaults to 1K at 1:1 and reads each tier from the vendor’s table', async () => {
    expect(await task({})).toMatchObject({ width: 1024, height: 1024 });
    expect(await task({ aspectRatio: '9:16', resolution: '2K' })).toMatchObject({ width: 1530, height: 2720 });
    expect(await task({ aspectRatio: '21:9', resolution: '4K' })).toMatchObject({ width: 6122, height: 2624 });
    expect(runwareDimensionTable(NB3, '8k')).toBe(RUNWARE_NANO_BANANA_3_DIMENSIONS['8k']);
    expect(imageDimensions('runware', NB3, '3:2', '2K')).toEqual([2496, 1664]);
  });

  it('caps references at 14, all in inputs.referenceImages', async () => {
    const sent = await task({ images: REFS, imageInput: 'reference', resolution: '2K', aspectRatio: '1:1' });
    expect((sent.inputs as { referenceImages: string[] }).referenceImages).toEqual(REFS.slice(0, 14));
    expect(sent.inputs).not.toHaveProperty('seedImage');
    expect(sent).toMatchObject({ width: 2048, height: 2048 });
  });

  it('writes settings.background, and PNG when it is transparent', async () => {
    expect(await task({ background: 'transparent' })).toMatchObject({ settings: { background: 'transparent' }, outputFormat: 'PNG' });
    const opaque = await task({ background: 'opaque' });
    expect(opaque).toMatchObject({ settings: { background: 'opaque' } });
    expect(opaque).not.toHaveProperty('outputFormat');
    // A model with no backgrounds never gets one.
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    await runwareCreateImage({ apiKey: 'k', prompt: 'x', model: 'runware:z-image@turbo', background: 'transparent' });
    const [zImage] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(zImage.settings).toBeUndefined();
    expect(zImage.outputFormat).toBeUndefined();
  });

  it('carries the studio’s size and background through /api/generate', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [{ imageURL: 'https://im.runware.ai/a.png', cost: 0.34 }] }) })
      .mockResolvedValueOnce(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'Content-Type': 'image/png' } }));
    vi.stubGlobal('fetch', fetchMock);
    await POST(new Request('http://localhost/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'runware', model: NB3, prompt: 'A banana planetarium', apiKey: 'rw-key', config: { aspectRatio: '4:3', imageSize: '8K', background: 'transparent' } }),
    }) as never);
    const [sent] = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent).toMatchObject({ model: NB3, width: 9344, height: 7008, settings: { background: 'transparent' }, outputFormat: 'PNG' });
  });
});

describe('Nano Banana 3 Runware rate', () => {
  it('prices each tier and adds $0.00168 per input image', () => {
    const price = (size: string, inputImages = 0, inputMode = 'text') => resolveCatalogRate(model, undefined, 1, { size, inputImages, inputMode }).costUsd;
    expect(price('1K')).toBeCloseTo(0.0336, 10);
    expect(price('2K')).toBeCloseTo(0.0504, 10);
    expect(price('4K')).toBeCloseTo(0.113, 10);
    expect(price('8K')).toBeCloseTo(0.34, 10);
    expect(price('2K', 3, 'image')).toBeCloseTo(0.0504 + 3 * 0.00168, 10);
    expect(resolveCatalogRate(model, undefined, 1, { inputImages: 0 }).costUsd).toBeNull();
  });

  it('shows the cheapest tier in the picker rail', () => {
    const [from, refs, edit] = providerImageSpecs(model);
    expect(from).toMatchObject({ kind: 'text', value: '$0.0336/img' });
    expect(refs).toMatchObject({ kind: 'text', value: '14' });
    expect(edit).toMatchObject({ kind: 'mark', on: true });
  });

  it('is described to agents with 1K–8K, a background and 1–14 references', () => {
    const described = describeModels(['runware']).find((entry) => entry.modelId === NB3)!;
    const image = described.modes.find((mode) => mode.mode === 'image')!;
    expect(image.references).toEqual({ min: 1, max: 14 });
    expect(image.fields.map((field) => field.key)).toEqual(['aspectRatio', 'resolution', 'background']);
    expect(image.fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K', '8K']);
    expect(described.price).toContain('$0.34 8K');
  });
});
