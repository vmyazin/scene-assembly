/**
 * The studio's path for a view that did not come from the person's camera:
 * measure it against the master (`checkMeasuredAdmission`), then add it to
 * the character where it lives. Shared by Fill with AI in the character
 * detail and by "Add this frame" on a Great result, so both use one rule.
 *
 * Browser only: bytes, the scorer and the decoder come through `characterDeps()`.
 */
import { newCharacterId, useCharacterStore, type StoredView } from '@/store/useCharacterStore';

import { checkMeasuredAdmission, type MeasuredAdmission } from './admission';
import { characterViewBlob, type CastableCharacter } from './cast';
import type { AngleSlot, ViewOrigin } from './types';
import { rejectionText } from './wizard';
import { characterDeps, type PreparedImage } from './wizard-deps';

export type MeasuredCandidate =
  | { admitted: true; prepared: PreparedImage; match: number }
  | { admitted: false; text: string; match: number | null };

/**
 * Re-encodes the image through the view intake and compares it to the master
 * image only. `fileName` names it in the rejection sentence.
 */
export async function measureCandidate(input: { master: Blob; image: Blob; slot: AngleSlot; fileName: string }): Promise<MeasuredCandidate> {
  const deps = characterDeps();
  const file = input.image instanceof File ? input.image : new File([input.image], input.fileName, { type: input.image.type || 'image/png' });
  const prepared = await deps.prepareImage(file).catch(() => null);
  if (!prepared) return { admitted: false, text: rejectionText(input.fileName, 'unreadable', null), match: null };
  const scorer = await deps.scorer();
  const outcome: MeasuredAdmission = await checkMeasuredAdmission({
    scorer,
    master: await deps.decode(input.master),
    candidate: await deps.decode(prepared.blob),
    slot: input.slot,
  });
  if (!outcome.admitted) return { admitted: false, text: rejectionText(input.fileName, outcome.reason, outcome.match), match: outcome.match };
  return { admitted: true, prepared, match: outcome.match };
}

/** The view a measured candidate becomes. */
export function storedView(prepared: PreparedImage, slot: AngleSlot, origin: ViewOrigin, match: number, addedAt = Date.now()): StoredView {
  return {
    id: newCharacterId(),
    slot,
    mimeType: prepared.mimeType,
    bytes: prepared.blob.size,
    width: prepared.width,
    height: prepared.height,
    origin,
    match,
    addedAt,
    blob: prepared.blob,
  };
}

/** Adds an admitted view to a saved character, in the browser or the account. */
export async function addViewTo(character: Pick<CastableCharacter, 'id' | 'home'>, view: StoredView): Promise<void> {
  const store = useCharacterStore.getState();
  if (character.home === 'account') await store.addAccountView(character.id, view);
  else await store.addBrowserView(character.id, view);
}

/** The master image's bytes, for measuring a candidate. */
export function masterBlobOf(character: CastableCharacter): Promise<Blob> {
  return characterViewBlob(character, character.masterViewId);
}
