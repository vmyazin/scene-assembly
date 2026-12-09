/**
 * The "Allow changing characters" switch and the two tools behind it
 * (docs/codex/specs/2026-12-08-character-library-design.md, "Can agents create
 * or change characters?"), through a real MCP client. The scorer is a fake
 * Durable Object namespace and every image is synthetic.
 */
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { fillAnglePrompt } from '../../lib/characters/wizard';
import { matchDisplayScore } from '../../lib/characters/thresholds';
import type { ScoreServiceRequest } from '../../lib/characters/scorer/protocol';
import { FLUX_31_IMAGE_MODEL } from '../../lib/providers/catalog';
import { MARA, TOMAS, character as fixtureCharacter, view } from '../../tests/characters/fixtures';
import { canAccessCharacter } from '../src/characters';
import { runGeneration, type DurableStep } from '../src/generation-runner';
import { acceptJob, getJob } from '../src/jobs';
import { admitAgentFill, agentViewId } from '../src/scoring/fill';
import { writeMatches } from '../src/scoring/scores';
import type { Env } from '../src/security';
import { agentEnv, connectProvider, OWNER, seedAgent, seedAsset, seedUser } from './agent-fixtures';
import { seedCharacter } from './character-fixtures';
import { connectAgent, structured } from './mcp-harness';

/** A 1×1 PNG: a real header, so the Worker can read the view's size. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), c => c.charCodeAt(0));
/** Only a master: every angle is empty. */
const SOLO = fixtureCharacter({ id: 'solo', name: 'Solo', handle: 'Solo', views: [view('solo-master', 'master')] });
const NADIA = fixtureCharacter({ id: 'nadia', name: 'Nadia', handle: 'Nadia', views: [view('nadia-master', 'master')] });

type Call = { owner: string; url: string; body: ScoreServiceRequest };
function fakeScorer(cosine: number | 'no-face' | 'down') {
  const calls: Call[] = [];
  const namespace = {
    getByName: (owner: string) => ({
      fetch: async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as ScoreServiceRequest;
        calls.push({ owner, url, body });
        if (cosine === 'down') return new Response('busy', { status: 429 });
        return Response.json({
          ok: true, scorer: 'sface-2021dec-int8@1',
          matches: body.cast.map(member => cosine === 'no-face'
            ? { characterId: member.characterId, status: 'unavailable', reason: 'no-face' }
            : { characterId: member.characterId, status: 'scored', cosine, min: cosine, framesWithFace: 1, framesSampled: 1 }),
        });
      },
    }),
  };
  return { namespace: namespace as unknown as DurableObjectNamespace, calls };
}

function setup(extra: Partial<Env> = {}) {
  const create = vi.fn(async () => ({}));
  const { db, env, objects } = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'runware,atlas', GENERATION: { create, get: vi.fn() } as never, ...extra });
  for (const provider of ['runware', 'atlas']) connectProvider(db, provider);
  for (const item of [MARA, TOMAS, SOLO]) seedCharacter(db, objects, item);
  seedUser(db, 'other');
  seedCharacter(db, objects, NADIA, 'other');
  return { db, env, objects, create };
}
/** A library image with real PNG bytes. */
function seedImage(db: DatabaseSync, objects: Map<string, { bytes: Uint8Array; contentType: string }>, id: string, patch: { kind?: 'image' | 'video'; mimeType?: string; userId?: string; metadata?: CloudJobRequest } = {}) {
  const key = seedAsset(db, { id, jobId: null, kind: patch.kind, mimeType: patch.mimeType ?? 'image/png', bytes: PNG.byteLength, userId: patch.userId });
  if (patch.metadata) db.prepare('UPDATE account_assets SET metadata_json=? WHERE id=?').run(JSON.stringify(patch.metadata), id);
  objects.set(key, { bytes: PNG, contentType: patch.mimeType ?? 'image/png' });
  return key;
}
const views = (db: DatabaseSync, characterId: string) =>
  db.prepare('SELECT view_id, slot, origin, match_cosine, state, deleted, object_key, bytes, width, height FROM account_character_views WHERE character_id=? ORDER BY added_at, view_id').all(characterId) as Record<string, unknown>[];
