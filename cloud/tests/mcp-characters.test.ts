/**
 * Characters for connected agents (docs/codex/specs/2026-12-08-character-library-design.md,
 * "MCP support" and the MCP line of the test plan), through a real MCP client.
 *
 * The scene in tests/characters/fixtures.ts is the one the studio's own
 * compiler tests use, so "the MCP tools compile exactly as the UI does" is
 * checked against the same input on both sides.
 */
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { castDisabledReason, compileScene, type CompiledScene } from '../../lib/characters/compile';
import { handleKey } from '../../lib/characters/handle';
import { matchDisplayScore } from '../../lib/characters/thresholds';
import type { Character } from '../../lib/characters/types';
import type { ScoreServiceRequest } from '../../lib/characters/scorer/protocol';
import { MARA, SHARED_SCENE, TOMAS, character as fixtureCharacter, view } from '../../tests/characters/fixtures';
import { canAccessCharacter, deleteCharacter, publicCharacterMedia } from '../src/characters';
import { getJob } from '../src/jobs';
import { publicMedia } from '../src/uploads';
import { TOOLS } from '../src/mcp/tools';
import { scoreAgentJob } from '../src/scoring/client';
import { writeMatches } from '../src/scoring/scores';
import type { Env } from '../src/security';
import { accountCall, agentEnv, connectProvider, OWNER, seedAgent, seedUser, signIn } from './agent-fixtures';
import { connectAgent, fakeTime, structured } from './mcp-harness';

const OTHER = 'other';
const NADIA = fixtureCharacter({ id: 'nadia', name: 'Nadia', handle: 'Nadia', views: [view('nadia-master', 'master')] });
const WEBP_OUT = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 9, 9]);
const images = () => ({
  input: () => ({ transform() { return this; }, output: async () => ({ response: () => new Response(WEBP_OUT), contentType: () => 'image/webp' }) }),
}) as never;

/** Distinct bytes per view, so a staged copy can be traced back to the view it came from. */
function viewBytes(characterId: string, viewId: string, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const label = new TextEncoder().encode(`${characterId}/${viewId}`);
  bytes.set(label.subarray(0, length));
  return bytes;
}

/** An account character as the Worker stores it, every view uploaded. */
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
    objects.set(key, { bytes: viewBytes(character.id, item.id, item.bytes), contentType: item.mimeType });
  }
  character.looks.forEach((look, position) => {
    db.prepare('INSERT INTO account_character_looks (character_id,look_id,position,label,description,view_id) VALUES (?,?,?,?,?,?)')
      .run(character.id, look.id, position, look.label, look.description, look.viewId ?? null);
  });
}

function setup(extra: Partial<Env> = {}) {
  const create = vi.fn(async () => ({}));
  const { db, env, objects } = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'runware,atlas', GENERATION: { create, get: vi.fn() } as never, ...extra });
  for (const provider of ['runware', 'atlas']) connectProvider(db, provider);
  seedCharacter(db, objects, MARA);
  seedCharacter(db, objects, TOMAS);
  seedUser(db, OTHER);
  seedCharacter(db, objects, NADIA, OTHER);
  return { db, env, objects, create };
}
// Runware has no published prices, so runs there need the unpriced grant.
const agentOf = (env: Env) => seedAgent(env, { allowUnknownCost: true, budgetUsd: 50 });

const WAN = { provider: 'runware', modelId: 'alibaba:wan@3.0', mediaType: 'video', inputMode: 'reference' } as const;
const KLING = { provider: 'atlas', modelId: 'kwaivgi/kling-v4.0/reference-to-video', mediaType: 'video', inputMode: 'reference' } as const;
const FLUX = { provider: 'atlas', modelId: 'black-forest-labs/flux-schnell', mediaType: 'image', inputMode: 'text' } as const;
const sharedArgs = { prompt: SHARED_SCENE.prompt, characters: SHARED_SCENE.cast };
/** What the studio compiles for the same scene: the browser's characters, the browser's call. */
const browserCompile = (model: { provider: string; modelId: string }, looseReferences = 0) => {
  const compiled = compileScene({ provider: model.provider, modelId: model.modelId, prompt: SHARED_SCENE.prompt, cast: SHARED_SCENE.cast, characters: SHARED_SCENE.characters, looseReferences });
  if (!compiled.ok) throw new Error(compiled.block.message);
  return compiled;
};
const jobRows = (db: DatabaseSync) => db.prepare('SELECT * FROM account_jobs').all() as { id: string; request_json: string }[];
const readyUploads = (db: DatabaseSync) => db.prepare("SELECT id, object_key FROM account_uploads WHERE state = 'ready'").all() as { id: string; object_key: string }[];

