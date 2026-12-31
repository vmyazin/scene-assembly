// lib/providers/output-size.ts
/**
 * What a chosen size actually produces, in pixels, and whether that is the
 * shape its label claims.
 *
 * A size control shows a **nominal** ratio — `9:16`, `480p · 9:16` — and the
 * vendor returns whatever its own table says. Those are not always the same
 * thing: Seedance 2.0 Mini publishes `480p · 9:16` as 496 × 864 (0.5741) and
 * Runware renders an image `9:16` at 768 × 1344 (0.5714), against a true
 * 0.5625. Both round, neither says so, and someone cutting an exact 9:16 film
 * finds out at the edit rather than at the control.
 *
 * Everything here is display-only and dependency-free: it decides what a label
 * reads, never what is sent. It is imported by client components *and* by the
 * server adapters that own the tables, so keep the imports relative — the
 * Worker bundles `lib/providers/*` from `cloud/src/provider-adapters/` and does
 * not resolve the `@/` alias.
 */
import type { ProviderSize } from './types';
import { isCometGeminiImage } from './comet-gemini';

export type Dimensions = readonly [number, number];

/** `1280x720`, `768*1344`, `1280×720` → a pair. Anything else → null. */
export function parseDimensions(value: string): Dimensions | null {
  const match = /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/i.exec(value);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? [width, height] : null;
}

/**
 * The pixels a catalog size stands for. Runware publishes them outright; Atlas
 * and Comet name them in the preset (`720x1280`). A preset that names a tier
 * instead (`480p`, `portrait_9_16`) publishes no pixels, and this returns null
 * rather than deriving some — a derived number would be this module's guess
 * presented as the vendor's fact.
 */
export function sizeDimensions(size: ProviderSize): Dimensions | null {
  if (size.width && size.height && size.width > 0 && size.height > 0) {
    return [size.width, size.height];
  }
  return size.preset ? parseDimensions(size.preset) : null;
}

/** `[496, 864]` → `496 × 864`, with the multiplication sign, not a letter. */
export function formatDimensions([width, height]: Dimensions): string {
  return `${width} × ${height}`;
}

/** The first `A:B` a label names, which is the shape it is claiming. */
export function labelRatio(label: string): string | null {
  const match = /(\d+)\s*:\s*(\d+)/.exec(label);
  return match ? `${match[1]}:${match[2]}` : null;
}

/**
 * Exact, by integer cross-product rather than a tolerance.
 *
 * `lib/draft/aspect-match.ts` already owns a "near enough to be the same
 * shape" threshold, and it exists to stop a reference image from overwriting a
 * deliberate resolution choice. Reusing it here would answer a different
 * question with the same number and quietly call 496 × 864 a 9:16 frame. The
 * reader is asking whether the label is literally true, so the test is
 * literal: 720 × 1280 is 9:16 because 720·16 = 1280·9, and 496 × 864 is not.
 */
export function isExactRatio([width, height]: Dimensions, ratio: string): boolean {
  const parsed = /^(\d+):(\d+)$/.exec(ratio);
  if (!parsed) return false;
  const ratioWidth = Number(parsed[1]);
  const ratioHeight = Number(parsed[2]);
  if (ratioWidth <= 0 || ratioHeight <= 0) return false;
  return width * ratioHeight === height * ratioWidth;
}

/** Placed immediately before a ratio the pixels only approximate. */
export const APPROXIMATE_MARK = '≈';

export const APPROXIMATE_LEGEND =
  '“≈” marks a ratio the pixels come close to without being exactly it.';

/** The value a ratio stands for: `16:9` → 1.777…. */
function ratioValue(ratio: string): number | null {
  const parsed = /^(\d+):(\d+)$/.exec(ratio);
  if (!parsed) return null;
  const width = Number(parsed[1]);
  const height = Number(parsed[2]);
  return width > 0 && height > 0 ? width / height : null;
}

/** How far the pixels sit from the ratio they are named with, as a fraction. */
export function ratioDrift([width, height]: Dimensions, ratio: string): number | null {
  const nominal = ratioValue(ratio);
  if (nominal === null) return null;
  return Math.abs(width / height - nominal) / nominal;
}

/**
 * Below this the pixels are a rounding of the labelled ratio and `≈` tells the
 * whole story: Runware's 9:16 is 768 × 1344, 1.6% off, and calling that "close
 * to 9:16" is true. Above it the vendor has substituted a *different shape* —
 * Seedream answers 21:9 with 2048 × 1152, which is a bang-on 16:9 and 24% away
 * from what was asked for. `≈21:9` there would be the app repeating the same
 * false claim in a smaller font, so those name what actually arrives instead.
 */
const SHAPE_CHANGE_DRIFT = 0.05;

/** A ratio stops being readable well before this; 16:9 and 12:5 are fine, 111:83 is not. */
const READABLE_RATIO_TERM = 21;

/** The shapes this app names anywhere, nearest-first matching against them. */
const NAMED_RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '21:9'];

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}

/**
 * What shape a pixel pair actually is, said in a way a reader can use.
 *
 * Reduced outright when that lands somewhere readable (2048 × 1152 → `16:9`),
 * and otherwise as the nearest ratio the app already names, marked `≈` because
 * that is a description and not an identity (1776 × 1328 → `≈4:3`; it is 111:83,
 * which tells nobody anything). A pair that is neither readable nor near
 * anything named keeps its reduced form rather than being filed under a shape
 * it is not.
 */
export function shapeName(dimensions: Dimensions): string {
  const [width, height] = dimensions;
  const divisor = greatestCommonDivisor(width, height);
  const reduced = `${width / divisor}:${height / divisor}`;
  if (width / divisor <= READABLE_RATIO_TERM && height / divisor <= READABLE_RATIO_TERM) {
    return reduced;
  }
  const nearest = NAMED_RATIOS.reduce((best, candidate) =>
    (ratioDrift(dimensions, candidate) ?? Infinity) < (ratioDrift(dimensions, best) ?? Infinity)
      ? candidate
      : best
  );
  return (ratioDrift(dimensions, nearest) ?? Infinity) <= SHAPE_CHANGE_DRIFT
    ? `${APPROXIMATE_MARK}${nearest}`
    : reduced;
}

/**
 * The shape a control should announce beside a ratio it will not honour, or
 * null when the miss is small enough that `≈` says it better.
 */
export function deliveredShape(dimensions: Dimensions, ratio: string): string | null {
  const drift = ratioDrift(dimensions, ratio);
  if (drift === null || drift <= SHAPE_CHANGE_DRIFT) return null;
  const name = shapeName(dimensions);
  // Nothing is gained by announcing the shape that was already asked for.
  return name.replace(APPROXIMATE_MARK, '') === ratio ? null : name;
}

