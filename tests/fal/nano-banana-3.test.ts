// Nano Banana 3 on fal: catalog, derived rates, and the queue body the real fal
// client sends. fetch is stubbed; nothing reaches fal.
import { afterEach, describe, expect, it, vi } from 'vitest';

type FalClientConfig = Parameters<typeof import('@fal-ai/client').createFalClient>[0];

const { createFalClient } = vi.hoisted(() => ({
  createFalClient: vi.fn(),
}));

vi.mock('@fal-ai/client', () => ({ createFalClient }));

import {
  FAL_IMAGE_MODEL,
  FAL_IMAGE_MODELS,
  buildFalInput,
  falResolution,
  resolveFalVariant,
  validateFalInput,
} from '@/lib/fal/catalog';
import { submitFalTask } from '@/lib/fal/server';
import { FAL_RATES, falPublishedCost, falRateLabel } from '@/lib/spend/rates';
import { falImageSpecs } from '@/lib/models/listbox-specs';
import { describeModels } from '@/lib/account/model-schema';
import { modelFileCode } from '@/lib/download-name';
import { moderationCapability } from '@/lib/moderation/capabilities';

const NB3 = 'nano-banana-3';
const model = FAL_IMAGE_MODELS.find((entry) => entry.id === NB3)!;

afterEach(() => {
  vi.unstubAllGlobals();
  createFalClient.mockReset();
});

