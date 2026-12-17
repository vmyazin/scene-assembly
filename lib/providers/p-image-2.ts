// lib/providers/p-image-2.ts
/**
 * P-Image-2 (Pruna) on Runware: the rules its `schema.json` states as `allOf`
 * clauses, kept in one dependency-free place so the catalog, the Runware
 * adapter, the Worker validator and the image workspace read the same ones.
 * Read 2026-12-17 from https://runware.ai/docs/models/prunaai-p-image-2 and
 * its `schema.json`. No paid call was made.
 *
 * What an attached image is for (`referenceUse`):
 *
 * - `reference` — 1–10 `inputs.referenceImages`, cited as "image 1",
 *   "image 2"; the output size is the `resolution` preset (1K–2.5K) and the
 *   shape follows the first image.
 * - `precise` — one reference with `settings.precision: "high"`: "changes
 *   only the edited area. The output takes the reference image's resolution,
 *   scaled down above about 4.4 megapixels." The vendor then refuses
 *   `width`, `height` and `resolution`, any mode but `quality` and any
 *   background but `auto`. A mask (`inputs.maskImage`) is only allowed here.
 * - `style` — one `inputs.styleImage`, never beside `referenceImages`. With
 *   no reference the vendor requires `width`/`height`, so the Shape chip and
 *   the size pick the pair; `max` mode is refused.
 *
 * A transparent background needs `outputFormat` PNG or WEBP (the adapter
 * writes PNG), refuses `max` mode, and refuses the 2.5K preset.
 */
import { RUNWARE_P_IMAGE_2_MODEL } from './output-size';

export const P_IMAGE_2_MODEL = RUNWARE_P_IMAGE_2_MODEL;

export type PImage2ReferenceUse = 'reference' | 'precise' | 'style';
export const P_IMAGE_2_REFERENCE_USES: readonly PImage2ReferenceUse[] = ['reference', 'precise', 'style'];

/** `inputs.referenceImages.maxItems`. */
export const P_IMAGE_2_MAX_REFERENCES = 10;
/** `x-constraints` `area` on `width` × `height`. */
export const P_IMAGE_2_MAX_PIXELS = 4_403_200;
export const P_IMAGE_2_MIN_EDGE = 256;
export const P_IMAGE_2_MAX_EDGE = 3584;
export const P_IMAGE_2_GRID = 32;

/**
 * Size labels each use can send, cheapest-relevant first after the default.
 * Text sends a pair, so it stops at 2K (the area cap; 2.5K is an upscale
 * preset that only a reference run can name). The 0.5K and 0.75K rates are
 * "text to image" only, so an image run starts at 1K: a smaller preset would
 * be billed at least the 1K rate and the card would under-read the charge.
 * Precise edit sends no size at all: the output follows the reference.
 */
const SIZE_LABELS: Record<'text' | PImage2ReferenceUse, readonly string[]> = {
  text: ['1K', '0.5K', '0.75K', '1.5K', '2K'],
  reference: ['1K', '1.5K', '2K', '2.5K'],
  style: ['1K', '1.5K', '2K'],
  precise: [],
};

export function pImage2ReferenceUse(value: unknown): PImage2ReferenceUse {
  return P_IMAGE_2_REFERENCE_USES.includes(value as PImage2ReferenceUse) ? value as PImage2ReferenceUse : 'reference';
}

/** What this run is, from its input mode and the chosen use: text, or one of the image uses. */
export function pImage2RunKind(args: { references: number; referenceUse?: unknown }): 'text' | PImage2ReferenceUse {
  return args.references > 0 ? pImage2ReferenceUse(args.referenceUse) : 'text';
}

/** The size labels this run can send. Empty for a precise edit, which sends none. */
export function pImage2SizeLabels(args: { kind: 'text' | PImage2ReferenceUse; background?: unknown }): readonly string[] {
  const labels = SIZE_LABELS[args.kind];
  // "background: transparent" narrows `resolution` to 0.5K–2K.
  return args.background === 'transparent' ? labels.filter((label) => label !== '2.5K') : labels;
}

/**
 * One reason the vendor would refuse this combination, or null. Checked by
 * the adapter before anything is sent, by the Worker before a job is
 * reserved, and by the workspace before it submits.
 */
export function pImage2SettingsError(args: {
  references: number;
  referenceUse?: unknown;
  /** The `settings.mode` that will be sent (the app's `quality` value). */
  quality?: string;
  background?: unknown;
  /** Size label (`1K`), when the run names one. */
  size?: string;
  mask?: boolean;
}): string | null {
  const kind = pImage2RunKind(args);
  const transparent = args.background === 'transparent';
  if (args.references > P_IMAGE_2_MAX_REFERENCES) return `P-Image-2 takes up to ${P_IMAGE_2_MAX_REFERENCES} reference images.`;
  if (args.mask && kind !== 'precise') return 'A mask is only used by a precise edit of one image.';
  if (kind === 'precise') {
    if (args.references !== 1) return 'A precise edit changes exactly one image. Attach one, or use the images as references.';
    if (args.quality !== undefined && args.quality !== 'quality') return 'A precise edit runs in Quality mode only.';
    if (transparent) return 'A precise edit keeps the image’s own background. Set Background to Auto.';
    return null;
  }
  if (kind === 'style') {
    if (args.references !== 1) return 'Style takes exactly one image, whose look the result borrows.';
    if (args.quality === 'max') return 'Style transfer runs in Cost, Speed or Quality mode, not Max.';
  }
  if (transparent && args.quality === 'max') return 'A transparent background runs in Cost, Speed or Quality mode, not Max.';
  if (args.size !== undefined && !pImage2SizeLabels({ kind, background: args.background }).includes(args.size)) {
    if (transparent && args.size === '2.5K') return 'A transparent background stops at 2K.';
    if (args.size === '2.5K') return '2.5K is an upscale of a reference run. Attach an image, or pick 2K.';
    if (args.size === '0.5K' || args.size === '0.75K') return `${args.size} is a text-to-image size. With an image the smallest size is 1K.`;
    return `P-Image-2 does not render ${args.size} here.`;
  }
  return null;
}

/** The vendor's grid, edge and area bounds on a `width`/`height` pair. */
export function pImage2DimensionsError(width: number, height: number): string | null {
  for (const edge of [width, height]) {
    if (!Number.isInteger(edge) || edge < P_IMAGE_2_MIN_EDGE || edge > P_IMAGE_2_MAX_EDGE || edge % P_IMAGE_2_GRID !== 0) {
      return `P-Image-2 sizes are ${P_IMAGE_2_MIN_EDGE}–${P_IMAGE_2_MAX_EDGE} px on a ${P_IMAGE_2_GRID}-pixel grid.`;
    }
  }
  if (width * height > P_IMAGE_2_MAX_PIXELS) return 'P-Image-2 renders at most 4,403,200 pixels (about 4.4 MP).';
  return null;
}

/**
 * The prompt rule: at most 3,000 characters and `E / 3000 + N / 1000 <= 1`,
 * where `N` counts the non-ASCII characters and `E` the rest. Counted by
 * code point, which is what "characters" means for an emoji.
 */
export function pImage2PromptError(prompt: string): string | null {
  const characters = Array.from(prompt);
  const nonAscii = characters.filter((character) => character.codePointAt(0)! > 0x7f).length;
  const ascii = characters.length - nonAscii;
  if (characters.length === 0) return 'Enter a prompt.';
  if (ascii / 3000 + nonAscii / 1000 > 1) {
    return 'P-Image-2 prompts can be up to 3,000 characters, and each non-ASCII character counts as three.';
  }
  return null;
}