/**
 * The one string every size control shows.
 *
 * `480p · 9:16` + [496, 864] → `480p · ≈9:16 · 496 × 864`
 * `720p · 9:16` + [720, 1280] → `720p · 9:16 · 720 × 1280`
 * `21:9 (Ultra Wide)` + [2048, 1152] → `21:9 (Ultra Wide) · delivers 16:9 · 2048 × 1152`
 * `Pro · landscape` + [1792, 1024] → `Pro · landscape · 1792 × 1024`
 * `480p` + null → `480p`
 *
 * Three different things can be true of a label and they are said three
 * different ways: exact gets the pixels alone, a rounding gets `≈` on the ratio
 * it rounds, and a substituted shape is named outright in words that need no
 * key. A label that claims no ratio claims nothing, so it gets the pixels and
 * no mark; a size with no published pixels is returned untouched rather than
 * decorated with an assertion nobody can check.
 */
export function withDimensions(label: string, dimensions: Dimensions | null): string {
  if (!dimensions) return label;
  const pixels = formatDimensions(dimensions);
  const ratio = labelRatio(label);
  if (!ratio || isExactRatio(dimensions, ratio)) return `${label} · ${pixels}`;
  const delivered = deliveredShape(dimensions, ratio);
  if (delivered) return `${label} · delivers ${delivered} · ${pixels}`;
  return `${label.replace(ratio, `${APPROXIMATE_MARK}${ratio}`)} · ${pixels}`;
}

/**
 * Whether a control needs the legend at all. Only the `≈` mark needs
 * explaining — `delivers 16:9` explains itself — so this asks the rendered
 * string rather than re-deriving the rule and drifting from it.
 */
export function isApproximateLabel(label: string, dimensions: Dimensions | null): boolean {
  return withDimensions(label, dimensions).includes(APPROXIMATE_MARK);
}

export function hasApproximateSize(sizes: ProviderSize[] | undefined): boolean {
  return (sizes ?? []).some((size) => isApproximateLabel(size.label, sizeDimensions(size)));
}

// ------------------------------------------------- the engines' own tables
//
// These were private to their adapters until 2026-09-09, when the image
// controls had to name the pixels a ratio resolves to. They live here so there
// is exactly one copy: a number retyped into a component drifts from the
// request it describes and nobody can tell which run it applied to.

/** Runware: dimensions must be multiples of 64 and paired. */
export const RUNWARE_IMAGE_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [1024, 1024],
  '16:9': [1344, 768],
  '9:16': [768, 1344],
  '4:3': [1152, 896],
  '3:4': [896, 1152],
  '3:2': [1216, 832],
  '2:3': [832, 1216],
  '21:9': [1536, 640],
};

/**
 * Ideogram 4.6 on Runware takes any width and height on a 32-pixel grid, each
 * edge 256–4096, between 1:6 and 6:1. Its price has two size tiers, split at
 * 4.19 MP (2048 × 2048), so the table is keyed by tier and the catalog's size
 * preset picks it. Every 2K pair is at or under 4,194,304 pixels and every 4K
 * pair is above it, so the tier on the card is the tier billed. Each pair is
 * the largest exact form of its ratio that fits the grid and the tier.
 * 4096 × 2304 and 2048 × 2048 are the sizes the page's own examples send.
 */
export const RUNWARE_IDEOGRAM_46_DIMENSIONS: Record<string, Record<string, Dimensions>> = {
  '2k': {
    '1:1': [2048, 2048],
    '16:9': [2560, 1440],
    '9:16': [1440, 2560],
    '4:3': [2304, 1728],
    '3:4': [1728, 2304],
    '3:2': [2496, 1664],
    '2:3': [1664, 2496],
    '21:9': [2688, 1152],
  },
  '4k': {
    '1:1': [4096, 4096],
    '16:9': [4096, 2304],
    '9:16': [2304, 4096],
    '4:3': [4096, 3072],
    '3:4': [3072, 4096],
    '3:2': [4032, 2688],
    '2:3': [2688, 4032],
    '21:9': [4032, 1728],
  },
};

/**
 * FLUX 3.1 Image on Runware takes any width and height from 177 to 11,600 px,
 * 0.25–16.82 MP, 1:8 to 8:1. Its price is per size tier, and the tiers are
 * named by megapixels ("1K" about 1 MP, "1.5K" about 2, "2K" about 4, "2.5K"
 * about 8, "3.5K" about 12, "4K" about 16). Every pair here is on a 16-pixel
 * grid, within 0.4% of its ratio, and at or under its tier's nominal pixel
 * count (2^20 × 1, 2, 4, 8, 12, 16), so a tier is never entered by accident.
 * 1024 × 1024 and 1216 × 832 are the sizes the page's own examples bill at 1K.
 * The vendor does not say where one tier ends and the next begins, so the
 * tier a pair bills at is the nearest nominal one: read from a live run, not
 * from the page. See `docs/claude/specs/2026-12-07-december-model-updates.md`.
 */
export const RUNWARE_FLUX_31_DIMENSIONS: Record<string, Record<string, Dimensions>> = {
  '1k': { '1:1': [1024, 1024], '16:9': [1360, 768], '9:16': [768, 1360], '4:3': [1152, 864], '3:4': [864, 1152], '3:2': [1248, 832], '2:3': [832, 1248], '21:9': [1536, 656] },
  '1.5k': { '1:1': [1440, 1440], '16:9': [1904, 1072], '9:16': [1072, 1904], '4:3': [1664, 1248], '3:4': [1248, 1664], '3:2': [1728, 1152], '2:3': [1152, 1728], '21:9': [2208, 944] },
  '2k': { '1:1': [2048, 2048], '16:9': [2720, 1536], '9:16': [1520, 2704], '4:3': [2352, 1760], '3:4': [1760, 2352], '3:2': [2496, 1664], '2:3': [1664, 2496], '21:9': [3104, 1328] },
  '2.5k': { '1:1': [2896, 2896], '16:9': [3840, 2160], '9:16': [2160, 3840], '4:3': [3328, 2496], '3:4': [2496, 3328], '3:2': [3536, 2352], '2:3': [2352, 3520], '21:9': [4416, 1888] },
  '3.5k': { '1:1': [3536, 3536], '16:9': [4736, 2656], '9:16': [2656, 4720], '4:3': [4096, 3072], '3:4': [3072, 4096], '3:2': [4336, 2896], '2:3': [2880, 4320], '21:9': [5408, 2320] },
  '4k': { '1:1': [4096, 4096], '16:9': [5456, 3072], '9:16': [3072, 5456], '4:3': [4720, 3536], '3:4': [3536, 4720], '3:2': [5008, 3344], '2:3': [3328, 4992], '21:9': [6240, 2672] },
};

