// cloud/src/mcp/tools/character-edits.ts
/**
 * The two tools behind the "Allow changing characters" switch
 * (docs/codex/specs/2026-12-08-character-library-design.md, "Can agents
 * create or change characters?"). Both are absent from the tool list unless
 * the person turned the switch on for this agent, and both reach a character
 * only through `canAccessCharacter` (`add-view`, which an agent holds only
 * with that switch).
 *
 * - `add_character_view` proposes one of the account's own images as an
 *   angle. It joins only if it clears the slot's admission bar against the
 *   master image (lib/characters/thresholds.ts), measured on the server.
 * - `fill_character_angle` draws a missing angle with an image model: a paid
 *   job, priced and charged through `reserveCharge` like `generate`, that
 *   joins the character after it is saved only at that same bar
 *   (cloud/src/scoring/fill.ts).
 *
 * Never offered here: creating a character, replacing a master, editing a
 * locked description, deleting a character, filling an angle that has an image.
 */
import * as z from 'zod';
import type { CloudCharacter, CloudJobRequest } from '../../../../lib/account/contracts';
import { checkValues, describeModels, providerLabel, type AgentProvider, type ModeDescriptor, type ModelDescriptor } from '../../../../lib/account/model-schema';
import { handleKey } from '../../../../lib/characters/handle';
import { isViewMimeType } from '../../../../lib/characters/rules';
import { admissionThreshold, admitsView, matchDisplayScore } from '../../../../lib/characters/thresholds';
import { ANGLE_SLOTS, identityViews, type AngleSlot } from '../../../../lib/characters/types';
import { FILL_FILE_NAME, fillAnglePrompt, rejectionText } from '../../../../lib/characters/wizard';
import { FLUX_31_IMAGE_MODEL } from '../../../../lib/providers/catalog';
import { estimateCloudJob } from '../../../../lib/spend/estimate';
import { getAsset } from '../../assets';
import { addAgentView, canAccessCharacter, getCharacter } from '../../characters';
import { enabledProviders, validateRequest } from '../../providers';
import { measureAgainstMaster } from '../../scoring/client';
import { agentViewId, fillOf, storedScore } from '../../scoring/fill';
import { castOf } from '../../scoring/scores';
import { ToolError } from '../errors';
import { defineTool, type ToolContext } from '../tool';
import { agentJobFor, submitPrepared } from './jobs';
import { copyCastViews } from './references';
import { agentActor, castableAccountCharacters, characterNotFound, connectedProviders } from './request';

const allowed = (agent: { allow_character_edits: number }) => agent.allow_character_edits === 1;

const characterInput = {
  characterId: z.string().min(1).max(64).optional().describe('From list_characters.'),
  handle: z.string().min(1).max(64).optional().describe('Instead of characterId, with or without the @.'),
  slot: z.enum(ANGLE_SLOTS).describe('The empty angle to fill. The master image is never replaced.'),
};

/** The character, if this agent may add a view to it. Another account's, a missing one and a forbidden one are the same `not_found`. */
async function editableCharacter(ctx: ToolContext, args: { characterId?: string; handle?: string }): Promise<CloudCharacter> {
  if (!args.characterId === !args.handle) throw new ToolError('invalid_field', 'Pass characterId or handle.', { field: 'characterId' });
  const characters = await castableAccountCharacters(ctx, 'read');
  const handle = args.handle?.replace(/^@/, '');
  const character = args.characterId
    ? characters.find(item => item.id === args.characterId)
    : characters.find(item => handleKey(item.handle) === handleKey(handle ?? ''));
  if (!character || !canAccessCharacter(agentActor(ctx), { user_id: character.ownerId, visibility: character.visibility }, 'add-view')) throw characterNotFound();
  return character;
}

/**
 * The slots that hold a view in any state. The castable list keeps only
 * uploaded views, but a view still uploading from the studio takes its slot
 * too: a fill for it could never join, so it must not be charged.
 */
