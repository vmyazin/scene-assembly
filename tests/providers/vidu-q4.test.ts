// tests/providers/vidu-q4.test.ts
/**
 * Vidu Q4 Preview on Runware (`vidu:q4@preview`), read 2026-12-31 from
 * https://runware.ai/docs/models/vidu-q4-preview and its schema.json. Every
 * Runware call here is a mocked fetch; nothing is generated or billed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/providers/video/route';
import type { CloudJobRequest } from '@/lib/account/contracts';
import { checkReferences, describeModels } from '@/lib/account/model-schema';
import { DEFAULT_MODELS, VIDU_Q4_MODEL, findModel, modeDuration, modeSizes, modelsFor, resolveDuration, resolveVideoInput } from '@/lib/providers/catalog';
import { modelPromotionAt, withModelSale } from '@/lib/providers/model-promotions';
import {
  VIDU_Q4_REFERENCE_CLIPS,
  audioClipLabel,
  referenceClipProbeError,
  referenceClipSetError,
  referenceClipsFor,
} from '@/lib/providers/reference-clips';
import { runwareCreateVideo } from '@/lib/providers/runware';
import type { VideoRequest } from '@/lib/providers/types';
import { VIDU_Q4_LIST_USD, VIDU_Q4_REFERENCE_SIZES, VIDU_Q4_SIZES, viduQ4ReferencePair, viduQ4Seconds, viduQ4TaskError } from '@/lib/providers/vidu-q4';
import { catalogRateFigure } from '@/lib/spend/account';
import { routePrice } from '@/lib/spend/estimate';
import { resolveCatalogRate } from '@/lib/spend/resolve';

const MODEL = 'vidu:q4@preview';
const model = findModel('runware', MODEL)!;
const PNG = 'data:image/png;base64,AAAA';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The schema's two `oneOf` lists, copied verbatim (text runs, then runs with reference images). */
const TEXT_PAIRS: Array<[number, number]> = [
  [960, 540], [832, 624], [720, 720], [624, 832], [540, 960],
  [1280, 720], [1108, 832], [960, 960], [832, 1108], [720, 1280],
  [1920, 1080], [1662, 1248], [1440, 1440], [1248, 1662], [1080, 1920],
  [2560, 1440], [2216, 1664], [1920, 1920], [1664, 2216], [1440, 2560],
  [3840, 2160], [3324, 2496], [2880, 2880], [2496, 3324], [2160, 3840],
];
const REFERENCE_PAIRS: Array<[number, number]> = [
  [960, 528], [816, 608], [720, 720], [608, 816], [528, 960],
  [1280, 720], [1104, 816], [960, 960], [816, 1104], [720, 1280],
  [1920, 1080], [1674, 1238], [1440, 1440], [1238, 1674], [1080, 1920],
  [2560, 1440], [2208, 1632], [1920, 1920], [1632, 2208], [1440, 2560],
  [3840, 2160], [3312, 2448], [2880, 2880], [2448, 3312], [2160, 3840],
];
const key = ([w, h]: readonly [number, number] | [number | undefined, number | undefined]) => `${w}x${h}`;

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
    body: JSON.stringify({ operation: 'create', provider: 'runware', apiKey: 'rw-key', model: MODEL, prompt: 'A sharpener tests freshly honed shears on silk', ...body }),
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

type Partial4 = Omit<VideoRequest, 'apiKey' | 'model' | 'prompt'> & { prompt?: string };

async function adapterTask(request: Partial4) {
  const fetchMock = mockRunware();
  await runwareCreateVideo({ apiKey: 'rw-key', model: MODEL, prompt: 'Go now', ...request });
  return sentTask(fetchMock);
}

async function adapterError(request: Partial4) {
  const fetchMock = mockRunware();
  const error = await runwareCreateVideo({ apiKey: 'rw-key', model: MODEL, prompt: 'Go now', ...request }).then(() => null, (failure: Error) => failure);
  expect(error).toMatchObject({ status: 400 });
  expect(fetchMock).not.toHaveBeenCalled();
  return error!.message;
}

