// tests/providers/seedance-2-6.test.ts
/**
 * Seedance 2.6 (`bytedance:seedance@2.6`) and Seedance 2.6 Flash
 * (`bytedance:seedance@2.6-flash`) on Runware, read 2026-12-21 from
 * https://runware.ai/docs/models/bytedance-seedance-2-6 and
 * https://runware.ai/docs/models/bytedance-seedance-2-6-flash (schema.json).
 * Every Runware call here is a mocked fetch; nothing is generated or billed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/providers/video/route';
import { checkReferences, describeModels } from '@/lib/account/model-schema';
import { DEFAULT_MODELS, SEEDANCE_26_FLASH_MODEL, SEEDANCE_26_MODEL, findModel, modelsFor, resolveDuration } from '@/lib/providers/catalog';
import { modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import { RUNWARE_SEEDANCE_26_DIMENSIONS } from '@/lib/providers/output-size';
import {
  SEEDANCE_26_FLASH_REFERENCE_CLIPS,
  SEEDANCE_26_REFERENCE_CLIPS,
  referenceClipFileError,
  referenceClipProbeError,
  referenceClipSetError,
  referenceClipsFor,
} from '@/lib/providers/reference-clips';
import { runwareCreateVideo } from '@/lib/providers/runware';
import { SEEDANCE_26_LIMITS, SEEDANCE_26_LIST_USD, seedance26TaskError } from '@/lib/providers/seedance-2-6';
import type { VideoRequest } from '@/lib/providers/types';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const FULL = 'bytedance:seedance@2.6';
const FLASH = 'bytedance:seedance@2.6-flash';
const full = findModel('runware', FULL)!;
const flash = findModel('runware', FLASH)!;
const PNG = 'data:image/png;base64,AAAA';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The schema's `oneOf` pairs, copied verbatim. Flash lists the first two tiers. */
const SCHEMA_PAIRS: Record<string, Array<[number, number]>> = {
  '720p': [[1280, 720], [1112, 834], [960, 960], [834, 1112], [720, 1280], [1470, 630]],
  '1080p': [[1920, 1080], [1664, 1248], [1440, 1440], [1248, 1664], [1080, 1920], [2206, 946]],
  '4K': [[3840, 2160], [3326, 2494], [2880, 2880], [2494, 3326], [2160, 3840], [4398, 1886]],
};

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function mockRunware() {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const sentTask = (fetchMock: ReturnType<typeof vi.fn>) =>
  (JSON.parse(fetchMock.mock.calls[0][1].body as string) as Array<Record<string, unknown>>)[0];

function post(body: Record<string, unknown>) {
  return POST(new Request('http://localhost/api/providers/video', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'create', provider: 'runware', apiKey: 'rw-key', model: FULL, prompt: 'A kingfisher diving for a minnow', ...body }),
  }) as never);
}

async function routeTask(body: Record<string, unknown>) {
  const fetchMock = mockRunware();
  const response = await post(body);
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
  return sentTask(fetchMock);
}