export async function takenSlotsOf(ctx: ToolContext, character: CloudCharacter): Promise<Pick<CloudCharacter, 'views'>> {
  return (await getCharacter(ctx.env, agentActor(ctx), character.id)) ?? character;
}

/** Refused before anything is measured or paid for: only an empty angle is filled. */
function assertSlotEmpty(character: Pick<CloudCharacter, 'views' | 'name'>, slot: AngleSlot) {
  if (character.views.some(view => view.slot === slot)) {
    throw new ToolError('slot_taken', `${character.name} already has a ${slot} angle. Agents fill only empty angles; the person replaces one in the studio.`, { field: 'slot', allowed: emptySlots(character) });
  }
}

export function emptySlots(character: Pick<CloudCharacter, 'views'>): AngleSlot[] {
  return ANGLE_SLOTS.filter(slot => !character.views.some(view => view.slot === slot));
}

const refusalFor = (slot: AngleSlot, cosine: number | null, reason: 'different-person' | 'no-face') => ({
  score: cosine === null ? null : matchDisplayScore(cosine),
  needs: matchDisplayScore(admissionThreshold(slot)),
  reason,
});

export const addCharacterViewTool = defineTool({
  name: 'add_character_view',
  title: 'Add an angle to a character',
  description: 'Add one image from the library as an empty angle of a character: three-quarter-left, three-quarter-right, profile or full-body. The image is compared to the character\'s master image on Scene Assembly\'s servers and joins only if it clears that slot\'s bar (score 60, or 50 for profile and full-body); a lower score is refused with below_admission and nothing changes. Only images (PNG, JPEG or WebP) can be added, never a video, and never over an angle that already has one. The same file can be added to a character once. Offered only when the person allowed this agent to change characters.',
  kind: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  available: allowed,
  input: z.object({ ...characterInput, assetId: z.string().min(1).max(128).describe('A library image, from list_assets or get_job.') }),
  async run(ctx, args) {
    const character = await editableCharacter(ctx, args);
    assertSlotEmpty({ name: character.name, views: (await takenSlotsOf(ctx, character)).views }, args.slot);
    const owner = ctx.agent.user_id;
    const asset = await getAsset(ctx.env, args.assetId, owner);
    if (!asset) throw new ToolError('not_found', 'No library file with that id on this account.');
    if (asset.kind !== 'image') throw new ToolError('invalid_field', 'Only an image can become an angle. To use a frame of a video, ask the person to promote it in the studio.', { field: 'assetId' });
    if (!isViewMimeType(asset.mime_type)) throw new ToolError('invalid_field', 'An angle is a PNG, JPEG or WebP image.', { field: 'assetId', allowed: ['image/png', 'image/jpeg', 'image/webp'] });

    // A score the server or the owner's browser already stored for exactly this one
    // character is the same comparison; otherwise the scorer measures it now.
    const cast = castOf(asset.metadata_json);
    const stored = cast?.members.length === 1 && cast.members[0].characterId === character.id ? await storedScore(ctx.env, owner, asset.id, character.id) : null;
    const measured = stored?.status === 'scored' && stored.cosine !== null
      ? { status: 'scored' as const, cosine: stored.cosine }
      : await measureAgainstMaster(ctx.env, agentActor(ctx), asset, character.id, ctx.now());
    if (measured.status === 'unavailable') {
      throw new ToolError('scorer_unavailable', 'The image could not be compared to the master image right now, and an agent\'s angle joins only with a match score. Try again in a minute.', {}, true);
    }
    const name = `library file ${asset.id}`;
    if (measured.status === 'no-face') throw new ToolError('below_admission', rejectionText(name, 'no-face', null), refusalFor(args.slot, null, 'no-face'));
    if (!admitsView(measured.cosine, args.slot)) {
      throw new ToolError('below_admission', `${rejectionText(name, 'different-person', measured.cosine)} ${args.slot} needs ${matchDisplayScore(admissionThreshold(args.slot))}.`, refusalFor(args.slot, measured.cosine, 'different-person'));
    }

    const outcome = await addAgentView(ctx.env, agentActor(ctx), character.id, {
      viewId: agentViewId(asset.id), slot: args.slot,
      // A file this character's own fill made is an AI fill; any other library image is a promoted result.
      origin: fillOf(asset.metadata_json)?.characterId === character.id ? 'ai-fill' : 'result-frame',
      match: measured.cosine, source: { objectKey: asset.object_key, bytes: asset.bytes },
    });
    if (!outcome.ok) {
      switch (outcome.code) {
        case 'not_found': throw characterNotFound();
        case 'slot_taken': throw new ToolError('slot_taken', outcome.message, { field: 'slot' });
        case 'below_admission': throw new ToolError('below_admission', outcome.message, refusalFor(args.slot, measured.cosine, 'different-person'));
        case 'view_exists': throw new ToolError('view_exists', outcome.message, { field: 'assetId' });
        case 'changed': throw new ToolError('revision_conflict', outcome.message, {}, true);
        case 'no_room': throw new ToolError('capacity', outcome.message);
        default: throw new ToolError('invalid_field', outcome.message, { field: 'assetId' });
      }
    }
    const score = matchDisplayScore(measured.cosine);
    return {
      structured: { characterId: character.id, view: { viewId: outcome.viewId, slot: args.slot, score }, viewSlots: identityViews(outcome.character.views).map(view => view.slot) },
      text: `Added ${asset.id} to ${character.name} as the ${args.slot} angle (match ${score}).`,
    };
  },
});