const revision = (db: DatabaseSync, id: string) => (db.prepare('SELECT revision FROM account_characters WHERE id=?').get(id) as { revision: number }).revision;
const editor = (env: Env, settings: Parameters<typeof seedAgent>[1] = {}) => seedAgent(env, { allowCharacterEdits: true, budgetUsd: 50, ...settings }, OWNER, 'Editor');

afterEach(() => vi.restoreAllMocks());

describe('canAccessCharacter and the switch', () => {
  const mine = { user_id: OWNER, visibility: 'private' };
  it('lets an agent add a view only with the switch, and never edit, create or delete', () => {
    expect(canAccessCharacter({ userId: OWNER, via: 'agent' }, mine, 'add-view')).toBe(false);
    expect(canAccessCharacter({ userId: OWNER, via: 'agent', characterEdits: true }, mine, 'add-view')).toBe(true);
    for (const action of ['edit', 'create', 'delete'] as const) expect(canAccessCharacter({ userId: OWNER, via: 'agent', characterEdits: true }, mine, action)).toBe(false);
    expect(canAccessCharacter({ userId: 'other', via: 'agent', characterEdits: true }, mine, 'add-view')).toBe(false);
    expect(canAccessCharacter({ userId: OWNER, via: 'session' }, mine, 'add-view')).toBe(true);
  });
});

