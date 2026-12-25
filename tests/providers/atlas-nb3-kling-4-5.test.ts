// tests/providers/atlas-nb3-kling-4-5.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import { describeModels } from '@/lib/account/model-schema';
import { moderationCapability, RELAXABLE_ENGINE_LIST } from '@/lib/moderation/capabilities';
import { atlasCreateVideo, atlasGenerateImage } from '@/lib/providers/atlas';
import {
  DEFAULT_MODELS,
  findModel,
  modelsFor,
  PROVIDER_MODELS,
  resolveDuration,
  resolveModel,
  resolveSize,
  resolveVideoInput,
} from '@/lib/providers/catalog';
import { modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import { atlasDimensionTable, imageDimensions } from '@/lib/providers/output-size';
import type { VideoRequest } from '@/lib/providers/types';
import { buildAccountSpendEntry } from '@/lib/spend/account';
import { estimateCloudJob } from '@/lib/spend/estimate';
import { resolveCatalogRate } from '@/lib/spend/resolve';

/**
 * Atlas Nano Banana 3 and Kling 4.5 Preview, read 2026-12-15. No network: every
 * request below is a mocked fetch, and the body is read back from it.
 */

const NB3 = 'google/nano-banana-3/text-to-image';
const NB3_EDIT = 'google/nano-banana-3/edit';
const T2V = 'kwaivgi/kling-v4.5-preview/text-to-video';
const I2V = 'kwaivgi/kling-v4.5-preview/image-to-video';
const KLING_45 = [T2V, I2V];
const NEW_IDS = [NB3, NB3_EDIT, T2V, I2V];

afterEach(() => vi.unstubAllGlobals());

async function imageBody(request: Parameters<typeof atlasGenerateImage>[0]) {
  const fetchMock = vi.fn();
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: { id: 'pred-1' } }) });
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'pred-1', status: 'succeeded', outputs: ['https://cdn.atlas/out.png'] }) });
  vi.stubGlobal('fetch', fetchMock);
  await atlasGenerateImage(request, async () => {});
  expect(fetchMock.mock.calls[0][0]).toBe('https://api.atlascloud.ai/api/v1/model/generateImage');
  return JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
}

async function videoBody(request: Omit<VideoRequest, 'apiKey'>) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: { id: 'pred-1' } }) });
  vi.stubGlobal('fetch', fetchMock);
  await atlasCreateVideo({ apiKey: 'at-key', ...request });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe('https://api.atlascloud.ai/api/v1/model/generateVideo');
  return JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
}

describe('the 2026-12-15 Atlas additions in the catalog', () => {
  it('adds exactly these routes, once each, and not the ones left out', () => {
    const ids = PROVIDER_MODELS.atlas.map((model) => model.id);
    for (const id of NEW_IDS) expect(ids.filter((entry) => entry === id)).toHaveLength(1);
    expect(ids.filter((id) => id.startsWith('google/nano-banana-3/'))).toEqual([NB3, NB3_EDIT]);
    expect(ids.filter((id) => id.startsWith('kwaivgi/kling-v4.5-preview/'))).toEqual(KLING_45);
    for (const absent of [
      'google/nano-banana-3/reference-to-image',
      'google/nano-banana-3/upscale',
      'google/nano-banana-3/segmentation',
      'google/nano-banana-3/dense-perception',
      'google/nano-banana-3/layer-decomposition',
      'google/nano-banana-3/svg-layering',
      'kwaivgi/kling-v4.5-preview/draft-complete',
    ]) {
      expect(findModel('atlas', absent)).toBeUndefined();
    }
  });

  it('changes no default, and a stored new id resolves to itself', () => {
    expect(DEFAULT_MODELS.atlas).toEqual({ image: 'black-forest-labs/flux-schnell', video: 'ltx-2.3-quality/text-to-video' });
    for (const provider of Object.keys(DEFAULT_MODELS) as (keyof typeof DEFAULT_MODELS)[]) {
      for (const id of Object.values(DEFAULT_MODELS[provider])) expect(NEW_IDS).not.toContain(id);
    }
    expect(resolveModel('atlas', 'image', NB3)).toBe(NB3);
    expect(resolveModel('atlas', 'video', T2V)).toBe(T2V);
    // FLUX.1 [schnell] until Atlas removes it at 2026-12-30T08:00Z, then its
    // successor; neither is one of these additions. Pinned so the date is not this test's.
    expect(resolveModel('atlas', 'image', undefined, Date.parse('2026-12-30T07:59:59.999Z'))).toBe('black-forest-labs/flux-schnell');
    expect(resolveModel('atlas', 'image', undefined, Date.parse('2026-12-30T08:00:00Z'))).toBe('z-image/turbo');
    expect(resolveModel('atlas', 'video')).toBe('ltx-2.3-quality/text-to-video');
  });

  it('keeps file codes unique and leaves every older model ahead of its first-match fallback', () => {
    const codes = PROVIDER_MODELS.atlas.map((model) => model.fileCode);
    expect(new Set(codes).size).toBe(codes.length);
    expect(NEW_IDS.map((id) => findModel('atlas', id)?.fileCode)).toEqual(['nano-banana-3-t2i', 'nano-banana-3-edit', 'kling-4_5-preview-t2v', 'kling-4_5-preview-i2v']);
    // Video workspaces fall back to the first model that takes a mode; none of
    // those is a new one.
    for (const mode of ['text', 'image', 'frames'] as const) {
      const first = modelsFor('atlas', 'video').find((model) => model.modes.includes(mode));
      expect(KLING_45).not.toContain(first?.id);
    }
    const ids = PROVIDER_MODELS.atlas.map((model) => model.id);
    expect(ids.indexOf(T2V)).toBe(ids.indexOf('kwaivgi/kling-v4.0-flash/reference-to-video') + 1);
    expect(ids.indexOf(NB3_EDIT) + 1).toBe(ids.indexOf('google/nano-banana-2.1-developer/text-to-image'));
  });
});

