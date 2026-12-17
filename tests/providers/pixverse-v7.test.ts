// tests/providers/pixverse-v7.test.ts
/**
 * PixVerse V7 on Runware (`pixverse:pixverse@7`), read 2026-12-17 from
 * https://runware.ai/docs/models/pixverse-v7 and its schema.json. Every
 * Runware call here is a mocked fetch; nothing is generated or billed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/providers/video/route';
import { checkReferences, describeModels } from '@/lib/account/model-schema';
import { PIXVERSE_V7_LIST_USD, PIXVERSE_V7_MODEL, findModel, modelsFor, resolveDuration } from '@/lib/providers/catalog';
import { modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import { RUNWARE_PIXVERSE_V7_DIMENSIONS } from '@/lib/providers/output-size';
import {
  PIXVERSE_V7_REFERENCE_CLIPS,
  referenceClipFileError,
  referenceClipProbeError,
  referenceClipSetError,
} from '@/lib/providers/reference-clips';
import { pixverseV7Prompt, runwareCreateVideo } from '@/lib/providers/runware';
import type { VideoRequest } from '@/lib/providers/types';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const MODEL = 'pixverse:pixverse@7';
const model = findModel('runware', MODEL)!;
const PNG = 'data:image/png;base64,AAAA';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The schema's 32 `oneOf` pairs, copied verbatim. */
const SCHEMA_PAIRS: Record<string, Record<string, [number, number]>> = {
  '480p': { '21:9': [854, 360], '16:9': [854, 480], '3:2': [780, 520], '4:3': [720, 540], '1:1': [640, 640], '3:4': [540, 720], '2:3': [520, 780], '9:16': [480, 854] },
  '720p': { '21:9': [1280, 540], '16:9': [1280, 720], '3:2': [1200, 800], '4:3': [1120, 840], '1:1': [960, 960], '3:4': [840, 1120], '2:3': [800, 1200], '9:16': [720, 1280] },
  '1080p': { '21:9': [1920, 810], '16:9': [1920, 1080], '3:2': [1800, 1200], '4:3': [1680, 1260], '1:1': [1440, 1440], '3:4': [1260, 1680], '2:3': [1200, 1800], '9:16': [1080, 1920] },
  '2K': { '21:9': [2560, 1080], '16:9': [2560, 1440], '3:2': [2400, 1600], '4:3': [2240, 1680], '1:1': [1920, 1920], '3:4': [1680, 2240], '2:3': [1600, 2400], '9:16': [1440, 2560] },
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
    body: JSON.stringify({ operation: 'create', provider: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'A bell foundry before dawn', ...body }),
  }) as never);
}

async function routeTask(body: Record<string, unknown>) {
  const fetchMock = mockRunware();
  const response = await post(body);
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
  return sentTask(fetchMock);
}

async function adapterTask(request: Omit<VideoRequest, 'apiKey' | 'model' | 'prompt'> & { prompt?: string }) {
  const fetchMock = mockRunware();
  await runwareCreateVideo({ apiKey: 'rw-key', model: MODEL, prompt: 'p', ...request });
  return sentTask(fetchMock);
}

async function adapterError(request: Omit<VideoRequest, 'apiKey' | 'model' | 'prompt'> & { prompt?: string }) {
  const fetchMock = mockRunware();
  const error = await runwareCreateVideo({ apiKey: 'rw-key', model: MODEL, prompt: 'p', ...request }).then(() => null, (caught: Error) => caught);
  expect(fetchMock).not.toHaveBeenCalled();
  return error?.message ?? '';
}

