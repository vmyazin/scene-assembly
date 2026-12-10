// tests/characters/compile.test.ts
import { describe, expect, it } from 'vitest';

import {
  CAST_LINE_SEPARATOR,
  castDisabledReason,
  compileScene,
  referenceModels,
  referenceSupport,
  resolveCast,
  viewsSentAlone,
  type CompiledScene,
  type CompileInput,
  type ReferenceSupport,
} from '@/lib/characters/compile';
import { MAX_JOB_REFERENCE_IDS } from '@/lib/account/contracts';
import { PROVIDER_MODELS } from '@/lib/providers/catalog';
import { clipToken } from '@/lib/providers/reference-clips';
import type { ProviderId, VideoPromptSyntax } from '@/lib/providers/types';

import { MARA, RAIN_COAT, SHARED_SCENE, TOMAS, character, view } from './fixtures';

/**
 * A Model read from the catalog by what it declares, so the tests follow the catalog.
 * One that sends its images inline unless `byId` asks for one whose views go as
 * cached media ids (and so compile against the vendor maximum).
 */
function modelWith(syntax: VideoPromptSyntax | undefined, capacity?: number, byId = false): ReferenceSupport {
  const fits = (model: ReferenceSupport) => model.promptSyntax === syntax && (capacity === undefined || model.capacity === capacity);
  // Only Runware's Kling writes `<<<image_1>>>`, and it sends by id: any Model with the syntax then.
  const found = referenceModels().find((model) => fits(model) && model.sendsById === byId) ?? referenceModels().find(fits);
  if (!found) throw new Error(`No reference Model declares ${syntax ?? 'no syntax'}${capacity ? ` with ${capacity} slots` : ''}.`);
  return found;
}

function compile(model: ReferenceSupport, input: Omit<CompileInput, 'provider' | 'modelId'>) {
  return compileScene({ provider: model.provider, modelId: model.modelId, ...input });
}

function scene(model: ReferenceSupport, input: Omit<CompileInput, 'provider' | 'modelId'>): CompiledScene {
  const result = compile(model, input);
  if (!result.ok) throw new Error(`Expected a compiled scene, got ${result.block.code}: ${result.block.message}`);
  return result;
}

/** Mara with only her three identity views, as in the spec's table. */
const MARA_THREE = character({
  id: 'mara',
  name: 'Mara',
  handle: 'Mara',
  description: MARA.description,
  views: [view('mara-master', 'master'), view('mara-left', 'three-quarter-left'), view('mara-right', 'three-quarter-right')],
});

describe('prompt tokens per promptSyntax', () => {
  const cases: [VideoPromptSyntax | undefined, string, string, string][] = [
    ['image-index', 'Image 1', 'Image 2', 'Image 3'],
    ['at-image-index', '@Image1', '@Image2', '@Image3'],
    ['at-image-underscore-index', '@image_1', '@image_2', '@image_3'],
    ['triple-angle', '<<<image_1>>>', '<<<image_2>>>', '<<<image_3>>>'],
    // A Model that declares no syntax falls back to `Image N`, as clipToken does.
    [undefined, 'Image 1', 'Image 2', 'Image 3'],
  ];

  it.each(cases)('%s writes the cast line and the handle with its own tokens', (syntax, first, second, third) => {
    const compiled = scene(modelWith(syntax), { prompt: '@Mara walks through a market', characters: [MARA_THREE] });

    expect(compiled.prompt).toBe(
      `Mara is the person in ${first}, also shown in ${second} and ${third}. ${MARA.description}${CAST_LINE_SEPARATOR}Mara (${first}) walks through a market`
    );
    expect(compiled.images.map((image) => image.token)).toEqual([first, second, third]);
    expect(compiled.members[0].masterToken).toBe(first);
  });

  it('uses the token the reference tray already shows', () => {
    for (const model of referenceModels()) {
      const compiled = scene(model, { prompt: '@Mara waves', characters: [MARA_THREE] });
      compiled.images.forEach((image, index) => expect(image.token).toBe(clipToken(model.promptSyntax, 'Image', index)));
    }
  });
});

