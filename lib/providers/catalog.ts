// lib/providers/catalog.ts
import { hasRetired } from '../models/retired';
import { P_VIDEO_EDIT_MODEL } from './p-video-edit-promo';
import {
  RUNWARE_FLUX_31_VIDEO_DIMENSIONS,
  RUNWARE_FLUX_31_VIDEO_MODEL,
  RUNWARE_LTX_23_PRO_DIMENSIONS,
  RUNWARE_LTX_23_PRO_MODEL,
  RUNWARE_MUSE_IMAGE_2_MODEL,
  RUNWARE_PIXVERSE_V7_DIMENSIONS,
  RUNWARE_PIXVERSE_V7_MODEL,
  RUNWARE_SEEDANCE_26_DIMENSIONS,
} from './output-size';
import { P_IMAGE_2_MAX_REFERENCES, P_IMAGE_2_MODEL as RUNWARE_P_IMAGE_2_ID, pImage2RunKind, pImage2SizeLabels } from './p-image-2';
import {
  QWEN_IMAGE_35_LIST_USD,
  QWEN_IMAGE_35_MAX_PROMPT,
  QWEN_IMAGE_35_MAX_REFERENCES,
  QWEN_IMAGE_35_MODEL as RUNWARE_QWEN_IMAGE_35_ID,
} from './qwen-image-3-5';
import {
  VIDU_Q4_LIMITS,
  VIDU_Q4_LIST_USD,
  VIDU_Q4_MODEL as RUNWARE_VIDU_Q4_ID,
  VIDU_Q4_SECONDS,
  VIDU_Q4_SHORT_SECONDS,
  VIDU_Q4_SIZES,
  viduQ4SizesFor,
} from './vidu-q4';
import {
  SEEDANCE_26_FLASH_MODEL as RUNWARE_SEEDANCE_26_FLASH_ID,
  SEEDANCE_26_LIMITS,
  SEEDANCE_26_LIST_USD,
  SEEDANCE_26_MODEL as RUNWARE_SEEDANCE_26_ID,
  SEEDANCE_26_PROMPT,
  SEEDANCE_26_SECONDS,
  seedance26Resolution,
  type Seedance26Tier,
} from './seedance-2-6';
import {
  ATLAS_HAPPYWAN_REFERENCE_CLIPS,
  FLUX_31_VIDEO_REFERENCE_CLIPS,
  LTX_23_PRO_AUDIO_CLIPS,
  PIXVERSE_V7_REFERENCE_CLIPS,
  ATLAS_SEEDANCE_25_FLASH_REFERENCE_CLIPS,
  ATLAS_SEEDANCE_25_REFERENCE_CLIPS,
  SEEDANCE_20_REFERENCE_CLIPS,
  SEEDANCE_25_FLASH_REFERENCE_CLIPS,
  SEEDANCE_25_REFERENCE_CLIPS,
  SEEDANCE_26_FLASH_REFERENCE_CLIPS,
  SEEDANCE_26_REFERENCE_CLIPS,
  VIDU_Q4_REFERENCE_CLIPS,
} from './reference-clips';
import type {
  MediaKind,
  ProviderId,
  ProviderModel,
  ProviderSize,
  ProviderMode,
  ProviderVideoInputCapability,
} from './types';

/**
 * Curated models per provider.
 *
 * Every `id` here is quoted verbatim from the vendor's own documentation or
 * public catalog endpoint, read on 2026-08-16 (sources in
 * `docs/claude/specs/2026-08-16-multi-provider-sources.md`). A wrong identifier
 * fails at the provider with an opaque error, so treat this list as a citation:
 * **do not add an entry you have not read in the vendor's docs.**
 *
 * Prices are the vendors' published rates, copied as display strings because
 * the units differ — per image, per megapixel, per second of video.
 */

/**
 * Kling VIDEO O1 edit, shared by Pro and Standard.
 * Read 2026-10-16 from
 * https://runware.ai/docs/models/klingai-video-o1-pro and
 * https://runware.ai/docs/models/klingai-video-o1-standard.
 * inputs.video publishes no duration or pixel ceiling ("dimensions and duration
 * match the input video"). The app still stops at 30 seconds, the widest
 * published edit ceiling, so an import or upload cannot run unbounded.
 * referenceImages is at most 4 once a video is set.
 * The per-second edit price is not on the page: the headline is "from", the
 * tables are text/image/reference-to-video, and the video-edit examples omit
 * duration. No rate is stored.
 */
const KLING_O1_EDIT: NonNullable<ProviderModel['videoEdit']> = {
  sizes: [],
  maxImages: 4,
  minPromptLength: 2,
  maxPromptLength: 2500,
  transport: 'kling-reference',
  controls: [{
    key: 'keepOriginalSound',
    label: 'Keep original sound',
    kind: 'boolean',
    defaultValue: true,
    description: 'Maintain the original sound from the source video.',
  }],
  plainReferences: true,
  outputLabel: 'source',
  note: 'Edits the source clip in place. The page publishes no duration or pixel cap, and no duration control is sent. This app stops at 30 seconds and trims a longer upload. Up to 4 reference images. Keep original sound is sent with the clip. The per-second edit price is not published.',
};

export const FLUX_31_IMAGE_MODEL = 'bfl:flux@3.1-image';

/** Runware's list prices per image, keyed by `settings.mode` then size preset. */
export const FLUX_31_LIST_USD: Record<'quality' | 'fast', Record<string, number>> = {
  quality: { '1k': 0.03, '1.5k': 0.042, '2k': 0.06, '2.5k': 0.13, '3.5k': 0.203, '4k': 0.28 },
  fast: { '1k': 0.015, '1.5k': 0.024, '2k': 0.04, '2.5k': 0.066, '3.5k': 0.089, '4k': 0.11 },
};

/**
 * FLUX 3.1 Image on Runware, read 2026-12-07 from
 * https://runware.ai/docs/models/bfl-flux-3-1-image (and its `.md` form),
 * released 2026-12-03. List prices per image by `settings.mode` and size tier;
 * the page shows each of them struck through beside a 50% launch price that
 * runs "until December 17, 2026" (`endsAt = "2026-12-17T16:00:00Z"` in the
 * page's own script). That sale is not stored here: it lives in
 * `model-promotions.ts` and every price surface calls `withModelSale`.
 *
 *            1K      1.5K    2K      2.5K    3.5K     4K
 *   quality  $0.03   $0.042  $0.06   $0.13   $0.203   $0.28
 *   fast     $0.015  $0.024  $0.04   $0.066  $0.089   $0.11
 *
 * Reference images and edits cost the same: the page's reference-to-image
 * example (1.5K, quality) is billed $0.042, the list figure above.
 *
 * Sent: `settings.mode` (`fast` | `quality`, always written so the estimate and
 * the charge name one tier; the vendor default is quality). Text-to-image sends
 * `width` and `height` from a table per size tier, so the Shape chip decides
 * the ratio. A run with references sends `resolution` instead, because the
 * vendor then matches the first reference's ratio on its own, and the page
 * forbids `resolution` beside `width`/`height`. `inputs.referenceImages` takes
 * 1–10 references (9 when a mask is sent, which this app never does).
 *
 * Not offered: `inputs.maskImage` and `settings.boundingBoxes` (no Runware image
 * model here has a mask or box editor), `settings.grounding` (a web search
 * before generating; its price is not published) and `safetyTolerance`.
 */
function flux31Image(): ProviderModel[] {
  return [
    {
      id: FLUX_31_IMAGE_MODEL,
      label: 'FLUX 3.1 Image',
      fileCode: 'flux-3_1-image',
      kind: 'image',
      modes: ['text', 'image'],
      price: '$0.03 / image @ quality 1K · $0.042 1.5K · $0.06 2K · $0.13 2.5K · $0.203 3.5K · $0.28 4K · fast $0.015 · $0.024 · $0.04 · $0.066 · $0.089 · $0.11',
      rate: {
        per: 'image',
        usdByResolution: { ...FLUX_31_LIST_USD.quality },
        usdByQuality: { quality: { ...FLUX_31_LIST_USD.quality }, fast: { ...FLUX_31_LIST_USD.fast } },
      },
      sizes: [
        { label: '1K', preset: '1k' },
        { label: '1.5K', preset: '1.5k' },
        { label: '2K', preset: '2k' },
        { label: '2.5K', preset: '2.5k' },
        { label: '3.5K', preset: '3.5k' },
        { label: '4K', preset: '4k' },
      ],
      qualities: {
        default: 'quality',
        field: 'mode',
        label: 'Mode',
        options: [
          { label: 'Fast', value: 'fast' },
          { label: 'Quality', value: 'quality' },
        ],
        note: 'Quality is better at lettering, fine detail and keeping many references consistent. Fast costs about half and suits volume. The price follows the mode and the size.',
      },
      maxInputImages: 10,
      imageInput: 'reference',
      maxPromptLength: 10_000,
      note: 'Black Forest Labs. Text-to-image or an edit from up to 10 reference images, from about 1 MP to native 4K. Fast is $0.015 and Quality $0.03 at 1K; 4K is $0.11 and $0.28. Mask and box editing is not offered here.',
    },
  ];
}

export const FLUX_31_VIDEO_MODEL = RUNWARE_FLUX_31_VIDEO_MODEL;

/**
 * Runware's list prices per second of video, keyed by `settings.mode` then
 * size tier. `text` is the page's "T2V & I2V" row (prompt only, or a first
 * frame); `reference` is its "References" row (any reference image, video or
 * audio in the request).
 */
export const FLUX_31_VIDEO_LIST_USD: Record<'text' | 'reference', Record<'quality' | 'fast', Record<string, number>>> = {
  text: {
    quality: { '720p': 0.12, '1080p': 0.22, '2K': 0.28, '4K': 0.41 },
    fast: { '720p': 0.10, '1080p': 0.20, '2K': 0.26, '4K': 0.39 },
  },
  reference: {
    quality: { '720p': 0.13, '1080p': 0.23, '2K': 0.30, '4K': 0.44 },
    fast: { '720p': 0.11, '1080p': 0.21, '2K': 0.28, '4K': 0.42 },
  },
};

/** The size control's order per tier: the two common frames first, the extremes last. */
const FLUX_31_VIDEO_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '9:21', '2:1'] as const;

/**
 * FLUX 3.1 Video on Runware, read 2026-12-10 from
 * https://runware.ai/docs/models/bfl-flux-3-1-video (page, `.md`, `schema.json`)
 * and its guides (image-to-video, reference images, editing video). Released
 * 2026-12-09. One AIR; the inputs pick the task.
 *
 * LIST prices per second (the catalog keeps list; the launch sale, 50% to
 * December 23, 2026 then 25% to January 6, 2027, lives in `model-promotions.ts`,
 * `FLUX_31_VIDEO_PROMOTION` and `FLUX_31_VIDEO_25_PROMOTION`):
 *
 *                       720p   1080p  2K     4K
 *   Quality T2V & I2V   $0.12  $0.22  $0.28  $0.41
 *   Quality References  $0.13  $0.23  $0.30  $0.44
 *   Fast    T2V & I2V   $0.10  $0.20  $0.26  $0.39
 *   Fast    References  $0.11  $0.21  $0.28  $0.42
 *
 * "A request with any reference input is billed at the References rate, and
 * one without at the T2V & I2V rate. The references add no charge of their
 * own." So `rate` prices Text and Image (first frame) mode and `referenceRate`
 * prices Reference mode, each by `usdByQuality`. Duration is always sent as a
 * whole number, and "with `duration` set, those seconds are billed", so the
 * estimate is the charge. The page's examples agree: 9 s 720p text $1.08, 5 s
 * 720p first frame $0.60, 5 s 1080p references $1.15 (all Quality, list).
 *
 * Sent: `settings.mode` (`fast` | `quality`, the vendor default), always, via
 * `qualities.field`, so the estimate and the charge name one tier. Text sends
 * the pixel pair from `RUNWARE_FLUX_31_VIDEO_DIMENSIONS` so the size control
 * decides the shape; a first frame, reference images or a reference video
 * send `resolution` (`720p`, `1080p`, `2k`, `4k`) and the input decides it
 * (`tierWithInputs: 'media'`). The page forbids the two forms together.
 * `inputs.frameImages` is the first frame only (one image), and cannot be
 * combined with any reference list.
 *
 * Audio: "every clip comes back as an MP4 at 24 fps with an audio track, since
 * the model has no setting to turn sound off". No `supportsAudio`: that flag
 * draws a switch and writes `audio`, which this model cannot honour.
 *
 * Prompt: at most 32,768 UTF-8 bytes and `E / 32768 + N / 10922 <= 1`. 10,922
 * UTF-16 units satisfies both for any text (a unit is at most 3 bytes).
 *
 * Not offered: `duration: "auto"` (it bills the delivered length, so the cost
 * cannot be known up front), a last frame (the page supports only `first`),
 * `settings.safetyTolerance`, `numberResults` above 1, and a separate Edit
 * video mode. An edit is a reference run with one clip ("Keep video 1 exactly
 * as it is... Change ..."), duration set to the clip's length; motion transfer
 * is the same with "Video 1 is the motion only". Both work in Reference mode;
 * a dedicated edit mode needs the source length plumbed into `duration` and
 * is a follow-up (docs/claude/specs/2026-12-10-flux-3-1-video.md).
 */
function flux31Video(): ProviderModel[] {
  const sizes: ProviderSize[] = (Object.keys(RUNWARE_FLUX_31_VIDEO_DIMENSIONS) as Array<keyof typeof RUNWARE_FLUX_31_VIDEO_DIMENSIONS>)
    .flatMap((tier) => FLUX_31_VIDEO_RATIOS.map((ratio) => {
      const [width, height] = RUNWARE_FLUX_31_VIDEO_DIMENSIONS[tier][ratio];
      return { label: `${tier} · ${ratio}`, width, height };
    }));
  const list = FLUX_31_VIDEO_LIST_USD;
  return [
    {
      id: FLUX_31_VIDEO_MODEL,
      label: 'FLUX 3.1 Video',
      fileCode: 'flux-3_1-video',
      kind: 'video',
      modes: ['text', 'image', 'reference'],
      // Text and first frame, as HeyGen's string; the reference row is in the note.
      price: '$0.12 / s @ quality 720p · $0.22 1080p · $0.28 2K · $0.41 4K · fast $0.10 · $0.20 · $0.26 · $0.39',
      rate: {
        per: 'second',
        usdByResolution: { ...list.text.quality },
        usdByQuality: { quality: { ...list.text.quality }, fast: { ...list.text.fast } },
      },
      referenceRate: {
        per: 'second',
        usdByResolution: { ...list.reference.quality },
        usdByQuality: { quality: { ...list.reference.quality }, fast: { ...list.reference.fast } },
      },
      qualities: {
        default: 'quality',
        field: 'mode',
        label: 'Mode',
        options: [
          { label: 'Fast', value: 'fast' },
          { label: 'Quality', value: 'quality' },
        ],
        note: 'Quality is the vendor default. Fast costs a little less and returns sooner. The price follows the mode, the resolution and whether any reference is attached.',
      },
      maxInputImages: 8,
      maxPromptLength: 10_922,
      videoInputs: {
        // "This model only supports the first frame."
        image: { field: 'frameImages', maxImages: 1 },
        // Runware documents `inputs.referenceImages` as "List of reference
        // images (UUID, URL, Data URI, or Base64)", so a mediaStorage UUID can
        // stand in for the bytes. Read 2026-12-10 from the page above. Not
        // `combinesWithFrames`: "frameImages cannot be used with
        // referenceImages, referenceVideos, or referenceAudios".
        reference: { field: 'referenceImages', maxImages: 8, clientMaxImages: 5, promptSyntax: 'image-index', mediaIds: true },
      },
      referenceClips: FLUX_31_VIDEO_REFERENCE_CLIPS,
      tierWithInputs: 'media',
      // Any whole 5–20. 5 is the vendor's floor and the app's usual default.
      duration: { type: 'range', min: 5, max: 20, default: 5 },
      sizes,
      note: 'Black Forest Labs. 5–20 seconds up to 4K, always with sound (24 fps, no audio switch). Text, a first frame, or up to 8 references in total across images, videos and audio, cited as image 1, video 1 and audio 1. To edit a clip, attach it as video 1 and write “Keep video 1 exactly as it is… Change …” with the duration set to its length; for motion transfer, “Video 1 is the motion only, not its performer or setting.” With a first frame or references the output keeps the input’s shape and only the resolution is sent. With any reference the list price is Quality $0.13 / s at 720p, $0.23 at 1080p, $0.30 at 2K and $0.44 at 4K; Fast $0.11, $0.21, $0.28 and $0.42.',
    },
  ];
}

export const LTX_23_PRO_MODEL = RUNWARE_LTX_23_PRO_MODEL;

/**
 * Runware's list prices per second of LTX-2.3 Pro video, by size tier. `video`
 * is the schema's plain rows ("T2V & I2V": text, a first frame, or a first
 * and last frame, sound on or off); `audioToVideo` its "Audio to video" rows,
 * which price any run made to an `inputs.audio` track, with or without frames.
 */
export const LTX_23_PRO_LIST_USD: Record<'video' | 'audioToVideo', Record<'720p' | '1080p' | '2K' | '4K', number>> = {
  video: { '720p': 0.04, '1080p': 0.08, '2K': 0.16, '4K': 0.32 },
  audioToVideo: { '720p': 0.06, '1080p': 0.10, '2K': 0.18, '4K': 0.34 },
};

/**
 * LTX-2.3 Pro on Runware (`lightricks:ltx@2.3-pro`), read 2026-12-14 from the
 * model's `schema.json` (https://runware.ai/docs/models/lightricks-ltx-2-3-pro;
 * `x-released-at` 2026-03-05, public on Runware about 2026-12-12). One AIR;
 * the inputs pick the task. No sale: `x-pricing` has no `sale` block.
 *
 * LIST prices per second (no promotion; `model-promotions.ts` has no entry):
 *
 *                    720p   1080p  2K     4K
 *   T2V & I2V        $0.04  $0.08  $0.16  $0.32
 *   Audio to video   $0.06  $0.10  $0.18  $0.34
 *   Extend           $0.10 at 1080p, "per second added or used as context"
 *
 * `rate` prices Text, Image (first frame) and First/last frame mode by the
 * size's tier, and the same figure with sound on (`audioUsdByResolution`
 * repeats it, so the switch reads "same either way"). `audioToVideoRate`
 * prices a run carrying a soundtrack, by the audio's length rounded up to a
 * whole second, since the audio sets the clip's length.
 *
 * Sent: the size's `width`/`height` always (the model has no `resolution`
 * parameter, and these eight pairs are the only ones it accepts), `fps: 24`
 * (the vendor default, pinned), `duration` 6, 8 or 10 and `settings.audio`
 * from the switch, except with a soundtrack (`inputs.audio`), where the
 * vendor refuses both and the audio decides the length. `frameImages` is the
 * first frame, or the first and last (two images, "first and last" by the
 * vendor's own rule for two), and can ride beside the soundtrack.
 *
 * Prompt: 2–5,000 characters. The vendor makes it optional beside a frame
 * and a soundtrack; the app always asks for one, as on every video model.
 *
 * Not offered (docs/claude/specs/2026-12-14-ltx-2-3-pro.md): extend
 * (`inputs.video` + `settings.extend`), `settings.cameraMovement`, an fps
 * choice, `numberResults` above 1, `outputFormat` other than the default MP4.
 */
function ltx23Pro(): ProviderModel[] {
  const sizes: ProviderSize[] = (Object.keys(RUNWARE_LTX_23_PRO_DIMENSIONS) as Array<keyof typeof RUNWARE_LTX_23_PRO_DIMENSIONS>)
    .flatMap((tier) => (['16:9', '9:16'] as const).map((ratio) => {
      const [width, height] = RUNWARE_LTX_23_PRO_DIMENSIONS[tier][ratio];
      return { label: `${tier} · ${ratio}`, width, height };
    }));
  const list = LTX_23_PRO_LIST_USD;
  return [
    {
      id: LTX_23_PRO_MODEL,
      label: 'LTX-2.3 Pro',
      fileCode: 'ltx-2_3-pro',
      kind: 'video',
      // frameImages takes two, and the vendor's rule for two is first and last.
      modes: ['text', 'image', 'frames'],
      price: '$0.04 / s @ 720p · $0.08 1080p · $0.16 2K · $0.32 4K · audio to video $0.06 · $0.10 · $0.18 · $0.34',
      rate: { per: 'second', usdByResolution: { ...list.video }, audioUsdByResolution: { ...list.video } },
      audioToVideoRate: { per: 'second', usdByResolution: { ...list.audioToVideo } },
      maxInputImages: 2,
      maxPromptLength: 5_000,
      minPromptLength: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
      referenceClips: LTX_23_PRO_AUDIO_CLIPS,
      // The schema's `duration` enum outside extend.
      durations: [6, 8, 10],
      sizes,
      // The only two shapes. The size labels name them, so no separate
      // ratio control is drawn or offered to agents (it could disagree).
      aspectRatios: ['16:9', '9:16'],
      supportsAudio: true,
      note: 'Lightricks. 6, 8 or 10 seconds at 24 fps, 720p to native 4K, 16:9 or 9:16 only. Text, a first frame, or a first and last frame, with optional synchronized sound at the same price. Add one MP3 or WAV soundtrack (2–20 s; 2–10 s at 2K and 4K) and the video follows it and runs as long as it, alone or beside the frames; that is billed per second of audio at $0.06 at 720p, $0.10 at 1080p, $0.18 at 2K and $0.34 at 4K.',
    },
  ];
}

export const PIXVERSE_V7_MODEL = RUNWARE_PIXVERSE_V7_MODEL;

/** Runware's list prices per second of output, by resolution tier. Audio does not change them. */
export const PIXVERSE_V7_LIST_USD: Record<'480p' | '720p' | '1080p' | '2K', number> = {
  '480p': 0.035, '720p': 0.07, '1080p': 0.14, '2K': 0.26,
};

/** The size control's order per tier: the two common frames first, the extremes last. */
const PIXVERSE_V7_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'] as const;

/**
 * PixVerse V7 on Runware, read 2026-12-17 from
 * https://runware.ai/docs/models/pixverse-v7 (page, `.md`, `schema.json`:
 * `x-pricing`, `x-constraints`, `x-modes`). Released 2026-12-14, status
 * live. One AIR; the inputs pick the task.
 *
 * LIST prices per second of output (`x-pricing.rates`, no sale on the page):
 * 480p $0.035 · 720p $0.07 · 1080p $0.14 · 2K $0.26. Audio does not change
 * the rate: the page's own examples bill text-to-video 720p with audio at
 * $0.35 (5 s), reference-to-video 840 × 1120 with audio at $0.35 and a first
 * frame at 1080p at $0.70 — 5 s × the tier rate each time. So there is no
 * `audioUsdByResolution`, and `duration` (always a whole 3–60) is the billed
 * length. The page does not say whether reference-video seconds are billed on
 * top; the estimate prices the output length only, and the cost Runware
 * returns on the task is what the ledger files.
 *
 * fal also sells PixVerse V7 (`pixverse/v7/text-to-video`, `image-to-video`,
 * `reference-to-video`), checked 2026-12-17: $0.03552 / $0.07104 / $0.14208 /
 * $0.2664 per second, and its reference route bills reference-video seconds
 * too. Every tier is dearer than Runware, so no fal route is added.
 *
 * Sent (lib/providers/runware.ts, `applyPixverseV7Task`): text, and a run
 * whose only reference is audio, send the size's exact pair from
 * `RUNWARE_PIXVERSE_V7_DIMENSIONS` (the schema requires one then); a first
 * frame, reference images or a reference video send `resolution` (`480p`,
 * `720p`, `1080p`, `2K`) and the input sets the shape (`tierWithInputs:
 * 'media'`); never both. `settings.audio` is the audio switch, the only
 * setting the schema has. References are objects with a `tag` the prompt
 * cites: `{image, tag: "@Image1"}`, `{video, tag: "@Video1"}`, `{audio, tag:
 * "@Audio1"}` (`promptSyntax: 'at-image-index'`), each tag followed by a
 * space in the prompt, as the page asks. `frameImages` is one first frame
 * and is never sent beside any reference list.
 *
 * Not offered: a last frame and extend (the page takes the first frame only;
 * PixVerse V6 on Kie stays the first-and-last-frame model), `numberResults`
 * above 1, `outputFormat` other than MP4, `safety`. The positive prompt may be
 * left out beside a first frame on the vendor's side; this app always asks for
 * one, as it does for every video model.
 */
