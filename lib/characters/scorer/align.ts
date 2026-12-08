/**
 * Face alignment for SFace, as pure functions.
 *
 * Mirrors OpenCV's `FaceRecognizerSF::alignCrop`: a similarity transform
 * (rotation, uniform scale, translation, never a mirror) takes the five
 * detected landmarks onto a fixed template, and the face is resampled into a
 * 112 x 112 crop. The embedding model was trained on crops aligned this way, so
 * a different template or a stretched crop would quietly lower every score.
 */
import type { DetectedFace, PixelImage, Point } from './types';

export const SFACE_INPUT_SIZE = 112;

/** Where the landmarks sit in an aligned crop, in the detector's landmark order. */
export const SFACE_TEMPLATE: readonly Point[] = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
];

/** `[a, b, tx, ty]` for x' = a x - b y + tx, y' = b x + a y + ty. */
export type Similarity = [a: number, b: number, tx: number, ty: number];

/**
 * The least-squares similarity transform taking `from` onto `to` (Umeyama's
 * solution, which in two dimensions has this closed form). Null when the
 * source points coincide, which leaves no scale to solve for.
 */
export function similarityTransform(from: readonly Point[], to: readonly Point[]): Similarity | null {
  const count = Math.min(from.length, to.length);
  if (count < 2) return null;
  let fx = 0;
  let fy = 0;
  let tx = 0;
  let ty = 0;
  for (let index = 0; index < count; index += 1) {
    fx += from[index].x;
    fy += from[index].y;
    tx += to[index].x;
    ty += to[index].y;
  }
  fx /= count;
  fy /= count;
  tx /= count;
  ty /= count;
  let dot = 0;
  let cross = 0;
  let spread = 0;
  for (let index = 0; index < count; index += 1) {
    const sx = from[index].x - fx;
    const sy = from[index].y - fy;
    const dx = to[index].x - tx;
    const dy = to[index].y - ty;
    dot += sx * dx + sy * dy;
    cross += sx * dy - sy * dx;
    spread += sx * sx + sy * sy;
  }
  if (!(spread > 1e-9)) return null;
  const a = dot / spread;
  const b = cross / spread;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a * a + b * b < 1e-12) return null;
  return [a, b, tx - (a * fx - b * fy), ty - (b * fx + a * fy)];
}

export function applySimilarity(transform: Similarity, point: Point): Point {
  const [a, b, tx, ty] = transform;
  return { x: a * point.x - b * point.y + tx, y: b * point.x + a * point.y + ty };
}

/**
 * The aligned crop as the embedding model's input: `[1, 3, 112, 112]`, planes
 * in R, G, B order, values 0 to 255. Pixels that fall outside the image are
 * black, as with OpenCV's constant border. Null when the landmarks cannot be
 * aligned.
 */
export function alignedFaceTensor(image: PixelImage, face: Pick<DetectedFace, 'landmarks'>): Float32Array | null {
  const transform = similarityTransform(face.landmarks, SFACE_TEMPLATE);
  if (!transform) return null;
  const [a, b, tx, ty] = transform;
  // Invert once: a crop pixel is looked up in the image, not pushed into the crop.
  const scale = a * a + b * b;
  const ia = a / scale;
  const ib = -b / scale;
  const size = SFACE_INPUT_SIZE;
  const plane = size * size;
  const tensor = new Float32Array(3 * plane);
  const { data, width, height } = image;
  for (let v = 0; v < size; v += 1) {
    for (let u = 0; u < size; u += 1) {
      const dx = u - tx;
      const dy = v - ty;
      const sx = ia * dx - ib * dy;
      const sy = ib * dx + ia * dy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const at = v * size + u;
      for (let channel = 0; channel < 3; channel += 1) {
        let value = 0;
        for (let corner = 0; corner < 4; corner += 1) {
          const x = x0 + (corner & 1);
          const y = y0 + (corner >> 1);
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const weight = (corner & 1 ? fx : 1 - fx) * (corner >> 1 ? fy : 1 - fy);
          value += data[(y * width + x) * 4 + channel] * weight;
        }
        tensor[channel * plane + at] = value;
      }
    }
  }
  return tensor;
}