afterEach(() => vi.restoreAllMocks());

describe('list_characters and get_character', () => {
  it('lists this account\'s ready characters with looks, strength and a reduced thumbnail link', async () => {
    const { env } = setup({ IMAGES: images() });
    const client = await connectAgent(env, await agentOf(env));
    const result = structured<{ characters: Record<string, unknown>[] }>(await client.callTool({ name: 'list_characters', arguments: {} }));
    const byId = new Map(result.characters.map(entry => [entry.characterId, entry]));
    expect([...byId.keys()].sort()).toEqual(['mara', 'tomas']);
    expect(byId.get('mara')).toEqual({
      characterId: 'mara', name: 'Mara', handle: 'Mara', description: MARA.description,
      looks: [{ lookId: 'look-rain', label: 'Rain coat' }], views: 4, strength: 'great',
      master: { thumbnailUrl: expect.stringMatching(/^http:\/\/localhost:8797\/character-media\/[\w-]{43}$/), expiresAt: expect.any(Number) },
    });

    // The link serves a reduced WebP, never the original bytes.
    const url = (byId.get('mara')!.master as { thumbnailUrl: string }).thumbnailUrl;
    const served = await publicCharacterMedia(new Request(url), env);
    expect(served?.status).toBe(200);
    expect(served?.headers.get('content-type')).toBe('image/webp');
    expect(new Uint8Array(await served!.arrayBuffer())).toEqual(WEBP_OUT);
  });

  it('stops a thumbnail link once the character is deleted', async () => {
    const { env } = setup({ IMAGES: images() });
    const client = await connectAgent(env, await agentOf(env));
    const listed = structured<{ characters: { characterId: string; master: { thumbnailUrl: string } }[] }>(await client.callTool({ name: 'list_characters', arguments: {} }));
    const url = listed.characters.find(entry => entry.characterId === 'mara')!.master.thumbnailUrl;
    await deleteCharacter(env, { userId: OWNER, via: 'session' }, 'mara');
    expect((await publicCharacterMedia(new Request(url), env))?.status).toBe(404);
    expect(structured(await client.callTool({ name: 'get_character', arguments: { characterId: 'mara' } }))).toMatchObject({ code: 'not_found' });
  });

  it('never falls back to the original image when no resizer is bound', async () => {
    const { env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const listed = structured<{ characters: { master: { thumbnailUrl: string } }[] }>(await client.callTool({ name: 'list_characters', arguments: {} }));
    const served = await publicCharacterMedia(new Request(listed.characters[0].master.thumbnailUrl), env);
    expect(served?.status).toBe(503);
  });

  it('gets one character in full, by id or by handle, with its master inline and the models that can take it', async () => {
    const { env } = setup({ IMAGES: images() });
    const client = await connectAgent(env, await agentOf(env));
    const byId = await client.callTool({ name: 'get_character', arguments: { characterId: 'mara' } });
    expect(byId.isError).toBeFalsy();
    const out = structured<Record<string, unknown> & { models: { provider: string; modelId: string; referenceCapacity: number; viewsSent: number }[] }>(byId);
    expect(out).toMatchObject({
      characterId: 'mara', handle: 'Mara', views: 4, strength: 'great', descriptionLocked: true,
      viewSlots: ['master', 'three-quarter-left', 'three-quarter-right', 'profile'],
      looks: [{ lookId: 'look-rain', label: 'Rain coat', description: MARA.looks[0].description, hasImage: true }],
      master: { thumbnailUrl: expect.stringContaining('/character-media/') },
    });
    expect(byId.content).toEqual(expect.arrayContaining([{ type: 'image', data: 'UklGRgkJ', mimeType: 'image/webp' }]));
    // Only connected providers, only models that take reference images.
    expect(new Set(out.models.map(model => model.provider))).toEqual(new Set(['runware', 'atlas']));
    expect(out.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'runware', modelId: 'alibaba:wan@3.0', referenceCapacity: 10, viewsSent: 4 }), // vendor ten: views go by cached Runware media id
      expect.objectContaining({ provider: 'atlas', modelId: KLING.modelId, referenceCapacity: 10, viewsSent: 4 }),
    ]));
    expect(out.models.some(model => model.modelId === FLUX.modelId)).toBe(false);

    const byHandle = structured(await client.callTool({ name: 'get_character', arguments: { handle: '@mara' } }));
    expect(byHandle.characterId).toBe('mara');
  });
});