/**
 * Nano Banana 3 on Runware takes `width`/`height` only as one of the exact
 * pairs its page lists, one per aspect ratio per tier, and refuses
 * `resolution` beside them. Copied verbatim from the "supported dimension
 * combinations" table of https://runware.ai/docs/models/google-gemini-nano-banana-3,
 * read 2026-12-09. The pairs are Google's NB3 output sizes, so the tier a pair
 * belongs to is the tier billed ($0.0336 / $0.0504 / $0.113 / $0.34).
 *
 * Sending a pair rather than `resolution` is what lets the Shape chip decide
 * the ratio: with `resolution` alone the model matches the first reference, or
 * picks a ratio from the prompt when there is none.
 */
export const RUNWARE_NANO_BANANA_3_DIMENSIONS: Record<string, Record<string, Dimensions>> = {
  '1k': {
    '1:1': [1024, 1024], '3:2': [1248, 832], '2:3': [832, 1248], '4:3': [1152, 864], '3:4': [864, 1152],
    '4:5': [895, 1120], '5:4': [1120, 895], '9:16': [756, 1344], '16:9': [1344, 756], '21:9': [1493, 640],
    '4:1': [2048, 512], '1:4': [512, 2048], '8:1': [2816, 352], '1:8': [352, 2816],
  },
  '2k': {
    '1:1': [2048, 2048], '3:2': [2496, 1664], '2:3': [1664, 2496], '4:3': [2336, 1752], '3:4': [1752, 2336],
    '4:5': [1817, 2272], '5:4': [2272, 1817], '9:16': [1530, 2720], '16:9': [2720, 1530], '21:9': [3061, 1312],
    '4:1': [4096, 1024], '1:4': [1024, 4096], '8:1': [5632, 704], '1:8': [704, 5632],
  },
  '4k': {
    '1:1': [4096, 4096], '3:2': [4992, 3328], '2:3': [3328, 4992], '4:3': [4672, 3504], '3:4': [3504, 4672],
    '4:5': [3634, 4544], '5:4': [4544, 3634], '9:16': [3060, 5440], '16:9': [5440, 3060], '21:9': [6122, 2624],
    '4:1': [8192, 2048], '1:4': [2048, 8192], '8:1': [11264, 1408], '1:8': [1408, 11264],
  },
  '8k': {
    '1:1': [8192, 8192], '3:2': [9984, 6656], '2:3': [6656, 9984], '4:3': [9344, 7008], '3:4': [7008, 9344],
    '4:5': [7268, 9088], '5:4': [9088, 7268], '9:16': [6120, 10880], '16:9': [10880, 6120], '21:9': [12244, 5248],
    '4:1': [16384, 4096], '1:4': [4096, 16384], '8:1': [22528, 2816], '1:8': [2816, 22528],
  },
};

/** The tier a Nano Banana 3 request with no size, or one it does not publish, renders. */
export const RUNWARE_NANO_BANANA_3_DEFAULT_TIER = '1k';

/** https://runware.ai/docs/models/google-gemini-nano-banana-3 — the AIR the API takes. */
export const RUNWARE_NANO_BANANA_3_MODEL = 'google:gemini-nano-banana@3';

export const isRunwareNanoBanana3 = (model: string) => model === RUNWARE_NANO_BANANA_3_MODEL;

/** The tier a FLUX 3.1 request with no size, or one it does not publish, renders. */
export const RUNWARE_FLUX_31_DEFAULT_TIER = '1k';

export const isFlux31Image = (model: string) => model === 'bfl:flux@3.1-image';

/**
 * FLUX 3.1 Video on Runware takes `width`/`height` only as one of the exact
 * pairs its page lists, eight ratios per tier, and refuses `resolution` beside
 * them. Copied verbatim from the "Dimensions" table of
 * https://runware.ai/docs/models/bfl-flux-3-1-video, read 2026-12-10; most
 * pairs are only approximately their ratio (`720p (~16:9)` is 1280 × 704).
 * Keys are the tier labels the catalog sizes and rates use.
 *
 * A text-to-video run sends the pair, so the chosen size decides the shape:
 * with `resolution` alone and no input media the model picks a ratio itself.
 * A run with a first frame, reference images or a reference video sends the
 * tier instead (`tierWithInputs: 'media'`), and the input sets the shape.
 */
export const RUNWARE_FLUX_31_VIDEO_DIMENSIONS: Record<'720p' | '1080p' | '2K' | '4K', Record<string, Dimensions>> = {
  '720p': {
    '16:9': [1280, 704], '9:16': [704, 1280], '1:1': [960, 960], '4:3': [1088, 800],
    '3:4': [800, 1088], '21:9': [1440, 608], '9:21': [608, 1440], '2:1': [1344, 672],
  },
  '1080p': {
    '16:9': [1920, 1088], '9:16': [1088, 1920], '1:1': [1440, 1440], '4:3': [1632, 1216],
    '3:4': [1216, 1632], '21:9': [2176, 928], '9:21': [928, 2176], '2:1': [2016, 1024],
  },
  '2K': {
    '16:9': [2560, 1440], '9:16': [1440, 2560], '1:1': [1920, 1920], '4:3': [2176, 1632],
    '3:4': [1632, 2176], '21:9': [2912, 1248], '9:21': [1248, 2912], '2:1': [2720, 1376],
  },
  '4K': {
    '16:9': [3840, 2176], '9:16': [2176, 3840], '1:1': [2880, 2880], '4:3': [3264, 2432],
    '3:4': [2432, 3264], '21:9': [4352, 1856], '9:21': [1856, 4352], '2:1': [4032, 2048],
  },
};

export const RUNWARE_FLUX_31_VIDEO_MODEL = 'bfl:flux@3.1-video';

export const isFlux31Video = (model: string) => model === RUNWARE_FLUX_31_VIDEO_MODEL;

/**
 * LTX-2.3 Pro on Runware takes `width`/`height` only as one of these eight
 * exact pairs (the schema's `oneOf`, read 2026-12-14): 720p, 1080p, 2K and 4K,
 * each at 16:9 or 9:16 and nothing between. It has no `resolution` parameter
 * at all, so every non-extend run sends a pair, frames included. Keys are the
 * tier labels the catalog sizes and rates use.
 */
