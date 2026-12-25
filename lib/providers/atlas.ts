// lib/providers/atlas.ts
import { applyProviderModeration } from '../moderation/capabilities';
import { effectiveModerationLevel } from '../moderation/floors';
import {
  ProviderError,
  readableProviderError,
  type ImageRequest,
  type ImageResult,
  type ProviderAdapter,
  type ProviderTask,
  type VideoInputField,
  type VideoRequest,
} from './types';
import {
  ATLAS_GPT_IMAGE_26_DIMENSIONS,
  ATLAS_GPT_IMAGE_DIMENSIONS,
  ATLAS_IMAGE_DIMENSIONS,
  atlasDimensionTable,
  isGptImage25,
  isAtlasNanoBanana3,
  isGptImage26,
  isKlingImage4,
  isLumaUni,
  isMaiImage,
  isNanoBanana2,
  isNanoBanana21,
  isSeedream,
  isSeedream55,
  isSeedreamFlash,
  ratioDimensions,
} from './output-size';
import { findModel, generatedEditSeconds, resolveSize } from './catalog';

/**
 * Atlas Cloud — submit returns a prediction id, then you poll one endpoint for
 * every modality. Images and video differ only in which submit route you hit.
 *
 * Contract read from https://atlascloud.ai/docs/models/{image,video} and the
 * per-model machine-readable references at
 * https://www.atlascloud.ai/models/{model}/llms.txt on 2026-08-16.
 */
export const ATLAS_API = 'https://api.atlascloud.ai/api/v1';

/**
 * Atlas is an aggregator, so a request body is the upstream model's, not one of
 * its own: the same idea wears a different field name per model, and a name the
 * model does not know is dropped in silence rather than rejected. Everything
 * from here to the adapter is quoted from a model's own parameter reference.
 *
 * The two size tables live in `output-size.ts`, with the reasons Seedream needs
 * its own, so the size controls can name the pixels a ratio resolves to without
 * a second copy of the numbers. Atlas writes a size with a star, not an x
 * ("1024*1024"), and that formatting is the only part that belongs here.
 */
function imageSize(model: string, aspectRatio: string | undefined): string {
  // Same table the shape control labels. Flash is ahead of Seedream there.
  const table = atlasDimensionTable(model) ?? ATLAS_IMAGE_DIMENSIONS;
  const [width, height] = ratioDimensions(table, aspectRatio);
  return `${width}*${height}`;
}

/** Sent only when the caller chose one. Transparent has no JPEG alpha channel. */
function imageBackground(request: ImageRequest): Record<string, unknown> {
  if (!request.background) return {};
  return {
    background: request.background,
    ...(request.background === 'transparent' ? { output_format: 'png' } : {}),
  };
}

/** `image` is what the FLUX endpoints take; Seedream's editor takes an array. */
function imageReferenceFields(model: string, images: string[]): Record<string, unknown> {
  if (images.length === 0) return {};
  // Seedream's text-to-image endpoint has no image field at all, so a reference
  // carried over from another model is dropped instead of sent and rejected.
  if (isSeedream(model)) return model.endsWith('/edit') ? { images } : {};
  return { image: images[0] };
}

/**
 * The submit body, in the dialect the chosen model speaks.
 *
 * This dispatch is the whole reason the newer families work. Atlas validates
 * against the upstream model's schema and **drops a field that schema does not
 * name, in silence** — so a Nano Banana request carrying the older `size` does
 * not fail, it succeeds at the default 1:1 1K and ignores every control on
 * screen. Each branch sends only names quoted from that endpoint's own
 * published input schema.
 */
function imageBody(request: ImageRequest): Record<string, unknown> {
  const { model, prompt } = request;
  const images = request.images ?? [];
  const base = { model, prompt };
  const hasReferences = images.length > 0;
  const body = atlasImageFields(request, base, images);
  return applyProviderModeration(body, {
    provider: 'atlas',
    modelId: model,
    level: effectiveModerationLevel({ level: request.moderation, prompt, hasReferences }),
    hasReferences,
  });
}