describe('Vidu Q4 Preview in the catalog', () => {
  it('uses the vendor id verbatim, with text, first frame, first and last frame, references and the audio switch', () => {
    expect(VIDU_Q4_MODEL).toBe(MODEL);
    expect(model).toMatchObject({
      label: 'Vidu Q4 Preview', fileCode: 'vidu-q4-preview', kind: 'video', modes: ['text', 'image', 'frames', 'reference'],
      maxInputImages: 14, maxPromptLength: 20_000, supportsAudio: true, tierWithInputs: 'frames',
      price: '$0.045 / s @ 540p · $0.08 720p · $0.08 1080p · $0.16 2K · $0.32 4K',
      rate: { per: 'second', usdByResolution: { '540p': 0.045, '720p': 0.08, '1080p': 0.08, '2K': 0.16, '4K': 0.32 } },
    });
    // Sound on bills the same figure; repeating it makes the audio switch read "same either way".
    expect(model.rate?.audioUsdByResolution).toEqual(model.rate?.usdByResolution);
    expect(model.rate?.inputImageUsd).toBeUndefined();
    expect(model.note).toMatch(/^Preview model/);
    expect(model.videoEdit).toBeUndefined();
    expect(model.draftPreview).toBeUndefined();
  });

  it('is the newest Runware video model, and the Runware video default does not move', () => {
    expect(modelsFor('runware', 'video').at(-1)?.id).toBe(MODEL);
    expect(DEFAULT_MODELS.runware.video).toBe('lightricks:ltx@2.5-fast');
    // Vidu Q3 Turbo on Comet is a different model and stays.
    expect(findModel('comet', 'viduq3-turbo')).toBeDefined();
  });

  it('lists the 25 text pairs, 720p 16:9 first, and reads the 25 reference pairs under the same labels in reference mode', () => {
    expect(model.sizes).toBe(VIDU_Q4_SIZES);
    expect(model.sizes?.[0]).toEqual({ label: '720p · 16:9', width: 1280, height: 720 });
    expect(new Set(model.sizes!.map((size) => key([size.width, size.height])))).toEqual(new Set(TEXT_PAIRS.map(key)));
    expect(new Set(VIDU_Q4_REFERENCE_SIZES.map((size) => key([size.width, size.height])))).toEqual(new Set(REFERENCE_PAIRS.map(key)));
    expect(VIDU_Q4_REFERENCE_SIZES.map((size) => size.label)).toEqual(model.sizes!.map((size) => size.label));
    expect(modeSizes(model, 'reference')).toBe(VIDU_Q4_REFERENCE_SIZES);
    for (const mode of ['text', 'image', 'frames'] as const) expect(modeSizes(model, mode)).toBe(VIDU_Q4_SIZES);
    expect(modeSizes(findModel('runware', 'pixverse:pixverse@7'), 'reference')).toBe(findModel('runware', 'pixverse:pixverse@7')!.sizes);
    expect(new Set(model.sizes!.map((size) => size.label.split(' · ')[0]))).toEqual(new Set(['540p', '720p', '1080p', '2K', '4K']));
  });

  it('maps each text pair to the reference pair of the same tier and shape', () => {
    expect(viduQ4ReferencePair(1108, 832)).toEqual([1104, 816]);
    expect(viduQ4ReferencePair(960, 540)).toEqual([960, 528]);
    expect(viduQ4ReferencePair(3324, 2496)).toEqual([3312, 2448]);
    expect(viduQ4ReferencePair(1920, 1080)).toEqual([1920, 1080]);
    expect(viduQ4ReferencePair(1674, 1238)).toEqual([1674, 1238]);
    expect(viduQ4ReferencePair(1000, 1000)).toBeUndefined();
  });

  it('holds text and a first and last frame to 4–15 s, a first frame and references to 3–16 s', () => {
    expect(model.duration).toEqual({ type: 'range', min: 3, max: 16, default: 5 });
    expect(modeDuration(model, 'text')).toEqual({ type: 'range', min: 4, max: 15, default: 5 });
    expect(modeDuration(model, 'frames')).toEqual({ type: 'range', min: 4, max: 15, default: 5 });
    expect(modeDuration(model, 'image')).toEqual({ type: 'range', min: 3, max: 16, default: 5 });
    expect(modeDuration(model, 'reference')).toEqual({ type: 'range', min: 3, max: 16, default: 5 });
    expect(resolveDuration('runware', MODEL, 3, 'text')).toBe(4);
    expect(resolveDuration('runware', MODEL, 16, 'frames')).toBe(15);
    expect(resolveDuration('runware', MODEL, 3, 'image')).toBe(3);
    expect(resolveDuration('runware', MODEL, 16, 'reference')).toBe(16);
    expect(resolveDuration('runware', MODEL, 17, 'reference')).toBe(16);
    expect(viduQ4Seconds({ frames: 0, references: 0 })).toEqual({ min: 4, max: 15 });
    expect(viduQ4Seconds({ frames: 2, references: 0 })).toEqual({ min: 4, max: 15 });
    expect(viduQ4Seconds({ frames: 1, references: 0 })).toEqual({ min: 3, max: 16 });
    expect(viduQ4Seconds({ frames: 0, references: 3 })).toEqual({ min: 3, max: 16 });
    // A model with only a mode ceiling (HeyGen) keeps its own floor.
    expect(modeDuration(findModel('runware', 'heygen:video@1.0'), 'reference')).toEqual({ type: 'range', min: 5, max: 15, default: 5 });
  });

  it('takes frames as frameImages and tagged references as referenceImages, never both', () => {
    expect(resolveVideoInput('runware', MODEL, 'image')).toEqual({ field: 'frameImages', maxImages: 1 });
    expect(resolveVideoInput('runware', MODEL, 'frames')).toEqual({ field: 'frameImages', maxImages: 2 });
    expect(resolveVideoInput('runware', MODEL, 'reference')).toEqual({ field: 'referenceImages', maxImages: 14, clientMaxImages: 5, promptSyntax: 'at-image-index', mediaIds: true });
    expect(resolveVideoInput('runware', MODEL, 'reference')?.combinesWithFrames).toBeUndefined();
  });

  it('takes up to 3 voice clips of 3–12 s in reference mode, each the voice of the image in its position', () => {
    expect(model.referenceClips).toBe(VIDU_Q4_REFERENCE_CLIPS);
    expect(VIDU_Q4_REFERENCE_CLIPS).toMatchObject({ modes: ['reference'], audioRequiresVisual: true, voicesForImages: true, audio: { max: 3, minSeconds: 3, maxSeconds: 12 } });
    expect(VIDU_Q4_REFERENCE_CLIPS.video).toBeUndefined();
    for (const mode of ['text', 'image', 'frames'] as const) expect(referenceClipsFor(model, mode)).toBeUndefined();
    const audio = VIDU_Q4_REFERENCE_CLIPS.audio!;
    expect(referenceClipProbeError(audio, { durationSeconds: 5 })).toBeNull();
    expect(referenceClipProbeError(audio, { durationSeconds: 2.5 })).toMatch(/3–12 seconds/);
    expect(referenceClipProbeError(audio, { durationSeconds: 12.5 })).toMatch(/3–12 seconds/);
    expect(referenceClipSetError(VIDU_Q4_REFERENCE_CLIPS, { images: 2, videos: 0, audios: 2 })).toBeNull();
    expect(referenceClipSetError(VIDU_Q4_REFERENCE_CLIPS, { images: 1, videos: 0, audios: 2 })).toMatch(/2 voice clips need 2 reference images/);
    expect(referenceClipSetError(VIDU_Q4_REFERENCE_CLIPS, { images: 0, videos: 0, audios: 1 })).toMatch(/Add a reference image/);
    expect(audioClipLabel(VIDU_Q4_REFERENCE_CLIPS, 'at-image-index', 1)).toBe('Voice of @Image2');
    expect(audioClipLabel(findModel('runware', 'pixverse:pixverse@7')!.referenceClips, 'at-image-index', 0)).toBe('@Audio1');
  });
});

