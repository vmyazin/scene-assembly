// lib/providers/types.ts
import type { ModerationLevel } from '../moderation/level';
/**
 * Shared shapes for the aggregator providers (Runware, Atlas Cloud, CometAPI).
 *
 * These three are the same thing wearing different clothes: a keyed HTTP API in
 * front of hundreds of third-party models, returning media as a URL. The
 * differences — task arrays vs prediction IDs vs OpenAI shapes — stay inside the
 * adapters, so the route, the job store, and the UI speak one vocabulary.
 *
 * Dependency-free and safe to import from client components: the adapters that
 * hold `fetch` calls live in their own modules.
 */

export type ProviderId = 'runware' | 'atlas' | 'comet' | 'piapi';

export type MediaKind = 'image' | 'video';

/** What a model can be fed. Mirrors the video workspace's own mode names. */
export type ProviderMode = 'text' | 'image' | 'frames' | 'reference' | 'edit';

export type VideoInputField = 'frameImages' | 'referenceImages';
/** `triple-angle` is Atlas Kling's `<<<video_1>>>` / `<<<image_1>>>`. */
export type VideoPromptSyntax = 'image-index' | 'at-image-index' | 'at-image-underscore-index' | 'triple-angle';

/**
 * How an edit model's reference stills are shaped. Absent means the flat
 * image list counted by `maxImages`. Each block is omitted when the model
 * does not take that input, so the tray can hide it.
 */
export interface EditReferenceSpec {
  /** `absent` means the vendor schema has no prompt field. */
  prompt?: 'required' | 'optional' | 'absent';
  images?: { max: number; wire: 'image_urls' | 'reference_image_url' | 'images' | 'reference_image' };
  /** Kling elements: one frontal still plus 1–3 angle stills. Combined with images. */
  elements?: {
    minAngles: number;
    maxAngles: number;
    combinedMax: number;
    /**
     * The vendor documents an element as a character (a subject's identity)
     * and names how the prompt addresses it: `at-element-index` is `@Element1`,
     * `@Element2`, in the order of the `elements` array. Where set, a cast
     * compiles to one element per character: the master as the frontal still
     * and up to `maxAngles` angle views (lib/characters/compile.ts). Set only
     * where the Model's own page says so, with the URL and the date it was read.
     */
    characters?: 'at-element-index';
  };
  /** Luma: keyframes and a start frame are mutually exclusive. */
  keyframes?: { max: number; startImage: boolean };
  persons?: { min: number; max: number };
  litSphere?: boolean;
  audio?: boolean;
  /**
   * File bounds for driving audio. The Atlas video-edit page names the field
   * and does not publish a size; this carries the published Wan 2.7 driving-audio
   * bound so a huge file is refused before a job is reserved.
   */
  audioLimit?: ReferenceClipLimit;
  /** Kling O3's `shot_type` is the constant `customize`. Sent, not offered as a choice. */
  shotTypeCustomize?: boolean;
}

/** A scalar edit setting the vendor accepts on top of resolution and aspect. */
export interface EditControl {
  key: string;
  label: string;
  kind: 'boolean' | 'select' | 'text' | 'number';
  description?: string;
  defaultValue?: string | number | boolean;
  options?: readonly { label: string; value: string | number }[];
  min?: number;
  max?: number;
  maxLength?: number;
  /**
   * `tray` means the reference tray edits this value. Model controls do not
   * draw it: a per-image pin is not a scalar widget. The key still feeds the
   * settings allow-list and the agent schema.
   */
  surface?: 'tray';
}

