import { describe, expect, it } from 'vitest';

import { SCORER_ID } from '@/lib/characters/scorer/models';
import { createOrtFaceScorer, type OrtRuntime, type OrtSessionLike } from '@/lib/characters/scorer/ort';
import type { PixelImage } from '@/lib/characters/scorer/types';
import { YUNET_STRIDES, yunetOutputNames } from '@/lib/characters/scorer/yunet';

interface FakeTensor { type: string; data: Float32Array; dims: readonly number[] }
const YUNET_BYTES = new Uint8Array([1]);
const SFACE_BYTES = new Uint8Array([2]);

/** A runtime with no model in it: the sessions answer with whatever the test prepared. */
function fakeRuntime(options: { detectorOutputs?: string[]; embedding?: number[]; hot?: { stride: number; row: number; col: number }[] } = {}) {
  const runs: { session: 'yunet' | 'sface'; feeds: Record<string, FakeTensor> }[] = [];
  let active = 0;
  let overlapped = false;
  const guard = async <T,>(work: () => T): Promise<T> => {
    active += 1;
    if (active > 1) overlapped = true;
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    return work();
  };
  const detector: OrtSessionLike = {
    inputNames: ['input'],
    outputNames: options.detectorOutputs ?? yunetOutputNames(),
    run: (feeds) => guard(() => {
      runs.push({ session: 'yunet', feeds: feeds as Record<string, FakeTensor> });
      const outputs: Record<string, { data: Float32Array }> = {};
      for (const stride of YUNET_STRIDES) {
        const cells = (640 / stride) ** 2;
        outputs[`cls_${stride}`] = { data: new Float32Array(cells) };
        outputs[`obj_${stride}`] = { data: new Float32Array(cells) };
        outputs[`bbox_${stride}`] = { data: new Float32Array(cells * 4) };
        outputs[`kps_${stride}`] = { data: new Float32Array(cells * 10) };
      }
      for (const cell of options.hot ?? []) {
        const index = cell.row * (640 / cell.stride) + cell.col;
        outputs[`cls_${cell.stride}`].data[index] = 0.95;
        outputs[`obj_${cell.stride}`].data[index] = 0.95;
        // Eyes, nose and mouth spread around the cell so the face can be aligned.
        outputs[`kps_${cell.stride}`].data.set([-1, -1, 1, -1, 0, 0, -0.8, 1, 0.8, 1], index * 10);
        outputs[`bbox_${cell.stride}`].data.set([0, 0, 1, 1], index * 4);
      }
      return outputs;
    }),
  };
  const embedder: OrtSessionLike = {
    inputNames: ['data'],
    outputNames: ['fc1'],
    run: (feeds) => guard(() => {
      runs.push({ session: 'sface', feeds: feeds as Record<string, FakeTensor> });
      return { fc1: { data: new Float32Array(options.embedding ?? [3, 4]) } };
    }),
  };
  const created: { model: Uint8Array; options?: Record<string, unknown> }[] = [];
  const ort: OrtRuntime = {
    Tensor: class { constructor(public type: string, public data: Float32Array, public dims: readonly number[]) {} },
    InferenceSession: {
      async create(model, sessionOptions) {
        created.push({ model, options: sessionOptions });
        return model === YUNET_BYTES ? detector : embedder;
      },
    },
  };
  return { ort, runs, created, overlapped: () => overlapped };
}

const image = (width = 320, height = 240): PixelImage => ({ width, height, data: new Uint8Array(width * height * 4).fill(128) });

describe('createOrtFaceScorer', () => {
  it('creates one session per model with the given options and reports the pinned scorer id', async () => {
    const runtime = fakeRuntime();
    const scorer = await createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES, sessionOptions: { logSeverityLevel: 3 } });
    expect(scorer.id).toBe(SCORER_ID);
    expect(runtime.created).toEqual([{ model: YUNET_BYTES, options: { logSeverityLevel: 3 } }, { model: SFACE_BYTES, options: { logSeverityLevel: 3 } }]);
  });

  it('refuses a model file that is not YuNet', async () => {
    const runtime = fakeRuntime({ detectorOutputs: ['loc', 'conf', 'iou'] });
    await expect(createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES })).rejects.toThrow(/pinned YuNet and SFace/);
  });

  it('feeds the detector a 1x3x640x640 float tensor and finds nothing in an empty answer', async () => {
    const runtime = fakeRuntime();
    const scorer = await createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES });
    expect(await scorer.detect(image())).toEqual([]);
    const [run] = runtime.runs;
    expect(run.session).toBe('yunet');
    expect(Object.keys(run.feeds)).toEqual(['input']);
    expect(run.feeds.input.type).toBe('float32');
    expect(run.feeds.input.dims).toEqual([1, 3, 640, 640]);
    expect(run.feeds.input.data).toHaveLength(3 * 640 * 640);
  });

  it('skips the model for an image with no pixels', async () => {
    const runtime = fakeRuntime();
    const scorer = await createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES });
    expect(await scorer.detect({ width: 0, height: 0, data: new Uint8Array(0) })).toEqual([]);
    expect(await scorer.detect({ width: 10, height: 10, data: new Uint8Array(8) })).toEqual([]);
    expect(runtime.runs).toHaveLength(0);
  });

  it('returns detected faces in image coordinates and embeds one as a unit vector from a 112x112 crop', async () => {
    const runtime = fakeRuntime({ hot: [{ stride: 32, row: 3, col: 5 }] });
    const scorer = await createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES });
    const picture = image(320, 240); // scale 2 into the 640 square
    const [face] = await scorer.detect(picture);
    expect(face.score).toBeCloseTo(0.95, 5);
    expect(face.landmarks[2]).toEqual({ x: (5 * 32) / 2, y: (3 * 32) / 2 });
    const embedding = await scorer.embed(picture, face);
    expect(Array.from(embedding)).toEqual([expect.closeTo(0.6, 6), expect.closeTo(0.8, 6)]);
    const run = runtime.runs.at(-1)!;
    expect(run.session).toBe('sface');
    expect(run.feeds.data.dims).toEqual([1, 3, 112, 112]);
    expect(run.feeds.data.data).toHaveLength(3 * 112 * 112);
  });

  it('refuses an all-zero embedding instead of scoring with it', async () => {
    const runtime = fakeRuntime({ hot: [{ stride: 32, row: 3, col: 5 }], embedding: [0, 0, 0] });
    const scorer = await createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES });
    const picture = image();
    const [face] = await scorer.detect(picture);
    await expect(scorer.embed(picture, face)).rejects.toThrow(/empty embedding/);
  });

  it('queues overlapping calls, because a session runs one inference at a time', async () => {
    const runtime = fakeRuntime({ hot: [{ stride: 32, row: 3, col: 5 }] });
    const scorer = await createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES });
    const picture = image();
    const results = await Promise.all([scorer.detect(picture), scorer.detect(picture), scorer.detect(picture)]);
    expect(results.every((faces) => faces.length === 1)).toBe(true);
    expect(runtime.overlapped()).toBe(false);
    expect(runtime.runs).toHaveLength(3);
  });

  it('compares by raw cosine', async () => {
    const runtime = fakeRuntime();
    const scorer = await createOrtFaceScorer({ ort: runtime.ort, yunet: YUNET_BYTES, sface: SFACE_BYTES });
    expect(scorer.compare(new Float32Array([1, 0]), new Float32Array([0, 1]))).toBe(0);
    expect(scorer.compare(new Float32Array([1, 0]), new Float32Array([1, 0]))).toBe(1);
  });
});
