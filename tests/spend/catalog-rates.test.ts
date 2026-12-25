// tests/spend/catalog-rates.test.ts
import { describe, expect, it } from 'vitest';

import { findModel, PROVIDER_MODELS } from '@/lib/providers/catalog';
import { sizeRateKey, type ProviderModel } from '@/lib/providers/types';

import { resolveCatalogRate } from '@/lib/spend/resolve';

describe('provider catalog rates', () => {
  it('gives Atlas models flat or resolution-specific published rates', () => {
    const atlas = Object.fromEntries(PROVIDER_MODELS.atlas.map((model) => [model.id, model.rate]));
    expect(atlas).toEqual({
      'black-forest-labs/flux-schnell': { usd: 0.003, per: 'image' },
      // Atlas's calculator and llms.txt, 2026-12-25 ($0.005 was stale).
      'z-image/turbo': { usd: 0.015, per: 'image' },
      'qwen-image-3.0/text-to-image': { usd: 0.04, per: 'image' },
      'qwen-image-3.0/edit': { usd: 0.04, per: 'image' },
      'ltx-2.3-quality/text-to-video': { usd: 0.002, per: 'second' },
      'bytedance/seedance-v1-pro-fast/image-to-video': { usd: 0.009, per: 'second' },
      'bytedance/seedream-v5.0-pro/text-to-image': { usd: 0.036, per: 'image' },
      'bytedance/seedream-v5.0-pro/edit': { usd: 0.036, per: 'image', extraInputImageUsd: 0.003 },
      // Seedream 5.5: LIST prices, the $0.02 / $0.035 / $0.008 SKU table and
      // the calculator's origin quote (2026-12-08). The Giveback sale through
      // Dec 31 is applied at call time, never stored. Every input is billed, so
      // the edit carries inputImageUsd rather than 5.0 Pro's extraInputImageUsd.
      // 3K ($0.079, `sku_3k`) read 2026-12-09.
      'bytedance/seedream-v5.5/text-to-image': { usdByResolution: { '3k': 0.079, '2k': 0.035, '1.5k': 0.02, '1k': 0.02 }, per: 'image' },
      'bytedance/seedream-v5.5/edit': { usdByResolution: { '3k': 0.079, '2k': 0.035, '1.5k': 0.02, '1k': 0.02 }, per: 'image', inputImageUsd: 0.008 },
      'bytedance/seedance-2.0-mini/text-to-video': { usdByResolution: { '480p': 0.0113, '720p': 0.0242, '1080p-SR': 0.0435 }, per: 'second' },
      'bytedance/seedance-2.0-mini/image-to-video': { usdByResolution: { '480p': 0.0113, '720p': 0.0242, '1080p-SR': 0.0435 }, per: 'second' },
      'bytedance/seedance-2.0-mini/reference-to-video': { usdByResolution: { '480p': 0.0113, '720p': 0.0242, '1080p-SR': 0.0435 }, per: 'second' },
      'bytedance/seedance-2.0-fast/text-to-video': { usdByResolution: { '480p': 0.027, '720p': 0.0581 }, per: 'second' },
      'bytedance/seedance-2.0-fast/image-to-video': { usdByResolution: { '480p': 0.027, '720p': 0.0581 }, per: 'second' },
      'bytedance/seedance-2.0-fast/reference-to-video': { usdByResolution: { '480p': 0.027, '720p': 0.0581 }, per: 'second' },
      // 2.5: LIST prices from the calculator's origin quote for 5 s, 2026-12-08,
      // one for each size it offers. The page's flat $0.134 is not the rate.
      'bytedance/seedance-2.5/text-to-video': { usdByResolution: { '480p': 0.1761, '720p': 0.3811, '1080p': 0.9433, '1440p-sr': 1.1148, '4k-esr': 2.6926 }, per: 'second' },
      'bytedance/seedance-2.5/image-to-video': { usdByResolution: { '480p': 0.1761, '720p': 0.3811, '1080p': 0.9433, '1440p-sr': 1.1148, '4k-esr': 2.6926 }, per: 'second' },
      'bytedance/seedance-2.5/reference-to-video': { usdByResolution: { '480p': 0.1761, '720p': 0.3811, '1080p': 0.9433, '1440p-sr': 1.1148, '4k-esr': 2.6926 }, per: 'second' },
      // 2.5 Flash: LIST prices from the calculator's origin quote, 2026-11-19.
      // The 35% sale through Nov 30 is applied at call time, never stored.
      'bytedance/seedance-2.5-flash/text-to-video': { usdByResolution: { '480p': 0.113, '720p': 0.2445 }, per: 'second' },
      'bytedance/seedance-2.5-flash/image-to-video': { usdByResolution: { '480p': 0.113, '720p': 0.2445 }, per: 'second' },
      'bytedance/seedance-2.5-flash/reference-to-video': { usdByResolution: { '480p': 0.113, '720p': 0.2445 }, per: 'second' },
      // HappyWan: LIST prices, each page's SKU table (2026-12-09). The catalog
      // API's 10% launch discount has no end date, so it is not stored.
      'alibaba/happywan/text-to-video': { usdByResolution: { '480p': 0.05, '720p': 0.1, '1080p': 0.2 }, per: 'second' },
      'alibaba/happywan/image-to-video': { usdByResolution: { '480p': 0.05, '720p': 0.1, '1080p': 0.2 }, per: 'second' },
      'alibaba/happywan/reference-to-video': { usdByResolution: { '480p': 0.05, '720p': 0.1, '1080p': 0.2 }, per: 'second' },
      // Nano Banana 3: LIST prices, the calculator's origin quote (2026-12-15),
      // every edit input billed at $0.00168. The 50% Giveback is applied at
      // call time, never stored.
      'google/nano-banana-3/text-to-image': { usdByResolution: { '1k': 0.049, '2k': 0.065, '4k': 0.128, '8k': 0.355 }, per: 'image' },
      'google/nano-banana-3/edit': { usdByResolution: { '1k': 0.049, '2k': 0.065, '4k': 0.128, '8k': 0.355 }, per: 'image', inputImageUsd: 0.00168 },
      // Developer editions. 2.1 and full Nano Banana 2 are tiered (calculator,
      // 2026-11-03). Lite stays $0.014 and publishes 1K only.
      'google/nano-banana-2.1-developer/text-to-image': { usdByResolution: { '1k': 0.0175, '2k': 0.02625, '4k': 0.049 }, per: 'image' },
      'google/nano-banana-2.1-developer/edit': { usdByResolution: { '1k': 0.0175, '2k': 0.02625, '4k': 0.049 }, per: 'image' },
      'google/nano-banana-2/text-to-image-developer': { usdByResolution: { '1k': 0.028, '2k': 0.042, '4k': 0.056 }, per: 'image' },
      'google/nano-banana-2/edit-developer': { usdByResolution: { '1k': 0.028, '2k': 0.042, '4k': 0.056 }, per: 'image' },
      'google/nano-banana-2-lite/text-to-image-developer': { usd: 0.014, per: 'image' },
      'google/nano-banana-2-lite/edit-developer': { usd: 0.014, per: 'image' },
      'bytedance/seedream-v5.0-flash/text-to-image': { usd: 0.018, per: 'image' },
      'bytedance/seedream-v5.0-flash/edit': { usd: 0.018, per: 'image' },
      'microsoft/mai-image-2.6/text-to-image': { usd: 0.0792, per: 'image' },
      'microsoft/mai-image-2.6/edit': { usd: 0.0891, per: 'image' },
      // Kling Image 4.0: list. Atlas's undated 10% discount is not stored.
      'kwaivgi/kling-image-v4.0/text-to-image': { usdByResolution: { '2k': 0.063, '4k': 0.094 }, per: 'image', inputImageUsd: 0.003 },
      // GPT Image 2.6 is token-metered: the medium-quality calculator LIST
      // quote at 1024x1024 (origin $0.04847, 2026-12-15), and every edit input
      // billed at $0.032 list. Until 2026-12-15 this was the 11-21 billed quote
      // ($0.0146 + $0.0256); today's billed figure is Atlas's dated Giveback,
      // applied at call time.
      'openai/gpt-image-2.6-sunburst/text-to-image': { usd: 0.0485, per: 'image' },
      'openai/gpt-image-2.6-sunburst/edit': { usd: 0.0485, per: 'image', inputImageUsd: 0.032 },
      'openai/gpt-image-2.6-flare/text-to-image': { usd: 0.0485, per: 'image' },
      'openai/gpt-image-2.6-flare/edit': { usd: 0.0485, per: 'image', inputImageUsd: 0.032 },
      // Pinned to the 1K tier, so the $0.03 on the card is the tier charged.
      'openai/gpt-image-2.5-sunburst-developer/text-to-image': { usd: 0.03, per: 'image' },
      'openai/gpt-image-2.5-sunburst-developer/edit': { usd: 0.03, per: 'image' },
      'openai/gpt-image-2.5-flare-developer/text-to-image': { usd: 0.03, per: 'image' },
      'openai/gpt-image-2.5-flare-developer/edit': { usd: 0.03, per: 'image' },
      // The two `-sr` upscales are deliberately absent: Atlas publishes no
      // price for them, and an absent tier must not bill at the cheapest one.
      // LIST prices: the origin quote of Atlas's public calculator, 2026-12-08,
      // not its headline. The Giveback sale is applied at call time.
      'kwaivgi/kling-v4.0/text-to-video': { per: 'second', usdByResolution: { '720p': 0.2041, '1080p': 0.3055, '1080p-esr': 0.26, '2k-esr': 0.39, '4k-esr': 0.52 } },
      'kwaivgi/kling-v4.0/image-to-video': { per: 'second', usdByResolution: { '720p': 0.2041, '1080p': 0.3055, '1080p-esr': 0.26, '2k-esr': 0.39, '4k-esr': 0.52 } },
      'kwaivgi/kling-v4.0/reference-to-video': { per: 'second', usdByResolution: { '720p': 0.2041, '1080p': 0.3055, '1080p-esr': 0.26, '2k-esr': 0.39, '4k-esr': 0.52 } },
      'kwaivgi/kling-v4.0/video-edit': undefined,
      // Kling 4.0 Flash: Atlas's calculator, $0.0857 for every variant
      // (2026-12-07). The home page's $0.094 standard price is not the rate.
      'kwaivgi/kling-v4.0-flash/text-to-video': { per: 'second', usd: 0.0857 },
      'kwaivgi/kling-v4.0-flash/image-to-video': { per: 'second', usd: 0.0857 },
      'kwaivgi/kling-v4.0-flash/reference-to-video': { per: 'second', usd: 0.0857 },
      // Kling 4.5 Preview: the calculator's billed price (2026-12-15), $0.06006
      // and $0.22386 rounded up. Its 30% launch discount has no end date, so it
      // is the rate and not a window; list is $0.0858 and $0.3198.
      'kwaivgi/kling-v4.5-preview/text-to-video': { per: 'second', usdByResolution: { '480p': 0.0601, '1080p': 0.2239 } },
      'kwaivgi/kling-v4.5-preview/image-to-video': { per: 'second', usdByResolution: { '480p': 0.0601, '1080p': 0.2239 } },
      'minimax/h3-developer/text-to-video': { usdByResolution: { '480P': 0.015, '768P': 0.015 }, per: 'second' },
      'minimax/h3-developer/image-to-video': { usdByResolution: { '480P': 0.015, '768P': 0.015 }, per: 'second' },
      'minimax/h3-developer/reference-to-video': { usdByResolution: { '480P': 0.015, '768P': 0.015 }, per: 'second' },
      // Atlas quotes one starting rate per tier, so only the smallest size is
      // priced and the rest record as unknown.
      'ltx/ltx-2.3-fast/text-to-video': { usdByResolution: { '720p': 0.03 }, per: 'second' },
      'ltx/ltx-2.3-fast/image-to-video': { usdByResolution: { '720p': 0.03 }, per: 'second' },
      'ltx/ltx-2.3-pro/text-to-video': { usdByResolution: { '720p': 0.04 }, per: 'second' },
      'ltx/ltx-2.3-pro/image-to-video': { usdByResolution: { '720p': 0.04 }, per: 'second' },
      'ltx/ltx-2.5-fast/text-to-video': { usdByResolution: { '720p': 0.09 }, per: 'second' },
      'ltx/ltx-2.5-fast/image-to-video': { usdByResolution: { '720p': 0.09 }, per: 'second' },
      'ltx/ltx-2.5-pro/text-to-video': { usdByResolution: { '720p': 0.12 }, per: 'second' },
      'ltx/ltx-2.5-pro/image-to-video': { usdByResolution: { '720p': 0.12 }, per: 'second' },
      'luma/ray-3.2/text-to-video': { usdByResolution: { '540p': 0.06 }, per: 'second' },
      'luma/ray-3.2/image-to-video': { usdByResolution: { '540p': 0.06 }, per: 'second' },
      // Restyle and reframe rates live on videoEdit, not the top-level rate.
      'luma/ray-3.2/video-to-video': undefined,
      'luma/ray-3.2/reframe': undefined,
      'black-forest-labs/flux-3/edit-video': undefined,
      'luma/uni-1/text-to-image': { usd: 0.04, per: 'image' },
      'luma/uni-1/edit': { usd: 0.043, per: 'image' },
      'luma/uni-1-max/text-to-image': { usd: 0.1, per: 'image' },
      'luma/uni-1-max/edit': { usd: 0.103, per: 'image' },
      // Video edits bill the measured source (or a shorter requested output).
      // Atlas disclaims the vendor's higher Kling rates and Wan's 1.5× 1080P line.
      'kwaivgi/kling-video-o3-pro/video-edit': { usd: 0.143, per: 'second' },
      'kwaivgi/kling-video-o3-std/video-edit': { usd: 0.107, per: 'second' },
      'alibaba/wan-2.7/video-edit': { usd: 0.1, per: 'second' },
    });
  });

  it('leaves metered Comet models without a rate', () => {
    // Aleph 2 publishes a per-second rate. The rest of Comet's video catalog is
    // still metered, so a missing rate there stays unknown rather than guessed.
    const metered = PROVIDER_MODELS.comet.filter((model) => model.price === 'metered');
    expect(metered.length).toBeGreaterThan(0);
    expect(metered.every((model) => model.rate === undefined)).toBe(true);
  });

  it('shows a published price for each structured rate', () => {
    for (const models of Object.values(PROVIDER_MODELS)) {
      for (const model of models) {
        if (model.rate) expect(model.price).toMatch(/^\$\d/);
      }
    }
  });
});


