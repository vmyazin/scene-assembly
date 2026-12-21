// cloud/tests/dec-21-models.test.ts
/**
 * The December 21 launches as background jobs and over MCP: Seedance 2.6 and
 * 2.6 Flash and Muse Image 2 on Runware, TBC Mischief 2 and Mischief 1 on
 * fal. Runware and fal are mocked fetches; nothing is generated or billed.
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
import { publicMedia, reserveUpload, storeUpload } from '../src/uploads';
import { memoryBucket } from './bucket';
import { agentEnv, connectProvider, seedAgent } from './agent-fixtures';
import { connectAgent, structured } from './mcp-harness';

const SEEDANCE = 'bytedance:seedance@2.6';
const FLASH = 'bytedance:seedance@2.6-flash';
const MUSE = 'meta:muse@image-2';

let db: DatabaseSync, env: Env;
const video: CloudJobRequest = {
  provider: 'runware', modelId: SEEDANCE, mediaType: 'video', inputMode: 'text', prompt: 'A kingfisher diving for a minnow',
  values: { size: '4K · 16:9', durationSeconds: 12, audio: true }, referenceIds: [],
};
const image: CloudJobRequest = {
  provider: 'runware', modelId: MUSE, mediaType: 'image', inputMode: 'text', prompt: 'A fog-signal concert poster',
  values: { resolution: '2K', aspectRatio: '3:2', quality: 'low' }, referenceIds: [],
};
const mischief: CloudJobRequest = {
  provider: 'fal', modelId: 'mischief-2', mediaType: 'video', inputMode: 'text', prompt: 'A lighthouse keeper sings to the fog',
  values: { duration: 10, aspect_ratio: '9:16', audio: false, prompt_processing: 'original' }, referenceIds: [],
};

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1)");
  // A production origin, so references go to the vendor as scoped hosted URLs.
  env = {
    DB: adapter(db), ASSETS: memoryBucket().bucket,
    APP_ORIGIN: 'https://studio.example.test', PUBLIC_WORKER_ORIGIN: 'https://media.example.test',
    CLOUD_GENERATION_PROVIDERS: 'runware,fal', ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }),
  };
  await saveConnection(env, 'owner', 'runware', { apiKey: 'local-test-secret' });
  await saveConnection(env, 'owner', 'fal', { apiKey: 'fal-test-secret' });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); db.close(); });

async function stills(count: number) {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) ids.push((await storeUpload(env, 'owner', new Uint8Array([index + 1]), 1, 'image/png')).id);
  return ids;
}

async function sourceVideo() {
  const upload = await reserveUpload(env, 'owner', 3, 'video/mp4');
  const response = await publicMedia(new Request(upload.url, { method: 'PUT', headers: { Origin: env.APP_ORIGIN, 'Content-Type': 'video/mp4' }, body: new Uint8Array([1, 2, 3]) }), env);
  expect(response?.status).toBe(200);
  return upload.id;
}

async function submitted(request: CloudJobRequest, token: string) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
  vi.stubGlobal('fetch', fetchMock);
  const job = await acceptJob(env, 'owner', `${token}-submission-token`, request);
  const { handle } = await adapterFor(env, 'runware').submit(env, job);
  const [task] = JSON.parse(fetchMock.mock.calls[0][1].body);
  return { task, handle };
}

/** The fal queue body, however the client hands it to fetch. */
async function falBody(call: unknown[]): Promise<{ url: string; body: Record<string, unknown> }> {
  const [input, init] = call as [RequestInfo | URL, RequestInit | undefined];
  if (input instanceof Request) return { url: input.url, body: JSON.parse(await input.text()) };
  return { url: String(input), body: JSON.parse(String(init?.body)) };
}

