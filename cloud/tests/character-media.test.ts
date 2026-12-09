/**
 * The provider media cache for account characters (spec: "Provider cache" and
 * "When slots run out"; cloud/src/character-media.ts, migration 0017).
 *
 * An agent's scene goes to Runware with each character view uploaded once and
 * sent by `mediaUUID` afterwards, scoped to the Connection and the bytes. A
 * stale id falls back to sending the image. Removing a view or a character
 * deletes its provider copies. Runware is a mocked `fetch`; nothing leaves.
 */
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { compileScene } from '../../lib/characters/compile';
import { handleKey } from '../../lib/characters/handle';
import type { Character } from '../../lib/characters/types';
import { MARA, SHARED_SCENE, TOMAS } from '../../tests/characters/fixtures';
import { deleteCharacter, findCharacterMedia, forgetCharacterMedia, recordCharacterMedia, removeCharacterView, updateCharacter } from '../src/characters';
import { adapterFor } from '../src/providers';
import { sendsCastById, submitCastWithMediaCache } from '../src/character-media';
import type { JobRow } from '../src/jobs';
import type { Env } from '../src/security';
import { saveConnection } from '../src/vault';
import { agentEnv, connectProvider, OWNER, seedAgent, seedUser } from './agent-fixtures';
import { connectAgent } from './mcp-harness';

const WAN = { provider: 'runware', modelId: 'alibaba:wan@3.0', mediaType: 'video', inputMode: 'reference' } as const;
const OTHER = 'other';
const session = { userId: OWNER, via: 'session' as const };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function seedCharacter(db: DatabaseSync, objects: Map<string, { bytes: Uint8Array; contentType: string }>, character: Character, owner = OWNER) {
  db.prepare(`INSERT INTO account_characters (id,user_id,visibility,client_id,client_revision,handle,handle_key,name,origin,description,description_locked_at,master_view_id,master_locked_at,real_person_consent_at,voice_consent_at,scorer,revision,deleted,created_at,updated_at)
    VALUES (?,?,'private',?,1,?,?,?,?,?,?,?,?,NULL,NULL,NULL,1,0,?,?)`)
    .run(character.id, owner, `client-${character.id}`, character.handle, handleKey(character.handle), character.name, character.origin, character.description,
      character.descriptionLockedAt, character.masterViewId, character.masterLockedAt, character.createdAt, character.updatedAt);
  for (const item of character.views) {
    const key = `accounts/${owner}/characters/${character.id}/${item.id}`;
    db.prepare(`INSERT INTO account_character_views (id,character_id,user_id,view_id,slot,object_key,mime_type,bytes,width,height,origin,match_cosine,state,deleted,added_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'ready',0,?,?)`)
      .run(`${character.id}:${item.id}`, character.id, owner, item.id, item.slot, key, item.mimeType, item.bytes, item.width, item.height, item.origin, item.match, item.addedAt, item.addedAt);
    const bytes = new Uint8Array(item.bytes);
    bytes.set(new TextEncoder().encode(`${character.id}/${item.id}`).subarray(0, item.bytes));
    objects.set(key, { bytes, contentType: item.mimeType });
  }
  character.looks.forEach((look, position) => {
    db.prepare('INSERT INTO account_character_looks (character_id,look_id,position,label,description,view_id) VALUES (?,?,?,?,?,?)')
      .run(character.id, look.id, position, look.label, look.description, look.viewId ?? null);
  });
}

