// tests/characters/compile-chain.test.ts
/**
 * Shot chaining in the shared compiler (spec, Consistency engine (c)): tier 1
 * adds the earlier shot's frame as one more reference with a fixed line, tier 2
 * opens on it as a true first frame and only where the catalog
 * `combinesWithFrames`. Synthetic characters only.
 */
import { describe, expect, it } from 'vitest';

import { CAST_LINE_SEPARATOR, chainFirstFrameLine, chainReferenceLine, compileScene, referenceModels, type CompileInput } from '@/lib/characters/compile';
import { rerollFromAsset, rerollFromRecord } from '@/lib/characters/reroll';
import { assertViewJoins } from '@/lib/characters/rules';
import type { CloudJobRequest } from '@/lib/account/contracts';
import type { GalleryRecord } from '@/lib/gallery/storage';
import { PROVIDER_MODELS } from '@/lib/providers/catalog';
import type { ProviderId } from '@/lib/providers/types';

import { MARA, TOMAS, character, view } from './fixtures';

const WAN = { provider: 'runware', modelId: 'alibaba:wan@3.0' };
const KLING_FLASH = { provider: 'runware', modelId: 'klingai:kling-video@4.0-flash' };
const ATLAS_MINI = { provider: 'atlas', modelId: 'bytedance/seedance-2.0-mini/reference-to-video' };
const FAL_ELEMENTS = { provider: 'fal', modelId: 'kling-o3-pro-edit' };

function compiled(model: { provider: string; modelId: string }, input: Omit<CompileInput, 'provider' | 'modelId'>) {
  const result = compileScene({ ...model, ...input });
  if (!result.ok) throw new Error(`${result.block.code}: ${result.block.message}`);
  return result;
}

describe('combinesWithFrames in the catalog', () => {
  it('is set only on Runware Kling VIDEO 4.0 Flash, the one page read that documents frame and reference images together', () => {
    const flagged: string[] = [];
    for (const provider of Object.keys(PROVIDER_MODELS) as ProviderId[]) {
      for (const model of PROVIDER_MODELS[provider]) {
        for (const [mode, input] of Object.entries(model.videoInputs ?? {})) {
          if (input?.combinesWithFrames) flagged.push(`${provider}:${model.id}:${mode}`);
        }
      }
    }
    expect(flagged).toEqual(['runware:klingai:kling-video@4.0-flash:reference']);
    expect(referenceModels().filter((support) => support.combinesWithFrames).map((support) => support.modelId)).toEqual(['klingai:kling-video@4.0-flash']);
  });
});

describe('tier 1: the frame as a chained reference', () => {
  it('puts the frame after the cast, names it in the fixed line, and numbers the person\'s own references after it', () => {
    const scene = compiled(WAN, { prompt: '@Mara walks on.', characters: [MARA], chain: 'reference', looseReferences: 1 });
    const castImages = scene.images.length;
    expect(scene.chain).toEqual({ tier: 'reference', index: castImages, token: `Image ${castImages + 1}`, line: chainReferenceLine(`Image ${castImages + 1}`) });
    expect(scene.chain!.line).toBe(`Continue from Image ${castImages + 1}: same framing, lighting and outfit.`);
    const lines = scene.prompt.split(CAST_LINE_SEPARATOR);
    expect(lines.at(-2)).toBe(scene.chain!.line);
    expect(lines.at(-1)).toBe('Mara (Image 1) walks on.');
    expect(scene.looseReferenceOffset).toBe(castImages + 1);
    expect(scene.cast?.chain).toEqual({ tier: 'reference' });
  });

  it('reserves the frame\'s slot before any angle, so an angle is dropped instead', () => {
    const plain = compiled(ATLAS_MINI, { prompt: '@Mara waves.', characters: [MARA] });
    const chained = compiled(ATLAS_MINI, { prompt: '@Mara waves.', characters: [MARA], chain: 'reference' });
    expect(plain.images).toHaveLength(4);
    expect(chained.capacity).toBe(plain.capacity - 1);
    expect(chained.images.length).toBe(Math.min(4, plain.capacity - 1));
    expect(chained.images[0].role).toBe('master');
  });

  it('blocks when the masters no longer fit beside the frame, and says the frame takes a slot', () => {
    const many = Array.from({ length: 5 }, (_, index) => character({ id: `c${index}`, name: `Person ${index}`, handle: `person${index}` }));
    expect(compileScene({ ...ATLAS_MINI, prompt: 'They walk.', characters: many, cast: many.map((entry) => ({ characterId: entry.id })) }).ok).toBe(true);
    const blocked = compileScene({ ...ATLAS_MINI, prompt: 'They walk.', characters: many, cast: many.map((entry) => ({ characterId: entry.id })), chain: 'reference' });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.block.code).toBe('too-many-characters');
    expect(blocked.block.message).toContain('1 is the frame this shot continues from');
    expect(blocked.block.message).toContain('stop continuing from the shot');
  });

  it('is refused on an element Model, which edits a source clip', () => {
    const tomas = character({ ...TOMAS, views: [view('tomas-master', 'master'), view('tomas-left', 'three-quarter-left')] });
    const result = compileScene({ ...FAL_ELEMENTS, prompt: '@tomas waves.', characters: [tomas], chain: 'reference' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.block.code).toBe('chain-unsupported');
  });
});