function pixverseV7(): ProviderModel[] {
  const tiers: Array<keyof typeof RUNWARE_PIXVERSE_V7_DIMENSIONS> = ['720p', '480p', '1080p', '2K'];
  const sizes: ProviderSize[] = tiers.flatMap((tier) => PIXVERSE_V7_RATIOS.map((ratio) => {
    const [width, height] = RUNWARE_PIXVERSE_V7_DIMENSIONS[tier][ratio];
    return { label: `${tier} · ${ratio}`, width, height };
  }));
  return [
    {
      id: PIXVERSE_V7_MODEL,
      label: 'PixVerse V7',
      fileCode: 'pixverse-v7',
      kind: 'video',
      modes: ['text', 'image', 'reference'],
      price: '$0.035 / s @ 480p · $0.07 720p · $0.14 1080p · $0.26 2K',
      rate: { per: 'second', usdByResolution: { ...PIXVERSE_V7_LIST_USD } },
      maxInputImages: 30,
      maxPromptLength: 20_000,
      videoInputs: {
        // "This model only supports the first frame."
        image: { field: 'frameImages', maxImages: 1 },
        // `inputs.referenceImages` items are `{image, tag}`, the image a
        // "UUID, URL, Data URI, or Base64", so a mediaStorage UUID can stand
        // in for the bytes. Read 2026-12-17 from the schema above. Not
        // `combinesWithFrames`: the schema forbids `frameImages` beside any
        // reference list.
        reference: { field: 'referenceImages', maxImages: 30, clientMaxImages: 5, promptSyntax: 'at-image-index', mediaIds: true },
      },
      referenceClips: PIXVERSE_V7_REFERENCE_CLIPS,
      tierWithInputs: 'media',
      duration: { type: 'range', min: 3, max: 60, default: 5 },
      sizes,
      supportsAudio: true,
      note: 'One continuous shot of 3–60 seconds at up to 2K, with optional native audio at no extra cost. Text, a first frame, or references: up to 30 images, 5 videos and 5 audio clips, cited in the prompt as @Image1, @Video1 and @Audio1. Timestamps in the prompt can time actions, cuts and dialogue. With a first frame or a reference image or video the output keeps the input’s shape and only the resolution is sent. A first and last frame stays on PixVerse V6.',
    },
  ];
}

export const SEEDANCE_26_MODEL = RUNWARE_SEEDANCE_26_ID;
export const SEEDANCE_26_FLASH_MODEL = RUNWARE_SEEDANCE_26_FLASH_ID;

/** The size control's order per tier, as Seedance 2.5's: the two common frames first, 21:9 last. */
const SEEDANCE_26_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const;

/**
 * Seedance 2.6 and Seedance 2.6 Flash on Runware, read 2026-12-21 from
 * https://runware.ai/docs/models/bytedance-seedance-2-6 and
 * https://runware.ai/docs/models/bytedance-seedance-2-6-flash (`schema.json`:
 * `x-pricing`, `x-constraints`, `x-modes`, `allOf`). 2.6 was released
 * 2026-12-18 and is `live`; Flash's schema says `unlisted`, released
 * 2026-12-22, and is added on the same reading. The rules the adapter checks
 * live in `lib/providers/seedance-2-6.ts`.
 *
 * LIST prices per second (no sale on either page), "Text/Image to Video" and
 * "Video-to-Video" (an edit of `inputs.video`):
 *
 *               720p      1080p     4K
 *   2.6         $0.25483  $0.62726  $1.0193    edit $0.30492 · $0.75468 · $1.25453
 *   2.6 Flash   $0.10237  $0.20582  —          edit $0.12197 · $0.24503
 *
 * Audio does not move the rate (see `SEEDANCE_26_LIST_USD`), so there is no
 * `audioUsdByResolution`; `settings.audio` (vendor default on) is the switch.
 * Reference runs are priced at the Text/Image rate, as Seedance 2.5's are; the
 * pages do not say whether reference-video seconds bill at Video-to-Video,
 * and the cost Runware returns on the task is what the ledger files.
 *
 * Wired as Seedance 2.5 / 2.5 Flash are: text, first frame, first and last
 * frame, tagged reference images (`@Image1`) with reference video and audio
 * clips (`@Video1`, `@Audio1`), and edit (`inputs.video`, `settings.operation:
 * "edit"`, `duration: "auto"`, priced on the source length). A frame or a
 * source video forbids `width`/`height`, so those runs send the tier
 * (`tierWithInputs: 'frames'`). The Seedance 2.5 differences: no 480p, no
 * draft preview, 1080p on Flash, 4K on 2.6.
 *
 * Not offered: extend (`settings.operation: "extend"`; no Runware model here
 * has an extend surface), `duration: "auto"` outside edit, `bitrateMode`
 * (vendor default `standard`), `seed`, `numberResults` above 1, `outputFormat`
 * other than MP4, `safety`, and a first frame beside references (the schema
 * refuses `frameImages` with any reference list).
 */
function seedance26(): ProviderModel[] {
  const entry = (id: string, fileCode: string, note: string, clips: ProviderModel['referenceClips']): ProviderModel => {
    const limits = SEEDANCE_26_LIMITS[id];
    const prices = SEEDANCE_26_LIST_USD[id];
    const tiers = limits.tiers;
    const sizes: ProviderSize[] = tiers.flatMap((tier) => SEEDANCE_26_RATIOS.map((ratio) => {
      const [width, height] = RUNWARE_SEEDANCE_26_DIMENSIONS[tier][ratio];
      return { label: `${tier} · ${ratio}`, width, height };
    }));
    const usd = (table: Partial<Record<Seedance26Tier, number>>, key: (tier: Seedance26Tier) => string) =>
      Object.fromEntries(tiers.map((tier) => [key(tier), table[tier]!]));
    // Exact list figures, so the copy and the arithmetic name the same money.
    const display = (value: number) => `$${value}`;
    return {
      id,
      label: limits.label,
      fileCode,
      kind: 'video',
      modes: ['text', 'image', 'frames', 'reference', 'edit'],
      // The edit size's preset is the wire value (`4k`), and an edit rate is
      // keyed by preset (`sizeRateKey`).
      videoEdit: {
        minSeconds: SEEDANCE_26_SECONDS.min,
        maxSeconds: SEEDANCE_26_SECONDS.max,
        // `x-constraints` on `inputs.video`; 2.6 also bounds the area, Flash does not.
        sourceBounds: {
          minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5,
          ...(id === RUNWARE_SEEDANCE_26_ID ? { minPixels: 407_696, maxPixels: 8_847_360 } : {}),
        },
        sizes: tiers.map((tier) => ({ label: tier, preset: seedance26Resolution(tier) })),
        rate: { per: 'second', usdByResolution: usd(prices.edit, seedance26Resolution) },
        maxImages: 5,
        minPromptLength: SEEDANCE_26_PROMPT.min,
        maxPromptLength: SEEDANCE_26_PROMPT.max,
      },
      price: tiers.map((tier, index) => `${display(prices.generate[tier]!)}${index === 0 ? ' / s' : ''} @ ${tier}`).join(' · '),
      rate: { per: 'second', usdByResolution: usd(prices.generate, (tier) => tier) },
      maxInputImages: limits.referenceImages,
      minPromptLength: SEEDANCE_26_PROMPT.min,
      maxPromptLength: SEEDANCE_26_PROMPT.max,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
        reference: {
          field: 'referenceImages',
          maxImages: limits.referenceImages,
          clientMaxImages: 5,
          promptSyntax: 'at-image-index',
          // `inputs.referenceImages` is "List of reference images (UUID, URL,
          // Data URI, or Base64)", so a mediaStorage UUID can stand in for the
          // bytes. Read 2026-12-21 from the schema above. Not
          // `combinesWithFrames`: the schema refuses `frameImages` beside it.
          mediaIds: true,
        },
      },
      referenceClips: clips,
      tierWithInputs: 'frames',
      duration: { type: 'range', min: SEEDANCE_26_SECONDS.min, max: SEEDANCE_26_SECONDS.max, default: 5 },
      sizes,
      supportsAudio: true,
      note,
    };
  };
  return [
    entry(
      RUNWARE_SEEDANCE_26_ID,
      'seedance-2_6',
      'Seedance 2.6: up to 30 seconds in one pass at 720p, 1080p or 4K, with optional native audio at no extra cost. Up to 30 reference images, 10 videos and 10 audio clips, cited as @Image1, @Video1 and @Audio1. A first frame, or a first and last frame, keeps that image’s shape; frames cannot ride with references. Edit restyles a 4–30 s clip at the Video-to-Video rate. No draft preview.',
      SEEDANCE_26_REFERENCE_CLIPS,
    ),
    entry(
      RUNWARE_SEEDANCE_26_FLASH_ID,
      'seedance-2_6-flash',
      'The lower-cost Seedance 2.6: up to 30 seconds with optional native audio, at 720p or 1080p. Up to 10 reference images, 5 videos and 5 audio clips, cited as @Image1, @Video1 and @Audio1. A first frame, or a first and last frame, keeps that image’s shape; frames cannot ride with references. Edit restyles a 4–30 s clip. No draft preview.',
      SEEDANCE_26_FLASH_REFERENCE_CLIPS,
    ),
  ];
}

export const MUSE_IMAGE_2_MODEL = RUNWARE_MUSE_IMAGE_2_MODEL;

/**
 * Muse Image 2 (Meta) on Runware, read 2026-12-21 from
 * https://runware.ai/docs/models/meta-muse-image-2 (`schema.json`). AIR
 * `meta:muse@image-2`, `taskType: imageInference`, released 2026-12-16,
 * status live. Text-to-image, or an edit from up to 10
 * `inputs.referenceImages` the prompt cites as `@Image1`, `@Image2`.
 *
 * LIST price $0.01 per image at every size and setting (`x-pricing.rates`,
 * unit `output`; the page's four examples, text and reference, 1024 × 1280
 * and 1536 × 1024, all bill $0.01). No sale.
 *
 * Sent (lib/providers/runware.ts, the generic image task): a `width`/`height`
 * pair from `RUNWARE_MUSE_IMAGE_2_DIMENSIONS` (1K or 2K, checked against the
 * schema's 241–4288 edge, 262,144–4,608,000 area and 1:4–4:1 ratio), and
 * `settings.thinkingLevel` (`high`, the vendor default, or `low`) through
 * `qualities.field`, always written.
 *
 * Not offered: `advancedFeatures.watermark`, `outputFormat` other than the
 * JPG default, `numberResults` above 1, `safety`, and Muse Video 2.
 */
function museImage2(): ProviderModel[] {
  return [
    {
      id: MUSE_IMAGE_2_MODEL,
      label: 'Muse Image 2',
      fileCode: 'muse-image-2',
      kind: 'image',
      modes: ['text', 'image'],
      price: '$0.01 / image',
      rate: { per: 'image', usd: 0.01 },
      // 1K first: the first size is the default and the fallback.
      sizes: [
        { label: '1K', preset: '1k' },
        { label: '2K', preset: '2k' },
      ],
      qualities: {
        default: 'high',
        field: 'thinkingLevel',
        label: 'Thinking',
        options: [
          { label: 'Low', value: 'low' },
          { label: 'High', value: 'high' },
        ],
        note: 'How much the model reasons before drawing. High is the vendor default; Low is faster. The price is the same.',
      },
      maxInputImages: 10,
      imageInput: 'reference',
      note: 'Meta. Text-to-image, or an edit from up to 10 reference images cited as @Image1, @Image2; keeps people and products recognizable and renders clean lettering. $0.01 per image at 1K or 2K.',
    },
  ];
}

export const QWEN_IMAGE_35_MODEL = RUNWARE_QWEN_IMAGE_35_ID;

/**
 * Qwen-Image-3.5 (Alibaba) on Runware, read 2026-12-31 from
 * https://runware.ai/docs/models/alibaba-qwen-image-3-5 (`schema.json`,
 * `examples.json`, the prompting, editing, multi-reference and transparency
 * guides). AIR `alibaba:qwen-image@3.5`, released 2026-12-30, status live.
 * Rules and sources in `lib/providers/qwen-image-3-5.ts`.
 *
 * LIST price (no sale): $0.012 an image at 1K, $0.024 at 2K, and $0.008 for
 * every input image (`inputImageUsd`, Seedream 5.5's rule: the first is billed
 * too, so not `extraInputImageUsd`). The vendor bills the tier by area
 * (above 2,250,000 px is 2K); every 1K pair the app sends is under that line
 * and every 2K pair over it (`RUNWARE_QWEN_IMAGE_35_DIMENSIONS`), so the size
 * the chip names is the tier billed. The page's examples check out: an edit
 * at 1536 × 1152 with one image is $0.012 + $0.008 = $0.02, a 1536 × 2048
 * render from three images $0.024 + 3 × $0.008 = $0.048.
 *
 * Sent (lib/providers/runware.ts, `qwenImage35Task`): a `width`/`height` pair
 * from the Size and Shape chips, always, text or image (an edit with no pair
 * comes back at 2K in the last image's shape, which neither the chip nor the
 * estimate could name); up to 10 `inputs.referenceImages`;
 * `settings.background` (`opaque`, the vendor default, or `transparent` with
 * `outputFormat: "PNG"`); `settings.consistentEdit: true` when the images are
 * used for a consistent edit (`referenceUses`), which the schema refuses
 * beside a transparent background.
 *
 * Not offered: `promptExtend`, `promptExtendMode` and `thinking` (vendor
 * defaults on, `agent`, on), `seed`, `numberResults` above 1, WEBP or JPG
 * choice, `advancedFeatures.watermark`, `safety`. The edit-only
 * Qwen-Image-Edit-Plus (`runware:108@22`) stays as it is.
 */
function qwenImage35(): ProviderModel[] {
  const usd = QWEN_IMAGE_35_LIST_USD;
  return [
    {
      id: QWEN_IMAGE_35_MODEL,
      label: 'Qwen-Image-3.5',
      fileCode: 'qwen-image-3_5',
      kind: 'image',
      modes: ['text', 'image'],
      price: `$${usd['1k']} / image @ 1K · $${usd['2k']} @ 2K · +$${usd.inputImage} per input image`,
      rate: { per: 'image', usdByResolution: { '1k': usd['1k'], '2k': usd['2k'] }, inputImageUsd: usd.inputImage },
      // 1K first: the first size is the default and the fallback.
      sizes: [
        { label: '1K', preset: '1k' },
        { label: '2K', preset: '2k' },
      ],
      backgrounds: [
        { label: 'Opaque', value: 'opaque' },
        { label: 'Transparent', value: 'transparent' },
      ],
      referenceUses: {
        default: 'reference',
        label: 'Use images as',
        note: 'References guide a new picture. Consistent edit changes only what the prompt names and keeps the rest of image 1 as it was; it cannot make a transparent background.',
        options: [
          { label: 'References', value: 'reference' },
          { label: 'Consistent edit', value: 'consistent' },
        ],
      },
      maxInputImages: QWEN_IMAGE_35_MAX_REFERENCES,
      imageInput: 'reference',
      maxPromptLength: QWEN_IMAGE_35_MAX_PROMPT,
      note: 'Alibaba. Text-to-image, or an edit from up to 10 reference images cited as image 1, image 2. Consistent edit keeps everything outside the change close to image 1; Transparent returns a PNG cutout. $0.012 per image at 1K, $0.024 at 2K, plus $0.008 for each input image.',
    },
  ];
}

export const VIDU_Q4_MODEL = RUNWARE_VIDU_Q4_ID;

/**
 * Vidu Q4 Preview on Runware, read 2026-12-31 from
 * https://runware.ai/docs/models/vidu-q4-preview (`schema.json`,
 * `examples.json`). AIR `vidu:q4@preview`, status live; the schema's
 * `x-released-at` reads 2026-10-07, and it was added here on Runware's
 * 2026-12-30 launch. A Preview model: the note says so. Rules and sources in
 * `lib/providers/vidu-q4.ts`.
 *
 * LIST prices per second of the requested duration (`x-pricing`, no sale):
 * 540p $0.045 · 720p $0.08 · 1080p $0.08 · 2K $0.16 · 4K $0.32. Audio does
 * not change the rate, and neither do references or voices: the four examples
 * all bill $0.40 for 5 s at 720p or 1080p, one of them a reference run with
 * two images and a voice clip. So `audioUsdByResolution` repeats the silent
 * figure (the audio switch then reads "same either way"), and no input charge.
 *
 * Sent (lib/providers/runware.ts, `applyViduQ4Task`): text sends the size's
 * exact pair from the 25 text presets; a first frame, or a first and last
 * frame, sends `resolution` (`tierWithInputs: 'frames'`) and the frame sets
 * the shape; references send the reference run's own pair for the same tier
 * and shape (`viduQ4ReferencePair`), as `{image, tag: "@Image1"}` objects
 * with each tag followed by a space in the prompt; up to 3 voice clips go as
 * plain `inputs.referenceAudios`, each the voice of the image in its position.
 * `settings.audio` is the audio switch. Durations follow the mode: 4–15 s for
 * text and a first and last frame, 3–16 s for a first frame and references.
 *
 * Not offered: `seed`, `numberResults` above 1, WEBM or MOV, `safety`, and a
 * frame beside references (the schema refuses it). Vidu Q3 Turbo on Comet is
 * unchanged.
 */
function viduQ4(): ProviderModel[] {
  const usd = VIDU_Q4_LIST_USD;
  return [
    {
      id: VIDU_Q4_MODEL,
      label: 'Vidu Q4 Preview',
      fileCode: 'vidu-q4-preview',
      kind: 'video',
      modes: ['text', 'image', 'frames', 'reference'],
      price: `$${usd['540p']} / s @ 540p · $${usd['720p']} 720p · $${usd['1080p']} 1080p · $${usd['2K']} 2K · $${usd['4K']} 4K`,
      rate: { per: 'second', usdByResolution: { ...usd }, audioUsdByResolution: { ...usd } },
      maxInputImages: VIDU_Q4_LIMITS.referenceImages,
      maxPromptLength: VIDU_Q4_LIMITS.maxPrompt,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
        // `inputs.referenceImages` items are `{image, tag}`, the image a
        // "UUID, URL, Data URI, or Base64", so a mediaStorage UUID can stand in
        // for the bytes. Read 2026-12-31 from the schema above. Not
        // `combinesWithFrames`: the schema refuses `frameImages` beside it.
        reference: { field: 'referenceImages', maxImages: VIDU_Q4_LIMITS.referenceImages, clientMaxImages: 5, promptSyntax: 'at-image-index', mediaIds: true },
      },
      referenceClips: VIDU_Q4_REFERENCE_CLIPS,
      tierWithInputs: 'frames',
      duration: { type: 'range', min: VIDU_Q4_SECONDS.min, max: VIDU_Q4_SECONDS.max, default: VIDU_Q4_SECONDS.default },
      // Text and a first and last frame: 4–15 s. A first frame and references: 3–16 s.
      minSecondsByMode: { text: VIDU_Q4_SHORT_SECONDS.min, frames: VIDU_Q4_SHORT_SECONDS.min },
      maxSecondsByMode: { text: VIDU_Q4_SHORT_SECONDS.max, frames: VIDU_Q4_SHORT_SECONDS.max },
      sizes: VIDU_Q4_SIZES,
      supportsAudio: true,
      note: 'Preview model: Vidu may change it before release. 3–16 seconds at 540p to 4K with optional native audio at no extra cost; 4–15 s from text or a first and last frame. Text, a first frame, a first and last frame, or up to 14 reference images cited as @Image1, @Image2, with up to 3 voice clips (3–12 s), each the voice of the image in the same position. A frame sets the shape; frames cannot ride with references.',
    },
  ];
}

export const IDEOGRAM_46_MODEL = 'ideogram:4.6@0';
export const IDEOGRAM_46_PRECISE_EDIT_MODEL = 'ideogram:4.6@precise-edit';

/**
 * "Up to 2K (4.19 MP)" on Runware's rate tables. The boundary is 2048 × 2048:
 * the page's own 2048×2048 example bills the 2K rate, and Precise Edit names
 * 4,194,304 pixels as the very-low ceiling.
 */
export const IDEOGRAM_46_2K_PIXELS = 4_194_304;

/**
 * Ideogram 4.6 and Ideogram 4.6 Precise Edit on Runware. Read 2026-11-23 from
 * https://runware.ai/docs/models/ideogram-4-6,
 * https://runware.ai/docs/models/ideogram-4-6-precise-edit and the same
 * figures in the page data of https://runware.ai/pricing. Released 2026-11-19.
 * No sale is shown on either page, so these are list prices and there is no
 * window in `model-promotions.ts`.
 *
 * Both price per image by `settings.quality` and by output size, where "2K" is
 * up to 4.19 MP and "4K" is above it:
 *
 *                      very low   low            medium         high
 *   text to image      $0.008     $0.03 / $0.06  $0.06 / $0.12  $0.10 / $0.20
 *   image to image     $0.008     $0.03 / $0.06  $0.06 / $0.20  $0.22 / $0.60
 *   Precise Edit       $0.008     $0.03 / $0.06  $0.06 / $0.20  $0.22 / $0.60
 *
 * 4.6 takes `width` and `height` on a 32-pixel grid (256–4096, 1:6 to 6:1)
 * and 1–5 `inputs.referenceImages`, the first being the image that is edited.
 * Very low renders at most 4.19 MP, so it is offered at 2K only. Precise Edit
 * takes `inputs.seedImage` plus up to 4 reference images and no dimensions:
 * the result keeps the source's size, so its tier follows the source's pixels.
 *
 * Medium is the selected quality because it is the vendor's default: a
 * request that names no quality (an agent that leaves the field out) is billed
 * what this card shows. Low is half the price and one press away.
 *
 * Not offered: `settings.magicPrompt` (refused once reference images are
 * attached, so it is never written), `settings.background`, `seed`, and
 * Precise Edit's `inputs.maskImage` and `settings.editRegion` box. No Runware
 * image model here has a mask input.
 */
function ideogram46(): ProviderModel[] {
  const options = [
    { label: 'Very low', value: 'very_low' },
    { label: 'Low', value: 'low' },
    { label: 'Medium', value: 'medium' },
    { label: 'High', value: 'high' },
  ];
  const editTable = {
    very_low: { '2k': 0.008 },
    low: { '2k': 0.03, '4k': 0.06 },
    medium: { '2k': 0.06, '4k': 0.20 },
    high: { '2k': 0.22, '4k': 0.60 },
  };
  return [
    {
      id: IDEOGRAM_46_MODEL,
      label: 'Ideogram 4.6',
      fileCode: 'ideogram-4_6',
      kind: 'image',
      modes: ['text', 'image'],
      price: '$0.06 / image @ medium · $0.008 very low · $0.03 low · $0.10 high, up to 2K · at 4K $0.06 low · $0.12 medium · $0.20 high',
      rate: {
        per: 'image',
        usdByResolution: { '2k': 0.06, '4k': 0.12 },
        usdByQuality: {
          very_low: { '2k': 0.008 },
          low: { '2k': 0.03, '4k': 0.06 },
          medium: { '2k': 0.06, '4k': 0.12 },
          high: { '2k': 0.10, '4k': 0.20 },
        },
      },
      referenceRate: { per: 'image', usdByResolution: editTable.medium, usdByQuality: editTable },
      sizes: [{ label: '2K', preset: '2k' }, { label: '4K', preset: '4k' }],
      qualities: {
        default: 'medium',
        options: options.map((option) => (option.value === 'very_low' ? { ...option, sizes: ['2K'] } : option)),
      },
      maxInputImages: 5,
      imageInput: 'reference',
      maxPromptLength: 10_000,
      note: 'Strong with lettering and layout inside the picture. Text-to-image, or an edit from up to 5 images: the first is the one edited, the rest guide it. Priced by quality and size: medium is $0.06 up to 2K and $0.12 at 4K, or $0.20 at 4K with images attached. Very low is $0.008 and stops at 2K.',
    },
    {
      id: IDEOGRAM_46_PRECISE_EDIT_MODEL,
      label: 'Ideogram 4.6 Precise Edit',
      fileCode: 'ideogram-4_6-precise-edit',
      kind: 'image',
      modes: ['image'],
      price: '$0.06 / image @ medium · $0.008 very low · $0.03 low · $0.22 high, up to 2K · above 2K $0.06 low · $0.20 medium · $0.60 high',
      rate: {
        per: 'image',
        usdByResolution: editTable.medium,
        // Very low is one price: the vendor scales a larger source down to 4.19 MP.
        usdByQuality: { ...editTable, very_low: { '2k': 0.008, '4k': 0.008 } },
        pixelTiers: [{ key: '2k', maxPixels: IDEOGRAM_46_2K_PIXELS }, { key: '4k' }],
      },
      qualities: { default: 'medium', options },
      maxInputImages: 5,
      imageInput: 'seed',
      // Empty on purpose: the result keeps the first image's own dimensions.
      aspectRatios: [],
      maxPromptLength: 10_000,
      note: 'Editing only. It changes what the prompt names and returns the first image at its own size; up to 4 more images guide the edit. Priced by quality and by the size of that first image: medium is $0.06 up to 2K (4.19 MP) and $0.20 above it. Very low is $0.008 and returns at most 4.19 MP.',
    },
  ];
}

/** The quality a request will send: the asked-for one when the model lists it, else its default. */
export function resolveImageQuality(model: Pick<ProviderModel, 'qualities'> | undefined, requested?: unknown): string | undefined {
  const qualities = model?.qualities;
  if (!qualities) return undefined;
  return qualities.options.some((option) => option.value === requested) ? (requested as string) : qualities.default;
}

/**
 * The size tiers a quality can render. Ideogram 4.6 caps very low at 4.19 MP,
 * so 4K leaves the list while it is selected rather than being refused later.
 */
export function imageSizesForQuality(
  model: Pick<ProviderModel, 'qualities' | 'sizes'> & { id?: string } | undefined,
  quality: string | undefined,
  /**
   * The run the sizes are for, where a model's sizes depend on it. P-Image-2
   * sends a pixel pair from text (0.5K–2K), a preset with references
   * (1K–2.5K) and no size at all for a precise edit, and a transparent
   * background stops at 2K. Absent is a text run with the model's own sizes.
   */
  run?: { references?: number; referenceUse?: unknown; background?: unknown },
): ProviderSize[] | undefined {
  const sizes = model?.sizes;
  if (!sizes?.length) return undefined;
  const allowed = model?.qualities?.options.find((option) => option.value === quality)?.sizes;
  const byQuality = allowed ? sizes.filter((size) => allowed.includes(size.label)) : sizes;
  if (model?.id !== RUNWARE_P_IMAGE_2_ID) return byQuality;
  const kind = pImage2RunKind({ references: run?.references ?? 0, referenceUse: run?.referenceUse });
  // A precise edit sends no size; the list stays the reference one so the
  // workspace still has a value to hold, and the request leaves it off.
  const labels = pImage2SizeLabels({ kind: kind === 'precise' ? 'reference' : kind, background: run?.background });
  return byQuality.filter((size) => labels.includes(size.label));
}

