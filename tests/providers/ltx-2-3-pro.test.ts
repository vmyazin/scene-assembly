// tests/providers/ltx-2-3-pro.test.ts
/**
 * LTX-2.3 Pro on Runware (`lightricks:ltx@2.3-pro`), read 2026-12-14 from the
 * model's `schema.json` (https://runware.ai/docs/models/lightricks-ltx-2-3-pro).
 * Every Runware call here is a mocked fetch; nothing is generated or billed.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/providers/video/route';
import { checkReferences, checkValues, describeModels } from '@/lib/account/model-schema';
import { providerVideoSpecs } from '@/lib/models/listbox-specs';
import {
  DEFAULT_MODELS,
  LTX_23_PRO_LIST_USD,
  LTX_23_PRO_MODEL,
  PROVIDER_MODELS,
  findModel,
  modelsFor,
  resolveDuration,
  resolveModel,
} from '@/lib/providers/catalog';
import { MODEL_PROMOTIONS, modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import { RUNWARE_LTX_23_PRO_DIMENSIONS, isLtx23Pro } from '@/lib/providers/output-size';
import {
  LTX_23_PRO_AUDIO_CLIPS,
  REFERENCE_AUDIO_MAX_BYTES,
  drivesWithAudio,
  drivingAudioLengthError,
  drivingAudioMaxSeconds,
  drivingAudioPricedSeconds,
  referenceClipFileError,
  referenceClipProbeError,
  referenceClipSetError,
  referenceClipsFor,
} from '@/lib/providers/reference-clips';
import { runwareCreateVideo } from '@/lib/providers/runware';
import type { VideoRequest } from '@/lib/providers/types';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const MODEL = 'lightricks:ltx@2.3-pro';
const model = findModel('runware', MODEL)!;
const TIERS = ['720p', '1080p', '2K', '4K'] as const;
/** The schema's `oneOf`, verbatim: the only width/height pairs it accepts. */
const SCHEMA_PAIRS: Array<[string, number, number]> = [
  ['720p · 16:9', 1280, 720], ['720p · 9:16', 720, 1280],
  ['1080p · 16:9', 1920, 1080], ['1080p · 9:16', 1080, 1920],
  ['2K · 16:9', 2560, 1440], ['2K · 9:16', 1440, 2560],
  ['4K · 16:9', 3840, 2160], ['4K · 9:16', 2160, 3840],
];
const PNG = 'data:image/png;base64,AAAA';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
    body: JSON.stringify({ operation: 'create', provider: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'A lighthouse keeper climbs the stairs', ...body }),
  }) as never);
}

/** Through the studio's own route, as the browser workspace sends it. */
async function routeTask(body: Record<string, unknown>) {
  const fetchMock = mockRunware();
  const response = await post(body);
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return sentTask(fetchMock);
}