async function routeError(body: Record<string, unknown>) {
  const fetchMock = mockRunware();
  const response = await post(body);
  expect(response.status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
  return ((await response.json()) as { error: string }).error;
}

type Partial26 = Omit<VideoRequest, 'apiKey' | 'model' | 'prompt'> & { prompt?: string; model?: string };

async function adapterTask(request: Partial26) {
  const fetchMock = mockRunware();
  await runwareCreateVideo({ apiKey: 'rw-key', model: FULL, prompt: 'Go now', ...request });
  return sentTask(fetchMock);
}

async function adapterError(request: Partial26) {
  const fetchMock = mockRunware();
  const error = await runwareCreateVideo({ apiKey: 'rw-key', model: FULL, prompt: 'Go now', ...request }).then(() => null, (caught: Error) => caught);
  expect(fetchMock).not.toHaveBeenCalled();
  return error?.message ?? '';
}

describe('Seedance 2.6 and 2.6 Flash in the catalog', () => {
  it('use the vendor ids verbatim, with every Seedance 2.5 mode and the audio switch', () => {
    expect(SEEDANCE_26_MODEL).toBe(FULL);
    expect(SEEDANCE_26_FLASH_MODEL).toBe(FLASH);
    for (const [model, label, fileCode, images] of [[full, 'Seedance 2.6', 'seedance-2_6', 30], [flash, 'Seedance 2.6 Flash', 'seedance-2_6-flash', 10]] as const) {
      expect(model).toMatchObject({
        label, fileCode, kind: 'video', modes: ['text', 'image', 'frames', 'reference', 'edit'],
        maxInputImages: images, minPromptLength: 2, maxPromptLength: 50_000, tierWithInputs: 'frames', supportsAudio: true,
        duration: { type: 'range', min: 4, max: 30, default: 5 },
      });
      // No draft preview on either page.
      expect(model.draftPreview).toBeUndefined();
      expect(model.videoEdit?.draftPreview).toBeUndefined();
      expect(model.videoEdit?.draftRate).toBeUndefined();
      expect(model.retirement).toBeUndefined();
      expect(model.deprecated).toBeUndefined();
    }
  });

  it('sit right after Seedance 2.5 Flash, and the Runware video default does not move', () => {
    const ids = modelsFor('runware', 'video').map((entry) => entry.id);
    expect(ids.indexOf(FULL)).toBe(ids.indexOf('bytedance:seedance@2.5-flash') + 1);
    expect(ids.indexOf(FLASH)).toBe(ids.indexOf(FULL) + 1);
    expect(DEFAULT_MODELS.runware.video).toBe('lightricks:ltx@2.5-fast');
    expect(ids[0]).not.toBe(FULL);
  });

  it('list the schema’s exact pairs, 720p 16:9 first; Flash stops at 1080p, 2.6 reaches 4K', () => {
    expect(flash.sizes).toHaveLength(12);
    expect(full.sizes).toHaveLength(18);
    expect(full.sizes?.[0]).toEqual({ label: '720p · 16:9', width: 1280, height: 720 });
    expect(flash.sizes?.[0]).toEqual({ label: '720p · 16:9', width: 1280, height: 720 });
    for (const [tier, pairs] of Object.entries(SCHEMA_PAIRS)) {
      const table = Object.values(RUNWARE_SEEDANCE_26_DIMENSIONS[tier as keyof typeof RUNWARE_SEEDANCE_26_DIMENSIONS]);
      expect(table.map(([w, h]) => `${w}x${h}`).sort()).toEqual(pairs.map(([w, h]) => `${w}x${h}`).sort());
      for (const [width, height] of pairs) {
        expect(full.sizes?.some((size) => size.width === width && size.height === height && size.label.startsWith(`${tier} ·`))).toBe(true);
        expect(flash.sizes?.some((size) => size.width === width && size.height === height)).toBe(tier !== '4K');
      }
    }
    expect(full.sizes?.find((size) => size.label === '4K · 21:9')).toEqual({ label: '4K · 21:9', width: 4398, height: 1886 });
    // No 480p row on either: the schema has none.
    expect([...full.sizes!, ...flash.sizes!].some((size) => size.label.startsWith('480p'))).toBe(false);
  });

  it('take a first frame, a first and last frame, or tagged references that never ride beside a frame', () => {
    for (const [model, images] of [[full, 30], [flash, 10]] as const) {
      expect(model.videoInputs?.image).toEqual({ field: 'frameImages', maxImages: 1 });
      expect(model.videoInputs?.frames).toEqual({ field: 'frameImages', maxImages: 2 });
      expect(model.videoInputs?.reference).toMatchObject({ field: 'referenceImages', maxImages: images, clientMaxImages: 5, promptSyntax: 'at-image-index', mediaIds: true });
      expect(model.videoInputs?.reference?.combinesWithFrames).toBeUndefined();
    }
    expect(full.referenceClips).toBe(SEEDANCE_26_REFERENCE_CLIPS);
    expect(flash.referenceClips).toBe(SEEDANCE_26_FLASH_REFERENCE_CLIPS);
    expect(referenceClipsFor(full, 'text')?.video?.max).toBe(10);
    expect(referenceClipsFor(flash, 'reference')?.audio?.max).toBe(5);
    expect(referenceClipsFor(full, 'frames')).toBeUndefined();
    expect(referenceClipsFor(full, 'image')).toBeUndefined();
    expect(referenceClipsFor(flash, 'edit')).toBeUndefined();
  });

  it('accept any whole 4–30 seconds and snap outside values into range', () => {
    for (const model of [FULL, FLASH]) {
      expect(resolveDuration('runware', model)).toBe(5);
      expect(resolveDuration('runware', model, 4)).toBe(4);
      expect(resolveDuration('runware', model, 30)).toBe(30);
      expect(resolveDuration('runware', model, 3)).toBe(4);
      expect(resolveDuration('runware', model, 45)).toBe(30);
    }
  });

  it('edit a 4–30 s source at the published tiers, with the schema’s source bounds', () => {
    expect(full.videoEdit).toMatchObject({
      minSeconds: 4, maxSeconds: 30, maxImages: 5, minPromptLength: 2, maxPromptLength: 50_000,
      sizes: [{ label: '720p', preset: '720p' }, { label: '1080p', preset: '1080p' }, { label: '4K', preset: '4k' }],
      sourceBounds: { minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5, minPixels: 407_696, maxPixels: 8_847_360 },
    });
    expect(flash.videoEdit).toMatchObject({
      minSeconds: 4, maxSeconds: 30, maxImages: 5,
      sizes: [{ label: '720p', preset: '720p' }, { label: '1080p', preset: '1080p' }],
      sourceBounds: { minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5 },
    });
    // Flash's schema publishes no area bound on the source.
    expect(flash.videoEdit?.sourceBounds?.minPixels).toBeUndefined();
  });
});

describe('Seedance 2.6 pricing (list, per second)', () => {
  it('prices text, frames and references at the Text/Image rate for each tier', () => {
    expect(full.rate).toEqual({ per: 'second', usdByResolution: { '720p': 0.25483, '1080p': 0.62726, '4K': 1.0193 } });
    expect(flash.rate).toEqual({ per: 'second', usdByResolution: { '720p': 0.10237, '1080p': 0.20582 } });
    expect(full.price).toBe('$0.25483 / s @ 720p · $0.62726 @ 1080p · $1.0193 @ 4K');
    expect(flash.price).toBe('$0.10237 / s @ 720p · $0.20582 @ 1080p');
    for (const mode of ['text', 'image', 'frames', 'reference']) {
      expect(resolveCatalogRate(full, 10, 1, { size: '4K · 16:9', inputMode: mode }).costUsd).toBeCloseTo(10.193, 8);
      expect(resolveCatalogRate(flash, 10, 1, { size: '1080p · 9:16', inputMode: mode }).costUsd).toBeCloseTo(2.0582, 8);
    }
    expect(resolveCatalogRate(flash, 5, 1, { size: '720p · 1:1', inputMode: 'text' }).costUsd).toBeCloseTo(0.51185, 8);
    // Flash has no 4K rate, and an unpublished tier never falls to a cheaper one.
    expect(resolveCatalogRate(flash, 5, 1, { size: '4K · 16:9', inputMode: 'text' }).costUsd).toBeNull();
  });

  it('adds nothing for audio, and matches 2.6’s own examples', () => {
    expect(full.rate?.audioUsdByResolution).toBeUndefined();
    // text-to-video · 720p · 5s · audio → $1.27; first-last-frame · 720p · 6s → $1.53.
    expect(resolveCatalogRate(full, 5, 1, { size: '720p · 16:9', inputMode: 'text', audio: true }).costUsd).toBeCloseTo(1.27415, 8);
    expect(resolveCatalogRate(full, 6, 1, { size: '720p · 16:9', inputMode: 'frames', audio: false }).costUsd).toBeCloseTo(1.52898, 8);
  });

  it('prices an edit at the Video-to-Video rate on the source length', () => {
    expect(full.videoEdit?.rate).toEqual({ per: 'second', usdByResolution: { '720p': 0.30492, '1080p': 0.75468, '4k': 1.25453 } });
    expect(flash.videoEdit?.rate).toEqual({ per: 'second', usdByResolution: { '720p': 0.12197, '1080p': 0.24503 } });
    expect(resolveCatalogRate(full, 8, 1, { inputMode: 'edit', size: '4K' }).costUsd).toBeCloseTo(10.03624, 8);
    expect(resolveCatalogRate(full, 8, 1, { inputMode: 'edit', size: '4k' }).costUsd).toBeCloseTo(10.03624, 8);
    expect(resolveCatalogRate(flash, 10, 1, { inputMode: 'edit', size: '1080p' }).costUsd).toBeCloseTo(2.4503, 8);
    expect(resolveCatalogRate(flash, undefined, 1, { inputMode: 'edit', size: '720p' }).costUsd).toBeNull();
  });

  it('keeps the rules module and the catalog on the same figures', () => {
    expect(SEEDANCE_26_LIST_USD[FULL].generate).toEqual(full.rate?.usdByResolution);
    expect(SEEDANCE_26_LIMITS[FLASH]).toMatchObject({ referenceImages: 10, referenceVideos: 5, referenceAudios: 5, tiers: ['720p', '1080p'] });
    expect(SEEDANCE_26_LIMITS[FULL]).toMatchObject({ referenceImages: 30, referenceVideos: 10, referenceAudios: 10, tiers: ['720p', '1080p', '4K'] });
  });

  it('runs no sale, so every surface reads list', () => {
    for (const model of [full, flash]) {
      expect(modelPromotionAt(model.id, Date.parse('2026-12-21T12:00:00Z'))).toBeUndefined();
      expect(withModelSale(model, Date.parse('2026-12-21T12:00:00Z'))).toBe(model);
    }
  });
});

describe('Seedance 2.6 text-to-video payload', () => {
  it('sends the exact pair, the duration and settings.audio, never a resolution', async () => {
    const task = await routeTask({ inputMode: 'text', size: '4K · 21:9', durationSeconds: 30, audio: true });
    expect(task).toMatchObject({ taskType: 'videoInference', model: FULL, width: 4398, height: 1886, duration: 30, settings: { audio: true }, deliveryMethod: 'async', includeCost: true });
    expect(task.resolution).toBeUndefined();
    expect(task.inputs).toBeUndefined();
  });

  it('writes audio off when the switch is off, and holds settings to that one key', async () => {
    const task = await routeTask({ model: FLASH, inputMode: 'text', size: '1080p · 4:3', durationSeconds: 4, audio: false });
    expect(task).toMatchObject({ model: FLASH, width: 1664, height: 1248, duration: 4, settings: { audio: false } });
    expect(Object.keys(task.settings as object)).toEqual(['audio']);
  });

  it('sends every published pair through the studio route, the label deciding the shape', async () => {
    for (const size of full.sizes!) {
      const task = await routeTask({ inputMode: 'text', size: size.label, durationSeconds: 5 });
      expect([task.width, task.height]).toEqual([size.width, size.height]);
    }
  });

  it('refuses a 4K pair on Flash, a one-character prompt, a draft and a finalize', async () => {
    expect(await adapterError({ model: FLASH, inputMode: 'text', width: 3840, height: 2160 })).toMatch(/only the width and height pairs/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, prompt: 'x' })).toMatch(/2 to 50,000 characters/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, prompt: 'x'.repeat(50_001) })).toMatch(/2 to 50,000 characters/);
    expect(await adapterError({ inputMode: 'text', width: 1234, height: 720 })).toMatch(/only the width and height pairs/);
    expect(await adapterError({ inputMode: 'text', width: 854, height: 480, draft: true })).toMatch(/only available for Seedance 2\.5/);
    expect(await adapterError({ prompt: '', inputMode: 'text', draftId: 'draft-1' })).toMatch(/Only Seedance 2\.5 can finalize a draft/);
    expect(await routeError({ inputMode: 'text', size: '720p · 16:9', prompt: 'x' })).toMatch(/at least 2 characters/);
  });

  it('holds the duration to a whole 4–30 seconds', async () => {
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 3 })).toMatch(/whole 4 to 30 seconds/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 31 })).toMatch(/whole 4 to 30 seconds/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 7.5 })).toMatch(/whole 4 to 30 seconds/);
    expect((await adapterTask({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 17 })).duration).toBe(17);
  });
});

