import { describe, expect, it } from 'vitest';

import { parseScoreServiceMatch, parseScoreServiceRequest, parseScoreServiceResponse, toResultMatch } from '@/lib/characters/scorer/protocol';

const ORIGIN = 'https://accounts.example';
const request = (patch: Record<string, unknown> = {}) => ({
  result: { url: `${ORIGIN}/media/download/abc`, kind: 'video' },
  cast: [{ characterId: 'c1', masterUrl: `${ORIGIN}/character-media/def` }],
  ...patch,
});
const scored = (patch: Record<string, unknown> = {}) => ({ characterId: 'c1', status: 'scored', cosine: 0.6, min: 0.4, minAtSeconds: 2, framesWithFace: 4, framesSampled: 5, ...patch });

describe('parseScoreServiceRequest', () => {
  it('accepts a well-formed request', () => {
    expect(parseScoreServiceRequest(request(), ORIGIN)).toEqual(request());
    expect(parseScoreServiceRequest(request())).toEqual(request());
  });

  it('refuses links to any origin but the one it was started with', () => {
    expect(parseScoreServiceRequest(request({ result: { url: 'https://elsewhere.example/x', kind: 'video' } }), ORIGIN)).toBeNull();
    expect(parseScoreServiceRequest(request({ cast: [{ characterId: 'c1', masterUrl: 'http://169.254.169.254/latest' }] }), ORIGIN)).toBeNull();
  });

  it('refuses malformed input', () => {
    for (const body of [
      null, 'x', {}, request({ cast: [] }), request({ result: { url: 'file:///etc/passwd', kind: 'image' } }),
      request({ result: { url: `${ORIGIN}/x`, kind: 'audio' } }), request({ cast: [{ characterId: 'bad id', masterUrl: `${ORIGIN}/m` }] }),
      request({ cast: [{ characterId: 'c1', masterUrl: `${ORIGIN}/m` }, { characterId: 'c1', masterUrl: `${ORIGIN}/n` }] }),
      request({ cast: Array.from({ length: 11 }, (_, index) => ({ characterId: `c${index}`, masterUrl: `${ORIGIN}/m` })) }),
    ]) expect(parseScoreServiceRequest(body, ORIGIN)).toBeNull();
  });
});

describe('parseScoreServiceMatch', () => {
  it('accepts a score and a not-scored entry', () => {
    expect(parseScoreServiceMatch(scored())).toEqual(scored());
    expect(parseScoreServiceMatch(scored({ minAtSeconds: undefined }))).not.toHaveProperty('minAtSeconds');
    expect(parseScoreServiceMatch({ characterId: 'c1', status: 'unavailable', reason: 'no-face' })).toEqual({ characterId: 'c1', status: 'unavailable', reason: 'no-face' });
  });

  it('drops anything it does not know, such as an embedding', () => {
    expect(parseScoreServiceMatch(scored({ embedding: [0.1, 0.2] }))).toEqual(scored());
  });

  it('refuses numbers that cannot be a cosine or a frame count', () => {
    for (const patch of [
      { cosine: 1.2 }, { cosine: Number.NaN }, { cosine: '0.6' }, { min: 0.9 }, { min: -2 }, { framesWithFace: 0 },
      { framesWithFace: 6 }, { framesSampled: 2.5 }, { minAtSeconds: -1 }, { status: 'pending' }, { characterId: '' },
    ]) expect(parseScoreServiceMatch(scored(patch))).toBeNull();
    expect(parseScoreServiceMatch({ characterId: 'c1', status: 'unavailable', reason: 'because' })).toBeNull();
  });
});

describe('parseScoreServiceResponse', () => {
  it('needs exactly one well-formed entry per character asked about, in the order asked', () => {
    const body = { ok: true, scorer: 'sface-2021dec-int8@1', matches: [{ characterId: 'c2', status: 'unavailable', reason: 'no-face' }, scored()] };
    expect(parseScoreServiceResponse(body, ['c1', 'c2'])?.matches.map((match) => match.characterId)).toEqual(['c1', 'c2']);
    expect(parseScoreServiceResponse(body, ['c1'])).toBeNull();
    expect(parseScoreServiceResponse(body, ['c1', 'c3'])).toBeNull();
    expect(parseScoreServiceResponse({ ...body, matches: [scored(), scored()] }, ['c1', 'c2'])).toBeNull();
  });

  it('treats a failure, a bad scorer id or a malformed entry as no answer', () => {
    expect(parseScoreServiceResponse({ ok: false, code: 'failed', detail: '' }, ['c1'])).toBeNull();
    expect(parseScoreServiceResponse({ ok: true, scorer: 'has spaces', matches: [scored()] }, ['c1'])).toBeNull();
    expect(parseScoreServiceResponse({ ok: true, scorer: 'x@1', matches: [scored({ cosine: 7 })] }, ['c1'])).toBeNull();
    expect(parseScoreServiceResponse(null, ['c1'])).toBeNull();
  });
});

describe('toResultMatch', () => {
  it('stamps a score with who made it and when, and leaves a not-scored entry alone', () => {
    expect(toResultMatch(parseScoreServiceMatch(scored())!, 'x@1', 'server', 99)).toEqual({ ...scored(), scorer: 'x@1', scoredBy: 'server', scoredAt: 99 });
    const unavailable = { characterId: 'c1', status: 'unavailable', reason: 'too-large' } as const;
    expect(toResultMatch(unavailable, 'x@1', 'browser', 99)).toEqual(unavailable);
  });
});