describe('PixVerse V7 in the catalog', () => {
  it('uses the vendor id verbatim and offers text, a first frame and references, with audio', () => {
    expect(PIXVERSE_V7_MODEL).toBe(MODEL);
    expect(model).toMatchObject({
      label: 'PixVerse V7', fileCode: 'pixverse-v7', kind: 'video', modes: ['text', 'image', 'reference'],
      maxInputImages: 30, maxPromptLength: 20_000, tierWithInputs: 'media', supportsAudio: true,
      duration: { type: 'range', min: 3, max: 60, default: 5 },
    });
    // First frame only: no first-and-last frame, no extend, no edit.
    expect(model.modes).not.toContain('frames');
    expect(model.modes).not.toContain('edit');
    expect(model.videoEdit).toBeUndefined();
    expect(model.note).toMatch(/PixVerse V6/);
  });

  it('sits right after PixVerse V5 Fast, and the Runware video default does not move', () => {
    const ids = modelsFor('runware', 'video').map((entry) => entry.id);
    expect(ids.indexOf(MODEL)).toBe(ids.indexOf('pixverse:1@5-fast') + 1);
    expect(ids[0]).not.toBe(MODEL);
  });

  it('takes one first frame, or up to 30 tagged reference images that never ride beside a frame', () => {
    expect(model.videoInputs?.image).toEqual({ field: 'frameImages', maxImages: 1 });
    expect(model.videoInputs?.reference).toMatchObject({ field: 'referenceImages', maxImages: 30, promptSyntax: 'at-image-index', mediaIds: true });
    expect(model.videoInputs?.reference?.combinesWithFrames).toBeUndefined();
    expect(model.referenceClips).toBe(PIXVERSE_V7_REFERENCE_CLIPS);
    expect(PIXVERSE_V7_REFERENCE_CLIPS.modes).toEqual(['reference']);
  });

  it('lists every pair of the schema’s 32 sizes, 720p 16:9 first', () => {
    expect(model.sizes).toHaveLength(32);
    expect(model.sizes?.[0]).toEqual({ label: '720p · 16:9', width: 1280, height: 720 });
    for (const [tier, ratios] of Object.entries(SCHEMA_PAIRS)) {
      expect(RUNWARE_PIXVERSE_V7_DIMENSIONS[tier as keyof typeof RUNWARE_PIXVERSE_V7_DIMENSIONS]).toEqual(ratios);
      for (const [ratio, [width, height]] of Object.entries(ratios)) {
        expect(model.sizes).toContainEqual({ label: `${tier} · ${ratio}`, width, height });
      }
    }
  });

  it('accepts any whole 3–60 seconds and snaps outside values into range', () => {
    expect(resolveDuration('runware', MODEL)).toBe(5);
    expect(resolveDuration('runware', MODEL, 3)).toBe(3);
    expect(resolveDuration('runware', MODEL, 60)).toBe(60);
    expect(resolveDuration('runware', MODEL, 2)).toBe(3);
    expect(resolveDuration('runware', MODEL, 75)).toBe(60);
    expect(resolveDuration('runware', MODEL, 12.4)).toBe(12);
  });
});

describe('PixVerse V7 pricing (list, per second of output)', () => {
  it('prices each tier from the schema’s x-pricing rates', () => {
    expect(PIXVERSE_V7_LIST_USD).toEqual({ '480p': 0.035, '720p': 0.07, '1080p': 0.14, '2K': 0.26 });
    for (const [tier, usd] of Object.entries(PIXVERSE_V7_LIST_USD)) {
      const figure = resolveCatalogRate(model, 10, 1, { size: `${tier} · 16:9`, inputMode: 'text' });
      expect(figure.costUsd).toBeCloseTo(usd * 10, 10);
      expect(figure.quantity).toEqual({ unit: 'second', value: 10 });
    }
  });

  it('adds nothing for audio, and matches the page’s own examples', () => {
    // text-to-video · 720p · audio → $0.35
    expect(resolveCatalogRate(model, 5, 1, { size: '720p · 16:9', audio: true, inputMode: 'text' }).costUsd).toBeCloseTo(0.35, 10);
    expect(resolveCatalogRate(model, 5, 1, { size: '720p · 16:9', audio: false, inputMode: 'text' }).costUsd).toBeCloseTo(0.35, 10);
    // reference-to-video · 840×1120 · audio → $0.35
    expect(resolveCatalogRate(model, 5, 1, { size: '720p · 3:4', audio: true, inputMode: 'reference', inputImages: 3 }).costUsd).toBeCloseTo(0.35, 10);
    // first-frame · 1080p → $0.70
    expect(resolveCatalogRate(model, 5, 1, { size: '1080p · 16:9', inputMode: 'image', inputImages: 1 }).costUsd).toBeCloseTo(0.70, 10);
    expect(model.rate?.audioUsdByResolution).toBeUndefined();
    expect(model.referenceRate).toBeUndefined();
  });

  it('runs no sale, so every surface reads list', () => {
    expect(modelPromotionAt(MODEL, Date.parse('2026-12-17T12:00:00Z'))).toBeUndefined();
    expect(withModelSale(model)).toBe(model);
    expect(model.price).toBe('$0.035 / s @ 480p · $0.07 720p · $0.14 1080p · $0.26 2K');
  });
});