export interface ProviderVideoInputCapability {
  field: VideoInputField;
  maxImages: number;
  clientMaxImages?: number;
  /** Ordered opening, intermediate, and closing frames, rather than subject references. */
  orderedKeyframes?: boolean;
  promptSyntax?: VideoPromptSyntax;
  /**
   * The vendor documents a stored-media id (Runware's `mediaUUID`, from its
   * `mediaStorage` upload) as accepted in this field in place of image bytes.
   * Set only where the Model's own page says so, with the URL and the date it
   * was read. A cast whose views are sent by id is not bound by the data-URI
   * cap `clientMaxImages` exists for (lib/characters/compile.ts).
   */
  mediaIds?: true;
  /**
   * The vendor documents one request carrying a true first frame
   * (`frameImages`) together with these reference images. Shot chaining tier 2
   * (lib/characters/compile.ts) opens a shot on the previous one's last frame
   * and still sends the cast only where this is set. Set only on a `reference`
   * entry, only where the Model's own page says so, with the URL and the date
   * it was read: most pages say the two "cannot be used" together.
   */
  combinesWithFrames?: true;
}

/**
 * One reference video or audio clip a model will accept. Counts and durations
 * are the vendor's; `maxBytes` may be tighter when the upload path cannot
 * carry the vendor's full file size.
 */
export interface ReferenceClipLimit {
  max: number;
  minSeconds: number;
  maxSeconds: number;
  maxTotalSeconds: number;
  maxBytes: number;
  accept: readonly string[];
  formatsLabel: string;
  token: 'Video' | 'Audio';
  minEdge?: number;
  maxEdge?: number;
  minRatio?: number;
  maxRatio?: number;
  minPixels?: number;
  maxPixels?: number;
  minFps?: number;
  maxFps?: number;
}

/** Reference video and/or audio. Absent means the model has no such input. */
export interface ReferenceClipsCapability {
  /** Modes that may send these clips. Frame and edit modes stay off: those inputs mean something else. */
  modes: ProviderMode[];
  /** Seedance 2.0 refuses audio unless an image or a reference video is also attached. */
  audioRequiresVisual: boolean;
  /**
   * One budget across reference images, videos and audio together, where the
   * vendor publishes one. FLUX 3.1 Video: "Files (total): up to 8 across
   * referenceImages, referenceVideos, referenceAudios". Absent means each list
   * is bounded by its own `max` only.
   */
  maxFiles?: number;
  video?: ReferenceClipLimit;
  audio?: ReferenceClipLimit;
  /**
   * The one audio clip is the soundtrack the video is made to (Runware's
   * `inputs.audio`), not a reference (`inputs.referenceAudios`). LTX-2.3 Pro.
   * The audio sets the clip's length, so a run with it carries no `duration`
   * and no `settings.audio` (the vendor refuses both), is priced from the
   * audio's own length at `ProviderModel.audioToVideoRate`, and may sit beside
   * frame images. `maxSecondsByTier` tightens `audio.maxSeconds` per size tier
   * (LTX-2.3 Pro: 10 s at 2K and 4K). Absent means audio is a reference.
   */
  drivingAudio?: { maxSecondsByTier?: Record<string, number> };
  /**
   * Each audio clip is the voice of the reference image in the same position
   * (Vidu Q4 Preview's `inputs.referenceAudios`), not a clip the prompt cites:
   * the first clip speaks for `@Image1`, and N clips need at least N images.
   * Sent as plain UUIDs or URLs. Implies `audioRequiresVisual`.
   */
  voicesForImages?: true;
}

/**
 * One output size a video model actually accepts. Vendors express this two
 * ways: explicit pixels (Runware publishes a table of exact width/height pairs
 * per model architecture) or a named preset (Atlas `resolution`, Comet `size`).
 * Both live here so the picker can offer whatever the model really takes.
 */
export interface ProviderSize {
  label: string;
  width?: number;
  height?: number;
  /** Vendor preset string, when the API names sizes instead of measuring them. */
  preset?: string;
}

/** `480p · 16:9` → `480p`; a bare `720p` stays `720p`. */
export function sizeTier(label: string): string {
  return label.split('·')[0].trim();
}

/**
 * The key a size's published rate is filed under.
 *
 * Two vendors name a size two ways. Atlas gives each one an API preset, and
 * its rate table is keyed by that (`1080p-SR`, not the `1080p (upscaled)` the
 * label shows). Runware publishes only a label, `480p · 16:9`, whose leading
 * tier is the thing its per-second price is quoted at. Reading the preset
 * first and the tier second lets one rate table serve both, so the two
 * families cannot drift into separate lookups.
 */
