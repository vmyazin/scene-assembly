import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CharacterWizard from '@/components/characters/CharacterWizard';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import type { DetectedFace, PixelImage } from '@/lib/characters/scorer/types';
import { matchDisplayScore } from '@/lib/characters/thresholds';
import { configureCharacterDeps, type TestShotRun } from '@/lib/characters/wizard-deps';
import { useAccountStore } from '@/store/useAccountStore';
import { useAppStore } from '@/store/useAppStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';

import { createFakeScorer, embeddingOf, type FakeFace } from './scorer/fake-scorer';

// Whole-flow tests step through several dialogs with userEvent; under a full
// parallel run the default 5s is too tight (they take well under 1s alone).
vi.setConfig({ testTimeout: 20_000 });

const MARA = 1;
const STRANGER = 2;
const SIZE = 64;

/** A synthetic textured picture: sharp, evenly lit, readable eyes. No real person. */
function textured(shade: (x: number, y: number) => number = (x, y) => ((x + y) % 2 ? 220 : 40)): PixelImage {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const value = shade(x, y);
      data.set([value, value, value, 255], (y * SIZE + x) * 4);
    }
  }
  return { width: SIZE, height: SIZE, data };
}

/** A face filling most of the frame. `yaw` moves the nose off the middle of the eyes. */
function face({ size = 48, score = 0.97, yaw = 0.2, x = 8 }: { size?: number; score?: number; yaw?: number; x?: number } = {}): DetectedFace {
  const at = (dx: number, dy: number) => ({ x: x + dx * size, y: 8 + dy * size });
  return { box: { x, y: 8, width: size, height: size }, landmarks: [at(0.3, 0.4), at(0.7, 0.4), at(0.5 + yaw * 0.4, 0.6), at(0.35, 0.8), at(0.65, 0.8)], score };
}

let scorer: ReturnType<typeof createFakeScorer>;
let pixels: Map<Blob, PixelImage>;
/** Pictures by file name, for bytes the wizard wraps in a new File (an approved portrait). */
let named: Map<string, PixelImage>;
let runTestShot: ReturnType<typeof vi.fn<(run: TestShotRun) => Promise<{ url: string; match: null; recordId: string }>>>;

/** A file whose decoded pixels hold `faces`. */
function photo(name: string, faces: FakeFace[], image: PixelImage = textured()): File {
  const file = new File([name], name, { type: 'image/png' });
  pixels.set(file, scorer.show(image, faces));
  return file;
}
const of = (identity: number, cosine = 1, detected: DetectedFace = face()): FakeFace => ({ embedding: embeddingOf(identity, cosine), face: detected });