describe('which views are sent', () => {
  const wide = modelWith('at-image-underscore-index', 10);

  it('sends every master first, in cast order', () => {
    const compiled = scene(wide, { prompt: 'A walk', cast: [{ characterId: 'tomas' }, { characterId: 'mara' }], characters: [MARA, TOMAS] });

    expect(compiled.images.slice(0, 2).map((image) => [image.viewId, image.role])).toEqual([
      ['tomas-master', 'master'],
      ['mara-master', 'master'],
    ]);
    expect(compiled.images.map((image) => image.index)).toEqual(compiled.images.map((_, index) => index));
  });

  it('then each selected look, then angles one per character per round in the fixed slot order', () => {
    const anna = character({
      id: 'anna', name: 'Anna', handle: 'anna',
      // Stored out of order on purpose: the slot decides, not the array.
      views: [view('anna-body', 'full-body'), view('anna-profile', 'profile'), view('anna-master', 'master'), view('anna-right', 'three-quarter-right'), view('anna-left', 'three-quarter-left')],
    });
    const compiled = scene(wide, {
      prompt: 'A walk',
      cast: [{ characterId: 'anna' }, { characterId: 'tomas' }, { characterId: 'mara', lookId: RAIN_COAT.id }],
      characters: [anna, TOMAS, MARA],
    });

    expect(compiled.images.map((image) => image.viewId)).toEqual([
      'anna-master', 'tomas-master', 'mara-master',
      'mara-look-rain',
      'anna-left', 'tomas-profile', 'mara-left',
      'anna-right', 'tomas-body', 'mara-right',
    ]);
    // Ten slots, thirteen views: the ones still waiting their turn are left out.
    expect(compiled.dropped.map((item) => item.viewId)).toEqual(['anna-profile', 'mara-profile', 'anna-body']);
    expect(compiled.dropped.some((item) => item.slot === 'master')).toBe(false);
  });

  it('does not send a look image for a look that was not selected', () => {
    const compiled = scene(wide, { prompt: '@Mara waves', characters: [MARA] });

    expect(compiled.images.some((image) => image.role === 'look')).toBe(false);
    expect(compiled.prompt).not.toContain(RAIN_COAT.description);
    expect(compiled.members[0].viewsAvailable).toBe(4);
  });
});

describe('capacity', () => {
  const five = modelWith('image-index', 5);

  it('counts the references the person attached themselves', () => {
    const full = character({
      id: 'mara', name: 'Mara', handle: 'Mara', masterViewId: 'm',
      views: [view('m', 'master'), view('l', 'three-quarter-left'), view('r', 'three-quarter-right'), view('p', 'profile'), view('b', 'full-body')],
    });
    const compiled = scene(five, { prompt: '@Mara waves', characters: [full], looseReferences: 2 });

    expect(compiled.capacity).toBe(3);
    expect(compiled.images.map((image) => image.viewId)).toEqual(['m', 'l', 'r']);
    expect(compiled.dropped.map((item) => item.viewId)).toEqual(['p', 'b']);
    // Cast images come first; the person's own references follow them.
    expect(compiled.looseReferenceOffset).toBe(3);
    expect(compiled.warnings).toContainEqual({ code: 'views-dropped', characterId: 'mara', sent: 3, available: 5, message: 'Mara: 3 of 5 views sent' });
    expect(compiled.members[0]).toMatchObject({ viewsSent: 3, viewsAvailable: 5 });
  });

  it('runs with a note when the masters fit and the angles do not', () => {
    const compiled = scene(five, { prompt: 'A walk', cast: [{ characterId: 'mara' }, { characterId: 'tomas' }], characters: [MARA, TOMAS] });

    expect(compiled.images).toHaveLength(5);
    expect(compiled.warnings.map((warning) => warning.message)).toEqual(['Mara: 3 of 4 views sent', 'Tomas: 2 of 3 views sent']);
  });

  it('blocks a scene with more characters than slots', () => {
    const six = Array.from({ length: 6 }, (_, index) => character({ id: `c${index}`, name: `Person ${index}`, handle: `person_${String.fromCharCode(97 + index)}` }));
    const result = compile(five, { prompt: 'A crowd', cast: six.map((item) => ({ characterId: item.id })), characters: six });

    expect(result).toEqual({
      ok: false,
      block: {
        code: 'too-many-characters',
        capacity: 5,
        characters: 6,
        message: 'This Model takes 5 reference images and the scene has 6 characters. Remove a character or choose a Model with more.',
      },
    });
  });

  it('blocks more than ten characters even where the Model takes more references by id', () => {
    const eleven = Array.from({ length: 11 }, (_, index) => character({ id: `c${index}`, name: `Person ${index}`, handle: `person_${String.fromCharCode(97 + index)}` }));
    const result = compileScene({ provider: 'runware', modelId: 'bytedance:seedance@2.5', prompt: 'A crowd', cast: eleven.map((item) => ({ characterId: item.id })), characters: eleven });
    expect(result).toMatchObject({ ok: false, block: { code: 'too-many-characters', capacity: 10, characters: 11, message: 'A scene can have up to 10 characters, so each one can be checked against its master image. Remove 1.' } });
    const ten = compileScene({ provider: 'runware', modelId: 'bytedance:seedance@2.5', prompt: 'A crowd', cast: eleven.slice(0, 10).map((item) => ({ characterId: item.id })), characters: eleven });
    expect(ten.ok).toBe(true);
  });

  it('says so when the person\'s own references are what leaves too few slots', () => {
    const result = compile(five, { prompt: '@Mara and @tomas talk', characters: [MARA, TOMAS], looseReferences: 4 });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.block.message).toBe('This Model takes 5 reference images. 4 are your own references, which leaves 1 for 2 characters. Remove a reference or a character, or choose a Model with more.');
    }
  });

  it('blocks a prompt that is too long once the cast is added, naming the overage', () => {
    const limited = referenceModels().find((model) => model.maxPromptLength);
    if (!limited) throw new Error('No reference Model declares a prompt limit.');
    const limit = limited.maxPromptLength!;
    const written = `@Mara ${'x'.repeat(limit - 40)}`;
    expect(written.length).toBeLessThan(limit); // fine as written; the cast line is what tips it over
    const result = compile(limited, { prompt: written, characters: [MARA_THREE] });

    expect(result.ok).toBe(false);
    if (!result.ok && result.block.code === 'prompt-too-long') {
      expect(result.block.limit).toBe(limit);
      expect(result.block.overage).toBeGreaterThan(0);
      expect(result.block.message).toContain(`${result.block.overage.toLocaleString('en-US')} over the ${limit.toLocaleString('en-US')}`);
    } else {
      throw new Error('Expected the prompt-too-long block.');
    }
  });

  it('warns when a Model with no token syntax gets more than one character', () => {
    const plain = modelWith(undefined);
    const two = scene(plain, { prompt: '@Mara meets @tomas', characters: [MARA, TOMAS] });
    const one = scene(plain, { prompt: '@Mara waves', characters: [MARA, TOMAS] });

    expect(two.warnings).toContainEqual({ code: 'no-token-syntax', message: 'This Model cannot be told which image is which person.' });
    expect(one.warnings.some((warning) => warning.code === 'no-token-syntax')).toBe(false);
  });
});