export function sizeRateKey(size: ProviderSize): string {
  return size.preset ?? sizeTier(size.label);
}

/** Published prices; a missing resolution must never fall back to the cheapest tier. */
export type ProviderRate = {
  per: 'image' | 'second' | 'video';
  /** The first reference is included; subsequent references are billed once per request. */
  extraInputImageUsd?: number;
  /**
   * How many references `extraInputImageUsd` leaves unbilled. Absent means one.
   * HeyGen Video 1.0 includes the first two.
   */
  includedInputImages?: number;
  /**
   * Every reference is billed, the first included (Seedream 5.5: `count × rate`).
   * Not the same rule as `extraInputImageUsd`, and a rate sets one or the other.
   */
  inputImageUsd?: number;
  audioUsdByResolution?: Record<string, number>;
  /**
   * Floor applied after `usd × seconds`. Aleph 2 publishes $0.224/s and still
   * charges $0.448 for a clip shorter than two seconds.
   */
  minimumUsd?: number;
  /**
   * A table per rendering quality, keyed by the quality's wire value and then
   * by size tier like `usdByResolution`. Ideogram 4.6 prices four qualities at
   * two sizes. A request that names no quality reads `usdByResolution`, which
   * is the vendor default quality's table. A quality that does not publish a
   * tier (very low above 2K) leaves it out, and that run prices as unknown.
   */
  usdByQuality?: Record<string, Record<string, number>>;
  /**
   * The tier is decided by the output's pixel count, not by a size the caller
   * names (Ideogram 4.6 Precise Edit returns the source's own dimensions).
   * Ascending; the first entry whose `maxPixels` covers the output wins, and
   * the last has none. An unknown pixel count prices at the last, dearest tier.
   */
  pixelTiers?: readonly { key: string; maxPixels?: number }[];
} & (
  | { usd: number; usdByResolution?: never }
  | { usd?: never; usdByResolution: Record<string, number> }
);

/**
 * A dated removal the vendor has announced. `at` is the first instant the
 * model no longer runs, stored as the vendor states it (not rounded to a UTC
 * day). `label` is the short date the badge prints, the UTC date of `at`
 * ("Feb 28" for Runware's 2027-02-28 16:00 UTC, which is Mar 1 00:00 UTC+8).
 */
export interface ModelRetirement {
  at: number;
  label: string;
  /** Vendor model id of the suggested successor, offered in the badge tooltip. */
  replacedBy?: string;
}

