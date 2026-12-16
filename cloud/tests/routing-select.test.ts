import { describe, expect, it } from 'vitest';
import { findModelDescriptor, type AgentProvider, type ModeDescriptor } from '../../lib/account/model-schema';
import { buildAccountSpendEntry } from '../../lib/spend/account';
import { estimateCloudJob, routePrice } from '../../lib/spend/estimate';
import { isRetryableFailure } from '../../lib/providers/retryable-failure';
import { RouteError } from '../../lib/providers/route-error';
import { familyKey, findFamily, routesForMode } from '../src/mcp/routing/families';
import { fallbackReason } from '../src/mcp/routing/fallback';
import { reliabilityOf } from '../src/mcp/routing/reliability';
import { chooseFallback, choosePrimary, FALLBACK_PRICE_CEILING, rankRoutes, type RouteOption } from '../src/mcp/routing/select';
import { readSpec, routingSpec, translateSpec } from '../src/mcp/routing/settings';

const SALE = Date.parse('2026-12-16T12:00:00Z');
const AFTER_SALE = Date.parse('2027-01-02T00:00:00Z');

function route(provider: AgentProvider, usd: number | null, patch: Partial<RouteOption> = {}): RouteOption {
  return {
    provider, modelId: `${provider}-model`, label: 'Model',
    price: { usd, basis: usd === null ? 'unknown' : 'estimate' }, budget: { costUsd: usd, confidence: usd === null ? 'unknown' : 'estimated' },
    reliability: reliabilityOf(provider, new Map()), ...patch,
  };
}
const degraded = (provider: AgentProvider) => reliabilityOf(provider, new Map([[provider, { jobs: 3, failures: 2 }]]));
const mode = (provider: AgentProvider, modelId: string, mediaType: 'image' | 'video', inputMode: string): ModeDescriptor =>
  findModelDescriptor(provider, modelId, mediaType)!.modes.find(candidate => candidate.mode === inputMode)!;

describe('model families', () => {
  it('groups one model across providers by its catalog label, edit entries included', () => {
    expect(familyKey('Nano Banana 3 Edit')).toBe('nano-banana-3');
    expect(familyKey('FLUX.1 [schnell]')).toBe('flux-1-schnell');
    const family = findFamily('google/nano-banana-3/text-to-image', 'image', ['atlas', 'comet', 'fal', 'gemini', 'kie', 'runware'])!;
    expect(family.family).toBe('nano-banana-3');
    expect(new Set(family.routes.map(model => model.provider))).toEqual(new Set(['atlas', 'comet', 'fal', 'gemini', 'kie', 'runware']));
    // Atlas sells image-to-image as its own "Edit" model: that is its image route.
    expect(routesForMode(family.routes, 'image').find(model => model.provider === 'atlas')?.modelId).toBe('google/nano-banana-3/edit');
  });

  it('keeps differently named models apart rather than guessing they are the same', () => {
    expect(new Set(findFamily('kling-4-0-flash', 'video', ['atlas', 'runware'])!.routes.map(model => model.provider))).toEqual(new Set(['atlas']));
  });
});

describe('settings across vocabularies', () => {
  it('reads "720p · 16:9" as a resolution and a ratio, and writes it back per route', () => {
    const spec = readSpec({ size: '720p · 16:9', durationSeconds: 6 });
    expect(spec).toMatchObject({ resolution: '720p', aspect: '16:9', durationSeconds: 6 });
    const atlas = translateSpec(spec, mode('atlas', 'ltx/ltx-2.3-pro/text-to-video', 'video', 'text'));
    expect(atlas).toMatchObject({ ok: true, values: { aspectRatio: '16:9', size: '720p', durationSeconds: 6 } });
    const runware = translateSpec(readSpec({ aspectRatio: '9:16', size: '1080p', durationSeconds: 8 }), mode('runware', 'lightricks:ltx@2.3-pro', 'video', 'text'));
    expect(runware).toMatchObject({ ok: true, values: { size: '1080p · 9:16', durationSeconds: 8 } });
  });

  it('matches fal\'s "4s" durations and its own key names', () => {
    const fal = translateSpec(readSpec({ durationSeconds: 6, aspectRatio: '9:16', resolution: '1080p' }), mode('fal', 'veo-3-1-fast', 'video', 'text'));
    expect(fal).toMatchObject({ ok: true, values: { duration: '6s', aspect_ratio: '9:16', resolution: '1080p' } });
  });

  it('refuses a route that cannot express a setting instead of dropping it', () => {
    expect(translateSpec(readSpec({ durationSeconds: 7 }), mode('comet', 'seedance-2-5', 'video', 'text'))).toMatchObject({ ok: false, field: 'durationSeconds' });
    expect(translateSpec(readSpec({ background: 'transparent' }), mode('comet', 'gemini-nano-banana-3', 'image', 'text'))).toMatchObject({ ok: false, field: 'background' });
    expect(translateSpec(readSpec({ thinking_level: 'high' }), mode('atlas', 'google/nano-banana-3/text-to-image', 'image', 'text'))).toMatchObject({ ok: false, field: 'thinking_level' });
    expect(translateSpec(readSpec({ thinking_level: 'high' }), mode('fal', 'nano-banana-3', 'image', 'text'))).toMatchObject({ ok: true, values: { thinking_level: 'high' } });
  });

  it('prices every route for the anchor\'s output size and length, but not its provider-only knobs', () => {
    const anchorDefaults = readSpec({ resolution: '1K', thinking_level: 'minimal', aspect_ratio: 'auto' });
    expect(routingSpec(readSpec({}), anchorDefaults)).toEqual({ resolution: '1K', extras: {} });
  });
});