export const P_IMAGE_2_MODEL = RUNWARE_P_IMAGE_2_ID;

type PImage2Mode = 'quality' | 'speed' | 'cost' | 'max';
type PImage2Tier = '0.5k' | '0.75k' | '1k' | '1.5k' | '2k' | '2.5k';

/** Runware's list prices per image, keyed by `settings.mode` then output tier. */
export const P_IMAGE_2_LIST_USD: Record<PImage2Mode, Record<PImage2Tier, number>> = {
  quality: { '0.5k': 0.005, '0.75k': 0.0065, '1k': 0.008, '1.5k': 0.014, '2k': 0.025, '2.5k': 0.035 },
  speed: { '0.5k': 0.003, '0.75k': 0.0045, '1k': 0.006, '1.5k': 0.009, '2k': 0.015, '2.5k': 0.025 },
  cost: { '0.5k': 0.001, '0.75k': 0.0015, '1k': 0.003, '1.5k': 0.006, '2k': 0.012, '2.5k': 0.022 },
  max: { '0.5k': 0.035, '0.75k': 0.035, '1k': 0.035, '1.5k': 0.04, '2k': 0.05, '2.5k': 0.06 },
};

/**
 * A precise edit takes the reference's own size ("scaled down above about
 * 4.4 megapixels"), so its tier comes from that image's pixels. Image runs
 * start at 1K, and 4.4 MP is inside 2K. The bounds are the decimal reading of
 * "1.2 MP" and "2.4 MP", the lower of the two readings, so an image near a
 * boundary is priced at the dearer tier, never under the charge. An image not
 * yet measured prices at 2K, the dearest a precise edit can be.
 */
export const P_IMAGE_2_PRECISE_PIXEL_TIERS = [
  { key: '1k', maxPixels: 1_200_000 },
  { key: '1.5k', maxPixels: 2_400_000 },
  { key: '2k' },
] as const;

/**
 * P-Image-2 (Pruna) on Runware, read 2026-12-17 from
 * https://runware.ai/docs/models/prunaai-p-image-2 (page, `.md`,
 * `schema.json`). AIR `prunaai:p-image@2`, `taskType: imageInference`,
 * released 2026-12-16, status live.
 *
 * LIST prices per image by `settings.mode` and output tier (the tier is the
 * output's megapixels: 0.5K up to 0.3 MP and 0.75K 0.3–0.6 MP, both "text to
 * image" only; 1K 0.6–1.2; 1.5K 1.2–2.4; 2K 2.4–6; 2.5K above 6):
 *
 *            0.5K    0.75K    1K      1.5K    2K      2.5K
 *   quality  $0.005  $0.0065  $0.008  $0.014  $0.025  $0.035
 *   speed    $0.003  $0.0045  $0.006  $0.009  $0.015  $0.025
 *   cost     $0.001  $0.0015  $0.003  $0.006  $0.012  $0.022
 *   max      $0.035  $0.035   $0.035  $0.04   $0.05   $0.06
 *
 * The page sells every rate at half until 2026-12-30T17:00:00Z
 * (`x-pricing.sale`); that lives in `model-promotions.ts`
 * (`P_IMAGE_2_PROMOTION`), never here. The page's examples agree with the
 * sale column: 1024 × 1024 transparent $0.004, an inpaint $0.004, text
 * 1536 × 1024 $0.007, a 1.5K reference run $0.007, a 1024 × 1280 style
 * transfer $0.007.
 *
 * Sent (lib/providers/runware.ts): `settings.mode` always, through
 * `qualities.field`, so the estimate and the charge name one tier; never
 * `promptUpsampling` (the vendor default stays, and `cost` mode refuses the
 * key), `creativity`, `seed`, `safetyFilter` or `copyrightFilter`. Text
 * sends a pair from `RUNWARE_P_IMAGE_2_DIMENSIONS` so the Shape chip decides
 * the ratio; references send `resolution` and match the first image; a
 * precise edit sends `settings.precision: "high"` and no size; a style image
 * sends `inputs.styleImage` with a pair (`referenceUses`, see
 * `lib/providers/p-image-2.ts` for every rule). Transparent backgrounds send
 * `outputFormat: "PNG"`.
 *
 * Prompt: at most 3,000 characters with `E / 3000 + N / 1000 <= 1`. The cap
 * here is the 3,000; the weighted rule is checked exactly before sending
 * (`pImage2PromptError`), so an English prompt is not held to 1,000.
 *
 * Not offered: `inputs.maskImage` (the adapter accepts and checks one, but no
 * workspace here has a mask editor), `numberResults` above 1, `seed`,
 * `settings.creativity` and the filters (vendor defaults apply).
 */
function pImage2(): ProviderModel[] {
  const list = P_IMAGE_2_LIST_USD;
  return [
    {
      id: P_IMAGE_2_MODEL,
      label: 'P-Image-2',
      fileCode: 'p-image-2',
      kind: 'image',
      modes: ['text', 'image'],
      // Every tier in the same order per mode: 1K, 0.5K, 0.75K, 1.5K, 2K, 2.5K.
      price: '$0.008 / image @ quality 1K · $0.005 0.5K · $0.0065 0.75K · $0.014 1.5K · $0.025 2K · $0.035 2.5K · cost $0.003 · $0.001 · $0.0015 · $0.006 · $0.012 · $0.022 · speed $0.006 · $0.003 · $0.0045 · $0.009 · $0.015 · $0.025 · max $0.035 · $0.035 · $0.035 · $0.04 · $0.05 · $0.06',
      rate: {
        per: 'image',
        usdByResolution: { ...list.quality },
        usdByQuality: { cost: { ...list.cost }, speed: { ...list.speed }, quality: { ...list.quality }, max: { ...list.max } },
        pixelTiers: P_IMAGE_2_PRECISE_PIXEL_TIERS,
      },
      // 1K first: the first size is the default and the fallback, and the
      // vendor's default `resolution`. The rest ascend.
      sizes: [
        { label: '1K', preset: '1k' },
        { label: '0.5K', preset: '0.5k' },
        { label: '0.75K', preset: '0.75k' },
        { label: '1.5K', preset: '1.5k' },
        { label: '2K', preset: '2k' },
        { label: '2.5K', preset: '2.5k' },
      ],
      qualities: {
        default: 'quality',
        field: 'mode',
        label: 'Mode',
        options: [
          { label: 'Cost', value: 'cost' },
          { label: 'Speed', value: 'speed' },
          { label: 'Quality', value: 'quality' },
          { label: 'Max', value: 'max' },
        ],
        note: 'Quality is the vendor default. Cost is cheapest and may wait when the service is busy; Speed is fastest; Max reviews and regenerates each image, 20–40 s slower. The price follows the mode and the size.',
      },
      backgrounds: [
        { label: 'Auto', value: 'auto' },
        { label: 'Transparent', value: 'transparent' },
      ],
      referenceUses: {
        default: 'reference',
        label: 'Use images as',
        options: [
          { label: 'References', value: 'reference' },
          { label: 'Precise edit', value: 'precise' },
          { label: 'Style', value: 'style' },
        ],
        note: 'References: up to 10 images, cited as image 1, image 2. Precise edit: one image, changed only where the prompt says, at its own size (Quality mode). Style: one image whose look the result borrows.',
      },
      maxInputImages: P_IMAGE_2_MAX_REFERENCES,
      imageInput: 'reference',
      maxPromptLength: 3000,
      note: 'Pruna AI. Text-to-image, an edit from up to 10 reference images, a precise edit of one image, or a style borrowed from one image; transparent cut-outs as PNG. Four modes: Cost, Speed, Quality and Max. List price at 1K is $0.003 Cost, $0.006 Speed, $0.008 Quality and $0.035 Max; 0.5K and 0.75K are text-to-image only.',
    },
  ];
}

/**
 * Nano Banana 3 on Runware, read 2026-12-09 from
 * https://runware.ai/docs/models/google-gemini-nano-banana-3 (and
 * https://runware.ai/models/google-gemini-nano-banana-3). AIR
 * `google:gemini-nano-banana@3`, `taskType: imageInference`, live since
 * 2026-12-08. Rates: 1K $0.0336, 2K $0.0504, 4K $0.113, 8K $0.34 per run,
 * plus $0.00168 per input image; a search query would add $0.014, and search
 * is not offered here. The page calls these a minimum: a run that produces
 * more tokens than the tier covers is billed per token, and the cost Runware
 * returns on the task replaces this estimate in the ledger.
 *
 * Sent: `width`/`height` from `RUNWARE_NANO_BANANA_3_DIMENSIONS`, the exact
 * pair for the chosen tier and ratio (never `resolution`, which cannot be
 * combined with them); 1–14 `inputs.referenceImages`; and `settings.background`
 * with `outputFormat: "PNG"` when it is transparent, because Runware's default
 * JPG cannot carry alpha and the page refuses transparent with JPG.
 *
 * Not offered: `seed` (the NB3 schema has none), `inputs.maskImage`,
 * `inputs.referenceVideos`, `settings.task` (upscale), SVG output,
 * `settings.webSearch` / `imageSearch`, `settings.thinkingLevel` (the vendor
 * default, medium, applies) and `settings.safetyTolerance`.
 */
function runwareNanoBanana3(): ProviderModel[] {
  return [
    {
      id: 'google:gemini-nano-banana@3',
      label: 'Nano Banana 3',
      fileCode: 'nano-banana-3',
      kind: 'image',
      modes: ['text', 'image'],
      price: '$0.0336 / image @ 1K · $0.0504 2K · $0.113 4K · $0.34 8K · +$0.00168 per input image',
      rate: {
        per: 'image',
        usdByResolution: { '1k': 0.0336, '2k': 0.0504, '4k': 0.113, '8k': 0.34 },
        inputImageUsd: 0.00168,
      },
      sizes: [
        { label: '1K', preset: '1k' },
        { label: '2K', preset: '2k' },
        { label: '4K', preset: '4k' },
        { label: '8K', preset: '8k' },
      ],
      backgrounds: [
        { label: 'Auto', value: 'auto' },
        { label: 'Opaque', value: 'opaque' },
        { label: 'Transparent', value: 'transparent' },
      ],
      maxInputImages: 14,
      imageInput: 'reference',
      note: 'Google’s newest image model. Text-to-image, or an edit from up to 14 reference images, at 1K, 2K, 4K or 8K. $0.0336 at 1K up to $0.34 at 8K, plus $0.00168 per input image. Transparent backgrounds are PNG.',
    },
  ];
}