describe('Atlas billing settings', () => {
  it.each([
    ['mini', '480p', 0.0565],
    ['mini', '720p', 0.121],
    ['mini', '1080p (upscaled)', 0.2175],
    ['fast', '480p', 0.135],
    ['fast', '720p', 0.2905],
  ])('prices a 5-second %s clip at %s across all input modes', (tier, size, expected) => {
    for (const mode of ['text-to-video', 'image-to-video', 'reference-to-video']) {
      const model = findModel('atlas', `bytedance/seedance-2.0-${tier}/${mode}`);
      const figure = resolveCatalogRate(model, 5, 1, { size });
      expect(figure.costUsd).toBeCloseTo(Number(expected), 6);
      expect(figure.confidence).toBe('estimated');
    }
  });

  it.each([
    ['mini', undefined], ['mini', '1440p (upscaled)'], ['mini', '4K'],
    ['fast', '1080p (upscaled)'], ['fast', '1440p (upscaled)'],
  ])('does not substitute the cheapest %s price for size %s', (tier, size) => {
    expect(resolveCatalogRate(findModel('atlas', `bytedance/seedance-2.0-${tier}/text-to-video`), 5, 1, { size }))
      .toMatchObject({ costUsd: null, confidence: 'unknown' });
  });

  it.each([
    ['ltx/ltx-2.3-fast/text-to-video', '720p', 20, 0.6],
    ['ltx/ltx-2.5-pro/image-to-video', '720p', 10, 1.2],
    ['luma/ray-3.2/text-to-video', '540p', 5, 0.3],
  ])('prices %s at its starting size', (id, size, seconds, expected) => {
    const figure = resolveCatalogRate(findModel('atlas', id), seconds, 1, { size });
    expect(figure.costUsd).toBeCloseTo(expected, 6);
    expect(figure.confidence).toBe('estimated');
  });

  it.each([
    ['ltx/ltx-2.3-fast/text-to-video', '1080p'],
    ['ltx/ltx-2.5-pro/text-to-video', '4K'],
    ['luma/ray-3.2/image-to-video', '720p'],
  ])('does not bill %s at %s from the starting rate', (id, size) => {
    expect(resolveCatalogRate(findModel('atlas', id), 5, 1, { size }))
      .toMatchObject({ costUsd: null, confidence: 'unknown' });
  });

  it.each([undefined, 0, -1, NaN, Infinity])('requires a finite positive duration (%s)', duration => {
    expect(resolveCatalogRate(findModel('atlas', 'bytedance/seedance-2.0-mini/text-to-video'), duration, 1, { size: '720p' }))
      .toMatchObject({ costUsd: null, confidence: 'unknown' });
  });

  it.each([[1, 0.036], [3, 0.042], [10, 0.063]])('includes the first of %s Seedream references', (inputImages, expected) => {
    expect(resolveCatalogRate(findModel('atlas', 'bytedance/seedream-v5.0-pro/edit'), undefined, 1, { inputImages }).costUsd)
      .toBeCloseTo(expected, 6);
  });

  it('does not multiply reference input charges by the number of outputs', () => {
    expect(resolveCatalogRate(findModel('atlas', 'bytedance/seedream-v5.0-pro/edit'), undefined, 2, { inputImages: 3 }).costUsd)
      .toBeCloseTo(0.078, 6);
  });

  it('does not silently omit an unknown reference surcharge', () => {
    expect(resolveCatalogRate(findModel('atlas', 'bytedance/seedream-v5.0-pro/edit')))
      .toMatchObject({ costUsd: null, confidence: 'unknown' });
  });

  // Every size 2.5 offers has a list rate, unlike the 2.0 tiers \u2014 including
  // the upscales, which are the whole reason they are offered.
  it.each(['text-to-video', 'image-to-video', 'reference-to-video'])(
    'prices a 5-second Seedance 2.5 %s clip at every size it offers',
    mode => {
      const model = findModel('atlas', `bytedance/seedance-2.5/${mode}`);
      const expected: Record<string, number> = {
        '480p': 0.8805, '720p': 1.9055, '1080p': 4.7165, '1440p (upscaled)': 5.574, '4K (upscaled)': 13.463,
      };
      expect(model?.sizes?.map(size => size.label)).toEqual(Object.keys(expected));
      for (const size of model?.sizes ?? []) {
        const figure = resolveCatalogRate(model, 5, 1, { size: size.label });
        expect(figure.confidence).toBe('estimated');
        expect(figure.costUsd).toBeCloseTo(expected[size.label], 8);
      }
      expect(resolveCatalogRate(model, 5, 1, { size: '1080p-esr' })).toMatchObject({ costUsd: null, confidence: 'unknown' });
    }
  );
});