describe('PixVerse V7 text-to-video payload', () => {
  it('sends the size’s exact pair, the duration and settings.audio, never a resolution', async () => {
    const task = await adapterTask({ inputMode: 'text', width: 1920, height: 810, durationSeconds: 12, audio: true });
    expect(task).toMatchObject({ taskType: 'videoInference', model: MODEL, positivePrompt: 'p', width: 1920, height: 810, duration: 12, settings: { audio: true }, deliveryMethod: 'async', includeCost: true });
    expect(task.resolution).toBeUndefined();
    expect(task.inputs).toBeUndefined();
  });

  it('sends every one of the 32 pairs through the studio route, the label deciding the shape', async () => {
    for (const size of model.sizes ?? []) {
      const task = await routeTask({ inputMode: 'text', size: size.label, durationSeconds: 5, audio: false });
      expect(task).toMatchObject({ width: size.width, height: size.height, duration: 5, settings: { audio: false } });
      expect(task.resolution).toBeUndefined();
    }
  });

  it('writes audio off when the switch is off, and holds settings to that one key', async () => {
    const off = await routeTask({ inputMode: 'text', size: '480p · 1:1' });
    expect(off.settings).toEqual({ audio: false });
    const on = await routeTask({ inputMode: 'text', size: '480p · 1:1', audio: true });
    expect(on.settings).toEqual({ audio: true });
    expect(JSON.stringify(on)).not.toMatch(/generateAudio|providerSettings|"mode"|"draft"/);
  });

  it('refuses a text run with no prompt, a resolution with no input media, and a pair the page does not list', async () => {
    expect(await adapterError({ inputMode: 'text', prompt: ' ', width: 1280, height: 720 })).toMatch(/needs a prompt/);
    expect(await adapterError({ inputMode: 'text', resolution: '720p' })).toMatch(/resolution only with a first frame/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 704 })).toMatch(/only the width and height pairs/);
  });

  it('holds the duration to a whole 3–60 seconds', async () => {
    expect((await adapterTask({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 3 })).duration).toBe(3);
    expect((await adapterTask({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 60 })).duration).toBe(60);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 2 })).toMatch(/3 to 60 seconds/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 61 })).toMatch(/3 to 60 seconds/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 4.5 })).toMatch(/3 to 60 seconds/);
    // The route snaps a stray length into the range before the adapter sees it.
    expect((await routeTask({ inputMode: 'text', durationSeconds: 90 })).duration).toBe(60);
    expect((await routeTask({ inputMode: 'text', durationSeconds: 1 })).duration).toBe(3);
  });
});

describe('PixVerse V7 first-frame payload', () => {
  it('sends the frame and the resolution tier, no width or height, spelling 2K as the schema does', async () => {
    for (const [size, tier] of [['720p · 16:9', '720p'], ['480p · 9:16', '480p'], ['1080p · 1:1', '1080p'], ['2K · 21:9', '2K']]) {
      const task = await routeTask({ inputMode: 'image', images: [PNG], size, durationSeconds: 8, audio: true });
      expect(task).toMatchObject({ inputs: { frameImages: [PNG] }, resolution: tier, duration: 8, settings: { audio: true } });
      expect(task.width).toBeUndefined();
      expect(task.height).toBeUndefined();
    }
  });

  it('defaults to 720p when the run names no size', async () => {
    const task = await routeTask({ inputMode: 'image', images: [PNG] });
    expect(task).toMatchObject({ resolution: '720p', duration: 5 });
  });

  it('lets the prompt go unsent beside a first frame, as the schema allows', async () => {
    const task = await adapterTask({ inputMode: 'image', inputField: 'frameImages', images: [PNG], resolution: '1080p', prompt: '' });
    expect(task.positivePrompt).toBeUndefined();
    expect(task).toMatchObject({ inputs: { frameImages: [PNG] }, resolution: '1080p' });
  });

  it('refuses a second frame, a pixel pair beside a frame, and any reference beside a frame', async () => {
    expect(await adapterError({ inputMode: 'image', inputField: 'frameImages', images: [PNG, PNG], resolution: '720p' })).toMatch(/one first frame/);
    expect(await adapterError({ inputMode: 'image', inputField: 'frameImages', images: [PNG], width: 1000, height: 1000 })).toMatch(/shape from the first frame/);
    expect(await adapterError({ inputMode: 'image', inputField: 'frameImages', images: [PNG], referenceVideos: [id(1)] })).toMatch(/cannot be combined|first frame and references/);
    expect(await adapterError({ inputMode: 'image', inputField: 'frameImages', images: [PNG], referenceAudios: [id(2)] })).toMatch(/cannot be combined|first frame and references/);
    expect(await adapterError({ inputMode: 'reference', inputField: 'referenceImages', images: [PNG], firstFrame: PNG })).toMatch(/first frame and references/);
    const route = await post({ inputMode: 'image', images: [PNG], referenceVideos: [id(3)] });
    expect(route.status).toBe(400);
  });
});

