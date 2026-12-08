// lib/characters/idb-storage.ts
import { CHARACTER_DATABASE_NAME, type CharacterStorage } from './storage';
import type { Character } from './types';

/**
 * IndexedDB adapter for a guest's characters.
 *
 * Its own database, `scene-assembly-characters`, not a new object store in
 * `scene-assembly-gallery`:
 * - gallery eviction and "Clear library" act on the gallery database only, so
 *   neither can reach a character;
 * - the gallery is at version 1 and rejects when another tab blocks an
 *   upgrade, and a new database needs no upgrade of it.
 *
 * View blobs are stored inside the character record. IndexedDB holds Blobs
 * natively, and a full character is a few megabytes.
 *
 * jsdom has no IndexedDB, so this file is covered by a browser check rather
 * than unit tests; the rules about what may be stored live in `rules.ts` and
 * the store, both unit-tested against the memory adapter.
 */
const DATABASE_VERSION = 1;
const STORE_NAME = 'characters';
const CREATED_AT_INDEX = 'createdAt';

export function isCharacterIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error ?? new Error('IndexedDB request failed'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(CHARACTER_DATABASE_NAME, DATABASE_VERSION);
    open.onupgradeneeded = () => {
      const database = open.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex(CREATED_AT_INDEX, 'createdAt');
      }
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('IndexedDB could not be opened'));
    open.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  });
}

export function createIndexedDbCharacterStorage(): CharacterStorage {
  let database: Promise<IDBDatabase> | null = null;
  // A failed open is not remembered, so a later call can try again.
  const connect = () =>
    (database ??= openDatabase().catch((error) => {
      database = null;
      throw error;
    }));

  async function withStore<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const active = await connect();
    const transaction = active.transaction(STORE_NAME, mode);
    const result = await request(run(transaction.objectStore(STORE_NAME)));
    // Writes are not durable until the transaction itself completes.
    if (mode === 'readwrite') {
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
        transaction.onerror = () =>
          reject(transaction.error ?? new Error('IndexedDB transaction failed'));
      });
    }
    return result;
  }

  return {
    async list() {
      const characters = await withStore<Character[]>('readonly', (store) =>
        store.index(CREATED_AT_INDEX).getAll()
      );
      return characters.reverse(); // the index ascends; the library wants newest first
    },
    get: (id) => withStore('readonly', (store) => store.get(id)),
    put: (character) => withStore('readwrite', (store) => store.put(character)).then(() => undefined),
    remove: (id) => withStore('readwrite', (store) => store.delete(id)),
  };
}
