import { describe, expect, it, vi } from 'vitest';

import { scoreSampleTimes } from '@/lib/characters/scorer/schedule';
import {
  handleScoreRequest,
  parseProbe,
  probeArgs,
  rawFrameArgs,
  scaledFrameSize,
  ScoreServiceError,
  SERVICE_MAX_MASTER_BYTES,
  SERVICE_MAX_RESULT_BYTES,
  tailFrameArgs,
  type ScoreServiceHost,
} from '@/lib/characters/scorer/service';
import type { PixelImage, ScoredFrame } from '@/lib/characters/scorer/types';

import { createFakeScorer, embeddingOf, frame } from './fake-scorer';

const ORIGIN = 'https://accounts.example';
const MARA = 1;
const TOMAS = 2;

/** A host whose "downloads" are a lookup table, so no test touches the network, ffmpeg or a model. */
function fakeHost(files: Record<string, PixelImage | ScoredFrame[] | Error>) {
  const scorer = createFakeScorer('sface-2021dec-int8@1');
  const fetched: { url: string; maxBytes: number }[] = [];
  const released: string[] = [];
  const loadScorer = vi.fn(async () => scorer);
  const host: ScoreServiceHost<string> = {
    scorer: loadScorer,
    async fetchMedia(url, maxBytes) {
      fetched.push({ url, maxBytes });
      const entry = files[url];
      if (!entry) throw new ScoreServiceError('fetch_failed', `GET ${url} answered 404`);
      if (entry instanceof Error) throw entry;
      return url;
    },
    async decodeImage(url) {
      const entry = files[url];
      if (Array.isArray(entry) || entry instanceof Error || !entry) throw new ScoreServiceError('decode_failed', 'not an image');
      return entry;
    },
    async *videoFrames(url) {
      for (const entry of files[url] as ScoredFrame[]) yield entry;
    },
    async release(url) {
      released.push(url);
    },
    allowedOrigin: ORIGIN,
    now: () => 77,
  };
  return { host, scorer, fetched, released, loadScorer };
}

const request = (kind: 'image' | 'video', cast: string[]) => ({
  result: { url: `${ORIGIN}/media/download/result`, kind },
  cast: cast.map((characterId) => ({ characterId, masterUrl: `${ORIGIN}/character-media/${characterId}` })),
});

describe('handleScoreRequest', () => {
  it('scores a clip against each master and answers with numbers only', async () => {
    const files: Record<string, PixelImage | ScoredFrame[]> = {};
    const { host, scorer, fetched, released } = fakeHost(files);
    files[`${ORIGIN}/character-media/mara`] = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    files[`${ORIGIN}/character-media/tomas`] = scorer.show(frame(), [{ embedding: embeddingOf(TOMAS) }]);
    files[`${ORIGIN}/media/download/result`] = [
      { atSeconds: 0, image: scorer.show(frame(), [{ embedding: embeddingOf(MARA, 0.8) }, { embedding: embeddingOf(TOMAS, 0.7) }]) },
      { atSeconds: 2, image: scorer.show(frame(), [{ embedding: embeddingOf(MARA, 0.3) }]) },
      { atSeconds: 4, image: scorer.show(frame(), [{ embedding: embeddingOf(MARA, 0.6) }]) },
    ];
    const reply = await handleScoreRequest(request('video', ['mara', 'tomas']), host);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      ok: true,
      scorer: 'sface-2021dec-int8@1',
      matches: [
        { characterId: 'mara', status: 'scored', cosine: expect.closeTo(0.6, 6), min: expect.closeTo(0.3, 6), minAtSeconds: 2, framesWithFace: 3, framesSampled: 3 },
        { characterId: 'tomas', status: 'scored', cosine: expect.closeTo(0.7, 6), min: expect.closeTo(0.7, 6), minAtSeconds: 0, framesWithFace: 1, framesSampled: 3 },
      ],
    });
    // Nothing but the protocol's fields: no embedding, no scoredBy, no timestamps.
    expect(JSON.stringify(reply.body)).not.toMatch(/embedding|scoredAt|scoredBy/);
    expect(fetched.map((entry) => entry.maxBytes)).toEqual([SERVICE_MAX_MASTER_BYTES, SERVICE_MAX_MASTER_BYTES, SERVICE_MAX_RESULT_BYTES]);
    // Everything it downloaded is released.
    expect(released.sort()).toEqual(fetched.map((entry) => entry.url).sort());
  });

  it('scores a still image as one frame with no time', async () => {
    const files: Record<string, PixelImage> = {};
    const { host, scorer } = fakeHost(files);
    files[`${ORIGIN}/character-media/mara`] = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    files[`${ORIGIN}/media/download/result`] = scorer.show(frame(), [{ embedding: embeddingOf(MARA, 0.5) }]);
    const reply = await handleScoreRequest(request('image', ['mara']), host);
    expect(reply.body).toEqual({ ok: true, scorer: 'sface-2021dec-int8@1', matches: [{ characterId: 'mara', status: 'scored', cosine: expect.closeTo(0.5, 6), min: expect.closeTo(0.5, 6), framesWithFace: 1, framesSampled: 1 }] });
  });

  it('answers "not scored" when the result shows no face, or the master has none', async () => {
    const files: Record<string, PixelImage | ScoredFrame[]> = {};
    const { host, scorer } = fakeHost(files);
    files[`${ORIGIN}/character-media/mara`] = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    files[`${ORIGIN}/character-media/sprite`] = frame();
    files[`${ORIGIN}/media/download/result`] = [{ atSeconds: 0, image: frame() }];
    expect((await handleScoreRequest(request('video', ['mara', 'sprite']), host)).body).toEqual({
      ok: true, scorer: 'sface-2021dec-int8@1',
      matches: [{ characterId: 'mara', status: 'unavailable', reason: 'no-face' }, { characterId: 'sprite', status: 'unavailable', reason: 'no-face' }],
    });
  });

  it('answers "too large" for an oversized result instead of failing', async () => {
    const files: Record<string, PixelImage | Error> = {};
    const { host, scorer, released } = fakeHost(files);
    files[`${ORIGIN}/character-media/mara`] = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    files[`${ORIGIN}/media/download/result`] = new ScoreServiceError('too_large', 'too large');
    const reply = await handleScoreRequest(request('video', ['mara']), host);
    expect(reply).toEqual({ status: 200, body: { ok: true, scorer: 'sface-2021dec-int8@1', matches: [{ characterId: 'mara', status: 'unavailable', reason: 'too-large' }] } });
    expect(released).toEqual([`${ORIGIN}/character-media/mara`]);
  });

  it('refuses a malformed request, or a link to another origin, before loading anything', async () => {
    const { host, loadScorer, fetched } = fakeHost({});
    expect(await handleScoreRequest({ nonsense: true }, host)).toEqual({ status: 400, body: { ok: false, code: 'invalid', detail: 'Malformed score request.' } });
    const elsewhere = { ...request('image', ['mara']), result: { url: 'https://elsewhere.example/x.png', kind: 'image' } };
    expect((await handleScoreRequest(elsewhere, host)).status).toBe(400);
    expect(loadScorer).not.toHaveBeenCalled();
    expect(fetched).toHaveLength(0);
  });

  it('reports a failed download or decode by code, never with the link it was given', async () => {
    const files: Record<string, PixelImage | ScoredFrame[]> = {};
    const { host, scorer, released } = fakeHost(files);
    const missing = await handleScoreRequest(request('video', ['mara']), host);
    expect(missing).toEqual({ status: 502, body: { ok: false, code: 'fetch_failed', detail: 'A file could not be read.' } });
    files[`${ORIGIN}/character-media/mara`] = [{ image: frame() }]; // a clip where an image should be
    files[`${ORIGIN}/media/download/result`] = scorer.show(frame(), []);
    const undecodable = await handleScoreRequest(request('image', ['mara']), host);
    expect(undecodable).toEqual({ status: 422, body: { ok: false, code: 'decode_failed', detail: 'A file could not be decoded.' } });
    expect(JSON.stringify([missing, undecodable])).not.toContain('accounts.example');
    // The master it did download is still released after the failure.
    expect(released).toContain(`${ORIGIN}/character-media/mara`);
  });

  it('turns any other failure into a plain 500', async () => {
    const { host } = fakeHost({});
    host.scorer = async () => {
      throw new Error('onnxruntime exploded at /tmp/score-abc/media');
    };
    expect(await handleScoreRequest(request('image', ['mara']), host)).toEqual({ status: 500, body: { ok: false, code: 'failed', detail: 'Scoring failed.' } });
  });
});