/** Runware, mocked: uploads answer fresh UUIDs, video tasks are accepted unless a test says otherwise. */
function runware(options: { refuseIds?: Set<string>; refuseFirstNaming?: string } = {}) {
  let refusals = options.refuseFirstNaming ? 1 : 0;
  let uploads = 0;
  const calls: Record<string, unknown>[][] = [];
  const fetch = vi.fn(async (_url: string, init: { body: string }) => {
    const tasks = JSON.parse(init.body) as Record<string, unknown>[];
    calls.push(tasks);
    const [task] = tasks;
    if (task.taskType === 'mediaStorage' && task.operation === 'upload') {
      return Response.json({ data: [{ taskType: 'mediaStorage', taskUUID: task.taskUUID, operation: 'upload', mediaUUID: `00000000-0000-4000-8000-${String(++uploads).padStart(12, '0')}` }] });
    }
    if (task.taskType === 'mediaStorage' && task.operation === 'delete') return Response.json({ data: [{ mediaUUID: task.media }] });
    if (task.taskType === 'videoInference') {
      const images = ((task.inputs as { referenceImages?: string[] })?.referenceImages ?? []);
      if (refusals > 0) {
        refusals -= 1;
        return Response.json({ errors: [{ message: 'Invalid media UUID.', parameter: options.refuseFirstNaming }] }, { status: 400 });
      }
      if (images.some(image => options.refuseIds?.has(image))) {
        return Response.json({ errors: [{ code: 'invalidMediaUUID', message: 'Invalid media UUID.', parameter: 'inputs.referenceImages' }] }, { status: 400 });
      }
      return Response.json({ data: [] });
    }
    return Response.json({ data: [{ status: 'processing' }] });
  });
  vi.stubGlobal('fetch', fetch);
  const of = (kind: string, operation?: string) => calls.filter(([task]) => task.taskType === kind && (operation === undefined || task.operation === operation)).map(([task]) => task);
  return { fetch, calls, of };
}

async function setup() {
  const { db, env, objects } = agentEnv({
    CLOUD_GENERATION_PROVIDERS: 'runware', GENERATION: { create: vi.fn(async () => ({})), get: vi.fn() } as never,
    ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }),
  } as Partial<Env>);
  connectProvider(db, 'runware');
  // A real, decryptable key: the Worker needs it to upload and delete. Revision 2 after this.
  await saveConnection(env, OWNER, 'runware', { apiKey: 'rw-account-key' });
  seedCharacter(db, objects, MARA);
  seedCharacter(db, objects, TOMAS);
  seedUser(db, OTHER);
  const client = await connectAgent(env, await seedAgent(env, { allowUnknownCost: true, budgetUsd: 50 }));
  let runs = 0;
  /** An agent's generate for the shared scene, then the Worker's submit of that job. */
  const generateAndSubmit = async () => {
    const started = await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: SHARED_SCENE.prompt, characters: SHARED_SCENE.cast, idempotencyKey: `run-${++runs}` } });
    expect(started.isError).toBeFalsy();
    const job = db.prepare('SELECT * FROM account_jobs ORDER BY created_at DESC, rowid DESC LIMIT 1').get() as unknown as JobRow;
    const submitted = await adapterFor(env, 'runware').submit(env, job);
    return { job, handle: submitted.handle! };
  };
  const mediaRows = () => db.prepare('SELECT * FROM account_character_media ORDER BY created_at').all() as { character_id: string; view_id: string; connection_id: string; connection_revision: number; content_hash: string; remote_id: string }[];
  return { db, env, objects, client, generateAndSubmit, mediaRows };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('compiling against the vendor maximum', () => {
  it('sends every view of the shared scene to Wan 3.0, past the five a data-URI request carried', async () => {
    const compiled = compileScene({ ...WAN, prompt: SHARED_SCENE.prompt, cast: SHARED_SCENE.cast, characters: SHARED_SCENE.characters });
    expect(compiled.ok && compiled.sendsById).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.capacity).toBe(10);
    expect(compiled.inlineCapacity).toBe(5);
    expect(compiled.images.length).toBeGreaterThan(5);
    expect(compiled.dropped).toEqual([]);
  });
});

