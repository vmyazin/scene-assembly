// cloud/tests/flux-3-1-video.test.ts
/**
 * FLUX 3.1 Video (`bfl:flux@3.1-video`) as a background job and over MCP.
 * Runware is a mocked fetch; nothing is generated or billed.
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
import { agentEnv, connectProvider, seedAgent } from './agent-fixtures';
import { connectAgent, structured } from './mcp-harness';

const FLUX = 'bfl:flux@3.1-video';

let db: DatabaseSync, env: Env;
const text: CloudJobRequest = {
  provider: 'runware', modelId: FLUX, mediaType: 'video', inputMode: 'text', prompt: 'A pipe organ bellows rises',
  values: { size: '1080p · 9:16', durationSeconds: 9, quality: 'fast' }, referenceIds: [],
};
const reference: CloudJobRequest = { ...text, inputMode: 'reference', referenceIds: ['still-1', 'still-2'], values: { size: '2K · 16:9', durationSeconds: 6 } };

beforeEach(async () => {
  db = new DatabaseSync(':memory:'); db.exec(LOCAL_SCHEMA);
  db.exec("INSERT INTO account_users (id,google_subject,email,name,created_at) VALUES ('owner','google','test@example.test','Test',1)");
  env = { DB: adapter(db), APP_ORIGIN: 'http://localhost:3097', CLOUD_GENERATION_PROVIDERS: 'runware,atlas', ACCOUNT_ENCRYPTION_VERSION: '1', ACCOUNT_ENCRYPTION_KEYS: JSON.stringify({ '1': btoa('x'.repeat(32)) }) };
  await saveConnection(env, 'owner', 'runware', { apiKey: 'local-test-secret' });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); db.close(); });

describe('FLUX 3.1 Video background jobs', () => {
  it('accepts both modes, every tier, whole lengths 5–20, and a first frame', () => {
    expect(validateRequest(env, text)).toEqual(text);
    for (const size of ['720p · 21:9', '1080p · 2:1', '2K · 9:21', '4K · 1:1']) {
      for (const quality of ['fast', 'quality']) expect(() => validateRequest(env, { ...text, values: { size, quality, durationSeconds: 20 } })).not.toThrow();
    }
    expect(() => validateRequest(env, { ...text, values: {} })).not.toThrow();
    expect(() => validateRequest(env, { ...text, inputMode: 'image', referenceIds: ['frame'], values: { durationSeconds: 5 } })).not.toThrow();
    expect(() => validateRequest(env, reference)).not.toThrow();
  });

  it('names what was wrong with a mode, a length, a size or an audio switch it does not publish', () => {
    expect(() => validateRequest(env, { ...text, values: { quality: 'medium' } })).toThrow(/"medium" is not a quality FLUX 3\.1 Video publishes/);
    expect(() => validateRequest(env, { ...text, values: { durationSeconds: 4 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...text, values: { durationSeconds: 21 } })).toThrow(/not a length/);
    expect(() => validateRequest(env, { ...text, values: { size: '480p · 16:9' } })).toThrow(/not an output size/);
    expect(() => validateRequest(env, { ...text, values: { audio: true } })).toThrow(/"audio" is not a setting/);
    expect(() => validateRequest(env, { ...text, inputMode: 'frames', referenceIds: ['a', 'b'] })).toThrow(/does not offer/);
    expect(() => validateRequest(env, { ...text, inputMode: 'edit', sourceVideoId: 'clip' })).toThrow(/does not offer/);
  });

  it('holds references to 8 images and 8 files in total, and keeps clips out of the first-frame mode', () => {
    const stills = (n: number) => Array.from({ length: n }, (_, i) => `still-${i}`);
    expect(() => validateRequest(env, { ...reference, referenceIds: stills(8) })).not.toThrow();
    expect(() => validateRequest(env, { ...reference, referenceIds: stills(9) })).toThrow(/up to 8 references in total/);
    expect(() => validateRequest(env, { ...reference, referenceIds: stills(5), referenceVideoIds: ['v1', 'v2'], referenceAudioIds: ['a1'] })).not.toThrow();
    expect(() => validateRequest(env, { ...reference, referenceIds: stills(5), referenceVideoIds: ['v1', 'v2'], referenceAudioIds: ['a1', 'a2'] })).toThrow(/up to 8 references in total/);
    expect(() => validateRequest(env, { ...reference, referenceIds: [], referenceAudioIds: ['a1'] })).not.toThrow();
    expect(() => validateRequest(env, { ...text, inputMode: 'image', referenceIds: ['frame'], referenceVideoIds: ['v1'] })).toThrow(/does not take reference video or audio/);
    expect(() => validateRequest(env, { ...text, referenceVideoIds: ['v1'] })).toThrow(/does not take reference video or audio/);
  });

  it('submits the size’s pixels, a whole duration and settings.mode for text-to-video, with no audio setting', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const job = await acceptJob(env, 'owner', 'flux-31-video-token', text);
    const { handle } = await adapterFor(env, 'runware').submit(env, job);
    const [task] = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(task).toMatchObject({ taskType: 'videoInference', taskUUID: handle!.id, model: FLUX, width: 1088, height: 1920, duration: 9, settings: { mode: 'fast' }, deliveryMethod: 'async', includeCost: true });
    expect(task.resolution).toBeUndefined();
    expect(JSON.stringify(task)).not.toMatch(/"quality"|generateAudio|"audio"|providerSettings/);
  });

  it('writes the default mode when the job names none', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const job = await acceptJob(env, 'owner', 'flux-31-video-default', { ...text, values: {} });
    await adapterFor(env, 'runware').submit(env, job);
    const [task] = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(task).toMatchObject({ width: 1280, height: 704, duration: 5, settings: { mode: 'quality' } });
  });
});

describe('FLUX 3.1 Video over MCP', () => {
  it('lists the model with its mode control, its clips and the 8-file total', async () => {
    const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'fal,atlas,gemini,runware' });
    connectProvider(agent.db, 'runware');
    const client = await connectAgent(agent.env, await seedAgent(agent.env));
    const all = structured<{ models: { modelId: string; inputModes: string[]; price?: string }[] }>(await client.callTool({ name: 'list_models', arguments: {} }));
    const listed = all.models.find(model => model.modelId === FLUX);
    expect(listed).toMatchObject({ inputModes: ['text', 'image', 'reference'] });
    expect(listed?.price).toMatch(/\/ s @ quality 720p/);
    type Mode = { mode: string; references: { min: number; max: number }; clips?: { maxFiles?: number }; fields: { key: string; default?: unknown }[] };
    const detail = structured<{ models: { modes: Mode[] }[] }>(await client.callTool({ name: 'list_models', arguments: { provider: 'runware', modelId: FLUX } }));
    const ref = detail.models[0].modes.find(mode => mode.mode === 'reference')!;
    expect(ref).toMatchObject({ references: { min: 1, max: 8 }, clips: { maxFiles: 8 } });
    expect(ref.fields.find(field => field.key === 'quality')).toMatchObject({ default: 'quality' });
  });
});

describe('FLUX 3.1 Video’s two sale phases, as a long-lived Worker sees them', () => {
  type Listed = { models: { modelId: string; price?: string; note?: string }[] };
  const PHASE_2 = Date.parse('2026-12-23T16:00:00Z');
  const LIST = Date.parse('2027-01-06T16:00:00Z');

  // Runware's estimate waits for the cost Runware reports, so the listing is the sale surface here.
  it('lists at 50%, then 25% from Dec 23 16:00 UTC, then list from Jan 6 16:00 UTC, in one process', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(PHASE_2 - 1);
    const agent = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'runware' });
    connectProvider(agent.db, 'runware');
    const client = await connectAgent(agent.env, await seedAgent(agent.env));
    const listed = async () => structured<Listed>(await client.callTool({ name: 'list_models', arguments: { provider: 'runware', modelId: FLUX } })).models[0];

    expect((await listed()).price).toMatch(/^\$0\.06 \/ s @ quality 720p/);
    expect((await listed()).note).toMatch(/50% off through Dec 23/);
    clock.mockReturnValue(PHASE_2);
    expect((await listed()).price).toMatch(/^\$0\.09 \/ s @ quality 720p/);
    expect((await listed()).note).toMatch(/25% off through Jan 6/);
    expect((await listed()).note).not.toMatch(/50% off/);
    clock.mockReturnValue(LIST - 1);
    expect((await listed()).note).toMatch(/25% off through Jan 6/);
    clock.mockReturnValue(LIST);
    expect((await listed()).price).toMatch(/^\$0\.12 \/ s @ quality 720p/);
    expect((await listed()).note ?? '').not.toMatch(/% off/);
  });
});
