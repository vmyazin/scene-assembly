/**
 * Shot chaining in account jobs (spec, Consistency engine (c)). The frame a
 * chained shot continues from sits right after the cast's images in
 * `referenceIds`; tier 1 sends it as one more reference, tier 2 as Runware
 * `frameImages` beside the references, only where the catalog
 * `combinesWithFrames`. Runware is a mocked `fetch`; nothing leaves.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { MARA, SHARED_SCENE, TOMAS } from '../../tests/characters/fixtures';
import type { JobRow } from '../src/jobs';
import { adapterFor, validateRequest } from '../src/providers';
import { castOf } from '../src/scoring/scores';
import type { Env } from '../src/security';
import { saveConnection } from '../src/vault';
import { agentEnv, connectProvider, OWNER, seedAgent } from './agent-fixtures';
import { seedCharacter } from './character-fixtures';
import { connectAgent } from './mcp-harness';

const KLING_FLASH = 'klingai:kling-video@4.0-flash';
const WAN = 'alibaba:wan@3.0';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const cast = (tier: 'reference' | 'first-frame') => ({
  prompt: '@Mara walks on.',
  members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master', 'mara-left'] }],
  chain: { tier, from: 'rooftop', fromJobId: 'job-1' },
});
const request = (modelId: string, tier: 'reference' | 'first-frame', referenceIds = ['a', 'b', 'frame']): Partial<CloudJobRequest> => ({
  provider: 'runware', modelId, mediaType: 'video', inputMode: 'reference', prompt: 'Mara is the person in Image 1.', values: { durationSeconds: 5 }, referenceIds, cast: cast(tier),
});

describe('validateRequest with a chained cast', () => {
  const { env } = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'runware' } as Partial<Env>);

  it('keeps the chain on the stored request', () => {
    const validated = validateRequest(env, request(WAN, 'reference'));
    expect(validated.cast?.chain).toEqual({ tier: 'reference', from: 'rooftop', fromJobId: 'job-1' });
    expect(castOf(validated)?.chain).toEqual({ tier: 'reference', from: 'rooftop', fromJobId: 'job-1' });
  });

  it('accepts tier 2 only on a Model that combines a first frame with references', () => {
    expect(validateRequest(env, request(KLING_FLASH, 'first-frame')).cast?.chain?.tier).toBe('first-frame');
    expect(() => validateRequest(env, request(WAN, 'first-frame'))).toThrow(/cannot open on a frame/);
  });

  it('refuses a chain with no frame after the cast images', () => {
    expect(() => validateRequest(env, request(WAN, 'reference', ['a', 'b']))).toThrow(/needs the frame/);
  });

  it('drops a chain it cannot read instead of storing it', () => {
    expect(castOf({ cast: { ...cast('reference'), chain: { tier: 'sideways' } } } as never)?.chain).toBeUndefined();
    expect(castOf({ cast: { ...cast('reference'), chain: { tier: 'reference', fromJobId: 'x y' } } } as never)?.chain).toEqual({ tier: 'reference' });
  });
});

describe('submitting a chained job to Runware', () => {
  async function submitted(modelId: string, tier: 'reference' | 'first-frame') {
    const { db, env, objects } = agentEnv({
      CLOUD_GENERATION_PROVIDERS: 'runware', GENERATION: { create: vi.fn(async () => ({})), get: vi.fn() } as never,
      ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }),
    } as Partial<Env>);
    connectProvider(db, 'runware');
    await saveConnection(env, OWNER, 'runware', { apiKey: 'rw-account-key' });
    seedCharacter(db, objects, MARA);
    seedCharacter(db, objects, TOMAS);
    const calls: Record<string, unknown>[] = [];
    let uploads = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const [task] = JSON.parse(init.body) as Record<string, unknown>[];
      calls.push(task);
      if (task.taskType === 'mediaStorage') return Response.json({ data: [{ mediaUUID: `00000000-0000-4000-8000-${String(++uploads).padStart(12, '0')}` }] });
      return Response.json({ data: [] });
    }));
    const client = await connectAgent(env, await seedAgent(env, { allowUnknownCost: true, budgetUsd: 50 }));
    const started = await client.callTool({ name: 'generate', arguments: { provider: 'runware', modelId, mediaType: 'video', inputMode: 'reference', prompt: SHARED_SCENE.prompt, characters: SHARED_SCENE.cast, idempotencyKey: 'chain-1' } });
    expect(started.isError).toBeFalsy();
    const job = db.prepare('SELECT * FROM account_jobs ORDER BY created_at DESC, rowid DESC LIMIT 1').get() as unknown as JobRow;
    // Stand in for the studio's chained shot: one more staged image after the
    // cast (the frame), and the chain on the cast. Reusing a staged id keeps
    // the fixture small; the Worker reads each id on its own.
    const stored = JSON.parse(job.request_json) as CloudJobRequest;
    const castImages = stored.referenceIds.length;
    const chained: CloudJobRequest = { ...stored, referenceIds: [...stored.referenceIds, stored.referenceIds[0]], cast: { ...stored.cast!, chain: { tier } } };
    const row = { ...job, request_json: JSON.stringify(chained) };
    await adapterFor(env, 'runware').submit(env, row);
    const task = calls.find((entry) => entry.taskType === 'videoInference')! as { inputs: { referenceImages: string[]; frameImages?: string[] } };
    return { task, castImages };
  }

  it('tier 2 sends the frame as frameImages and the cast as referenceImages', async () => {
    const { task, castImages } = await submitted(KLING_FLASH, 'first-frame');
    expect(task.inputs.frameImages).toHaveLength(1);
    expect(task.inputs.referenceImages).toHaveLength(castImages);
    // The cast went by cached media id; the frame is not a character view, so it is sent as is.
    expect(task.inputs.referenceImages.every((image) => /^[0-9a-f-]{36}$/.test(image))).toBe(true);
    expect(task.inputs.frameImages![0]).not.toMatch(/^[0-9a-f-]{36}$/);
  });

  it('tier 1 sends the frame as the next reference after the cast', async () => {
    const { task, castImages } = await submitted(WAN, 'reference');
    expect(task.inputs.frameImages).toBeUndefined();
    expect(task.inputs.referenceImages).toHaveLength(castImages + 1);
    expect(task.inputs.referenceImages.at(-1)).not.toMatch(/^[0-9a-f-]{36}$/);
  });
});
