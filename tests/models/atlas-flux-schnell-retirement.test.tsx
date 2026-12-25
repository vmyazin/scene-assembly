// tests/models/atlas-flux-schnell-retirement.test.tsx
//
// Atlas Cloud removes FLUX.1 [schnell] at 2026-12-30T08:00:00Z (its email of
// 2026-12-25), naming Z-Image Turbo as the replacement. Every check here pins
// the clock either side of that instant, so none depends on when it runs.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import GenerationInterface from '@/components/GenerationInterface';
import { POST } from '@/app/api/generate/route';
import { describeModels } from '@/lib/account/model-schema';
import { jobModelLabel } from '@/lib/account/job-label';
import { modelFileCode } from '@/lib/model-file-code';
import { applyProviderModeration, moderationCapability } from '@/lib/moderation/capabilities';
import { hideRetiredModels, retirementBadge } from '@/lib/models/retired';
import { atlasCreateImage } from '@/lib/providers/atlas';
import {
  DEFAULT_MODELS,
  PROVIDER_MODELS,
  defaultModel,
  findModel,
  modelsFor,
  resolveModel,
  retiredModelMessage,
  retirementSuccessor,
} from '@/lib/providers/catalog';
import { resultModelLabel } from '@/lib/results/reuse-run';
import { buildAccountSpendEntry } from '@/lib/spend/account';
import { estimateCloudJob } from '@/lib/spend/estimate';
import type { CloudJobRequest } from '@/lib/account/contracts';
import { useAppStore } from '@/store/useAppStore';
import { useDraftStore } from '@/store/useDraftStore';
import { FEATURES } from '@/types';

vi.mock('@/lib/fal/browser', () => ({
  cancelFalJob: vi.fn(),
  estimateFalJobCost: vi.fn().mockResolvedValue({ costUsd: null }),
  runFalImage: vi.fn(),
}));
vi.mock('@/lib/micro-ai/browser', () => ({
  requestPromptSlug: vi.fn().mockResolvedValue(null),
  requestExamplePrompt: vi.fn().mockResolvedValue('An unused example prompt'),
}));

const FLUX = 'black-forest-labs/flux-schnell';
const TURBO = 'z-image/turbo';
const REMOVED_AT = Date.parse('2026-12-30T08:00:00Z');
const JUST_BEFORE = Date.parse('2026-12-30T07:59:59.999Z');
const WAN_26_FLASH = 'alibaba:wan@2.6-flash';
const WAN_REMOVED_AT = Date.parse('2027-02-28T16:00:00Z');

/** Moves only `Date`, so React, timers and testing-library keep real time. */
function at(instant: number) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(instant);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the catalog entries', () => {
  it('dates FLUX.1 [schnell]’s removal to Atlas’s instant, names Z-Image Turbo, and keeps it runnable', () => {
    const flux = findModel('atlas', FLUX)!;
    expect(flux.retirement).toEqual({ at: REMOVED_AT, label: 'Dec 30', replacedBy: TURBO });
    // 12:00 AM PT on Dec 30 is 08:00 UTC (PST, UTC−8).
    expect(REMOVED_AT).toBe(Date.parse('2026-12-30T00:00:00-08:00'));
    expect(flux.deprecated).toBeUndefined();
    expect(flux.rate).toEqual({ usd: 0.003, per: 'image' });
    expect(flux.modes).toEqual(['text', 'image']);
  });

  it('prices Z-Image Turbo at Atlas’s $0.015 and lists it as text only, the way its schema reads', () => {
    const turbo = findModel('atlas', TURBO)!;
    expect(turbo.rate).toEqual({ usd: 0.015, per: 'image' });
    expect(turbo.price).toBe('$0.015 / image');
    expect(turbo.modes).toEqual(['text']);
    expect(turbo.maxInputImages).toBeUndefined();
    expect(turbo.retirement).toBeUndefined();
  });

  it('leaves FLUX schnell elsewhere alone: only Atlas’s entry retires', () => {
    const dated = Object.entries(PROVIDER_MODELS).flatMap(([provider, models]) =>
      models.filter((model) => model.retirement).map((model) => `${provider}:${model.id}`));
    expect(dated.sort()).toEqual([`atlas:${FLUX}`, `runware:${WAN_26_FLASH}`]);
  });
});