describe('Vidu Q4 Preview pricing (list, per second)', () => {
  it('prices each tier per requested second, with no charge for audio, references or voices', () => {
    for (const [tier, usd] of Object.entries(VIDU_Q4_LIST_USD)) {
      for (const inputMode of ['text', 'image', 'frames', 'reference']) {
        for (const audio of [true, false]) {
          expect(resolveCatalogRate(model, 6, 1, { size: `${tier} · 16:9`, inputMode, audio, inputImages: inputMode === 'reference' ? 3 : 0 }).costUsd).toBeCloseTo(usd * 6, 10);
        }
      }
    }
    expect(resolveCatalogRate(model, 10, 1, { size: '540p · 4:3' }).costUsd).toBeCloseTo(0.45, 10);
    expect(resolveCatalogRate(model, 16, 1, { size: '4K · 1:1', inputMode: 'reference' }).costUsd).toBeCloseTo(5.12, 10);
    expect(resolveCatalogRate(model, undefined, 1, { size: '720p · 16:9' }).costUsd).toBeNull();
  });

  it('matches the page’s four examples: 5 s at 720p or 1080p is $0.40', () => {
    expect(resolveCatalogRate(model, 5, 1, { size: '720p · 16:9', inputMode: 'image' }).costUsd).toBeCloseTo(0.4, 10);
    expect(resolveCatalogRate(model, 5, 1, { size: '1080p · 9:16', inputMode: 'reference', inputImages: 2, audio: true }).costUsd).toBeCloseTo(0.4, 10);
    expect(resolveCatalogRate(model, 5, 1, { size: '720p · 16:9', inputMode: 'text', audio: true }).costUsd).toBeCloseTo(0.4, 10);
    expect(resolveCatalogRate(model, 5, 1, { size: '1080p · 16:9', inputMode: 'frames' }).costUsd).toBeCloseTo(0.4, 10);
  });

  it('gives the workspace, agent routing and the account ledger the same figure, with no sale', () => {
    const base: CloudJobRequest & { provider: 'runware' } = { provider: 'runware', modelId: MODEL, mediaType: 'video', inputMode: 'text', prompt: 'p', values: { size: '2K · 9:16', durationSeconds: 12, audio: true }, referenceIds: [] };
    expect(catalogRateFigure(base, 1).costUsd).toBeCloseTo(1.92, 10);
    expect(routePrice(base).usd).toBeCloseTo(1.92, 10);
    expect(catalogRateFigure({ ...base, inputMode: 'reference', referenceIds: ['a', 'b'], referenceAudioIds: ['v'], values: { size: '1080p · 9:16', durationSeconds: 5 } }, 1).costUsd).toBeCloseTo(0.4, 10);
    expect(modelPromotionAt(MODEL, Date.parse('2026-12-31T12:00:00Z'))).toBeUndefined();
    expect(withModelSale(model, Date.parse('2026-12-31T12:00:00Z'))).toBe(model);
  });
});

