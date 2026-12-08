// lib/characters/account-client.ts
/**
 * Browser client for the account's characters (`/api/account/characters`).
 *
 * Characters are personal, so every call is pinned to the owner and epoch it
 * started under and re-checks them after each await, the way
 * `addAccountAssetAsReference` and the asset import do: a session can change
 * while a request or a file transfer is in flight, and one account's cast must
 * never be written into, or read out for, another.
 *
 * Nothing here runs on its own. A guest's characters reach an account only
 * through `addCharacterToAccount`, which the UI calls for the explicit
 * "Add to account" action.
 */
import type {
  CloudAsset,
  CloudCharacter,
  CloudCharacterEdit,
  CloudCharacterIntent,
  CloudCharacterSaved,
  CloudCharacterUpload,
} from '@/lib/account/contracts';
import { useAccountStore } from '@/store/useAccountStore';

import { isCharacterId } from './rules';
import type { ScoreServiceMatch } from './scorer/protocol';
import type { Character, CharacterView } from './types';

/** What we are willing to pull into memory for one view. Same cap as opening a cloud image as a reference. */
export const MAX_VIEW_SOURCE_BYTES = 120_000_000;

export type AccountCharacterFailure =
  | 'account_changed'
  /** The 1 GB library is full. Same sentence as every other import. */
  | 'capacity'
  /** A stale edit. `character` carries the account's current copy to reload from. */
  | 'revision_conflict'
  | 'not_found'
  /**
   * The server answered the characters routes with its generic, code-less 404, or
   * a gateway 404 with no body: it does not have this feature yet (an older Worker,
   * or a database without the characters migration). A character that is really
   * missing always comes back with a code, so this is never a missing character.
   */
  | 'unavailable'
  /** The browser copy has no bytes for a view, so there is nothing to send. */
  | 'missing_bytes'
  | 'refused'
  | 'request_failed';

export class AccountCharacterError extends Error {
  constructor(
    message: string,
    public readonly reason: AccountCharacterFailure,
    public readonly code?: string,
    /** The account's current copy, on a revision conflict. */
    public readonly character?: CloudCharacter
  ) {
    super(message);
    this.name = 'AccountCharacterError';
  }
}

const ACCOUNT_CHANGED = 'Your account changed. Try again from the current account.';

/** One owner and epoch, captured when an operation starts. */
export interface AccountScope {
  ownerId: string;
  epoch: number;
  signal?: AbortSignal;
}

/** The signed-in account right now, or null for a guest. */
export function currentAccountScope(signal?: AbortSignal): AccountScope | null {
  const state = useAccountStore.getState();
  const ownerId = state.status === 'ready' ? state.session?.account?.id : undefined;
  return ownerId ? { ownerId, epoch: state.epoch, ...(signal ? { signal } : {}) } : null;
}

export function scopeIsCurrent(scope: AccountScope): boolean {
  const state = useAccountStore.getState();
  return !scope.signal?.aborted && state.epoch === scope.epoch && state.session?.account?.id === scope.ownerId;
}

function assertScope(scope: AccountScope) {
  if (!scopeIsCurrent(scope)) throw new AccountCharacterError(ACCOUNT_CHANGED, 'account_changed');
}

interface ErrorBody { error?: string; code?: string; character?: CloudCharacter }

export const CHARACTER_STORAGE_UNAVAILABLE = 'Character storage isn\'t available on this server yet.';

function failure(status: number, body: ErrorBody | null, serverLacksRoute = false): AccountCharacterError {
  const code = body?.code;
  if (serverLacksRoute && status === 404 && !code) return new AccountCharacterError(CHARACTER_STORAGE_UNAVAILABLE, 'unavailable');
  const reason: AccountCharacterFailure =
    code === 'capacity' ? 'capacity'
      : code === 'revision_conflict' ? 'revision_conflict'
        : status === 404 ? 'not_found'
          // 409 with no body is the Worker's "your account changed" answer to a stale X-Account-Id.
          : status === 409 && !code ? 'account_changed'
            : status >= 400 && status < 500 ? 'refused'
              : 'request_failed';
  return new AccountCharacterError(body?.error || 'Your character could not be saved. Please try again.', reason, code, body?.character);
}

