// lib/characters/types.ts
/**
 * The character asset (docs/codex/specs/2026-12-08-character-library-design.md,
 * "Data shape").
 *
 * Relative imports only, and no browser-only API beyond `Blob`: the Worker
 * imports this folder the way it imports `lib/account/model-schema.ts`, so the
 * UI and the MCP tools read one definition.
 */

/** The master plus the four angle slots. Five views is the ceiling on purpose. */
export const ANGLE_SLOTS = ['three-quarter-left', 'three-quarter-right', 'profile', 'full-body'] as const;
export type AngleSlot = (typeof ANGLE_SLOTS)[number];
/**
 * `look` is the optional image of an outfit. It is stored as a view so its
 * bytes share one path with the others, but it is not one of the five identity
 * views: it never counts toward consistency strength and is never face-checked.
 */
export type ViewSlot = 'master' | AngleSlot | 'look';
export const VIEW_SLOTS: readonly ViewSlot[] = ['master', ...ANGLE_SLOTS, 'look'];
/** Master plus four angles. */
export const MAX_IDENTITY_VIEWS = 1 + ANGLE_SLOTS.length;

export type ViewOrigin = 'upload' | 'ai-fill' | 'result-frame';
export const VIEW_ORIGINS: readonly ViewOrigin[] = ['upload', 'ai-fill', 'result-frame'];

export interface CharacterView {
  id: string;
  slot: ViewSlot;
  mimeType: string;
  bytes: number;
  width: number;
  height: number;
  origin: ViewOrigin;
  /** Raw similarity to the master. Null for the master itself, and for a view that was not face-checked. */
  match: number | null;
  addedAt: number;
  /** Browser copy. The account copy is an R2 object the browser never names. */
  blob?: Blob;
}

/** A named outfit, stored apart from the face. `viewId` names a view in the `look` slot. */
export interface CharacterLook {
  id: string;
  label: string;
  description: string;
  viewId?: string;
}

/**
 * A copy of one view already uploaded to a provider (lib/characters/provider-media.ts).
 * Keyed by the bytes' hash, the provider and the Connection; `viewId` is what
 * removing a view or a character uses to find the copies to delete.
 */
export interface ProviderMediaRef {
  provider: 'runware' | 'fal' | 'atlas' | 'piapi';
  /** Guest: a hash of the API key. Account: connection id plus revision. Never the key. */
  connection: string;
  viewId: string;
  /** Lower-case hex SHA-256 of the bytes that were uploaded. */
  contentHash: string;
  kind: 'media-uuid' | 'kling-element';
  remoteId: string;
  createdAt: number;
}

/** Photos and one image are a real likeness by default, so both need the consent checkbox. */
export type CharacterOrigin = 'photos' | 'one-image' | 'text';
export const CHARACTER_ORIGINS: readonly CharacterOrigin[] = ['photos', 'one-image', 'text'];

export interface Character {
  /** Stable UUID. Also the import id when a browser character is copied to an account. */
  id: string;
  /** Account owner (`user_id`). Absent for a character held only in this browser. */
  ownerId?: string;
  handle: string;
  name: string;
  origin: CharacterOrigin;
  description: string;
  descriptionLockedAt: number | null;
  masterViewId: string;
  masterLockedAt: number;
  views: CharacterView[];
  looks: CharacterLook[];
  /** Phase 3. */
  voice?: { mimeType: string; seconds: number; bytes: number };
  realPersonConsentAt: number | null;
  /** Phase 3; its own checkbox, separate from the face consent. Always null for now. */
  voiceConsentAt: number | null;
  /** Always 'private' for now. Groundwork for sharing later; no sharing UI ships. */
  visibility: 'private';
  /** Which embedding model produced the stored match values. */
  scorer: string | null;
  /**
   * Provider copies of this character's views. Written for browser characters
   * only; an account character's live in `account_character_media`. Never
   * counts as an edit: it changes neither `revision` nor `updatedAt`.
   */
  providerMedia: ProviderMediaRef[];
  revision: number;
  createdAt: number;
  updatedAt: number;
}

