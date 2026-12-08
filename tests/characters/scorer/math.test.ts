import { describe, expect, it } from 'vitest';

import { alignedFaceTensor, applySimilarity, SFACE_INPUT_SIZE, SFACE_TEMPLATE, similarityTransform } from '@/lib/characters/scorer/align';
import { assignFaces } from '@/lib/characters/scorer/assign';
import { cosineSimilarity, l2Normalize, median } from '@/lib/characters/scorer/embedding';
import { SCORE_MAX_FRAMES, scoreFrameCount, scoreSampleTimes } from '@/lib/characters/scorer/schedule';
import type { PixelImage, Point } from '@/lib/characters/scorer/types';

describe('embedding arithmetic', () => {
  it('normalises to unit length and refuses a vector with no length', () => {
    const unit = l2Normalize([3, 4])!;
    expect(Array.from(unit)).toEqual([expect.closeTo(0.6, 6), expect.closeTo(0.8, 6)]);
    expect(l2Normalize([0, 0, 0])).toBeNull();
    expect(l2Normalize([Number.NaN, 1])).toBeNull();
  });

  it('gives the raw cosine for vectors of any length, clamped to -1..1', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([2, 0], [0, 5])).toBe(0);
    expect(cosineSimilarity([1, 0], [-3, 0])).toBe(-1);
    expect(cosineSimilarity([1, 1], [1, 0])).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('never calls two incomparable vectors alike', () => {
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
  });

  it('takes the median, averaging the two middle values', () => {
    expect(median([])).toBeNull();
    expect(median([0.4])).toBe(0.4);
    expect(median([0.9, 0.1, 0.5])).toBe(0.5);
    expect(median([0.2, 0.8, 0.4, 0.6])).toBeCloseTo(0.5, 9);
  });
});

describe('scoreSampleTimes', () => {
  it('samples first, quarter, half, three-quarter and last for a clip up to 15 seconds', () => {
    expect(scoreSampleTimes(8)).toEqual([0, 2, 4, 6, 7.99]);
    expect(scoreSampleTimes(15)).toEqual([0, 3.75, 7.5, 11.25, 14.99]);
  });

  it('adds one frame per three seconds beyond that, and stops at ten', () => {
    expect(scoreFrameCount(15.1)).toBe(6);
    expect(scoreFrameCount(18)).toBe(6);
    expect(scoreFrameCount(21.5)).toBe(8);
    expect(scoreFrameCount(30)).toBe(10);
    expect(scoreFrameCount(600)).toBe(SCORE_MAX_FRAMES);
    const times = scoreSampleTimes(60);
    expect(times).toHaveLength(10);
    expect(times[0]).toBe(0);
    expect(times.at(-1)).toBe(59.99);
    expect(times[1]).toBeCloseTo(60 / 9, 9);
  });

  it('is ascending and never past the end', () => {
    for (const duration of [0.2, 1, 5, 14.9, 16, 29, 44, 300]) {
      const times = scoreSampleTimes(duration);
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      expect(Math.max(...times)).toBeLessThan(duration);
      expect(Math.min(...times)).toBe(0);
    }
  });

  it('falls back to one instant when the duration is unknown or too short to have a middle', () => {
    expect(scoreSampleTimes(Number.NaN)).toEqual([0]);
    expect(scoreSampleTimes(Number.POSITIVE_INFINITY)).toEqual([0]);
    expect(scoreSampleTimes(0)).toEqual([0]);
    expect(scoreSampleTimes(-3)).toEqual([0]);
    expect(scoreSampleTimes(0.04)).toEqual([0]);
  });

  it('drops samples that would land on the same frame of a very short clip', () => {
    const times = scoreSampleTimes(0.12);
    expect(times.length).toBeLessThan(5);
    for (let index = 1; index < times.length; index += 1) expect(times[index] - times[index - 1]).toBeGreaterThanOrEqual(0.05);
  });
});

describe('assignFaces', () => {
  it('gives each character its best face', () => {
    expect(assignFaces([[0.1, 0.8], [0.7, 0.2]])).toEqual([
      { member: 0, face: 1, cosine: 0.8 },
      { member: 1, face: 0, cosine: 0.7 },
    ]);
  });

  it('gives a face out once, even when two characters both match it best', () => {
    // Both prefer face 0. The stronger claim wins it; the other takes what is left.
    const assigned = assignFaces([[0.9, 0.3], [0.8, 0.2]]);
    expect(assigned).toEqual([
      { member: 0, face: 0, cosine: 0.9 },
      { member: 1, face: 1, cosine: 0.2 },
    ]);
    expect(new Set(assigned.map((entry) => entry.face)).size).toBe(assigned.length);
  });

  it('leaves a character out when the frame has fewer faces than the cast', () => {
    expect(assignFaces([[0.4], [0.9]])).toEqual([{ member: 1, face: 0, cosine: 0.9 }]);
    expect(assignFaces([[], []])).toEqual([]);
  });

  it('ignores extra faces and non-finite values', () => {
    expect(assignFaces([[0.1, Number.NaN, 0.6, 0.2]])).toEqual([{ member: 0, face: 2, cosine: 0.6 }]);
  });

  it('breaks ties by cast order', () => {
    expect(assignFaces([[0.5], [0.5]])).toEqual([{ member: 0, face: 0, cosine: 0.5 }]);
  });
});