describe('Atlas Nano Banana 3', () => {
  it('offers Text on one route and Image (1–14 references) on the other', () => {
    expect(findModel('atlas', NB3)).toMatchObject({ kind: 'image', label: 'Nano Banana 3', modes: ['text'] });
    expect(findModel('atlas', NB3)?.maxInputImages).toBeUndefined();
    expect(findModel('atlas', NB3_EDIT)).toMatchObject({ kind: 'image', label: 'Nano Banana 3 Edit', modes: ['image'], maxInputImages: 14 });
    expect(findModel('atlas', NB3_EDIT)?.note).toMatch(/at least one reference/);
    const edit = describeModels(['atlas']).find((entry) => entry.modelId === NB3_EDIT)!;
    expect(edit.modes.map((mode) => mode.mode)).toEqual(['image']);
  });

  it('lists 1K–8K on the lowercase presets, and Auto / Opaque / Transparent like Runware’s NB3', () => {
    for (const id of [NB3, NB3_EDIT]) {
      const model = findModel('atlas', id)!;
      expect(model.sizes).toEqual([
        { label: '1K', preset: '1k' },
        { label: '2K', preset: '2k' },
        { label: '4K', preset: '4k' },
        { label: '8K', preset: '8k' },
      ]);
      expect(model.backgrounds?.map((option) => option.value)).toEqual(findModel('runware', 'google:gemini-nano-banana@3')!.backgrounds!.map((option) => option.value));
      expect(resolveSize('atlas', id)?.preset).toBe('1k');
      expect(resolveSize('atlas', id, '8K')?.preset).toBe('8k');
      // A ratio and a tier, never pixels.
      expect(atlasDimensionTable(id)).toBeNull();
      expect(imageDimensions('atlas', id, '16:9', '2K')).toBeNull();
    }
  });

  it('sends text-to-image only the schema’s names: ratio, tier and background', async () => {
    expect(await imageBody({ apiKey: 'at', model: NB3, prompt: 'a paper lantern', aspectRatio: '21:9', resolution: '8K', background: 'opaque' })).toEqual({
      model: NB3, prompt: 'a paper lantern', aspect_ratio: '21:9', resolution: '8k', background: 'opaque',
    });
    // No tier or ratio chosen: the first size, which is also the vendor default.
    expect(await imageBody({ apiKey: 'at', model: NB3, prompt: 'a paper lantern' })).toEqual({ model: NB3, prompt: 'a paper lantern', resolution: '1k' });
    // An unknown size falls to 1k, and a reference carried over is not sent:
    // text-to-image has no image field.
    const carried = await imageBody({ apiKey: 'at', model: NB3, prompt: 'p', resolution: '1.5K', images: ['https://cdn/a.png'] });
    expect(carried).toEqual({ model: NB3, prompt: 'p', resolution: '1k' });
  });

  it('sends edit references as `reference_images`, and transparent without `output_format`', async () => {
    const body = await imageBody({
      apiKey: 'at', model: NB3_EDIT, prompt: 'make it a sticker', aspectRatio: '1:1', resolution: '2K',
      background: 'transparent', images: ['https://cdn/a.png', 'https://cdn/b.png'],
    });
    expect(body).toEqual({
      model: NB3_EDIT, prompt: 'make it a sticker', aspect_ratio: '1:1', resolution: '2k', background: 'transparent',
      reference_images: ['https://cdn/a.png', 'https://cdn/b.png'],
    });
    for (const never of ['images', 'image', 'size', 'num_images', 'output_format', 'thinking_level', 'enable_web_search', 'enable_image_search', 'mask_image', 'safety_tolerance']) {
      expect(body).not.toHaveProperty(never);
    }
  });

  it('has no Relaxed knob on Atlas, like the other Atlas Nano Banana routes', async () => {
    for (const modelId of [NB3, NB3_EDIT, 'google/nano-banana-2.1-developer/text-to-image']) {
      expect(moderationCapability({ provider: 'atlas', modelId })).toEqual({ relaxable: false, label: '' });
    }
    // fal's rule is fal's alone, even though fal's edit endpoint has this id.
    expect(moderationCapability({ provider: 'fal', modelId: 'nano-banana-3', endpointId: 'google/nano-banana-3/edit' }).relaxable).toBe(true);
    expect(RELAXABLE_ENGINE_LIST).not.toMatch(/Atlas Nano Banana/);
    const relaxed = await imageBody({ apiKey: 'at', model: NB3, prompt: 'p', moderation: 'relaxed' });
    const standard = await imageBody({ apiKey: 'at', model: NB3, prompt: 'p' });
    expect(relaxed).toEqual(standard);
  });

  it('prices the run at list from the saved tier and reference count', () => {
    const at = Date.parse('2027-01-01T00:00:00Z');
    const spend = (modelId: string, values: Record<string, string | number | boolean>, referenceIds: string[]) => buildAccountSpendEntry({
      jobId: 'job',
      request: { provider: 'atlas', modelId, mediaType: 'image', inputMode: referenceIds.length ? 'image' : 'text', prompt: 'p', values, referenceIds },
      result: { sources: [{}] },
      at,
    })?.costUsd;
    expect(spend(NB3, { resolution: '8K' }, [])).toBeCloseTo(0.355, 8);
    expect(spend(NB3, {}, [])).toBeCloseTo(0.049, 8);
    expect(spend(NB3_EDIT, { resolution: '4K' }, ['a', 'b', 'c'])).toBeCloseTo(0.128 + 3 * 0.00168, 8);
    expect(resolveCatalogRate(findModel('atlas', NB3), undefined, 1, { size: '3K' }).costUsd).toBeNull();
  });
});