describe('descriptions', () => {
  it('emits the locked description and the look description byte for byte', () => {
    const description = '  Mara — 30s;\tshort  dark hair,\n"narrow" face. Ünïcode ✓ $1 $& \\n  ';
    const lookDescription = 'Yellow coat,  double-spaced; $2 trailing space ';
    const odd = character({
      id: 'mara', name: 'Mara', handle: 'Mara', description,
      looks: [{ id: 'look', label: 'Coat', description: lookDescription }],
    });
    const compiled = scene(modelWith('image-index'), { prompt: '@Mara waves', cast: [{ characterId: 'mara', lookId: 'look' }], characters: [odd] });

    expect(compiled.prompt).toBe(`Mara is the person in Image 1. ${description} ${lookDescription}${CAST_LINE_SEPARATOR}Mara (Image 1) waves`);
  });

  it('names the outfit image by its token when the selected look has one', () => {
    const compiled = scene(modelWith('at-image-index'), SHARED_SCENE);

    expect(compiled.prompt.split(CAST_LINE_SEPARATOR)).toEqual([
      `Mara is the person in @Image1, also shown in @Image4. ${MARA.description} Mara's outfit is shown in @Image3. ${RAIN_COAT.description}`,
      `Tomas is the person in @Image2, also shown in @Image5. ${TOMAS.description}`,
      'Mara (@Image1) hands Tomas (@Image2) the umbrella outside the station.',
    ]);
  });

  it('leaves out the description sentence when there is none', () => {
    const blank = character({ id: 'mara', name: 'Mara', handle: 'Mara', description: '' });
    const compiled = scene(modelWith('image-index'), { prompt: '@Mara waves', characters: [blank] });

    expect(compiled.prompt).toBe(`Mara is the person in Image 1.${CAST_LINE_SEPARATOR}Mara (Image 1) waves`);
  });
});

