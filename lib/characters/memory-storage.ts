// lib/characters/memory-storage.ts
import type { CharacterStorage } from './storage';
import type { Character } from './types';

/**
 * Map-backed adapter. Exists because jsdom has no IndexedDB, so the store's
 * logic is exercised against this while the IndexedDB adapter is verified in a
 * real browser. It is also what a browser without IndexedDB falls back to.
 */
export function createMemoryCharacterStorage(
  seed: Character[] = []
): CharacterStorage & { size: () => number } {
  const characters = new Map<string, Character>(seed.map((character) => [character.id, character]));

  return {
    // Newest first, matching what the library renders.
    async list() {
      return [...characters.values()].sort((a, b) => b.createdAt - a.createdAt);
    },
    async get(id) {
      return characters.get(id);
    },
    async put(character) {
      characters.set(character.id, character);
    },
    async remove(id) {
      characters.delete(id);
    },
    size: () => characters.size,
  };
}
