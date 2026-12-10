// cloud/tests/mcp-character-elements.test.ts
/**
 * Characters as Kling elements through MCP (spec, Phase 2 "Multi-character"
 * and "Referencing characters in generate and estimate_cost"): get_character
 * lists the fal.ai edit Models that take them, and estimate_cost and generate
 * compile the shared scene exactly as the studio does, with the edit's
 * reference plan making each character one element.
 */
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudJobRequest } from '../../lib/account/contracts';
import { castDisabledReason, castEditPlan, compileScene, elementModels } from '../../lib/characters/compile';
import { MARA, SHARED_SCENE, TOMAS } from '../../tests/characters/fixtures';
import { storeUpload } from '../src/uploads';
import { agentEnv, connectProvider, OWNER, seedAgent } from './agent-fixtures';
import { seedCharacter, viewBytes } from './character-fixtures';
import { connectAgent, structured } from './mcp-harness';

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)], 4);
  out.set(payload, 8);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) { all.set(part, offset); offset += part.length; }
  return all;
}

/** A tiny MP4 whose mvhd gives the length and whose tkhd gives the frame, enough for the edit to be priced and checked. */
function mp4Clip(seconds: number, width: number, height: number): Uint8Array {
  const mvhd = new Uint8Array(100), tkhd = new Uint8Array(84);
  const movie = new DataView(mvhd.buffer), track = new DataView(tkhd.buffer);
  movie.setUint32(12, 1000);
  movie.setUint32(16, Math.round(seconds * 1000));
  track.setUint32(76, width * 65536);
  track.setUint32(80, height * 65536);
  return concat(box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])), box('mdat', new Uint8Array(4)), box('moov', concat(box('mvhd', mvhd), box('trak', box('tkhd', tkhd)))));
}

const PRO = { provider: 'fal', modelId: 'kling-o3-pro-edit', mediaType: 'video', inputMode: 'edit' } as const;
const STANDARD = { provider: 'fal', modelId: 'kling-o3-standard-edit', mediaType: 'video', inputMode: 'edit' } as const;
const sharedArgs = { prompt: SHARED_SCENE.prompt, characters: SHARED_SCENE.cast };

function setup() {
  const create = vi.fn(async () => ({}));
  const { db, env, objects } = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'fal', GENERATION: { create, get: vi.fn() } as never });
  connectProvider(db, 'fal');
  seedCharacter(db, objects, MARA);
  seedCharacter(db, objects, TOMAS);
  return { db, env, objects };
}
const agentOf = (env: Parameters<typeof seedAgent>[0]) => seedAgent(env, { budgetUsd: 50 });
const jobRows = (db: DatabaseSync) => db.prepare('SELECT * FROM account_jobs').all() as { id: string; request_json: string }[];
const readyUploads = (db: DatabaseSync) => db.prepare("SELECT id, object_key FROM account_uploads WHERE state = 'ready'").all() as { id: string; object_key: string }[];

async function sourceClip(env: Parameters<typeof storeUpload>[0]) {
  const clip = mp4Clip(5, 1280, 720);
  return (await storeUpload(env, OWNER, clip, clip.byteLength, 'video/mp4')).id;
}

const browserCompile = (looseReferences = 0) => {
  const compiled = compileScene({ provider: 'fal', modelId: PRO.modelId, prompt: SHARED_SCENE.prompt, cast: SHARED_SCENE.cast, characters: SHARED_SCENE.characters, looseReferences, looseFiles: looseReferences });
  if (!compiled.ok) throw new Error(compiled.block.message);
  return compiled;
};

afterEach(() => vi.restoreAllMocks());