function atlasImageFields(
  request: ImageRequest,
  base: { model: string; prompt: string },
  images: string[]
): Record<string, unknown> {
  const { model } = request;

  if (isAtlasNanoBanana3(model)) {
    // Schemas read 2026-12-15 (static.atlascloud.ai/model/schema/
    // google-nano-banana-3-{text-to-image,edit}.json): `aspect_ratio`,
    // `resolution` (lowercase `1k`/`2k`/`4k`/`8k`), `background`, and on the
    // edit endpoint `reference_images` (1–14, required). As on 2.1, the tier
    // comes from the catalog, so an absent or unknown choice is `1k`, the
    // vendor default and the tier the ledger prices.
    //
    // `background` goes alone: this schema has no `output_format`, and a
    // transparent result is already an RGBA PNG, so the `output_format: png`
    // the GPT and Seedream paths add would be dropped in silence. Never sent:
    // `thinking_level` (the vendor default, medium, is what the rate was quoted
    // at; `high` costs more), `enable_web_search` / `enable_image_search`,
    // `mask_image`, `media_resolution`, `enable_sync_mode` and
    // `enable_base64_output`. Text-to-image has no image field at all, so a
    // reference carried over from another model is not sent there.
    const tier = resolveSize('atlas', model, request.resolution)?.preset;
    return {
      ...base,
      ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
      ...(tier ? { resolution: tier } : {}),
      ...(request.background ? { background: request.background } : {}),
      ...(model.endsWith('/edit') && images.length ? { reference_images: images } : {}),
    };
  }

  if (isNanoBanana21(model)) {
    // Same tier spelling as Nano Banana 2 (`1k`/`2k`/`4k`). The edit endpoint's
    // image field is `reference_images`, not `images` — a name it does not know
    // is dropped in silence and the edit runs as if no reference arrived.
    const tier = resolveSize('atlas', model, request.resolution)?.preset;
    return {
      ...base,
      ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
      ...(tier ? { resolution: tier } : {}),
      ...(images.length ? { reference_images: images } : {}),
    };
  }

  if (isKlingImage4(model)) {
    // Schema read 2026-11-19: `resolution` (`2k`/`4k`/`8k`), `aspect_ratio`,
    // `num_images` (1–9) and `reference_images` (up to 10) on the one
    // text-to-image endpoint. `num_images` is pinned to 1 because every image
    // path here returns one result and the ledger prices one. The tier comes
    // from the catalog, so an absent choice is the first published size, 2K,
    // which is also the vendor default. The vendor's ratio default is `auto`;
    // no ratio means square here, as for every other image model.
    const tier = resolveSize('atlas', model, request.resolution)?.preset;
    return {
      ...base,
      aspect_ratio: request.aspectRatio ?? '1:1',
      ...(tier ? { resolution: tier } : {}),
      num_images: 1,
      ...(images.length ? { reference_images: images } : {}),
    };
  }

  if (isNanoBanana2(model)) {
    // No `size` and no `num_images` here: this family takes a shape and a
    // billing tier. The tier is resolved through the catalog so an unknown or
    // absent choice lands on the model's first published size (`1k`) rather
    // than on a tier Lite does not offer.
    const tier = resolveSize('atlas', model, request.resolution)?.preset;
    return {
      ...base,
      ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
      ...(tier ? { resolution: tier } : {}),
      ...(images.length ? { images } : {}),
    };
  }

  if (isGptImage26(model)) {
    // 2.5's dialect, plus an explicit `quality`: this family is billed by token
    // and the catalog rate is the medium quote. Atlas's default is medium
    // today, but a changed default would change the charge with no change here.
    const [width, height] = ratioDimensions(ATLAS_GPT_IMAGE_26_DIMENSIONS, request.aspectRatio);
    return {
      ...base,
      size: `${width}x${height}`,
      quality: 'medium',
      n: 1,
      ...imageBackground(request),
      ...(images.length ? { images } : {}),
    };
  }

  if (isGptImage25(model)) {
    // OpenAI's spelling throughout: `size` as `WIDTHxHEIGHT` from a fixed enum
    // (an `x`, where Atlas's other image models take a star), and `n` rather
    // than `num_images`.
    const [width, height] = ratioDimensions(ATLAS_GPT_IMAGE_DIMENSIONS, request.aspectRatio);
    return {
      ...base,
      size: `${width}x${height}`,
      n: 1,
      ...imageBackground(request),
      ...(images.length ? { images } : {}),
    };
  }

  if (isSeedream55(model)) {
    // The schema names `size`, `background`, `output_format` and, on the edit
    // endpoint, `reference_images` (not 5.0's `images`, which would be dropped
    // in silence). It has no `num_images`: one request is one image. The tier
    // is resolved through the catalog, so an absent or unknown choice lands on
    // the first published size, the vendor's own 2K default, and that is also
    // the tier the ledger prices.
    const tier = resolveSize('atlas', model, request.resolution)?.preset;
    const [width, height] = ratioDimensions(atlasDimensionTable(model, tier) ?? ATLAS_IMAGE_DIMENSIONS, request.aspectRatio);
    return {
      ...base,
      size: `${width}*${height}`,
      ...imageBackground(request),
      ...(model.endsWith('/edit') && images.length ? { reference_images: images } : {}),
    };
  }

  if (isSeedreamFlash(model)) {
    return {
      ...base,
      size: imageSize(model, request.aspectRatio),
      num_images: 1,
      ...imageBackground(request),
      ...(model.endsWith('/edit') && images.length ? { images } : {}),
    };
  }

  if (isMaiImage(model)) {
    // The edit endpoint's size is `default` or `auto`, not a pixel pair.
    if (model.endsWith('/edit')) {
      return {
        ...base,
        size: 'default',
        ...(images.length ? { reference_images: images } : {}),
      };
    }
    return {
      ...base,
      size: imageSize(model, request.aspectRatio),
      num_images: 1,
    };
  }

  if (isLumaUni(model)) {
    // Luma's enum has no 3:2 or 2:3, and a value outside an enum is refused,
    // so those two snap to the nearest shape it does publish. No ratio means
    // square here, as for every other image model — Luma's own default is 16:9.
    const snapped: Record<string, string> = { '3:2': '4:3', '2:3': '3:4' };
    const ratio = request.aspectRatio ?? '1:1';
    return {
      ...base,
      aspect_ratio: snapped[ratio] ?? ratio,
      // One source image, as a string rather than an array.
      ...(images.length && model.endsWith('/edit') ? { image: images[0] } : {}),
    };
  }

  if (model === 'z-image/turbo') {
    // Schema read 2026-12-25 (static.atlascloud.ai/model/schema/z-image-turbo.json):
    // `prompt`, `size` (512–2048 a side), `seed`, `prompt_extend`, and no
    // `image`, `num_images` or safety field. One request is one image, which
    // is what the ledger bills. Every pair in the shared table fits the range,
    // so a ratio carried over from FLUX.1 [schnell] lands on the same pixels.
    // Images are never sent: the catalog lists text only, and the workspace,
    // the route and the Worker refuse an image run on it before this point.
    return { ...base, size: imageSize(model, request.aspectRatio) };
  }

  return {
    ...base,
    size: imageSize(model, request.aspectRatio),
    num_images: 1,
    ...imageReferenceFields(model, images),
  };
}

