import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudCharacter, CloudCharacterSaved } from '../../lib/account/contracts';
import { ADMIT_AT } from '../../lib/characters/thresholds';
import {
  PENDING_VIEW_TTL_MS,
  canAccessCharacter,
  characterRoutes,
  characterViewAccess,
  characterViewObjects,
  cleanupCharacters,
  createCharacter,
  deleteCharacter,
  getCharacter,
  listCharacters,
  publicCharacterMedia,
  updateCharacter,
  type CharacterAction,
  type CharacterActor,
} from '../src/characters';
import { cleanupObjects } from '../src/cleanup';
import { handleRequest } from '../src/index';
import { deleteAccount } from '../src/lifecycle';
import { LOCAL_SCHEMA } from '../src/schema';
import { createSession } from '../src/sessions';
import type { Env } from '../src/security';
import { adapter } from './database';
import { memoryBucket } from './bucket';

let db: DatabaseSync, env: Env, bucketState: ReturnType<typeof memoryBucket>, cookie: string, otherCookie: string;
const OWNER: CharacterActor = { userId: 'owner', via: 'session' };
const OTHER: CharacterActor = { userId: 'other', via: 'session' };
const AGENT: CharacterActor = { userId: 'owner', via: 'agent' };
const ACTIONS: CharacterAction[] = ['read', 'reference', 'create', 'edit', 'delete'];
const bytesOf = (size: number) => new Uint8Array(size).fill(7);

const view = (id: string, slot = 'master', bytes = 3, extra: Record<string, unknown> = {}) =>
  ({ id, slot, mimeType: 'image/webp', bytes, width: 512, height: 512, origin: 'upload', match: slot === 'master' || slot === 'look' ? null : 0.7, addedAt: 1_700_000_000_000, ...extra });
const intent = (clientId = 'browser-mara-0001', extra: Record<string, unknown> = {}) => ({
  clientId, clientRevision: 1, handle: 'Mara', name: 'Mara', origin: 'text',
  description: 'Short dark hair, narrow face.', descriptionLockedAt: null,
  masterViewId: 'master-1', views: [view('master-1')], looks: [], realPersonConsentAt: null, scorer: null,
  ...extra,
});

