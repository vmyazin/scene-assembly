// lib/characters/storage.ts
import type { Character } from './types';

/** The IndexedDB database a guest's characters live in. Not the gallery's. */
export const CHARACTER_DATABASE_NAME = 'scene-assembly-characters';

/**
 * Everything the character library needs from durable browser storage.
 *
 * A port for the reason `GalleryStorage` is one: jsdom has no IndexedDB, so the
 * store's logic is tested against an in-memory adapter and the real one is
 * checked in a browser.
 *
 * Deliberately a different port, in a different database, from the gallery:
 * `planEvictions` drops the oldest results to stay under 500 MB and "Clear
 * library" empties the gallery store, and a character must never be collateral
 * in either. There is no `clear()` here on purpose. Nothing in the app should
 * be one call away from deleting the whole cast.
 */
export interface CharacterStorage {
  list(): Promise<Character[]>;
  get(id: string): Promise<Character | undefined>;
  put(character: Character): Promise<void>;
  remove(id: string): Promise<void>;
}

/** Bytes a character's views occupy in the browser. */
export function characterBytes(character: Pick<Character, 'views'>): number {
  return character.views.reduce((total, view) => total + (view.blob?.size ?? view.bytes), 0);
}