describe('another account\'s characters', () => {
  it('are not_found everywhere, exactly like a missing id', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const listed = structured<{ characters: { characterId: string }[] }>(await client.callTool({ name: 'list_characters', arguments: {} }));
    expect(listed.characters.map(entry => entry.characterId)).not.toContain('nadia');

    const refusals = [
      await client.callTool({ name: 'get_character', arguments: { characterId: 'nadia' } }),
      await client.callTool({ name: 'get_character', arguments: { handle: 'Nadia' } }),
      await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'Nadia waves', characters: [{ characterId: 'nadia' }] } }),
      await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'Nadia waves', characters: [{ handle: 'Nadia' }] } }),
      await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: 'Nadia waves', characters: [{ characterId: 'nadia' }], idempotencyKey: 'nadia-1' } }),
    ];
    const missing = await client.callTool({ name: 'get_character', arguments: { characterId: 'nobody' } });
    for (const refusal of refusals) {
      expect(refusal.isError).toBe(true);
      expect(structured(refusal)).toEqual(structured(missing));
    }
    expect(structured(missing)).toMatchObject({ code: 'not_found', retryable: false });
    expect(jobRows(db)).toEqual([]);

    // A foreign handle in the prompt is just text: nothing is read, nothing is refused.
    const plain = structured<{ values: unknown; compiled?: unknown }>(await client.callTool({ name: 'estimate_cost', arguments: { ...FLUX, prompt: '@Nadia waves' } }));
    expect(plain.compiled).toBeUndefined();
  });

  it('goes through the one access check, which never lets an agent write', () => {
    const mine = { user_id: OWNER, visibility: 'private' };
    for (const action of ['create', 'edit', 'delete'] as const) expect(canAccessCharacter({ userId: OWNER, via: 'agent' }, mine, action)).toBe(false);
    for (const action of ['read', 'reference'] as const) expect(canAccessCharacter({ userId: OWNER, via: 'agent' }, mine, action)).toBe(true);
    expect(canAccessCharacter({ userId: OTHER, via: 'agent' }, mine, 'read')).toBe(false);
  });
});

describe('no character write tools', () => {
  it('offers only the two read tools, to every agent whatever it was allowed', async () => {
    const characterTools = TOOLS.filter(tool => /character/.test(tool.name));
    expect(characterTools.map(tool => tool.name)).toEqual(['list_characters', 'get_character']);
    for (const tool of characterTools) {
      expect(tool.kind).toBe('read');
      expect(tool.annotations.readOnlyHint).toBe(true);
    }
    const { env } = setup();
    const trusted = await connectAgent(env, await seedAgent(env, { allowDelete: true, allowUnknownCost: true }, OWNER, 'Trusted'));
    const names = (await trusted.listTools()).tools.map(tool => tool.name);
    expect(names.filter(name => /character/.test(name))).toEqual(['list_characters', 'get_character']);
    expect(names.filter(name => /^(create|add|update|edit|delete|remove|rename)_character/.test(name))).toEqual([]);
  });
});

