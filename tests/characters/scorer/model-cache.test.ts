// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { FACE_MODEL_CACHE, fetchModelBytes, modelUrl } from '@/lib/characters/scorer/model-cache';
import { sha256Hex, YUNET_MODEL, type FaceModelFile } from '@/lib/characters/scorer/models';

const GOOD = new TextEncoder().encode('these are not real weights');
/** A stand-in model whose "weights" are a sentence, so the checksum path runs without a download. */
async function model(): Promise<FaceModelFile> {
  return { file: 'tiny.onnx', url: 'https://models.invalid/pinned/tiny.onnx', bytes: GOOD.byteLength, sha256: await sha256Hex(GOOD) };
}

function fakeCache(seed?: Uint8Array) {
  const entries = new Map<string, Uint8Array>();
  const cache = {
    match: vi.fn(async (url: string) => (entries.has(url) ? new Response(entries.get(url)! as Uint8Array<ArrayBuffer>) : undefined)),
    put: vi.fn(async (url: string, response: Response) => void entries.set(url, new Uint8Array(await response.arrayBuffer()))),
    delete: vi.fn(async (url: string) => entries.delete(url)),
  };
  const opened: string[] = [];
  return {
    entries, cache, opened,
    caches: { open: async (name: string) => { opened.push(name); return cache; } },
    seed(url: string) { if (seed) entries.set(url, seed); },
  };
}
const responding = (bytes: Uint8Array, status = 200) => vi.fn(async () => new Response(bytes as Uint8Array<ArrayBuffer>, { status }));

describe('fetchModelBytes', () => {
  it('fetches once, without cookies or a referrer, and keeps the file', async () => {
    const pinned = await model();
    const store = fakeCache();
    const fetch = responding(GOOD);
    expect(await fetchModelBytes(pinned, { fetch, caches: store.caches })).toEqual(GOOD);
    expect(fetch).toHaveBeenCalledWith(pinned.url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(store.opened).toEqual([FACE_MODEL_CACHE]);
    expect(store.entries.get(pinned.url)).toEqual(GOOD);
    // The second use of a character downloads nothing.
    expect(await fetchModelBytes(pinned, { fetch, caches: store.caches })).toEqual(GOOD);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('throws away a cached file that no longer matches and fetches it again', async () => {
    const pinned = await model();
    const store = fakeCache(new TextEncoder().encode('truncat'));
    store.seed(pinned.url);
    const fetch = responding(GOOD);
    expect(await fetchModelBytes(pinned, { fetch, caches: store.caches })).toEqual(GOOD);
    expect(store.cache.delete).toHaveBeenCalledWith(pinned.url);
    expect(store.entries.get(pinned.url)).toEqual(GOOD);
  });

  it('refuses a download that does not match the pinned checksum and does not cache it', async () => {
    const pinned = await model();
    const store = fakeCache();
    await expect(fetchModelBytes(pinned, { fetch: responding(new TextEncoder().encode('someone else wrote this file')), caches: store.caches })).rejects.toThrow(/pinned checksum/);
    expect(store.cache.put).not.toHaveBeenCalled();
  });

  it('reports a failed request by file name', async () => {
    await expect(fetchModelBytes(await model(), { fetch: responding(new Uint8Array(0), 503) })).rejects.toThrow('Could not load tiny.onnx (HTTP 503).');
  });

  it('still works when the browser refuses storage', async () => {
    const pinned = await model();
    const fetch = responding(GOOD);
    expect(await fetchModelBytes(pinned, { fetch, caches: { open: async () => { throw new DOMException('denied', 'SecurityError'); } } })).toEqual(GOOD);
    expect(await fetchModelBytes(pinned, { fetch })).toEqual(GOOD);
    const full = fakeCache();
    full.cache.put.mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    expect(await fetchModelBytes(pinned, { fetch, caches: full.caches })).toEqual(GOOD);
  });

  it('loads from an override base when a deployment serves its own copies, with the same checksum', async () => {
    const pinned = await model();
    expect(modelUrl(pinned)).toBe(pinned.url);
    expect(modelUrl(pinned, '/models/face/')).toBe('/models/face/tiny.onnx');
    expect(modelUrl(YUNET_MODEL, 'https://cdn.example/m')).toBe(`https://cdn.example/m/${YUNET_MODEL.file}`);
    const fetch = responding(GOOD);
    await fetchModelBytes(pinned, { fetch, baseUrl: '/models/face' });
    expect(fetch).toHaveBeenCalledWith('/models/face/tiny.onnx', expect.anything());
  });
});
