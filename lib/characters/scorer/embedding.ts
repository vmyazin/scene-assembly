/** Vector arithmetic for identity embeddings. Pure. */
import type { FaceEmbedding } from './types';

/** Scales a vector to unit length. Null for an all-zero or non-finite vector, which carries no identity. */
export function l2Normalize(values: ArrayLike<number>): FaceEmbedding | null {
  let sum = 0;
  for (let index = 0; index < values.length; index += 1) sum += values[index] * values[index];
  const norm = Math.sqrt(sum);
  if (!Number.isFinite(norm) || norm < 1e-12) return null;
  const out = new Float32Array(values.length);
  for (let index = 0; index < values.length; index += 1) out[index] = values[index] / norm;
  return out;
}

/**
 * Raw cosine similarity, -1 to 1. Normalises as it goes, so it is right for any
 * two vectors and not only for unit ones. Zero when either has no length or the
 * sizes differ: two vectors that cannot be compared never look alike.
 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    aa += a[index] * a[index];
    bb += b[index] * b[index];
  }
  const norm = Math.sqrt(aa) * Math.sqrt(bb);
  if (!Number.isFinite(norm) || norm < 1e-12) return 0;
  return Math.min(1, Math.max(-1, dot / norm));
}

/** The middle value; the mean of the two middle values for an even count. Null for an empty list. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
