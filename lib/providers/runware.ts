// lib/providers/runware.ts
import {
  ProviderError,
  readableProviderError,
  type ImageRequest,
  type ImageResult,
  type ProviderAdapter,
  type ProviderTask,
  type VideoRequest,
} from './types';
import {
  RUNWARE_IMAGE_DIMENSIONS,
  RUNWARE_LTX_23_PRO_DIMENSIONS,
  RUNWARE_PIXVERSE_V7_DIMENSIONS,
  RUNWARE_P_IMAGE_2_DIMENSIONS,
  RUNWARE_P_IMAGE_2_DEFAULT_TIER,
  RUNWARE_QWEN_IMAGE_35_DEFAULT_TIER,
  RUNWARE_QWEN_IMAGE_35_DIMENSIONS,
  isFlux31Image,
  isFlux31Video,
  isLtx23Pro,
  isMuseImage2,
  isPImage2,
  isPixverseV7,
  isQwenImage35,
  isSeedance26,
  isViduQ4,
  museImage2DimensionsError,
  ratioDimensions,
  runwareDimensionTable,
  type Dimensions,
} from './output-size';
import { findModel, imageSizesForQuality, resolveImageQuality } from './catalog';
import { pImage2DimensionsError, pImage2PromptError, pImage2ReferenceUse, pImage2RunKind, pImage2SettingsError } from './p-image-2';
import { QWEN_IMAGE_35_MAX_PROMPT, qwenImage35DimensionsError, qwenImage35ReferenceUse, qwenImage35SettingsError } from './qwen-image-3-5';
import { clipToken } from './reference-clips';
import { VIDU_Q4_TIERS, viduQ4ReferencePair, viduQ4TaskError } from './vidu-q4';
import { SEEDANCE_26_FLASH_MODEL, SEEDANCE_26_LIMITS, SEEDANCE_26_MODEL, seedance26Resolution, seedance26TaskError } from './seedance-2-6';
import { sizeTier } from './types';
import {
  SEEDANCE_25_MODEL,
  seedanceDraftDimensionError,
  seedanceDraftFailure,
} from './seedance-draft';

/**
 * Runware — one endpoint, one shape: every request is an array of task objects
 * carrying a `taskType` and a `taskUUID` you generate, and every response echoes
 * that UUID back. Images run synchronously; video is submitted with
 * `deliveryMethod: "async"` and collected with a `getResponse` task.
 *
 * Contract read from https://runware.ai/docs (llms.txt + model pages) on
 * 2026-08-16; see the spec for the quoted request/response bodies.
 */
export const RUNWARE_API = 'https://api.runware.ai/v1';

interface RunwareEnvelope {
  data?: Array<Record<string, unknown>>;
  errors?: Array<{ code?: string; message?: string; parameter?: string; additionalDetails?: {responseContent?: string} }>;
}

/**
 * Dimensions must be multiples of 64 and paired. The table lives in
 * `output-size.ts` so the size controls can name the pixels a ratio resolves
 * to; a second copy would drift from what is sent here.
 */
function dimensionsFor(aspectRatio?: string): Dimensions {
  return ratioDimensions(RUNWARE_IMAGE_DIMENSIONS, aspectRatio);
}

/** https://runware.ai/docs/models/google-veo-3-1-lite — the AIR the API takes. */
export const RUNWARE_VEO_LITE_MODEL = 'google:veo@3.1-lite';

/**
 * Shown instead of a generic outage. Runware documents limited provider-side
 * capacity for this model, and a 503 would otherwise read as "temporarily
 * unavailable" and be sent again on its own.
 */
export const RUNWARE_VEO_LITE_CAPACITY_MESSAGE =
  'Veo 3.1 Lite has no free capacity on Runware right now. Availability for this model is limited, so the request was not started. Try again later, or pick another video model.';

const VEO_LITE_DURATIONS = new Set([4, 6, 8]);
const VEO_LITE_ASPECTS = new Set(['16:9', '9:16']);
/** Width×height pairs from the model page, and the resolution tier they belong to. */
const VEO_LITE_DIMENSIONS: Record<string, '720p' | '1080p'> = {
  '1280x720': '720p',
  '720x1280': '720p',
  '1920x1080': '1080p',
  '1080x1920': '1080p',
};

/** https://runware.ai/docs/models/bytedance-seedance-2-5-flash — 2.5 without draft, 480p and 720p only. */
export const RUNWARE_SEEDANCE_25_FLASH_MODEL = 'bytedance:seedance@2.5-flash';

/**
 * Edit resolutions per Seedance model, as the wire spells them. 2.5 Flash
 * publishes no 1080p; 2.6 and 2.6 Flash publish no 480p, and only 2.6 has 4K.
 */
const SEEDANCE_EDIT_RESOLUTIONS: Record<string, readonly string[]> = {
  [SEEDANCE_25_MODEL]: ['480p', '720p', '1080p'],
  [RUNWARE_SEEDANCE_25_FLASH_MODEL]: ['480p', '720p'],
  [SEEDANCE_26_MODEL]: SEEDANCE_26_LIMITS[SEEDANCE_26_MODEL].tiers.map(seedance26Resolution),
  [SEEDANCE_26_FLASH_MODEL]: SEEDANCE_26_LIMITS[SEEDANCE_26_FLASH_MODEL].tiers.map(seedance26Resolution),
};

/**
 * Some models refuse `width`/`height` once the request carries input media and
 * take the `resolution` tier instead, because the input fixes the shape.
 * Seedance 2.5 Flash does that for frame images; HeyGen Video 1.0 for frame
 * images and, in its own reference example, for reference images too. The
 * catalog says which (`tierWithInputs`), and the tier is read off the size the
 * caller resolved, lower-cased the way both pages spell it (`768p`, `2k`).
 */
function applyTierWithInputs(task: Record<string, unknown>, request: VideoRequest): void {
  const rule = findModel('runware', request.model)?.tierWithInputs;
  // A reference video sets the shape like an image does (FLUX 3.1 Video). Audio
  // alone has no shape, so an audio-only run keeps the pair the size names.
  const visual = (request.images?.length ?? 0) > 0 || (rule === 'media' && (request.referenceVideos?.length ?? 0) > 0);
  if (!rule || !visual) return;
  if (rule === 'frames' && request.inputField === 'referenceImages') return;
  if (typeof task.width !== 'number' || typeof task.height !== 'number') return;
  const size = findModel('runware', request.model)?.sizes?.find((entry) => entry.width === task.width && entry.height === task.height);
  if (!size) return;
  delete task.width;
  delete task.height;
  task.resolution = sizeTier(size.label).toLowerCase();
}

