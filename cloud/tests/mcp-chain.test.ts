/**
 * `chain` on generate and estimate_cost (spec, Consistency engine (c), and
 * the MCP line "a chain parameter on generate that names the previous job"),
 * through a real MCP client. The scorer container is a fake namespace that
 * answers `/frame`; the frame is synthetic bytes.
 */
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { chainFirstFrameLine, chainReferenceLine, compileScene } from '../../lib/characters/compile';
import type { ChainFrameServiceMatch, ScoreServiceRequest } from '../../lib/characters/scorer/protocol';
import { isDrift, matchDisplayScore } from '../../lib/characters/thresholds';
import { MARA, TOMAS } from '../../tests/characters/fixtures';
import { getJob } from '../src/jobs';
import { chainFrameFromAsset, measureAgainstMaster } from '../src/scoring/client';
import type { Env } from '../src/security';
import { agentEnv, connectProvider, OWNER, seedAgent, seedAsset, seedUser } from './agent-fixtures';
import { seedCharacter } from './character-fixtures';
import { connectAgent, structured } from './mcp-harness';

const WAN = { provider: 'runware', modelId: 'alibaba:wan@3.0', mediaType: 'video', inputMode: 'reference' } as const;
const KLING_FLASH = { provider: 'runware', modelId: 'klingai:kling-video@4.0-flash', mediaType: 'video', inputMode: 'reference' } as const;
const FRAME = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

type Answer = { pick: 'last' | 'earlier' | 'none'; cosine?: number; atSeconds?: number; lastCosine?: number } | 'down';
function frameScorer(answer: Answer) {
  const calls: { url: string; body: ScoreServiceRequest }[] = [];
  const namespace = {
    getByName: () => ({
      fetch: async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as ScoreServiceRequest;
        calls.push({ url, body });
        if (answer === 'down') return new Response('busy', { status: 429 });
        const matches = (cosine: number): ChainFrameServiceMatch[] => body.cast.map(member => ({ characterId: member.characterId, cosine, status: isDrift(cosine) ? 'drifted' : 'holds' }));
        return Response.json({
          ok: true, scorer: 'sface-2021dec-int8@1', pick: answer.pick,
          ...(answer.atSeconds !== undefined ? { atSeconds: answer.atSeconds } : {}),
          matches: matches(answer.cosine ?? 0.6),
          ...(answer.lastCosine !== undefined ? { last: matches(answer.lastCosine) } : {}),
          ...(answer.pick !== 'none' ? { frame: { mimeType: 'image/jpeg', base64: base64(FRAME) } } : {}),
        });
      },
    }),
  };
  return { namespace: namespace as unknown as DurableObjectNamespace, calls };
}

