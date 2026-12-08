import { describe, expect, it } from 'vitest';

import type { DetectedFace, PixelImage } from '@/lib/characters/scorer/types';
import {
  boxIou,
  decodeYunet,
  facesFromYunet,
  largestFace,
  suppressOverlaps,
  YUNET_INPUT_SIZE,
  YUNET_STRIDES,
  yunetInput,
  yunetOutputNames,
  type YunetOutputs,
} from '@/lib/characters/scorer/yunet';

const SIZE = YUNET_INPUT_SIZE;
const PLANE = SIZE * SIZE;

function solid(width: number, height: number, rgba: [number, number, number, number]): PixelImage {
  const data = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) data.set(rgba, index * 4);
  return { width, height, data };
}

/** Heads with every score at zero, so a test switches on only the cells it means to. */
function emptyOutputs(): Record<string, Float32Array> {
  const outputs: Record<string, Float32Array> = {};
  for (const stride of YUNET_STRIDES) {
    const cells = (SIZE / stride) ** 2;
    outputs[`cls_${stride}`] = new Float32Array(cells);
    outputs[`obj_${stride}`] = new Float32Array(cells);
    outputs[`bbox_${stride}`] = new Float32Array(cells * 4);
    outputs[`kps_${stride}`] = new Float32Array(cells * 10);
  }
  return outputs;
}

function light(outputs: Record<string, Float32Array>, stride: number, row: number, col: number, cls: number, obj: number) {
  const index = row * (SIZE / stride) + col;
  outputs[`cls_${stride}`][index] = cls;
  outputs[`obj_${stride}`][index] = obj;
  return index;
}

describe('yunetInput', () => {
  it('fits the long edge to 640 and reports the scale', () => {
    expect(yunetInput(solid(1280, 720, [0, 0, 0, 255])).scale).toBe(0.5);
    expect(yunetInput(solid(320, 160, [0, 0, 0, 255])).scale).toBe(2);
    expect(yunetInput(solid(100, 400, [0, 0, 0, 255])).scale).toBe(1.6);
    expect(yunetInput(solid(8, 8, [0, 0, 0, 255])).tensor).toHaveLength(3 * PLANE);
  });

  it('writes B, G, R planes with values 0 to 255, not normalised', () => {
    const { tensor } = yunetInput(solid(640, 640, [10, 20, 30, 255]));
    expect(tensor[0]).toBeCloseTo(30, 4);
    expect(tensor[PLANE]).toBeCloseTo(20, 4);
    expect(tensor[2 * PLANE]).toBeCloseTo(10, 4);
    expect(tensor[PLANE - 1]).toBeCloseTo(30, 4);
  });

  it('anchors the image at the top-left and leaves the padding black', () => {
    // 640 x 320: the bottom half of the square is padding.
    const { tensor } = yunetInput(solid(1280, 640, [255, 255, 255, 255]));
    expect(tensor[319 * SIZE + 639]).toBeCloseTo(255, 3);
    expect(tensor[320 * SIZE]).toBe(0);
    expect(tensor[639 * SIZE + 639]).toBe(0);
  });

  it('resamples between pixels instead of picking the nearest one', () => {
    // Two columns, black then white, stretched to 640 wide: the middle is a ramp.
    const image: PixelImage = { width: 2, height: 1, data: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]) };
    const { tensor } = yunetInput(image);
    expect(tensor[0]).toBe(0);
    expect(tensor[639]).toBe(255);
    expect(tensor[320]).toBeGreaterThan(100);
    expect(tensor[320]).toBeLessThan(160);
  });
});

