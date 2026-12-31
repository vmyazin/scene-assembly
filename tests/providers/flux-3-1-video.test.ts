// tests/providers/flux-3-1-video.test.ts
/**
 * FLUX 3.1 Video on Runware (`bfl:flux@3.1-video`), read 2026-12-10 from
 * https://runware.ai/docs/models/bfl-flux-3-1-video and its schema.json.
 * Every Runware call here is a mocked fetch; nothing is generated or billed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/providers/video/route';
import { checkReferences, describeModels } from '@/lib/account/model-schema';
import { providerVideoSpecs } from '@/lib/models/listbox-specs';
import {
  FLUX_31_VIDEO_LIST_USD,
  FLUX_31_VIDEO_MODEL,
  PROVIDER_MODELS,
  findModel,
  modelsFor,
  resolveDuration,
} from '@/lib/providers/catalog';
import {
  FLUX_31_VIDEO_25_PROMOTION,
  FLUX_31_VIDEO_MODEL_ID,
  FLUX_31_VIDEO_PROMOTION,
  MODEL_PROMOTIONS,
  modelPromotionAt,
  nextPromotionBoundary,
  withModelSale,
} from '@/lib/providers/model-promotions';
import { RUNWARE_FLUX_31_VIDEO_DIMENSIONS } from '@/lib/providers/output-size';
import {
  FLUX_31_VIDEO_REFERENCE_CLIPS,
  REFERENCE_AUDIO_MAX_BYTES,
  REFERENCE_VIDEO_MAX_BYTES,
  referenceClipFileError,
  referenceClipProbeError,
  referenceClipSetError,
} from '@/lib/providers/reference-clips';
import { runwareCreateVideo } from '@/lib/providers/runware';
import type { VideoRequest } from '@/lib/providers/types';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const MODEL = 'bfl:flux@3.1-video';
const model = findModel('runware', MODEL)!;
const TIERS = ['720p', '1080p', '2K', '4K'] as const;
const WIRE_TIER: Record<string, string> = { '720p': '720p', '1080p': '1080p', '2K': '2k', '4K': '4k' };
const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '9:21', '2:1'];
const PNG = 'data:image/png;base64,AAAA';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const SALE_START = Date.parse('2026-12-09T00:00:00Z');
const SALE_END = Date.parse('2026-12-23T16:00:00Z');
const DURING = Date.parse('2026-12-10T12:00:00Z');
/** The second phase, 25% off, opens where the first closes. */
const SALE_25_START = SALE_END;
const SALE_25_END = Date.parse('2027-01-06T16:00:00Z');
const DURING_25 = Date.parse('2026-12-30T12:00:00Z');

/** The page's own sale figures, by row, mode and tier. */
const SALE_USD = {
  text: {
    quality: { '720p': 0.06, '1080p': 0.11, '2K': 0.14, '4K': 0.205 },
    fast: { '720p': 0.05, '1080p': 0.10, '2K': 0.13, '4K': 0.195 },
  },
  reference: {
    quality: { '720p': 0.065, '1080p': 0.115, '2K': 0.15, '4K': 0.22 },
    fast: { '720p': 0.055, '1080p': 0.105, '2K': 0.14, '4K': 0.21 },
  },
} as const;

/** The schema's exact `saleAmount` figures for the 25% phase (read 2026-12-24). */
const SALE_25_USD = {
  text: {
    quality: { '720p': 0.09, '1080p': 0.165, '2K': 0.21, '4K': 0.3075 },
    fast: { '720p': 0.075, '1080p': 0.15, '2K': 0.195, '4K': 0.2925 },
  },
  reference: {
    quality: { '720p': 0.0975, '1080p': 0.1725, '2K': 0.225, '4K': 0.33 },
    fast: { '720p': 0.0825, '1080p': 0.1575, '2K': 0.21, '4K': 0.315 },
  },
} as const;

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
    body: JSON.stringify({ operation: 'create', provider: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'A pipe organ bellows rises', ...body }),
  }) as never);
}

/** Through the studio's own route, as the browser workspace sends it. */
async function routeTask(body: Record<string, unknown>) {
  const fetchMock = mockRunware();
  const response = await post(body);
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
  return sentTask(fetchMock);
}

async function adapterTask(request: Omit<VideoRequest, 'apiKey' | 'model' | 'prompt'>) {
  const fetchMock = mockRunware();
  await runwareCreateVideo({ apiKey: 'rw-key', model: MODEL, prompt: 'p', ...request });
  return sentTask(fetchMock);
}

/** No audio switch exists on this model: nothing audio-shaped may be written except the reference list. */
function expectNoAudioSetting(task: Record<string, unknown>) {
  expect(task.audio).toBeUndefined();
  expect(task.providerSettings).toBeUndefined();
  expect(JSON.stringify(task)).not.toMatch(/generateAudio|"audio"|keepOriginalSound|preserveAudio/);
}