describe('add_character_view', () => {
  it('adds a library image that clears the bar, as a ready view copied out of the library', async () => {
    const { db, env, objects } = setup();
    const scorer = fakeScorer(0.52);
    env.FACE_SCORER = scorer.namespace;
    seedImage(db, objects, 'shot-1');
    const before = revision(db, 'solo');
    const used = (db.prepare('SELECT used_bytes FROM account_storage WHERE user_id=?').get(OWNER) as { used_bytes: number } | undefined)?.used_bytes ?? 0;
    const client = await connectAgent(env, await editor(env));
    const result = await client.callTool({ name: 'add_character_view', arguments: { handle: '@solo', slot: 'three-quarter-left', assetId: 'shot-1' } });
    expect(result.isError).toBeFalsy();
    expect(structured(result)).toEqual({ characterId: 'solo', view: { viewId: 'a-shot-1', slot: 'three-quarter-left', score: matchDisplayScore(0.52) }, viewSlots: ['master', 'three-quarter-left'] });

    // Compared to the master only, through short-lived links on this Worker.
    expect(scorer.calls).toHaveLength(1);
    expect(scorer.calls[0].body.cast).toEqual([{ characterId: 'solo', masterUrl: expect.stringContaining('/character-media/') }]);
    expect(scorer.calls[0].body.result.kind).toBe('image');

    const added = views(db, 'solo').find(row => row.view_id === 'a-shot-1')!;
    expect(added).toMatchObject({ slot: 'three-quarter-left', origin: 'result-frame', match_cosine: 0.52, state: 'ready', deleted: 0, width: 1, height: 1, bytes: PNG.byteLength });
    expect(objects.get(added.object_key as string)?.bytes).toEqual(PNG);
    expect(revision(db, 'solo')).toBe(before + 1);
    expect((db.prepare('SELECT used_bytes FROM account_storage WHERE user_id=?').get(OWNER) as { used_bytes: number }).used_bytes).toBe(used + PNG.byteLength);
  });

  it('refuses an image under the slot\'s bar, and holds profile and full-body to the weaker one', async () => {
    const { db, env, objects } = setup();
    env.FACE_SCORER = fakeScorer(0.4).namespace;
    seedImage(db, objects, 'shot-2');
    const client = await connectAgent(env, await editor(env));
    const refused = await client.callTool({ name: 'add_character_view', arguments: { characterId: 'solo', slot: 'three-quarter-right', assetId: 'shot-2' } });
    expect(refused.isError).toBe(true);
    expect(structured(refused)).toMatchObject({ code: 'below_admission', score: matchDisplayScore(0.4), needs: 60, reason: 'different-person', retryable: false });
    expect(views(db, 'solo')).toHaveLength(1);

    // 0.40 clears the profile and full-body bar (the drift line).
    const admitted = await client.callTool({ name: 'add_character_view', arguments: { characterId: 'solo', slot: 'full-body', assetId: 'shot-2' } });
    expect(admitted.isError).toBeFalsy();
    expect(views(db, 'solo').map(row => row.slot)).toEqual(['master', 'full-body']);
  });

  it('refuses no face, a taken slot, a video, a foreign or missing file, and the same file twice', async () => {
    const { db, env, objects } = setup();
    const scorer = fakeScorer('no-face');
    env.FACE_SCORER = scorer.namespace;
    seedImage(db, objects, 'shot-3');
    seedImage(db, objects, 'clip-1', { kind: 'video', mimeType: 'video/mp4' });
    seedImage(db, objects, 'theirs', { userId: 'other' });
    const client = await connectAgent(env, await editor(env));
    const call = (args: Record<string, unknown>) => client.callTool({ name: 'add_character_view', arguments: args }).then(structured);

    expect(await call({ characterId: 'solo', slot: 'profile', assetId: 'shot-3' })).toMatchObject({ code: 'below_admission', reason: 'no-face', score: null });
    expect(await call({ characterId: 'mara', slot: 'profile', assetId: 'shot-3' })).toMatchObject({ code: 'slot_taken', allowed: ['full-body'] });
    expect(await call({ characterId: 'solo', slot: 'profile', assetId: 'clip-1' })).toMatchObject({ code: 'invalid_field', field: 'assetId' });
    expect(await call({ characterId: 'solo', slot: 'profile', assetId: 'theirs' })).toMatchObject({ code: 'not_found' });
    expect(await call({ characterId: 'nadia', slot: 'profile', assetId: 'shot-3' })).toMatchObject({ code: 'not_found' });
    expect(scorer.calls).toHaveLength(1);

    env.FACE_SCORER = fakeScorer(0.7).namespace;
    expect((await client.callTool({ name: 'add_character_view', arguments: { characterId: 'solo', slot: 'profile', assetId: 'shot-3' } })).isError).toBeFalsy();
    // The person removes it; the agent cannot put the same file back, in any slot.
    db.prepare("UPDATE account_character_views SET deleted=1 WHERE view_id='a-shot-3'").run();
    expect(await call({ characterId: 'solo', slot: 'profile', assetId: 'shot-3' })).toMatchObject({ code: 'view_exists' });
  });

  it('is retryable when no scorer can measure it, and uses a score already stored for that one character', async () => {
    const { db, env, objects } = setup();
    seedImage(db, objects, 'plain');
    const fill: CloudJobRequest = { provider: 'runware', modelId: FLUX_31_IMAGE_MODEL, mediaType: 'image', inputMode: 'image', prompt: 'fill', values: {}, referenceIds: [],
      cast: { prompt: 'fill', members: [{ characterId: 'solo', name: 'Solo', handle: 'Solo', viewIds: ['solo-master'] }] }, fill: { characterId: 'solo', slot: 'profile' } };
    seedImage(db, objects, 'filled', { metadata: fill });
    // The owner's browser scored it later (the lazy fallback).
    await writeMatches(env, OWNER, 'filled', [{ characterId: 'solo', status: 'scored', scorer: 'sface@1', cosine: 0.5, min: 0.5, framesWithFace: 1, framesSampled: 1, scoredBy: 'browser', scoredAt: 1 }]);
    const client = await connectAgent(env, await editor(env));

    const busy = await client.callTool({ name: 'add_character_view', arguments: { characterId: 'solo', slot: 'profile', assetId: 'plain' } });
    expect(structured(busy)).toMatchObject({ code: 'scorer_unavailable', retryable: true });
    env.FACE_SCORER = fakeScorer('down').namespace;
    expect(structured(await client.callTool({ name: 'add_character_view', arguments: { characterId: 'solo', slot: 'profile', assetId: 'plain' } }))).toMatchObject({ code: 'scorer_unavailable' });

    const stored = await client.callTool({ name: 'add_character_view', arguments: { characterId: 'solo', slot: 'profile', assetId: 'filled' } });
    expect(stored.isError).toBeFalsy();
    // Its own fill: an AI fill, not a promoted result.
    expect(views(db, 'solo').find(row => row.view_id === 'a-filled')).toMatchObject({ origin: 'ai-fill', match_cosine: 0.5 });
  });
});