export interface ProviderModel {
  /** The vendor's own identifier, verbatim. Never construct one of these. */
  id: string;
  label: string;
  /**
   * Still runnable. The picker draws a badge; `label` stays the name a saved
   * job and `list_models` already use.
   */
  deprecated?: boolean;
  /**
   * The vendor has announced this model's removal but it still runs. The
   * picker draws a "Retiring" badge until the instant passes, after which the
   * model counts as retired exactly like `deprecated` (see `lib/models/retired.ts`).
   */
  retirement?: ModelRetirement;
  /**
   * Short code appended to download filenames, so a saved file says which model
   * made it: `neon-tiger-in-the-rain-wan-2_7.mp4`. Lowercase, hyphen-separated,
   * with a version's decimal point written as `_` (`2.7` → `2_7`) so it reads
   * apart from the word separators. Unique within a provider.
   */
  fileCode: string;
  kind: MediaKind;
  /** Input modes the model accepts. */
  modes: ProviderMode[];
  /**
   * The vendor's published price, as a display string — units differ per
   * provider (per image, per megapixel, per second of video), so this is copy,
   * not arithmetic. `undefined` means the vendor meters it without a flat rate.
   */
  price?: string;
  /**
   * Published price as arithmetic for the spend ledger. Resolution tables
   * cover only verified tiers; unsupported settings record as unknown.
   */
  rate?: ProviderRate;
  /**
   * Published rate for a run made from references, when the vendor prices it
   * apart from text and first-frame runs (HeyGen Video 1.0). Absent means
   * `rate` covers reference mode too. On an image model it prices the `image`
   * input mode: Ideogram 4.6 publishes an image-to-image table beside its
   * text-to-image one.
   */
  referenceRate?: ProviderRate;
  /**
   * Published rate for a run driven by an audio track
   * (`referenceClips.drivingAudio`), which the vendor prices apart from text
   * and frame runs (LTX-2.3 Pro's "Audio to video" rows). Priced per second of
   * the audio, which is the output's length. Not `rate.audioUsdByResolution`:
   * that is the price of generating sound, keyed off the audio switch.
   */
  audioToVideoRate?: ProviderRate;
  /**
   * Seedance 2.5 draft preview: 480p now, finalize later by draft ID at 1080p.
   * Not `videoEdit.draftRate`, which is a cheaper render with no second step.
   */
  draftPreview?: boolean;
  videoEdit?: {
    sizes: ProviderSize[];
    /**
     * Published arithmetic. Absent when the vendor page does not state a rate
     * for this edit — an example cost with no duration is not a rate, and the
     * ledger stays unknown.
     */
    rate?: ProviderRate;
    maxImages: number;
    draftRate?: ProviderRate;
    /** Same draft preview as `draftPreview`, for edit mode. */
    draftPreview?: boolean;
    /**
     * Published source-length ceiling. Absent when the page does not state one;
     * the picker must not invent a cap.
     */
    maxSeconds?: number;
    minSeconds?: number;
    /** Vendor file cap. Absent means the application cap in `video-edit.ts`. */
    maxBytes?: number;
    /** Source MIME types this model accepts. Absent means MP4, MOV and WebM. */
    mimes?: readonly string[];
    /**
     * Read duration and frame size from the file before a job is reserved.
     * Seedance still accepts an unreadable container, because its draft path
     * is the one that prices from the file; Kling and Aleph refuse it so a
     * clip the vendor will reject never reserves.
     */
    requireMeasurement?: boolean;
    sourceBounds?: {
      minEdge?: number;
      maxEdge?: number;
      minPixels?: number;
      maxPixels?: number;
      minRatio?: number;
      maxRatio?: number;
    };
    /** Optional output shape. Aleph 2 letterboxes to `targetAspectRatio`. */
    aspectRatios?: string[];
    /** Vendor prompt cap, when it is tighter than the shared 20,000. */
    maxPromptLength?: number;
    /** Vendor prompt floor, when a one-character prompt would be rejected. */
    minPromptLength?: number;
    /**
     * Submit and poll protocol. `runway` is Comet's `/runwayml/v1/video_to_video`
     * and `/runwayml/v1/tasks/{id}`. Absent means the provider's ordinary video route.
     */
    protocol?: 'runway';
    outputLabel?: string;
    promptSyntax?: VideoPromptSyntax;
    /**
     * The vendor's prompt names the source clip `@Video1`. Kling O3 does;
     * Kling O1 only names images and elements, so the source line must not
     * invent `@Video1` for it.
     */
    namesSource?: boolean;
    /**
     * Runware edit body. `frame-anchors` is inputs.frameImages.
     * `kling-reference` is inputs.referenceImages plus optional keepOriginalSound.
     * `kling-preserve-audio` is the same input with settings.preserveAudio.
     * Absent stays the Seedance / P-Video path.
     */
    transport?: 'frame-anchors' | 'kling-reference' | 'kling-preserve-audio';
    /** Pins for `transport: 'frame-anchors'`. `frame` and `timestamp` are mutually exclusive. */
    frameAnchors?: {
      frames: readonly ('first' | 'last' | '0' | '-1')[];
      timestamp: { min: number; max: number; step: number };
    };
    /** Fixed preset sent with the source. Kling Omni 4K's edit example sends `4k`. */
    outputResolution?: string;
    /** The prompt does not name images with @Image. Seedance still does. */
    plainReferences?: boolean;
    /**
     * Estimate from the measured source length before reserve. A Runware cost
     * on the finished task still replaces that estimate.
     */
    measureForPrice?: boolean;
    /**
     * The selected output length is what the model generates and bills.
     * Wan clips a longer request back to the source; Luma Ray restyle does not,
     * so the shorter-of-the-two rule would undercharge a 10s request on a short clip.
     */
    outputDurationIsGenerated?: boolean;
    /** The edit has no “keep the source frame” choice. A target ratio is required. */
    requireAspectRatio?: boolean;
    note?: string;
    /** Structured references. The flat `maxImages` tray stays when this is absent. */
    references?: EditReferenceSpec;
    /** Extra settings this edit accepts. Keys not listed here are refused. */
    controls?: readonly EditControl[];
  };
  /** Conservative prompt character limit accepted by every supported language. */
  maxPromptLength?: number;
  /** Vendor prompt floor, when a one-character prompt would be refused (LTX-2.3 Pro: 2). */
  minPromptLength?: number;
  /** Max reference images the model accepts, when the vendor documents one. */
  maxInputImages?: number;
  /** Per-mode video input contracts, when a model has more than the legacy frame input. */
  videoInputs?: Partial<Record<Exclude<ProviderMode, 'text'>, ProviderVideoInputCapability>>;
  /**
   * Reference video and reference audio. Separate from `videoInputs`, which is
   * images, and from `videoEdit`, which is a source clip to change in place.
   */
  referenceClips?: ReferenceClipsCapability;
  /**
   * How this model takes an input image. Runware splits the two: older
   * checkpoints start from `inputs.seedImage` (with `strength`), while the
   * newer editing models require `inputs.referenceImages` and have no seedImage
   * at all. Sending the wrong one is rejected, so it is per model, not global.
   */
  imageInput?: 'seed' | 'reference';
  /**
   * Background choices the image endpoint actually publishes. Transparent
   * forces PNG on the wire, because JPEG cannot carry the alpha channel.
   */
  backgrounds?: readonly { label: string; value: 'auto' | 'opaque' | 'transparent' }[];
  /**
   * What an attached image is for, where an image model gives one image more
   * than one role (P-Image-2: references, a precise edit of one image, or a
   * style to borrow). Image mode only; text mode has no image to assign. The
   * control value travels as `referenceUse` (studio config, agent `values`,
   * `ImageRequest`), and the adapter turns it into the vendor's own inputs and
   * settings. `default` is the role a request that names none gets. Absent
   * means every attached image is a reference.
   */
  referenceUses?: {
    default: string;
    label?: string;
    note?: string;
    options: readonly { label: string; value: string }[];
  };
  /**
   * Rendering qualities the endpoint publishes, cheapest first, sent as
   * `settings.quality` (or `settings[field]`). Image models and, since
   * FLUX 3.1 Video, Runware video models: the video workspace draws the same
   * select and the video adapter writes the same setting. `default` is the one selected until someone changes
   * it, and it is always written to the request so the estimate and the
   * charge name the same tier. `sizes` lists the size labels a quality can
   * render when that is not all of them: Ideogram 4.6 stops very low at 2K.
   */
  qualities?: {
    default: string;
    options: readonly { label: string; value: string; sizes?: readonly string[] }[];
    /**
     * The request field that carries it, under `settings`. Absent means
     * `quality` (Ideogram 4.6). FLUX 3.1 Image calls its Fast/Quality switch
     * `mode`. The app-side control value stays `quality` either way, so the
     * draft, the agent schema and the ledger have one name for it.
     */
    field?: string;
    /** The control's name where it is not "Quality" (FLUX 3.1: "Mode"). */
    label?: string;
    /** One sentence under the control. Absent means the generic Ideogram note. */
    note?: string;
  };
  /**
   * Clip lengths in seconds this model actually accepts, verbatim from the
   * vendor's parameter reference. Video models reject a length they do not
   * list — Runware's LTX-2 Fast takes only 6, 8 or 10 — so this is a whitelist,
   * not a suggestion. Absent means the model has no seconds-based control at
   * all (Atlas's LTX 2.3 Quality counts frames instead), and the request must
   * leave the field off entirely.
   */
  durations?: number[];
  /** Either a whitelist of options or an integer range for video duration. */
  duration?:
    | { type: 'options'; values: number[] }
    | { type: 'range'; min: number; max: number; default: number };
  /**
   * A tighter ceiling on a `range` duration in one input mode. HeyGen Video
   * 1.0 renders 30 seconds from text or a first frame and 15 from references.
   */
  maxSecondsByMode?: Partial<Record<ProviderMode, number>>;
  /**
   * A higher floor on a `range` duration in one input mode. Vidu Q4 Preview
   * renders 3–16 seconds from a first frame or references and 4–15 from text
   * or a first and last frame (with `maxSecondsByMode` for the 15).
   */
  minSecondsByMode?: Partial<Record<ProviderMode, number>>;
  /**
   * Runware only. With frame images the vendor refuses `width`/`height` and
   * takes the `resolution` tier, because the first frame fixes the shape.
   * `media` extends that to reference images and reference videos (FLUX 3.1
   * Video). Reference audio alone has no shape, so it keeps the pixel pair.
   * Absent keeps the pixel pair.
   */
  tierWithInputs?: 'frames' | 'media';
  /**
   * Output sizes this model accepts, verbatim from the vendor's table. Runware
   * rejects an unlisted width/height with "Unsupported width/height combination
   * for this model architecture" — LTX-2 Fast is 16:9 only — so this is a
   * whitelist as well. First entry is the default.
   */
  sizes?: ProviderSize[];
  supportsAudio?: boolean;
  aspectRatios?: string[];
  note?: string;
}