beforeEach(() => {
  scorer = createFakeScorer('fake@1');
  pixels = new Map();
  named = new Map();
  runTestShot = vi.fn(async () => ({ url: 'https://example.test/clip.mp4', match: null, recordId: 'runware-1' }));
  configureCharacterDeps({
    scorer: async () => scorer,
    decode: async (blob) => {
      const image = pixels.get(blob) ?? (blob instanceof File ? named.get(blob.name) : undefined);
      if (!image) throw new Error('unknown picture');
      return image;
    },
    prepareImage: async (file) => ({ blob: file, width: 512, height: 512, mimeType: 'image/png' }),
    describe: async () => 'In her thirties, with short dark curly hair, a narrow face, brown eyes and a slight build, freckles across the nose.',
    generatePortrait: async () => {
      const portrait = new File(['portrait'], 'portrait.png', { type: 'image/png' });
      named.set('portrait', scorer.show(textured(), [of(MARA)]));
      return portrait;
    },
    runTestShot,
  });
  configureCharacterStorage(createMemoryCharacterStorage());
  useCharacterStore.setState({ browser: [], hydrated: true, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
  useAppStore.setState({ runwareApiKey: '', atlasApiKey: '', cometApiKey: '', piapiApiKey: '', apiKey: '' });
});

afterEach(() => configureCharacterDeps());

const strength = () => screen.getByTestId('strength-word').textContent;

async function startWith(origin: RegExp, name = 'Mara') {
  const user = userEvent.setup();
  render(<CharacterWizard open onClose={() => {}} />);
  await user.type(screen.getByLabelText('Name'), name);
  await user.click(screen.getByRole('radio', { name: origin }));
  return user;
}

async function throughMaster(user: ReturnType<typeof userEvent.setup>, master: File = photo('front.png', [of(MARA)])) {
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.upload(screen.getByLabelText('Add the master photo'), master);
  await screen.findByRole('list', { name: 'Master photo checks' });
  await user.click(screen.getByRole('button', { name: 'Lock master image' }));
}

async function addAngle(user: ReturnType<typeof userEvent.setup>, slot: string, file: File) {
  await user.upload(screen.getByLabelText(`Add photo for ${slot}`), file);
  await waitFor(() => {
    const input = screen.queryByLabelText<HTMLInputElement>(`Add photo for ${slot}`);
    expect(input === null || !input.disabled).toBe(true);
  });
}

describe('the strength meter', () => {
  it('reads Good with a master, Great at three views and Best at five, and stays on every step', async () => {
    const user = await startWith(/Photos you have/);
    expect(strength()).toBe('No views yet');
    await throughMaster(user);
    expect(strength()).toBe('Good');
    expect(screen.getByText('1 of 5 views')).toBeInTheDocument();

    await addAngle(user, '3/4 left', photo('left.png', [of(MARA, 0.8)]));
    expect(strength()).toBe('Good');
    await addAngle(user, '3/4 right', photo('right.png', [of(MARA, 0.7)]));
    expect(strength()).toBe('Great');
    await addAngle(user, 'Profile', photo('profile.png', [of(MARA, 0.6)]));
    await addAngle(user, 'Full body', photo('body.png', [of(MARA, 0.5)]));
    expect(strength()).toBe('Best');
    expect(screen.getByText('5 of 5 views')).toBeInTheDocument();
    expect(screen.getByText(`Match ${matchDisplayScore(0.8)}`)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('meter')).toBeInTheDocument();
    expect(strength()).toBe('Best');
  });
});

describe('master photo checks', () => {
  async function checksFor(file: File) {
    const user = await startWith(/One image/);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.upload(screen.getByLabelText('Add the master photo'), file);
    return within(await screen.findByRole('list', { name: 'Master photo checks' }));
  }

  it('passes a clear photo', async () => {
    const checks = await checksFor(photo('front.png', [of(MARA)]));
    for (const label of ['One face', 'Face size', 'Sharp', 'Even lighting', 'Nothing covering the face']) expect(checks.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock master image' })).toBeEnabled();
  });

  it('blocks two faces with its hint', async () => {
    const checks = await checksFor(photo('two.png', [of(MARA, 1, face({ x: 2, size: 28 })), of(STRANGER, 1, face({ x: 34, size: 28 }))]));
    expect(checks.getByText('More than one face. Crop to one person.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock master image' })).toBeDisabled();
  });

  it('warns about a small face', async () => {
    const checks = await checksFor(photo('far.png', [of(MARA, 1, face({ size: 8 }))]));
    expect(checks.getByText('Face is too small, crop closer.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock master image' })).toBeEnabled();
  });

  it('warns about blur', async () => {
    const checks = await checksFor(photo('blur.png', [of(MARA)], textured(() => 128)));
    expect(checks.getByText('This looks blurry. Try a sharper photo.')).toBeInTheDocument();
  });

  it('warns about one side in shadow', async () => {
    const checks = await checksFor(photo('shadow.png', [of(MARA)], textured((x, y) => (x < 32 ? ((x + y) % 2 ? 30 : 10) : (x + y) % 2 ? 230 : 60))));
    expect(checks.getByText('One side is in shadow. Try even light.')).toBeInTheDocument();
  });

  it('warns when the face is unclear to the detector', async () => {
    const checks = await checksFor(photo('covered.png', [of(MARA, 1, face({ score: 0.82 }))]));
    expect(checks.getByText('Sunglasses or hair cover the face.')).toBeInTheDocument();
  });

  it('says early that a picture with no face still works but cannot be scored', async () => {
    const checks = await checksFor(photo('drawing.png', []));
    expect(checks.getByText(/No face found\. An illustrated character still works/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock master image' })).toBeEnabled();
  });
});

describe('angles', () => {
  it('refuses a different person with its reason and does not add it', async () => {
    const user = await startWith(/Photos you have/);
    await throughMaster(user);
    await addAngle(user, '3/4 left', photo('IMG_2291.jpg', [of(STRANGER)]));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/^Not added: IMG_2291\.jpg looks like a different person \(match \d+\)\./);
    expect(screen.getByLabelText('Add photo for 3/4 left')).toBeInTheDocument();
    expect(strength()).toBe('Good');
    await user.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('refuses a picture with no face, a dark one and a front view in the profile slot', async () => {
    const user = await startWith(/Photos you have/);
    await throughMaster(user);
    await addAngle(user, '3/4 left', photo('wall.jpg', []));
    await addAngle(user, '3/4 right', photo('night.jpg', [of(MARA)], textured(() => 12)));
    await addAngle(user, 'Profile', photo('front-again.jpg', [of(MARA, 0.9, face({ yaw: 0 }))]));
    const texts = screen.getAllByRole('alert').map((alert) => alert.textContent);
    expect(texts).toEqual([
      expect.stringContaining('Not added: no face found in wall.jpg.'),
      expect.stringContaining('Not added: night.jpg is too dark to compare.'),
      expect.stringContaining('Not added: front-again.jpg is a front view, not a profile.'),
    ]);
    expect(strength()).toBe('Good');
  });

  it('compares every angle to the master image, never to an earlier angle', async () => {
    const user = await startWith(/Photos you have/);
    await throughMaster(user);
    // Close to the first angle but far from the master: refused.
    const drifting = embeddingOf(MARA, 0.3);
    await addAngle(user, '3/4 left', photo('left.png', [{ embedding: drifting, face: face() }]));
    expect(screen.getByRole('alert')).toHaveTextContent('looks like a different person');
  });
});

describe('paid steps show their price before the button is enabled', () => {
  it('prices the portrait of a text start and asks for approval', async () => {
    useAppStore.setState({ runwareApiKey: 'faux-runware' });
    const user = await startWith(/A text description/);
    await user.type(screen.getByLabelText('Describe the person'), 'A woman in her thirties with short dark hair');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const generate = screen.getByRole('button', { name: /^Generate portrait · \$\d+\.\d{2,3}$/ });
    expect(generate).toBeEnabled();
    expect(screen.getByText(/Head-and-shoulders portrait photograph of A woman in her thirties/)).toBeInTheDocument();
    await user.click(generate);
    expect(await screen.findByRole('button', { name: /^Redo · \$\d/ })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Use this portrait' }));
    await screen.findByRole('list', { name: 'Master photo checks' });
    expect(strength()).toBe('Good');
  });

  it('offers no paid button for a portrait without a connected image Model', async () => {
    const user = await startWith(/A text description/);
    await user.type(screen.getByLabelText('Describe the person'), 'An old sailor');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.queryByRole('button', { name: /Generate portrait/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Connections' })).toBeInTheDocument();
  });

  it('prices the test shot on its button and runs it with the compiled cast', async () => {
    useAppStore.setState({ runwareApiKey: 'faux-runware' });
    const user = await startWith(/One image/);
    await user.click(screen.getByRole('checkbox', { name: /I have permission/ }));
    await throughMaster(user);
    await user.click(screen.getByRole('button', { name: 'Skip angles' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const run = screen.getByRole('button', { name: /^Run test shot · \$\d+\.\d{2,3}$/ });
    expect(run).toBeEnabled();
    await user.click(run);
    await waitFor(() => expect(runTestShot).toHaveBeenCalledTimes(1));
    const call = runTestShot.mock.calls[0][0];
    expect(call.plan).toMatchObject({ provider: 'runware', modelId: 'alibaba:wan@3.0' });
    expect(call.prompt).toMatch(/^Mara is the person in Image 1\./);
    expect(call.cast.members[0]).toMatchObject({ name: 'Mara', handle: 'Mara' });
    expect(await screen.findByText('Mara: not scored')).toBeInTheDocument();
  });

  it('explains which Connection a test shot needs when there is none', async () => {
    const user = await startWith(/One image/);
    await throughMaster(user);
    await user.click(screen.getByRole('button', { name: 'Skip angles' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.queryByRole('button', { name: /Run test shot/ })).not.toBeInTheDocument();
    expect(screen.getByText(/A test shot needs a key saved in this browser/)).toBeInTheDocument();
  });
});

describe('saving', () => {
  it('needs the real-person consent checkbox for a photo start', async () => {
    const user = await startWith(/Photos you have/);
    await throughMaster(user);
    await user.click(screen.getByRole('button', { name: 'Skip angles' }));
    await user.click(screen.getByRole('button', { name: 'Draft from the master image' }));
    await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>('Face description').value).toContain('short dark curly hair'));
    await user.click(screen.getByRole('checkbox', { name: /Lock this description/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    const save = screen.getByRole('button', { name: 'Save character' });
    expect(save).toBeDisabled();
    expect(screen.getByText('Confirm you may use this likeness to save.')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /I have permission/ }));
    expect(save).toBeEnabled();
    await user.click(save);

    await waitFor(() => expect(useCharacterStore.getState().browser).toHaveLength(1));
    const [saved] = useCharacterStore.getState().browser;
    expect(saved).toMatchObject({ name: 'Mara', handle: 'Mara', origin: 'photos', visibility: 'private' });
    expect(saved.realPersonConsentAt).toEqual(expect.any(Number));
    expect(saved.descriptionLockedAt).toEqual(expect.any(Number));
    expect(saved.views).toHaveLength(1);
  });

  it('drops an unlocked photo when the start changes, so a photo cannot be saved as a text start without consent', async () => {
    const user = await startWith(/Photos you have/);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.upload(screen.getByLabelText('Add the master photo'), photo('front.png', [of(MARA)]));
    await screen.findByRole('list', { name: 'Master photo checks' });
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('radio', { name: /A text description/ }));
    await user.type(screen.getByLabelText('Describe the person'), 'A woman in her thirties');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.queryByRole('list', { name: 'Master photo checks' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock master image' })).toBeDisabled();
  });

  it('saves a text start without the checkbox', async () => {
    useAppStore.setState({ runwareApiKey: 'faux-runware' });
    const user = await startWith(/A text description/, 'Tomas');
    expect(screen.queryByRole('checkbox', { name: /I have permission/ })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Describe the person'), 'A tall man in his fifties with a grey beard');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: /Generate portrait/ }));
    await user.click(await screen.findByRole('button', { name: 'Use this portrait' }));
    await screen.findByRole('list', { name: 'Master photo checks' });
    await user.click(screen.getByRole('button', { name: 'Lock master image' }));
    await user.click(screen.getByRole('button', { name: 'Skip angles' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Save character' }));
    await waitFor(() => expect(useCharacterStore.getState().browser).toHaveLength(1));
    expect(useCharacterStore.getState().browser[0]).toMatchObject({ origin: 'text', realPersonConsentAt: null });
  });
});

describe('the footer', () => {
  it('says a guest character is stored in this browser', async () => {
    render(<CharacterWizard open onClose={() => {}} />);
    expect(screen.getByTestId('storage-location')).toHaveTextContent('Stored in this browser only.');
  });

  it('says a signed-in character is saved to the account', async () => {
    useAccountStore.setState((state) => ({
      status: 'ready',
      session: { ...state.session!, account: { id: 'acct-1', email: 'a@example.test' } as never },
    }));
    render(<CharacterWizard open onClose={() => {}} />);
    expect(screen.getByTestId('storage-location')).toHaveTextContent('Saved to your account.');
  });
});
