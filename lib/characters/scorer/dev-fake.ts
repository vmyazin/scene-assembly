/**
 * A deterministic stand-in for the face scorer, for local development only.
 *
 * It downloads nothing and knows nothing about faces. Its "face" is the middle
 * of the picture, and its "embedding" is an 8 x 8 grey thumbnail of that
 * region, so two crops of the same photo match strongly and unrelated
 * pictures land wherever their tones put them. That is enough to click
 * through the wizard, see an angle admitted or refused, and see a match badge,
 * on a machine that cannot reach Hugging Face.
 *
 * Its id names it, so a number it produced can never pass for a real score.
 * It is switched on only by `?fakeScorer=1` in a development build (see
 * `lib/characters/scorer-source.ts`); production never reaches this file's code.
 */
import { cosineSimilarity, l2Normalize } from './embedding';
import type { DetectedFace, FaceEmbedding, FaceScorer, PixelImage } from './types';

export const DEV_FAKE_BROWSER_SCORER_ID = 'dev-fake-browser@1';

const GRID = 8;

function grey(image: PixelImage, x: number, y: number): number {
  const offset = (Math.min(image.height - 1, Math.max(0, Math.floor(y))) * image.width + Math.min(image.width - 1, Math.max(0, Math.floor(x)))) * 4;
  return 0.299 * image.data[offset] + 0.587 * image.data[offset + 1] + 0.114 * image.data[offset + 2];
}

function thumbnail(image: PixelImage, box: DetectedFace['box']): number[] {
  const values: number[] = [];
  for (let row = 0; row < GRID; row += 1) {
    for (let column = 0; column < GRID; column += 1) {
      values.push(grey(image, box.x + ((column + 0.5) / GRID) * box.width, box.y + ((row + 0.5) / GRID) * box.height));
    }
  }
  return values;
}

/** The middle half of the picture, with landmarks turned a little so no slot reads it as a front view. */
function centralFace(image: PixelImage): DetectedFace {
  const size = Math.min(image.width, image.height) * 0.5;
  const x = (image.width - size) / 2;
  const y = (image.height - size) / 2;
  const at = (dx: number, dy: number) => ({ x: x + dx * size, y: y + dy * size });
  return {
    box: { x, y, width: size, height: size },
    landmarks: [at(0.3, 0.4), at(0.7, 0.4), at(0.58, 0.6), at(0.35, 0.8), at(0.65, 0.8)],
    score: 0.97,
  };
}

export function createDevFakeScorer(): FaceScorer {
  return {
    id: DEV_FAKE_BROWSER_SCORER_ID,
    async detect(image) {
      if (image.width < 8 || image.height < 8 || image.data.length < image.width * image.height * 4) return [];
      const face = centralFace(image);
      const values = thumbnail(image, face.box);
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      const spread = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
      // A flat picture has nothing in it, which is the closest this fake gets to "no face".
      return spread < 3 ? [] : [face];
    },
    async embed(image, face): Promise<FaceEmbedding> {
      const values = thumbnail(image, face.box);
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      return l2Normalize(values.map((value) => value - mean)) ?? new Float32Array(values.length);
    },
    compare: cosineSimilarity,
  };
}