describe('Runware Seedance 2.5 billing settings', () => {
  const model = findModel('runware', 'bytedance:seedance@2.5');

  // Runware publishes no preset, so the rate is found through the leading tier
  // of the label \u2014 every shape inside a tier bills the same per second.
  it.each([['480p', 0.51], ['720p', 1.15], ['1080p', 3.07]])(
    'prices a 5-second %s clip at the tier rate whatever its shape',
    (tier, expected) => {
      const sizes = (model?.sizes ?? []).filter(size => size.label.startsWith(`${tier} `));
      expect(sizes.length).toBeGreaterThan(1);
      for (const size of sizes) {
        expect(resolveCatalogRate(model, 5, 1, { size: size.label }).costUsd)
          .toBeCloseTo(Number(expected), 6);
      }
    }
  );
});

/** Every dollar amount written in a display string. */
function figuresIn(price: string): number[] {
  return [...price.matchAll(/\$(\d+(?:\.\d+)?)/g)].map(match => Number(match[1]));
}

/** Every dollar amount the arithmetic form carries, whichever shape it takes. */
function figuresOf(rate: NonNullable<ProviderModel['rate']>): number[] {
  const base = [
    ...(rate.usd !== undefined ? [rate.usd] : Object.values(rate.usdByResolution)),
    ...Object.values(rate.audioUsdByResolution ?? {}),
    // Ideogram 4.6 prices per quality; every figure in those tables is in the string too.
    ...Object.values(rate.usdByQuality ?? {}).flatMap(table => Object.values(table)),
    ...(rate.minimumUsd !== undefined ? [rate.minimumUsd] : []),
  ];
  return [
    ...base,
    ...(rate.extraInputImageUsd === undefined ? [] : [rate.extraInputImageUsd]),
    ...(rate.inputImageUsd === undefined ? [] : [rate.inputImageUsd]),
  ];
}