describe('fill_character_angle', () => {
  it('starts one priced image job from the master and the angles so far, charged like generate', async () => {
    const { db, env, create } = setup();
    const client = await connectAgent(env, await editor(env, { allowUnknownCost: true }));
    const result = await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'full-body', idempotencyKey: 'fill-1' } });
    expect(result.isError).toBeFalsy();
    const out = structured<{ job: { id: string }; fill: Record<string, unknown>; estimate: { confidence: string } }>(result);
    expect(out.fill).toMatchObject({ characterId: 'mara', slot: 'full-body', provider: 'runware', modelId: FLUX_31_IMAGE_MODEL, references: 4 });
    const job = (await getJob(env, out.job.id))!;
    const request = JSON.parse(job.request_json) as CloudJobRequest;
    expect(request).toMatchObject({
      provider: 'runware', modelId: FLUX_31_IMAGE_MODEL, mediaType: 'image', inputMode: 'image', prompt: fillAnglePrompt('full-body', MARA.description),
      fill: { characterId: 'mara', slot: 'full-body' },
      cast: { members: [{ characterId: 'mara', viewIds: ['mara-master', 'mara-left', 'mara-right', 'mara-profile'] }] },
    });
    // Staged copies of the views, master first, so a later edit cannot change the job.
    const staged = request.referenceIds.map(id => (db.prepare('SELECT object_key FROM account_uploads WHERE id=?').get(id) as { object_key: string }).object_key);
    expect(staged).toHaveLength(4);
    expect(job.agent_id).toBeTruthy();
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_agent_charges WHERE job_id=?').get(job.id)).toEqual({ n: 1 });
    expect(create).toHaveBeenCalledTimes(1);

    // The same key is the same job.
    const again = structured<{ job: { id: string } }>(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'full-body', idempotencyKey: 'fill-1' } }));
    expect(again.job.id).toBe(out.job.id);
  });

  it('obeys allowUnknownCost and the spend limit, and refuses a filled slot before anything is charged', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await editor(env));
    expect(structured(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'full-body' } }))).toMatchObject({ code: 'cost_unknown' });
    expect(structured(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'profile' } }))).toMatchObject({ code: 'slot_taken' });
    expect(structured(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'nadia', slot: 'profile' } }))).toMatchObject({ code: 'not_found' });
    expect(structured(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'full-body', provider: 'runware', modelId: 'no-such-model' } }))).toMatchObject({ code: 'invalid_field', field: 'modelId' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_jobs').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_agent_charges').get()).toEqual({ n: 0 });
  });

  it('answers a retry with the job it started, even once the slot is taken, and counts an angle still uploading as taken', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await editor(env, { allowUnknownCost: true }));
    const first = structured<{ job: { id: string } }>(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'full-body', idempotencyKey: 'fill-retry' } }));
    // The person starts uploading a full-body angle in the studio meanwhile: not ready yet.
    db.prepare(`INSERT INTO account_character_views (id,character_id,user_id,view_id,slot,object_key,mime_type,bytes,width,height,origin,match_cosine,state,added_at,created_at)
      VALUES ('row-up','mara',?,'mara-body-upload','full-body','accounts/x/characters/mara/row-up','image/png',8,512,512,'upload',0.6,'pending',2,2)`).run(OWNER);
    const again = structured<{ job: { id: string } }>(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'full-body', idempotencyKey: 'fill-retry' } }));
    expect(again.job.id).toBe(first.job.id);
    // A new fill of that slot would be charged for an angle that could never join.
    expect(structured(await client.callTool({ name: 'fill_character_angle', arguments: { characterId: 'mara', slot: 'full-body', idempotencyKey: 'fill-new' } }))).toMatchObject({ code: 'slot_taken' });
    const listed = structured<{ fill: { emptySlots: string[] } }>(await client.callTool({ name: 'get_character', arguments: { characterId: 'mara' } }));
    expect(listed.fill.emptySlots).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_agent_charges').get()).toEqual({ n: 1 });
  });

  it('is listed with prices by get_character only for an agent that may change characters', async () => {
    const { env } = setup();
    const plain = structured<Record<string, unknown>>(await (await connectAgent(env, await seedAgent(env))).callTool({ name: 'get_character', arguments: { characterId: 'mara' } }));
    expect(plain).not.toHaveProperty('fill');
    const out = structured<{ fill: { emptySlots: string[]; models: { provider: string; modelId: string; costUsd: number | null; confidence: string }[] } }>(
      await (await connectAgent(env, await editor(env))).callTool({ name: 'get_character', arguments: { characterId: 'mara' } }));
    expect(out.fill.emptySlots).toEqual(['full-body']);
    expect(out.fill.models[0]).toMatchObject({ provider: 'runware', modelId: FLUX_31_IMAGE_MODEL, confidence: 'unknown', costUsd: null });
    expect(out.fill.models.length).toBeGreaterThan(0);
  });
});

