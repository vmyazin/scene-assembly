// lib/providers/qwen-image-3-5.ts
/**
 * Qwen-Image-3.5 (Alibaba) on Runware: the limits, list prices and `allOf`
 * rules its `schema.json` states, kept in one dependency-free place so the
 * catalog, the Runware adapter, the Worker validator and the image workspace
 * read the same ones. Read 2026-12-31 from
 * https://runware.ai/docs/models/alibaba-qwen-image-3-5 (page, `.md`,
 * `schema.json`, `examples.json` and the four guides). No paid call was made.
 *
 * One AIR, `alibaba:qwen-image@3.5`, `taskType: imageInference`, released
 * 2026-12-30, status live. Two `x-modes`: text, and `inputs.referenceImages`
 * (1–10 plain image strings, each at most 8000 px a side, ratio 1:10–10:1,
 * 10 MB).
 *
 * What an attached image is for (`referenceUse`, the image workspace's "Use
 * images as" chip, P-Image-2's control):
 *
 * - `reference` — the images guide a new picture (composition, identity,
 *   product, style), cited as "image 1", "image 2".
 * - `consistent` — `settings.consistentEdit: true`: "keeps the areas outside
 *   the requested change close to the reference image. With several reference
 *   images, the first one is the base." The schema requires
 *   `inputs.referenceImages` with it, and refuses it beside a transparent
 *   background.
 *
 * A transparent background (`settings.background: "transparent"`) needs
 * `outputFormat` PNG or WEBP (the adapter writes PNG). `settings.promptExtend`,
 * `promptExtendMode` and `thinking` are left to the vendor defaults (on,
 * `agent`, on) and never sent.
 *
 * Price: $0.012 an image at 1K and $0.024 at 2K, plus $0.008 for every input
 * image (`x-pricing.rates`; the four examples bill $0.02, $0.024, $0.024 and
 * $0.048, which is that arithmetic). The tier follows the output's area:
 * "above 2,250,000 pixels, an image is billed at the higher of the model's two
 * rates" (prompting guide). The app always sends a `width`/`height` pair from
 * `RUNWARE_QWEN_IMAGE_35_DIMENSIONS`, so the tier the estimate names is the
 * one billed; the vendor's no-size edit (2K, shaped like the last image) is
 * never requested.
 */
import { RUNWARE_QWEN_IMAGE_35_MODEL } from './output-size';

export const QWEN_IMAGE_35_MODEL = RUNWARE_QWEN_IMAGE_35_MODEL;

export type QwenImage35ReferenceUse = 'reference' | 'consistent';
export const QWEN_IMAGE_35_REFERENCE_USES: readonly QwenImage35ReferenceUse[] = ['reference', 'consistent'];

/** `inputs.referenceImages.maxItems`. */
export const QWEN_IMAGE_35_MAX_REFERENCES = 10;
/** `positivePrompt.maxLength`. */
export const QWEN_IMAGE_35_MAX_PROMPT = 7500;
/** `width`/`height` minimum and maximum. */
export const QWEN_IMAGE_35_MIN_EDGE = 182;
export const QWEN_IMAGE_35_MAX_EDGE = 7240;
/** `x-constraints` `area` and `ratio` on `width` × `height`. */
export const QWEN_IMAGE_35_MIN_PIXELS = 262_144;
export const QWEN_IMAGE_35_MAX_PIXELS = 6_553_600;
export const QWEN_IMAGE_35_MIN_RATIO = 0.125;
export const QWEN_IMAGE_35_MAX_RATIO = 8;
/** At or under this many output pixels an image bills at the 1K rate; above it at 2K. */
export const QWEN_IMAGE_35_1K_MAX_PIXELS = 2_250_000;

/** LIST prices (no sale on the page): per output image by tier, and per input image. */
export const QWEN_IMAGE_35_LIST_USD = { '1k': 0.012, '2k': 0.024, inputImage: 0.008 } as const;

export function qwenImage35ReferenceUse(value: unknown): QwenImage35ReferenceUse {
  return QWEN_IMAGE_35_REFERENCE_USES.includes(value as QwenImage35ReferenceUse) ? value as QwenImage35ReferenceUse : 'reference';
}

/** The rate tier a `width` × `height` output bills at. */
export function qwenImage35PriceTier(width: number, height: number): '1k' | '2k' {
  return width * height > QWEN_IMAGE_35_1K_MAX_PIXELS ? '2k' : '1k';
}

/** The schema's edge, area and ratio bounds on a `width`/`height` pair. Null when accepted. */
export function qwenImage35DimensionsError(width: number, height: number): string | null {
  for (const edge of [width, height]) {
    if (!Number.isInteger(edge) || edge < QWEN_IMAGE_35_MIN_EDGE || edge > QWEN_IMAGE_35_MAX_EDGE) {
      return `Qwen-Image-3.5 takes a width and height from ${QWEN_IMAGE_35_MIN_EDGE} to ${QWEN_IMAGE_35_MAX_EDGE} pixels.`;
    }
  }
  const area = width * height;
  if (area < QWEN_IMAGE_35_MIN_PIXELS || area > QWEN_IMAGE_35_MAX_PIXELS) return 'Qwen-Image-3.5 renders between 262,144 and 6,553,600 pixels (0.26–6.55 MP).';
  const ratio = width / height;
  if (ratio < QWEN_IMAGE_35_MIN_RATIO || ratio > QWEN_IMAGE_35_MAX_RATIO) return 'Qwen-Image-3.5 renders shapes between 1:8 and 8:1.';
  return null;
}

/**
 * One reason the vendor would refuse this combination, or null. Checked by
 * the adapter before anything is sent, by the Worker before a job is
 * reserved, and by the workspace before it submits.
 */
export function qwenImage35SettingsError(args: {
  references: number;
  referenceUse?: unknown;
  background?: unknown;
}): string | null {
  if (args.references > QWEN_IMAGE_35_MAX_REFERENCES) return `Qwen-Image-3.5 takes up to ${QWEN_IMAGE_35_MAX_REFERENCES} reference images.`;
  if (args.referenceUse === undefined) return null;
  if (qwenImage35ReferenceUse(args.referenceUse) !== args.referenceUse) return `"${String(args.referenceUse)}" is not a way Qwen-Image-3.5 uses an image.`;
  if (args.referenceUse !== 'consistent') return null;
  if (args.references === 0) return 'A consistent edit changes an image. Attach one, or turn the consistent edit off.';
  if (args.background === 'transparent') return 'A consistent edit keeps the image’s own background. Set Background to Opaque, or use the images as references.';
  return null;
}
