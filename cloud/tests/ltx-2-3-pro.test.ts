// cloud/tests/ltx-2-3-pro.test.ts
/**
 * LTX-2.3 Pro (`lightricks:ltx@2.3-pro`) as a background job and over MCP.
 * Runware is a mocked fetch; nothing is generated or billed. Stored inputs are
 * stood in for by `inputUrls`, so an audio-track job can be submitted without
 * a real upload.
 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapter } from './database';
import { LOCAL_SCHEMA } from '../src/schema';
import { saveConnection } from '../src/vault';
import { acceptJob } from '../src/jobs';
import { adapterFor, validateRequest } from '../src/providers';
import type { Env } from '../src/security';
import { jobInputIds, type CloudJobRequest } from '../../lib/account/contracts';
import { agentEnv, connectProvider, seedAgent } from './agent-fixtures';
import { connectAgent, structured } from './mcp-harness';

vi.mock('../src/uploads', async (original) => ({
  ...(await original<typeof import('../src/uploads')>()),
  inputUrls: vi.fn(async (_env: Env, job: { request_json: string }) =>
    jobInputIds(JSON.parse(job.request_json)).map((id) => `https://assets.test/${id}`)),
}));

const LTX = 'lightricks:ltx@2.3-pro';

let db: DatabaseSync, env: Env;
const text: CloudJobRequest = {
  provider: 'runware', modelId: LTX, mediaType: 'video', inputMode: 'text', prompt: 'A lighthouse keeper climbs the stairs',
  values: { size: '1080p · 9:16', durationSeconds: 8, audio: true }, referenceIds: [],
};
const soundtrack: CloudJobRequest = { ...text, values: { size: '1080p · 16:9' }, referenceAudioIds: ['track'] };

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1)");
  env = { DB: adapter(db), APP_ORIGIN: 'http://localhost:3097', CLOUD_GENERATION_PROVIDERS: 'runware,atlas', ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }) };
  await saveConnection(env, 'owner', 'runware', { apiKey: 'local-test-secret' });
});
afterEach(() => { vi.unstubAllGlobals(); db.close(); });

/** The task one submitted job sends. A job carrying uploads is the text job's row with that request. */
async function submitted(request: CloudJobRequest, token: string) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
  vi.stubGlobal('fetch', fetchMock);
  // A deployed origin: a local one stores clip bytes in Runware's media store first.
  env.APP_ORIGIN = 'https://scene-assembly.test';
  const accepted = await acceptJob(env, 'owner', `${token}-submission`, { ...text, values: {} });
  const job = { ...accepted, request_json: JSON.stringify(request) };
  const { handle } = await adapterFor(env, 'runware').submit(env, job);
  const [task] = JSON.parse(fetchMock.mock.calls[0][1].body);
  return { task, handle };
}

