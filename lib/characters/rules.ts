// lib/characters/rules.ts
/**
 * What a character may hold and how it may change. Pure, and shared by the
 * browser store and the Worker, so a guest's browser and an account refuse the
 * same things with the same sentences.
 *
 * The two rules everything else leans on:
 * - The master image is fixed at creation. A different face is a different character.
 * - A locked description is sent word for word in every shot, so it cannot change.
 */
import { handleError } from './handle';
import { admissionThreshold, admitsView } from './thresholds';
import {
  ANGLE_SLOTS,
  CHARACTER_ORIGINS,
  VIEW_ORIGINS,
  VIEW_SLOTS,
  needsRealPersonConsent,
  type Character,
  type CharacterLook,
  type CharacterOrigin,
  type CharacterView,
  type ViewSlot,
} from './types';

export const MAX_NAME_LENGTH = 80;
/** "One short paragraph about the face, hair and build." */
export const MAX_DESCRIPTION_LENGTH = 1200;
export const MAX_LOOKS = 12;
export const MAX_LOOK_LABEL_LENGTH = 60;
export const MAX_LOOK_DESCRIPTION_LENGTH = 600;
/** Long edge a view is scaled down to before it is stored. */
export const VIEW_MAX_EDGE = 2048;
/**
 * Per-view ceiling. The same number as a staged job input (`MAX_INPUT_BYTES`
 * in `cloud/src/uploads.ts`), because a view is copied into one when an agent
 * generates with the character. A view scaled to `VIEW_MAX_EDGE` is far smaller.
 */
export const MAX_VIEW_BYTES = 20_000_000;
export const VIEW_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** Characters one owner may hold. A bound on the list, not a product limit anyone should meet. */
export const MAX_CHARACTERS = 200;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export type CharacterRuleCode =
  | 'invalid_character'
  | 'invalid_handle'
  | 'handle_taken'
  | 'consent_required'
  | 'master_locked'
  | 'description_locked'
  | 'slot_taken'
  | 'below_admission'
  | 'invalid_view'
  | 'invalid_look';

export class CharacterRuleError extends Error {
  constructor(message: string, public readonly code: CharacterRuleCode) {
    super(message);
    this.name = 'CharacterRuleError';
  }
}

export function isCharacterId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function isViewMimeType(value: unknown): value is (typeof VIEW_MIME_TYPES)[number] {
  return (VIEW_MIME_TYPES as readonly unknown[]).includes(value);
}

function fail(message: string, code: CharacterRuleCode): never {
  throw new CharacterRuleError(message, code);
}

export function assertName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name.trim() || name.length > MAX_NAME_LENGTH) {
    fail(`Give the character a name of up to ${MAX_NAME_LENGTH} characters.`, 'invalid_character');
  }
}

export function assertHandle(handle: unknown): asserts handle is string {
  const error = typeof handle === 'string' ? handleError(handle) : 'Add a handle.';
  if (error) fail(error, 'invalid_handle');
}

export function assertDescription(description: unknown): asserts description is string {
  if (typeof description !== 'string' || description.length > MAX_DESCRIPTION_LENGTH) {
    fail(`Keep the description to ${MAX_DESCRIPTION_LENGTH.toLocaleString('en-US')} characters or fewer.`, 'invalid_character');
  }
}

/**
 * The real-person consent checkbox gates saving for a character that starts
 * from photos or one image. A text start has no likeness to consent to.
 */
export function assertConsent(origin: CharacterOrigin, realPersonConsentAt: unknown): void {
  if (!needsRealPersonConsent(origin)) return;
  if (typeof realPersonConsentAt !== 'number' || !Number.isFinite(realPersonConsentAt) || realPersonConsentAt <= 0) {
    fail('Confirm that you may use this person\'s likeness before saving.', 'consent_required');
  }
}

type ViewShape = Omit<CharacterView, 'blob'>;

/** One view's own fields. Whether it may join a given character is `assertViewJoins`. */
export function assertViewShape(view: unknown): asserts view is ViewShape {
  const item = view as Partial<ViewShape> | null;
  if (
    !item || typeof item !== 'object' || !isCharacterId(item.id) ||
    !VIEW_SLOTS.includes(item.slot as ViewSlot) || !VIEW_ORIGINS.includes(item.origin as ViewShape['origin']) ||
    !isViewMimeType(item.mimeType) ||
    !Number.isSafeInteger(item.bytes) || Number(item.bytes) <= 0 || Number(item.bytes) > MAX_VIEW_BYTES ||
    !Number.isSafeInteger(item.width) || !Number.isSafeInteger(item.height) ||
    Number(item.width) <= 0 || Number(item.height) <= 0 || Number(item.width) > 16_384 || Number(item.height) > 16_384 ||
    !(item.match === null || (typeof item.match === 'number' && Number.isFinite(item.match) && item.match >= -1 && item.match <= 1)) ||
    !Number.isFinite(item.addedAt)
  ) {
    fail('Use a PNG, JPEG or WebP image up to 20 MB for each view.', 'invalid_view');
  }
}

/**
 * Whether a view may join a character that already holds `existing`.
 *
 * A stated match must clear the slot's admission bar. A null match is allowed:
 * a full-body image with no usable face is an outfit reference, and an
 * illustrated character may never be detected at all. Both are kept and shown
 * as "not face-checked" rather than refused.
 */
