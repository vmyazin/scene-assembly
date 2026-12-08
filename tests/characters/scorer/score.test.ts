import { describe, expect, it, vi } from 'vitest';

import { checkAdmission, checkViewAdmission, embedMaster, MAX_FACES_PER_FRAME, scoreFrames, summarizeFrames } from '@/lib/characters/scorer/score';
import type { ScoredFrame } from '@/lib/characters/scorer/types';
import { ADMIT_AT, ADMIT_AT_WEAK_SLOT, DRIFT_BELOW, isDrift, matchBand } from '@/lib/characters/thresholds';
import type { ResultMatch } from '@/lib/characters/types';

import { createFakeScorer, embeddingOf, faceAt, frame } from './fake-scorer';

const MARA = 1;
const TOMAS = 2;
const STRANGER = 3;
const scoredOf = (match: ResultMatch) => {
  if (match.status !== 'scored') throw new Error(`expected a score, got ${match.status}`);
  return match;
};

describe('embedMaster', () => {
  it('embeds the largest face, and is null when the master has none', async () => {
    const scorer = createFakeScorer();
    const master = scorer.show(frame(), [
      { embedding: embeddingOf(STRANGER), face: faceAt(0, 10, 0.99) },
      { embedding: embeddingOf(MARA), face: faceAt(40, 30, 0.9) },
    ]);
    expect(scorer.compare((await embedMaster(scorer, master))!, embeddingOf(MARA))).toBeCloseTo(1, 6);
    expect(await embedMaster(scorer, frame())).toBeNull();
  });
});

