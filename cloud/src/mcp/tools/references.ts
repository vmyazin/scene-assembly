// cloud/src/mcp/tools/references.ts
import * as z from 'zod';
import { parseYouTubeUrl } from '../../../../lib/youtube/clip';
import { copyAssetToUpload, discardUploads, reserveUpload, storeStreamedUpload, storeUpload } from '../../uploads';
import { importYouTubeClip } from '../../youtube/import';
import { ToolError } from '../errors';
import { fetchReference } from '../fetch-reference';
import { defineTool, type ToolContext } from '../tool';
import { STAGEABLE_INPUT_MIMES } from '../../../../lib/providers/input-mimes';
import type { CompiledImage } from '../../../../lib/characters/compile';
import { copyCharacterViewToUpload } from '../../characters';
import { chainProblemText, secondsLabel, type ChainFrameCheck } from '../../../../lib/characters/chain';
import { isDrift, matchDisplayScore } from '../../../../lib/characters/thresholds';
import type { ChainFrameServiceMatch } from '../../../../lib/characters/scorer/protocol';
import { chainFrameFromAsset } from '../../scoring/client';
import { agentActor, characterNotFound, type ReferenceInput, type ResolvedChain } from './request';

const STAGEABLE = STAGEABLE_INPUT_MIMES;

export const addReference = defineTool({
  name: 'add_reference',
  title: 'Add a reference',
  description: 'Stage a reference image, a reference video, reference audio, or a source video for edit mode, for generate. Pass exactly one of: url (an https link to a media file, which Scene Assembly downloads now); upload with the file\'s mimeType and exact byte size, to get a putUrl, then PUT the file there with that Content-Type within 15 minutes, for example: curl -T cat.png -H "Content-Type: image/png" "<putUrl>"; or youtube with a YouTube link and startSeconds/endSeconds (one decimal), which cuts that section into an MP4 source video for edit mode — add provider and modelId to check the length against that model, and saveToLibrary: true to also keep it in the library (the returned assetId can then be passed as sourceVideo { assetId } to any later generate, with no re-import). Each returns an uploadId for references, referenceVideos, referenceAudios or sourceVideo that lasts 24 hours (a YouTube section is passed as sourceVideo in edit mode). YouTube imports are limited to 10 per hour per account. A file already in the library needs no staging: pass { assetId } to generate. Images are PNG, JPEG, WebP or AVIF up to 20 MB. A reference video is MP4 or QuickTime up to 100 MB. An edit source may be MP4 or MOV up to 200 MB, or WebM up to 100 MB. WebM is an edit source only and is refused if passed in referenceVideos. Audio is MP3 or WAV up to 15 MB. A URL is typed from its bytes, so QuickTime from a link is refused and a WebM from a link can only be an edit source; pass upload with video/quicktime for a MOV.',
  kind: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  input: z.object({
    url: z.string().max(2048).optional(),
    upload: z.object({ mimeType: z.enum(STAGEABLE), bytes: z.number().int().positive() }).optional(),
    youtube: z.object({
      url: z.string().max(2048),
      startSeconds: z.number().nonnegative(),
      endSeconds: z.number().positive(),
      provider: z.string().max(100).optional(),
      modelId: z.string().max(200).optional(),
      saveToLibrary: z.boolean().optional(),
    }).optional(),
  }),
  async run(ctx, args) {
    if ([args.url, args.upload, args.youtube].filter(Boolean).length !== 1) throw new ToolError('invalid_field', 'Pass exactly one of url, upload or youtube.', { field: 'url' });
    const owner = ctx.agent.user_id;
    if (args.youtube) {
      const { provider, modelId, saveToLibrary, ...range } = args.youtube;
      if (Boolean(provider) !== Boolean(modelId)) throw new ToolError('invalid_field', 'Pass provider and modelId together, or neither.', { field: 'youtube.modelId' });
      const clip = await importYouTubeClip(ctx.env, owner, { ...range, ...(provider && modelId ? { edit: { provider, modelId } } : {}), ...(saveToLibrary ? { saveToLibrary: true } : {}) });
      const saved = clip.assetId ? ` Saved to the library as asset ${clip.assetId}; later edits can pass { "assetId": "${clip.assetId}" } as sourceVideo.` : clip.libraryNotice ? ` ${clip.libraryNotice}` : '';
      return {
        structured: { ...clip },
        text: `Staged ${clip.durationSeconds}s (${clip.width}×${clip.height}) of YouTube video ${clip.source.videoId} as ${clip.uploadId}. Pass { "uploadId": "${clip.uploadId}" } as sourceVideo in edit mode.${saved}`,
      };
    }
    if (args.url && parseYouTubeUrl(args.url)) throw new ToolError('invalid_field', 'That is a YouTube page, not a media file. Pass it as youtube: { url, startSeconds, endSeconds } instead.', { field: 'url' });
    if (args.url) {
      const fetched = await fetchReference(ctx.env, args.url);
      const stored = await storeStreamedUpload(ctx.env, owner, fetched.body, fetched.mimeType, fetched.maxBytes);
      return {
        structured: { uploadId: stored.id, mimeType: fetched.mimeType, bytes: stored.bytes, expiresAt: stored.expiresAt },
        text: `Staged ${fetched.mimeType}, ${stored.bytes} bytes, as ${stored.id}.`,
      };
    }
    const { mimeType, bytes } = args.upload!;
    const reserved = await reserveUpload(ctx.env, owner, bytes, mimeType, 'agent-upload');
    return {
      structured: { uploadId: reserved.id, putUrl: reserved.url, putExpiresAt: reserved.urlExpiresAt, expiresAt: reserved.expiresAt },
      text: `PUT the file to putUrl with Content-Type ${mimeType} within 15 minutes, then pass { "uploadId": "${reserved.id}" } to generate.`,
    };
  },
});