describe('the picker list and badge', () => {
  const list = modelsFor('atlas', 'image');
  const ids = (selected: string | undefined, instant: number) => hideRetiredModels(list, selected, instant).map((model) => model.id);

  it('lists FLUX.1 [schnell] with “Retiring Dec 30” just before the instant', () => {
    expect(ids(undefined, JUST_BEFORE)).toContain(FLUX);
    const badge = retirementBadge(findModel('atlas', FLUX)!, 'Z-Image Turbo', JUST_BEFORE);
    expect(badge).toEqual({
      label: 'Retiring Dec 30',
      title: 'The vendor removes this model on Dec 30. Use Z-Image Turbo instead. It still runs until then.',
    });
  });

  it('hides it at the instant, with no badge, unless it is the row selected', () => {
    expect(ids(undefined, REMOVED_AT)).not.toContain(FLUX);
    expect(ids(TURBO, REMOVED_AT)).not.toContain(FLUX);
    expect(retirementBadge(findModel('atlas', FLUX)!, 'Z-Image Turbo', REMOVED_AT)).toBeNull();
  });
});

describe('the default, resolved when it is asked for', () => {
  it('is FLUX.1 [schnell] until the instant and Z-Image Turbo from it', () => {
    expect(defaultModel('atlas', 'image', JUST_BEFORE)).toBe(FLUX);
    expect(defaultModel('atlas', 'image', REMOVED_AT)).toBe(TURBO);
    expect(resolveModel('atlas', 'image', undefined, JUST_BEFORE)).toBe(FLUX);
    expect(resolveModel('atlas', 'image', undefined, REMOVED_AT)).toBe(TURBO);
    // The listed table is not rewritten; nothing captured at import changes.
    expect(DEFAULT_MODELS.atlas.image).toBe(FLUX);
  });

  it('reads the real clock when no instant is passed', () => {
    at(JUST_BEFORE);
    expect(defaultModel('atlas', 'image')).toBe(FLUX);
    vi.setSystemTime(REMOVED_AT);
    expect(defaultModel('atlas', 'image')).toBe(TURBO);
    expect(resolveModel('atlas', 'image', 'not-a-model')).toBe(TURBO);
  });

  it('moves no other default', () => {
    for (const provider of ['runware', 'comet', 'piapi'] as const) {
      for (const kind of ['image', 'video'] as const) {
        expect(defaultModel(provider, kind, REMOVED_AT)).toBe(DEFAULT_MODELS[provider][kind]);
      }
    }
    expect(defaultModel('atlas', 'video', REMOVED_AT)).toBe(DEFAULT_MODELS.atlas.video);
  });
});

describe('a stored selection', () => {
  it('keeps FLUX.1 [schnell] before the instant and becomes Z-Image Turbo at it', () => {
    expect(resolveModel('atlas', 'image', FLUX, JUST_BEFORE)).toBe(FLUX);
    expect(resolveModel('atlas', 'image', FLUX, REMOVED_AT)).toBe(TURBO);
    expect(retirementSuccessor('atlas', FLUX, JUST_BEFORE)).toBeUndefined();
    expect(retirementSuccessor('atlas', FLUX, REMOVED_AT)?.id).toBe(TURBO);
  });

  it('never hands over across a provider or a medium', () => {
    // FLUX schnell is not on another catalog's retirement; Atlas's id means nothing to Runware.
    expect(resolveModel('runware', 'image', FLUX, REMOVED_AT)).toBe(DEFAULT_MODELS.runware.image);
    expect(resolveModel('atlas', 'video', FLUX, REMOVED_AT)).toBe(DEFAULT_MODELS.atlas.video);
    for (const [provider, models] of Object.entries(PROVIDER_MODELS) as [keyof typeof PROVIDER_MODELS, typeof PROVIDER_MODELS.atlas][]) {
      for (const model of models) {
        if (!model.retirement) continue;
        const successor = retirementSuccessor(provider, model.id, model.retirement.at);
        if (!successor) continue;
        expect(findModel(provider, successor.id)).toBe(successor);
        expect(successor.kind).toBe(model.kind);
      }
    }
  });

  it('leaves Runware Wan 2.6 Flash as it was: its successor is reference-only, so it is not a hand-over', () => {
    expect(retirementSuccessor('runware', WAN_26_FLASH, WAN_REMOVED_AT)).toBeUndefined();
    expect(resolveModel('runware', 'video', WAN_26_FLASH, WAN_REMOVED_AT + 1)).toBe(WAN_26_FLASH);
    expect(defaultModel('runware', 'video', WAN_REMOVED_AT + 1)).toBe(DEFAULT_MODELS.runware.video);
  });
});