describe('PixVerse V7 reference payload', () => {
  it('tags every reference image @Image1…, sends the resolution and no pair', async () => {
    const task = await routeTask({ inputMode: 'reference', images: [PNG, PNG, PNG], size: '1080p · 9:16', durationSeconds: 6, prompt: '@Image1 walks past @Image2 and @Image3.' });
    expect(task.inputs).toEqual({ referenceImages: [{ image: PNG, tag: '@Image1' }, { image: PNG, tag: '@Image2' }, { image: PNG, tag: '@Image3' }] });
    expect(task).toMatchObject({ resolution: '1080p', duration: 6, positivePrompt: '@Image1 walks past @Image2 and @Image3 .' });
    expect(task.width).toBeUndefined();
    expect(task.frameImages).toBeUndefined();
  });

  it('tags reference videos and audio, and a video alone sets the shape like an image', async () => {
    const task = await routeTask({ inputMode: 'reference', images: [PNG], referenceVideos: [id(1), id(2)], referenceAudios: [id(3)], size: '2K · 16:9' });
    expect(task.inputs).toEqual({
      referenceImages: [{ image: PNG, tag: '@Image1' }],
      referenceVideos: [{ video: id(1), tag: '@Video1' }, { video: id(2), tag: '@Video2' }],
      referenceAudios: [{ audio: id(3), tag: '@Audio1' }],
    });
    expect(task.resolution).toBe('2K');
    const videoOnly = await routeTask({ inputMode: 'reference', referenceVideos: [id(4)], size: '480p · 4:3' });
    expect(videoOnly).toMatchObject({ resolution: '480p', inputs: { referenceVideos: [{ video: id(4), tag: '@Video1' }] } });
    expect(videoOnly.width).toBeUndefined();
  });

  it('sends the pair for an audio-only reference run, which the schema requires', async () => {
    const task = await routeTask({ inputMode: 'reference', referenceAudios: [id(5)], size: '720p · 9:16', audio: true });
    expect(task).toMatchObject({ width: 720, height: 1280, inputs: { referenceAudios: [{ audio: id(5), tag: '@Audio1' }] }, settings: { audio: true } });
    expect(task.resolution).toBeUndefined();
  });

  it('accepts a resolution with references, never beside a pair', async () => {
    const task = await adapterTask({ inputMode: 'reference', inputField: 'referenceImages', images: [PNG], resolution: '2k' });
    expect(task.resolution).toBe('2K');
    expect(task.width).toBeUndefined();
    // An unlisted pair stays a pair (no tier to read) and is refused.
    expect(await adapterError({ inputMode: 'reference', inputField: 'referenceImages', images: [PNG], width: 1234, height: 567 })).toMatch(/only the width and height pairs/);
  });

  it('holds the lists to 30 images, 5 videos and 5 audio clips', async () => {
    const thirty = Array.from({ length: 30 }, () => PNG);
    expect(((await adapterTask({ inputMode: 'reference', inputField: 'referenceImages', images: thirty, resolution: '720p' })).inputs as { referenceImages: unknown[] }).referenceImages).toHaveLength(30);
    expect(await adapterError({ inputMode: 'reference', inputField: 'referenceImages', images: [...thirty, PNG], resolution: '720p' })).toMatch(/up to 30 reference images/);
    expect(await adapterError({ inputMode: 'reference', referenceVideos: [1, 2, 3, 4, 5, 6].map(id), resolution: '720p' })).toMatch(/up to 5 reference videos/);
    expect(await adapterError({ inputMode: 'reference', referenceAudios: [1, 2, 3, 4, 5, 6].map(id), width: 1280, height: 720 })).toMatch(/up to 5 reference audio/);
  });

  it('checks clip files against the schema’s limits', () => {
    const video = PIXVERSE_V7_REFERENCE_CLIPS.video!;
    const audio = PIXVERSE_V7_REFERENCE_CLIPS.audio!;
    expect(video.maxBytes).toBe(50 * 1024 * 1024);
    expect(audio.maxBytes).toBe(15_000_000);
    expect(referenceClipFileError(video, { type: 'video/mp4', size: 50 * 1024 * 1024 + 1, name: 'a.mp4' })).toMatch(/up to/);
    expect(referenceClipProbeError(video, { durationSeconds: 2.5, width: 1280, height: 720 })).toMatch(/3–30 seconds/);
    expect(referenceClipProbeError(video, { durationSeconds: 10, width: 3840, height: 2160 })).toMatch(/between 1 and 3839/);
    expect(referenceClipProbeError(video, { durationSeconds: 10, width: 1920, height: 1080 }, 25)).toMatch(/30 seconds or shorter/);
    expect(referenceClipProbeError(video, { durationSeconds: 10, width: 1920, height: 1080 }, 20)).toBeNull();
    expect(referenceClipProbeError(audio, { durationSeconds: 2 })).toMatch(/3–30 seconds/);
    expect(referenceClipSetError(PIXVERSE_V7_REFERENCE_CLIPS, { images: 30, videos: 5, audios: 5 })).toBeNull();
    expect(referenceClipSetError(PIXVERSE_V7_REFERENCE_CLIPS, { images: 0, videos: 0, audios: 1 })).toBeNull();
  });
});

