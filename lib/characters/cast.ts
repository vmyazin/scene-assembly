/**
 * The studio's side of a cast: which characters can be put in a scene right
 * now, and the image bytes for the views the compiler chose.
 *
 * Browser only. The compiler (`compile.ts`) decides which views go where and
 * returns ids; this file turns those ids into Files, from the browser copy or
 * through a short-lived account link, with the account checked between awaits
 * by the account client.
 */
import type { CloudCharacter } from '@/lib/account/contracts';

import { characterFromAccount, currentAccountScope, fetchAccountCharacterView } from './account-client';
import type { CompiledImage } from './compile';
import { ANGLE_SLOTS, type Character, type ResultCast } from './types';

/** A character as the cast strip and the compiler see it, with where it lives. */
export type CastableCharacter = Character & { home: 'browser' | 'account' };

/**
 * Every character that can join a scene. Account characters first, with only
 * their uploaded (`ready`) views, so a view still uploading is never chosen;
 * then browser characters that are not already in the account, so `@handle`
 * resolves to one character and a copy is not listed twice.
 */
export function castableCharacters(browser: readonly Character[], account: readonly CloudCharacter[]): CastableCharacter[] {
  const fromAccount: CastableCharacter[] = account
    .filter((cloud) => cloud.ready && cloud.views.some((view) => view.id === cloud.masterViewId && view.state === 'ready'))
    .map((cloud) => ({ ...characterFromAccount({ ...cloud, views: cloud.views.filter((view) => view.state === 'ready') }), home: 'account' as const }));
  const added = new Set(account.map((cloud) => cloud.clientId));
  const fromBrowser: CastableCharacter[] = browser.filter((character) => !added.has(character.id)).map((character) => ({ ...character, home: 'browser' as const }));
  return [...fromAccount, ...fromBrowser];
}

/**
 * What a reroll may draw on: every castable character, plus the browser copies
 * hidden because the account now holds them. A shot made before "Add to account"
 * names the browser id, and the browser copy still has those exact views.
 */
export function rerollableCharacters(browser: readonly Character[], account: readonly CloudCharacter[]): CastableCharacter[] {
  const castable = castableCharacters(browser, account);
  const listed = new Set(castable.map((character) => character.id));
  const hidden: CastableCharacter[] = browser.filter((character) => !listed.has(character.id)).map((character) => ({ ...character, home: 'browser' as const }));
  return [...castable, ...hidden];
}

const MIME_EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** Account view bytes already fetched, per owner and epoch. A session change starts a new map. */
let accountCache: { scope: string; blobs: Map<string, Promise<Blob>> } = { scope: '', blobs: new Map() };

/** One view's bytes. A browser character holds them; an account one is fetched once per session. */
export function characterViewBlob(character: CastableCharacter, viewId: string): Promise<Blob> {
  const view = character.views.find((item) => item.id === viewId);
  if (!view) return Promise.reject(new Error(`An image of ${character.name} is missing. Open the character to check it.`));
  if (character.home === 'browser') {
    return view.blob ? Promise.resolve(view.blob) : Promise.reject(new Error(`${character.name}'s images are not in this browser any more.`));
  }
  const scope = currentAccountScope();
  if (!scope) return Promise.reject(new Error('Sign in again to use this character.'));
  const key = `${scope.ownerId}:${scope.epoch}`;
  if (accountCache.scope !== key) accountCache = { scope: key, blobs: new Map() };
  const cacheKey = `${character.id}:${viewId}`;
  let pending = accountCache.blobs.get(cacheKey);
  if (!pending) {
    pending = fetchAccountCharacterView(scope, character.id, viewId);
    accountCache.blobs.set(cacheKey, pending);
    pending.catch(() => accountCache.blobs.delete(cacheKey));
  }
  return pending;
}

/** The compiled cast images as Files, in send order, ready to go ahead of the person's own references. */
export async function castImageFiles(images: readonly Pick<CompiledImage, 'characterId' | 'viewId' | 'slot'>[], characters: readonly CastableCharacter[]): Promise<File[]> {
  const files: File[] = [];
  for (const image of images) {
    const character = characters.find((item) => item.id === image.characterId);
    if (!character) throw new Error('A character in this scene is no longer available.');
    const blob = await characterViewBlob(character, image.viewId);
    const type = blob.type || character.views.find((view) => view.id === image.viewId)?.mimeType || 'image/png';
    files.push(new File([blob], `${character.handle}-${image.slot}.${MIME_EXTENSION[type] ?? 'png'}`, { type }));
  }
  return files;
}

/**
 * The send order of a stored cast, for a reroll that must not recompile: every
 * master in cast order, then each look image, then the angles one per
 * character per round in the fixed slot order. The same order `compileScene`
 * produced, rebuilt from the views the result remembers, so the tokens in the
 * stored prompt still point at the same images.
 */
export function storedCastOrder(cast: ResultCast, characters: readonly Pick<Character, 'id' | 'masterViewId' | 'views'>[]): { characterId: string; viewId: string; slot: CompiledImage['slot'] }[] {
  const members = cast.members.map((member) => {
    const character = characters.find((item) => item.id === member.characterId);
    const views = member.viewIds.map((viewId) => character?.views.find((view) => view.id === viewId)).filter((view) => view !== undefined);
    return { characterId: member.characterId, views };
  });
  const order: { characterId: string; viewId: string; slot: CompiledImage['slot'] }[] = [];
  for (const member of members) {
    const master = member.views.find((view) => view.slot === 'master');
    if (master) order.push({ characterId: member.characterId, viewId: master.id, slot: master.slot });
  }
  for (const member of members) {
    const look = member.views.find((view) => view.slot === 'look');
    if (look) order.push({ characterId: member.characterId, viewId: look.id, slot: look.slot });
  }
  const queues = members.map((member) => ANGLE_SLOTS.flatMap((slot) => member.views.filter((view) => view.slot === slot)));
  for (let round = 0; queues.some((queue) => round < queue.length); round += 1) {
    queues.forEach((queue, index) => {
      if (round < queue.length) order.push({ characterId: members[index].characterId, viewId: queue[round].id, slot: queue[round].slot });
    });
  }
  return order;
}