describe('scoreFrames', () => {
  it('passes the same face in another pose', async () => {
    const scorer = createFakeScorer();
    const still = scorer.show(frame(), [{ embedding: embeddingOf(MARA, 0.82) }]);
    const [match] = await scoreFrames({ scorer, frames: [{ image: still }], cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'browser', now: () => 1234 });
    expect(match).toEqual({
      characterId: 'mara', status: 'scored', scorer: 'fake@1', cosine: expect.closeTo(0.82, 6), min: expect.closeTo(0.82, 6),
      framesWithFace: 1, framesSampled: 1, scoredBy: 'browser', scoredAt: 1234,
    });
    expect(match).not.toHaveProperty('minAtSeconds');
    expect(isDrift(scoredOf(match).cosine)).toBe(false);
    expect(matchBand(scoredOf(match).cosine)).toBe('holds');
  });

  it('flags a different face as drift', async () => {
    const scorer = createFakeScorer();
    const still = scorer.show(frame(), [{ embedding: embeddingOf(STRANGER) }]);
    const [match] = await scoreFrames({ scorer, frames: [{ image: still }], cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'browser' });
    expect(scoredOf(match).cosine).toBeCloseTo(0, 6);
    expect(isDrift(scoredOf(match).cosine)).toBe(true);
    expect(matchBand(scoredOf(match).cosine)).toBe('drifted');
  });

  it('draws the drift line at the threshold itself: below is drift, at it is "check"', async () => {
    const scorer = createFakeScorer();
    const run = async (cosine: number) => {
      const still = scorer.show(frame(), [{ embedding: embeddingOf(MARA, cosine) }]);
      const [match] = await scoreFrames({ scorer, frames: [{ image: still }], cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'browser' });
      return matchBand(scoredOf(match).cosine);
    };
    expect(await run(DRIFT_BELOW - 0.02)).toBe('drifted');
    expect(await run(DRIFT_BELOW + 0.02)).toBe('check');
    expect(await run(ADMIT_AT + 0.02)).toBe('holds');
  });

  it('is "not scored" when no frame shows a face', async () => {
    const scorer = createFakeScorer();
    const frames: ScoredFrame[] = [{ image: frame(), atSeconds: 0 }, { image: frame(), atSeconds: 2 }];
    expect(await scoreFrames({ scorer, frames, cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'browser' }))
      .toEqual([{ characterId: 'mara', status: 'unavailable', reason: 'no-face' }]);
  });

  it('is "not scored" for a character whose master has no face, without embedding anything for it', async () => {
    const scorer = createFakeScorer();
    const still = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    expect(await scoreFrames({ scorer, frames: [{ image: still }], cast: [{ characterId: 'sprite', embedding: null }], scoredBy: 'browser' }))
      .toEqual([{ characterId: 'sprite', status: 'unavailable', reason: 'no-face' }]);
    expect(scorer.embedded).toBe(0);
    expect(scorer.detected).toHaveLength(0);
  });

  it('assigns each face in a two-character frame once', async () => {
    const scorer = createFakeScorer();
    // Tomas stands first in the frame; the cast lists Mara first.
    const still = scorer.show(frame(), [{ embedding: embeddingOf(TOMAS, 0.7) }, { embedding: embeddingOf(MARA, 0.9) }]);
    const matches = await scoreFrames({
      scorer, frames: [{ image: still }],
      cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }, { characterId: 'tomas', embedding: embeddingOf(TOMAS) }],
      scoredBy: 'browser',
    });
    expect(matches.map((match) => match.characterId)).toEqual(['mara', 'tomas']);
    expect(scoredOf(matches[0]).cosine).toBeCloseTo(0.9, 6);
    expect(scoredOf(matches[1]).cosine).toBeCloseTo(0.7, 6);
  });

  it('never lets two characters claim one face', async () => {
    const scorer = createFakeScorer();
    // One face, and it is Mara. Tomas is not in the shot.
    const still = scorer.show(frame(), [{ embedding: embeddingOf(MARA, 0.9) }]);
    const matches = await scoreFrames({
      scorer, frames: [{ image: still }],
      cast: [{ characterId: 'tomas', embedding: embeddingOf(TOMAS) }, { characterId: 'mara', embedding: embeddingOf(MARA) }],
      scoredBy: 'browser',
    });
    expect(matches[0]).toEqual({ characterId: 'tomas', status: 'unavailable', reason: 'no-face' });
    expect(scoredOf(matches[1]).cosine).toBeCloseTo(0.9, 6);
  });

  it('takes the median over the frames that showed the face and keeps the weakest frame and its time', async () => {
    const scorer = createFakeScorer();
    const at = (seconds: number, cosine?: number): ScoredFrame => ({
      image: cosine === undefined ? frame() : scorer.show(frame(), [{ embedding: embeddingOf(MARA, cosine) }]),
      atSeconds: seconds,
    });
    // One bad frame out of four with a face; the fifth frame has no face at all.
    const frames = [at(0, 0.8), at(2, 0.7), at(4), at(6, 0.2), at(7.99, 0.9)];
    const [match] = await scoreFrames({ scorer, frames, cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'server' });
    const scored = scoredOf(match);
    expect(scored.cosine).toBeCloseTo(0.75, 6);
    expect(scored.min).toBeCloseTo(0.2, 6);
    expect(scored.minAtSeconds).toBe(6);
    expect(scored.framesWithFace).toBe(4);
    expect(scored.framesSampled).toBe(5);
    expect(scored.scoredBy).toBe('server');
    // One turned head does not flag the clip.
    expect(isDrift(scored.cosine)).toBe(false);
  });

  it('reads frames lazily from an async source', async () => {
    const scorer = createFakeScorer();
    const produced: number[] = [];
    async function* frames(): AsyncGenerator<ScoredFrame> {
      for (const seconds of [0, 1, 2]) {
        produced.push(seconds);
        // The previous frame has been scored before the next one is decoded.
        expect(scorer.detected).toHaveLength(seconds);
        yield { image: scorer.show(frame(), [{ embedding: embeddingOf(MARA, 0.6) }]), atSeconds: seconds };
      }
    }
    const [match] = await scoreFrames({ scorer, frames: frames(), cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'browser' });
    expect(produced).toEqual([0, 1, 2]);
    expect(scoredOf(match).framesSampled).toBe(3);
  });

  it('embeds only the most confident faces of a crowd', async () => {
    const scorer = createFakeScorer();
    const crowd = Array.from({ length: MAX_FACES_PER_FRAME + 5 }, () => ({ embedding: embeddingOf(STRANGER, 0.5) }));
    await scoreFrames({ scorer, frames: [{ image: scorer.show(frame(), crowd) }], cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'browser' });
    expect(scorer.embedded).toBe(MAX_FACES_PER_FRAME);
  });

  it('carries the scorer id on every score', async () => {
    const scorer = createFakeScorer('sface-test@7');
    const still = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    const [match] = await scoreFrames({ scorer, frames: [{ image: still }], cast: [{ characterId: 'mara', embedding: embeddingOf(MARA) }], scoredBy: 'browser' });
    expect(scoredOf(match).scorer).toBe('sface-test@7');
  });

  it('summarises nothing as null', () => {
    expect(summarizeFrames([], 5)).toBeNull();
    expect(summarizeFrames([{ cosine: 0.5 }], 1)).toEqual({ cosine: 0.5, min: 0.5, framesWithFace: 1, framesSampled: 1 });
  });
});

