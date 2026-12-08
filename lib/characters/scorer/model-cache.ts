/**
 * Fetching the pinned model files once and keeping them.
 *
 * The Cache API holds the bytes after the first use of a character, so the
 * download of about 10 MB happens once per browser. Every read, cached or
 * fresh, is checked against the pinned SHA-256: a truncated or replaced file is
 * dropped and fetched again, and never reaches the runtime.
 *
 * The fetch and the cache are handed in, so this runs in a Web Worker, in the
 * container's build and in tests, where nothing is downloaded.
 */
import { verifyModelBytes, type FaceModelFile } from './models';

export const FACE_MODEL_CACHE = 'scene-assembly-face-models-v1';

interface CacheLike {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
  delete(url: string): Promise<boolean>;
}
export interface ModelCacheDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** `globalThis.caches` where there is one. Absent in an insecure context; the file is then fetched every time. */
  caches?: { open(name: string): Promise<CacheLike> };
  /**
   * Where to load the files from instead of the pinned upstream address, for a
   * deployment that serves its own copies. The checksum still applies.
   */
  baseUrl?: string;
}

/** The address a model is loaded from: the override's copy, or the pinned upstream file. */
export function modelUrl(model: FaceModelFile, baseUrl?: string): string {
  return baseUrl ? `${baseUrl.replace(/\/+$/, '')}/${model.file}` : model.url;
}

async function verified(model: FaceModelFile, response: Response): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  return verifyModelBytes(model, bytes).then(() => bytes, () => null);
}

export async function fetchModelBytes(model: FaceModelFile, deps: ModelCacheDeps): Promise<Uint8Array> {
  const url = modelUrl(model, deps.baseUrl);
  // A browser can refuse storage (private mode, a full disk). Scoring still works without the cache.
  const cache = deps.caches ? await deps.caches.open(FACE_MODEL_CACHE).catch(() => undefined) : undefined;
  const cached = await cache?.match(url).catch(() => undefined);
  if (cached) {
    const bytes = await verified(model, cached).catch(() => null);
    if (bytes) return bytes;
    await cache?.delete(url).catch(() => false);
  }
  // No cookies and no referrer: the host learns that a model file was requested and nothing about who or where from.
  const response = await deps.fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`Could not load ${model.file} (HTTP ${response.status}).`);
  const bytes = await verified(model, response);
  if (!bytes) throw new Error(`${model.file} does not match its pinned checksum.`);
  await cache
    ?.put(url, new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength) } }))
    .catch(() => undefined);
  return bytes;
}
