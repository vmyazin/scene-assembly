// lib/providers/seedance-2-6.ts
/**
 * Seedance 2.6 and Seedance 2.6 Flash (ByteDance) on Runware: the limits,
 * list prices and `allOf` rules their `schema.json` states, kept in one
 * dependency-free place so the catalog, the Runware adapter and the tests read
 * the same ones. Read 2026-12-21 from
 * https://runware.ai/docs/models/bytedance-seedance-2-6 and
 * https://runware.ai/docs/models/bytedance-seedance-2-6-flash (`schema.json`:
 * `x-pricing`, `x-constraints`, `x-modes`, `allOf`). No paid call was made.
 *
 * One AIR per model; the inputs pick the task:
 *
 * - text (`positivePrompt` 2–50,000 characters, required without inputs);
 * - `inputs.frameImages`: one first frame, or a first and last frame (at most
 *   two; plain items, so one is the first frame and two are first and last;
 *   a lone `last` is refused by the schema's `contains` rule and never sent);
 * - `inputs.referenceImages` / `referenceVideos` / `referenceAudios`, cited in
 *   the prompt as `@Image1`, `@Video1`, `@Audio1`; any one may be alone;
 * - `inputs.video` with `settings.operation: "edit"` (and `duration: "auto"`).
 *
 * The `allOf` rules this file checks before anything is sent:
 *
 * - `frameImages` never beside any reference list or `video`;
 * - `resolution` never beside `width`/`height`;
 * - `frameImages` or `video` forbid `width`/`height`;
 * - `width`/`height` one of the published pairs (`RUNWARE_SEEDANCE_26_DIMENSIONS`);
 * - `operation: edit|extend` needs `video`; `reference` forbids it and needs a
 *   reference list; `edit` forces `duration: "auto"`;
 * - `duration` a whole 4–30 or `"auto"`;
 * - `settings` holds only `audio`, `bitrateMode` and `operation` (no `draft`:
 *   neither page has a draft preview).
 */
import {
  RUNWARE_SEEDANCE_26_DIMENSIONS,
  RUNWARE_SEEDANCE_26_FLASH_MODEL,
  RUNWARE_SEEDANCE_26_MODEL,
  isSeedance26,
} from './output-size';

export const SEEDANCE_26_MODEL = RUNWARE_SEEDANCE_26_MODEL;
export const SEEDANCE_26_FLASH_MODEL = RUNWARE_SEEDANCE_26_FLASH_MODEL;
export { isSeedance26 };

export type Seedance26Tier = '720p' | '1080p' | '4K';

export interface Seedance26Limits {
  label: string;
  /** Size tiers the model renders, as catalog labels. The wire spells 4K `4k`. */
  tiers: readonly Seedance26Tier[];
  referenceImages: number;
  referenceVideos: number;
  referenceAudios: number;
}

/** `inputs.*.maxItems` and the `resolution` enum, per model. */
export const SEEDANCE_26_LIMITS: Record<string, Seedance26Limits> = {
  [SEEDANCE_26_MODEL]: { label: 'Seedance 2.6', tiers: ['720p', '1080p', '4K'], referenceImages: 30, referenceVideos: 10, referenceAudios: 10 },
  [SEEDANCE_26_FLASH_MODEL]: { label: 'Seedance 2.6 Flash', tiers: ['720p', '1080p'], referenceImages: 10, referenceVideos: 5, referenceAudios: 5 },
};

/**
 * Runware's list prices per second of output (`x-pricing.rates`, no sale on
 * either page). "Text/Image to Video" covers text, frames and references;
 * "Video-to-Video" is a run with `inputs.video` (edit), billed per second of
 * the source because the edit's duration is `auto`. Audio does not move the
 * rate: 2.6's own examples bill 720p text-to-video with audio at $1.27 for
 * 5 s and a 6 s first-and-last-frame run without it at $1.53, the same
 * $0.25483 per second either way.
 */
export const SEEDANCE_26_LIST_USD: Record<string, { generate: Partial<Record<Seedance26Tier, number>>; edit: Partial<Record<Seedance26Tier, number>> }> = {
  [SEEDANCE_26_MODEL]: {
    generate: { '720p': 0.25483, '1080p': 0.62726, '4K': 1.0193 },
    edit: { '720p': 0.30492, '1080p': 0.75468, '4K': 1.25453 },
  },
  [SEEDANCE_26_FLASH_MODEL]: {
    generate: { '720p': 0.10237, '1080p': 0.20582 },
    edit: { '720p': 0.12197, '1080p': 0.24503 },
  },
};

export const SEEDANCE_26_PROMPT = { min: 2, max: 50_000 } as const;
export const SEEDANCE_26_SECONDS = { min: 4, max: 30 } as const;

/** The `resolution` value the schema takes for a tier label: `720p`, `1080p`, `4k`. */
export function seedance26Resolution(tier: string): string {
  return tier.toLowerCase();
}

