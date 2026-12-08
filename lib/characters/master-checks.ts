/**
 * The master photo checks (spec, "The creation wizard", step 2). They run in
 * the browser as soon as an image is dropped, on the detector's answer and the
 * decoded pixels, and each failing one carries the hint that fixes it.
 *
 * Pure: no DOM, no scorer. The detector is asked by the caller, so a fake one
 * drives these in tests and the same function would run anywhere.
 *
 * Only "exactly one face" blocks, and only when there are two or more. The
 * others warn and lower the meter, because a stylised or illustrated character
 * can fail them and still be usable. No face at all is a warning too: an
 * illustrated character works, it just cannot be scored, and the wizard says
 * so here, early, instead of failing later.
 *
 * The numbers below are first guesses, not measurements, like the thresholds
 * in `thresholds.ts`. The occlusion check is the least certain of the five
 * (the spec asks for a prototype before its copy is trusted).
 */
import type { DetectedFace, PixelImage } from './scorer/types';
import { largestFace } from './scorer/yunet';

export const MASTER_CHECK_LIMITS = {
  /** The face box should cover at least this share of the picture. Below it: "crop closer". */
  minFaceArea: 0.03,
  /** Variance of the Laplacian inside the face box, on a downsampled grey crop. Below it reads as blurry. */
  minSharpness: 60,
  /** Difference in mean brightness between the two halves of the face, as a share of the brighter one. */
  maxSideImbalance: 0.35,
  /** A face the detector is less sure of than this is probably partly covered. */
  clearFaceScore: 0.9,
  /** Standard deviation of brightness around the eyes. Sunglasses and a fringe flatten it. */
  minEyeContrast: 10,
  /** Long edge of the grey crop the measurements run on, so a 2048 px photo costs the same as a small one. */
  sampleEdge: 160,
} as const;

export type MasterCheckId = 'one-face' | 'face-size' | 'sharpness' | 'lighting' | 'occlusion';
export type MasterCheckStatus = 'ok' | 'warn' | 'block' | 'skipped';

export interface MasterCheck {
  id: MasterCheckId;
  /** What passing looks like, shown beside the mark: "One face", "Sharp". */
  label: string;
  status: MasterCheckStatus;
  /** The fix, shown only when the check did not pass. */
  hint?: string;
}

export const MASTER_CHECK_HINTS: Record<MasterCheckId, string> = {
  'one-face': 'More than one face. Crop to one person.',
  'face-size': 'Face is too small, crop closer.',
  sharpness: 'This looks blurry. Try a sharper photo.',
  lighting: 'One side is in shadow. Try even light.',
  occlusion: 'Sunglasses or hair cover the face.',
};

/** Shown in place of the one-face hint when nothing was detected. Not a block. */
export const NO_FACE_HINT =
  'No face found. An illustrated character still works, but its results cannot be given a match score.';

const LABELS: Record<MasterCheckId, string> = {
  'one-face': 'One face',
  'face-size': 'Face size',
  sharpness: 'Sharp',
  lighting: 'Even lighting',
  occlusion: 'Nothing covering the face',
};

interface GreyCrop {
  width: number;
  height: number;
  values: Float32Array;
}

/** Brightness of one pixel, 0 to 255. */
function luminance(data: PixelImage['data'], offset: number): number {
  return 0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2];
}

/**
 * A grey, nearest-neighbour downsample of one box of the image. Empty when the
 * box falls outside the picture or the pixel buffer is too short to hold it
 * (a test frame with no real pixels).
 */
export function greyCrop(image: PixelImage, box: DetectedFace['box'], edge: number = MASTER_CHECK_LIMITS.sampleEdge): GreyCrop {
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(image.width, Math.ceil(box.x + box.width));
  const y1 = Math.min(image.height, Math.ceil(box.y + box.height));
  const boxWidth = x1 - x0;
  const boxHeight = y1 - y0;
  if (boxWidth < 2 || boxHeight < 2 || image.data.length < image.width * image.height * 4) {
    return { width: 0, height: 0, values: new Float32Array(0) };
  }
  const step = Math.max(1, Math.max(boxWidth, boxHeight) / edge);
  const width = Math.max(1, Math.floor(boxWidth / step));
  const height = Math.max(1, Math.floor(boxHeight / step));
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const y = Math.min(y1 - 1, Math.floor(y0 + row * step));
    for (let column = 0; column < width; column += 1) {
      const x = Math.min(x1 - 1, Math.floor(x0 + column * step));
      values[row * width + column] = luminance(image.data, (y * image.width + x) * 4);
    }
  }
  return { width, height, values };
}

