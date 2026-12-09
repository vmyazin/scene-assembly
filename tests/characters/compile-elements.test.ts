// tests/characters/compile-elements.test.ts
/**
 * Multi-character scenes as Kling elements (spec, "One compiler" step 5 and
 * Phase 2 "Multi-character"). Element Models are read from the catalog, so a
 * new one is covered here without editing this file; the list of which Models
 * have it is pinned, because each one needs a vendor page read first.
 */
import { describe, expect, it } from 'vitest';

import {
  CAST_LINE_SEPARATOR,
  castDisabledReason,
  castEditPlan,
  castModels,
  castSupport,
  compileScene,
  elementModels,
  elementSupport,
  referenceModels,
  referenceSupport,
  storedCastOrder,
  viewsSentAlone,
  type CompiledScene,
  type CompileInput,
} from '@/lib/characters/compile';
import { castEditMedia, castTrayShare } from '@/lib/characters/cast-edit';
import { rerollFromAsset, rerollFromRecord } from '@/lib/characters/reroll';
import { FAL_VIDEO_MODELS } from '@/lib/fal/catalog';
import { editReferenceError, editReferenceFields, parseEditReferencePlan } from '@/lib/providers/edit-references';
import { PROVIDER_MODELS } from '@/lib/providers/catalog';
import type { GalleryRecord } from '@/lib/gallery/storage';
import type { CloudJobRequest } from '@/lib/account/contracts';

import { MARA, RAIN_COAT, SHARED_SCENE, TOMAS, character, view } from './fixtures';

const PRO = 'kling-o3-pro-edit';

function compile(input: Omit<CompileInput, 'provider' | 'modelId'>, modelId = PRO) {
  return compileScene({ provider: 'fal', modelId, ...input });
}

function scene(input: Omit<CompileInput, 'provider' | 'modelId'>, modelId = PRO): CompiledScene {
  const result = compile(input, modelId);
  if (!result.ok) throw new Error(`Expected a compiled scene, got ${result.block.code}: ${result.block.message}`);
  return result;
}

function editSpec(modelId: string) {
  return FAL_VIDEO_MODELS.find((model) => model.id === modelId)!.variants.find((variant) => variant.inputMode === 'edit')!.edit!.references!;
}

/** A character with only a master: it cannot be an element. */
const ANNA = character({ id: 'anna', name: 'Anna', handle: 'anna' });

function withAngles(id: string, name: string) {
  return character({ id, name, handle: id, views: [view(`${id}-master`, 'master'), view(`${id}-left`, 'three-quarter-left')] });
}

describe('which Models take characters as elements', () => {
  it('is exactly the fal.ai edit Models whose vendor page was read for it', () => {
    // Each needs the vendor page read first (lib/fal/catalog.ts cites it). Add to this list only with that reading.
    expect(elementModels().map((model) => model.modelId).sort()).toEqual(['kling-o3-4k-edit', 'kling-o3-pro-edit']);
  });

  it('is never a Model whose elements are not documented as characters', () => {
    for (const model of FAL_VIDEO_MODELS) {
      const elements = model.variants.find((variant) => variant.inputMode === 'edit')?.edit?.references?.elements;
      expect(elementSupport('fal', model.id) !== null).toBe(Boolean(elements?.characters));
    }
  });

  it('leaves every aggregator Model a flat reference list, the Kling ones included', () => {
    for (const support of referenceModels()) {
      expect(support.kind).toBe('references');
      expect(support.mode).toBe('reference');
      expect(elementSupport(support.provider, support.modelId)).toBeNull();
    }
    const klings = Object.values(PROVIDER_MODELS).flat().filter((model) => /kling/i.test(model.id) && model.videoInputs?.reference);
    expect(klings.length).toBeGreaterThan(0);
  });

  it('lists reference Models and element Models together for get_character', () => {
    expect(castModels()).toEqual([...referenceModels(), ...elementModels()]);
    expect(castSupport('fal', PRO)).toMatchObject({ kind: 'elements', mode: 'edit', capacity: 4, fileCapacity: 16, minAngles: 1, maxAngles: 3 });
  });
});

