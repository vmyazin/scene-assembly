// cloud/src/mcp/tools/characters.ts
/**
 * The account's characters, for connected agents
 * (docs/codex/specs/2026-12-08-character-library-design.md, "MCP support").
 *
 * Read and reference only. No tool anywhere in the server creates, edits or
 * deletes a character: creating one needs the real-person consent, which is a
 * person's statement. The one change an agent can make, adding an angle, is in
 * ./character-edits.ts, behind the person's "Allow changing characters"
 * switch; `canAccessCharacter` refuses an agent everything else.
 *
 * Every read goes through the functions in cloud/src/characters.ts, which
 * call `canAccessCharacter`. A missing id and another account's id are the
 * same `not_found`.
 */
import * as z from 'zod';
import { handleKey } from '../../../../lib/characters/handle';
import { consistencyStrength, identityViews } from '../../../../lib/characters/types';
import type { CloudCharacter } from '../../../../lib/account/contracts';
import { CHARACTER_THUMBNAIL_EDGE, characterThumbnailAccess, characterViewObject } from '../../characters';
import { providerLabel, type AgentProvider } from '../../../../lib/account/model-schema';
import { castModels, viewsSentAlone } from '../../../../lib/characters/compile';
import { ToolError } from '../errors';
import { defineTool, type ToolContext } from '../tool';
import { emptySlots, fillModels, fillModelView, takenSlotsOf } from './character-edits';
import { imagePreview } from './library';
import { agentActor, castableAccountCharacters, characterModels, characterNotFound } from './request';

const LINK_NOTE = 'Thumbnail links show a real person\'s face, expire after ten minutes and work for anyone holding them: never share or post them.';

/** The providers whose catalog has a model that takes characters, by their display names. */
function castProviders(): string {
  return [...new Set(castModels().map(support => support.provider))].map(provider => providerLabel(provider as AgentProvider)).join(', ');
}

async function thumbnail(ctx: ToolContext, character: CloudCharacter) {
  const link = await characterThumbnailAccess(ctx.env, agentActor(ctx), character.id);
  return link ? { thumbnailUrl: link.url, expiresAt: link.expiresAt } : null;
}

/** What both tools say about a character. */
function summary(character: CloudCharacter) {
  const views = identityViews(character.views);
  return {
    characterId: character.id,
    name: character.name,
    handle: character.handle,
    description: character.description,
    looks: character.looks.map(look => ({ lookId: look.id, label: look.label })),
    views: views.length,
    strength: consistencyStrength(views),
  };
}

export const listCharactersTool = defineTool({
  name: 'list_characters',
  title: 'List characters',
  description: `The person's characters: reusable people they set up in Scene Assembly, each with a locked face description, a master image and up to four angle views, and optional looks (outfits). Each has characterId, name, handle, description, looks (lookId and label), views (how many identity images it has), strength (good, great or best) and master with a ${CHARACTER_THUMBNAIL_EDGE}px thumbnailUrl. Put one in a scene with characters: [{ characterId, lookId }] on estimate_cost and generate, or by writing @handle in the prompt. Agents never create or delete characters; only when the person allows it can an agent add angles (add_character_view, fill_character_angle). ${LINK_NOTE}`,
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({}),
  async run(ctx) {
    const characters = await castableAccountCharacters(ctx, 'read');
    const listed = await Promise.all(characters.map(async character => ({ ...summary(character), master: await thumbnail(ctx, character) })));
    return {
      structured: { characters: listed },
      text: listed.length
        ? `${listed.length} character${listed.length === 1 ? '' : 's'}: ${listed.map(character => `${character.name} (@${character.handle})`).join(', ')}.`
        : 'This account has no characters. The person creates them in the Scene Assembly studio; an agent cannot.',
    };
  },
});

export const getCharacterTool = defineTool({
  name: 'get_character',
  title: 'Get a character',
  description: `One character in full: the list_characters fields, each look's outfit description, its views by slot, the master image inline as a small WebP, and models: every model on a connected provider that can take this character (provider, modelId, label, inputMode, referenceCapacity, and viewsSent when it is the only character in the scene). Run each with the inputMode it lists: "reference" for models that take reference images, "edit" for edit models that take each character as its own element (characterGroups "elements", named @Element1, @Element2 in the prompt; these need a sourceVideo). referenceCapacity is how many characters and reference images fit together. chainFirstFrame: true marks a model that can open a chained shot on the earlier shot's last frame and still take the characters (generate chain tier "first-frame"). When this agent may change characters, fill lists the empty angles and the models fill_character_angle can use, with their price. Pass characterId, or handle instead. ${LINK_NOTE}`,
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({
    characterId: z.string().min(1).max(64).optional().describe('From list_characters.'),
    handle: z.string().min(1).max(64).optional().describe('Instead of characterId, with or without the @.'),
  }),
  async run(ctx, args) {
    if (!args.characterId === !args.handle) throw new ToolError('invalid_field', 'Pass characterId or handle.', { field: 'characterId' });
    const characters = await castableAccountCharacters(ctx, 'read');
    const handle = args.handle?.replace(/^@/, '');
    const character = args.characterId
      ? characters.find(item => item.id === args.characterId)
      : characters.find(item => handleKey(item.handle) === handleKey(handle ?? ''));
    if (!character) throw characterNotFound();
    const models = (await characterModels(ctx)).map(({ support, descriptor }) => ({
      provider: support.provider, modelId: support.modelId, label: descriptor.label, mediaType: descriptor.mediaType,
      inputMode: support.mode, ...(support.kind === 'elements' ? { characterGroups: 'elements' as const } : {}),
      referenceCapacity: support.capacity, viewsSent: viewsSentAlone(character, support),
      ...(support.kind === 'references' && support.combinesWithFrames ? { chainFirstFrame: true as const } : {}),
    }));
    // Priced before the agent asks, as the studio prices its Fill with AI button.
    const empty = ctx.agent.allow_character_edits === 1 ? emptySlots(await takenSlotsOf(ctx, character)) : [];
    const fill = ctx.agent.allow_character_edits === 1
      ? { emptySlots: empty, models: empty.length ? (await fillModels(ctx, character, empty[0])).map(fillModelView) : [] }
      : undefined;
    const master = await characterViewObject(ctx.env, agentActor(ctx), character.id, character.masterViewId, 'read');
    const preview = master ? await imagePreview(ctx.env, master.view.object_key, CHARACTER_THUMBNAIL_EDGE) : null;
    const structured = {
      ...summary(character),
      looks: character.looks.map(look => ({ lookId: look.id, label: look.label, description: look.description, hasImage: Boolean(look.viewId) })),
      descriptionLocked: character.descriptionLockedAt !== null,
      viewSlots: identityViews(character.views).map(view => view.slot),
      master: await thumbnail(ctx, character),
      models,
      ...(fill ? { fill } : {}),
    };
    const text = `${character.name} (@${character.handle}), ${structured.views} view${structured.views === 1 ? '' : 's'}. ${models.length
      ? `${models.length} connected model${models.length === 1 ? '' : 's'} can take this character${models.some(model => model.inputMode === 'edit') ? ' (reference-image models in reference mode, element models in edit mode)' : ' in reference mode'}.`
      : `No connected provider has a model that takes characters. Ask the person to connect one of: ${castProviders()}.`}`;
    return {
      structured,
      text,
      ...(preview ? { content: [{ type: 'image' as const, data: preview, mimeType: 'image/webp' }] } : {}),
    };
  },
});
