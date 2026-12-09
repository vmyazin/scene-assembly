// lib/characters/browser-media.ts
/**
 * The studio's side of the provider media cache: cast images sent to Runware as
 * stored-media ids from a key held in this browser. Browser only.
 *
 * A browser character keeps its ids on the character (`providerMedia`, in
 * IndexedDB), scoped to a hash of the key. An account character used with a
 * browser key keeps them for this tab (`media-release.ts`). An account job does
 * none of this: the Worker resolves its own cache (`cloud/src/character-media.ts`).
 */
import { fileAsDataUrl } from '@/lib/file-data-url';
import { uploadRunwareMedia } from '@/lib/providers/upload-video';
import { useCharacterStore } from '@/store/useCharacterStore';

import type { CastableCharacter } from './cast';
import { releaseProviderMedia, rememberSessionMedia, sessionMediaRefs } from './media-release';
import {
  contentHash,
  findMediaRef,
  guestConnection,
  submitWithCachedMedia,
  withMediaRef,
  type CachedMediaItem,
  type MediaCacheIO,
  type ResolvedMedia,
} from './provider-media';
import type { ProviderMediaRef } from './types';

/** One cast image the compiler placed, with the File `castImageFiles` read for it. */
export interface CastImageFile {
  characterId: string;
  viewId: string;
  file: File;
}

/** Cast images as cache items: hashed once, read as a data URI only when sent inline. */
export async function castMediaItems(images: readonly CastImageFile[]): Promise<(CachedMediaItem & { file: File })[]> {
  return Promise.all(images.map(async (image) => ({
    characterId: image.characterId,
    viewId: image.viewId,
    file: image.file,
    contentHash: await contentHash(image.file),
    inline: () => fileAsDataUrl(image.file, 'Could not read a character view.'),
  })));
}

function refsOf(character: CastableCharacter | undefined): readonly ProviderMediaRef[] {
  if (!character) return [];
  if (character.home === 'account') return sessionMediaRefs(character.id);
  // The store's copy, not the cast's snapshot, so an id recorded a moment ago is found.
  return useCharacterStore.getState().browser.find((item) => item.id === character.id)?.providerMedia ?? [];
}

/** The cache and Runware's media store, for one browser key. */
export async function browserMediaIO(
  apiKey: string,
  characters: readonly CastableCharacter[],
  upload: (file: File, apiKey: string) => Promise<string> = (file, key) => uploadRunwareMedia(file, key, () => {})
): Promise<MediaCacheIO> {
  const connection = await guestConnection('runware', apiKey);
  const characterOf = (item: CachedMediaItem) => characters.find((character) => character.id === item.characterId);
  const key = (item: CachedMediaItem) => ({ provider: 'runware' as const, connection, contentHash: item.contentHash });
  return {
    lookup: async (item) => findMediaRef(refsOf(characterOf(item)), key(item))?.remoteId,
    upload: async (item) => upload((item as CachedMediaItem & { file: File }).file, apiKey),
    record: async (item, remoteId) => {
      const character = characterOf(item);
      if (!character) return;
      const ref: ProviderMediaRef = { ...key(item), viewId: item.viewId, kind: 'media-uuid', remoteId, createdAt: Date.now() };
      if (character.home === 'account') rememberSessionMedia(character.id, withMediaRef(sessionMediaRefs(character.id), ref));
      else await useCharacterStore.getState().recordProviderMedia(character.id, ref);
    },
    forget: async (item, remoteId) => {
      const character = characterOf(item);
      if (!character) return;
      const stale = (ref: ProviderMediaRef) => ref.connection === connection && ref.remoteId === remoteId;
      const gone = refsOf(character).filter(stale);
      if (character.home === 'account') rememberSessionMedia(character.id, sessionMediaRefs(character.id).filter((ref) => !stale(ref)));
      else await useCharacterStore.getState().forgetProviderMedia(character.id, stale);
      // Runware rarely says which id failed, so this copy may still exist: delete it, best effort.
      void releaseProviderMedia(gone);
    },
  };
}

/**
 * Submit a Runware reference scene with its cast images sent by id: cached where
 * this key already uploaded the same bytes, uploaded once otherwise, and sent
 * inline when the upload fails or the provider refuses a cached id as stale.
 * The person's own references follow as data URIs, in the order the compiler
 * numbered them, and count against the inline budget.
 */
export async function submitCastByMediaId<T>(args: {
  apiKey: string;
  characters: readonly CastableCharacter[];
  cast: readonly CastImageFile[];
  /** The person's own references, as data URIs. */
  loose: readonly string[];
  /** Images the request may carry inline (`CompiledScene.inlineCapacity`). */
  inlineCapacity: number;
  /** Data URIs the request carries outside `images` (a tier 2 first frame), which count against the same budget. */
  extraInline?: number;
  submit: (images: string[]) => Promise<T>;
  upload?: (file: File, apiKey: string) => Promise<string>;
}): Promise<{ result: T; media: ResolvedMedia[] }> {
  const items = await castMediaItems(args.cast);
  const io = await browserMediaIO(args.apiKey, args.characters, args.upload);
  return submitWithCachedMedia(items, io, (values) => args.submit([...values, ...args.loose]), {
    maxInline: Math.max(0, args.inlineCapacity - args.loose.length - (args.extraInline ?? 0)),
  });
}