export interface ImageRequest {
  resolution?: string;
  apiKey: string;
  model: string;
  prompt: string;
  /** Reference images as data URLs (`data:image/png;base64,…`). */
  images?: string[];
  aspectRatio?: string;
  /** GPT Image, Seedream Flash and Seedream 5.5 `background`. Absent leaves the vendor default. */
  background?: 'auto' | 'opaque' | 'transparent';
  /** Which input field this model's references belong in. */
  imageInput?: 'seed' | 'reference';
  /** Rendering quality, for a model whose catalog entry lists `qualities`. */
  quality?: string;
  /** A value from the model's `referenceUses` (P-Image-2). Absent is that list's default. */
  referenceUse?: string;
  /**
   * Inpainting mask, white where the image changes (P-Image-2
   * `inputs.maskImage`, beside one reference in a precise edit). The adapter
   * checks it; no studio surface sends one yet, because no image workspace
   * here has a mask editor.
   */
  maskImage?: string;
  /**
   * Standard omits provider moderation keys. Relaxed asks the adapter to add
   * the one documented key for this model. References force Standard.
   */
  moderation?: ModerationLevel;
}

export interface ImageResult {
  /** Where the provider put the image. Fetched to bytes before the UI sees it. */
  url?: string;
  /** Base64 payload, when the provider returns bytes directly (Comet's GPT models). */
  base64?: string;
  mimeType?: string;
  /** Actual spend, when the provider reports it. */
  cost?: number;
}