describe('a scene of several characters', () => {
  const compiled = scene(SHARED_SCENE);

  it('makes each character one element, masters first, in the flat send order', () => {
    expect(compiled.images.map((image) => [image.viewId, image.token, image.role])).toEqual([
      ['mara-master', '@Element1', 'master'],
      ['tomas-master', '@Element2', 'master'],
      ['mara-look-rain', '@Image1', 'look'],
      ['mara-left', '@Element1', 'angle'],
      ['tomas-profile', '@Element2', 'angle'],
      ['mara-right', '@Element1', 'angle'],
      ['tomas-body', '@Element2', 'angle'],
      ['mara-profile', '@Element1', 'angle'],
    ]);
    expect(compiled.grouping).toEqual({
      elements: [
        { characterId: 'mara', token: '@Element1', frontal: 0, angles: [3, 5, 7] },
        { characterId: 'tomas', token: '@Element2', frontal: 1, angles: [4, 6] },
      ],
      images: [2],
      firstLooseElement: '@Element3',
      firstLooseImage: '@Image2',
    });
  });

  it('names each element in its cast line and in place of each @handle, the descriptions byte for byte', () => {
    expect(compiled.prompt).toBe([
      `Mara is @Element1. ${MARA.description} Mara's outfit is shown in @Image1. ${RAIN_COAT.description}`,
      `Tomas is @Element2. ${TOMAS.description}`,
      'Mara (@Element1) hands Tomas (@Element2) the umbrella outside the station.',
    ].join(CAST_LINE_SEPARATOR));
    expect(compiled.members.map((member) => [member.masterToken, member.viewsSent, member.viewsAvailable])).toEqual([['@Element1', 5, 5], ['@Element2', 3, 3]]);
    expect(compiled.warnings).toEqual([]);
    expect(compiled.cast?.prompt).toBe(SHARED_SCENE.prompt);
  });

  it('is rebuilt in the same file order from the stored cast', () => {
    const order = storedCastOrder(compiled.cast!, SHARED_SCENE.characters);
    expect(order.map((entry) => entry.viewId)).toEqual(compiled.images.map((image) => image.viewId));
  });

  it('becomes an edit plan the vendor rules accept, with the elements in the body fal documents', () => {
    const plan = castEditPlan(compiled, undefined, 0);
    expect(plan).toEqual({ images: [2], elements: [{ frontal: 0, angles: [3, 5, 7] }, { frontal: 1, angles: [4, 6] }] });
    // The Worker's own parse accepts it: every file has exactly one role.
    expect(parseEditReferencePlan(plan, compiled.images.length)).toEqual(plan);
    const media = castEditMedia(compiled, compiled.images.map((image) => image.viewId), { files: [] }, editSpec(PRO));
    expect(editReferenceError(editSpec(PRO), media.references)).toBeNull();
    expect(editReferenceFields(editSpec(PRO), media.references)).toMatchObject({
      image_urls: ['https://reference.invalid/2'],
      elements: [
        { frontal_image_url: 'https://reference.invalid/0', reference_image_urls: ['https://reference.invalid/3', 'https://reference.invalid/5', 'https://reference.invalid/7'] },
        { frontal_image_url: 'https://reference.invalid/1', reference_image_urls: ['https://reference.invalid/4', 'https://reference.invalid/6'] },
      ],
    });
    expect(castTrayShare(compiled)).toEqual({ elements: 2, images: 1, files: 8 });
  });
});

describe('the person\'s own references', () => {
  it('follow the cast, numbered after it, in elements and images alike', () => {
    const compiled = scene({ prompt: '@tomas walks', characters: [TOMAS], looseReferences: 2, looseFiles: 3 });
    const own = { files: ['own-image', 'own-front', 'own-angle'], plan: { images: [0], elements: [{ frontal: 1, angles: [2] }] } };
    const media = castEditMedia(compiled, ['t-master', 't-profile', 't-body'], own, editSpec(PRO));

    expect(media.files).toEqual(['t-master', 't-profile', 't-body', 'own-image', 'own-front', 'own-angle']);
    expect(media.plan).toEqual({ images: [3], elements: [{ frontal: 0, angles: [1, 2] }, { frontal: 4, angles: [5] }] });
    expect(editReferenceError(editSpec(PRO), media.references)).toBeNull();
    expect(media.uploadUrls).toHaveLength(7);
    expect(compiled.grouping).toMatchObject({ firstLooseElement: '@Element2', firstLooseImage: '@Image1' });
  });

  it('as an agent\'s plain references, become images after the cast\'s', () => {
    const compiled = scene({ prompt: '@Mara waves', characters: [MARA], cast: [{ characterId: 'mara', lookId: 'look-rain' }], looseReferences: 2, looseFiles: 2 });
    expect(castEditPlan(compiled, undefined, 2)).toEqual({ images: [1, 5, 6], elements: [{ frontal: 0, angles: [2, 3, 4] }] });
  });

  it('refuses a missing character image instead of shifting the plan', () => {
    const compiled = scene({ prompt: '@tomas walks', characters: [TOMAS] });
    expect(() => castEditMedia(compiled, ['only-one'], { files: [] }, editSpec(PRO))).toThrow(/missing/);
  });
});

