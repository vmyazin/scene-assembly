import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ResultMatch, { matchLabel } from '@/components/characters/ResultMatch';
import type { CloudAsset } from '@/lib/account/contracts';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { configureResultScoring, type ResultScoringDeps } from '@/lib/characters/result-match';
import type { PixelImage } from '@/lib/characters/scorer/types';
import { ADMIT_AT, DRIFT_BELOW, matchDisplayScore } from '@/lib/characters/thresholds';
import type { ResultCast, ResultMatch as Match } from '@/lib/characters/types';
import { createMemoryGalleryStorage } from '@/lib/gallery/memory-storage';
import { useAccountStore } from '@/store/useAccountStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';
import { configureGalleryStorage, useGalleryStore } from '@/store/useGalleryStore';
import { useRerollStore } from '@/store/useRerollStore';

import { character, view } from './fixtures';
import { createFakeScorer, embeddingOf, frame } from './scorer/fake-scorer';

const MARA = 1;
const CAST: ResultCast = { prompt: '@Mara walks.', members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master'] }] };
const scored = (cosine: number, extra: Partial<Extract<Match, { status: 'scored' }>> = {}): Match =>
  ({ characterId: 'mara', status: 'scored', scorer: 's@1', cosine, min: cosine, framesWithFace: 1, framesSampled: 1, scoredBy: 'browser', scoredAt: 1, ...extra });

describe('matchLabel', () => {
  const mara = { name: 'Mara' };

  it('shows the 0 to 100 number, not the raw cosine', () => {
    expect(matchLabel(mara, scored(0.8)).text).toBe(`Mara: match ${matchDisplayScore(0.8)}`);
    expect(matchLabel(mara, scored(0.8)).band).toBe('holds');
  });

  it('says "check" before it says "drifted"', () => {
    const amber = matchLabel(mara, scored((DRIFT_BELOW + ADMIT_AT) / 2));
    expect(amber.band).toBe('check');
    expect(amber.text).toMatch(/worth a check$/);
    expect(amber.text).not.toMatch(/drift/i);
    const red = matchLabel(mara, scored(DRIFT_BELOW - 0.1));
    expect(red.band).toBe('drifted');
    // Even the lowest band asks for a look first and does not state drift as fact.
    expect(red.text).toMatch(/^Check Mara: match \d+, may have drifted$/);
  });

  it('points at the weakest frame of a clip', () => {
    const label = matchLabel(mara, scored(0.2, { min: 0.1, minAtSeconds: 6, framesWithFace: 4, framesSampled: 5 }));
    expect(label.detail).toContain('Face found in 4 of 5 sampled frames.');
    expect(label.detail).toContain('Weakest frame at 6.0s.');
  });

  it('names the states that have no number', () => {
    expect(matchLabel(mara, { characterId: 'mara', status: 'pending' }).text).toBe('Mara: scoring match');
    expect(matchLabel(mara, { characterId: 'mara', status: 'unavailable', reason: 'no-face' })).toMatchObject({ text: 'Mara: not scored', detail: expect.stringContaining('No face was found'), band: null });
    expect(matchLabel(mara, { characterId: 'mara', status: 'unavailable', reason: 'too-large' }).detail).toContain('too large');
    expect(matchLabel(mara, { characterId: 'mara', status: 'unavailable' }).detail).toContain('could not be compared');
  });
});

describe('ResultMatch', () => {
  let load: ReturnType<typeof vi.fn<() => Promise<ReturnType<typeof createFakeScorer>>>>;
  let picture: (label: string, cosine?: number) => Blob;

  beforeEach(() => {
    const scorer = createFakeScorer('sface-2021dec-int8@1');
    const images = new Map<Blob, PixelImage>();
    load = vi.fn(async () => scorer);
    const deps: ResultScoringDeps = { scorer: load, decodeImage: async (blob) => images.get(blob)!, videoFrames: () => [] };
    picture = (label, cosine = 1) => {
      const blob = new Blob([label], { type: 'image/webp' });
      images.set(blob, scorer.show(frame(), [{ embedding: embeddingOf(MARA, cosine) }]));
      return blob;
    };
    configureResultScoring(deps);
    configureGalleryStorage(createMemoryGalleryStorage());
    useGalleryStore.setState({ records: [], hydrated: true, storageError: null });
    const mara = character({ id: 'mara', name: 'Mara', handle: 'Mara', views: [view('mara-master', 'master', { blob: picture('master') })] });
    configureCharacterStorage(createMemoryCharacterStorage([mara]));
    useCharacterStore.setState({ browser: [], hydrated: false });
    useRerollStore.setState({ handler: null });
  });
  afterEach(() => configureResultScoring());

  const file = (cosine: number, overrides: Record<string, unknown> = {}) =>
    useGalleryStore.getState().record({ id: 'r1', kind: 'image', prompt: 'Mara is the person in Image 1. Mara (Image 1) walks.', provider: 'runware', modelId: 'alibaba:wan@3.0', inputMode: 'reference', controlValues: { duration: 6 }, mimeType: 'image/webp', blob: picture('result', cosine), cast: CAST, ...overrides });

  it('renders nothing and loads nothing for a result without characters', async () => {
    await file(0.9, { cast: undefined });
    const { container } = render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(container).toBeEmptyDOMElement();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(load).not.toHaveBeenCalled();
  });

  it('scores a shown result lazily: "scoring" first, then the number, stored on the record', async () => {
    await file(0.9);
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(screen.getByText('Mara: scoring match')).toBeInTheDocument();
    expect(await screen.findByText(`Mara: match ${matchDisplayScore(0.9)}`)).toBeInTheDocument();
    expect(useGalleryStore.getState().records[0].match?.[0]).toMatchObject({ status: 'scored', scoredBy: 'browser' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Reroll this shot' })).not.toBeInTheDocument();
  });

  it('flags a drifted shot and offers "Reroll this shot" with the stored request, unchanged', async () => {
    const handler = vi.fn();
    useRerollStore.getState().register(handler);
    await file(0.1);
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(await screen.findByText(/^Check Mara: match \d+, may have drifted$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reroll this shot' }));
    expect(handler).toHaveBeenCalledWith({
      kind: 'browser', recordId: 'r1', mediaType: 'image', provider: 'runware', modelId: 'alibaba:wan@3.0', inputMode: 'reference',
      prompt: 'Mara is the person in Image 1. Mara (Image 1) walks.', controlValues: { duration: 6 }, cast: CAST,
    });
  });

  it('shows what a reroll costs when the workspace can price it', async () => {
    const price = vi.fn().mockReturnValue(0.3);
    useRerollStore.getState().register(vi.fn(), price);
    await file(0.1);
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(await screen.findByRole('button', { name: 'Reroll this shot · $0.30' })).toBeInTheDocument();
    expect(price).toHaveBeenCalledWith(expect.objectContaining({ kind: 'browser', recordId: 'r1', cast: CAST }));
  });

  it('does not offer a reroll that nothing on the page can run, or for a shot that holds', async () => {
    await file(0.1);
    const { unmount } = render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await screen.findByText(/may have drifted/);
    expect(screen.queryByRole('button', { name: 'Reroll this shot' })).not.toBeInTheDocument();
    unmount();
    useRerollStore.getState().register(vi.fn());
    await useGalleryStore.getState().setMatch('r1', [scored(0.9)]);
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(screen.getByText(/^Mara: match \d+$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reroll this shot' })).not.toBeInTheDocument();
  });

  it('says so when the reroll fails, and gives the button back', async () => {
    useRerollStore.getState().register(async () => {
      throw new Error('Connect Runware to reroll this shot.');
    });
    await file(0.1);
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    const button = await screen.findByRole('button', { name: 'Reroll this shot' });
    await userEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
  });

  it('shows "not scored" as a state of its own', async () => {
    await file(0.9, { match: [{ characterId: 'mara', status: 'unavailable', reason: 'no-face' }] });
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(screen.getByText('Mara: not scored')).toBeInTheDocument();
    expect(screen.getByText(/No face was found in this result/)).toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
  });

  it('shows an account result\'s score from the Worker without scoring it again', async () => {
    const asset: CloudAsset = {
      id: 'job-1-0', kind: 'video', mimeType: 'video/mp4', bytes: 10, createdAt: 1, jobId: 'job-1',
      metadata: { provider: 'runware', modelId: 'alibaba:wan@3.0', mediaType: 'video', prompt: 'compiled', cast: CAST } as unknown as CloudAsset['metadata'],
      match: [scored(0.2, { scoredBy: 'server', minAtSeconds: 4, framesWithFace: 5, framesSampled: 5 })],
    };
    useAccountStore.setState({ assets: [asset] });
    const handler = vi.fn();
    useRerollStore.getState().register(handler);
    render(<ResultMatch target={{ kind: 'cloud', assetId: 'job-1-0' }} />);
    expect(screen.getByText(/^Check Mara: match \d+, may have drifted$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reroll this shot' }));
    expect(handler).toHaveBeenCalledWith({ kind: 'cloud', assetId: 'job-1-0', request: asset.metadata });
    expect(load).not.toHaveBeenCalled();
  });
});
