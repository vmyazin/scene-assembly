/**
 * YuNet pre- and post-processing, as pure functions.
 *
 * Mirrors OpenCV's `FaceDetectorYN` (modules/objdetect/src/face_detect.cpp):
 * BGR floats 0 to 255 with no mean or scale, three output strides, a score of
 * sqrt(class x objectness), then non-maximum suppression. ONNX Runtime needs
 * the model's fixed 640 x 640 input, so the image is fitted into that square
 * from the top-left corner and the results are scaled back.
 */
import type { DetectedFace, PixelImage, Point } from './types';

export const YUNET_INPUT_SIZE = 640;
export const YUNET_STRIDES = [8, 16, 32] as const;
/** At most this many faces survive suppression. A scene never needs more, and it bounds the work on a crowd. */
export const YUNET_MAX_FACES = 20;

export interface YunetInput {
  /** `[1, 3, 640, 640]`, planes in B, G, R order. */
  tensor: Float32Array;
  /** Input pixels per image pixel. Divide a coordinate by it to get back to the image. */
  scale: number;
}

/**
 * Fits the image inside the model's square (the long edge becomes 640), samples
 * it bilinearly and leaves the rest black. Hosts should hand in frames that are
 * not far above 640 on the long edge: a canvas or ffmpeg downscale filters
 * properly, and this resampler does not.
 */
export function yunetInput(image: PixelImage): YunetInput {
  const size = YUNET_INPUT_SIZE;
  const scale = size / Math.max(image.width, image.height);
  const width = Math.max(1, Math.min(size, Math.round(image.width * scale)));
  const height = Math.max(1, Math.min(size, Math.round(image.height * scale)));
  const plane = size * size;
  const tensor = new Float32Array(3 * plane);
  const { data } = image;
  for (let y = 0; y < height; y += 1) {
    // Pixel centres map to pixel centres.
    const sy = Math.min(image.height - 1, Math.max(0, (y + 0.5) / scale - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(image.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(image.width - 1, Math.max(0, (x + 0.5) / scale - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(image.width - 1, x0 + 1);
      const fx = sx - x0;
      const a = (y0 * image.width + x0) * 4;
      const b = (y0 * image.width + x1) * 4;
      const c = (y1 * image.width + x0) * 4;
      const d = (y1 * image.width + x1) * 4;
      const wa = (1 - fx) * (1 - fy);
      const wb = fx * (1 - fy);
      const wc = (1 - fx) * fy;
      const wd = fx * fy;
      const at = y * size + x;
      // RGBA in, BGR planes out.
      tensor[at] = data[a + 2] * wa + data[b + 2] * wb + data[c + 2] * wc + data[d + 2] * wd;
      tensor[plane + at] = data[a + 1] * wa + data[b + 1] * wb + data[c + 1] * wc + data[d + 1] * wd;
      tensor[2 * plane + at] = data[a] * wa + data[b] * wb + data[c] * wc + data[d] * wd;
    }
  }
  return { tensor, scale };
}

/** The twelve output names, in the order the model declares them. */
export function yunetOutputNames(): string[] {
  return ['cls', 'obj', 'bbox', 'kps'].flatMap((head) => YUNET_STRIDES.map((stride) => `${head}_${stride}`));
}

export type YunetOutputs = Record<string, ArrayLike<number>>;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Turns the raw heads into faces in image coordinates. Candidates under
 * `minScore` are dropped before any box is computed.
 */
export function decodeYunet(outputs: YunetOutputs, options: { scale: number; minScore: number }): DetectedFace[] {
  const faces: DetectedFace[] = [];
  for (const stride of YUNET_STRIDES) {
    const cols = YUNET_INPUT_SIZE / stride;
    const rows = YUNET_INPUT_SIZE / stride;
    const cls = outputs[`cls_${stride}`];
    const obj = outputs[`obj_${stride}`];
    const bbox = outputs[`bbox_${stride}`];
    const kps = outputs[`kps_${stride}`];
    if (!cls || !obj || !bbox || !kps || cls.length < rows * cols || obj.length < rows * cols || bbox.length < rows * cols * 4 || kps.length < rows * cols * 10) {
      throw new Error(`The detector returned no usable output for stride ${stride}.`);
    }
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const index = row * cols + col;
        const score = Math.sqrt(clamp01(cls[index]) * clamp01(obj[index]));
        if (!(score >= options.minScore)) continue;
        const cx = (col + bbox[index * 4]) * stride;
        const cy = (row + bbox[index * 4 + 1]) * stride;
        const width = Math.exp(bbox[index * 4 + 2]) * stride;
        const height = Math.exp(bbox[index * 4 + 3]) * stride;
        const landmarks: Point[] = [];
        for (let point = 0; point < 5; point += 1) {
          landmarks.push({
            x: ((kps[index * 10 + point * 2] + col) * stride) / options.scale,
            y: ((kps[index * 10 + point * 2 + 1] + row) * stride) / options.scale,
          });
        }
        faces.push({
          box: {
            x: (cx - width / 2) / options.scale,
            y: (cy - height / 2) / options.scale,
            width: width / options.scale,
            height: height / options.scale,
          },
          landmarks: landmarks as DetectedFace['landmarks'],
          score,
        });
      }
    }
  }
  return faces;
}

/** Intersection over union of two boxes, 0 to 1. */
export function boxIou(a: DetectedFace['box'], b: DetectedFace['box']): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const overlap = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = a.width * a.height + b.width * b.height - overlap;
  return union > 0 ? overlap / union : 0;
}

/**
 * Non-maximum suppression: the most confident detection of each face survives,
 * anything overlapping it by more than `maxIou` goes. Returned most confident
 * first.
 */
export function suppressOverlaps(faces: readonly DetectedFace[], maxIou: number, limit = YUNET_MAX_FACES): DetectedFace[] {
  const ordered = [...faces].sort((a, b) => b.score - a.score);
  const kept: DetectedFace[] = [];
  for (const face of ordered) {
    if (kept.length >= limit) break;
    if (kept.every((other) => boxIou(face.box, other.box) <= maxIou)) kept.push(face);
  }
  return kept;
}

/** Decode plus suppression: what a detector returns for one image. */
export function facesFromYunet(outputs: YunetOutputs, options: { scale: number; minScore: number; maxIou: number }): DetectedFace[] {
  return suppressOverlaps(decodeYunet(outputs, options), options.maxIou);
}

/** The largest face by box area, which is the subject when a master image holds more than one. */
export function largestFace(faces: readonly DetectedFace[]): DetectedFace | undefined {
  return faces.reduce<DetectedFace | undefined>(
    (best, face) => (!best || face.box.width * face.box.height > best.box.width * best.box.height ? face : best),
    undefined
  );
}