/** Real upload ids for generate: staged uploads pass through (acceptJob checks
 *  ownership, readiness and roles), library files are copied. copiedIds lists only
 *  the ones this call itself copied, so generate can discard them if the job it
 *  was building never got submitted (a staged { uploadId } is never in this list —
 *  the agent made that one itself and keeps owning its lifecycle).
 *  If a later reference in the same call fails, every earlier copy is discarded
 *  here before the error reaches the caller, so a failed generate never leaves
 *  copies occupying input slots for their full 24 hours. */
export async function resolveReferences(ctx: ToolContext, references: ReferenceInput[] = [], sourceVideo?: ReferenceInput, referenceVideos: ReferenceInput[] = [], referenceAudios: ReferenceInput[] = []): Promise<{ referenceIds: string[]; referenceVideoIds: string[]; referenceAudioIds: string[]; sourceVideoId?: string; copiedIds: string[] }> {
  const copiedIds: string[] = [];
  const resolve = async (reference: ReferenceInput) => {
    if ('uploadId' in reference) return reference.uploadId;
    const id = await copyAssetToUpload(ctx.env, ctx.agent.user_id, reference.assetId);
    copiedIds.push(id);
    return id;
  };
  try {
    const referenceIds: string[] = [];
    for (const reference of references) referenceIds.push(await resolve(reference));
    const referenceVideoIds: string[] = [];
    for (const reference of referenceVideos) referenceVideoIds.push(await resolve(reference));
    const referenceAudioIds: string[] = [];
    for (const reference of referenceAudios) referenceAudioIds.push(await resolve(reference));
    const sourceVideoId = sourceVideo ? await resolve(sourceVideo) : undefined;
    return { referenceIds, referenceVideoIds, referenceAudioIds, ...(sourceVideoId ? { sourceVideoId } : {}), copiedIds };
  } catch (error) {
    if (copiedIds.length) await discardUploads(ctx.env, ctx.agent.user_id, copiedIds);
    throw error;
  }
}

/**
 * The compiled cast's views as staged job inputs, in send order. Each copy is
 * read through `canAccessCharacter` (action `reference`). A character or view
 * removed since the scene was compiled is `not_found`, and every copy this
 * call made is discarded first.
 */