describe('Seedance 2.6 frame payloads', () => {
  it('sends a first frame with the resolution tier and no width or height, spelling 4K as the schema does', async () => {
    const task = await routeTask({ inputMode: 'image', images: [PNG], size: '4K · 9:16', durationSeconds: 6, audio: true });
    expect(task).toMatchObject({ resolution: '4k', duration: 6, inputs: { frameImages: [PNG] }, settings: { audio: true } });
    expect(task.width).toBeUndefined();
    expect(task.height).toBeUndefined();
  });

  it('sends a first and last frame as two plain items, never a lone last frame', async () => {
    const task = await routeTask({ model: FLASH, inputMode: 'frames', images: [PNG, `${PNG}B`], size: '1080p · 1:1', durationSeconds: 8 });
    expect(task).toMatchObject({ model: FLASH, resolution: '1080p', inputs: { frameImages: [PNG, `${PNG}B`] } });
    expect(task.width).toBeUndefined();
    const frames = (task.inputs as { frameImages: unknown[] }).frameImages;
    expect(frames.every((frame) => typeof frame === 'string')).toBe(true);
    // The route needs both frames in frames mode.
    expect(await routeError({ model: FLASH, inputMode: 'frames', images: [PNG], size: '720p · 16:9' })).toMatch(/two frame images/);
  });

  it('refuses frames beside reference media, a third frame, a pair beside a frame and a first frame beside references', async () => {
    expect(await adapterError({ inputMode: 'frames', inputField: 'frameImages', images: [PNG, PNG, PNG], resolution: '720p' })).toMatch(/first frame, or a first and last frame/);
    expect(await adapterError({ inputMode: 'image', inputField: 'frameImages', images: [PNG], referenceVideos: [id(1)], width: 1280, height: 720 })).toMatch(/Frame images cannot be combined/);
    expect(await adapterError({ inputMode: 'image', inputField: 'frameImages', images: [PNG], referenceAudios: [id(2)], width: 1280, height: 720 })).toMatch(/Frame images cannot be combined/);
    expect(await adapterError({ inputMode: 'reference', inputField: 'referenceImages', images: [PNG], firstFrame: PNG, width: 1280, height: 720 })).toMatch(/cannot take a first frame and references/);
    // A pair the catalog does not list stays a pair beside a frame and is refused.
    expect(await adapterError({ inputMode: 'image', inputField: 'frameImages', images: [PNG], width: 1000, height: 1000 })).toMatch(/takes its shape from the frame/);
    expect(await adapterError({ model: FLASH, inputMode: 'image', inputField: 'frameImages', images: [PNG], resolution: '4k' })).toMatch(/renders 720p or 1080p/);
    // The studio route never lets a first frame ride with references here.
    expect(await routeError({ inputMode: 'reference', images: [PNG], firstFrame: PNG, size: '720p · 16:9' })).toMatch(/cannot open on a frame/);
  });
});

