// cloud/tests/pixverse-v7-p-image-2.test.ts
/**
 * PixVerse V7 (`pixverse:pixverse@7`) and P-Image-2 (`prunaai:p-image@2`) on
 * Runware as background jobs and over MCP. Runware is a mocked fetch; nothing
 * is generated or billed.
 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapter } from './database';
import { LOCAL_SCHEMA } from '../src/schema';
import { saveConnection } from '../src/vault';
import { acceptJob } from '../src/jobs';
import { adapterFor, validateRequest } from '../src/providers';
import type { Env } from '../src/security';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { storeUpload } from '../src/uploads';
import { memoryBucket } from './bucket';
import { agentEnv, connectProvider, seedAgent } from './agent-fixtures';
import { connectAgent, structured } from './mcp-harness';

const PIXVERSE = 'pixverse:pixverse@7';
const P_IMAGE = 'prunaai:p-image@2';

let db: DatabaseSync, env: Env;
const video: CloudJobRequest = {
  provider: 'runware', modelId: PIXVERSE, mediaType: 'video', inputMode: 'text', prompt: 'A bell foundry before dawn',
  values: { size: '1080p · 21:9', durationSeconds: 12, audio: true }, referenceIds: [],
};
const image: CloudJobRequest = {
  provider: 'runware', modelId: P_IMAGE, mediaType: 'image', inputMode: 'text', prompt: 'A pipe organ voicer, cut out',
  values: { resolution: '1.5K', aspectRatio: '3:2', quality: 'cost', background: 'transparent' }, referenceIds: [],
};

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1)");
  // A production origin, so references go to Runware as scoped hosted URLs.
  env = {
    DB: adapter(db), ASSETS: memoryBucket().bucket,
    APP_ORIGIN: 'https://studio.example.test', PUBLIC_WORKER_ORIGIN: 'https://media.example.test',
    CLOUD_GENERATION_PROVIDERS: 'runware,atlas', ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }),
  };
  await saveConnection(env, 'owner', 'runware', { apiKey: 'local-test-secret' });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); db.close(); });

async function stills(count: number) {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) ids.push((await storeUpload(env, 'owner', new Uint8Array([index + 1]), 1, 'image/png')).id);
  return ids;
}

async function submitted(request: CloudJobRequest, token: string) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
  vi.stubGlobal('fetch', fetchMock);
  const job = await acceptJob(env, 'owner', `${token}-submission-token`, request);
  const { handle } = await adapterFor(env, 'runware').submit(env, job);
  const [task] = JSON.parse(fetchMock.mock.calls[0][1].body);
  return { task, handle };
}

describe('PixVerse V7 background jobs', () => {
  it('accepts text, a first frame and references, every tier, whole lengths 3–60, and the audio switch', () => {
    expect(validateRequest(env, video)).toEqual(video);
    for (const size of ['480p · 16:9', '720p · 3:2', '1080p · 2:3', '2K · 9:16']) {
      expect(() => validateRequest(env, { ...video, values: { size, durationSeconds: 60, audio: false } })).not.toThrow();
    }
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 3 } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['frame'], values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: ['a', 'b'], referenceVideoIds: ['v'], referenceAudioIds: ['x'], values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: [], referenceAudioIds: ['x'], values: {} })).not.toThrow();
  });

  it('names what was wrong with a length, a size, a last frame or a clip beside a first frame', () => {
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 2 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 61 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, values: { size: '4K · 16:9' } })).toThrow(/not an output size/);
    expect(() => validateRequest(env, { ...video, values: { quality: 'fast' } })).toThrow(/not a quality/);
    expect(() => validateRequest(env, { ...video, inputMode: 'frames', referenceIds: ['a', 'b'] })).toThrow(/does not offer/);
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['frame', 'frame2'] })).toThrow(/up to 1 input image/);
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['frame'], referenceVideoIds: ['v'] })).toThrow(/does not take reference video or audio/);
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: [], referenceVideoIds: ['1', '2', '3', '4', '5', '6'] })).toThrow(/up to 5 reference videos/);
  });

  it('submits the exact pair, the duration and settings.audio for text-to-video', async () => {
    const { task, handle } = await submitted(video, 'pixverse-v7-text');
    expect(task).toMatchObject({ taskType: 'videoInference', taskUUID: handle!.id, model: PIXVERSE, width: 1920, height: 810, duration: 12, settings: { audio: true }, deliveryMethod: 'async', includeCost: true });
    expect(task.resolution).toBeUndefined();
  });

  it('submits a first frame with the resolution tier and no pair', async () => {
    const { task } = await submitted({ ...video, inputMode: 'image', referenceIds: await stills(1), values: { size: '2K · 1:1', durationSeconds: 8 } }, 'pixverse-v7-frame');
    expect(task).toMatchObject({ resolution: '2K', duration: 8, settings: { audio: false } });
    expect(task.inputs.frameImages).toHaveLength(1);
    expect(task.width).toBeUndefined();
  });

  it('submits tagged reference images with the resolution tier', async () => {
    const { task } = await submitted({ ...video, inputMode: 'reference', referenceIds: await stills(2), prompt: '@Image1 rings @Image2.', values: { size: '720p · 9:16' } }, 'pixverse-v7-refs');
    expect(task.inputs.referenceImages.map((item: { tag: string }) => item.tag)).toEqual(['@Image1', '@Image2']);
    expect(task.inputs.referenceImages.every((item: { image?: unknown }) => typeof item.image === 'string')).toBe(true);
    expect(task).toMatchObject({ resolution: '720p', positivePrompt: '@Image1 rings @Image2 .' });
    expect(task.width).toBeUndefined();
  });
});

describe('P-Image-2 background jobs', () => {
  it('accepts each mode, size, background and image use the agent schema lists', () => {
    expect(validateRequest(env, image)).toEqual(image);
    for (const quality of ['cost', 'speed', 'quality', 'max']) expect(() => validateRequest(env, { ...image, values: { quality, resolution: '0.5K' } })).not.toThrow();
    const refs: CloudJobRequest = { ...image, inputMode: 'image', referenceIds: ['a', 'b'], values: { resolution: '2.5K' } };
    expect(() => validateRequest(env, refs)).not.toThrow();
    expect(() => validateRequest(env, { ...refs, referenceIds: ['a'], values: { referenceUse: 'precise', resolution: '1K' } })).not.toThrow();
    expect(() => validateRequest(env, { ...refs, referenceIds: ['a'], values: { referenceUse: 'style', resolution: '2K', quality: 'speed' } })).not.toThrow();
  });

  it('refuses each combination the vendor refuses, before a job is reserved', () => {
    expect(() => validateRequest(env, { ...image, values: { quality: 'max', background: 'transparent' } })).toThrow(/not Max/);
    expect(() => validateRequest(env, { ...image, values: { resolution: '2.5K' } })).toThrow(/upscale of a reference run/);
    expect(() => validateRequest(env, { ...image, values: { referenceUse: 'style' } })).toThrow(/referenceUse only with images/);
    const refs: CloudJobRequest = { ...image, inputMode: 'image', referenceIds: ['a'], values: {} };
    expect(() => validateRequest(env, { ...refs, values: { resolution: '0.5K' } })).toThrow(/text-to-image size/);
    expect(() => validateRequest(env, { ...refs, values: { referenceUse: 'precise', quality: 'cost' } })).toThrow(/Quality mode only/);
    expect(() => validateRequest(env, { ...refs, referenceIds: ['a', 'b'], values: { referenceUse: 'precise' } })).toThrow(/exactly one image/);
    expect(() => validateRequest(env, { ...refs, values: { referenceUse: 'style', quality: 'max' } })).toThrow(/not Max/);
    expect(() => validateRequest(env, { ...refs, values: { referenceUse: 'mask' } })).toThrow(/not a way P-Image-2 uses an image/);
    expect(() => validateRequest(env, { ...image, prompt: '漢'.repeat(1001) })).toThrow(/non-ASCII/);
    expect(() => validateRequest(env, { ...refs, referenceIds: Array.from({ length: 11 }, (_, i) => `r${i}`) })).toThrow(/up to 10/);
  });

  it('submits text with the pair, settings.mode and a transparent PNG', async () => {
    const { task } = await submitted(image, 'p-image-2-text');
    expect(task).toMatchObject({ taskType: 'imageInference', model: P_IMAGE, width: 1536, height: 1024, outputFormat: 'PNG', settings: { mode: 'cost', background: 'transparent' }, deliveryMethod: 'async' });
    expect(JSON.stringify(task)).not.toMatch(/promptUpsampling/);
  });

  it('submits a precise edit with no size, and a style image with a pair', async () => {
    const precise = await submitted({ ...image, inputMode: 'image', referenceIds: await stills(1), values: { referenceUse: 'precise', resolution: '2K' } }, 'p-image-2-precise');
    expect(precise.task).toMatchObject({ settings: { mode: 'quality', precision: 'high' } });
    expect(precise.task.inputs.referenceImages).toHaveLength(1);
    expect(precise.task.width).toBeUndefined();
    expect(precise.task.resolution).toBeUndefined();
    const style = await submitted({ ...image, inputMode: 'image', referenceIds: await stills(1), values: { referenceUse: 'style', resolution: '1K', aspectRatio: '1:1' } }, 'p-image-2-style');
    expect(style.task).toMatchObject({ width: 1024, height: 1024, settings: { mode: 'quality' } });
    expect(typeof style.task.inputs.styleImage).toBe('string');
    expect(style.task.inputs.referenceImages).toBeUndefined();
  });
});

describe('PixVerse V7 and P-Image-2 over MCP', () => {
  it('lists both with their controls, and P-Image-2 at its sale price while the sale runs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-20T12:00:00Z'));
    try {
      const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'fal,atlas,gemini,runware' });
      connectProvider(agent.db, 'runware');
      const client = await connectAgent(agent.env, await seedAgent(agent.env));
      const all = structured<{ models: { modelId: string; inputModes: string[]; price?: string }[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
      expect(all.models.find(model => model.modelId === PIXVERSE)).toMatchObject({ inputModes: ['text', 'image', 'reference'], price: '$0.035 / s @ 480p · $0.07 720p · $0.14 1080p · $0.26 2K' });
      expect(all.models.find(model => model.modelId === P_IMAGE)?.price).toMatch(/^\$0\.004 \/ image @ quality 1K/);
      type Mode = { mode: string; references: { min: number; max: number }; fields: { key: string; default?: unknown; options?: { value: unknown }[] }[] };
      const detail = structured<{ models: { modes: Mode[] }[] }>(await client.callTool({ name: 'list_models', arguments: { provider: 'runware', modelId: P_IMAGE } }));
      const imageMode = detail.models[0].modes.find(mode => mode.mode === 'image')!;
      expect(imageMode.references).toEqual({ min: 1, max: 10 });
      expect(imageMode.fields.find(field => field.key === 'referenceUse')).toMatchObject({ default: 'reference' });
      expect(imageMode.fields.find(field => field.key === 'quality')?.options?.map(option => option.value)).toEqual(['cost', 'speed', 'quality', 'max']);
    } finally {
      vi.useRealTimers();
    }
  });
});
