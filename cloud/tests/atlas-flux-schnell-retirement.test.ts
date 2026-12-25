// cloud/tests/atlas-flux-schnell-retirement.test.ts
//
// Atlas removes FLUX.1 [schnell] at 2026-12-30T08:00:00Z. Agents and the
// Worker judge new runs by their own clock (the tool's `now`, or the `at`
// passed to validateRequest); a job accepted before the instant still polls
// and settles as FLUX.1 [schnell]. Every clock here is pinned.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { acceptJob, type JobRow } from '../src/jobs';
import { validateRequest } from '../src/providers';
import { aggregatorAdapter } from '../src/provider-adapters/aggregators';
import { recordAccountSpend } from '../src/spend';
import { agentEnv, connectProvider, OWNER, seedAgent } from './agent-fixtures';
import { connectAgent, fakeTime, structured } from './mcp-harness';

// The stored connection in these fixtures is not a real ciphertext; the poll
// only needs some key to send to the stubbed Atlas.
vi.mock('../src/provider-adapters/queued', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/provider-adapters/queued')>()),
  credentials: vi.fn(async () => 'faux-atlas-key'),
}));

const FLUX = 'black-forest-labs/flux-schnell';
const TURBO = 'z-image/turbo';
const REMOVED_AT = Date.parse('2026-12-30T08:00:00Z');
const JUST_BEFORE = Date.parse('2026-12-30T07:59:59.999Z');
const enabled = { CLOUD_GENERATION_PROVIDERS: 'atlas' };
const request = (patch: Partial<CloudJobRequest> = {}): CloudJobRequest => ({
  provider: 'atlas', modelId: FLUX, mediaType: 'image', inputMode: 'text', prompt: 'a red kite', values: {}, referenceIds: [], ...patch,
});

afterEach(() => vi.unstubAllGlobals());

async function agentAt(instant: number) {
  const { db, env } = agentEnv(enabled);
  connectProvider(db, 'atlas');
  const client = await connectAgent(env, await seedAgent(env), fakeTime(instant).options);
  return { db, env, client };
}

type Listed = { modelId: string; price?: string; retiresAt?: string; replacedBy?: string; inputModes: string[] };