describe('a character with no angle', () => {
  it('goes as one reference image, with a note, and the elements keep their own numbers', () => {
    const compiled = scene({ prompt: '@anna talks to @tomas', characters: [ANNA, TOMAS] });

    expect(compiled.images.map((image) => [image.viewId, image.token])).toEqual([
      ['anna-master', '@Image1'], ['tomas-master', '@Element1'], ['tomas-profile', '@Element1'], ['tomas-body', '@Element1'],
    ]);
    expect(compiled.grouping).toMatchObject({ elements: [{ characterId: 'tomas', token: '@Element1', frontal: 1, angles: [2, 3] }], images: [0] });
    expect(compiled.prompt.split(CAST_LINE_SEPARATOR)[0]).toBe(`Anna is the person in @Image1. ${ANNA.description}`);
    expect(compiled.prompt.endsWith('Anna (@Image1) talks to Tomas (@Element1)')).toBe(true);
    expect(compiled.warnings).toEqual([
      { code: 'no-element', characterId: 'anna', message: 'Anna has no angle views, so Anna goes as one reference image (@Image1), not an element. Add an angle to make Anna an element.' },
    ]);
    const media = castEditMedia(compiled, ['a', 'b', 'c', 'd'], { files: [] }, editSpec(PRO));
    expect(editReferenceError(editSpec(PRO), media.references)).toBeNull();
    expect(viewsSentAlone(ANNA, elementSupport('fal', PRO)!)).toBe(1);
  });
});

describe('when slots run out', () => {
  it('blocks more characters than elements and images together', () => {
    const five = ['a', 'b', 'c', 'd', 'e'].map((id) => withAngles(id, id.toUpperCase()));
    const result = compile({ prompt: '@a @b @c @d @e on a bench', characters: five });

    expect(result).toEqual({
      ok: false,
      block: {
        code: 'too-many-characters', capacity: 4, characters: 5,
        message: 'This Model takes 4 elements and reference images together and the scene has 5 characters. Remove a character or choose a Model with more.',
      },
    });
  });

  it('counts the person\'s own elements and images against the same maximum', () => {
    const result = compile({ ...SHARED_SCENE, looseReferences: 3 });
    expect(result).toMatchObject({ ok: false, block: { code: 'too-many-characters', capacity: 1, characters: 2 } });
    if (!result.ok) expect(result.block.message).toContain('3 are your own references, which leaves 1 for 2 characters');
  });

  it('drops a look image before an element when the slots are full', () => {
    const compiled = scene({ ...SHARED_SCENE, looseReferences: 2 });
    expect(compiled.images.some((image) => image.role === 'look')).toBe(false);
    expect(compiled.dropped).toContainEqual({ characterId: 'mara', viewId: 'mara-look-rain', slot: 'look' });
    expect(compiled.warnings).toContainEqual(expect.objectContaining({ code: 'views-dropped', characterId: 'mara', sent: 4, available: 5 }));
  });

  it('keeps every element\'s first angle and shares the remaining files round-robin', () => {
    const compiled = scene({ prompt: '@Mara meets @tomas', characters: [MARA, TOMAS], looseReferences: 2, looseFiles: 10 });
    expect(compiled.images.map((image) => image.viewId)).toEqual(['mara-master', 'tomas-master', 'mara-left', 'tomas-profile', 'mara-right', 'tomas-body']);
    expect(compiled.dropped).toEqual([{ characterId: 'mara', viewId: 'mara-profile', slot: 'profile' }]);
  });

  it('blocks a scene whose elements cannot get their front view and one angle', () => {
    const result = compile({ prompt: '@Mara meets @tomas', characters: [MARA, TOMAS], looseReferences: 1, looseFiles: 13 });
    expect(result).toMatchObject({ ok: false, block: { code: 'too-many-characters' } });
    if (!result.ok) expect(result.block.message).toBe('This Model takes 16 images in one edit, and these characters need 4 beside your own 13. Remove a reference or a character.');
  });

  it('blocks a prompt that is too long once the cast lines are added', () => {
    const long = character({ id: 'long', name: 'Long', handle: 'long', description: 'x'.repeat(2490), views: [view('long-master', 'master'), view('long-left', 'three-quarter-left')] });
    expect(compile({ prompt: '@long waves', characters: [long] })).toMatchObject({ ok: false, block: { code: 'prompt-too-long', limit: 2500 } });
  });
});