describe('Seedance 2.6 reference payloads', () => {
  it('sends reference images with the pair (allowed beside references) and the prompt’s @Image tags untouched', async () => {
    const task = await routeTask({ inputMode: 'reference', images: [PNG, PNG], prompt: '@Image1 hands @Image2 a teapot', size: '1080p · 16:9', durationSeconds: 6, audio: true });
    expect(task).toMatchObject({ width: 1920, height: 1080, duration: 6, positivePrompt: '@Image1 hands @Image2 a teapot', inputs: { referenceImages: [PNG, PNG] }, settings: { audio: true } });
    expect(task.resolution).toBeUndefined();
    expect((task.inputs as Record<string, unknown>).frameImages).toBeUndefined();
  });

  it('sends reference videos and audio as media ids, and audio may be the only reference', async () => {
    const task = await routeTask({ inputMode: 'reference', images: [PNG], referenceVideos: [id(1), id(2)], referenceAudios: [id(3)], size: '720p · 9:16' });
    expect(task.inputs).toEqual({ referenceImages: [PNG], referenceVideos: [id(1), id(2)], referenceAudios: [id(3)] });
    const audioOnly = await routeTask({ model: FLASH, inputMode: 'reference', referenceAudios: [id(4)], size: '720p · 1:1' });
    expect(audioOnly).toMatchObject({ width: 960, height: 960, inputs: { referenceAudios: [id(4)] } });
    // In text mode clips make a reference run, as on Seedance 2.5.
    const textClips = await routeTask({ inputMode: 'text', referenceVideos: [id(5)], size: '720p · 16:9' });
    expect(textClips.inputs).toEqual({ referenceVideos: [id(5)] });
  });

  it('holds 2.6 to 30 images, 10 videos and 10 audio clips, and Flash to 10, 5 and 5', async () => {
    const thirty = Array.from({ length: 30 }, () => PNG);
    expect(((await adapterTask({ inputMode: 'reference', inputField: 'referenceImages', images: thirty, width: 1280, height: 720 })).inputs as { referenceImages: unknown[] }).referenceImages).toHaveLength(30);
    expect(await adapterError({ inputMode: 'reference', inputField: 'referenceImages', images: [...thirty, PNG], width: 1280, height: 720 })).toMatch(/up to 30 reference images/);
    expect(await adapterError({ inputMode: 'reference', referenceVideos: Array.from({ length: 11 }, (_, n) => id(n)), width: 1280, height: 720 })).toMatch(/up to 10 reference videos/);
    expect(await adapterError({ inputMode: 'reference', referenceAudios: Array.from({ length: 11 }, (_, n) => id(n)), width: 1280, height: 720 })).toMatch(/up to 10 reference audio/);
    expect(await adapterError({ model: FLASH, inputMode: 'reference', inputField: 'referenceImages', images: Array.from({ length: 11 }, () => PNG), width: 1280, height: 720 })).toMatch(/up to 10 reference images/);
    expect(await adapterError({ model: FLASH, inputMode: 'reference', referenceVideos: [1, 2, 3, 4, 5, 6].map(id), width: 1280, height: 720 })).toMatch(/up to 5 reference videos/);
    expect(await adapterError({ model: FLASH, inputMode: 'reference', referenceAudios: [1, 2, 3, 4, 5, 6].map(id), width: 1280, height: 720 })).toMatch(/up to 5 reference audio/);
  });

  it('checks clip files against the schema’s limits', () => {
    const video = SEEDANCE_26_REFERENCE_CLIPS.video!;
    const flashVideo = SEEDANCE_26_FLASH_REFERENCE_CLIPS.video!;
    const audio = SEEDANCE_26_FLASH_REFERENCE_CLIPS.audio!;
    expect(video).toMatchObject({ max: 10, minSeconds: 1.8, maxSeconds: 30, maxTotalSeconds: 30, minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5, minFps: 23.8, maxFps: 60, minPixels: 407_696, maxPixels: 8_847_360 });
    expect(flashVideo).toMatchObject({ max: 5, minSeconds: 1.8, maxSeconds: 30, minFps: 23.8 });
    expect(flashVideo.minPixels).toBeUndefined();
    expect(audio).toMatchObject({ max: 5, minSeconds: 1.8, maxSeconds: 30, maxTotalSeconds: 30, maxBytes: 15_000_000 });
    expect(referenceClipFileError(video, { type: 'video/mp4', size: 100_000_001, name: 'a.mp4' })).toMatch(/up to/);
    expect(referenceClipProbeError(video, { durationSeconds: 1.5, width: 1280, height: 720 })).toMatch(/seconds/);
    expect(referenceClipProbeError(video, { durationSeconds: 10, width: 1280, height: 720 })).toBeNull();
    expect(referenceClipProbeError(video, { durationSeconds: 10, width: 640, height: 360 })).not.toBeNull();
    expect(referenceClipProbeError(flashVideo, { durationSeconds: 10, width: 640, height: 360 })).toBeNull();
    expect(referenceClipProbeError(video, { durationSeconds: 10, width: 1920, height: 1080 }, 25)).toMatch(/30 seconds or shorter/);
    expect(referenceClipSetError(SEEDANCE_26_REFERENCE_CLIPS, { images: 0, videos: 0, audios: 1 })).toBeNull();
    expect(referenceClipSetError(SEEDANCE_26_FLASH_REFERENCE_CLIPS, { images: 10, videos: 5, audios: 5 })).toBeNull();
  });
});

