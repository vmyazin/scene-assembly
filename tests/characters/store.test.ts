// tests/characters/store.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CloudCharacter } from '@/lib/account/contracts';

const client = vi.hoisted(() => ({
  listAccountCharacters: vi.fn(),
  createAccountCharacter: vi.fn(),
  addCharacterToAccount: vi.fn(),
  updateAccountCharacter: vi.fn(),
  deleteAccountCharacter: vi.fn(),
  addAccountCharacterView: vi.fn(),
  removeAccountCharacterView: vi.fn(),
}));
// The network calls are replaced; the owner and epoch guards are the real ones.
vi.mock('@/lib/characters/account-client', async (original) => ({ ...(await original<typeof import('@/lib/characters/account-client')>()), ...client }));

import { AccountCharacterError } from '@/lib/characters/account-client';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { CharacterRuleError } from '@/lib/characters/rules';
import type { CharacterStorage } from '@/lib/characters/storage';
import type { ViewSlot } from '@/lib/characters/types';
import { useAccountStore } from '@/store/useAccountStore';
import {
  accountCharactersFor,
  characterHome,
  configureCharacterStorage,
  useCharacterStore,
  type NewCharacter,
  type StoredView,
} from '@/store/useCharacterStore';

import { MARA } from './fixtures';

let storage: ReturnType<typeof createMemoryCharacterStorage>;
const store = () => useCharacterStore.getState();

function stored(id: string, slot: ViewSlot, match: number | null = slot === 'master' || slot === 'look' ? null : 0.7): StoredView {
  const blob = new Blob([new Uint8Array(64)], { type: 'image/webp' });
  return { id, slot, mimeType: 'image/webp', bytes: blob.size, width: 512, height: 512, origin: 'upload', match, addedAt: 1, blob };
}

function draft(overrides: Partial<NewCharacter> = {}): NewCharacter {
  return {
    id: 'mara',
    handle: 'Mara',
    name: 'Mara',
    origin: 'text',
    description: 'Short dark hair, narrow face.',
    descriptionLockedAt: null,
    masterViewId: 'mara-master',
    realPersonConsentAt: null,
    scorer: null,
    looks: [],
    views: [stored('mara-master', 'master')],
    ...overrides,
  };
}

function cloud(overrides: Partial<CloudCharacter> = {}): CloudCharacter {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    clientId: 'mara',
    clientRevision: 1,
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

function signIn(id = 'me') {
  useAccountStore.getState().applySession({ account: { id, name: 'Me', email: 'me@example.test' }, googleEnabled: false, localSignIn: false, providers: [], connections: [] });
  return useAccountStore.getState().epoch;
}

const ruleCode = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    if (error instanceof CharacterRuleError) return error.code;
    throw error;
  }
  return null;
};

