// tests/characters/promote-fill-ui.test.tsx
/**
 * Views that do not come from the person's camera (spec, Consistency engine
 * (f) and the wizard's Fill with AI): a frame of a Great result promoted to
 * an angle, and an angle drawn by an image Model. Both are compared to the
 * master only and join only with a measured match at the slot's bar.
 * Fake scorer, synthetic pictures, the paid run replaced by a fake.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }) }));

import CharacterDetail from '@/components/characters/CharacterDetail';
import CharacterWizard from '@/components/characters/CharacterWizard';
import ResultMatch from '@/components/characters/ResultMatch';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import type { FillOption } from '@/lib/characters/paid-runs';
import { configureResultScoring } from '@/lib/characters/result-match';
import type { DetectedFace, PixelImage } from '@/lib/characters/scorer/types';
import { ADMIT_AT, matchDisplayScore } from '@/lib/characters/thresholds';
import type { Character, ResultCast } from '@/lib/characters/types';
import { configureCharacterDeps } from '@/lib/characters/wizard-deps';
import { FLUX_31_IMAGE_MODEL } from '@/lib/providers/catalog';
import { createMemoryGalleryStorage } from '@/lib/gallery/memory-storage';
import { useAppStore } from '@/store/useAppStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';
import { configureGalleryStorage, useGalleryStore } from '@/store/useGalleryStore';

import { character, view } from './fixtures';
import { createFakeScorer, embeddingOf } from './scorer/fake-scorer';

vi.setConfig({ testTimeout: 20_000 });

const MARA_ID = 1;
const STRANGER = 2;
const SIZE = 64;

/** A synthetic textured picture: sharp and evenly lit. No real person. */
function textured(): PixelImage {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
    const value = (x + y) % 2 ? 220 : 40;
    data.set([value, value, value, 255], (y * SIZE + x) * 4);
  }
  return { width: SIZE, height: SIZE, data };
}
function face(yaw = 0.2): DetectedFace {
  const at = (dx: number, dy: number) => ({ x: 8 + dx * 48, y: 8 + dy * 48 });
  return { box: { x: 8, y: 8, width: 48, height: 48 }, landmarks: [at(0.3, 0.4), at(0.7, 0.4), at(0.5 + yaw * 0.4, 0.6), at(0.35, 0.8), at(0.65, 0.8)], score: 0.97 };
}

let scorer: ReturnType<typeof createFakeScorer>;
let pixels: Map<Blob, PixelImage>;
let generateAngle: ReturnType<typeof vi.fn<(option: FillOption, prompt: string, references: Blob[], apiKey: string) => Promise<Blob>>>;
let nextAngle: () => Blob;

function picture(name: string, identity: number | null, cosine = 1): File {
  const file = new File([name], name, { type: 'image/png' });
  pixels.set(file, scorer.show(textured(), identity === null ? [] : [{ embedding: embeddingOf(identity, cosine), face: face() }]));
  return file;
}

let master: File;
let mara: Character;

