// tests/characters/workspace-cast.test.tsx
/**
 * The cast in the generation workspace (spec, "Using characters in a scene"
 * and the "Model picker" test bullets): the strip, `@handle` autocomplete,
 * compiling at submit, and the Model picker with and without a cast.
 *
 * No network: the provider client is mocked, and the characters live in the
 * store with their image bytes, as browser characters do.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const providers = vi.hoisted(() => ({
  submitProviderVideo: vi.fn(),
  getProviderVideoStatus: vi.fn(),
}));
vi.mock('@/lib/providers/browser', async (original) => ({
  ...(await original<typeof import('@/lib/providers/browser')>()),
  ...providers,
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }) }));

import ProviderVideoWorkspace from '@/components/ProviderVideoWorkspace';
import type { Character } from '@/lib/characters/types';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { useAppStore } from '@/store/useAppStore';
import { useCastStore } from '@/store/useCastStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';
import { useDraftStore } from '@/store/useDraftStore';
import { useProviderJobsStore } from '@/store/useProviderJobsStore';

import { MARA, TOMAS } from './fixtures';

// Whole-flow tests step through several dialogs with userEvent; under a full
// parallel run the default 5s is too tight (they take well under 1s alone).
vi.setConfig({ testTimeout: 20_000 });

const LTX = 'lightricks:ltx@2.5-fast';
const WAN = 'alibaba:wan@3.0';

/** Browser characters hold their bytes. */
function withBlobs(character: Character): Character {
  return { ...character, views: character.views.map((view) => ({ ...view, blob: new Blob([view.id], { type: 'image/webp' }) })) };
}

function renderWorkspace(inputMode: 'text' | 'reference' = 'text') {
  return render(
    <ProviderVideoWorkspace provider="runware" label="Runware" inputMode={inputMode} onBack={() => undefined} onOpenConnections={() => undefined} />
  );
}

const row = (label: string) => screen.getAllByRole('option').find((option) => option.textContent?.includes(label)) as HTMLElement;