function meanAndDeviation(values: ArrayLike<number>): { mean: number; deviation: number } {
  if (values.length === 0) return { mean: 0, deviation: 0 };
  let sum = 0;
  for (let index = 0; index < values.length; index += 1) sum += values[index];
  const mean = sum / values.length;
  let squares = 0;
  for (let index = 0; index < values.length; index += 1) squares += (values[index] - mean) ** 2;
  return { mean, deviation: Math.sqrt(squares / values.length) };
}

/** Variance of the four-neighbour Laplacian: edges make it large, blur makes it small. */
export function laplacianVariance(crop: GreyCrop): number | null {
  const { width, height, values } = crop;
  if (width < 3 || height < 3) return null;
  const responses: number[] = [];
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const at = y * width + x;
      responses.push(values[at - 1] + values[at + 1] + values[at - width] + values[at + width] - 4 * values[at]);
    }
  }
  const { deviation } = meanAndDeviation(responses);
  return deviation * deviation;
}

/** Mean brightness of the left and right halves of the crop (image left and right). */
export function sideBrightness(crop: GreyCrop): { left: number; right: number } | null {
  const { width, height, values } = crop;
  if (width < 2 || height < 1) return null;
  const half = Math.floor(width / 2);
  let left = 0;
  let right = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < half; x += 1) left += values[y * width + x];
    for (let x = width - half; x < width; x += 1) right += values[y * width + x];
  }
  const count = half * height;
  return { left: left / count, right: right / count };
}

/** Brightness spread in a square around each eye landmark, averaged over both eyes. */
function eyeContrast(image: PixelImage, face: DetectedFace): number | null {
  const size = Math.max(4, face.box.width * 0.22);
  const deviations: number[] = [];
  for (const eye of [face.landmarks[0], face.landmarks[1]]) {
    const crop = greyCrop(image, { x: eye.x - size / 2, y: eye.y - size / 2, width: size, height: size }, 32);
    if (crop.values.length < 4) return null;
    deviations.push(meanAndDeviation(crop.values).deviation);
  }
  return (deviations[0] + deviations[1]) / 2;
}

const result = (id: MasterCheckId, status: MasterCheckStatus, hint?: string): MasterCheck => ({
  id,
  label: LABELS[id],
  status,
  ...(status === 'ok' || status === 'skipped' ? {} : { hint: hint ?? MASTER_CHECK_HINTS[id] }),
});

/**
 * The five checks, in the order the wizard lists them. A measurement the
 * pixels cannot support (a buffer too small to read) is `skipped`, never a
 * failure: a check that cannot look must not tell anyone to change their photo.
 */
export function masterPhotoChecks(image: PixelImage, faces: readonly DetectedFace[]): MasterCheck[] {
  if (faces.length === 0) {
    return [
      result('one-face', 'warn', NO_FACE_HINT),
      result('face-size', 'skipped'),
      result('sharpness', 'skipped'),
      result('lighting', 'skipped'),
      result('occlusion', 'skipped'),
    ];
  }
  const face = largestFace(faces)!;
  const checks: MasterCheck[] = [result('one-face', faces.length === 1 ? 'ok' : 'block')];

  const area = (face.box.width * face.box.height) / Math.max(1, image.width * image.height);
  checks.push(result('face-size', area >= MASTER_CHECK_LIMITS.minFaceArea ? 'ok' : 'warn'));

  const crop = greyCrop(image, face.box);
  const sharpness = laplacianVariance(crop);
  checks.push(result('sharpness', sharpness === null ? 'skipped' : sharpness >= MASTER_CHECK_LIMITS.minSharpness ? 'ok' : 'warn'));

  const sides = sideBrightness(crop);
  if (!sides) {
    checks.push(result('lighting', 'skipped'));
  } else {
    const brighter = Math.max(sides.left, sides.right);
    const imbalance = brighter > 0 ? Math.abs(sides.left - sides.right) / brighter : 0;
    checks.push(result('lighting', imbalance <= MASTER_CHECK_LIMITS.maxSideImbalance ? 'ok' : 'warn'));
  }

  const contrast = eyeContrast(image, face);
  const covered = face.score < MASTER_CHECK_LIMITS.clearFaceScore || (contrast !== null && contrast < MASTER_CHECK_LIMITS.minEyeContrast);
  checks.push(result('occlusion', covered ? 'warn' : 'ok'));
  return checks;
}

/** Whether the master may be locked: only more than one face blocks. */
export function masterBlocked(checks: readonly MasterCheck[]): boolean {
  return checks.some((check) => check.status === 'block');
}

/** Warnings lower the meter; a skipped check does not. */
export function masterWarnings(checks: readonly MasterCheck[]): number {
  return checks.filter((check) => check.status === 'warn').length;
}
