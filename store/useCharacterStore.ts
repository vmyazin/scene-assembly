// store/useCharacterStore.ts
import { create } from 'zustand';

import type { CloudCharacter } from '@/lib/account/contracts';
import {
  AccountCharacterError,
  addAccountCharacterView,
  addCharacterToAccount,
  createAccountCharacter,
  currentAccountScope,
  deleteAccountCharacter,
  listAccountCharacters,
  removeAccountCharacterView,
  scopeIsCurrent,
  updateAccountCharacter,
  type AccountScope,
  type AddedToAccount,
} from '@/lib/characters/account-client';
import { handleKey } from '@/lib/characters/handle';
import { createIndexedDbCharacterStorage, isCharacterIndexedDbAvailable } from '@/lib/characters/idb-storage';
import { releaseProviderMedia, releaseSessionMedia } from '@/lib/characters/media-release';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { orphanedMediaRefs, withMediaRef } from '@/lib/characters/provider-media';
import {
  CharacterRuleError,
  assertCharacterEdit,
  assertNewCharacter,
  assertViewJoins,
  assertViewShape,
  type CharacterEdit,
} from '@/lib/characters/rules';
import type { CharacterStorage } from '@/lib/characters/storage';
import type { Character, CharacterView, ProviderMediaRef } from '@/lib/characters/types';
import { useAccountStore } from '@/store/useAccountStore';

/** A view as the browser holds it: always with its bytes. */
export type StoredView = CharacterView & { blob: Blob };

/** What the wizard hands over. The store fills in everything that is not a choice. */
export interface NewCharacter
  extends Pick<Character, 'id' | 'handle' | 'name' | 'origin' | 'description' | 'descriptionLockedAt' | 'masterViewId' | 'realPersonConsentAt' | 'scorer' | 'looks'> {
  views: StoredView[];
}

export type CharacterHome = 'account' | 'browser';

export interface CreatedCharacter {
  home: CharacterHome;
  /** The saved character's id: the account's id when `home` is 'account'. */
  id: string;
  handleChanged?: { requested: string; assigned: string };
  /** Set when the person is signed in but the server cannot store characters yet, so this one went to the browser. */
  accountUnavailable?: true;
}

interface CharacterState {
  /**
   * Characters held in this browser: a guest's whole library, and the
   * "On this browser only" group once signed in. Durability comes from
   * IndexedDB, not zustand persist, because the views are Blobs.
   */
  browser: Character[];
  hydrated: boolean;
  /** Set when the browser refuses to read or write characters. */
  storageError: string | null;
  /**
   * Whether the browser agreed to keep this data. `false` means it may clear
   * characters under storage pressure, and the library says so. Null until asked.
   */
  persisted: boolean | null;

  /**
   * The signed-in account's characters. Memory only, and tied to one owner and
   * epoch like every account read, so one account's cast can never appear
   * under another. Undefined until loaded.
   */
  accountScope: string | null;
  account: CloudCharacter[] | undefined;
  accountError: string | null;

  hydrate: () => Promise<void>;
  loadAccount: (ownerId: string, epoch: number, force?: boolean) => Promise<void>;
  /** Forgets the account's cast. Called on sign-out and whenever the session changes. */
  clearAccount: () => void;

  /** Saves a new character where this session keeps them: the account when signed in, this browser otherwise. */
  create: (draft: NewCharacter) => Promise<CreatedCharacter>;

  updateBrowser: (id: string, edit: CharacterEdit) => Promise<Character>;
  addBrowserView: (id: string, view: StoredView) => Promise<Character>;
  removeBrowserView: (id: string, viewId: string) => Promise<Character>;
  removeBrowser: (id: string) => Promise<void>;

  updateAccount: (id: string, edit: CharacterEdit) => Promise<CloudCharacter>;
  addAccountView: (id: string, view: StoredView) => Promise<CloudCharacter>;
  removeAccountView: (id: string, viewId: string) => Promise<CloudCharacter>;
  removeAccount: (id: string) => Promise<void>;

