// tests/characters/chain.test.ts
/** The frame check before chaining, with a fake scorer and synthetic embeddings. */
import { describe, expect, it } from 'vitest';

import { chainMasters, chainProblemText, checkChainFrame, pickChainFrame } from '@/lib/characters/chain';
import { checkMeasuredAdmission } from '@/lib/characters/admission';
import { ADMIT_AT, ADMIT_AT_WEAK_SLOT, DRIFT_BELOW } from '@/lib/characters/thresholds';

import type { DetectedFace } from '@/lib/characters/scorer/types';

import { createFakeScorer, embeddingOf, frame } from './scorer/fake-scorer';

/** A face turned well away from the camera, so the profile slot does not read it as a front view. */
const turned: DetectedFace = {
  box: { x: 0, y: 0, width: 20, height: 20 },
  landmarks: [{ x: 6, y: 8 }, { x: 14, y: 8 }, { x: 16, y: 12 }, { x: 7, y: 16 }, { x: 13, y: 16 }],
  score: 0.95,
};

const MARA = 1;
const TOMAS = 2;

async function setup() {
  const scorer = createFakeScorer();
  const maraMaster = scorer.show(frame(), [{ embedding: embeddingOf(MARA) }]);
  const tomasMaster = scorer.show(frame(), [{ embedding: embeddingOf(TOMAS) }]);
  const masters = await chainMasters(scorer, [
    { characterId: 'mara', name: 'Mara', master: maraMaster },
    { characterId: 'tomas', name: 'Tomas', master: tomasMaster },
  ]);
  const shot = (mara: number | null, tomas: number | null) =>
    scorer.show(frame(), [
      ...(mara === null ? [] : [{ embedding: embeddingOf(MARA, mara) }]),
      ...(tomas === null ? [] : [{ embedding: embeddingOf(TOMAS, tomas) }]),
    ]);
  return { scorer, masters, shot };
}

describe('checkChainFrame', () => {
  it('holds when every character is found above the drift line', async () => {
    const { scorer, masters, shot } = await setup();
    const check = await checkChainFrame(scorer, masters, { image: shot(0.7, 0.5) });
    expect(check.ok).toBe(true);
    expect(check.matches.map((match) => match.status)).toEqual(['holds', 'holds']);
    expect(check.matches[0].cosine).toBeCloseTo(0.7);
  });

  it('refuses a frame where one character drifted, or is not shown at all', async () => {
    const { scorer, masters, shot } = await setup();
    const drifted = await checkChainFrame(scorer, masters, { image: shot(0.7, DRIFT_BELOW - 0.05) });
    expect(drifted.ok).toBe(false);
    expect(drifted.matches[1].status).toBe('drifted');
    expect(chainProblemText(drifted)).toMatch(/^Tomas may have drifted in the last frame \(match \d+\)\.$/);
    const missing = await checkChainFrame(scorer, masters, { image: shot(0.7, null) });
    expect(missing.ok).toBe(false);
    expect(missing.matches[1].status).toBe('missing');
    expect(chainProblemText(missing)).toContain('Tomas is not in the last frame');
  });

  it('never blocks on a master with no face (an illustrated character): it is not face-checked', async () => {
    const scorer = createFakeScorer();
    const drawn = scorer.show(frame(), []);
    const masters = await chainMasters(scorer, [{ characterId: 'ink', name: 'Ink', master: drawn }]);
    const check = await checkChainFrame(scorer, masters, { image: scorer.show(frame(), []) });
    expect(check).toMatchObject({ ok: true, matches: [{ status: 'not-face-checked', cosine: null }] });
  });
});

describe('pickChainFrame', () => {
  it('takes the closing frame when it holds, after one comparison', async () => {
    const { scorer, masters, shot } = await setup();
    const frames = [shot(0.2, 0.2), shot(0.8, 0.8)].map((image, index) => ({ image, atSeconds: index * 5 }));
    const before = scorer.detected.length;
    const pick = await pickChainFrame(scorer, masters, frames);
    expect(pick).toMatchObject({ kind: 'last', index: 1 });
    expect(scorer.detected.length - before).toBe(1);
  });

  it('offers the latest earlier frame that holds when the closing frame drifted', async () => {
    const { scorer, masters, shot } = await setup();
    const frames = [shot(0.8, 0.8), shot(0.6, 0.6), shot(0.1, 0.8)].map((image, index) => ({ image, atSeconds: index * 2.5 }));
    const pick = await pickChainFrame(scorer, masters, frames);
    expect(pick.kind).toBe('earlier');
    if (pick.kind !== 'earlier') return;
    expect(pick.index).toBe(1);
    expect(pick.check.atSeconds).toBe(2.5);
    expect(pick.last.matches[0].status).toBe('drifted');
  });

  it('offers nothing when no sampled frame holds', async () => {
    const { scorer, masters, shot } = await setup();
    const pick = await pickChainFrame(scorer, masters, [{ image: shot(0.1, 0.8) }, { image: shot(0.2, 0.8) }]);
    expect(pick.kind).toBe('none');
  });
});

describe('checkMeasuredAdmission (Fill with AI and promoted frames)', () => {
  async function admit(cosine: number | null, slot: 'three-quarter-left' | 'profile' | 'full-body', masterHasFace = true) {
    const scorer = createFakeScorer();
    const master = scorer.show(frame(), masterHasFace ? [{ embedding: embeddingOf(MARA) }] : []);
    const candidate = scorer.show(frame(), cosine === null ? [] : [{ embedding: embeddingOf(MARA, cosine), face: turned }]);
    return checkMeasuredAdmission({ scorer, master, candidate, slot });
  }

  it('admits at ADMIT_AT against the master, and keeps the weaker bar for profile and full body', async () => {
    // Float32 embeddings: a hair above the bar, as a real score would be.
    expect(await admit(ADMIT_AT + 0.001, 'three-quarter-left')).toMatchObject({ admitted: true });
    expect(await admit(ADMIT_AT - 0.01, 'three-quarter-left')).toMatchObject({ admitted: false, reason: 'different-person' });
    expect(await admit(ADMIT_AT_WEAK_SLOT + 0.01, 'profile')).toMatchObject({ admitted: true });
  });

  it('refuses what an upload would accept without a score', async () => {
    expect(await admit(null, 'full-body')).toMatchObject({ admitted: false, reason: 'unmeasured' });
    expect(await admit(0.9, 'three-quarter-left', false)).toMatchObject({ admitted: false, reason: 'unmeasured' });
    expect(await admit(null, 'three-quarter-left')).toMatchObject({ admitted: false, reason: 'no-face' });
  });
});