describe('history keeps the model that made it', () => {
  it('names and files past FLUX.1 [schnell] results as FLUX.1 [schnell] after the instant', () => {
    at(REMOVED_AT + 86_400_000);
    expect(jobModelLabel('atlas', FLUX)).toBe('FLUX.1 [schnell]');
    expect(resultModelLabel({ provider: 'atlas', modelId: FLUX, mediaType: 'image' })).toBe('FLUX.1 [schnell]');
    expect(modelFileCode('atlas', FLUX)).toBe('flux-1-schnell');
    expect(findModel('atlas', FLUX)?.label).toBe('FLUX.1 [schnell]');
  });

  it('settles a FLUX.1 [schnell] job finishing after the instant at its own $0.003, not Z-Image Turbo’s rate', () => {
    at(REMOVED_AT + 60_000);
    const request: CloudJobRequest = { provider: 'atlas', modelId: FLUX, mediaType: 'image', inputMode: 'text', prompt: 'p', values: {}, referenceIds: [] };
    const entry = buildAccountSpendEntry({ jobId: 'late-flux', request, result: { sources: [{}] }, at: REMOVED_AT + 60_000 });
    expect(entry).toMatchObject({ modelId: FLUX, confidence: 'estimated' });
    expect(entry?.costUsd).toBeCloseTo(0.003);
  });
});

describe('prices', () => {
  it('estimates a Z-Image Turbo run at $0.015', () => {
    const request: CloudJobRequest = { provider: 'atlas', modelId: TURBO, mediaType: 'image', inputMode: 'text', prompt: 'p', values: {}, referenceIds: [] };
    expect(estimateCloudJob(request, REMOVED_AT).costUsd).toBeCloseTo(0.015);
    expect(describeModels(['atlas'], REMOVED_AT).find((model) => model.modelId === TURBO)?.price).toBe('$0.015 / image');
  });
});

describe('the Atlas request for Z-Image Turbo', () => {
  function captureFetch() {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: { id: 'pred-1' } }) });
    vi.stubGlobal('fetch', fetchMock);
    return () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body as string);
  }

  it('sends only the fields its schema names: no image, no num_images, no safety switch', async () => {
    const body = captureFetch();
    await atlasCreateImage({ apiKey: 'faux', model: TURBO, prompt: 'a kite', aspectRatio: '9:16', resolution: '2K', images: ['data:image/png;base64,AAAA'], moderation: 'relaxed' });
    expect(body()).toEqual({ model: TURBO, prompt: 'a kite', size: '768*1344' });
  });

  it('lands every ratio a FLUX.1 [schnell] draft could carry inside Z-Image Turbo’s 512–2048 range', async () => {
    const body = captureFetch();
    for (const ratio of ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '5:4', undefined]) {
      await atlasCreateImage({ apiKey: 'faux', model: FLUX, prompt: 'x', aspectRatio: ratio });
      const flux = body().size;
      await atlasCreateImage({ apiKey: 'faux', model: TURBO, prompt: 'x', aspectRatio: ratio });
      const turbo = body().size as string;
      expect(turbo).toBe(flux);
      for (const side of turbo.split('*').map(Number)) {
        expect(side).toBeGreaterThanOrEqual(512);
        expect(side).toBeLessThanOrEqual(2048);
      }
    }
  });

  it('still sends FLUX.1 [schnell] its own image, count and Relaxed switch until it goes', async () => {
    const body = captureFetch();
    await atlasCreateImage({ apiKey: 'faux', model: FLUX, prompt: 'a kite', images: ['data:image/png;base64,AAAA'] });
    expect(body()).toMatchObject({ model: FLUX, num_images: 1, image: 'data:image/png;base64,AAAA' });
    await atlasCreateImage({ apiKey: 'faux', model: FLUX, prompt: 'a kite', moderation: 'relaxed' });
    expect(body()).toMatchObject({ enable_safety_checker: false });
  });
});

describe('the Relaxed filter after the hand-over', () => {
  it('is not offered on Z-Image Turbo, so a stored Relaxed choice runs as Standard', () => {
    expect(moderationCapability({ provider: 'atlas', modelId: FLUX }).relaxable).toBe(true);
    const resolved = resolveModel('atlas', 'image', FLUX, REMOVED_AT);
    expect(moderationCapability({ provider: 'atlas', modelId: resolved }).relaxable).toBe(false);
    expect(applyProviderModeration({ model: resolved, prompt: 'p' }, { provider: 'atlas', modelId: resolved, level: 'relaxed', hasReferences: false }))
      .toEqual({ model: resolved, prompt: 'p' });
  });
});

