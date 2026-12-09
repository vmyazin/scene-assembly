// tests/characters/provider-media.test.ts
/**
 * The provider media cache's shared rules (lib/characters/provider-media.ts):
 * keys, invalidation, the stale-id judgement and the send/fallback order. The
 * studio and the Worker both run this code; each test here uses fake IO.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  MediaCacheError,
  accountConnection,
  contentHash,
  findMediaRef,
  guestConnection,
  hasMediaCache,
  isStaleMediaError,
  isStaleMediaMessage,
  orphanedMediaRefs,
  resolveCachedMedia,
  staleMediaIndex,
  isStaleMediaTaskError,
  submitWithCachedMedia,
  withMediaRef,
  type CachedMediaItem,
  type MediaCacheIO,
} from '@/lib/characters/provider-media';
import type { ProviderMediaRef } from '@/lib/characters/types';
import { RouteError } from '@/lib/providers/route-error';
import { ProviderError } from '@/lib/providers/types';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ref = (extra: Partial<ProviderMediaRef> = {}): ProviderMediaRef => ({
  provider: 'runware', connection: 'key:abc', viewId: 'v1', contentHash: 'a'.repeat(64), kind: 'media-uuid', remoteId: id(1), createdAt: 1, ...extra,
});
const item = (n: number): CachedMediaItem => ({ characterId: 'mara', viewId: `v${n}`, contentHash: String(n).repeat(64).slice(0, 64), inline: async () => `data:image/webp;base64,${n}` });

/** An in-memory cache and a provider that answers fresh ids. */
function fakeIO(cached: Record<string, string> = {}, options: { failUpload?: boolean } = {}) {
  const store = new Map(Object.entries(cached));
  let next = 100;
  const io: MediaCacheIO & { [K in keyof MediaCacheIO]: ReturnType<typeof vi.fn> } = {
    lookup: vi.fn(async (entry: CachedMediaItem) => store.get(entry.viewId)),
    upload: vi.fn(async () => {
      if (options.failUpload) throw new Error('storage down');
      return id(++next);
    }),
    record: vi.fn(async (entry: CachedMediaItem, remoteId: string) => { store.set(entry.viewId, remoteId); }),
    forget: vi.fn(async (entry: CachedMediaItem) => { store.delete(entry.viewId); }),
  } as never;
  return { io, store };
}

describe('keys', () => {
  it('hashes bytes to lower-case hex SHA-256, from a Blob or an array alike', async () => {
    const bytes = new TextEncoder().encode('abc');
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(await contentHash(bytes)).toBe(expected);
    expect(await contentHash(bytes.buffer)).toBe(expected);
    expect(await contentHash(new Blob([bytes]))).toBe(expected);
  });

  it('names a guest Connection by a hash of the key, never the key, and differently per key and provider', async () => {
    const one = await guestConnection('runware', 'secret-key-1');
    expect(one).toMatch(/^key:[0-9a-f]{32}$/);
    expect(one).not.toContain('secret');
    expect(await guestConnection('runware', ' secret-key-1 ')).toBe(one);
    expect(await guestConnection('runware', 'secret-key-2')).not.toBe(one);
    expect(await guestConnection('atlas', 'secret-key-1')).not.toBe(one);
  });

  it('names an account Connection by its id and revision, so a replaced key is a new scope', () => {
    expect(accountConnection('conn', 1)).toBe('conn:conn@1');
    expect(accountConnection('conn', 2)).not.toBe(accountConnection('conn', 1));
  });

  it('only Runware has a media cache here', () => {
    expect(hasMediaCache('runware')).toBe(true);
    for (const provider of ['atlas', 'piapi', 'comet', 'fal']) expect(hasMediaCache(provider)).toBe(false);
  });
});