async function falSubmitted(request: CloudJobRequest, token: string) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ request_id: 'fal-request-1', status: 'IN_QUEUE' }));
  vi.stubGlobal('fetch', fetchMock);
  const job = await acceptJob(env, 'owner', `${token}-submission-token`, request);
  const { handle } = await adapterFor(env, 'fal').submit(env, job);
  return { handle, ...(await falBody(fetchMock.mock.calls[0])) };
}

describe('Seedance 2.6 background jobs', () => {
  it('accepts every mode, each model’s tiers, whole lengths 4–30 and the audio switch', () => {
    expect(validateRequest(env, video)).toEqual(video);
    for (const size of ['720p · 16:9', '1080p · 21:9', '4K · 3:4']) expect(() => validateRequest(env, { ...video, values: { size, durationSeconds: 30, audio: false } })).not.toThrow();
    for (const size of ['720p · 9:16', '1080p · 1:1']) expect(() => validateRequest(env, { ...video, modelId: FLASH, values: { size, durationSeconds: 4 } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['frame'], values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'frames', referenceIds: ['a', 'b'], values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: ['a', 'b'], referenceVideoIds: ['v'], referenceAudioIds: ['x'], values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...video, modelId: FLASH, inputMode: 'reference', referenceIds: [], referenceAudioIds: ['x'], values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'edit', sourceVideoId: 'src', values: { size: '4K' } })).not.toThrow();
    expect(() => validateRequest(env, { ...video, modelId: FLASH, inputMode: 'edit', sourceVideoId: 'src', values: { size: '1080p' } })).not.toThrow();
  });

  it('names what was wrong with a length, a size, a draft, a short prompt or too many clips', () => {
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 3 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, values: { durationSeconds: 31 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...video, modelId: FLASH, values: { size: '4K · 16:9' } })).toThrow(/not an output size/);
    expect(() => validateRequest(env, { ...video, values: { size: '480p · 16:9' } })).toThrow(/not an output size/);
    expect(() => validateRequest(env, { ...video, values: { size: '480p · 16:9', draft: true } })).toThrow();
    expect(() => validateRequest(env, { ...video, prompt: 'x' })).toThrow(/at least 2 characters/);
    expect(() => validateRequest(env, { ...video, inputMode: 'image', referenceIds: ['frame'], referenceVideoIds: ['v'] })).toThrow(/does not take reference video or audio/);
    expect(() => validateRequest(env, { ...video, modelId: FLASH, inputMode: 'reference', referenceIds: [], referenceVideoIds: ['1', '2', '3', '4', '5', '6'] })).toThrow(/up to 5 reference videos/);
    expect(() => validateRequest(env, { ...video, inputMode: 'reference', referenceIds: [], referenceAudioIds: Array.from({ length: 11 }, (_, n) => `a${n}`) })).toThrow(/reference audio/);
    expect(() => validateRequest(env, { ...video, modelId: FLASH, inputMode: 'edit', sourceVideoId: 'src', values: { size: '4K' } })).toThrow();
    expect(() => validateRequest(env, { ...video, inputMode: 'edit', sourceVideoId: 'src', values: { size: '480p' } })).toThrow();
  });

  it('submits the exact pair, the duration and settings.audio for text-to-video', async () => {
    const { task, handle } = await submitted(video, 'seedance-26-text');
    expect(task).toMatchObject({ taskType: 'videoInference', taskUUID: handle!.id, model: SEEDANCE, width: 3840, height: 2160, duration: 12, settings: { audio: true }, deliveryMethod: 'async', includeCost: true });
    expect(task.resolution).toBeUndefined();
  });

  it('submits a first and last frame with the resolution tier and no pair', async () => {
    const { task } = await submitted({ ...video, modelId: FLASH, inputMode: 'frames', referenceIds: await stills(2), values: { size: '1080p · 9:16', durationSeconds: 8 } }, 'seedance-26-frames');
    expect(task).toMatchObject({ model: FLASH, resolution: '1080p', duration: 8, settings: { audio: false } });
    expect(task.inputs.frameImages).toHaveLength(2);
    expect(task.width).toBeUndefined();
  });

  it('submits reference images with the pair and the prompt’s tags', async () => {
    const { task } = await submitted({ ...video, inputMode: 'reference', referenceIds: await stills(2), prompt: '@Image1 hands @Image2 a teapot', values: { size: '720p · 4:3', durationSeconds: 6 } }, 'seedance-26-refs');
    expect(task).toMatchObject({ width: 1112, height: 834, duration: 6, positivePrompt: '@Image1 hands @Image2 a teapot' });
    expect(task.inputs.referenceImages).toHaveLength(2);
    expect(task.inputs.frameImages).toBeUndefined();
  });

  it('submits an edit with operation edit, duration auto and the 4K tier', async () => {
    const source = await sourceVideo();
    const { task } = await submitted({ ...video, inputMode: 'edit', sourceVideoId: source, prompt: 'Restyle @Video1 as clay', values: { size: '4K' } }, 'seedance-26-edit');
    expect(task).toMatchObject({ model: SEEDANCE, settings: { operation: 'edit' }, duration: 'auto', resolution: '4k', inputs: { video: expect.stringContaining('/media/') } });
    expect(task.width).toBeUndefined();
  });
});