describe('estimate_cost and generate compile exactly as the studio does', () => {
  for (const model of [WAN, KLING]) {
    it(`for the shared scene on ${model.modelId}`, async () => {
      const { db, env, objects } = setup();
      const client = await connectAgent(env, await agentOf(env));
      const browser = browserCompile(model);

      const estimate = structured<{ compiled: { prompt: string; slots: { index: number; token: string; characterId: string; viewId: string; view: string; role: string }[]; dropped: unknown; referencesStartAt: number } }>(
        await client.callTool({ name: 'estimate_cost', arguments: { ...model, ...sharedArgs } }));
      expect(estimate.compiled.prompt).toBe(browser.prompt);
      expect(estimate.compiled.slots.map(({ index, token, characterId, viewId, view: slot, role }) => ({ index, token, characterId, viewId, slot, role }))).toEqual(browser.images);
      expect(estimate.compiled.dropped).toEqual(browser.dropped);
      expect(estimate.compiled.referencesStartAt).toBe(browser.looseReferenceOffset);

      // The same scene named by handle, without regard to case, is the same scene.
      const byHandle = structured<{ compiled: { prompt: string } }>(await client.callTool({ name: 'estimate_cost', arguments: { ...model, prompt: SHARED_SCENE.prompt, characters: [{ handle: '@mara', lookId: 'look-rain' }] } }));
      expect(byHandle.compiled.prompt).toBe(browser.prompt);

      const started = await client.callTool({ name: 'generate', arguments: { ...model, ...sharedArgs, idempotencyKey: `shared-${model.provider}` } });
      expect(started.isError).toBeFalsy();
      const [job] = jobRows(db);
      const request = JSON.parse(job.request_json) as CloudJobRequest;
      expect(request.prompt).toBe(browser.prompt);
      expect(request.cast).toEqual(browser.cast);
      expect(request.referenceIds).toHaveLength(browser.images.length);
      // Each slot holds a copy of exactly the view the compiler put there.
      const uploads = new Map(readyUploads(db).map(row => [row.id, row.object_key]));
      request.referenceIds.forEach((id, index) => {
        const image = browser.images[index];
        expect(objects.get(uploads.get(id)!)?.bytes).toEqual(viewBytes(image.characterId, image.viewId, 1200));
      });
    });
  }

  it('counts the agent\'s own references the way the studio counts loose ones, after the cast', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const staged = structured<{ uploadId: string; putUrl: string }>(await client.callTool({ name: 'add_reference', arguments: { upload: { mimeType: 'image/png', bytes: 4 } } }));
    const browser = browserCompile(WAN, 1);
    const estimate = structured<{ compiled: { prompt: string; slots: unknown[]; referencesStartAt: number } }>(
      await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, ...sharedArgs, references: [{ uploadId: staged.uploadId }] } }));
    expect(estimate.compiled.prompt).toBe(browser.prompt);
    // Wan 3.0 on Runware takes cached media ids, so it compiles against its vendor ten, less the agent's one.
    expect(browser.capacity).toBe(9);
    expect(estimate.compiled.slots).toHaveLength(browser.images.length);
    expect(estimate.compiled.referencesStartAt).toBe(browser.looseReferenceOffset);

    const put = await publicMedia(new Request(staged.putUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: Uint8Array.from([1, 2, 3, 4]) }), env);
    expect(put?.status).toBe(200);
    const started = await client.callTool({ name: 'generate', arguments: { ...WAN, ...sharedArgs, references: [{ uploadId: staged.uploadId }], idempotencyKey: 'with-loose' } });
    expect(started.isError).toBeFalsy();
    const request = JSON.parse(jobRows(db)[0].request_json) as CloudJobRequest;
    expect(request.prompt).toBe(browser.prompt);
    // Character views first, then the agent's own reference: the order the tokens assume.
    expect(request.referenceIds).toHaveLength(browser.images.length + 1);
    expect(request.referenceIds[browser.images.length]).toBe(staged.uploadId);
  });

  it('resolves an @handle in the prompt alone, and leaves vendor tokens and unknown words as text', async () => {
    const { env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const browser = compileScene({ ...WAN, prompt: '@mara waves at @Image1 and @Someone', characters: SHARED_SCENE.characters }) as CompiledScene;
    expect(browser.ok).toBe(true);
    const estimate = structured<{ compiled: { prompt: string } }>(await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: '@mara waves at @Image1 and @Someone' } }));
    expect(estimate.compiled.prompt).toBe(browser.prompt);
    expect(estimate.compiled.prompt).toContain('@Image1 and @Someone');

    const none = structured<{ compiled?: unknown }>(await client.callTool({ name: 'estimate_cost', arguments: { ...FLUX, prompt: 'A kite, @Image1 style' } }));
    expect(none.compiled).toBeUndefined();
  });
});