describe('FLUX 3.1 Video in the catalog', () => {
  it('uses the vendor id verbatim and offers text, a first frame and references', () => {
    expect(FLUX_31_VIDEO_MODEL).toBe(MODEL);
    expect(FLUX_31_VIDEO_MODEL_ID).toBe(MODEL);
    expect(model).toMatchObject({
      label: 'FLUX 3.1 Video', fileCode: 'flux-3_1-video', kind: 'video', modes: ['text', 'image', 'reference'],
      maxInputImages: 8, maxPromptLength: 10_922, tierWithInputs: 'media',
      duration: { type: 'range', min: 5, max: 20, default: 5 },
    });
    // No Edit video mode yet (follow-up), no last frame, no audio switch.
    expect(model.modes).not.toContain('edit');
    expect(model.modes).not.toContain('frames');
    expect(model.videoEdit).toBeUndefined();
    expect(model.supportsAudio).toBeUndefined();
    expect(model.aspectRatios).toBeUndefined();
    expect(model.note).toMatch(/always with sound/);
    expect(model.note).toMatch(/Keep video 1 exactly as it is/);
    expect(model.note).toMatch(/Video 1 is the motion only/);
  });

  it('takes one first frame, or up to 8 reference images that cannot ride beside a frame', () => {
    expect(model.videoInputs?.image).toEqual({ field: 'frameImages', maxImages: 1 });
    expect(model.videoInputs?.reference).toMatchObject({ field: 'referenceImages', maxImages: 8, clientMaxImages: 5, promptSyntax: 'image-index', mediaIds: true });
    expect(model.videoInputs?.reference?.combinesWithFrames).toBeUndefined();
  });

  it('offers Fast and Quality as settings.mode, defaulting to the vendor default', () => {
    expect(model.qualities).toMatchObject({ default: 'quality', field: 'mode', label: 'Mode' });
    expect(model.qualities?.options).toEqual([{ label: 'Fast', value: 'fast' }, { label: 'Quality', value: 'quality' }]);
  });

  it('lists every pair of the vendor’s dimension table, 720p 16:9 first', () => {
    expect(model.sizes).toHaveLength(32);
    expect(model.sizes?.[0]).toEqual({ label: '720p · 16:9', width: 1280, height: 704 });
    for (const tier of TIERS) {
      expect(Object.keys(RUNWARE_FLUX_31_VIDEO_DIMENSIONS[tier]).sort()).toEqual([...RATIOS].sort());
      for (const ratio of RATIOS) {
        const [width, height] = RUNWARE_FLUX_31_VIDEO_DIMENSIONS[tier][ratio];
        expect(model.sizes).toContainEqual({ label: `${tier} · ${ratio}`, width, height });
      }
    }
    // Spot checks against the page's table.
    expect(RUNWARE_FLUX_31_VIDEO_DIMENSIONS['720p']['21:9']).toEqual([1440, 608]);
    expect(RUNWARE_FLUX_31_VIDEO_DIMENSIONS['1080p']['16:9']).toEqual([1920, 1088]);
    expect(RUNWARE_FLUX_31_VIDEO_DIMENSIONS['2K']['2:1']).toEqual([2720, 1376]);
    expect(RUNWARE_FLUX_31_VIDEO_DIMENSIONS['4K']['9:21']).toEqual([1856, 4352]);
  });

  it('stores Runware’s list prices, not the sale, with a separate reference row', () => {
    expect(FLUX_31_VIDEO_LIST_USD.text).toEqual({
      quality: { '720p': 0.12, '1080p': 0.22, '2K': 0.28, '4K': 0.41 },
      fast: { '720p': 0.10, '1080p': 0.20, '2K': 0.26, '4K': 0.39 },
    });
    expect(FLUX_31_VIDEO_LIST_USD.reference).toEqual({
      quality: { '720p': 0.13, '1080p': 0.23, '2K': 0.30, '4K': 0.44 },
      fast: { '720p': 0.11, '1080p': 0.21, '2K': 0.28, '4K': 0.42 },
    });
    expect(model.rate).toMatchObject({ per: 'second', usdByQuality: FLUX_31_VIDEO_LIST_USD.text, usdByResolution: FLUX_31_VIDEO_LIST_USD.text.quality });
    expect(model.referenceRate).toMatchObject({ per: 'second', usdByQuality: FLUX_31_VIDEO_LIST_USD.reference, usdByResolution: FLUX_31_VIDEO_LIST_USD.reference.quality });
    expect(model.price).toMatch(/^\$0\.12 \/ s @ quality 720p/);
  });

  it('sits after the other Runware video models, so the first-run choice does not move', () => {
    const videos = modelsFor('runware', 'video');
    // LTX-2.3 Pro (2026-12-14) and Vidu Q4 Preview (2026-12-31) were added after it.
    expect(videos.at(-3)?.id).toBe(MODEL);
    expect(videos.at(-2)?.id).toBe('lightricks:ltx@2.3-pro');
    expect(videos.at(-1)?.id).toBe('vidu:q4@preview');
    expect(videos[0].id).not.toBe(MODEL);
    const ids = PROVIDER_MODELS.runware.map((entry) => entry.id);
    expect(ids.indexOf(MODEL)).toBeGreaterThan(ids.indexOf('klingai:kling-video@4.0-flash'));
  });
});

