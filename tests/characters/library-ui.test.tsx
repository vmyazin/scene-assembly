// tests/characters/library-ui.test.tsx
/**
 * The character library (spec, "Library"): list, open and delete; the
 * one-way "Add to account" for a character made before signing in; and the
 * footer that says where characters are stored. No network: the account
 * client's calls are mocked and the browser storage is the memory adapter.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CloudCharacter } from '@/lib/account/contracts';

const client = vi.hoisted(() => ({
  listAccountCharacters: vi.fn(),
  addCharacterToAccount: vi.fn(),
  fetchAccountCharacterView: vi.fn(),
}));
vi.mock('@/lib/characters/account-client', async (original) => ({ ...(await original<typeof import('@/lib/characters/account-client')>()), ...client }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/characters', useSearchParams: () => new URLSearchParams() }));

import CharacterLibrary from '@/components/characters/CharacterLibrary';
import type { Character } from '@/lib/characters/types';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { useAccountStore } from '@/store/useAccountStore';
import { useCastStore } from '@/store/useCastStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';

import { MARA, TOMAS } from './fixtures';

// Whole-flow tests step through several dialogs with userEvent; under a full
// parallel run the default 5s is too tight (they take well under 1s alone).
vi.setConfig({ testTimeout: 20_000 });

const withBlobs = (character: Character): Character => ({
  ...character,
  views: character.views.map((view) => ({ ...view, blob: new Blob([view.id], { type: 'image/webp' }) })),
});

function cloud(overrides: Partial<CloudCharacter> = {}): CloudCharacter {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    clientId: 'mara',
    clientRevision: MARA.revision,
    ownerId: 'me',
    handle: 'Mara',
    name: 'Mara',
    origin: 'text',
    description: MARA.description,
    descriptionLockedAt: null,
    masterViewId: 'mara-master',
    masterLockedAt: 1,
    views: [{ id: 'mara-master', slot: 'master', mimeType: 'image/webp', bytes: 64, width: 512, height: 512, origin: 'upload', match: null, addedAt: 1, state: 'ready' }],
    looks: [],
    realPersonConsentAt: null,
    voiceConsentAt: null,
    visibility: 'private',
    scorer: null,
    ready: true,
    revision: 1,
    createdAt: 10,
    updatedAt: 10,
    ...overrides,
  };
}

let storage: ReturnType<typeof createMemoryCharacterStorage>;

beforeEach(() => {
  storage = createMemoryCharacterStorage([withBlobs(MARA), withBlobs(TOMAS)]);
  configureCharacterStorage(storage);
  useCharacterStore.setState({ browser: [withBlobs(MARA), withBlobs(TOMAS)], hydrated: true, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
  useCastStore.getState().clear();
  client.listAccountCharacters.mockResolvedValue([]);
  client.fetchAccountCharacterView.mockResolvedValue(new Blob(['x'], { type: 'image/webp' }));
});

afterEach(() => {
  vi.clearAllMocks();
  useCastStore.getState().clear();
});

describe('character library', () => {
  it('lists the browser characters and says they are stored in this browser', () => {
    render(<CharacterLibrary />);
    const cards = screen.getAllByRole('listitem').filter((item) => item.getAttribute('aria-label'));
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['Mara', 'Tomas']);
    expect(within(screen.getByRole('listitem', { name: 'Mara' })).getByText(/Great · 4 of 5 views · 1 look/)).toBeInTheDocument();
    expect(screen.getByTestId('library-storage')).toHaveTextContent('Stored in this browser only.');
    // A guest is never offered an upload.
    expect(screen.queryByRole('button', { name: /Add to account/ })).not.toBeInTheDocument();
  });

  it('shows an empty state with a way to start', () => {
    useCharacterStore.setState({ browser: [] });
    render(<CharacterLibrary />);
    expect(screen.getByText('No characters yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create a character' })).toBeInTheDocument();
  });

  it('opens a character', async () => {
    render(<CharacterLibrary />);
    await userEvent.click(within(screen.getByRole('listitem', { name: 'Tomas' })).getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tomas' });
    expect(within(dialog).getByText('@tomas · Stored in this browser only')).toBeInTheDocument();
    expect(within(dialog).getByText('Master image (locked)')).toBeInTheDocument();
  });

  it('deletes a character after confirming, and takes it out of the cast', async () => {
    useCastStore.getState().add('mara');
    render(<CharacterLibrary />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete Mara' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('It is removed from this browser.');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete character' }));

    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Mara' })).not.toBeInTheDocument());
    expect(storage.size()).toBe(1);
    expect(useCastStore.getState().picks).toEqual([]);
  });

  it('offers "Add to account" for a browser character once signed in, and says where each is saved', async () => {
    useAccountStore.getState().applySession({ account: { id: 'me', name: 'Me', email: 'me@example.test' }, googleEnabled: false, localSignIn: false, providers: [], connections: [] });
    client.addCharacterToAccount.mockResolvedValue({ character: cloud() });
    render(<CharacterLibrary />);

    const browserSection = await screen.findByRole('region', { name: 'On this browser only' });
    expect(screen.getByRole('region', { name: 'Your account' })).toHaveTextContent('No characters in your account yet.');
    expect(screen.getByTestId('library-storage')).toHaveTextContent('Saved to your account.');

    await userEvent.click(within(within(browserSection).getByRole('listitem', { name: 'Mara' })).getByRole('button', { name: /Add to account/ }));

    await waitFor(() => expect(client.addCharacterToAccount).toHaveBeenCalledTimes(1));
    expect(client.addCharacterToAccount.mock.calls[0][0]).toMatchObject({ id: 'mara' });
    // One-way: the browser copy stays, now marked as added.
    expect(await within(browserSection).findByText('In your account')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Your account' })).getByRole('listitem', { name: 'Mara' })).toBeInTheDocument();
    expect(storage.size()).toBe(2);
  });
});