  /** The explicit, one-way "Add to account". The browser copy stays and stays independent. */
  addToAccount: (browserId: string) => Promise<AddedToAccount>;

  /**
   * The provider media cache of a browser character (lib/characters/provider-media.ts).
   * Not an edit: `revision` and `updatedAt` stay, so "Add to account" never sees
   * a cached upload as a change. A character that is gone, or a view it no
   * longer has, is ignored.
   */
  recordProviderMedia: (id: string, ref: ProviderMediaRef) => Promise<void>;
  /** Drop cache entries a provider refused. Their copies are already unreachable. */
  forgetProviderMedia: (id: string, remove: (ref: ProviderMediaRef) => boolean) => Promise<void>;
}

/** Chosen once so tests can swap in the memory adapter before anything hydrates. */
let storage: CharacterStorage | null = null;

export function characterStorage(): CharacterStorage {
  return (storage ??= isCharacterIndexedDbAvailable()
    ? createIndexedDbCharacterStorage()
    : createMemoryCharacterStorage());
}

/** Test seam: point the store at an adapter of the caller's choosing. */
export function configureCharacterStorage(next: CharacterStorage) {
  storage = next;
}

/**
 * Where a character saved right now would go. `resolving` means the session
 * has not answered yet: saving then would file a signed-in person's character
 * in the browser by accident, so `create` waits to be asked again instead.
 * An account service that cannot be reached leaves the studio a guest, as it
 * does everywhere else.
 */
export function characterHome(): CharacterHome | 'resolving' {
  const account = useAccountStore.getState();
  if (account.status === 'loading') return 'resolving';
  return account.status === 'ready' && account.session?.account?.id ? 'account' : 'browser';
}

/** A fresh stable id for a character, a view or a look. */
export function newCharacterId(): string {
  return crypto.randomUUID();
}

const scopeKey = (ownerId: string, epoch: number) => `${ownerId}:${epoch}`;
const SIGNED_OUT = 'Sign in to change your account\'s characters.';
const STORAGE_FAILED = 'This browser could not save the character. It may be out of storage.';

function fail(message: string, code: CharacterRuleError['code']): never {
  throw new CharacterRuleError(message, code);
}

/**
 * Whether the browser will keep characters under storage pressure. Asked when
 * the first character is saved; the app requests it nowhere else. A browser
 * that declines still saves the character.
 */
async function requestPersistence(): Promise<boolean | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return null;
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}

async function isPersisted(): Promise<boolean | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persisted) return null;
    return await navigator.storage.persisted();
  } catch {
    return null;
  }
}

/**
 * Browser writes run one at a time. Each one reads the character, changes it
 * and writes it back, and two of those interleaved would lose an edit.
 */
let writes: Promise<unknown> = Promise.resolve();
function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = writes.then(run, run);
  writes = next.catch(() => undefined);
  return next;
}

let inflight: { scope: string; promise: Promise<void> } | null = null;