/**
 * `price` is copy and `rate` is arithmetic, and they are the same money written
 * twice. Atlas generates its string from its table, so those cannot drift; the
 * Runware tiers are transcribed by hand, and a figure that drifted there would
 * show one number and bill another — the failure the rate field exists to stop.
 */
describe('hand-written prices and rates agree', () => {
  const priced = Object.values(PROVIDER_MODELS).flat().filter(model => model.rate && model.price);

  it('covers the tiered Runware models this guard was written for', () => {
    expect(priced.map(model => model.id)).toEqual(expect.arrayContaining([
      'alibaba:wan@3.0', 'lightricks:ltx@2.5-fast', 'bytedance:seedance@2.0-mini', 'alibaba:wan@2.6-flash',
    ]));
  });

  it.each(priced.map(model => [model.id, model] as const))(
    '%s writes the same figures in price and rate',
    (_id, model) => {
      // LTX-2.3 Pro writes its audio-to-video row in the same string.
      const figures = [...figuresOf(model.rate!), ...(model.audioToVideoRate ? figuresOf(model.audioToVideoRate) : [])];
      expect([...new Set(figures)].sort()).toEqual([...new Set(figuresIn(model.price!))].sort());
    }
  );

  it('files every resolution tier under a key one of its own sizes produces', () => {
    // A tier no size can reach would price nothing, silently.
    for (const model of priced) {
      const table = model.rate?.usdByResolution;
      if (!table) continue;
      // A model that returns its source's own size reaches a tier by pixel count instead.
      const reachable = new Set([...(model.sizes ?? []).map(sizeRateKey), ...(model.rate?.pixelTiers ?? []).map(tier => tier.key)]);
      for (const key of Object.keys(table)) expect(reachable).toContain(key);
      for (const qualityTable of Object.values(model.rate?.usdByQuality ?? {})) {
        for (const key of Object.keys(qualityTable)) expect(reachable).toContain(key);
      }
      for (const key of Object.keys(model.audioToVideoRate?.usdByResolution ?? {})) expect(reachable).toContain(key);
    }
  });
});