describe('Muse Image 2 background jobs', () => {
  it('accepts both sizes, both thinking levels and up to 10 references, and refuses the rest', () => {
    expect(validateRequest(env, image)).toEqual(image);
    for (const quality of ['low', 'high']) for (const resolution of ['1K', '2K']) expect(() => validateRequest(env, { ...image, values: { quality, resolution } })).not.toThrow();
    expect(() => validateRequest(env, { ...image, inputMode: 'image', referenceIds: Array.from({ length: 10 }, (_, n) => `r${n}`) })).not.toThrow();
    expect(() => validateRequest(env, { ...image, inputMode: 'image', referenceIds: Array.from({ length: 11 }, (_, n) => `r${n}`) })).toThrow(/up to 10/);
    expect(() => validateRequest(env, { ...image, values: { quality: 'medium' } })).toThrow(/quality/);
    expect(() => validateRequest(env, { ...image, values: { resolution: '4K' } })).toThrow();
    expect(() => validateRequest(env, { ...image, values: { background: 'transparent' } })).toThrow();
  });

  it('submits text with the pair and settings.thinkingLevel', async () => {
    const { task } = await submitted(image, 'muse-text');
    expect(task).toMatchObject({ taskType: 'imageInference', model: MUSE, width: 2496, height: 1664, settings: { thinkingLevel: 'low' }, deliveryMethod: 'async' });
    expect(task.inputs).toBeUndefined();
  });

  it('submits references as inputs.referenceImages at the vendor default thinking level', async () => {
    const { task } = await submitted({ ...image, inputMode: 'image', referenceIds: await stills(3), values: { resolution: '1K', aspectRatio: '1:1' } }, 'muse-refs');
    expect(task).toMatchObject({ width: 1024, height: 1024, settings: { thinkingLevel: 'high' } });
    expect(task.inputs.referenceImages).toHaveLength(3);
    expect(task.inputs.seedImage).toBeUndefined();
  });
});

