// Nano Banana 3 on Comet's Gemini-native route: catalog, the generateContent
// body sent through a stubbed fetch, response parsing, and the rate. Nothing
// reaches Comet.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/generate/route';
import { describeModels } from '@/lib/account/model-schema';
import { modelFileCode } from '@/lib/download-name';
import { providerImageSpecs } from '@/lib/models/listbox-specs';
import { DEFAULT_MODELS, findModel, modelsFor } from '@/lib/providers/catalog';
import { cometGenerateImage } from '@/lib/providers/comet';
import { cometGeminiImageResult, isCometGeminiImage } from '@/lib/providers/comet-gemini';
import { imageDimensions } from '@/lib/providers/output-size';
import { ProviderError, type ImageRequest } from '@/lib/providers/types';
import { buildAccountSpendEntry } from '@/lib/spend/account';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const NB3 = 'gemini-nano-banana-3';
const model = findModel('comet', NB3)!;
const URL_NB3 = 'https://api.cometapi.com/v1beta/models/gemini-nano-banana-3:generateContent';
const REFS = Array.from({ length: 15 }, (_, index) => `data:image/jpeg;base64,UkVG${index}`);
const FINAL = {
  candidates: [{
    content: {
      parts: [
        { text: 'Sketching the layout', thought: true },
        { inlineData: { mimeType: 'image/png', data: 'VEhPVUdIVA==' }, thought: true },
        { text: 'Here is the image.' },
        { inlineData: { mimeType: 'image/jpeg', data: 'RklOQUw=' } },
      ],
    },
  }],
};

afterEach(() => vi.unstubAllGlobals());

async function sent(request: Partial<ImageRequest>, payload: unknown = FINAL) {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  const result = await cometGenerateImage({ apiKey: 'comet-key', model: NB3, prompt: 'A banana greenhouse', ...request });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init, body: JSON.parse(String(init.body)), result };
}

describe('Nano Banana 3 in the Comet catalog', () => {
  it('uses Comet’s id verbatim, takes text and up to 14 references, 1K–8K', () => {
    expect(model).toMatchObject({ label: 'Nano Banana 3', fileCode: 'nano-banana-3', kind: 'image', modes: ['text', 'image'], maxInputImages: 14 });
    expect(model.sizes?.map((size) => size.label)).toEqual(['1K', '2K', '4K', '8K']);
    expect(isCometGeminiImage(NB3)).toBe(true);
    expect(isCometGeminiImage('qwen-image')).toBe(false);
    expect(modelFileCode('comet', NB3)).toBe('nano-banana-3');
    expect(model.deprecated).toBeUndefined();
  });

  it('does not move Comet’s default image model, and stays off the OpenAI route', async () => {
    expect(DEFAULT_MODELS.comet.image).toBe('gpt-image-2.6-sunburst');
    expect(modelsFor('comet', 'image')[0].id).toBe('gpt-image-2.6-sunburst');
    const { url } = await sent({});
    expect(url).toBe(URL_NB3);
  });

  it('names no pixels: the vendor decides them from the ratio and tier', () => {
    expect(imageDimensions('comet', NB3, '16:9', '2K')).toBeNull();
    expect(imageDimensions('comet', 'qwen-image', '16:9')).not.toBeNull();
  });
});