const RUNWARE_MODELS: ProviderModel[] = [
  {
    id: 'runware:z-image@turbo',
    label: 'Z-Image Turbo',
    fileCode: 'z-image-turbo',
    kind: 'image',
    modes: ['text', 'image'],
    price: '~$0.003 / 1024²',
    maxInputImages: 1,
    imageInput: 'seed',
    note: 'Cheapest image model here — sub-second, photorealistic, good with text in-image.',
  },
  {
    // https://runware.ai/docs/models/bfl-flux-3-image-klein — read 2026-10-19.
    // AIR is `bfl:flux@3-image-klein`. 1024×1024 at the default 16 steps is $0.006.
    // referenceImages takes 1–4; text-to-image sends width and height instead.
    id: 'bfl:flux@3-image-klein',
    label: 'FLUX 3 Image Klein',
    fileCode: 'flux-3-image-klein',
    kind: 'image',
    modes: ['text', 'image'],
    price: '$0.006 / 1024²',
    maxInputImages: 4,
    imageInput: 'reference',
    note: 'Fast, cheap draft. Text-to-image, or an edit from up to 4 reference images.',
  },
  {
    // The model page quotes this AIR; the marketing pages' "bfl:flux@2-dev"
    // spelling is not what the API takes.
    id: 'runware:400@1',
    label: 'FLUX.2 [dev]',
    fileCode: 'flux-2-dev',
    kind: 'image',
    modes: ['text', 'image'],
    price: '$0.0077 / 1024²',
    maxInputImages: 4,
    imageInput: 'reference',
  },
  {
    id: 'runware:108@22',
    label: 'Qwen-Image-Edit-Plus',
    fileCode: 'qwen-image-edit-plus',
    kind: 'image',
    modes: ['image'],
    price: '$0.0166 / 1024²',
    maxInputImages: 3,
    imageInput: 'reference',
    note: 'Editing only — it needs at least one reference image.',
  },
  ...ideogram46(),
  // After the existing image models so nobody's first-run list is reordered.
  ...flux31Image(),
  ...runwareNanoBanana3(),
  // Newest image model, after the others so nobody's first-run list moves.
  ...pImage2(),
  // Newer still (Dec 21 reading), after P-Image-2 so nobody's first-run list moves.
  ...museImage2(),
  // Newest (Dec 31 reading), after Muse Image 2 for the same reason.
  ...qwenImage35(),
  {
    id: 'alibaba:wan@3.0',
    label: 'Wan 3.0',
    fileCode: 'wan-3_0',
    kind: 'video',
    modes: ['reference'],
    price: '$0.05 / s @ 480p · $0.10 @ 720p · $0.20 @ 1080p',
    rate: { usdByResolution: { '480p': 0.05, '720p': 0.10, '1080p': 0.20 }, per: 'second' },
    maxInputImages: 10,
    videoInputs: {
      reference: {
        field: 'referenceImages',
        maxImages: 10,
        clientMaxImages: 5,
        promptSyntax: 'image-index',
        // Runware documents `inputs.referenceImages` as "List of reference images
        // (UUID, URL, Data URI, or Base64)", so a mediaStorage UUID can stand in
        // for the bytes. Read 2026-12-08 from https://runware.ai/docs/models/alibaba-wan3-0.md
        // and https://runware.ai/docs/models-api/media-storage.md.
        mediaIds: true,
      },
    },
    duration: { type: 'range', min: 2, max: 30, default: 6 },
    sizes: [
      { label: '480p', preset: '480p' },
      { label: '720p', preset: '720p' },
      { label: '1080p', preset: '1080p' },
    ],
    note: 'Identity-only character and product views, with native audio.',
  },
  {
    id: 'lightricks:ltx@2.5-fast',
    label: 'LTX-2.5 Fast',
    fileCode: 'ltx-2_5-fast',
    kind: 'video',
    // frameImages takes two, and the vendor's rule for two is first and last.
    modes: ['text', 'image', 'frames'],
    price: '$0.09 / s @ 720p · $0.13 @ 1080p',
    rate: { usdByResolution: { '720p': 0.09, '1080p': 0.13 }, per: 'second' },
    maxInputImages: 2,
    durations: [6, 8, 10, 12, 14, 16, 18, 20],
    sizes: [
      { label: '720p · 16:9', width: 1280, height: 720 },
      { label: '720p · 9:16', width: 720, height: 1280 },
      { label: '1080p · 16:9', width: 1920, height: 1080 },
      { label: '1080p · 9:16', width: 1080, height: 1920 },
      { label: '2K · 16:9', width: 2560, height: 1440 },
      { label: '2K · 9:16', width: 1440, height: 2560 },
      { label: '4K · 16:9', width: 3840, height: 2160 },
      { label: '4K · 9:16', width: 2160, height: 3840 },
    ],
  },
  {
    // List prices, re-read 2026-11-03: https://runware.ai/docs/models/prunaai-p-video-edit
    // The page still shows 25% off ($0.0338/s standard, $0.0188/s draft) until
    // November 3. Those sale figures are applied at call time by
    // pVideoEditRates — baking them in here would keep the discount after a
    // Worker that loaded during the sale outlived it.
    id: P_VIDEO_EDIT_MODEL, label: 'P-Video-Edit', fileCode: 'p-video-edit',
    kind: 'video', modes: ['edit'],
    videoEdit: {
      sizes: [], maxImages: 4, maxSeconds: 15,
      rate: {per: 'second', usd: 0.045}, draftRate: {per: 'second', usd: 0.025},
      outputLabel: '848px', promptSyntax: 'image-index',
      note: 'Duration and aspect ratio follow the source. Output is 25 fps with fixed dimensions up to 848px on the long edge (848×480 landscape, 624×624 square). Draft is faster and lower quality.',
    },
  },
  {
    // Read 2026-09-09 from https://runware.ai/docs/models/bytedance-seedance-2-5.
    id: 'bytedance:seedance@2.5',
    label: 'Seedance 2.5',
    fileCode: 'seedance-2_5',
    kind: 'video',
    modes: ['text', 'image', 'frames', 'reference', 'edit'],
    // 1080p and the video-to-video rates were read 2026-10-12 from the same page.
    // Draft is a 480p preview (settings.draft), not a separate cheaper rate.
    draftPreview: true,
    videoEdit: { minSeconds: 4, maxSeconds: 30, sourceBounds: {minEdge: 300, maxEdge: 6000, minPixels: 407696, minRatio: 0.4, maxRatio: 2.5}, draftPreview: true, sizes: [{label: '720p', preset: '720p'}, {label: '480p', preset: '480p'}, {label: '1080p', preset: '1080p'}], rate: {per: 'second', usdByResolution: {'480p': 0.131, '720p': 0.295, '1080p': 0.734}}, maxImages: 5 },
    price: '$0.102 / s @ 480p \u00b7 $0.23 @ 720p \u00b7 $0.614 @ 1080p',
    rate: { usdByResolution: { '480p': 0.102, '720p': 0.23, '1080p': 0.614 }, per: 'second' },
    maxInputImages: 30,
    videoInputs: {
      image: { field: 'frameImages', maxImages: 1 },
      frames: { field: 'frameImages', maxImages: 2 },
      // The vendor takes 30 reference images. Videos and audio are referenceClips,
      // uploaded separately, so they do not ride along inside this data-URI cap.
      reference: {
        field: 'referenceImages',
        maxImages: 30,
        clientMaxImages: 5,
        promptSyntax: 'at-image-index',
        // Runware documents `inputs.referenceImages` as "List of reference images
        // (UUID, URL, Data URI, or Base64)", so a mediaStorage UUID can stand in
        // for the bytes. Read 2026-12-08 from https://runware.ai/docs/models/bytedance-seedance-2-5
        // and https://runware.ai/docs/models-api/media-storage.md.
        mediaIds: true,
      },
    },
    referenceClips: SEEDANCE_25_REFERENCE_CLIPS,
    // Any whole 4-30. The native 30-second clip in a single pass is the reason
    // to reach for this model, so the control is a range and not 2.0's stops.
    duration: { type: 'range', min: 4, max: 30, default: 5 },
    // The vendor's own dimension table, verbatim; anything outside it comes
    // back as "Unsupported width/height combination for this model
    // architecture". The 480p and 21:9 pairs are only approximately their
    // named ratio, which is why they are copied rather than computed.
    sizes: [
      { label: '480p \u00b7 16:9', width: 854, height: 480 },
      { label: '480p \u00b7 9:16', width: 480, height: 854 },
      { label: '480p \u00b7 1:1', width: 640, height: 640 },
      { label: '480p \u00b7 4:3', width: 752, height: 560 },
      { label: '480p \u00b7 3:4', width: 560, height: 752 },
      { label: '480p \u00b7 21:9', width: 992, height: 432 },
      { label: '720p \u00b7 16:9', width: 1280, height: 720 },
      { label: '720p \u00b7 9:16', width: 720, height: 1280 },
      { label: '720p \u00b7 1:1', width: 960, height: 960 },
      { label: '720p \u00b7 4:3', width: 1112, height: 834 },
      { label: '720p \u00b7 3:4', width: 834, height: 1112 },
      { label: '720p \u00b7 21:9', width: 1470, height: 630 },
      { label: '1080p \u00b7 16:9', width: 1920, height: 1080 },
      { label: '1080p \u00b7 9:16', width: 1080, height: 1920 },
      { label: '1080p \u00b7 1:1', width: 1440, height: 1440 },
      { label: '1080p \u00b7 4:3', width: 1664, height: 1248 },
      { label: '1080p \u00b7 3:4', width: 1248, height: 1664 },
      { label: '1080p \u00b7 21:9', width: 2206, height: 946 },
    ],
    note: 'Up to 30 seconds in one pass, with native audio. Address images as @Image1, videos as @Video1, and audio as @Audio1. Frame images cannot be combined with reference video. Draft is a 480p preview you can finalize at 1080p; finalize does not send the clips again.',
  },
  {
    // Read 2026-11-19 from https://runware.ai/docs/models/bytedance-seedance-2-5-flash
    // (released on Runware 2026-11-15). Seedance 2.5 with a 720p ceiling, 10
    // reference images instead of 30, 5 reference videos and 5 audio clips
    // instead of 10, and no draft: the page has no settings.draft and no
    // inputs.draftId, so draftPreview stays off and finalize never sees this id.
    // Text/Image to Video is $0.0678 at 480p and $0.152 at 720p; Video-to-Video
    // is $0.0833 and $0.187. No sale is shown on the page.
    // "When inputs.frameImages or inputs.video is provided, width/height cannot
    // be used", so frame runs send the resolution tier (tierWithInputs).
    id: 'bytedance:seedance@2.5-flash',
    label: 'Seedance 2.5 Flash',
    fileCode: 'seedance-2_5-flash',
    kind: 'video',
    modes: ['text', 'image', 'frames', 'reference', 'edit'],
    videoEdit: { minSeconds: 4, maxSeconds: 30, sourceBounds: {minEdge: 300, maxEdge: 6000, minPixels: 407696, minRatio: 0.4, maxRatio: 2.5}, sizes: [{label: '720p', preset: '720p'}, {label: '480p', preset: '480p'}], rate: {per: 'second', usdByResolution: {'480p': 0.0833, '720p': 0.187}}, maxImages: 5 },
    price: '$0.0678 / s @ 480p · $0.152 @ 720p',
    rate: { usdByResolution: { '480p': 0.0678, '720p': 0.152 }, per: 'second' },
    maxInputImages: 10,
    videoInputs: {
      image: { field: 'frameImages', maxImages: 1 },
      frames: { field: 'frameImages', maxImages: 2 },
      reference: {
        field: 'referenceImages',
        maxImages: 10,
        clientMaxImages: 5,
        promptSyntax: 'at-image-index',
        // Runware documents `inputs.referenceImages` as "List of reference images
        // (UUID, URL, Data URI, or Base64)", so a mediaStorage UUID can stand in
        // for the bytes. Read 2026-12-08 from https://runware.ai/docs/models/bytedance-seedance-2-5-flash
        // and https://runware.ai/docs/models-api/media-storage.md.
        mediaIds: true,
      },
    },
    referenceClips: SEEDANCE_25_FLASH_REFERENCE_CLIPS,
    tierWithInputs: 'frames',
    duration: { type: 'range', min: 4, max: 30, default: 5 },
    // The vendor's dimension table, verbatim. Same pairs as Seedance 2.5's
    // first two tiers; there is no 1080p row.
    sizes: [
      { label: '480p · 16:9', width: 854, height: 480 },
      { label: '480p · 9:16', width: 480, height: 854 },
      { label: '480p · 1:1', width: 640, height: 640 },
      { label: '480p · 4:3', width: 752, height: 560 },
      { label: '480p · 3:4', width: 560, height: 752 },
      { label: '480p · 21:9', width: 992, height: 432 },
      { label: '720p · 16:9', width: 1280, height: 720 },
      { label: '720p · 9:16', width: 720, height: 1280 },
      { label: '720p · 1:1', width: 960, height: 960 },
      { label: '720p · 4:3', width: 1112, height: 834 },
      { label: '720p · 3:4', width: 834, height: 1112 },
      { label: '720p · 21:9', width: 1470, height: 630 },
    ],
    note: 'The lower-cost Seedance 2.5: up to 30 seconds with native audio, at 480p or 720p. Up to 10 reference images, 5 videos and 5 audio clips, cited as @Image1, @Video1 and @Audio1. With a first frame the clip keeps that image’s shape. No draft preview.',
  },
  // Beside Seedance 2.5 and 2.5 Flash, their predecessors here. Not first
  // among the video models, so nobody's first-run list moves.
  ...seedance26(),
  {
    // Read 2026-11-19 from https://runware.ai/docs/models/heygen-video-1-0.
    // These are LIST prices. The page shows "50% OFF until November 30, 2026";
    // that sale is applied at call time by withModelSale (model-promotions.ts).
    // Baking it in here would keep the discount after a Worker that loaded
    // during the sale outlived it.
    //
    // From text or an image, per second: $0.02 at 480p, $0.036 at 768p, $0.10
    // at 1080p and at 2K. From references: $0.07, $0.10, $0.18, $0.18, plus
    // $0.04 for each reference image after the first two.
    //
    // Reference video is not offered: each second of it is billed on top of
    // the output at the reference rate, and this estimate has no input length.
    // Reference audio is not offered either: it needs an image or a video with
    // it, and the page publishes a 32 MB cap and no length bounds for the clip
    // limits this app checks before a job is reserved. That leaves reference
    // images, 9 of the vendor's 12 references.
    //
    // frameImages cannot be sent with width/height, and the reference example
    // sends `resolution`, so any run with input media sends the tier and the
    // input sets the shape (tierWithInputs). Text sends the pixel pair.
    // Audio is always generated; the page has no audio switch.
    id: 'heygen:video@1.0',
    label: 'HeyGen Video 1.0',
    fileCode: 'heygen-video-1_0',
    kind: 'video',
    modes: ['text', 'image', 'reference'],
    price: '$0.02 / s @ 480p · $0.036 @ 768p · $0.10 @ 1080p and 2K',
    rate: { usdByResolution: { '480p': 0.02, '768p': 0.036, '1080p': 0.10, '2K': 0.10 }, per: 'second' },
    referenceRate: {
      usdByResolution: { '480p': 0.07, '768p': 0.10, '1080p': 0.18, '2K': 0.18 },
      per: 'second',
      extraInputImageUsd: 0.04,
      includedInputImages: 2,
    },
    maxInputImages: 9,
    videoInputs: {
      image: { field: 'frameImages', maxImages: 1 },
      // Runware documents `inputs.referenceImages` as "List of reference images
      // (UUID, URL, Data URI, or Base64)", so a mediaStorage UUID can stand in
      // for the bytes. Read 2026-12-08 from https://runware.ai/docs/models/heygen-video-1-0
      // and https://runware.ai/docs/models-api/media-storage.md.
      reference: { field: 'referenceImages', maxImages: 9, clientMaxImages: 5, mediaIds: true },
    },
    tierWithInputs: 'media',
    // 5–30 from text or a first frame. "When inputs.referenceImages … is
    // provided, duration must be at most 15."
    duration: { type: 'range', min: 5, max: 30, default: 5 },
    maxSecondsByMode: { reference: 15 },
    // The vendor's dimension table, verbatim. 1080p and 2K publish 16:9 and
    // 9:16 only, and most pairs are only approximately their named ratio.
    sizes: [
      { label: '480p · 16:9', width: 832, height: 480 },
      { label: '480p · 9:16', width: 480, height: 832 },
      { label: '480p · 1:1', width: 480, height: 480 },
      { label: '480p · 4:3', width: 640, height: 480 },
      { label: '480p · 3:4', width: 480, height: 640 },
      { label: '480p · 21:9', width: 960, height: 416 },
      { label: '768p · 16:9', width: 1344, height: 768 },
      { label: '768p · 9:16', width: 768, height: 1344 },
      { label: '768p · 1:1', width: 768, height: 768 },
      { label: '768p · 4:3', width: 1024, height: 768 },
      { label: '768p · 3:4', width: 768, height: 1024 },
      { label: '768p · 21:9', width: 1536, height: 672 },
      { label: '1080p · 16:9', width: 1890, height: 1080 },
      { label: '1080p · 9:16', width: 1080, height: 1890 },
      { label: '2K · 16:9', width: 2856, height: 1632 },
      { label: '2K · 9:16', width: 1632, height: 2856 },
    ],
    note: 'Video with dialogue, ambience and sound effects generated in the same pass. 5–30 seconds from text or a first frame; up to 15 seconds from reference images. With an image or references, the output keeps the input’s shape and only the resolution tier is sent. References cost more: $0.07 / s at 480p, $0.10 at 768p, $0.18 at 1080p and 2K, plus $0.04 for each image after the first two. Reference video and audio are not offered here.',
  },
  {
    id: 'bytedance:seedance@2.0-mini',
    label: 'Seedance 2.0 Mini',
    fileCode: 'seedance-2_0-mini',
    kind: 'video',
    modes: ['text', 'image', 'frames'],
    price: '$0.036 / s @ 480p · $0.081 / s @ 720p',
    rate: { usdByResolution: { '480p': 0.036, '720p': 0.081 }, per: 'second' },
    maxInputImages: 2,
    durations: [4, 5, 6, 8, 10, 15],
    sizes: [
      { label: '480p · 16:9', width: 864, height: 496 },
      { label: '480p · 9:16', width: 496, height: 864 },
      { label: '480p · 1:1', width: 640, height: 640 },
      { label: '480p · 3:4', width: 560, height: 752 },
      { label: '720p · 16:9', width: 1280, height: 720 },
      { label: '720p · 9:16', width: 720, height: 1280 },
      { label: '720p · 1:1', width: 960, height: 960 },
      { label: '720p · 3:4', width: 834, height: 1112 },
      { label: '720p · 21:9', width: 1470, height: 630 },
    ],
  },
  {
    id: 'pixverse:1@5-fast',
    label: 'PixVerse V5 Fast',
    fileCode: 'pixverse-v5-fast',
    kind: 'video',
    // One frame image only, so no first-and-last here.
    modes: ['text', 'image'],
    price: '$0.094 / 5s @ 360p · $0.248 / 5s @ 1080p',
    maxInputImages: 1,
    // The vendor lists exactly two lengths.
    durations: [5, 8],
    sizes: [
      { label: '540p · 16:9', width: 960, height: 540 },
      { label: '540p · 9:16', width: 540, height: 960 },
      { label: '720p · 16:9', width: 1280, height: 720 },
      { label: '720p · 9:16', width: 720, height: 1280 },
      { label: '720p · 1:1', width: 720, height: 720 },
      { label: '720p · 3:4', width: 720, height: 960 },
      { label: '1080p · 16:9', width: 1920, height: 1080 },
      { label: '1080p · 9:16', width: 1080, height: 1920 },
    ],
  },
  // Beside V5 Fast, its predecessor here. Not first among the video models,
  // so nobody's first-run list moves.
  ...pixverseV7(),
  {
    id: 'alibaba:wan@2.6-flash',
    label: 'Wan 2.6 Flash',
    fileCode: 'wan-2_6-flash',
    kind: 'video',
    modes: ['image'],
    price: '$0.025 / s @ 720p',
    rate: { usdByResolution: { '720p': 0.025 }, per: 'second' },
    // Runware's changelog entry of 2026-12-02 ("HappyHorse-1.0, Wan2.5, Wan2.6
    // and Wan2.7 deprecated", https://runware.ai/docs/changelog/models) lists
    // this model: "Removal on February 28, 2027 at 16:00 UTC", migrate to Wan 3.0
    // (`alibaba:wan@3.0`). The badge says Feb 28, the UTC date of that instant
    // (Mar 1 00:00 UTC+8 is 13:00 on Feb 28 in São Paulo). It stays
    // runnable until then; `hideRetiredModels` drops it from the list after.
    retirement: { at: Date.parse('2027-02-28T16:00:00Z'), label: 'Feb 28', replacedBy: 'alibaba:wan@3.0' },
    maxInputImages: 1,
    // Documented as a 2–15s range; these are the useful stops inside it.
    durations: [4, 5, 6, 8, 10, 15],
    sizes: [
      { label: '720p · 16:9', width: 1280, height: 720 },
      { label: '720p · 9:16', width: 720, height: 1280 },
      { label: '720p · 1:1', width: 960, height: 960 },
      { label: '1080p · 16:9', width: 1920, height: 1080 },
      { label: '1080p · 9:16', width: 1080, height: 1920 },
      { label: '1080p · 1:1', width: 1440, height: 1440 },
    ],
    note: 'Image-to-video only. Cheapest video option here. Runware removes it on Feb 28, 2027 (16:00 UTC); Wan 3.0 is the replacement.',
  },
  {
    // Read 2026-10-01 from https://runware.ai/docs/models/google-veo-3-1-lite.
    // Pricing on that page: 720p without audio $0.03, with audio $0.05;
    // 1080p without audio $0.05, with audio $0.08. The silent table is what
    // a run estimates while Generate audio is off. Capacity is limited.
    id: 'google:veo@3.1-lite',
    label: 'Veo 3.1 Lite',
    fileCode: 'veo-3_1-lite',
    kind: 'video',
    modes: ['text', 'image', 'frames'],
    price: '$0.03 / s silent · $0.05 / s with audio @ 720p · $0.05 / s silent · $0.08 / s with audio @ 1080p',
    rate: {
      per: 'second',
      usdByResolution: { '720p': 0.03, '1080p': 0.05 },
      audioUsdByResolution: { '720p': 0.05, '1080p': 0.08 },
    },
    maxInputImages: 2,
    videoInputs: {
      image: { field: 'frameImages', maxImages: 1 },
      frames: { field: 'frameImages', maxImages: 2 },
    },
    durations: [4, 6, 8],
    // The vendor's dimension table. Two frame images must be sent as
    // `resolution` instead of width/height; the adapter makes that switch.
    sizes: [
      { label: '720p · 16:9', width: 1280, height: 720 },
      { label: '720p · 9:16', width: 720, height: 1280 },
      { label: '1080p · 16:9', width: 1920, height: 1080 },
      { label: '1080p · 9:16', width: 1080, height: 1920 },
    ],
    supportsAudio: true,
    aspectRatios: ['16:9', '9:16'],
    note: 'Optional audio. Silent is $0.03/s at 720p and $0.05/s at 1080p; with audio those are $0.05/s and $0.08/s. Capacity for this model is limited.',
  },
  {
    // Read 2026-10-16 from https://runware.ai/docs/models/runway-aleph-2-0
    // and the editing guide. $0.28 per second, flat. Examples cost $1.70 with
    // no duration, which is not a second rate and not a minimum. No minimumUsd.
    id: 'runway:aleph@2.0',
    label: 'Runway Aleph 2.0',
    fileCode: 'aleph-2_0',
    kind: 'video',
    modes: ['edit'],
    price: '$0.28 / s',
    videoEdit: {
      sizes: [],
      rate: { per: 'second', usd: 0.28 },
      maxImages: 5,
      minSeconds: 2,
      maxSeconds: 30,
      maxBytes: 32_000_000,
      minPromptLength: 1,
      maxPromptLength: 1000,
      requireMeasurement: true,
      measureForPrice: true,
      transport: 'frame-anchors',
      plainReferences: true,
      outputLabel: '1080p',
      sourceBounds: { maxEdge: 1920 },
      references: { images: { max: 5, wire: 'images' } },
      frameAnchors: {
        frames: ['first', 'last', '0', '-1'],
        timestamp: { min: 0, max: 30, step: 0.01 },
      },
      // The pin string is one control so the allow-list and the agent schema
      // share it. The tray draws a pin per image; Model controls skip `tray`.
      controls: [{
        key: 'frameAnchors',
        label: 'Frame anchors',
        kind: 'text',
        surface: 'tray',
        description: 'Optional. One token per reference image, comma-separated: auto, first, last, 0, -1, or t:seconds. Omit it and the model places the images.',
      }],
      note: 'Edits a 2–30 s source up to 1080p and 32 MB. The prompt is at most 1000 characters. Up to 5 reference images, each left automatic or pinned to the first frame, the last frame, frame 0, frame −1, or a timestamp. Output keeps the source shape. $0.28 per second.',
    },
  },
  {
    id: 'klingai:kling@o1',
    label: 'Kling VIDEO O1 Pro',
    fileCode: 'kling-o1',
    kind: 'video',
    modes: ['edit'],
    price: 'price unknown',
    videoEdit: KLING_O1_EDIT,
  },
  {
    id: 'klingai:kling@o1-standard',
    label: 'Kling VIDEO O1 Standard',
    fileCode: 'kling-o1-standard',
    kind: 'video',
    modes: ['edit'],
    price: 'price unknown',
    videoEdit: KLING_O1_EDIT,
  },
  {
    // Read 2026-10-16 from https://runware.ai/docs/models/klingai-video-3-0-omni-4k.
    // Source video: 700–4553 px, aspect 1:2.5–2:1, area up to 8.29 MP
    // (3840×2160 is 8,294,400), duration 3–15.5 s. $0.42 per second, flat.
    // The video-edit example sends resolution "4k" and no duration.
    // referenceImages is at most 4 with a video. Element bundles are a separate
    // input and are not offered here.
    // Elements for characters, re-read 2026-12-08 (.md of the page above):
    // `inputs.elements` exists (id, description, frontalImage, images 1–3,
    // `<<<element_1>>>`), but the page sets no rule and shows no example for
    // elements on a `video` edit, the only Mode this entry offers. Left off.
    id: 'klingai:kling-video@o3-4k',
    label: 'Kling VIDEO 3.0 Omni 4K',
    fileCode: 'kling-o3-4k',
    kind: 'video',
    modes: ['edit'],
    price: '$0.42 / s',
    videoEdit: {
      sizes: [],
      rate: { per: 'second', usd: 0.42 },
      maxImages: 4,
      minSeconds: 3,
      maxSeconds: 15.5,
      minPromptLength: 2,
      maxPromptLength: 2500,
      requireMeasurement: true,
      measureForPrice: true,
      transport: 'kling-reference',
      controls: [{
        key: 'keepOriginalSound',
        label: 'Keep original sound',
        kind: 'boolean',
        defaultValue: true,
        description: 'Maintain the original sound from the source video.',
      }],
      outputResolution: '4k',
      plainReferences: true,
      outputLabel: '4K',
      sourceBounds: { minEdge: 700, maxEdge: 4553, maxPixels: 8_294_400, minRatio: 0.4, maxRatio: 2 },
      note: 'Edits a 3–15.5 s source. Each edge is 700–4553 px, the aspect is between 1:2.5 and 2:1, and the frame is at most 8.29 MP. Up to 4 reference images. Output is the 4K preset. Keep original sound is sent with the clip. $0.42 per second. Element bundles are not offered.',
    },
  },
  {
    // Read 2026-11-09 from https://runware.ai/docs/models/klingai-video-4-0-flash
    // (released 2026-11-04, confirmed in https://runware.ai/docs/changelog).
    // These are list prices: $0.094/s without video input and $0.126/s with it.
    // The sale that ends Nov 10 is applied at call time by withKling4FlashSale,
    // which withModelSale (model-promotions.ts) calls for every price surface.
    // Reference video is not offered: it moves a reference run onto the
    // video-input rate, and this entry prices that mode from images alone.
    // The vendor allows 10 referenceImages; edit stays at the 4 every other
    // Kling edit here sends. Elements and voices are not offered.
    // Elements for characters, re-read 2026-12-08 from
    // https://runware.ai/docs/models/klingai-video-4-0-flash.md: `inputs.elements`
    // (1–7; `id` 1–20 chars required, `description` 1–100, `frontalImage` plus
    // `images` 1–3; prompt `<<<element_1>>>` "in order of appearance") is
    // documented, but left off: `id` "create[s] a new element or reference[s]
    // a previously created one" with no stated scope or lifetime, so a reused
    // id could bring back another face; "order of appearance" does not say
    // array or prompt order; and element images list no accepted formats
    // (referenceImages say UUID, URL, Data URI or Base64). See NOTES (Phase 2).
    // Prompt limit is E/26000 + N/11000 <= 1, so 11,000 fits every language.
    id: 'klingai:kling-video@4.0-flash',
    label: 'Kling VIDEO 4.0 Flash',
    fileCode: 'kling-4_0-flash',
    kind: 'video',
    modes: ['text', 'image', 'reference', 'edit'],
    price: '$0.094 / s',
    rate: { per: 'second', usd: 0.094 },
    maxInputImages: 10,
    maxPromptLength: 11_000,
    videoInputs: {
      image: { field: 'frameImages', maxImages: 1 },
      // Runware documents `inputs.referenceImages` as "List of reference images
      // (UUID, URL, Data URI, or Base64)", so a mediaStorage UUID can stand in
      // for the bytes. Read 2026-12-08 from https://runware.ai/docs/models/klingai-video-4-0-flash
      // and https://runware.ai/docs/models-api/media-storage.md.
      // Shot chaining tier 2 (`combinesWithFrames`), read 2026-12-08 from
      // https://runware.ai/docs/models/klingai-video-4-0-flash.md: unlike the
      // Seedance 2.5, Seedance 2.5 Flash, Wan 3.0 and HeyGen pages (each says
      // "`frameImages` cannot be used with `referenceImages`"), this page lists
      // no such dependency, gives one budget for both ("Files (total): up to 10
      // across frameImages, referenceImages") and one numbering ("Images are
      // numbered across `frameImages` then `referenceImages`"). `frameImages`
      // here is the first frame only ("This model only supports the first
      // frame"). No example request sends both; see NOTES (Phase 2, session 3).
      reference: { field: 'referenceImages', maxImages: 10, clientMaxImages: 5, promptSyntax: 'triple-angle', mediaIds: true, combinesWithFrames: true },
    },
    duration: { type: 'range', min: 3, max: 20, default: 10 },
    sizes: [
      { label: '720p · 16:9', width: 1280, height: 720 },
      { label: '720p · 9:16', width: 720, height: 1280 },
      { label: '720p · 1:1', width: 960, height: 960 },
      { label: '720p · 21:9', width: 1464, height: 628 },
    ],
    note: 'Fast 720p Kling with audio from the prompt, in 3–20 second clips. Uses one opening frame or up to 5 reference images here. List price is $0.094 per second.',
    videoEdit: {
      sizes: [],
      rate: { per: 'second', usd: 0.126 },
      maxImages: 4,
      minSeconds: 3,
      maxSeconds: 20,
      maxPromptLength: 11_000,
      requireMeasurement: true,
      measureForPrice: true,
      transport: 'kling-preserve-audio',
      controls: [{
        key: 'keepOriginalSound',
        label: 'Keep original sound',
        kind: 'boolean',
        defaultValue: true,
        description: 'Keep the audio of the source video instead of generating new audio.',
      }],
      promptSyntax: 'triple-angle',
      namesSource: true,
      outputLabel: '720p',
      sourceBounds: { minEdge: 700, maxEdge: 4553, maxPixels: 8_294_400, minRatio: 0.4, maxRatio: 2.5 },
      note: 'Edits a 3–20 s source at 24–60 fps. Each edge is 700–4553 px, the aspect is between 1:2.5 and 2.5:1, and the frame is at most 8.29 MP. Up to 4 reference images. Output is 720p. List price is $0.126 per second.',
    },
  },
  // Newest video model, after the others so nobody's first-run list moves.
  ...flux31Video(),
  // Newer still, after FLUX 3.1 Video for the same reason.
  ...ltx23Pro(),
  // Newest (Dec 31 reading), last so nobody's first-run list moves.
  ...viduQ4(),
];

/**
 * Seedance 2.0's Mini and Fast tiers are one model behind three endpoints each —
 * Atlas gives every mode its own id — so the controls they share are written
 * once and a tier supplies only its ids and its rate. Read on 2026-09-05 from
 * `https://www.atlascloud.ai/models/bytedance/seedance-2.0-{tier}/{mode}/llms.txt`,
 * the per-model reference Atlas publishes for agents.
 *
 * Neither tier has a native 1080p: above 720p they list only the upscaled `-SR`
 * sizes, and `4k` belongs to the full Seedance 2.0 model alone.
 */
function seedance20Tier(tier: 'mini' | 'fast'): ProviderModel[] {
  // Resolution-specific Atlas prices, read 2026-09-07:
  // https://www.atlascloud.ai/models/explore/seedance-2-lowest-price
  // The endpoint llms.txt quotes only the starting rate. Fast's published
  // 1080p price does not explicitly identify the API's 1080p-SR option;
  // leave that and unlisted 1440p-SR prices unknown rather than infer them.
  const usdByResolution: Record<string, number> = tier === 'mini'
    ? { '480p': 0.0113, '720p': 0.0242, '1080p-SR': 0.0435 }
    : { '480p': 0.027, '720p': 0.0581 };
  const shared = {
    label: `Seedance 2.0 ${tier === 'mini' ? 'Mini' : 'Fast'}`,
    kind: 'video' as const,
    price: Object.entries(usdByResolution)
      .map(([resolution, usd]) => `$${usd} / s @ ${resolution}`)
      .join(' · ') + ' · other sizes: price unknown',
    rate: { usdByResolution, per: 'second' as const },
    // Documented as any whole 4–15; these are the stops worth offering.
    durations: [4, 5, 6, 8, 10, 12, 15],
    sizes: [
      { label: '480p', preset: '480p' },
      { label: '720p', preset: '720p' },
      { label: '1080p (upscaled)', preset: '1080p-SR' },
      { label: '1440p (upscaled)', preset: '1440p-SR' },
    ],
  };

  return [
    {
      ...shared,
      id: `bytedance/seedance-2.0-${tier}/text-to-video`,
      fileCode: `seedance-2_0-${tier}-t2v`,
      modes: ['text'],
    },
    {
      ...shared,
      id: `bytedance/seedance-2.0-${tier}/image-to-video`,
      fileCode: `seedance-2_0-${tier}-i2v`,
      // `last_image` is optional, so one still opens the clip and two bookend it.
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
    },
    {
      ...shared,
      id: `bytedance/seedance-2.0-${tier}/reference-to-video`,
      fileCode: `seedance-2_0-${tier}-r2v`,
      modes: ['reference'],
      maxInputImages: 9,
      videoInputs: {
        reference: {
          field: 'referenceImages',
          maxImages: 9,
          clientMaxImages: 5,
          promptSyntax: 'image-index',
        },
      },
      referenceClips: SEEDANCE_20_REFERENCE_CLIPS,
      note: 'Up to 9 images, 3 videos and 3 audio clips. Address them as Image 1, Video 1 and Audio 1. Audio needs an image or a video with it. Videos and audio together stay within 15 seconds each.',
    },
  ];
}

/**
 * Seedance 2.5, read 2026-09-09 from
 * `https://www.atlascloud.ai/models/bytedance/seedance-2.5/{mode}/llms.txt`.
 * Same three-endpoint shape as the 2.0 tiers, so it is written the same way.
 *
 * The references are cited with `@Image1` here, not 2.0's `Image 1` \u2014 the
 * model reads the tag, so the wrong syntax silently ignores the reference
 * instead of failing.
 *
 * **These are LIST prices, by resolution, and they are the calculator's.**
 * The page quoted one flat $0.134 / s on 2026-09-09, and until 2026-12-08 that
 * was the rate here. Atlas's quote endpoint (`POST /api/v1/model/calculate`)
 * does not price it flat: it meters tokens (`estimate_reason:
 * settles_on_usage`), and its `origin_price` for a 5-second clip, read
 * 2026-12-08, is $0.1761/s at 480p, $0.3811 at 720p, $0.9433 at 1080p,
 * $1.1148 at 1440p (upscaled) and $2.6926 at 4K (upscaled). The per-second
 * figure drifts a little with length (720p: $0.3811/s at 5 s, $0.3795 at
 * 10 s, $0.3790 at 30 s); 5 s is the default and the dearest, so an estimate
 * never understates the quote. Every offered size has a rate, so none records
 * as unpriced.
 *
 * Atlas's "$1M AI Giveback" sale (through Dec 31, 2026) is applied at call
 * time by `withModelSale` in `model-promotions.ts`, never stored here.
 */
function seedance25(): ProviderModel[] {
  // The API also publishes `-sr`/`-esr` upscales of each native tier. Only the
  // two that reach a size the native tiers cannot are offered; `1080p-esr &
  // 60fps` is left out because it changes the frame rate as well as the size,
  // and this control names sizes only.
  const shared = {
    label: 'Seedance 2.5',
    kind: 'video' as const,
    price: '$0.1761 / s @ 480p · $0.3811 @ 720p · $0.9433 @ 1080p · $1.1148 @ 1440p upscaled · $2.6926 @ 4K upscaled',
    rate: {
      usdByResolution: { '480p': 0.1761, '720p': 0.3811, '1080p': 0.9433, '1440p-sr': 1.1148, '4k-esr': 2.6926 },
      per: 'second' as const,
    },
    // Documented as any whole 4\u201330, or -1 to let the model choose. A range,
    // not 2.0's stops: the single-pass 30-second clip is the point of 2.5.
    duration: { type: 'range' as const, min: 4, max: 30, default: 5 },
    sizes: [
      { label: '480p', preset: '480p' },
      { label: '720p', preset: '720p' },
      { label: '1080p', preset: '1080p' },
      { label: '1440p (upscaled)', preset: '1440p-sr' },
      { label: '4K (upscaled)', preset: '4k-esr' },
    ],
  };
  // The endpoint also documents `adaptive`, which is what the model does when
  // no ratio is sent. It is not offered because declaring `aspectRatios` makes
  // the field always sent, and `adaptive` is not a ratio the account Worker's
  // validator accepts \u2014 so it would pass in the browser and fail in a
  // background job.
  const aspectRatios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
  const pricing = 'List price is the quote from Atlas’s calculator, which meters tokens: about $0.1761 / s at 480p, $0.3811 at 720p and $0.9433 at 1080p, $1.1148 at 1440p and $2.6926 at 4K (both upscaled).';

  return [
    {
      ...shared,
      id: 'bytedance/seedance-2.5/text-to-video',
      fileCode: 'seedance-2_5-t2v',
      modes: ['text'],
      aspectRatios,
      note: pricing,
    },
    {
      ...shared,
      id: 'bytedance/seedance-2.5/image-to-video',
      fileCode: 'seedance-2_5-i2v',
      // `last_image` is optional, so one still opens the clip and two bookend it.
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
      // No `aspectRatios` here on purpose: this endpoint lists `adaptive` as
      // the only value, because the shape comes from the frame you supply.
      note: pricing,
    },
    {
      ...shared,
      id: 'bytedance/seedance-2.5/reference-to-video',
      fileCode: 'seedance-2_5-r2v',
      modes: ['reference'],
      maxInputImages: 30,
      aspectRatios,
      videoInputs: {
        reference: {
          field: 'referenceImages',
          maxImages: 30,
          clientMaxImages: 5,
          promptSyntax: 'at-image-index',
        },
      },
      referenceClips: ATLAS_SEEDANCE_25_REFERENCE_CLIPS,
      note: `Up to 30 images, 10 videos and 10 audio clips, cited as @Image1, @Video1 and @Audio1. Audio can be used on its own. Native audio. ${pricing}`,
    },
  ];
}

