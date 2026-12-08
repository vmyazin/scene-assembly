// tests/characters/rules.test.ts
import { describe, expect, it } from 'vitest';

import { CharacterRuleError, assertCharacterEdit, assertConsent, assertNewCharacter, assertViewJoins, emptyAngleSlots } from '@/lib/characters/rules';
import { consistencyStrength, needsRealPersonConsent } from '@/lib/characters/types';

import { MARA, character, view } from './fixtures';

const code = (run: () => void) => {
  try {
    run();
  } catch (error) {
    if (error instanceof CharacterRuleError) return error.code;
    throw error;
  }
  return null;
};

describe('real-person consent', () => {
  it('gates saving for a character that starts from photos or one image', () => {
    for (const origin of ['photos', 'one-image'] as const) {
      expect(needsRealPersonConsent(origin)).toBe(true);
      expect(code(() => assertNewCharacter(character({ id: 'a', name: 'A', handle: 'a', origin, realPersonConsentAt: null })))).toBe('consent_required');
      expect(code(() => assertNewCharacter(character({ id: 'a', name: 'A', handle: 'a', origin, realPersonConsentAt: 1_700_000_000_000 })))).toBeNull();
    }
  });

  it('is not asked of a character that starts from a text description', () => {
    expect(needsRealPersonConsent('text')).toBe(false);
    expect(code(() => assertNewCharacter(character({ id: 'a', name: 'A', handle: 'a', origin: 'text', realPersonConsentAt: null })))).toBeNull();
  });

  it('needs a real timestamp, not a truthy value', () => {
    for (const value of [true, '2026-12-08', 0, Number.NaN, undefined]) expect(code(() => assertConsent('photos', value))).toBe('consent_required');
  });
});

describe('a new character', () => {
  it('accepts the fixtures', () => {
    expect(code(() => assertNewCharacter(MARA))).toBeNull();
  });

  it('needs exactly one master image, and it must be the named one', () => {
    const none = character({ id: 'a', name: 'A', handle: 'a', views: [view('x', 'profile')] });
    const two = character({ id: 'a', name: 'A', handle: 'a', views: [view('a-master', 'master'), view('other', 'master')] });
    const wrong = character({ id: 'a', name: 'A', handle: 'a', masterViewId: 'left', views: [view('m', 'master'), view('left', 'three-quarter-left')] });

    expect(code(() => assertNewCharacter(none))).toBe('invalid_view');
    expect(code(() => assertNewCharacter(two))).toBe('invalid_view');
    expect(code(() => assertNewCharacter(wrong))).toBe('invalid_view');
  });

  it('refuses a reserved handle, a missing name and an unsupported image type', () => {
    expect(code(() => assertNewCharacter(character({ id: 'a', name: 'A', handle: 'Image1' })))).toBe('invalid_handle');
    expect(code(() => assertNewCharacter(character({ id: 'a', name: '  ', handle: 'a' })))).toBe('invalid_character');
    expect(code(() => assertNewCharacter(character({ id: 'a', name: 'A', handle: 'a', views: [view('a-master', 'master', { mimeType: 'image/gif' })] })))).toBe('invalid_view');
    expect(code(() => assertNewCharacter(character({ id: 'a', name: 'A', handle: 'a', views: [view('a-master', 'master', { bytes: 20_000_001 })] })))).toBe('invalid_view');
  });

  it('lets a look point only at its own outfit image', () => {
    const look = (viewId: string) => character({
      id: 'a', name: 'A', handle: 'a',
      views: [view('a-master', 'master'), view('coat', 'look')],
      looks: [{ id: 'l', label: 'Coat', description: 'A coat.', viewId }],
    });

    expect(code(() => assertNewCharacter(look('coat')))).toBeNull();
    expect(code(() => assertNewCharacter(look('a-master')))).toBe('invalid_look');
    expect(code(() => assertNewCharacter(look('missing')))).toBe('invalid_look');
  });
});