/** An image model that can draw a new angle from the master and the angles so far, with what one run would cost. */
interface FillModel { model: ModelDescriptor; mode: ModeDescriptor; request: CloudJobRequest; estimate: ReturnType<typeof estimateCloudJob> }

/**
 * The studio's Fill with AI choice (`fillOptions` in lib/characters/paid-runs.ts),
 * over what this Worker can run: an image Mode that takes two or more
 * references, on a connected, enabled provider. FLUX 3.1 Image on Runware first,
 * then priced models cheapest first, then unpriced ones. Each is priced with
 * the estimate `generate` charges, for the request it would send.
 */
export async function fillModels(ctx: ToolContext, character: CloudCharacter, slot: AngleSlot): Promise<FillModel[]> {
  const connected = await connectedProviders(ctx.env, ctx.agent.user_id);
  const usable = enabledProviders(ctx.env).filter(provider => connected.includes(provider)) as AgentProvider[];
  const views = identityViews(character.views);
  const options: FillModel[] = [];
  for (const model of describeModels(usable, ctx.now())) {
    if (model.mediaType !== 'image' || model.deprecated) continue;
    const mode = model.modes.find(candidate => candidate.mode === 'image');
    if (!mode || mode.references.max < 2) continue;
    const values = checkValues(mode, {});
    if (!values.ok) continue;
    // The master first, then the angles so far, as many as the model takes.
    const sent = views.slice(0, mode.references.max);
    const request: CloudJobRequest = {
      provider: model.provider, modelId: model.modelId, mediaType: 'image', inputMode: 'image',
      prompt: fillAnglePrompt(slot, character.description), values: values.values,
      referenceIds: sent.map((_, index) => `pending-character-${index}`),
      cast: { prompt: fillAnglePrompt(slot, character.description), members: [{ characterId: character.id, name: character.name, handle: character.handle, viewIds: sent.map(view => view.id) }] },
      fill: { characterId: character.id, slot },
    };
    options.push({ model, mode, request, estimate: estimateCloudJob(request) });
  }
  const preferred = (option: FillModel) => option.model.provider === 'runware' && option.model.modelId === FLUX_31_IMAGE_MODEL;
  const price = (option: FillModel) => option.estimate.costUsd ?? Number.POSITIVE_INFINITY;
  return options.sort((a, b) => Number(preferred(b)) - Number(preferred(a)) || price(a) - price(b) || a.model.label.localeCompare(b.model.label));
}

export function fillModelView(option: FillModel) {
  return {
    provider: option.model.provider, modelId: option.model.modelId, label: option.model.label,
    references: option.request.referenceIds.length, costUsd: option.estimate.costUsd, confidence: option.estimate.confidence,
  };
}

