// Nano Banana 3 background jobs: the Worker validators and the submitted bodies
// for Gemini, fal, Kie, Runware and Comet. fetch is stubbed; nothing leaves.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapter } from './database';
import { memoryBucket } from './bucket';
import { LOCAL_SCHEMA } from '../src/schema';
import { saveConnection } from '../src/vault';
import { acceptJob } from '../src/jobs';
import { adapterFor, CLOUD_PROVIDERS, validateRequest } from '../src/providers';
import { AGGREGATOR_IMAGE_CAP } from '../src/provider-adapters/aggregators';
import type { Env } from '../src/security';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { estimateCloudJob } from '../../lib/spend/estimate';
import { buildFalInput, resolveFalVariant } from '../../lib/fal/catalog';

let db: DatabaseSync, env: Env;
const refs = (count: number) => Array.from({ length: count }, (_, index) => `r${index}`);
const runware: CloudJobRequest = { provider: 'runware', modelId: 'google:gemini-nano-banana@3', mediaType: 'image', inputMode: 'text', prompt: 'A banana observatory', values: { aspectRatio: '16:9', resolution: '8K', background: 'transparent' }, referenceIds: [] };
const comet: CloudJobRequest = { provider: 'comet', modelId: 'gemini-nano-banana-3', mediaType: 'image', inputMode: 'text', prompt: 'A banana observatory', values: { aspectRatio: '3:2', resolution: '8K' }, referenceIds: [] };
const gemini: CloudJobRequest = { provider: 'gemini', modelId: 'gemini-nano-banana-3', mediaType: 'image', inputMode: 'text', prompt: 'A banana observatory', values: { aspectRatio: '16:9', imageSize: '8K', useGoogleSearch: true }, referenceIds: [] };

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1)");
  env = { DB: adapter(db), ASSETS: memoryBucket().bucket, APP_ORIGIN: 'https://sceneassembly.example', CLOUD_GENERATION_PROVIDERS: CLOUD_PROVIDERS.join(','), ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }) };
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); db.close(); });

describe('Nano Banana 3 background validation', () => {
  it('accepts 8K on Gemini, and still refuses it on 2.1', () => {
    expect(validateRequest(env, gemini)).toEqual(gemini);
    expect(() => validateRequest(env, { ...gemini, inputMode: 'image', referenceIds: refs(14) })).not.toThrow();
    expect(() => validateRequest(env, { ...gemini, modelId: 'gemini-nano-banana-2.1' })).toThrow();
  });

  it('accepts 8K, every published option and 14 references on fal and Kie, and no seed', () => {
    const fal: CloudJobRequest = { provider: 'fal', modelId: 'nano-banana-3', mediaType: 'image', inputMode: 'image', prompt: 'x', values: { resolution: '8K', background: 'transparent', thinking_level: 'high' }, referenceIds: refs(14) };
    expect(() => validateRequest(env, fal)).not.toThrow();
    // An unknown key is never forwarded: the body is built from catalog fields only.
    expect(buildFalInput(resolveFalVariant('nano-banana-3', 'image', 'image'), { prompt: 'x', uploadUrls: ['https://v3.fal.media/a.png'], values: { seed: 7 } })).not.toHaveProperty('seed');
    expect(() => validateRequest(env, { ...fal, modelId: 'nano-banana-2.1', values: { resolution: '8K' } })).toThrow();
    const kie: CloudJobRequest = { provider: 'kie', modelId: 'nano-banana-3', mediaType: 'image', inputMode: 'image', prompt: 'x', values: { resolution: '8K', aspect_ratio: '8:1', background: 'opaque' }, referenceIds: refs(14) };
    expect(() => validateRequest(env, kie)).not.toThrow();
    expect(() => validateRequest(env, { ...kie, referenceIds: refs(15) })).toThrow();
  });

  it('accepts Runware NB3 at 8K with a background and 14 references, and names a 15th', () => {
    expect(validateRequest(env, runware)).toEqual(runware);
    expect(() => validateRequest(env, { ...runware, inputMode: 'image', referenceIds: refs(14) })).not.toThrow();
    expect(() => validateRequest(env, { ...runware, inputMode: 'image', referenceIds: refs(15) })).toThrow(/up to 14 input images/);
    expect(() => validateRequest(env, { ...runware, values: { resolution: '16K' } })).toThrow(/"16K" is not a resolution Nano Banana 3 publishes/);
    expect(() => validateRequest(env, { ...runware, values: { seed: 1 } })).toThrow(/"seed" is not a setting/);
    // FLUX 3.1 keeps its own ten.
    expect(() => validateRequest(env, { ...runware, modelId: 'bfl:flux@3.1-image', inputMode: 'image', values: {}, referenceIds: refs(11) })).toThrow(/up to 10 input images/);
    // A model with no backgrounds still refuses one.
    expect(() => validateRequest(env, { ...runware, modelId: 'runware:z-image@turbo', values: { background: 'transparent' } })).toThrow();
  });

  it('accepts Comet NB3 at 8K with 14 references, and keeps the other Comet images at one', () => {
    expect(validateRequest(env, comet)).toEqual(comet);
    expect(() => validateRequest(env, { ...comet, inputMode: 'image', referenceIds: refs(14) })).not.toThrow();
    expect(() => validateRequest(env, { ...comet, inputMode: 'image', referenceIds: refs(15) })).toThrow();
    expect(() => validateRequest(env, { ...comet, values: { resolution: '16K' } })).toThrow(/"16K" is not a resolution/);
    expect(() => validateRequest(env, { ...comet, values: { background: 'transparent' } })).toThrow();
    expect(() => validateRequest(env, { ...comet, modelId: 'qwen-image', values: { resolution: '1K' } })).toThrow();
    expect(AGGREGATOR_IMAGE_CAP).toEqual({ piapi: 14, atlas: 16, runware: 14, comet: 14 });
  });

  it('prices Comet NB3 from its tier and leaves Runware to the reported cost', () => {
    expect(estimateCloudJob(comet).costUsd).toBeCloseTo(0.27216, 10);
    expect(estimateCloudJob({ ...comet, values: { resolution: '2K' } }).costUsd).toBeCloseTo(0.04032, 10);
    expect(estimateCloudJob(runware).costUsd).toBeNull();
    expect(estimateCloudJob(gemini).costUsd).toBeCloseTo(0.3402, 8);
  });
});

