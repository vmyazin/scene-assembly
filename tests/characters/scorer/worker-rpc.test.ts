// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import type { FaceScorer } from '@/lib/characters/scorer/types';
import { connectFaceScorer, serveFaceScorer, type ScorerWorkerConfig, type ScorerWorkerPort, type ScorerWorkerScope } from '@/lib/characters/scorer/worker-rpc';

import { createFakeScorer, embeddingOf, frame } from './fake-scorer';

type Listener = (event: { data: unknown }) => void;

/** Two ends of one channel: what a Worker and its page are to each other, without a Worker. */
function channel() {
  const toWorker: Listener[] = [];
  const toPage: Record<'message' | 'error', Listener[]> = { message: [], error: [] };
  const sent: unknown[] = [];
  const transfers: (Transferable[] | undefined)[] = [];
  const scope: ScorerWorkerScope = {
    postMessage: (message, transfer) => {
      transfers.push(transfer);
      // structuredClone is what a real port does to a message.
      queueMicrotask(() => toPage.message.forEach((listener) => listener({ data: structuredClone(message) })));
    },
    addEventListener: (_type, listener) => void toWorker.push(listener),
  };
  const port: ScorerWorkerPort = {
    postMessage: (message) => {
      sent.push(message);
      queueMicrotask(() => toWorker.forEach((listener) => listener({ data: structuredClone(message) })));
    },
    addEventListener: (type, listener) => void toPage[type].push(listener),
  };
  return { scope, port, sent, transfers, crash: () => toPage.error.forEach((listener) => listener({ data: null })) };
}

const CONFIG: ScorerWorkerConfig = { wasmUrl: 'https://studio.example/ort/1.31.1/ort-wasm-simd-threaded.wasm' };

describe('scoring worker protocol', () => {
  it('loads the scorer once, with the config the page sent, and reports its id', async () => {
    const wire = channel();
    const real = createFakeScorer('sface-2021dec-int8@1');
    const load = vi.fn(async () => real as FaceScorer);
    serveFaceScorer(wire.scope, load);
    const scorer = await connectFaceScorer(wire.port, CONFIG);
    expect(scorer.id).toBe('sface-2021dec-int8@1');
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(CONFIG);
  });

  it('detects and embeds in the worker and compares on the page', async () => {
    const wire = channel();
    const real = createFakeScorer();
    // The worker sees a copy of the frame, so the fake answers for any image.
    const face = { box: { x: 1, y: 2, width: 3, height: 4 }, landmarks: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 2 }], score: 0.9 };
    real.detect = vi.fn(async () => [face as never]);
    real.embed = vi.fn(async () => embeddingOf(3));
    serveFaceScorer(wire.scope, async () => real);
    const scorer = await connectFaceScorer(wire.port, CONFIG);
    const image = frame(8, 6);
    const [found] = await scorer.detect(image);
    expect(found).toEqual(face);
    const embedding = await scorer.embed(image, found);
    expect(embedding).toBeInstanceOf(Float32Array);
    expect(scorer.compare(embedding, embeddingOf(3))).toBeCloseTo(1, 6);
    expect(scorer.compare(embedding, embeddingOf(4))).toBe(0);
    // The page keeps its pixels: the frame is copied, never transferred away.
    expect(image.data.byteLength).toBe(4);
    expect(vi.mocked(real.detect).mock.calls[0][0]).toMatchObject({ width: 8, height: 6 });
    // The embedding's buffer is handed over rather than copied a second time.
    expect(wire.transfers.some((transfer) => transfer?.length === 1)).toBe(true);
  });

  it('answers concurrent calls to the right caller', async () => {
    const wire = channel();
    const real = createFakeScorer();
    real.detect = async (image) => {
      await new Promise((resolve) => setTimeout(resolve, image.width === 1 ? 5 : 0));
      return Array.from({ length: image.width }, () => ({ box: { x: 0, y: 0, width: 1, height: 1 }, landmarks: [] as never, score: 1 }));
    };
    serveFaceScorer(wire.scope, async () => real);
    const scorer = await connectFaceScorer(wire.port, CONFIG);
    const [one, three] = await Promise.all([scorer.detect(frame(1, 1)), scorer.detect(frame(3, 1))]);
    expect(one).toHaveLength(1);
    expect(three).toHaveLength(3);
  });

  it('passes a failure back as an error and lets the next start try again', async () => {
    const wire = channel();
    const load = vi.fn<(config: ScorerWorkerConfig) => Promise<FaceScorer>>()
      .mockRejectedValueOnce(new Error('Could not load face_recognition_sface_2021dec_int8.onnx (HTTP 503).'))
      .mockResolvedValue(createFakeScorer());
    serveFaceScorer(wire.scope, load);
    await expect(connectFaceScorer(wire.port, CONFIG)).rejects.toThrow(/HTTP 503/);
    await expect(connectFaceScorer(wire.port, CONFIG)).resolves.toMatchObject({ id: 'fake@1' });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('refuses work before it has been started', async () => {
    const wire = channel();
    serveFaceScorer(wire.scope, async () => createFakeScorer());
    const replies: unknown[] = [];
    wire.port.addEventListener('message', (event) => replies.push(event.data));
    wire.port.postMessage({ id: 1, method: 'detect', image: frame() });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(replies).toEqual([{ id: 1, ok: false, error: 'The face scorer has not been started.' }]);
  });

  it('fails every waiting call when the worker dies', async () => {
    const wire = channel();
    const real = createFakeScorer();
    real.detect = () => new Promise(() => {});
    serveFaceScorer(wire.scope, async () => real);
    const scorer = await connectFaceScorer(wire.port, CONFIG);
    const waiting = scorer.detect(frame());
    wire.crash();
    await expect(waiting).rejects.toThrow('Face scoring stopped unexpectedly.');
    await expect(scorer.detect(frame())).rejects.toThrow('Face scoring stopped unexpectedly.');
  });

  it('tells its owner once when the worker dies, so a fresh worker can be started', async () => {
    const wire = channel();
    serveFaceScorer(wire.scope, async () => createFakeScorer());
    const onBroken = vi.fn();
    await connectFaceScorer(wire.port, CONFIG, { onBroken });
    expect(onBroken).not.toHaveBeenCalled();
    wire.crash();
    wire.crash();
    expect(onBroken).toHaveBeenCalledTimes(1);
  });
});