describe('Seedance 2.6 edit payload', () => {
  const source = id(42);

  it('edits with operation edit, duration auto and the tier, reference images beside the source', async () => {
    const task = await adapterTask({ inputMode: 'edit', sourceVideo: source, resolution: '4k', images: [PNG], prompt: 'Recolour @Video1 like @Image1' });
    expect(task).toMatchObject({ model: FULL, inputs: { video: source, referenceImages: [PNG] }, settings: { operation: 'edit' }, duration: 'auto', resolution: '4k', outputFormat: 'MP4', includeCost: true });
    expect(task.width).toBeUndefined();
    expect(task.inputs).not.toHaveProperty('frameImages');
  });

  it('runs through the studio route at each published tier, and refuses 480p, a 4K Flash edit, a draft and a short prompt', async () => {
    const body = { inputMode: 'edit', sourceVideo: source, prompt: 'Restyle @Video1 as clay' };
    expect(await routeTask({ ...body, size: '1080p' })).toMatchObject({ resolution: '1080p', duration: 'auto', settings: { operation: 'edit' } });
    expect(await routeTask({ ...body, size: '4K' })).toMatchObject({ resolution: '4k' });
    expect(await routeTask({ ...body, model: FLASH, size: '720p' })).toMatchObject({ model: FLASH, resolution: '720p' });
    expect(await routeError({ ...body, size: '480p' })).toBeTruthy();
    expect(await routeError({ ...body, model: FLASH, size: '4K' })).toBeTruthy();
    expect(await routeError({ ...body, size: '720p', durationSeconds: 6 })).toMatch(/inherit source duration/);
    expect(await routeError({ ...body, size: '720p', prompt: 'x' })).toMatch(/at least 2 characters/);
    expect(await adapterError({ inputMode: 'edit', sourceVideo: source, resolution: '480p' })).toBe('Invalid video edit settings.');
    expect(await adapterError({ model: FLASH, inputMode: 'edit', sourceVideo: source, resolution: '4k' })).toBe('Invalid video edit settings.');
    expect(await adapterError({ inputMode: 'edit', sourceVideo: source, resolution: '480p', draft: true })).toBeTruthy();
    expect(await adapterError({ model: FLASH, inputMode: 'edit', sourceVideo: source, resolution: '720p', draft: true })).toMatch(/only available for Seedance 2\.5/);
    expect(await adapterError({ inputMode: 'edit', sourceVideo: source, resolution: '720p', prompt: 'x' })).toMatch(/2 to 50,000 characters/);
  });
});

