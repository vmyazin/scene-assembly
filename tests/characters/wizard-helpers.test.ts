// tests/characters/wizard-helpers.test.ts
/**
 * The pure parts of the creation wizard and the cast: master-photo checks,
 * the strength meter's reading, angle intake, rejection wording, the paid-run
 * planners, the reroll send order and taking a handle out of a prompt.
 * Synthetic pixels only, and no network.
 */
import { describe, expect, it } from 'vitest';

import { storedCastOrder } from '@/lib/characters/cast';
import { removeMention } from '@/lib/characters/handle';
import {
  MASTER_CHECK_HINTS,
  NO_FACE_HINT,
  laplacianVariance,
  greyCrop,
  masterBlocked,
  masterPhotoChecks,
  masterWarnings,
  sideBrightness,
} from '@/lib/characters/master-checks';
import { DEFAULT_TEST_SHOT_MODEL, formatPrice, portraitOptions, testShotPlan } from '@/lib/characters/paid-runs';
import type { DetectedFace, PixelImage } from '@/lib/characters/scorer/types';
import { matchDisplayScore } from '@/lib/characters/thresholds';
import { admittedLabel, angleIntakeProblem, faceYaw, portraitPrompt, rejectionText, strengthReading, testShotPrompt } from '@/lib/characters/wizard';

import { MARA, TOMAS } from './fixtures';

const SIZE = 200;

