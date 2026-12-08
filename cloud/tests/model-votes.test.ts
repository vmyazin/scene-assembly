import { describe, expect, it } from 'vitest';
import { modelVotes } from '../src/job-routes';
import { accountCall, agentEnv, OWNER, seedAsset, seedUser, signIn } from './agent-fixtures';
import type { DatabaseSync } from 'node:sqlite';

function seedRun(db: DatabaseSync, id: string, provider: string, modelId: string, rating: string | null, userId = OWNER) {
  seedAsset(db, { id, jobId: null, kind: 'video', mimeType: 'video/mp4', createdAt: 1, userId });
  db.prepare('UPDATE account_assets SET metadata_json=?, rating=? WHERE id=?').run(JSON.stringify({ provider, modelId, mediaType: 'video', inputMode: 'text', prompt: 'p', values: {}, referenceIds: [] }), rating, id);
}

describe('model votes', () => {
  it('groups the owner\'s marks per provider and model in one read, ignoring unrated, deleted and other accounts', async () => {
    const { db, env } = agentEnv();
    seedUser(db, 'other');
    seedRun(db, 'a1', 'runware', 'kling', 'great');
    seedRun(db, 'a2', 'runware', 'kling', 'good');
    seedRun(db, 'a3', 'runware', 'kling', 'good');
    seedRun(db, 'a4', 'runware', 'kling', null);
    seedRun(db, 'a5', 'runware', 'wan', 'down');
    seedRun(db, 'a6', 'fal', 'kling', 'great');
    seedRun(db, 'a7', 'runware', 'wan', 'great');
    db.prepare("UPDATE account_assets SET deleted=1 WHERE id='a7'").run();
    seedRun(db, 'o1', 'runware', 'kling', 'great', 'other');
    const votes = await modelVotes(env, OWNER);
    const byKey = Object.fromEntries(votes.map(v => [`${v.provider}/${v.modelId}`, v]));
    expect(byKey['runware/kling']).toMatchObject({ great: 1, good: 2, down: 0 });
    expect(byKey['runware/wan']).toMatchObject({ great: 0, good: 0, down: 1 });
    expect(byKey['fal/kling']).toMatchObject({ great: 1 });
    expect(votes).toHaveLength(3);
  });

  it('is served to the signed-in owner only', async () => {
    const { db, env } = agentEnv();
    seedRun(db, 'a1', 'runware', 'kling', 'great');
    const anonymous = await accountCall(env, 'model-votes', 'GET', '');
    expect(anonymous.status).toBe(401);
    const response = await accountCall(env, 'model-votes', 'GET', await signIn(env));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.accountId).toBe(OWNER);
    expect(body.votes).toEqual([{ provider: 'runware', modelId: 'kling', down: 0, good: 0, great: 1 }]);
  });
});
