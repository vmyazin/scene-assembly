// lib/characters/compile.ts
/**
 * The one compiler: prompt plus cast plus Model becomes what is sent.
 *
 * Pure, and built only on the provider catalog and types through relative
 * imports, so the studio and the Worker's MCP tools run the same code and a
 * scene an agent estimates is the scene a person would have submitted.
 *
 * It returns view ids, never bytes. The caller resolves them: the browser to
 * Blobs or cached provider ids, the Worker to R2 objects staged as job inputs
 * or cached provider ids (lib/characters/provider-media.ts).
 *
 * The compiler reads only the catalog, so when a Model's reference limit or
 * prompt token changes, the catalog edit is the whole fix.
 */
import { MAX_JOB_REFERENCE_IDS } from '../account/contracts';
import { FAL_VIDEO_MODELS } from '../fal/catalog';
import { PROVIDER_MODELS, findModel, resolveVideoInput } from '../providers/catalog';
import { CLOUD_EDIT_REFERENCE_CAP, editImageToken, type EditReferencePlan } from '../providers/edit-references';
import { clipToken } from '../providers/reference-clips';
import type { ProviderId, VideoPromptSyntax } from '../providers/types';
import { MENTION_PATTERN, handleKey, isReservedHandle } from './handle';
import { hasMediaCache } from './provider-media';
import { SCORER_MAX_CAST } from './scorer/protocol';
import {
  ANGLE_SLOTS,
  identityViews,
  type CastMember,
  type ChainTier,
  type Character,
  type CharacterLook,
  type CharacterView,
  type ResultCast,
  type ViewSlot,
} from './types';

/** What the compiler needs of a character. A browser `Character` and an account one both fit. */
export type CompileCharacter = Pick<Character, 'id' | 'name' | 'handle' | 'description' | 'masterViewId'> & {
  views: readonly Pick<CharacterView, 'id' | 'slot'>[];
  looks: readonly CharacterLook[];
};

/** Between cast lines, and between the last cast line and the prompt. One place to tune. */
export const CAST_LINE_SEPARATOR = '\n';

/** A Model's reference-image contract, as a cast sees it. */
export interface ReferenceSupport {
  /** Every character's views go in one flat list of reference images. */
  kind: 'references';
  /** The Mode a cast runs in on this Model. */
  mode: 'reference';
  provider: ProviderId;
  modelId: string;
  label: string;
  /**
   * Images the compiler may fill. Where views go as provider media ids, the
   * vendor maximum (never more than one account job carries); otherwise
   * `inlineCapacity`.
   */
  capacity: number;
  /** Images sent inline as data URIs: `clientMaxImages`, or the vendor maximum capped at 5. */
  inlineCapacity: number;
  vendorMax: number;
  /**
   * Character views go to the provider as cached media ids, not bytes: the
   * provider has a media cache here and the Model's page documents the id as
   * accepted (`mediaIds` in the catalog). Decided from the catalog alone, so the
   * studio and MCP compile the same scene.
   */
  sendsById: boolean;
  /**
   * One request may carry a true first frame and these references together
   * (`combinesWithFrames` in the catalog, read from the vendor's page): shot
   * chaining tier 2.
   */
  combinesWithFrames: boolean;
  /** Absent when the Model declares no token syntax; `Image N` wording is the fallback. */
  promptSyntax?: VideoPromptSyntax;
  maxPromptLength?: number;
}

function isProviderId(provider: string): provider is ProviderId {
  return Object.prototype.hasOwnProperty.call(PROVIDER_MODELS, provider);
}

/**
 * The Model's reference capability, or null when it cannot take a cast.
 *
 * Inline images are held to what the workspace sends as data URIs (the rule in
 * `ProviderVideoWorkspace`). Once views are sent as cached provider ids, the
 * request-size reason for that cap is gone, so those Models compile against the
 * vendor's `maxImages`, bounded by `MAX_JOB_REFERENCE_IDS`.
 */
export function referenceSupport(provider: string, modelId: string): ReferenceSupport | null {
  if (!isProviderId(provider)) return null;
  const capability = resolveVideoInput(provider, modelId, 'reference');
  if (!capability || capability.field !== 'referenceImages') return null;
  const model = findModel(provider, modelId);
  if (!model) return null;
  const inlineCapacity = capability.clientMaxImages ?? Math.min(capability.maxImages, 5);
  const sendsById = capability.mediaIds === true && hasMediaCache(provider);
  return {
    kind: 'references',
    mode: 'reference',
    provider,
    modelId,
    label: model.label,
    capacity: sendsById ? Math.max(inlineCapacity, Math.min(capability.maxImages, MAX_JOB_REFERENCE_IDS)) : inlineCapacity,
    inlineCapacity,
    vendorMax: capability.maxImages,
    sendsById,
    combinesWithFrames: capability.combinesWithFrames === true,
    ...(capability.promptSyntax ? { promptSyntax: capability.promptSyntax } : {}),
    ...(model.maxPromptLength ? { maxPromptLength: model.maxPromptLength } : {}),
  };
}

