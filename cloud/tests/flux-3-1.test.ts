// cloud/tests/ideogram-4-6.test.ts
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapter } from './database';
import { LOCAL_SCHEMA } from '../src/schema';
import { saveConnection } from '../src/vault';
import { acceptJob } from '../src/jobs';
import { adapterFor, validateRequest } from '../src/providers';
import type { Env } from '../src/security';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { agentEnv, connectProvider, seedAgent } from './agent-fixtures';
import { connectAgent, structured } from './mcp-harness';

const FLUX = 'bfl:flux@3.1-image';
const WAN_FLASH = 'alibaba:wan@2.6-flash';

let db: DatabaseSync, env: Env;
const text: CloudJobRequest = { provider: 'runware', modelId: FLUX, mediaType: 'image', inputMode: 'text', prompt: 'A bell foundry at dawn', values: { aspectRatio: '16:9', resolution: '2K', quality: 'fast' }, referenceIds: [] };

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1)");
  env = { DB: adapter(db), APP_ORIGIN: 'http://localhost:3097', CLOUD_GENERATION_PROVIDERS: 'runware,atlas', ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }) };
  await saveConnection(env, 'owner', 'runware', { apiKey: 'local-test-secret' });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); db.close(); });

describe('FLUX 3.1 Image background jobs', () => {
  it('accepts every published tier, both modes, and up to ten references', () => {
    expect(validateRequest(env, text)).toEqual(text);
    for (const resolution of ['1K', '1.5K', '2K', '2.5K', '3.5K', '4K']) {
      for (const quality of ['fast', 'quality']) expect(() => validateRequest(env, { ...text, values: { aspectRatio: '1:1', resolution, quality } })).not.toThrow();
    }
    expect(() => validateRequest(env, { ...text, values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...text, inputMode: 'image', referenceIds: Array.from({ length: 10 }, (_, i) => `r${i}`) })).not.toThrow();
  });

  it('names what was wrong with a tier, a mode or a count it does not publish', () => {
    expect(() => validateRequest(env, { ...text, values: { resolution: '8K' } })).toThrow(/"8K" is not a resolution FLUX 3\.1 Image publishes/);
    expect(() => validateRequest(env, { ...text, values: { quality: 'medium' } })).toThrow(/"medium" is not a quality FLUX 3\.1 Image publishes/);
    expect(() => validateRequest(env, { ...text, inputMode: 'image', referenceIds: Array.from({ length: 11 }, (_, i) => `r${i}`) })).toThrow(/up to 10 input images/);
  });

  it('submits width, height and settings.mode for text-to-image', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const job = await acceptJob(env, 'owner', 'flux-31-cloud-token', text);
    const { handle } = await adapterFor(env, 'runware').submit(env, job);
    const [task] = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(task).toMatchObject({ taskType: 'imageInference', taskUUID: handle!.id, model: FLUX, width: 2720, height: 1536, settings: { mode: 'fast' }, deliveryMethod: 'async', includeCost: true });
    expect(task.resolution).toBeUndefined();
    expect(JSON.stringify(task)).not.toMatch(/"quality"/);
  });
});

describe('Wan 2.6 Flash retirement over MCP', () => {
  it('tells an agent the removal instant and the replacement', async () => {
    const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'fal,atlas,gemini,runware' });
    connectProvider(agent.db, 'runware');
    const client = await connectAgent(agent.env, await seedAgent(agent.env));
    const all = structured<{ models: { modelId: string; retiresAt?: string; replacedBy?: string; deprecated?: boolean }[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
    expect(all.models.find(model => model.modelId === WAN_FLASH)).toMatchObject({ retiresAt: '2027-02-28T16:00:00.000Z', replacedBy: 'alibaba:wan@3.0' });
    expect(all.models.find(model => model.modelId === WAN_FLASH)?.deprecated).toBeUndefined();
    expect(all.models.find(model => model.modelId === FLUX)?.retiresAt).toBeUndefined();
  });
});