describe('the browser route', () => {
  const imagePng = 'data:image/png;base64,iVBORw0KGgo=';
  const post = (body: Record<string, unknown>) => POST(new Request('http://localhost/api/generate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ engine: 'atlas', apiKey: 'faux-atlas-key', prompt: 'a kite', config: { aspectRatio: '1:1' }, ...body }),
  }) as never);

  it('refuses a retired FLUX.1 [schnell] run that carries a reference, rather than dropping it on Z-Image Turbo', async () => {
    at(REMOVED_AT);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const response = await post({ model: FLUX, images: [imagePng] });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/FLUX\.1 \[schnell\] has been retired, and Z-Image Turbo makes images from text only/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs a retired FLUX.1 [schnell] text run on Z-Image Turbo, and FLUX.1 [schnell] itself just before', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: { id: 'pred-1' } }) })
      .mockRejectedValue(new Error('stop after submit'));
    vi.stubGlobal('fetch', fetchMock);
    at(REMOVED_AT);
    await post({ model: FLUX });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ model: TURBO, prompt: 'a kite', size: '1024*1024' });

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: { id: 'pred-2' } }) }).mockRejectedValue(new Error('stop after submit'));
    vi.setSystemTime(JUST_BEFORE);
    await post({ model: FLUX, images: [imagePng] });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject({ model: FLUX, image: imagePng, num_images: 1 });
  });
});

describe('the image picker', () => {
  const textToImage = FEATURES.find((feature) => feature.id === 'text-to-image')!;
  const imageEditing = FEATURES.find((feature) => feature.id === 'image-editing')!;

  beforeEach(() => {
    useDraftStore.getState().reset();
    useAppStore.setState({ engine: 'atlas', atlasApiKey: 'faux-atlas-key', atlasImageModel: FLUX });
    // Nothing here may reach a provider; a stray call fails loudly instead.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network in this test')));
  });

  function renderPicker(feature = textToImage) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <GenerationInterface feature={feature} apiKey="" onBack={() => undefined} onOpenConnections={() => undefined} />
      </QueryClientProvider>
    );
  }

  it('shows “Retiring Dec 30” on FLUX.1 [schnell], selected and default, just before the instant', () => {
    at(JUST_BEFORE);
    renderPicker();
    const list = screen.getByRole('listbox', { name: 'Model' });
    const flux = within(list).getByRole('option', { name: 'FLUX.1 [schnell]' });
    expect(flux).toHaveAttribute('aria-selected', 'true');
    const tag = flux.querySelector('.model-listbox-tag[data-tone="warn"]');
    expect(tag?.textContent).toBe('Retiring Dec 30');
    expect(tag).toHaveAttribute('title', expect.stringContaining('Use Z-Image Turbo instead'));
    expect(flux.textContent).toContain('Default');
    // The sentence is in the row's description, since the tag is aria-hidden.
    expect(document.getElementById(flux.getAttribute('aria-describedby')!)?.textContent).toMatch(/Use Z-Image Turbo instead/);
    expect(flux).toHaveAccessibleName('FLUX.1 [schnell]');
    expect(within(list).getByRole('option', { name: 'Z-Image Turbo' }).querySelector('.model-listbox-tag[data-tone="warn"]')).toBeNull();
    expect(screen.queryByText(/was retired by the vendor/)).toBeNull();
  });

  it('hides FLUX.1 [schnell] at the instant and runs Z-Image Turbo, the new default, at $0.015', () => {
    at(REMOVED_AT);
    renderPicker();
    const list = screen.getByRole('listbox', { name: 'Model' });
    expect(within(list).queryByRole('option', { name: 'FLUX.1 [schnell]' })).toBeNull();
    const turbo = within(list).getByRole('option', { name: 'Z-Image Turbo' });
    expect(turbo).toHaveAttribute('aria-selected', 'true');
    expect(turbo.textContent).toContain('Default');
    expect(screen.getByText('$0.015 / image · Z-Image Turbo')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('FLUX.1 [schnell] was retired by the vendor on Dec 30, so Z-Image Turbo runs in its place.');
  });

  it('refuses to send a stored FLUX.1 [schnell] edit’s reference to Z-Image Turbo, before any request', async () => {
    at(REMOVED_AT);
    useDraftStore.setState({ references: [{ id: 'ref-1', file: new File(['x'], 'source.png', { type: 'image/png' }), previewUrl: 'blob:source', width: 1024, height: 1024 }] });
    renderPicker(imageEditing);
    await waitFor(() => expect(screen.getByAltText('Upload 1')).toBeTruthy());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Make it night' } });
    fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
    expect(await screen.findByText(/FLUX\.1 \[schnell\] has been retired, and Z-Image Turbo makes images from text only/)).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/api/generate'))).toBe(false);
  });
});

describe('the refusal message', () => {
  it('is null before the instant and names the successor after it', () => {
    expect(retiredModelMessage('atlas', FLUX, JUST_BEFORE)).toBeNull();
    expect(retiredModelMessage('atlas', FLUX, REMOVED_AT)).toBe('FLUX.1 [schnell] was retired by the vendor on Dec 30. Use Z-Image Turbo (z-image/turbo) instead.');
    expect(retiredModelMessage('atlas', TURBO, REMOVED_AT)).toBeNull();
  });
});