describe('decodeYunet', () => {
  it('names the twelve heads the model declares', () => {
    expect(yunetOutputNames()).toEqual(['cls_8', 'cls_16', 'cls_32', 'obj_8', 'obj_16', 'obj_32', 'bbox_8', 'bbox_16', 'bbox_32', 'kps_8', 'kps_16', 'kps_32']);
  });

  it('decodes a box and five landmarks from one cell, back in image coordinates', () => {
    const outputs = emptyOutputs();
    const index = light(outputs, 16, 5, 10, 0.81, 1);
    // Centre offset (0.5, 0.25) cells, size e^1 by e^0 cells.
    outputs.bbox_16.set([0.5, 0.25, 1, 0], index * 4);
    outputs.kps_16.set([-1, -1, 1, -1, 0, 0, -0.5, 1, 0.5, 1], index * 10);
    const [face, ...rest] = decodeYunet(outputs, { scale: 0.5, minScore: 0.5 });
    expect(rest).toHaveLength(0);
    expect(face.score).toBeCloseTo(0.9, 6);
    const width = Math.E * 16;
    // Input-space numbers divided by the scale of 0.5.
    expect(face.box.width).toBeCloseTo(width / 0.5, 4);
    expect(face.box.height).toBeCloseTo(16 / 0.5, 4);
    expect(face.box.x).toBeCloseTo((10.5 * 16 - width / 2) / 0.5, 4);
    expect(face.box.y).toBeCloseTo((5.25 * 16 - 8) / 0.5, 4);
    expect(face.landmarks[0]).toEqual({ x: (9 * 16) / 0.5, y: (4 * 16) / 0.5 });
    expect(face.landmarks[1]).toEqual({ x: (11 * 16) / 0.5, y: (4 * 16) / 0.5 });
    expect(face.landmarks[2]).toEqual({ x: (10 * 16) / 0.5, y: (5 * 16) / 0.5 });
    expect(face.landmarks[4]).toEqual({ x: (10.5 * 16) / 0.5, y: (6 * 16) / 0.5 });
  });

  it('scores a cell as the root of class times objectness, each clamped to 0..1', () => {
    const outputs = emptyOutputs();
    light(outputs, 8, 0, 0, 1.7, 0.64);
    light(outputs, 32, 3, 3, 0.9, -0.2);
    const faces = decodeYunet(outputs, { scale: 1, minScore: 0 });
    const scores = faces.map((face) => face.score).filter((score) => score > 0);
    expect(scores).toEqual([expect.closeTo(0.8, 6)]);
  });

  it('drops candidates under the minimum score', () => {
    const outputs = emptyOutputs();
    light(outputs, 8, 1, 1, 0.5, 0.5);
    light(outputs, 8, 9, 9, 0.9, 0.9);
    expect(decodeYunet(outputs, { scale: 1, minScore: 0.8 })).toHaveLength(1);
    expect(decodeYunet(outputs, { scale: 1, minScore: 0.95 })).toHaveLength(0);
    expect(decodeYunet(emptyOutputs(), { scale: 1, minScore: 0.8 })).toEqual([]);
  });

  it('refuses an answer that is missing a head or is too short', () => {
    const missing: YunetOutputs = emptyOutputs();
    delete missing.kps_32;
    expect(() => decodeYunet(missing, { scale: 1, minScore: 0.5 })).toThrow(/stride 32/);
    const short = emptyOutputs();
    short.bbox_8 = new Float32Array(8);
    expect(() => decodeYunet(short, { scale: 1, minScore: 0.5 })).toThrow(/stride 8/);
  });
});

describe('suppressOverlaps', () => {
  const face = (x: number, score: number, size = 100): DetectedFace => ({
    box: { x, y: 0, width: size, height: size },
    landmarks: [{ x, y: 0 }, { x, y: 0 }, { x, y: 0 }, { x, y: 0 }, { x, y: 0 }],
    score,
  });

  it('measures overlap as intersection over union', () => {
    expect(boxIou(face(0, 1).box, face(0, 1).box)).toBe(1);
    expect(boxIou(face(0, 1).box, face(100, 1).box)).toBe(0);
    expect(boxIou(face(0, 1).box, face(50, 1).box)).toBeCloseTo(1 / 3, 9);
    expect(boxIou({ x: 0, y: 0, width: 0, height: 0 }, { x: 0, y: 0, width: 0, height: 0 })).toBe(0);
  });

  it('keeps the most confident detection of each face, most confident first', () => {
    const kept = suppressOverlaps([face(10, 0.7), face(0, 0.9), face(300, 0.8), face(305, 0.95)], 0.3);
    expect(kept.map((entry) => [entry.box.x, entry.score])).toEqual([[305, 0.95], [0, 0.9]]);
  });

  it('keeps two faces that only touch', () => {
    expect(suppressOverlaps([face(0, 0.9), face(90, 0.8)], 0.3)).toHaveLength(2);
  });

  it('stops at the limit', () => {
    const crowd = Array.from({ length: 30 }, (_, index) => face(index * 200, 0.9 - index * 0.001));
    expect(suppressOverlaps(crowd, 0.3)).toHaveLength(20);
    expect(suppressOverlaps(crowd, 0.3, 3)).toHaveLength(3);
  });

  it('decodes and suppresses in one step', () => {
    const outputs = emptyOutputs();
    // Two neighbouring cells describing the same face, one on another stride far away.
    for (const [stride, row, col, score] of [[8, 10, 10, 0.95], [8, 10, 11, 0.9], [32, 15, 15, 0.85]] as const) {
      const index = light(outputs, stride, row, col, score, score);
      outputs[`bbox_${stride}`].set([0, 0, 2, 2], index * 4);
    }
    const faces = facesFromYunet(outputs, { scale: 1, minScore: 0.8, maxIou: 0.3 });
    expect(faces.map((entry) => entry.score)).toEqual([expect.closeTo(0.95, 6), expect.closeTo(0.85, 6)]);
  });

  it('picks the largest face as the subject', () => {
    expect(largestFace([])).toBeUndefined();
    expect(largestFace([face(0, 0.99, 40), face(200, 0.85, 120), face(500, 0.9, 80)])?.box.width).toBe(120);
  });
});