export interface VideoRequest {
  draft?: boolean;
  /** Finalize a Seedance draft. Prompt and media must not be sent with it. */
  draftId?: string;
  sourceVideo?: string;
  audio?: boolean;
  apiKey: string;
  model: string;
  prompt: string;
  /** Frame/reference images as data URLs, in order. */
  images?: string[];
  /**
   * Shot chaining tier 2: the true first frame of a reference run, sent as
   * `frameImages` beside `images` as `referenceImages`. Only for a Model whose
   * reference capability `combinesWithFrames`; the caller checks the catalog.
   */
  firstFrame?: string;
  /** Reference videos already stored with the provider (Runware UUID or a hosted URL). */
  referenceVideos?: string[];
  /** Reference audio clips, same transport as reference videos. */
  referenceAudios?: string[];
  durationSeconds?: number;
  /**
   * Rendering quality, for a video model whose catalog entry lists `qualities`
   * (FLUX 3.1 Video's Fast/Quality `settings.mode`). The adapter always writes
   * one, the default when this is absent or unlisted.
   */
  quality?: string;
  /** Explicit pixels, when the model publishes a table of exact sizes. */
  width?: number;
  height?: number;
  /** Vendor preset, when the model names its sizes instead. */
  resolution?: string;
  aspectRatio?: string;
  /** Semantic mode selected by the client; optional for legacy adapter callers. */
  inputMode?: ProviderMode;
  /** Trusted field resolved from the provider catalog; never taken from browser JSON. */
  inputField?: VideoInputField;
  /** See ImageRequest. No video route in v1 is relaxable; the field is ignored there. */
  moderation?: ModerationLevel;
  /**
   * One pin per image for a frame-anchor edit. `null` sends the image unpinned
   * so the vendor places it. Absent means every image is unpinned.
   */
  framePins?: Array<{ frame: 'first' | 'last' | '0' | '-1' } | { timestamp: number } | null>;
  /** Catalog transport. Absent keeps the Seedance / P-Video edit body. */
  editTransport?: 'frame-anchors' | 'kling-reference' | 'kling-preserve-audio';
  /**
   * Vendor keep-original-sound. Omitted means the vendor default, which is on.
   * A Runware edit that lists the control still sends the boolean.
   */
  keepOriginalSound?: boolean;
  /** Fixed output preset from the catalog, not a control the caller picks. */
  outputResolution?: string;
  /** Explicit output length. Wan uses 0 to match the source; Kling 4 requires 3–30. */
  outputDuration?: number;
  /** Measured source length. Wan sends `duration` only when the output is shorter. */
  sourceDurationSeconds?: number;
  negativePrompt?: string;
  promptExtend?: boolean;
  /** Luma Ray restyle strength. One of the vendor's adhere / flex / reimagine steps. */
  strength?: string;
}