describe('Vidu Q4 Preview text-to-video payload', () => {
  it('sends the exact text pair, the duration and settings.audio, never a resolution', async () => {
    const sent = await routeTask({ inputMode: 'text', size: '720p · 4:3', durationSeconds: 8, audio: true });
    expect(sent).toMatchObject({ taskType: 'videoInference', model: MODEL, width: 1108, height: 832, duration: 8, settings: { audio: true }, deliveryMethod: 'async', includeCost: true });
    expect(sent.resolution).toBeUndefined();
    expect(sent.inputs).toBeUndefined();
    expect((await routeTask({ inputMode: 'text', size: '4K · 9:16', audio: false })).settings).toEqual({ audio: false });
  });

  it('sends every text pair through the studio route, the label deciding the shape', async () => {
    for (const size of model.sizes!) {
      const sent = await routeTask({ inputMode: 'text', size: size.label, durationSeconds: 5 });
      expect([sent.width, sent.height]).toEqual([size.width, size.height]);
    }
  });

  it('snaps a text length into 4–15 s at the route, and the adapter refuses 3 or 16', async () => {
    expect((await routeTask({ inputMode: 'text', durationSeconds: 3 })).duration).toBe(4);
    expect((await routeTask({ inputMode: 'text', durationSeconds: 16 })).duration).toBe(15);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 3 })).toMatch(/4 to 15 seconds from text/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 16 })).toMatch(/4 to 15 seconds from text/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, durationSeconds: 5.5 })).toMatch(/whole/);
  });

  it('refuses a pair the text list lacks, a resolution without a frame, a draft and an edit', async () => {
    expect(await adapterError({ inputMode: 'text', width: 1104, height: 816, durationSeconds: 5 })).toMatch(/text-run width and height pairs/);
    expect(await adapterError({ inputMode: 'text', resolution: '720p', durationSeconds: 5 })).toMatch(/resolution only with a frame/);
    expect(await adapterError({ inputMode: 'text', width: 1280, height: 720, draft: true })).toMatch(/Draft preview is only available for Seedance|no draft/);
    expect(await adapterError({ inputMode: 'edit', sourceVideo: id(9) })).toMatch(/Invalid video edit settings|no video edit/);
    expect(await routeError({ inputMode: 'text', prompt: 'x'.repeat(20_001) })).toMatch(/20,000/);
  });
});