describe('admission', () => {
  const existing = [{ id: 'm', slot: 'master' as const }, { id: 'l', slot: 'three-quarter-left' as const }];

  it('compares a new view to the master only: the bar does not move with the views already admitted', () => {
    // A character full of barely-admitted angles admits the next one on the same terms.
    const crowded = [...existing, { id: 'r', slot: 'three-quarter-right' as const }, { id: 'b', slot: 'full-body' as const }];

    expect(code(() => assertViewJoins(view('p', 'profile', { match: 0.36 }), crowded))).toBeNull();
    expect(code(() => assertViewJoins(view('p', 'profile', { match: 0.35 }), crowded))).toBe('below_admission');
    expect(code(() => assertViewJoins(view('p', 'profile', { match: 0.35 }), existing))).toBe('below_admission');
  });

  it('refuses an angle whose stated match is below 0.45, with the reason', () => {
    try {
      assertViewJoins(view('r', 'three-quarter-right', { match: 0.38 }), existing);
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(CharacterRuleError);
      expect((error as CharacterRuleError).message).toBe('This image does not look enough like the master image (match 0.38, needs 0.45).');
    }
  });

  it('keeps a view that could not be face-checked, and an outfit image', () => {
    expect(code(() => assertViewJoins(view('b', 'full-body', { match: null }), existing))).toBeNull();
    expect(code(() => assertViewJoins(view('coat', 'look', { match: null }), existing))).toBeNull();
  });

  it('never admits a second master, a second image for a filled angle, or a reused id', () => {
    expect(code(() => assertViewJoins(view('m2', 'master'), existing))).toBe('master_locked');
    expect(code(() => assertViewJoins(view('l2', 'three-quarter-left', { match: 0.9 }), existing))).toBe('slot_taken');
    expect(code(() => assertViewJoins(view('l', 'profile', { match: 0.9 }), existing))).toBe('invalid_view');
  });
});

describe('editing', () => {
  it('refuses to change a locked description, and allows one that is not locked yet', () => {
    expect(code(() => assertCharacterEdit(MARA, { description: 'Someone else entirely.' }))).toBe('description_locked');
    expect(code(() => assertCharacterEdit(MARA, { description: MARA.description, name: 'Mara O.' }))).toBeNull();
    expect(code(() => assertCharacterEdit({ ...MARA, descriptionLockedAt: null }, { description: 'A new draft.', lockDescription: true }))).toBeNull();
    expect(code(() => assertCharacterEdit({ ...MARA, descriptionLockedAt: null, description: '' }, { lockDescription: true }))).toBe('invalid_character');
  });

  it('refuses a reserved handle on rename', () => {
    expect(code(() => assertCharacterEdit(MARA, { handle: 'video_2' }))).toBe('invalid_handle');
  });
});

describe('strength and empty slots', () => {
  it('reads Good with a master, Great at three views, Best at five', () => {
    const views = [view('m', 'master'), view('l', 'three-quarter-left'), view('r', 'three-quarter-right'), view('p', 'profile'), view('b', 'full-body')];

    expect(consistencyStrength([])).toBe('none');
    expect(consistencyStrength(views.slice(0, 1))).toBe('good');
    expect(consistencyStrength(views.slice(0, 2))).toBe('good');
    expect(consistencyStrength(views.slice(0, 3))).toBe('great');
    expect(consistencyStrength(views.slice(0, 4))).toBe('great');
    expect(consistencyStrength(views)).toBe('best');
    // An outfit image is not an identity view.
    expect(consistencyStrength([...views.slice(0, 2), view('coat', 'look')])).toBe('good');
  });

  it('lists the angles still to fill, in the fixed order', () => {
    expect(emptyAngleSlots(MARA.views)).toEqual(['full-body']);
    expect(emptyAngleSlots([view('m', 'master')])).toEqual(['three-quarter-left', 'three-quarter-right', 'profile', 'full-body']);
  });
});
