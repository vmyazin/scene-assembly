// cloud/tests/qwen-vidu-q4.test.ts
/**
 * The December 30 Runware launches as background jobs and over MCP:
 * Qwen-Image-3.5 (`alibaba:qwen-image@3.5`) and Vidu Q4 Preview
 * (`vidu:q4@preview`). Runware is a mocked fetch; nothing is generated or billed.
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
import { catalogRateFigure } from '../../lib/spend/account';
import { resolveCatalogRate } from '../../lib/spend/resolve';
import { findModel } from '../../lib/providers/catalog';
import { storeUpload } from '../src/uploads';
import { memoryBucket } from './bucket';
import { agentEnv, connectProvider, seedAgent } from './agent-fixtures';
import { connectAgent, structured } from './mcp-harness';

const QWEN = 'alibaba:qwen-image@3.5';
const VIDU = 'vidu:q4@preview';

let db: DatabaseSync, env: Env;
const image: CloudJobRequest = {
  provider: 'runware', modelId: QWEN, mediaType: 'image', inputMode: 'text', prompt: 'A radish bunch cutout for a grocery catalog',
  values: { resolution: '2K', aspectRatio: '1:1', background: 'transparent' }, referenceIds: [],
};
const video: CloudJobRequest = {
  provider: 'runware', modelId: VIDU, mediaType: 'video', inputMode: 'text', prompt: 'A sharpener tests freshly honed shears on silk',
  values: { size: '1080p · 4:3', durationSeconds: 8, audio: true }, referenceIds: [],
};

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1)");
  // A production origin, so references go to the vendor as scoped hosted URLs.
  env = {
    DB: adapter(db), ASSETS: memoryBucket().bucket,
    APP_ORIGIN: 'https://studio.example.test', PUBLIC_WORKER_ORIGIN: 'https://media.example.test',
    CLOUD_GENERATION_PROVIDERS: 'runware', ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }),
  };
  await saveConnection(env, 'owner', 'runware', { apiKey: 'local-test-secret' });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); db.close(); });

async function uploads(count: number, mime = 'image/png') {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) ids.push((await storeUpload(env, 'owner', new Uint8Array([index + 1]), 1, mime)).id);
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

describe('Qwen-Image-3.5 background jobs', () => {
  it('accepts both sizes, both backgrounds, both image uses and up to 10 references', () => {
    expect(validateRequest(env, image)).toEqual(image);
    for (const resolution of ['1K', '2K']) for (const background of ['opaque', 'transparent']) {
      expect(() => validateRequest(env, { ...image, values: { resolution, background } })).not.toThrow();
    }
    const refs = Array.from({ length: 10 }, (_, n) => `r${n}`);
    expect(() => validateRequest(env, { ...image, inputMode: 'image', referenceIds: refs, values: { referenceUse: 'reference', background: 'transparent' } })).not.toThrow();
    expect(() => validateRequest(env, { ...image, inputMode: 'image', referenceIds: ['r'], values: { referenceUse: 'consistent', background: 'opaque', resolution: '1K' } })).not.toThrow();
  });

  it('names what was wrong before a job is reserved', () => {
    expect(() => validateRequest(env, { ...image, inputMode: 'image', referenceIds: ['r'], values: { referenceUse: 'consistent', background: 'transparent' } })).toThrow(/Set Background to Opaque/);
    expect(() => validateRequest(env, { ...image, values: { referenceUse: 'consistent' } })).toThrow(/referenceUse only with images/);
    expect(() => validateRequest(env, { ...image, inputMode: 'image', referenceIds: ['r'], values: { referenceUse: 'precise' } })).toThrow(/not a way/);
    expect(() => validateRequest(env, { ...image, inputMode: 'image', referenceIds: Array.from({ length: 11 }, (_, n) => `r${n}`) })).toThrow(/up to 10/);
    expect(() => validateRequest(env, { ...image, values: { resolution: '4K' } })).toThrow(/not a resolution/);
    expect(() => validateRequest(env, { ...image, values: { background: 'auto' } })).toThrow(/background/);
    expect(() => validateRequest(env, { ...image, values: { quality: 'high' } })).toThrow(/quality/);
    expect(() => validateRequest(env, { ...image, prompt: 'x'.repeat(7501) })).toThrow(/7,500/);
  });

  it('submits text with the 2K pair and a transparent PNG', async () => {
    const { task, handle } = await submitted(image, 'qwen-text');
    expect(task).toMatchObject({ taskType: 'imageInference', taskUUID: handle!.id, model: QWEN, width: 2048, height: 2048, outputFormat: 'PNG', settings: { background: 'transparent' }, deliveryMethod: 'async' });
    expect(task.inputs).toBeUndefined();
  });

  it('submits a consistent edit with hosted reference images and the pair', async () => {
    const { task } = await submitted({ ...image, inputMode: 'image', referenceIds: await uploads(2), values: { resolution: '1K', aspectRatio: '4:3', background: 'opaque', referenceUse: 'consistent' } }, 'qwen-edit');
    expect(task).toMatchObject({ width: 1152, height: 864, settings: { background: 'opaque', consistentEdit: true } });
    expect(task.inputs.referenceImages).toHaveLength(2);
    expect(task.inputs.referenceImages[0]).toMatch(/^https:\/\/media\.example\.test\//);
    expect(task.inputs.seedImage).toBeUndefined();
  });

  it('prices the job as the workspace does: tier by size, plus every input image', () => {
    const model = findModel('runware', QWEN);
    const edit = { ...image, inputMode: 'image' as const, referenceIds: ['a', 'b', 'c'], values: { resolution: '2K', referenceUse: 'reference' } };
    expect(catalogRateFigure(edit, 1).costUsd).toBeCloseTo(0.048, 10);
    expect(resolveCatalogRate(model, undefined, 1, { inputMode: 'image', inputImages: 3, size: '2K' }).costUsd).toBeCloseTo(0.048, 10);
    expect(catalogRateFigure({ ...image, values: { resolution: '1K' } }, 1).costUsd).toBeCloseTo(0.012, 10);
    expect(catalogRateFigure({ ...image, inputMode: 'image', referenceIds: ['a'], values: { resolution: '1K', referenceUse: 'consistent' } }, 1).costUsd).toBeCloseTo(0.02, 10);
  });
});

describe('Vidu Q4 Preview background jobs', () => {
  it('accepts every mode within its own length range, every tier and the audio switch', () => {
    expect(validateRequest(env, video)).toEqual(video);
    for (const size of ['540p · 16:9', '720p · 9:16', '2K · 1:1', '4K · 3:4']) expect(() => validateRequest(env, { ...video, values: { size, durationSeconds: 4, audio: false } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 15 } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['frame'], values: { durationSeconds: 3 } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['frame'], values: { durationSeconds: 16 } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'frames', referenceIds: ['a', 'b'], values: { durationSeconds: 15 } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: ['a', 'b'], referenceAudioIds: ['x', 'y'], values: { durationSeconds: 16 } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: Array.from({ length: 14 }, (_, n) => `r${n}`), values: { durationSeconds: 3 } })).not.toThrow();
  });

  it('names what was wrong with a length, a size, voices or a mode', () => {
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 3 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 16 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, inputMode: 'frames', referenceIds: ['a', 'b'], values: { durationSeconds: 3 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['f'], values: { durationSeconds: 17 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, values: { size: '480p · 16:9' } })).toThrow(/not an output size/);
    expect(() => validateRequest(env, { ...video, values: { size: '720p · 21:9' } })).toThrow(/not an output size/);
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: ['a'], referenceAudioIds: ['x', 'y'], values: {} })).toThrow(/2 voice clips need 2 reference images/);
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: [], referenceAudioIds: ['x'], values: {} })).toThrow(/reference image/);
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: ['a', 'b', 'c', 'd'], referenceAudioIds: ['w', 'x', 'y', 'z'], values: {} })).toThrow(/up to 3 reference audio/);
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: ['a'], referenceVideoIds: ['v'], values: {} })).toThrow(/reference video/);
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['f'], referenceAudioIds: ['x'], values: {} })).toThrow(/does not take reference video or audio/);
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: Array.from({ length: 15 }, (_, n) => `r${n}`), values: {} })).toThrow(/up to 14/);
    expect(() => validateRequest(env, { ...video, inputMode: 'edit', sourceVideoId: 'src', values: {} })).toThrow(/does not offer edit video/);
    expect(() => validateRequest(env, { ...video, values: { draft: true } })).toThrow(/draft/);
    expect(() => validateRequest(env, { ...video, values: { quality: 'high' } })).toThrow(/quality/);
  });

  it('submits the exact text pair, the duration and settings.audio for text-to-video', async () => {
    const { task, handle } = await submitted(video, 'vidu-text');
    expect(task).toMatchObject({ taskType: 'videoInference', taskUUID: handle!.id, model: VIDU, width: 1662, height: 1248, duration: 8, settings: { audio: true }, deliveryMethod: 'async', includeCost: true });
    expect(task.resolution).toBeUndefined();
  });

  it('submits a first and last frame with the tier as the enum spells it, and no pair', async () => {
    const { task } = await submitted({ ...video, inputMode: 'frames', referenceIds: await uploads(2), values: { size: '4K · 16:9', durationSeconds: 15 } }, 'vidu-frames');
    expect(task).toMatchObject({ model: VIDU, resolution: '4K', duration: 15, settings: { audio: false } });
    expect(task.inputs.frameImages).toHaveLength(2);
    expect(task.width).toBeUndefined();
  });

  it('submits tagged references with the reference pair and the voices as hosted URLs, in order', async () => {
    const images = await uploads(2);
    const voices = await uploads(1, 'audio/mpeg');
    const { task } = await submitted({ ...video, inputMode: 'reference', referenceIds: images, referenceAudioIds: voices, prompt: '@Image1 hands @Image2 a cassette', values: { size: '540p · 16:9', durationSeconds: 3, audio: true } }, 'vidu-refs');
    expect(task).toMatchObject({ width: 960, height: 528, duration: 3, positivePrompt: '@Image1 hands @Image2 a cassette', settings: { audio: true } });
    expect(task.inputs.referenceImages.map((entry: { tag: string }) => entry.tag)).toEqual(['@Image1', '@Image2']);
    expect(task.inputs.referenceImages[0].image).toMatch(/^https:\/\/media\.example\.test\//);
    expect(task.inputs.referenceAudios).toHaveLength(1);
    expect(typeof task.inputs.referenceAudios[0]).toBe('string');
    expect(task.inputs.frameImages).toBeUndefined();
  });

  it('prices per requested second by tier, as the workspace does', () => {
    const model = findModel('runware', VIDU);
    expect(catalogRateFigure(video, 1).costUsd).toBeCloseTo(0.64, 10);
    expect(resolveCatalogRate(model, 8, 1, { size: '1080p · 4:3', inputMode: 'text', audio: true }).costUsd).toBeCloseTo(0.64, 10);
    expect(catalogRateFigure({ ...video, values: { size: '540p · 16:9', durationSeconds: 10 } }, 1).costUsd).toBeCloseTo(0.45, 10);
    expect(catalogRateFigure({ ...video, inputMode: 'image', referenceIds: ['f'], values: { size: '4K · 1:1', durationSeconds: 16 } }, 1).costUsd).toBeCloseTo(5.12, 10);
    expect(catalogRateFigure({ ...video, inputMode: 'reference', referenceIds: ['a', 'b'], referenceAudioIds: ['v'], values: { size: '1080p · 9:16', durationSeconds: 5 } }, 1).costUsd).toBeCloseTo(0.4, 10);
  });
});

describe('Qwen-Image-3.5 and Vidu Q4 Preview over MCP', () => {
  it('lists each with its list price, modes and controls', async () => {
    const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'runware' });
    connectProvider(agent.db, 'runware');
    const client = await connectAgent(agent.env, await seedAgent(agent.env));
    const all = structured<{ models: { provider: string; modelId: string; inputModes: string[]; price?: string }[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
    const find = (modelId: string) => all.models.find(model => model.provider === 'runware' && model.modelId === modelId);
    expect(find(QWEN)).toMatchObject({ inputModes: ['text', 'image'], price: '$0.012 / image @ 1K · $0.024 @ 2K · +$0.008 per input image' });
    expect(find(VIDU)).toMatchObject({ inputModes: ['text', 'image', 'frames', 'reference'], price: '$0.045 / s @ 540p · $0.08 720p · $0.08 1080p · $0.16 2K · $0.32 4K' });
    type Mode = { mode: string; references: { min: number; max: number }; clips?: Record<string, unknown>; fields: { key: string; min?: number; max?: number; default?: unknown; options?: { value: unknown }[] }[] };
    const qwen = structured<{ models: { modes: Mode[] }[] }>(await client.callTool({ name: 'list_models', arguments: { provider: 'runware', modelId: QWEN } }));
    const edit = qwen.models[0].modes.find(mode => mode.mode === 'image')!;
    expect(edit.references).toEqual({ min: 1, max: 10 });
    expect(edit.fields.find(field => field.key === 'referenceUse')?.options?.map(option => option.value)).toEqual(['reference', 'consistent']);
    const vidu = structured<{ models: { modes: Mode[] }[] }>(await client.callTool({ name: 'list_models', arguments: { provider: 'runware', modelId: VIDU } }));
    const text = vidu.models[0].modes.find(mode => mode.mode === 'text')!;
    const reference = vidu.models[0].modes.find(mode => mode.mode === 'reference')!;
    expect(text.fields.find(field => field.key === 'durationSeconds')).toMatchObject({ min: 4, max: 15 });
    expect(reference.fields.find(field => field.key === 'durationSeconds')).toMatchObject({ min: 3, max: 16 });
    expect(reference.clips).toMatchObject({ audio: { max: 3 }, voicesForImages: true });
  });
});