describe('TBC Mischief background jobs on fal', () => {
  it('accepts Mischief 2 text, image and frames and Mischief 1 image, and refuses what fal refuses', () => {
    expect(validateRequest(env, mischief)).toEqual(mischief);
    expect(() => validateRequest(env, { ...mischief, inputMode: 'image', referenceIds: ['a'], values: { image_transform: 'resize' } })).not.toThrow();
    expect(() => validateRequest(env, { ...mischief, inputMode: 'frames', referenceIds: ['a', 'b'], values: { duration: 15 } })).not.toThrow();
    const m1: CloudJobRequest = { ...mischief, modelId: 'mischief-1', inputMode: 'image', referenceIds: ['a'], values: { duration: 3, resolution: '480p' } };
    expect(() => validateRequest(env, m1)).not.toThrow();
    expect(() => validateRequest(env, { ...mischief, values: { duration: 8 } })).toThrow();
    expect(() => validateRequest(env, { ...mischief, values: { aspect_ratio: '1:1' } })).toThrow();
    expect(() => validateRequest(env, { ...mischief, prompt: 'x'.repeat(2001) })).toThrow();
    expect(() => validateRequest(env, { ...mischief, inputMode: 'frames', referenceIds: ['a'] })).toThrow();
    expect(() => validateRequest(env, { ...m1, inputMode: 'text', referenceIds: [] })).toThrow();
    expect(() => validateRequest(env, { ...m1, values: { duration: 5, resolution: '1080p' } })).toThrow();
    expect(() => validateRequest(env, { ...mischief, inputMode: 'reference', referenceIds: ['a'] })).toThrow();
  });

  it('submits Mischief 2 text-to-video to the image-to-video endpoint with no image_url', async () => {
    const { handle, url, body } = await falSubmitted(mischief, 'mischief-2-text');
    expect(handle?.id).toBe('fal-request-1');
    expect(url).toContain('tbc/mischief/mischief-2/image-to-video');
    expect(body).toEqual({ prompt: 'A lighthouse keeper sings to the fog', duration: 10, aspect_ratio: '9:16', audio: false, prompt_processing: 'original' });
  });

  it('submits Mischief 1 with the image, the length and the resolution', async () => {
    const { url, body } = await falSubmitted({ ...mischief, modelId: 'mischief-1', inputMode: 'image', referenceIds: await stills(1), values: { duration: 3, resolution: '480p' } }, 'mischief-1-image');
    expect(url).toContain('tbc/mischief/mischief-1/image-to-video');
    expect(body).toMatchObject({ prompt: 'A lighthouse keeper sings to the fog', duration: 3, resolution: '480p', image_transform: 'center_crop', prompt_processing: 'enhanced' });
    expect(typeof body.image_url).toBe('string');
    expect(body).not.toHaveProperty('audio');
  });
});

describe('The December 21 models over MCP', () => {
  it('lists each with its list price and modes', async () => {
    const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'fal,atlas,gemini,runware' });
    connectProvider(agent.db, 'runware');
    connectProvider(agent.db, 'fal');
    const client = await connectAgent(agent.env, await seedAgent(agent.env));
    const all = structured<{ models: { provider: string; modelId: string; inputModes: string[]; price?: string }[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
    const find = (provider: string, modelId: string) => all.models.find(model => model.provider === provider && model.modelId === modelId);
    expect(find('runware', SEEDANCE)).toMatchObject({ inputModes: ['text', 'image', 'frames', 'reference', 'edit'], price: '$0.25483 / s @ 720p · $0.62726 @ 1080p · $1.0193 @ 4K' });
    expect(find('runware', FLASH)).toMatchObject({ inputModes: ['text', 'image', 'frames', 'reference', 'edit'], price: '$0.10237 / s @ 720p · $0.20582 @ 1080p' });
    expect(find('runware', MUSE)).toMatchObject({ inputModes: ['text', 'image'], price: '$0.01 / image' });
    expect(find('fal', 'mischief-2')?.inputModes).toEqual(['text', 'image', 'frames']);
    expect(find('fal', 'mischief-1')?.inputModes).toEqual(['image']);
    type Mode = { mode: string; references: { min: number; max: number }; fields: { key: string; default?: unknown; options?: { value: unknown }[] }[] };
    const detail = structured<{ models: { modes: Mode[] }[] }>(await client.callTool({ name: 'list_models', arguments: { provider: 'runware', modelId: MUSE } }));
    const imageMode = detail.models[0].modes.find(mode => mode.mode === 'image')!;
    expect(imageMode.references).toEqual({ min: 1, max: 10 });
    expect(imageMode.fields.find(field => field.key === 'quality')?.options?.map(option => option.value)).toEqual(['low', 'high']);
  });
});