const SETTINGS_KEYS = new Set(['audio', 'bitrateMode', 'operation']);
const OPERATIONS = new Set(['edit', 'extend', 'reference']);

function pairsFor(limits: Seedance26Limits): Set<string> {
  return new Set(limits.tiers.flatMap((tier) => Object.values(RUNWARE_SEEDANCE_26_DIMENSIONS[tier]).map(([w, h]) => `${w}x${h}`)));
}

/**
 * Why Runware would refuse this Seedance 2.6 / 2.6 Flash task, or null.
 * Reads the finished task body, so whatever path built it (text, frames,
 * references, edit) is held to the same schema.
 */
export function seedance26TaskError(task: Record<string, unknown>): string | null {
  const model = String(task.model);
  const limits = SEEDANCE_26_LIMITS[model];
  if (!limits) return 'Not a Seedance 2.6 model.';
  const name = limits.label;
  const inputs = (task.inputs && typeof task.inputs === 'object' ? task.inputs : {}) as Record<string, unknown>;
  const list = (key: string) => (Array.isArray(inputs[key]) ? inputs[key] as unknown[] : []);
  const frames = list('frameImages');
  const images = list('referenceImages');
  const videos = list('referenceVideos');
  const audios = list('referenceAudios');
  const video = inputs.video;
  const references = images.length + videos.length + audios.length;
  const settings = (task.settings && typeof task.settings === 'object' ? task.settings : {}) as Record<string, unknown>;
  const operation = settings.operation;

  for (const key of Object.keys(inputs)) {
    if (!['frameImages', 'referenceImages', 'referenceVideos', 'referenceAudios', 'video'].includes(key)) return `${name} takes no inputs.${key}.`;
  }
  if (frames.length > 2) return `${name} takes a first frame, or a first and last frame.`;
  if (frames.length > 0 && (references > 0 || video !== undefined)) {
    return `${name} cannot take frame images beside reference images, video, audio or a source video.`;
  }
  if (images.length > limits.referenceImages) return `${name} takes up to ${limits.referenceImages} reference images.`;
  if (videos.length > limits.referenceVideos) return `${name} takes up to ${limits.referenceVideos} reference videos.`;
  if (audios.length > limits.referenceAudios) return `${name} takes up to ${limits.referenceAudios} reference audio clips.`;

  const prompt = typeof task.positivePrompt === 'string' ? task.positivePrompt : undefined;
  if (prompt === undefined && frames.length === 0 && references === 0 && video === undefined) return `${name} needs a prompt.`;
  if (prompt !== undefined && (prompt.length < SEEDANCE_26_PROMPT.min || prompt.length > SEEDANCE_26_PROMPT.max)) {
    return `${name} prompts are ${SEEDANCE_26_PROMPT.min} to ${SEEDANCE_26_PROMPT.max.toLocaleString('en-US')} characters.`;
  }

  const hasPair = task.width !== undefined || task.height !== undefined;
  if (task.resolution !== undefined) {
    if (hasPair) return `${name} takes a resolution or a width and height, not both.`;
    if (!limits.tiers.some((tier) => seedance26Resolution(tier) === task.resolution)) {
      return `${name} renders ${limits.tiers.join(' or ')}.`;
    }
  }
  if (hasPair) {
    if (frames.length > 0 || video !== undefined) return `${name} takes its shape from the frame or source video. Send a resolution, not a width and height.`;
    if (!pairsFor(limits).has(`${String(task.width)}x${String(task.height)}`)) return `${name} takes only the width and height pairs its page lists.`;
  }

  for (const key of Object.keys(settings)) {
    if (!SETTINGS_KEYS.has(key)) return `${name} has no settings.${key}.`;
  }
  if (settings.audio !== undefined && typeof settings.audio !== 'boolean') return `${name} takes audio on or off.`;
  if (settings.bitrateMode !== undefined && settings.bitrateMode !== 'standard' && settings.bitrateMode !== 'high') return `${name} takes a standard or high bitrate.`;
  if (operation !== undefined) {
    if (typeof operation !== 'string' || !OPERATIONS.has(operation)) return `${name} runs edit, extend or reference.`;
    if ((operation === 'edit' || operation === 'extend') && video === undefined) return `${name} needs a source video to ${operation}.`;
    if (operation === 'reference' && (video !== undefined || references === 0)) return `${name} reference runs take reference media and no source video.`;
    if (operation === 'edit' && task.duration !== 'auto') return `A ${name} edit keeps the source length (duration "auto").`;
  }

  if (task.duration !== undefined && task.duration !== 'auto') {
    const seconds = task.duration;
    if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < SEEDANCE_26_SECONDS.min || seconds > SEEDANCE_26_SECONDS.max) {
      return `${name} renders a whole ${SEEDANCE_26_SECONDS.min} to ${SEEDANCE_26_SECONDS.max} seconds.`;
    }
  }
  return null;
}
