// tests/characters/fill-options.test.ts
/** Fill with AI pricing: read from the catalog through `withModelSale`, never a constant. */
import { describe, expect, it } from 'vitest';

import { DEFAULT_FILL_MODEL, fillOptions } from '@/lib/characters/paid-runs';
import { FLUX_31_LIST_USD, findModel } from '@/lib/providers/catalog';
import { withModelSale } from '@/lib/providers/model-promotions';
import { resolveCatalogRate } from '@/lib/spend/resolve';
import { fillAnglePrompt } from '@/lib/characters/wizard';

const DURING_SALE = Date.parse('2026-12-10T12:00:00Z');
const AFTER_SALE = Date.parse('2027-01-10T12:00:00Z');

describe('fillOptions', () => {
  it('offers nothing without a connected Provider', () => {
    expect(fillOptions([], 2, DURING_SALE)).toEqual([]);
  });

  it('puts FLUX 3.1 Image on Runware first, in Quality, at the price the run-cost button would show', () => {
    for (const now of [DURING_SALE, AFTER_SALE]) {
      const [first] = fillOptions(['runware'], 3, now);
      expect(first).toMatchObject({ provider: DEFAULT_FILL_MODEL.provider, modelId: DEFAULT_FILL_MODEL.modelId, quality: 'quality', references: 3 });
      const model = withModelSale(findModel('runware', DEFAULT_FILL_MODEL.modelId)!, now);
      const expected = resolveCatalogRate(model, undefined, 1, { inputMode: 'image', inputImages: 3, pricedAt: now, size: first.size, quality: 'quality' }).costUsd;
      expect(first.priceUsd).toBe(expected);
    }
    expect(fillOptions(['runware'], 3, AFTER_SALE)[0].priceUsd).toBe(FLUX_31_LIST_USD.quality['1k']);
    expect(fillOptions(['runware'], 3, DURING_SALE)[0].priceUsd).toBeLessThan(FLUX_31_LIST_USD.quality['1k']);
  });

  it('only lists image Models that take two or more references, with a published price, cheapest first after the default', () => {
    const options = fillOptions(['runware', 'atlas', 'comet', 'piapi'], 2, AFTER_SALE);
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      const model = findModel(option.provider, option.modelId)!;
      expect(model.modes).toContain('image');
      expect(model.maxInputImages ?? 0).toBeGreaterThanOrEqual(2);
      expect(option.priceUsd).toBeGreaterThan(0);
    }
    const rest = options.slice(1).map((option) => option.priceUsd);
    expect(rest).toEqual([...rest].sort((a, b) => a - b));
    // Without Runware: the cheapest connected one.
    const elsewhere = fillOptions(['atlas', 'comet', 'piapi'], 2, AFTER_SALE);
    const prices = elsewhere.map((option) => option.priceUsd);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });
});

describe('fillAnglePrompt', () => {
  it('names the slot\'s pose and the master as the first reference, with the description verbatim', () => {
    const prompt = fillAnglePrompt('profile', 'Short dark hair, freckles.');
    expect(prompt).toContain('full side profile');
    expect(prompt).toContain('first reference image');
    expect(prompt).toContain('Short dark hair, freckles.');
    expect(fillAnglePrompt('three-quarter-left', '')).not.toContain('  ');
  });
});
