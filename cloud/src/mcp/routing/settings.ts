// cloud/src/mcp/routing/settings.ts
/**
 * The same output, in each provider's own vocabulary.
 *
 * Providers spell one setting several ways: `aspectRatio` (Atlas, Gemini,
 * Runware) and `aspect_ratio` (fal, Kie); `imageSize` (Gemini) and
 * `resolution`; `size: "720p · 16:9"` (Runware, Comet), which is a resolution
 * and a ratio at once; `duration: "4s"` (fal) and `durationSeconds: 4`. A route
 * is compared with another only for the same output, so settings are read into
 * one `OutputSpec` and written back out per route. A setting a route cannot
 * express makes that route unsupported, never silently dropped: a cheaper
 * route that ignores "16:9" is not the same job.
 */
import { checkValues, type FieldValue, type ModeDescriptor, type ModelField } from '../../../../lib/account/model-schema';

export interface OutputSpec {
  aspect?: string;
  resolution?: string;
  durationSeconds?: number;
  audio?: boolean;
  background?: string;
  quality?: string;
  /** Every other setting, by its own key. Only a route with that key can take it. */
  extras: Record<string, FieldValue>;
}

const ASPECT_KEYS = ['aspectRatio', 'aspect_ratio'] as const;
const RESOLUTION_KEYS = ['resolution', 'imageSize'] as const;
const DURATION_KEYS = ['durationSeconds', 'duration'] as const;
const AUDIO_KEYS = ['audio', 'generate_audio'] as const;
const READ_KEYS = new Set<string>([...ASPECT_KEYS, ...RESOLUTION_KEYS, ...DURATION_KEYS, ...AUDIO_KEYS, 'size', 'background', 'quality']);

const text = (value: FieldValue | undefined) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const same = (a: string, b: string) => a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase();

/** "4s", "4" and 4 are four seconds. */
export function seconds(value: FieldValue | undefined): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const match = typeof value === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*s?\s*$/i.exec(value) : null;
  return match ? Number(match[1]) : undefined;
}

/** "720p · 16:9" → resolution 720p, aspect 16:9. A size without "·" is a resolution. */
function splitSize(size: string | undefined): { resolution?: string; aspect?: string } {
  if (!size) return {};
  const [resolution, aspect] = size.split('·').map(part => part.trim());
  return { ...(resolution ? { resolution } : {}), ...(aspect ? { aspect } : {}) };
}