/** A refusal at the route, before any Runware call. */
async function routeError(body: Record<string, unknown>) {
  const fetchMock = mockRunware();
  const response = await post(body);
  expect(response.status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
  return (await response.json()).error as string;
}

async function adapterTask(request: Omit<VideoRequest, 'apiKey' | 'model' | 'prompt'>) {
  const fetchMock = mockRunware();
  await runwareCreateVideo({ apiKey: 'rw-key', model: MODEL, prompt: 'p', ...request });
  return sentTask(fetchMock);
}

describe('LTX-2.3 Pro in the catalog', () => {
  it('uses the vendor id verbatim and offers text, a first frame, and first and last frames', () => {
    expect(LTX_23_PRO_MODEL).toBe(MODEL);
    expect(isLtx23Pro(MODEL)).toBe(true);
    expect(model).toMatchObject({
      label: 'LTX-2.3 Pro', fileCode: 'ltx-2_3-pro', kind: 'video', modes: ['text', 'image', 'frames'],
      maxInputImages: 2, maxPromptLength: 5_000, minPromptLength: 2, durations: [6, 8, 10], supportsAudio: true,
    });
    // Extend is not wired, there is no reference-image mode, no Fast/Quality
    // switch, and no tier-only form (the model has no `resolution` field).
    expect(model.modes).not.toContain('edit');
    expect(model.modes).not.toContain('reference');
    expect(model.videoEdit).toBeUndefined();
    expect(model.qualities).toBeUndefined();
    expect(model.tierWithInputs).toBeUndefined();
    expect(model.aspectRatios).toEqual(['16:9', '9:16']);
    expect(model.duration).toBeUndefined();
  });

  it('takes a first frame, or a first and last frame, as frameImages', () => {
    expect(model.videoInputs).toEqual({
      image: { field: 'frameImages', maxImages: 1 },
      frames: { field: 'frameImages', maxImages: 2 },
    });
  });

  it('lists exactly the schema’s eight width/height pairs, 720p 16:9 first, and nothing between 16:9 and 9:16', () => {
    expect(model.sizes).toEqual(SCHEMA_PAIRS.map(([label, width, height]) => ({ label, width, height })));
    for (const tier of TIERS) expect(Object.keys(RUNWARE_LTX_23_PRO_DIMENSIONS[tier])).toEqual(['16:9', '9:16']);
    for (const size of model.sizes!) expect(size.preset).toBeUndefined();
  });

  it('stores the schema’s list prices: T2V & I2V, and audio-to-video, per tier', () => {
    expect(LTX_23_PRO_LIST_USD).toEqual({
      video: { '720p': 0.04, '1080p': 0.08, '2K': 0.16, '4K': 0.32 },
      audioToVideo: { '720p': 0.06, '1080p': 0.10, '2K': 0.18, '4K': 0.34 },
    });
    expect(model.rate).toEqual({ per: 'second', usdByResolution: LTX_23_PRO_LIST_USD.video, audioUsdByResolution: LTX_23_PRO_LIST_USD.video });
    expect(model.audioToVideoRate).toEqual({ per: 'second', usdByResolution: LTX_23_PRO_LIST_USD.audioToVideo });
    expect(model.referenceRate).toBeUndefined();
    expect(model.price).toMatch(/^\$0\.04 \/ s @ 720p/);
  });

  it('has no promotion: the schema’s x-pricing carries no sale', () => {
    expect(MODEL_PROMOTIONS.some((promotion) => promotion.modelIds.includes(MODEL))).toBe(false);
    for (const at of [Date.parse('2026-03-05T00:00:00Z'), Date.parse('2026-12-14T12:00:00Z'), Date.parse('2027-06-01T00:00:00Z')]) {
      expect(modelPromotionAt(MODEL, at)).toBeUndefined();
      expect(withModelSale(model, at)).toBe(model);
    }
  });

  it('sits after FLUX 3.1 Video and leaves the Runware default video model alone', () => {
    const videos = modelsFor('runware', 'video');
    // Vidu Q4 Preview (2026-12-31) is the one model added after it.
    expect(videos.at(-2)?.id).toBe(MODEL);
    expect(videos.at(-1)?.id).toBe('vidu:q4@preview');
    const ids = PROVIDER_MODELS.runware.map((entry) => entry.id);
    expect(ids.indexOf(MODEL)).toBe(ids.indexOf('bfl:flux@3.1-video') + 1);
    expect(DEFAULT_MODELS.runware.video).toBe('lightricks:ltx@2.5-fast');
    expect(resolveModel('runware', 'video')).toBe('lightricks:ltx@2.5-fast');
    expect(resolveModel('runware', 'video', MODEL)).toBe(MODEL);
  });

  it('keeps its file code unique among Runware models', () => {
    expect(PROVIDER_MODELS.runware.filter((entry) => entry.fileCode === 'ltx-2_3-pro')).toHaveLength(1);
  });

  it('never names the non-Pro Runware id lightricks:ltx@2.3 anywhere in the catalog or app code', () => {
    expect(PROVIDER_MODELS.runware.some((entry) => entry.id === 'lightricks:ltx@2.3')).toBe(false);
    const root = join(__dirname, '..', '..');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name.startsWith('.')) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(name) && /lightricks:ltx@2\.3(?!-pro)/.test(readFileSync(path, 'utf8'))) hits.push(path);
      }
    };
    for (const dir of ['app', 'components', 'lib', 'cloud/src']) walk(join(root, dir));
    expect(hits).toEqual([]);
  });
});