describe('a saved fill joins its character only at the bar', () => {
  const stepNames: string[] = [];
  const step: DurableStep = { do: async (name, _config, fn) => { stepNames.push(name); return fn(); }, sleep: async () => {} };
  const fillRequest = (slot: 'profile' | 'three-quarter-left' = 'three-quarter-left'): CloudJobRequest => ({
    provider: 'local-test', modelId: 'local-test', mediaType: 'image', inputMode: 'image', prompt: fillAnglePrompt(slot, SOLO.description), values: {}, referenceIds: [],
    cast: { prompt: fillAnglePrompt(slot, SOLO.description), members: [{ characterId: 'solo', name: 'Solo', handle: 'Solo', viewIds: ['solo-master'] }] },
    fill: { characterId: 'solo', slot },
  });

  it('is scored, admitted and reported by get_job', async () => {
    const { db, env } = setup();
    env.FACE_SCORER = fakeScorer(0.55).namespace;
    const agent = await editor(env);
    const job = await acceptJob(env, OWNER, 'fill-token-0000000001', fillRequest(), agent.id);
    stepNames.length = 0;
    await runGeneration(env, job.id, step);
    // Admitted in the scoring step itself, so the score never shows without its angle.
    expect(stepNames.at(-1)).toBe('score-assets');
    expect(stepNames).not.toContain('admit-fill');
    const assetId = `${job.id}-0`;
    expect(views(db, 'solo').find(row => row.view_id === agentViewId(assetId))).toMatchObject({ slot: 'three-quarter-left', origin: 'ai-fill', match_cosine: 0.55, state: 'ready' });

    const out = structured<{ fill: Record<string, unknown> }>(await (await connectAgent(env, agent)).callTool({ name: 'get_job', arguments: { jobId: job.id } }));
    expect(out.fill).toMatchObject({ characterId: 'solo', slot: 'three-quarter-left', status: 'added', assetId, score: matchDisplayScore(0.55), needs: 60 });
  });

  it('stays in the library unadded under the bar, or once the switch is off, and says why', async () => {
    const { db, env } = setup();
    env.FACE_SCORER = fakeScorer(0.4).namespace;
    const agent = await editor(env);
    const low = await acceptJob(env, OWNER, 'fill-token-0000000002', fillRequest(), agent.id);
    await runGeneration(env, low.id, step);
    expect(views(db, 'solo')).toHaveLength(1);
    const client = await connectAgent(env, agent);
    expect(structured<{ fill: Record<string, unknown> }>(await client.callTool({ name: 'get_job', arguments: { jobId: low.id } })).fill).toMatchObject({ status: 'refused', score: matchDisplayScore(0.4) });

    env.FACE_SCORER = fakeScorer(0.7).namespace;
    const switched = await acceptJob(env, OWNER, 'fill-token-0000000003', fillRequest(), agent.id);
    db.prepare('UPDATE account_agents SET allow_character_edits=0 WHERE id=?').run(agent.id);
    await runGeneration(env, switched.id, step);
    expect(views(db, 'solo')).toHaveLength(1);
    expect(structured<{ fill: Record<string, unknown> }>(await client.callTool({ name: 'get_job', arguments: { jobId: switched.id } })).fill).toMatchObject({ status: 'not_added' });
  });

  it('waits as pending when the scorer is down, and the browser\'s later score lets the agent add it', async () => {
    const { db, env } = setup();
    env.FACE_SCORER = fakeScorer('down').namespace;
    const agent = await editor(env);
    const job = await acceptJob(env, OWNER, 'fill-token-0000000004', fillRequest('profile'), agent.id);
    await runGeneration(env, job.id, step);
    const client = await connectAgent(env, agent);
    expect(structured<{ fill: Record<string, unknown> }>(await client.callTool({ name: 'get_job', arguments: { jobId: job.id } })).fill).toMatchObject({ status: 'pending' });
    const assetId = `${job.id}-0`;
    await writeMatches(env, OWNER, assetId, [{ characterId: 'solo', status: 'scored', scorer: 'sface@1', cosine: 0.6, min: 0.6, framesWithFace: 1, framesSampled: 1, scoredBy: 'browser', scoredAt: 1 }]);
    const added = await client.callTool({ name: 'add_character_view', arguments: { characterId: 'solo', slot: 'profile', assetId } });
    expect(added.isError).toBeFalsy();
    expect(views(db, 'solo').find(row => row.view_id === agentViewId(assetId))).toMatchObject({ origin: 'ai-fill', slot: 'profile' });
  });

  it('reports a fill whose character was deleted as refused', async () => {
    const { db, env } = setup();
    env.FACE_SCORER = fakeScorer(0.55).namespace;
    const agent = await editor(env);
    const job = await acceptJob(env, OWNER, 'fill-token-0000000006', fillRequest(), agent.id);
    await runGeneration(env, job.id, step);
    db.prepare('UPDATE account_characters SET deleted=1 WHERE id=?').run('solo');
    const out = structured<{ fill: Record<string, unknown> }>(await (await connectAgent(env, agent)).callTool({ name: 'get_job', arguments: { jobId: job.id } }));
    expect(out.fill).toMatchObject({ status: 'refused', message: 'Not added: the character is no longer available. The image stays in the library.' });
  });

  it('never acts on a fill from a job no agent started', async () => {
    const { db, env } = setup();
    env.FACE_SCORER = fakeScorer(0.9).namespace;
    const job = await acceptJob(env, OWNER, 'fill-token-0000000005', fillRequest(), null);
    await runGeneration(env, job.id, step);
    await admitAgentFill(env, (await getJob(env, job.id))!);
    expect(views(db, 'solo')).toHaveLength(1);
  });
});
