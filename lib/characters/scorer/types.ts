/**
 * The face scorer port (docs/codex/specs/2026-12-08-character-library-design.md,
 * "Consistency engine").
 *
 * Everything in this folder except `browser.ts` uses relative imports and no
 * DOM API, because three hosts run it: the browser (ONNX Runtime Web), the
 * scorer container (ONNX Runtime for Node) and the tests (a fake). One port and
 * one set of pre- and post-processing is what keeps a browser score and a
 * server score comparable.
 */

/** Decoded pixels, four bytes per pixel in RGBA order. The shape of a canvas `ImageData`. */
export interface PixelImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export interface Point {
  x: number;
  y: number;
}

/** One detected face, in the coordinates of the image it was found in. */
export interface DetectedFace {
  box: { x: number; y: number; width: number; height: number };
  /** Right eye, left eye, nose tip, right mouth corner, left mouth corner (the person's right is the image's left). */
  landmarks: [Point, Point, Point, Point, Point];
  /** Detector confidence, 0 to 1. */
  score: number;
}

/** An L2-normalised identity vector. Held in memory for one scoring run and never stored. */
export type FaceEmbedding = Float32Array;

export interface FaceScorer {
  /** Carried on every score, so numbers from different models are never compared. For example 'sface-2021dec-int8@1'. */
  readonly id: string;
  /** Faces in the image, most confident first. Empty when there is none. */
  detect(image: PixelImage): Promise<DetectedFace[]>;
  /** The identity vector of one detected face. */
  embed(image: PixelImage, face: DetectedFace): Promise<FaceEmbedding>;
  /** Raw cosine similarity of two embeddings, -1 to 1. */
  compare(a: FaceEmbedding, b: FaceEmbedding): number;
}

/** One decoded frame of a result. A still image is a single frame with no time. */
export interface ScoredFrame {
  image: PixelImage;
  atSeconds?: number;
}