const route = (path: string, method = 'GET', body?: unknown, as = cookie) =>
  characterRoutes(new Request(`http://localhost:8797/api/account/characters${path}`, {
    method, headers: { Origin: env.APP_ORIGIN, Cookie: as, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), env) as Promise<Response>;
const put = (url: string, body = bytesOf(3), mime = 'image/webp', origin = env.APP_ORIGIN) =>
  publicCharacterMedia(new Request(url, { method: 'PUT', headers: { Origin: origin, 'Content-Type': mime }, body }), env) as Promise<Response>;
const storage = () => db.prepare('SELECT used_bytes,reserved_bytes FROM account_storage WHERE user_id=?').get('owner') as { used_bytes: number; reserved_bytes: number } | undefined;
const queued = () => (db.prepare('SELECT object_key FROM account_object_deletions ORDER BY object_key').all() as { object_key: string }[]).map(row => row.object_key);

/** Create a character and upload every view, as a browser does. */
async function saved(body: Record<string, unknown> = intent(), sizes: Record<string, number> = {}): Promise<CloudCharacter> {
  const created = await createCharacter(env, OWNER, body);
  for (const upload of created.uploads) expect((await put(upload.url, bytesOf(sizes[upload.viewId] ?? 3))).status).toBe(200);
  return (await getCharacter(env, OWNER, created.character.id))!;
}

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1),('other','google2','other@example.test','Other',1)");
  bucketState = memoryBucket();
  env = { DB: adapter(db), ASSETS: bucketState.bucket, APP_ORIGIN: 'http://localhost:3097', PUBLIC_WORKER_ORIGIN: 'http://localhost:8797' };
  cookie = (await createSession(env, { subject: 'google', email: 'test@example.test', name: 'Test' })).split(';')[0];
  otherCookie = (await createSession(env, { subject: 'google2', email: 'other@example.test', name: 'Other' })).split(';')[0];
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

describe('canAccessCharacter', () => {
  const mine = { user_id: 'owner', visibility: 'private' };

  it('lets the owner do everything to a private character', () => {
    for (const action of ACTIONS) expect(canAccessCharacter(OWNER, mine, action)).toBe(true);
  });

  it('refuses every non-owner, for every action', () => {
    for (const action of ACTIONS) {
      expect(canAccessCharacter(OTHER, mine, action)).toBe(false);
      expect(canAccessCharacter({ userId: 'other', via: 'agent' }, mine, action)).toBe(false);
      expect(canAccessCharacter(null, mine, action)).toBe(false);
      expect(canAccessCharacter(undefined, mine, action)).toBe(false);
      expect(canAccessCharacter({ userId: '', via: 'session' }, { user_id: '', visibility: 'private' }, action)).toBe(false);
    }
  });

  it('lets the owner\'s agent read and reference, and nothing else', () => {
    expect(ACTIONS.filter(action => canAccessCharacter(AGENT, mine, action))).toEqual(['read', 'reference']);
  });

  it('allows nothing for a visibility it does not know, even to the owner', () => {
    for (const visibility of ['link', 'shared', 'public', '']) {
      for (const action of ACTIONS) expect(canAccessCharacter(OWNER, { user_id: 'owner', visibility }, action)).toBe(false);
    }
  });
});

describe('creating a character in the account', () => {
  it('reserves quota, takes each view over a scoped link, and counts the bytes once they arrive', async () => {
    const response = await route('', 'POST', intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left', 5)] }));
    expect(response.status).toBe(201);
    const created = await response.json() as CloudCharacterSaved;
    expect(created.character).toMatchObject({ clientId: 'browser-mara-0001', clientRevision: 1, ownerId: 'owner', handle: 'Mara', visibility: 'private', revision: 1, ready: false, voiceConsentAt: null });
    expect(created.character.views.map(item => [item.id, item.state])).toEqual([['master-1', 'pending'], ['left-1', 'pending']]);
    expect(created.uploads.map(upload => upload.viewId)).toEqual(['master-1', 'left-1']);
    expect(created.uploads[0].url).toMatch(/^http:\/\/localhost:8797\/character-media\/[A-Za-z0-9_-]{43}$/);
    expect(storage()).toEqual({ used_bytes: 0, reserved_bytes: 8 });

    expect((await put(created.uploads[0].url)).status).toBe(200);
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 5 });
    expect((await getCharacter(env, OWNER, created.character.id))?.ready).toBe(true);
    expect((await put(created.uploads[1].url, bytesOf(5))).status).toBe(200);
    expect(storage()).toEqual({ used_bytes: 8, reserved_bytes: 0 });

    // Bytes live in the private bucket under the owner's prefix, where account deletion sweeps.
    expect([...bucketState.objects.keys()].every(key => key.startsWith(`accounts/owner/characters/${created.character.id}/`))).toBe(true);
    expect(bucketState.objects.size).toBe(2);
    // The link is single-use, and the response never names an object key.
    expect((await put(created.uploads[0].url)).status).toBe(404);
    expect(JSON.stringify(created)).not.toContain('accounts/owner');
  });

  it('stores every character as private, whatever the request says', async () => {
    const created = await createCharacter(env, OWNER, intent('browser-mara-0001', { visibility: 'public', ownerId: 'other', user_id: 'other' }));
    expect(created.character).toMatchObject({ visibility: 'private', ownerId: 'owner' });
    expect(db.prepare('SELECT visibility,user_id FROM account_characters').get()).toEqual({ visibility: 'private', user_id: 'owner' });
  });

  it('is idempotent by client id: a retry resumes the same character and asks only for what is missing', async () => {
    const first = await createCharacter(env, OWNER, intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left')] }));
    expect((await put(first.uploads[0].url)).status).toBe(200);

    const again = await createCharacter(env, OWNER, intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left')] }));
    expect(again.character.id).toBe(first.character.id);
    expect(again.uploads.map(upload => upload.viewId)).toEqual(['left-1']);
    expect(again.handleChanged).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_characters').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_character_views').get()).toEqual({ n: 2 });
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 3 }); // reserved once, not twice

    expect((await put(again.uploads[0].url)).status).toBe(200);
    const done = await createCharacter(env, OWNER, intent('browser-mara-0001'));
    expect(done.uploads).toEqual([]);
    expect(done.character.ready).toBe(true);
  });

  it('never overwrites the account copy when the same client id arrives with different content', async () => {
    const original = await saved();
    const replay = await createCharacter(env, OWNER, intent('browser-mara-0001', { name: 'Someone else', handle: 'Else', masterViewId: 'new-face', views: [view('new-face')] }));
    expect(replay.character).toMatchObject({ id: original.id, name: 'Mara', handle: 'Mara', masterViewId: 'master-1' });
    expect(replay.uploads).toEqual([]);
  });

  it('keeps both when the handle is already used, and says which handle the new one got', async () => {
    await saved();
    const second = await createCharacter(env, OWNER, intent('browser-mara-0002', { handle: 'MARA' }));
    expect(second.character.handle).toBe('MARA_2');
    expect(second.handleChanged).toEqual({ requested: 'MARA', assigned: 'MARA_2' });
    const third = await createCharacter(env, OWNER, intent('browser-mara-0003'));
    expect(third.character.handle).toBe('Mara_3');
    // Another account has its own handles.
    expect((await createCharacter(env, OTHER, intent('browser-mara-0001'))).character.handle).toBe('Mara');
  });

  it('gates photo and one-image characters on the real-person consent timestamp', async () => {
    for (const origin of ['photos', 'one-image']) {
      const refused = await route('', 'POST', intent('browser-mara-0001', { origin, realPersonConsentAt: null }));
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ code: 'consent_required' });
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_characters').get()).toEqual({ n: 0 });
    const consentAt = Date.now() - 5_000;
    const created = await createCharacter(env, OWNER, intent('browser-mara-0001', { origin: 'photos', realPersonConsentAt: consentAt }));
    expect(created.character.realPersonConsentAt).toBe(consentAt);
    expect(db.prepare('SELECT real_person_consent_at,voice_consent_at FROM account_characters').get()).toEqual({ real_person_consent_at: consentAt, voice_consent_at: null });
    // A consent stamped in the future is not a consent that happened.
    await expect(createCharacter(env, OWNER, intent('browser-mara-0002', { origin: 'photos', realPersonConsentAt: Date.now() + 86_400_000 }))).rejects.toMatchObject({ code: 'invalid_character' });
  });

  it('refuses reserved handles, a missing master, unsupported files and an angle below the admission threshold', async () => {
    const codes = async (body: Record<string, unknown>) => { const response = await route('', 'POST', body); return [response.status, (await response.json() as { code: string }).code]; };
    expect(await codes(intent('browser-mara-0001', { handle: 'Image1' }))).toEqual([400, 'invalid_handle']);
    expect(await codes(intent('browser-mara-0001', { handle: 'image_2' }))).toEqual([400, 'invalid_handle']);
    expect(await codes(intent('browser-mara-0001', { views: [view('left-1', 'three-quarter-left')] }))).toEqual([400, 'invalid_view']);
    expect(await codes(intent('browser-mara-0001', { views: [view('master-1', 'master', 3, { mimeType: 'image/gif' })] }))).toEqual([400, 'invalid_view']);
    expect(await codes(intent('browser-mara-0001', { views: [view('master-1', 'master', 20_000_001)] }))).toEqual([400, 'invalid_view']);
    expect(await codes(intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left', 3, { match: ADMIT_AT - 0.01 })] }))).toEqual([400, 'below_admission']);
    expect(await codes(intent('no'.repeat(40)))).toEqual([400, 'invalid_character']);
    expect((await route('', 'POST', undefined)).status).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_characters').get()).toEqual({ n: 0 });
    expect(storage()).toBeUndefined();
  });

  it('refuses when the library is full, and writes nothing', async () => {
    db.exec("INSERT INTO account_storage (user_id,limit_bytes,used_bytes,reserved_bytes) VALUES ('owner',10,4,4)");
    const response = await route('', 'POST', intent());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Your account needs more available storage or fewer active imports.', code: 'capacity' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_characters').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_character_views').get()).toEqual({ n: 0 });
    expect(storage()).toEqual({ used_bytes: 4, reserved_bytes: 4 });
    // Two bytes do fit.
    expect((await route('', 'POST', intent('browser-mara-0002', { views: [view('master-1', 'master', 2)] }))).status).toBe(201);
    expect(storage()).toEqual({ used_bytes: 4, reserved_bytes: 6 });
  });

  it('counts the whole 1 GB library, results included', async () => {
    db.exec("INSERT INTO account_storage (user_id,used_bytes) VALUES ('owner',999999999)");
    await expect(createCharacter(env, OWNER, intent('browser-mara-0001', { views: [view('master-1', 'master', 2)] }))).rejects.toMatchObject({ code: 'capacity', status: 409 });
    expect((await createCharacter(env, OWNER, intent('browser-mara-0001', { views: [view('master-1', 'master', 1)] }))).character.id).toBeTruthy();
  });

  it('refuses an upload of the wrong type, size or origin, and a link used the wrong way', async () => {
    const created = await createCharacter(env, OWNER, intent());
    const url = created.uploads[0].url;
    expect((await put(url, bytesOf(3), 'image/webp', 'https://evil.example')).status).toBe(403);
    expect((await put(url, bytesOf(3), 'image/png')).status).toBe(400);
    expect((await put(url, bytesOf(9))).status).toBe(400);
    expect((await publicCharacterMedia(new Request(url), env))?.status).toBe(405);
    expect((await publicCharacterMedia(new Request('http://localhost:8797/character-media/short'), env))?.status).toBe(404);
    expect((await publicCharacterMedia(new Request('http://localhost:8797/media/upload/x'), env))).toBeNull();
    expect(bucketState.objects.size).toBe(0);
    expect(storage()).toEqual({ used_bytes: 0, reserved_bytes: 3 });
    // A refused attempt does not burn the view: the right bytes still land.
    expect((await put(url)).status).toBe(200);
  });
});