describe('the picker', () => {
  it('disables a fal.ai edit without character elements, naming the cast', () => {
    expect(castDisabledReason('fal', 'kling-o3-standard-edit', ['Mara', 'Tomas'])).toBe('No character elements. Remove Mara and Tomas from the scene to use this Model.');
    expect(castDisabledReason('fal', 'kling-o3-standard-edit', [])).toBeNull();
    expect(castDisabledReason('fal', PRO, ['Mara', 'Tomas'])).toBeNull();
  });

  it('disables a Model that cannot fit everyone, saying how many to remove', () => {
    expect(castDisabledReason('fal', PRO, ['A', 'B', 'C', 'D', 'E', 'F'])).toBe('Takes up to 4 characters. Remove 2 from the scene to use this Model.');
    const small = referenceModels().reduce((least, model) => (model.capacity < least.capacity ? model : least));
    const names = Array.from({ length: small.capacity + 1 }, (_, index) => `C${index}`);
    expect(castDisabledReason(small.provider, small.modelId, names)).toBe(`Takes up to ${small.capacity} characters. Remove 1 from the scene to use this Model.`);
    expect(castDisabledReason(small.provider, small.modelId, names.slice(1))).toBeNull();
  });

  it('counts what one character alone is sent', () => {
    const support = elementSupport('fal', PRO)!;
    expect(viewsSentAlone(MARA, support)).toBe(4);
    expect(viewsSentAlone(TOMAS, support)).toBe(3);
    expect(referenceSupport('fal', PRO)).toBeNull();
  });
});

describe('catalog-wide', () => {
  // A new element Model is covered here without editing this file.
  it.each(elementModels().map((model) => [model.modelId, model] as const))('compiles a one-character edit for fal %s', (modelId, support) => {
    const compiled = scene({ prompt: '@Mara walks through a market', characters: [MARA] }, modelId);
    const spec = editSpec(modelId);

    expect(compiled.grouping?.elements).toEqual([{ characterId: 'mara', token: '@Element1', frontal: 0, angles: [1, 2, 3].slice(0, support.maxAngles) }]);
    expect(compiled.images[0]).toMatchObject({ viewId: 'mara-master', role: 'master', token: '@Element1' });
    expect(compiled.prompt.endsWith('Mara (@Element1) walks through a market')).toBe(true);
    expect(compiled.prompt).toContain(MARA.description);
    expect(compiled.images.length).toBe(viewsSentAlone(MARA, support));
    expect(compiled.images.length).toBeLessThanOrEqual(support.fileCapacity);
    const media = castEditMedia(compiled, compiled.images.map((image) => image.viewId), { files: [] }, spec);
    expect(editReferenceError(spec, media.references)).toBeNull();
  });
});

describe('rerolling an edit', () => {
  it('is not offered, because the source clip is not kept', () => {
    const cast = scene(SHARED_SCENE).cast!;
    const record = { id: 'fal-1', kind: 'video', provider: 'fal', modelId: PRO, inputMode: 'edit', prompt: 'x', controlValues: {}, cast } as unknown as GalleryRecord;
    expect(rerollFromRecord(record)).toBeNull();
    expect(rerollFromRecord({ ...record, inputMode: 'reference' })).not.toBeNull();
    const request = { provider: 'fal', modelId: PRO, mediaType: 'video', inputMode: 'edit', prompt: 'x', values: {}, referenceIds: [], cast } as CloudJobRequest;
    expect(rerollFromAsset({ id: 'asset', metadata: request })).toBeNull();
  });
});