/**
 * A Model that takes each character as its own group of images: a Kling
 * element on the fal.ai edit Models whose catalog entry sets
 * `elements.characters` (read from the vendor's page). One element is the
 * master as the frontal still plus one to three angle views, and the prompt
 * names it `@Element1`, so several people in one scene cannot be confused.
 */
export interface ElementSupport {
  kind: 'elements';
  /** Elements exist only on edits: the scene is a source clip plus the cast. */
  mode: 'edit';
  provider: 'fal';
  modelId: string;
  label: string;
  /** Elements and plain reference images together: what the vendor calls its combined maximum. */
  capacity: number;
  /** Image files one request carries in all: the vendor's file count, never more than one account job takes. */
  fileCapacity: number;
  /** Angle views per element, besides the frontal still. */
  minAngles: number;
  maxAngles: number;
  /** How plain reference images (a look's image, a character with no angle) are named. */
  promptSyntax?: VideoPromptSyntax;
  maxPromptLength?: number;
}

/** What a Model offers a cast: a flat reference list, or one element per character. */
export type CastSupport = ReferenceSupport | ElementSupport;

/** How the prompt names element `index` (from 0). Only `at-element-index` is documented anywhere read so far. */
export function elementToken(index: number): string {
  return `@Element${index + 1}`;
}

/**
 * The fal.ai edit Model's element contract for characters, or null when its
 * catalog entry does not say elements are characters with a prompt token.
 */
export function elementSupport(provider: string, modelId: string): ElementSupport | null {
  if (provider !== 'fal') return null;
  const model = FAL_VIDEO_MODELS.find((item) => item.id === modelId);
  const edit = model?.variants.find((variant) => variant.inputMode === 'edit')?.edit;
  const elements = edit?.references?.elements;
  if (!model || !edit || !elements?.characters) return null;
  return {
    kind: 'elements',
    mode: 'edit',
    provider: 'fal',
    modelId,
    label: model.label,
    capacity: elements.combinedMax,
    fileCapacity: Math.min(edit.maxImages, CLOUD_EDIT_REFERENCE_CAP),
    minAngles: elements.minAngles,
    maxAngles: elements.maxAngles,
    ...(edit.promptSyntax ? { promptSyntax: edit.promptSyntax } : {}),
    ...(edit.maxPromptLength ? { maxPromptLength: edit.maxPromptLength } : {}),
  };
}

/** Whatever this Model offers a cast, flat references or elements; null when it takes no character. */
export function castSupport(provider: string, modelId: string): CastSupport | null {
  return referenceSupport(provider, modelId) ?? elementSupport(provider, modelId);
}

/** Every fal.ai edit Model that takes characters as elements. */
export function elementModels(): ElementSupport[] {
  return FAL_VIDEO_MODELS.flatMap((model) => {
    const support = elementSupport('fal', model.id);
    return support ? [support] : [];
  });
}

/** Every Model that can take a character in any Mode: the reference Models, then the element Models. */
export function castModels(): CastSupport[] {
  return [...referenceModels(), ...elementModels()];
}

/** Every Model that can take a character in reference Mode, read from the catalog. */
export function referenceModels(): ReferenceSupport[] {
  const found: ReferenceSupport[] = [];
  for (const provider of Object.keys(PROVIDER_MODELS) as ProviderId[]) {
    for (const model of PROVIDER_MODELS[provider]) {
      const support = referenceSupport(provider, model.id);
      if (support) found.push(support);
    }
  }
  return found;
}

