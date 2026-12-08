import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CloudAsset } from '@/lib/account/contracts';

const client = vi.hoisted(() => ({
  getAccountCharacter: vi.fn(),
  fetchAccountCharacterView: vi.fn(),
  saveAccountAssetMatch: vi.fn(),
}));
// The network calls are replaced; the owner and epoch guards are the real ones.
vi.mock('@/lib/characters/account-client', async (original) => ({ ...(await original<typeof import('@/lib/characters/account-client')>()), ...client }));

import { AccountCharacterError } from '@/lib/characters/account-client';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { configureResultScoring, ensureResultMatch, matchEntries, needsScoring, scoreResultMedia, type ResultScoringDeps } from '@/lib/characters/result-match';
import type { PixelImage, ScoredFrame } from '@/lib/characters/scorer/types';
import { DRIFT_BELOW } from '@/lib/characters/thresholds';
import type { ResultCast, ResultMatch } from '@/lib/characters/types';
import { createMemoryGalleryStorage } from '@/lib/gallery/memory-storage';
import type { GalleryStorage } from '@/lib/gallery/storage';
import { useAccountStore } from '@/store/useAccountStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';
import { configureGalleryStorage, useGalleryStore } from '@/store/useGalleryStore';

import { character, view } from './fixtures';
import { createFakeScorer, embeddingOf, frame, type FakeScorer } from './scorer/fake-scorer';