describe('similarityTransform', () => {
  const square: Point[] = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }];

  it('is the identity for matching points', () => {
    const [a, b, tx, ty] = similarityTransform(square, square)!;
    expect(a).toBeCloseTo(1, 9);
    expect(b).toBeCloseTo(0, 9);
    expect(tx).toBeCloseTo(0, 9);
    expect(ty).toBeCloseTo(0, 9);
  });

  it('recovers a rotation, a uniform scale and a shift', () => {
    const angle = Math.PI / 6;
    const scale = 1.7;
    const moved = square.map((point) => ({
      x: scale * (Math.cos(angle) * point.x - Math.sin(angle) * point.y) + 11,
      y: scale * (Math.sin(angle) * point.x + Math.cos(angle) * point.y) - 4,
    }));
    const transform = similarityTransform(square, moved)!;
    expect(transform[0]).toBeCloseTo(scale * Math.cos(angle), 9);
    expect(transform[1]).toBeCloseTo(scale * Math.sin(angle), 9);
    for (let index = 0; index < square.length; index += 1) {
      const mapped = applySimilarity(transform, square[index]);
      expect(mapped.x).toBeCloseTo(moved[index].x, 9);
      expect(mapped.y).toBeCloseTo(moved[index].y, 9);
    }
  });

  it('never mirrors: a flipped shape is fitted by a rotation, or not at all', () => {
    // A mirrored square has no best rotation at all: every angle fits equally badly.
    expect(similarityTransform(square, square.map((point) => ({ x: -point.x, y: point.y })))).toBeNull();
    // A lopsided shape does have one, and it is still not the mirror image.
    const lopsided: Point[] = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1 }, { x: 1, y: 3 }];
    const mirrored = lopsided.map((point) => ({ x: -point.x, y: point.y }));
    const transform = similarityTransform(lopsided, mirrored)!;
    const mapped = lopsided.map((point) => applySimilarity(transform, point));
    expect(mapped.some((point, index) => Math.hypot(point.x - mirrored[index].x, point.y - mirrored[index].y) > 0.5)).toBe(true);
  });

  it('refuses points with no spread', () => {
    const same = [{ x: 3, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 3 }];
    expect(similarityTransform(same, square)).toBeNull();
    expect(similarityTransform([{ x: 1, y: 1 }], [{ x: 2, y: 2 }])).toBeNull();
  });
});

describe('alignedFaceTensor', () => {
  /** An image where every pixel's red is its x, green its y and blue a constant. */
  function gradient(width: number, height: number): PixelImage {
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) data.set([x, y, 200, 255], (y * width + x) * 4);
    }
    return { width, height, data };
  }
  const plane = SFACE_INPUT_SIZE * SFACE_INPUT_SIZE;
  const landmarks = (points: readonly Point[]) => ({ landmarks: points as unknown as [Point, Point, Point, Point, Point] });

  it('copies the image unchanged when the landmarks already sit on the template, in R, G, B planes', () => {
    const tensor = alignedFaceTensor(gradient(112, 112), landmarks(SFACE_TEMPLATE))!;
    expect(tensor).toHaveLength(3 * plane);
    const at = 40 * SFACE_INPUT_SIZE + 25; // row 40, column 25
    expect(tensor[at]).toBeCloseTo(25, 3);
    expect(tensor[plane + at]).toBeCloseTo(40, 3);
    expect(tensor[2 * plane + at]).toBeCloseTo(200, 3);
  });

  it('undoes a shift and a scale so the face lands on the template', () => {
    // The face is twice as large and offset by (30, 10) in a bigger image.
    const points = SFACE_TEMPLATE.map((point) => ({ x: point.x * 2 + 30, y: point.y * 2 + 10 }));
    const image = gradient(255, 255);
    const tensor = alignedFaceTensor(image, landmarks(points))!;
    const at = 50 * SFACE_INPUT_SIZE + 60; // crop (60, 50) reads image (150, 110)
    expect(tensor[at]).toBeCloseTo(150, 2);
    expect(tensor[plane + at]).toBeCloseTo(110, 2);
  });

  it('paints what falls outside the image black', () => {
    // The template mapped far to the right: the crop's left edge is outside the image.
    const points = SFACE_TEMPLATE.map((point) => ({ x: point.x - 60, y: point.y }));
    const tensor = alignedFaceTensor(gradient(112, 112), landmarks(points))!;
    expect(tensor[2 * plane + 10 * SFACE_INPUT_SIZE + 5]).toBe(0);
    expect(tensor[2 * plane + 10 * SFACE_INPUT_SIZE + 100]).toBeCloseTo(200, 3);
  });

  it('returns null when the landmarks cannot be aligned', () => {
    const collapsed = SFACE_TEMPLATE.map(() => ({ x: 5, y: 5 }));
    expect(alignedFaceTensor(gradient(16, 16), landmarks(collapsed))).toBeNull();
  });
});