let token = 0;
/** A saved video shot on this account, made with Mara in her rain coat. */
function seedShot(db: DatabaseSync, objects: Map<string, { bytes: Uint8Array; contentType: string }>, patch: { state?: string; cast?: boolean; kind?: 'video' | 'image'; userId?: string } = {}) {
  const id = `shot-${token += 1}`;
  const request: CloudJobRequest = {
    ...WAN, prompt: 'Mara is the person in @Image1.\n\nMara walks along the rooftop at dusk', values: {}, referenceIds: [],
    ...(patch.cast === false ? {} : { cast: { prompt: '@Mara walks along the rooftop at dusk', members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', lookId: 'look-rain', viewIds: ['mara-master'] }] } }),
  };
  const owner = patch.userId ?? OWNER;
  db.prepare("INSERT INTO account_jobs (id,user_id,request_token,request_digest,provider,request_json,state,reservation_bytes,created_at,updated_at) VALUES (?,?,?,?,'runware',?,?,1,1,1)")
    .run(id, owner, `token-${id}-000000000000`, 'digest', JSON.stringify(request), patch.state ?? 'saved');
  const key = seedAsset(db, { id: `${id}-0`, jobId: id, kind: patch.kind ?? 'video', mimeType: patch.kind === 'image' ? 'image/png' : 'video/mp4', bytes: 8, userId: owner });
  db.prepare('UPDATE account_assets SET metadata_json=? WHERE id=?').run(JSON.stringify(request), `${id}-0`);
  objects.set(key, { bytes: new Uint8Array(8), contentType: 'video/mp4' });
  return id;
}

function setup(answer: Answer | null = { pick: 'last' }) {
  const create = vi.fn(async () => ({}));
  const { db, env, objects } = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'runware', GENERATION: { create, get: vi.fn() } as never });
  connectProvider(db, 'runware');
  seedCharacter(db, objects, MARA);
  seedCharacter(db, objects, TOMAS);
  seedUser(db, 'other');
  const scorer = answer ? frameScorer(answer) : null;
  if (scorer) env.FACE_SCORER = scorer.namespace;
  return { db, env, objects, create, calls: scorer?.calls ?? [] };
}
const agentOf = (env: Env) => seedAgent(env, { allowUnknownCost: true, budgetUsd: 50 });
const counts = (db: DatabaseSync) => ({
  jobs: (db.prepare("SELECT COUNT(*) AS n FROM account_jobs WHERE id NOT LIKE 'shot-%'").get() as { n: number }).n,
  charges: (db.prepare('SELECT COUNT(*) AS n FROM account_agent_charges').get() as { n: number }).n,
  // Copies made before a refusal are discarded (state 'deleted'), never left ready.
  uploads: (db.prepare("SELECT COUNT(*) AS n FROM account_uploads WHERE state != 'deleted'").get() as { n: number }).n,
});

afterEach(() => vi.restoreAllMocks());

describe('estimate_cost with chain', () => {
  it('compiles exactly as the studio does, keeping the earlier shot\'s cast and look, with the frame after the characters', async () => {
    const { db, env, objects, calls } = setup();
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const out = structured<{ compiled: { prompt: string; slots: unknown[]; chain: Record<string, unknown>; referencesStartAt: number; characters: { lookId?: string }[] } }>(
      await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'She turns to the camera', chain: { jobId: shot } } }));
    const studio = compileScene({ provider: WAN.provider, modelId: WAN.modelId, prompt: 'She turns to the camera', cast: [{ characterId: 'mara', lookId: 'look-rain' }], characters: [MARA, TOMAS], chain: 'reference' });
    if (!studio.ok) throw new Error(studio.block.message);
    expect(out.compiled.prompt).toBe(studio.prompt);
    expect(out.compiled.prompt).toContain(chainReferenceLine(studio.chain!.token));
    expect(out.compiled.characters[0].lookId).toBe('look-rain');
    expect(out.compiled.chain).toEqual({ tier: 'reference', index: studio.images.length, token: studio.chain!.token, line: studio.chain!.line, fromJobId: shot });
    expect(out.compiled.referencesStartAt).toBe(studio.images.length + 1);
    // The frame is checked only when generate runs.
    expect(calls).toHaveLength(0);
  });

  it('keeps the earlier shot\'s cast when the prompt has only vendor tokens or unknown @words', async () => {
    const { db, env, objects } = setup();
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const out = structured<{ compiled: { characters: { characterId: string }[] } }>(
      await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'She turns, lit like @Image1, past @nobody', chain: { jobId: shot } } }));
    expect(out.compiled.characters.map(entry => entry.characterId)).toEqual(['mara']);
    // Naming the same character is fine; naming someone else is a cast the frame was never checked against.
    const same = structured<{ compiled: { characters: { characterId: string }[] } }>(
      await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: '@mara turns', chain: { jobId: shot } } }));
    expect(same.compiled.characters.map(entry => entry.characterId)).toEqual(['mara']);
    for (const prompt of ['@Tomas turns', '@Mara and @Tomas turn']) {
      expect(structured(await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt, chain: { jobId: shot } } }))).toMatchObject({ code: 'invalid_field', field: 'characters' });
    }
  });

  it('defaults to the first frame where the model takes it with references, and refuses that tier elsewhere', async () => {
    const { db, env, objects } = setup();
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const kling = structured<{ compiled: { chain: { tier: string; token: string }; prompt: string } }>(
      await client.callTool({ name: 'estimate_cost', arguments: { ...KLING_FLASH, prompt: 'She turns', chain: { jobId: shot } } }));
    expect(kling.compiled.chain.tier).toBe('first-frame');
    expect(kling.compiled.prompt).toContain(chainFirstFrameLine(kling.compiled.chain.token));
    const refused = structured(await client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'She turns', chain: { jobId: shot, tier: 'first-frame' } } }));
    expect(refused).toMatchObject({ code: 'invalid_field', field: 'chain.tier', allowed: ['reference'] });
  });

  it('refuses a shot that is missing, another account\'s, unsaved, made without characters, or not a video', async () => {
    const { db, env, objects } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const call = (jobId: string, extra: Record<string, unknown> = {}) => client.callTool({ name: 'estimate_cost', arguments: { ...WAN, prompt: 'She turns', chain: { jobId }, ...extra } }).then(structured);
    expect(await call('nope')).toMatchObject({ code: 'not_found' });
    expect(await call(seedShot(db, objects, { userId: 'other' }))).toMatchObject({ code: 'not_found' });
    expect(await call(seedShot(db, objects, { state: 'running' }))).toMatchObject({ code: 'invalid_field', field: 'chain.jobId' });
    expect(await call(seedShot(db, objects, { cast: false }))).toMatchObject({ code: 'invalid_field', field: 'chain.jobId' });
    expect(await call(seedShot(db, objects, { kind: 'image' }))).toMatchObject({ code: 'invalid_field', field: 'chain.jobId' });
    expect(await call(seedShot(db, objects), { inputMode: 'text' })).toMatchObject({ code: 'invalid_field', field: 'inputMode' });
  });
});