describe('route prices', () => {
  const nb3 = (provider: AgentProvider, modelId: string, values: Record<string, string>) =>
    ({ provider, modelId, mediaType: 'image' as const, inputMode: 'text' as const, prompt: 'p', values, referenceIds: [] });

  it('uses the ledger estimate, then the published list price, and follows a sale window', () => {
    const atlas = nb3('atlas', 'google/nano-banana-3/text-to-image', { resolution: '1K' });
    expect(routePrice(atlas, SALE)).toMatchObject({ usd: 0.0245, basis: 'estimate' });
    expect(routePrice(atlas, AFTER_SALE)).toMatchObject({ usd: 0.049, basis: 'estimate' });
    // Kie and Runware report nothing the ledger can book in advance: ranked on list price, booked as unknown.
    expect(routePrice(nb3('kie', 'nano-banana-3', { resolution: '2K' }), SALE)).toMatchObject({ usd: 0.03, basis: 'list', budget: { costUsd: null } });
    expect(routePrice(nb3('runware', 'google:gemini-nano-banana@3', { resolution: '1K' }), SALE)).toMatchObject({ usd: 0.0336, basis: 'list', budget: { costUsd: null } });
  });

  it('leaves the ledger\'s Runware figure waiting for the provider', () => {
    const request = nb3('runware', 'google:gemini-nano-banana@3', { resolution: '1K' });
    expect(estimateCloudJob(request, SALE).costUsd).toBeNull();
    expect(buildAccountSpendEntry({ jobId: 'j', request, result: { sources: [{}] }, at: SALE })).toMatchObject({ costUsd: null, confidence: 'unknown' });
    expect(buildAccountSpendEntry({ jobId: 'j', request, result: { sources: [{}], cost: 0.04 }, at: SALE })).toMatchObject({ costUsd: 0.04, confidence: 'exact' });
  });
});

describe('choosing routes', () => {
  it('ranks cheapest first, unpriced last, then by reliability', () => {
    const ranked = rankRoutes([route('comet', 0.03), route('kie', null), route('atlas', 0.02), route('fal', 0.03), route('gemini', 0.05, { excluded: { code: 'x', message: 'x' } })]);
    expect(ranked.map(option => option.provider)).toEqual(['atlas', 'fal', 'comet', 'kie']);
  });

  it('passes over a degraded cheapest route only for a healthy one within the ceiling', () => {
    const cheap = route('atlas', 0.02, { reliability: degraded('atlas') });
    expect(choosePrimary([cheap, route('comet', 0.029)]).route.provider).toBe('comet');
    expect(choosePrimary([cheap, route('comet', 0.031)]).route.provider).toBe('atlas');
  });

  it('falls back only within the price ceiling', () => {
    expect(FALLBACK_PRICE_CEILING).toBe(1.5);
    const primary = route('atlas', 1);
    expect(chooseFallback([primary, route('comet', 1.5)], primary).route?.provider).toBe('comet');
    const tooDear = chooseFallback([primary, route('comet', 1.51)], primary);
    expect(tooDear.route).toBeNull();
    expect(tooDear.reason).toMatch(/more than 1.5×/);
    // "A step more expensive": the next route up the ranked list, not the dearest that fits.
    expect(chooseFallback(rankRoutes([primary, route('comet', 1.2), route('gemini', 1.1)]), primary).route?.provider).toBe('gemini');
  });

  it('never falls back to a less reliable or degraded route, or without a price to hold it to', () => {
    const fal = route('fal', 1);
    expect(chooseFallback([fal, route('atlas', 0.9)], fal)).toMatchObject({ route: null, reason: expect.stringMatching(/less reliable/) });
    const atlas = route('atlas', 1);
    expect(chooseFallback([atlas, route('comet', 1.1, { reliability: degraded('comet') })], atlas).route).toBeNull();
    const unpriced = route('runware', null);
    expect(chooseFallback([unpriced, route('atlas', 0.5)], unpriced)).toMatchObject({ route: null, maxPriceUsd: null });
  });
});

describe('which failures fall back', () => {
  it('only a provider that never reached a decision, and never a content filter', () => {
    for (const status of [0, 408, 429, 500, 502, 503, 504]) expect(isRetryableFailure(new RouteError('busy', status))).toBe(true);
    for (const status of [400, 401, 402, 403, 404, 422]) expect(isRetryableFailure(new RouteError('no', status))).toBe(false);
    expect(isRetryableFailure(new RouteError('The prompt violates our content policy', 500))).toBe(false);
    expect(isRetryableFailure(new TypeError('fetch failed'))).toBe(true);
    expect(isRetryableFailure(new Error('Connection unavailable'))).toBe(false);
    expect(fallbackReason(new RouteError('x', 429))).toBe('rate_limited');
    expect(fallbackReason(new RouteError('x', 503))).toBe('provider_error');
    expect(fallbackReason(new TypeError('x'))).toBe('unreachable');
  });
});