/** LTX-2.3 Pro's `duration` enum outside extend (schema, 2026-12-14). */
const LTX_23_PRO_DURATIONS = new Set([6, 8, 10]);
const LTX_23_PRO_PAIRS = new Set(Object.values(RUNWARE_LTX_23_PRO_DIMENSIONS).flatMap((ratios) => Object.values(ratios).map(([w, h]) => `${w}x${h}`)));

/**
 * LTX-2.3 Pro beyond the generic task, from its `schema.json` read 2026-12-14.
 * Only the eight 16:9 and 9:16 pairs, and never `resolution` (the model has
 * no such field). `fps` pinned to the vendor default, 24, because no control
 * offers another. With a soundtrack (`inputs.audio`, already placed by the
 * caller) the vendor refuses `duration` and `settings.audio`; without one,
 * `duration` is 6, 8 or 10 and the audio switch is `settings.audio`. No
 * reference video and no source video: `inputs.video` is extend, not wired.
 */
function applyLtx23ProTask(task: Record<string, unknown>, request: VideoRequest): void {
  const fail = (message: string) => { throw new ProviderError(message, 400, 'runware'); };
  if (request.inputField === 'referenceImages' || request.firstFrame !== undefined) fail('LTX-2.3 Pro takes frame images, not reference images.');
  if ((request.referenceVideos?.length ?? 0) > 0) fail('LTX-2.3 Pro takes no reference video.');
  if (request.sourceVideo !== undefined) fail('LTX-2.3 Pro extend is not available here.');
  if ((request.images?.length ?? 0) > 2) fail('LTX-2.3 Pro takes a first frame, or a first and last frame.');
  if (task.resolution !== undefined || !LTX_23_PRO_PAIRS.has(`${String(task.width)}x${String(task.height)}`)) {
    fail('LTX-2.3 Pro renders 720p, 1080p, 2K or 4K at 16:9 or 9:16 only.');
  }
  const inputs = task.inputs as Record<string, unknown> | undefined;
  const settings: Record<string, unknown> = { ...(task.settings as Record<string, unknown> | undefined) };
  if (inputs?.audio === undefined) {
    if (!LTX_23_PRO_DURATIONS.has(task.duration as number)) fail('LTX-2.3 Pro accepts only 6, 8, or 10 seconds.');
    if (typeof request.audio === 'boolean') settings.audio = request.audio;
  }
  if (Object.keys(settings).length > 0) task.settings = settings;
  task.fps = 24;
}

/** PixVerse V7's `resolution` enum, spelled as the schema spells it (`2K`, not `2k`). */
const PIXVERSE_V7_RESOLUTIONS = ['480p', '720p', '1080p', '2K'] as const;
const PIXVERSE_V7_PAIRS = new Set(Object.values(RUNWARE_PIXVERSE_V7_DIMENSIONS).flatMap((ratios) => Object.values(ratios).map(([w, h]) => `${w}x${h}`)));
const PIXVERSE_V7_LIMITS = { referenceImages: 30, referenceVideos: 5, referenceAudios: 5, minSeconds: 3, maxSeconds: 60, maxPrompt: 20_000 } as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The page asks that each reference be mentioned "by its `tag`, followed by a
 * space". A tag the user ended with punctuation (`@Image1.` or `@Image1's`)
 * gets that space; a longer tag (`@Image12`) is matched before its prefix, and
 * a tag followed by a digit is a different tag, so it is left alone.
 */
export function pixverseV7Prompt(prompt: string, tags: readonly string[]): string {
  if (!tags.length) return prompt;
  const alternatives = [...tags].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  return prompt.replace(new RegExp(`(${alternatives})(?![\\s\\d])`, 'g'), '$1 ');
}

/**
 * PixVerse V7 beyond the generic task, from its `schema.json` read
 * 2026-12-17. Each reference becomes `{image|video|audio, tag}` with the
 * `@Image1` / `@Video1` / `@Audio1` tag the prompt cites. Then the schema's
 * `allOf`, so nothing invalid is sent:
 *
 * - `frameImages` (one, the first frame) never beside any reference list;
 * - `resolution` only with a frame, a reference image or a reference video,
 *   spelled `480p`/`720p`/`1080p`/`2K`, and never beside `width`/`height`;
 * - `width`/`height` one of the 32 published pairs, required without a frame,
 *   reference image or reference video, forbidden with a frame;
 * - `positivePrompt` 1–20,000 characters, optional only beside a frame;
 * - `duration` a whole 3–60;
 * - `settings` holds `audio` and nothing else.
 */