function listed(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * Why a Model cannot be chosen while a cast is present, or null when it can.
 * Shown as visible text on the disabled row and in its accessible description.
 */
export function castDisabledReason(provider: string, modelId: string, castNames: readonly string[]): string | null {
  if (castNames.length === 0) return null;
  const support = castSupport(provider, modelId);
  if (!support) {
    // A fal.ai edit takes a cast only where the catalog says its elements are characters (spec, Phase 2).
    const falEdit = provider === 'fal' && FAL_VIDEO_MODELS.some((model) => model.id === modelId && model.variants.some((variant) => variant.inputMode === 'edit'));
    return falEdit
      ? `No character elements. Remove ${listed(castNames)} from the scene to use this Model.`
      : `No reference images. Remove ${listed(castNames)} from the scene to use this Model.`;
  }
  // Every character needs a slot of its own (its master, or its element), so a
  // scene with more people than slots can never run here.
  if (castNames.length > support.capacity) {
    const over = castNames.length - support.capacity;
    return support.capacity === 1
      ? `Takes one character. Remove ${over} from the scene to use this Model.`
      : `Takes up to ${support.capacity} characters. Remove ${over} from the scene to use this Model.`;
  }
  return null;
}

/** How many of a character's identity views a Model would be sent when it is the only one cast. */
export function viewsSentAlone(character: Pick<CompileCharacter, 'views'>, support: Pick<ReferenceSupport, 'capacity'> | ElementSupport): number {
  const identity = identityViews(character.views).length;
  if ('kind' in support && support.kind === 'elements') {
    // A master alone goes as one plain image; otherwise the element's frontal plus its angles.
    return identity - 1 < support.minAngles ? 1 : Math.min(identity, 1 + support.maxAngles, support.fileCapacity);
  }
  return Math.min(support.capacity, identity);
}

export interface ResolvedCastMember {
  character: CompileCharacter;
  lookId?: string;
}

export type CastResolution =
  | { ok: true; members: ResolvedCastMember[] }
  | { ok: false; block: CompileBlock };

/**
 * The cast of a prompt: the characters picked explicitly, in that order, then
 * any others named by `@handle`, in the order they first appear. Typing a
 * handle and adding a chip give the same result.
 *
 * An `@word` that matches no character is not an error. `@Image1` and
 * `@Video1` are vendor tokens and stay as written.
 */
export function resolveCast(
  prompt: string,
  cast: readonly CastMember[] | undefined,
  characters: readonly CompileCharacter[]
): CastResolution {
  const members: ResolvedCastMember[] = [];
  const seen = new Set<string>();
  for (const entry of cast ?? []) {
    const character = characters.find((item) => item.id === entry.characterId);
    if (!character) {
      return { ok: false, block: { code: 'unknown-character', characterId: entry.characterId, message: 'That character is no longer available.' } };
    }
    if (seen.has(character.id)) continue;
    if (entry.lookId !== undefined && !character.looks.some((look) => look.id === entry.lookId)) {
      return {
        ok: false,
        block: { code: 'unknown-look', characterId: character.id, lookId: entry.lookId, message: `${character.name} has no such look. Choose another one.` },
      };
    }
    seen.add(character.id);
    members.push({ character, ...(entry.lookId !== undefined ? { lookId: entry.lookId } : {}) });
  }
  const byHandle = handleIndex(characters);
  for (const match of prompt.matchAll(MENTION_PATTERN)) {
    const character = mentioned(match[1], byHandle);
    if (!character || seen.has(character.id)) continue;
    seen.add(character.id);
    members.push({ character });
  }
  return { ok: true, members };
}

function handleIndex(characters: readonly CompileCharacter[]): Map<string, CompileCharacter> {
  const index = new Map<string, CompileCharacter>();
  for (const character of characters) if (!index.has(handleKey(character.handle))) index.set(handleKey(character.handle), character);
  return index;
}

/** A vendor token never resolves to a character, even if a stored handle somehow collides. */
function mentioned(word: string, byHandle: Map<string, CompileCharacter>): CompileCharacter | undefined {
  return isReservedHandle(word) ? undefined : byHandle.get(handleKey(word));
}

export type ViewRole = 'master' | 'look' | 'angle';

export interface CompiledImage {
  /** Position in the reference list, from 0. Cast images come before the user's own references. */
  index: number;
  /** How the prompt names it for this Model: `Image 1`, `@Image1`, `@image_1` or `<<<image_1>>>`. */
  token: string;
  characterId: string;
  viewId: string;
  slot: ViewSlot;
  role: ViewRole;
}

export interface DroppedView {
  characterId: string;
  viewId: string;
  slot: ViewSlot;
}

export interface CompiledMember {
  characterId: string;
  name: string;
  handle: string;
  lookId?: string;
  masterToken: string;
  /** The views sent for this character, in send order. */
  viewIds: string[];
  viewsSent: number;
  /** Identity views plus the selected look's image, when it has one. */
  viewsAvailable: number;
}

export type CompileWarning =
  | { code: 'views-dropped'; characterId: string; sent: number; available: number; message: string }
  | { code: 'no-token-syntax'; message: string }
  | { code: 'no-element'; characterId: string; message: string };

export type CompileBlock =
  | { code: 'no-references'; message: string }
  | { code: 'unknown-character'; characterId: string; message: string }
  | { code: 'unknown-look'; characterId: string; lookId: string; message: string }
  | { code: 'no-master'; characterId: string; message: string }
  | { code: 'too-many-characters'; capacity: number; characters: number; message: string }
  | { code: 'prompt-too-long'; limit: number; overage: number; message: string }
  | { code: 'chain-unsupported'; message: string };

/**
 * The frame a chained shot continues from (`CompileInput.chain`). It is not a
 * character view, so the caller supplies its bytes.
 */
export interface CompiledChain {
  tier: ChainTier;
  /**
   * Where the frame goes in the request's image list, from 0: right after the
   * cast's images. A `first-frame` scene sends it as the first frame instead,
   * but an account job still stores it at this index (`ResultChain`).
   */
  index: number;
  /** How the prompt names it: the next token after the cast (tier 1), or the first image (tier 2). */
  token: string;
  /** The fixed line the compiled prompt carries for it. */
  line: string;
}

/** One character sent as a Kling element. Indexes are into `CompiledScene.images`. */
export interface CompiledElement {
  characterId: string;
  /** `@Element1`, `@Element2`, in element order. */
  token: string;
  frontal: number;
  angles: number[];
}

/**
 * How a scene compiled for an element Model groups its cast images. Both lists
 * index `CompiledScene.images`; the person's own elements and images follow
 * the cast's (`castEditPlan`).
 */
export interface CompiledElements {
  elements: CompiledElement[];
  /** Cast images sent as plain reference images, `@Image1` first: a master with no angle to group with, and look images. */
  images: number[];
  /** The token the person's own first element gets, after the cast's. */
  firstLooseElement: string;
  /** The token the person's own first plain image gets, after the cast's. */
  firstLooseImage: string;
}

export interface CompiledScene {
  ok: true;
  /** What is sent to the provider. Unchanged when the scene has no cast. */
  prompt: string;
  /** Cast images in send order. The caller appends its own references after them. */
  images: CompiledImage[];
  members: CompiledMember[];
  /** Views that did not fit. Masters are never here: a scene whose masters do not fit is blocked. */
  dropped: DroppedView[];
  warnings: CompileWarning[];
  /** Reference slots the cast could use: what the Model takes, minus the user's own references. */
  capacity: number;
  /** Where the user's own references start in the reference list. */
  looseReferenceOffset: number;
  /** The cast images go as cached provider media ids (see `ReferenceSupport.sendsById`). */
  sendsById: boolean;
  /** Images the request may carry inline, the person's own references included. */
  inlineCapacity: number;
  /** What the result should remember. Undefined when the scene has no cast. */
  cast?: ResultCast;
  /** Present when the scene continues from an earlier shot's frame. */
  chain?: CompiledChain;
  /**
   * Present when the Model takes each character as an element (`ElementSupport`):
   * the scene then runs as an edit, and these groups become the edit's
   * reference plan. Absent for a flat reference scene.
   */
  grouping?: CompiledElements;
}

export type CompileResult = CompiledScene | { ok: false; block: CompileBlock };

export interface CompileInput {
  provider: string;
  modelId: string;
  prompt: string;
  /** Characters picked in the cast strip, or the `characters` argument of the MCP tools. */
  cast?: readonly CastMember[];
  /** Every character the owner has: what `@handle` resolves against. */
  characters: readonly CompileCharacter[];
  /**
   * Reference images the person attached themselves. They take slots too. On
   * an element Model this is their own elements plus their own images, which
   * share the combined maximum with the cast.
   */
  looseReferences?: number;
  /** Element Models only: image files the person attached themselves, elements' stills included. */
  looseFiles?: number;
  /**
   * Continue from an earlier shot's frame (spec, Consistency engine (c)). The
   * caller has already match-checked the frame against every master
   * (lib/characters/chain.ts). `reference` works on every reference Model;
   * `first-frame` only where the Model `combinesWithFrames`. Element Models
   * (an edit of a source clip) take neither.
   */
  chain?: ChainTier;
}

/** Tier 1's fixed line, the spec's wording. */
export function chainReferenceLine(token: string): string {
  return `Continue from ${token}: same framing, lighting and outfit.`;
}

/** Tier 2's line: the frame is the shot's real opening frame. */
export function chainFirstFrameLine(token: string): string {
  return `The shot opens on ${token}, the last frame of the previous shot. Continue from it with the same lighting and outfit.`;
}

/** Why this Model cannot continue a shot the way asked, or null when it can. */
export function chainUnsupportedReason(support: CastSupport, tier: ChainTier): string | null {
  if (support.kind === 'elements') return `${support.label} edits a source clip, so it cannot continue from a frame. Choose a Character references Model.`;
  if (tier === 'first-frame' && !support.combinesWithFrames) {
    return `${support.label} cannot open on a frame and take character references in one request. Continue with the frame as a reference instead.`;
  }
  return null;
}

function alsoShown(tokens: readonly string[]): string {
  return tokens.length ? `, also shown in ${listed(tokens)}` : '';
}

/**
 * Compile a scene for one Model.
 *
 * 1. Capacity: what the Model takes (the vendor maximum where views go by
 *    cached media id, else the inline cap), minus the person's own references.
 * 2. Views: every master first, in cast order; then the image of each selected
 *    look; then the remaining angles, one per character per round, each
 *    character offering its angles in the fixed order three-quarter left,
 *    three-quarter right, profile, full body. Stops at capacity.
 * 3. Prompt: a cast line per character, then the prompt with each `@handle`
 *    replaced by the name and its master token.
 * 4. The locked description and the look's description go in the cast line,
 *    byte for byte.
 * 5. Elements: on a Model that takes characters as elements (`ElementSupport`),
 *    each character becomes one element, the master as its frontal still plus
 *    up to three angles, named `@Element1` and on (`compileElements`).
 */
export function compileScene(input: CompileInput): CompileResult {
  const resolved = resolveCast(input.prompt, input.cast, input.characters);
  if (!resolved.ok) return resolved;
  const { members } = resolved;
  const loose = Math.max(0, Math.floor(input.looseReferences ?? 0));
  // Chaining continues a cast; with nobody in the scene there is nothing to compile.
  if (members.length === 0) {
    return { ok: true, prompt: input.prompt, images: [], members: [], dropped: [], warnings: [], capacity: 0, looseReferenceOffset: 0, sendsById: false, inlineCapacity: 0 };
  }

  const support = castSupport(input.provider, input.modelId);
  if (!support) {
    const message = castDisabledReason(input.provider, input.modelId, members.map((member) => member.character.name));
    return { ok: false, block: { code: 'no-references', message: message ?? 'This Model takes no reference images.' } };
  }

  for (const { character } of members) {
    const master = character.views.find((view) => view.id === character.masterViewId);
    if (!master || master.slot !== 'master') {
      return { ok: false, block: { code: 'no-master', characterId: character.id, message: `${character.name} has no master image yet.` } };
    }
  }

  const chainTier = input.chain;
  if (chainTier) {
    const reason = chainUnsupportedReason(support, chainTier);
    if (reason) return { ok: false, block: { code: 'chain-unsupported', message: reason } };
  }
  // The chained frame takes one slot of its own, ahead of any angle: for tier 2
  // too, because the vendor counts frame and reference images together.
  const reserved = chainTier ? 1 : 0;
  const capacity = Math.max(0, support.capacity - loose - reserved);
  if (members.length > capacity) {
    const count = `${members.length} ${members.length === 1 ? 'character' : 'characters'}`;
    const takes = support.kind === 'elements'
      ? `This Model takes ${support.capacity} elements and reference images together`
      : `This Model takes ${support.capacity} reference ${support.capacity === 1 ? 'image' : 'images'}`;
    const used = [
      ...(loose ? [`${loose} ${loose === 1 ? 'is your own reference' : 'are your own references'}`] : []),
      ...(reserved ? ['1 is the frame this shot continues from'] : []),
    ];
    return {
      ok: false,
      block: {
        code: 'too-many-characters',
        capacity,
        characters: members.length,
        message: used.length
          ? `${takes}. ${listed(used).replace(/^./, (first) => first.toUpperCase())}, which leaves ${capacity} for ${count}. ${reserved ? 'Remove a character, stop continuing from the shot, or choose a Model with more.' : 'Remove a reference or a character, or choose a Model with more.'}`
          : `${takes} and the scene has ${count}. Remove a character or choose a Model with more.`,
      },
    };
  }
  // Every result is scored against at most this many masters, and the Worker
  // keeps that many cast members with a job, so a larger scene could neither
  // be checked nor matched to its views. Only Models that take references by
  // id reach this many slots at all.
  if (members.length > SCORER_MAX_CAST) {
    return {
      ok: false,
      block: {
        code: 'too-many-characters',
        capacity: SCORER_MAX_CAST,
        characters: members.length,
        message: `A scene can have up to ${SCORER_MAX_CAST} characters, so each one can be checked against its master image. Remove ${members.length - SCORER_MAX_CAST}.`,
      },
    };
  }
  if (support.kind === 'elements') return compileElements(input, members, support, capacity);

  // Chosen views, in send order.
  const chosen: { member: number; view: Pick<CharacterView, 'id' | 'slot'>; role: ViewRole }[] = [];
  const dropped: DroppedView[] = [];
  const offer = (member: number, view: Pick<CharacterView, 'id' | 'slot'>, role: ViewRole) => {
    if (chosen.length < capacity) chosen.push({ member, view, role });
    else dropped.push({ characterId: members[member].character.id, viewId: view.id, slot: view.slot });
  };

  members.forEach(({ character }, index) => {
    offer(index, character.views.find((view) => view.id === character.masterViewId)!, 'master');
  });

  const selectedLooks = members.map(({ character, lookId }) => character.looks.find((look) => look.id === lookId));
  selectedLooks.forEach((look, index) => {
    const view = look?.viewId ? members[index].character.views.find((item) => item.id === look.viewId && item.slot === 'look') : undefined;
    if (view) offer(index, view, 'look');
  });

  const queues = members.map(({ character }) =>
    ANGLE_SLOTS.flatMap((slot) => {
      const view = character.views.find((item) => item.slot === slot);
      return view ? [view] : [];
    })
  );
  for (let round = 0; queues.some((queue) => round < queue.length); round += 1) {
    queues.forEach((queue, index) => {
      if (round < queue.length) offer(index, queue[round], 'angle');
    });
  }

  // Tier 2 sends the frame as the first frame, and the vendor numbers images
  // across the first frame then the references, so every reference moves up one.
  const tokenShift = chainTier === 'first-frame' ? 1 : 0;
  const images: CompiledImage[] = chosen.map(({ member, view, role }, index) => ({
    index,
    token: clipToken(support.promptSyntax, 'Image', index + tokenShift),
    characterId: members[member].character.id,
    viewId: view.id,
    slot: view.slot,
    role,
  }));

  const warnings: CompileWarning[] = [];
  const compiledMembers: CompiledMember[] = [];
  const castLines: string[] = [];
  members.forEach(({ character, lookId }, index) => {
    const mine = images.filter((image) => image.characterId === character.id);
    const master = mine.find((image) => image.role === 'master')!;
    const angles = mine.filter((image) => image.role === 'angle');
    const lookImage = mine.find((image) => image.role === 'look');
    const look = selectedLooks[index];

    // The description and the look's description are emitted exactly as stored.
    const parts = [`${character.name} is the person in ${master.token}${alsoShown(angles.map((image) => image.token))}.`];
    if (character.description) parts.push(character.description);
    if (lookImage) parts.push(`${character.name}'s outfit is shown in ${lookImage.token}.`);
    if (look?.description) parts.push(look.description);
    castLines.push(parts.join(' '));

    const hasLookImage = Boolean(look?.viewId && character.views.some((view) => view.id === look.viewId && view.slot === 'look'));
    const available = identityViews(character.views).length + (hasLookImage ? 1 : 0);
    compiledMembers.push({
      characterId: character.id,
      name: character.name,
      handle: character.handle,
      ...(lookId !== undefined ? { lookId } : {}),
      masterToken: master.token,
      viewIds: mine.map((image) => image.viewId),
      viewsSent: mine.length,
      viewsAvailable: available,
    });
    if (mine.length < available) {
      warnings.push({
        code: 'views-dropped',
        characterId: character.id,
        sent: mine.length,
        available,
        message: `${character.name}: ${mine.length} of ${available} views sent`,
      });
    }
  });

  if (!support.promptSyntax && members.length > 1) {
    warnings.push({ code: 'no-token-syntax', message: 'This Model cannot be told which image is which person.' });
  }

  let chain: CompiledChain | undefined;
  if (chainTier) {
    const token = clipToken(support.promptSyntax, 'Image', chainTier === 'first-frame' ? 0 : images.length);
    chain = { tier: chainTier, index: images.length, token, line: chainTier === 'first-frame' ? chainFirstFrameLine(token) : chainReferenceLine(token) };
  }

  const tokenByCharacter = new Map(compiledMembers.map((member) => [member.characterId, member]));
  const prompt = [...castLines, ...(chain ? [chain.line] : []), rewriteMentions(input.prompt, members, tokenByCharacter)].join(CAST_LINE_SEPARATOR);
  const tooLong = promptTooLong(prompt, support);
  if (tooLong) return tooLong;

  return {
    ok: true,
    prompt,
    images,
    members: compiledMembers,
    dropped,
    warnings,
    capacity,
    // The person's own references are numbered after the frame too, in both tiers.
    looseReferenceOffset: images.length + (chain ? 1 : 0),
    sendsById: support.sendsById,
    inlineCapacity: support.inlineCapacity,
    ...(chain ? { chain } : {}),
    cast: {
      prompt: input.prompt,
      members: compiledMembers.map((member) => ({
        characterId: member.characterId,
        name: member.name,
        handle: member.handle,
        ...(member.lookId !== undefined ? { lookId: member.lookId } : {}),
        viewIds: member.viewIds,
      })),
      ...(chain ? { chain: { tier: chain.tier } } : {}),
    },
  };
}

/** The person's `@handle`s in the prompt, each replaced by the character's name and token. */
function rewriteMentions(prompt: string, members: readonly ResolvedCastMember[], tokens: ReadonlyMap<string, { name: string; masterToken: string }>): string {
  const byHandle = handleIndex(members.map((member) => member.character));
  return prompt.replace(MENTION_PATTERN, (whole, word: string) => {
    const character = mentioned(word, byHandle);
    const member = character && tokens.get(character.id);
    return member ? `${member.name} (${member.masterToken})` : whole;
  });
}

function promptTooLong(prompt: string, support: Pick<CastSupport, 'maxPromptLength' | 'label'>): CompileResult | null {
  if (!support.maxPromptLength || prompt.trim().length <= support.maxPromptLength) return null;
  const length = prompt.trim().length;
  const overage = length - support.maxPromptLength;
  return {
    ok: false,
    block: {
      code: 'prompt-too-long',
      limit: support.maxPromptLength,
      overage,
      message: `With the cast added the prompt is ${length.toLocaleString('en-US')} characters, ${overage.toLocaleString('en-US')} over the ${support.maxPromptLength.toLocaleString('en-US')} ${support.label} accepts. Shorten the prompt or remove a character.`,
    },
  };
}

/**
 * A scene for a Model that takes each character as an element.
 *
 * Same view order as a flat scene, so a stored cast rebuilds the same file
 * list (`storedCastOrder`): every master, then each look image, then the
 * angles one per character per round in the fixed slot order. What differs is
 * the grouping:
 *
 * - A character with at least `minAngles` angle views becomes one element: the
 *   master as the frontal still, then up to `maxAngles` angles, named
 *   `@Element1` and so on in cast order.
 * - A character with no angle cannot be an element (the vendor requires an
 *   angle), so its master goes as a plain reference image, with a note.
 * - A look's image is a plain reference image, never an element angle: an
 *   outfit picture need not show the face.
 *
 * Elements and plain images share the combined maximum with the person's own;
 * every file, theirs included, counts against `fileCapacity`. An element's
 * first angle is reserved before any look or second angle is offered.
 */
function compileElements(input: CompileInput, members: readonly ResolvedCastMember[], support: ElementSupport, capacity: number): CompileResult {
  const looseFiles = Math.max(0, Math.floor(input.looseFiles ?? 0));
  const fileBudget = Math.max(0, support.fileCapacity - looseFiles);
  const queues = members.map(({ character }) =>
    ANGLE_SLOTS.flatMap((slot) => {
      const view = character.views.find((item) => item.slot === slot);
      return view ? [view] : [];
    })
  );
  const grouped = queues.map((queue) => queue.length >= support.minAngles && support.maxAngles > 0);
  const reserved = members.length + grouped.reduce((total, isElement) => total + (isElement ? support.minAngles : 0), 0);
  if (reserved > fileBudget) {
    return {
      ok: false,
      block: {
        code: 'too-many-characters',
        capacity,
        characters: members.length,
        message: `This Model takes ${support.fileCapacity} images in one edit, and these characters need ${reserved}${looseFiles ? ` beside your own ${looseFiles}` : ''}. Remove a reference or a character.`,
      },
    };
  }

  const chosen: { member: number; view: Pick<CharacterView, 'id' | 'slot'>; role: ViewRole }[] = [];
  const dropped: DroppedView[] = [];
  let files = reserved;
  let slots = members.length;
  members.forEach(({ character }, index) => {
    chosen.push({ member: index, view: character.views.find((view) => view.id === character.masterViewId)!, role: 'master' });
  });

  const selectedLooks = members.map(({ character, lookId }) => character.looks.find((look) => look.id === lookId));
  selectedLooks.forEach((look, index) => {
    const view = look?.viewId ? members[index].character.views.find((item) => item.id === look.viewId && item.slot === 'look') : undefined;
    if (!view) return;
    if (slots < capacity && files < fileBudget) {
      chosen.push({ member: index, view, role: 'look' });
      slots += 1;
      files += 1;
    } else dropped.push({ characterId: members[index].character.id, viewId: view.id, slot: view.slot });
  });

  const angleCounts = members.map(() => 0);
  for (let round = 0; queues.some((queue) => round < queue.length); round += 1) {
    queues.forEach((queue, index) => {
      if (round >= queue.length) return;
      const view = queue[round];
      // The reserved angles were counted already; later ones need a free file.
      const fits = grouped[index] && angleCounts[index] < support.maxAngles && (angleCounts[index] < support.minAngles || files < fileBudget);
      if (fits) {
        if (angleCounts[index] >= support.minAngles) files += 1;
        angleCounts[index] += 1;
        chosen.push({ member: index, view, role: 'angle' });
      } else dropped.push({ characterId: members[index].character.id, viewId: view.id, slot: view.slot });
    });
  }

  // Elements in cast order, then plain images in send order.
  const elementOf = new Map<number, number>();
  members.forEach((_, index) => {
    if (grouped[index]) elementOf.set(index, elementOf.size);
  });
  const plainOrder = chosen.flatMap((entry, index) => (!grouped[entry.member] && entry.role === 'master') || entry.role === 'look' ? [index] : []);
  const plainToken = (index: number) => editImageToken(support.promptSyntax, plainOrder.indexOf(index));

  const images: CompiledImage[] = chosen.map(({ member, view, role }, index) => ({
    index,
    token: grouped[member] && role !== 'look' ? elementToken(elementOf.get(member)!) : plainToken(index),
    characterId: members[member].character.id,
    viewId: view.id,
    slot: view.slot,
    role,
  }));

  const warnings: CompileWarning[] = [];
  const compiledMembers: CompiledMember[] = [];
  const castLines: string[] = [];
  members.forEach(({ character, lookId }, index) => {
    const mine = images.filter((image) => image.characterId === character.id);
    const master = mine.find((image) => image.role === 'master')!;
    const lookImage = mine.find((image) => image.role === 'look');
    const look = selectedLooks[index];

    const parts = [grouped[index] ? `${character.name} is ${master.token}.` : `${character.name} is the person in ${master.token}.`];
    if (character.description) parts.push(character.description);
    if (lookImage) parts.push(`${character.name}'s outfit is shown in ${lookImage.token}.`);
    if (look?.description) parts.push(look.description);
    castLines.push(parts.join(' '));

    const hasLookImage = Boolean(look?.viewId && character.views.some((view) => view.id === look.viewId && view.slot === 'look'));
    const available = identityViews(character.views).length + (hasLookImage ? 1 : 0);
    compiledMembers.push({
      characterId: character.id,
      name: character.name,
      handle: character.handle,
      ...(lookId !== undefined ? { lookId } : {}),
      masterToken: master.token,
      viewIds: mine.map((image) => image.viewId),
      viewsSent: mine.length,
      viewsAvailable: available,
    });
    if (!grouped[index]) {
      warnings.push({
        code: 'no-element',
        characterId: character.id,
        message: `${character.name} has no angle views, so ${character.name} goes as one reference image (${master.token}), not an element. Add an angle to make ${character.name} an element.`,
      });
    }
    if (mine.length < available) {
      warnings.push({
        code: 'views-dropped',
        characterId: character.id,
        sent: mine.length,
        available,
        message: `${character.name}: ${mine.length} of ${available} views sent`,
      });
    }
  });

  const tokens = new Map(compiledMembers.map((member) => [member.characterId, member]));
  const prompt = [...castLines, rewriteMentions(input.prompt, members, tokens)].join(CAST_LINE_SEPARATOR);
  const tooLong = promptTooLong(prompt, support);
  if (tooLong) return tooLong;

  const elements: CompiledElement[] = [];
  members.forEach(({ character }, index) => {
    if (!grouped[index]) return;
    const mine = images.filter((image) => image.characterId === character.id);
    elements.push({
      characterId: character.id,
      token: elementToken(elementOf.get(index)!),
      frontal: mine.find((image) => image.role === 'master')!.index,
      angles: mine.filter((image) => image.role === 'angle').map((image) => image.index),
    });
  });

  return {
    ok: true,
    prompt,
    images,
    members: compiledMembers,
    dropped,
    warnings,
    capacity,
    looseReferenceOffset: images.length,
    sendsById: false,
    inlineCapacity: 0,
    cast: {
      prompt: input.prompt,
      members: compiledMembers.map((member) => ({
        characterId: member.characterId,
        name: member.name,
        handle: member.handle,
        ...(member.lookId !== undefined ? { lookId: member.lookId } : {}),
        viewIds: member.viewIds,
      })),
    },
    grouping: { elements, images: plainOrder, firstLooseElement: elementToken(elements.length), firstLooseImage: editImageToken(support.promptSyntax, plainOrder.length) },
  };
}

/**
 * The edit's reference plan with the cast in front: the cast's elements become
 * `@Element1`…, then the person's own; the cast's plain images become
 * `@Image1`…, then the person's own. `plan` indexes the person's files, which
 * are sent after the cast's `images`, so each of its indexes moves up by that
 * many. Without a plan the person's files are plain images, which is what an
 * agent's `references` are.
 */
export function castEditPlan(scene: Pick<CompiledScene, 'images' | 'grouping'>, plan: EditReferencePlan | undefined, looseFiles: number): EditReferencePlan {
  const grouping: Pick<CompiledElements, 'elements' | 'images'> = scene.grouping ?? { elements: [], images: [] };
  const shift = scene.images.length;
  const own: EditReferencePlan = plan ?? (looseFiles > 0 ? { images: Array.from({ length: looseFiles }, (_, index) => index) } : {});
  const moved = (index: number) => index + shift;
  const merged: EditReferencePlan = {};
  const images = [...grouping.images, ...(own.images ?? []).map(moved)];
  if (images.length) merged.images = images;
  const elements = [
    ...grouping.elements.map((element) => ({ frontal: element.frontal, angles: [...element.angles] })),
    ...(own.elements ?? []).map((element) => ({ frontal: moved(element.frontal), angles: element.angles.map(moved) })),
  ];
  if (elements.length) merged.elements = elements;
  if (own.keyframes?.length) merged.keyframes = own.keyframes.map((frame) => ({ image: moved(frame.image), index: frame.index }));
  if (own.startImage !== undefined) merged.startImage = moved(own.startImage);
  if (own.persons?.length) merged.persons = own.persons.map(moved);
  if (own.litSphere !== undefined) merged.litSphere = moved(own.litSphere);
  return merged;
}

/**
 * The send order of a stored cast, for a reroll that must not recompile: every
 * master in cast order, then each look image, then the angles one per
 * character per round in the fixed slot order. The same order `compileScene`
 * produced, rebuilt from the views the result remembers, so the tokens in the
 * stored prompt still point at the same images.
 */
export function storedCastOrder(cast: ResultCast, characters: readonly { id: string; views: readonly Pick<CharacterView, 'id' | 'slot'>[] }[]): { characterId: string; viewId: string; slot: ViewSlot }[] {
  const members = cast.members.map((member) => {
    const character = characters.find((item) => item.id === member.characterId);
    const views = member.viewIds.map((viewId) => character?.views.find((view) => view.id === viewId)).filter((view) => view !== undefined);
    return { characterId: member.characterId, views };
  });
  const order: { characterId: string; viewId: string; slot: ViewSlot }[] = [];
  for (const member of members) {
    const master = member.views.find((view) => view.slot === 'master');
    if (master) order.push({ characterId: member.characterId, viewId: master.id, slot: master.slot });
  }
  for (const member of members) {
    const look = member.views.find((view) => view.slot === 'look');
    if (look) order.push({ characterId: member.characterId, viewId: look.id, slot: look.slot });
  }
  const queues = members.map((member) => ANGLE_SLOTS.flatMap((slot) => member.views.filter((view) => view.slot === slot)));
  for (let round = 0; queues.some((queue) => round < queue.length); round += 1) {
    queues.forEach((queue, index) => {
      if (round < queue.length) order.push({ characterId: members[index].characterId, viewId: queue[round].id, slot: queue[round].slot });
    });
  }
  return order;
}
