// tests/characters/fixtures.ts
/**
 * Characters and one scene shared by the browser tests and, through a relative
 * import, the Worker's tests, so "the MCP tools compile exactly as the UI
 * does" is checked against the same input on both sides.
 *
 * Relative imports only, for that reason. Everything here is synthetic: no
 * image bytes, and no real person.
 */
import type { CastMember, Character, CharacterLook, CharacterView, ViewSlot } from '../../lib/characters/types';

export function view(id: string, slot: ViewSlot, overrides: Partial<CharacterView> = {}): CharacterView {
  return {
    id,
    slot,
    mimeType: 'image/webp',
    bytes: 1200,
    width: 1024,
    height: 1024,
    origin: 'upload',
    match: slot === 'master' || slot === 'look' ? null : 0.62,
    addedAt: 1_700_000_000_000,
    ...overrides,
  };
}

export function character(overrides: Partial<Character> & Pick<Character, 'id' | 'name' | 'handle'>): Character {
  const masterViewId = overrides.masterViewId ?? `${overrides.id}-master`;
  return {
    origin: 'text',
    description: `${overrides.name} has short dark hair and a narrow face.`,
    descriptionLockedAt: 1_700_000_000_000,
    masterViewId,
    masterLockedAt: 1_700_000_000_000,
    views: [view(masterViewId, 'master')],
    looks: [],
    realPersonConsentAt: null,
    voiceConsentAt: null,
    visibility: 'private',
    scorer: null,
    providerMedia: [],
    revision: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

export const RAIN_COAT: CharacterLook = {
  id: 'look-rain',
  label: 'Rain coat',
  description: 'A long yellow rain coat over a grey sweater.',
  viewId: 'mara-look-rain',
};

/** Master, three angles and one outfit image. */
export const MARA = character({
  id: 'mara',
  name: 'Mara',
  handle: 'Mara',
  description: 'Mara is in her thirties, with short dark hair, a narrow face and a slight build.',
  views: [
    view('mara-master', 'master'),
    view('mara-left', 'three-quarter-left'),
    view('mara-right', 'three-quarter-right'),
    view('mara-profile', 'profile'),
    view('mara-look-rain', 'look'),
  ],
  looks: [RAIN_COAT],
});

/** Master and two angles, no looks. */
export const TOMAS = character({
  id: 'tomas',
  name: 'Tomas',
  handle: 'tomas',
  description: 'Tomas is tall, in his fifties, with a grey beard.',
  views: [view('tomas-master', 'master'), view('tomas-profile', 'profile'), view('tomas-body', 'full-body')],
});

/** The scene the spec draws: one explicit cast member with a look, one named only by handle. */
export const SHARED_SCENE: { prompt: string; cast: CastMember[]; characters: Character[] } = {
  prompt: '@Mara hands @Tomas the umbrella outside the station.',
  cast: [{ characterId: 'mara', lookId: 'look-rain' }],
  characters: [MARA, TOMAS],
};