describe('Vidu Q4 Preview frame payloads', () => {
  it('sends a first frame with the resolution tier as the enum spells it, and no width or height', async () => {
    const sent = await routeTask({ inputMode: 'image', images: [PNG], size: '2K · 16:9', durationSeconds: 3 });
    expect(sent).toMatchObject({ resolution: '2K', duration: 3, inputs: { frameImages: [PNG] }, settings: { audio: false } });
    expect(sent.width).toBeUndefined();
    expect(sent.height).toBeUndefined();
    expect((await routeTask({ inputMode: 'image', images: [PNG], size: '4K · 1:1', durationSeconds: 16 }))).toMatchObject({ resolution: '4K', duration: 16 });
    expect((await routeTask({ inputMode: 'image', images: [PNG], size: '540p · 9:16' }))).toMatchObject({ resolution: '540p', duration: 5 });
  });

  it('sends a first and last frame as two plain items at 4–15 s', async () => {
    const sent = await routeTask({ inputMode: 'frames', images: [PNG, 'data:image/png;base64,BBBB'], size: '1080p · 16:9', durationSeconds: 15 });
    expect(sent).toMatchObject({ resolution: '1080p', duration: 15, inputs: { frameImages: [PNG, 'data:image/png;base64,BBBB'] } });
    expect((await routeTask({ inputMode: 'frames', images: [PNG, PNG], durationSeconds: 16 })).duration).toBe(15);
    expect(await adapterError({ inputMode: 'frames', images: [PNG, PNG], inputField: 'frameImages', resolution: '720p', durationSeconds: 3 })).toMatch(/4 to 15 seconds from a first and last frame/);
    expect(await adapterError({ inputMode: 'frames', images: [PNG, PNG, PNG], inputField: 'frameImages', resolution: '720p' })).toMatch(/first and last frame/);
  });

  it('refuses a pair beside a frame, voices beside a frame and a first frame beside references', async () => {
    expect(await adapterError({ inputMode: 'image', images: [PNG], inputField: 'frameImages', width: 1000, height: 1000 })).toMatch(/shape from the frame/);
    expect(await adapterError({ inputMode: 'image', images: [PNG], inputField: 'frameImages', referenceAudios: [id(1)] })).toMatch(/cannot be combined/);
    expect(await adapterError({ inputMode: 'reference', images: [PNG], inputField: 'referenceImages', firstFrame: PNG })).toMatch(/first frame and references/);
    expect(await routeError({ inputMode: 'image', images: [PNG], referenceAudios: [id(1)] })).toMatch(/reference video or audio in this mode/);
  });
});