function applyPixverseV7Task(task: Record<string, unknown>, request: VideoRequest): void {
  const fail = (message: string): never => { throw new ProviderError(message, 400, 'runware'); };
  if (request.sourceVideo !== undefined || request.inputMode === 'edit') fail('PixVerse V7 has no video edit or extend here.');
  if (request.draft !== undefined || request.draftId !== undefined) fail('PixVerse V7 has no draft preview.');
  const inputs = { ...(task.inputs as Record<string, unknown> | undefined) };
  const list = (key: string) => (Array.isArray(inputs[key]) ? inputs[key] as string[] : []);
  const frames = list('frameImages');
  const images = list('referenceImages');
  const videos = list('referenceVideos');
  const audios = list('referenceAudios');
  if (frames.length > 0 && (images.length > 0 || videos.length > 0 || audios.length > 0)) {
    fail('PixVerse V7 cannot take a first frame and references in one request.');
  }
  if (frames.length > 1) fail('PixVerse V7 takes one first frame, not a first and last frame.');
  if (images.length > PIXVERSE_V7_LIMITS.referenceImages) fail(`PixVerse V7 takes up to ${PIXVERSE_V7_LIMITS.referenceImages} reference images.`);
  if (videos.length > PIXVERSE_V7_LIMITS.referenceVideos) fail(`PixVerse V7 takes up to ${PIXVERSE_V7_LIMITS.referenceVideos} reference videos.`);
  if (audios.length > PIXVERSE_V7_LIMITS.referenceAudios) fail(`PixVerse V7 takes up to ${PIXVERSE_V7_LIMITS.referenceAudios} reference audio clips.`);

  const tags: string[] = [];
  const tagged = <K extends 'image' | 'video' | 'audio'>(items: string[], key: K, token: 'Image' | 'Video' | 'Audio') =>
    items.map((item, index) => {
      const tag = clipToken('at-image-index', token, index);
      tags.push(tag);
      return { [key]: item, tag } as Record<K | 'tag', string>;
    });
  if (images.length) inputs.referenceImages = tagged(images, 'image', 'Image');
  if (videos.length) inputs.referenceVideos = tagged(videos, 'video', 'Video');
  if (audios.length) inputs.referenceAudios = tagged(audios, 'audio', 'Audio');
  if (Object.keys(inputs).length > 0) task.inputs = inputs;
  else delete task.inputs;

  const prompt = request.prompt.trim();
  if (!prompt) {
    if (frames.length === 0) fail('PixVerse V7 needs a prompt unless a first frame is attached.');
    delete task.positivePrompt;
  } else {
    if (prompt.length > PIXVERSE_V7_LIMITS.maxPrompt) fail('PixVerse V7 prompts can be up to 20,000 characters.');
    task.positivePrompt = pixverseV7Prompt(prompt, tags);
  }

  const shaped = frames.length > 0 || images.length > 0 || videos.length > 0;
  const hasPair = task.width !== undefined || task.height !== undefined;
  if (task.resolution !== undefined) {
    if (hasPair) fail('PixVerse V7 takes a resolution or a width and height, not both.');
    if (!shaped) fail('PixVerse V7 takes a resolution only with a first frame, a reference image or a reference video.');
    const tier = PIXVERSE_V7_RESOLUTIONS.find((value) => value.toLowerCase() === String(task.resolution).toLowerCase());
    if (!tier) fail('PixVerse V7 renders 480p, 720p, 1080p or 2K.');
    task.resolution = tier;
  } else if (hasPair) {
    if (frames.length > 0) fail('PixVerse V7 takes its shape from the first frame. Send a resolution, not a width and height.');
    if (!PIXVERSE_V7_PAIRS.has(`${String(task.width)}x${String(task.height)}`)) fail('PixVerse V7 takes only the width and height pairs its page lists.');
  } else if (!shaped) {
    fail('PixVerse V7 needs a width and height without a first frame, a reference image or a reference video.');
  }

  if (task.duration !== undefined) {
    const seconds = task.duration;
    if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < PIXVERSE_V7_LIMITS.minSeconds || seconds > PIXVERSE_V7_LIMITS.maxSeconds) {
      fail('PixVerse V7 renders a whole 3 to 60 seconds.');
    }
  }
  // `settings` has one key; a quality or draft key would be refused outright.
  if (typeof request.audio === 'boolean') task.settings = { audio: request.audio };
  else delete task.settings;
}

/**
 * Seedance 2.6 / 2.6 Flash beyond the generic task (rules and sources in
 * `lib/providers/seedance-2-6.ts`). The audio switch is `settings.audio`, the
 * only setting a generation writes (no quality, no draft); then the finished
 * body is held to the schema's `allOf`, so nothing it refuses is sent. A
 * draft, a finalize and a first frame beside references were already refused
 * above, before the task was built.
 */
function applySeedance26Task(task: Record<string, unknown>, request: VideoRequest): void {
  if (typeof request.audio === 'boolean') task.settings = { audio: request.audio };
  else delete task.settings;
  const error = seedance26TaskError(task);
  if (error) throw new ProviderError(error, 400, 'runware');
}

/**
 * Vidu Q4 Preview beyond the generic task (rules and sources in
 * `lib/providers/vidu-q4.ts`). Reference images become `{image, tag}` with
 * the `@Image1` tag the prompt cites, and each tag in the prompt is followed
 * by a space, as the page asks. A reference run swaps the text pair the size
 * names for the reference run's own pair of the same tier and shape (the two
 * preset lists differ). A frame run already carries `resolution`
 * (`tierWithInputs: 'frames'`), spelled here as the enum spells it (`2K`).
 * Voice clips stay plain UUIDs or URLs. `settings.audio` is the only setting.
 * Then the finished body is held to the schema's `allOf`.
 */
function applyViduQ4Task(task: Record<string, unknown>, request: VideoRequest): void {
  const fail = (message: string): never => { throw new ProviderError(message, 400, 'runware'); };
  if (request.sourceVideo !== undefined || request.inputMode === 'edit') fail('Vidu Q4 Preview has no video edit here.');
  if (request.draft !== undefined || request.draftId !== undefined) fail('Vidu Q4 Preview has no draft preview.');
  if ((request.referenceVideos?.length ?? 0) > 0) fail('Vidu Q4 Preview takes no reference video.');
  const inputs = { ...(task.inputs as Record<string, unknown> | undefined) };
  const images = Array.isArray(inputs.referenceImages) ? inputs.referenceImages as string[] : [];
  const tags = images.map((_, index) => clipToken('at-image-index', 'Image', index));
  if (images.length > 0) {
    inputs.referenceImages = images.map((image, index) => ({ image, tag: tags[index] }));
    task.inputs = inputs;
    if (typeof task.width === 'number' && typeof task.height === 'number') {
      const pair = viduQ4ReferencePair(task.width, task.height);
      if (pair) [task.width, task.height] = pair;
    }
  }
  // The vendor makes the prompt optional beside one first frame; an empty one
  // is left off there rather than sent, and refused below everywhere else.
  const prompt = typeof task.positivePrompt === 'string' ? task.positivePrompt.trim() : '';
  if (prompt) task.positivePrompt = pixverseV7Prompt(prompt, tags);
  else delete task.positivePrompt;
  if (task.resolution !== undefined) {
    task.resolution = VIDU_Q4_TIERS.find((tier) => tier.toLowerCase() === String(task.resolution).toLowerCase()) ?? task.resolution;
  }
  if (typeof request.audio === 'boolean') task.settings = { audio: request.audio };
  else delete task.settings;
  const error = viduQ4TaskError(task);
  if (error) fail(error);
}

