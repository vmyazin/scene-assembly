/**
 * The scorer container's `/frame` (shot chaining for agents): the same
 * frame choice the studio makes (`pickChainFrame`), one JPEG of the chosen
 * frame, and an answer the Worker checks before staging anything.
 */
import { describe, expect, it, vi } from 'vitest';

import { CHAIN_FRAME_MAX_BYTES, parseChainFrameServiceResponse } from '@/lib/characters/scorer/protocol';
import { encodeChainJpeg, handleChainFrameRequest, jpegFrameArgs, jpegFromRawArgs, ScoreServiceError, type ScoreServiceHost } from '@/lib/characters/scorer/service';
import type { PixelImage, ScoredFrame } from '@/lib/characters/scorer/types';

import { createFakeScorer, embeddingOf, frame } from './fake-scorer';

const ORIGIN = 'https://accounts.example';
const MARA = 1;
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

function fakeHost(files: Record<string, PixelImage | ScoredFrame[]>, options: { encode?: boolean } = {}) {
  const scorer = createFakeScorer('sface-2021dec-int8@1');
  const released: string[] = [];
  const encoded: (number | undefined)[] = [];
  const host: ScoreServiceHost<string> = {
    scorer: async () => scorer,
    async fetchMedia(url) {
      if (!files[url]) throw new ScoreServiceError('fetch_failed', 'missing');
      return url;
    },
    async decodeImage(url) {
      const entry = files[url];
      if (!entry || Array.isArray(entry)) throw new ScoreServiceError('decode_failed', 'not an image');
      return entry;
    },
    async *videoFrames(url) {
      for (const entry of files[url] as ScoredFrame[]) yield entry;
    },
    ...(options.encode === false ? {} : { encodeFrame: vi.fn(async (_url: string, atSeconds: number | undefined) => { encoded.push(atSeconds); return JPEG; }) }),
    async release(url) { released.push(url); },
    allowedOrigin: ORIGIN,
  };
  return { host, scorer, released, encoded };
}
const request = { result: { url: `${ORIGIN}/media/download/shot`, kind: 'video' as const }, cast: [{ characterId: 'mara', masterUrl: `${ORIGIN}/character-media/mara` }] };

function clip(scorer: ReturnType<typeof createFakeScorer>, similarities: number[]): ScoredFrame[] {
  return similarities.map((similarity, index) => ({ atSeconds: index * 2.5, image: scorer.show(frame(), similarity < 0 ? [] : [{ embedding: embeddingOf(MARA, similarity) }]) }));
}

describe('handleChainFrameRequest', () => {
  it('returns the closing frame as a JPEG when it holds, and releases every download', async () => {
    const files: Record<string, PixelImage | ScoredFrame[]> = {};
    const { host, scorer, released, encoded } = fakeHost(files);
    files[request.cast[0].masterUrl] = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    files[request.result.url] = clip(scorer, [0.7, 0.6, 0.55]);
    const reply = await handleChainFrameRequest(request, host);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      ok: true, scorer: 'sface-2021dec-int8@1', pick: 'last', atSeconds: 5,
      matches: [{ characterId: 'mara', cosine: expect.closeTo(0.55, 6), status: 'holds' }],
      frame: { mimeType: 'image/jpeg', base64: btoa(String.fromCharCode(...JPEG)) },
    });
    // The very frame that was checked is the one encoded.
    expect(encoded).toEqual([5]);
    expect(released.sort()).toEqual([request.cast[0].masterUrl, request.result.url].sort());
  });

  it('offers the latest earlier frame that holds when the closing one drifted, and nothing when none holds', async () => {
    const files: Record<string, PixelImage | ScoredFrame[]> = {};
    const { host, scorer } = fakeHost(files);
    files[request.cast[0].masterUrl] = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    files[request.result.url] = clip(scorer, [0.7, 0.6, 0.2]);
    const earlier = await handleChainFrameRequest(request, host);
    expect(earlier.body).toMatchObject({ ok: true, pick: 'earlier', atSeconds: 2.5, matches: [{ status: 'holds' }], last: [{ status: 'drifted' }], frame: { mimeType: 'image/jpeg' } });

    files[request.result.url] = clip(scorer, [0.1, -1, 0.2]);
    const none = await handleChainFrameRequest(request, host);
    expect(none.body).toMatchObject({ ok: true, pick: 'none', matches: [{ status: 'drifted' }] });
    expect(none.body).not.toHaveProperty('frame');
  });

  it('refuses a malformed request or a link elsewhere, and fails closed without an encoder', async () => {
    const { host, scorer } = fakeHost({});
    expect((await handleChainFrameRequest({ ...request, cast: [] }, host)).body).toMatchObject({ ok: false, code: 'invalid' });
    expect((await handleChainFrameRequest({ ...request, result: { url: 'https://elsewhere.example/x', kind: 'video' } }, host)).body).toMatchObject({ ok: false, code: 'invalid' });
    const files: Record<string, PixelImage | ScoredFrame[]> = {};
    const bare = fakeHost(files, { encode: false });
    files[request.cast[0].masterUrl] = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    expect((await handleChainFrameRequest(request, bare.host)).body).toMatchObject({ ok: false, code: 'failed' });
  });

  it('builds ffmpeg arguments for one JPEG at a time, or from a raw closing frame', () => {
    expect(jpegFrameArgs('/tmp/m', { width: 1280, height: 720 }, 4.9)).toEqual(['-v', 'error', '-nostdin', '-noautorotate', '-ss', '4.900', '-i', '/tmp/m', '-frames:v', '1', '-vf', 'scale=1280:720:flags=area', '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1']);
    expect(jpegFromRawArgs({ width: 4, height: 2 })).toContain('4x2');
  });
});