/**
 * Nano Banana 3 on Atlas, added 2026-12-15 (it was "Coming Soon" on
 * 2026-12-09, when NB3 went in on the other five providers). Read that day
 * from https://www.atlascloud.ai/models/google/nano-banana-3/{text-to-image,edit},
 * their schemas at static.atlascloud.ai/model/schema/google-nano-banana-3-
 * {text-to-image,edit}.json, the public catalog at
 * `https://api.atlascloud.ai/api/v1/models`, and Atlas's read-only quote
 * endpoint (`POST https://api.atlascloud.ai/api/v1/model/calculate`).
 *
 * - **Two routes, never a default.** `google/nano-banana-3/text-to-image`
 *   (Text) and `google/nano-banana-3/edit` (Image: `reference_images`, 1–14,
 *   at least one). The wire is in `atlas.ts` (`isAtlasNanoBanana3`).
 * - **LIST prices: the calculator's `origin_price`** (`estimate_reason:
 *   settles_on_usage`, thinking at its default), per image: 1K $0.049, 2K
 *   $0.065, 4K $0.128, 8K $0.355. The edit adds $0.00168 for every input
 *   image, the first included (one reference at 1K quotes $0.05068, three
 *   $0.05404). Thinking moves the 1K quote (minimal $0.0415, default and
 *   medium $0.049, high $0.0565); this app never sends `thinking_level`, so
 *   the vendor default applies and the default quote is the rate.
 * - **Atlas's Giveback takes 50% off all of it** through Dec 31 (calculator
 *   `discount: "50"`: $0.0245 / $0.0325 / $0.064 / $0.1775 and $0.00084 per
 *   input image). That is a dated window in `model-promotions.ts`, applied at
 *   call time by `withModelSale`, never stored here.
 * - **Not the rate:** llms.txt's "$0.0245 per image" (the 1K sale price) and
 *   the catalog API's actual $0.017 / origin $0.034 per image. Neither is
 *   what the calculator quotes at any tier.
 * - Sizes: the studio's `1K`/`2K`/`4K`/`8K` labels on the API's lowercase
 *   presets, `1k` first because it is the vendor default and what an absent
 *   or unknown choice resolves to. 4K and 8K are upscaled by Atlas and slower.
 * - Ratios: the schema's enum is `auto` plus 14 ratios (to 8:1 and 1:8); every
 *   shape the studio's Shape chip offers is in it, and no pixel pair is
 *   published, so the size control names no pixels (`atlasDimensionTable`).
 * - Background: Auto / Opaque / Transparent, as on Runware's NB3. Transparent
 *   is an RGBA PNG at Atlas without an `output_format` field.
 *
 * Not offered: `google/nano-banana-3/reference-to-image`. It quotes exactly
 * as `/edit` and is in the same sale, but its extra inputs
 * (`video_clips`, `reference_documents`) cannot be sent from this app and
 * `/edit` already covers images at the same price, so it is left out (and has
 * no promotion window: a window for an absent model would be dead code). Also
 * not offered: `/upscale`, `/segmentation`, `/dense-perception`,
 * `/layer-decomposition`, `/svg-layering`, and on these two routes
 * `mask_image`, `enable_web_search`, `enable_image_search`, `thinking_level`
 * and `media_resolution`.
 *
 * For comparison (spec 2026-12-15), per image at 1K / 2K / 4K / 8K: Kie
 * $0.02 / $0.03 / $0.045 / $0.09 (`KIE_IMAGE_CREDITS`), Comet $0.02688 /
 * $0.04032 / $0.09072 / $0.27216 (image output only, a floor), Runware $0.0336
 * / $0.0504 / $0.113 / $0.34 + $0.00168 per input. Atlas's list is the dearest
 * of these at every tier; its Giveback price is under Runware's everywhere and
 * under Comet's (barely at 1K), and Kie's stays cheaper still. Nothing here
 * ranks on that: routing and defaults are unchanged.
 */
export const ATLAS_NANO_BANANA_3_LIST_USD = { '1k': 0.049, '2k': 0.065, '4k': 0.128, '8k': 0.355, inputImage: 0.00168 } as const;

function atlasNanoBanana3(): ProviderModel[] {
  const { inputImage, ...usdByResolution } = ATLAS_NANO_BANANA_3_LIST_USD;
  const tiers = '$0.049 / image @ 1K · $0.065 @ 2K · $0.128 @ 4K · $0.355 @ 8K';
  const shared = {
    kind: 'image' as const,
    sizes: ['1K', '2K', '4K', '8K'].map((label) => ({ label, preset: label.toLowerCase() })),
    backgrounds: [
      { label: 'Auto', value: 'auto' as const },
      { label: 'Opaque', value: 'opaque' as const },
      { label: 'Transparent', value: 'transparent' as const },
    ],
  };
  const pricing = 'List price $0.049 at 1K, $0.065 at 2K, $0.128 at 4K and $0.355 at 8K (4K and 8K are upscaled, and slower).';
  return [
    {
      ...shared,
      id: 'google/nano-banana-3/text-to-image',
      label: 'Nano Banana 3',
      fileCode: 'nano-banana-3-t2i',
      modes: ['text'],
      price: tiers,
      rate: { usdByResolution, per: 'image' },
      note: `Google’s newest image model, at 1K, 2K, 4K or 8K. ${pricing} Transparent backgrounds are PNG.`,
    },
    {
      ...shared,
      id: 'google/nano-banana-3/edit',
      label: 'Nano Banana 3 Edit',
      fileCode: 'nano-banana-3-edit',
      modes: ['image'],
      price: `${tiers} + $0.00168 / input image`,
      rate: { usdByResolution, per: 'image', inputImageUsd: inputImage },
      maxInputImages: 14,
      note: `Editing only — it needs at least one reference. Up to 14, each $0.00168, the first included. ${pricing}`,
    },
  ];
}

/**
 * Atlas's "Developer" editions: the same upstream weights behind a cheaper
 * model id. Read 2026-09-22 from the live catalog at
 * `https://api.atlascloud.ai/api/v1/models` and from each model's own
 * `https://www.atlascloud.ai/models/{id}/llms.txt`.
 *
 * **The suffix is not a rule you can apply.** Google hangs `-developer` off the
 * *mode* (`/text-to-image-developer`); OpenAI and MiniMax hang it off the
 * *model* (`h3-developer/text-to-video`). Every id below is copied from the
 * catalog endpoint, never constructed — a built one 404s at submit.
 */

/**
 * Nano Banana 2, in the tier the user picked. Atlas charges **one flat price
 * for 1K, 2K and 4K here**, which is why this is the only image family in the
 * catalog that gets a resolution control: offering 4K costs the user nothing
 * over 1K, so there is no tier to mis-bill. The `sizes` labels are the studio's
 * own `1K`/`2K`/`4K` (so a choice carries over from Gemini and PiAPI) while the
 * presets are the lowercase values the API documents — Atlas rejects `2K`.
 *
 * Lite publishes `1k` alone, so its control shows one option rather than
 * promising a resolution the endpoint refuses.
 */
/**
 * Nano Banana 2.1 Developer. The id hangs `-developer` off the model
 * (`google/nano-banana-2.1-developer/text-to-image`), not off the mode the way
 * Nano Banana 2 does. llms.txt still prints a flat $0.018. Atlas's calculator
 * on 2026-11-03 does not: 1K is $0.0175, 2K is $0.02625, 4K is $0.049
 * (35% off the tier's origin price). The ledger uses those quotes.
 */
function nanoBanana21Developer(): ProviderModel[] {
  const shared = {
    kind: 'image' as const,
    price: '$0.0175 / image @ 1K · $0.02625 @ 2K · $0.049 @ 4K',
    rate: { usdByResolution: { '1k': 0.0175, '2k': 0.02625, '4k': 0.049 }, per: 'image' as const },
    sizes: ['1K', '2K', '4K'].map((label) => ({ label, preset: label.toLowerCase() })),
  };
  return [
    {
      ...shared,
      id: 'google/nano-banana-2.1-developer/text-to-image',
      label: 'Nano Banana 2.1 Developer',
      fileCode: 'nano-banana-2_1-dev-t2i',
      modes: ['text'],
      note: 'The cheapest Nano Banana 2.1 route. Quoted 2026-11-03 at $0.0175 / $0.02625 / $0.049 for 1K / 2K / 4K. The page still prints a flat $0.018.',
    },
    {
      ...shared,
      id: 'google/nano-banana-2.1-developer/edit',
      label: 'Nano Banana 2.1 Developer Edit',
      fileCode: 'nano-banana-2_1-dev-edit',
      modes: ['image'],
      maxInputImages: 14,
      note: 'Editing only — it needs at least one reference. Up to 14. Same tier prices as generation.',
    },
  ];
}

function nanoBanana2Developer(tier: 'full' | 'lite'): ProviderModel[] {
  const lite = tier === 'lite';
  // Lite is 1K only, and the calculator still returns $0.014 there.
  // The full developer route is no longer one price: 2026-11-03 quotes are
  // $0.028 at 1K, $0.042 at 2K and $0.056 at 4K. A flat $0.028 undercharged 4K.
  const shared = lite
    ? {
        kind: 'image' as const,
        price: '$0.014 / image',
        rate: { usd: 0.014, per: 'image' as const },
        sizes: ['1K'].map((label) => ({ label, preset: label.toLowerCase() })),
      }
    : {
        kind: 'image' as const,
        price: '$0.028 / image @ 1K · $0.042 @ 2K · $0.056 @ 4K',
        rate: { usdByResolution: { '1k': 0.028, '2k': 0.042, '4k': 0.056 }, per: 'image' as const },
        sizes: ['1K', '2K', '4K'].map((label) => ({ label, preset: label.toLowerCase() })),
      };
  const family = lite ? 'nano-banana-2-lite' : 'nano-banana-2';
  const label = lite ? 'Nano Banana 2 Lite Developer' : 'Nano Banana 2 Developer';
  const editLabel = lite ? 'Nano Banana 2 Lite Developer Edit' : 'Nano Banana 2 Developer Edit';
  const code = lite ? 'nano-banana-2-lite-dev' : 'nano-banana-2-dev';

  return [
    {
      ...shared,
      id: `google/${family}/text-to-image-developer`,
      label,
      fileCode: `${code}-t2i`,
      modes: ['text'],
      ...(lite ? {} : { deprecated: true }),
      note: lite
        ? 'The cheapest image model here. 1K only — Lite publishes no larger size.'
        : 'Deprecated. Nano Banana 2.1 Developer replaces it. Still available. 1K, 2K and 4K are different prices.',
    },
    {
      ...shared,
      id: `google/${family}/edit-developer`,
      label: editLabel,
      fileCode: `${code}-edit`,
      modes: ['image'],
      ...(lite ? {} : { deprecated: true }),
      maxInputImages: 14,
      note: lite
        ? 'Editing only — it needs at least one reference. Up to 14.'
        : 'Deprecated. Editing only — it needs at least one reference. Up to 14.',
    },
  ];
}

/**
 * GPT Image 2.5, pinned to its 1K billing tier — the same decision Seedream
 * v5.0 Pro above records, and for a sharper reason.
 *
 * Atlas prices this family per tier ($0.03 / 1K, $0.05 / 2K, $0.08 / 4K), but
 * the `size` enum is tier × shape and **the 1K tier publishes no 16:9, 9:16 or
 * 21:9 size at all**. A resolution control would therefore have to answer "1K,
 * 16:9" with a 2K pixel pair and bill the user $0.05 for the $0.03 they chose.
 * Snapping those three shapes to the widest and tallest 1K sizes keeps one
 * honest price on the card; `ATLAS_GPT_IMAGE_DIMENSIONS` names the pixels each
 * ratio really resolves to, and the control marks the three that only
 * approximate.
 *
 * Sunburst and Flare are separate weights at the same price; Atlas documents no
 * difference beyond the name, so neither gets a note claiming one.
 */
function gptImage25Developer(variant: 'sunburst' | 'flare'): ProviderModel[] {
  const name = variant === 'sunburst' ? 'Sunburst' : 'Flare';
  const shared = {
    kind: 'image' as const,
    price: '$0.03 / image @ 1K',
    rate: { usd: 0.03, per: 'image' as const },
    // Transparent does not change the 1K quote (calculator, 2026-11-03).
    // 2K is $0.05 and 4K is $0.08, so those sizes stay off this card.
    backgrounds: [
      { label: 'Auto', value: 'auto' as const },
      { label: 'Opaque', value: 'opaque' as const },
      { label: 'Transparent', value: 'transparent' as const },
    ],
  };

  return [
    {
      ...shared,
      id: `openai/gpt-image-2.5-${variant}-developer/text-to-image`,
      label: `GPT Image 2.5 ${name} Developer`,
      fileCode: `gpt-image-2_5-${variant}-dev-t2i`,
      modes: ['text'],
      note: 'Prompts up to 32,000 characters. Runs at the 1K tier, where the widest published shape is 3:2.',
    },
    {
      ...shared,
      id: `openai/gpt-image-2.5-${variant}-developer/edit`,
      label: `GPT Image 2.5 ${name} Developer Edit`,
      fileCode: `gpt-image-2_5-${variant}-dev-edit`,
      modes: ['image'],
      maxInputImages: 16,
      note: 'Editing only — it needs at least one reference. Up to 16.',
    },
  ];
}

/**
 * GPT Image 2.6 on Atlas, read 2026-11-21 from
 * `https://www.atlascloud.ai/models/openai/gpt-image-2.6-{sunburst,flare}/{text-to-image,edit}/llms.txt`.
 * There is no `-developer` id for 2.6 (those four addresses return 404).
 *
 * **Token-metered, and the rate is the calculator's quote.** llms.txt prints
 * "$0.007 per image" (edit: $0.008), which is the floor. Atlas's read-only
 * quote endpoint (`POST /api/v1/model/calculate`) answers
 * `estimate_reason: settles_on_usage` and, at `quality: medium` with a short
 * prompt, $0.014536 for 1024x1024, the dearest size this card sends (1536x1024
 * $0.012232, 1024x768 $0.011224, 2048x1152 $0.012808, 2560x1088 $0.010912).
 * That figure already carries Atlas's `discount: "80"`, which has no published
 * end, so it is the rate and not a dated sale; before it the quote is $0.01817.
 * Rounding up to $0.0146 kept an estimate from understating the quote
 * (superseded 2026-12-15, below).
 *
 * The edit adds $0.0256 for every input image, the first included: one is
 * $0.040136, two $0.065736, four $0.116936. Transparent does not move the
 * quote. Sunburst and Flare quote the same.
 *
 * `quality` is pinned to `medium` in `atlas.ts`. `high` is $0.046 and `max`
 * $0.173 at 1024x1024, and `auto` quotes as `max`, so an unpinned request
 * could cost twelve times the card. A long prompt adds text tokens on top.
 *
 * **Re-quoted 2026-12-15: the list price moved, and the rate with it.** The
 * same calculator, same body (medium, short prompt; Sunburst and Flare
 * identical; `complexity` does not move the quote), now answers, as list
 * (`origin_price`) / billed: 1024x1024 $0.04847 / $0.031506; 1536x1024 and
 * 1024x1536 $0.03896 / $0.025324; 1024x768 and 768x1024 $0.03482 /
 * $0.022633; 2048x1152 and 1152x2048 $0.04136 / $0.026884; 2560x1088 and
 * 1088x2560 $0.03353 / $0.021794. The edit is the text price plus $0.032 list
 * for every input image, the first included (1024x1024: one $0.08047, two
 * $0.11247, four $0.17647; billed $0.052306 / $0.073106 / $0.114706, so
 * +$0.0208 each), at every size. 1024x1024 is still the dearest size this card
 * sends, so one rate still covers every shape. Other qualities at 1024x1024
 * (not sent), list: low $0.02972, high $0.05768, xhigh $0.09866, max and auto
 * $0.21572.
 *
 * The billed figure is now `discount: "65"`, Atlas's dated Giveback ("GPT
 * Image 2.5 / 2.6, save 35% at every quality and size", Dec 1–31), not the
 * undated `"80"` of 2026-11-21, so by the module rule the catalog stores LIST:
 * $0.0485 (0.04847 rounded up) and $0.032 per input image. The sale is two
 * windows in `model-promotions.ts`. The $0.0146 / $0.0256 stored until
 * 2026-12-15 were the 11-21 billed quote and would now understate the charge
 * by about half even during the sale. Atlas's own headlines are not the rate:
 * the /giveback page's "from $0.0193" is the low-quality 1024x1024 sale price
 * ($0.019318), and llms.txt's "$0.0551 per image" is its own default quality
 * and size, not what this card sends.
 */
function gptImage26(variant: 'sunburst' | 'flare'): ProviderModel[] {
  const name = variant === 'sunburst' ? 'Sunburst' : 'Flare';
  const shared = {
    kind: 'image' as const,
    backgrounds: [
      { label: 'Auto', value: 'auto' as const },
      { label: 'Opaque', value: 'opaque' as const },
      { label: 'Transparent', value: 'transparent' as const },
    ],
  };

  return [
    {
      ...shared,
      id: `openai/gpt-image-2.6-${variant}/text-to-image`,
      label: `GPT Image 2.6 ${name}`,
      fileCode: `gpt-image-2_6-${variant}-t2i`,
      modes: ['text'],
      price: '$0.0485 / image @ medium quality',
      rate: { usd: 0.0485, per: 'image' },
      note: 'The current GPT Image. Billed by token: list price about $0.0485 at medium quality, which is what this sends. A very long prompt costs a little more. Prompts up to 32,000 characters.',
    },
    {
      ...shared,
      id: `openai/gpt-image-2.6-${variant}/edit`,
      label: `GPT Image 2.6 ${name} Edit`,
      fileCode: `gpt-image-2_6-${variant}-edit`,
      modes: ['image'],
      price: '$0.0485 / image @ medium quality + $0.032 / input image',
      rate: { usd: 0.0485, per: 'image', inputImageUsd: 0.032 },
      maxInputImages: 16,
      note: 'Editing only — it needs at least one reference. Up to 16, and every one adds about $0.032 at list, the first included. Billed by token at medium quality.',
    },
  ];
}

/**
 * MiniMax H3 Developer. Three endpoints, one set of controls, same shape as the
 * Seedance families above — but almost every field name differs from theirs,
 * and Atlas drops a name a model does not know in silence, so the wire mapping
 * in `atlas.ts` is what makes these work: `ratio` (not `aspect_ratio`),
 * `end_image` (not `last_image`) and `refers` (not `reference_images`).
 *
 * Only the two native tiers are priced. Atlas quotes "$0.015 per second" with
 * no table while its own announcement says "from $0.015/sec at 480P", so the
 * two `-sr` upscales are left unpriced rather than assumed to cost the same —
 * a missing tier must never fall back to the cheapest one.
 */
function minimaxH3Developer(): ProviderModel[] {
  const shared = {
    kind: 'video' as const,
    price: '$0.015 / s @ 480P · 768P · upscaled sizes: price unknown',
    rate: { usdByResolution: { '480P': 0.015, '768P': 0.015 }, per: 'second' as const },
    // Documented as any whole 4–15, with 8 the endpoint's own default.
    duration: { type: 'range' as const, min: 4, max: 15, default: 8 },
    sizes: [
      { label: '480p', preset: '480P' },
      { label: '768p', preset: '768P' },
      { label: '1440p (upscaled)', preset: '1440p-sr' },
      { label: '4K (upscaled)', preset: '4k-sr' },
    ],
    // No `supportsAudio`. That flag draws an on/off switch and puts `audio` in
    // the request, but H3 always generates its soundtrack and none of the three
    // schemas names an audio field, at one flat rate. The switch did nothing in
    // the browser and made the Worker refuse every signed-in H3 job.
    note: 'Every clip comes with a generated soundtrack; there is no silent option.',
  };
  // The endpoint publishes no 3:2 or 2:3, so those are left off rather than
  // sent and silently reshaped.
  const aspectRatios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];

  return [
    {
      ...shared,
      id: 'minimax/h3-developer/text-to-video',
      fileCode: 'minimax-h3-dev-t2v',
      label: 'MiniMax H3 Developer',
      modes: ['text'],
      aspectRatios,
    },
    {
      ...shared,
      id: 'minimax/h3-developer/image-to-video',
      fileCode: 'minimax-h3-dev-i2v',
      label: 'MiniMax H3 Developer',
      // `end_image` is optional, so one frame opens the clip and two bookend it.
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
      // No `aspectRatios`: this endpoint lists `adaptive` as its only value,
      // because the shape comes from the frame supplied.
    },
    {
      ...shared,
      id: 'minimax/h3-developer/reference-to-video',
      fileCode: 'minimax-h3-dev-r2v',
      label: 'MiniMax H3 Developer',
      modes: ['reference'],
      // The schema sets `minItems: 1` and publishes no ceiling, so 5 is this
      // app's limit rather than a number quoted from the vendor.
      maxInputImages: 5,
      aspectRatios,
      videoInputs: {
        reference: { field: 'referenceImages', maxImages: 5, clientMaxImages: 5 },
      },
      note: 'Anchors characters, products and styles to your reference images, with native audio.',
    },
  ];
}

/**
 * LTX-2 on Atlas (Lightricks' native API), four tiers × two endpoints. Read
 * 2026-09-29 from `https://api.atlascloud.ai/api/v1/models` and each
 * `https://www.atlascloud.ai/models/ltx/ltx-{version}-{tier}/{mode}/llms.txt`.
 * The field names are the ones `atlas.ts` already sends (`image`,
 * `last_image`, `duration`, `resolution`, `aspect_ratio`), so these need no
 * wire mapping of their own.
 *
 * **Only 720p is priced.** Atlas quotes one per-second figure per tier with no
 * table, and the Seedance pricing spec found that figure is the starting rate,
 * not a flat one — Runware bills the same LTX-2.5 Fast higher at 1080p. So the
 * larger sizes record as unknown rather than at the cheapest tier.
 *
 * The Fast tiers stop at 1080p on purpose. Their 12–20 s lengths are refused
 * at 1440p and 4K, and this control cannot tie a length to a size, so offering
 * both would let the two controls build a request the endpoint rejects. 4K
 * stays reachable through the Pro tiers, which publish 6–10 s at every size.
 *
 * The `audio-to-video` endpoints are left out: this studio has no audio input.
 * No `supportsAudio` either — that switch is not an Atlas setting the Worker
 * accepts, so each tier keeps its endpoint's default: 2.3 Fast silent, every
 * other tier with generated sound.
 */
function ltx2(version: '2.3' | '2.5', tier: 'fast' | 'pro'): ProviderModel[] {
  const usd = { '2.3': { fast: 0.03, pro: 0.04 }, '2.5': { fast: 0.09, pro: 0.12 } }[version][tier];
  const fast = tier === 'fast';
  const name = `LTX-${version} ${fast ? 'Fast' : 'Pro'}`;
  const code = `ltx-${version.replace('.', '_')}-${tier}`;
  const shared = {
    kind: 'video' as const,
    price: `$${usd} / s @ 720p · larger sizes: price unknown`,
    rate: { usdByResolution: { '720p': usd }, per: 'second' as const },
    // Durations above 10 s exist on the Fast tiers only (with `-1`, "let the
    // model choose", on 2.5 — not offered, since it cannot be priced).
    durations: fast ? [6, 8, 10, 12, 14, 16, 18, 20] : [6, 8, 10],
    sizes: [
      { label: '720p', preset: '720p' },
      { label: '1080p', preset: '1080p' },
      ...(fast ? [] : [{ label: '1440p', preset: '1440p' }, { label: '4K', preset: '4k' }]),
    ],
    aspectRatios: ['16:9', '9:16'],
    note: [
      fast ? 'Up to 20 seconds in one pass. 1440p and 4K are on the Pro tier.' : 'Up to 4K, in clips of 6–10 seconds.',
      version === '2.3' && fast ? 'Silent — this tier generates no audio.' : 'Comes with generated sound.',
    ].join(' '),
  };

  return [
    {
      ...shared,
      id: `ltx/ltx-${version}-${tier}/text-to-video`,
      label: name,
      fileCode: `${code}-t2v`,
      modes: ['text'],
    },
    {
      ...shared,
      id: `ltx/ltx-${version}-${tier}/image-to-video`,
      label: name,
      fileCode: `${code}-i2v`,
      // `last_image` is optional, so one still opens the clip and two bookend it.
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
    },
  ];
}

/**
 * Luma Ray 3.2, read 2026-09-29 from
 * `https://www.atlascloud.ai/models/luma/ray-3.2/{mode}/llms.txt`. Priced at
 * 540p alone for the reason LTX is priced at 720p alone above; Atlas's own
 * announcement quotes a 720p clip above the per-second figure, which is what
 * that rule is there for.
 *
 * `loop` and `hdr` are not offered. Restyle and reframe are separate catalog
 * entries below (`lumaRay32Edits`). The 540p-only rate on these two generation
 * endpoints is the one recorded in 2026-09; the calculator now prices 720p and
 * 1080p, and 10s is not twice 5s. Those generation rates stay as recorded
 * here rather than being rewritten from a non-linear table in the edit work.
 */