export const fillCharacterAngleTool = defineTool({
  name: 'fill_character_angle',
  title: 'Fill an empty angle with AI',
  description: 'Draw a character\'s missing angle (three-quarter-left, three-quarter-right, profile or full-body) with an image model, from the master image and the angles it already has. This is a paid job, priced and charged against this agent\'s 24-hour limit like generate, and an unpriced model needs the person\'s permission (cost_unknown otherwise). get_character lists the fill models and their prices under fill. When the job is saved, the image is compared to the master image and becomes the angle only if it clears that slot\'s bar (score 60, or 50 for profile and full-body); get_job reports the outcome under fill, and the image stays in the library either way. Without provider and modelId the default is FLUX 3.1 Image on Runware when connected, otherwise the cheapest priced model. Pass an idempotencyKey you reuse when retrying. Offered only when the person allowed this agent to change characters.',
  kind: 'submit',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  available: allowed,
  input: z.object({
    ...characterInput,
    provider: z.string().min(1).max(100).optional().describe('With modelId: one of the models get_character lists under fill.'),
    modelId: z.string().min(1).max(256).optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  }),
  async run(ctx, args) {
    if (Boolean(args.provider) !== Boolean(args.modelId)) throw new ToolError('invalid_field', 'Pass provider and modelId together, or neither.', { field: 'modelId' });
    const character = await editableCharacter(ctx, args);
    // A retry of a fill that was accepted (its answer lost on the way) gets
    // that job back, even once its angle has joined and the slot is no longer
    // empty. Same key, same character and slot; anything else is a new run.
    const earlier = await agentJobFor(ctx, args.idempotencyKey);
    const earlierFill = earlier ? fillOf(earlier.request_json) : null;
    if (earlier && earlierFill?.characterId === character.id && earlierFill.slot === args.slot) {
      const request = JSON.parse(earlier.request_json) as CloudJobRequest;
      const started = await submitPrepared(ctx, request, estimateCloudJob(request), args.idempotencyKey, async () => {
        throw new ToolError('invalid_field', 'That idempotencyKey belongs to another request.', { field: 'idempotencyKey' });
      });
      return {
        structured: { ...started.structured, fill: { characterId: character.id, slot: args.slot, provider: request.provider, modelId: request.modelId } },
        text: started.text,
      };
    }
    assertSlotEmpty({ name: character.name, views: (await takenSlotsOf(ctx, character)).views }, args.slot);
    const options = await fillModels(ctx, character, args.slot);
    if (!options.length) {
      throw new ToolError('connection_required', 'No connected provider has an image model that can draw an angle from reference images. Ask the person to connect one on their account page; an agent cannot add keys.');
    }
    const chosen = args.modelId ? options.find(option => option.model.provider === args.provider && option.model.modelId === args.modelId) : options[0];
    if (!chosen) throw new ToolError('invalid_field', 'That model cannot fill an angle here. Use one get_character lists under fill.', { field: 'modelId', allowed: options.map(option => `${option.model.provider}:${option.model.modelId}`) });
    // The Worker's authority, as for generate: it keeps the cast and the fill.
    const request = validateRequest(ctx.env, chosen.request);
    const sent = request.cast!.members[0].viewIds.map(viewId => ({ characterId: character.id, viewId }));
    const started = await submitPrepared(ctx, request, chosen.estimate, args.idempotencyKey, async () => {
      const copied = await copyCastViews(ctx, sent);
      return { request: { ...request, referenceIds: copied }, copiedIds: copied };
    });
    return {
      structured: { ...started.structured, fill: { characterId: character.id, slot: args.slot, ...fillModelView(chosen) } },
      text: `${started.text} It draws ${character.name}'s ${args.slot} angle with ${chosen.model.label} (${providerLabel(chosen.model.provider)}); ${FILL_FILE_NAME} joins only if its match clears ${matchDisplayScore(admissionThreshold(args.slot))}.`,
    };
  },
});
