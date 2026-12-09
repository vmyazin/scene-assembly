// tests/characters/chain-ui.test.tsx
/**
 * Shot chaining in the studio (spec, Consistency engine (c)): "Continue from
 * this shot" checks the frame against the master first, and the workspace
 * compiles the next shot with it (tier 1 reference, tier 2 first frame).
 * Fake scorer, synthetic frames, mocked provider client. Nothing is paid.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const providers = vi.hoisted(() => ({ submitProviderVideo: vi.fn(), getProviderVideoStatus: vi.fn() }));
vi.mock('@/lib/providers/browser', async (original) => ({ ...(await original<typeof import('@/lib/providers/browser')>()), ...providers }));
const uploads = vi.hoisted(() => ({ uploadRunwareMedia: vi.fn() }));
vi.mock('@/lib/providers/upload-video', async (original) => ({ ...(await original<typeof import('@/lib/providers/upload-video')>()), ...uploads }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }) }));

import ProviderVideoWorkspace from '@/components/ProviderVideoWorkspace';
import ResultMatch from '@/components/characters/ResultMatch';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { configureResultScoring } from '@/lib/characters/result-match';
import type { PixelImage } from '@/lib/characters/scorer/types';
import { DRIFT_BELOW } from '@/lib/characters/thresholds';
import type { Character, ResultCast } from '@/lib/characters/types';
import { configureCharacterDeps } from '@/lib/characters/wizard-deps';
import { createMemoryGalleryStorage } from '@/lib/gallery/memory-storage';
import { useAppStore } from '@/store/useAppStore';
import { useCastStore } from '@/store/useCastStore';
import { useChainStore, type ChainFrame } from '@/store/useChainStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';
import { useDraftStore } from '@/store/useDraftStore';
import { configureGalleryStorage, useGalleryStore } from '@/store/useGalleryStore';
import { useProviderJobsStore } from '@/store/useProviderJobsStore';
import { useRerollStore } from '@/store/useRerollStore';

import { MARA, TOMAS } from './fixtures';
import { createFakeScorer, embeddingOf, frame } from './scorer/fake-scorer';

vi.setConfig({ testTimeout: 20_000 });

const WAN = 'alibaba:wan@3.0';
const KLING_FLASH = 'klingai:kling-video@4.0-flash';
const MARA_ID = 1;

function withBlobs(character: Character): Character {
  return { ...character, views: character.views.map((view) => ({ ...view, blob: new Blob([view.id], { type: 'image/webp' }) })) };
}

function chainFrame(): ChainFrame {
  return {
    file: new File(['frame'], 'rooftop-last-frame.png', { type: 'image/png' }),
    from: 'rooftop',
    matches: [{ characterId: 'mara', name: 'Mara', cosine: 0.7, status: 'holds' }],
    cast: [{ characterId: 'mara' }],
  };
}

beforeEach(() => {
  configureCharacterStorage(createMemoryCharacterStorage());
  useCharacterStore.setState({ browser: [withBlobs(MARA)], hydrated: true, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
  useCastStore.getState().clear();
  useChainStore.setState({ frame: null, hosts: 0 });
  useDraftStore.setState({ prompt: '', references: [], controlValues: {} });
  useProviderJobsStore.getState().clearJobs();
  providers.submitProviderVideo.mockResolvedValue('task-1');
  providers.getProviderVideoStatus.mockReturnValue(new Promise(() => {}));
  let uploaded = 0;
  uploads.uploadRunwareMedia.mockImplementation(async () => `00000000-0000-4000-8000-${String(++uploaded).padStart(12, '0')}`);
});

afterEach(() => {
  vi.clearAllMocks();
  configureCharacterDeps();
  configureResultScoring();
  useChainStore.setState({ frame: null, hosts: 0 });
});

describe('the workspace with a chained frame', () => {
  const generate = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Generate video/ }));
    });
    await waitFor(() => expect(providers.submitProviderVideo).toHaveBeenCalledTimes(1));
    return providers.submitProviderVideo.mock.calls[0][0];
  };

  it('registers as a host only in Text to video and Character references', () => {
    useAppStore.setState({ videoEngine: 'runware', runwareApiKey: 'rw-key', runwareVideoModel: WAN });
    const { unmount } = render(<ProviderVideoWorkspace provider="runware" label="Runware" inputMode="text" onBack={() => undefined} onOpenConnections={() => undefined} />);
    expect(useChainStore.getState().hosts).toBe(1);
    unmount();
    expect(useChainStore.getState().hosts).toBe(0);
    render(<ProviderVideoWorkspace provider="runware" label="Runware" inputMode="image" onBack={() => undefined} onOpenConnections={() => undefined} />);
    expect(useChainStore.getState().hosts).toBe(0);
  });

  it('tier 1: sends the frame as the next reference after the cast, with the fixed line, and remembers it', async () => {
    useAppStore.setState({ videoEngine: 'runware', runwareApiKey: 'rw-key', runwareVideoModel: WAN });
    useChainStore.setState({ frame: chainFrame() });
    useDraftStore.setState({ prompt: '@Mara walks on' });
    render(<ProviderVideoWorkspace provider="runware" label="Runware" inputMode="text" onBack={() => undefined} onOpenConnections={() => undefined} />);

    const chip = screen.getByRole('region', { name: 'Continues from' });
    expect(chip).toHaveTextContent('Continues from the last frame of rooftop');
    expect(chip).toHaveTextContent('reference Image 5');
    // Wan 3.0's page says a first frame cannot go with references: no toggle.
    expect(screen.queryByRole('checkbox', { name: /Open the shot on this frame/ })).not.toBeInTheDocument();

    const sent = await generate();
    expect(sent.firstFrame).toBeUndefined();
    expect(sent.images).toHaveLength(5);
    expect(sent.images.slice(0, 4).every((image: string) => /^[0-9a-f-]{36}$/.test(image))).toBe(true);
    expect(sent.images[4]).toMatch(/^data:image\/png;base64,/);
    expect(sent.prompt).toContain('Continue from Image 5: same framing, lighting and outfit.');
    const job = useProviderJobsStore.getState().jobs[0];
    expect(job.cast?.chain).toEqual({ tier: 'reference', from: 'rooftop' });
    // The frame belonged to that shot.
    expect(useChainStore.getState().frame).toBeNull();
  });

  it('tier 2: opens on the frame where the Model combines frames with references, and can be switched back', async () => {
    useAppStore.setState({ videoEngine: 'runware', runwareApiKey: 'rw-key', runwareVideoModel: KLING_FLASH });
    useChainStore.setState({ frame: chainFrame() });
    useDraftStore.setState({ prompt: '@Mara walks on' });
    render(<ProviderVideoWorkspace provider="runware" label="Runware" inputMode="text" onBack={() => undefined} onOpenConnections={() => undefined} />);

    const toggle = screen.getByRole('checkbox', { name: /Open the shot on this frame/ });
    expect(toggle).toBeChecked();
    expect(screen.getByRole('region', { name: 'Continues from' })).toHaveTextContent('opening frame <<<image_1>>>');
    await userEvent.click(toggle);
    expect(screen.getByRole('region', { name: 'Continues from' })).toHaveTextContent('reference <<<image_5>>>');
    await userEvent.click(toggle);

    const sent = await generate();
    expect(sent.firstFrame).toMatch(/^data:image\/png;base64,/);
    expect(sent.images).toHaveLength(4);
    expect(sent.prompt).toMatch(/^Mara is the person in <<<image_2>>>/);
    expect(sent.prompt).toContain('The shot opens on <<<image_1>>>');
    expect(useProviderJobsStore.getState().jobs[0].cast?.chain).toEqual({ tier: 'first-frame', from: 'rooftop' });
  });

  it('holds the frame back when the scene no longer has exactly the characters it was checked against', async () => {
    useCharacterStore.setState({ browser: [withBlobs(MARA), withBlobs(TOMAS)] });
    useAppStore.setState({ videoEngine: 'runware', runwareApiKey: 'rw-key', runwareVideoModel: WAN });
    useChainStore.setState({ frame: chainFrame() });
    // Tomas joined after the frame was checked against Mara alone.
    useDraftStore.setState({ prompt: '@Mara meets @Tomas' });
    render(<ProviderVideoWorkspace provider="runware" label="Runware" inputMode="text" onBack={() => undefined} onOpenConnections={() => undefined} />);
    expect(screen.getByRole('region', { name: 'Continues from' })).toHaveTextContent('Not sent: this frame was checked against Mara only.');
    const sent = await generate();
    expect(sent.firstFrame).toBeUndefined();
    expect(sent.prompt).not.toContain('Continue from');
    expect(sent.images.some((image: string) => image.startsWith('data:image/png'))).toBe(false);
    expect(useProviderJobsStore.getState().jobs[0].cast?.chain).toBeUndefined();
  });

  it('drops the frame when the person removes it', async () => {
    useAppStore.setState({ videoEngine: 'runware', runwareApiKey: 'rw-key', runwareVideoModel: WAN });
    useChainStore.setState({ frame: chainFrame() });
    useDraftStore.setState({ prompt: '@Mara walks on' });
    render(<ProviderVideoWorkspace provider="runware" label="Runware" inputMode="text" onBack={() => undefined} onOpenConnections={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Stop continuing from this frame' }));
    const sent = await generate();
    expect(sent.images).toHaveLength(4);
    expect(sent.prompt).not.toContain('Continue from');
  });
});

describe('"Continue from this shot" on a result', () => {
  const CAST: ResultCast = { prompt: '@Mara walks.', members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master'] }] };
  let pixels: Map<Blob, PixelImage>;
  let stills: { atSeconds: number; blob: Blob }[];
  let picture: (label: string, cosine: number | null) => Blob;

  beforeEach(async () => {
    const scorer = createFakeScorer();
    pixels = new Map();
    picture = (label: string, cosine: number | null) => {
      const blob = new Blob([label], { type: 'image/png' });
      pixels.set(blob, scorer.show(frame(), cosine === null ? [] : [{ embedding: embeddingOf(MARA_ID, cosine) }]));
      return blob;
    };
    const master = picture('master', 1);
    const mara = { ...MARA, views: MARA.views.map((view) => ({ ...view, blob: view.id === 'mara-master' ? master : new Blob([view.id]) })) };
    configureCharacterStorage(createMemoryCharacterStorage([mara]));
    useCharacterStore.setState({ browser: [mara], hydrated: true });
    stills = [];
    const clip = new Blob(['clip'], { type: 'video/mp4' });
    configureCharacterDeps({
      scorer: async () => scorer,
      decode: async (blob) => pixels.get(blob)!,
      resultMedia: async () => ({ kind: 'video', blob: clip }),
      resultFrames: async () => stills,
    });
    // Scores already stored, so the badge never starts the scorer itself.
    configureResultScoring({ scorer: async () => scorer, decodeImage: async () => frame(), videoFrames: () => [] });
    configureGalleryStorage(createMemoryGalleryStorage());
    useGalleryStore.setState({ records: [], hydrated: true, storageError: null });
    await useGalleryStore.getState().record({
      id: 'r1', kind: 'video', prompt: 'x', slug: 'rooftop-at-dusk', provider: 'runware', modelId: WAN, inputMode: 'reference', controlValues: {}, mimeType: 'video/mp4', blob: clip, cast: CAST,
      match: [{ characterId: 'mara', status: 'scored', scorer: 'fake@1', cosine: 0.7, min: 0.7, framesWithFace: 2, framesSampled: 2, scoredBy: 'browser', scoredAt: 1 }],
    });
    stills.push({ atSeconds: 0, blob: picture('first', 0.8) }, { atSeconds: 2.5, blob: picture('middle', 0.7) });
  });

  it('is offered only while a workspace can take the frame', () => {
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(screen.queryByRole('button', { name: 'Continue from this shot' })).not.toBeInTheDocument();
    act(() => {
      useChainStore.getState().register();
    });
    expect(screen.getByRole('button', { name: 'Continue from this shot' })).toBeInTheDocument();
  });

  it('keeps one "Continue from this shot" after a frame is added to a character, with no duplicate sibling keys', async () => {
    // The browser showed the button twice once a frame had been added, while the
    // two siblings shared one key. React names that mistake in a console error.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await useGalleryStore.getState().setRating('r1', 'great');
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    act(() => {
      useChainStore.getState().register();
    });
    expect(screen.getAllByRole('button', { name: 'Continue from this shot' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Add a frame to Mara' }));
    await screen.findByLabelText('Angle');
    await userEvent.click(screen.getByRole('button', { name: 'Add to Mara' }));
    await screen.findByText(/^(Added to Mara as|Not added)/);
    expect(screen.getAllByRole('button', { name: 'Continue from this shot' })).toHaveLength(1);
    expect(errors.mock.calls.flat().filter((entry) => typeof entry === 'string' && entry.includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  it('chains the closing frame when it holds, and casts the same characters', async () => {
    stills.push({ atSeconds: 5, blob: picture('last', 0.75) });
    useChainStore.getState().register();
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue from this shot' }));
    await waitFor(() => expect(useChainStore.getState().frame).not.toBeNull());
    const chained = useChainStore.getState().frame!;
    expect(chained.from).toBe('rooftop-at-dusk');
    expect(chained.atSeconds).toBeUndefined();
    expect(chained.file.name).toBe('rooftop-at-dusk-last-frame.png');
    expect(chained.matches[0]).toMatchObject({ characterId: 'mara', status: 'holds' });
    expect(useCastStore.getState().picks).toEqual([{ characterId: 'mara' }]);
  });

  it('replaces the scene\'s characters with the ones the frame was checked against', async () => {
    stills.push({ atSeconds: 5, blob: picture('last', 0.75) });
    useCastStore.getState().add('tomas');
    useChainStore.getState().register();
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue from this shot' }));
    await waitFor(() => expect(useChainStore.getState().frame).not.toBeNull());
    expect(useCastStore.getState().picks).toEqual([{ characterId: 'mara' }]);
  });

  it('never chains a drifted closing frame, and offers the last sampled frame that held', async () => {
    // The closing frame no longer shows her face.
    stills.push({ atSeconds: 5, blob: picture('turned-away', null) });
    useChainStore.getState().register();
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue from this shot' }));
    expect(await screen.findByText(/Mara is not in the last frame/)).toBeInTheDocument();
    expect(useChainStore.getState().frame).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Continue from 2.5s instead' }));
    expect(useChainStore.getState().frame?.atSeconds).toBe(2.5);
  });

  it('offers a reroll instead when no sampled frame holds', async () => {
    stills.length = 0;
    for (const at of [0, 5]) stills.push({ atSeconds: at, blob: picture(`low-${at}`, DRIFT_BELOW - 0.2) });
    useChainStore.getState().register();
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue from this shot' }));
    expect(await screen.findByText(/Mara may have drifted in the last frame/)).toHaveTextContent(/No sampled frame of this shot holds every character/);
    expect(screen.queryByRole('button', { name: /instead/ })).not.toBeInTheDocument();
    expect(useChainStore.getState().frame).toBeNull();
  });

  it('shows the reroll it points to, even when the stored score did not flag drift', async () => {
    stills.length = 0;
    for (const at of [0, 5]) stills.push({ atSeconds: at, blob: picture(`low-${at}`, DRIFT_BELOW - 0.2) });
    useChainStore.getState().register();
    const handler = vi.fn(async () => undefined);
    const unregister = useRerollStore.getState().register(handler);
    try {
      render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
      // The stored score (0.7) holds, so no reroll yet.
      expect(screen.queryByRole('button', { name: /^Reroll this shot/ })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Continue from this shot' }));
      expect(await screen.findByText('Reroll this shot, or continue without characters.')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^Reroll this shot/ }));
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });

  it('says so when the shot cannot be rerolled', async () => {
    stills.length = 0;
    for (const at of [0, 5]) stills.push({ atSeconds: at, blob: picture(`low-${at}`, DRIFT_BELOW - 0.2) });
    useChainStore.getState().register();
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue from this shot' }));
    expect(await screen.findByText('This shot cannot be rerolled. Continue without characters, or make a new shot.')).toBeInTheDocument();
  });
});
