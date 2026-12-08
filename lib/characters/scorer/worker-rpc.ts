/**
 * The message protocol between the studio and the scoring Web Worker.
 *
 * Scoring runs off the main thread so the studio stays responsive: the worker
 * owns the runtime, the model files and all pre- and post-processing, and the
 * page holds a `FaceScorer` whose `detect` and `embed` are messages. Both ends
 * are plain functions over a port, so they are tested against each other with
 * no Worker and no model.
 */
import { cosineSimilarity } from './embedding';
import type { DetectedFace, FaceEmbedding, FaceScorer, PixelImage } from './types';

/** What the page tells the worker when it starts it. */
export interface ScorerWorkerConfig {
  /** Same-origin address of the ONNX Runtime wasm binary. */
  wasmUrl: string;
  /** Optional override for where the model files are loaded from. */
  modelBaseUrl?: string;
}

type Call =
  | { id: number; method: 'ready'; config: ScorerWorkerConfig }
  | { id: number; method: 'detect'; image: PixelImage }
  | { id: number; method: 'embed'; image: PixelImage; face: DetectedFace };
type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

interface MessageEventLike { data: unknown }
/** The worker's own global scope, as far as this protocol needs it. */
export interface ScorerWorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
}
/** A `Worker`, as far as this protocol needs it. */
export interface ScorerWorkerPort {
  postMessage(message: unknown): void;
  addEventListener(type: 'message' | 'error', listener: (event: MessageEventLike) => void): void;
  terminate?(): void;
}

/** Inside the worker: loads the scorer on the first `ready` and answers calls. */
export function serveFaceScorer(scope: ScorerWorkerScope, load: (config: ScorerWorkerConfig) => Promise<FaceScorer>): void {
  let scorer: Promise<FaceScorer> | null = null;
  scope.addEventListener('message', (event) => {
    const call = event.data as Call;
    if (!call || typeof call.id !== 'number') return;
    const reply = (message: Reply, transfer?: Transferable[]) => scope.postMessage(message, transfer);
    void (async () => {
      try {
        if (call.method === 'ready') {
          scorer ??= load(call.config);
          reply({ id: call.id, ok: true, value: (await scorer).id });
          return;
        }
        if (!scorer) throw new Error('The face scorer has not been started.');
        const loaded = await scorer;
        if (call.method === 'detect') {
          reply({ id: call.id, ok: true, value: await loaded.detect(call.image) });
        } else if (call.method === 'embed') {
          const embedding = await loaded.embed(call.image, call.face);
          // The vector leaves the worker for one comparison and is never stored.
          reply({ id: call.id, ok: true, value: embedding }, [embedding.buffer as ArrayBuffer]);
        } else {
          throw new Error('Unknown scorer call.');
        }
      } catch (error) {
        // A failed load may be a dropped connection: let the next `ready` try again.
        if (call.method === 'ready') scorer = null;
        reply({ id: call.id, ok: false, error: error instanceof Error ? error.message : 'Face scoring failed.' });
      }
    })();
  });
}

/**
 * On the page: a `FaceScorer` whose work happens in the worker behind `port`.
 * `onBroken` runs once if the worker crashes, so the owner can drop this scorer
 * and start a fresh worker instead of failing every later call.
 */
export async function connectFaceScorer(
  port: ScorerWorkerPort,
  config: ScorerWorkerConfig,
  options: { onBroken?: () => void } = {}
): Promise<FaceScorer> {
  let nextId = 0;
  let broken: Error | null = null;
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  port.addEventListener('message', (event) => {
    const reply = event.data as Reply;
    const entry = reply && waiting.get(reply.id);
    if (!entry) return;
    waiting.delete(reply.id);
    if (reply.ok) entry.resolve(reply.value);
    else entry.reject(new Error(reply.error));
  });
  port.addEventListener('error', () => {
    // The worker script failed to load or crashed: nothing queued will ever be answered.
    if (broken) return;
    broken = new Error('Face scoring stopped unexpectedly.');
    for (const entry of waiting.values()) entry.reject(broken);
    waiting.clear();
    options.onBroken?.();
  });
  const call = <T,>(message: Record<string, unknown>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (broken) return reject(broken);
      nextId += 1;
      waiting.set(nextId, { resolve: resolve as (value: unknown) => void, reject });
      port.postMessage({ id: nextId, ...message });
    });
  // Pixels are copied, not transferred: the caller still needs its frame to embed the faces found in it.
  const plain = (image: PixelImage): PixelImage => ({ width: image.width, height: image.height, data: image.data });
  const id = await call<string>({ method: 'ready', config });
  return {
    id,
    detect: (image) => call<DetectedFace[]>({ method: 'detect', image: plain(image) }),
    embed: (image, face) => call<FaceEmbedding>({ method: 'embed', image: plain(image), face }),
    compare: cosineSimilarity,
  };
}
