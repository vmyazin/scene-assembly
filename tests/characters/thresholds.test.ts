// tests/characters/thresholds.test.ts
import { describe, expect, it } from 'vitest';

import { ADMIT_AT, ADMIT_AT_WEAK_SLOT, DRIFT_BELOW, admissionThreshold, admitsView, isDrift, matchBand, matchDisplayScore } from '@/lib/characters/thresholds';

describe('match thresholds', () => {
  it('are the decided placeholders', () => {
    expect(DRIFT_BELOW).toBe(0.36);
    expect(ADMIT_AT).toBe(0.45);
    // Admission is deliberately stricter than drift.
    expect(ADMIT_AT).toBeGreaterThan(DRIFT_BELOW);
  });

  it('flags drift below 0.36 and not at it', () => {
    expect(isDrift(0.359)).toBe(true);
    expect(isDrift(0.36)).toBe(false);
  });

  it('admits a view at 0.45 and not below it', () => {
    expect(admitsView(0.45, 'three-quarter-left')).toBe(true);
    expect(admitsView(0.449, 'three-quarter-right')).toBe(false);
    expect(admitsView(Number.NaN, 'three-quarter-left')).toBe(false);
  });

  it('uses a lower bar for profile and full body, never below the same-person line', () => {
    expect(admissionThreshold('profile')).toBe(ADMIT_AT_WEAK_SLOT);
    expect(admissionThreshold('full-body')).toBe(ADMIT_AT_WEAK_SLOT);
    expect(ADMIT_AT_WEAK_SLOT).toBeLessThan(ADMIT_AT);
    expect(ADMIT_AT_WEAK_SLOT).toBeGreaterThanOrEqual(DRIFT_BELOW);
    expect(admitsView(0.4, 'profile')).toBe(true);
    expect(admitsView(0.4, 'three-quarter-left')).toBe(false);
  });

  it('maps raw cosine to a 0 to 100 number that rises with it', () => {
    expect(matchDisplayScore(-0.2)).toBe(0);
    expect(matchDisplayScore(0)).toBe(0);
    expect(matchDisplayScore(DRIFT_BELOW)).toBe(50);
    expect(matchDisplayScore(ADMIT_AT)).toBe(60);
    expect(matchDisplayScore(1)).toBe(100);
    expect(matchDisplayScore(Number.NaN)).toBe(0);
    let last = -1;
    for (let cosine = 0; cosine <= 1.0001; cosine += 0.01) {
      const shown = matchDisplayScore(cosine);
      expect(shown).toBeGreaterThanOrEqual(last);
      expect(shown).toBeLessThanOrEqual(100);
      last = shown;
    }
  });

  it('bands a score as holds, check or drifted', () => {
    expect(matchBand(0.2)).toBe('drifted');
    expect(matchBand(0.4)).toBe('check');
    expect(matchBand(0.45)).toBe('holds');
  });
});