describe('FLUX 3.1 Video reference clips', () => {
  const { video, audio } = FLUX_31_VIDEO_REFERENCE_CLIPS;

  it('takes video and audio in Reference mode only, 8 of each and 8 files in total', () => {
    expect(model.referenceClips).toBe(FLUX_31_VIDEO_REFERENCE_CLIPS);
    expect(FLUX_31_VIDEO_REFERENCE_CLIPS).toMatchObject({ modes: ['reference'], audioRequiresVisual: false, maxFiles: 8 });
    expect(video).toMatchObject({ max: 8, maxSeconds: 20, formatsLabel: 'MP4 or MOV' });
    expect(audio).toMatchObject({ max: 8, maxSeconds: 20 });
  });

  it('never allows more bytes than the vendor (50 MiB video, 20 MiB audio) or the app', () => {
    expect(video!.maxBytes).toBe(52_428_800);
    expect(video!.maxBytes).toBeLessThanOrEqual(REFERENCE_VIDEO_MAX_BYTES);
    expect(audio!.maxBytes).toBeLessThanOrEqual(20 * 1024 * 1024);
    expect(audio!.maxBytes).toBeLessThanOrEqual(REFERENCE_AUDIO_MAX_BYTES);
    expect(referenceClipFileError(video!, { type: 'video/mp4', size: 52_428_800, name: 'a.mp4' })).toBeNull();
    expect(referenceClipFileError(video!, { type: 'video/mp4', size: 52_428_801, name: 'a.mp4' })).toMatch(/MP4 or MOV/);
    expect(referenceClipFileError(video!, { type: 'video/webm', size: 1000, name: 'a.webm' })).toMatch(/MP4 or MOV/);
  });

  it('refuses a clip over 20 seconds, video or audio', () => {
    expect(referenceClipProbeError(video!, { durationSeconds: 20 })).toBeNull();
    expect(referenceClipProbeError(video!, { durationSeconds: 21 })).toMatch(/1–20 seconds/);
    expect(referenceClipProbeError(audio!, { durationSeconds: 25 })).toMatch(/1–20 seconds/);
    // No combined bound is published: eight 20-second clips are fine.
    expect(referenceClipProbeError(video!, { durationSeconds: 20 }, 140)).toBeNull();
  });

  it('counts images, videos and audio against one total of 8', () => {
    expect(referenceClipSetError(FLUX_31_VIDEO_REFERENCE_CLIPS, { images: 5, videos: 2, audios: 1 })).toBeNull();
    expect(referenceClipSetError(FLUX_31_VIDEO_REFERENCE_CLIPS, { images: 0, videos: 8, audios: 0 })).toBeNull();
    expect(referenceClipSetError(FLUX_31_VIDEO_REFERENCE_CLIPS, { images: 5, videos: 3, audios: 1 })).toMatch(/up to 8 references in total.*Remove 1/);
    // Audio alone is a valid reference.
    expect(referenceClipSetError(FLUX_31_VIDEO_REFERENCE_CLIPS, { images: 0, videos: 0, audios: 1 })).toBeNull();
  });
});