describe('Nano Banana 3 in the fal catalog', () => {
  it('uses fal’s endpoint ids verbatim and takes up to 14 image_urls', () => {
    expect(model).toMatchObject({ label: 'Nano Banana 3', fileCode: 'nano-banana-3', provider: 'Google', mediaType: 'image' });
    expect(model.deprecated).toBeUndefined();
    expect(resolveFalVariant(NB3, 'image', 'text').endpointId).toBe('google/nano-banana-3');
    expect(resolveFalVariant(NB3, 'image', 'image')).toMatchObject({
      endpointId: 'google/nano-banana-3/edit',
      imageInputKey: 'image_urls',
      imageInputMultiple: true,
      maxInputImages: 14,
    });
    expect(modelFileCode('fal', NB3)).toBe('nano-banana-3');
  });

  it('sits after 2.1, which stays the default; Nano Banana 2 still points at 2.1', () => {
    expect(FAL_IMAGE_MODEL.id).toBe('nano-banana-2.1');
    expect(FAL_IMAGE_MODELS.map((entry) => entry.id).slice(0, 2)).toEqual(['nano-banana-2.1', NB3]);
    expect(FAL_IMAGE_MODELS.find((entry) => entry.id === 'nano-banana-2')).toMatchObject({ deprecated: true, replacedBy: 'nano-banana-2.1' });
    expect(FAL_IMAGE_MODELS.find((entry) => entry.id === 'nano-banana-2.1')?.deprecated).toBeUndefined();
  });

  it('lists aspect, 1K–8K, web search, thinking and background, and never seed', () => {
    const fields = resolveFalVariant(NB3, 'image', 'text').fields;
    expect(fields.map((field) => field.key)).toEqual(['aspect_ratio', 'resolution', 'enable_web_search', 'thinking_level', 'background']);
    expect(fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K', '8K']);
    expect(fields.find((field) => field.key === 'aspect_ratio')?.options?.map((option) => option.value)).toEqual(
      resolveFalVariant('nano-banana-2.1', 'image', 'text').fields.find((field) => field.key === 'aspect_ratio')?.options?.map((option) => option.value)
    );
    expect(fields.find((field) => field.key === 'thinking_level')?.options?.map((option) => option.value)).toEqual(['minimal', 'medium', 'high']);
    expect(fields.find((field) => field.key === 'background')?.options?.map((option) => option.value)).toEqual(['auto', 'transparent', 'opaque']);
    for (const mode of ['text', 'image'] as const) {
      expect(resolveFalVariant(NB3, 'image', mode).fields.some((field) => field.key === 'seed')).toBe(false);
    }
  });

  it('keeps 8K off 2.1 and MAI: a leftover 8K narrows to their largest tier', () => {
    expect(falResolution(model, '8K')).toBe('8K');
    expect(falResolution(FAL_IMAGE_MODELS.find((entry) => entry.id === 'nano-banana-2.1')!, '8K')).toBe('4K');
    expect(falResolution(FAL_IMAGE_MODELS.find((entry) => entry.id === 'mai-image-2.7')!, '8K')).toBe('2K');
    expect(falResolution(FAL_IMAGE_MODELS.find((entry) => entry.id === 'mai-image-2.7')!, '4K')).toBe('2K');
    expect(falResolution(model, undefined)).toBe('1K');
    expect(falResolution(model, '1.5K')).toBe('1K');
    expect(() => buildFalInput(resolveFalVariant('nano-banana-2.1', 'image', 'text'), { prompt: 'x', uploadUrls: [], values: { resolution: '8K' } })).toThrow(/resolution/);
  });

  it('takes fal’s safety_tolerance on Relaxed, like 2.1', () => {
    expect(moderationCapability({ provider: 'fal', modelId: NB3 })).toMatchObject({ relaxable: true, key: 'safety_tolerance', relaxedValue: '6' });
    expect(moderationCapability({ provider: 'fal', modelId: 'x', endpointId: 'google/nano-banana-3/edit' })).toMatchObject({ relaxable: true });
  });
});

describe('Nano Banana 3 queue body', () => {
  async function submitted(inputMode: 'text' | 'image', uploadUrls: string[], values: Record<string, string | number | boolean>) {
    const actual = await vi.importActual<typeof import('@fal-ai/client')>('@fal-ai/client');
    createFalClient.mockImplementation((config: FalClientConfig) =>
      actual.createFalClient({ ...config, suppressLocalCredentialsWarning: true })
    );
    const transport = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ request_id: 'req_nb3_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    vi.stubGlobal('fetch', transport);
    await expect(
      submitFalTask({ apiKey: 'id:secret', modelId: NB3, mediaType: 'image', inputMode, prompt: 'A glass banana', uploadUrls, values })
    ).resolves.toEqual({ requestId: 'req_nb3_1' });
    const [url, init] = transport.mock.calls[0] as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
  }

  it('posts text runs to google/nano-banana-3 with 8K and no seed', async () => {
    const { url, body } = await submitted('text', [], { aspect_ratio: '16:9', resolution: '8K', enable_web_search: true, thinking_level: 'high', background: 'transparent' });
    expect(url).toBe('https://queue.fal.run/google/nano-banana-3');
    expect(body).toEqual({
      prompt: 'A glass banana',
      aspect_ratio: '16:9',
      resolution: '8K',
      enable_web_search: true,
      thinking_level: 'high',
      background: 'transparent',
    });
    expect(body).not.toHaveProperty('seed');
    expect(body).not.toHaveProperty('output_format');
  });

  it('posts references to /edit as image_urls, and refuses a 15th', async () => {
    const refs = Array.from({ length: 14 }, (_, index) => `https://v3.fal.media/ref-${index}.png`);
    const { url, body } = await submitted('image', refs, { resolution: '2K' });
    expect(url).toBe('https://queue.fal.run/google/nano-banana-3/edit');
    expect(body).toMatchObject({ image_urls: refs, resolution: '2K', aspect_ratio: 'auto', background: 'auto', thinking_level: 'medium' });
    expect(body).not.toHaveProperty('seed');
    expect(validateFalInput(resolveFalVariant(NB3, 'image', 'image'), { prompt: 'x', uploadUrls: refs })).toBeNull();
    expect(validateFalInput(resolveFalVariant(NB3, 'image', 'image'), { prompt: 'x', uploadUrls: [...refs, 'https://v3.fal.media/ref-14.png'] })).toMatch(/up to 14/);
  });
});

describe('Nano Banana 3 fal rates (derived from token rates)', () => {
  it('files both endpoints under the same rate', () => {
    expect(FAL_RATES['google/nano-banana-3']).toBeDefined();
    expect(FAL_RATES['google/nano-banana-3/edit']).toBe(FAL_RATES['google/nano-banana-3']);
  });

  it('prices each tier as Google’s image tokens × $35.294/M', () => {
    expect(falPublishedCost('google/nano-banana-3', { resolution: '1K' })?.costUsd).toBeCloseTo(0.03952928, 8);
    expect(falPublishedCost('google/nano-banana-3', { resolution: '2K' })?.costUsd).toBeCloseTo(0.05929392, 8);
    expect(falPublishedCost('google/nano-banana-3', { resolution: '4K' })?.costUsd).toBeCloseTo(0.13341132, 8);
    expect(falPublishedCost('google/nano-banana-3/edit', { resolution: '8K' })?.costUsd).toBeCloseTo(0.40023396, 8);
    expect(falPublishedCost('google/nano-banana-3', { resolution: '0.5K' })).toBeNull();
  });

  it('adds about 1,120 input tokens per reference and the estimated high-thinking delta', () => {
    const perImage = (1120 * 1.764) / 1_000_000;
    expect(falPublishedCost('google/nano-banana-3/edit', { resolution: '1K', inputImages: 14 })?.costUsd).toBeCloseTo(0.03952928 + 14 * perImage, 8);
    expect(falPublishedCost('google/nano-banana-3', { resolution: '1K', thinkingLevel: 'high' })?.costUsd).toBeCloseTo(0.03952928 + 0.0094, 8);
    expect(falPublishedCost('google/nano-banana-3', { resolution: '8K', thinkingLevel: 'high' })?.costUsd).toBeCloseTo(0.40023396 + 0.03, 8);
    expect(falPublishedCost('google/nano-banana-3', { resolution: '8K', thinkingLevel: 'minimal', webSearch: true })?.costUsd).toBeCloseTo(0.40023396, 8);
  });

  it('shows the range in the picker rail', () => {
    expect(falRateLabel('google/nano-banana-3')).toBe('$0.04–0.4 / image');
    const [from, refs, edit] = falImageSpecs(model);
    expect(from).toMatchObject({ kind: 'text', value: '$0.04/image' });
    expect(refs).toMatchObject({ kind: 'text', value: '14' });
    expect(edit).toMatchObject({ kind: 'mark', on: true });
  });

  it('is described to agents with 1K–8K and up to 14 references', () => {
    const described = describeModels(['fal']).find((entry) => entry.modelId === NB3)!;
    const image = described.modes.find((mode) => mode.mode === 'image')!;
    expect(image.references).toEqual({ min: 1, max: 14 });
    expect(image.fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K', '8K']);
    expect(image.fields.some((field) => field.key === 'seed')).toBe(false);
  });
});
