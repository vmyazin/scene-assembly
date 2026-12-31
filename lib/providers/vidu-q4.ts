// lib/providers/vidu-q4.ts
/**
 * Vidu Q4 Preview on Runware: the limits, list prices and `allOf` rules its
 * `schema.json` states, kept in one dependency-free place so the catalog, the
 * Runware adapter, the Worker and the tests read the same ones. Read
 * 2026-12-31 from https://runware.ai/docs/models/vidu-q4-preview (page,
 * `schema.json`, `examples.json`). No paid call was made.
 *
 * One AIR, `vidu:q4@preview`, `taskType: videoInference`, status live. The
 * inputs pick the task (`x-modes`):
 *
 * - text: a prompt and one of 25 exact `width`/`height` pairs;
 * - `inputs.frameImages`: a first frame, or a first and last frame (one or two
 *   plain image strings; the schema refuses a lone `last`). `resolution`
 *   (`540p`, `720p`, `1080p`, `2K`, `4K`) then picks the tier and the frame
 *   sets the shape; `width`/`height` are refused beside a frame;
 * - `inputs.referenceImages`: 1–14 `{image, tag}` objects, each tag starting
 *   with `@` and unique, with one of 25 exact pairs that differ from the text
 *   ones. The prompt mentions each tag followed by a space;
 * - `inputs.referenceAudios` beside reference images: 1–3 UUIDs or URLs, "each
 *   one is a voice sample for the reference image in the same position". Three
 *   audios need three images, two need two; audio needs an image.
 *
 * Other `allOf` rules: frames never beside reference images or audio;
 * `resolution` only with frames; `positivePrompt` (1–20,000) required without
 * frames, and with a first and last frame too; `duration` a whole 3–16
 * seconds, but 4–15 for text and for a first and last frame; `settings` holds
 * only `audio` (default on).
 *
 * Price: per second of the requested duration, by tier, audio or not:
 * 540p $0.045, 720p $0.08, 1080p $0.08, 2K $0.16, 4K $0.32 (`x-pricing`). The
 * four examples all bill $0.40, five seconds at 720p or 1080p, including a
 * 1080p reference run with two images and a voice clip, so references and
 * voices add nothing. "You pay for the duration you asked for", even when a
 * text or first-and-last-frame clip runs up to half a second longer.
 */
import {
  RUNWARE_VIDU_Q4_MODEL,
  RUNWARE_VIDU_Q4_REFERENCE_DIMENSIONS,
  RUNWARE_VIDU_Q4_TEXT_DIMENSIONS,
  isViduQ4,
  type ViduQ4Ratio,
  type ViduQ4Tier,
} from './output-size';
import type { ProviderMode, ProviderSize } from './types';

export const VIDU_Q4_MODEL = RUNWARE_VIDU_Q4_MODEL;
export { isViduQ4 };

/** The `resolution` enum, spelled as the schema spells it. Also the catalog's tier labels. */
export const VIDU_Q4_TIERS: readonly ViduQ4Tier[] = ['540p', '720p', '1080p', '2K', '4K'];

/** LIST prices per second (no sale on the page). 720p and 1080p cost the same. */
export const VIDU_Q4_LIST_USD: Record<ViduQ4Tier, number> = {
  '540p': 0.045, '720p': 0.08, '1080p': 0.08, '2K': 0.16, '4K': 0.32,
};

export const VIDU_Q4_LIMITS = {
  referenceImages: 14,
  referenceAudios: 3,
  frameImages: 2,
  maxPrompt: 20_000,
} as const;

/** `duration`: a whole 3–16, default 5; text and a first and last frame are held to 4–15. */
export const VIDU_Q4_SECONDS = { min: 3, max: 16, default: 5 } as const;
export const VIDU_Q4_SHORT_SECONDS = { min: 4, max: 15 } as const;