export const RUNWARE_LTX_23_PRO_DIMENSIONS: Record<'720p' | '1080p' | '2K' | '4K', Record<'16:9' | '9:16', Dimensions>> = {
  '720p': { '16:9': [1280, 720], '9:16': [720, 1280] },
  '1080p': { '16:9': [1920, 1080], '9:16': [1080, 1920] },
  '2K': { '16:9': [2560, 1440], '9:16': [1440, 2560] },
  '4K': { '16:9': [3840, 2160], '9:16': [2160, 3840] },
};

export const RUNWARE_LTX_23_PRO_MODEL = 'lightricks:ltx@2.3-pro';

export const isLtx23Pro = (model: string) => model === RUNWARE_LTX_23_PRO_MODEL;

/**
 * PixVerse V7 on Runware takes `width`/`height` only as one of the 32 exact
 * pairs its `schema.json` lists (the `oneOf` under "if width or height",
 * read 2026-12-17), eight ratios per tier, and refuses `resolution` beside
 * them. Copied verbatim. Keys are the tier labels the catalog sizes and rates
 * use; the wire spells the top tier `2K`.
 *
 * A text run, or a run whose only reference is audio, must send a pair (the
 * schema requires one when no frame, reference image or reference video is
 * attached). A first frame forbids the pair, and a reference image or video
 * may take either; both send the tier (`tierWithInputs: 'media'`), and the
 * input sets the shape.
 */
export const RUNWARE_PIXVERSE_V7_DIMENSIONS: Record<'480p' | '720p' | '1080p' | '2K', Record<string, Dimensions>> = {
  '480p': {
    '16:9': [854, 480], '9:16': [480, 854], '1:1': [640, 640], '4:3': [720, 540],
    '3:4': [540, 720], '3:2': [780, 520], '2:3': [520, 780], '21:9': [854, 360],
  },
  '720p': {
    '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960], '4:3': [1120, 840],
    '3:4': [840, 1120], '3:2': [1200, 800], '2:3': [800, 1200], '21:9': [1280, 540],
  },
  '1080p': {
    '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1440, 1440], '4:3': [1680, 1260],
    '3:4': [1260, 1680], '3:2': [1800, 1200], '2:3': [1200, 1800], '21:9': [1920, 810],
  },
  '2K': {
    '16:9': [2560, 1440], '9:16': [1440, 2560], '1:1': [1920, 1920], '4:3': [2240, 1680],
    '3:4': [1680, 2240], '3:2': [2400, 1600], '2:3': [1600, 2400], '21:9': [2560, 1080],
  },
};

/** https://runware.ai/docs/models/pixverse-v7 — the AIR the API takes. */
export const RUNWARE_PIXVERSE_V7_MODEL = 'pixverse:pixverse@7';

export const isPixverseV7 = (model: string) => model === RUNWARE_PIXVERSE_V7_MODEL;

/**
 * P-Image-2 (Pruna) on Runware takes any `width`/`height` on a 32-pixel grid,
 * each edge 256–3584, at most 4,403,200 pixels (schema `x-constraints`, read
 * 2026-12-17). Its price is per output tier, named by megapixels: 0.5K up to
 * 0.3 MP, 0.75K 0.3–0.6, 1K 0.6–1.2, 1.5K 1.2–2.4, 2K 2.4–6, 2.5K above 6.
 *
 * The page does not say whether "MP" is 10^6 or 2^20 pixels, so every pair
 * here sits inside its band on both readings (above 1.2 × 2^20 and at or under
 * 2,400,000 for 1.5K, and so on): the tier on the card is the tier billed
 * either way. 1024 × 1024 (1K) and 1536 × 1024 (1.5K) are the sizes the page's
 * own examples bill at $0.004 and $0.007. 2K stops at the area cap, so 2.5K
 * (about 8 MP, "generated at 4 megapixels and upscaled") exists only as the
 * `resolution` preset of a reference run, never as a pair.
 */
export const RUNWARE_P_IMAGE_2_DIMENSIONS: Record<string, Record<string, Dimensions>> = {
  '0.5k': { '1:1': [512, 512], '16:9': [672, 384], '9:16': [384, 672], '4:3': [608, 448], '3:4': [448, 608], '3:2': [576, 384], '2:3': [384, 576], '21:9': [736, 320] },
  '0.75k': { '1:1': [704, 704], '16:9': [960, 544], '9:16': [544, 960], '4:3': [800, 608], '3:4': [608, 800], '3:2': [864, 576], '2:3': [576, 864], '21:9': [1120, 480] },
  '1k': { '1:1': [1024, 1024], '16:9': [1376, 768], '9:16': [768, 1376], '4:3': [1184, 896], '3:4': [896, 1184], '3:2': [1248, 832], '2:3': [832, 1248], '21:9': [1568, 672] },
  '1.5k': { '1:1': [1440, 1440], '16:9': [1920, 1088], '9:16': [1088, 1920], '4:3': [1664, 1248], '3:4': [1248, 1664], '3:2': [1536, 1024], '2:3': [1024, 1536], '21:9': [2240, 960] },
  '2k': { '1:1': [2048, 2048], '16:9': [2720, 1536], '9:16': [1536, 2720], '4:3': [2336, 1760], '3:4': [1760, 2336], '3:2': [2496, 1664], '2:3': [1664, 2496], '21:9': [3136, 1344] },
};

/** The tier a P-Image-2 request with no size, or one it cannot send as a pair, renders. */
export const RUNWARE_P_IMAGE_2_DEFAULT_TIER = '1k';

/** https://runware.ai/docs/models/prunaai-p-image-2 — the AIR the API takes. */
export const RUNWARE_P_IMAGE_2_MODEL = 'prunaai:p-image@2';

export const isPImage2 = (model: string) => model === RUNWARE_P_IMAGE_2_MODEL;

/**
 * Seedance 2.6 and 2.6 Flash on Runware take `width`/`height` only as one of
 * the exact pairs their `schema.json` lists (the `oneOf` under "if width or
 * height", read 2026-12-21), six ratios per tier, and refuse `resolution`
 * beside them. Copied verbatim; the 720p and 1080p rows are Seedance 2.5's.
 * Flash lists 720p and 1080p; 2.6 adds 4K. Keys are the tier labels the
 * catalog sizes and rates use; the wire spells the top tier `4k`.
 *
 * A frame image or a source video forbids the pair, so those runs send the
 * tier (`tierWithInputs: 'frames'`) and the input sets the shape.
 */