describe('ffmpeg helpers', () => {
  it('scales the long edge down and never up', () => {
    expect(scaledFrameSize(1920, 1080, 1280)).toEqual({ width: 1280, height: 720 });
    expect(scaledFrameSize(720, 1280, 1280)).toEqual({ width: 720, height: 1280 });
    expect(scaledFrameSize(3840, 2160, 1280)).toEqual({ width: 1280, height: 720 });
    expect(scaledFrameSize(640, 360, 1280)).toEqual({ width: 640, height: 360 });
    expect(scaledFrameSize(4000, 3, 1280)).toEqual({ width: 1280, height: 1 });
  });

  it('asks ffmpeg for one raw RGBA frame of a stated size, seeking before the input', () => {
    const args = rawFrameArgs('/tmp/score-1/media', { width: 1280, height: 720 }, 7.99);
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(args[args.indexOf('-ss') + 1]).toBe('7.990');
    expect(args).toEqual(expect.arrayContaining(['-noautorotate', '-frames:v', '1', 'scale=1280:720:flags=area', 'rgba', 'pipe:1']));
    expect(rawFrameArgs('/tmp/x', { width: 10, height: 10 })).not.toContain('-ss');
    expect(tailFrameArgs('/tmp/x', { width: 10, height: 10 })).toEqual(expect.arrayContaining(['-sseof', '-0.25', 'scale=10:10:flags=area']));
    expect(probeArgs('/tmp/x').at(-1)).toBe('/tmp/x');
  });

  it('reads the probe, with no duration for a still', () => {
    expect(parseProbe('{"streams":[{"width":1280,"height":720}],"format":{"duration":"8.041667"}}')).toEqual({ width: 1280, height: 720, durationSeconds: 8.041667 });
    expect(parseProbe('{"streams":[{"width":512,"height":512}],"format":{}}')).toEqual({ width: 512, height: 512, durationSeconds: 0 });
    expect(parseProbe('{"streams":[],"format":{"duration":"3"}}')).toBeNull();
    expect(parseProbe('{"streams":[{"width":0,"height":720}]}')).toBeNull();
    expect(parseProbe('{"streams":[{"width":99999,"height":720}]}')).toBeNull();
    expect(parseProbe('not json')).toBeNull();
    // A still samples one instant, like a clip of unknown length.
    expect(scoreSampleTimes(parseProbe('{"streams":[{"width":8,"height":8}],"format":{"duration":"N/A"}}')!.durationSeconds)).toEqual([0]);
  });
});
