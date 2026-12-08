/**
 * A deterministic `FaceScorer` for tests, and synthetic embeddings to feed it.
 * No model, no pixels of a real person: an "image" is an empty frame object
 * and the faces "in" it are whatever the test registered for it.
 */
import { cosineSimilarity } from '@/lib/characters/scorer/embedding';
import type { DetectedFace, FaceEmbedding, FaceScorer, PixelImage } from '@/lib/characters/scorer/types';

const DIMENSIONS = 128;
let nextNoiseAxis = 64;

/**
 * A unit vector whose cosine to identity `identity`'s base vector is exactly
 * `cosine`. Different identities are orthogonal, and every call gets its own
 * noise axis, so two samples of one identity are not accidentally identical.
 */
export function embeddingOf(identity: number, cosine = 1): FaceEmbedding {
  const vector = new Float32Array(DIMENSIONS);
  vector[identity] = cosine;
  if (cosine < 1) {
    vector[nextNoiseAxis] = Math.sqrt(1 - cosine * cosine);
    nextNoiseAxis = nextNoiseAxis + 1 >= DIMENSIONS ? 64 : nextNoiseAxis + 1;
  }
  return vector;
}

export function frame(width = 64, height = 64): PixelImage {
  return { width, height, data: new Uint8Array(4) };
}

export function faceAt(x: number, size = 20, score = 0.95): DetectedFace {
  const point = (dx: number, dy: number) => ({ x: x + dx * size, y: dy * size });
  return {
    box: { x, y: 0, width: size, height: size },
    landmarks: [point(0.3, 0.4), point(0.7, 0.4), point(0.5, 0.6), point(0.35, 0.8), point(0.65, 0.8)],
    score,
  };
}

export interface FakeFace {
  embedding: FaceEmbedding;
  face?: DetectedFace;
}

export interface FakeScorer extends FaceScorer {
  /** Registers the faces "in" an image and returns the image. */
  show(image: PixelImage, faces: FakeFace[]): PixelImage;
  readonly detected: PixelImage[];
  readonly embedded: number;
}

export function createFakeScorer(id = 'fake@1'): FakeScorer {
  const scenes = new Map<PixelImage, { face: DetectedFace; embedding: FaceEmbedding }[]>();
  const detected: PixelImage[] = [];
  let embedded = 0;
  return {
    id,
    detected,
    get embedded() {
      return embedded;
    },
    show(image, faces) {
      scenes.set(image, faces.map((entry, index) => ({ embedding: entry.embedding, face: entry.face ?? faceAt(index * 30, 20, 0.99 - index * 0.01) })));
      return image;
    },
    async detect(image) {
      detected.push(image);
      return (scenes.get(image) ?? []).map((entry) => entry.face);
    },
    async embed(image, face) {
      embedded += 1;
      const found = (scenes.get(image) ?? []).find((entry) => entry.face === face);
      if (!found) throw new Error('That face is not in this image.');
      return found.embedding;
    },
    compare: cosineSimilarity,
  };
}