function lumaRay32(): ProviderModel[] {
  const shared = {
    label: 'Luma Ray 3.2',
    kind: 'video' as const,
    price: '$0.06 / s @ 540p · 720p, 1080p: price unknown',
    rate: { usdByResolution: { '540p': 0.06 }, per: 'second' as const },
    durations: [5, 10],
    sizes: [
      { label: '540p', preset: '540p' },
      { label: '720p', preset: '720p' },
      { label: '1080p', preset: '1080p' },
    ],
  };

  return [
    {
      ...shared,
      id: 'luma/ray-3.2/text-to-video',
      fileCode: 'luma-ray-3_2-t2v',
      modes: ['text'],
      // The endpoint also lists 9:21, which the account Worker's ratio check
      // does not accept, so it would pass in the browser and fail as a job.
      aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    },
    {
      ...shared,
      id: 'luma/ray-3.2/image-to-video',
      fileCode: 'luma-ray-3_2-i2v',
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
      // No `aspectRatios`: this endpoint has no ratio field; the frame sets it.
    },
  ];
}

/**
 * Luma Uni 1 and Uni 1 Max, read 2026-09-29 from
 * `https://www.atlascloud.ai/models/luma/{uni-1,uni-1-max}/{mode}/llms.txt`.
 * One flat price per image, and edits cost slightly more than generation.
 * `atlas.ts` sends these a ratio from Luma's own enum and a single `image`,
 * never the `size` the older models take.
 */
function lumaUni1(variant: 'standard' | 'max'): ProviderModel[] {
  const max = variant === 'max';
  const family = max ? 'uni-1-max' : 'uni-1';
  const label = max ? 'Luma Uni 1 Max' : 'Luma Uni 1';
  const generate = max ? 0.1 : 0.04;
  const edit = max ? 0.103 : 0.043;
  // 9:21 is published too, and left off for the Worker reason given on Ray.
  const aspectRatios = ['1:1', '4:3', '3:4', '16:9', '9:16', '21:9'];

  return [
    {
      id: `luma/${family}/text-to-image`,
      label,
      fileCode: `luma-${family}`,
      kind: 'image',
      modes: ['text'],
      price: `$${generate} / image`,
      rate: { usd: generate, per: 'image' },
      aspectRatios,
      note: '3:2 and 2:3 are not published, so they render as 4:3 and 3:4.',
    },
    {
      id: `luma/${family}/edit`,
      label: `${label} Edit`,
      fileCode: `luma-${family}-edit`,
      kind: 'image',
      modes: ['image'],
      price: `$${edit} / image`,
      rate: { usd: edit, per: 'image' },
      maxInputImages: 1,
      aspectRatios,
      note: 'Editing only — it needs one reference image.',
    },
  ];
}

/**
 * Verified 2026-10-26 against /models/kwaivgi/kling-v4.0/{mode}/llms.txt.
 *
 * Subjects (Kling elements) on reference-to-video, read 2026-12-08 from
 * https://www.atlascloud.ai/models/kwaivgi/kling-v4.0/reference-to-video/llms.txt:
 * `elements` (max 7; `element_name`, `element_description`, `frontal_image`,
 * `refer_images` 1–3, prompt `@element_N` in array order). Left off for
 * characters: a subject created inline is stored in the person's Atlas account
 * ("returned in data.element_results", listed as `type=mine`) and the page
 * documents no way to delete it, so a face would stay at Atlas after the
 * character is deleted here, against the spec's deletion rule.
 * The public catalog advertises $0.11/s, but Atlas's own /model/calculate
 * does not bill that, so the estimate follows the calculator.
 *
 * **These are LIST prices: the calculator's `origin_price`**, read 2026-12-08
 * and linear in duration: 720p $0.2041/s, 1080p $0.3055/s, 1080p-esr $0.26/s,
 * 2k-esr $0.39/s, 4k-esr $0.52/s. From 2026-11-03 to 2026-12-08 the rates here
 * were the calculator's 30%-off `price` ($0.14287/s at 720p and so on),
 * because that discount had no end date. Atlas's "$1M AI Giveback" sale
 * (through Dec 31, 2026) replaced it, and is applied at call time by
 * `withModelSale` in `model-promotions.ts`, never stored here. What follows
 * the sale is not published; until it is read, list is the estimate.
 */
function kling40(): ProviderModel[] {
  // Labels stay human; presets are the API enum.
  const sizes = [
    { label: '720p', preset: '720p' },
    { label: '1080p', preset: '1080p' },
    { label: '1080p upscale', preset: '1080p-esr' },
    { label: '2K upscale', preset: '2k-esr' },
    { label: '4K upscale', preset: '4k-esr' },
  ];
  const usdByResolution = {
    '720p': 0.2041,
    '1080p': 0.3055,
    '1080p-esr': 0.26,
    '2k-esr': 0.39,
    '4k-esr': 0.52,
  };
  const shared = {
    kind: 'video' as const,
    label: 'Kling 4.0',
    price: '$0.2041 / s @ 720p · $0.3055 / s @ 1080p · $0.26 / s @ 1080p upscale · $0.39 / s @ 2K upscale · $0.52 / s @ 4K upscale',
    rate: { per: 'second' as const, usdByResolution },
    duration: { type: 'range' as const, min: 3, max: 30, default: 5 },
    sizes,
    // Atlas describes 26,000 English / 11,000 non-English characters.
    // One conservative cap keeps mixed-language prompts inside both limits.
    maxPromptLength: 11_000,
  };
  const pricing = 'List price is the quote from Atlas’s calculator: $0.2041 / s at 720p, $0.3055 at 1080p, $0.26 at 1080p upscale, $0.39 at 2K upscale and $0.52 at 4K upscale. Atlas’s page has advertised $0.11 / s, which is not what the calculator bills.';
  return [
    {
      ...shared,
      id: 'kwaivgi/kling-v4.0/text-to-video',
      fileCode: 'kling-4_0-t2v',
      modes: ['text'],
      aspectRatios: ['16:9', '9:16', '1:1', '21:9'],
      note: `Premium Kling with generated audio and 3–30 second clips. ${pricing}`,
    },
    {
      ...shared,
      id: 'kwaivgi/kling-v4.0/image-to-video',
      aspectRatios: [], // The output shape comes from the opening image.
      fileCode: 'kling-4_0-i2v',
      modes: ['image', 'frames'],
      maxInputImages: 10,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 10, orderedKeyframes: true },
        // Same bookends as Image mode: first, up to eight middle frames, last.
        frames: { field: 'frameImages', maxImages: 10, orderedKeyframes: true },
      },
      note: `Premium Kling with generated audio. In Image or First & last frame, add an opening frame, up to eight middle frames, then a closing frame. The opening frame sets the output shape. ${pricing}`,
    },
    {
      ...shared,
      id: 'kwaivgi/kling-v4.0/reference-to-video',
      fileCode: 'kling-4_0-r2v',
      modes: ['reference'],
      maxInputImages: 10,
      aspectRatios: ['16:9', '9:16', '1:1', '21:9'],
      videoInputs: { reference: { field: 'referenceImages', maxImages: 10, clientMaxImages: 10, promptSyntax: 'at-image-underscore-index' } },
      note: `Up to 10 image references with generated audio. Atlas's 15-reference limit includes mixed media; this integration accepts images. ${pricing}`,
    },
    {
      id: 'kwaivgi/kling-v4.0/video-edit',
      label: 'Kling 4.0 Edit',
      fileCode: 'kling-4_0-edit',
      kind: 'video',
      modes: ['edit'],
      price: 'price unknown',
      videoEdit: {
        sizes,
        // Atlas bills input duration too but publishes no complete formula.
        // Omitting the rate keeps both budget and spend estimates unknown.
        maxImages: 10,
        minSeconds: 3,
        maxSeconds: 30,
        maxBytes: 200_000_000, // App upload ceiling; Atlas itself accepts 300 MB.
        mimes: ['video/mp4', 'video/quicktime'],
        requireMeasurement: true,
        sourceBounds: { minEdge: 700, maxEdge: 4553 },
        maxPromptLength: 11_000,
        promptSyntax: 'at-image-underscore-index',
        namesSource: true,
        controls: [{
          key: 'outputDuration', label: 'Output duration', kind: 'select', defaultValue: 5,
          options: Array.from({ length: 28 }, (_, index) => ({ label: `${index + 3} seconds`, value: index + 3 })),
          description: 'Choose 3–30 seconds; this can differ from the source length.',
        }],
        note: 'Premium Kling editing in a background job. Address the source as @video_1 and images as @image_1. Choose an output length of 3–30 seconds, including an upscale size. Input video duration is billed too; the full pricing formula is unverified, so the total estimate is unavailable even when the generation calculator quotes that size. Source files are limited to 200 MB in this app.',
      },
    },
  ];
}

/**
 * Seedream 5.5 (ByteDance version 261028, GA 2026-11-10): the current Seedream.
 * On Atlas, not Runware. Read 2026-11-12:
 *
 * - Ids and bodies: https://www.atlascloud.ai/models/bytedance/seedream-v5.5/text-to-image
 *   and https://www.atlascloud.ai/models/bytedance/seedream-v5.5/edit, with
 *   their schemas under static.atlascloud.ai/model/schema/.
 * - Rates: LIST prices, the page's SKU table, which is also the `origin_price`
 *   of Atlas's public calculator (`POST /api/v1/model/calculate`, the same
 *   source as Seedream 5.0 Pro's $0.036): $0.02 up to 2.61 MP, $0.035 above
 *   it up to 4.63 MP, $0.079 above that (3K), and $0.008 per input image.
 *   Read again 2026-12-08: an edit at 2048² with 1 reference is origin
 *   $0.043, with 3 references $0.059. The 3K tier (`sku_3k`, "more than 4.63
 *   million pixels", added by Atlas 2026-12-03) was read 2026-12-09 from the
 *   same two pages: $0.079, so 2880² with 1 reference is $0.087.
 *   From 2026-11-12 to 2026-12-08 the rates here were the calculator's
 *   undated 20%-off `price` ($0.016 / $0.028 / $0.0064). Atlas's "$1M AI
 *   Giveback" sale (30% off through Dec 31, 2026; the calculator now returns
 *   `discount: "70"`) replaced it, and is applied at call time by
 *   `withModelSale` in `model-promotions.ts`, never stored here.
 * - Every input image is billed, the first included. That is not Seedream 5.0
 *   Pro's rule (first included, $0.003 per extra), so the rate carries
 *   `inputImageUsd`, not `extraInputImageUsd`.
 * - Runware lists `bytedance:seedream@5.5` at the list prices and marks the
 *   model page `coming-soon`, so there is no second copy of this model there.
 *
 * 2K is first because it is the vendor default (`2048*2048`): a request with
 * no size renders, and is priced at, 2K, and the first size is what an absent
 * or unknown choice resolves to. 3K follows it, then the smaller tiers.
 * Layer decomposition is a separate endpoint and is not offered.
 */
export const SEEDREAM_55_LIST_USD = { '3k': 0.079, '2k': 0.035, '1.5k': 0.02, '1k': 0.02, inputImage: 0.008 } as const;

function seedream55(): ProviderModel[] {
  const tiers = {
    '2k': SEEDREAM_55_LIST_USD['2k'],
    '3k': SEEDREAM_55_LIST_USD['3k'],
    '1.5k': SEEDREAM_55_LIST_USD['1.5k'],
    '1k': SEEDREAM_55_LIST_USD['1k'],
  };
  const shared = {
    kind: 'image' as const,
    sizes: ['2K', '3K', '1.5K', '1K'].map((label) => ({ label, preset: label.toLowerCase() })),
    backgrounds: [
      { label: 'Auto', value: 'auto' as const },
      { label: 'Opaque', value: 'opaque' as const },
      { label: 'Transparent', value: 'transparent' as const },
    ],
  };
  return [
    {
      ...shared,
      id: 'bytedance/seedream-v5.5/text-to-image',
      label: 'Seedream 5.5',
      fileCode: 'seedream-v5_5',
      modes: ['text'],
      price: '$0.02 / image @ 1K–1.5K · $0.035 @ 2K · $0.079 @ 3K',
      rate: { usdByResolution: tiers, per: 'image' },
      note: 'The current Seedream. 1K and 1.5K cost $0.02, 2K costs $0.035 and 3K $0.079, Atlas’s list price. Transparent backgrounds are PNG. Seedream v5.0 Pro stays below as a fallback.',
    },
    {
      ...shared,
      id: 'bytedance/seedream-v5.5/edit',
      label: 'Seedream 5.5 Edit',
      fileCode: 'seedream-v5_5-edit',
      modes: ['image'],
      price: '$0.02 / image @ 1K–1.5K · $0.035 @ 2K · $0.079 @ 3K + $0.008 / input image',
      rate: { usdByResolution: tiers, per: 'image', inputImageUsd: SEEDREAM_55_LIST_USD.inputImage },
      maxInputImages: 10,
      note: 'Editing only — it needs at least one reference. Up to 10, and every one adds $0.008, the first included. The picture keeps the shape you choose, not the reference’s.',
    },
  ];
}

/**
 * Seedream 5.0 Flash. Calculator, 2026-11-03: $0.018 at every published size,
 * including 2048×2048 and 3136×1344. The edit takes 1–10 images and
 * `background` of opaque or transparent. Transparent cannot be JPEG, so the
 * adapter forces PNG. Text-to-image publishes no background field.
 */
function seedream50Flash(): ProviderModel[] {
  const shared = {
    kind: 'image' as const,
    price: '$0.018 / image',
    rate: { usd: 0.018, per: 'image' as const },
  };
  return [
    {
      ...shared,
      id: 'bytedance/seedream-v5.0-flash/text-to-image',
      label: 'Seedream 5.0 Flash',
      fileCode: 'seedream-v5_0-flash',
      modes: ['text'],
      note: 'One price at every size. Faster than Seedream v5.0 Pro, which stays on its own 1.5K tier.',
    },
    {
      ...shared,
      id: 'bytedance/seedream-v5.0-flash/edit',
      label: 'Seedream 5.0 Flash Edit',
      fileCode: 'seedream-v5_0-flash-edit',
      modes: ['image'],
      maxInputImages: 10,
      backgrounds: [
        { label: 'Opaque', value: 'opaque' },
        { label: 'Transparent', value: 'transparent' },
      ],
      note: 'Editing only — it needs at least one reference. Up to 10. Transparent backgrounds are PNG.',
    },
  ];
}

/**
 * MAI-Image-2.6, not the Flash variant. Calculator, 2026-11-03: text $0.0792,
 * edit $0.0891 (the catalog API rounds those to 0.079 and 0.089). The edit
 * takes `reference_images` (1–5) and `size` of default or auto, not a pixel pair.
 * Web search is a separate flag and is not offered.
 */
function maiImage26(): ProviderModel[] {
  return [
    {
      id: 'microsoft/mai-image-2.6/text-to-image',
      label: 'MAI-Image-2.6',
      fileCode: 'mai-image-2_6',
      kind: 'image',
      modes: ['text'],
      price: '$0.0792 / image',
      rate: { usd: 0.0792, per: 'image' },
      note: 'Microsoft’s image model. Each edge stays between 768 and 2346 pixels, and the picture stays under 2.36 megapixels.',
    },
    {
      id: 'microsoft/mai-image-2.6/edit',
      label: 'MAI-Image-2.6 Edit',
      fileCode: 'mai-image-2_6-edit',
      kind: 'image',
      modes: ['image'],
      price: '$0.0891 / image',
      rate: { usd: 0.0891, per: 'image' },
      maxInputImages: 5,
      // Empty on purpose: the edit sends `size: 'default'` and ignores a ratio.
      aspectRatios: [],
      note: 'Editing only — it needs at least one reference. Up to 5. The output size stays the model’s own default.',
    },
  ];
}

const LUMA_STRENGTH = [
  ['adhere_1', 'Adhere 1'],
  ['adhere_2', 'Adhere 2'],
  ['adhere_3', 'Adhere 3'],
  ['flex_1', 'Flex 1'],
  ['flex_2', 'Flex 2'],
  ['flex_3', 'Flex 3'],
  ['reimagine_1', 'Reimagine 1'],
  ['reimagine_2', 'Reimagine 2'],
  ['reimagine_3', 'Reimagine 3'],
].map(([value, label]) => ({ value, label }));

/**
 * Luma Ray 3.2 restyle and reframe. Read 2026-11-03.
 *
 * Restyle (`video-to-video`) is linear: $0.1584/s at 540p, $0.2376/s at 720p,
 * $0.4752/s at 1080p. The llms page’s $0.54/s is not what the calculator returns.
 * Duration 5 or 10 is the generated length, so a short source does not clip the
 * bill. HDR is omitted: it needs upstream HDR access and only 720p/1080p at 5s.
 * The page publishes no source ceiling; this app stops at 10 seconds, the
 * longest output.
 *
 * Reframe is billed from the source. A 5.366667s sample quoted $0.3542 / $0.7084
 * / $2.1252 at 540p / 720p / 1080p, which is $0.066 / $0.132 / $0.396 per second.
 * The llms page’s $0.03/s is not that quote. 9:21 is in the schema and left off
 * because the account worker does not accept it. The schema default is 9:16.
 */
function lumaRay32Edits(): ProviderModel[] {
  const sizes = [
    { label: '540p', preset: '540p' },
    { label: '720p', preset: '720p' },
    { label: '1080p', preset: '1080p' },
  ];
  return [
    {
      id: 'luma/ray-3.2/video-to-video',
      label: 'Luma Ray 3.2 Restyle',
      fileCode: 'luma-ray-3_2-restyle',
      kind: 'video',
      modes: ['edit'],
      price: '$0.1584 / s @ 540p · $0.2376 / s @ 720p · $0.4752 / s @ 1080p',
      videoEdit: {
        sizes,
        rate: { usdByResolution: { '540p': 0.1584, '720p': 0.2376, '1080p': 0.4752 }, per: 'second' },
        maxImages: 0,
        maxSeconds: 10,
        maxBytes: 100_000_000,
        mimes: ['video/mp4', 'video/quicktime'],
        requireMeasurement: true,
        outputDurationIsGenerated: true,
        controls: [
          {
            key: 'outputDuration', label: 'Output duration', kind: 'select', defaultValue: 5,
            options: [{ label: '5 seconds', value: 5 }, { label: '10 seconds', value: 10 }],
            description: 'The model generates this length. It does not have to match the source.',
          },
          {
            key: 'strength', label: 'Strength', kind: 'select', defaultValue: 'flex_2',
            options: LUMA_STRENGTH,
            description: 'Flex 2 is Luma’s default. Adhere stays closer to the source; Reimagine moves further.',
          },
        ],
        note: 'Restyle in a background job. Motion can change with the new look. The clip is silent. Output is 5 or 10 seconds at the size you pick, and that length is what is billed. This app accepts sources up to 10 seconds. HDR is not offered.',
      },
    },
    {
      id: 'luma/ray-3.2/reframe',
      label: 'Luma Ray 3.2 Reframe',
      fileCode: 'luma-ray-3_2-reframe',
      kind: 'video',
      modes: ['edit'],
      price: '$0.066 / s @ 540p · $0.132 / s @ 720p · $0.396 / s @ 1080p',
      videoEdit: {
        sizes,
        rate: { usdByResolution: { '540p': 0.066, '720p': 0.132, '1080p': 0.396 }, per: 'second' },
        aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'],
        requireAspectRatio: true,
        maxImages: 0,
        maxSeconds: 10,
        maxBytes: 100_000_000,
        mimes: ['video/mp4', 'video/quicktime'],
        requireMeasurement: true,
        measureForPrice: true,
        note: 'Reframe a clip, including 16:9 into 9:16, in a background job. The result stays the source length and is silent. Billed from that length at the size you pick. Sources up to 10 seconds. 9:21 is published by Atlas and left off here.',
      },
    },
  ];
}

/**
 * FLUX 3 edit-video. The page and the newsletter say $0.03/s. A 5.366667s
 * sample quoted $0.1771 on 2026-11-03, which is $0.033/s, and that is the
 * rate used here. Output follows the source: no duration, resolution, or
 * aspect field. MP4 under 50 MB and 15 seconds. No reference images.
 * `safety_tolerance` stays at the vendor default (2) and is not a control.
 */
function flux3EditVideo(): ProviderModel {
  return {
    id: 'black-forest-labs/flux-3/edit-video',
    label: 'FLUX 3 Edit Video',
    fileCode: 'flux-3-edit-video',
    kind: 'video',
    modes: ['edit'],
    price: '$0.033 / s',
    videoEdit: {
      sizes: [],
      rate: { usd: 0.033, per: 'second' },
      maxImages: 0,
      maxSeconds: 15,
      maxBytes: 50_000_000,
      mimes: ['video/mp4'],
      requireMeasurement: true,
      measureForPrice: true,
      note: 'Restyle that keeps the source motion, in a background job. Length and frame follow the clip. MP4 under 50 MB and 15 seconds. The page prints $0.03/s; the calculator quoted $0.033/s on 2026-11-03, which is the estimate used here.',
    },
  };
}

/**
 * Seedance 2.5 Flash on Atlas, read 2026-11-19 from
 * `https://www.atlascloud.ai/models/bytedance/seedance-2.5-flash/{mode}/llms.txt`
 * and the public catalog at `https://api.atlascloud.ai/api/v1/models`.
 * Same three endpoints and the same `ratio` / `@Image1` dialect as 2.5, with
 * 480p and 720p only, 10 images, 5 videos and 5 audio clips, and no draft.
 *
 * **These are LIST prices, and they are the calculator's, not the headline's.**
 * llms.txt and the catalog print one flat $0.109/s (35% off $0.167). Atlas's
 * own quote endpoint (`POST /api/v1/model/calculate`, read-only, no key) does
 * not: it meters tokens (`estimate_reason: settles_on_usage`) at $11.20 per
 * million before the discount, which is $0.24446/s at 720p and $0.11296/s at
 * 480p for the largest frame (`adaptive`, 10 s). 16:9 is under 1% lower. This
 * is the 2026-10-26 rule again: a headline that disagrees with the calculator
 * is not the catalog rate, so an estimate never understates the quote.
 *
 * The 35% sale ("through Nov 30") is applied at call time by `withModelSale`
 * in `model-promotions.ts`, never stored here.
 */
function seedance25Flash(): ProviderModel[] {
  const usdByResolution = { '480p': 0.113, '720p': 0.2445 };
  const shared = {
    label: 'Seedance 2.5 Flash',
    kind: 'video' as const,
    price: '$0.113 / s @ 480p · $0.2445 @ 720p',
    rate: { usdByResolution, per: 'second' as const },
    duration: { type: 'range' as const, min: 4, max: 30, default: 5 },
    sizes: [
      { label: '480p', preset: '480p' },
      { label: '720p', preset: '720p' },
    ],
  };
  // `adaptive` is left out for the Worker reason given on Seedance 2.5.
  const aspectRatios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
  const pricing = 'List price is the quote from Atlas’s calculator, which meters tokens: about $0.113 / s at 480p and $0.2445 at 720p. Atlas’s page prints a flat $0.167.';

  return [
    {
      ...shared,
      id: 'bytedance/seedance-2.5-flash/text-to-video',
      fileCode: 'seedance-2_5-flash-t2v',
      modes: ['text'],
      aspectRatios,
      note: `The lower-cost Seedance 2.5: up to 30 seconds with native audio, at 480p or 720p. ${pricing}`,
    },
    {
      ...shared,
      id: 'bytedance/seedance-2.5-flash/image-to-video',
      fileCode: 'seedance-2_5-flash-i2v',
      // `last_image` is optional, so one still opens the clip and two bookend it.
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
      // No `aspectRatios`: this endpoint lists `adaptive` alone, as 2.5's does.
      note: `The lower-cost Seedance 2.5 from a first frame, or a first and last frame. The clip keeps the image’s shape. ${pricing}`,
    },
    {
      ...shared,
      id: 'bytedance/seedance-2.5-flash/reference-to-video',
      fileCode: 'seedance-2_5-flash-r2v',
      modes: ['reference'],
      maxInputImages: 10,
      aspectRatios,
      videoInputs: {
        reference: {
          field: 'referenceImages',
          maxImages: 10,
          clientMaxImages: 5,
          promptSyntax: 'at-image-index',
        },
      },
      referenceClips: ATLAS_SEEDANCE_25_FLASH_REFERENCE_CLIPS,
      note: `Up to 10 images, 5 videos and 5 audio clips, cited as @Image1, @Video1 and @Audio1. Audio can be used on its own. Native audio. ${pricing}`,
    },
  ];
}