/** Deterministic texture: a face-like busy pattern, so sharpness has edges to find. */
function image(shade: (x: number, y: number) => number, size = SIZE): PixelImage {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const value = Math.max(0, Math.min(255, shade(x, y)));
      const at = (y * size + x) * 4;
      data[at] = data[at + 1] = data[at + 2] = value;
      data[at + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}
const noise = (x: number, y: number) => ((x * 73 + y * 151 + ((x * y) % 17) * 29) % 97) - 48;
const textured = (base = 140) => image((x, y) => base + noise(x, y));
const flat = () => image(() => 128);

function face({ size = 100, score = 0.98, yaw = 0.2, x = 50, y = 50 }: { size?: number; score?: number; yaw?: number; x?: number; y?: number } = {}): DetectedFace {
  const eyeY = y + size * 0.4;
  const right = { x: x + size * 0.3, y: eyeY };
  const left = { x: x + size * 0.7, y: eyeY };
  const eyes = left.x - right.x;
  return {
    box: { x, y, width: size, height: size },
    landmarks: [right, left, { x: (right.x + left.x) / 2 + yaw * eyes, y: y + size * 0.6 }, { x: x + size * 0.35, y: y + size * 0.8 }, { x: x + size * 0.65, y: y + size * 0.8 }],
    score,
  };
}

const status = (checks: ReturnType<typeof masterPhotoChecks>) => Object.fromEntries(checks.map((check) => [check.id, check.status]));

describe('master photo checks', () => {
  it('passes a clear, sharp, evenly lit single face', () => {
    const checks = masterPhotoChecks(textured(), [face()]);
    expect(status(checks)).toEqual({ 'one-face': 'ok', 'face-size': 'ok', sharpness: 'ok', lighting: 'ok', occlusion: 'ok' });
    expect(checks.map((check) => check.label)).toEqual(['One face', 'Face size', 'Sharp', 'Even lighting', 'Nothing covering the face']);
    expect(masterBlocked(checks)).toBe(false);
    expect(masterWarnings(checks)).toBe(0);
  });

  it('blocks more than one face, and only that blocks', () => {
    const checks = masterPhotoChecks(textured(), [face(), face({ x: 0, y: 0, size: 40 })]);
    expect(checks[0]).toMatchObject({ id: 'one-face', status: 'block', hint: MASTER_CHECK_HINTS['one-face'] });
    expect(masterBlocked(checks)).toBe(true);
  });

  it('warns, without blocking, when no face is found, and skips the rest', () => {
    const checks = masterPhotoChecks(textured(), []);
    expect(checks[0]).toMatchObject({ status: 'warn', hint: NO_FACE_HINT });
    expect(checks.slice(1).every((check) => check.status === 'skipped')).toBe(true);
    expect(masterBlocked(checks)).toBe(false);
  });

  it('warns about a small face, a blurred face, uneven light and a covered face, each with its hint', () => {
    expect(masterPhotoChecks(textured(), [face({ size: 20, x: 90, y: 90 })]).find((check) => check.id === 'face-size')).toMatchObject({ status: 'warn', hint: MASTER_CHECK_HINTS['face-size'] });
    expect(masterPhotoChecks(flat(), [face()]).find((check) => check.id === 'sharpness')).toMatchObject({ status: 'warn', hint: MASTER_CHECK_HINTS.sharpness });
    const halfLit = image((x, y) => (x < SIZE / 2 ? 200 : 40) + noise(x, y) / 4);
    expect(masterPhotoChecks(halfLit, [face()]).find((check) => check.id === 'lighting')).toMatchObject({ status: 'warn', hint: MASTER_CHECK_HINTS.lighting });
    expect(masterPhotoChecks(textured(), [face({ score: 0.6 })]).find((check) => check.id === 'occlusion')).toMatchObject({ status: 'warn', hint: MASTER_CHECK_HINTS.occlusion });
  });

  it('measures sharpness and side brightness from a grey crop', () => {
    const box = { x: 0, y: 0, width: SIZE, height: SIZE };
    expect(laplacianVariance(greyCrop(flat(), box))).toBe(0);
    expect(laplacianVariance(greyCrop(textured(), box))!).toBeGreaterThan(60);
    const sides = sideBrightness(greyCrop(image((x) => (x < SIZE / 2 ? 200 : 50)), box))!;
    expect(sides.left).toBeGreaterThan(sides.right);
    expect(laplacianVariance({ width: 2, height: 2, values: new Float32Array(4) })).toBeNull();
  });
});

describe('strength reading', () => {
  it('reads Good, Great and Best from the identity views, not the looks', () => {
    expect(strengthReading([])).toMatchObject({ label: 'No views yet', views: 0, fill: 0 });
    expect(strengthReading(['master'])).toMatchObject({ label: 'Good', count: '1 of 5 views', next: 'Add 2 more angles of the same face to reach Great.' });
    expect(strengthReading(['master', 'profile', 'look', 'look'])).toMatchObject({ label: 'Good', views: 2, next: 'Add 1 more angle of the same face to reach Great.' });
    expect(strengthReading(['master', 'profile', 'three-quarter-left'])).toMatchObject({ label: 'Great', next: 'Add 2 more for Best, or stop here.' });
    expect(strengthReading(['master', 'profile', 'three-quarter-left', 'three-quarter-right', 'full-body'])).toMatchObject({ label: 'Best', fill: 1, next: 'Every slot is filled.' });
  });

  it('a master with warnings lowers the fill and says so', () => {
    const clean = strengthReading(['master']);
    const warned = strengthReading(['master'], 2);
    expect(warned.fill).toBeLessThan(clean.fill);
    expect(warned.next).toBe('The master image has a warning. A clearer master matches more reliably.');
  });
});

describe('angle intake', () => {
  it('refuses a face too dark to compare', () => {
    expect(angleIntakeProblem(textured(20), [face()], 'three-quarter-left')).toBe('too-dark');
    expect(angleIntakeProblem(textured(), [face()], 'three-quarter-left')).toBeNull();
  });

  it('refuses a front view in the profile slot only', () => {
    const front = face({ yaw: 0 });
    expect(faceYaw(front)).toBeCloseTo(0);
    expect(angleIntakeProblem(textured(), [front], 'profile')).toBe('front-view');
    expect(angleIntakeProblem(textured(), [front], 'three-quarter-right')).toBeNull();
    expect(angleIntakeProblem(textured(), [face({ yaw: 0.4 })], 'profile')).toBeNull();
  });

  it('leaves "no face" to the admission check', () => {
    expect(angleIntakeProblem(textured(), [], 'profile')).toBeNull();
  });

  it('words each rejection with the file name and, for a different person, the match', () => {
    expect(rejectionText('IMG_2291.jpg', 'different-person', 0.2)).toBe(`Not added: IMG_2291.jpg looks like a different person (match ${matchDisplayScore(0.2)}).`);
    expect(rejectionText('a.png', 'no-face', null)).toBe('Not added: no face found in a.png.');
    expect(rejectionText('a.png', 'too-dark', null)).toBe('Not added: a.png is too dark to compare.');
    expect(rejectionText('a.png', 'front-view', null)).toBe('Not added: a.png is a front view, not a profile.');
    expect(admittedLabel(null)).toBe('Not face-checked');
    expect(admittedLabel(0.6)).toBe(`Match ${matchDisplayScore(0.6)}`);
  });
});

describe('prompts the wizard sends', () => {
  it('builds the portrait and test-shot prompts', () => {
    expect(portraitPrompt('a woman in her thirties with short dark hair.')).toBe(
      'Head-and-shoulders portrait photograph of a woman in her thirties with short dark hair. Looking straight at the camera, neutral expression, even soft light, plain light-grey background, sharp focus on the face.'
    );
    expect(testShotPrompt('Mara')).toMatch(/^@Mara turns slowly toward the camera/);
  });
});

describe('paid runs', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');

  it('offers only priced text-to-image Models on connected Providers, cheapest first', () => {
    expect(portraitOptions([], now)).toEqual([]);
    const options = portraitOptions(['runware'], now);
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((option) => option.provider === 'runware' && option.priceUsd > 0)).toBe(true);
    const prices = options.map((option) => option.priceUsd);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(options[0].label).toMatch(/ · Runware$/);
  });

  it('prefers Wan 3.0 on Runware for the test shot, priced at its shortest length', () => {
    const plan = testShotPlan(['runware'], 3, now)!;
    expect(plan).toMatchObject({ provider: DEFAULT_TEST_SHOT_MODEL.provider, modelId: DEFAULT_TEST_SHOT_MODEL.modelId, images: 3 });
    expect(plan.priceUsd).toBeGreaterThan(0);
    expect(testShotPlan([], 3, now)).toBeNull();
  });

  it('falls back to the cheapest priced reference Model elsewhere', () => {
    const plan = testShotPlan(['atlas'], 9, now);
    if (plan) {
      expect(plan.provider).toBe('atlas');
      expect(plan.images).toBeLessThanOrEqual(5);
    }
  });

  it('formats prices to the cent, or a tenth of one when it matters', () => {
    expect(formatPrice(0.03)).toBe('$0.03');
    expect(formatPrice(0.015)).toBe('$0.015');
    expect(formatPrice(1)).toBe('$1.00');
  });
});

describe('reroll send order', () => {
  it('rebuilds masters, then looks, then angles in turn from the stored views', () => {
    const order = storedCastOrder(
      {
        prompt: '@Mara and @tomas',
        members: [
          { characterId: 'mara', name: 'Mara', handle: 'Mara', lookId: 'look-rain', viewIds: ['mara-profile', 'mara-master', 'mara-look-rain', 'mara-left'] },
          { characterId: 'tomas', name: 'Tomas', handle: 'tomas', viewIds: ['tomas-master', 'tomas-body', 'tomas-profile'] },
        ],
      },
      [MARA, TOMAS]
    );
    expect(order.map((entry) => entry.viewId)).toEqual(['mara-master', 'tomas-master', 'mara-look-rain', 'mara-left', 'tomas-profile', 'mara-profile', 'tomas-body']);
  });
});

describe('removeMention', () => {
  it('replaces every mention of one handle, case-insensitively, and leaves the rest', () => {
    expect(removeMention('@Mara meets @tomas. @mara waves. mara@example.test', 'Mara', 'Mara')).toBe('Mara meets @tomas. Mara waves. mara@example.test');
  });
});