describe('encodeChainJpeg', () => {
  const failedSeek = async () => { throw new ScoreServiceError('decode_failed', 'ffmpeg failed'); };
  const emptySeek = async () => new Uint8Array();

  it('uses the closing frame when the last seek fails or returns no bytes', async () => {
    for (const seek of [failedSeek, emptySeek]) {
      expect(await encodeChainJpeg(3.99, 4, seek, async () => JPEG)).toEqual(JPEG);
    }
  });

  it('never substitutes the closing frame for an earlier selection, first frame or still', async () => {
    for (const time of [3, 0, undefined]) {
      await expect(encodeChainJpeg(time, 4, failedSeek, async () => JPEG)).rejects.toMatchObject({ code: 'decode_failed' });
      await expect(encodeChainJpeg(time, 4, emptySeek, async () => JPEG)).rejects.toMatchObject({ code: 'decode_failed' });
    }
  });

  it('keeps a successful seek and propagates a failed closing-frame encode', async () => {
    expect(await encodeChainJpeg(3.99, 4, async () => JPEG, failedSeek)).toEqual(JPEG);
    await expect(encodeChainJpeg(3.99, 4, emptySeek, failedSeek)).rejects.toMatchObject({ code: 'decode_failed' });
  });
});

describe('parseChainFrameServiceResponse', () => {
  const good = { ok: true, scorer: 'sface@1', pick: 'last', atSeconds: 4, matches: [{ characterId: 'mara', cosine: 0.6, status: 'holds' }], frame: { mimeType: 'image/jpeg', base64: '/9j/2Q==' } };
  it('accepts a well-formed answer for exactly the characters asked about', () => {
    expect(parseChainFrameServiceResponse(good, ['mara'])).toEqual(good);
    expect(parseChainFrameServiceResponse({ ...good, pick: 'none', frame: undefined }, ['mara'])).toMatchObject({ pick: 'none' });
  });
  it('refuses anything else, so nothing unchecked is staged', () => {
    for (const bad of [
      { ...good, ok: false }, { ...good, pick: 'maybe' }, { ...good, matches: [] }, { ...good, frame: undefined },
      { ...good, frame: { mimeType: 'image/png', base64: '/9j/2Q==' } }, { ...good, frame: { mimeType: 'image/jpeg', base64: 'not base64!' } },
      { ...good, frame: { mimeType: 'image/jpeg', base64: 'A'.repeat(Math.ceil(CHAIN_FRAME_MAX_BYTES / 3) * 4 + 4) } },
      { ...good, matches: [{ characterId: 'mara', cosine: 2, status: 'holds' }] }, { ...good, matches: [{ characterId: 'mara', cosine: 0.6, status: 'fine' }] },
    ]) expect(parseChainFrameServiceResponse(bad, ['mara'])).toBeNull();
    expect(parseChainFrameServiceResponse(good, ['tomas'])).toBeNull();
  });
});
