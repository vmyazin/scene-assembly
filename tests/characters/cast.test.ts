// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { CloudCharacter } from '@/lib/account/contracts';
import { castableCharacters, rerollableCharacters } from '@/lib/characters/cast';
import { rerollBlocker } from '@/lib/characters/reroll';
import type { ResultCast } from '@/lib/characters/types';

import { MARA, TOMAS } from './fixtures';

/** Mara after "Add to account": the server gave the copy its own id and kept the browser id as clientId. */
const MARA_IN_ACCOUNT: CloudCharacter = {
  id: '11111111-1111-4111-8111-111111111111', clientId: MARA.id, clientRevision: 1, ownerId: 'me',
  handle: MARA.handle, name: MARA.name, origin: 'text', description: MARA.description, descriptionLockedAt: null,
  masterViewId: MARA.masterViewId, masterLockedAt: 1,
  views: [{ id: MARA.masterViewId, slot: 'master', mimeType: 'image/webp', bytes: 64, width: 512, height: 512, origin: 'upload', match: null, addedAt: 1, state: 'ready' }],
  looks: [], realPersonConsentAt: null, voiceConsentAt: null, visibility: 'private', scorer: null, ready: true,
  revision: 1, createdAt: 1, updatedAt: 1,
};

describe('characters a scene and a reroll can use', () => {
  it('lists an added character once, as the account copy', () => {
    const castable = castableCharacters([MARA, TOMAS], [MARA_IN_ACCOUNT]);
    expect(castable.map((character) => [character.id, character.home])).toEqual([
      [MARA_IN_ACCOUNT.id, 'account'],
      [TOMAS.id, 'browser'],
    ]);
  });

  it('still rerolls a shot made with the browser copy before it was added to the account', () => {
    const cast: ResultCast = { prompt: '@Mara waves', members: [{ characterId: MARA.id, name: MARA.name, handle: MARA.handle, viewIds: [MARA.masterViewId] }] };
    expect(rerollBlocker(cast, castableCharacters([MARA, TOMAS], [MARA_IN_ACCOUNT]))).not.toBeNull();
    const rerollable = rerollableCharacters([MARA, TOMAS], [MARA_IN_ACCOUNT]);
    expect(rerollBlocker(cast, rerollable)).toBeNull();
    expect(rerollable.find((character) => character.id === MARA.id)?.home).toBe('browser');
  });
});