describe('owner isolation', () => {
  it('shows an account only its own characters', async () => {
    const mine = await saved();
    await createCharacter(env, OTHER, intent('browser-theirs-001', { handle: 'Theirs', name: 'Theirs' }));

    const list = await (await route('')).json() as { accountId: string; characters: CloudCharacter[] };
    expect(list.accountId).toBe('owner');
    expect(list.characters.map(item => item.id)).toEqual([mine.id]);
    const theirs = await (await route('', 'GET', undefined, otherCookie)).json() as { accountId: string; characters: CloudCharacter[] };
    expect(theirs.accountId).toBe('other');
    expect(theirs.characters.map(item => item.name)).toEqual(['Theirs']);
  });

  it('answers every route with the same not found for another account\'s character as for a missing one', async () => {
    const mine = await saved(intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left')] }));
    const missing = '00000000-0000-4000-8000-000000000000';
    const attempts: [string, string, unknown?][] = [
      ['', 'GET'],
      ['', 'POST', { revision: 1, name: 'Taken over' }],
      ['', 'DELETE'],
      ['/views', 'POST', { revision: 1, view: view('right-1', 'three-quarter-right') }],
      ['/views/left-1?revision=1', 'DELETE'],
      ['/views/master-1/access', 'POST'],
    ];
    for (const [suffix, method, body] of attempts) {
      const foreign = await route(`/${mine.id}${suffix}`, method, body, otherCookie);
      const absent = await route(`/${missing}${suffix}`, method, body, otherCookie);
      expect([method, suffix, foreign.status]).toEqual([method, suffix, 404]);
      expect(await foreign.json()).toEqual(await absent.json());
    }
    // Nothing moved.
    expect(await getCharacter(env, OWNER, mine.id)).toEqual(mine);
    expect(bucketState.objects.size).toBe(2);
  });

  it('refuses a non-owner in the functions the MCP tools will call, too', async () => {
    const mine = await saved();
    expect(await getCharacter(env, OTHER, mine.id)).toBeNull();
    expect(await listCharacters(env, OTHER)).toEqual([]);
    await expect(characterViewAccess(env, OTHER, mine.id, 'master-1')).rejects.toMatchObject({ status: 404, code: 'character_not_found' });
    await expect(characterViewObjects(env, OTHER, mine.id)).rejects.toMatchObject({ status: 404 });
    await expect(updateCharacter(env, OTHER, mine.id, { revision: 1, name: 'x' })).rejects.toMatchObject({ status: 404 });
    await expect(deleteCharacter(env, OTHER, mine.id)).rejects.toMatchObject({ status: 404 });
  });

  it('lets the owner\'s agent read and reference, and refuses it every write', async () => {
    const mine = await saved();
    expect((await getCharacter(env, AGENT, mine.id))?.id).toBe(mine.id);
    expect((await listCharacters(env, AGENT)).map(item => item.id)).toEqual([mine.id]);
    expect((await characterViewObjects(env, AGENT, mine.id)).map(item => item.viewId)).toEqual(['master-1']);
    expect((await characterViewAccess(env, AGENT, mine.id, 'master-1')).url).toContain('/character-media/');
    await expect(createCharacter(env, AGENT, intent('browser-agent-0001', { handle: 'Agent' }))).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    await expect(updateCharacter(env, AGENT, mine.id, { revision: 1, name: 'x' })).rejects.toMatchObject({ status: 404 });
    await expect(deleteCharacter(env, AGENT, mine.id)).rejects.toMatchObject({ status: 404 });
    expect(await getCharacter(env, OWNER, mine.id)).toEqual(mine);
  });

  it('hides a character whose master image has not arrived from a ready-only list', async () => {
    const pending = await createCharacter(env, OWNER, intent());
    expect((await listCharacters(env, OWNER)).map(item => item.id)).toEqual([pending.character.id]);
    expect(await listCharacters(env, AGENT, { readyOnly: true })).toEqual([]);
    expect(await characterViewObjects(env, AGENT, pending.character.id)).toEqual([]);
    await put(pending.uploads[0].url);
    expect((await listCharacters(env, AGENT, { readyOnly: true })).map(item => item.id)).toEqual([pending.character.id]);
  });

  it('requires a session', async () => {
    expect((await route('', 'GET', undefined, 'sa_session=nope')).status).toBe(401);
    expect((await route('', 'POST', intent(), '')).status).toBe(401);
  });
});

describe('editing', () => {
  it('refuses a stale write, changes nothing, and returns the current character', async () => {
    const mine = await saved();
    const first = await route(`/${mine.id}`, 'POST', { revision: 1, name: 'Edited on a laptop', looks: [{ id: 'coat', label: 'Coat', description: 'A yellow coat.' }] });
    expect(first.status).toBe(200);
    expect((await first.json() as { character: CloudCharacter }).character).toMatchObject({ revision: 2, name: 'Edited on a laptop' });

    const stale = await route(`/${mine.id}`, 'POST', { revision: 1, name: 'Edited on a phone', looks: [] });
    expect(stale.status).toBe(409);
    const body = await stale.json() as { code: string; character: CloudCharacter };
    expect(body.code).toBe('revision_conflict');
    expect(body.character).toMatchObject({ revision: 2, name: 'Edited on a laptop', looks: [{ id: 'coat', label: 'Coat', description: 'A yellow coat.' }] });
    expect(await getCharacter(env, OWNER, mine.id)).toEqual(body.character);

    for (const revision of [undefined, 0, -1, 1.5, 'two']) {
      expect((await route(`/${mine.id}`, 'POST', { revision, name: 'x' })).status).toBe(400);
    }
  });

  it('refuses stale view changes the same way', async () => {
    const mine = await saved(intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left')] }));
    await updateCharacter(env, OWNER, mine.id, { revision: 1, name: 'Moved on' });

    const add = await route(`/${mine.id}/views`, 'POST', { revision: 1, view: view('right-1', 'three-quarter-right') });
    expect([add.status, (await add.json() as { code: string }).code]).toEqual([409, 'revision_conflict']);
    const remove = await route(`/${mine.id}/views/left-1?revision=1`, 'DELETE');
    expect([remove.status, (await remove.json() as { code: string }).code]).toEqual([409, 'revision_conflict']);
    expect((await getCharacter(env, OWNER, mine.id))?.views.map(item => item.id)).toEqual(['master-1', 'left-1']);
    expect(storage()).toEqual({ used_bytes: 6, reserved_bytes: 0 });
  });

  it('locks the description one way, and never lets the master image change', async () => {
    const mine = await saved();
    const locked = await updateCharacter(env, OWNER, mine.id, { revision: 1, description: 'Final words.', lockDescription: true });
    expect(locked.descriptionLockedAt).toBeGreaterThan(0);
    await expect(updateCharacter(env, OWNER, mine.id, { revision: 2, description: 'Different words.' })).rejects.toMatchObject({ status: 409, code: 'description_locked' });
    const renamed = await updateCharacter(env, OWNER, mine.id, { revision: 2, name: 'M', description: 'Final words.' });
    expect(renamed).toMatchObject({ name: 'M', description: 'Final words.', descriptionLockedAt: locked.descriptionLockedAt, revision: 3 });

    const removeMaster = await route(`/${mine.id}/views/master-1?revision=3`, 'DELETE');
    expect([removeMaster.status, (await removeMaster.json() as { code: string }).code]).toEqual([409, 'master_locked']);
    const secondMaster = await route(`/${mine.id}/views`, 'POST', { revision: 3, view: view('master-2') });
    expect([secondMaster.status, (await secondMaster.json() as { code: string }).code]).toEqual([409, 'master_locked']);
    // An edit cannot smuggle a new master in either.
    const smuggled = await updateCharacter(env, OWNER, mine.id, { revision: 3, name: 'N', masterViewId: 'other', visibility: 'public' } as never);
    expect(smuggled).toMatchObject({ masterViewId: 'master-1', visibility: 'private' });
    expect(bucketState.objects.size).toBe(1);
  });

  it('refuses a handle another of the owner\'s characters has, and a reserved one', async () => {
    const mara = await saved();
    await saved(intent('browser-tomas-001', { handle: 'tomas', name: 'Tomas' }));
    await expect(updateCharacter(env, OWNER, mara.id, { revision: 1, handle: 'TOMAS' })).rejects.toMatchObject({ status: 409, code: 'handle_taken' });
    await expect(updateCharacter(env, OWNER, mara.id, { revision: 1, handle: 'Video1' })).rejects.toMatchObject({ status: 400, code: 'invalid_handle' });
    expect((await updateCharacter(env, OWNER, mara.id, { revision: 1, handle: 'mara' })).handle).toBe('mara'); // its own handle, recased
  });

  it('admits an angle at the threshold, refuses one below it, and one per slot', async () => {
    const mine = await saved();
    const below = await route(`/${mine.id}/views`, 'POST', { revision: 1, view: view('left-1', 'three-quarter-left', 4, { match: 0.44 }) });
    expect([below.status, (await below.json() as { code: string }).code]).toEqual([400, 'below_admission']);

    const added = await route(`/${mine.id}/views`, 'POST', { revision: 1, view: view('left-1', 'three-quarter-left', 4, { match: ADMIT_AT }) });
    expect(added.status).toBe(201);
    const body = await added.json() as CloudCharacterSaved;
    expect(body.character.revision).toBe(2);
    expect(body.uploads.map(upload => upload.viewId)).toEqual(['left-1']);
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 4 });
    expect((await put(body.uploads[0].url, bytesOf(4))).status).toBe(200);
    expect(storage()).toEqual({ used_bytes: 7, reserved_bytes: 0 });
    expect((await getCharacter(env, OWNER, mine.id))?.views.map(item => [item.id, item.match, item.state])).toEqual([['master-1', null, 'ready'], ['left-1', ADMIT_AT, 'ready']]);

    const again = await route(`/${mine.id}/views`, 'POST', { revision: 2, view: view('left-2', 'three-quarter-left') });
    expect([again.status, (await again.json() as { code: string }).code]).toEqual([409, 'slot_taken']);
    // Profile uses the lower bar; a full-body image with no usable face is kept, not face-checked.
    expect((await route(`/${mine.id}/views`, 'POST', { revision: 2, view: view('profile-1', 'profile', 3, { match: 0.4 }) })).status).toBe(201);
    expect((await route(`/${mine.id}/views`, 'POST', { revision: 3, view: view('body-1', 'full-body', 3, { match: null }) })).status).toBe(201);
  });

  it('refuses a view that would not fit the library, and leaves the revision alone', async () => {
    const mine = await saved();
    db.exec("UPDATE account_storage SET limit_bytes=5 WHERE user_id='owner'");
    const response = await route(`/${mine.id}/views`, 'POST', { revision: 1, view: view('left-1', 'three-quarter-left', 3) });
    expect([response.status, (await response.json() as { code: string }).code]).toEqual([409, 'capacity']);
    expect((await getCharacter(env, OWNER, mine.id))?.revision).toBe(1);
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 0 });
  });

  it('removes an angle, frees its bytes, queues its object and never reuses its id', async () => {
    const mine = await saved(intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left', 5)] }), { 'left-1': 5 });
    expect(storage()).toEqual({ used_bytes: 8, reserved_bytes: 0 });

    const removed = await route(`/${mine.id}/views/left-1?revision=1`, 'DELETE');
    expect(removed.status).toBe(200);
    expect((await removed.json() as { character: CloudCharacter }).character).toMatchObject({ revision: 2, views: [{ id: 'master-1' }] });
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 0 });
    expect(bucketState.objects.size).toBe(1);

    const reused = await route(`/${mine.id}/views`, 'POST', { revision: 2, view: view('left-1', 'three-quarter-left') });
    expect([reused.status, (await reused.json() as { code: string }).code]).toEqual([409, 'view_exists']);
    expect((await route(`/${mine.id}/views`, 'POST', { revision: 2, view: view('left-2', 'three-quarter-left') })).status).toBe(201);
  });

  it('replaces looks as a set, and retires an outfit image no look points at', async () => {
    const mine = await saved(intent('browser-mara-0001', {
      views: [view('master-1'), view('coat-image', 'look', 4), view('hat-image', 'look', 6)],
      looks: [{ id: 'coat', label: 'Coat', description: 'A yellow coat.', viewId: 'coat-image' }, { id: 'hat', label: 'Hat', description: 'A felt hat.', viewId: 'hat-image' }],
    }), { 'coat-image': 4, 'hat-image': 6 });
    expect(mine.looks.map(look => [look.id, look.viewId])).toEqual([['coat', 'coat-image'], ['hat', 'hat-image']]);
    expect(storage()).toEqual({ used_bytes: 13, reserved_bytes: 0 });

    const edited = await updateCharacter(env, OWNER, mine.id, { revision: 1, looks: [{ id: 'hat', label: 'Felt hat', description: 'A felt hat.', viewId: 'hat-image' }, { id: 'scarf', label: 'Scarf', description: 'A red scarf.' }] });
    expect(edited.looks).toEqual([{ id: 'hat', label: 'Felt hat', description: 'A felt hat.', viewId: 'hat-image' }, { id: 'scarf', label: 'Scarf', description: 'A red scarf.' }]);
    expect(edited.views.map(item => item.id)).toEqual(['master-1', 'hat-image']);
    expect(storage()).toEqual({ used_bytes: 9, reserved_bytes: 0 });
    expect(bucketState.objects.size).toBe(2);

    await expect(updateCharacter(env, OWNER, mine.id, { revision: 2, looks: [{ id: 'bad', label: 'Bad', description: '', viewId: 'master-1' }] })).rejects.toMatchObject({ status: 400, code: 'invalid_look' });
    // Removing the image unlinks the look that used it.
    const unlinked = await (await route(`/${mine.id}/views/hat-image?revision=2`, 'DELETE')).json() as { character: CloudCharacter };
    expect(unlinked.character.looks[0]).toEqual({ id: 'hat', label: 'Felt hat', description: 'A felt hat.' });
  });
});