/** Catalog order: the vendor default tier (720p) first, the two common frames first per tier. */
const CATALOG_TIERS: readonly ViduQ4Tier[] = ['720p', '540p', '1080p', '2K', '4K'];
const CATALOG_RATIOS: readonly ViduQ4Ratio[] = ['16:9', '9:16', '1:1', '4:3', '3:4'];

function sizesFrom(table: typeof RUNWARE_VIDU_Q4_TEXT_DIMENSIONS): ProviderSize[] {
  return CATALOG_TIERS.flatMap((tier) => CATALOG_RATIOS.map((ratio) => {
    const [width, height] = table[tier][ratio];
    return { label: `${tier} · ${ratio}`, width, height };
  }));
}

/** The catalog's sizes: the text pairs. The labels are the rate keys and the stored value. */
export const VIDU_Q4_SIZES: ProviderSize[] = sizesFrom(RUNWARE_VIDU_Q4_TEXT_DIMENSIONS);

/**
 * The same labels with the pairs a reference run sends, so the size control
 * reads the pixels the vendor returns in that mode. The stored value and the
 * rate stay the label.
 */
export const VIDU_Q4_REFERENCE_SIZES: ProviderSize[] = sizesFrom(RUNWARE_VIDU_Q4_REFERENCE_DIMENSIONS);

const pairKey = (width: unknown, height: unknown) => `${String(width)}x${String(height)}`;
const TEXT_PAIRS = new Set(VIDU_Q4_SIZES.map((size) => pairKey(size.width, size.height)));
const REFERENCE_PAIRS = new Set(VIDU_Q4_REFERENCE_SIZES.map((size) => pairKey(size.width, size.height)));

/**
 * The reference run's pair for a size the caller resolved from the catalog
 * (a text pair): same tier, same shape. A pair that is already a reference
 * pair is kept. Undefined for anything else.
 */
export function viduQ4ReferencePair(width: number, height: number): readonly [number, number] | undefined {
  if (REFERENCE_PAIRS.has(pairKey(width, height))) return [width, height];
  const index = VIDU_Q4_SIZES.findIndex((size) => size.width === width && size.height === height);
  if (index < 0) return undefined;
  const reference = VIDU_Q4_REFERENCE_SIZES[index];
  return [reference.width!, reference.height!];
}

/** The size list as one input mode sees it (the reference pairs in reference mode). */
export function viduQ4SizesFor(mode: ProviderMode | undefined): ProviderSize[] {
  return mode === 'reference' ? VIDU_Q4_REFERENCE_SIZES : VIDU_Q4_SIZES;
}

/** The length range a run accepts: 4–15 s for text and for a first and last frame, else 3–16 s. */
export function viduQ4Seconds(run: { frames: number; references: number }): { min: number; max: number } {
  const { min, max } = run.frames >= 2 || (run.frames === 0 && run.references === 0) ? VIDU_Q4_SHORT_SECONDS : VIDU_Q4_SECONDS;
  return { min, max };
}

/**
 * One reason the vendor would refuse this finished `videoInference` body, or
 * null. The adapter checks every body against it before anything is sent.
 */
