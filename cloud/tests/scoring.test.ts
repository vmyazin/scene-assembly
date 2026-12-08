import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudAsset, CloudJobRequest } from '../../lib/account/contracts';
import { DRIFT_BELOW, matchDisplayScore } from '../../lib/characters/thresholds';
import type { ResultCast, ResultMatch } from '../../lib/characters/types';
import type { ScoreServiceRequest } from '../../lib/characters/scorer/protocol';
import { createCharacter, deleteCharacter, publicCharacterMedia } from '../src/characters';
import { runGeneration, type DurableStep } from '../src/generation-runner';
import { acceptJob, getJob } from '../src/jobs';
import { createSession } from '../src/sessions';
import type { Env } from '../src/security';
import { DEV_FAKE_SCORER_ID, scoreAgentJob, wantsServerScore } from '../src/scoring/client';
import { agentMatches, agentMatchView, assetMatches, castOf, markPending, writeMatches } from '../src/scoring/scores';
import { accountCall, agentEnv, OWNER, seedAgent, seedAsset, seedUser, signIn } from './agent-fixtures';

let db: DatabaseSync, env: Env, cookie: string, tokens = 0;
const stepNames: string[] = [];
const step: DurableStep = { do: async (name, _config, fn) => { stepNames.push(name); return fn(); }, sleep: async () => {} };

/** Create an account character and upload its master, as a browser does. */
async function character(handle: string, owner = OWNER): Promise<string> {
  const created = await createCharacter(env, { userId: owner, via: 'session' }, {
    clientId: `browser-${handle}-0001`, clientRevision: 1, handle, name: handle, origin: 'text', description: 'Short dark hair.', descriptionLockedAt: null,
    masterViewId: 'master-1', looks: [], realPersonConsentAt: null, scorer: null,
    views: [{ id: 'master-1', slot: 'master', mimeType: 'image/webp', bytes: 3, width: 512, height: 512, origin: 'upload', match: null, addedAt: 1 }],
  });
  for (const upload of created.uploads) {
    const response = await publicCharacterMedia(new Request(upload.url, { method: 'PUT', headers: { Origin: env.APP_ORIGIN, 'Content-Type': 'image/webp' }, body: new Uint8Array(3).fill(7) }), env);
    expect(response?.status).toBe(200);
  }
  return created.character.id;
}
const castFor = (...members: [id: string, name: string][]): ResultCast =>
  ({ prompt: '@Mara waves', members: members.map(([characterId, name]) => ({ characterId, name, handle: name, viewIds: ['master-1'] })) });
const request = (cast?: ResultCast): CloudJobRequest =>
  ({ provider: 'local-test', modelId: 'local-test', mediaType: 'image', inputMode: 'text', prompt: 'Mara waves', values: {}, referenceIds: [], ...(cast ? { cast } : {}) });
/** validateRequest does not carry `cast` yet, so the job is accepted directly, as the MCP tool will once it does. */
async function savedJob(cast: ResultCast | undefined, byAgent: boolean, runStep = step) {
  const agent = byAgent ? await seedAgent(env) : null;
  const job = await acceptJob(env, OWNER, `scoring-test-token-${tokens += 1}`, request(cast), agent?.id ?? null);
  await runGeneration(env, job.id, runStep);
  return (await getJob(env, job.id))!;
}