const MARA = 1;
const TOMAS = 2;
const CAST: ResultCast = {
  prompt: '@Mara hands @Tomas the umbrella.',
  members: [
    { characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master'] },
    { characterId: 'tomas', name: 'Tomas', handle: 'Tomas', viewIds: ['tomas-master'] },
  ],
};
const SOLO: ResultCast = { prompt: '@Mara walks.', members: [CAST.members[0]] };
const blob = (label: string, type = 'image/webp') => new Blob([label], { type });
const scoredOf = (match: ResultMatch | undefined) => {
  if (match?.status !== 'scored') throw new Error(`expected a score, got ${match?.status}`);
  return match;
};

/** Scoring deps over the fake scorer: a Blob "decodes" to whatever the test registered for it. */
function fakeScoring() {
  const scorer = createFakeScorer('sface-2021dec-int8@1');
  const images = new Map<Blob, PixelImage>();
  const clips = new Map<Blob, ScoredFrame[]>();
  const load = vi.fn(async () => scorer);
  const deps: ResultScoringDeps = {
    scorer: load,
    decodeImage: async (source) => {
      const image = images.get(source);
      if (!image) throw new Error('This image could not be read.');
      return image;
    },
    videoFrames: (source) => clips.get(source) ?? [],
    now: () => 500,
  };
  return {
    scorer, deps, load,
    /** A blob that decodes to an image showing these identities. */
    picture(label: string, faces: [identity: number, cosine?: number][]) {
      const source = blob(label);
      images.set(source, scorer.show(frame(), faces.map(([identity, cosine]) => ({ embedding: embeddingOf(identity, cosine ?? 1) }))));
      return source;
    },
    clip(label: string, frames: [atSeconds: number, faces: [number, number?][]][]) {
      const source = blob(label, 'video/mp4');
      clips.set(source, frames.map(([atSeconds, faces]) => ({ atSeconds, image: scorer.show(frame(), faces.map(([identity, cosine]) => ({ embedding: embeddingOf(identity, cosine ?? 1) }))) })));
      return source;
    },
  };
}

describe('needsScoring and matchEntries', () => {
  it('is false without a cast, and true while any character has no score yet', () => {
    expect(needsScoring(undefined)).toBe(false);
    expect(needsScoring({})).toBe(false);
    expect(needsScoring({ cast: { prompt: '', members: [] } })).toBe(false);
    expect(needsScoring({ cast: CAST })).toBe(true);
    expect(needsScoring({ cast: CAST, match: [{ characterId: 'mara', status: 'unavailable', reason: 'no-face' }] })).toBe(true);
    expect(needsScoring({ cast: CAST, match: [{ characterId: 'mara', status: 'unavailable' }, { characterId: 'tomas', status: 'pending' }] })).toBe(true);
    expect(needsScoring({ cast: CAST, match: [{ characterId: 'mara', status: 'unavailable' }, { characterId: 'tomas', status: 'unavailable' }] })).toBe(false);
  });

  it('lists one entry per character in cast order, pending until a score exists', () => {
    expect(matchEntries(CAST, [{ characterId: 'tomas', status: 'unavailable', reason: 'no-face' }])).toEqual([
      { characterId: 'mara', status: 'pending' },
      { characterId: 'tomas', status: 'unavailable', reason: 'no-face' },
    ]);
  });
});

describe('scoreResultMedia', () => {
  it('scores an image against each character\'s own master', async () => {
    const fake = fakeScoring();
    const masters: Record<string, Blob> = { mara: fake.picture('mara-master', [[MARA]]), tomas: fake.picture('tomas-master', [[TOMAS]]) };
    const result = fake.picture('result', [[TOMAS, 0.2], [MARA, 0.9]]);
    const loadMaster = vi.fn(async (member: { characterId: string }) => masters[member.characterId]);
    const matches = await scoreResultMedia({ kind: 'image', blob: result }, CAST, loadMaster, fake.deps);
    expect(loadMaster.mock.calls.map(([member]) => member.characterId)).toEqual(['mara', 'tomas']);
    expect(scoredOf(matches[0])).toMatchObject({ characterId: 'mara', scorer: 'sface-2021dec-int8@1', scoredBy: 'browser', scoredAt: 500, framesSampled: 1 });
    expect(scoredOf(matches[0]).cosine).toBeCloseTo(0.9, 6);
    expect(scoredOf(matches[1]).cosine).toBeCloseTo(0.2, 6);
    expect(scoredOf(matches[1]).cosine).toBeLessThan(DRIFT_BELOW);
  });

  it('scores a clip as the median over its sampled frames', async () => {
    const fake = fakeScoring();
    const master = fake.picture('mara-master', [[MARA]]);
    const clip = fake.clip('clip', [[0, [[MARA, 0.8]]], [2, []], [4, [[MARA, 0.4]]], [6, [[MARA, 0.7]]]]);
    const [match] = await scoreResultMedia({ kind: 'video', blob: clip }, SOLO, async () => master, fake.deps);
    expect(scoredOf(match)).toMatchObject({ framesWithFace: 3, framesSampled: 4, minAtSeconds: 4 });
    expect(scoredOf(match).cosine).toBeCloseTo(0.7, 6);
  });

  it('is "not scored" for a character that was deleted, and never loads a model when no master is left', async () => {
    const fake = fakeScoring();
    const result = fake.picture('result', [[MARA]]);
    expect(await scoreResultMedia({ kind: 'image', blob: result }, CAST, async () => null, fake.deps)).toEqual([
      { characterId: 'mara', status: 'unavailable', reason: 'scorer-failed' },
      { characterId: 'tomas', status: 'unavailable', reason: 'scorer-failed' },
    ]);
    expect(fake.load).not.toHaveBeenCalled();
    const master = fake.picture('tomas-master', [[TOMAS]]);
    const mixed = await scoreResultMedia({ kind: 'image', blob: fake.picture('both', [[TOMAS, 0.8]]) }, CAST, async (member) => (member.characterId === 'tomas' ? master : null), fake.deps);
    expect(mixed[0]).toEqual({ characterId: 'mara', status: 'unavailable', reason: 'scorer-failed' });
    expect(scoredOf(mixed[1]).cosine).toBeCloseTo(0.8, 6);
  });

  it('is "not scored" for a clip too large to read, without touching a master or a model', async () => {
    const fake = fakeScoring();
    const huge = { size: 600 * 1024 * 1024, type: 'video/mp4' } as Blob;
    const loadMaster = vi.fn();
    expect(await scoreResultMedia({ kind: 'video', blob: huge }, SOLO, loadMaster, fake.deps)).toEqual([{ characterId: 'mara', status: 'unavailable', reason: 'too-large' }]);
    expect(loadMaster).not.toHaveBeenCalled();
    expect(fake.load).not.toHaveBeenCalled();
  });

  it('throws when the result itself cannot be decoded, so the caller leaves it pending', async () => {
    const fake = fakeScoring();
    const master = fake.picture('mara-master', [[MARA]]);
    await expect(scoreResultMedia({ kind: 'image', blob: blob('garbage') }, SOLO, async () => master, fake.deps)).rejects.toThrow();
  });
});

describe('ensureResultMatch for a browser result', () => {
  let fake: ReturnType<typeof fakeScoring>;
  let gallery: GalleryStorage;
  let scorer: FakeScorer;

  beforeEach(async () => {
    vi.clearAllMocks();
    fake = fakeScoring();
    scorer = fake.scorer;
    configureResultScoring(fake.deps);
    gallery = createMemoryGalleryStorage();
    configureGalleryStorage(gallery);
    useGalleryStore.setState({ records: [], hydrated: true, storageError: null });
    const master = fake.picture('mara-master', [[MARA]]);
    const mara = character({ id: 'mara', name: 'Mara', handle: 'Mara', views: [view('mara-master', 'master', { blob: master })] });
    configureCharacterStorage(createMemoryCharacterStorage([mara]));
    useCharacterStore.setState({ browser: [], hydrated: false });
  });
  afterEach(() => configureResultScoring());

  const record = (overrides: Record<string, unknown> = {}) =>
    useGalleryStore.getState().record({ id: 'r1', kind: 'image', prompt: 'compiled', provider: 'runware', controlValues: {}, mimeType: 'image/webp', blob: fake.picture('result', [[MARA, 0.85]]), cast: SOLO, ...overrides });

  it('scores a result with a cast and stores the match on the gallery record', async () => {
    await record();
    await ensureResultMatch({ kind: 'browser', recordId: 'r1' });
    const [stored] = useGalleryStore.getState().records;
    expect(scoredOf(stored.match?.[0])).toMatchObject({ characterId: 'mara', scoredBy: 'browser', scorer: 'sface-2021dec-int8@1' });
    expect(scoredOf(stored.match?.[0]).cosine).toBeCloseTo(0.85, 6);
    // Durable, and it stores numbers only.
    const saved = await gallery.get('r1');
    expect(saved?.match).toEqual(stored.match);
    expect(JSON.stringify(saved?.match)).not.toMatch(/embedding/);
    expect(needsScoring(stored)).toBe(false);
  });

  it('never starts the scorer for a result without a cast', async () => {
    await record({ cast: undefined });
    await ensureResultMatch({ kind: 'browser', recordId: 'r1' });
    await ensureResultMatch({ kind: 'browser', recordId: 'missing' });
    expect(fake.load).not.toHaveBeenCalled();
    expect(useGalleryStore.getState().records[0].match).toBeUndefined();
  });

  it('scores a result once, however often it is asked', async () => {
    await record();
    await Promise.all([ensureResultMatch({ kind: 'browser', recordId: 'r1' }), ensureResultMatch({ kind: 'browser', recordId: 'r1' })]);
    await ensureResultMatch({ kind: 'browser', recordId: 'r1' });
    expect(fake.load).toHaveBeenCalledTimes(1);
    // The master and the result, each detected once.
    expect(scorer.detected).toHaveLength(2);
  });

  it('leaves the score pending when scoring fails, without throwing or retrying on every render', async () => {
    await record({ blob: blob('undecodable') });
    await expect(ensureResultMatch({ kind: 'browser', recordId: 'r1' })).resolves.toBeUndefined();
    expect(useGalleryStore.getState().records[0].match).toBeUndefined();
    await ensureResultMatch({ kind: 'browser', recordId: 'r1' });
    expect(fake.load).toHaveBeenCalledTimes(1);
  });

  it('leaves a result with no bytes to read pending', async () => {
    await record({ blob: undefined, kind: 'video', mimeType: 'video/mp4' });
    await ensureResultMatch({ kind: 'browser', recordId: 'r1' });
    expect(fake.load).not.toHaveBeenCalled();
    expect(useGalleryStore.getState().records[0].match).toBeUndefined();
  });

  it('marks a deleted character "not scored" and keeps a score that already landed', async () => {
    const existing: ResultMatch = { characterId: 'mara', status: 'scored', scorer: 'older@1', cosine: 0.5, min: 0.5, framesWithFace: 1, framesSampled: 1, scoredBy: 'browser', scoredAt: 1 };
    await record({ cast: CAST, match: [existing] });
    await ensureResultMatch({ kind: 'browser', recordId: 'r1' });
    expect(useGalleryStore.getState().records[0].match).toEqual([existing, { characterId: 'tomas', status: 'unavailable', reason: 'scorer-failed' }]);
  });

  it('does not let a stored match change what eviction or pinning sees', async () => {
    await record();
    const before = useGalleryStore.getState().records[0];
    await ensureResultMatch({ kind: 'browser', recordId: 'r1' });
    const after = useGalleryStore.getState().records[0];
    expect({ ...after, match: undefined }).toEqual({ ...before, match: undefined });
  });
});

describe('ensureResultMatch for an account result', () => {
  let fake: ReturnType<typeof fakeScoring>;
  const SERVER: ResultMatch = { characterId: 'tomas', status: 'scored', scorer: 'sface-2021dec-int8@1', cosine: 0.7, min: 0.7, framesWithFace: 1, framesSampled: 1, scoredBy: 'server', scoredAt: 9 };
  const asset = (overrides: Partial<CloudAsset> = {}): CloudAsset => ({
    id: 'job-1-0', kind: 'image', mimeType: 'image/png', bytes: 10, createdAt: 1, jobId: 'job-1',
    metadata: { provider: 'runware', modelId: 'alibaba:wan@3.0', mediaType: 'image', prompt: 'compiled', cast: CAST } as unknown as CloudAsset['metadata'],
    match: [{ characterId: 'mara', status: 'pending' }, SERVER],
    ...overrides,
  });
  const signIn = (id = 'me') => {
    useAccountStore.getState().applySession({ account: { id, name: 'Me', email: 'me@example.test' }, googleEnabled: false, localSignIn: false, providers: [], connections: [] });
    return useAccountStore.getState().epoch;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    fake = fakeScoring();
    configureResultScoring(fake.deps);
    configureCharacterStorage(createMemoryCharacterStorage());
    useCharacterStore.setState({ browser: [], hydrated: false });
    const masters: Record<string, Blob> = { mara: fake.picture('mara-master', [[MARA]]), tomas: fake.picture('tomas-master', [[TOMAS]]) };
    client.getAccountCharacter.mockImplementation(async (_scope, id: string) => ({ id, masterViewId: `${id}-master` }));
    client.fetchAccountCharacterView.mockImplementation(async (_scope, id: string) => masters[id]);
    client.saveAccountAssetMatch.mockImplementation(async (_scope, id: string) => asset({ id, match: [{ ...SERVER, characterId: 'mara', cosine: 0.9, scoredBy: 'browser' }, SERVER] }));
  });
  afterEach(() => {
    configureResultScoring();
    vi.unstubAllGlobals();
  });

  it('fills in only the pending character and posts numbers, then shows what the Worker stored', async () => {
    const epoch = signIn();
    useAccountStore.getState().applyJobs('me', epoch, [], [asset()]);
    const result = fake.picture('result', [[MARA, 0.9], [TOMAS, 0.6]]);
    const fetchMock = vi.fn(async (url: string) => ({ url, blob: async () => result }));
    vi.stubGlobal('fetch', fetchMock);
    await ensureResultMatch({ kind: 'cloud', assetId: 'job-1-0' });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/account/assets/job-1-0/content');
    expect(client.saveAccountAssetMatch).toHaveBeenCalledTimes(1);
    const [scope, assetId, scorer, matches] = client.saveAccountAssetMatch.mock.calls[0];
    expect(scope).toMatchObject({ ownerId: 'me', epoch });
    expect(assetId).toBe('job-1-0');
    expect(scorer).toBe('sface-2021dec-int8@1');
    // Tomas already has the server's score, so only Mara is sent; no scorer, timestamps or embedding per entry.
    expect(matches).toEqual([{ characterId: 'mara', status: 'scored', cosine: expect.closeTo(0.9, 6), min: expect.closeTo(0.9, 6), framesWithFace: 1, framesSampled: 1 }]);
    expect(useAccountStore.getState().assets[0].match?.[0]).toMatchObject({ characterId: 'mara', status: 'scored', scoredBy: 'browser' });
  });

  it('does nothing for an asset that is fully scored or has no cast', async () => {
    const epoch = signIn();
    useAccountStore.getState().applyJobs('me', epoch, [], [
      asset({ id: 'done', match: [{ ...SERVER, characterId: 'mara' }, SERVER] }),
      asset({ id: 'plain', metadata: { provider: 'runware', modelId: 'm', mediaType: 'image', prompt: 'p' } as unknown as CloudAsset['metadata'], match: undefined }),
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await ensureResultMatch({ kind: 'cloud', assetId: 'done' });
    await ensureResultMatch({ kind: 'cloud', assetId: 'plain' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fake.load).not.toHaveBeenCalled();
    expect(client.saveAccountAssetMatch).not.toHaveBeenCalled();
  });

  it('never writes a score into another account after the session changed mid-run', async () => {
    const epoch = signIn();
    useAccountStore.getState().applyJobs('me', epoch, [], [asset()]);
    const result = fake.picture('result', [[MARA, 0.9]]);
    vi.stubGlobal('fetch', vi.fn(async () => {
      // The person signs out and someone else signs in while the file downloads.
      signIn('someone-else');
      return { blob: async () => result };
    }));
    await ensureResultMatch({ kind: 'cloud', assetId: 'job-1-0' });
    expect(client.saveAccountAssetMatch).not.toHaveBeenCalled();
    expect(fake.load).not.toHaveBeenCalled();
    expect(useAccountStore.getState().assets).toEqual([]);
  });

  it('reads a deleted character as "not scored" and leaves a failed read pending', async () => {
    const epoch = signIn();
    useAccountStore.getState().applyJobs('me', epoch, [], [asset({ match: undefined }), asset({ id: 'job-2-0', match: undefined })]);
    const result = fake.picture('result', [[TOMAS, 0.6]]);
    vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => result })));
    client.getAccountCharacter.mockImplementation(async (_scope, id: string) => {
      if (id === 'mara') throw new AccountCharacterError('This character is no longer available.', 'not_found');
      return { id, masterViewId: `${id}-master` };
    });
    await ensureResultMatch({ kind: 'cloud', assetId: 'job-1-0' });
    expect(client.saveAccountAssetMatch.mock.calls[0][3]).toEqual([
      { characterId: 'mara', status: 'unavailable', reason: 'scorer-failed' },
      expect.objectContaining({ characterId: 'tomas', status: 'scored' }),
    ]);
    // A network failure is not an answer: nothing is posted, so it is tried again another time.
    client.getAccountCharacter.mockRejectedValue(new AccountCharacterError('Request failed.', 'request_failed'));
    await ensureResultMatch({ kind: 'cloud', assetId: 'job-2-0' });
    expect(client.saveAccountAssetMatch).toHaveBeenCalledTimes(1);
  });

  it('labels a result whose characters are all gone without loading the scorer', async () => {
    const epoch = signIn();
    useAccountStore.getState().applyJobs('me', epoch, [], [asset({ match: undefined })]);
    const result = fake.picture('result', [[TOMAS, 0.6]]);
    vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => result })));
    client.getAccountCharacter.mockRejectedValue(new AccountCharacterError('This character is no longer available.', 'not_found'));
    await ensureResultMatch({ kind: 'cloud', assetId: 'job-1-0' });
    expect(fake.load).not.toHaveBeenCalled();
    const [, , scorer, matches] = client.saveAccountAssetMatch.mock.calls[0];
    expect(scorer).toBe('sface-2021dec-int8@1');
    expect(matches.every((entry: { status: string }) => entry.status === 'unavailable')).toBe(true);
  });

  it('is a guest no-op: an account result is never scored without a session', async () => {
    useAccountStore.setState({ assets: [asset()] });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await ensureResultMatch({ kind: 'cloud', assetId: 'job-1-0' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