export type TaskState = 'queued' | 'running' | 'success' | 'error';

export interface ProviderTask {
  taskId: string;
  state: TaskState;
  /** 0–1 when the provider reports progress. */
  progress?: number;
  urls: string[];
  cost?: number;
  /** Present when a Seedance draft finished. Used to finalize at 1080p. */
  draftId?: string;
  error?: string;
}

/**
 * One adapter per provider. Video is optional only in principle — all three
 * support it today — but the interface keeps image-only providers expressible.
 */
export interface ProviderAdapter {
  id: ProviderId;
  label: string;
  generateImage(request: ImageRequest): Promise<ImageResult>;
  createVideo(request: VideoRequest): Promise<{ taskId: string }>;
  pollVideo(args: { apiKey: string; taskId: string }): Promise<ProviderTask>;
}

/** Thrown by adapters so the route can pass a status through unchanged. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly provider: ProviderId,
    /** The request field the vendor blamed, when it names one (Runware's `errors[].parameter`). */
    public readonly parameter?: string
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/**
 * Credential and quota failures read the same across vendors, and the raw text
 * ("no token provided (request id: …)") is not something to show a user.
 */
export function readableProviderError(
  provider: ProviderId,
  status: number,
  raw: string
): string {
  const name = provider === 'runware' ? 'Runware' : provider === 'atlas' ? 'Atlas Cloud' : provider === 'piapi' ? 'PiAPI' : 'CometAPI';
  const text = raw.toLowerCase();

  if (status === 401 || status === 403 || text.includes('token') || text.includes('api key')) {
    return `Your ${name} API key is invalid or has expired.`;
  }
  if (status === 402 || text.includes('credit') || text.includes('balance') || text.includes('insufficient')) {
    return `Your ${name} account is out of credits.`;
  }
  if (status === 429 || text.includes('rate limit')) {
    return `${name} is rate limiting requests. Wait a moment and try again.`;
  }
  if (text.includes('content policy') || text.includes('safety') || text.includes('nsfw')) {
    return `${name} rejected this prompt or reference image under its content policy.`;
  }
  if (status >= 500) {
    return `${name} is temporarily unavailable. Please try again.`;
  }
  return raw || `${name} rejected the request.`;
}
