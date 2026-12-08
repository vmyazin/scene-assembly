// tests/characters/account-client.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CloudCharacter } from '@/lib/account/contracts';
import {
  AccountCharacterError,
  accountCopyStatus,
  addCharacterCopyToAccount,
  addCharacterToAccount,
  characterFromAccount,
  characterIntent,
  currentAccountScope,
  fetchAccountCharacterView,
  getAccountCharacter,
  listAccountCharacters,
  replaceAccountCopy,
  updateAccountCharacter,
  type AccountScope,
} from '@/lib/characters/account-client';
import type { Character } from '@/lib/characters/types';
import { useAccountStore } from '@/store/useAccountStore';

import { MARA } from './fixtures';

const fetcher = vi.fn();
const blob = (bytes: number, type = 'image/webp') => new Blob([new Uint8Array(bytes)], { type });
/** Mara as a browser holds her: every view with its bytes. */
const LOCAL: Character = { ...MARA, id: 'mara-browser-id', views: MARA.views.map((view, index) => ({ ...view, blob: blob(100 + index) })) };

function cloud(overrides: Partial<CloudCharacter> = {}): CloudCharacter {
  return {
    id: '11111111-1111-4111-8111-111111111111', clientId: LOCAL.id, clientRevision: LOCAL.revision, ownerId: 'me',
    handle: LOCAL.handle, name: LOCAL.name, origin: LOCAL.origin, description: LOCAL.description, descriptionLockedAt: LOCAL.descriptionLockedAt,
    masterViewId: LOCAL.masterViewId, masterLockedAt: LOCAL.masterLockedAt,
    views: LOCAL.views.map(({ blob: bytes, ...view }) => ({ ...view, bytes: bytes!.size, state: 'ready' as const })),
    looks: LOCAL.looks, realPersonConsentAt: null, voiceConsentAt: null, visibility: 'private', scorer: null, ready: true,
    revision: 1, createdAt: 10, updatedAt: 10,
    ...overrides,
  };
}

function signIn(id = 'me'): AccountScope {
  useAccountStore.getState().applySession({ account: { id, name: 'Me', email: 'me@example.test' }, googleEnabled: false, localSignIn: false, providers: [], connections: [] });
  return currentAccountScope()!;
}