const CAPACITY_CODES = new Set(['noAvailableServer', 'modelUnavailable', 'modelNotReady', 'modelDisabled']);

function isRunwareCapacityFailure(status: number, error?: { code?: string; message?: string }): boolean {
  if (status === 503) return true;
  const code = error?.code ?? '';
  if (CAPACITY_CODES.has(code)) return true;
  const text = `${code} ${error?.message ?? ''}`.toLowerCase();
  return text.includes('capacity') || text.includes('no available server') || text.includes('model unavailable');
}

/**
 * Lite's compatibility rules are not the generic video task. Text and a single
 * frame image go out as a published width/height. Two frames cannot be sent
 * with width/height — the page says that combination is rejected — so those
 * runs use the resolution tier instead. Audio is `providerSettings.google`.
 */
function applyVeoLiteTask(
  task: Record<string, unknown>,
  request: VideoRequest,
  width: number,
  height: number
): void {
  if (request.durationSeconds !== undefined && !VEO_LITE_DURATIONS.has(request.durationSeconds)) {
    throw new ProviderError('Veo 3.1 Lite accepts only 4, 6, or 8 seconds.', 400, 'runware');
  }
  if (request.aspectRatio !== undefined && !VEO_LITE_ASPECTS.has(request.aspectRatio)) {
    throw new ProviderError('Veo 3.1 Lite accepts only 16:9 or 9:16.', 400, 'runware');
  }
  const fromPixels = VEO_LITE_DIMENSIONS[`${width}x${height}`];
  const fromPreset = request.resolution === '720p' || request.resolution === '1080p' ? request.resolution : undefined;
  const tier = fromPixels ?? fromPreset;
  if (!tier) {
    throw new ProviderError('Veo 3.1 Lite accepts only 720p or 1080p at 16:9 or 9:16.', 400, 'runware');
  }
  const frames = request.images?.length ?? 0;
  if (frames >= 2) {
    delete task.width;
    delete task.height;
    task.resolution = tier;
  } else if (!fromPixels) {
    throw new ProviderError('Veo 3.1 Lite accepts only 720p or 1080p at 16:9 or 9:16.', 400, 'runware');
  } else {
    delete task.resolution;
    task.width = width;
    task.height = height;
  }
  if (typeof request.audio === 'boolean') {
    task.providerSettings = { google: { generateAudio: request.audio } };
  }
}

async function runwareFetch(apiKey: string, tasks: Array<Record<string, unknown>>): Promise<RunwareEnvelope> {
  const response = await fetch(RUNWARE_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(tasks),
  });

  const payload = (await response.json().catch(() => ({}))) as RunwareEnvelope;
  // Runware reports task-level failures in `errors` with a 200, so the status
  // alone never tells you whether the work happened.
  const firstError = payload.errors?.[0];
  if (!response.ok || firstError) {
    const detail = firstError?.additionalDetails?.responseContent;
    const raw = [firstError?.message, typeof detail === 'string' ? detail : undefined].filter(Boolean).join(' ') || `Runware returned ${response.status}.`;
    // Only a finalize sends inputs.draftId. A draft-sized generation, a
    // P-Video-Edit settings.draft error, and a poll all keep the vendor text.
    const finalizing = tasks.some((task) => {
      const inputs = task.inputs;
      return Boolean(inputs && typeof inputs === 'object' && typeof (inputs as { draftId?: unknown }).draftId === 'string');
    });
    const draftFailure = finalizing ? seedanceDraftFailure({ ...firstError, message: raw }) : undefined;
    if (draftFailure) throw new ProviderError(draftFailure, response.ok ? 400 : response.status, 'runware');
    const model = tasks.find((task) => typeof task.model === 'string')?.model;
    // 422 is not a retryable status. A 503 here would be sent again on its own
    // and the countdown would hide the sentence that says why it stopped.
    if (model === RUNWARE_VEO_LITE_MODEL && isRunwareCapacityFailure(response.ok ? 0 : response.status, firstError)) {
      throw new ProviderError(RUNWARE_VEO_LITE_CAPACITY_MESSAGE, 422, 'runware');
    }
    throw new ProviderError(
      readableProviderError('runware', response.status, raw),
      response.ok ? 400 : response.status,
      'runware',
      typeof firstError?.parameter === 'string' ? firstError.parameter : undefined
    );
  }
  return payload;
}

function taskUUID(): string {
  return crypto.randomUUID();
}

/**
 * P-Image-2's task (lib/providers/p-image-2.ts has every rule and where it was
 * read). Text sends a pixel pair; references send the `resolution` preset; a
 * precise edit sends `settings.precision: "high"` and no size; a style image
 * goes alone as `inputs.styleImage` with a pair. `settings.mode` is always
 * written. Nothing the schema would refuse is sent: each combination is
 * checked first and refused here with the reason.
 */
