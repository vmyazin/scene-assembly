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
import { PROVIDER_MODELS, findModel, resolveVideoInput } from '../providers/catalog';
import { clipToken } from '../providers/reference-clips';
import type { ProviderId, VideoPromptSyntax } from '../providers/types';
import { MENTION_PATTERN, handleKey, isReservedHandle } from './handle';
import { hasMediaCache } from './provider-media';
import {
  ANGLE_SLOTS,
  identityViews,
  type CastMember,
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
    provider,
    modelId,
    label: model.label,
    capacity: sendsById ? Math.max(inlineCapacity, Math.min(capability.maxImages, MAX_JOB_REFERENCE_IDS)) : inlineCapacity,
    inlineCapacity,
    vendorMax: capability.maxImages,
    sendsById,
    ...(capability.promptSyntax ? { promptSyntax: capability.promptSyntax } : {}),
    ...(model.maxPromptLength ? { maxPromptLength: model.maxPromptLength } : {}),
  };
}

/** Every Model that can take a character, read from the catalog. */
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
  if (castNames.length === 0 || referenceSupport(provider, modelId)) return null;
  return `No reference images. Remove ${listed(castNames)} from the scene to use this Model.`;
}

/** How many of a character's identity views a Model would be sent when it is the only one cast. */
export function viewsSentAlone(character: Pick<CompileCharacter, 'views'>, support: Pick<ReferenceSupport, 'capacity'>): number {
  return Math.min(support.capacity, identityViews(character.views).length);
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
  | { code: 'no-token-syntax'; message: string };

export type CompileBlock =
  | { code: 'no-references'; message: string }
  | { code: 'unknown-character'; characterId: string; message: string }
  | { code: 'unknown-look'; characterId: string; lookId: string; message: string }
  | { code: 'no-master'; characterId: string; message: string }
  | { code: 'too-many-characters'; capacity: number; characters: number; message: string }
  | { code: 'prompt-too-long'; limit: number; overage: number; message: string };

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
  /** Reference images the person attached themselves. They take slots too. */
  looseReferences?: number;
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
 */
export function compileScene(input: CompileInput): CompileResult {
  const resolved = resolveCast(input.prompt, input.cast, input.characters);
  if (!resolved.ok) return resolved;
  const { members } = resolved;
  const loose = Math.max(0, Math.floor(input.looseReferences ?? 0));
  if (members.length === 0) {
    return { ok: true, prompt: input.prompt, images: [], members: [], dropped: [], warnings: [], capacity: 0, looseReferenceOffset: 0, sendsById: false, inlineCapacity: 0 };
  }

  const support = referenceSupport(input.provider, input.modelId);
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

  const capacity = Math.max(0, support.capacity - loose);
  if (members.length > capacity) {
    const count = `${members.length} ${members.length === 1 ? 'character' : 'characters'}`;
    const takes = `This Model takes ${support.capacity} reference ${support.capacity === 1 ? 'image' : 'images'}`;
    return {
      ok: false,
      block: {
        code: 'too-many-characters',
        capacity,
        characters: members.length,
        message: loose
          ? `${takes}. ${loose} ${loose === 1 ? 'is your own reference' : 'are your own references'}, which leaves ${capacity} for ${count}. Remove a reference or a character, or choose a Model with more.`
          : `${takes} and the scene has ${count}. Remove a character or choose a Model with more.`,
      },
    };
  }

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

  const images: CompiledImage[] = chosen.map(({ member, view, role }, index) => ({
    index,
    token: clipToken(support.promptSyntax, 'Image', index),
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

  const tokenByCharacter = new Map(compiledMembers.map((member) => [member.characterId, member]));
  const byHandle = handleIndex(members.map((member) => member.character));
  const rewritten = input.prompt.replace(MENTION_PATTERN, (whole, word: string) => {
    const character = mentioned(word, byHandle);
    const member = character && tokenByCharacter.get(character.id);
    return member ? `${member.name} (${member.masterToken})` : whole;
  });
  const prompt = [...castLines, rewritten].join(CAST_LINE_SEPARATOR);

  if (support.maxPromptLength && prompt.trim().length > support.maxPromptLength) {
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

  return {
    ok: true,
    prompt,
    images,
    members: compiledMembers,
    dropped,
    warnings,
    capacity,
    looseReferenceOffset: images.length,
    sendsById: support.sendsById,
    inlineCapacity: support.inlineCapacity,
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
  };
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
