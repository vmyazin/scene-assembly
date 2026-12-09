// cloud/src/mcp/tools/request.ts
import * as z from 'zod';
import type { CloudCharacter, CloudJobRequest } from '../../../../lib/account/contracts';
import { castEditPlan, castModels, castSupport, compileScene, type CompileCharacter, type CompiledScene } from '../../../../lib/characters/compile';
import { handleKey, promptMentions } from '../../../../lib/characters/handle';
import type { CastMember } from '../../../../lib/characters/types';
import { checkReferences, checkValues, findModelDescriptor, providerLabel, type AgentProvider, type ModeDescriptor, type ModelDescriptor } from '../../../../lib/account/model-schema';
import { formatUsd, formatUsdTotal } from '../../../../lib/spend/format';
import type { SpendFigure } from '../../../../lib/spend/resolve';
import { canAccessCharacter, listCharacters, type CharacterActor } from '../../characters';
import { CLOUD_PROVIDERS, enabledProviders, validateRequest } from '../../providers';
import { listConnections } from '../../vault';
import type { ChargeOutcome } from '../budget';
import { ToolError } from '../errors';
import type { ToolContext } from '../tool';
import type { Env } from '../../security';

export const referenceSchema = z.union([
  z.object({ uploadId: z.string().min(1).max(128).describe('An id returned by add_reference.') }),
  z.object({ assetId: z.string().min(1).max(128).describe('A library asset id, from list_assets or get_job.') }),
]);
export type ReferenceInput = z.infer<typeof referenceSchema>;

/** A scene holds at most as many characters as the roomiest Model has reference slots. */
export const MAX_CAST = 10;

export const castEntrySchema = z.object({
  characterId: z.string().min(1).max(64).optional().describe('A characterId from list_characters.'),
  handle: z.string().min(1).max(64).optional().describe('Instead of characterId: the character\'s handle, with or without the @.'),
  lookId: z.string().min(1).max(64).optional().describe('One of the character\'s looks, from list_characters. Its outfit description and image are added.'),
});
export type CastEntryInput = z.infer<typeof castEntrySchema>;

export const requestShape = {
  provider: z.enum(CLOUD_PROVIDERS).describe('A provider from list_models.'),
  modelId: z.string().min(1).max(256).describe('The model id exactly as list_models gives it.'),
  mediaType: z.enum(['image', 'video']),
  inputMode: z.enum(['text', 'image', 'frames', 'reference', 'edit']).describe('One of the modes list_models lists for this model.'),
  prompt: z.string().min(1).max(20_000),
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Settings by field key. Omitted keys take the model\'s defaults.'),
  references: z.array(referenceSchema).max(16).optional().describe('Reference images, in order.'),
  referenceVideos: z.array(referenceSchema).max(10).optional().describe('Reference videos, in order, for a model whose mode lists them. Address them in the prompt the way list_models describes.'),
  referenceAudios: z.array(referenceSchema).max(10).optional().describe('Reference audio clips, in order, for a model whose mode lists them.'),
  sourceVideo: referenceSchema.optional().describe('The clip to edit, in edit mode only.'),
  characters: z.array(castEntrySchema).max(MAX_CAST).optional().describe('The person\'s characters to put in the scene, in order, from list_characters. Writing @handle in the prompt does the same. Needs a model that get_character lists, in the inputMode it lists: "reference" for reference-image models, "edit" for edit models that take each character as an element (@Element1). Their images take the first reference slots, ahead of references.'),
};
export type RequestInput = z.infer<z.ZodObject<typeof requestShape>>;

export interface PreparedRequest {
  request: CloudJobRequest; model: ModelDescriptor; mode: ModeDescriptor;
  /** The compiled cast, when the scene has one. Its images are the first `images.length` referenceIds. */
  scene?: CompiledScene;
}

/** Every MCP character access is an agent of the account it was approved for. */
export function agentActor(ctx: ToolContext): CharacterActor {
  return { userId: ctx.agent.user_id, via: 'agent' };
}

/**
 * The account's characters as the compiler sees them: ready ones only, with
 * only their uploaded views, the same filter the studio's cast strip applies
 * (`castableCharacters` in lib/characters/cast.ts), so a view still uploading
 * is never chosen and the two compile the same scene.
 */