describe('Seedance 2.6 schema rules', () => {
  const base = { taskType: 'videoInference', model: FULL, positivePrompt: 'Go now' };

  it('accepts what the schema accepts', () => {
    expect(seedance26TaskError({ ...base, width: 1280, height: 720, duration: 5 })).toBeNull();
    expect(seedance26TaskError({ ...base, resolution: '4k', inputs: { frameImages: [PNG, PNG] } })).toBeNull();
    expect(seedance26TaskError({ ...base, width: 1920, height: 1080, inputs: { referenceImages: [PNG], referenceVideos: [id(1)], referenceAudios: [id(2)] } })).toBeNull();
    expect(seedance26TaskError({ ...base, resolution: '720p', duration: 'auto', inputs: { video: id(3) }, settings: { operation: 'edit' } })).toBeNull();
    expect(seedance26TaskError({ ...base, resolution: '720p', inputs: { referenceAudios: [id(4)] }, settings: { operation: 'reference', audio: false, bitrateMode: 'high' } })).toBeNull();
    expect(seedance26TaskError({ ...base, positivePrompt: undefined, inputs: { frameImages: [PNG] }, resolution: '720p' })).toBeNull();
  });

  it('refuses each allOf rule with a reason', () => {
    expect(seedance26TaskError({ ...base, resolution: '720p', width: 1280, height: 720 })).toMatch(/not both/);
    expect(seedance26TaskError({ ...base, width: 1280, height: 720, inputs: { video: id(1) } })).toMatch(/Send a resolution/);
    expect(seedance26TaskError({ ...base, resolution: '720p', inputs: { frameImages: [PNG], referenceImages: [PNG] } })).toMatch(/cannot take frame images/);
    expect(seedance26TaskError({ ...base, resolution: '720p', inputs: { frameImages: [PNG], video: id(1) } })).toMatch(/cannot take frame images/);
    expect(seedance26TaskError({ ...base, resolution: '720p', settings: { operation: 'extend' } })).toMatch(/needs a source video to extend/);
    expect(seedance26TaskError({ ...base, resolution: '720p', inputs: { video: id(1) }, settings: { operation: 'edit' }, duration: 5 })).toMatch(/duration "auto"/);
    expect(seedance26TaskError({ ...base, resolution: '720p', inputs: { video: id(1), referenceImages: [PNG] }, settings: { operation: 'reference' } })).toMatch(/no source video/);
    expect(seedance26TaskError({ ...base, resolution: '720p', settings: { draft: true } })).toMatch(/no settings\.draft/);
    expect(seedance26TaskError({ ...base, resolution: '720p', settings: { quality: 'fast' } })).toMatch(/no settings\.quality/);
    expect(seedance26TaskError({ ...base, resolution: '720p', settings: { bitrateMode: 'ultra' } })).toMatch(/bitrate/);
    expect(seedance26TaskError({ ...base, resolution: '720p', inputs: { draftId: 'x' } })).toMatch(/no inputs\.draftId/);
    expect(seedance26TaskError({ ...base, positivePrompt: undefined, width: 1280, height: 720 })).toMatch(/needs a prompt/);
    expect(seedance26TaskError({ ...base, model: FLASH, resolution: '4k' })).toMatch(/720p or 1080p/);
    expect(seedance26TaskError({ ...base, resolution: '480p' })).toMatch(/720p or 1080p or 4K/);
    expect(seedance26TaskError({ ...base, model: 'bytedance:seedance@2.5' })).toMatch(/Not a Seedance 2\.6/);
  });
});