describe('PixVerse V7 prompt tags', () => {
  it('puts a space after each tag, as the page asks, without touching longer or unknown tags', () => {
    const tags = ['@Image1', '@Image2', '@Image12', '@Video1'];
    expect(pixverseV7Prompt('@Image1, then @Video1.', tags)).toBe('@Image1 , then @Video1 .');
    expect(pixverseV7Prompt('@Image12’s coat beside @Image1', tags)).toBe('@Image12 ’s coat beside @Image1 ');
    expect(pixverseV7Prompt('@Image1 waves at @Image13', tags)).toBe('@Image1 waves at @Image13');
    expect(pixverseV7Prompt('no tags here', [])).toBe('no tags here');
  });
});

describe('PixVerse V7 for agents', () => {
  const descriptor = describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;

  it('lists sizes, a 3–60 duration, the audio switch and clip caps', () => {
    expect(descriptor).toMatchObject({ label: 'PixVerse V7', mediaType: 'video', price: model.price });
    expect(descriptor.modes.map((mode) => mode.mode)).toEqual(['text', 'image', 'reference']);
    const text = descriptor.modes.find((mode) => mode.mode === 'text')!;
    expect(text.fields.find((field) => field.key === 'durationSeconds')).toMatchObject({ type: 'number', min: 3, max: 60, default: 5 });
    expect(text.fields.find((field) => field.key === 'size')).toMatchObject({ default: '720p · 16:9' });
    expect(text.fields.find((field) => field.key === 'audio')).toMatchObject({ type: 'boolean' });
    const reference = descriptor.modes.find((mode) => mode.mode === 'reference')!;
    expect(reference).toMatchObject({ references: { min: 1, max: 30 }, clips: { video: { max: 5 }, audio: { max: 5 }, audioRequiresVisual: false } });
    expect(descriptor.modes.find((mode) => mode.mode === 'image')).toMatchObject({ references: { min: 1, max: 1 } });
    expect(checkReferences(reference, 0, false, { videos: 0, audios: 1 })).toBeNull();
    expect(checkReferences(reference, 0, false, { videos: 6, audios: 0 })).toMatch(/up to 5 reference videos/);
  });
});