describe('@handle parsing', () => {
  const model = modelWith('at-image-index');

  it('leaves vendor tokens and unknown @words exactly as written', () => {
    const prompt = '@Mara stands by @Image1 while @Video1 plays, @nobody watches, mail a@Mara.test and @@Mara';
    const compiled = scene(model, { prompt, characters: [MARA, TOMAS] });

    expect(compiled.prompt.split(CAST_LINE_SEPARATOR).at(-1)).toBe(
      'Mara (@Image1) stands by @Image1 while @Video1 plays, @nobody watches, mail a@Mara.test and @@Mara'
    );
    expect(compiled.members.map((member) => member.characterId)).toEqual(['mara']);
  });

  it('never resolves a vendor token, even when a stored handle collides with one', () => {
    const impostor = character({ id: 'x', name: 'Impostor', handle: 'Image1' });

    expect(scene(model, { prompt: 'Look at @Image1 and @image_2', characters: [impostor] })).toMatchObject({ prompt: 'Look at @Image1 and @image_2', images: [], members: [] });
  });

  it('matches handles without regard to case, and replaces every mention', () => {
    const compiled = scene(model, { prompt: '@mara waves. @MARA smiles at @Tomas, and @tomas nods.', characters: [MARA, TOMAS] });

    expect(compiled.prompt.split(CAST_LINE_SEPARATOR).at(-1)).toBe('Mara (@Image1) waves. Mara (@Image1) smiles at Tomas (@Image2), and Tomas (@Image2) nods.');
  });

  it('stops a handle at punctuation', () => {
    const compiled = scene(model, { prompt: "@Mara's coat, then @Mara.", characters: [MARA] });

    expect(compiled.prompt.split(CAST_LINE_SEPARATOR).at(-1)).toBe("Mara (@Image1)'s coat, then Mara (@Image1).");
  });
});

describe('the cast', () => {
  const model = modelWith('image-index');

  it('is the explicit picks in order, then handles in the order they first appear', () => {
    const resolved = resolveCast('@tomas greets @Mara and @tomas', [{ characterId: 'mara', lookId: RAIN_COAT.id }, { characterId: 'mara' }], [MARA, TOMAS]);

    expect(resolved.ok && resolved.members.map((member) => [member.character.id, member.lookId])).toEqual([['mara', RAIN_COAT.id], ['tomas', undefined]]);
  });

  it('gives a character from the cast strip a cast line even when the prompt never names them', () => {
    const compiled = scene(model, { prompt: 'Rain on an empty street', cast: [{ characterId: 'tomas' }], characters: [MARA, TOMAS] });

    expect(compiled.prompt).toBe(`Tomas is the person in Image 1, also shown in Image 2 and Image 3. ${TOMAS.description}${CAST_LINE_SEPARATOR}Rain on an empty street`);
  });

  it('gives typing a handle and adding a chip the same images', () => {
    const typed = scene(model, { prompt: '@Mara waves', characters: [MARA] });
    const picked = scene(model, { prompt: '@Mara waves', cast: [{ characterId: 'mara' }], characters: [MARA] });

    expect(picked).toEqual(typed);
  });

  it('refuses a character or a look that does not exist', () => {
    expect(compile(model, { prompt: 'x', cast: [{ characterId: 'ghost' }], characters: [MARA] })).toMatchObject({ ok: false, block: { code: 'unknown-character', characterId: 'ghost' } });
    expect(compile(model, { prompt: 'x', cast: [{ characterId: 'mara', lookId: 'nope' }], characters: [MARA] })).toMatchObject({ ok: false, block: { code: 'unknown-look', lookId: 'nope' } });
  });

  it('refuses a character whose master image is missing', () => {
    const headless = character({ id: 'mara', name: 'Mara', handle: 'Mara', views: [view('mara-left', 'three-quarter-left')] });

    expect(compile(model, { prompt: '@Mara waves', characters: [headless] })).toMatchObject({ ok: false, block: { code: 'no-master' } });
  });

  it('records what the result should remember: the prompt as written and the exact views sent', () => {
    const compiled = scene(modelWith('at-image-index'), SHARED_SCENE);

    expect(compiled.cast).toEqual({
      prompt: SHARED_SCENE.prompt,
      members: [
        { characterId: 'mara', name: 'Mara', handle: 'Mara', lookId: RAIN_COAT.id, viewIds: ['mara-master', 'mara-look-rain', 'mara-left'] },
        { characterId: 'tomas', name: 'Tomas', handle: 'tomas', viewIds: ['tomas-master', 'tomas-profile'] },
      ],
    });
    expect(compiled.prompt).not.toBe(SHARED_SCENE.prompt);
  });

  it('is deterministic for the same input', () => {
    const model25 = modelWith('at-image-index');

    expect(scene(model25, SHARED_SCENE)).toEqual(scene(model25, structuredClone(SHARED_SCENE)));
  });
});