describe('Nano Banana 3 generateContent body', () => {
  it('authenticates with x-goog-api-key and sends contents plus generationConfig only', async () => {
    const { init, body } = await sent({ aspectRatio: '16:9', resolution: '8K' });
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'x-goog-api-key': 'comet-key', 'Content-Type': 'application/json' });
    expect(body).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'A banana greenhouse' }] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '8K' } },
    });
    const wire = JSON.stringify(body);
    for (const key of ['temperature', 'topP', 'topK', 'seed', 'n', 'size', 'model']) expect(wire).not.toContain(`"${key}"`);
  });

  it('inlines up to 14 references after the prompt, and falls back to 1K for an unknown size', async () => {
    const { body } = await sent({ images: REFS, resolution: '16K' });
    const parts = body.contents[0].parts as Array<Record<string, unknown>>;
    expect(parts).toHaveLength(15);
    expect(parts[0]).toEqual({ text: 'A banana greenhouse' });
    expect(parts[1]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'UkVG0' } });
    expect(parts[14]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'UkVG13' } });
    expect(body.generationConfig.imageConfig).toEqual({ imageSize: '1K' });
  });

  it('refuses a hosted reference URL rather than sending something Comet cannot read', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(cometGenerateImage({ apiKey: 'k', model: NB3, prompt: 'x', images: ['https://example.test/a.png'] })).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Nano Banana 3 response parsing', () => {
  it('returns the last image that is not a thought', async () => {
    const { result } = await sent({});
    expect(result).toEqual({ base64: 'RklOQUw=', mimeType: 'image/jpeg' });
  });

  it('reads snake_case inline_data too', () => {
    expect(cometGeminiImageResult({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/webp', data: 'QQ==' } }] } }] })).toEqual({ base64: 'QQ==', mimeType: 'image/webp' });
  });

  it('errors cleanly when only thoughts or text come back, naming the reason', () => {
    const thoughtsOnly = { candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'VA==' }, thought: true }, { text: 'No.' }] } }] };
    expect(() => cometGeminiImageResult(thoughtsOnly)).toThrow(/returned no image\. \(IMAGE_SAFETY\)/);
    expect(() => cometGeminiImageResult({ promptFeedback: { blockReason: 'SAFETY' } })).toThrow(/\(SAFETY\)/);
    try { cometGeminiImageResult({}); } catch (error) { expect(error).toMatchObject({ status: 502, provider: 'comet' }); }
  });

  it('turns an HTTP error into a ProviderError with Comet’s message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 400, message: 'imageSize is invalid', status: 'INVALID_ARGUMENT' } }), { status: 400 })));
    await expect(cometGenerateImage({ apiKey: 'k', model: NB3, prompt: 'x' })).rejects.toMatchObject({ status: 400, provider: 'comet', message: expect.stringContaining('imageSize is invalid') });
  });
});

describe('Nano Banana 3 through /api/generate', () => {
  it('passes the studio size and ratio, and answers with the inline image', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(FINAL), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await POST(new Request('http://localhost/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'comet', model: NB3, prompt: 'A banana greenhouse', apiKey: 'comet-key', images: ['QUJD'], config: { aspectRatio: '3:4', imageSize: '4K' } }),
    }) as never);
    await expect(response.json()).resolves.toMatchObject({ success: true, imageData: 'RklOQUw=', mimeType: 'image/jpeg' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.generationConfig.imageConfig).toEqual({ aspectRatio: '3:4', imageSize: '4K' });
    expect(body.contents[0].parts[1]).toEqual({ inlineData: { mimeType: 'image/png', data: 'QUJD' } });
  });
});

describe('Nano Banana 3 Comet rate', () => {
  it('prices image output at $24/M tokens per tier', () => {
    const price = (size: string) => resolveCatalogRate(model, undefined, 1, { size, inputImages: 2 }).costUsd;
    expect(price('1K')).toBeCloseTo(0.02688, 10);
    expect(price('2K')).toBeCloseTo(0.04032, 10);
    expect(price('4K')).toBeCloseTo(0.09072, 10);
    expect(price('8K')).toBeCloseTo(0.27216, 10);
  });

  it('shows the cheapest tier in the picker rail', () => {
    expect(providerImageSpecs(model)[0]).toMatchObject({ kind: 'text', value: '$0.0269/img' });
  });

  it('files a background job at the chosen tier, and 1K when none was sent', () => {
    const entry = (values: Record<string, string>) => buildAccountSpendEntry({
      jobId: 'j', at: Date.parse('2026-12-09T12:00:00Z'), result: { sources: [{}] },
      request: { provider: 'comet', modelId: NB3, mediaType: 'image', inputMode: 'text', prompt: 'x', values, referenceIds: [] },
    });
    expect(entry({ resolution: '8K' })?.costUsd).toBeCloseTo(0.27216, 10);
    expect(entry({})?.costUsd).toBeCloseTo(0.02688, 10);
  });

  it('is described to agents with 1K–8K and 1–14 references', () => {
    const described = describeModels(['comet']).find((entry) => entry.modelId === NB3)!;
    const image = described.modes.find((mode) => mode.mode === 'image')!;
    expect(image.references).toEqual({ min: 1, max: 14 });
    expect(image.fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K', '8K']);
    // The OpenAI-route image models stay text-only with no tier.
    const qwen = describeModels(['comet']).find((entry) => entry.modelId === 'qwen-image')!;
    expect(qwen.modes.map((mode) => mode.mode)).toEqual(['text']);
    expect(qwen.modes[0].fields.some((field) => field.key === 'resolution')).toBe(false);
  });
});