/**
 * Seedance 2.0 renamed the aspect field to `ratio` and 2.5 kept that name;
 * Seedance v1 and everything else here still call it `aspect_ratio`. A name
 * the model does not know is dropped in silence, so a 2.5 request sent with
 * the v1 spelling would come back in the wrong shape rather than fail.
 */
const ratioField = (model: string) =>
  /^bytedance\/seedance-2\./.test(model) || model.startsWith('minimax/h3') ? 'ratio' : 'aspect_ratio';

/**
 * A first frame with an optional closing frame (`image` / `last_image`), or a
 * set of subject references (`reference_images`) — which one is decided by the
 * catalog's declared input field, never by how many images happened to arrive.
 */
function videoImageFields(
  model: string,
  field: VideoInputField | undefined,
  images: string[]
): Record<string, unknown> {
  if (images.length === 0) return {};
  // MiniMax H3 renames both of these. Its references are objects rather than
  // bare URLs, and `type` is sent explicitly even though the schema calls it
  // optional: it is inferred from the URL extension, and these arrive as data
  // URLs, which have none.
  if (model.startsWith('minimax/h3')) {
    if (field === 'referenceImages') {
      return { refers: images.map((url) => ({ url, type: 'image' })) };
    }
    const [opening, closing] = images;
    return { image: opening, ...(closing ? { end_image: closing } : {}) };
  }
  if (field === 'referenceImages') return { reference_images: images };
  if (model === 'kwaivgi/kling-v4.0/image-to-video') {
    // The first and final still are bookends; every intervening still matters.
    // The legacy two-frame destructuring silently discarded frames 3–10.
    return {
      image: images[0],
      ...(images.length > 2 ? { middle_images: images.slice(1, -1) } : {}),
      ...(images.length > 1 ? { last_image: images.at(-1) } : {}),
    };
  }
  const [first, last] = images;
  return { image: first, ...(last ? { last_image: last } : {}) };
}

