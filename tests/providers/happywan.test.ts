// tests/providers/happywan.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CloudJobRequest } from '@/lib/account/contracts';
import { checkReferences, describeModels } from '@/lib/account/model-schema';
import { atlasCreateVideo } from '@/lib/providers/atlas';
import { findModel, PROVIDER_MODELS, resolveDuration, resolveSize, resolveVideoInput } from '@/lib/providers/catalog';
import { ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION, modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import {
  ATLAS_HAPPYWAN_REFERENCE_CLIPS,
  referenceClipProbeError,
  referenceClipsFor,
  referenceClipSetError,
} from '@/lib/providers/reference-clips';
import type { VideoRequest } from '@/lib/providers/types';
import { buildAccountSpendEntry } from '@/lib/spend/account';
import { estimateCloudJob } from '@/lib/spend/estimate';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const T2V = 'alibaba/happywan/text-to-video';
const I2V = 'alibaba/happywan/image-to-video';
const R2V = 'alibaba/happywan/reference-to-video';
const HAPPYWAN = [T2V, I2V, R2V];

afterEach(() => vi.unstubAllGlobals());

/** No network: the fetch is a mock and the body is read back from it. */
async function atlasVideoBody(request: Omit<VideoRequest, 'apiKey'>) {
  const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: { id: 'pred-1' } }) });
  vi.stubGlobal('fetch', fetch);
  await atlasCreateVideo({ apiKey: 'at-key', ...request });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe('https://api.atlascloud.ai/api/v1/model/generateVideo');
  return JSON.parse(fetch.mock.calls[0][1].body as string) as Record<string, unknown>;
}