describe('the account cache', () => {
  it('uploads each view once, sends ids, and reuses them on the next job', async () => {
    const { generateAndSubmit, mediaRows } = await setup();
    const mock = runware();
    const first = await generateAndSubmit();
    const request = JSON.parse(first.job.request_json) as CloudJobRequest;
    const count = request.referenceIds.length;
    expect(count).toBeGreaterThan(5);

    expect(mock.of('mediaStorage', 'upload')).toHaveLength(count);
    const [video] = mock.of('videoInference');
    const sent = (video.inputs as { referenceImages: string[] }).referenceImages;
    expect(sent).toHaveLength(count);
    expect(sent.every(id => UUID.test(id))).toBe(true);
    expect(first.handle.castMedia).toEqual(sent);
    // Cached rows: per view, on this Connection's id and revision, keyed by the bytes.
    const rows = mediaRows();
    expect(rows).toHaveLength(count);
    expect(rows.every(row => row.connection_id === 'connection-runware-owner' && row.connection_revision === 2 && /^[0-9a-f]{64}$/.test(row.content_hash))).toBe(true);

    const second = await generateAndSubmit();
    expect(mock.of('mediaStorage', 'upload')).toHaveLength(count);
    expect((mock.of('videoInference')[1].inputs as { referenceImages: string[] }).referenceImages).toEqual(sent);
    expect(second.handle.castMedia).toEqual(sent);
  });

  it('keeps cached ids when a task ends, and forgets them when it failed on a stale id', async () => {
    const { env, generateAndSubmit, mediaRows } = await setup();
    const mock = runware();
    const { job, handle } = await generateAndSubmit();
    const count = mediaRows().length;

    mock.fetch.mockResolvedValueOnce(Response.json({ data: [{ status: 'success', videoURL: 'https://vm.runware.ai/out.mp4' }] }));
    await adapterFor(env, 'runware').poll(env, job, handle);
    expect(mock.of('mediaStorage', 'delete')).toHaveLength(0);
    expect(mediaRows()).toHaveLength(count);

    mock.fetch.mockResolvedValueOnce(Response.json({ data: [{ status: 'error', message: 'Media UUID not found.' }] }));
    expect(await adapterFor(env, 'runware').poll(env, job, handle)).toMatchObject({ state: 'failed' });
    expect(mediaRows()).toHaveLength(0);
  });

  it('falls back to sending the image when Runware refuses a cached id, and forgets that id', async () => {
    const { generateAndSubmit, mediaRows } = await setup();
    const first = runware();
    // In send order, as the first job used them.
    const cached = (await generateAndSubmit()).handle.castMedia!;
    vi.unstubAllGlobals();

    const mock = runware({ refuseIds: new Set([cached[0]]) });
    const { handle } = await generateAndSubmit();
    expect(first.of('videoInference')).toHaveLength(1);
    const [refused, retried] = mock.of('videoInference');
    expect((refused.inputs as { referenceImages: string[] }).referenceImages[0]).toBe(cached[0]);
    const images = (retried.inputs as { referenceImages: string[] }).referenceImages;
    // Runware names the field, not the image, so every cached id is suspect: each
    // image goes as itself (a data URI here, the scoped address in production).
    expect(images).toHaveLength(cached.length);
    expect(images.every(image => image.startsWith('data:'))).toBe(true);
    expect(mediaRows()).toHaveLength(0);
    // The copies that may still exist are deleted rather than left unreferenced.
    expect(mock.of('mediaStorage', 'delete').map(task => task.media).sort()).toEqual([...cached].sort());
    expect(handle.castMedia).toBeUndefined();
  });

  it('resends only the image the provider names, when it names one', async () => {
    const { generateAndSubmit, mediaRows } = await setup();
    runware();
    const cached = (await generateAndSubmit()).handle.castMedia!;
    vi.unstubAllGlobals();

    const mock = runware({ refuseFirstNaming: 'inputs.referenceImages[2]' });
    const { handle } = await generateAndSubmit();
    const [, retried] = mock.of('videoInference');
    const images = (retried.inputs as { referenceImages: string[] }).referenceImages;
    expect(images[2].startsWith('data:')).toBe(true);
    expect(images.filter((_, index) => index !== 2)).toEqual(cached.filter((_, index) => index !== 2));
    expect(mediaRows().map(row => row.remote_id)).not.toContain(cached[2]);
    expect(mediaRows()).toHaveLength(cached.length - 1);
    expect(handle.castMedia).toEqual(cached.filter((_, index) => index !== 2));
  });

  it('never sends an id made under a key that has since been replaced', async () => {
    const { env, generateAndSubmit, mediaRows } = await setup();
    const mock = runware();
    await generateAndSubmit();
    const count = mediaRows().length;
    await saveConnection(env, OWNER, 'runware', { apiKey: 'rw-replaced-key' });
    await generateAndSubmit();
    expect(mock.of('mediaStorage', 'upload')).toHaveLength(count * 2);
    expect(new Set(mediaRows().map(row => row.connection_revision))).toEqual(new Set([2, 3]));
  });

  it('keeps cached ids when a task fails for a reason that names no media id', async () => {
    const { env, generateAndSubmit, mediaRows } = await setup();
    const mock = runware();
    const { job, handle } = await generateAndSubmit();
    const count = mediaRows().length;
    mock.fetch.mockResolvedValueOnce(Response.json({ data: [{ status: 'error', message: 'The input image was not found at that address.' }] }));
    expect(await adapterFor(env, 'runware').poll(env, job, handle)).toMatchObject({ state: 'failed' });
    expect(mediaRows()).toHaveLength(count);
    expect(mock.of('mediaStorage', 'delete')).toHaveLength(0);
  });

  it('dropping an outfit image from the looks deletes its provider copy', async () => {
    const { db, env, generateAndSubmit, mediaRows } = await setup();
    const mock = runware();
    await generateAndSubmit();
    const look = mediaRows().find(row => row.character_id === 'mara' && row.view_id === 'mara-look-rain')!;
    expect(look).toBeTruthy();
    const revision = (db.prepare("SELECT revision FROM account_characters WHERE id='mara'").get() as { revision: number }).revision;
    await updateCharacter(env, session, 'mara', { revision, looks: [{ id: 'look-rain', label: 'Rain coat', description: 'A long yellow rain coat.' }] });
    expect(mock.of('mediaStorage', 'delete').map(task => task.media)).toEqual([look.remote_id]);
    expect(mediaRows().some(row => row.view_id === 'mara-look-rain')).toBe(false);
    expect(mediaRows().some(row => row.view_id === 'mara-left')).toBe(true);
  });

  it('removing a view deletes its provider copy; deleting the character deletes the rest', async () => {
    const { db, env, generateAndSubmit, mediaRows } = await setup();
    const mock = runware();
    await generateAndSubmit();
    const left = mediaRows().find(row => row.character_id === 'mara' && row.view_id === 'mara-left')!;
    const revision = (db.prepare("SELECT revision FROM account_characters WHERE id='mara'").get() as { revision: number }).revision;

    await removeCharacterView(env, session, 'mara', 'mara-left', revision);
    expect(mock.of('mediaStorage', 'delete').map(task => task.media)).toEqual([left.remote_id]);
    expect(mediaRows().some(row => row.view_id === 'mara-left')).toBe(false);

    const rest = mediaRows().filter(row => row.character_id === 'mara').map(row => row.remote_id);
    expect(rest.length).toBeGreaterThan(0);
    await deleteCharacter(env, session, 'mara');
    expect(mock.of('mediaStorage', 'delete').map(task => task.media)).toEqual([left.remote_id, ...rest]);
    expect(mediaRows().some(row => row.character_id === 'mara')).toBe(false);
    expect(mediaRows().some(row => row.character_id === 'tomas')).toBe(true);
  });

  it('only forgets, without a provider call, copies made under a key that is gone', async () => {
    const { env, generateAndSubmit, mediaRows } = await setup();
    const mock = runware();
    await generateAndSubmit();
    await saveConnection(env, OWNER, 'runware', { apiKey: 'rw-replaced-key' });
    await deleteCharacter(env, session, 'tomas');
    expect(mock.of('mediaStorage', 'delete')).toHaveLength(0);
    expect(mediaRows().some(row => row.character_id === 'tomas')).toBe(false);
  });

  it('goes through canAccessCharacter: another account reads, writes and forgets nothing', async () => {
    const { env, generateAndSubmit, mediaRows } = await setup();
    runware();
    await generateAndSubmit();
    const row = mediaRows()[0];
    const key = { provider: 'runware' as const, connectionId: row.connection_id, connectionRevision: row.connection_revision, contentHash: row.content_hash };
    const stranger = { userId: OTHER, via: 'session' as const };
    expect(await findCharacterMedia(env, session, row.character_id, row.view_id, key)).toBe(row.remote_id);
    expect(await findCharacterMedia(env, stranger, row.character_id, row.view_id, key)).toBeNull();
    expect(await recordCharacterMedia(env, stranger, row.character_id, row.view_id, { ...key, contentHash: 'a'.repeat(64) }, '00000000-0000-4000-8000-00000000ffff')).toBe(false);
    const before = mediaRows().length;
    expect(await forgetCharacterMedia(env, stranger, [row.remote_id])).toBe(0);
    expect(mediaRows()).toHaveLength(before);
    // A view that is not live gains no row.
    expect(await recordCharacterMedia(env, session, row.character_id, 'no-such-view', { ...key, contentHash: 'b'.repeat(64) }, '00000000-0000-4000-8000-00000000fffe')).toBe(false);
  });

  it('deletes, when the task ends, a copy it uploaded but could not record', async () => {
    const { db, env, client, mediaRows } = await setup();
    const mock = runware();
    expect((await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: SHARED_SCENE.prompt, characters: SHARED_SCENE.cast, idempotencyKey: 'untracked' } })).isError).toBeFalsy();
    const job = db.prepare('SELECT * FROM account_jobs ORDER BY created_at DESC, rowid DESC LIMIT 1').get() as unknown as JobRow;
    // An angle is removed while the job is uploading, so its copy cannot be recorded against it.
    const send = mock.fetch.getMockImplementation()!;
    mock.fetch.mockImplementation(async (url: string, init: { body: string }) => {
      if ((JSON.parse(init.body) as { taskType: string }[])[0].taskType === 'mediaStorage') db.prepare("UPDATE account_character_views SET deleted=1 WHERE character_id='mara' AND view_id='mara-left'").run();
      return send(url, init);
    });
    const { handle } = await adapterFor(env, 'runware').submit(env, job);
    const recorded = new Set(mediaRows().map(row => row.remote_id));
    const untracked = handle!.storedMedia ?? [];
    expect(untracked).toHaveLength(1);
    expect(recorded.has(untracked[0])).toBe(false);
    expect(handle!.castMedia).not.toContain(untracked[0]);
    mock.fetch.mockResolvedValueOnce(Response.json({ data: [{ status: 'success', videoURL: 'https://vm.runware.ai/out.mp4' }] }));
    await adapterFor(env, 'runware').poll(env, job, handle!);
    expect(mock.of('mediaStorage', 'delete').map(task => task.media)).toEqual(untracked);
    expect(mediaRows()).toHaveLength(recorded.size);
  });

  it('leaves a Model without media ids, and a cast it cannot match, exactly as before', async () => {
    const { env } = await setup();
    const mock = runware();
    const job = { id: 'job', user_id: OWNER, agent_id: null, connection_id: 'connection-runware-owner', connection_revision: 2 } as unknown as JobRow;
    const ghost: CloudJobRequest = {
      provider: 'runware', modelId: WAN.modelId, mediaType: 'video', inputMode: 'reference', prompt: 'Ghost walks', values: {}, referenceIds: ['upload-1'],
      cast: { prompt: '@ghost walks', members: [{ characterId: 'ghost', name: 'Ghost', handle: 'ghost', viewIds: ['ghost-master'] }] },
    };
    const submit = vi.fn(async (images: string[]) => images);
    // A character this account does not have (a browser-only one): sent as it always was.
    expect(sendsCastById(ghost)).toBe(true);
    expect(await submitCastWithMediaCache(env, job, ghost, 'rw-account-key', ['data:image/webp;base64,AA=='], submit)).toEqual({ result: ['data:image/webp;base64,AA=='], castMedia: [] });
    // Atlas has no media cache here, so its scenes never go by id.
    expect(sendsCastById({ ...ghost, provider: 'atlas', modelId: 'bytedance/seedance-2.5/reference-to-video' })).toBe(false);
    // No cast, no cache.
    expect(sendsCastById({ ...ghost, cast: undefined })).toBe(false);
    expect(mock.of('mediaStorage')).toHaveLength(0);
  });
});