describe('scenes a model cannot take', () => {
  it('refuses a model without reference images with the studio\'s reason, before anything is charged', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    for (const name of ['estimate_cost', 'generate']) {
      const refused = await client.callTool({ name, arguments: { ...FLUX, ...sharedArgs, idempotencyKey: 'flux-cast' } });
      const body = structured<{ code: string; message: string; field: string; allowed: string[] }>(refused);
      expect(body.code).toBe('invalid_field');
      expect(body.message).toBe(castDisabledReason(FLUX.provider, FLUX.modelId, ['Mara', 'Tomas']));
      expect(body.field).toBe('modelId');
      expect(body.allowed).toContain(KLING.modelId);
    }
    expect(jobRows(db)).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_agent_charges').get()).toEqual({ n: 0 });
  });

  it('asks for reference mode, a known look, and room for every character', async () => {
    const { env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const textMode = structured(await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, inputMode: 'text', ...sharedArgs } }));
    expect(textMode).toMatchObject({ code: 'invalid_field', field: 'inputMode' });

    const look = structured(await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'Mara waves', characters: [{ characterId: 'mara', lookId: 'look-none' }] } }));
    expect(look).toMatchObject({ code: 'invalid_field', field: 'characters.0.lookId', allowed: ['look-rain'] });

    const both = structured(await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'Mara waves', characters: [{ characterId: 'mara', handle: 'Mara' }] } }));
    expect(both).toMatchObject({ code: 'invalid_field', field: 'characters.0' });
  });

  it('discards the character copies when a later reference fails', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const refused = await client.callTool({ name: 'generate', arguments: { ...WAN, ...sharedArgs, references: [{ assetId: 'missing' }], idempotencyKey: 'bad-ref' } });
    expect(structured(refused)).toMatchObject({ code: 'reference_unavailable' });
    expect(readyUploads(db)).toEqual([]);
    expect(jobRows(db)).toEqual([]);
  });
});