/**
 * HappyWan on Atlas (Alibaba, December 2026): one model behind five endpoints,
 * three of them here. Read 2026-12-09 from
 * `https://www.atlascloud.ai/models/alibaba/happywan/{text,image,reference}-to-video`,
 * their schemas under static.atlascloud.ai/model/schema/, and the public
 * catalog at `https://api.atlascloud.ai/api/v1/models`.
 *
 * - Fields are the ones `atlas.ts` already sends: `duration`, `resolution`,
 *   `aspect_ratio`, `image` / `last_image`, and `reference_images`,
 *   `reference_videos`, `reference_audios`. No wire mapping of its own, except
 *   that image-to-video never sends a ratio (see `SHAPE_FROM_FIRST_FRAME`).
 * - **LIST prices, per second of video, from each page's SKU table**:
 *   `sku_480p` $0.05, `sku_720p` $0.10, `sku_1080p` $0.20. The catalog API's
 *   "origin $0.05, actual $0.045, discount 90" is the 480p list with a 10%
 *   launch discount that has no published end, so it is not a rate and gets
 *   no window in `model-promotions.ts`.
 * - Duration is any whole 2–45, or `-1` ("smart"), the vendor default, which
 *   is billed hold-then-settle: held at 45 s, settled on the length made.
 *   Smart is not offered. A fixed length is held and charged at exactly its
 *   own price, so the estimate here is the charge. 5 s is the default.
 * - `generate_audio` defaults to true at the same price either way. The Atlas
 *   adapter does not send it, so every clip has sound. No `supportsAudio`:
 *   that flag draws a switch and puts `audio` in the request, which no Atlas
 *   body maps to `generate_audio`, so the switch would do nothing.
 * - `aspect_ratio` lists `auto` first (the default). It is not offered for the
 *   reason given on Seedance 2.5: declaring `aspectRatios` makes a ratio always
 *   sent, and `auto` is not one the account Worker accepts.
 * - Reference-to-video bills reference-video seconds at the output rate
 *   (capped at 45). That input is not in the estimate here, which prices the
 *   generated length only; images and audio are not billed.
 * - Prompts cite inputs as "图1", "视频1", "音频1" by position in each list.
 *   The app has no prompt syntax for that, so the note says it in words.
 *
 * Not offered: `video-edit` and `video-extend` (follow-up), and the separate
 * `alibaba/happywan-prime/*` family.
 */
function happyWan(): ProviderModel[] {
  const usdByResolution = { '480p': 0.05, '720p': 0.1, '1080p': 0.2 };
  const shared = {
    label: 'HappyWan',
    kind: 'video' as const,
    price: '$0.05 / s @ 480p · $0.10 @ 720p · $0.20 @ 1080p',
    rate: { usdByResolution, per: 'second' as const },
    duration: { type: 'range' as const, min: 2, max: 45, default: 5 },
    sizes: [
      { label: '480p', preset: '480p' },
      { label: '720p', preset: '720p' },
      { label: '1080p', preset: '1080p' },
    ],
    // Chinese or English, up to 20,000 characters; longer is truncated.
    maxPromptLength: 20_000,
  };
  const aspectRatios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
  const pricing = 'List price $0.05 / s at 480p, $0.10 at 720p and $0.20 at 1080p. Every clip has a generated soundtrack.';

  return [
    {
      ...shared,
      id: 'alibaba/happywan/text-to-video',
      fileCode: 'happywan-t2v',
      modes: ['text'],
      aspectRatios,
      note: `Alibaba’s all-in-one video model: 2–45 seconds in one pass. ${pricing}`,
    },
    {
      ...shared,
      id: 'alibaba/happywan/image-to-video',
      fileCode: 'happywan-i2v',
      // `last_image` is optional, so one still opens the clip and two bookend it.
      // A last frame alone is valid at Atlas but is not a mode here.
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
      // Empty on purpose: `auto`, the vendor default, matches the frame.
      aspectRatios: [],
      note: `HappyWan from a first frame, or a first and last frame, 2–45 seconds. The clip keeps the image’s shape. ${pricing}`,
    },
    {
      ...shared,
      id: 'alibaba/happywan/reference-to-video',
      fileCode: 'happywan-r2v',
      modes: ['reference'],
      maxInputImages: 50,
      aspectRatios,
      videoInputs: {
        reference: {
          field: 'referenceImages',
          maxImages: 50,
          clientMaxImages: 5,
        },
      },
      referenceClips: ATLAS_HAPPYWAN_REFERENCE_CLIPS,
      note: `Up to 50 images, 10 videos and 10 audio clips (videos and audio 45 seconds combined each). Cite them by position as 图1, 视频1 and 音频1. Audio can be used on its own. Atlas also bills each second of reference video at the output rate, which this estimate leaves out. ${pricing}`,
    },
  ];
}

/**
 * Kling 4.0 Flash on Atlas, read 2026-11-19 from
 * `/models/kwaivgi/kling-v4.0-flash/{text,image,reference}-to-video/llms.txt`,
 * their schemas under static.atlascloud.ai/model/schema/, and the catalog API.
 * 720p only, 3–20 seconds, default 10. Image mode is one first frame with no
 * `aspect_ratio`; reference mode takes 10 images cited as `@image_1`.
 *
 * **Rate: $0.0857 / s for every variant, Atlas's calculator** (2026-12-07,
 * on the owner's request; the calculator wins over the home page). Re-read that
 * day:
 * - The calculator (`POST /api/v1/model/calculate`, `{model, duration,
 *   resolution}`): 5 s is $0.42861 on an origin of $0.6123, so $0.085722/s on
 *   $0.12246/s with `discount: "70"`, for text, image and reference alike.
 *   That is the charge, and the rate stored here, rounded to $0.0857.
 * - llms.txt: $0.0857/s (text- and image-to-video), $0.0659/s (reference); the
 *   reference figure is not what the calculator bills, so it is not used.
 * - Home page card: "standard price of $0.094 per second". Not the rate.
 * The discount has no end date, so it is not a window (the P-Video-Edit
 * lesson) and `model-promotions.ts` has none.
 *
 * Not offered: `video-edit` (input seconds are billed and the formula is
 * unpublished, as on Kling 4.0 Edit), reference videos (billed as input),
 * subjects and voices. Subjects re-read 2026-12-08 from the reference llms.txt:
 * documented as on Kling 4.0 (`@element_N`, array order), left off for the same
 * reason: inline subjects are stored in the Atlas account with no documented
 * delete.
 */
function kling40Flash(): ProviderModel[] {
  const shared = {
    kind: 'video' as const,
    label: 'Kling 4.0 Flash',
    price: '$0.0857 / s',
    rate: { per: 'second' as const, usd: 0.0857 },
    duration: { type: 'range' as const, min: 3, max: 20, default: 10 },
    sizes: [{ label: '720p', preset: '720p' }],
    // 26,000 English / 11,000 non-English characters, as on Kling 4.0.
    maxPromptLength: 11_000,
  };
  const pricing = 'Priced at $0.0857 / s, what Atlas’s calculator bills.';
  return [
    {
      ...shared,
      id: 'kwaivgi/kling-v4.0-flash/text-to-video',
      fileCode: 'kling-4_0-flash-t2v',
      modes: ['text'],
      aspectRatios: ['16:9', '9:16', '1:1', '21:9'],
      note: `Fast 720p Kling in 3–20 second clips. ${pricing}`,
    },
    {
      ...shared,
      id: 'kwaivgi/kling-v4.0-flash/image-to-video',
      aspectRatios: [], // The output shape comes from the first frame.
      fileCode: 'kling-4_0-flash-i2v',
      modes: ['image'],
      maxInputImages: 1,
      videoInputs: { image: { field: 'frameImages', maxImages: 1 } },
      note: `Fast 720p Kling from one first frame, which sets the output shape. ${pricing}`,
    },
    {
      ...shared,
      id: 'kwaivgi/kling-v4.0-flash/reference-to-video',
      fileCode: 'kling-4_0-flash-r2v',
      modes: ['reference'],
      maxInputImages: 10,
      aspectRatios: ['16:9', '9:16', '1:1', '21:9'],
      videoInputs: { reference: { field: 'referenceImages', maxImages: 10, clientMaxImages: 10, promptSyntax: 'at-image-underscore-index' } },
      note: `Up to 10 image references, cited as @image_1. Atlas’s 15-reference limit includes videos and subjects; this integration accepts images. ${pricing}`,
    },
  ];
}

/**
 * Kling 4.5 Preview on Atlas, added 2026-12-15. Read that day from
 * https://www.atlascloud.ai/models/kwaivgi/kling-v4.5-preview/{text-to-video,image-to-video},
 * their schemas at static.atlascloud.ai/model/schema/kwaivgi-kling-v4.5-preview-
 * {text-to-video,image-to-video}.json, llms.txt, the public catalog at
 * `https://api.atlascloud.ai/api/v1/models`, and Atlas's read-only quote
 * endpoint (`POST https://api.atlascloud.ai/api/v1/model/calculate`).
 * The page calls it a Preview ("early access upstream; pricing and limits may
 * change"), and the note says so.
 *
 * - Fields are the ones `atlas.ts` already sends: `prompt`, `duration`
 *   (integer 3–45, default 10, billed for the length requested), `resolution`
 *   (`480p` or `1080p`, default `1080p`), text-to-video's `aspect_ratio`
 *   (16:9 default, 9:16, 1:1, 4:3, 3:4, 21:9), and image-to-video's `image`
 *   (first keyframe) and `last_image` (last keyframe). Image-to-video has no
 *   ratio: the clip follows the frame (`SHAPE_FROM_FIRST_FRAME`, and
 *   `aspectRatios: []` as on Kling 4.0 Flash). Frames are JPG/PNG up to 30 MB,
 *   at least 300 px, between 2:5 and 5:2. Its prompt is optional; the text
 *   route's is required. Up to 52,000 English or 22,000 non-English
 *   characters, so the cap is the non-English 22,000, as Kling 4.0 Flash does.
 * - Output: H.264 at 24 fps, 1080p is 1888×1072 and 480p 848×480, always with
 *   a stereo AAC soundtrack. There is no on/off field, so no `supportsAudio`
 *   (the switch would put `audio` in a request no Atlas body maps).
 * - Image-to-video accepts `image`, `last_image` or both. A first frame alone
 *   is Image mode and first plus last is First & last frame; a last frame
 *   alone is valid at Atlas but is not a mode here, as on HappyWan.
 * - `1080p` is first: it is the vendor default, and the first size is what an
 *   absent or unknown choice resolves to and is priced at.
 *
 * **Rate: the calculator's billed price, per second** ($0.06006 at 480p,
 * $0.22386 at 1080p; 3 s $0.18018 / $0.67158, 10 s $0.6006 / $2.2386, 45 s
 * $2.7027 / $10.0737), the same for text and image and for one frame or two.
 * The model page's table prints the same two figures. That price carries
 * Atlas's launch discount (`discount: "70"`, 30% off a list `origin_price` of
 * $0.0858/s at 480p and $0.3198/s at 1080p), which has **no published end**,
 * so by the repo rule it is not a window, and as on Kling 4.0 Flash, HappyWan
 * and GPT Image 2.6 (until its Giveback) the stored rate is what is billed,
 * rounded up so an estimate never understates: $0.0601 and $0.2239. Not the
 * rate: llms.txt's "$0.0601 per second" (480p only) and the catalog API's
 * 0.06 actual / 0.086 origin (480p, rounded). Kling 4.5 is not in the Giveback.
 *
 * Not offered: `kwaivgi/kling-v4.5-preview/draft-complete`. It takes
 * `{model, draft_id, resolution: "1080p"}` and nothing else: the prompt and
 * length come from a completed 480p prediction of the same account within 14
 * days, and this app has no two-step "finish a draft" flow for Atlas. Its
 * price is from the catalog API only (list $0.32/s, billed $0.224/s, as the
 * page's "Try it" card shows); the calculator refuses to quote it without a
 * real completed draft id, so that figure is **unverified** by the calculator.
 */
function kling45Preview(): ProviderModel[] {
  const shared = {
    kind: 'video' as const,
    label: 'Kling 4.5 Preview',
    price: '$0.0601 / s @ 480p · $0.2239 @ 1080p',
    rate: { per: 'second' as const, usdByResolution: { '480p': 0.0601, '1080p': 0.2239 } },
    duration: { type: 'range' as const, min: 3, max: 45, default: 10 },
    sizes: [
      { label: '1080p', preset: '1080p' },
      { label: '480p', preset: '480p' },
    ],
    // 52,000 English / 22,000 non-English characters.
    maxPromptLength: 22_000,
  };
  const pricing = 'Priced at $0.0601 / s at 480p and $0.2239 at 1080p, what Atlas’s calculator bills with its launch discount, which has no end date (list $0.0858 and $0.3198). A preview: Atlas says pricing and limits may change. Every clip has a stereo soundtrack.';
  return [
    {
      ...shared,
      id: 'kwaivgi/kling-v4.5-preview/text-to-video',
      fileCode: 'kling-4_5-preview-t2v',
      modes: ['text'],
      aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
      note: `Early access to Kling 4.5: 3–45 second clips at 480p or 1080p. ${pricing}`,
    },
    {
      ...shared,
      id: 'kwaivgi/kling-v4.5-preview/image-to-video',
      fileCode: 'kling-4_5-preview-i2v',
      // `last_image` is optional, so one still opens the clip and two bookend it.
      // A last frame alone is valid at Atlas but is not a mode here.
      modes: ['image', 'frames'],
      maxInputImages: 2,
      videoInputs: {
        image: { field: 'frameImages', maxImages: 1 },
        frames: { field: 'frameImages', maxImages: 2 },
      },
      aspectRatios: [], // The output shape comes from the frame.
      note: `Kling 4.5 from a first frame, or a first and last frame, 3–45 seconds. The clip keeps the image’s shape. ${pricing}`,
    },
  ];
}

/**
 * Kling Image 4.0 on Atlas, read 2026-11-19 from
 * `/models/kwaivgi/kling-image-v4.0/text-to-image/llms.txt`, its schema and
 * its readme under static.atlascloud.ai/model/. There is no `/edit` endpoint:
 * `text-to-image` itself takes up to 10 `reference_images`, so one entry
 * covers both modes. The body is `resolution` (`2k`/`4k`/`8k`), `aspect_ratio`
 * and `num_images`, with no pixel pair.
 *
 * **These are LIST prices**, from the readme's rate table and the calculator's
 * `origin_price`: $0.063 at 2K, $0.094 at 4K, and $0.003 per reference image,
 * every one billed (one reference at 2K quotes $0.066, three quote $0.072).
 * Atlas currently takes 10% off all of it (`discount: "90"`: $0.0567, $0.0846,
 * $0.0027; llms.txt rounds 2K to $0.057) and names no end date, so the
 * discount is not stored. `KLING_IMAGE_40_QUOTED_USD` keeps what was quoted.
 *
 * Not offered: 8K ($0.157 list), `image-set` (2–10 related images in one
 * request; every image path here returns one result) and `long-image`.
 * Runware lists the same model as `klingai:kling-image@4.0` at the same list
 * prices, so there is no second copy of it there.
 */
export const KLING_IMAGE_40_QUOTED_USD = { '2k': 0.0567, '4k': 0.0846, inputImage: 0.0027 } as const;

function klingImage40(): ProviderModel[] {
  return [
    {
      id: 'kwaivgi/kling-image-v4.0/text-to-image',
      label: 'Kling Image 4.0',
      fileCode: 'kling-image-4_0',
      kind: 'image',
      modes: ['text', 'image'],
      price: '$0.063 / image @ 2K · $0.094 @ 4K + $0.003 / input image',
      rate: { usdByResolution: { '2k': 0.063, '4k': 0.094 }, per: 'image', inputImageUsd: 0.003 },
      sizes: [{ label: '2K', preset: '2k' }, { label: '4K', preset: '4k' }],
      maxInputImages: 10,
      note: 'Kling’s image model: legible text in the picture and up to 10 references, cited as @image_1. List price is $0.063 at 2K and $0.094 at 4K, plus $0.003 for every reference. Atlas currently quotes 10% off with no end date, so a run can cost a little less. Image sets and 8K are not offered here.',
    },
  ];
}

const ATLAS_MODELS: ProviderModel[] = [
  {
    id: 'black-forest-labs/flux-schnell',
    label: 'FLUX.1 [schnell]',
    fileCode: 'flux-1-schnell',
    kind: 'image',
    modes: ['text', 'image'],
    price: '$0.003 / image',
    rate: { usd: 0.003, per: 'image' },
    maxInputImages: 1,
    // Atlas's email of 2026-12-25 (03:53 UTC): twelve older models "stop
    // working on Wednesday, December 30 at 08:00 UTC (12:00 AM PT)", this one
    // among them, replacement `z-image/turbo` (or FLUX 3 text-to-image, not in
    // this catalog). The model page and llms.txt do not carry the date. It
    // stays runnable until then; after it the picker hides it, `defaultModel`
    // and `resolveModel` hand its default and stored selections to Z-Image
    // Turbo, and the Worker refuses new jobs for it. The entry itself stays,
    // because saved jobs, ledger rows and library cards still name it.
    retirement: { at: Date.parse('2026-12-30T08:00:00Z'), label: 'Dec 30', replacedBy: 'z-image/turbo' },
  },
  {
    id: 'z-image/turbo',
    label: 'Z-Image Turbo',
    fileCode: 'z-image-turbo',
    kind: 'image',
    // Text only. Its schema (static.atlascloud.ai/model/schema/z-image-turbo.json
    // and llms.txt, read 2026-12-25) names `prompt`, `size` (512–2048 a side),
    // `seed`, `prompt_extend` and the sync/base64 switches: no `image`, no
    // `num_images` and no safety field. Atlas drops a field the schema does not
    // name in silence, so an image listed here would be paid for and ignored.
    modes: ['text'],
    // $0.015 on Atlas's calculator (origin and billed, discount 100) and in
    // llms.txt on 2026-12-25. The $0.005 stored before was stale.
    price: '$0.015 / image',
    rate: { usd: 0.015, per: 'image' },
  },
  {
    id: 'qwen-image-3.0/text-to-image',
    label: 'Qwen-Image 3.0',
    fileCode: 'qwen-image-3_0',
    kind: 'image',
    modes: ['text'],
    price: '$0.04 / image',
    rate: { usd: 0.04, per: 'image' },
  },
  {
    id: 'qwen-image-3.0/edit',
    label: 'Qwen-Image 3.0 Edit',
    fileCode: 'qwen-image-3_0-edit',
    kind: 'image',
    modes: ['image'],
    price: '$0.04 / image',
    rate: { usd: 0.04, per: 'image' },
    maxInputImages: 1,
  },
  // Ahead of 5.0 Pro so the current Seedream is the first one in the list.
  ...seedream55(),
  {
    id: 'bytedance/seedream-v5.0-pro/text-to-image',
    label: 'Seedream v5.0 Pro',
    fileCode: 'seedream-v5_0-pro',
    kind: 'image',
    modes: ['text'],
    // atlas.ts always submits the 1.5K size tier, regardless of the shared
    // studio imageSize setting. Do not charge the unused 2K tier here.
    price: '$0.036 / image @ 1.5K',
    rate: { usd: 0.036, per: 'image' },
    note: 'The previous Seedream flagship, kept as a fallback for Seedream 5.5. Strong prompt adherence and in-image typography, at one 1.5K size.',
  },
  {
    id: 'bytedance/seedream-v5.0-pro/edit',
    label: 'Seedream v5.0 Pro Edit',
    fileCode: 'seedream-v5_0-pro-edit',
    kind: 'image',
    modes: ['image'],
    price: '$0.036 / image @ 1.5K + $0.003 / extra reference',
    // https://www.atlascloud.ai/docs/more-models/bytedance/seedream-v5.0-pro-edit/generateImage
    // First input is included; additional inputs are charged (read 2026-09-07).
    rate: { usd: 0.036, per: 'image', extraInputImageUsd: 0.003 },
    maxInputImages: 10,
    note: 'The previous Seedream editor, kept as a fallback for Seedream 5.5 Edit. It needs at least one reference. The first is included in the price; each one after it adds $0.003.',
  },
  {
    id: 'ltx-2.3-quality/text-to-video',
    label: 'LTX 2.3 Quality',
    fileCode: 'ltx-2_3-quality',
    kind: 'video',
    modes: ['text'],
    price: '$0.002 / s',
    rate: { usd: 0.002, per: 'second' },
    // No durations on purpose: this model takes num_frames, not seconds, so the
    // control is hidden and no duration is sent.
    sizes: [
      { label: 'Landscape 16:9', preset: 'landscape_16_9' },
      { label: 'Portrait 9:16', preset: 'portrait_9_16' },
      { label: 'Square', preset: 'square_hd' },
    ],
    note: 'Length is fixed by the model — it counts frames rather than seconds.',
  },
  {
    id: 'bytedance/seedance-v1-pro-fast/image-to-video',
    label: 'Seedance v1 Pro Fast',
    fileCode: 'seedance-v1-pro-fast',
    kind: 'video',
    modes: ['image'],
    price: '$0.009 / s',
    rate: { usd: 0.009, per: 'second' },
    maxInputImages: 1,
    // Documented options run 2–12; these are the stops worth offering.
    durations: [4, 5, 6, 8, 10, 12],
    sizes: [
      { label: '480p', preset: '480p' },
      { label: '720p', preset: '720p' },
      { label: '1080p', preset: '1080p' },
    ],
  },
  // The only models here with native audio and a character-reference mode.
  ...seedance20Tier('mini'),
  ...seedance20Tier('fast'),
  ...seedance25(),
  // The cheaper 2.5 lane. List rates; its dated sale is applied at call time.
  ...seedance25Flash(),
  // Alibaba's 45-second model. List rates; reference video seconds are billed on top.
  ...happyWan(),
  // Nano Banana 3 (2026-12-15). List rates; its Giveback sale is applied at call time.
  ...atlasNanoBanana3(),
  // Developer editions — same weights, cheaper ids. See the block above.
  ...nanoBanana21Developer(),
  ...nanoBanana2Developer('full'),
  ...nanoBanana2Developer('lite'),
  ...gptImage26('sunburst'),
  ...gptImage26('flare'),
  ...gptImage25Developer('sunburst'),
  ...gptImage25Developer('flare'),
  ...seedream50Flash(),
  ...maiImage26(),
  ...klingImage40(),
  ...minimaxH3Developer(),
  ...kling40(),
  ...kling40Flash(),
  // Kling 4.5 Preview (2026-12-15). Older models that take the same modes sit
  // above it, so the first-match fallback for every mode is unchanged.
  ...kling45Preview(),
  // Added 2026-09-29 from Atlas's LTX-2 / Luma drop. See each block above.
  ...ltx2('2.3', 'fast'),
  ...ltx2('2.3', 'pro'),
  ...ltx2('2.5', 'fast'),
  ...ltx2('2.5', 'pro'),
  ...lumaRay32(),
  ...lumaRay32Edits(),
  flux3EditVideo(),
  ...lumaUni1('standard'),
  ...lumaUni1('max'),
  // Read 2026-10-16 from
  // https://www.atlascloud.ai/models/kwaivgi/kling-video-o3-pro/video-edit/llms.txt
  // Authoritative price is $0.143/s. The $0.168 figure on that page is fal's
  // vendor rate, which Atlas says does not apply. Source MP4/MOV, 3–10s,
  // 700–4553px, ratio 0.4–2.5, 200MB, 24–60 fps (fps is not measured here).
  // Output is 1080P. Images ≤ 4. Prompt syntax <<<video_1>>> / <<<image_1>>>.
  {
    id: 'kwaivgi/kling-video-o3-pro/video-edit',
    label: 'Kling O3 Pro Edit',
    fileCode: 'kling-o3-pro-edit',
    kind: 'video',
    modes: ['edit'],
    price: '$0.143 / s',
    rate: { per: 'second', usd: 0.143 },
    videoEdit: {
      sizes: [],
      rate: { per: 'second', usd: 0.143 },
      maxImages: 4,
      minSeconds: 3,
      maxSeconds: 10,
      maxBytes: 200_000_000,
      mimes: ['video/mp4', 'video/quicktime'],
      requireMeasurement: true,
      sourceBounds: { minEdge: 700, maxEdge: 4553, minRatio: 0.4, maxRatio: 2.5 },
      maxPromptLength: 2500,
      promptSyntax: 'triple-angle',
      namesSource: true,
      outputLabel: '1080P',
      references: { images: { max: 4, wire: 'images' } },
      controls: [{
        key: 'keepOriginalSound',
        label: 'Keep original sound',
        kind: 'boolean',
        defaultValue: true,
        description: 'Leaves the source audio in the edit. On unless you turn it off.',
      }],
      note: 'Address the source as <<<video_1>>> and images as <<<image_1>>>. Output is 1080P. Frame rate 24–60 is required by the model and is not read from the file here. $0.143 per second.',
    },
  },
  // https://www.atlascloud.ai/models/kwaivgi/kling-video-o3-std/video-edit/llms.txt
  // Authoritative price is $0.107/s, not the $0.126 vendor figure. Output is 720P.
  {
    id: 'kwaivgi/kling-video-o3-std/video-edit',
    label: 'Kling O3 Standard Edit',
    fileCode: 'kling-o3-std-edit',
    kind: 'video',
    modes: ['edit'],
    price: '$0.107 / s',
    rate: { per: 'second', usd: 0.107 },
    videoEdit: {
      sizes: [],
      rate: { per: 'second', usd: 0.107 },
      maxImages: 4,
      minSeconds: 3,
      maxSeconds: 10,
      maxBytes: 200_000_000,
      mimes: ['video/mp4', 'video/quicktime'],
      requireMeasurement: true,
      sourceBounds: { minEdge: 700, maxEdge: 4553, minRatio: 0.4, maxRatio: 2.5 },
      maxPromptLength: 2500,
      promptSyntax: 'triple-angle',
      namesSource: true,
      outputLabel: '720P',
      references: { images: { max: 4, wire: 'images' } },
      controls: [{
        key: 'keepOriginalSound',
        label: 'Keep original sound',
        kind: 'boolean',
        defaultValue: true,
        description: 'Leaves the source audio in the edit. On unless you turn it off.',
      }],
      note: 'Address the source as <<<video_1>>> and images as <<<image_1>>>. Output is 720P. Frame rate 24–60 is required by the model and is not read from the file here. $0.107 per second.',
    },
  },
  // https://www.atlascloud.ai/models/alibaba/wan-2.7/video-edit/llms.txt
  // Authoritative price is a flat $0.10/s. The 1.5× 1080P line is in the
  // vendor section Atlas says does not apply, so both tiers use $0.10.
  // Images ≤ 3. Optional driving audio. Resolution 720P or 1080P.
  // The ratio field is `ratio`. Duration 0 matches the source; otherwise 2–10.
  {
    id: 'alibaba/wan-2.7/video-edit',
    label: 'Wan 2.7 Edit',
    fileCode: 'wan-2_7-edit',
    kind: 'video',
    modes: ['edit'],
    price: '$0.10 / s',
    rate: { per: 'second', usd: 0.1 },
    videoEdit: {
      sizes: [{ label: '1080P', preset: '1080P' }, { label: '720P', preset: '720P' }],
      rate: { per: 'second', usd: 0.1 },
      maxImages: 3,
      minSeconds: 2,
      maxSeconds: 10,
      maxBytes: 100_000_000,
      mimes: ['video/mp4', 'video/quicktime'],
      requireMeasurement: true,
      aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
      // The video-edit page names `audio` and publishes no size. The bound is
      // Wan 2.7 driving audio from the image-to-video reference: wav/mp3,
      // 2–30s, 15 MB.
      // https://help.aliyun.com/en/model-studio/image-to-video-general-api-reference
      references: {
        images: { max: 3, wire: 'images' },
        audio: true,
        audioLimit: {
          max: 1,
          minSeconds: 2,
          maxSeconds: 30,
          maxTotalSeconds: 30,
          maxBytes: 15_000_000,
          accept: ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave', 'audio/x-wav'],
          formatsLabel: 'MP3 or WAV',
          token: 'Audio',
        },
      },
      controls: [
        {
          key: 'outputDuration',
          label: 'Output duration',
          kind: 'select',
          defaultValue: 0,
          description: 'Match source keeps the input length. Any other value clips from the start.',
          options: [
            { label: 'Match source', value: 0 },
            ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((value) => ({ label: `${value} seconds`, value })),
          ],
        },
        {
          key: 'promptExtend',
          label: 'Expand prompt',
          kind: 'boolean',
          defaultValue: true,
        },
        {
          key: 'negativePrompt',
          label: 'Negative prompt',
          kind: 'text',
          maxLength: 500,
          description: 'Up to 500 characters. Leave blank to omit it.',
        },
      ],
      note: 'Up to 3 reference images, and an optional driving audio clip. $0.10 per second at 720P and at 1080P. A background job is required so the source has a hosted address.',
    },
  },
];