describe('generate with chain', () => {
  it('checks the last frame against the earlier cast\'s masters, then stages it right after the character images', async () => {
    const { db, env, objects, calls, create } = setup({ pick: 'last', cosine: 0.62 });
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const started = await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: 'She turns to the camera', chain: { jobId: shot }, idempotencyKey: 'chain-1' } });
    expect(started.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://face-scorer/frame');
    expect(calls[0].body.result.kind).toBe('video');
    expect(calls[0].body.cast.map(member => member.characterId)).toEqual(['mara']);

    const job = (await getJob(env, structured<{ job: { id: string } }>(started).job.id))!;
    const request = JSON.parse(job.request_json) as CloudJobRequest;
    const castImages = request.cast!.members.reduce((total, member) => total + member.viewIds.length, 0);
    expect(request.cast!.chain).toEqual({ tier: 'reference', from: 'Mara walks along the rooftop at dusk', fromJobId: shot });
    expect(request.referenceIds).toHaveLength(castImages + 1);
    const frameKey = (db.prepare('SELECT object_key, mime_type FROM account_uploads WHERE id=?').get(request.referenceIds[castImages]) as { object_key: string; mime_type: string });
    expect(frameKey.mime_type).toBe('image/jpeg');
    expect(objects.get(frameKey.object_key)?.bytes).toEqual(FRAME);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('refuses a drifted last frame with chain_drifted, charging and staging nothing', async () => {
    const { db, env, objects } = setup({ pick: 'none', cosine: 0.2 });
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const refused = await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: 'She turns', chain: { jobId: shot }, idempotencyKey: 'chain-2' } });
    expect(structured(refused)).toMatchObject({ code: 'chain_drifted', retryable: false, matches: [{ characterId: 'mara', name: 'Mara', status: 'drifted', score: matchDisplayScore(0.2) }] });
    expect(String(structured<{ message: string }>(refused).message)).toContain('Mara may have drifted in the last frame');
    expect(counts(db)).toEqual({ jobs: 0, charges: 0, uploads: 0 });
  });

  it('offers the latest earlier frame that holds, and uses it only when asked', async () => {
    const { db, env, objects } = setup({ pick: 'earlier', cosine: 0.6, lastCosine: 0.25, atSeconds: 2.5 });
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const refused = structured(await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: 'She turns', chain: { jobId: shot }, idempotencyKey: 'chain-3' } }));
    expect(refused).toMatchObject({ code: 'chain_drifted', earlierFrameAtSeconds: 2.5 });
    expect(counts(db).jobs).toBe(0);
    const started = await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: 'She turns', chain: { jobId: shot, useEarlierFrame: true }, idempotencyKey: 'chain-3' } });
    expect(started.isError).toBeFalsy();
    expect(counts(db).jobs).toBe(1);
  });

  it('never chains unchecked: no scorer, or a busy one, is a retryable refusal with nothing charged', async () => {
    for (const answer of [null, 'down'] as const) {
      const { db, env, objects } = setup(answer);
      const shot = seedShot(db, objects);
      const client = await connectAgent(env, await agentOf(env));
      const refused = structured(await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: 'She turns', chain: { jobId: shot }, idempotencyKey: 'chain-4' } }));
      expect(refused).toMatchObject({ code: 'scorer_unavailable', retryable: true });
      expect(counts(db)).toEqual({ jobs: 0, charges: 0, uploads: 0 });
    }
  });

  it('re-checks the container\'s pick: a "last" pick whose match drifted is never staged', async () => {
    const { db, env, objects } = setup({ pick: 'last', cosine: 0.2 });
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const refused = structured(await client.callTool({ name: 'generate', arguments: { ...WAN, prompt: 'She turns', chain: { jobId: shot }, idempotencyKey: 'chain-6' } }));
    expect(refused).toMatchObject({ code: 'scorer_unavailable', retryable: true });
    expect(counts(db)).toEqual({ jobs: 0, charges: 0, uploads: 0 });
  });

  it('sends the frame as the first frame on Kling VIDEO 4.0 Flash', async () => {
    const { db, env, objects } = setup({ pick: 'last' });
    const shot = seedShot(db, objects);
    const client = await connectAgent(env, await agentOf(env));
    const started = await client.callTool({ name: 'generate', arguments: { ...KLING_FLASH, prompt: 'She turns', chain: { jobId: shot }, idempotencyKey: 'chain-5' } });
    expect(started.isError).toBeFalsy();
    const request = JSON.parse((await getJob(env, structured<{ job: { id: string } }>(started).job.id))!.request_json) as CloudJobRequest;
    expect(request.cast!.chain?.tier).toBe('first-frame');
  });
});

describe('the local fake scorer', () => {
  it('answers chains and angle checks deterministically under pnpm dev, with no container', async () => {
    const { db, env, objects } = setup(null);
    env.DEV_FAKE_SCORER = '1';
    const shot = seedShot(db, objects);
    const actor = { userId: OWNER, via: 'agent' as const };
    const asset = { id: `${shot}-0`, kind: 'video' as const };
    const first = await chainFrameFromAsset(env, actor, asset, ['mara']);
    expect(first).toEqual(await chainFrameFromAsset(env, actor, asset, ['mara']));
    expect(first.status).toBe('checked');
    if (first.status === 'checked') expect(first.pick === 'last' ? Boolean(first.frame) : !first.frame).toBe(true);
    const measured = await measureAgainstMaster(env, actor, asset, 'mara');
    expect(measured).toMatchObject({ status: 'scored', scorer: 'dev-fake@1' });
  });
});