describe('Models without reference images', () => {
  const incapable = (Object.keys(PROVIDER_MODELS) as ProviderId[])
    .flatMap((provider) => PROVIDER_MODELS[provider].map((model) => ({ provider, model })))
    .filter(({ model }) => model.kind === 'video' && !model.videoInputs?.reference);

  it('are disabled with a reason while a cast is present, and selectable when it is not', () => {
    expect(incapable.length).toBeGreaterThan(0);
    for (const { provider, model } of incapable) {
      expect(referenceSupport(provider, model.id)).toBeNull();
      expect(castDisabledReason(provider, model.id, ['Mara'])).toBe('No reference images. Remove Mara from the scene to use this Model.');
      expect(castDisabledReason(provider, model.id, [])).toBeNull();
    }
  });

  it('names everyone in the scene', () => {
    const { provider, model } = incapable[0];

    expect(castDisabledReason(provider, model.id, ['Mara', 'Tomas'])).toBe('No reference images. Remove Mara and Tomas from the scene to use this Model.');
    expect(castDisabledReason(provider, model.id, ['Mara', 'Tomas', 'Anna'])).toBe('No reference images. Remove Mara, Tomas and Anna from the scene to use this Model.');
  });

  it('covers Providers that have no reference Mode at all', () => {
    for (const provider of ['fal', 'kie', 'comet', 'gemini', 'not-a-provider']) {
      expect(castDisabledReason(provider, 'any-model', ['Mara'])).toBe('No reference images. Remove Mara from the scene to use this Model.');
    }
  });

  it('block a scene with a cast, and pass a scene without one through untouched', () => {
    const { provider, model } = incapable[0];

    expect(compileScene({ provider, modelId: model.id, prompt: '@Mara waves', characters: [MARA] })).toEqual({
      ok: false,
      block: { code: 'no-references', message: 'No reference images. Remove Mara from the scene to use this Model.' },
    });
    expect(compileScene({ provider, modelId: model.id, prompt: 'A quiet ocean, @Image1 style', characters: [MARA] })).toEqual({
      ok: true, prompt: 'A quiet ocean, @Image1 style', images: [], members: [], dropped: [], warnings: [], capacity: 0, looseReferenceOffset: 0,
      sendsById: false, inlineCapacity: 0,
    });
  });
});

describe('catalog-wide', () => {
  const declared = (Object.keys(PROVIDER_MODELS) as ProviderId[]).flatMap((provider) =>
    PROVIDER_MODELS[provider].filter((model) => model.videoInputs?.reference).map((model) => ({ provider, model }))
  );

  it('finds every Model that declares videoInputs.reference, and no other', () => {
    expect(declared.length).toBeGreaterThan(0);
    expect(referenceModels().map((model) => `${model.provider}/${model.modelId}`).sort()).toEqual(declared.map(({ provider, model }) => `${provider}/${model.id}`).sort());
  });

  it('covers every promptSyntax the catalog uses, and a Model with none', () => {
    const syntaxes = new Set(referenceModels().map((model) => model.promptSyntax));

    for (const syntax of ['image-index', 'at-image-index', 'at-image-underscore-index', 'triple-angle', undefined] as const) expect(syntaxes.has(syntax)).toBe(true);
  });

  // A new catalog entry is covered here without editing this file.
  it.each(declared.map(({ provider, model }) => [provider, model.id, model] as const))('compiles a one-character scene for %s %s', (provider, modelId, model) => {
    const capability = model.videoInputs!.reference!;
    const inline = capability.clientMaxImages ?? Math.min(capability.maxImages, 5);
    // Views sent as cached media ids fill the vendor maximum, up to what one account job carries.
    const byId = capability.mediaIds === true && provider === 'runware';
    const capacity = byId ? Math.max(inline, Math.min(capability.maxImages, MAX_JOB_REFERENCE_IDS)) : inline;
    const result = compileScene({ provider, modelId, prompt: '@Mara walks through a market', characters: [MARA] });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.capacity).toBe(capacity);
    expect(result.sendsById).toBe(byId);
    expect(result.inlineCapacity).toBe(inline);
    expect(result.images.length).toBe(Math.min(capacity, 4));
    expect(result.images.length).toBeLessThanOrEqual(capability.maxImages);
    expect(result.images[0]).toMatchObject({ index: 0, viewId: 'mara-master', role: 'master', token: clipToken(capability.promptSyntax, 'Image', 0) });
    expect(result.prompt).toContain(MARA.description);
    expect(result.prompt.endsWith(`Mara (${result.images[0].token}) walks through a market`)).toBe(true);
    expect(result.prompt).not.toContain('@Mara');
    expect(viewsSentAlone(MARA, referenceSupport(provider, modelId)!)).toBe(result.images.length);
  });
});