describe('Vidu Q4 Preview reference payloads', () => {
  it('sends tagged references with the reference run’s own pair, and a space after each tag', async () => {
    const sent = await routeTask({ inputMode: 'reference', images: [PNG, 'data:image/png;base64,BBBB'], prompt: 'The blender @Image1, on a counter beside @Image2.', size: '720p · 4:3', durationSeconds: 16 });
    expect(sent).toMatchObject({
      width: 1104, height: 816, duration: 16,
      positivePrompt: 'The blender @Image1 , on a counter beside @Image2 .',
      inputs: { referenceImages: [{ image: PNG, tag: '@Image1' }, { image: 'data:image/png;base64,BBBB', tag: '@Image2' }] },
    });
    expect(sent.resolution).toBeUndefined();
    expect((sent.inputs as Record<string, unknown>).frameImages).toBeUndefined();
    expect(await routeTask({ inputMode: 'reference', images: [PNG], size: '540p · 16:9', durationSeconds: 3 })).toMatchObject({ width: 960, height: 528, duration: 3 });
    expect(await routeTask({ inputMode: 'reference', images: [PNG], size: '1080p · 3:4' })).toMatchObject({ width: 1238, height: 1674 });
  });

  it('sends voice clips as plain media ids beside as many images, and refuses more voices than images', async () => {
    const sent = await routeTask({ inputMode: 'reference', images: [PNG, PNG], referenceAudios: [id(1), id(2)], size: '1080p · 9:16', durationSeconds: 5, audio: true });
    expect(sent).toMatchObject({ width: 1080, height: 1920, settings: { audio: true }, inputs: { referenceAudios: [id(1), id(2)] } });
    expect(await routeError({ inputMode: 'reference', images: [PNG], referenceAudios: [id(1), id(2)] })).toMatch(/2 voice clips need 2 reference images/);
    expect(await routeError({ inputMode: 'reference', images: [], referenceAudios: [id(1)] })).toMatch(/Add a reference image/);
    expect(await routeError({ inputMode: 'reference', images: [PNG, PNG, PNG, PNG], referenceAudios: [id(1), id(2), id(3), id(4)] })).toMatch(/up to 3 reference audio clips/);
    expect(await routeError({ inputMode: 'reference', images: [PNG], referenceVideos: [id(5)] })).toMatch(/reference video/);
    expect(await adapterError({ inputMode: 'reference', images: [PNG], inputField: 'referenceImages', width: 1280, height: 720, referenceVideos: [id(5)] })).toMatch(/no reference video/);
  });

  it('holds references to 14 and keeps the 5-image browser tray', async () => {
    const fifteen = Array.from({ length: 15 }, () => PNG);
    expect(await adapterError({ inputMode: 'reference', images: fifteen, inputField: 'referenceImages', width: 1280, height: 720 })).toMatch(/up to 14 reference images/);
    const fourteen = Array.from({ length: 14 }, (_, n) => id(n));
    const sent = await adapterTask({ inputMode: 'reference', images: fourteen, inputField: 'referenceImages', width: 1280, height: 720, durationSeconds: 5 });
    expect((sent.inputs as { referenceImages: Array<{ tag: string }> }).referenceImages.map((entry) => entry.tag).at(-1)).toBe('@Image14');
    expect(await routeError({ inputMode: 'reference', images: Array.from({ length: 15 }, () => PNG) })).toMatch(/at most 14/);
  });
});