/** One character attached to a prompt, with the outfit chosen for it. */
export interface CastMember {
  characterId: string;
  lookId?: string;
}

/**
 * What a result remembers about its cast, so "Reroll this shot" can resubmit
 * the same request: the prompt as the person wrote it, and for each character
 * the exact views that were sent, in order.
 */
export interface ResultCast {
  /** The prompt as written, before `@handle` was compiled away. */
  prompt: string;
  members: ResultCastMember[];
  /** Present when the shot continued from an earlier one (shot chaining). */
  chain?: ResultChain;
}

/**
 * Shot chaining (spec, Consistency engine (c)).
 *
 * - `reference` (tier 1): the previous shot's frame is one more reference
 *   image, right after the cast's images, named in a fixed "Continue from"
 *   line. Any Model that takes the cast.
 * - `first-frame` (tier 2): the frame is the true opening frame and the cast
 *   still goes as references, on a Model whose catalog entry sets
 *   `combinesWithFrames`.
 *
 * Either way the frame sits right after the cast's images in what a job
 * stores (`CloudJobRequest.referenceIds`), so the Worker can find it; for
 * `first-frame` it sends that image as the first frame instead.
 */
export type ChainTier = 'reference' | 'first-frame';
export const CHAIN_TIERS: readonly ChainTier[] = ['reference', 'first-frame'];

export interface ResultChain {
  tier: ChainTier;
  /** What the frame came from, for the label ("Continues from rooftop-at-dusk"). Never a URL. */
  from?: string;
  /** The earlier job (an account job id), when the frame came from one. Lets MCP name it. */
  fromJobId?: string;
}
export interface ResultCastMember {
  characterId: string;
  /** Kept so a saved result still names the character after it is deleted. */
  name: string;
  handle: string;
  lookId?: string;
  viewIds: string[];
}

/** Stored on a result, one per character in the scene. No embedding is ever stored. */
export interface MatchScore {
  characterId: string;
  /** For example 'sface-2021dec-int8@1'. */
  scorer: string;
  /** Raw cosine; the median over sampled frames that showed the face. */
  cosine: number;
  min: number;
  minAtSeconds?: number;
  framesWithFace: number;
  framesSampled: number;
  scoredBy: 'browser' | 'server';
  scoredAt: number;
}

export type MatchStatus = 'scored' | 'pending' | 'unavailable';
/** Why a result has no number. "Not scored" is a real state, shown as such. */
export type UnscoredReason = 'no-face' | 'too-large' | 'scorer-failed';

/** One character's score on one result, including the two states with no number. */
export type ResultMatch =
  | (MatchScore & { status: 'scored' })
  | { characterId: string; status: 'pending' | 'unavailable'; reason?: UnscoredReason };

/** The identity views (master and angles), leaving out outfit images. */
export function identityViews<V extends Pick<CharacterView, 'slot'>>(views: readonly V[]): V[] {
  return views.filter((view) => view.slot !== 'look');
}

export function masterView<V extends Pick<CharacterView, 'id'>>(
  character: { masterViewId: string; views: readonly V[] }
): V | undefined {
  return character.views.find((view) => view.id === character.masterViewId);
}

export type ConsistencyStrength = 'none' | 'good' | 'great' | 'best';

/**
 * The wizard's meter: Good with a master, Great at three views, Best at five.
 * Counts identity views only, so an outfit image never raises it.
 */
export function consistencyStrength(views: readonly Pick<CharacterView, 'slot'>[]): ConsistencyStrength {
  const count = identityViews(views).length;
  if (count >= 5) return 'best';
  if (count >= 3) return 'great';
  return count >= 1 ? 'good' : 'none';
}

/** Photos and one image need the real-person consent checkbox; a text start does not. */
export function needsRealPersonConsent(origin: CharacterOrigin): boolean {
  return origin === 'photos' || origin === 'one-image';
}