function pImage2Task(request: ImageRequest, uuid: string): Record<string, unknown> {
  const fail = (message: string): never => { throw new ProviderError(message, 400, 'runware'); };
  const model = findModel('runware', request.model);
  const references = request.images ?? [];
  if (request.referenceUse !== undefined && pImage2ReferenceUse(request.referenceUse) !== request.referenceUse) {
    fail(`"${String(request.referenceUse)}" is not a way P-Image-2 uses an image.`);
  }
  const referenceUse = pImage2ReferenceUse(request.referenceUse);
  const kind = pImage2RunKind({ references: references.length, referenceUse });
  const mode = resolveImageQuality(model, request.quality) ?? 'quality';
  const background = model?.backgrounds?.some((option) => option.value === request.background) ? request.background : undefined;
  const sizes = imageSizesForQuality(model, mode, { references: references.length, referenceUse, background }) ?? [];
  const requested = request.resolution === undefined
    ? undefined
    : model?.sizes?.find((size) => size.label === request.resolution || size.preset === request.resolution);
  if (request.resolution !== undefined && !requested) fail(`P-Image-2 does not render ${request.resolution}.`);
  const size = kind === 'precise' ? undefined : (requested ?? sizes[0]);
  const promptError = pImage2PromptError(request.prompt);
  if (promptError) fail(promptError);
  const settingsError = pImage2SettingsError({
    references: references.length, referenceUse, quality: mode, background, size: size?.label, mask: request.maskImage !== undefined,
  });
  if (settingsError) fail(settingsError);

  const task: Record<string, unknown> = {
    taskType: 'imageInference',
    taskUUID: uuid,
    model: request.model,
    positivePrompt: request.prompt,
    numberResults: 1,
    includeCost: true,
  };
  const settings: Record<string, unknown> = { mode };
  const pair = () => {
    const [width, height] = ratioDimensions(
      RUNWARE_P_IMAGE_2_DIMENSIONS[size?.preset ?? RUNWARE_P_IMAGE_2_DEFAULT_TIER] ?? RUNWARE_P_IMAGE_2_DIMENSIONS[RUNWARE_P_IMAGE_2_DEFAULT_TIER],
      request.aspectRatio,
    );
    const dimensionError = pImage2DimensionsError(width, height);
    if (dimensionError) fail(dimensionError);
    task.width = width;
    task.height = height;
  };
  if (kind === 'text') pair();
  else if (kind === 'reference') {
    task.inputs = { referenceImages: references };
    // The schema's enum is the label (`1K`, `2.5K`); the shape follows image 1.
    task.resolution = size!.label;
  } else if (kind === 'precise') {
    task.inputs = { referenceImages: [references[0]], ...(request.maskImage !== undefined ? { maskImage: request.maskImage } : {}) };
    settings.precision = 'high';
  } else {
    task.inputs = { styleImage: references[0] };
    pair();
  }
  if (background === 'transparent') {
    // Transparency needs an alpha channel: PNG or WEBP, never the JPG default.
    settings.background = 'transparent';
    task.outputFormat = 'PNG';
  }
  task.settings = settings;
  return task;
}

/**
 * Qwen-Image-3.5's task (lib/providers/qwen-image-3-5.ts has every rule and
 * where it was read). Always a `width`/`height` pair from the size's table
 * and the shape, with or without images, so the tier the estimate names is
 * the one billed. Images go in `inputs.referenceImages`; a consistent edit
 * adds `settings.consistentEdit: true`; a transparent background adds
 * `settings.background` and PNG. Refused here, with the reason, before
 * anything the schema would refuse is sent.
 */
function qwenImage35Task(request: ImageRequest, uuid: string): Record<string, unknown> {
  const fail = (message: string): never => { throw new ProviderError(message, 400, 'runware'); };
  const model = findModel('runware', request.model);
  const references = request.images ?? [];
  const background = model?.backgrounds?.some((option) => option.value === request.background) ? request.background : undefined;
  const settingsError = qwenImage35SettingsError({ references: references.length, referenceUse: request.referenceUse, background });
  if (settingsError) fail(settingsError);
  if (!request.prompt || request.prompt.length > QWEN_IMAGE_35_MAX_PROMPT) fail('Qwen-Image-3.5 prompts can be 1 to 7,500 characters.');
  const sizes = model?.sizes ?? [];
  const requested = request.resolution === undefined
    ? undefined
    : sizes.find((size) => size.label === request.resolution || size.preset === request.resolution);
  if (request.resolution !== undefined && !requested) fail(`Qwen-Image-3.5 does not render ${request.resolution}.`);
  const tier = (requested ?? sizes[0])?.preset ?? RUNWARE_QWEN_IMAGE_35_DEFAULT_TIER;
  const [width, height] = ratioDimensions(
    RUNWARE_QWEN_IMAGE_35_DIMENSIONS[tier as keyof typeof RUNWARE_QWEN_IMAGE_35_DIMENSIONS] ?? RUNWARE_QWEN_IMAGE_35_DIMENSIONS[RUNWARE_QWEN_IMAGE_35_DEFAULT_TIER],
    request.aspectRatio,
  );
  const dimensionError = qwenImage35DimensionsError(width, height);
  if (dimensionError) fail(dimensionError);

  const task: Record<string, unknown> = {
    taskType: 'imageInference',
    taskUUID: uuid,
    model: request.model,
    positivePrompt: request.prompt,
    width,
    height,
    numberResults: 1,
    includeCost: true,
  };
  if (references.length > 0) task.inputs = { referenceImages: references };
  const settings: Record<string, unknown> = {};
  if (background) {
    settings.background = background;
    // Transparency needs an alpha channel: PNG or WEBP, never the JPG default.
    if (background === 'transparent') task.outputFormat = 'PNG';
  }
  if (references.length > 0 && qwenImage35ReferenceUse(request.referenceUse) === 'consistent') settings.consistentEdit = true;
  if (Object.keys(settings).length > 0) task.settings = settings;
  return task;
}