describe('LTX-2.3 Pro audio track', () => {
  const audio = LTX_23_PRO_AUDIO_CLIPS.audio!;

  it('is one audio track that drives the video, in Text, Image and First/last frame modes, never a reference video', () => {
    expect(model.referenceClips).toBe(LTX_23_PRO_AUDIO_CLIPS);
    expect(LTX_23_PRO_AUDIO_CLIPS).toMatchObject({ modes: ['text', 'image', 'frames'], audioRequiresVisual: false, drivingAudio: { maxSecondsByTier: { '2K': 10, '4K': 10 } } });
    expect(LTX_23_PRO_AUDIO_CLIPS.video).toBeUndefined();
    expect(audio).toMatchObject({ max: 1, minSeconds: 2, maxSeconds: 20, formatsLabel: 'MP3 or WAV' });
    for (const mode of ['text', 'image', 'frames'] as const) expect(referenceClipsFor(model, mode)).toBe(LTX_23_PRO_AUDIO_CLIPS);
    expect(referenceClipsFor(model, 'reference')).toBeUndefined();
  });

  it('never allows more bytes than the vendor’s 32 MiB or the app’s audio ceiling', () => {
    expect(audio.maxBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(audio.maxBytes).toBe(REFERENCE_AUDIO_MAX_BYTES);
    expect(referenceClipFileError(audio, { type: 'audio/mpeg', size: audio.maxBytes, name: 'a.mp3' })).toBeNull();
    expect(referenceClipFileError(audio, { type: 'audio/mpeg', size: audio.maxBytes + 1, name: 'a.mp3' })).toMatch(/MP3 or WAV/);
  });

  it('allows 2–20 s at 720p and 1080p, 2–10 s at 2K and 4K', () => {
    expect(referenceClipProbeError(audio, { durationSeconds: 1.5 })).toMatch(/2–20 seconds/);
    expect(referenceClipProbeError(audio, { durationSeconds: 20 })).toBeNull();
    expect(referenceClipProbeError(audio, { durationSeconds: 21 })).toMatch(/2–20 seconds/);
    for (const [label] of SCHEMA_PAIRS) {
      const max = label.startsWith('2K') || label.startsWith('4K') ? 10 : 20;
      expect(drivingAudioMaxSeconds(LTX_23_PRO_AUDIO_CLIPS, label), label).toBe(max);
      expect(drivingAudioLengthError(LTX_23_PRO_AUDIO_CLIPS, label, max)).toBeNull();
      expect(drivingAudioLengthError(LTX_23_PRO_AUDIO_CLIPS, label, 2)).toBeNull();
      expect(drivingAudioLengthError(LTX_23_PRO_AUDIO_CLIPS, label, max + 0.5)).toMatch(new RegExp(`2–${max} seconds`));
      expect(drivingAudioLengthError(LTX_23_PRO_AUDIO_CLIPS, label, 1.5)).toMatch(new RegExp(`2–${max} seconds`));
    }
    expect(drivingAudioLengthError(LTX_23_PRO_AUDIO_CLIPS, '4K · 9:16', 12)).toBe('The audio must be 2–10 seconds at 4K. This one is 12.0s.');
  });

  it('may sit beside one or two frames, and is the only audio', () => {
    expect(referenceClipSetError(LTX_23_PRO_AUDIO_CLIPS, { images: 2, videos: 0, audios: 1 })).toBeNull();
    expect(referenceClipSetError(LTX_23_PRO_AUDIO_CLIPS, { images: 0, videos: 0, audios: 1 })).toBeNull();
    expect(drivesWithAudio(LTX_23_PRO_AUDIO_CLIPS, 1)).toBe(true);
    expect(drivesWithAudio(LTX_23_PRO_AUDIO_CLIPS, 0)).toBe(false);
    // Seedance's reference audio is not a soundtrack.
    expect(drivesWithAudio(findModel('runware', 'bytedance:seedance@2.5')!.referenceClips, 1)).toBe(false);
  });
});

describe('LTX-2.3 Pro request bodies', () => {
  it('text: the size’s width and height, duration, fps 24 and settings.audio, never resolution', async () => {
    // The workspace also sends the ratio its size names; it is never written.
    const task = await routeTask({ inputMode: 'text', size: '1080p · 9:16', aspectRatio: '9:16', durationSeconds: 8, audio: true });
    expect(task).toEqual({
      taskType: 'videoInference', taskUUID: expect.any(String), model: MODEL, positivePrompt: 'A lighthouse keeper climbs the stairs',
      deliveryMethod: 'async', includeCost: true, width: 1080, height: 1920, duration: 8, fps: 24, settings: { audio: true },
    });
  });

  it('writes the audio switch off, explicitly, when it is off or not sent; and the default size and length', async () => {
    expect((await routeTask({ inputMode: 'text', audio: false })).settings).toEqual({ audio: false });
    const bare = await routeTask({ inputMode: 'text' });
    expect(bare).toMatchObject({ width: 1280, height: 720, duration: 6, fps: 24, settings: { audio: false } });
    expect(bare.resolution).toBeUndefined();
    expect(bare.inputs).toBeUndefined();
  });

  it('snaps a length it does not publish to 6, 8 or 10', async () => {
    expect((await routeTask({ inputMode: 'text', durationSeconds: 9.5 })).duration).toBe(10);
    expect((await routeTask({ inputMode: 'text', durationSeconds: 20 })).duration).toBe(10);
    expect((await routeTask({ inputMode: 'text', durationSeconds: 2 })).duration).toBe(6);
    expect(resolveDuration('runware', MODEL, undefined, 'frames')).toBe(6);
  });

  it('image: one first frame as frameImages, with the size’s pair (there is no tier form)', async () => {
    const task = await routeTask({ inputMode: 'image', images: [PNG], size: '4K · 16:9', durationSeconds: 10, audio: true });
    expect(task).toMatchObject({ inputs: { frameImages: [PNG] }, width: 3840, height: 2160, duration: 10, fps: 24, settings: { audio: true } });
    expect(task.resolution).toBeUndefined();
    expect(Object.keys(task.inputs as object)).toEqual(['frameImages']);
  });

  it('frames: a first and a last frame, in order', async () => {
    const LAST = 'data:image/png;base64,BBBB';
    const task = await routeTask({ inputMode: 'frames', images: [PNG, LAST], size: '2K · 9:16', durationSeconds: 6 });
    expect(task).toMatchObject({ inputs: { frameImages: [PNG, LAST] }, width: 1440, height: 2560, duration: 6, fps: 24, settings: { audio: false } });
    expect(task.resolution).toBeUndefined();
  });

  it('audio to video: inputs.audio, the pair and fps, and no duration and no settings.audio', async () => {
    const task = await routeTask({ inputMode: 'text', referenceAudios: [id(1)], size: '1080p · 16:9' });
    expect(task).toEqual({
      taskType: 'videoInference', taskUUID: expect.any(String), model: MODEL, positivePrompt: 'A lighthouse keeper climbs the stairs',
      deliveryMethod: 'async', includeCost: true, width: 1920, height: 1080, fps: 24, inputs: { audio: id(1) },
    });
  });

  it('first frame + audio, and first and last frames + audio, in one request', async () => {
    const first = await routeTask({ inputMode: 'image', images: [PNG], referenceAudios: [id(2)], size: '720p · 9:16' });
    expect(first).toMatchObject({ inputs: { frameImages: [PNG], audio: id(2) }, width: 720, height: 1280, fps: 24 });
    expect(first.duration).toBeUndefined();
    expect(first.settings).toBeUndefined();
    const both = await routeTask({ inputMode: 'frames', images: [PNG, PNG], referenceAudios: [id(3)], size: '4K · 9:16' });
    expect(both).toMatchObject({ inputs: { frameImages: [PNG, PNG], audio: id(3) }, width: 2160, height: 3840, fps: 24 });
    expect(both.duration).toBeUndefined();
    expect(both.settings).toBeUndefined();
    expect(JSON.stringify(both)).not.toMatch(/referenceAudios|resolution/);
  });

  it('refuses a duration or an audio switch beside the audio track, at the route', async () => {
    expect(await routeError({ inputMode: 'text', referenceAudios: [id(1)], durationSeconds: 6 })).toMatch(/audio sets this clip’s length/);
    expect(await routeError({ inputMode: 'image', images: [PNG], referenceAudios: [id(1)], audio: true })).toMatch(/Remove the audio switch/);
    expect(await routeError({ inputMode: 'text', referenceAudios: [id(1)], audio: false })).toMatch(/Remove the audio switch/);
  });

  it('refuses a second audio track, a reference video, a reference mode, an edit and a source video', async () => {
    expect(await routeError({ inputMode: 'text', referenceAudios: [id(1), id(2)] })).toMatch(/up to 1 reference audio clip\./);
    expect(await routeError({ inputMode: 'text', referenceVideos: [id(1)] })).toMatch(/reference video/);
    expect(await routeError({ inputMode: 'reference', images: [PNG] })).toMatch(/does not support reference/);
    expect(await routeError({ inputMode: 'edit', sourceVideo: id(4) })).toMatch(/does not support edit/);
    expect(await routeError({ inputMode: 'text', sourceVideo: id(4) })).toMatch(/Source video requires Edit/);
  });

  it('refuses a prompt under 2 or over 5,000 characters, and a third frame', async () => {
    expect(await routeError({ inputMode: 'text', prompt: 'a' })).toMatch(/at least 2 characters/);
    expect(await routeError({ inputMode: 'text', prompt: 'a'.repeat(5001) })).toMatch(/up to 5,000 characters/);
    await routeTask({ inputMode: 'text', prompt: 'ab' });
    await routeTask({ inputMode: 'text', prompt: 'a'.repeat(5000) });
    expect(await routeError({ inputMode: 'frames', images: [PNG, PNG, PNG] })).toMatch(/at most 2 images/);
    expect(await routeError({ inputMode: 'image', images: [PNG, PNG] })).toMatch(/at most 1 images/);
  });

  it('the adapter itself refuses what the vendor would: an off-table size, a tier, an unlisted length, and audio-track conflicts', async () => {
    await expect(adapterTask({ inputMode: 'text', width: 1280, height: 704, durationSeconds: 6 })).rejects.toThrow(/16:9 or 9:16 only/);
    await expect(adapterTask({ inputMode: 'text', resolution: '1080p', durationSeconds: 6 })).rejects.toThrow(/16:9 or 9:16 only/);
    await expect(adapterTask({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 12 })).rejects.toThrow(/6, 8, or 10/);
    await expect(adapterTask({ inputMode: 'text', width: 1280, height: 720 })).rejects.toThrow(/6, 8, or 10/);
    await expect(adapterTask({ inputMode: 'text', width: 1280, height: 720, referenceAudios: [id(1)], durationSeconds: 6 })).rejects.toThrow(/Send no duration/);
    await expect(adapterTask({ inputMode: 'text', width: 1280, height: 720, referenceAudios: [id(1)], audio: true })).rejects.toThrow(/no audio switch/);
    await expect(adapterTask({ inputMode: 'text', width: 1280, height: 720, referenceAudios: [id(1), id(2)] })).rejects.toThrow(/one audio track/);
    await expect(adapterTask({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 6, referenceVideos: [id(1)] })).rejects.toThrow(/no reference video/);
    await expect(adapterTask({ inputMode: 'frames', inputField: 'frameImages', images: [PNG, PNG, PNG], width: 1280, height: 720, durationSeconds: 6 })).rejects.toThrow(/first and last frame/);
    await expect(adapterTask({ inputMode: 'reference', inputField: 'referenceImages', images: [PNG], width: 1280, height: 720, durationSeconds: 6 })).rejects.toThrow(/not reference images/);
    await expect(adapterTask({ inputMode: 'edit', sourceVideo: id(5) })).rejects.toThrow();
    const ok = await adapterTask({ inputMode: 'text', width: 2560, height: 1440, referenceAudios: [id(6)] });
    expect(ok).toMatchObject({ width: 2560, height: 1440, fps: 24, inputs: { audio: id(6) } });
  });

  it('never sends resolution, and never a duration or settings.audio beside inputs.audio, in any wired mode', async () => {
    const bodies = [
      { inputMode: 'text' },
      { inputMode: 'image', images: [PNG] },
      { inputMode: 'frames', images: [PNG, PNG] },
      { inputMode: 'text', referenceAudios: [id(1)] },
      { inputMode: 'image', images: [PNG], referenceAudios: [id(1)] },
      { inputMode: 'frames', images: [PNG, PNG], referenceAudios: [id(1)] },
    ];
    for (const [label] of SCHEMA_PAIRS) {
      for (const body of bodies) {
        const task = await routeTask({ ...body, size: label });
        const pair = SCHEMA_PAIRS.find(([name]) => name === label)!;
        expect([task.width, task.height], `${label} ${JSON.stringify(body)}`).toEqual([pair[1], pair[2]]);
        expect(task.resolution).toBeUndefined();
        expect(task.fps).toBe(24);
        const audioTrack = (task.inputs as Record<string, unknown> | undefined)?.audio !== undefined;
        expect(audioTrack).toBe('referenceAudios' in body);
        if (audioTrack) {
          expect(task.duration).toBeUndefined();
          expect(task.settings).toBeUndefined();
        } else {
          expect([6, 8, 10]).toContain(task.duration);
          expect(task.settings).toEqual({ audio: false });
        }
      }
    }
  });

  it('leaves other Runware video bodies without fps or settings.audio', async () => {
    const fetchMock = mockRunware();
    await runwareCreateVideo({ apiKey: 'k', model: 'lightricks:ltx@2.5-fast', prompt: 'p', inputMode: 'text', width: 1280, height: 720, durationSeconds: 6 });
    const task = sentTask(fetchMock);
    expect(task.fps).toBeUndefined();
    expect(task.settings).toBeUndefined();
  });
});

describe('LTX-2.3 Pro pricing: the estimate names what the request sends', () => {
  const estimate = (size: string, seconds: number | undefined, controls: { inputMode?: string; audio?: boolean; audioToVideo?: boolean } = {}) =>
    resolveCatalogRate(withModelSale(model), seconds, 1, { size, inputMode: 'text', ...controls }).costUsd;

  it('prices text, a first frame and first and last frames at the T2V & I2V rate times 6, 8 or 10 s, sound on or off', () => {
    for (const tier of TIERS) {
      for (const ratio of ['16:9', '9:16']) {
        for (const inputMode of ['text', 'image', 'frames']) {
          for (const seconds of [6, 8, 10]) {
            const expected = LTX_23_PRO_LIST_USD.video[tier] * seconds;
            expect(estimate(`${tier} · ${ratio}`, seconds, { inputMode }), `${tier} ${inputMode} ${seconds}`).toBeCloseTo(expected, 10);
            expect(estimate(`${tier} · ${ratio}`, seconds, { inputMode, audio: true })).toBeCloseTo(expected, 10);
          }
        }
      }
    }
    expect(estimate('720p · 16:9', 6)).toBeCloseTo(0.24, 10);
    expect(estimate('4K · 9:16', 10)).toBeCloseTo(3.2, 10);
  });

  it('prices a run made to an audio track at the audio-to-video rate times the audio’s length, rounded up', () => {
    for (const tier of TIERS) {
      for (const inputMode of ['text', 'image', 'frames']) {
        expect(estimate(`${tier} · 16:9`, 10, { inputMode, audioToVideo: true }), `${tier} ${inputMode}`).toBeCloseTo(LTX_23_PRO_LIST_USD.audioToVideo[tier] * 10, 10);
      }
    }
    expect(drivingAudioPricedSeconds(7.2)).toBe(8);
    expect(drivingAudioPricedSeconds(8)).toBe(8);
    expect(drivingAudioPricedSeconds(19.0000001)).toBe(19);
    expect(drivingAudioPricedSeconds(undefined)).toBeUndefined();
    expect(estimate('1080p · 16:9', drivingAudioPricedSeconds(7.2), { audioToVideo: true })).toBeCloseTo(0.8, 10);
    expect(estimate('2K · 9:16', drivingAudioPricedSeconds(9.4), { audioToVideo: true })).toBeCloseTo(1.8, 10);
  });

  it('prices nothing it cannot know: no size, no length, or an audio run on a model without that rate', () => {
    expect(resolveCatalogRate(model, 6, 1, { inputMode: 'text' }).costUsd).toBeNull();
    expect(resolveCatalogRate(model, undefined, 1, { inputMode: 'text', size: '720p · 16:9', audioToVideo: true }).costUsd).toBeNull();
    const flux = findModel('runware', 'bfl:flux@3.1-video')!;
    expect(resolveCatalogRate(flux, 6, 1, { inputMode: 'text', size: '720p · 16:9', audioToVideo: true }).costUsd).toBeNull();
  });

  it('shows the cheapest list figure in the picker', () => {
    const cell = providerVideoSpecs(model)[3];
    expect(cell.kind === 'text' ? cell.value : undefined).toBe('$0.04/s');
  });
});

describe('LTX-2.3 Pro for agents', () => {
  const descriptor = () => describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;

  it('describes the three modes with size, duration and audio fields, and the audio track', () => {
    const modes = descriptor().modes;
    expect(modes.map((mode) => mode.mode)).toEqual(['text', 'image', 'frames']);
    for (const mode of modes) {
      expect(mode.fields.find((field) => field.key === 'durationSeconds')).toMatchObject({ type: 'select', default: 6, description: expect.stringMatching(/audio sets the length/) });
      expect(mode.fields.find((field) => field.key === 'durationSeconds')?.options?.map((option) => option.value)).toEqual([6, 8, 10]);
      expect(mode.fields.find((field) => field.key === 'size')?.options?.map((option) => option.value)).toEqual(SCHEMA_PAIRS.map(([label]) => label));
      expect(mode.fields.find((field) => field.key === 'audio')).toMatchObject({ type: 'boolean' });
      expect(mode.fields.some((field) => field.key === 'aspectRatio' || field.key === 'quality')).toBe(false);
      expect(mode.clips).toEqual({ audio: { max: 1 }, audioRequiresVisual: false, drivingAudio: { minSeconds: 2, maxSeconds: 20, maxSecondsByTier: { '2K': 10, '4K': 10 } } });
    }
    expect(modes.find((mode) => mode.mode === 'text')!.references).toEqual({ min: 0, max: 0 });
    expect(modes.find((mode) => mode.mode === 'image')!.references).toEqual({ min: 1, max: 1 });
    expect(modes.find((mode) => mode.mode === 'frames')!.references).toEqual({ min: 2, max: 2 });
  });

  it('accepts audio alone or beside frames, and one track only', () => {
    const [text, image, frames] = descriptor().modes;
    expect(checkReferences(text, 0, false, { audios: 1 })).toBeNull();
    expect(checkReferences(image, 1, false, { audios: 1 })).toBeNull();
    expect(checkReferences(frames, 2, false, { audios: 1 })).toBeNull();
    expect(checkReferences(text, 0, false, { audios: 2 })).toMatch(/up to 1 reference audio/);
    expect(checkReferences(text, 0, false, { videos: 1 })).toMatch(/does not take reference video/);
  });

  it('writes 6 seconds and audio off by default, and refuses a length it does not publish', () => {
    const text = descriptor().modes[0];
    expect(checkValues(text, {})).toEqual({ ok: true, values: { size: '720p · 16:9', durationSeconds: 6 } });
    expect(checkValues(text, { durationSeconds: 12 })).toMatchObject({ ok: false, field: 'durationSeconds' });
  });
});