describe('Nano Banana 3 background submissions', () => {
  it('sends Runware the 8K pair and a transparent PNG', async () => {
    await saveConnection(env, 'owner', 'runware', { apiKey: 'rw-secret' });
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const job = await acceptJob(env, 'owner', 'nb3-runware-cloud-token', runware);
    const { handle } = await adapterFor(env, 'runware').submit(env, job);
    const [task] = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(task).toMatchObject({ taskType: 'imageInference', taskUUID: handle!.id, model: 'google:gemini-nano-banana@3', width: 10880, height: 6120, settings: { background: 'transparent' }, outputFormat: 'PNG', deliveryMethod: 'async' });
    expect(task).not.toHaveProperty('resolution');
    expect(task).not.toHaveProperty('seed');
  });

  it('runs Comet NB3 on the Gemini route synchronously and stages the final image', async () => {
    await saveConnection(env, 'owner', 'comet', { apiKey: 'comet-secret' });
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ candidates: [{ content: { parts: [
      { inlineData: { mimeType: 'image/png', data: 'AAAA' }, thought: true },
      { inlineData: { mimeType: 'image/jpeg', data: 'AQID' } },
    ] } }] }));
    vi.stubGlobal('fetch', fetchMock);
    const job = await acceptJob(env, 'owner', 'nb3-comet-cloud-token', comet);
    const provider = adapterFor(env, 'comet');
    const result = await provider.submit(env, job);
    expect(result.result?.sources[0]).toMatchObject({ mimeType: 'image/jpeg', objectKey: `accounts/owner/jobs/${job.id}/0` });
    expect(await provider.recover!(env, job)).toEqual(result.result);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.cometapi.com/v1beta/models/gemini-nano-banana-3:generateContent');
    expect(init.headers).toMatchObject({ 'x-goog-api-key': 'comet-secret' });
    const body = JSON.parse(String(init.body));
    expect(body.generationConfig).toEqual({ responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '3:2', imageSize: '8K' } });
    expect(JSON.stringify(body)).not.toMatch(/temperature|topP|topK|seed/);
  });
});