beforeEach(() => {
  scorer = createFakeScorer();
  pixels = new Map();
  master = picture('master.png', MARA_ID);
  nextAngle = () => picture('angle.png', MARA_ID, 0.7);
  generateAngle = vi.fn(async () => nextAngle());
  configureCharacterDeps({
    scorer: async () => scorer,
    decode: async (blob) => {
      const image = pixels.get(blob);
      if (!image) throw new Error('unknown picture');
      return image;
    },
    prepareImage: async (file) => ({ blob: file, width: 512, height: 512, mimeType: 'image/png' }),
    generateAngle,
  });
  mara = character({ id: 'mara', name: 'Mara', handle: 'Mara', views: [view('mara-master', 'master', { blob: master })] });
  configureCharacterStorage(createMemoryCharacterStorage([mara]));
  useCharacterStore.setState({ browser: [mara], hydrated: true, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
  useAppStore.setState({ runwareApiKey: 'rw-key', atlasApiKey: '', cometApiKey: '', piapiApiKey: '', apiKey: '' });
});

afterEach(() => {
  configureCharacterDeps();
  configureResultScoring();
});

const stored = () => useCharacterStore.getState().browser.find((entry) => entry.id === 'mara')!;

describe('Add a frame to a character, from a Great result', () => {
  const CAST: ResultCast = { prompt: '@Mara walks.', members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master'] }] };
  let result: File;

  beforeEach(async () => {
    result = picture('result.png', MARA_ID, 0.7);
    configureCharacterDeps({
      scorer: async () => scorer,
      decode: async (blob) => pixels.get(blob)!,
      prepareImage: async (file) => ({ blob: file, width: 512, height: 512, mimeType: 'image/png' }),
      resultMedia: async () => ({ kind: 'image', blob: result }),
      resultFrames: async (media) => [{ blob: media.blob }],
    });
    configureResultScoring({ scorer: async () => scorer, decodeImage: async () => textured(), videoFrames: () => [] });
    configureGalleryStorage(createMemoryGalleryStorage());
    useGalleryStore.setState({ records: [], hydrated: true, storageError: null });
  });

  async function file(rating: 'good' | 'great') {
    await useGalleryStore.getState().record({
      id: 'r1', kind: 'image', prompt: 'x', provider: 'runware', modelId: 'm', inputMode: 'reference', controlValues: {}, mimeType: 'image/png', blob: result, cast: CAST, rating,
      match: [{ characterId: 'mara', status: 'scored', scorer: 'fake@1', cosine: 0.7, min: 0.7, framesWithFace: 1, framesSampled: 1, scoredBy: 'browser', scoredAt: 1 }],
    });
  }

  it('is offered only on a result rated Great', async () => {
    await file('good');
    const { unmount } = render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(screen.queryByRole('button', { name: 'Add a frame to Mara' })).not.toBeInTheDocument();
    unmount();
    await useGalleryStore.getState().setRating('r1', 'great');
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    expect(screen.getByRole('button', { name: 'Add a frame to Mara' })).toBeInTheDocument();
  });

  it('adds the chosen frame to the chosen empty slot when it clears the bar against the master', async () => {
    await file('great');
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add a frame to Mara' }));
    await screen.findByRole('radio', { name: 'This image' });
    await userEvent.selectOptions(screen.getByLabelText('Angle'), 'three-quarter-right');
    await userEvent.click(screen.getByRole('button', { name: 'Add to Mara' }));
    await screen.findByText(`Added to Mara as 3/4 right (match ${matchDisplayScore(0.7)}).`);
    const added = stored().views.find((entry) => entry.slot === 'three-quarter-right')!;
    expect(added).toMatchObject({ origin: 'result-frame' });
    expect(added.match).toBeCloseTo(0.7);
  });

  it('refuses a frame that does not look like the master, and adds nothing', async () => {
    result = picture('stranger.png', STRANGER);
    await file('great');
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add a frame to Mara' }));
    await screen.findByRole('radio', { name: 'This image' });
    await userEvent.click(screen.getByRole('button', { name: 'Add to Mara' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Not added: this image looks like a different person/);
    expect(stored().views).toHaveLength(1);
  });

  it('refuses a frame with two faces in it, even when the largest one matches', async () => {
    result = new File(['two'], 'two.png', { type: 'image/png' });
    pixels.set(result, scorer.show(textured(), [{ embedding: embeddingOf(MARA_ID, 0.9), face: face() }, { embedding: embeddingOf(STRANGER), face: face(0.1) }]));
    await file('great');
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add a frame to Mara' }));
    await screen.findByRole('radio', { name: 'This image' });
    await userEvent.click(screen.getByRole('button', { name: 'Add to Mara' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not added: this image shows more than one face, and an angle must show only this character.');
    expect(stored().views).toHaveLength(1);
  });

  it('still confirms the add that filled the last empty slot', async () => {
    const angles = (['three-quarter-left', 'three-quarter-right', 'profile'] as const).map((slot) => view(`mara-${slot}`, slot, { blob: master }));
    mara = { ...mara, views: [...mara.views, ...angles] };
    useCharacterStore.setState({ browser: [mara] });
    configureCharacterStorage(createMemoryCharacterStorage([mara]));
    await file('great');
    render(<ResultMatch target={{ kind: 'browser', recordId: 'r1' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add a frame to Mara' }));
    await screen.findByRole('radio', { name: 'This image' });
    await userEvent.click(screen.getByRole('button', { name: 'Add to Mara' }));
    expect(await screen.findByText(`Added to Mara as Full body (match ${matchDisplayScore(0.7)}).`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a frame to Mara' })).not.toBeInTheDocument();
  });
});

describe('Fill with AI in the character detail', () => {
  const open = () => render(<CharacterDetail character={{ ...mara, home: 'browser' }} onClose={() => undefined} />);

  it('shows the price on the button before it is enabled, and explains what is missing without a key', () => {
    useAppStore.setState({ runwareApiKey: '' });
    const { unmount } = open();
    expect(screen.getByRole('button', { name: 'Fill 3/4 left with AI' })).toBeDisabled();
    expect(screen.getByText(/Connect Runware to use FLUX 3\.1 Image/)).toBeInTheDocument();
    unmount();
    useAppStore.setState({ runwareApiKey: 'rw-key' });
    open();
    const button = screen.getByRole('button', { name: /^Fill 3\/4 left with AI, \$\d/ });
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent(/^Fill with AI · \$\d/);
    expect(screen.getByLabelText('Fill with AI uses')).toHaveDisplayValue(/^FLUX 3\.1 Image · Runware · \$/);
  });

  it('runs from the master, offers an admitted angle for approval, and adds it as ai-fill', async () => {
    open();
    await userEvent.click(screen.getByRole('button', { name: /^Fill 3\/4 left with AI/ }));
    const slot = screen.getByRole('listitem', { name: '3/4 left' });
    await within(slot).findByRole('button', { name: 'Use this angle' });
    expect(within(slot).getByText(`Match ${matchDisplayScore(0.7)}`)).toBeInTheDocument();
    const [option, prompt, references, apiKey] = generateAngle.mock.calls[0];
    expect(option).toMatchObject({ provider: 'runware', modelId: FLUX_31_IMAGE_MODEL });
    expect(prompt).toContain('three-quarters to the left');
    expect(references[0]).toBe(master);
    expect(apiKey).toBe('rw-key');
    // Nothing joins before approval.
    expect(stored().views).toHaveLength(1);

    await userEvent.click(within(slot).getByRole('button', { name: 'Use this angle' }));
    await waitFor(() => expect(stored().views).toHaveLength(2));
    expect(stored().views[1]).toMatchObject({ slot: 'three-quarter-left', origin: 'ai-fill' });
  });

  it('shows a refused angle with its reason and never adds it; Redo runs again at the same price', async () => {
    nextAngle = () => picture('drawn.png', MARA_ID, ADMIT_AT - 0.05);
    open();
    await userEvent.click(screen.getByRole('button', { name: /^Fill 3\/4 left with AI/ }));
    const slot = screen.getByRole('listitem', { name: '3/4 left' });
    expect(await within(slot).findByRole('alert')).toHaveTextContent(/^Not added: the generated angle looks like a different person \(match \d+\)\.$/);
    expect(within(slot).queryByRole('button', { name: 'Use this angle' })).not.toBeInTheDocument();
    const redo = within(slot).getByRole('button', { name: /^Redo · \$/ });
    nextAngle = () => picture('drawn-2.png', MARA_ID, 0.8);
    await userEvent.click(redo);
    await within(slot).findByRole('button', { name: 'Use this angle' });
    expect(generateAngle).toHaveBeenCalledTimes(2);
    expect(stored().views).toHaveLength(1);
  });
});

describe('Fill with AI, guarded', () => {
  it('runs nothing, and charges nothing, when the master image has no face to compare with', async () => {
    const flat = picture('illustration.png', null);
    const drawn = character({ id: 'ink', name: 'Ink', handle: 'Ink', views: [view('ink-master', 'master', { blob: flat })] });
    useCharacterStore.setState({ browser: [mara, drawn] });
    render(<CharacterDetail character={{ ...drawn, home: 'browser' }} onClose={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: /^Fill 3\/4 left with AI/ }));
    const slot = screen.getByRole('listitem', { name: '3/4 left' });
    expect(await within(slot).findByRole('alert')).toHaveTextContent(/No face was found in the master image.*Nothing was charged\./);
    expect(generateAngle).not.toHaveBeenCalled();
  });

  it('never offers one character\'s generated angle on another character', async () => {
    const jon = character({ id: 'jon', name: 'Jon', handle: 'Jon', views: [view('jon-master', 'master', { blob: picture('jon.png', STRANGER) })] });
    useCharacterStore.setState({ browser: [mara, jon] });
    let finish: (blob: Blob) => void = () => undefined;
    generateAngle.mockImplementationOnce(() => new Promise<Blob>((resolve) => { finish = resolve; }));
    const { rerender } = render(<CharacterDetail character={{ ...mara, home: 'browser' }} onClose={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: /^Fill 3\/4 left with AI/ }));
    await waitFor(() => expect(generateAngle).toHaveBeenCalledTimes(1));
    // The same dialog now shows Jon, while Mara's paid run is still out.
    rerender(<CharacterDetail character={{ ...jon, home: 'browser' }} onClose={() => undefined} />);
    finish(picture('mara-angle.png', MARA_ID, 0.8));
    const slot = screen.getByRole('listitem', { name: '3/4 left' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(slot).queryByRole('button', { name: 'Use this angle' })).not.toBeInTheDocument();
    expect(within(slot).getByRole('button', { name: /^Fill 3\/4 left with AI, \$/ })).toBeEnabled();
  });
});

describe('Fill with AI in the wizard', () => {
  it('fills an empty angle slot from the master once approved', async () => {
    const user = userEvent.setup();
    render(<CharacterWizard open onClose={() => {}} />);
    // Mara is already saved here, so a new character takes another name.
    await user.type(screen.getByLabelText('Name'), 'Nia');
    await user.click(screen.getByRole('radio', { name: /Photos you have/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.upload(screen.getByLabelText('Add the master photo'), master);
    await screen.findByRole('list', { name: 'Master photo checks' });
    await user.click(screen.getByRole('button', { name: 'Lock master image' }));

    await user.click(screen.getByRole('button', { name: /^Fill Profile with AI, \$/ }));
    const slot = screen.getByRole('listitem', { name: 'Profile' });
    await user.click(await within(slot).findByRole('button', { name: 'Use this angle' }));
    expect(within(slot).getByRole('img', { name: 'Profile view' })).toBeInTheDocument();
    expect(screen.getByText('2 of 5 views')).toBeInTheDocument();
    expect(generateAngle.mock.calls[0][2]).toEqual([master]);
  });
});