describe('entries', () => {
  it('finds an id only for the same provider, Connection and bytes', () => {
    const refs = [ref()];
    expect(findMediaRef(refs, { provider: 'runware', connection: 'key:abc', contentHash: 'a'.repeat(64) })?.remoteId).toBe(id(1));
    expect(findMediaRef(refs, { provider: 'runware', connection: 'key:other', contentHash: 'a'.repeat(64) })).toBeUndefined();
    expect(findMediaRef(refs, { provider: 'runware', connection: 'key:abc', contentHash: 'b'.repeat(64) })).toBeUndefined();
    expect(findMediaRef([ref({ kind: 'kling-element' })], { provider: 'runware', connection: 'key:abc', contentHash: 'a'.repeat(64) })).toBeUndefined();
  });

  it('replaces the entry for the same bytes rather than piling up', () => {
    const refs = withMediaRef([ref(), ref({ connection: 'key:other', remoteId: id(2) })], ref({ remoteId: id(3) }));
    expect(refs.map((entry) => entry.remoteId)).toEqual([id(2), id(3)]);
  });

  it('marks entries of views the character no longer has for release', () => {
    const { kept, removed } = orphanedMediaRefs({ views: [{ id: 'v1' }], providerMedia: [ref(), ref({ viewId: 'gone', remoteId: id(2) })] });
    expect(kept.map((entry) => entry.viewId)).toEqual(['v1']);
    expect(removed.map((entry) => entry.remoteId)).toEqual([id(2)]);
  });
});

describe('a stale id', () => {
  it('is a 4xx that names an image field, or says media or UUID', () => {
    expect(isStaleMediaError(new ProviderError('Bad input.', 400, 'runware', 'inputs.referenceImages'))).toBe(true);
    expect(isStaleMediaError(new RouteError('Invalid media UUID.', 400))).toBe(true);
    expect(isStaleMediaError(new RouteError('Reference image not found.', 404))).toBe(true);
  });

  it('is never a credential, credit, rate, outage or unrelated refusal', () => {
    expect(isStaleMediaError(new RouteError('Your Runware API key is invalid or has expired.', 401, 'inputs.referenceImages'))).toBe(false);
    expect(isStaleMediaError(new RouteError('Your Runware account is out of credits.', 402))).toBe(false);
    expect(isStaleMediaError(new RouteError('Runware is rate limiting requests.', 429))).toBe(false);
    expect(isStaleMediaError(new RouteError('Runware is temporarily unavailable.', 503))).toBe(false);
    expect(isStaleMediaError(new RouteError('Unsupported width/height combination for this model.', 400, 'width'))).toBe(false);
    expect(isStaleMediaError(new Error('network'))).toBe(false);
    expect(isStaleMediaError(null)).toBe(false);
  });

  it('reads a finished task\'s failure reason the same way', () => {
    expect(isStaleMediaMessage('Media UUID not found.')).toBe(true);
    expect(isStaleMediaMessage('The reference image does not exist.')).toBe(true);
    expect(isStaleMediaMessage('Content policy violation.')).toBe(false);
    expect(isStaleMediaMessage(undefined)).toBe(false);
  });

  it('is never a refusal of another input: the first frame, a reference video or audio', () => {
    for (const parameter of ['inputs.frameImages', 'inputs.frameImages[0]', 'inputs.referenceVideos', 'inputs.referenceAudios[1]']) {
      expect(isStaleMediaError(new RouteError('Image not found.', 400, parameter))).toBe(false);
    }
    expect(staleMediaIndex(new RouteError('x', 400, 'inputs.frameImages[0]'))).toBeUndefined();
  });

  it('is judged more strictly for a task that already failed', () => {
    expect(isStaleMediaTaskError('Media UUID not found.')).toBe(true);
    expect(isStaleMediaTaskError('The input image was not found at that URL.')).toBe(false);
    expect(isStaleMediaMessage('The input image was not found at that URL.')).toBe(true);
  });

  it('names an index only when the provider\'s parameter carries one', () => {
    expect(staleMediaIndex(new RouteError('x', 400, 'inputs.referenceImages[3]'))).toBe(3);
    expect(staleMediaIndex(new RouteError('x', 400, 'inputs.referenceImages.1'))).toBe(1);
    expect(staleMediaIndex(new RouteError('x', 400, 'inputs.referenceImages'))).toBeUndefined();
  });
});