describe('LTX-2.3 Pro background jobs', () => {
  it('accepts text, a first frame, first and last frames, every size, 6/8/10 s, and an audio track in each mode', () => {
    expect(validateRequest(env, text)).toEqual(text);
    for (const size of ['720p · 16:9', '720p · 9:16', '1080p · 16:9', '2K · 9:16', '4K · 16:9', '4K · 9:16']) {
      for (const durationSeconds of [6, 8, 10]) expect(() => validateRequest(env, { ...text, values: { size, durationSeconds, audio: false } })).not.toThrow();
    }
    expect(() => validateRequest(env, { ...text, values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...text, inputMode: 'image', referenceIds: ['frame'] })).not.toThrow();
    expect(() => validateRequest(env, { ...text, inputMode: 'frames', referenceIds: ['first', 'last'] })).not.toThrow();
    expect(() => validateRequest(env, soundtrack)).not.toThrow();
    expect(() => validateRequest(env, { ...soundtrack, inputMode: 'image', referenceIds: ['frame'] })).not.toThrow();
    expect(() => validateRequest(env, { ...soundtrack, inputMode: 'frames', referenceIds: ['first', 'last'] })).not.toThrow();
  });

  it('names what was wrong: a length, a size, a mode, a prompt, or a duration or audio switch beside the audio track', () => {
    expect(() => validateRequest(env, { ...text, values: { durationSeconds: 5 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...text, values: { durationSeconds: 12 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...text, values: { size: '1080p · 1:1' } })).toThrow(/not an output size/);
    expect(() => validateRequest(env, { ...text, values: { aspectRatio: '1:1' } })).toThrow(/not an aspect ratio/);
    expect(() => validateRequest(env, { ...text, values: { quality: 'fast' } })).toThrow(/not a quality/);
    expect(() => validateRequest(env, { ...text, inputMode: 'reference', referenceIds: ['a'] })).toThrow(/does not offer/);
    expect(() => validateRequest(env, { ...text, inputMode: 'edit', sourceVideoId: 'clip' })).toThrow(/does not offer/);
    expect(() => validateRequest(env, { ...text, prompt: 'a' })).toThrow(/at least 2 characters/);
    expect(() => validateRequest(env, { ...text, prompt: 'a'.repeat(5001) })).toThrow(/up to 5,000 characters/);
    expect(() => validateRequest(env, { ...soundtrack, values: { durationSeconds: 6 } })).toThrow(/audio sets this clip’s length/);
    expect(() => validateRequest(env, { ...soundtrack, values: { audio: true } })).toThrow(/Remove the audio switch/);
    expect(() => validateRequest(env, { ...soundtrack, referenceAudioIds: ['a', 'b'] })).toThrow(/up to 1 reference audio clip/);
    expect(() => validateRequest(env, { ...text, referenceVideoIds: ['v'] })).toThrow(/does not take reference video/);
  });

  it('submits the size’s pixels, duration, fps 24 and settings.audio, never resolution', async () => {
    const { task, handle } = await submitted(text, 'ltx-23-pro-text');
    expect(task).toEqual({
      taskType: 'videoInference', taskUUID: handle!.id, model: LTX, positivePrompt: text.prompt,
      deliveryMethod: 'async', includeCost: true, width: 1080, height: 1920, duration: 8, fps: 24, settings: { audio: true },
    });
  });

  it('submits an audio-track job as inputs.audio beside the frames, with no duration and no settings.audio', async () => {
    const alone = await submitted(soundtrack, 'ltx-23-pro-audio');
    expect(alone.task).toMatchObject({ width: 1920, height: 1080, fps: 24, inputs: { audio: 'https://assets.test/track' } });
    expect(alone.task.duration).toBeUndefined();
    expect(alone.task.settings).toBeUndefined();
    const framed = await submitted({ ...soundtrack, inputMode: 'frames', referenceIds: ['first', 'last'], values: { size: '4K · 9:16' } }, 'ltx-23-pro-frames-audio');
    expect(framed.task).toMatchObject({
      width: 2160, height: 3840, fps: 24,
      inputs: { frameImages: ['https://assets.test/first', 'https://assets.test/last'], audio: 'https://assets.test/track' },
    });
    expect(framed.task.duration).toBeUndefined();
    expect(framed.task.settings).toBeUndefined();
    expect(JSON.stringify(framed.task)).not.toMatch(/referenceAudios|resolution/);
  });

  it('writes the defaults when the job names none: 720p 16:9, 6 seconds, sound off', async () => {
    const { task } = await submitted({ ...text, values: {} }, 'ltx-23-pro-default');
    expect(task).toMatchObject({ width: 1280, height: 720, duration: 6, fps: 24, settings: { audio: false } });
  });
});

describe('LTX-2.3 Pro over MCP', () => {
  const agentCall = async (args: Record<string, unknown>) => {
    const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'fal,atlas,gemini,runware' });
    connectProvider(agent.db, 'runware');
    const client = await connectAgent(agent.env, await seedAgent(agent.env));
    return client.callTool({ name: 'estimate_cost', arguments: { provider: 'runware', modelId: LTX, mediaType: 'video', prompt: 'A lighthouse at dusk', ...args } });
  };

  it('lists the three modes with the audio track and its per-tier ceiling', async () => {
    const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'fal,atlas,gemini,runware' });
    connectProvider(agent.db, 'runware');
    const client = await connectAgent(agent.env, await seedAgent(agent.env));
    const all = structured<{ models: { modelId: string; inputModes: string[]; price?: string }[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
    expect(all.models.find(model => model.modelId === LTX)).toMatchObject({ inputModes: ['text', 'image', 'frames'], price: expect.stringMatching(/^\$0\.04 \/ s @ 720p/) });
    type Mode = { mode: string; clips?: { audio?: { max: number }; drivingAudio?: unknown }; fields: { key: string; default?: unknown }[] };
    const detail = structured<{ models: { modes: Mode[] }[] }>(await client.callTool({ name: 'list_models', arguments: { provider: 'runware', modelId: LTX } }));
    for (const mode of detail.models[0].modes) {
      expect(mode.clips).toMatchObject({ audio: { max: 1 }, drivingAudio: { minSeconds: 2, maxSeconds: 20, maxSecondsByTier: { '2K': 10, '4K': 10 } } });
      expect(mode.fields.find(field => field.key === 'durationSeconds')).toMatchObject({ default: 6 });
    }
  });

  it('drops the default length and audio switch when an audio track is attached, and refuses them when sent', async () => {
    const plain = await agentCall({ inputMode: 'text' });
    expect(plain.isError).toBeFalsy();
    expect(structured<{ values: Record<string, unknown> }>(plain).values).toEqual({ size: '720p · 16:9', durationSeconds: 6 });
    const withTrack = await agentCall({ inputMode: 'image', references: [{ uploadId: 'frame' }], referenceAudios: [{ uploadId: 'track' }], values: { size: '2K · 16:9' } });
    expect(withTrack.isError).toBeFalsy();
    expect(structured<{ values: Record<string, unknown> }>(withTrack)).toMatchObject({ values: { size: '2K · 16:9' }, costUsd: null, confidence: 'unknown' });
    expect(structured<{ values: Record<string, unknown> }>(withTrack).values).not.toHaveProperty('durationSeconds');
    const explicit = await agentCall({ inputMode: 'text', referenceAudios: [{ uploadId: 'track' }], values: { durationSeconds: 8 } });
    expect(explicit.isError).toBe(true);
    expect(JSON.stringify(explicit.content)).toMatch(/Omit \\"durationSeconds\\" with a reference audio clip/);
  });
});