/** Reads any provider's settings into one spec. */
export function readSpec(values: Record<string, FieldValue> = {}): OutputSpec {
  const first = (keys: readonly string[]) => keys.map(key => values[key]).find(value => value !== undefined);
  const size = splitSize(text(values.size));
  const aspect = text(first(ASPECT_KEYS)) ?? size.aspect;
  const resolution = text(first(RESOLUTION_KEYS)) ?? size.resolution;
  const durationSeconds = seconds(first(DURATION_KEYS));
  const audio = first(AUDIO_KEYS);
  const extras = Object.fromEntries(Object.entries(values).filter(([key]) => !READ_KEYS.has(key)));
  return {
    ...(aspect ? { aspect } : {}), ...(resolution ? { resolution } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(typeof audio === 'boolean' ? { audio } : {}),
    ...(text(values.background) ? { background: text(values.background) } : {}),
    ...(text(values.quality) ? { quality: text(values.quality) } : {}),
    extras,
  };
}

/**
 * What every route is priced for: the agent's own settings, plus the anchor
 * route's defaults for the settings that change the output and the price
 * (size, length, ratio, sound). Without this a route whose default is 480p
 * would always look cheaper than one whose default is 720p. Provider-only
 * knobs (thinking level, seed, quality tiers that only one provider has) are
 * constraints only when the agent set them.
 */
export function routingSpec(explicit: OutputSpec, anchorDefaults: OutputSpec): OutputSpec {
  return {
    ...(anchorDefaults.aspect && anchorDefaults.aspect !== 'auto' ? { aspect: anchorDefaults.aspect } : {}),
    ...(anchorDefaults.resolution ? { resolution: anchorDefaults.resolution } : {}),
    ...(anchorDefaults.durationSeconds !== undefined ? { durationSeconds: anchorDefaults.durationSeconds } : {}),
    ...(anchorDefaults.audio === true ? { audio: true } : {}),
    ...withoutExtras(explicit),
    extras: { ...explicit.extras },
  };
}

function withoutExtras(spec: OutputSpec): Omit<OutputSpec, 'extras'> {
  const rest: Partial<OutputSpec> = { ...spec };
  delete rest.extras;
  return rest as Omit<OutputSpec, 'extras'>;
}

export type Translation = { ok: true; values: Record<string, FieldValue> } | { ok: false; field: string; message: string };

function option(field: ModelField | undefined, matches: (value: string | number) => boolean): string | number | undefined {
  return field?.options?.find(candidate => matches(candidate.value))?.value;
}

/**
 * The spec in one mode's own keys, with that mode's defaults written in
 * (`checkValues`), or the setting it cannot take.
 */
export function translateSpec(spec: OutputSpec, mode: ModeDescriptor): Translation {
  const fields = new Map(mode.fields.map(field => [field.key, field]));
  const field = (keys: readonly string[]) => keys.map(key => fields.get(key)).find(Boolean);
  const out: Record<string, FieldValue> = {};
  const refuse = (key: string, message: string): Translation => ({ ok: false, field: key, message });

  const aspectField = field(ASPECT_KEYS);
  const sizeField = fields.get('size');
  const sizeNamesAspect = Boolean(sizeField?.options?.some(candidate => String(candidate.value).includes('·')));
  const aspect = spec.aspect && spec.aspect !== 'auto' ? spec.aspect : undefined;
  if (aspect) {
    if (aspectField) {
      const value = option(aspectField, candidate => same(String(candidate), aspect));
      if (value === undefined) return refuse(aspectField.key, `Aspect ratio ${aspect} is not offered.`);
      out[aspectField.key] = value;
    } else if (!sizeNamesAspect) {
      return refuse('aspectRatio', `Aspect ratio ${aspect} cannot be chosen.`);
    }
  } else if (spec.aspect === 'auto' && aspectField && option(aspectField, candidate => candidate === 'auto') !== undefined) {
    out[aspectField.key] = 'auto';
  }

  const resolutionField = field(RESOLUTION_KEYS);
  if (spec.resolution && resolutionField) {
    const value = option(resolutionField, candidate => same(String(candidate), spec.resolution!));
    if (value === undefined) return refuse(resolutionField.key, `Resolution ${spec.resolution} is not offered.`);
    out[resolutionField.key] = value;
  }
  if (sizeField && ((spec.resolution && !resolutionField) || (aspect && sizeNamesAspect))) {
    const value = option(sizeField, candidate => {
      const parts = splitSize(String(candidate));
      return (!spec.resolution || resolutionField !== undefined || (parts.resolution !== undefined && same(parts.resolution, spec.resolution)))
        && (!aspect || !sizeNamesAspect || (parts.aspect !== undefined && same(parts.aspect, aspect)));
    });
    if (value === undefined) return refuse('size', `No output size matches ${[spec.resolution, aspect].filter(Boolean).join(' at ')}.`);
    out.size = value;
  } else if (spec.resolution && !resolutionField) {
    return refuse('resolution', `Resolution ${spec.resolution} cannot be chosen.`);
  }

  if (spec.durationSeconds !== undefined) {
    const durationField = field(DURATION_KEYS);
    if (!durationField) return refuse('durationSeconds', `A length of ${spec.durationSeconds} seconds cannot be chosen.`);
    const wanted = spec.durationSeconds;
    if (durationField.options) {
      const value = option(durationField, candidate => seconds(candidate) === wanted);
      if (value === undefined) return refuse(durationField.key, `A length of ${wanted} seconds is not offered.`);
      out[durationField.key] = value;
    } else {
      out[durationField.key] = wanted; // bounds and step: checkValues below
    }
  }

  const audioField = field(AUDIO_KEYS);
  if (spec.audio === true && !audioField) return refuse('audio', 'Sound cannot be turned on.');
  if (spec.audio !== undefined && audioField) out[audioField.key] = spec.audio;

  for (const key of ['background', 'quality'] as const) {
    const wanted = spec[key];
    if (!wanted) continue;
    const value = option(fields.get(key), candidate => same(String(candidate), wanted));
    if (value === undefined) return refuse(key, `${key === 'quality' ? 'Quality' : 'Background'} "${wanted}" is not offered.`);
    out[key] = value;
  }

  for (const [key, value] of Object.entries(spec.extras)) {
    if (!fields.has(key)) return refuse(key, `"${key}" is not a setting of this route.`);
    out[key] = value;
  }

  const checked = checkValues(mode, out);
  return checked.ok ? { ok: true, values: checked.values } : refuse(checked.field, checked.message);
}
