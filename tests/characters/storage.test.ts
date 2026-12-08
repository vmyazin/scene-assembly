// tests/characters/storage.test.ts
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { CHARACTER_DATABASE_NAME, characterBytes, type CharacterStorage } from '@/lib/characters/storage';
import { planEvictions } from '@/lib/gallery/eviction';
import { createMemoryGalleryStorage } from '@/lib/gallery/memory-storage';
import type { GalleryRecord } from '@/lib/gallery/storage';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';
import { configureGalleryStorage, useGalleryStore } from '@/store/useGalleryStore';

import { MARA, TOMAS, character } from './fixtures';

const source = (file: string) => readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
const MB = 1024 * 1024;

describe('memory character storage', () => {
  it('lists newest first and reads, replaces and removes by id', async () => {
    const storage = createMemoryCharacterStorage([{ ...MARA, createdAt: 1 }]);
    await storage.put({ ...TOMAS, createdAt: 2 });

    expect((await storage.list()).map((item) => item.id)).toEqual(['tomas', 'mara']);
    await storage.put({ ...MARA, createdAt: 1, name: 'Mara O.' });
    expect((await storage.get('mara'))?.name).toBe('Mara O.');
    expect(storage.size()).toBe(2);
    await storage.remove('mara');
    expect(await storage.get('mara')).toBeUndefined();
  });

  it('counts the bytes a character holds', () => {
    expect(characterBytes(MARA)).toBe(MARA.views.length * 1200);
    expect(characterBytes({ views: [{ ...MARA.views[0], blob: { size: 5000 } as Blob }] })).toBe(5000);
  });
});

describe('characters are out of the gallery\'s reach', () => {
  let characters: ReturnType<typeof createMemoryCharacterStorage>;
  let gallery: ReturnType<typeof createMemoryGalleryStorage>;

  beforeEach(async () => {
    characters = createMemoryCharacterStorage([MARA, TOMAS]);
    gallery = createMemoryGalleryStorage();
    configureCharacterStorage(characters);
    // A budget small enough that every result is evicted.
    configureGalleryStorage(gallery, { maxBytes: MB, maxCount: 1 });
    useGalleryStore.setState({ records: [], hydrated: false, storageError: null });
    useCharacterStore.setState({ browser: [], hydrated: false, storageError: null });
    await useCharacterStore.getState().hydrate();
  });

  it('keeps every character through "Clear library"', async () => {
    await useGalleryStore.getState().record({ kind: 'image', prompt: 'a', provider: 'gemini', controlValues: {}, mimeType: 'image/png', blob: { size: MB } as Blob });
    expect(gallery.size()).toBe(1);

    await useGalleryStore.getState().clear();

    expect(gallery.size()).toBe(0);
    expect(characters.size()).toBe(2);
    expect((await characters.list()).map((item) => item.id).sort()).toEqual(['mara', 'tomas']);
    expect(useCharacterStore.getState().browser).toHaveLength(2);
  });

  it('keeps every character through eviction, even when eviction removes pinned results', async () => {
    for (let index = 0; index < 6; index += 1) {
      await useGalleryStore.getState().record({ kind: 'image', prompt: `result ${index}`, provider: 'gemini', controlValues: {}, mimeType: 'image/png', blob: { size: MB } as Blob, pinned: true });
    }

    // The gallery is over both ceilings and has dropped results to get back under.
    expect(gallery.size()).toBeLessThan(6);
    expect(characters.size()).toBe(2);
    expect(useCharacterStore.getState().browser.map((item) => item.id).sort()).toEqual(['mara', 'tomas']);
  });

  it('gives planEvictions nothing but gallery records to plan over', () => {
    const records: GalleryRecord[] = Array.from({ length: 5 }, (_, index) => ({
      id: `r${index}`, kind: 'image', createdAt: index, prompt: '', provider: 'gemini', controlValues: {}, mimeType: 'image/png', blob: { size: MB } as Blob, bytes: MB,
    }));
    const plan = planEvictions(records, { maxBytes: MB, maxCount: 1 });
    const planned = [...plan.remove, ...plan.strip];

    expect(planned.length).toBeGreaterThan(0);
    // Every planned record is one of the gallery records that went in: the plan cannot name anything else.
    for (const record of planned) expect(records).toContain(record);
  });

  it('holds no clear() at all: nothing is one call away from deleting the whole cast', () => {
    const storage: CharacterStorage = characters;

    expect('clear' in storage).toBe(false);
    expect(source('lib/characters/idb-storage.ts')).not.toMatch(/\.clear\(/);
  });

  it('uses its own IndexedDB database, which the gallery adapter never opens', () => {
    expect(CHARACTER_DATABASE_NAME).toBe('scene-assembly-characters');
    const galleryAdapter = source('lib/gallery/idb-storage.ts');
    const characterAdapter = source('lib/characters/idb-storage.ts');

    expect(galleryAdapter).toContain("'scene-assembly-gallery'");
    expect(galleryAdapter).not.toContain('scene-assembly-characters');
    expect(galleryAdapter).not.toMatch(/characters/i);
    expect(characterAdapter).toContain('indexedDB.open(CHARACTER_DATABASE_NAME');
    expect(characterAdapter).not.toContain('scene-assembly-gallery\'');
    // And neither the gallery store nor eviction knows the character library exists.
    for (const file of ['store/useGalleryStore.ts', 'lib/gallery/eviction.ts', 'lib/gallery/memory-storage.ts']) {
      expect(source(file)).not.toMatch(/characters?\//i);
    }
  });

  it('keeps a character that is older than every result', async () => {
    const ancient = character({ id: 'old', name: 'Old', handle: 'old', createdAt: 1 });
    await characters.put(ancient);
    await useGalleryStore.getState().record({ kind: 'image', prompt: 'new', provider: 'gemini', controlValues: {}, mimeType: 'image/png', blob: { size: 2 * MB } as Blob });

    expect(await characters.get('old')).toEqual(ancient);
  });
});