interface AtlasSubmitEnvelope {
  code?: string | number;
  msg?: string;
  message?: string;
  data?: { id?: string } | null;
}

interface AtlasPrediction {
  id?: string;
  status?: 'queued' | 'processing' | 'succeeded' | 'failed' | string;
  output?: string[] | null;
  outputs?: string[] | null;
  error?: string | null;
  logs?: string;
}

async function atlasFetch<T>(url: string, apiKey: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => ({}))) as T & {
    msg?: string;
    message?: string;
    error?: string;
  };
  if (!response.ok) {
    const raw = payload.msg || payload.message || payload.error || `Atlas Cloud returned ${response.status}.`;
    throw new ProviderError(readableProviderError('atlas', response.status, raw), response.status, 'atlas');
  }
  return payload;
}

async function submit(
  apiKey: string,
  path: 'generateImage' | 'generateVideo',
  body: Record<string, unknown>
): Promise<string> {
  const payload = await atlasFetch<AtlasSubmitEnvelope>(`${ATLAS_API}/model/${path}`, apiKey, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const id = payload.data?.id;
  if (!id) {
    throw new ProviderError('Atlas Cloud accepted the request but returned no prediction ID.', 502, 'atlas');
  }
  return id;
}

async function readPrediction(apiKey: string, id: string): Promise<ProviderTask> {
  const payload = await atlasFetch<AtlasPrediction & {data?: AtlasPrediction}>(`${ATLAS_API}/model/prediction/${encodeURIComponent(id)}`, apiKey);
  // Current API wraps predictions in data; retain the original flat response
  // for older model endpoints. Both guest and durable jobs use this parser.
  const prediction = payload.data ?? payload;
  const urls = (prediction.outputs ?? prediction.output ?? []).filter((url): url is string => typeof url === 'string' && url.length > 0);

  if (prediction.status === 'succeeded' || prediction.status === 'completed') {
    return { taskId: id, state: 'success', progress: 1, urls };
  }
  if (prediction.status === 'failed') {
    return {
      taskId: id,
      state: 'error',
      urls: [],
      // `logs` is where Atlas puts the reason; it is often the only detail.
      error: prediction.error?.trim() || prediction.logs?.trim() || 'Atlas Cloud could not finish this generation.',
    };
  }
  return { taskId: id, state: prediction.status === 'processing' ? 'running' : 'queued', urls };
}

/**
 * Images are async here too, but they finish in seconds — so the image path
 * polls inside the request rather than making the browser own a job. The cap
 * keeps a stuck prediction from holding the route open indefinitely.
 */
const IMAGE_POLL_ATTEMPTS = 40;
const IMAGE_POLL_INTERVAL_MS = 1500;

export async function atlasCreateImage(request: ImageRequest): Promise<{ taskId: string }> {
  const id = await submit(request.apiKey, 'generateImage', imageBody(request));
  return { taskId: id };
}

export async function atlasGenerateImage(
  request: ImageRequest,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<ImageResult> {
  const { taskId: id } = await atlasCreateImage(request);

  for (let attempt = 0; attempt < IMAGE_POLL_ATTEMPTS; attempt += 1) {
    const task = await readPrediction(request.apiKey, id);
    if (task.state === 'success' && task.urls[0]) return { url: task.urls[0] };
    if (task.state === 'error') throw new ProviderError(task.error ?? 'Atlas Cloud failed.', 502, 'atlas');
    await sleep(IMAGE_POLL_INTERVAL_MS);
  }
  throw new ProviderError('Atlas Cloud is still working on this image. Try again in a moment.', 504, 'atlas');
}

/**
 * Edit bodies use the upstream field names. Kling takes `video` plus `images`
 * and `keep_original_sound`. Wan 2.7 takes `video`, `images`, optional `audio`,
 * `resolution`, `ratio` (not `aspect_ratio`), and `duration` only when the
 * output is shorter than the source.
 */
export function atlasEditBody(request: VideoRequest): Record<string, unknown> {
  if (request.model === 'black-forest-labs/flux-3/edit-video') {
    // Output follows the source. No duration, size, aspect, or safety_tolerance.
    return {
      model: request.model,
      prompt: request.prompt,
      video_url: request.sourceVideo,
    };
  }
  if (request.model === 'luma/ray-3.2/video-to-video') {
    return {
      model: request.model,
      prompt: request.prompt,
      video: request.sourceVideo,
      duration: generatedEditSeconds(findModel('atlas', request.model), request.outputDuration) ?? 5,
      resolution: request.resolution ?? '540p',
      strength: request.strength ?? 'flex_2',
    };
  }
  if (request.model === 'luma/ray-3.2/reframe') {
    return {
      model: request.model,
      prompt: request.prompt,
      video: request.sourceVideo,
      aspect_ratio: request.aspectRatio ?? '9:16',
      resolution: request.resolution ?? '540p',
    };
  }
  if (request.model === 'kwaivgi/kling-v4.0/video-edit') {
    return {
      model: request.model, prompt: request.prompt, video: request.sourceVideo,
      duration: request.outputDuration ?? 5,
      resolution: request.resolution ?? '720p',
      ...(request.images?.length ? { reference_images: request.images } : {}),
    };
  }
  const kling = request.model.includes('kling-video-o3');
  const wan = request.model.includes('wan-2.7');
  const body: Record<string, unknown> = {
    model: request.model,
    ...(request.prompt.trim() ? { prompt: request.prompt } : {}),
    video: request.sourceVideo,
    ...(request.images?.length ? { images: request.images } : {}),
    ...(request.referenceAudios?.[0] ? { audio: request.referenceAudios[0] } : {}),
  };
  if (kling) body.keep_original_sound = request.keepOriginalSound !== false;
  if (wan) {
    if (request.resolution) body.resolution = request.resolution;
    if (request.aspectRatio) body.ratio = request.aspectRatio;
    // Duration clips from the start. A value at or above the source is the
    // same as omitting it, and a longer value would ask Atlas for time the
    // file does not have.
    const output = request.outputDuration;
    const source = request.sourceDurationSeconds;
    if (typeof output === 'number' && output > 0 && typeof source === 'number' && output < source) body.duration = output;
    if (request.negativePrompt?.trim()) body.negative_prompt = request.negativePrompt.trim();
    if (typeof request.promptExtend === 'boolean') body.prompt_extend = request.promptExtend;
  }
  return body;
}

/**
 * Image-to-video endpoints where the frame sets the shape. Kling's schemas have
 * no `aspect_ratio` (Kling 4.5 Preview's included, read 2026-12-15: its
 * image-to-video takes `image`, `last_image`, `duration` and `resolution`
 * only). HappyWan's has one, defaulting to `auto` (match the frame), and its
 * enum has no 3:2 or 2:3, so a ratio is never sent there either.
 */
const SHAPE_FROM_FIRST_FRAME = new Set([
  'kwaivgi/kling-v4.0/image-to-video',
  'kwaivgi/kling-v4.0-flash/image-to-video',
  'kwaivgi/kling-v4.5-preview/image-to-video',
  'alibaba/happywan/image-to-video',
]);

export async function atlasCreateVideo(request: VideoRequest): Promise<{ taskId: string }> {
  if (request.inputMode === 'edit') {
    const taskId = await submit(request.apiKey, 'generateVideo', atlasEditBody(request));
    return { taskId };
  }
  const taskId = await submit(request.apiKey, 'generateVideo', {
    model: request.model,
    prompt: request.prompt,
    ...videoImageFields(request.model, request.inputField, request.images ?? []),
    ...(request.durationSeconds ? { duration: request.durationSeconds } : {}),
    ...(request.resolution ? { resolution: request.resolution } : {}),
    ...(request.aspectRatio && !SHAPE_FROM_FIRST_FRAME.has(request.model) ? { [ratioField(request.model)]: request.aspectRatio } : {}),
    ...(request.referenceVideos?.length ? { reference_videos: request.referenceVideos } : {}),
    ...(request.referenceAudios?.length ? { reference_audios: request.referenceAudios } : {}),
  });
  return { taskId };
}

export function atlasPollVideo(args: { apiKey: string; taskId: string }): Promise<ProviderTask> {
  return readPrediction(args.apiKey, args.taskId);
}

export const atlasAdapter: ProviderAdapter = {
  id: 'atlas',
  label: 'Atlas Cloud',
  generateImage: (request) => atlasGenerateImage(request),
  createVideo: atlasCreateVideo,
  pollVideo: atlasPollVideo,
};