describe('get_character', () => {
  it('lists the element Models on a connected fal.ai key, to run in edit mode', async () => {
    const { env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const out = structured<{ models: { provider: string; modelId: string; inputMode: string; characterGroups?: string; referenceCapacity: number; viewsSent: number }[] }>(
      await client.callTool({ name: 'get_character', arguments: { characterId: 'mara' } }));

    expect(out.models.map(model => model.modelId).sort()).toEqual(elementModels().map(model => model.modelId).sort());
    expect(out.models).toContainEqual(expect.objectContaining({ provider: 'fal', modelId: PRO.modelId, inputMode: 'edit', characterGroups: 'elements', referenceCapacity: 4, viewsSent: 4 }));
  });
});

describe('estimate_cost and generate compile elements exactly as the studio does', () => {
  it('for the shared scene on Kling O3 Pro Edit', async () => {
    const { db, env, objects } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const sourceId = await sourceClip(env);
    const browser = browserCompile();

    const estimate = structured<{ compiled: { prompt: string; slots: { index: number; token: string; viewId: string; role: string }[]; elements: unknown[]; referencesFirstToken: string } }>(
      await client.callTool({ name: 'estimate_cost', arguments: { ...PRO, ...sharedArgs, sourceVideo: { uploadId: sourceId } } }));
    expect(estimate.compiled.prompt).toBe(browser.prompt);
    expect(estimate.compiled.slots.map(({ index, token, viewId, role }) => ({ index, token, viewId, role })))
      .toEqual(browser.images.map(({ index, token, viewId, role }) => ({ index, token, viewId, role })));
    expect(estimate.compiled.elements).toEqual([
      { token: '@Element1', characterId: 'mara', name: 'Mara', frontal: 0, angles: [3, 5, 7] },
      { token: '@Element2', characterId: 'tomas', name: 'Tomas', frontal: 1, angles: [4, 6] },
    ]);
    expect(estimate.compiled.referencesFirstToken).toBe('@Image2');

    const started = await client.callTool({ name: 'generate', arguments: { ...PRO, ...sharedArgs, sourceVideo: { uploadId: sourceId }, idempotencyKey: 'elements-1' } });
    expect(started.isError ? JSON.stringify(started.content) : '').toBe('');
    const request = JSON.parse(jobRows(db)[0].request_json) as CloudJobRequest;
    expect(request.prompt).toBe(browser.prompt);
    expect(request.cast).toEqual(browser.cast);
    expect(request.editReferencePlan).toEqual(castEditPlan(browser, undefined, 0));
    expect(request.sourceVideoId).toEqual(expect.any(String));
    // Each slot holds a copy of exactly the view the compiler put there.
    const uploads = new Map(readyUploads(db).map(row => [row.id, row.object_key]));
    expect(request.referenceIds).toHaveLength(browser.images.length);
    request.referenceIds.forEach((id, index) => {
      const image = browser.images[index];
      expect(objects.get(uploads.get(id)!)?.bytes).toEqual(viewBytes(image.characterId, image.viewId, 1200));
    });
  });

  it('adds the agent\'s own references as plain images after the cast\'s', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const sourceId = await sourceClip(env);
    const own = await storeUpload(env, OWNER, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 8, 'image/png');
    const browser = browserCompile(1);

    const started = await client.callTool({ name: 'generate', arguments: { ...PRO, ...sharedArgs, references: [{ uploadId: own.id }], sourceVideo: { uploadId: sourceId }, idempotencyKey: 'elements-own' } });
    expect(started.isError ? JSON.stringify(started.content) : '').toBe('');
    const request = JSON.parse(jobRows(db)[0].request_json) as CloudJobRequest;
    expect(request.referenceIds).toHaveLength(browser.images.length + 1);
    expect(request.referenceIds[browser.images.length]).toBe(own.id);
    expect(request.editReferencePlan?.images).toEqual([...browser.grouping!.images, browser.images.length]);
  });
});

describe('scenes an element Model cannot take', () => {
  it('asks for edit mode on an element Model', async () => {
    const { env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const refused = structured(await client.callTool({ name: 'estimate_cost', arguments: { ...PRO, inputMode: 'text', ...sharedArgs } }));
    expect(refused).toMatchObject({ code: 'invalid_field' });
  });

  it('refuses an edit without character elements with the studio\'s reason, naming the ones that have them', async () => {
    const { db, env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const sourceId = await sourceClip(env);
    const refused = structured<{ code: string; message: string; field: string; allowed: string[] }>(
      await client.callTool({ name: 'generate', arguments: { ...STANDARD, ...sharedArgs, sourceVideo: { uploadId: sourceId }, idempotencyKey: 'standard-cast' } }));
    expect(refused.code).toBe('invalid_field');
    expect(refused.message).toBe(castDisabledReason('fal', STANDARD.modelId, ['Mara', 'Tomas']));
    expect(refused.field).toBe('modelId');
    expect(refused.allowed.sort()).toEqual(elementModels().map(model => model.modelId).sort());
    expect(jobRows(db)).toEqual([]);
  });

  it('refuses more characters than elements and images together', async () => {
    const { env } = setup();
    const client = await connectAgent(env, await agentOf(env));
    const sourceId = await sourceClip(env);
    const own = await Promise.all([0, 1, 2].map(() => storeUpload(env, OWNER, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 8, 'image/png')));
    const refused = structured(await client.callTool({ name: 'estimate_cost', arguments: { ...PRO, ...sharedArgs, references: own.map(item => ({ uploadId: item.id })), sourceVideo: { uploadId: sourceId } } }));
    expect(refused).toMatchObject({ code: 'invalid_field', field: 'characters', max: 1 });
  });
});