describe('list_models', () => {
  it('lists FLUX.1 [schnell] with its removal instant and successor just before it', async () => {
    const { client } = await agentAt(JUST_BEFORE);
    const { models } = structured<{ models: Listed[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
    expect(models.find((model) => model.modelId === FLUX)).toMatchObject({ retiresAt: '2026-12-30T08:00:00.000Z', replacedBy: TURBO, price: '$0.003 / image' });
    expect(models.find((model) => model.modelId === TURBO)).toMatchObject({ price: '$0.015 / image', inputModes: ['text'] });
  });

  it('drops it at the instant, and Z-Image Turbo is still there at $0.015', async () => {
    const { client } = await agentAt(REMOVED_AT);
    const { models } = structured<{ models: Listed[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
    expect(models.some((model) => model.modelId === FLUX)).toBe(false);
    expect(models.find((model) => model.modelId === TURBO)).toMatchObject({ price: '$0.015 / image', inputModes: ['text'] });
    expect(models.find((model) => model.modelId === TURBO)?.retiresAt).toBeUndefined();
  });
});

describe('estimate_cost and generate', () => {
  it('price FLUX.1 [schnell] at $0.003 just before the instant', async () => {
    const { client } = await agentAt(JUST_BEFORE);
    const result = await client.callTool({ name: 'estimate_cost', arguments: { provider: 'atlas', modelId: FLUX, mediaType: 'image', inputMode: 'text', prompt: 'a kite' } });
    expect(result.isError).toBeFalsy();
    expect(structured(result)).toMatchObject({ modelId: FLUX, costUsd: expect.closeTo(0.003, 6) });
  });

  it('refuse it from the instant, naming Z-Image Turbo, and book nothing', async () => {
    const { db, client } = await agentAt(REMOVED_AT);
    for (const name of ['estimate_cost', 'generate']) {
      const result = await client.callTool({ name, arguments: { provider: 'atlas', modelId: FLUX, mediaType: 'image', inputMode: 'text', prompt: 'a kite', idempotencyKey: 'late-flux' } });
      expect(result.isError).toBe(true);
      expect(structured(result)).toMatchObject({ code: 'invalid_field', field: 'modelId' });
      expect(JSON.stringify(result.content)).toContain('FLUX.1 [schnell] was retired by the vendor on Dec 30. Use Z-Image Turbo (z-image/turbo) instead.');
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_jobs').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM account_agent_charges').get()).toEqual({ n: 0 });
  });

  it('price Z-Image Turbo at $0.015 and refuse an image run on it, which its schema cannot take', async () => {
    const { client } = await agentAt(REMOVED_AT);
    const priced = await client.callTool({ name: 'estimate_cost', arguments: { provider: 'atlas', modelId: TURBO, mediaType: 'image', inputMode: 'text', prompt: 'a kite' } });
    expect(structured(priced)).toMatchObject({ modelId: TURBO, costUsd: expect.closeTo(0.015, 6) });
    const image = await client.callTool({ name: 'estimate_cost', arguments: { provider: 'atlas', modelId: TURBO, mediaType: 'image', inputMode: 'image', prompt: 'a kite', references: [{ assetId: 'any' }] } });
    expect(structured(image)).toMatchObject({ code: 'invalid_field', field: 'inputMode', allowed: ['text'] });
  });
});

describe('the Worker’s own check', () => {
  it('accepts a FLUX.1 [schnell] job just before the instant and refuses one at it', () => {
    const { env } = agentEnv(enabled);
    expect(validateRequest(env, request(), JUST_BEFORE).modelId).toBe(FLUX);
    expect(() => validateRequest(env, request(), REMOVED_AT)).toThrow('FLUX.1 [schnell] was retired by the vendor on Dec 30. Use Z-Image Turbo (z-image/turbo) instead.');
  });

  it('refuses a Z-Image Turbo job with a reference image instead of dropping it', () => {
    const { env } = agentEnv(enabled);
    expect(() => validateRequest(env, request({ modelId: TURBO, inputMode: 'image', referenceIds: ['upload-1'] }), REMOVED_AT)).toThrow(/Z-Image Turbo does not offer/);
    expect(validateRequest(env, request({ modelId: TURBO }), REMOVED_AT).modelId).toBe(TURBO);
  });
});

describe('a FLUX.1 [schnell] job already accepted', () => {
  it('keeps polling and settles as FLUX.1 [schnell] at $0.003 after the instant', async () => {
    const { db, env } = agentEnv(enabled);
    connectProvider(db, 'atlas');
    validateRequest(env, request(), JUST_BEFORE);
    const job = await acceptJob(env, OWNER, 'flux-before-removal-0001', request());
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(REMOVED_AT + 60_000);
      const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: { id: 'pred-1', status: 'completed', outputs: ['https://atlas.example/out.png'] } }));
      vi.stubGlobal('fetch', fetchMock);
      const outcome = await aggregatorAdapter.poll(env, job, { id: 'pred-1' });
      expect(outcome).toMatchObject({ state: 'success', result: { sources: [{ url: 'https://atlas.example/out.png' }] } });
      // The poll reads the vendor task, not the catalog, and asks for the same prediction.
      expect(String(fetchMock.mock.calls[0][0])).toContain('/model/prediction/pred-1');
      db.prepare("UPDATE account_jobs SET state='saved', result_json=? WHERE id=?").run(JSON.stringify({ sources: [{ objectKey: 'k' }] }), job.id);
      const saved = db.prepare('SELECT * FROM account_jobs WHERE id=?').get(job.id) as unknown as JobRow;
      expect(JSON.parse(saved.request_json).modelId).toBe(FLUX);
      expect(await recordAccountSpend(env, saved)).toBe(true);
      const entry = JSON.parse((db.prepare('SELECT entry_json FROM account_spend WHERE job_id=?').get(job.id) as { entry_json: string }).entry_json);
      expect(entry).toMatchObject({ provider: 'atlas', modelId: FLUX });
      expect(entry.costUsd).toBeCloseTo(0.003);
    } finally {
      vi.useRealTimers();
    }
  });
});