/**
 * GPT Image 2.6 on Comet, read 2026-11-21 from the public catalog at
 * `https://api.cometapi.com/api/models`. It lists `gpt-image-2.6-sunburst` on
 * `/v1/images/generations` and `/v1/images/edits`, and its pricing note names
 * `gpt-image-2.6-flare` beside it at the same token rates: text input $4.00,
 * image input $6.40 and image output $24.00 per million, 20% under OpenAI's.
 * No per-image price is published, so these stay `metered` with no rate, as
 * GPT Image 2 was. It replaces GPT Image 2, which OpenAI retires on 2027-02-10.
 */
const cometGptImage26 = (variant: 'sunburst' | 'flare'): ProviderModel => ({
  id: `gpt-image-2.6-${variant}`,
  label: `GPT Image 2.6 ${variant === 'sunburst' ? 'Sunburst' : 'Flare'}`,
  fileCode: `gpt-image-2_6-${variant}`,
  kind: 'image',
  modes: ['text'],
  price: 'metered',
  note: `${variant === 'sunburst' ? 'Detailed compositions.' : 'The faster of the two.'} Billed by token: $24 per million image-output tokens. Returns base64 directly rather than a URL.`,
});

const COMET_MODELS: ProviderModel[] = [
  cometGptImage26('sunburst'),
  cometGptImage26('flare'),
  {
    id: 'qwen-image',
    label: 'Qwen-Image',
    fileCode: 'qwen-image',
    kind: 'image',
    modes: ['text'],
    price: 'metered',
    note: 'One image per request — the provider rejects n > 1.',
  },
  {
    // https://www.cometapi.com/models/google/nano-banana-3/ — read 2026-12-09.
    // `gemini-nano-banana-3` on Comet's Gemini-native route
    // (`/v1beta/models/{model}:generateContent`, see `comet-gemini.ts`), not
    // the OpenAI-compatible image route. Default group, 20% under Google:
    // input $1.20/M, text and thinking output $6.00/M, image output $24.00/M,
    // so one image is 1120 / 1680 / 3780 / 11340 tokens × $24/M =
    // $0.02688 / $0.04032 / $0.09072 / $0.27216. That is image output only:
    // prompt, reference and thinking tokens are extra and Comet reports no
    // per-run cost, so these are lower bounds the ledger files as estimates.
    // `imageSize` takes the uppercase label as written. The request schema
    // for NB3 on this route is unverified beyond Comet's 2.1 quickstart.
    id: 'gemini-nano-banana-3',
    label: 'Nano Banana 3',
    fileCode: 'nano-banana-3',
    kind: 'image',
    modes: ['text', 'image'],
    price: '$0.02688 / image @ 1K · $0.04032 2K · $0.09072 4K · $0.27216 8K · input and thinking tokens extra',
    rate: { per: 'image', usdByResolution: { '1K': 0.02688, '2K': 0.04032, '4K': 0.09072, '8K': 0.27216 } },
    sizes: ['1K', '2K', '4K', '8K'].map((label) => ({ label, preset: label })),
    maxInputImages: 14,
    imageInput: 'reference',
    note: 'Google’s newest image model on Comet’s Gemini route. Text-to-image, or an edit from up to 14 reference images, at 1K, 2K, 4K or 8K. 20% under Google’s price: $0.027 at 1K up to $0.27 at 8K, plus input and thinking tokens.',
  },
  {
    id: 'seedance-2-5',
    label: 'Seedance 2.5',
    fileCode: 'seedance-2_5',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    // Vendor table: 4–30 seconds.
    durations: [4, 5, 6, 8, 10, 15, 20],
    // Comet takes an exact WxH string; these are the pairs its examples use.
    sizes: [
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '720p · 9:16', preset: '720x1280' },
    ],
  },
  {
    id: 'veo3.1-fast',
    label: 'Veo 3.1 Fast',
    fileCode: 'veo-3_1-fast',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    durations: [4, 6, 8],
    sizes: [
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '720p · 9:16', preset: '720x1280' },
      { label: '1080p · 16:9', preset: '1920x1080' },
      { label: '4K · 16:9', preset: '3840x2160' },
    ],
    note: 'Google Veo 3.1 on the faster route — the vendor’s default pick for short clips.',
  },
  {
    id: 'veo3.1',
    label: 'Veo 3.1',
    fileCode: 'veo-3_1',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    durations: [4, 6, 8],
    sizes: [
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '720p · 9:16', preset: '720x1280' },
      { label: '1080p · 16:9', preset: '1920x1080' },
      { label: '4K · 16:9', preset: '3840x2160' },
    ],
  },
  {
    id: 'sora-2',
    label: 'Sora 2',
    fileCode: 'sora-2',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    durations: [4, 8, 12, 16, 20],
    sizes: [
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '720p · 9:16', preset: '720x1280' },
    ],
    note: 'Longest clips here — up to 20 seconds.',
  },
  {
    id: 'sora-2-pro',
    label: 'Sora 2 Pro',
    fileCode: 'sora-2-pro',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    durations: [4, 8, 12, 16, 20],
    // The Pro sizes plus the standard Sora pair, which Pro also accepts.
    sizes: [
      { label: 'Pro · landscape', preset: '1792x1024' },
      { label: 'Pro · portrait', preset: '1024x1792' },
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '720p · 9:16', preset: '720x1280' },
    ],
  },
  {
    id: 'wan2.7',
    label: 'Wan 2.7',
    fileCode: 'wan-2_7',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    // Documented as an integer 2–15; these are the stops worth offering.
    durations: [4, 5, 6, 8, 10, 15],
    sizes: [
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '720p · 9:16', preset: '720x1280' },
      { label: '1080p · 16:9', preset: '1920x1080' },
      { label: '1080p · 9:16', preset: '1080x1920' },
      { label: '1080p · 1:1', preset: '1440x1440' },
    ],
  },
  {
    id: 'viduq3-turbo',
    label: 'Vidu Q3 Turbo',
    fileCode: 'vidu-q3-turbo',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    // Documented as an integer 1–16.
    durations: [4, 5, 6, 8, 10, 16],
    sizes: [
      { label: '540p · 16:9', preset: '960x528' },
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '1080p · 16:9', preset: '1920x1080' },
    ],
    note: 'Landscape only — the vendor lists no portrait size for Vidu Q3.',
  },
  {
    id: 'minimax-h3',
    label: 'MiniMax H3',
    fileCode: 'minimax-h3',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    // Documented as an integer 5–15.
    durations: [5, 6, 8, 10, 15],
    sizes: [
      { label: '768P · 16:9', preset: '1344x768' },
      { label: '768P · 9:16', preset: '768x1344' },
      { label: '768P · 1:1', preset: '768x768' },
      { label: '768P · 3:4', preset: '768x1024' },
      { label: '768P · 21:9', preset: '1536x672' },
      { label: '2K · 16:9', preset: '2560x1440' },
      { label: '2K · 9:16', preset: '1440x2560' },
      { label: '2K · 1:1', preset: '1440x1440' },
    ],
    note: 'The widest choice of shapes here, including 21:9 and vertical 2K.',
  },
  {
    id: 'happyhorse-1.1',
    label: 'HappyHorse 1.1',
    fileCode: 'happyhorse-1_1',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    // Documented as an integer 3–15.
    durations: [4, 5, 6, 8, 10, 15],
    sizes: [
      { label: 'Landscape · 720p', preset: '1280x720' },
      { label: 'Landscape · 1080p', preset: '1920x1080' },
      { label: 'Portrait · 720p', preset: '720x1280' },
      { label: 'Portrait · 1080p', preset: '1080x1920' },
      { label: 'Square', preset: '1440x1440' },
      { label: 'Classic landscape', preset: '1440x1080' },
      { label: 'Classic portrait', preset: '1080x1440' },
      { label: 'Wide landscape 21:9', preset: '2520x1080' },
      { label: 'Wide portrait', preset: '1080x2520' },
    ],
  },
  {
    id: 'flux-3',
    label: 'FLUX 3 Video',
    fileCode: 'flux-3-video',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    // Documented as an integer 5–20, default 10.
    durations: [5, 6, 8, 10, 15, 20],
    sizes: [
      { label: '720p', preset: '1280x720' },
      { label: '1080p', preset: '1920x1080' },
    ],
  },
  {
    id: 'doubao-seedance-2-0-mini',
    label: 'Seedance 2.0 Mini',
    fileCode: 'seedance-2_0-mini',
    kind: 'video',
    modes: ['text', 'image'],
    price: 'metered',
    maxInputImages: 1,
    // Vendor table: 4–15 seconds.
    durations: [4, 5, 6, 8, 10, 15],
    sizes: [
      { label: '720p · 16:9', preset: '1280x720' },
      { label: '720p · 9:16', preset: '720x1280' },
    ],
  },
  {
    // Read 2026-10-13 from
    // https://apidoc.cometapi.com/api/video/runway/official-format/generate-a-video-from-a-video
    // Price from https://www.cometapi.com/models/runway/aleph2/ : $0.224/s standard,
    // $0.448 minimum. ProRes, PNG sequences and 10-bit are published higher and
    // are not offered here. The API reference itself does not list a price.
    id: 'aleph2',
    label: 'Runway Aleph 2',
    fileCode: 'aleph-2',
    kind: 'video',
    modes: ['edit'],
    price: '$0.224 / s · $0.448 minimum',
    rate: { per: 'second', usd: 0.224, minimumUsd: 0.448 },
    videoEdit: {
      sizes: [],
      rate: { per: 'second', usd: 0.224, minimumUsd: 0.448 },
      protocol: 'runway',
      maxImages: 0,
      maxSeconds: 30,
      requireMeasurement: true,
      aspectRatios: ['16:9', '4:3', '3:2', '1:1', '2:3', '3:4', '9:16', '21:9'],
      maxPromptLength: 1000,
      note: 'Edits a source clip of up to 30 seconds. An optional target aspect ratio letterboxes the frame. Standard output is $0.224 per second with a $0.448 minimum; a short clip still costs the minimum. Timed guidance images are not a control here. A browser upload is a data URI up to 5 MB; a larger clip runs as a background job.',
    },
  },
];

/** PiAPI PAYG rates, https://piapi.ai/docs/llms.txt (2026-09-07). */
export const PIAPI_MODELS: ProviderModel[] = [
  {
    id: 'nano-banana-2', label: 'Nano Banana 2', fileCode: 'nano-banana-2', kind: 'image',
    modes: ['text', 'image'], maxInputImages: 14,
    sizes: ['1K', '2K', '4K'].map(preset => ({ label: preset, preset })),
    price: '$0.06 / 1K · $0.08 / 2K · $0.12 / 4K',
    rate: { per: 'image', usdByResolution: { '1K': 0.06, '2K': 0.08, '4K': 0.12 } },
    note: 'Up to 14 references. Browser reference uploads require PiAPI Creator or higher.',
  },
  {
    id: 'veo-3.1-fast', label: 'Veo 3.1 Fast', fileCode: 'veo-3_1-fast', kind: 'video',
    modes: ['text', 'image', 'frames'], maxInputImages: 2, durations: [8, 6, 4],
    videoInputs: { image: { field: 'frameImages', maxImages: 1 }, frames: { field: 'frameImages', maxImages: 2 } },
    sizes: ['720p', '1080p'].map(preset => ({ label: preset, preset })),
    supportsAudio: true, aspectRatios: ['16:9', '9:16'],
    price: '$0.06/sec silent · $0.09/sec with audio',
    rate: { per: 'second', usdByResolution: { '720p': 0.06, '1080p': 0.06 }, audioUsdByResolution: { '720p': 0.09, '1080p': 0.09 } },
  },
  {
    id: 'kling-3-omni', label: 'Kling 3 Omni', fileCode: 'kling-3-omni', kind: 'video',
    modes: ['text', 'image', 'frames', 'reference'], maxInputImages: 5,
    duration: { type: 'range', min: 3, max: 15, default: 5 },
    videoInputs: { image: { field: 'frameImages', maxImages: 1 }, frames: { field: 'frameImages', maxImages: 2 }, reference: { field: 'referenceImages', maxImages: 5, promptSyntax: 'at-image-underscore-index' } },
    sizes: ['720p', '1080p'].map(preset => ({ label: preset, preset })),
    supportsAudio: true, aspectRatios: ['16:9', '9:16', '1:1'],
    price: '$0.10/sec silent / $0.15/sec audio at 720p · $0.15/sec silent / $0.20/sec audio at 1080p',
    rate: { per: 'second', usdByResolution: { '720p': 0.10, '1080p': 0.15 }, audioUsdByResolution: { '720p': 0.15, '1080p': 0.20 } },
    // Elements, read 2026-12-08 from https://piapi.ai/docs/kling-api/kling-3-omni-api.md:
    // the Omni task takes `images` (`@image_1`) only; no elements field.
    note: 'Address subjects as @image_1, @image_2, etc. Browser uploads require PiAPI Creator or higher.',
  },
];

export const PROVIDER_MODELS: Record<ProviderId, ProviderModel[]> = {
  runware: RUNWARE_MODELS,
  atlas: ATLAS_MODELS,
  comet: COMET_MODELS,
  piapi: PIAPI_MODELS,
};

/**
 * Default per provider and media kind — the cheapest entry that covers both
 * modes — as chosen before any dated retirement. Read it through
 * `defaultModel`, which answers for the time it is asked: Atlas's image
 * default is FLUX.1 [schnell] until its removal at 2026-12-30T08:00:00Z and
 * Z-Image Turbo from then on. A value read once at import would outlive that
 * instant in a Worker or a tab left open.
 */
export const DEFAULT_MODELS: Record<ProviderId, Record<MediaKind, string>> = {
  runware: { image: 'runware:z-image@turbo', video: 'lightricks:ltx@2.5-fast' },
  atlas: { image: 'black-forest-labs/flux-schnell', video: 'ltx-2.3-quality/text-to-video' },
  comet: { image: 'gpt-image-2.6-sunburst', video: 'seedance-2-5' },
  piapi: { image: 'nano-banana-2', video: 'veo-3.1-fast' },
};

/**
 * Models that have left a catalog. Saved jobs, library cards and stored
 * settings still name them, so the label and filename code are kept; none is
 * selectable, and `resolveModel` sends a stored selection to `replacedBy`.
 *
 * Comet's `gpt-image-2` is retired by OpenAI on 2027-02-10 and was replaced
 * here on 2026-11-21.
 */
const PAST_PROVIDER_MODELS: Partial<Record<ProviderId, Record<string, Pick<ProviderModel, 'label' | 'fileCode'> & { replacedBy: string }>>> = {
  comet: {
    'gpt-image-2': { label: 'GPT Image 2', fileCode: 'gpt-image-2', replacedBy: 'gpt-image-2.6-sunburst' },
  },
};

export function pastProviderModel(provider: ProviderId, id: string | undefined) {
  return id ? PAST_PROVIDER_MODELS[provider]?.[id] : undefined;
}

export function modelsFor(provider: ProviderId, kind: MediaKind): ProviderModel[] {
  return PROVIDER_MODELS[provider].filter((model) => model.kind === kind);
}

export function findModel(provider: ProviderId, id: string): ProviderModel | undefined {
  return PROVIDER_MODELS[provider].find((model) => model.id === id);
}

/**
 * Seconds a generated-length edit renders when the request names one, or the
 * catalog default when it does not. Luma restyle's body sends that default, so
 * the button and the ledger have to as well: billing the source length instead
 * charges a 10s file for a 5s render.
 */
export function generatedEditSeconds(model: ProviderModel | undefined, outputDuration: number | undefined): number | undefined {
  if (!model?.videoEdit?.outputDurationIsGenerated) return undefined;
  if (typeof outputDuration === 'number' && outputDuration > 0) return outputDuration;
  const fallback = model.videoEdit.controls?.find((entry) => entry.key === 'outputDuration')?.defaultValue;
  return typeof fallback === 'number' && fallback > 0 ? fallback : 5;
}

/** Resolve only the catalog-advertised video input contract for a model/mode. */
export function resolveVideoInput(
  provider: ProviderId,
  modelId: string,
  mode: ProviderMode
): ProviderVideoInputCapability | undefined {
  if (mode === 'text' || mode === 'edit') return undefined;
  const model = findModel(provider, modelId);
  if (!model || model.kind !== 'video' || !model.modes.includes(mode)) return undefined;
  const declared = model.videoInputs?.[mode];
  if (declared) return declared;
  if (model.maxInputImages === undefined) return undefined;
  return {
    field: 'frameImages',
    maxImages: mode === 'frames' ? Math.min(2, model.maxInputImages) : model.maxInputImages,
  };
}

/**
 * The duration control as one input mode sees it. Only a `range` narrows, and
 * only where the model names a tighter ceiling for that mode: HeyGen Video 1.0
 * is 5–30 seconds from text and 5–15 from references.
 */
export function modeDuration(
  model: Pick<ProviderModel, 'duration' | 'maxSecondsByMode' | 'minSecondsByMode'> | undefined,
  mode?: ProviderMode
): ProviderModel['duration'] {
  const duration = model?.duration;
  const cap = mode ? model?.maxSecondsByMode?.[mode] : undefined;
  // Vidu Q4 Preview also raises the floor in some modes (4 s from text).
  const floor = mode ? model?.minSecondsByMode?.[mode] : undefined;
  if (duration?.type !== 'range') return duration;
  const tighterMax = cap !== undefined && cap < duration.max;
  const tighterMin = floor !== undefined && floor > duration.min;
  if (!tighterMax && !tighterMin) return duration;
  const min = tighterMin ? floor : duration.min;
  const max = tighterMax ? cap : duration.max;
  return { ...duration, min, max, default: Math.min(max, Math.max(min, duration.default)) };
}

/**
 * The size list as one input mode sees it. The labels (the stored value and
 * the rate key) never change; only the pixels a label reads can. Vidu Q4
 * Preview's reference run has its own 25 pairs, a few pixels off the text
 * ones, and the adapter swaps them in (`viduQ4ReferencePair`).
 */
export function modeSizes(model: Pick<ProviderModel, 'id' | 'sizes'> | undefined, mode?: ProviderMode): ProviderSize[] | undefined {
  if (model?.id === VIDU_Q4_MODEL) return viduQ4SizesFor(mode);
  return model?.sizes;
}

/**
 * The clip length to actually send. A model that lists lengths rejects anything
 * outside the list, so a stale or foreign value snaps to the closest one it
 * does accept rather than failing at the vendor. `undefined` means this model
 * has no seconds control and the field must be omitted.
 */
export function resolveDuration(
  provider: ProviderId,
  modelId: string,
  requested?: number,
  /** The input mode, for a model whose ceiling depends on it. */
  mode?: ProviderMode
): number | undefined {
  const metadata = findModel(provider, modelId);
  const duration = modeDuration(metadata, mode);
  if (duration?.type === 'options' && duration.values.length > 0) {
    if (requested === undefined) return duration.values[0];
    return duration.values.reduce((best, value) =>
      Math.abs(value - requested) < Math.abs(best - requested) ? value : best
    );
  }
  if (duration?.type === 'range') {
    const value = requested === undefined ? duration.default : Math.round(requested);
    return Math.min(duration.max, Math.max(duration.min, value));
  }
  const allowed = metadata?.durations;
  if (!allowed || allowed.length === 0) return undefined;
  if (requested === undefined) return allowed[0];
  return allowed.reduce((best, value) =>
    Math.abs(value - requested) < Math.abs(best - requested) ? value : best
  );
}

/**
 * Resolve a requested model to one this provider actually serves for the kind.
 * A stale persisted preference (model retired, or copied from another provider)
 * falls back to the default rather than failing at the vendor.
 */
/**
 * The output size to actually send, by its label. An unknown or stale label
 * falls back to the model's first documented size rather than to a
 * general-purpose default the model may not accept.
 */
export function resolveSize(
  provider: ProviderId,
  modelId: string,
  requestedLabel?: string
): ProviderSize | undefined {
  const model = findModel(provider, modelId);
  // Edit models such as Atlas Wan publish sizes only on `videoEdit`. Falling
  // back to the first top-level size would drop a 720P choice and let the
  // vendor render its own default.
  const sizes = model?.sizes?.length ? model.sizes : model?.videoEdit?.sizes;
  if (!sizes || sizes.length === 0) return undefined;
  return sizes.find((size) => size.label === requestedLabel) ?? sizes[0];
}

/**
 * The model a dated retirement hands a stored selection or a default to, once
 * its instant has passed. Only a successor in the same catalog, of the same
 * kind, still current, and taking at least one of the retired model's input
 * modes qualifies, so the hand-over never crosses a provider or a medium.
 * Runware Wan 2.6 Flash (image only) names Wan 3.0, which is reference-only
 * here, so it gets none and keeps the plain "hidden unless selected" rule.
 * Undefined before the instant, and for every model without a retirement.
 */
export function retirementSuccessor(provider: ProviderId, id: string | undefined, at = Date.now()): ProviderModel | undefined {
  const retired = id ? findModel(provider, id) : undefined;
  if (!retired?.retirement?.replacedBy || !hasRetired(retired, at)) return undefined;
  const successor = findModel(provider, retired.retirement.replacedBy);
  if (!successor || successor.kind !== retired.kind || successor.deprecated || hasRetired(successor, at)) return undefined;
  return successor.modes.some((mode) => retired.modes.includes(mode)) ? successor : undefined;
}

/** The default for a provider and kind at `at`, past any dated retirement of the listed one. */
export function defaultModel(provider: ProviderId, kind: MediaKind, at = Date.now()): string {
  const listed = DEFAULT_MODELS[provider][kind];
  return retirementSuccessor(provider, listed, at)?.id ?? listed;
}

/**
 * Resolve a requested model to one this provider actually serves for the kind,
 * at `at`. A model that left the catalog goes to its `PAST_PROVIDER_MODELS`
 * successor, one past its dated retirement to `retirementSuccessor`, and a
 * stale or foreign id to the default. Never used to look up a job that has
 * already been submitted: polling, settling and history read the stored id
 * through `findModel`, so a FLUX.1 [schnell] job keeps its own model and price.
 */
export function resolveModel(provider: ProviderId, kind: MediaKind, requested?: string, at = Date.now()): string {
  const current = requested && (pastProviderModel(provider, requested)?.replacedBy ?? retirementSuccessor(provider, requested, at)?.id ?? requested);
  const known = current && findModel(provider, current);
  if (known && known.kind === kind) return known.id;
  return defaultModel(provider, kind, at);
}

/**
 * Why a new run of a model past its dated retirement is refused, or null.
 * The vendor no longer serves it, so a job would be reserved and then fail.
 */
export function retiredModelMessage(provider: ProviderId, id: string, at = Date.now()): string | null {
  const model = findModel(provider, id);
  if (!model?.retirement || !hasRetired(model, at)) return null;
  const successor = model.retirement.replacedBy ? findModel(provider, model.retirement.replacedBy) : undefined;
  return `${model.label} was retired by the vendor on ${model.retirement.label}.${successor ? ` Use ${successor.label} (${successor.id}) instead.` : ' Pick another model.'}`;
}