const calls = () => fetcher.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`);

beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());

describe('the request that creates an account character', () => {
  it('carries the fields and the measured size of each view, never the bytes', () => {
    const intent = characterIntent(LOCAL);

    expect(intent).toMatchObject({ clientId: LOCAL.id, clientRevision: LOCAL.revision, handle: 'Mara', masterViewId: 'mara-master', realPersonConsentAt: null });
    expect(intent.views.map((view) => view.bytes)).toEqual([100, 101, 102, 103, 104]);
    expect(JSON.stringify(intent)).not.toContain('blob');
    expect(intent.views.every((view) => !('blob' in view))).toBe(true);
  });

  it('has no scope for a guest', () => {
    expect(currentAccountScope()).toBeNull();
  });
});

describe('Add to account', () => {
  it('creates the character, sends each pending view straight to its link, then reads the result', async () => {
    const scope = signIn();
    const uploads = LOCAL.views.map((view) => ({ viewId: view.id, url: `https://worker.test/character-media/${view.id}`, expiresAt: 1 }));
    fetcher
      .mockResolvedValueOnce(Response.json({ character: cloud({ ready: false }), uploads, handleChanged: { requested: 'Mara', assigned: 'Mara_2' } }, { status: 201 }))
      .mockResolvedValue(Response.json({ viewId: 'x', state: 'ready', character: cloud({ handle: 'Mara_2' }) }));

    const added = await addCharacterToAccount(LOCAL, scope);

    expect(calls()).toEqual([
      'POST /api/account/characters',
      ...uploads.map((upload) => `PUT ${upload.url}`),
      `GET /api/account/characters/${cloud().id}`,
    ]);
    const [, create] = fetcher.mock.calls[0];
    expect(create.headers['X-Account-Id']).toBe('me');
    expect(JSON.parse(create.body).clientId).toBe(LOCAL.id); // the stable id is what makes a retry safe
    const [, put] = fetcher.mock.calls[1];
    expect(put.body).toBe(LOCAL.views[0].blob);
    expect(put.headers['Content-Type']).toBe('image/webp');
    expect(put.credentials).toBe('omit');
    expect(put.referrerPolicy).toBe('no-referrer');
    expect(added).toEqual({ character: cloud({ handle: 'Mara_2' }), handleChanged: { requested: 'Mara', assigned: 'Mara_2' } });
  });

  it('resumes by sending only the views that have not arrived', async () => {
    const scope = signIn();
    fetcher
      .mockResolvedValueOnce(Response.json({ character: cloud(), uploads: [{ viewId: 'mara-profile', url: 'https://worker.test/character-media/p', expiresAt: 1 }] }, { status: 201 }))
      .mockResolvedValue(Response.json({ character: cloud() }));

    await addCharacterToAccount(LOCAL, scope);

    expect(calls()).toEqual(['POST /api/account/characters', 'PUT https://worker.test/character-media/p', `GET /api/account/characters/${cloud().id}`]);
  });

  it('is finished in one request when the account already holds every view', async () => {
    const scope = signIn();
    fetcher.mockResolvedValueOnce(Response.json({ character: cloud(), uploads: [] }, { status: 201 }));

    expect((await addCharacterToAccount(LOCAL, scope)).character).toEqual(cloud());
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('stops before sending a face to an account that changed mid-flight', async () => {
    const scope = signIn();
    fetcher.mockImplementationOnce(async () => {
      signIn('someone-else');
      return Response.json({ character: cloud(), uploads: [{ viewId: 'mara-master', url: 'https://worker.test/character-media/m', expiresAt: 1 }] }, { status: 201 });
    });

    await expect(addCharacterToAccount(LOCAL, scope)).rejects.toMatchObject({ reason: 'account_changed' });
    expect(calls()).toEqual(['POST /api/account/characters']);
  });

  it('refuses up front when the browser no longer holds the bytes', async () => {
    const scope = signIn();
    const hollow = { ...LOCAL, views: MARA.views };

    await expect(addCharacterToAccount(hollow, scope)).rejects.toMatchObject({ reason: 'missing_bytes' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports a full library with the account\'s own sentence', async () => {
    const scope = signIn();
    fetcher.mockResolvedValueOnce(Response.json({ error: 'Your account needs more available storage or fewer active imports.', code: 'capacity' }, { status: 409 }));

    await expect(addCharacterToAccount(LOCAL, scope)).rejects.toMatchObject({ reason: 'capacity', message: 'Your account needs more available storage or fewer active imports.' });
  });

  it('says storage is not available, not "Not found.", when the server has no characters routes yet', async () => {
    const scope = signIn();
    // An older Worker answers an unknown path with its generic, code-less 404.
    fetcher.mockResolvedValueOnce(Response.json({ error: 'Not found.' }, { status: 404 }));
    await expect(addCharacterToAccount(LOCAL, scope)).rejects.toMatchObject({ reason: 'unavailable', message: 'Character storage isn\'t available on this server yet.' });

    // The gateway's own bodyless 404 reads the same way.
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(listAccountCharacters(scope)).rejects.toMatchObject({ reason: 'unavailable' });

    // A character that is really missing carries a code and stays a not-found.
    fetcher.mockResolvedValueOnce(Response.json({ error: 'Character not found.', code: 'character_not_found' }, { status: 404 }));
    await expect(getAccountCharacter(scope, cloud().id)).rejects.toMatchObject({ reason: 'not_found', message: 'Character not found.' });
  });

  it('"Keep both" uses a new client id, so it makes a second character', async () => {
    const scope = signIn();
    fetcher.mockResolvedValue(Response.json({ character: cloud({ id: '22222222-2222-4222-8222-222222222222' }), uploads: [] }, { status: 201 }));

    await addCharacterCopyToAccount(LOCAL, scope);

    const clientId = JSON.parse(fetcher.mock.calls[0][1].body).clientId as string;
    expect(clientId).not.toBe(LOCAL.id);
    expect(clientId).toMatch(/^copy_[a-f0-9]{32}$/);
  });
});

describe('reading and editing', () => {
  it('ignores a list that belongs to another account', async () => {
    const scope = signIn();
    fetcher.mockResolvedValueOnce(Response.json({ accountId: 'someone-else', characters: [cloud()] }));

    await expect(listAccountCharacters(scope)).rejects.toMatchObject({ reason: 'account_changed' });
  });

  it('refuses to start for a session that is no longer the one that asked', async () => {
    const scope = signIn();
    signIn('someone-else');

    await expect(listAccountCharacters(scope)).rejects.toBeInstanceOf(AccountCharacterError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('hands back the account\'s current copy when an edit is stale', async () => {
    const scope = signIn();
    const theirs = cloud({ revision: 7, name: 'Edited elsewhere' });
    fetcher.mockResolvedValueOnce(Response.json({ error: 'This character changed somewhere else. Reload it before editing.', code: 'revision_conflict', character: theirs }, { status: 409 }));

    await expect(updateAccountCharacter(scope, cloud().id, { revision: 1, name: 'Mine' })).rejects.toMatchObject({ reason: 'revision_conflict', character: theirs });
  });

  it('turns an account character into the app\'s shape, without bytes', () => {
    const local = characterFromAccount(cloud());

    expect(local).toMatchObject({ id: cloud().id, ownerId: 'me', visibility: 'private', providerMedia: [], voiceConsentAt: null });
    expect(local.views[0]).toEqual({ id: 'mara-master', slot: 'master', mimeType: 'image/webp', bytes: 100, width: 1024, height: 1024, origin: 'upload', match: null, addedAt: MARA.views[0].addedAt });
  });

  it('fetches a view through a short-lived link and refuses anything that is not an image', async () => {
    const scope = signIn();
    fetcher
      .mockResolvedValueOnce(Response.json({ url: 'https://worker.test/character-media/t', expiresAt: 1 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(8), { headers: { 'Content-Type': 'image/webp' } }))
      .mockResolvedValueOnce(Response.json({ url: 'https://worker.test/character-media/t', expiresAt: 1 }))
      .mockResolvedValueOnce(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));

    expect((await fetchAccountCharacterView(scope, cloud().id, 'mara-master')).size).toBe(8);
    expect(calls().slice(0, 2)).toEqual([`POST /api/account/characters/${cloud().id}/views/mara-master/access`, 'GET https://worker.test/character-media/t']);
    expect(fetcher.mock.calls[1][1].credentials).toBe('omit');
    await expect(fetchAccountCharacterView(scope, cloud().id, 'mara-master')).rejects.toMatchObject({ reason: 'refused' });
  });
});

describe('a browser copy against its account copy', () => {
  it('knows not added, added, and changed since it was added', () => {
    expect(accountCopyStatus(LOCAL, [])).toEqual({ state: 'not-added' });
    expect(accountCopyStatus(LOCAL, [cloud()])).toEqual({ state: 'added', character: cloud() });
    expect(accountCopyStatus({ ...LOCAL, revision: 4 }, [cloud()])).toEqual({ state: 'changed', character: cloud(), masterDiffers: false });
    expect(accountCopyStatus({ ...LOCAL, masterViewId: 'another-face' }, [cloud()])).toMatchObject({ state: 'changed', masterDiffers: true });
  });

  it('refuses to replace the account copy when the master differs', async () => {
    const scope = signIn();

    await expect(replaceAccountCopy(scope, { ...LOCAL, masterViewId: 'another-face' }, cloud())).rejects.toMatchObject({ reason: 'refused', code: 'master_locked' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('replaces angles, looks and name step by step, each on the revision the last step returned', async () => {
    const scope = signIn();
    const edited: Character = {
      ...LOCAL,
      name: 'Mara O.',
      revision: 5,
      views: [...LOCAL.views.filter((view) => view.id !== 'mara-profile'), { ...MARA.views[3], id: 'new-body', slot: 'full-body', blob: blob(50) }],
    };
    fetcher
      // remove the angle the browser copy no longer has
      .mockResolvedValueOnce(Response.json({ character: cloud({ revision: 2, views: cloud().views.filter((view) => view.id !== 'mara-profile') }) }))
      // add the new one: row, bytes, then the fresh read
      .mockResolvedValueOnce(Response.json({ character: cloud({ revision: 3 }), uploads: [{ viewId: 'new-body', url: 'https://worker.test/character-media/b', expiresAt: 1 }] }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ viewId: 'new-body', state: 'ready' }))
      .mockResolvedValueOnce(Response.json({ character: cloud({ revision: 3, descriptionLockedAt: 9 }) }))
      .mockResolvedValueOnce(Response.json({ character: cloud({ revision: 4, name: 'Mara O.', clientRevision: 5 }) }));

    const replaced = await replaceAccountCopy(scope, edited, cloud());

    const id = cloud().id;
    expect(calls()).toEqual([
      `DELETE /api/account/characters/${id}/views/mara-profile?revision=1`,
      `POST /api/account/characters/${id}/views`,
      'PUT https://worker.test/character-media/b',
      `GET /api/account/characters/${id}`,
      `POST /api/account/characters/${id}`,
    ]);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ revision: 2, view: { id: 'new-body', slot: 'full-body', bytes: 50 } });
    // The account's description is locked, so it is not sent.
    expect(JSON.parse(fetcher.mock.calls[4][1].body)).toEqual({ revision: 3, name: 'Mara O.', looks: LOCAL.looks, clientRevision: 5 });
    expect(replaced).toMatchObject({ name: 'Mara O.', clientRevision: 5 });
  });
});