describe('Atlas Kling 4.5 Preview', () => {
  it('declares Text, and Image plus First & last frame on image-to-video', () => {
    expect(findModel('atlas', T2V)).toMatchObject({ kind: 'video', label: 'Kling 4.5 Preview', modes: ['text'] });
    expect(findModel('atlas', I2V)).toMatchObject({ kind: 'video', label: 'Kling 4.5 Preview', modes: ['image', 'frames'], maxInputImages: 2 });
    expect(resolveVideoInput('atlas', I2V, 'image')).toEqual({ field: 'frameImages', maxImages: 1 });
    expect(resolveVideoInput('atlas', I2V, 'frames')).toEqual({ field: 'frameImages', maxImages: 2 });
    expect(resolveVideoInput('atlas', I2V, 'reference')).toBeUndefined();
    expect(resolveVideoInput('atlas', T2V, 'image')).toBeUndefined();
  });

  it.each(KLING_45)('%s takes 3–45 s (10 by default), 1080p first then 480p, no audio switch', (id) => {
    const model = findModel('atlas', id)!;
    expect(model.duration).toEqual({ type: 'range', min: 3, max: 45, default: 10 });
    expect(resolveDuration('atlas', id)).toBe(10);
    expect(resolveDuration('atlas', id, 2)).toBe(3);
    expect(resolveDuration('atlas', id, 3)).toBe(3);
    expect(resolveDuration('atlas', id, 45)).toBe(45);
    expect(resolveDuration('atlas', id, 60)).toBe(45);
    expect(model.sizes).toEqual([{ label: '1080p', preset: '1080p' }, { label: '480p', preset: '480p' }]);
    expect(resolveSize('atlas', id)?.preset).toBe('1080p');
    expect(resolveSize('atlas', id, '720p')?.preset).toBe('1080p');
    expect(model.supportsAudio).toBeUndefined();
    expect(model.maxPromptLength).toBe(22_000);
    expect(model.note).toMatch(/pricing and limits may change/);
    expect(model.note).toMatch(/stereo soundtrack/);
  });

  it('offers the schema’s six ratios on text, and none on image (the frame sets the shape)', () => {
    expect(findModel('atlas', T2V)?.aspectRatios).toEqual(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']);
    expect(findModel('atlas', I2V)?.aspectRatios).toEqual([]);
    const i2v = describeModels(['atlas']).find((entry) => entry.modelId === I2V)!;
    for (const mode of i2v.modes) expect(mode.fields.some((field) => field.key === 'aspectRatio')).toBe(false);
  });

  it('sends text-to-video as prompt, duration, resolution and aspect_ratio', async () => {
    expect(await videoBody({ model: T2V, prompt: 'a fox in snow', inputMode: 'text', durationSeconds: 45, resolution: '1080p', aspectRatio: '4:3' }))
      .toEqual({ model: T2V, prompt: 'a fox in snow', duration: 45, resolution: '1080p', aspect_ratio: '4:3' });
  });

  it('sends a first frame as `image`, a last frame as `last_image`, and never a ratio', async () => {
    expect(await videoBody({ model: I2V, prompt: 'she smiles', inputMode: 'image', inputField: 'frameImages', images: ['https://cdn/a.png'], durationSeconds: 3, resolution: '480p', aspectRatio: '16:9' }))
      .toEqual({ model: I2V, prompt: 'she smiles', image: 'https://cdn/a.png', duration: 3, resolution: '480p' });
    const frames = await videoBody({ model: I2V, prompt: 'p', inputMode: 'frames', inputField: 'frameImages', images: ['https://cdn/a.png', 'https://cdn/b.png'], durationSeconds: 10, resolution: '1080p', aspectRatio: '9:16' });
    expect(frames).toEqual({ model: I2V, prompt: 'p', image: 'https://cdn/a.png', last_image: 'https://cdn/b.png', duration: 10, resolution: '1080p' });
    for (const never of ['aspect_ratio', 'middle_images', 'end_image', 'generate_audio', 'draft_id']) expect(frames).not.toHaveProperty(never);
  });

  it.each(KLING_45)('%s stores the calculator’s billed rate, rounded up', (id) => {
    const model = findModel('atlas', id)!;
    expect(model.rate).toEqual({ per: 'second', usdByResolution: { '480p': 0.0601, '1080p': 0.2239 } });
    expect(model.price).toBe('$0.0601 / s @ 480p · $0.2239 @ 1080p');
    // Calculator 2026-12-15: 3 s $0.18018 / $0.67158, 10 s $0.6006 / $2.2386,
    // 45 s $2.7027 / $10.0737. The estimate is at or just over each.
    for (const [seconds, quote480, quote1080] of [[3, 0.18018, 0.67158], [10, 0.6006, 2.2386], [45, 2.7027, 10.0737]]) {
      const at480 = resolveCatalogRate(model, seconds, 1, { size: '480p' }).costUsd!;
      const at1080 = resolveCatalogRate(model, seconds, 1, { size: '1080p' }).costUsd!;
      expect(at480).toBeCloseTo(0.0601 * seconds, 8);
      expect(at1080).toBeCloseTo(0.2239 * seconds, 8);
      expect(at480).toBeGreaterThanOrEqual(quote480);
      expect(at1080).toBeGreaterThanOrEqual(quote1080);
      expect(at480 - quote480).toBeLessThan(0.01);
      expect(at1080 - quote1080).toBeLessThan(0.01);
    }
    expect(resolveCatalogRate(model, 5, 1, { size: '720p' })).toMatchObject({ costUsd: null, confidence: 'unknown' });
  });

  it('has no dated window: the launch discount has no end, and the Giveback does not cover it', () => {
    for (const at of [Date.parse('2026-12-15T12:00:00Z'), Date.parse('2026-12-31T15:58:00Z'), Date.parse('2027-01-15T00:00:00Z')]) {
      for (const id of KLING_45) {
        const model = findModel('atlas', id)!;
        expect(modelPromotionAt(id, at)).toBeUndefined();
        expect(withModelSale(model, at)).toBe(model);
      }
    }
  });

  it('estimates a background job from the requested length and size', () => {
    expect(estimateCloudJob({
      provider: 'atlas', modelId: I2V, mediaType: 'video', inputMode: 'frames', prompt: 'p',
      values: { size: '1080p', durationSeconds: 45 }, referenceIds: ['a', 'b'],
    })).toMatchObject({ costUsd: expect.closeTo(0.2239 * 45, 8), confidence: 'estimated' });
    const t2v = describeModels(['atlas']).find((entry) => entry.modelId === T2V)!;
    const fields = t2v.modes[0].fields;
    expect(fields.find((field) => field.key === 'durationSeconds')).toMatchObject({ min: 3, max: 45, default: 10 });
    expect(fields.find((field) => field.key === 'size')).toMatchObject({ options: ['1080p', '480p'].map((value) => ({ label: value, value })) });
    expect(fields.some((field) => field.key === 'audio')).toBe(false);
  });
});