beforeEach(() => {
  Object.values(client).forEach((mock) => mock.mockReset());
  storage = createMemoryCharacterStorage();
  configureCharacterStorage(storage);
  useCharacterStore.setState({ browser: [], hydrated: false, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
});
afterEach(() => vi.unstubAllGlobals());

describe('browser characters (guest)', () => {
  it('loads what durable storage already holds, newest first, and only once', async () => {
    await storage.put({ ...MARA, id: 'older', handle: 'older', createdAt: 1 });
    await storage.put({ ...MARA, id: 'newer', handle: 'newer', createdAt: 2 });
    const list = vi.spyOn(storage, 'list');

    await store().hydrate();
    await store().hydrate();

    expect(store().browser.map((item) => item.id)).toEqual(['newer', 'older']);
    expect(list).toHaveBeenCalledOnce();
  });

  it('survives a database that will not open', async () => {
    configureCharacterStorage({ ...storage, list: () => Promise.reject(new Error('blocked')) } as CharacterStorage);

    await store().hydrate();

    expect(store().hydrated).toBe(true);
    expect(store().browser).toEqual([]);
    expect(store().storageError).toBe('Characters saved in this browser are unavailable.');
  });

  it('saves a new character in this browser, private, at revision 1, with its master locked', async () => {
    const created = await store().create(draft());

    expect(created).toEqual({ home: 'browser', id: 'mara' });
    const saved = await storage.get('mara');
    expect(saved).toMatchObject({ id: 'mara', handle: 'Mara', visibility: 'private', revision: 1, voiceConsentAt: null, providerMedia: [], masterViewId: 'mara-master' });
    expect(saved?.ownerId).toBeUndefined();
    expect(saved?.masterLockedAt).toBeGreaterThan(0);
    expect(saved?.views[0].blob).toBeInstanceOf(Blob);
    expect(store().browser).toEqual([saved]);
    expect(client.createAccountCharacter).not.toHaveBeenCalled();
  });

  it('asks the browser to keep the data when the first character is saved, and saves either way', async () => {
    const persist = vi.fn().mockResolvedValue(false);
    vi.stubGlobal('navigator', { storage: { persist } });

    await store().create(draft());

    expect(persist).toHaveBeenCalledOnce();
    expect(store().persisted).toBe(false);
    expect(storage.size()).toBe(1);
  });

  it('gates saving on the real-person consent checkbox for photo and one-image starts', async () => {
    for (const origin of ['photos', 'one-image'] as const) {
      expect(await ruleCode(() => store().create(draft({ origin, realPersonConsentAt: null })))).toBe('consent_required');
    }
    expect(storage.size()).toBe(0);

    await store().create(draft({ origin: 'photos', realPersonConsentAt: 1_700_000_000_000 }));
    expect((await storage.get('mara'))?.realPersonConsentAt).toBe(1_700_000_000_000);
  });

  it('refuses a handle another browser character already has, in any case', async () => {
    await store().create(draft());

    expect(await ruleCode(() => store().create(draft({ id: 'other', handle: 'MARA', masterViewId: 'o', views: [stored('o', 'master')] })))).toBe('handle_taken');
    expect(await ruleCode(() => store().create(draft({ id: 'other', handle: 'Image1', masterViewId: 'o', views: [stored('o', 'master')] })))).toBe('invalid_handle');
    expect(storage.size()).toBe(1);
  });

  it('edits the name and looks as a new revision', async () => {
    await store().create(draft());

    const edited = await store().updateBrowser('mara', { name: 'Mara O.', looks: [{ id: 'coat', label: 'Coat', description: 'A yellow coat.' }] });

    expect(edited).toMatchObject({ name: 'Mara O.', revision: 2, looks: [{ id: 'coat' }] });
    expect(await storage.get('mara')).toEqual(edited);
  });

  it('locks the description one way', async () => {
    await store().create(draft());

    const locked = await store().updateBrowser('mara', { description: 'Final words.', lockDescription: true });
    expect(locked.descriptionLockedAt).toBeGreaterThan(0);

    expect(await ruleCode(() => store().updateBrowser('mara', { description: 'Different words.' }))).toBe('description_locked');
    const renamed = await store().updateBrowser('mara', { name: 'M' });
    expect(renamed.description).toBe('Final words.');
    expect(renamed.descriptionLockedAt).toBe(locked.descriptionLockedAt);
  });

  it('never lets the master image be removed or replaced', async () => {
    await store().create(draft());

    expect(await ruleCode(() => store().removeBrowserView('mara', 'mara-master'))).toBe('master_locked');
    expect(await ruleCode(() => store().addBrowserView('mara', stored('second', 'master')))).toBe('master_locked');
    expect((await storage.get('mara'))?.views.map((view) => view.id)).toEqual(['mara-master']);
  });

  it('admits an angle at the threshold and refuses one below it', async () => {
    await store().create(draft());

    expect(await ruleCode(() => store().addBrowserView('mara', stored('left', 'three-quarter-left', 0.44)))).toBe('below_admission');
    const admitted = await store().addBrowserView('mara', stored('left', 'three-quarter-left', 0.45));

    expect(admitted.views.map((view) => view.id)).toEqual(['mara-master', 'left']);
    expect(admitted.revision).toBe(2);
    expect(await ruleCode(() => store().addBrowserView('mara', stored('left-again', 'three-quarter-left', 0.9)))).toBe('slot_taken');
  });

  it('drops an outfit image once no look points at it, and unlinks a look whose image is removed', async () => {
    await store().create(draft({
      views: [stored('mara-master', 'master'), stored('coat-image', 'look'), stored('hat-image', 'look')],
      looks: [{ id: 'coat', label: 'Coat', description: 'A coat.', viewId: 'coat-image' }, { id: 'hat', label: 'Hat', description: 'A hat.', viewId: 'hat-image' }],
    }));

    const unlinked = await store().removeBrowserView('mara', 'hat-image');
    expect(unlinked.looks.find((look) => look.id === 'hat')).toEqual({ id: 'hat', label: 'Hat', description: 'A hat.' });

    const fewer = await store().updateBrowser('mara', { looks: [{ id: 'hat', label: 'Hat', description: 'A hat.' }] });
    expect(fewer.views.map((view) => view.id)).toEqual(['mara-master']);
  });

  it('does not lose an edit when two are made at once', async () => {
    await store().create(draft());

    await Promise.all([
      store().updateBrowser('mara', { name: 'Renamed' }),
      store().addBrowserView('mara', stored('left', 'three-quarter-left')),
      store().addBrowserView('mara', stored('profile', 'profile')),
    ]);

    const saved = await storage.get('mara');
    expect(saved?.name).toBe('Renamed');
    expect(saved?.views.map((view) => view.id)).toEqual(['mara-master', 'left', 'profile']);
    expect(saved?.revision).toBe(4);
  });

  it('removes a character from this browser', async () => {
    await store().create(draft());
    await store().removeBrowser('mara');

    expect(storage.size()).toBe(0);
    expect(store().browser).toEqual([]);
  });

  it('refuses every account action for a guest', async () => {
    await store().create(draft());

    await expect(store().addToAccount('mara')).rejects.toMatchObject({ reason: 'account_changed' });
    await expect(store().removeAccount('x')).rejects.toBeInstanceOf(AccountCharacterError);
    expect(client.addCharacterToAccount).not.toHaveBeenCalled();
  });
});

describe('account characters (signed in)', () => {
  it('saves a new character to the account, not to this browser', async () => {
    const epoch = signIn();
    client.createAccountCharacter.mockResolvedValue({ character: cloud(), handleChanged: { requested: 'Mara', assigned: 'Mara_2' } });

    const created = await store().create(draft());

    expect(created).toEqual({ home: 'account', id: cloud().id, handleChanged: { requested: 'Mara', assigned: 'Mara_2' } });
    expect(client.createAccountCharacter).toHaveBeenCalledWith({ ownerId: 'me', epoch }, expect.objectContaining({ id: 'mara', visibility: 'private', revision: 1 }));
    expect(storage.size()).toBe(0);
    expect(accountCharactersFor(store(), 'me', epoch)).toEqual([cloud()]);
  });

  it('keeps the character in this browser when the server cannot store characters yet', async () => {
    signIn();
    client.createAccountCharacter.mockRejectedValue(new AccountCharacterError('Character storage isn\'t available on this server yet.', 'unavailable'));

    const created = await store().create(draft());

    expect(created).toEqual({ home: 'browser', id: 'mara', accountUnavailable: true });
    expect(storage.size()).toBe(1);
  });

  it('does not hide other account failures behind the browser fallback', async () => {
    signIn();
    client.createAccountCharacter.mockRejectedValue(new AccountCharacterError('full', 'capacity', 'capacity'));

    await expect(store().create(draft())).rejects.toMatchObject({ reason: 'capacity' });
    expect(storage.size()).toBe(0);
  });

  it('does not guess a home while the session is still resolving', async () => {
    useAccountStore.setState({ status: 'loading' });
    expect(characterHome()).toBe('resolving');

    await expect(store().create(draft())).rejects.toMatchObject({ reason: 'account_changed', message: 'Your account is still loading. Try again in a moment.' });
    expect(storage.size()).toBe(0);
    expect(client.createAccountCharacter).not.toHaveBeenCalled();

    // An account service that cannot be reached leaves the studio a guest.
    useAccountStore.setState({ status: 'unavailable' });
    expect(characterHome()).toBe('browser');
    expect((await store().create(draft())).home).toBe('browser');
  });

  it('applies the same rules before anything is sent', async () => {
    signIn();

    expect(await ruleCode(() => store().create(draft({ origin: 'photos', realPersonConsentAt: null })))).toBe('consent_required');
    expect(client.createAccountCharacter).not.toHaveBeenCalled();
  });

  it('reads the list once per owner and epoch, however many components ask', async () => {
    const epoch = signIn();
    client.listAccountCharacters.mockResolvedValue([cloud()]);

    await Promise.all([store().loadAccount('me', epoch), store().loadAccount('me', epoch)]);
    await store().loadAccount('me', epoch);

    expect(client.listAccountCharacters).toHaveBeenCalledTimes(1);
    expect(store().account).toEqual([cloud()]);
    await store().loadAccount('me', epoch, true);
    expect(client.listAccountCharacters).toHaveBeenCalledTimes(2);
  });

  it('throws away an answer that arrives after the session changed', async () => {
    const epoch = signIn();
    let answer: (characters: CloudCharacter[]) => void = () => undefined;
    client.listAccountCharacters.mockReturnValue(new Promise<CloudCharacter[]>((resolve) => { answer = resolve; }));

    const loading = store().loadAccount('me', epoch);
    signIn('someone-else');
    answer([cloud()]);
    await loading;

    expect(store().account).toBeUndefined();
    expect(accountCharactersFor(store(), 'someone-else', useAccountStore.getState().epoch)).toEqual([]);
  });

  it('keeps the list an account already showed when a refresh fails, and says why', async () => {
    const epoch = signIn();
    client.listAccountCharacters.mockResolvedValueOnce([cloud()]).mockRejectedValueOnce(new Error('offline'));

    await store().loadAccount('me', epoch);
    await store().loadAccount('me', epoch, true);

    expect(store().account).toEqual([cloud()]);
    expect(store().accountError).toBe('offline');
  });

  it('clears the account\'s cast from memory on sign-out, and leaves browser characters alone', async () => {
    await storage.put({ ...MARA, id: 'local', handle: 'local' });
    await store().hydrate();
    const epoch = signIn();
    client.listAccountCharacters.mockResolvedValue([cloud()]);
    await store().loadAccount('me', epoch);
    expect(store().account).toHaveLength(1);

    useAccountStore.getState().clear();

    expect(store().account).toBeUndefined();
    expect(store().accountScope).toBeNull();
    expect(store().browser.map((item) => item.id)).toEqual(['local']);
  });

  it('never shows one account\'s cast under another', async () => {
    const epoch = signIn();
    client.listAccountCharacters.mockResolvedValue([cloud()]);
    await store().loadAccount('me', epoch);

    expect(accountCharactersFor(store(), 'me', epoch)).toHaveLength(1);
    expect(accountCharactersFor(store(), 'someone-else', epoch)).toEqual([]);
    expect(accountCharactersFor(store(), 'me', epoch + 1)).toEqual([]);
    expect(accountCharactersFor(store(), null, epoch)).toEqual([]);

    signIn('someone-else');
    expect(store().account).toBeUndefined();
  });

  it('adds a browser character to the account only when asked, and keeps the browser copy', async () => {
    await store().create(draft());
    const epoch = signIn();
    expect(client.addCharacterToAccount).not.toHaveBeenCalled(); // signing in uploads nothing
    client.addCharacterToAccount.mockResolvedValue({ character: cloud() });

    const added = await store().addToAccount('mara');

    expect(client.addCharacterToAccount).toHaveBeenCalledWith(expect.objectContaining({ id: 'mara' }), { ownerId: 'me', epoch });
    expect(added.character.clientId).toBe('mara');
    expect(accountCharactersFor(store(), 'me', epoch)).toEqual([cloud()]);
    expect(storage.size()).toBe(1);
    expect(store().browser.map((item) => item.id)).toEqual(['mara']);
  });

  it('does not file an added character under an account that signed in meanwhile', async () => {
    await store().create(draft());
    signIn();
    let finish: (value: { character: CloudCharacter }) => void = () => undefined;
    client.addCharacterToAccount.mockReturnValue(new Promise((resolve) => { finish = resolve; }));

    const adding = store().addToAccount('mara');
    signIn('someone-else');
    finish({ character: cloud() });
    await adding;

    expect(store().account).toBeUndefined();
  });

  it('sends an edit with the revision it loaded, and reloads from a refused stale write', async () => {
    const epoch = signIn();
    client.listAccountCharacters.mockResolvedValue([cloud({ revision: 3 })]);
    await store().loadAccount('me', epoch);
    const id = cloud().id;

    client.updateAccountCharacter.mockResolvedValueOnce(cloud({ revision: 4, name: 'Mara O.' }));
    await store().updateAccount(id, { name: 'Mara O.' });
    expect(client.updateAccountCharacter).toHaveBeenLastCalledWith({ ownerId: 'me', epoch }, id, { name: 'Mara O.', revision: 3 });
    expect(store().account?.[0]).toMatchObject({ revision: 4, name: 'Mara O.' });

    const theirs = cloud({ revision: 9, name: 'Edited on a phone' });
    client.updateAccountCharacter.mockRejectedValueOnce(new AccountCharacterError('This character changed somewhere else. Reload it before editing.', 'revision_conflict', 'revision_conflict', theirs));
    await expect(store().updateAccount(id, { name: 'Mine' })).rejects.toMatchObject({ reason: 'revision_conflict' });
    expect(store().account?.[0]).toEqual(theirs);
  });

  it('refuses a locked description and a second master before asking the account', async () => {
    const epoch = signIn();
    client.listAccountCharacters.mockResolvedValue([cloud({ descriptionLockedAt: 5 })]);
    await store().loadAccount('me', epoch);

    expect(await ruleCode(() => store().updateAccount(cloud().id, { description: 'New words.' }))).toBe('description_locked');
    expect(await ruleCode(() => store().addAccountView(cloud().id, stored('second', 'master')))).toBe('master_locked');
    expect(await ruleCode(() => store().addAccountView(cloud().id, stored('left', 'three-quarter-left', 0.2)))).toBe('below_admission');
    expect(client.updateAccountCharacter).not.toHaveBeenCalled();
    expect(client.addAccountCharacterView).not.toHaveBeenCalled();
  });

  it('adds and removes a view, and deletes a character, through the account', async () => {
    const epoch = signIn();
    client.listAccountCharacters.mockResolvedValue([cloud()]);
    await store().loadAccount('me', epoch);
    const id = cloud().id;
    const left = stored('left', 'three-quarter-left');

    client.addAccountCharacterView.mockResolvedValue(cloud({ revision: 2 }));
    await store().addAccountView(id, left);
    expect(client.addAccountCharacterView).toHaveBeenCalledWith({ ownerId: 'me', epoch }, id, 1, expect.objectContaining({ id: 'left', bytes: 64 }));

    client.removeAccountCharacterView.mockResolvedValue(cloud({ revision: 3 }));
    await store().removeAccountView(id, 'left');
    expect(client.removeAccountCharacterView).toHaveBeenCalledWith({ ownerId: 'me', epoch }, id, 'left', 2);

    client.deleteAccountCharacter.mockResolvedValue(undefined);
    await store().removeAccount(id);
    expect(store().account).toEqual([]);
  });
});