describe('tier 2: a true first frame plus references', () => {
  it('opens on the frame as image 1 and moves every reference token up one, as the vendor numbers them', () => {
    const scene = compiled(KLING_FLASH, { prompt: '@Mara turns.', characters: [MARA], chain: 'first-frame' });
    expect(scene.chain).toMatchObject({ tier: 'first-frame', index: scene.images.length, token: '<<<image_1>>>' });
    expect(scene.chain!.line).toBe(chainFirstFrameLine('<<<image_1>>>'));
    expect(scene.images.map((image) => image.token)).toEqual(scene.images.map((_, index) => `<<<image_${index + 2}>>>`));
    expect(scene.prompt.split(CAST_LINE_SEPARATOR).at(-1)).toBe('Mara (<<<image_2>>>) turns.');
    expect(scene.looseReferenceOffset).toBe(scene.images.length + 1);
    // One budget across frame and references (10 on this page).
    expect(scene.capacity).toBe(9);
  });

  it('is refused on a Model whose page says the two cannot be combined', () => {
    const result = compileScene({ ...WAN, prompt: '@Mara turns.', characters: [MARA], chain: 'first-frame' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.block.code).toBe('chain-unsupported');
      expect(result.block.message).toContain('Continue with the frame as a reference instead');
    }
  });
});

describe('a chained result', () => {
  const cast = { prompt: '@Mara walks on.', members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master'] }], chain: { tier: 'reference' as const, from: 'rooftop' } };

  it('is not offered for a reroll, because the frame it sent is not kept', () => {
    const record = { id: 'r1', kind: 'video', provider: 'runware', prompt: 'x', controlValues: {}, cast } as unknown as GalleryRecord;
    expect(rerollFromRecord(record)).toBeNull();
    expect(rerollFromRecord({ ...record, cast: { ...cast, chain: undefined } })).not.toBeNull();
    const request = { provider: 'runware', modelId: WAN.modelId, mediaType: 'video', inputMode: 'reference', prompt: 'x', values: {}, referenceIds: ['a', 'b'], cast } as CloudJobRequest;
    expect(rerollFromAsset({ id: 'a1', metadata: request })).toBeNull();
  });
});

describe('views that did not come from a camera', () => {
  const base = { id: 'v-new', slot: 'three-quarter-left' as const, mimeType: 'image/png', bytes: 10, width: 10, height: 10, addedAt: 1 };
  it('join only with a measured match', () => {
    expect(() => assertViewJoins({ ...base, origin: 'ai-fill', match: null }, [])).toThrow(/match score/);
    expect(() => assertViewJoins({ ...base, origin: 'result-frame', match: null }, [])).toThrow(/match score/);
    expect(() => assertViewJoins({ ...base, origin: 'ai-fill', match: 0.44 }, [])).toThrow(/does not look enough/);
    expect(() => assertViewJoins({ ...base, origin: 'ai-fill', match: 0.45 }, [])).not.toThrow();
    // An upload may still be accepted not face-checked.
    expect(() => assertViewJoins({ ...base, slot: 'full-body', origin: 'upload', match: null }, [])).not.toThrow();
  });
});