export async function copyCastViews(ctx: ToolContext, images: readonly Pick<CompiledImage, 'characterId' | 'viewId'>[]): Promise<string[]> {
  const copied: string[] = [];
  try {
    for (const image of images) {
      const id = await copyCharacterViewToUpload(ctx.env, agentActor(ctx), image.characterId, image.viewId);
      if (!id) throw characterNotFound();
      copied.push(id);
    }
    return copied;
  } catch (error) {
    if (copied.length) await discardUploads(ctx.env, ctx.agent.user_id, copied);
    throw error;
  }
}

/** The container's numbers with the names the earlier shot was made with, as the studio words them. */
function frameCheck(chain: ResolvedChain, matches: readonly ChainFrameServiceMatch[], atSeconds?: number): ChainFrameCheck {
  const named = matches.map(match => ({ ...match, name: chain.members.find(member => member.characterId === match.characterId)?.name ?? 'A character' }));
  return { ok: named.every(match => match.status === 'holds' || match.status === 'not-face-checked'), matches: named, ...(atSeconds !== undefined ? { atSeconds } : {}) };
}

/** Per character, what an agent reads about the frame: 0 to 100 like every other match. */
function frameMatches(check: ChainFrameCheck) {
  return check.matches.map(match => ({ characterId: match.characterId, name: match.name, status: match.status, score: match.cosine === null ? null : matchDisplayScore(match.cosine) }));
}

/**
 * The earlier shot's frame for a chained shot, as a staged job input. The
 * scorer container picks it and compares it to every master first
 * (`pickChainFrame`, the studio's rule): a drifted frame is never chained,
 * and with no scorer nothing is chained either. The upload is the agent's
 * job's own; generate discards it if the job is never accepted.
 */
export async function stageChainFrame(ctx: ToolContext, chain: ResolvedChain): Promise<string> {
  const outcome = await chainFrameFromAsset(ctx.env, agentActor(ctx), chain.asset, chain.members.map(member => member.characterId), ctx.now());
  if (outcome.status === 'unavailable') {
    throw new ToolError('scorer_unavailable', 'The earlier shot\'s last frame could not be compared to the master images right now, and a frame is never chained unchecked. Try again in a minute.', {}, true);
  }
  if (outcome.pick === 'none') {
    const last = frameCheck(chain, outcome.matches, outcome.atSeconds);
    throw new ToolError('chain_drifted', `${chainProblemText(last)} No sampled frame of that shot holds up, so it cannot be continued. Generate it again, then chain from the new shot.`.trim(), { matches: frameMatches(last) });
  }
  if (outcome.pick === 'earlier' && !chain.useEarlierFrame) {
    const last = frameCheck(chain, outcome.last ?? outcome.matches);
    const at = outcome.atSeconds ?? 0;
    throw new ToolError('chain_drifted', `${chainProblemText(last)} The frame at ${secondsLabel(at)} holds: pass chain.useEarlierFrame true to continue from it instead.`.trim(), { matches: frameMatches(last), earlierFrameAtSeconds: at });
  }
  if (!outcome.frame) throw new ToolError('scorer_unavailable', 'The earlier shot\'s frame could not be read. Try again in a minute.', {}, true);
  // The container's pick is checked again here rather than trusted: every
  // character of that shot answered, none drifted by the shared line.
  const picked = frameCheck(chain, outcome.matches);
  const answered = chain.members.every(member => outcome.matches.some(match => match.characterId === member.characterId));
  if (!picked.ok || !answered || outcome.matches.some(match => match.cosine !== null && isDrift(match.cosine))) {
    throw new ToolError('scorer_unavailable', 'The earlier shot\'s frame could not be confirmed against the master images, and a frame is never chained unchecked. Try again in a minute.', {}, true);
  }
  return (await storeUpload(ctx.env, ctx.agent.user_id, outcome.frame.bytes, outcome.frame.bytes.byteLength, outcome.frame.mimeType)).id;
}