describe('Seedance 2.6 for agents', () => {
  const descriptors = describeModels(['runware']);

  it('lists sizes, a 4–30 duration, the audio switch, clip caps and edit tiers', () => {
    for (const [modelId, images, clips, editSizes] of [[FULL, 30, 10, ['720p', '1080p', '4K']], [FLASH, 10, 5, ['720p', '1080p']]] as const) {
      const descriptor = descriptors.find((entry) => entry.modelId === modelId)!;
      const model = findModel('runware', modelId)!;
      expect(descriptor).toMatchObject({ label: model.label, mediaType: 'video', price: model.price });
      expect(descriptor.modes.map((mode) => mode.mode)).toEqual(['text', 'image', 'frames', 'reference', 'edit']);
      const text = descriptor.modes.find((mode) => mode.mode === 'text')!;
      expect(text.fields.find((field) => field.key === 'durationSeconds')).toMatchObject({ type: 'number', min: 4, max: 30, default: 5 });
      expect(text.fields.find((field) => field.key === 'size')).toMatchObject({ default: '720p · 16:9' });
      expect(text.fields.find((field) => field.key === 'audio')).toMatchObject({ type: 'boolean' });
      expect(text.fields.find((field) => field.key === 'draft')).toBeUndefined();
      const reference = descriptor.modes.find((mode) => mode.mode === 'reference')!;
      expect(reference).toMatchObject({ references: { min: 1, max: images }, clips: { video: { max: clips }, audio: { max: clips }, audioRequiresVisual: false } });
      expect(checkReferences(reference, 0, false, { videos: 0, audios: 1 })).toBeNull();
      expect(checkReferences(reference, 0, false, { videos: clips + 1, audios: 0 })).toMatch(new RegExp(`up to ${clips} reference videos`));
      expect(descriptor.modes.find((mode) => mode.mode === 'frames')).toMatchObject({ references: { min: 2, max: 2 } });
      const edit = descriptor.modes.find((mode) => mode.mode === 'edit')!;
      expect(edit.sourceVideo).toBe(true);
      expect(edit.fields.find((field) => field.key === 'size')?.options?.map((option) => option.value)).toEqual([...editSizes]);
    }
  });
});