describe('Vidu Q4 Preview schema rules', () => {
  const text = { taskType: 'videoInference', model: MODEL, positivePrompt: 'p', width: 1280, height: 720, duration: 5 };
  const ref = (n: number) => ({ image: id(n), tag: `@Image${n}` });

  it('accepts what the schema accepts', () => {
    expect(viduQ4TaskError(text)).toBeNull();
    expect(viduQ4TaskError({ ...text, settings: { audio: false } })).toBeNull();
    expect(viduQ4TaskError({ ...text, width: undefined, height: undefined, resolution: '4K', inputs: { frameImages: [PNG] }, duration: 16 })).toBeNull();
    expect(viduQ4TaskError({ ...text, positivePrompt: undefined, width: undefined, height: undefined, inputs: { frameImages: [PNG] } })).toBeNull();
    expect(viduQ4TaskError({ ...text, width: 816, height: 608, duration: 3, inputs: { referenceImages: [ref(1), ref(2)], referenceAudios: [id(7), id(8)] } })).toBeNull();
  });

  it('refuses each allOf rule with a reason', () => {
    expect(viduQ4TaskError({ ...text, width: undefined, height: undefined, inputs: { frameImages: [PNG], referenceImages: [ref(1)] } })).toMatch(/cannot take frame images beside/);
    expect(viduQ4TaskError({ ...text, width: 816, height: 608, inputs: { referenceAudios: [id(1)] } })).toMatch(/needs a reference image/);
    expect(viduQ4TaskError({ ...text, width: 816, height: 608, inputs: { referenceImages: [ref(1), ref(2)], referenceAudios: [id(1), id(2), id(3)] } })).toMatch(/3 voice clips need 3 reference images/);
    expect(viduQ4TaskError({ ...text, width: 816, height: 608, inputs: { referenceImages: [ref(1), { image: id(2), tag: '@Image1' }] } })).toMatch(/used twice/);
    expect(viduQ4TaskError({ ...text, width: 816, height: 608, inputs: { referenceImages: [{ image: id(1), tag: 'Image1' }] } })).toMatch(/starts with @/);
    expect(viduQ4TaskError({ ...text, width: 816, height: 608, inputs: { referenceImages: [id(1)] } })).toMatch(/starts with @/);
    expect(viduQ4TaskError({ ...text, width: 832, height: 624, inputs: { referenceImages: [ref(1)] } })).toMatch(/reference-run width and height/);
    expect(viduQ4TaskError({ ...text, width: 816, height: 608 })).toMatch(/text-run width and height/);
    expect(viduQ4TaskError({ ...text, width: undefined, height: undefined })).toMatch(/text-run width and height/);
    expect(viduQ4TaskError({ ...text, resolution: '720p' })).toMatch(/resolution only with a frame/);
    expect(viduQ4TaskError({ ...text, width: undefined, height: undefined, resolution: '2k', inputs: { frameImages: [PNG] } })).toMatch(/540p, 720p, 1080p, 2K or 4K/);
    expect(viduQ4TaskError({ ...text, positivePrompt: undefined })).toMatch(/needs a prompt/);
    expect(viduQ4TaskError({ ...text, positivePrompt: undefined, width: undefined, height: undefined, inputs: { frameImages: [PNG, PNG] } })).toMatch(/needs a prompt/);
    expect(viduQ4TaskError({ ...text, positivePrompt: '' })).toMatch(/1 to 20,000/);
    expect(viduQ4TaskError({ ...text, duration: 3 })).toMatch(/4 to 15 seconds from text/);
    expect(viduQ4TaskError({ ...text, width: undefined, height: undefined, inputs: { frameImages: [PNG] }, duration: 17 })).toMatch(/3 to 16 seconds from a first frame/);
    expect(viduQ4TaskError({ ...text, settings: { audio: true, quality: 'high' } })).toMatch(/no quality setting/);
    expect(viduQ4TaskError({ ...text, inputs: { referenceVideos: [id(1)] } })).toMatch(/does not take referenceVideos/);
  });
});

describe('Vidu Q4 Preview for agents', () => {
  it('lists the sizes, each mode’s length range, the audio switch and the voice clips', () => {
    const descriptor = describeModels(['runware']).find((entry) => entry.modelId === MODEL)!;
    expect(descriptor).toMatchObject({ label: 'Vidu Q4 Preview', mediaType: 'video', price: model.price });
    expect(descriptor.note).toMatch(/^Preview model/);
    const byMode = Object.fromEntries(descriptor.modes.map((mode) => [mode.mode, mode]));
    expect(Object.keys(byMode)).toEqual(['text', 'image', 'frames', 'reference']);
    const length = (mode: string) => byMode[mode].fields.find((field) => field.key === 'durationSeconds');
    expect(length('text')).toMatchObject({ min: 4, max: 15, default: 5 });
    expect(length('frames')).toMatchObject({ min: 4, max: 15, default: 5 });
    expect(length('image')).toMatchObject({ min: 3, max: 16, default: 5 });
    expect(length('reference')).toMatchObject({ min: 3, max: 16, default: 5 });
    expect(byMode.text.fields.find((field) => field.key === 'size')).toMatchObject({ default: '720p · 16:9' });
    expect(byMode.text.fields.find((field) => field.key === 'size')?.options).toHaveLength(25);
    expect(byMode.text.fields.find((field) => field.key === 'audio')).toBeDefined();
    expect(byMode.reference.references).toEqual({ min: 1, max: 14 });
    expect(byMode.frames.references).toEqual({ min: 2, max: 2 });
    expect(byMode.reference.clips).toEqual({ audio: { max: 3 }, audioRequiresVisual: true, voicesForImages: true });
    expect(byMode.text.clips).toBeUndefined();
    expect(checkReferences(byMode.reference, 2, false, { audios: 2 })).toBeNull();
    expect(checkReferences(byMode.reference, 1, false, { audios: 2 })).toMatch(/2 audio clips need 2 reference images/);
    expect(checkReferences(byMode.reference, 0, false, { audios: 1 })).toMatch(/needs a reference image/);
    expect(checkReferences(byMode.reference, 1, false, { videos: 1 })).toMatch(/reference video/);
  });
});
