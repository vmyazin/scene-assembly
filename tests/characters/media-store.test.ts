// tests/characters/media-store.test.ts
/**
 * The browser side of the provider media cache in the character store:
 * recording an upload is not an edit, and removing a view or a character
 * deletes the copies made under the key held now (spec: "Provider cache").
 * Runware is reached only through the mocked route client.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const route = vi.hoisted(() => ({ releaseRunwareMedia: vi.fn() }));
vi.mock('@/lib/providers/browser', async (original) => ({ ...(await original<typeof import('@/lib/providers/browser')>()), ...route }));

import { clearSessionMedia, rememberSessionMedia, releaseSessionMedia, sessionMediaRefs } from '@/lib/characters/media-release';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import { guestConnection } from '@/lib/characters/provider-media';
import type { Character, ProviderMediaRef } from '@/lib/characters/types';
import { useAppStore } from '@/store/useAppStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';

import { MARA } from './fixtures';

const KEY = 'rw-browser-key';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let storage: ReturnType<typeof createMemoryCharacterStorage>;
const store = () => useCharacterStore.getState();
const mara = () => store().browser.find((item) => item.id === 'mara')!;

async function ref(viewId: string, n: number, key = KEY): Promise<ProviderMediaRef> {
  return { provider: 'runware', connection: await guestConnection('runware', key), viewId, contentHash: String(n).repeat(64).slice(0, 64), kind: 'media-uuid', remoteId: id(n), createdAt: 1 };
}

async function seed(character: Character = MARA) {
  await storage.put(character);
  useCharacterStore.setState({ browser: [character], hydrated: true, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
}

/**
 * Release runs after the write, without being awaited. It hashes the key with
 * `crypto.subtle` first, which can take longer than one macrotask under a full
 * parallel run, so a call that must happen is waited for with `vi.waitFor`.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  route.releaseRunwareMedia.mockReset().mockResolvedValue(undefined);
  storage = createMemoryCharacterStorage();
  configureCharacterStorage(storage);
  useAppStore.setState({ runwareApiKey: KEY });
  clearSessionMedia();
  await seed();
});
afterEach(() => clearSessionMedia());

describe('recording provider copies', () => {
  it('keeps the id with the character, durably, without making a new revision', async () => {
    await store().recordProviderMedia('mara', await ref('mara-master', 1));

    expect(mara().providerMedia.map((entry) => entry.remoteId)).toEqual([id(1)]);
    expect(mara().revision).toBe(MARA.revision);
    expect(mara().updatedAt).toBe(MARA.updatedAt);
    expect((await storage.get('mara'))?.providerMedia).toHaveLength(1);
  });

  it('ignores a view the character does not have, and a character that is gone', async () => {
    await store().recordProviderMedia('mara', await ref('no-such-view', 1));
    await store().recordProviderMedia('nobody', await ref('mara-master', 2));
    expect(mara().providerMedia).toEqual([]);
  });

  it('forgets entries a provider refused', async () => {
    await store().recordProviderMedia('mara', await ref('mara-master', 1));
    await store().recordProviderMedia('mara', await ref('mara-left', 2));
    await store().forgetProviderMedia('mara', (entry) => entry.remoteId === id(1));
    expect(mara().providerMedia.map((entry) => entry.remoteId)).toEqual([id(2)]);
  });
});

describe('invalidation', () => {
  it('removing a view deletes its copy made under this key, and keeps the rest', async () => {
    await store().recordProviderMedia('mara', await ref('mara-master', 1));
    await store().recordProviderMedia('mara', await ref('mara-left', 2));
    await store().removeBrowserView('mara', 'mara-left');
    await settle();

    expect(mara().providerMedia.map((entry) => entry.viewId)).toEqual(['mara-master']);
    await vi.waitFor(() => expect(route.releaseRunwareMedia).toHaveBeenCalledWith({ apiKey: KEY, media: [id(2)] }));
  });

  it('deleting a character deletes every copy made under this key, and only forgets the others', async () => {
    await store().recordProviderMedia('mara', await ref('mara-master', 1));
    await store().recordProviderMedia('mara', await ref('mara-left', 2, 'a-key-no-longer-here'));
    await store().removeBrowser('mara');
    await settle();

    expect(store().browser).toEqual([]);
    await vi.waitFor(() => expect(route.releaseRunwareMedia).toHaveBeenCalledTimes(1));
    expect(route.releaseRunwareMedia).toHaveBeenCalledWith({ apiKey: KEY, media: [id(1)] });
  });

  it('dropping a look drops its outfit image and that image\'s copy', async () => {
    await store().recordProviderMedia('mara', await ref('mara-look-rain', 3));
    await store().updateBrowser('mara', { looks: [] });
    await settle();
    expect(mara().providerMedia).toEqual([]);
    await vi.waitFor(() => expect(route.releaseRunwareMedia).toHaveBeenCalledWith({ apiKey: KEY, media: [id(3)] }));
  });

  it('makes no provider call without a key in this browser', async () => {
    useAppStore.setState({ runwareApiKey: '' });
    await store().recordProviderMedia('mara', await ref('mara-master', 1));
    await store().removeBrowser('mara');
    await settle();
    expect(route.releaseRunwareMedia).not.toHaveBeenCalled();
  });

  it('releases an account character\'s copies this tab made with a browser key', async () => {
    rememberSessionMedia('acct', [await ref('v1', 4), await ref('v2', 5)]);
    releaseSessionMedia('acct', 'v1');
    await vi.waitFor(() => expect(route.releaseRunwareMedia).toHaveBeenCalledWith({ apiKey: KEY, media: [id(4)] }));
    expect(sessionMediaRefs('acct').map((entry) => entry.viewId)).toEqual(['v2']);
    releaseSessionMedia('acct');
    await vi.waitFor(() => expect(route.releaseRunwareMedia).toHaveBeenLastCalledWith({ apiKey: KEY, media: [id(5)] }));
    expect(sessionMediaRefs('acct')).toEqual([]);
  });
});