export async function castableAccountCharacters(ctx: ToolContext, action: 'read' | 'reference'): Promise<CloudCharacter[]> {
  const actor = agentActor(ctx);
  return (await listCharacters(ctx.env, actor, { readyOnly: true }))
    .filter(character => canAccessCharacter(actor, { user_id: character.ownerId, visibility: character.visibility }, action))
    .map(character => ({ ...character, views: character.views.filter(view => view.state === 'ready') }));
}

export const characterNotFound = () => new ToolError('not_found', 'No character with that id or handle on this account. Call list_characters.');

/** `characters` entries as the compiler's cast picks. A handle is matched without regard to case. */
function castPicks(entries: readonly CastEntryInput[], characters: readonly CompileCharacter[]): CastMember[] {
  return entries.map((entry, index) => {
    if (Boolean(entry.characterId) === Boolean(entry.handle)) {
      throw new ToolError('invalid_field', 'Give each character either characterId or handle.', { field: `characters.${index}` });
    }
    const handle = entry.handle?.replace(/^@/, '');
    const character = entry.characterId
      ? characters.find(item => item.id === entry.characterId)
      : characters.find(item => handleKey(item.handle) === handleKey(handle ?? ''));
    if (!character) throw characterNotFound();
    return { characterId: character.id, ...(entry.lookId !== undefined ? { lookId: entry.lookId } : {}) };
  });
}

/**
 * Runs the one compiler the studio runs (lib/characters/compile.ts), with the
 * agent's own references counted as the person's loose references. Returns
 * null when there is no cast: no `characters`, and no `@handle` that names one
 * of this account's characters (`@Image1` and other vendor tokens stay text).
 * Refusals keep today's codes: `not_found` for a character, `invalid_field`
 * for the rest, with the studio's own reason text.
 */
async function compileCast(ctx: ToolContext, input: RequestInput, model: ModelDescriptor, mode: ModeDescriptor, available: () => Promise<{ provider: string; modelId: string }[]>): Promise<CompiledScene | null> {
  const entries = input.characters ?? [];
  const prompt = input.prompt.trim();
  // Most requests name no character: skip the read entirely.
  if (!entries.length && !promptMentions(prompt).length) return null;
  const characters = await castableAccountCharacters(ctx, 'reference');
  if (!entries.length && !characters.length) return null;
  const cast = castPicks(entries, characters);
  // An agent's own references are plain images, one slot and one file each.
  const loose = input.references?.length ?? 0;
  const compiled = compileScene({
    provider: model.provider, modelId: model.modelId, prompt, cast, characters, looseReferences: loose, looseFiles: loose,
  });
  if (!compiled.ok) {
    const { block } = compiled;
    switch (block.code) {
      case 'unknown-character':
      case 'no-master':
        throw characterNotFound();
      case 'unknown-look': {
        const index = cast.findIndex(member => member.characterId === block.characterId);
        const looks = characters.find(item => item.id === block.characterId)?.looks.map(look => look.id) ?? [];
        throw new ToolError('invalid_field', block.message, { field: `characters.${index}.lookId`, allowed: looks });
      }
      case 'no-references':
        throw new ToolError('invalid_field', block.message, { field: 'modelId', allowed: (await available()).filter(item => item.provider === model.provider).map(item => item.modelId) });
      case 'too-many-characters':
        throw new ToolError('invalid_field', block.message, { field: 'characters', max: block.capacity });
      case 'prompt-too-long':
        throw new ToolError('invalid_field', block.message, { field: 'prompt', max: block.limit });
      // Not reachable until `generate` takes a chain (the compiler is ready for it).
      case 'chain-unsupported':
        throw new ToolError('invalid_field', block.message, { field: 'chain' });
    }
  }
  if (!compiled.members.length) return null;
  // Reference-image models take a cast in reference mode; element models only on an edit.
  const castMode = castSupport(model.provider, model.modelId)?.mode ?? 'reference';
  if (mode.mode !== castMode) {
    throw new ToolError('invalid_field', `A scene with characters runs in ${castMode} mode on ${model.label}. Pass inputMode "${castMode}".`, { field: 'inputMode', allowed: [castMode] });
  }
  return compiled;
}