describe('match on results', () => {
  /** generate through MCP, then save one output the way the Workflow does: metadata is the job request. */
  async function savedAgentJob(db: DatabaseSync, env: Env, client: Awaited<ReturnType<typeof connectAgent>>) {
    const started = structured<{ job: { id: string } }>(await client.callTool({ name: 'generate', arguments: { ...WAN, ...sharedArgs, idempotencyKey: 'scored-1' } }));
    const job = (await getJob(env, started.job.id))!;
    db.prepare("INSERT INTO account_assets (id,user_id,job_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES (?,?,?,?,'video','video/mp4',4,?,1)")
      .run(`${job.id}-0`, OWNER, job.id, `accounts/${OWNER}/assets/${job.id}-0`, job.request_json);
    db.prepare("UPDATE account_jobs SET state='saved' WHERE id=?").run(job.id);
    return { jobId: job.id, assetId: `${job.id}-0` };
  }
  const scorerAnswering = (respond: (body: ScoreServiceRequest) => Response) => ({
    getByName: () => ({ fetch: async (_url: string, init: RequestInit) => respond(JSON.parse(String(init.body)) as ScoreServiceRequest) }),
  }) as unknown as DurableObjectNamespace;
  const cosines: Record<string, number> = { mara: 0.62, tomas: 0.3 };
  const scored = (body: ScoreServiceRequest) => Response.json({
    ok: true, scorer: 'sface-2021dec-int8@1',
    matches: body.cast.map(member => ({ characterId: member.characterId, status: 'scored', cosine: cosines[member.characterId], min: cosines[member.characterId], framesWithFace: 5, framesSampled: 5, minAtSeconds: 2 })),
  });
  type Output = { assetId: string; match: unknown[] };

  it('is pending, then scored by the scorer container, in get_job, list_assets and view_asset', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const { jobId, assetId } = await savedAgentJob(db, env, client);

    const pending = structured<{ outputs: Output[] }>(await client.callTool({ name: 'get_job', arguments: { jobId } }));
    expect(pending.outputs[0].match).toEqual([
      { characterId: 'mara', name: 'Mara', score: null, drifted: false, status: 'pending' },
      { characterId: 'tomas', name: 'Tomas', score: null, drifted: false, status: 'pending' },
    ]);

    env.FACE_SCORER = scorerAnswering(scored);
    await scoreAgentJob(env, (await getJob(env, jobId))!);
    const expected = [
      { characterId: 'mara', name: 'Mara', score: matchDisplayScore(0.62), drifted: false, status: 'scored', weakestAtSeconds: 2 },
      { characterId: 'tomas', name: 'Tomas', score: matchDisplayScore(0.3), drifted: true, status: 'scored', weakestAtSeconds: 2 },
    ];
    const done = await client.callTool({ name: 'get_job', arguments: { jobId } });
    expect(structured<{ outputs: Output[] }>(done).outputs[0].match).toEqual(expected);
    expect((done.content as { type: string; text?: string }[])[0].text).toContain('Tomas');

    const listed = structured<{ assets: { id: string; match?: unknown }[] }>(await client.callTool({ name: 'list_assets', arguments: {} }));
    expect(listed.assets.find(asset => asset.id === assetId)?.match).toEqual(expected);
    const viewed = structured<{ match: unknown }>(await client.callTool({ name: 'view_asset', arguments: { assetId } }));
    expect(viewed.match).toEqual(expected);
  });

  it('stays pending when the container fails, and the owner\'s browser scores it later', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const { jobId, assetId } = await savedAgentJob(db, env, client);
    env.FACE_SCORER = scorerAnswering(() => { throw new Error('container down'); });
    await scoreAgentJob(env, (await getJob(env, jobId))!);
    const pending = structured<{ outputs: Output[] }>(await client.callTool({ name: 'get_job', arguments: { jobId } }));
    expect(pending.outputs[0].match).toMatchObject([{ status: 'pending' }, { status: 'pending' }]);

    // The lazy fallback: the studio scores the result in the browser and posts the numbers.
    const cookie = await signIn(env);
    const posted = await accountCall(env, `assets/${assetId}/match`, 'POST', cookie, {
      scorer: 'sface-2021dec-int8@1',
      matches: [
        { characterId: 'mara', status: 'scored', cosine: 0.7, min: 0.66, framesWithFace: 5, framesSampled: 5 },
        { characterId: 'tomas', status: 'unavailable', reason: 'no-face' },
      ],
    });
    expect(posted.status).toBe(200);
    const filled = structured<{ outputs: Output[] }>(await client.callTool({ name: 'get_job', arguments: { jobId } }));
    expect(filled.outputs[0].match).toEqual([
      { characterId: 'mara', name: 'Mara', score: matchDisplayScore(0.7), drifted: false, status: 'scored' },
      { characterId: 'tomas', name: 'Tomas', score: null, drifted: false, status: 'unavailable' },
    ]);
  });

  it('lets get_job wait for a pending score to arrive on a job that is already saved', async () => {
    const { db, env } = setup();
    let fire: (() => Promise<void>) | null = null;
    const time = fakeTime(1_800_000_000_000, () => { const pendingWrite = fire; fire = null; void pendingWrite?.(); });
    const client = await connectAgent(env, await agentOf(env), time.options);
    const { jobId, assetId } = await savedAgentJob(db, env, client);
    fire = async () => { await writeMatches(env, OWNER, assetId, [{ characterId: 'mara', status: 'scored', scorer: 'sface-2021dec-int8@1', cosine: 0.8, min: 0.8, framesWithFace: 5, framesSampled: 5, scoredBy: 'server', scoredAt: 1 }]); };
    const before = Date.now();
    const result = structured<{ outputs: Output[] }>(await client.callTool({ name: 'get_job', arguments: { jobId, waitSeconds: 25 } }));
    expect(Date.now() - before).toBeLessThan(5_000);
    expect(result.outputs[0].match).toMatchObject([{ characterId: 'mara', status: 'scored' }, { characterId: 'tomas', status: 'pending' }]);
  });

  it('adds no match field to a result made without characters', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    db.prepare("INSERT INTO account_assets (id,user_id,job_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES ('plain',?,NULL,'k-plain','image','image/png',3,?,1)")
      .run(OWNER, JSON.stringify({ ...FLUX, prompt: 'a kite', values: {}, referenceIds: [] }));
    const listed = structured<{ assets: Record<string, unknown>[] }>(await client.callTool({ name: 'list_assets', arguments: {} }));
    expect(listed.assets[0]).not.toHaveProperty('match');
  });
});