function setCharacters(characters: Character[]) {
  useCharacterStore.setState({ browser: characters.map(withBlobs), hydrated: true, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
}

beforeEach(() => {
  configureCharacterStorage(createMemoryCharacterStorage());
  setCharacters([MARA, TOMAS]);
  useCastStore.getState().clear();
  useAppStore.setState({ videoEngine: 'runware', runwareApiKey: 'rw-key', runwareVideoModel: LTX });
  useDraftStore.setState({ prompt: '', references: [], controlValues: {} });
  useProviderJobsStore.getState().clearJobs();
  providers.submitProviderVideo.mockResolvedValue('task-1');
  // The job stays queued: these tests are about what was sent.
  providers.getProviderVideoStatus.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  vi.clearAllMocks();
  useCastStore.getState().clear();
  useDraftStore.setState({ prompt: '', references: [], controlValues: {} });
  useProviderJobsStore.getState().clearJobs();
});

describe('Model picker', () => {
  it('offers every Model when there is no cast, with the saved one selected', () => {
    renderWorkspace();
    expect(row('LTX-2.5 Fast')).toHaveAttribute('aria-selected', 'true');
    for (const option of screen.getAllByRole('option')) expect(option).not.toHaveAttribute('aria-disabled');
    // Reference Models are marked, so the person can see where characters go.
    expect(within(row('Seedance 2.5 Flash')).getByText('Characters')).toBeInTheDocument();
    expect(within(row('LTX-2.5 Fast')).queryByText('Characters')).not.toBeInTheDocument();
  });

  it('disables Models without reference support, with the reason, while a cast is present', async () => {
    useDraftStore.setState({ prompt: '@Mara walks through the rain' });
    renderWorkspace();

    const ltx = row('LTX-2.5 Fast');
    expect(ltx).toHaveAttribute('aria-disabled', 'true');
    expect(ltx).toHaveAccessibleDescription(expect.stringContaining('No reference images. Remove Mara from the scene to use this Model.'));
    expect(within(ltx).getByText('No reference images. Remove Mara from the scene to use this Model.')).toBeVisible();
    // Reference-only Wan 3.0 joins the Text to video list when there is a cast.
    expect(row('Wan 3.0')).not.toHaveAttribute('aria-disabled');
    expect(row('Seedance 2.5 Flash')).not.toHaveAttribute('aria-disabled');

    // A disabled row cannot be chosen.
    await userEvent.click(ltx);
    expect(ltx).toHaveAttribute('aria-selected', 'false');
  });

  it('keeps the saved selection: passed over with a cast, selected again without one', async () => {
    useDraftStore.setState({ prompt: 'Mara walks through the rain' });
    renderWorkspace();
    expect(row('LTX-2.5 Fast')).toHaveAttribute('aria-selected', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Add character' }));
    await userEvent.click(within(screen.getByRole('list', { name: 'Characters' })).getByRole('button', { name: /Mara/ }));

    expect(row('LTX-2.5 Fast')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getAllByRole('option').filter((option) => option.getAttribute('aria-selected') === 'true')).toHaveLength(1);
    // Nothing was written over the person's choice.
    expect(useAppStore.getState().runwareVideoModel).toBe(LTX);

    await userEvent.click(screen.getByRole('button', { name: 'Remove Mara from the scene' }));
    expect(row('LTX-2.5 Fast')).toHaveAttribute('aria-selected', 'true');
    expect(row('LTX-2.5 Fast')).not.toHaveAttribute('aria-disabled');
  });

  it('shows no cast strip and no Characters tag to someone without characters', () => {
    setCharacters([]);
    renderWorkspace();
    expect(screen.queryByRole('group', { name: 'Cast' })).not.toBeInTheDocument();
    expect(screen.queryByText('Characters')).not.toBeInTheDocument();
  });
});

describe('cast strip and @mention', () => {
  it('adds a typed character to the strip with the views this Model is sent', () => {
    useAppStore.setState({ runwareVideoModel: WAN });
    useDraftStore.setState({ prompt: '@Mara and @tomas share an umbrella' });
    renderWorkspace('reference');

    const chips = screen.getAllByTestId('cast-chip');
    expect(chips.map((chip) => chip.textContent)).toEqual([expect.stringContaining('Mara'), expect.stringContaining('Tomas')]);
    // Wan 3.0 takes five images: both masters, then angles in turn.
    expect(chips[0]).toHaveTextContent('· 3 of 4');
    expect(chips[1]).toHaveTextContent('· 2 of 3');
    // The person's own references would be numbered after the cast's.
    expect(screen.queryByText('Add at least one character view.')).not.toBeInTheDocument();
  });

  it('autocompletes a handle after @ and inserts it', async () => {
    renderWorkspace();
    const prompt = screen.getByRole('textbox', { name: /prompt/i });
    await userEvent.type(prompt, 'A portrait of @ma');

    const list = screen.getByRole('listbox', { name: 'Characters' });
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('@Mara')]);
    expect(prompt).toHaveAttribute('aria-expanded', 'true');

    await userEvent.keyboard('{Enter}');
    expect(useDraftStore.getState().prompt).toBe('A portrait of @Mara ');
    expect(screen.queryByRole('listbox', { name: 'Characters' })).not.toBeInTheDocument();
    // The typed handle puts Mara in the scene.
    expect(screen.getAllByTestId('cast-chip')[0]).toHaveTextContent('Mara');
  });

  it('closes the list on Escape and keeps the typed text', async () => {
    renderWorkspace();
    const prompt = screen.getByRole('textbox', { name: /prompt/i });
    await userEvent.type(prompt, 'Hello @to');
    expect(screen.getByRole('listbox', { name: 'Characters' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox', { name: 'Characters' })).not.toBeInTheDocument();
    expect(useDraftStore.getState().prompt).toBe('Hello @to');
  });

  it('chooses a look from the chip', async () => {
    useAppStore.setState({ runwareVideoModel: WAN });
    useDraftStore.setState({ prompt: '@Mara waits at the bus stop' });
    renderWorkspace('reference');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Look for Mara' }), 'Rain coat');
    expect(useCastStore.getState().picks).toEqual([{ characterId: 'mara', lookId: 'look-rain' }]);
  });

  it('removing a typed character takes its handle out of the prompt', async () => {
    useDraftStore.setState({ prompt: '@Mara waits at the bus stop' });
    renderWorkspace();
    await userEvent.click(screen.getByRole('button', { name: 'Remove Mara from the scene' }));
    expect(useDraftStore.getState().prompt).toBe('Mara waits at the bus stop');
    expect(screen.queryAllByTestId('cast-chip')).toHaveLength(0);
  });
});

describe('compile at submit', () => {
  it('sends the compiled prompt and the cast images as a reference job, and remembers the cast', async () => {
    useDraftStore.setState({ prompt: '@Mara walks through the rain' });
    renderWorkspace('text');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Generate video/ }));
    });
    await waitFor(() => expect(providers.submitProviderVideo).toHaveBeenCalledTimes(1));

    const sent = providers.submitProviderVideo.mock.calls[0][0];
    expect(sent.inputMode).toBe('reference');
    expect(sent.prompt).toMatch(/^Mara is the person in Image 1, also shown in /);
    expect(sent.prompt).not.toContain('@Mara');
    // Master and the three angles; the outfit image only goes with its look.
    expect(sent.images).toHaveLength(4);
    expect(sent.images.every((image: string) => image.startsWith('data:image/webp'))).toBe(true);

    const job = useProviderJobsStore.getState().jobs[0];
    expect(job.inputMode).toBe('reference');
    expect(job.cast).toEqual({
      prompt: '@Mara walks through the rain',
      members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master', 'mara-left', 'mara-right', 'mara-profile'] }],
    });
  });

  it('sends a prompt without characters exactly as typed', async () => {
    useDraftStore.setState({ prompt: 'A lighthouse at dusk' });
    renderWorkspace('text');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Generate video/ }));
    });
    await waitFor(() => expect(providers.submitProviderVideo).toHaveBeenCalledTimes(1));
    const sent = providers.submitProviderVideo.mock.calls[0][0];
    expect(sent).toMatchObject({ prompt: 'A lighthouse at dusk', inputMode: 'text', model: LTX, images: [] });
    expect(useProviderJobsStore.getState().jobs[0].cast).toBeUndefined();
  });
});