export function viduQ4TaskError(task: Record<string, unknown>): string | null {
  const inputs = (task.inputs && typeof task.inputs === 'object' ? task.inputs : {}) as Record<string, unknown>;
  const unknownInput = Object.keys(inputs).find((key) => key !== 'frameImages' && key !== 'referenceImages' && key !== 'referenceAudios');
  if (unknownInput) return `Vidu Q4 Preview does not take ${unknownInput}.`;
  const list = (key: string): unknown[] => (Array.isArray(inputs[key]) ? inputs[key] as unknown[] : []);
  const frames = list('frameImages');
  const images = list('referenceImages');
  const audios = list('referenceAudios');
  if (frames.length > 0 && (images.length > 0 || audios.length > 0)) return 'Vidu Q4 Preview cannot take frame images beside reference images or voices.';
  if (frames.length > VIDU_Q4_LIMITS.frameImages) return 'Vidu Q4 Preview takes a first frame, or a first and last frame.';
  if (frames.some((frame) => typeof frame !== 'string' || !frame)) return 'Vidu Q4 Preview takes each frame as one image.';
  if (images.length > VIDU_Q4_LIMITS.referenceImages) return `Vidu Q4 Preview takes up to ${VIDU_Q4_LIMITS.referenceImages} reference images.`;
  const tags = new Set<string>();
  for (const item of images) {
    const entry = item as { image?: unknown; tag?: unknown } | null;
    if (!entry || typeof entry !== 'object' || typeof entry.image !== 'string' || !entry.image || typeof entry.tag !== 'string' || !/^@\S+$/.test(entry.tag)) {
      return 'Each Vidu Q4 Preview reference is an image with a tag that starts with @.';
    }
    if (tags.has(entry.tag)) return `The tag ${entry.tag} is used twice. Each reference needs its own.`;
    tags.add(entry.tag);
  }
  if (audios.length > VIDU_Q4_LIMITS.referenceAudios) return `Vidu Q4 Preview takes up to ${VIDU_Q4_LIMITS.referenceAudios} voice clips.`;
  if (audios.some((audio) => typeof audio !== 'string' || !audio)) return 'Each Vidu Q4 Preview voice clip is a stored audio id or URL.';
  if (audios.length > 0 && images.length < audios.length) {
    return `Each voice clip speaks for the reference image in the same position, so ${audios.length} voice clip${audios.length === 1 ? ' needs a reference image' : `s need ${audios.length} reference images`}.`;
  }

  const prompt = task.positivePrompt;
  if (prompt !== undefined && (typeof prompt !== 'string' || prompt.length < 1 || prompt.length > VIDU_Q4_LIMITS.maxPrompt)) return 'Vidu Q4 Preview prompts can be 1 to 20,000 characters.';
  if (prompt === undefined && (frames.length === 0 || frames.length >= 2)) return 'Vidu Q4 Preview needs a prompt unless one first frame is attached.';

  const hasPair = task.width !== undefined || task.height !== undefined;
  if (frames.length > 0) {
    if (hasPair) return 'Vidu Q4 Preview takes its shape from the frame. Send a resolution, not a width and height.';
    if (task.resolution !== undefined && !VIDU_Q4_TIERS.includes(task.resolution as ViduQ4Tier)) return 'Vidu Q4 Preview renders 540p, 720p, 1080p, 2K or 4K.';
  } else {
    if (task.resolution !== undefined) return 'Vidu Q4 Preview takes a resolution only with a frame image.';
    const pairs = images.length > 0 ? REFERENCE_PAIRS : TEXT_PAIRS;
    if (!hasPair || !pairs.has(pairKey(task.width, task.height))) {
      return images.length > 0
        ? 'Vidu Q4 Preview takes only the reference-run width and height pairs its page lists.'
        : 'Vidu Q4 Preview takes only the text-run width and height pairs its page lists.';
    }
  }

  if (task.duration !== undefined) {
    const { min, max } = viduQ4Seconds({ frames: frames.length, references: images.length });
    const seconds = task.duration;
    if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < min || seconds > max) {
      return `Vidu Q4 Preview renders a whole ${min} to ${max} seconds ${frames.length >= 2 ? 'from a first and last frame' : frames.length === 1 ? 'from a first frame' : images.length > 0 ? 'from references' : 'from text'}.`;
    }
  }

  if (task.settings !== undefined) {
    const settings = task.settings as Record<string, unknown>;
    const stray = Object.keys(settings).find((key) => key !== 'audio');
    if (stray) return `Vidu Q4 Preview has no ${stray} setting.`;
    if (settings.audio !== undefined && typeof settings.audio !== 'boolean') return 'The audio switch is on or off.';
  }
  return null;
}