describe('sending', () => {
  it('uses a cached id, uploads and records a missing one, and sends inline when the upload fails', async () => {
    const { io, store } = fakeIO({ v1: id(1) });
    expect(await resolveCachedMedia([item(1), item(2)], io)).toEqual([{ value: id(1), via: 'cached' }, { value: id(101), via: 'uploaded' }]);
    expect(store.get('v2')).toBe(id(101));

    const down = fakeIO({}, { failUpload: true });
    expect(await resolveCachedMedia([item(1)], down.io)).toEqual([{ value: 'data:image/webp;base64,1', via: 'inline' }]);
    expect(down.io.record).not.toHaveBeenCalled();
  });

  it('refuses rather than send more images inline than the request can carry', async () => {
    const { io } = fakeIO({}, { failUpload: true });
    await expect(resolveCachedMedia([item(1), item(2), item(3)], io, { maxInline: 2 })).rejects.toBeInstanceOf(MediaCacheError);
  });

  it('ignores a cache entry that is not a UUID', async () => {
    const { io } = fakeIO({ v1: 'not-an-id' });
    expect((await resolveCachedMedia([item(1)], io))[0].via).toBe('uploaded');
  });

  it('resends a refused cached id as the image itself, once, and forgets it', async () => {
    const { io, store } = fakeIO({ v1: id(1) });
    const submit = vi.fn()
      .mockRejectedValueOnce(new RouteError('Invalid media UUID.', 400, 'inputs.referenceImages'))
      .mockResolvedValueOnce('task');
    const sent = await submitWithCachedMedia([item(1), item(2)], io, submit);
    expect(sent.result).toBe('task');
    expect(submit.mock.calls[0][0]).toEqual([id(1), id(101)]);
    // The fresh upload is not second-guessed; the cached one goes inline.
    expect(submit.mock.calls[1][0]).toEqual(['data:image/webp;base64,1', id(101)]);
    expect(io.forget).toHaveBeenCalledWith(expect.objectContaining({ viewId: 'v1' }), id(1));
    expect(store.has('v1')).toBe(false);
  });

  it('uploads again instead of going inline when the inline budget is spent', async () => {
    const { io } = fakeIO({ v1: id(1), v2: id(2) });
    const submit = vi.fn()
      .mockRejectedValueOnce(new RouteError('Invalid media UUID.', 400))
      .mockResolvedValueOnce('task');
    await submitWithCachedMedia([item(1), item(2)], io, (values) => submit([...values, 'data:own']), { maxInline: 1 });
    expect(submit.mock.calls[1][0]).toEqual(['data:image/webp;base64,1', id(101), 'data:own']);
  });

  it('forgets nothing when the vendor names an image that is not a cached id', async () => {
    const { io, store } = fakeIO({ v1: id(1) });
    // Index 1 is the fresh upload; index 2 would be the person's own image after the cast.
    for (const parameter of ['inputs.referenceImages[1]', 'inputs.referenceImages[2]']) {
      const refusal = new RouteError('Invalid image.', 400, parameter);
      const submit = vi.fn().mockRejectedValue(refusal);
      await expect(submitWithCachedMedia([item(1), item(2)], io, (values) => submit([...values, 'data:own']))).rejects.toBe(refusal);
      expect(submit).toHaveBeenCalledTimes(1);
    }
    expect(io.forget).not.toHaveBeenCalled();
    expect(store.has('v1')).toBe(true);
  });

  it('passes any other failure straight back, without a second submit', async () => {
    const { io } = fakeIO({ v1: id(1) });
    const refusal = new RouteError('Runware rejected this prompt under its content policy.', 400);
    const submit = vi.fn().mockRejectedValue(refusal);
    await expect(submitWithCachedMedia([item(1)], io, submit)).rejects.toBe(refusal);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(io.forget).not.toHaveBeenCalled();
  });

  it('does not retry when nothing it sent came from the cache', async () => {
    const { io } = fakeIO();
    const stale = new RouteError('Invalid media UUID.', 400);
    const submit = vi.fn().mockRejectedValue(stale);
    await expect(submitWithCachedMedia([item(1)], io, submit)).rejects.toBe(stale);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