describe('Runware tiers reach the same resolver as Atlas', () => {
  const seedance = findModel('runware', 'bytedance:seedance@2.0-mini');

  it('prices the report s own example: $0.081 / s at 720p over 4 seconds', () => {
    const figure = resolveCatalogRate(seedance, 4, 1, { size: '720p · 16:9' });
    expect(figure.costUsd).toBeCloseTo(0.324, 6);
    expect(figure.confidence).toBe('estimated');
  });

  it('charges the cheaper tier when the cheaper tier is chosen', () => {
    expect(resolveCatalogRate(seedance, 4, 1, { size: '480p · 16:9' }).costUsd).toBeCloseTo(0.144, 6);
  });

  it('reads the tier from the label when the vendor names no preset', () => {
    // These sizes carry width and height, not a preset; the label leads with
    // the tier the per-second price is quoted at.
    expect(sizeRateKey({ label: '480p · 16:9', width: 864, height: 496 })).toBe('480p');
    expect(sizeRateKey({ label: '1080p (upscaled)', preset: '1080p-SR' })).toBe('1080p-SR');
  });

  it('prices Veo 3.1 Lite silent and with audio at the published per-second rates', () => {
    // https://runware.ai/docs/models/google-veo-3-1-lite — 720p is $0.03/s
    // silent and $0.05/s with audio; 1080p is $0.05/s silent and $0.08/s
    // with audio.
    const lite = findModel('runware', 'google:veo@3.1-lite');
    expect(resolveCatalogRate(lite, 4, 1, { size: '720p · 16:9', audio: false }).costUsd).toBeCloseTo(0.12, 6);
    expect(resolveCatalogRate(lite, 8, 1, { size: '720p · 16:9', audio: false }).costUsd).toBeCloseTo(0.24, 6);
    expect(resolveCatalogRate(lite, 8, 1, { size: '720p · 9:16', audio: true }).costUsd).toBeCloseTo(0.4, 6);
    expect(resolveCatalogRate(lite, 6, 1, { size: '1080p · 16:9', audio: true }).costUsd).toBeCloseTo(0.48, 6);
    expect(resolveCatalogRate(lite, 4, 1, { size: '1080p · 9:16', audio: false }).costUsd).toBeCloseTo(0.2, 6);
    expect(resolveCatalogRate(lite, 6, 1, { size: '1080p · 16:9', audio: false }).costUsd).toBeCloseTo(0.3, 6);
    expect(resolveCatalogRate(lite, 8, 1, { size: '4k · 16:9' })).toMatchObject({ costUsd: null, confidence: 'unknown' });
  });

  it('leaves a size the vendor never priced unpriced, rather than guessing', () => {
    // LTX sells 2K and 4K while quoting only 720p and 1080p.
    const ltx = findModel('runware', 'lightricks:ltx@2.5-fast');
    expect(resolveCatalogRate(ltx, 4, 1, { size: '720p · 16:9' }).costUsd).toBeCloseTo(0.36, 6);
    expect(resolveCatalogRate(ltx, 4, 1, { size: '4K · 16:9' })).toMatchObject({ costUsd: null, confidence: 'unknown' });
    expect(resolveCatalogRate(seedance, 4, 1)).toMatchObject({ costUsd: null, confidence: 'unknown' });
  });
});