describe('HappyWan in the Atlas catalog', () => {
  it('adds exactly the three generation endpoints, not edit, extend or HappyWan Prime', () => {
    const ids = PROVIDER_MODELS.atlas.map((model) => model.id).filter((id) => id.includes('happywan'));
    expect(ids).toEqual(HAPPYWAN);
    for (const id of HAPPYWAN) expect(findModel('atlas', id)).toMatchObject({ label: 'HappyWan', kind: 'video' });
  });

  it('gives each endpoint its modes and a unique file code', () => {
    expect(findModel('atlas', T2V)?.modes).toEqual(['text']);
    expect(findModel('atlas', I2V)?.modes).toEqual(['image', 'frames']);
    expect(findModel('atlas', R2V)?.modes).toEqual(['reference']);
    expect(HAPPYWAN.map((id) => findModel('atlas', id)?.fileCode)).toEqual(['happywan-t2v', 'happywan-i2v', 'happywan-r2v']);
    const codes = PROVIDER_MODELS.atlas.map((model) => model.fileCode);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it.each(HAPPYWAN)('%s offers 480p, 720p and 1080p and a fixed 2–45 s length, 5 s by default', (id) => {
    const model = findModel('atlas', id)!;
    expect(model.sizes).toEqual([
      { label: '480p', preset: '480p' },
      { label: '720p', preset: '720p' },
      { label: '1080p', preset: '1080p' },
    ]);
    expect(model.duration).toEqual({ type: 'range', min: 2, max: 45, default: 5 });
    // Smart duration (-1) is never sent: absent becomes the default, and
    // anything outside the range is clamped into it.
    expect(resolveDuration('atlas', id)).toBe(5);
    expect(resolveDuration('atlas', id, -1)).toBe(2);
    expect(resolveDuration('atlas', id, 60)).toBe(45);
    expect(resolveDuration('atlas', id, 45)).toBe(45);
    expect(resolveDuration('atlas', id, 2)).toBe(2);
    expect(resolveSize('atlas', id, '1080p')?.preset).toBe('1080p');
  });

  it('has no audio switch, because the adapter has no `generate_audio` to send', () => {
    for (const id of HAPPYWAN) {
      const model = findModel('atlas', id)!;
      expect(model.supportsAudio).toBeUndefined();
      expect(model.note).toMatch(/Every clip has a generated soundtrack/);
    }
  });

  it('offers the vendor’s explicit ratios on text and reference, and none on image-to-video', () => {
    const ratios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
    expect(findModel('atlas', T2V)?.aspectRatios).toEqual(ratios);
    expect(findModel('atlas', R2V)?.aspectRatios).toEqual(ratios);
    // `auto` matches the input frame there.
    expect(findModel('atlas', I2V)?.aspectRatios).toEqual([]);
  });

  it('declares frames as first (and optional last) frame, and references as subject images', () => {
    expect(resolveVideoInput('atlas', I2V, 'image')).toMatchObject({ field: 'frameImages', maxImages: 1 });
    expect(resolveVideoInput('atlas', I2V, 'frames')).toMatchObject({ field: 'frameImages', maxImages: 2 });
    expect(resolveVideoInput('atlas', R2V, 'reference')).toMatchObject({ field: 'referenceImages', maxImages: 50, clientMaxImages: 5 });
    expect(findModel('atlas', R2V)?.maxInputImages).toBe(50);
    expect(findModel('atlas', R2V)?.note).toMatch(/图1, 视频1 and 音频1/);
  });

  it('caps the prompt at the documented 20,000 characters', () => {
    for (const id of HAPPYWAN) expect(findModel('atlas', id)?.maxPromptLength).toBe(20_000);
  });
});

describe('HappyWan reference video and audio', () => {
  it('takes 10 videos and 10 audio clips, 2–45 s each and 45 s combined, in reference mode only', () => {
    const clips = referenceClipsFor(findModel('atlas', R2V), 'reference');
    expect(clips).toBe(ATLAS_HAPPYWAN_REFERENCE_CLIPS);
    expect(clips).toMatchObject({
      modes: ['reference'],
      audioRequiresVisual: false,
      video: { max: 10, minSeconds: 2, maxSeconds: 45, maxTotalSeconds: 45, minEdge: 240, maxEdge: 4096, minFps: 24, maxFps: 60, formatsLabel: 'MP4 or MOV' },
      audio: { max: 10, minSeconds: 2, maxSeconds: 45, maxTotalSeconds: 45, maxBytes: 15_000_000, formatsLabel: 'MP3 or WAV' },
    });
    expect(clips?.video?.accept).toEqual(['video/mp4', 'video/quicktime']);
    // 200 MB at Atlas; 100 MB is this app's upload ceiling.
    expect(clips?.video?.maxBytes).toBe(100_000_000);
    expect(clips?.video?.minPixels).toBeUndefined();
    expect(referenceClipsFor(findModel('atlas', T2V), 'text')).toBeUndefined();
    expect(referenceClipsFor(findModel('atlas', I2V), 'image')).toBeUndefined();
  });

  it('refuses a clip past the per-clip or combined length, and an 8:1-plus frame', () => {
    const video = ATLAS_HAPPYWAN_REFERENCE_CLIPS.video!;
    const ok = { durationSeconds: 20, width: 1920, height: 1080, fps: 30 };
    expect(referenceClipProbeError(video, ok)).toBeNull();
    expect(referenceClipProbeError(video, { ...ok, durationSeconds: 46 })).toMatch(/2–45 seconds/);
    expect(referenceClipProbeError(video, ok, 30)).toMatch(/45 seconds or shorter/);
    expect(referenceClipProbeError(video, { ...ok, width: 3840, height: 480 })).toBeNull();
    expect(referenceClipProbeError(video, { ...ok, width: 4096, height: 480 })).toBe('Choose a reference video between 1:8 and 8:1.');
    expect(referenceClipProbeError(video, { ...ok, width: 5000, height: 1000 })).toMatch(/between 240 and 4096 pixels/);
    expect(referenceClipProbeError(video, { ...ok, fps: 15 })).toMatch(/24–60 fps/);
  });

  it('accepts audio or video as the only reference', () => {
    expect(referenceClipSetError(ATLAS_HAPPYWAN_REFERENCE_CLIPS, { images: 0, videos: 0, audios: 1 })).toBeNull();
    const mode = describeModels(['atlas']).find((model) => model.modelId === R2V)!.modes[0];
    expect(mode.clips).toEqual({ video: { max: 10 }, audio: { max: 10 }, audioRequiresVisual: false });
    expect(checkReferences(mode, 0, false, { audios: 1 })).toBeNull();
    expect(checkReferences(mode, 0, false, { videos: 1 })).toBeNull();
    expect(checkReferences(mode, 0, false, { videos: 11 })).toMatch(/10/);
  });
});

describe('HappyWan request bodies', () => {
  it('sends text-to-video with a fixed duration, the preset and `aspect_ratio`', async () => {
    const body = await atlasVideoBody({ model: T2V, prompt: 'a lighthouse at dusk', inputMode: 'text', durationSeconds: 12, resolution: '1080p', aspectRatio: '21:9' });
    expect(body).toEqual({ model: T2V, prompt: 'a lighthouse at dusk', duration: 12, resolution: '1080p', aspect_ratio: '21:9' });
  });

  it('sends a first frame as `image` and a closing frame as `last_image`, and never a ratio', async () => {
    const first = await atlasVideoBody({ model: I2V, prompt: 'p', inputMode: 'image', inputField: 'frameImages', images: ['a'], durationSeconds: 5, resolution: '720p', aspectRatio: '16:9' });
    expect(first).toEqual({ model: I2V, prompt: 'p', image: 'a', duration: 5, resolution: '720p' });
    const frames = await atlasVideoBody({ model: I2V, prompt: 'p', inputMode: 'frames', inputField: 'frameImages', images: ['a', 'b'], durationSeconds: 8, resolution: '480p', aspectRatio: '3:2' });
    expect(frames).toEqual({ model: I2V, prompt: 'p', image: 'a', last_image: 'b', duration: 8, resolution: '480p' });
  });

  it('sends references as reference_images, reference_videos and reference_audios', async () => {
    const body = await atlasVideoBody({
      model: R2V, prompt: '图1 walks past 视频1', inputMode: 'reference', inputField: 'referenceImages',
      images: ['https://cdn/a.png', 'https://cdn/b.png'], referenceVideos: ['https://cdn/v.mp4'], referenceAudios: ['https://cdn/s.mp3'],
      durationSeconds: 10, resolution: '720p', aspectRatio: '9:16',
    });
    expect(body).toEqual({
      model: R2V, prompt: '图1 walks past 视频1', duration: 10, resolution: '720p', aspect_ratio: '9:16',
      reference_images: ['https://cdn/a.png', 'https://cdn/b.png'],
      reference_videos: ['https://cdn/v.mp4'],
      reference_audios: ['https://cdn/s.mp3'],
    });
    expect(body).not.toHaveProperty('generate_audio');
  });

  it('sends an audio-only reference run with no image field', async () => {
    const body = await atlasVideoBody({ model: R2V, prompt: '音频1 sings', inputMode: 'reference', inputField: 'referenceImages', images: [], referenceAudios: ['https://cdn/s.mp3'], durationSeconds: 6, resolution: '480p', aspectRatio: '1:1' });
    expect(body).toEqual({ model: R2V, prompt: '音频1 sings', duration: 6, resolution: '480p', aspect_ratio: '1:1', reference_audios: ['https://cdn/s.mp3'] });
  });
});

describe('HappyWan prices', () => {
  it.each(HAPPYWAN)('%s stores the SKU table’s list price per second', (id) => {
    const model = findModel('atlas', id)!;
    expect(model.rate).toEqual({ usdByResolution: { '480p': 0.05, '720p': 0.1, '1080p': 0.2 }, per: 'second' });
    expect(model.price).toBe('$0.05 / s @ 480p · $0.10 @ 720p · $0.20 @ 1080p');
  });

  // The page's worked estimates: 5 s 1080p $1.00, 10 s 720p $1.00, 15 s 480p
  // $0.75, 30 s 1080p $6.00, 45 s 1080p $9.00.
  it.each([
    ['1080p', 5, 1],
    ['720p', 10, 1],
    ['480p', 15, 0.75],
    ['1080p', 30, 6],
    ['1080p', 45, 9],
  ])('prices %s for %s s at $%s', (size, seconds, expected) => {
    for (const id of HAPPYWAN) {
      expect(resolveCatalogRate(findModel('atlas', id), seconds, 1, { size })).toMatchObject({ costUsd: expect.closeTo(expected, 8), confidence: 'estimated', quantity: { unit: 'second', value: seconds } });
    }
  });

  it('leaves a size it does not publish unpriced, never the cheapest tier', () => {
    expect(resolveCatalogRate(findModel('atlas', T2V), 5, 1, { size: '4K' })).toMatchObject({ costUsd: null, confidence: 'unknown' });
  });

  it('has no dated sale: the launch discount has no end, and the Giveback does not cover it', () => {
    for (const at of [Date.parse('2026-12-09T12:00:00Z'), ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION.startsAt, ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION.endsAt - 1]) {
      for (const id of HAPPYWAN) {
        expect(modelPromotionAt(id, at)).toBeUndefined();
        const model = findModel('atlas', id)!;
        expect(withModelSale(model, at)).toBe(model);
      }
    }
  });

  it('estimates a background job from the generated length, before it runs', () => {
    const request = (patch: Partial<CloudJobRequest>): CloudJobRequest => ({
      provider: 'atlas', modelId: T2V, mediaType: 'video', inputMode: 'text', prompt: 'p',
      values: { size: '720p', durationSeconds: 20 }, referenceIds: [], ...patch,
    });
    expect(estimateCloudJob(request({}))).toMatchObject({ costUsd: expect.closeTo(2, 8), confidence: 'estimated' });
    expect(buildAccountSpendEntry({ jobId: 'job', at: 1, result: { sources: [{}] }, request: request({ values: { size: '1080p', durationSeconds: 45 } }) })?.costUsd).toBeCloseTo(9, 8);
    // Reference video seconds are billed by Atlas at the output rate but are
    // not counted here: the estimate is the generated length only.
    const reference = request({ modelId: R2V, inputMode: 'reference', referenceIds: ['img'], referenceVideoIds: ['vid'], values: { size: '1080p', durationSeconds: 10 } });
    expect(estimateCloudJob(reference).costUsd).toBeCloseTo(2, 8);
  });

  it('tells an agent the sizes and the 2–45 s range with its 5 s default', () => {
    const models = describeModels(['atlas']).filter((model) => HAPPYWAN.includes(model.modelId));
    expect(models.map((model) => model.modelId)).toEqual(HAPPYWAN);
    for (const model of models) {
      for (const mode of model.modes) {
        expect(mode.fields.find((field) => field.key === 'durationSeconds')).toMatchObject({ type: 'number', min: 2, max: 45, default: 5 });
        expect(mode.fields.find((field) => field.key === 'size')).toMatchObject({ options: ['480p', '720p', '1080p'].map((value) => ({ label: value, value })) });
        expect(mode.fields.some((field) => field.key === 'audio')).toBe(false);
      }
    }
    const i2v = models.find((model) => model.modelId === I2V)!;
    for (const mode of i2v.modes) expect(mode.fields.some((field) => field.key === 'aspectRatio')).toBe(false);
  });
});
