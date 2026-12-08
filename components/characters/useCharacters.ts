'use client';

import { useEffect, useMemo } from 'react';

import { castableCharacters, rerollableCharacters, type CastableCharacter } from '@/lib/characters/cast';
import { installDevFakeScorer } from '@/lib/characters/wizard-deps';
import { useAccountStore } from '@/store/useAccountStore';
import { accountCharactersFor, useCharacterStore } from '@/store/useCharacterStore';

/**
 * The characters this person can use right now: the account's (when signed
 * in) and this browser's. Reading IndexedDB is cheap and loads no scorer, so
 * this is safe on every workspace; nothing heavy starts until a character is
 * actually used.
 */
export function useCastableCharacters(): { characters: CastableCharacter[]; rerollable: CastableCharacter[]; hydrated: boolean } {
  const hydrate = useCharacterStore((state) => state.hydrate);
  const loadAccount = useCharacterStore((state) => state.loadAccount);
  const browser = useCharacterStore((state) => state.browser);
  const hydrated = useCharacterStore((state) => state.hydrated);
  const ownerId = useAccountStore((state) => state.session?.account?.id ?? null);
  const epoch = useAccountStore((state) => state.epoch);
  const account = useCharacterStore((state) => accountCharactersFor(state, ownerId, epoch));

  useEffect(() => {
    installDevFakeScorer();
    void hydrate();
  }, [hydrate]);
  useEffect(() => {
    if (ownerId) void loadAccount(ownerId, epoch);
  }, [ownerId, epoch, loadAccount]);

  const characters = useMemo(() => castableCharacters(browser, account), [browser, account]);
  // Also the browser copies that "Add to account" hid, so an older shot can still be rerolled.
  const rerollable = useMemo(() => rerollableCharacters(browser, account), [browser, account]);
  return { characters, rerollable, hydrated };
}

/** Where a character saved now would go, as the footer says it. Re-renders when the session changes. */
export function useStorageLocation(): { home: 'account' | 'browser' | 'resolving'; text: string } {
  const status = useAccountStore((state) => state.status);
  const signedIn = useAccountStore((state) => Boolean(state.session?.account?.id));
  if (status === 'loading') return { home: 'resolving', text: 'Checking your account…' };
  return status === 'ready' && signedIn
    ? { home: 'account', text: 'Saved to your account.' }
    : { home: 'browser', text: 'Stored in this browser only.' };
}