describe('Atlas Kling 4 calculator estimates', () => {
  it.each(['text-to-video', 'image-to-video', 'reference-to-video'])('prices %s using the quoted native tiers', (mode) => {
    const model = findModel('atlas', `kwaivgi/kling-v4.0/${mode}`);
    expect(resolveCatalogRate(model, 5, 1, { size: '720p' }).costUsd).toBeCloseTo(1.0205, 8);
    expect(resolveCatalogRate(model, 10, 1, { size: '1080p' }).costUsd).toBeCloseTo(3.055, 8);
    expect(resolveCatalogRate(model, 5, 1, { size: '4k' }).confidence).toBe('unknown');
    expect(resolveCatalogRate(model, 5, 1, { size: '4K' }).confidence).toBe('unknown');
    expect(resolveCatalogRate(model, 5).confidence).toBe('unknown');
  });

  it('prices the verified upscale tiers by their preset, not a guessed 4K', () => {
    const model = findModel('atlas', 'kwaivgi/kling-v4.0/text-to-video');
    expect(resolveCatalogRate(model, 5, 1, { size: '4K upscale' }).costUsd).toBeCloseTo(2.6, 8);
    expect(resolveCatalogRate(model, 5, 1, { size: '2K upscale' }).costUsd).toBeCloseTo(1.95, 8);
    expect(resolveCatalogRate(model, 5, 1, { size: '1080p upscale' }).costUsd).toBeCloseTo(1.3, 8);
  });

  it('does not treat an edit as an output-only generation price', () => {
    expect(resolveCatalogRate(findModel('atlas', 'kwaivgi/kling-v4.0/video-edit'), 5, 1, { inputMode: 'edit', size: '720p' }))
      .toMatchObject({ costUsd: null, confidence: 'unknown' });
    expect(resolveCatalogRate(findModel('atlas', 'kwaivgi/kling-v4.0/video-edit'), 5, 1, { inputMode: 'edit', size: '4K upscale' }))
      .toMatchObject({ costUsd: null, confidence: 'unknown' });
  });
});