function imageTask(request: ImageRequest, uuid: string): Record<string, unknown> {
  if (isPImage2(request.model)) return pImage2Task(request, uuid);
  if (isQwenImage35(request.model)) return qwenImage35Task(request, uuid);
  const model = findModel('runware', request.model);
  // Four is what the older checkpoints document. A model that publishes more
  // (Ideogram 4.6 takes five) is read from the catalog.
  const references = (request.images ?? []).slice(0, Math.max(4, model?.maxInputImages ?? 4));
  // Only a model that lists qualities gets `settings.quality`, and it always
  // gets one: the price follows the quality, so the vendor's default is never
  // left to decide what a run costs.
  const quality = resolveImageQuality(model, request.quality);
  // A quality can stop short of the largest size (Ideogram 4.6 very low is
  // 4.19 MP at most). The size then falls back to one that quality renders,
  // rather than sending a pair the vendor refuses.
  const sizes = imageSizesForQuality(model, quality);
  const tier = sizes
    ? (sizes.find((size) => size.label === request.resolution || size.preset === request.resolution) ?? sizes[0]).preset
    : undefined;
  // Null means the model takes no dimensions: Precise Edit returns the source
  // image at its own size.
  const table = runwareDimensionTable(request.model, tier);
  const tierOnly = isFlux31Image(request.model) && references.length > 0;
  const task: Record<string, unknown> = {
    taskType: 'imageInference',
    taskUUID: uuid,
    model: request.model,
    positivePrompt: request.prompt,
    // FLUX 3.1 Image with references names a tier instead of pixels: the
    // vendor then matches the first reference's shape, and refuses `resolution`
    // beside `width`/`height`.
    ...(table && !tierOnly ? { width: ratioDimensions(table, request.aspectRatio)[0], height: ratioDimensions(table, request.aspectRatio)[1] } : {}),
    ...(tierOnly && tier ? { resolution: sizes?.find((size) => size.preset === tier)?.label } : {}),
    numberResults: 1,
    includeCost: true,
  };

  // Muse Image 2 rounds each side up to 16 and then bounds the area and the
  // ratio; every pair in its table passes, and a stray one is refused here.
  if (isMuseImage2(request.model) && typeof task.width === 'number' && typeof task.height === 'number') {
    const dimensionError = museImage2DimensionsError(task.width, task.height);
    if (dimensionError) throw new ProviderError(dimensionError, 400, 'runware');
  }

  if (references.length > 0) {
    // Two different input shapes, per model: the editing models (FLUX.2,
    // FLUX 3 Image Klein, Qwen-Image-Edit-Plus, Ideogram 4.6) require
    // referenceImages and have no seedImage, while the older checkpoints and
    // Ideogram 4.6 Precise Edit start from seedImage and treat the rest as
    // reference. Sending the wrong field is rejected outright.
    task.inputs =
      request.imageInput === 'reference'
        ? { referenceImages: references }
        : {
            seedImage: references[0],
            ...(references.length > 1 ? { referenceImages: references.slice(1) } : {}),
          };
  }

  // Ideogram's `settings.magicPrompt` is refused once reference images are
  // attached. This adapter never writes it, so neither mode can trip that rule.
  // The field is `quality` unless the catalog says otherwise (FLUX 3.1: `mode`).
  const settings: Record<string, unknown> = {};
  if (quality) settings[model?.qualities?.field ?? 'quality'] = quality;
  // Only a model whose entry lists backgrounds (Nano Banana 3) gets one.
  // Transparent needs an alpha channel, and Runware's default output is JPG,
  // which the page refuses beside a transparent background.
  const background = model?.backgrounds?.some((option) => option.value === request.background) ? request.background : undefined;
  if (background) {
    settings.background = background;
    if (background === 'transparent') task.outputFormat = 'PNG';
  }
  if (Object.keys(settings).length > 0) task.settings = settings;

  return task;
}

export async function runwareCreateImage(request: ImageRequest): Promise<{taskId: string}> {
  const uuid = taskUUID();
  await runwareFetch(request.apiKey, [{...imageTask(request, uuid), deliveryMethod: 'async'}]);
  return {taskId: uuid};
}

export async function runwareGenerateImage(request: ImageRequest): Promise<ImageResult> {
  const payload = await runwareFetch(request.apiKey, [imageTask(request, taskUUID())]);
  const first = payload.data?.[0] ?? {};
  const url = typeof first.imageURL === 'string' ? first.imageURL : undefined;
  if (!url) {
    throw new ProviderError('Runware accepted the task but returned no image.', 502, 'runware');
  }
  return { url, cost: typeof first.cost === 'number' ? first.cost : undefined };
}

function assertFinalize(request: VideoRequest): void {
  if (request.model !== SEEDANCE_25_MODEL) throw new ProviderError('Only Seedance 2.5 can finalize a draft.', 400, 'runware');
  if (!request.draftId?.trim()) throw new ProviderError('A draft ID is required to finalize.', 400, 'runware');
  const resends = request.prompt.trim()
    || (request.images?.length ?? 0) > 0
    || request.sourceVideo
    || request.durationSeconds !== undefined
    || request.width !== undefined
    || request.height !== undefined
    || request.aspectRatio
    || request.audio !== undefined
    || request.draft !== undefined
    || (request.referenceVideos?.length ?? 0) > 0
    || (request.referenceAudios?.length ?? 0) > 0
    || (request.resolution !== undefined && request.resolution !== '1080p')
    || request.inputField;
  if (resends) throw new ProviderError('Finalizing a Seedance draft cannot resend the prompt, duration, audio, or media. Send only the draft ID.', 400, 'runware');
}