export function assertViewJoins(view: ViewShape, existing: readonly Pick<CharacterView, 'id' | 'slot'>[]): void {
  if (existing.some((item) => item.id === view.id)) fail('This view is already part of the character.', 'invalid_view');
  if (view.slot === 'master') fail('The master image is locked. A different face is a different character.', 'master_locked');
  if (view.slot === 'look') return;
  if (existing.some((item) => item.slot === view.slot)) fail('That angle already has an image. Remove it first.', 'slot_taken');
  // A generated angle or a promoted result frame has only its score to guard
  // against drift creep, so it joins only with one (lib/characters/admission.ts).
  if (view.match === null && (view.origin === 'ai-fill' || view.origin === 'result-frame')) {
    fail('A generated or promoted view joins only with a match score against the master image.', 'below_admission');
  }
  if (view.match !== null && !admitsView(view.match, view.slot)) {
    fail(
      `This image does not look enough like the master image (match ${view.match.toFixed(2)}, needs ${admissionThreshold(view.slot).toFixed(2)}).`,
      'below_admission'
    );
  }
}

export function assertLooks(looks: unknown, views: readonly Pick<CharacterView, 'id' | 'slot'>[]): asserts looks is CharacterLook[] {
  if (!Array.isArray(looks) || looks.length > MAX_LOOKS) fail(`Add up to ${MAX_LOOKS} looks.`, 'invalid_look');
  const seen = new Set<string>();
  const usedViews = new Set<string>();
  for (const look of looks as Partial<CharacterLook>[]) {
    if (
      !look || typeof look !== 'object' || !isCharacterId(look.id) || seen.has(look.id) ||
      typeof look.label !== 'string' || !look.label.trim() || look.label.length > MAX_LOOK_LABEL_LENGTH ||
      typeof look.description !== 'string' || look.description.length > MAX_LOOK_DESCRIPTION_LENGTH
    ) {
      fail('Each look needs a label and a short outfit description.', 'invalid_look');
    }
    seen.add(look.id);
    if (look.viewId === undefined || look.viewId === null) continue;
    const view = views.find((item) => item.id === look.viewId);
    // Only an outfit image. Pointing a look at an identity view would let an
    // edit of the look reach the master.
    if (!view || view.slot !== 'look' || usedViews.has(view.id)) fail('A look\'s image must be its own outfit image.', 'invalid_look');
    usedViews.add(view.id);
  }
}

/** Everything a new character must satisfy before any storage sees it. */
export function assertNewCharacter(
  character: Pick<Character, 'id' | 'handle' | 'name' | 'origin' | 'description' | 'masterViewId' | 'realPersonConsentAt' | 'looks'> & { views: readonly ViewShape[] }
): void {
  if (!isCharacterId(character.id)) fail('This character has no usable id.', 'invalid_character');
  assertName(character.name);
  assertHandle(character.handle);
  if (!CHARACTER_ORIGINS.includes(character.origin)) fail('Choose how this character starts.', 'invalid_character');
  assertDescription(character.description);
  assertConsent(character.origin, character.realPersonConsentAt);
  if (!Array.isArray(character.views) || character.views.length === 0) fail('Add a master image first.', 'invalid_view');
  const accepted: ViewShape[] = [];
  let masters = 0;
  for (const view of character.views) {
    assertViewShape(view);
    if (view.slot === 'master') {
      masters += 1;
      if (accepted.some((item) => item.id === view.id)) fail('This view is already part of the character.', 'invalid_view');
    } else {
      assertViewJoins(view, accepted);
    }
    accepted.push(view);
  }
  const master = accepted.find((view) => view.id === character.masterViewId);
  if (masters !== 1 || !master || master.slot !== 'master') fail('A character has exactly one master image.', 'invalid_view');
  assertLooks(character.looks, accepted);
}

/** Fields a saved character may change. The master and a locked description are not among them. */
export interface CharacterEdit {
  name?: string;
  handle?: string;
  /** Only while the description is not locked. */
  description?: string;
  /** Locks the description as it stands (after `description`, when both are given). One way. */
  lockDescription?: boolean;
  /** Replaces the whole list. */
  looks?: CharacterLook[];
}

/** Validates an edit against the saved character. Throws the sentence to show. */
export function assertCharacterEdit(
  existing: Pick<Character, 'descriptionLockedAt' | 'description'> & { views: readonly Pick<CharacterView, 'id' | 'slot'>[] },
  edit: CharacterEdit
): void {
  if (edit.name !== undefined) assertName(edit.name);
  if (edit.handle !== undefined) assertHandle(edit.handle);
  if (edit.description !== undefined) {
    if (existing.descriptionLockedAt !== null && edit.description !== existing.description) {
      fail('The description is locked. It is sent word for word in every shot.', 'description_locked');
    }
    assertDescription(edit.description);
  }
  if (edit.lockDescription && !(edit.description ?? existing.description).trim()) {
    fail('Write a description before locking it.', 'invalid_character');
  }
  if (edit.looks !== undefined) assertLooks(edit.looks, existing.views);
}

/** The angle slots a character has not filled yet, in the fixed order. */
export function emptyAngleSlots(views: readonly Pick<CharacterView, 'slot'>[]): ViewSlot[] {
  return ANGLE_SLOTS.filter((slot) => !views.some((view) => view.slot === slot));
}