describe('Atlas models added 2026-11-03', () => {
  it('prices Nano Banana developer tiers from the selected size', () => {
    const full = findModel('atlas', 'google/nano-banana-2.1-developer/text-to-image');
    expect(resolveCatalogRate(full, undefined, 1, { size: '1K' }).costUsd).toBeCloseTo(0.0175, 8);
    expect(resolveCatalogRate(full, undefined, 1, { size: '2K' }).costUsd).toBeCloseTo(0.02625, 8);
    expect(resolveCatalogRate(full, undefined, 1, { size: '4K' }).costUsd).toBeCloseTo(0.049, 8);
    const previous = findModel('atlas', 'google/nano-banana-2/text-to-image-developer');
    expect(resolveCatalogRate(previous, undefined, 1, { size: '4K' }).costUsd).toBeCloseTo(0.056, 8);
    expect(resolveCatalogRate(findModel('atlas', 'google/nano-banana-2-lite/text-to-image-developer'), undefined, 1).costUsd).toBeCloseTo(0.014, 8);
  });

  it('prices the new image models at the calculator figure', () => {
    expect(resolveCatalogRate(findModel('atlas', 'bytedance/seedream-v5.0-flash/text-to-image'), undefined, 1).costUsd).toBeCloseTo(0.018, 8);
    expect(resolveCatalogRate(findModel('atlas', 'bytedance/seedream-v5.0-flash/edit'), undefined, 1, { inputMode: 'image', inputImages: 3 }).costUsd).toBeCloseTo(0.018, 8);
    expect(resolveCatalogRate(findModel('atlas', 'microsoft/mai-image-2.6/text-to-image'), undefined, 1).costUsd).toBeCloseTo(0.0792, 8);
    expect(resolveCatalogRate(findModel('atlas', 'microsoft/mai-image-2.6/edit'), undefined, 1).costUsd).toBeCloseTo(0.0891, 8);
    expect(resolveCatalogRate(findModel('atlas', 'openai/gpt-image-2.5-sunburst-developer/text-to-image'), undefined, 1).costUsd).toBeCloseTo(0.03, 8);
  });

  it('prices Luma restyle from the generated length and reframe from the source length', () => {
    const restyle = findModel('atlas', 'luma/ray-3.2/video-to-video');
    expect(resolveCatalogRate(restyle, 10, 1, { inputMode: 'edit', size: '720p' }).costUsd).toBeCloseTo(2.376, 8);
    expect(resolveCatalogRate(restyle, 5, 1, { inputMode: 'edit', size: '1080p' }).costUsd).toBeCloseTo(2.376, 8);
    const reframe = findModel('atlas', 'luma/ray-3.2/reframe');
    expect(resolveCatalogRate(reframe, 5.366667, 1, { inputMode: 'edit', size: '540p' }).costUsd).toBeCloseTo(0.3542, 4);
    expect(resolveCatalogRate(reframe, 5.366667, 1, { inputMode: 'edit', size: '1080p' }).costUsd).toBeCloseTo(2.1252, 4);
    expect(resolveCatalogRate(findModel('atlas', 'black-forest-labs/flux-3/edit-video'), 5.366667, 1, { inputMode: 'edit' }).costUsd).toBeCloseTo(0.1771, 4);
  });
});