export const RUNWARE_SEEDANCE_26_DIMENSIONS: Record<'720p' | '1080p' | '4K', Record<'16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9', Dimensions>> = {
  '720p': { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960], '4:3': [1112, 834], '3:4': [834, 1112], '21:9': [1470, 630] },
  '1080p': { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1440, 1440], '4:3': [1664, 1248], '3:4': [1248, 1664], '21:9': [2206, 946] },
  '4K': { '16:9': [3840, 2160], '9:16': [2160, 3840], '1:1': [2880, 2880], '4:3': [3326, 2494], '3:4': [2494, 3326], '21:9': [4398, 1886] },
};

/** https://runware.ai/docs/models/bytedance-seedance-2-6 — the AIR the API takes. */
export const RUNWARE_SEEDANCE_26_MODEL = 'bytedance:seedance@2.6';
/** https://runware.ai/docs/models/bytedance-seedance-2-6-flash — the AIR the API takes. */
export const RUNWARE_SEEDANCE_26_FLASH_MODEL = 'bytedance:seedance@2.6-flash';

export const isSeedance26 = (model: string) => model === RUNWARE_SEEDANCE_26_MODEL || model === RUNWARE_SEEDANCE_26_FLASH_MODEL;

/**
 * Muse Image 2 (Meta) on Runware takes any `width`/`height` from 241 to 4288,
 * and after each side is rounded up to a multiple of 16 the area must be
 * 262,144–4,608,000 pixels and the ratio 1:4–4:1 (schema `x-constraints`,
 * read 2026-12-21). One price at every size ($0.01 per image), so the table
 * offers a 1K and a 2K tier. Every pair is already on the 16-pixel grid, so
 * the rounding moves nothing; `museImage2DimensionsError` checks each one.
 */
export const RUNWARE_MUSE_IMAGE_2_DIMENSIONS: Record<string, Record<string, Dimensions>> = {
  '1k': { '1:1': [1024, 1024], '16:9': [1376, 768], '9:16': [768, 1376], '4:3': [1184, 896], '3:4': [896, 1184], '3:2': [1248, 832], '2:3': [832, 1248], '21:9': [1568, 672] },
  '2k': { '1:1': [2048, 2048], '16:9': [2720, 1536], '9:16': [1536, 2720], '4:3': [2336, 1760], '3:4': [1760, 2336], '3:2': [2496, 1664], '2:3': [1664, 2496], '21:9': [3136, 1344] },
};

/** The tier a Muse Image 2 request with no size renders. */
export const RUNWARE_MUSE_IMAGE_2_DEFAULT_TIER = '1k';

/** https://runware.ai/docs/models/meta-muse-image-2 — the AIR the API takes. */
export const RUNWARE_MUSE_IMAGE_2_MODEL = 'meta:muse@image-2';

export const isMuseImage2 = (model: string) => model === RUNWARE_MUSE_IMAGE_2_MODEL;

/** Muse Image 2's size rules, from the schema above. Null when the pair is accepted. */
export function museImage2DimensionsError(width: number, height: number): string | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 241 || height < 241 || width > 4288 || height > 4288) {
    return 'Muse Image 2 takes a width and height from 241 to 4288 pixels.';
  }
  const w = Math.ceil(width / 16) * 16;
  const h = Math.ceil(height / 16) * 16;
  const area = w * h;
  if (area < 262_144 || area > 4_608_000) return 'Muse Image 2 renders between 262,144 and 4,608,000 pixels.';
  const ratio = w / h;
  if (ratio < 0.25 || ratio > 4) return 'Muse Image 2 renders shapes between 1:4 and 4:1.';
  return null;
}

/**
 * Qwen-Image-3.5 (Alibaba) on Runware takes any `width`/`height` from 182 to
 * 7240, with an area of 262,144–6,553,600 pixels and a ratio of 1:8–8:1
 * (schema `x-constraints`, read 2026-12-31). The price is by area, not by a
 * label: "above 2,250,000 pixels, an image is billed at the higher of the
 * model's two rates" (prompting guide). So every 1K pair below stays at or
 * under 2,250,000 pixels ($0.012) and every 2K pair is above it ($0.024);
 * `tests/providers/qwen-image-3-5.test.ts` holds both tables to that line and
 * to the schema bounds (`qwenImage35DimensionsError` in `qwen-image-3-5.ts`).
 * Exact ratios where the grid allows; 2K is about 4 MP, the size the vendor
 * returns an edit in when no pair is sent.
 */
export const RUNWARE_QWEN_IMAGE_35_DIMENSIONS: Record<'1k' | '2k', Record<string, Dimensions>> = {
  '1k': { '1:1': [1024, 1024], '16:9': [1280, 720], '9:16': [720, 1280], '4:3': [1152, 864], '3:4': [864, 1152], '3:2': [1248, 832], '2:3': [832, 1248], '21:9': [1568, 672] },
  '2k': { '1:1': [2048, 2048], '16:9': [2560, 1440], '9:16': [1440, 2560], '4:3': [2304, 1728], '3:4': [1728, 2304], '3:2': [2496, 1664], '2:3': [1664, 2496], '21:9': [3024, 1296] },
};

/** The tier a Qwen-Image-3.5 request with no size renders: 1K, the first size and the cheaper rate. */
export const RUNWARE_QWEN_IMAGE_35_DEFAULT_TIER = '1k';

/** https://runware.ai/docs/models/alibaba-qwen-image-3-5 — the AIR the API takes. */
export const RUNWARE_QWEN_IMAGE_35_MODEL = 'alibaba:qwen-image@3.5';

export const isQwenImage35 = (model: string) => model === RUNWARE_QWEN_IMAGE_35_MODEL;

/**
 * Vidu Q4 Preview on Runware takes `width`/`height` only without frame images,
 * and then only as one of 25 exact pairs, and the pairs differ by run: a text
 * run has one set, a run with `inputs.referenceImages` another (the two
 * `oneOf` lists under the schema's `allOf`, read 2026-12-31). Five tiers by
 * five shapes each; the 16:9, 1:1 and 9:16 pairs agree at 720p and above, and
 * the 4:3 and 3:4 pairs (and the 540p 16:9 / 9:16) differ by a few pixels.
 * Keys are the catalog's tier labels, which are also the `resolution` enum a
 * frame run sends (`2K`, `4K`, upper case on the wire).
 */
export type ViduQ4Tier = '540p' | '720p' | '1080p' | '2K' | '4K';
export type ViduQ4Ratio = '16:9' | '4:3' | '1:1' | '3:4' | '9:16';