describe('reading a view\'s bytes', () => {
  it('serves them through a ten-minute link, and stops when the character is deleted', async () => {
    const mine = await saved();
    const access = await route(`/${mine.id}/views/master-1/access`, 'POST');
    expect(access.status).toBe(200);
    const { url, expiresAt } = await access.json() as { url: string; expiresAt: number };
    expect(expiresAt - Date.now()).toBeGreaterThan(590_000);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(600_000);

    const read = await publicCharacterMedia(new Request(url), env);
    expect(read?.status).toBe(200);
    expect(read?.headers.get('content-type')).toBe('image/webp');
    expect(read?.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await read!.arrayBuffer())).toEqual(bytesOf(3));
    // A read link is not a write link.
    expect((await put(url)).status).toBe(405);

    await deleteCharacter(env, OWNER, mine.id);
    expect((await publicCharacterMedia(new Request(url), env))?.status).toBe(404);
  });

  it('has no link for a view whose bytes have not arrived, or that does not exist', async () => {
    const pending = await createCharacter(env, OWNER, intent());
    expect((await route(`/${pending.character.id}/views/master-1/access`, 'POST')).status).toBe(404);
    expect((await route(`/${pending.character.id}/views/nope/access`, 'POST')).status).toBe(404);
  });
});

describe('deleting a character', () => {
  it('soft-deletes its rows, frees its bytes and queues every R2 object', async () => {
    const mine = await saved(intent('browser-mara-0001', { views: [view('master-1'), view('left-1', 'three-quarter-left', 5)] }), { 'left-1': 5 });
    const keys = [...bucketState.objects.keys()].sort();
    expect(keys).toHaveLength(2);
    // R2 is down: the durable queue is what guarantees the files go.
    const remove = vi.spyOn(bucketState.bucket, 'delete').mockRejectedValue(new Error('R2 unavailable'));

    expect((await route(`/${mine.id}`, 'DELETE')).status).toBe(200);

    expect(queued()).toEqual(keys);
    expect(db.prepare('SELECT deleted FROM account_characters WHERE id=?').get(mine.id)).toEqual({ deleted: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_character_views WHERE deleted=0').get()).toEqual({ n: 0 });
    expect(storage()).toEqual({ used_bytes: 0, reserved_bytes: 0 });
    expect((await route(`/${mine.id}`)).status).toBe(404);
    expect((await route(`/${mine.id}`, 'DELETE')).status).toBe(404);
    expect(await listCharacters(env, OWNER)).toEqual([]);

    remove.mockRestore();
    await cleanupObjects(env);
    expect(queued()).toEqual([]);
    expect(bucketState.objects.size).toBe(0);
  });

  it('releases the reservation of a view that never arrived, and stops its upload link', async () => {
    const pending = await createCharacter(env, OWNER, intent());
    expect(storage()).toEqual({ used_bytes: 0, reserved_bytes: 3 });
    await deleteCharacter(env, OWNER, pending.character.id);
    expect(storage()).toEqual({ used_bytes: 0, reserved_bytes: 0 });
    expect((await put(pending.uploads[0].url)).status).toBe(404);
    expect(bucketState.objects.size).toBe(0);
  });

  it('frees the handle and the client id, so the browser copy can be added again', async () => {
    const first = await saved();
    await deleteCharacter(env, OWNER, first.id);
    const second = await saved();
    expect(second.id).not.toBe(first.id);
    expect(second.handle).toBe('Mara');
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_characters').get()).toEqual({ n: 2 });
  });

  it('keeps a result\'s match score after its character is deleted', async () => {
    const mine = await saved();
    db.exec("INSERT INTO account_assets (id,user_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES ('asset-1','owner','k','video','video/mp4',1,'{}',1)");
    db.prepare("INSERT INTO account_asset_scores (asset_id,character_id,user_id,status,scorer,cosine,created_at) VALUES ('asset-1',?,'owner','scored','sface-2021dec-int8@1',0.61,1)").run(mine.id);
    await deleteCharacter(env, OWNER, mine.id);
    expect(db.prepare('SELECT cosine FROM account_asset_scores').get()).toEqual({ cosine: 0.61 });
  });

  it('goes with the account', async () => {
    const mine = await saved();
    await deleteAccount(env, 'owner');
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_characters').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_character_views').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT user_id FROM account_deletions').get()).toEqual({ user_id: 'owner' });
    expect(await getCharacter(env, OWNER, mine.id)).toBeNull();
  });
});

describe('uploads that never finish', () => {
  it('gives back the bytes after a day: the whole character when its master never arrived, one view otherwise', async () => {
    const abandoned = await createCharacter(env, OWNER, intent('browser-ghost-0001', { handle: 'Ghost', name: 'Ghost' }));
    const kept = await saved(intent('browser-mara-0001', { looks: [] }));
    const angle = await (await route(`/${kept.id}/views`, 'POST', { revision: 1, view: view('left-1', 'three-quarter-left', 4) })).json() as CloudCharacterSaved;
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 7 });

    await cleanupCharacters(env, Date.now() + PENDING_VIEW_TTL_MS - 60_000);
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 7 }); // not yet

    await cleanupCharacters(env, Date.now() + PENDING_VIEW_TTL_MS + 60_000);
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 0 });
    expect(await getCharacter(env, OWNER, abandoned.character.id)).toBeNull();
    const after = await getCharacter(env, OWNER, kept.id);
    expect(after?.views.map(item => item.id)).toEqual(['master-1']);
    expect(after?.revision).toBe(angle.character.revision + 1);
    expect((await put(angle.uploads[0].url, bytesOf(4))).status).toBe(404);
  });

  it('lets a later request take over an upload whose Worker died mid-transfer', async () => {
    const created = await createCharacter(env, OWNER, intent());
    db.prepare("UPDATE account_character_views SET state='uploading',claimed_at=?").run(Date.now() - 10_000);
    expect((await put(created.uploads[0].url)).status).toBe(409); // still plausibly in flight
    db.prepare('UPDATE account_character_views SET claimed_at=?').run(Date.now() - 600_000);
    expect((await put(created.uploads[0].url)).status).toBe(200);
    expect(storage()).toEqual({ used_bytes: 3, reserved_bytes: 0 });
  });
});