/**
 * What estimate_cost echoes about a cast, so an agent sees the compilation
 * before paying: the prompt as it will be sent, each reference slot that holds
 * a character view, and what did not fit. The agent's own references follow
 * from `referencesStartAt`.
 */
export function compiledView(scene: CompiledScene) {
  const names = new Map(scene.members.map(member => [member.characterId, member.name]));
  return {
    prompt: scene.prompt,
    slots: scene.images.map(image => ({
      index: image.index, token: image.token, characterId: image.characterId, name: names.get(image.characterId) ?? '',
      viewId: image.viewId, view: image.slot, role: image.role,
    })),
    characters: scene.members.map(member => ({
      characterId: member.characterId, name: member.name, handle: member.handle, ...(member.lookId !== undefined ? { lookId: member.lookId } : {}),
      viewsSent: member.viewsSent, viewsAvailable: member.viewsAvailable,
    })),
    // On an element model each character is one element; the slots above say which image is its frontal still.
    ...(scene.grouping ? {
      elements: scene.grouping.elements.map(element => ({
        token: element.token, characterId: element.characterId, name: names.get(element.characterId) ?? '', frontal: element.frontal, angles: element.angles,
      })),
      // The agent's own references are plain images named after the cast's.
      referencesFirstToken: scene.grouping.firstLooseImage,
    } : {}),
    dropped: scene.dropped,
    warnings: scene.warnings.map(warning => warning.message),
    referencesStartAt: scene.looseReferenceOffset,
  };
}

export function compiledSummary(scene: CompiledScene): string {
  const cast = scene.members.map(member => `${member.name} ${member.viewsSent} of ${member.viewsAvailable} views`).join(', ');
  return `Characters: ${cast}.${scene.warnings.some(warning => warning.code === 'no-token-syntax') ? ' This model cannot be told which image is which person.' : ''} See compiled for the prompt that will be sent.`;
}

/**
 * Models that take characters on this account's connected, enabled providers,
 * as `list_models` names them: reference-image models (reference mode) and
 * edit models that take each character as an element (edit mode).
 */
export async function characterModels(ctx: ToolContext) {
  const connected = await connectedProviders(ctx.env, ctx.agent.user_id);
  const usable = enabledProviders(ctx.env).filter(provider => connected.includes(provider)) as AgentProvider[];
  return castModels().flatMap(support => {
    if (!usable.includes(support.provider as AgentProvider)) return [];
    const descriptor = findModelDescriptor(support.provider as AgentProvider, support.modelId, 'video');
    if (!descriptor?.modes.some(item => item.mode === support.mode)) return [];
    return [{ support, descriptor }];
  });
}

export async function connectedProviders(env: Env, userId: string): Promise<string[]> {
  return (await listConnections(env, userId)).map(row => (row as { provider: string }).provider);
}

/**
 * Everything generate and estimate_cost agree on before money is involved:
 * the provider is usable, the model and mode exist, the settings are valid and
 * have their defaults written in, the reference count fits, and the Worker's
 * own validateRequest accepts it. Reference ids are placeholders until generate
 * resolves the real uploads.
 */
