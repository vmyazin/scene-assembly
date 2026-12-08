/**
 * The browser's face scorer: ONNX Runtime Web in a Web Worker.
 *
 * Browser only (it creates a Worker and decodes images through a canvas). Call
 * `loadFaceScorer` only when a character is involved: it is the single place
 * that starts the worker, which is what downloads the runtime (about 15 MB of
 * wasm, from this origin) and the two model files (about 10 MB, cached). Faces
 * are scored here and never leave the browser.
 */
import { ORT_VERSION } from './models';
import { SCORE_FRAME_MAX_EDGE } from './schedule';
import type { FaceScorer, PixelImage } from './types';
import { connectFaceScorer } from './worker-rpc';

/** Copied from `node_modules/onnxruntime-web/dist` by `scripts/copy-ort-wasm.mjs`, versioned so a runtime update is never served a stale binary. */
export const ORT_WASM_URL = `/ort/${ORT_VERSION}/ort-wasm-simd-threaded.wasm`;

let loading: Promise<FaceScorer> | null = null;

/** The shared scorer, started on first use. A failed start or a crashed worker is not remembered, so the next call tries again. */
export function loadFaceScorer(): Promise<FaceScorer> {
  if (!loading) {
    const started = (async () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      try {
        return await connectFaceScorer(worker, {
          wasmUrl: new URL(ORT_WASM_URL, window.location.origin).href,
          modelBaseUrl: process.env.NEXT_PUBLIC_FACE_MODEL_BASE_URL || undefined,
        }, {
          // A crashed worker (a wasm abort, out of memory on a large frame) answers
          // nothing again, so forget it: the next call starts a fresh one.
          onBroken: () => {
            worker.terminate();
            if (loading === started) loading = null;
          },
        });
      } catch (error) {
        worker.terminate();
        throw error;
      }
    })();
    loading = started;
    started.catch(() => {
      if (loading === started) loading = null;
    });
  }
  return loading;
}

/**
 * Decodes an image to pixels, scaled down so its long edge is at most
 * `maxEdge`. The canvas does the downscale, which filters properly; the
 * scorer's own resampler does not.
 */
export async function pixelsFromBlob(blob: Blob, maxEdge = SCORE_FRAME_MAX_EDGE): Promise<PixelImage> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('This image could not be read.');
    context.drawImage(bitmap, 0, 0, width, height);
    return context.getImageData(0, 0, width, height);
  } finally {
    bitmap.close();
  }
}