export const RUNWARE_VIDU_Q4_TEXT_DIMENSIONS: Record<ViduQ4Tier, Record<ViduQ4Ratio, Dimensions>> = {
  '540p': { '16:9': [960, 540], '4:3': [832, 624], '1:1': [720, 720], '3:4': [624, 832], '9:16': [540, 960] },
  '720p': { '16:9': [1280, 720], '4:3': [1108, 832], '1:1': [960, 960], '3:4': [832, 1108], '9:16': [720, 1280] },
  '1080p': { '16:9': [1920, 1080], '4:3': [1662, 1248], '1:1': [1440, 1440], '3:4': [1248, 1662], '9:16': [1080, 1920] },
  '2K': { '16:9': [2560, 1440], '4:3': [2216, 1664], '1:1': [1920, 1920], '3:4': [1664, 2216], '9:16': [1440, 2560] },
  '4K': { '16:9': [3840, 2160], '4:3': [3324, 2496], '1:1': [2880, 2880], '3:4': [2496, 3324], '9:16': [2160, 3840] },
};

export const RUNWARE_VIDU_Q4_REFERENCE_DIMENSIONS: Record<ViduQ4Tier, Record<ViduQ4Ratio, Dimensions>> = {
  '540p': { '16:9': [960, 528], '4:3': [816, 608], '1:1': [720, 720], '3:4': [608, 816], '9:16': [528, 960] },
  '720p': { '16:9': [1280, 720], '4:3': [1104, 816], '1:1': [960, 960], '3:4': [816, 1104], '9:16': [720, 1280] },
  '1080p': { '16:9': [1920, 1080], '4:3': [1674, 1238], '1:1': [1440, 1440], '3:4': [1238, 1674], '9:16': [1080, 1920] },
  '2K': { '16:9': [2560, 1440], '4:3': [2208, 1632], '1:1': [1920, 1920], '3:4': [1632, 2208], '9:16': [1440, 2560] },
  '4K': { '16:9': [3840, 2160], '4:3': [3312, 2448], '1:1': [2880, 2880], '3:4': [2448, 3312], '9:16': [2160, 3840] },
};

/** https://runware.ai/docs/models/vidu-q4-preview — the AIR the API takes. */
export const RUNWARE_VIDU_Q4_MODEL = 'vidu:q4@preview';

export const isViduQ4 = (model: string) => model === RUNWARE_VIDU_Q4_MODEL;

/** The tier a request with no size, or a size this model does not publish, renders. */
export const RUNWARE_IDEOGRAM_46_DEFAULT_TIER = '2k';

/** Ideogram 4.6, the generation and reference-edit model. Not Precise Edit. */
export const isIdeogram46 = (model: string) => model === 'ideogram:4.6@0';

/** Precise Edit returns the source image's own dimensions and takes no width or height. */
export const isIdeogram46PreciseEdit = (model: string) => model === 'ideogram:4.6@precise-edit';

/**
 * The pixel table a Runware image model sends, or null when the request
 * carries no dimensions at all (Ideogram 4.6 Precise Edit).
 */
export function runwareDimensionTable(
  modelId: string | undefined,
  /** Size label or preset (`2K`, `4k`). Ideogram 4.6, FLUX 3.1 and Nano Banana 3 have a table per tier. */
  tier?: string
): Record<string, Dimensions> | null {
  if (modelId && isIdeogram46PreciseEdit(modelId)) return null;
  if (modelId && isFlux31Image(modelId)) {
    return RUNWARE_FLUX_31_DIMENSIONS[tier?.toLowerCase() ?? RUNWARE_FLUX_31_DEFAULT_TIER]
      ?? RUNWARE_FLUX_31_DIMENSIONS[RUNWARE_FLUX_31_DEFAULT_TIER];
  }
  if (modelId && isRunwareNanoBanana3(modelId)) {
    return RUNWARE_NANO_BANANA_3_DIMENSIONS[tier?.toLowerCase() ?? RUNWARE_NANO_BANANA_3_DEFAULT_TIER]
      ?? RUNWARE_NANO_BANANA_3_DIMENSIONS[RUNWARE_NANO_BANANA_3_DEFAULT_TIER];
  }
  if (modelId && isPImage2(modelId)) {
    return RUNWARE_P_IMAGE_2_DIMENSIONS[tier?.toLowerCase() ?? RUNWARE_P_IMAGE_2_DEFAULT_TIER]
      ?? RUNWARE_P_IMAGE_2_DIMENSIONS[RUNWARE_P_IMAGE_2_DEFAULT_TIER];
  }
  if (modelId && isMuseImage2(modelId)) {
    return RUNWARE_MUSE_IMAGE_2_DIMENSIONS[tier?.toLowerCase() ?? RUNWARE_MUSE_IMAGE_2_DEFAULT_TIER]
      ?? RUNWARE_MUSE_IMAGE_2_DIMENSIONS[RUNWARE_MUSE_IMAGE_2_DEFAULT_TIER];
  }
  if (modelId && isQwenImage35(modelId)) {
    return RUNWARE_QWEN_IMAGE_35_DIMENSIONS[(tier?.toLowerCase() ?? RUNWARE_QWEN_IMAGE_35_DEFAULT_TIER) as '1k' | '2k']
      ?? RUNWARE_QWEN_IMAGE_35_DIMENSIONS[RUNWARE_QWEN_IMAGE_35_DEFAULT_TIER];
  }
  if (modelId && isIdeogram46(modelId)) {
    return RUNWARE_IDEOGRAM_46_DIMENSIONS[tier?.toLowerCase() ?? RUNWARE_IDEOGRAM_46_DEFAULT_TIER]
      ?? RUNWARE_IDEOGRAM_46_DIMENSIONS[RUNWARE_IDEOGRAM_46_DEFAULT_TIER];
  }
  return RUNWARE_IMAGE_DIMENSIONS;
}

/** Atlas writes these with a star, not an x: `1024*1024`. */
export const ATLAS_IMAGE_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [1024, 1024],
  '16:9': [1344, 768],
  '9:16': [768, 1344],
  '4:3': [1152, 896],
  '3:4': [896, 1152],
  '3:2': [1216, 832],
  '2:3': [832, 1216],
  '21:9': [1536, 640],
};

/**
 * Seedream v5.0 Flash publishes its own size enum, and several Pro pairs
 * (1776×1328, 1328×1776) are not in it. Every pair below is in that enum.
 * Flash bills one price at every size, so these are the larger 2K presets.
 * Read 2026-11-03 from the Flash text-to-image schema.
 */
export const ATLAS_SEEDREAM_FLASH_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [2048, 2048],
  '16:9': [2816, 1584],
  '9:16': [1584, 2816],
  '4:3': [2368, 1776],
  '3:4': [1776, 2368],
  '3:2': [2496, 1664],
  '2:3': [1664, 2496],
  '21:9': [3136, 1344],
};