export async function prepareRequest(ctx: ToolContext, input: RequestInput): Promise<PreparedRequest> {
  const { env, agent } = ctx;
  const provider = input.provider as AgentProvider;
  if (!enabledProviders(env).includes(provider)) throw new ToolError('provider_unavailable', `${providerLabel(provider)} is not available for background generation.`);
  if (!(await connectedProviders(env, agent.user_id)).includes(provider)) {
    throw new ToolError('connection_required', `Ask the person to connect a ${providerLabel(provider)} key on their Scene Assembly account page. Agents cannot add keys.`);
  }
  const model = findModelDescriptor(provider, input.modelId, input.mediaType);
  if (!model) throw new ToolError('invalid_field', `${providerLabel(provider)} has no ${input.mediaType} model "${input.modelId}". Call list_models.`, { field: 'modelId' });
  const mode = model.modes.find(candidate => candidate.mode === input.inputMode);
  if (!mode) throw new ToolError('invalid_field', `${model.label} does not take ${input.inputMode} input.`, { field: 'inputMode', allowed: model.modes.map(candidate => candidate.mode) });
  const values = checkValues(mode, input.values ?? {});
  if (!values.ok) throw new ToolError('invalid_field', values.message, { field: values.field, ...(values.allowed !== undefined ? { allowed: values.allowed } : {}) });
  const scene = await compileCast(ctx, input, model, mode, async () => (await characterModels(ctx)).map(({ support }) => support));
  const castCount = scene?.images.length ?? 0;
  const looseCount = input.references?.length ?? 0;
  const count = castCount + looseCount;
  const videoCount = input.referenceVideos?.length ?? 0;
  const audioCount = input.referenceAudios?.length ?? 0;
  // On an element model the compiler has already fitted the cast and the agent's
  // own images into the combined maximum; the mode's bounds are for plain images.
  const referenceProblem = checkReferences(mode, scene?.grouping ? looseCount : count, Boolean(input.sourceVideo), { videos: videoCount, audios: audioCount });
  if (referenceProblem) throw new ToolError('invalid_field', referenceProblem, { field: mode.sourceVideo && !input.sourceVideo ? 'sourceVideo' : videoCount > 0 && !mode.clips?.video ? 'referenceVideos' : audioCount > 0 && !mode.clips?.audio ? 'referenceAudios' : 'references', min: mode.references.min, max: mode.references.max });
  const request: CloudJobRequest = {
    provider, modelId: model.modelId, mediaType: model.mediaType, inputMode: mode.mode, prompt: scene?.prompt ?? input.prompt.trim(), values: values.values,
    // Character views first, then the agent's own references: the order the compiler's tokens assume.
    referenceIds: [
      ...Array.from({ length: castCount }, (_, index) => `pending-character-${index}`),
      ...Array.from({ length: looseCount }, (_, index) => `pending-reference-${index}`),
    ],
    ...(videoCount ? { referenceVideoIds: Array.from({ length: videoCount }, (_, index) => `pending-reference-video-${index}`) } : {}),
    ...(audioCount ? { referenceAudioIds: Array.from({ length: audioCount }, (_, index) => `pending-reference-audio-${index}`) } : {}),
    ...(input.sourceVideo ? { sourceVideoId: 'pending-source-video' } : {}),
    // The prompt as written and each character's exact views, so the result can be scored and rerolled.
    ...(scene?.cast ? { cast: scene.cast } : {}),
    // Elements: each character's views grouped, then the agent's references as plain images.
    ...(scene?.grouping ? { editReferencePlan: castEditPlan(scene, undefined, looseCount) } : {}),
  };
  // The Worker's authority, unchanged; throws AccountError. It returns the request with a bounded cast.
  const validated = validateRequest(env, request);
  if (scene?.cast && validated.cast) request.cast = validated.cast;
  return { request, model, mode, ...(scene ? { scene } : {}) };
}

const remaining = (outcome: ChargeOutcome) =>
  `${formatUsdTotal(outcome.status.remainingUsd)} of this agent's ${formatUsdTotal(outcome.status.limitUsd)} 24-hour limit is left.`;

export function describeEstimate(figure: SpendFigure, outcome: ChargeOutcome): string {
  const price = figure.costUsd === null ? `Price unknown: ${figure.note ?? 'no published price.'}` : `About ${formatUsd(figure.costUsd)} (${figure.confidence}).`;
  if (outcome.ok) return `${price} ${remaining(outcome)}`;
  if (outcome.code === 'cost_unknown') return `${price} This agent may not run models without a published price; the person can allow it on their Scene Assembly account page.`;
  return `${price} ${remaining(outcome)} ${outcome.roomAt === null ? 'This run costs more than the whole limit.' : `Room frees up at ${new Date(outcome.roomAt).toISOString()}.`}`;
}

export function budgetRefusal(outcome: Extract<ChargeOutcome, { ok: false }>, estimate: SpendFigure): ToolError {
  if (outcome.code === 'cost_unknown') {
    return new ToolError('cost_unknown', describeEstimate(estimate, outcome), { budget: outcome.status });
  }
  return new ToolError('budget_exceeded', describeEstimate(estimate, outcome), {
    estimateUsd: outcome.needUsd, limitUsd: outcome.status.limitUsd, usedUsd: outcome.status.usedUsd,
    remainingUsd: outcome.status.remainingUsd, roomAt: outcome.roomAt,
  });
}