describe('wired into the Worker', () => {
  const worker = (path: string, init: RequestInit = {}) => handleRequest(new Request(`http://localhost:8797${path}`, init), env);

  it('serves the routes behind the same origin, session and account-id checks as the rest', async () => {
    const headers = { Origin: env.APP_ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' };
    const created = await worker('/api/account/characters', { method: 'POST', headers, body: JSON.stringify(intent()) });
    expect(created.status).toBe(201);
    const { uploads, character } = await created.json() as CloudCharacterSaved;
    const uploaded = await worker(new URL(uploads[0].url).pathname, { method: 'PUT', headers: { Origin: env.APP_ORIGIN, 'Content-Type': 'image/webp' }, body: bytesOf(3) });
    expect(uploaded.status).toBe(200);
    expect(uploaded.headers.get('access-control-allow-origin')).toBe(env.APP_ORIGIN);
    expect((await (await worker('/api/account/characters', { headers: { Cookie: cookie } })).json() as { characters: CloudCharacter[] }).characters.map(item => item.id)).toEqual([character.id]);

    expect((await worker('/api/account/characters', { method: 'POST', headers: { ...headers, Origin: 'https://evil.example' }, body: JSON.stringify(intent('browser-evil-0001')) })).status).toBe(403);
    expect((await worker('/api/account/characters')).status).toBe(401);
    // The browser thought it was another account: refuse before anything is read.
    expect((await worker('/api/account/characters', { headers: { Cookie: cookie, 'X-Account-Id': 'other' } })).status).toBe(409);
    expect((await worker(`/api/account/characters/${character.id}`, { headers: { Cookie: otherCookie, 'X-Account-Id': 'other' } })).status).toBe(404);
  });

  it('bounds the request body', async () => {
    const headers = { Origin: env.APP_ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' };
    expect((await worker('/api/account/characters', { method: 'POST', headers, body: JSON.stringify(intent('browser-mara-0001', { description: 'x'.repeat(40_000) })) })).status).toBe(413);
    // Larger than the default 2 KB account body, and allowed.
    expect((await worker('/api/account/characters', { method: 'POST', headers, body: JSON.stringify(intent('browser-mara-0001', { description: 'x'.repeat(1_100), looks: Array.from({ length: 6 }, (_, index) => ({ id: `look-${index}`, label: `Look ${index}`, description: 'y'.repeat(400) })) })) })).status).toBe(201);
  });
});

describe('quota bookkeeping that has drifted', () => {
  it('still lets a character be deleted when the counters are lower than its bytes', async () => {
    const mine = await saved();
    db.exec("UPDATE account_storage SET used_bytes=1 WHERE user_id='owner'");
    await deleteCharacter(env, OWNER, mine.id);
    expect(storage()).toEqual({ used_bytes: 0, reserved_bytes: 0 });
    expect(await getCharacter(env, OWNER, mine.id)).toBeNull();
  });
});