export const useCharacterStore = create<CharacterState>((set, get) => {
  function localCharacter(id: string): Character {
    const character = get().browser.find((item) => item.id === id);
    if (!character) fail('That character is no longer in this browser.', 'invalid_character');
    return character;
  }

  function assertFreeHandle(handle: string, exceptId?: string) {
    if (get().browser.some((item) => item.id !== exceptId && handleKey(item.handle) === handleKey(handle))) {
      fail(`@${handle} is already another character's handle.`, 'handle_taken');
    }
  }

  async function write(character: Character): Promise<Character> {
    try {
      await characterStorage().put(character);
    } catch (error) {
      set({ storageError: STORAGE_FAILED });
      throw error;
    }
    set((state) => ({
      storageError: null,
      browser: [character, ...state.browser.filter((item) => item.id !== character.id)].sort((a, b) => b.createdAt - a.createdAt),
    }));
    return character;
  }

  /**
   * Change one browser character and write it back, as its next revision.
   * Provider copies of any view the change removed are deleted, best effort,
   * once the character is saved without them.
   */
  function revise(id: string, change: (current: Character) => Character): Promise<Character> {
    return serial(async () => {
      const current = localCharacter(id);
      const next = change(current);
      // Whatever the change did, these two never move.
      if (next.masterViewId !== current.masterViewId || !next.views.some((view) => view.id === current.masterViewId)) {
        fail('The master image is locked. A different face is a different character.', 'master_locked');
      }
      const { kept, removed } = orphanedMediaRefs({ views: next.views, providerMedia: next.providerMedia ?? [] });
      const saved = await write({ ...next, providerMedia: kept, revision: current.revision + 1, updatedAt: Date.now() });
      if (removed.length) void releaseProviderMedia(removed);
      return saved;
    });
  }

  /** Rewrite a browser character's cache without making it a new revision. */
  function recache(id: string, change: (refs: ProviderMediaRef[], current: Character) => ProviderMediaRef[]): Promise<void> {
    return serial(async () => {
      const current = get().browser.find((item) => item.id === id);
      if (!current) return;
      const refs = change(current.providerMedia ?? [], current);
      if (refs === current.providerMedia) return;
      await write({ ...current, providerMedia: refs });
    });
  }

  /** The account as it is now, or a refusal. Captured once per operation. */
  function accountScope(): AccountScope {
    const scope = currentAccountScope();
    if (!scope) throw new AccountCharacterError(SIGNED_OUT, 'account_changed');
    return scope;
  }

  /** Put the account's answer in the list, unless the session moved on while it was in flight. */
  function applyAccount(scope: AccountScope, change: (characters: CloudCharacter[]) => CloudCharacter[]) {
    if (!scopeIsCurrent(scope)) return;
    const key = scopeKey(scope.ownerId, scope.epoch);
    set((state) => ({ accountScope: key, accountError: null, account: change(state.accountScope === key ? state.account ?? [] : []) }));
  }

  const upsert = (character: CloudCharacter) => (characters: CloudCharacter[]) =>
    [character, ...characters.filter((item) => item.id !== character.id)].sort((a, b) => b.createdAt - a.createdAt);

  function accountCharacter(scope: AccountScope, id: string): CloudCharacter {
    const state = get();
    const character = state.accountScope === scopeKey(scope.ownerId, scope.epoch) ? state.account?.find((item) => item.id === id) : undefined;
    if (!character) throw new AccountCharacterError('That character is not in your account.', 'not_found');
    return character;
  }

  /** A stale edit comes back with the account's current copy. Keep it, so the editor reloads from the answer. */
  async function reconciled<T>(scope: AccountScope, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AccountCharacterError && error.character) applyAccount(scope, upsert(error.character));
      throw error;
    }
  }

  return {
    browser: [],
    hydrated: false,
    storageError: null,
    persisted: null,
    accountScope: null,
    account: undefined,
    accountError: null,

    hydrate: async () => {
      if (get().hydrated) return;
      try {
        const browser = await characterStorage().list();
        set({ browser, hydrated: true, persisted: browser.length ? await isPersisted() : null });
      } catch {
        // A blocked or unavailable database must not take the studio down with it.
        set({ browser: [], hydrated: true, storageError: 'Characters saved in this browser are unavailable.' });
      }
    },

    loadAccount: async (ownerId, epoch, force = false) => {
      const scope = scopeKey(ownerId, epoch);
      if (!force && get().accountScope === scope && get().account) return;
      if (inflight?.scope === scope) return inflight.promise;
      const request: AccountScope = { ownerId, epoch };
      const promise = listAccountCharacters(request)
        .then((characters) => {
          if (scopeIsCurrent(request)) set({ accountScope: scope, account: characters, accountError: null });
        })
        .catch((error) => {
          if (!scopeIsCurrent(request)) return;
          set((state) => ({
            accountScope: scope,
            // A failed refresh keeps what this same account already showed.
            account: state.accountScope === scope ? state.account : undefined,
            accountError: error instanceof Error ? error.message : 'Your characters could not be loaded.',
          }));
        })
        .finally(() => {
          if (inflight?.promise === promise) inflight = null;
        });
      inflight = { scope, promise };
      return promise;
    },

    clearAccount: () => set({ accountScope: null, account: undefined, accountError: null }),

    create: async (draft) => {
      const now = Date.now();
      const views = draft.views.map((view) => ({ ...view, bytes: view.blob.size, mimeType: view.blob.type || view.mimeType }));
      const character: Character = {
        id: draft.id,
        handle: draft.handle,
        name: draft.name,
        origin: draft.origin,
        description: draft.description,
        descriptionLockedAt: draft.descriptionLockedAt,
        masterViewId: draft.masterViewId,
        masterLockedAt: now,
        views,
        looks: draft.looks,
        realPersonConsentAt: draft.realPersonConsentAt,
        voiceConsentAt: null,
        visibility: 'private',
        scorer: draft.scorer,
        providerMedia: [],
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      // The same rules for both homes, checked before anything leaves this function.
      assertNewCharacter(character);
      if (draft.views.some((view) => !view.blob)) fail('Add a master image first.', 'invalid_view');

      const home = characterHome();
      if (home === 'resolving') throw new AccountCharacterError('Your account is still loading. Try again in a moment.', 'account_changed');
      const scope = home === 'account' ? currentAccountScope() : null;
      let accountUnavailable = false;
      if (scope) {
        try {
          const added = await createAccountCharacter(scope, character);
          applyAccount(scope, upsert(added.character));
          return { home: 'account', id: added.character.id, ...(added.handleChanged ? { handleChanged: added.handleChanged } : {}) };
        } catch (error) {
          // An older server without the characters routes: keep the character in this browser rather than lose it.
          if (!(error instanceof AccountCharacterError && error.reason === 'unavailable')) throw error;
          accountUnavailable = true;
        }
      }

      return serial(async () => {
        assertFreeHandle(character.handle);
        if (get().browser.some((item) => item.id === character.id)) fail('This character is already saved.', 'invalid_character');
        const first = get().browser.length === 0;
        await write(character);
        if (first || get().persisted === null) set({ persisted: await requestPersistence() });
        return { home: 'browser' as const, id: character.id, ...(accountUnavailable ? { accountUnavailable: true as const } : {}) };
      });
    },

    updateBrowser: (id, edit) =>
      revise(id, (current) => {
        assertCharacterEdit(current, edit);
        if (edit.handle !== undefined) assertFreeHandle(edit.handle, id);
        const looks = edit.looks ?? current.looks;
        const keptLookViews = new Set(looks.flatMap((look) => (look.viewId ? [look.viewId] : [])));
        return {
          ...current,
          name: edit.name ?? current.name,
          handle: edit.handle ?? current.handle,
          description: edit.description ?? current.description,
          descriptionLockedAt: current.descriptionLockedAt ?? (edit.lockDescription ? Date.now() : null),
          looks,
          // An outfit image no look points at any more would only take up space.
          views: current.views.filter((view) => view.slot !== 'look' || keptLookViews.has(view.id)),
        };
      }),

    addBrowserView: (id, view) =>
      revise(id, (current) => {
        const stored = { ...view, bytes: view.blob.size, mimeType: view.blob.type || view.mimeType };
        assertViewShape(stored);
        assertViewJoins(stored, current.views);
        return { ...current, views: [...current.views, stored] };
      }),

    removeBrowserView: (id, viewId) =>
      revise(id, (current) => {
        if (viewId === current.masterViewId) fail('The master image is locked. A different face is a different character.', 'master_locked');
        if (!current.views.some((view) => view.id === viewId)) fail('That view is not part of this character.', 'invalid_view');
        return {
          ...current,
          views: current.views.filter((view) => view.id !== viewId),
          looks: current.looks.map((look) => (look.viewId === viewId ? { id: look.id, label: look.label, description: look.description } : look)),
        };
      }),

    removeBrowser: (id) =>
      serial(async () => {
        const media = get().browser.find((item) => item.id === id)?.providerMedia ?? [];
        try {
          await characterStorage().remove(id);
        } catch (error) {
          set({ storageError: STORAGE_FAILED });
          throw error;
        }
        set((state) => ({ browser: state.browser.filter((item) => item.id !== id) }));
        if (media.length) void releaseProviderMedia(media);
      }),

    updateAccount: async (id, edit) => {
      const scope = accountScope();
      const current = accountCharacter(scope, id);
      assertCharacterEdit(current, edit);
      const saved = await reconciled(scope, () => updateAccountCharacter(scope, id, { ...edit, revision: current.revision }));
      applyAccount(scope, upsert(saved));
      return saved;
    },

    addAccountView: async (id, view) => {
      const scope = accountScope();
      const current = accountCharacter(scope, id);
      const stored = { ...view, bytes: view.blob.size, mimeType: view.blob.type || view.mimeType };
      assertViewShape(stored);
      assertViewJoins(stored, current.views);
      const saved = await reconciled(scope, () => addAccountCharacterView(scope, id, current.revision, stored));
      applyAccount(scope, upsert(saved));
      return saved;
    },

    removeAccountView: async (id, viewId) => {
      const scope = accountScope();
      const current = accountCharacter(scope, id);
      const saved = await reconciled(scope, () => removeAccountCharacterView(scope, id, viewId, current.revision));
      applyAccount(scope, upsert(saved));
      // The account deletes its own provider copies; these are the ones a browser key made in this tab.
      releaseSessionMedia(id, viewId);
      return saved;
    },

    removeAccount: async (id) => {
      const scope = accountScope();
      await deleteAccountCharacter(scope, id);
      applyAccount(scope, (characters) => characters.filter((item) => item.id !== id));
      releaseSessionMedia(id);
    },

    addToAccount: async (browserId) => {
      const scope = accountScope();
      const added = await addCharacterToAccount(localCharacter(browserId), scope);
      applyAccount(scope, upsert(added.character));
      return added;
    },

    recordProviderMedia: (id, ref) =>
      recache(id, (refs, current) => (current.views.some((view) => view.id === ref.viewId) ? withMediaRef(refs, ref) : refs)),

    forgetProviderMedia: (id, remove) =>
      recache(id, (refs) => {
        const kept = refs.filter((ref) => !remove(ref));
        return kept.length === refs.length ? refs : kept;
      }),
  };
});

const NO_CHARACTERS: CloudCharacter[] = [];

/**
 * The account's characters for one owner and epoch, and nothing for any other.
 * Components select through this, so a list that outlived its session is never
 * shown even for the frame before it is cleared.
 */
export function accountCharactersFor(
  state: Pick<CharacterState, 'accountScope' | 'account'>,
  ownerId: string | null | undefined,
  epoch: number
): CloudCharacter[] {
  if (!ownerId || state.accountScope !== scopeKey(ownerId, epoch)) return NO_CHARACTERS;
  return state.account ?? NO_CHARACTERS;
}

/**
 * Sign-out, a switch of account, or any session change clears the account's
 * cast from memory at once. Browser characters are untouched: they belong to
 * the browser, not to a session.
 */
useAccountStore.subscribe((account) => {
  const { accountScope } = useCharacterStore.getState();
  if (accountScope === null) return;
  const ownerId = account.session?.account?.id;
  if (!ownerId || accountScope !== scopeKey(ownerId, account.epoch)) useCharacterStore.getState().clearAccount();
});