describe('FLUX 3.1 Video request bodies', () => {
  it('text: the size’s width and height, an explicit whole duration and settings.mode, never resolution', async () => {
    const task = await routeTask({ inputMode: 'text', size: '1080p · 9:16', durationSeconds: 9, quality: 'fast' });
    expect(task).toMatchObject({
      taskType: 'videoInference', model: MODEL, width: 1088, height: 1920, duration: 9,
      settings: { mode: 'fast' }, deliveryMethod: 'async', includeCost: true,
    });
    expect(task.resolution).toBeUndefined();
    expect(task.inputs).toBeUndefined();
    expectNoAudioSetting(task);
  });

  it('writes settings.mode: quality when no mode, or an unlisted one, reaches the adapter', async () => {
    expect((await adapterTask({ inputMode: 'text', width: 1280, height: 704, durationSeconds: 5 })).settings).toEqual({ mode: 'quality' });
    expect((await adapterTask({ inputMode: 'text', width: 1280, height: 704, durationSeconds: 5, quality: 'medium' })).settings).toEqual({ mode: 'quality' });
    // The default size and length: 720p 16:9 for 5 seconds.
    const bare = await routeTask({ inputMode: 'text' });
    expect(bare).toMatchObject({ width: 1280, height: 704, duration: 5, settings: { mode: 'quality' } });
  });

  it('refuses a mode the model does not publish at the route', async () => {
    mockRunware();
    const response = await post({ inputMode: 'text', quality: 'medium' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/"medium" is not a mode FLUX 3\.1 Video publishes/);
  });

  it('always sends a whole duration inside 5–20', async () => {
    expect((await routeTask({ inputMode: 'text', durationSeconds: 7.6 })).duration).toBe(8);
    expect((await routeTask({ inputMode: 'text', durationSeconds: 30 })).duration).toBe(20);
    expect((await routeTask({ inputMode: 'text', durationSeconds: 2 })).duration).toBe(5);
    expect(resolveDuration('runware', MODEL, undefined, 'reference')).toBe(5);
  });

  it('image: one first frame as frameImages, with the resolution tier and no width/height', async () => {
    const task = await routeTask({ inputMode: 'image', images: [PNG], size: '2K · 1:1', durationSeconds: 6, quality: 'quality' });
    expect(task.inputs).toEqual({ frameImages: [PNG] });
    expect(task).toMatchObject({ resolution: '2k', duration: 6, settings: { mode: 'quality' } });
    expect(task.width).toBeUndefined();
    expect(task.height).toBeUndefined();
    expectNoAudioSetting(task);
  });

  it('image: refuses a second frame (no last frame on this model)', async () => {
    mockRunware();
    const response = await post({ inputMode: 'image', images: [PNG, PNG] });
    expect(response.status).toBe(400);
  });

  it('reference: images, videos and audio in their own lists, with the tier and never frameImages', async () => {
    const task = await routeTask({
      inputMode: 'reference', images: [PNG, PNG], referenceVideos: [id(1)], referenceAudios: [id(2)],
      size: '4K · 21:9', durationSeconds: 12, quality: 'fast',
    });
    expect(task.inputs).toEqual({ referenceImages: [PNG, PNG], referenceVideos: [id(1)], referenceAudios: [id(2)] });
    expect(task).toMatchObject({ resolution: '4k', duration: 12, settings: { mode: 'fast' } });
    expect(task.width).toBeUndefined();
    expect(task.height).toBeUndefined();
    expectNoAudioSetting(task);
  });

  it('reference: a clip alone (an edit or a motion transfer) sends the tier, so the clip sets the shape', async () => {
    const task = await routeTask({ inputMode: 'reference', referenceVideos: [id(3)], size: '720p · 16:9', durationSeconds: 6 });
    expect(task.inputs).toEqual({ referenceVideos: [id(3)] });
    expect(task).toMatchObject({ resolution: '720p', duration: 6, settings: { mode: 'quality' } });
    expect(task.width).toBeUndefined();
  });

  it('reference: audio alone has no shape, so the chosen pair is sent and never beside resolution', async () => {
    const task = await routeTask({ inputMode: 'reference', referenceAudios: [id(4)], size: '1080p · 9:16', durationSeconds: 10 });
    expect(task.inputs).toEqual({ referenceAudios: [id(4)] });
    expect(task).toMatchObject({ width: 1088, height: 1920, duration: 10 });
    expect(task.resolution).toBeUndefined();
  });

  it('never sends resolution together with width/height, in any mode', async () => {
    const bodies = [
      { inputMode: 'text', size: '2K · 4:3' },
      { inputMode: 'image', images: [PNG], size: '2K · 4:3' },
      { inputMode: 'reference', images: [PNG], size: '2K · 4:3' },
      { inputMode: 'reference', referenceVideos: [id(5)], size: '2K · 4:3' },
      { inputMode: 'reference', referenceAudios: [id(6)], size: '2K · 4:3' },
    ];
    for (const body of bodies) {
      const task = await routeTask(body);
      const pixels = task.width !== undefined || task.height !== undefined;
      expect(pixels && task.resolution !== undefined, JSON.stringify(body)).toBe(false);
      expect(pixels || task.resolution !== undefined, JSON.stringify(body)).toBe(true);
    }
  });

  it('never sends frameImages beside a reference list', async () => {
    await expect(adapterTask({ inputMode: 'image', inputField: 'frameImages', images: [PNG], referenceVideos: [id(7)] }))
      .rejects.toThrow(/cannot be combined/);
    await expect(adapterTask({ inputMode: 'image', inputField: 'frameImages', images: [PNG], referenceAudios: [id(8)] }))
      .rejects.toThrow(/cannot be combined/);
    await expect(adapterTask({ inputMode: 'reference', inputField: 'referenceImages', images: [PNG], firstFrame: PNG }))
      .rejects.toThrow(/first frame and references/);
    // Clips are refused in Image mode at the route, before any upload is billed.
    mockRunware();
    const response = await post({ inputMode: 'image', images: [PNG], referenceVideos: [id(9)] });
    expect(response.status).toBe(400);
    // And a first frame beside references is refused at the route too.
    const chained = await post({ inputMode: 'reference', images: [PNG], firstFrame: PNG });
    expect(chained.status).toBe(400);
  });

  it('refuses more than 8 references in total, and more than 8 images', async () => {
    mockRunware();
    const tooMany = await post({ inputMode: 'reference', images: [PNG, PNG, PNG, PNG], referenceVideos: [id(1), id(2), id(3)], referenceAudios: [id(4), id(5)] });
    expect(tooMany.status).toBe(400);
    expect((await tooMany.json()).error).toMatch(/up to 8 references in total/);
    const nineImages = await post({ inputMode: 'reference', images: Array.from({ length: 9 }, () => PNG) });
    expect(nineImages.status).toBe(400);
    const eight = await routeTask({ inputMode: 'reference', images: [PNG, PNG, PNG, PNG], referenceVideos: [id(1), id(2)], referenceAudios: [id(3), id(4)] });
    expect((eight.inputs as Record<string, unknown[]>).referenceImages).toHaveLength(4);
  });

  it('refuses reference clips in Text mode (they would bill at the reference rate)', async () => {
    mockRunware();
    const response = await post({ inputMode: 'text', referenceVideos: [id(1)] });
    expect(response.status).toBe(400);
  });

  it('leaves Seedance 2.5 bodies without settings', async () => {
    const fetchMock = mockRunware();
    await runwareCreateVideo({ apiKey: 'k', model: 'bytedance:seedance@2.5', prompt: 'p', inputMode: 'text', width: 1280, height: 720, durationSeconds: 5, quality: 'fast' });
    expect(sentTask(fetchMock).settings).toBeUndefined();
  });
});

describe('FLUX 3.1 Video pricing: the estimate is the charge', () => {
  const estimate = (at: number, quality: string, size: string, inputMode: string, seconds: number) =>
    resolveCatalogRate(withModelSale(model, at), seconds, 1, { quality, size, inputMode, pricedAt: at, inputImages: inputMode === 'reference' ? 2 : inputMode === 'image' ? 1 : 0 }).costUsd;

  it('prices quality × resolution × reference × duration at the list rate times the seconds sent', async () => {
    for (const row of ['text', 'image', 'reference'] as const) {
      const table = row === 'reference' ? FLUX_31_VIDEO_LIST_USD.reference : FLUX_31_VIDEO_LIST_USD.text;
      for (const quality of ['quality', 'fast'] as const) {
        for (const tier of TIERS) {
          for (const seconds of [5, 9, 13, 20]) {
            const size = `${tier} · 16:9`;
            expect(estimate(SALE_25_END, quality, size, row, seconds), `${row} ${quality} ${tier} ${seconds}`).toBeCloseTo(table[quality][tier] * seconds, 10);
          }
        }
      }
    }
  });

  it('names in the request the same mode, tier and seconds the estimate priced', async () => {
    for (const quality of ['quality', 'fast']) {
      for (const tier of TIERS) {
        const size = `${tier} · 1:1`;
        const text = await routeTask({ inputMode: 'text', size, durationSeconds: 11, quality });
        expect(text).toMatchObject({ duration: 11, settings: { mode: quality } });
        expect([text.width, text.height]).toEqual(RUNWARE_FLUX_31_VIDEO_DIMENSIONS[tier]['1:1']);
        const ref = await routeTask({ inputMode: 'reference', images: [PNG], size, durationSeconds: 11, quality });
        expect(ref).toMatchObject({ duration: 11, resolution: WIRE_TIER[tier], settings: { mode: quality } });
      }
    }
  });

  it('matches the page’s example costs (list)', () => {
    expect(estimate(SALE_25_END, 'quality', '720p · 16:9', 'text', 9)).toBeCloseTo(1.08, 10);
    expect(estimate(SALE_25_END, 'quality', '720p · 16:9', 'image', 5)).toBeCloseTo(0.60, 10);
    expect(estimate(SALE_25_END, 'quality', '1080p · 16:9', 'reference', 5)).toBeCloseTo(1.15, 10);
  });

  it('bills a first frame at the T2V & I2V rate, not the reference one', () => {
    expect(estimate(SALE_25_END, 'fast', '2K · 16:9', 'image', 10)).toBeCloseTo(2.6, 10);
    expect(estimate(SALE_25_END, 'fast', '2K · 16:9', 'reference', 10)).toBeCloseTo(2.8, 10);
  });

  it('prices nothing it cannot know: no size, or no duration', () => {
    expect(resolveCatalogRate(model, undefined, 1, { quality: 'quality', size: '720p · 16:9' }).costUsd).toBeNull();
    expect(resolveCatalogRate(model, 5, 1, { quality: 'quality' }).costUsd).toBeNull();
  });
});

describe('FLUX 3.1 Video launch sale', () => {
  const cost = (at: number, quality: 'quality' | 'fast', tier: typeof TIERS[number], inputMode: 'text' | 'image' | 'reference', seconds = 10) =>
    resolveCatalogRate(withModelSale(model, at), seconds, 1, { quality, size: `${tier} · 16:9`, inputMode, inputImages: 1 }).costUsd;

  it('carries the page’s instant and its launch date, and is registered', () => {
    expect(FLUX_31_VIDEO_PROMOTION.modelIds).toEqual([MODEL]);
    expect(FLUX_31_VIDEO_PROMOTION.startsAt).toBe(SALE_START);
    expect(FLUX_31_VIDEO_PROMOTION.endsAt).toBe(SALE_END);
    expect(MODEL_PROMOTIONS).toContain(FLUX_31_VIDEO_PROMOTION);
    expect(FLUX_31_VIDEO_PROMOTION.rate.usdByQuality).toEqual(SALE_USD.text);
    expect(FLUX_31_VIDEO_PROMOTION.referenceRate?.usdByQuality).toEqual(SALE_USD.reference);
  });

  it('prices every row, mode and tier at the sale figures inside the window', () => {
    for (const quality of ['quality', 'fast'] as const) {
      for (const tier of TIERS) {
        expect(cost(DURING, quality, tier, 'text')).toBeCloseTo(SALE_USD.text[quality][tier] * 10, 10);
        expect(cost(DURING, quality, tier, 'image')).toBeCloseTo(SALE_USD.text[quality][tier] * 10, 10);
        expect(cost(DURING, quality, tier, 'reference')).toBeCloseTo(SALE_USD.reference[quality][tier] * 10, 10);
      }
    }
  });

  it('opens at launch and closes at the instant, to the millisecond', () => {
    expect(modelPromotionAt(MODEL, SALE_START - 1)).toBeUndefined();
    expect(modelPromotionAt(MODEL, SALE_START)).toBe(FLUX_31_VIDEO_PROMOTION);
    expect(modelPromotionAt(MODEL, SALE_END - 1)).toBe(FLUX_31_VIDEO_PROMOTION);
    // The 25% phase takes over at the same instant, so there is no list gap.
    expect(modelPromotionAt(MODEL, SALE_END)).toBe(FLUX_31_VIDEO_25_PROMOTION);
    expect(withModelSale(model, SALE_START - 1)).toBe(model);
    expect(withModelSale(model, SALE_END - 1)).not.toBe(model);
    expect(cost(SALE_END - 1, 'quality', '4K', 'reference')).toBeCloseTo(2.2, 10);
    expect(cost(SALE_END, 'quality', '4K', 'reference')).toBeCloseTo(3.3, 10);
    expect(cost(SALE_START - 1, 'fast', '720p', 'text')).toBeCloseTo(1.0, 10);
  });

  it('keeps a job saved during the sale at the 50% price after it ends, in the 25% phase and after it', () => {
    const savedAt = DURING;
    const values = { quality: 'fast', size: '1080p · 16:9', inputMode: 'reference', inputImages: 1 };
    vi.useFakeTimers();
    for (const now of [SALE_END + 86_400_000, SALE_25_END + 86_400_000]) {
      vi.setSystemTime(now);
      const figure = resolveCatalogRate(withModelSale(model, savedAt), 8, 1, { ...values, pricedAt: savedAt });
      expect(figure.costUsd).toBeCloseTo(0.105 * 8, 10);
    }
    vi.setSystemTime(SALE_END + 86_400_000);
    expect(resolveCatalogRate(withModelSale(model), 8, 1, values).costUsd).toBeCloseTo(0.1575 * 8, 10);
    vi.setSystemTime(SALE_25_END + 86_400_000);
    expect(resolveCatalogRate(withModelSale(model), 8, 1, values).costUsd).toBeCloseTo(0.21 * 8, 10);
  });

  it('flips the picker row, the button estimate and the agent list with the real clock: 50%, 25%, list', () => {
    const fromCell = (mode?: string) => {
      const cell = providerVideoSpecs(withModelSale(model), mode)[3];
      return cell.kind === 'text' ? cell.value : undefined;
    };
    const listed = () => describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;
    const button = () => resolveCatalogRate(withModelSale(model), 5, 1, { quality: 'quality', size: '720p · 16:9', inputMode: 'text' }).costUsd;
    vi.useFakeTimers();
    vi.setSystemTime(SALE_END - 1000);
    expect(fromCell()).toBe('$0.05/s');
    expect(fromCell('reference')).toBe('$0.055/s');
    expect(button()).toBeCloseTo(0.3, 10);
    expect(listed().price).toMatch(/^\$0\.06 \/ s @ quality 720p/);
    expect(listed().note).toMatch(/50% off through Dec 23/);
    vi.setSystemTime(SALE_END);
    expect(fromCell()).toBe('$0.075/s');
    expect(fromCell('reference')).toBe('$0.0825/s');
    expect(button()).toBeCloseTo(0.45, 10);
    expect(listed().price).toMatch(/^\$0\.09 \/ s @ quality 720p/);
    expect(listed().note).toMatch(/25% off through Jan 6/);
    expect(listed().note).not.toMatch(/50% off/);
    vi.setSystemTime(SALE_25_END);
    expect(fromCell()).toBe('$0.10/s');
    expect(fromCell('reference')).toBe('$0.11/s');
    expect(button()).toBeCloseTo(0.6, 10);
    expect(listed().price).toBe(model.price);
    expect(listed().note).not.toMatch(/% off/);
  });

  it('is a boundary open tabs redraw at', () => {
    expect(nextPromotionBoundary(Date.parse('2026-12-08T12:00:00Z'))).toBe(SALE_START);
    expect(nextPromotionBoundary(Date.parse('2026-12-20T00:00:00Z'))).toBe(SALE_END);
    expect(nextPromotionBoundary(Date.parse('2027-01-01T00:00:00Z'))).toBe(SALE_25_END);
    expect(nextPromotionBoundary(SALE_25_END - 1)).toBe(SALE_25_END);
  });
});

describe('FLUX 3.1 Video second phase: 25% off to Jan 6, 2027', () => {
  const cost = (at: number, quality: 'quality' | 'fast', tier: typeof TIERS[number], inputMode: 'text' | 'image' | 'reference', seconds = 10) =>
    resolveCatalogRate(withModelSale(model, at), seconds, 1, { quality, size: `${tier} · 16:9`, inputMode, inputImages: 1, pricedAt: at }).costUsd;

  it('starts where the 50% window ends, ends at the schema’s endsAt, and is registered', () => {
    expect(FLUX_31_VIDEO_25_PROMOTION.modelIds).toEqual([MODEL]);
    expect(FLUX_31_VIDEO_25_PROMOTION.startsAt).toBe(FLUX_31_VIDEO_PROMOTION.endsAt);
    expect(new Date(FLUX_31_VIDEO_25_PROMOTION.startsAt).toISOString()).toBe('2026-12-23T16:00:00.000Z');
    expect(new Date(FLUX_31_VIDEO_25_PROMOTION.endsAt).toISOString()).toBe('2027-01-06T16:00:00.000Z');
    expect(MODEL_PROMOTIONS).toContain(FLUX_31_VIDEO_25_PROMOTION);
    expect(MODEL_PROMOTIONS).toContain(FLUX_31_VIDEO_PROMOTION);
    expect(FLUX_31_VIDEO_25_PROMOTION.rate.usdByQuality).toEqual(SALE_25_USD.text);
    expect(FLUX_31_VIDEO_25_PROMOTION.referenceRate?.usdByQuality).toEqual(SALE_25_USD.reference);
    expect(FLUX_31_VIDEO_25_PROMOTION.rate.usdByResolution).toEqual(SALE_25_USD.text.quality);
    expect(FLUX_31_VIDEO_25_PROMOTION.referenceRate?.usdByResolution).toEqual(SALE_25_USD.reference.quality);
    expect(FLUX_31_VIDEO_25_PROMOTION.note).toMatch(/^25% off through Jan 6: /);
  });

  it('is exactly 25% off every list rate (16 rates)', () => {
    for (const row of ['text', 'reference'] as const) {
      for (const quality of ['quality', 'fast'] as const) {
        for (const tier of TIERS) {
          expect(SALE_25_USD[row][quality][tier], `${row} ${quality} ${tier}`).toBeCloseTo(FLUX_31_VIDEO_LIST_USD[row][quality][tier] * 0.75, 10);
        }
      }
    }
  });

  it('prices every row, mode and tier at the 25% figures inside the window', () => {
    for (const quality of ['quality', 'fast'] as const) {
      for (const tier of TIERS) {
        expect(cost(DURING_25, quality, tier, 'text')).toBeCloseTo(SALE_25_USD.text[quality][tier] * 10, 10);
        expect(cost(DURING_25, quality, tier, 'image')).toBeCloseTo(SALE_25_USD.text[quality][tier] * 10, 10);
        expect(cost(DURING_25, quality, tier, 'reference')).toBeCloseTo(SALE_25_USD.reference[quality][tier] * 10, 10);
      }
    }
  });

  it('hands over from 50% to 25% at Dec 23 16:00 UTC and to list at Jan 6 16:00 UTC, to the millisecond', () => {
    expect(modelPromotionAt(MODEL, SALE_25_START - 1)).toBe(FLUX_31_VIDEO_PROMOTION);
    expect(modelPromotionAt(MODEL, SALE_25_START)).toBe(FLUX_31_VIDEO_25_PROMOTION);
    expect(modelPromotionAt(MODEL, SALE_25_END - 1)).toBe(FLUX_31_VIDEO_25_PROMOTION);
    expect(modelPromotionAt(MODEL, SALE_25_END)).toBeUndefined();
    // No instant is in both windows, and none between them is at list.
    for (const at of [SALE_START, DURING, SALE_25_START - 1, SALE_25_START, DURING_25, SALE_25_END - 1]) {
      expect(MODEL_PROMOTIONS.filter((promotion) => promotion.modelIds.includes(MODEL) && at >= promotion.startsAt && at < promotion.endsAt)).toHaveLength(1);
    }
    expect(cost(SALE_25_START - 1, 'quality', '720p', 'text')).toBeCloseTo(0.6, 10);
    expect(cost(SALE_25_START, 'quality', '720p', 'text')).toBeCloseTo(0.9, 10);
    expect(cost(SALE_25_END - 1, 'quality', '720p', 'text')).toBeCloseTo(0.9, 10);
    expect(cost(SALE_25_END, 'quality', '720p', 'text')).toBeCloseTo(1.2, 10);
    expect(cost(SALE_25_END - 1, 'fast', '4K', 'reference')).toBeCloseTo(3.15, 10);
    expect(cost(SALE_25_END, 'fast', '4K', 'reference')).toBeCloseTo(4.2, 10);
    expect(withModelSale(model, SALE_25_END)).toBe(model);
  });

  it('keeps a job saved during the 25% phase at the 25% price after it ends', () => {
    vi.useFakeTimers();
    vi.setSystemTime(SALE_25_END + 86_400_000);
    expect(cost(DURING_25, 'quality', '2K', 'image', 7)).toBeCloseTo(0.21 * 7, 10);
    expect(resolveCatalogRate(withModelSale(model), 7, 1, { quality: 'quality', size: '2K · 16:9', inputMode: 'image', inputImages: 1 }).costUsd).toBeCloseTo(0.28 * 7, 10);
  });

  it('never hands back one window’s cached copy in the other, in either order, for one model object', () => {
    // A fresh object per order, so neither starts from a copy an earlier test cached.
    const priced = (copy: typeof model) => ({
      price: copy.price,
      fast720: resolveCatalogRate(copy, 1, 1, { quality: 'fast', size: '720p · 16:9', inputMode: 'text' }).costUsd,
      ref4k: resolveCatalogRate(copy, 1, 1, { quality: 'quality', size: '4K · 16:9', inputMode: 'reference', inputImages: 1 }).costUsd,
    });
    const at50 = { price: FLUX_31_VIDEO_PROMOTION.price, fast720: 0.05, ref4k: 0.22 };
    const at25 = { price: FLUX_31_VIDEO_25_PROMOTION.price, fast720: 0.075, ref4k: 0.33 };

    // 50% first (a tab or Worker loaded during the launch sale, or a saved job), then 25%.
    const fiftyFirst = { ...model };
    expect(priced(withModelSale(fiftyFirst, DURING))).toMatchObject(at50);
    expect(priced(withModelSale(fiftyFirst, DURING_25))).toMatchObject(at25);
    expect(withModelSale(fiftyFirst, SALE_25_START - 1).note).toMatch(/50% off through Dec 23/);
    expect(withModelSale(fiftyFirst, SALE_25_START).note).toMatch(/25% off through Jan 6/);
    expect(withModelSale(fiftyFirst, SALE_25_START).note).not.toMatch(/50% off/);
    expect(withModelSale(fiftyFirst, SALE_25_END)).toBe(fiftyFirst);

    // 25% first, then 50%.
    const twentyFiveFirst = { ...model };
    expect(priced(withModelSale(twentyFiveFirst, DURING_25))).toMatchObject(at25);
    expect(priced(withModelSale(twentyFiveFirst, DURING))).toMatchObject(at50);
    expect(priced(withModelSale(twentyFiveFirst, SALE_25_START))).toMatchObject(at25);
    expect(priced(withModelSale(twentyFiveFirst, SALE_25_START - 1))).toMatchObject(at50);

    // Within one window the copy is one object, so effects keyed on it do not re-run.
    expect(withModelSale(fiftyFirst, DURING)).toBe(withModelSale(fiftyFirst, SALE_END - 1));
    expect(withModelSale(fiftyFirst, DURING_25)).toBe(withModelSale(fiftyFirst, SALE_25_START));
    expect(withModelSale(fiftyFirst, DURING)).not.toBe(withModelSale(fiftyFirst, DURING_25));
  });
});

describe('FLUX 3.1 Video for agents', () => {
  const descriptor = () => describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;

  it('describes the three modes with the mode, size and duration fields', () => {
    const modes = descriptor().modes;
    expect(modes.map((mode) => mode.mode)).toEqual(['text', 'image', 'reference']);
    for (const mode of modes) {
      const quality = mode.fields.find((field) => field.key === 'quality')!;
      expect(quality).toMatchObject({ type: 'select', label: 'Mode', default: 'quality' });
      expect(quality.options?.map((option) => option.value)).toEqual(['fast', 'quality']);
      expect(mode.fields.find((field) => field.key === 'durationSeconds')).toMatchObject({ type: 'number', min: 5, max: 20, default: 5 });
      expect(mode.fields.find((field) => field.key === 'size')?.options).toHaveLength(32);
      expect(mode.fields.some((field) => field.key === 'audio')).toBe(false);
    }
    expect(modes.find((mode) => mode.mode === 'text')!.references).toEqual({ min: 0, max: 0 });
    expect(modes.find((mode) => mode.mode === 'image')!.references).toEqual({ min: 1, max: 1 });
    expect(modes.find((mode) => mode.mode === 'image')!.clips).toBeUndefined();
    expect(modes.find((mode) => mode.mode === 'reference')!).toMatchObject({
      references: { min: 1, max: 8 },
      clips: { video: { max: 8 }, audio: { max: 8 }, audioRequiresVisual: false, maxFiles: 8 },
    });
  });

  it('checks the total of 8 before a job is reserved', () => {
    const reference = descriptor().modes.find((mode) => mode.mode === 'reference')!;
    expect(checkReferences(reference, 5, false, { videos: 3 })).toBeNull();
    expect(checkReferences(reference, 5, false, { videos: 3, audios: 1 })).toMatch(/up to 8 references in total/);
    expect(checkReferences(reference, 0, false, { audios: 1 })).toBeNull();
  });
});