export async function runwareCreateVideo(request: VideoRequest, uuid = taskUUID()): Promise<{ taskId: string }> {
  if (request.draftId !== undefined) {
    assertFinalize(request);
    await runwareFetch(request.apiKey, [{
      taskType: 'videoInference', taskUUID: uuid, model: request.model,
      resolution: '1080p', inputs: { draftId: request.draftId.trim() },
      deliveryMethod: 'async', includeCost: true, outputFormat: 'MP4',
    }]);
    return { taskId: uuid };
  }
  if (request.inputMode === 'edit' && request.model === 'prunaai:p-video@edit') {
    if (!request.sourceVideo || request.resolution !== undefined || request.durationSeconds !== undefined || request.width !== undefined || request.height !== undefined || request.aspectRatio !== undefined || request.audio !== undefined || (request.draft !== undefined && typeof request.draft !== 'boolean') || (request.images?.length ?? 0) > 4) throw new ProviderError('Invalid P-Video-Edit settings.', 400, 'runware');
    await runwareFetch(request.apiKey, [{
      taskType: 'videoInference', taskUUID: uuid, model: request.model,
      positivePrompt: request.prompt,
      inputs: {video: request.sourceVideo, ...(request.images?.length ? {referenceImages: request.images} : {})},
      settings: {draft: request.draft === true},
      deliveryMethod: 'async', includeCost: true, outputFormat: 'MP4',
    }]);
    return {taskId: uuid};
  }
  if (request.inputMode === 'edit' && request.editTransport === 'frame-anchors') {
    const images = request.images ?? [];
    const pins = request.framePins ?? [];
    if (!request.sourceVideo || images.length > 5 || (pins.length > 0 && pins.length !== images.length) || request.resolution !== undefined || request.durationSeconds !== undefined || request.width !== undefined || request.height !== undefined || request.aspectRatio !== undefined || request.audio !== undefined || request.draft !== undefined) {
      throw new ProviderError('Invalid video edit settings.', 400, 'runware');
    }
    const frameImages = images.map((image, index) => {
      const pin = pins[index];
      if (!pin) return image;
      return 'frame' in pin ? { image, frame: pin.frame } : { image, timestamp: pin.timestamp };
    });
    await runwareFetch(request.apiKey, [{
      taskType: 'videoInference', taskUUID: uuid, model: request.model,
      positivePrompt: request.prompt,
      inputs: { video: request.sourceVideo, ...(frameImages.length ? { frameImages } : {}) },
      deliveryMethod: 'async', includeCost: true, outputFormat: 'MP4',
    }]);
    return { taskId: uuid };
  }
  if (request.inputMode === 'edit' && request.editTransport === 'kling-reference') {
    const images = request.images ?? [];
    if (!request.sourceVideo || images.length > 4 || request.durationSeconds !== undefined || request.width !== undefined || request.height !== undefined || request.aspectRatio !== undefined || request.audio !== undefined || request.draft !== undefined || (request.resolution !== undefined && request.resolution !== request.outputResolution)) {
      throw new ProviderError('Invalid video edit settings.', 400, 'runware');
    }
    await runwareFetch(request.apiKey, [{
      taskType: 'videoInference', taskUUID: uuid, model: request.model,
      positivePrompt: request.prompt,
      inputs: { video: request.sourceVideo, ...(images.length ? { referenceImages: images } : {}) },
      ...(request.outputResolution ? { resolution: request.outputResolution } : {}),
      ...(request.keepOriginalSound !== undefined ? { providerSettings: { klingai: { keepOriginalSound: request.keepOriginalSound } } } : {}),
      deliveryMethod: 'async', includeCost: true, outputFormat: 'MP4',
    }]);
    return { taskId: uuid };
  }
  if (request.inputMode === 'edit' && request.editTransport === 'kling-preserve-audio') {
    const images = request.images ?? [];
    if (!request.sourceVideo || images.length > 4 || request.durationSeconds !== undefined || request.width !== undefined || request.height !== undefined || request.aspectRatio !== undefined || request.audio !== undefined || request.draft !== undefined || request.resolution !== undefined) {
      throw new ProviderError('Invalid video edit settings.', 400, 'runware');
    }
    await runwareFetch(request.apiKey, [{
      taskType: 'videoInference', taskUUID: uuid, model: request.model,
      positivePrompt: request.prompt,
      inputs: { video: request.sourceVideo, ...(images.length ? { referenceImages: images } : {}) },
      ...(request.keepOriginalSound !== undefined ? { settings: { preserveAudio: request.keepOriginalSound } } : {}),
      deliveryMethod: 'async', includeCost: true, outputFormat: 'MP4',
    }]);
    return { taskId: uuid };
  }
  if (request.inputMode === 'edit') {
    const draft = request.draft === true;
    const editResolutions = SEEDANCE_EDIT_RESOLUTIONS[request.model];
    if ((request.draft !== undefined && typeof request.draft !== 'boolean') || !editResolutions || !request.sourceVideo || !editResolutions.includes(request.resolution ?? '')) throw new ProviderError('Invalid video edit settings.', 400, 'runware');
    if (draft && request.model !== SEEDANCE_25_MODEL) throw new ProviderError('Draft preview is only available for Seedance 2.5.', 400, 'runware');
    if (draft && request.resolution !== '480p') throw new ProviderError('A Seedance draft edit is 480p only.', 400, 'runware');
    const editTask: Record<string, unknown> = {
      taskType: 'videoInference', taskUUID: uuid, model: request.model,
      positivePrompt: request.prompt, inputs: {video: request.sourceVideo, ...(request.images?.length ? {referenceImages: request.images} : {})},
      settings: {operation: 'edit', ...(draft ? {draft: true} : {})}, duration: 'auto', resolution: request.resolution,
      deliveryMethod: 'async', includeCost: true, outputFormat: 'MP4',
    };
    // Seedance 2.6 / 2.6 Flash: the same body, held to their schema (prompt
    // 2–50,000, reference-image cap, resolution enum) before it is sent.
    if (isSeedance26(request.model)) {
      const error = seedance26TaskError(editTask);
      if (error) throw new ProviderError(error, 400, 'runware');
    }
    await runwareFetch(request.apiKey, [editTask]);
    return {taskId: uuid};
  }
  // Video models publish a table of exact sizes and reject anything outside it,
  // so the caller's resolved pair wins over any ratio-derived guess.
  const [width, height] =
    request.width && request.height
      ? [request.width, request.height]
      : dimensionsFor(request.aspectRatio ?? '16:9');
  const frames = request.images ?? [];
  const referenceVideos = request.referenceVideos ?? [];
  const referenceAudios = request.referenceAudios ?? [];
  // A soundtrack the video is made to (LTX-2.3 Pro's `inputs.audio`) is not a
  // reference: it rides beside frame images, sets the length itself, and the
  // vendor refuses `duration` and `settings.audio` beside it.
  const drivingAudio = Boolean(findModel('runware', request.model)?.referenceClips?.drivingAudio) && referenceAudios.length > 0;
  if (drivingAudio) {
    if (referenceAudios.length > 1) throw new ProviderError('This model takes one audio track.', 400, 'runware');
    if (request.durationSeconds !== undefined) throw new ProviderError('The audio sets this clip’s length. Send no duration with it.', 400, 'runware');
    if (request.audio !== undefined) throw new ProviderError('A run made to an audio track takes no audio switch.', 400, 'runware');
  }
  if ((referenceVideos.length > 0 || (referenceAudios.length > 0 && !drivingAudio)) && frames.length > 0 && request.inputField !== 'referenceImages') {
    throw new ProviderError('Frame images cannot be combined with reference video or audio.', 400, 'runware');
  }
  const task: Record<string, unknown> = {
    taskType: 'videoInference',
    taskUUID: uuid,
    model: request.model,
    positivePrompt: request.prompt,
    deliveryMethod: 'async',
    includeCost: true,
  };
  // Models with attached reference media can expose a resolution tier instead
  // of a fixed pixel pair. Runware rejects sending both forms together.
  if (request.resolution) task.resolution = request.resolution;
  else {
    task.width = width;
    task.height = height;
  }
  // Only when the caller resolved one: models list the lengths they accept, and
  // a model that counts frames instead has no duration parameter to reject.
  if (request.durationSeconds !== undefined) task.duration = request.durationSeconds;
  const inputs: Record<string, unknown> = {};
  if (frames.length > 0) {
    // The route resolves this field from the catalog. Legacy callers omit it
    // and retain the historical frameImages behavior.
    inputs[request.inputField ?? 'frameImages'] = frames;
  }
  if (request.firstFrame !== undefined) {
    // Shot chaining tier 2. Only beside reference images: a frame-mode run
    // already sends its frames above. And only where the catalog says the
    // vendor takes both: FLUX 3.1 Video, like most, rejects frameImages beside
    // any reference list.
    if (request.inputField !== 'referenceImages' || frames.length === 0) {
      throw new ProviderError('A first frame is sent beside character references only.', 400, 'runware');
    }
    if (isFlux31Video(request.model)) {
      throw new ProviderError('FLUX 3.1 Video cannot take a first frame and references in one request.', 400, 'runware');
    }
    if (isPixverseV7(request.model)) {
      throw new ProviderError('PixVerse V7 cannot take a first frame and references in one request.', 400, 'runware');
    }
    if (isSeedance26(request.model)) {
      throw new ProviderError(`${SEEDANCE_26_LIMITS[request.model].label} cannot take a first frame and references in one request.`, 400, 'runware');
    }
    if (isViduQ4(request.model)) {
      throw new ProviderError('Vidu Q4 Preview cannot take a first frame and references in one request.', 400, 'runware');
    }
    inputs.frameImages = [request.firstFrame];
  }
  // UUID or URL only. Data URIs are rejected by Seedance for these two fields,
  // so the caller uploads them before this task is built.
  if (referenceVideos.length > 0) inputs.referenceVideos = referenceVideos;
  if (drivingAudio) inputs.audio = referenceAudios[0];
  else if (referenceAudios.length > 0) inputs.referenceAudios = referenceAudios;
  if (Object.keys(inputs).length > 0) task.inputs = inputs;
  if (request.model === RUNWARE_VEO_LITE_MODEL) applyVeoLiteTask(task, request, width, height);
  applyTierWithInputs(task, request);
  // Only a model that lists qualities gets one, and it always gets one: the
  // price follows the mode, so the vendor default never decides the charge.
  // FLUX 3.1 Video names the field `mode`.
  const catalogModel = findModel('runware', request.model);
  const quality = resolveImageQuality(catalogModel, request.quality);
  if (quality) task.settings = { [catalogModel?.qualities?.field ?? 'quality']: quality };
  if (request.draft === true) {
    if (request.model !== SEEDANCE_25_MODEL) throw new ProviderError('Draft preview is only available for Seedance 2.5.', 400, 'runware');
    const draftError = seedanceDraftDimensionError(
      typeof task.width === 'number' ? task.width : undefined,
      typeof task.height === 'number' ? task.height : undefined,
      typeof task.resolution === 'string' ? task.resolution : undefined,
    );
    if (draftError) throw new ProviderError(draftError, 400, 'runware');
    task.settings = { ...(task.settings as Record<string, unknown> | undefined), draft: true };
  }
  if (isLtx23Pro(request.model)) applyLtx23ProTask(task, request);
  if (isPixverseV7(request.model)) applyPixverseV7Task(task, request);
  if (isSeedance26(request.model)) applySeedance26Task(task, request);
  if (isViduQ4(request.model)) applyViduQ4Task(task, request);

  await runwareFetch(request.apiKey, [task]);
  // The submit acknowledgment carries no separate job id: the taskUUID we
  // generated *is* the handle, and getResponse polls on it.
  return { taskId: uuid };
}