async function request<T>(scope: AccountScope, path: string, init: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {}): Promise<T> {
  assertScope(scope);
  let response: Response;
  try {
    response = await fetch(`/api/account/${path}`, {
      method: init.method ?? 'GET',
      headers: { 'X-Account-Id': scope.ownerId, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: scope.signal,
      cache: 'no-store',
    });
  } catch {
    assertScope(scope);
    throw new AccountCharacterError('Your account could not be reached. Please try again.', 'request_failed');
  }
  assertScope(scope);
  const data = (await response.json().catch(() => null)) as (T & ErrorBody) | null;
  assertScope(scope);
  if (!response.ok || !data) throw failure(response.status, data, /^characters(\/|$)/.test(path));
  return data;
}

/** A character from the account, in the shape the rest of the app uses. Views carry no bytes. */
export function characterFromAccount(cloud: CloudCharacter): Character {
  return {
    id: cloud.id,
    ownerId: cloud.ownerId,
    handle: cloud.handle,
    name: cloud.name,
    origin: cloud.origin,
    description: cloud.description,
    descriptionLockedAt: cloud.descriptionLockedAt,
    masterViewId: cloud.masterViewId,
    masterLockedAt: cloud.masterLockedAt,
    views: cloud.views.map((view) => ({
      id: view.id, slot: view.slot, mimeType: view.mimeType, bytes: view.bytes, width: view.width, height: view.height,
      origin: view.origin, match: view.match, addedAt: view.addedAt,
    })),
    looks: cloud.looks,
    realPersonConsentAt: cloud.realPersonConsentAt,
    voiceConsentAt: cloud.voiceConsentAt,
    visibility: 'private',
    scorer: cloud.scorer,
    providerMedia: [],
    revision: cloud.revision,
    createdAt: cloud.createdAt,
    updatedAt: cloud.updatedAt,
  };
}

/** The request that creates `character` in an account. View bytes travel separately. */
export function characterIntent(character: Character, clientId = character.id): CloudCharacterIntent {
  return {
    clientId,
    clientRevision: character.revision,
    handle: character.handle,
    name: character.name,
    origin: character.origin,
    description: character.description,
    descriptionLockedAt: character.descriptionLockedAt,
    masterViewId: character.masterViewId,
    masterLockedAt: character.masterLockedAt,
    views: character.views.map(({ blob, ...view }) => ({ ...view, bytes: blob?.size ?? view.bytes, mimeType: blob?.type || view.mimeType })),
    looks: character.looks,
    realPersonConsentAt: character.realPersonConsentAt,
    scorer: character.scorer,
  };
}

export async function listAccountCharacters(scope: AccountScope): Promise<CloudCharacter[]> {
  const response = await request<{ accountId: string; characters: CloudCharacter[] }>(scope, 'characters');
  // The answer names whose it is. Anything else is another account's cast.
  if (response.accountId !== scope.ownerId) throw new AccountCharacterError(ACCOUNT_CHANGED, 'account_changed');
  return response.characters ?? [];
}

export async function getAccountCharacter(scope: AccountScope, id: string): Promise<CloudCharacter> {
  return (await request<{ character: CloudCharacter }>(scope, `characters/${id}`)).character;
}

export async function updateAccountCharacter(scope: AccountScope, id: string, edit: CloudCharacterEdit): Promise<CloudCharacter> {
  return (await request<{ character: CloudCharacter }>(scope, `characters/${id}`, { method: 'POST', body: edit })).character;
}

export async function deleteAccountCharacter(scope: AccountScope, id: string): Promise<void> {
  await request<{ ok: true }>(scope, `characters/${id}`, { method: 'DELETE' });
}

export async function removeAccountCharacterView(scope: AccountScope, id: string, viewId: string, revision: number): Promise<CloudCharacter> {
  return (await request<{ character: CloudCharacter }>(scope, `characters/${id}/views/${viewId}?revision=${revision}`, { method: 'DELETE' })).character;
}

/** PUT each pending view's bytes straight to its scoped Worker link, never through the gateway's body limit. */
async function sendViews(scope: AccountScope, uploads: readonly CloudCharacterUpload[], views: readonly Pick<CharacterView, 'id' | 'blob'>[]) {
  for (const upload of uploads) {
    const blob = views.find((view) => view.id === upload.viewId)?.blob;
    if (!blob) throw new AccountCharacterError('This character\'s images are not in this browser any more, so it cannot be added.', 'missing_bytes');
    assertScope(scope);
    let response: Response;
    try {
      response = await fetch(upload.url, {
        method: 'PUT',
        headers: { 'Content-Type': blob.type },
        body: blob,
        signal: scope.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      assertScope(scope);
      throw new AccountCharacterError('An image could not be uploaded. Try again to resume.', 'request_failed');
    }
    assertScope(scope);
    if (!response.ok) throw failure(response.status, (await response.json().catch(() => null)) as ErrorBody | null);
    assertScope(scope);
  }
}

export interface AddedToAccount {
  character: CloudCharacter;
  /** Set when the handle was already used in the account. Both are kept; tell the person. */
  handleChanged?: { requested: string; assigned: string };
}

/**
 * Create a character in the account from a browser-held one, bytes included.
 *
 * Keyed by `clientId` (the character's own stable id unless told otherwise),
 * so a retry after a dropped connection resumes the same character and sends
 * only the views that have not arrived. It never duplicates, and it never
 * overwrites: if the account already holds this client id, that copy is
 * returned as it is.
 */
export async function createAccountCharacter(scope: AccountScope, character: Character, clientId = character.id): Promise<AddedToAccount> {
  if (!isCharacterId(clientId)) throw new AccountCharacterError('This character has no usable id.', 'refused');
  if (character.views.some((view) => !view.blob)) {
    throw new AccountCharacterError('This character\'s images are not in this browser any more, so it cannot be added.', 'missing_bytes');
  }
  const begun = await request<CloudCharacterSaved>(scope, 'characters', { method: 'POST', body: characterIntent(character, clientId) });
  await sendViews(scope, begun.uploads, character.views);
  const saved = begun.uploads.length ? await getAccountCharacter(scope, begun.character.id) : begun.character;
  return { character: saved, ...(begun.handleChanged ? { handleChanged: begun.handleChanged } : {}) };
}

/**
 * "Add to account": an explicit, one-way copy of a browser character.
 *
 * The browser copy stays where it is and stays independent. There is no
 * two-way sync. Call this only from the action the person clicked; nothing
 * about signing in uploads a character on its own.
 */
export function addCharacterToAccount(character: Character, scope: AccountScope): Promise<AddedToAccount> {
  return createAccountCharacter(scope, character, character.id);
}

/** "Keep both": a second, separate account character from the same browser copy. */
export function addCharacterCopyToAccount(character: Character, scope: AccountScope): Promise<AddedToAccount> {
  return createAccountCharacter(scope, character, `copy_${crypto.randomUUID().replaceAll('-', '')}`);
}

/** How a browser character stands against the account's copies of it. */
export type AccountCopyStatus =
  | { state: 'not-added' }
  | { state: 'added'; character: CloudCharacter }
  /** The browser copy was edited after it was added. Offer Replace, Keep both or Cancel. */
  | { state: 'changed'; character: CloudCharacter; masterDiffers: boolean };

export function accountCopyStatus(local: Pick<Character, 'id' | 'revision' | 'masterViewId'>, account: readonly CloudCharacter[]): AccountCopyStatus {
  const character = account.find((item) => item.clientId === local.id);
  if (!character) return { state: 'not-added' };
  const masterDiffers = character.masterViewId !== local.masterViewId;
  if (masterDiffers || (character.clientRevision !== null && local.revision > character.clientRevision)) {
    return { state: 'changed', character, masterDiffers };
  }
  return { state: 'added', character };
}

/** Add one angle or outfit image to an account character. The bytes follow the row. */
export async function addAccountCharacterView(scope: AccountScope, id: string, revision: number, view: CharacterView & { blob: Blob }): Promise<CloudCharacter> {
  const { blob, ...fields } = view;
  const saved = await request<CloudCharacterSaved>(scope, `characters/${id}/views`, {
    method: 'POST',
    body: { revision, view: { ...fields, bytes: blob.size, mimeType: blob.type || fields.mimeType } },
  });
  await sendViews(scope, saved.uploads.filter((upload) => upload.viewId === view.id), [view]);
  return getAccountCharacter(scope, id);
}

/**
 * "Replace the account copy" with the browser copy's name, description (when
 * the account's is not locked), looks and angles.
 *
 * Refused when the master differs: that is a different character, and the
 * master image is never replaced. Each step carries the revision the last one
 * returned, so an edit from another device in between stops the replacement
 * with a conflict instead of being overwritten.
 */
export async function replaceAccountCopy(scope: AccountScope, local: Character, account: CloudCharacter): Promise<CloudCharacter> {
  if (account.masterViewId !== local.masterViewId) {
    throw new AccountCharacterError('The master image is different, so this is a different character. Keep both instead.', 'refused', 'master_locked');
  }
  let current = account;
  const localIds = new Set(local.views.map((view) => view.id));
  for (const view of account.views) {
    if (view.id === account.masterViewId || localIds.has(view.id)) continue;
    current = await removeAccountCharacterView(scope, current.id, view.id, current.revision);
  }
  for (const view of local.views) {
    if (current.views.some((item) => item.id === view.id)) continue;
    if (!view.blob) throw new AccountCharacterError('This character\'s images are not in this browser any more, so it cannot be added.', 'missing_bytes');
    current = await addAccountCharacterView(scope, current.id, current.revision, { ...view, blob: view.blob });
  }
  const locked = current.descriptionLockedAt !== null;
  return updateAccountCharacter(scope, current.id, {
    revision: current.revision,
    name: local.name,
    ...(locked ? {} : { description: local.description, lockDescription: local.descriptionLockedAt !== null }),
    looks: local.looks,
    clientRevision: local.revision,
  });
}

/**
 * One view's bytes from the account, fetched on demand through a short-lived
 * link, with the owner checked between every await.
 */
export async function fetchAccountCharacterView(scope: AccountScope, characterId: string, viewId: string): Promise<Blob> {
  const { url } = await request<{ url: string; expiresAt: number }>(scope, `characters/${characterId}/views/${viewId}/access`, { method: 'POST' });
  let response: Response;
  try {
    response = await fetch(url, { signal: scope.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    assertScope(scope);
    throw new AccountCharacterError('This character image could not be loaded. Please try again.', 'request_failed');
  }
  assertScope(scope);
  if (!response.ok) throw new AccountCharacterError('This character image is no longer available.', 'not_found');
  const blob = await response.blob();
  assertScope(scope);
  if (!blob.type.startsWith('image/') || blob.size > MAX_VIEW_SOURCE_BYTES) {
    throw new AccountCharacterError('This file cannot be used as a character image.', 'refused');
  }
  return blob;
}

/**
 * Stores match scores this browser computed for an account result. The Worker
 * keeps a score that already landed, so this only ever fills in what is
 * missing. Returns the asset with its `match`.
 */
export async function saveAccountAssetMatch(scope: AccountScope, assetId: string, scorer: string, matches: readonly ScoreServiceMatch[]): Promise<CloudAsset> {
  return (await request<{ asset: CloudAsset }>(scope, `assets/${assetId}/match`, { method: 'POST', body: { scorer, matches } })).asset;
}
