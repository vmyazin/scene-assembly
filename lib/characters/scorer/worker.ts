/**
 * The scoring Web Worker's entry. Loaded only through `loadFaceScorer` in
 * ./browser.ts, which is itself reached only when a character is involved, so
 * neither the runtime nor a model file is ever on the path of someone without
 * characters.
 */
import { fetchModelBytes } from './model-cache';
import { SFACE_MODEL, YUNET_MODEL } from './models';
import { createOrtFaceScorer, type OrtRuntime } from './ort';
import { serveFaceScorer, type ScorerWorkerScope } from './worker-rpc';

serveFaceScorer(self as unknown as ScorerWorkerScope, async (config) => {
  // The wasm-only build: no WebGL or WebGPU backend to download for two small models.
  const ort = await import('onnxruntime-web/wasm');
  // One thread needs no cross-origin isolation, which the studio does not have.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: config.wasmUrl };
  const deps = {
    fetch: (url: string, init?: RequestInit) => fetch(url, init),
    caches: typeof caches === 'undefined' ? undefined : caches,
    baseUrl: config.modelBaseUrl,
  };
  const [yunet, sface] = await Promise.all([fetchModelBytes(YUNET_MODEL, deps), fetchModelBytes(SFACE_MODEL, deps)]);
  return createOrtFaceScorer({
    ort: ort as unknown as OrtRuntime,
    yunet,
    sface,
    // Level 3 hides the graph warnings the SFace export prints on every load.
    sessionOptions: { executionProviders: ['wasm'], logSeverityLevel: 3 },
  });
});
