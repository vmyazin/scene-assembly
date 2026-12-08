// lib/characters/media-release.ts
/**
 * Deleting a view or a character deletes the provider copies the browser knows
 * about, best effort (spec: "Provider cache"). Browser only.
 *
 * A copy can only be deleted with the key of the provider account that holds
 * it, so only entries made under the key in this browser now are deleted. The
 * rest are forgotten with the view: there is no key here to reach them with.
 *
 * Kept apart from `browser-media.ts` so the character store can import it
 * without importing itself back.
 */
import { releaseRunwareMedia } from '@/lib/providers/browser';
import { useAppStore } from '@/store/useAppStore';

import { MEDIA_UUID, guestConnection } from './provider-media';
import type { ProviderMediaRef } from './types';

/** Delete the Runware copies made under the key held now. Never throws. */
export async function releaseProviderMedia(refs: readonly ProviderMediaRef[]): Promise<void> {
  const runware = refs.filter((ref) => ref.provider === 'runware' && ref.kind === 'media-uuid' && MEDIA_UUID.test(ref.remoteId));
  if (!runware.length) return;
  const apiKey = useAppStore.getState().runwareApiKey.trim();
  if (!apiKey) return;
  try {
    const connection = await guestConnection('runware', apiKey);
    const media = [...new Set(runware.filter((ref) => ref.connection === connection).map((ref) => ref.remoteId))];
    if (media.length) await releaseRunwareMedia({ apiKey, media });
  } catch {
    // Best effort: an unreachable provider leaves a copy in the person's own storage.
  }
}

/**
 * The cache for account characters used with a key held in this browser. The
 * account's own cache (`account_character_media`) is the Worker's, scoped to
 * an account Connection; a browser key is a different provider account, so its
 * ids are kept here, for this tab only, and released when this tab removes the
 * view or the character. A tab that closes leaves them in the person's own
 * provider storage, where Runware's page states no expiry.
 */
const sessionMedia = new Map<string, ProviderMediaRef[]>();

export function sessionMediaRefs(characterId: string): readonly ProviderMediaRef[] {
  return sessionMedia.get(characterId) ?? [];
}

export function rememberSessionMedia(characterId: string, refs: ProviderMediaRef[]): void {
  if (refs.length) sessionMedia.set(characterId, refs);
  else sessionMedia.delete(characterId);
}

/** Delete this tab's copies of a removed view, or of every view when the character is deleted. */
export function releaseSessionMedia(characterId: string, viewId?: string): void {
  const refs = sessionMedia.get(characterId) ?? [];
  const gone = viewId === undefined ? refs : refs.filter((ref) => ref.viewId === viewId);
  if (!gone.length) return;
  rememberSessionMedia(characterId, refs.filter((ref) => !gone.includes(ref)));
  void releaseProviderMedia(gone);
}

/** Test seam. */
export function clearSessionMedia(): void {
  sessionMedia.clear();
}