async function runwarePoll(args: { apiKey: string; taskId: string }, output: 'imageURL' | 'videoURL'): Promise<ProviderTask> {
  const payload = await runwareFetch(args.apiKey, [
    { taskType: 'getResponse', taskUUID: args.taskId },
  ]);
  const first = payload.data?.[0] ?? {};
  const status = typeof first.status === 'string' ? first.status : undefined;
  const url = typeof first[output] === 'string' ? first[output] as string : undefined;
  const outputs = first.outputs;
  const draftId = outputs && typeof outputs === 'object' && typeof (outputs as { draftId?: unknown }).draftId === 'string'
    ? (outputs as { draftId: string }).draftId
    : undefined;

  // A finished task drops `status` and just carries the media, so a URL is the
  // real terminal signal.
  if (url) {
    return {
      taskId: args.taskId,
      state: 'success',
      progress: 1,
      urls: [url],
      cost: typeof first.cost === 'number' ? first.cost : undefined,
      ...(draftId ? { draftId } : {}),
    };
  }
  if (status === 'error') {
    const message = typeof first.message === 'string' ? first.message : 'Runware could not finish this video.';
    return {
      taskId: args.taskId,
      state: 'error',
      urls: [],
      error: message,
    };
  }

  const progress = typeof first.progress === 'number' ? first.progress : undefined;
  return {
    taskId: args.taskId,
    state: status === 'processing' ? 'running' : 'queued',
    // The vendor reports progress as a percentage; the app's job UI wants 0–1.
    progress: progress !== undefined ? Math.min(1, progress / 100) : undefined,
    urls: [],
  };
}

export function runwarePollImage(args: {apiKey: string; taskId: string}): Promise<ProviderTask> {
  return runwarePoll(args, 'imageURL');
}

export function runwarePollVideo(args: {apiKey: string; taskId: string}): Promise<ProviderTask> {
  return runwarePoll(args, 'videoURL');
}

export const runwareAdapter: ProviderAdapter = {
  id: 'runware',
  label: 'Runware',
  generateImage: runwareGenerateImage,
  createVideo: runwareCreateVideo,
  pollVideo: runwarePollVideo,
};

/** Best-effort cleanup after a terminal edit; never delete while a job is pending. */
export async function runwareDeleteMedia(apiKey: string, media: string): Promise<void> {
  await runwareFetch(apiKey, [{taskType: 'mediaStorage', taskUUID: taskUUID(), operation: 'delete', media}]);
}

export async function runwareStoreMedia(apiKey: string, media: string): Promise<string> {
  const payload = await runwareFetch(apiKey, [{taskType: 'mediaStorage', taskUUID: taskUUID(), operation: 'upload', media}]);
  const id = payload.data?.[0]?.mediaUUID;
  if (typeof id !== 'string' || !/^[a-f\d-]{36}$/i.test(id)) throw new ProviderError('Runware did not return a media ID.', 502, 'runware');
  return id;
}