describe('checkAdmission', () => {
  const setup = () => {
    const scorer = createFakeScorer();
    const master = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
    const candidate = (cosine: number, identity = MARA) => scorer.show(frame(), [{ embedding: embeddingOf(identity, cosine) }]);
    return { scorer, master, candidate };
  };

  it('admits at the admission threshold and refuses just under it', async () => {
    const { scorer, master, candidate } = setup();
    expect(await checkAdmission({ scorer, master, candidate: candidate(ADMIT_AT + 0.001), slot: 'three-quarter-left' }))
      .toEqual({ admitted: true, match: expect.closeTo(ADMIT_AT + 0.001, 5), faceChecked: true });
    expect(await checkAdmission({ scorer, master, candidate: candidate(ADMIT_AT - 0.01), slot: 'three-quarter-right' }))
      .toEqual({ admitted: false, reason: 'different-person', match: expect.closeTo(ADMIT_AT - 0.01, 5) });
  });

  it('refuses a different person', async () => {
    const { scorer, master, candidate } = setup();
    expect(await checkAdmission({ scorer, master, candidate: candidate(1, STRANGER), slot: 'three-quarter-left' }))
      .toEqual({ admitted: false, reason: 'different-person', match: expect.closeTo(0, 6) });
  });

  it('uses the lower bar for the profile and full-body slots', async () => {
    const { scorer, master, candidate } = setup();
    const between = (ADMIT_AT + ADMIT_AT_WEAK_SLOT) / 2;
    expect((await checkAdmission({ scorer, master, candidate: candidate(between), slot: 'three-quarter-left' })).admitted).toBe(false);
    expect((await checkAdmission({ scorer, master, candidate: candidate(between), slot: 'profile' })).admitted).toBe(true);
    expect((await checkAdmission({ scorer, master, candidate: candidate(between), slot: 'full-body' })).admitted).toBe(true);
    expect((await checkAdmission({ scorer, master, candidate: candidate(ADMIT_AT_WEAK_SLOT - 0.02), slot: 'profile' })).admitted).toBe(false);
  });

  it('accepts a full-body image with no usable face as "not face-checked", and refuses a faceless image elsewhere', async () => {
    const { scorer, master } = setup();
    expect(await checkAdmission({ scorer, master, candidate: frame(), slot: 'full-body' })).toEqual({ admitted: true, match: null, faceChecked: false });
    expect(await checkAdmission({ scorer, master, candidate: frame(), slot: 'profile' })).toEqual({ admitted: false, reason: 'no-face', match: null });
  });

  it('accepts views for an illustrated character whose master has no face: works, not scored', async () => {
    const scorer = createFakeScorer();
    const candidate = scorer.show(frame(), [{ embedding: embeddingOf(STRANGER) }]);
    expect(await checkAdmission({ scorer, master: frame(), candidate, slot: 'three-quarter-left' })).toEqual({ admitted: true, match: null, faceChecked: false });
  });
});

describe('admission compares to the master only', () => {
  it('loads the master and no other view, and refuses an image that only resembles a later angle', async () => {
    const scorer = createFakeScorer();
    // The accepted angle already sits some way from the master, toward the newcomer.
    const drifted = new Float32Array(128);
    drifted[MARA] = 0.5;
    drifted[STRANGER] = Math.sqrt(1 - 0.25);
    const views = {
      master: scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]),
      angle: scorer.show(frame(), [{ embedding: drifted }]),
    };
    const newcomer = new Float32Array(128);
    newcomer[STRANGER] = 1;
    const candidate = scorer.show(frame(), [{ embedding: newcomer }]);
    // Against the accepted angle the newcomer would pass comfortably...
    expect(scorer.compare(drifted, newcomer)).toBeGreaterThan(ADMIT_AT);
    const loadView = vi.fn(async (viewId: string) => views[viewId as keyof typeof views]);
    const outcome = await checkViewAdmission({
      scorer,
      character: { masterViewId: 'master', views: [{ id: 'master', slot: 'master' }, { id: 'angle', slot: 'three-quarter-left' }] },
      loadView,
      candidate,
      slot: 'three-quarter-right',
    });
    // ...but only the master is the yardstick, so it is refused.
    expect(outcome).toEqual({ admitted: false, reason: 'different-person', match: expect.closeTo(0, 6) });
    expect(loadView.mock.calls).toEqual([['master']]);
    expect(scorer.detected).not.toContain(views.angle);
  });
});