type Call = { owner: string; url: string; body: ScoreServiceRequest };
/** Stands in for the FACE_SCORER namespace; records which owner each call addressed. */
function fakeScorer(respond: (body: ScoreServiceRequest, call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const namespace = {
    getByName: (owner: string) => ({
      fetch: async (url: string, init: RequestInit) => {
        const call = { owner, url, body: JSON.parse(String(init.body)) as ScoreServiceRequest };
        calls.push(call);
        return respond(call.body, call);
      },
    }),
  };
  return { namespace: namespace as unknown as DurableObjectNamespace, calls };
}
const scoredAnswer = (body: ScoreServiceRequest, cosine = 0.62) => Response.json({
  ok: true, scorer: 'sface-2021dec-int8@1',
  matches: body.cast.map(member => ({ characterId: member.characterId, status: 'scored', cosine, min: cosine, framesWithFace: 1, framesSampled: 1 })),
});
const rows = (assetId?: string) => db.prepare(`SELECT asset_id,character_id,status,reason,scorer,cosine,scored_by FROM account_asset_scores${assetId ? ' WHERE asset_id=?' : ''} ORDER BY asset_id,character_id`)
  .all(...(assetId ? [assetId] : [])) as { asset_id: string; character_id: string; status: string; reason: string | null; scorer: string | null; cosine: number | null; scored_by: string | null }[];
async function listed(as = cookie): Promise<CloudAsset[]> {
  const response = await accountCall(env, 'assets', 'GET', as);
  expect(response.status).toBe(200);
  return (await response.json() as { assets: CloudAsset[] }).assets;
}
const postMatch = (assetId: string, body: unknown, as = cookie) => accountCall(env, `assets/${assetId}/match`, 'POST', as, body);
const browserScore = (characterId: string, cosine = 0.71) => ({ scorer: 'sface-2021dec-int8@1', matches: [{ characterId, status: 'scored', cosine, min: cosine, framesWithFace: 1, framesSampled: 1 }] });

beforeEach(async () => {
  ({ db, env } = agentEnv());
  cookie = await signIn(env);
  stepNames.length = 0;
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

describe('an agent job with a cast is scored by the container', () => {
  it('reads pending while the scorer runs, then scored, and the job stays saved', async () => {
    const mara = await character('Mara');
    const seen: string[][] = [];
    const scorer = fakeScorer(body => { seen.push(rows().map(row => row.status)); return scoredAnswer(body); });
    env.FACE_SCORER = scorer.namespace;
    const job = await savedJob(castFor([mara, 'Mara']), true);

    expect(job.state).toBe('saved');
    expect(stepNames.at(-1)).toBe('score-assets');
    // Pending was written before the container was asked.
    expect(seen).toEqual([['pending']]);
    expect(rows()).toEqual([{ asset_id: `${job.id}-0`, character_id: mara, status: 'scored', reason: null, scorer: 'sface-2021dec-int8@1', cosine: 0.62, scored_by: 'server' }]);

    // One instance per account, and only short-lived links to this Worker's own media cross over.
    expect(scorer.calls).toHaveLength(1);
    expect(scorer.calls[0].owner).toBe(OWNER);
    expect(scorer.calls[0].body.result).toEqual({ url: expect.stringMatching(/^http:\/\/localhost:8797\/media\/download\/[\w-]{43}$/), kind: 'image' });
    expect(scorer.calls[0].body.cast).toEqual([{ characterId: mara, masterUrl: expect.stringMatching(/^http:\/\/localhost:8797\/character-media\/[\w-]{43}$/) }]);

    const [asset] = await listed();
    expect(asset.match).toEqual([{ characterId: mara, status: 'scored', scorer: 'sface-2021dec-int8@1', cosine: 0.62, min: 0.62, framesWithFace: 1, framesSampled: 1, scoredBy: 'server', scoredAt: expect.any(Number) }]);
  });

  it('writes "no face" as unavailable, but leaves the container\'s own trouble pending', async () => {
    const mara = await character('Mara'), tomas = await character('Tomas');
    env.FACE_SCORER = fakeScorer(body => Response.json({ ok: true, scorer: 'sface-2021dec-int8@1', matches: [
      { characterId: body.cast[0].characterId, status: 'unavailable', reason: 'no-face' },
      { characterId: body.cast[1].characterId, status: 'unavailable', reason: 'too-large' },
    ] })).namespace;
    const job = await savedJob(castFor([mara, 'Mara'], [tomas, 'Tomas']), true);
    const byId = new Map(rows().map(row => [row.character_id, row]));
    expect(byId.get(mara)).toMatchObject({ status: 'unavailable', reason: 'no-face' });
    expect(byId.get(tomas)).toMatchObject({ status: 'pending', reason: null });
    expect((await getJob(env, job.id))?.state).toBe('saved');
  });

  it('marks a character deleted since the job was accepted unavailable, and asks only about the rest', async () => {
    const mara = await character('Mara'), tomas = await character('Tomas');
    const scorer = fakeScorer(body => scoredAnswer(body));
    env.FACE_SCORER = scorer.namespace;
    const agent = await seedAgent(env);
    const job = await acceptJob(env, OWNER, 'scoring-test-token-deleted', request(castFor([mara, 'Mara'], [tomas, 'Tomas'])), agent.id);
    await deleteCharacter(env, { userId: OWNER, via: 'session' }, tomas);
    await runGeneration(env, job.id, step);
    expect(scorer.calls[0].body.cast.map(member => member.characterId)).toEqual([mara]);
    const byId = new Map(rows().map(row => [row.character_id, row]));
    expect(byId.get(mara)).toMatchObject({ status: 'scored', scored_by: 'server' });
    expect(byId.get(tomas)).toMatchObject({ status: 'unavailable', reason: 'scorer-failed' });
  });

  it('does not call the container when no master is left to compare against', async () => {
    const mara = await character('Mara');
    const scorer = fakeScorer(body => scoredAnswer(body));
    env.FACE_SCORER = scorer.namespace;
    const agent = await seedAgent(env);
    const job = await acceptJob(env, OWNER, 'scoring-test-token-gone', request(castFor([mara, 'Mara'])), agent.id);
    await deleteCharacter(env, { userId: OWNER, via: 'session' }, mara);
    await runGeneration(env, job.id, step);
    expect(scorer.calls).toHaveLength(0);
    expect(rows()).toMatchObject([{ status: 'unavailable', reason: 'scorer-failed' }]);
  });

  it('never reads another account\'s character as a master', async () => {
    seedUser(db, 'other');
    const foreign = await character('Mara', 'other');
    const scorer = fakeScorer(body => scoredAnswer(body));
    env.FACE_SCORER = scorer.namespace;
    await savedJob(castFor([foreign, 'Mara']), true);
    expect(scorer.calls).toHaveLength(0);
    expect(rows()).toMatchObject([{ character_id: foreign, status: 'unavailable' }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM account_media_tokens WHERE purpose='character-view'").get()?.n).toBe(0);
  });

  it('uses the deterministic local fake instead of a container when DEV_FAKE_SCORER is on', async () => {
    const mara = await character('Mara');
    env.DEV_FAKE_SCORER = '1';
    const job = await savedJob(castFor([mara, 'Mara']), true);
    const [row] = rows();
    expect(row).toMatchObject({ status: 'scored', scorer: DEV_FAKE_SCORER_ID, scored_by: 'server' });
    expect(row.cosine).toBeGreaterThanOrEqual(0.2);
    expect(row.cosine).toBeLessThanOrEqual(0.9);
    // Same asset and character, same number.
    db.exec('DELETE FROM account_asset_scores');
    await scoreAgentJob(env, job);
    expect(rows()[0].cosine).toBe(row.cosine);
  });
});

describe('the container failing leaves the score for the browser', () => {
  const failures: [string, (() => DurableObjectNamespace) | null][] = [
    ['no scorer binding (plain pnpm dev)', null],
    ['the Durable Object throws', () => fakeScorer(() => { throw new Error('reset https://localhost:8797/media/download/secret'); }).namespace],
    ['the scorer is busy or over its instance cap', () => fakeScorer(() => Response.json({ ok: false, code: 'busy', detail: '' }, { status: 429 })).namespace],
    ['the scorer answers 200 with a failure body', () => fakeScorer(() => Response.json({ ok: false, code: 'fetch_failed', detail: '' })).namespace],
    ['the answer leaves a character out', () => fakeScorer(() => Response.json({ ok: true, scorer: 'sface-2021dec-int8@1', matches: [] })).namespace],
    ['the answer has an impossible cosine', () => fakeScorer(body => scoredAnswer(body, 1.7)).namespace],
    ['the answer is not JSON', () => fakeScorer(() => new Response('<html>')).namespace],
  ];
  for (const [name, scorer] of failures) {
    it(`stays pending when ${name}, and the browser's post then fills it`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const mara = await character('Mara');
      if (scorer) env.FACE_SCORER = scorer();
      const job = await savedJob(castFor([mara, 'Mara']), true);
      expect(job.state).toBe('saved');
      expect(rows()).toMatchObject([{ character_id: mara, status: 'pending', cosine: null }]);
      expect((await listed())[0].match).toEqual([{ characterId: mara, status: 'pending' }]);
      // Nothing logged may quote a media link.
      expect(JSON.stringify(warn.mock.calls)).not.toContain('media/');

      const posted = await postMatch(`${job.id}-0`, browserScore(mara));
      expect(posted.status).toBe(200);
      expect(((await posted.json()) as { asset: CloudAsset }).asset.match).toMatchObject([{ characterId: mara, status: 'scored', cosine: 0.71, scoredBy: 'browser' }]);
      expect((await listed())[0].match).toMatchObject([{ status: 'scored', cosine: 0.71, scoredBy: 'browser', scorer: 'sface-2021dec-int8@1' }]);
    });
  }

  it('keeps the job saved even when the score step itself throws', async () => {
    const mara = await character('Mara');
    const failing: DurableStep = { do: async (name, _config, fn) => { if (name === 'score-assets') throw new Error('step timed out'); return fn(); }, sleep: async () => {} };
    const job = await savedJob(castFor([mara, 'Mara']), true, failing);
    expect(job.state).toBe('saved');
    expect((await listed())[0].match).toEqual([{ characterId: mara, status: 'pending' }]);
  });

  it('stops at the first refusal and leaves every later result of the job pending', async () => {
    const mara = await character('Mara');
    const scorer = fakeScorer(() => new Response(null, { status: 503 }));
    env.FACE_SCORER = scorer.namespace;
    const job = await savedJob(castFor([mara, 'Mara']), true);
    const metadata = db.prepare('SELECT metadata_json FROM account_assets WHERE id=?').get(`${job.id}-0`)?.metadata_json as string;
    db.prepare('INSERT INTO account_assets (id,user_id,job_id,object_key,kind,mime_type,bytes,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(`${job.id}-1`, OWNER, job.id, `accounts/${OWNER}/jobs/${job.id}/1`, 'image', 'image/png', 3, metadata, 2);
    scorer.calls.length = 0;
    await scoreAgentJob(env, job);
    expect(scorer.calls).toHaveLength(1);
    expect(rows().map(row => row.status)).toEqual(['pending', 'pending']);
  });
});

describe('jobs the scorer container never sees', () => {
  it('leaves a job started in the studio to the browser: no call, no row, and it reads pending', async () => {
    const mara = await character('Mara');
    const scorer = fakeScorer(body => scoredAnswer(body));
    env.FACE_SCORER = scorer.namespace;
    const job = await savedJob(castFor([mara, 'Mara']), false);
    expect(job.state).toBe('saved');
    expect(stepNames).not.toContain('score-assets');
    expect(scorer.calls).toHaveLength(0);
    expect(rows()).toEqual([]);
    expect((await listed())[0].match).toEqual([{ characterId: mara, status: 'pending' }]);
    // Called directly, it still refuses: only an agent's job is scored on the server.
    await scoreAgentJob(env, job);
    expect(scorer.calls).toHaveLength(0);
  });

  it('adds nothing to a job without a cast: no step, no rows, no match field', async () => {
    const scorer = fakeScorer(body => scoredAnswer(body));
    env.FACE_SCORER = scorer.namespace;
    const job = await savedJob(undefined, true);
    expect(job.state).toBe('saved');
    expect(stepNames).not.toContain('score-assets');
    expect(scorer.calls).toHaveLength(0);
    expect(rows()).toEqual([]);
    const [asset] = await listed();
    expect(asset).not.toHaveProperty('match');
    expect(wantsServerScore(job)).toBe(false);
  });
});

describe('POST /api/account/assets/:id/match', () => {
  it('first score wins: a browser post never replaces a server score, nor the other way round', async () => {
    const mara = await character('Mara');
    env.FACE_SCORER = fakeScorer(body => scoredAnswer(body, 0.62)).namespace;
    const job = await savedJob(castFor([mara, 'Mara']), true);
    const posted = await postMatch(`${job.id}-0`, browserScore(mara, 0.2));
    expect(posted.status).toBe(200);
    expect(((await posted.json()) as { asset: CloudAsset }).asset.match).toMatchObject([{ cosine: 0.62, scoredBy: 'server' }]);

    const studio = await savedJob(castFor([mara, 'Mara']), false);
    expect((await postMatch(`${studio.id}-0`, browserScore(mara, 0.5))).status).toBe(200);
    const server: ResultMatch = { characterId: mara, status: 'scored', scorer: 'sface-2021dec-int8@1', cosine: 0.9, min: 0.9, framesWithFace: 1, framesSampled: 1, scoredBy: 'server', scoredAt: 5 };
    expect(await writeMatches(env, OWNER, `${studio.id}-0`, [server])).toBe(0);
    expect(rows(`${studio.id}-0`)).toMatchObject([{ cosine: 0.5, scored_by: 'browser' }]);
  });

  it('lets a number replace "unavailable", and nothing replace a number', async () => {
    const mara = await character('Mara');
    const job = await savedJob(castFor([mara, 'Mara']), false);
    const assetId = `${job.id}-0`;
    expect((await postMatch(assetId, { scorer: 'sface-2021dec-int8@1', matches: [{ characterId: mara, status: 'unavailable', reason: 'no-face' }] })).status).toBe(200);
    expect((await listed())[0].match).toEqual([{ characterId: mara, status: 'unavailable', reason: 'no-face' }]);
    expect((await postMatch(assetId, browserScore(mara, 0.4))).status).toBe(200);
    expect((await postMatch(assetId, { scorer: 'sface-2021dec-int8@1', matches: [{ characterId: mara, status: 'unavailable', reason: 'no-face' }] })).status).toBe(200);
    await markPending(env, OWNER, assetId, [mara]);
    expect((await listed())[0].match).toMatchObject([{ status: 'scored', cosine: 0.4 }]);
  });

  it('refuses a malformed body, a character outside the cast, and an asset with no cast', async () => {
    const mara = await character('Mara'), tomas = await character('Tomas');
    const job = await savedJob(castFor([mara, 'Mara']), false);
    const assetId = `${job.id}-0`;
    const bad: unknown[] = [
      {}, { scorer: 'sface-2021dec-int8@1', matches: [] }, { scorer: 'has spaces', matches: browserScore(mara).matches },
      browserScore(tomas),
      { scorer: 'sface-2021dec-int8@1', matches: [...browserScore(mara).matches, ...browserScore(mara).matches] },
      { scorer: 'sface-2021dec-int8@1', matches: [{ characterId: mara, status: 'scored', cosine: 4, min: 4, framesWithFace: 1, framesSampled: 1 }] },
      { scorer: 'sface-2021dec-int8@1', matches: [{ characterId: mara, status: 'scored', cosine: 0.5, min: 0.5, framesWithFace: 0, framesSampled: 5 }] },
      { scorer: 'sface-2021dec-int8@1', matches: [{ characterId: mara, status: 'pending' }] },
      { scorer: 'sface-2021dec-int8@1', matches: [{ characterId: mara, status: 'unavailable', reason: 'because' }] },
    ];
    for (const body of bad) {
      const response = await postMatch(assetId, body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { code: string }).code).toBe('invalid_request');
    }
    expect(rows()).toEqual([]);

    seedAsset(db, { id: 'plain-asset', jobId: null });
    expect((await postMatch('plain-asset', browserScore(mara))).status).toBe(400);
    expect((await postMatch(assetId, 'x'.repeat(5000))).status).toBe(413);
    expect((await accountCall(env, `assets/${assetId}/match`, 'POST', '', browserScore(mara))).status).toBe(401);
    expect(rows()).toEqual([]);
  });

  it('is owner-scoped: another account cannot score, or read the score of, this asset', async () => {
    const mara = await character('Mara');
    const job = await savedJob(castFor([mara, 'Mara']), false);
    const other = (await createSession(env, { subject: 'google-other', email: 'other@example.test', name: 'other' })).split(';')[0];
    expect((await postMatch(`${job.id}-0`, browserScore(mara), other)).status).toBe(404);
    expect(rows()).toEqual([]);
    expect((await postMatch(`${job.id}-0`, browserScore(mara))).status).toBe(200);
    expect(await listed(other)).toEqual([]);
    // Even handed the asset directly, the read is scoped to the asking owner's rows.
    const [mine] = await listed();
    const otherId = (db.prepare("SELECT id FROM account_users WHERE google_subject='google-other'").get() as { id: string }).id;
    expect((await assetMatches(env, otherId, [mine]))[0].match).toEqual([{ characterId: mara, status: 'pending' }]);
    expect(await writeMatches(env, otherId, `${job.id}-0`, [{ characterId: mara, status: 'unavailable', reason: 'no-face' }])).toBe(0);
  });

  it('carries match on the rating response too, so rating a result does not drop its score', async () => {
    const mara = await character('Mara');
    const job = await savedJob(castFor([mara, 'Mara']), false);
    await postMatch(`${job.id}-0`, browserScore(mara, 0.3));
    const rated = await accountCall(env, `assets/${job.id}-0/rating`, 'POST', cookie, { rating: 'good' });
    expect(((await rated.json()) as { asset: CloudAsset }).asset).toMatchObject({ rating: 'good', match: [{ characterId: mara, status: 'scored', cosine: 0.3 }] });
  });
});

describe('reading a cast and shaping scores for agents', () => {
  it('reads a cast defensively', () => {
    expect(castOf(null)).toBeNull();
    expect(castOf('not json')).toBeNull();
    expect(castOf(JSON.stringify(request()))).toBeNull();
    expect(castOf({ cast: { prompt: 'x', members: [] } })).toBeNull();
    expect(castOf({ cast: { prompt: 'x', members: 'Mara' } } as never)).toBeNull();
    const cast = castOf(JSON.stringify({ cast: { prompt: '@Mara', members: [
      { characterId: 'a-1', name: 'Mara', handle: 'Mara', viewIds: ['m', 7] }, { characterId: 'a-1', name: 'Twice' }, { characterId: 'has space' }, null, { characterId: 'b-2' },
    ] } }));
    expect(cast).toEqual({ prompt: '@Mara', members: [{ characterId: 'a-1', name: 'Mara', handle: 'Mara', viewIds: ['m'] }, { characterId: 'b-2', name: '', handle: '', viewIds: [] }] });
    // Bounded, so a hostile cast cannot fan out into rows or scorer calls.
    expect(castOf({ cast: { prompt: '', members: Array.from({ length: 40 }, (_, index) => ({ characterId: `c-${index}`, name: 'n', handle: 'h', viewIds: [] })) } })?.members).toHaveLength(10);
  });

  it('gives an agent a 0 to 100 score, the drift flag from the one thresholds module, and the weakest frame', () => {
    const base = { characterId: 'a-1', scorer: 's@1', framesWithFace: 4, framesSampled: 5, scoredBy: 'server' as const, scoredAt: 1 };
    const holds: ResultMatch = { ...base, status: 'scored', cosine: DRIFT_BELOW, min: 0.2, minAtSeconds: 3.5 };
    const drifted: ResultMatch = { ...base, status: 'scored', cosine: DRIFT_BELOW - 0.01, min: 0.1 };
    expect(agentMatchView(holds, { name: 'Mara' })).toEqual({ characterId: 'a-1', name: 'Mara', score: matchDisplayScore(DRIFT_BELOW), drifted: false, status: 'scored', weakestAtSeconds: 3.5 });
    expect(agentMatchView(drifted, { name: 'Mara' })).toMatchObject({ drifted: true, status: 'scored' });
    expect(agentMatchView(drifted, { name: 'Mara' })).not.toHaveProperty('weakestAtSeconds');
    expect(agentMatchView({ characterId: 'a-1', status: 'pending' }, undefined)).toEqual({ characterId: 'a-1', name: '', score: null, drifted: false, status: 'pending' });

    const metadata = request(castFor(['a-1', 'Mara']));
    expect(agentMatches({ metadata, match: [holds] })).toMatchObject([{ name: 'Mara', status: 'scored' }]);
    expect(agentMatches({ metadata: request(), match: undefined })).toBeUndefined();
  });
});