/**
 * Seedream 5.5 publishes 32 sizes: eight shapes in each of four tiers. The
 * tier is a billing boundary (3K is above 4.63 MP, 2K above 2.61 MP, 1.5K and
 * 1K at or below it), so the table is keyed by tier first and the catalog's
 * size preset picks it. Every pair is in the `size` enum of both the
 * text-to-image and edit schemas, read 2026-11-12; the 3K pairs (Atlas's
 * "max" presets, each the largest of its ratio within 8,294,400 pixels, added
 * 2026-12-03) were read 2026-12-09.
 */
export const ATLAS_SEEDREAM_55_DIMENSIONS: Record<string, Record<string, Dimensions>> = {
  '3k': {
    '1:1': [2880, 2880],
    '16:9': [3840, 2160],
    '9:16': [2160, 3840],
    '4:3': [3264, 2448],
    '3:4': [2448, 3264],
    '3:2': [3504, 2336],
    '2:3': [2336, 3504],
    '21:9': [4368, 1872],
  },
  '2k': {
    '1:1': [2048, 2048],
    '16:9': [2816, 1584],
    '9:16': [1584, 2816],
    '4:3': [2368, 1776],
    '3:4': [1776, 2368],
    '3:2': [2496, 1664],
    '2:3': [1664, 2496],
    '21:9': [3136, 1344],
  },
  '1.5k': {
    '1:1': [1536, 1536],
    '16:9': [2048, 1152],
    '9:16': [1152, 2048],
    '4:3': [1792, 1344],
    '3:4': [1344, 1792],
    '3:2': [1872, 1248],
    '2:3': [1248, 1872],
    '21:9': [2352, 1008],
  },
  '1k': {
    '1:1': [1024, 1024],
    '16:9': [1424, 800],
    '9:16': [800, 1424],
    '4:3': [1152, 864],
    '3:4': [864, 1152],
    '3:2': [1248, 832],
    '2:3': [832, 1248],
    '21:9': [1568, 672],
  },
};

/** The tier a request with no size, or a size this model does not publish, renders: the vendor default. */
export const ATLAS_SEEDREAM_55_DEFAULT_TIER = '2k';

/**
 * MAI-Image-2.6: each edge is 768–2346 and width × height is at most 2,359,296.
 * These pairs sit on that ceiling where the ratio allows it.
 */
export const ATLAS_MAI_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [1536, 1536],
  '16:9': [2048, 1152],
  '9:16': [1152, 2048],
  '4:3': [1728, 1296],
  '3:4': [1296, 1728],
  '3:2': [1872, 1248],
  '2:3': [1248, 1872],
  '21:9': [2016, 864],
};

/**
 * Seedream v5.0 Pro will not take the standard Atlas sizes: it requires
 * 1,048,576–4,194,304 output pixels and every one of them is smaller. These are
 * its own published sizes, all inside its 1.5K billing tier (≤2.36M pixels), so
 * a run costs the $0.036 the catalog quotes rather than the 2K tier's price. It
 * publishes no 3:2 or 21:9 size, so those snap to the nearest shape it does —
 * which is why picking either one is worth marking in the control.
 */
export const ATLAS_SEEDREAM_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [1536, 1536],
  '16:9': [2048, 1152],
  '9:16': [1152, 2048],
  '4:3': [1776, 1328],
  '3:4': [1328, 1776],
  '3:2': [1776, 1328],
  '2:3': [1328, 1776],
  '21:9': [2048, 1152],
};

/** Comet takes OpenAI-style sizes: a literal WxH, not a ratio. */
export const COMET_IMAGE_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [1024, 1024],
  '16:9': [1536, 864],
  '9:16': [864, 1536],
  '4:3': [1152, 896],
  '3:4': [896, 1152],
  '3:2': [1216, 832],
  '2:3': [832, 1216],
  '21:9': [1536, 640],
};

/** Comet video: exact pixel pairs the vendor documents per model tier. */
export const COMET_VIDEO_DIMENSIONS: Record<string, Dimensions> = {
  '16:9': [1280, 720],
  '9:16': [720, 1280],
  '1:1': [960, 960],
};

/** FLUX runs near 1 MP, so Pollinations maps a ratio to ~1 MP dimensions. */
export const POLLINATIONS_IMAGE_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [1024, 1024],
  '16:9': [1280, 720],
  '9:16': [720, 1280],
  '4:3': [1024, 768],
  '3:4': [768, 1024],
  '3:2': [1080, 720],
  '21:9': [1280, 548],
};

/**
 * GPT Image 2.5, at its 1K billing tier. Every pair here is a member of the
 * endpoint's own `size` enum — it accepts nothing else — and every one of them
 * sits under the $0.03 tier, so the price on the card is the price charged.
 *
 * The tier publishes no 16:9, 9:16 or 21:9 size, so those three snap to the
 * widest and tallest shapes it does publish, and the control marks them
 * approximate. Atlas writes this one with an `x`, not the star its other image
 * models take; `atlas.ts` owns that formatting.
 */
export const ATLAS_GPT_IMAGE_DIMENSIONS: Record<string, Dimensions> = {
  '1:1': [1024, 1024],
  '16:9': [1536, 1024],
  '9:16': [1024, 1536],
  '4:3': [1024, 768],
  '3:4': [768, 1024],
  '3:2': [1536, 1024],
  '2:3': [1024, 1536],
  '21:9': [1536, 1024],
};

/**
 * GPT Image 2.6 publishes real wide and tall sizes, so the three shapes 2.5
 * has to snap are exact here. Every pair is in the endpoint's `size` enum, and
 * each quotes at or under 1024x1024 at medium quality (calculator, 2026-11-21),
 * so the one rate on the card covers all of them.
 */
export const ATLAS_GPT_IMAGE_26_DIMENSIONS: Record<string, Dimensions> = {
  ...ATLAS_GPT_IMAGE_DIMENSIONS,
  '16:9': [2048, 1152],
  '9:16': [1152, 2048],
  '21:9': [2560, 1088],
};

/** Atlas picks a table per model, since not every model shares one. */
export const isSeedream = (model: string) => model.startsWith('bytedance/seedream-');

/** Seedream 5.5 has four size tiers and its own body. It must not inherit Pro's pairs either. */
export const isSeedream55 = (model: string) => model.startsWith('bytedance/seedream-v5.5/');

/** Flash has its own size enum. It must not inherit Pro's pairs. */
export const isSeedreamFlash = (model: string) => model.startsWith('bytedance/seedream-v5.0-flash');

/** MAI-Image-2.6 writes `width*height` inside a pixel cap, not a named tier. */
export const isMaiImage = (model: string) => model.startsWith('microsoft/mai-image-2.6');

export const isGptImage25 = (model: string) => model.startsWith('openai/gpt-image-2.5-');

/** GPT Image 2.6. Same `size` / `n` / `background` dialect as 2.5, with a wider size enum. */
export const isGptImage26 = (model: string) => model.startsWith('openai/gpt-image-2.6-');

/**
 * Nano Banana 2 takes a ratio and a tier (`1k`/`2k`/`4k`) and publishes no
 * pixel pair for either, so this app has no number to show. It belongs with
 * Gemini and fal below, not with the models that name their own sizes.
 */
/** Nano Banana 2 and Lite. 2.1 starts with the same prefix and must not match. */
export const isNanoBanana2 = (model: string) => /^google\/nano-banana-2(?:-lite)?\//.test(model);

/** Nano Banana 2.1. Atlas hangs `-developer` off the model, then the mode. */
export const isNanoBanana21 = (model: string) => model.startsWith('google/nano-banana-2.1');

/**
 * Nano Banana 3 on Atlas (`google/nano-banana-3/text-to-image` and `/edit`).
 * Like 2.1 it takes a ratio and a tier (`1k`/`2k`/`4k`/`8k`), never a pixel
 * pair, so it has no table. The prefix needs the slash: Runware's NB3 is
 * `google:gemini-nano-banana@3`, and fal's endpoints (`google/nano-banana-3`)
 * never reach the Atlas adapter.
 */
export const isAtlasNanoBanana3 = (model: string) => model.startsWith('google/nano-banana-3/');

/** Kling Image 4.0 takes a ratio and a tier (`2k`/`4k`) and publishes no pixel pair. */
export const isKlingImage4 = (model: string) => model.startsWith('kwaivgi/kling-image-v4.0/');

/** Luma Uni 1 takes a ratio from its own enum and publishes no pixels either. */
export const isLumaUni = (model: string) => model.startsWith('luma/uni-');

/**
 * The pixel table an Atlas image model actually sends, or null when this app
 * has no pair to show. Seedream 5.5 and Flash are checked before Seedream
 * because they share that prefix. MAI edit takes `size: 'default'` and no ratio, so it has no table.
 */
export function atlasDimensionTable(
  modelId: string | undefined,
  /** Size label or preset (`2K`, `1.5k`). Only Seedream 5.5 has a table per tier. */
  tier?: string
): Record<string, Dimensions> | null {
  if (modelId && (isNanoBanana2(modelId) || isNanoBanana21(modelId) || isAtlasNanoBanana3(modelId) || isLumaUni(modelId) || isKlingImage4(modelId))) return null;
  if (modelId && isMaiImage(modelId) && modelId.endsWith('/edit')) return null;
  if (modelId && isSeedream55(modelId)) {
    return ATLAS_SEEDREAM_55_DIMENSIONS[tier?.toLowerCase() ?? ATLAS_SEEDREAM_55_DEFAULT_TIER]
      ?? ATLAS_SEEDREAM_55_DIMENSIONS[ATLAS_SEEDREAM_55_DEFAULT_TIER];
  }
  if (modelId && isSeedreamFlash(modelId)) return ATLAS_SEEDREAM_FLASH_DIMENSIONS;
  if (modelId && isMaiImage(modelId)) return ATLAS_MAI_DIMENSIONS;
  if (modelId && isSeedream(modelId)) return ATLAS_SEEDREAM_DIMENSIONS;
  if (modelId && isGptImage26(modelId)) return ATLAS_GPT_IMAGE_26_DIMENSIONS;
  if (modelId && isGptImage25(modelId)) return ATLAS_GPT_IMAGE_DIMENSIONS;
  return ATLAS_IMAGE_DIMENSIONS;
}

/**
 * Look up a ratio in a table the way an adapter does, including its fallback,
 * so a control promises exactly what the request will send. The fallback is a
 * parameter because it is not the same everywhere: an image with no ratio is
 * square, while Comet's video route lands on landscape.
 */
/**
 * Pixels Pollinations' anonymous endpoint (the one the browser calls, with no
 * key) actually returns: at most 768² of them, ratio kept. Measured 2026-10-16:
 * 1024×1024 came back 768×768 and 720×1280 came back 576×1024, with a
 * pollinations.ai mark despite `nologo=true` (UX audit M6). The request still
 * asks for the full size, in case the free tier lifts the cap.
 */
export const POLLINATIONS_FREE_MAX_PIXELS = 768 * 768;

/**
 * What the free tier renders for a ratio. Whole pixels, not a coarser grid:
 * the measured sizes land on whole pixels anyway, and snapping to 8 bent 3:2
 * into 944 × 624, which the label would then have to call "nearly 3:2".
 */
export function pollinationsFreeDimensions(aspectRatio: string | undefined): Dimensions {
  const [width, height] = ratioDimensions(POLLINATIONS_IMAGE_DIMENSIONS, aspectRatio);
  const scale = Math.min(1, Math.sqrt(POLLINATIONS_FREE_MAX_PIXELS / (width * height)));
  return [Math.round(width * scale), Math.round(height * scale)];
}

export function ratioDimensions(
  table: Record<string, Dimensions>,
  aspectRatio: string | undefined,
  fallback: string = '1:1'
): Dimensions {
  return table[aspectRatio ?? fallback] ?? table[fallback];
}

/**
 * The pixels an image engine will actually render for a ratio, or null when
 * the vendor decides and we have no published table. Gemini, fal, Kie, PiAPI
 * and Cloudflare are all in the second group; showing them a number would be
 * this app inventing one.
 */
export function imageDimensions(
  engine: string,
  modelId: string | undefined,
  aspectRatio: string | undefined,
  /** The selected size tier, for a model whose pixels depend on it. */
  tier?: string
): Dimensions | null {
  if (engine === 'runware') {
    const table = runwareDimensionTable(modelId, tier);
    return table ? ratioDimensions(table, aspectRatio) : null;
  }
  // Comet's Gemini route sends a ratio and a tier, not pixels, and Google
  // decides the pixels, as it does on the Gemini engine.
  if (engine === 'comet') return isCometGeminiImage(modelId) ? null : ratioDimensions(COMET_IMAGE_DIMENSIONS, aspectRatio);
  if (engine === 'pollinations') return ratioDimensions(POLLINATIONS_IMAGE_DIMENSIONS, aspectRatio);
  if (engine === 'atlas') {
    const table = atlasDimensionTable(modelId, tier);
    return table ? ratioDimensions(table, aspectRatio) : null;
  }
  return null;
}
