// cloud/src/character-media.ts
/**
 * The Worker's side of the provider media cache (spec: "Provider cache";
 * lib/characters/provider-media.ts). An account job whose cast goes to a
 * Runware Model that takes stored-media ids sends each character view as a
 * `mediaUUID`: cached per view, Connection and content hash in
 * `account_character_media` (migration 0017), uploaded once otherwise.
 *
 * Every read and write of the cache goes through `cloud/src/characters.ts`, so
 * `canAccessCharacter` decides, as it does for every other character access.
 * A job whose cast images cannot be matched to the account's characters (a
 * browser-only character, a view removed since) sends them as before.
 */
import type { CloudJobRequest } from '../../lib/account/contracts';
import { referenceSupport, storedCastOrder } from '../../lib/characters/compile';
import {
  contentHash,
  submitWithCachedMedia,
  type CachedMediaItem,
  type MediaCacheIO,
  type ResolvedMedia,
} from '../../lib/characters/provider-media';
import { runwareStoreMedia } from '../../lib/providers/runware';
import { findCharacterMedia, forgetCharacterMedia, getCharacter, recordCharacterMedia, type CharacterActor, type CharacterMediaKey } from './characters';
import type { JobRow } from './jobs';
import { base64Of, inputBytes } from './provider-adapters/media';
import { isLocal, type Env } from './security';

/** Who a job acts for: the agent that started it, or the person. Both may reference their own characters. */
export function jobActor(job: Pick<JobRow, 'user_id'> & { agent_id?: string | null }): CharacterActor {
  return { userId: job.user_id, via: job.agent_id ? 'agent' : 'session' };
}

/** Whether this job's cast goes by cached media id. Read from the catalog, as the compiler reads it. */
export function sendsCastById(r: CloudJobRequest): boolean {
  if (r.provider !== 'runware' || r.mediaType !== 'video' || r.inputMode !== 'reference' || !r.cast?.members.length) return false;
  return referenceSupport(r.provider, r.modelId)?.sendsById === true;
}

/**
 * The cast images of a job, in send order, as cache items. Null when the cast
 * cannot be matched exactly to the account's characters and their live views:
 * then the job sends every image as it always did.
 */
async function castItems(env: Env, job: JobRow, r: CloudJobRequest, images: readonly string[]): Promise<(CachedMediaItem & { index: number })[] | null> {
  const cast = r.cast!;
  const count = cast.members.reduce((total, member) => total + member.viewIds.length, 0);
  if (count === 0 || count > r.referenceIds.length || count > images.length) return null;
  const actor = jobActor(job);
  const characters = [];
  for (const member of cast.members) {
    const character = await getCharacter(env, actor, member.characterId, 'reference');
    if (!character) return null;
    characters.push({ id: character.id, views: character.views.filter(view => view.state === 'ready') });
  }
  const order = storedCastOrder(cast, characters);
  if (order.length !== count) return null;
  const items: (CachedMediaItem & { index: number })[] = [];
  for (const [index, image] of order.entries()) {
    let staged: { bytes: Uint8Array; mimeType: string };
    try { staged = await inputBytes(env, job, r.referenceIds[index]); } catch { return null; }
    const local = isLocal(env);
    const inline = local ? `data:${staged.mimeType};base64,${base64Of(staged.bytes)}` : images[index];
    items.push({ index, characterId: image.characterId, viewId: image.viewId, contentHash: await contentHash(staged.bytes), inline: async () => inline });
  }
  return items;
}

function cacheIO(env: Env, job: JobRow, apiKey: string, untracked?: string[]): MediaCacheIO {
  const actor = jobActor(job);
  const key = (item: CachedMediaItem): CharacterMediaKey => ({
    provider: 'runware', connectionId: job.connection_id!, connectionRevision: job.connection_revision!, contentHash: item.contentHash,
  });
  return {
    lookup: async item => (await findCharacterMedia(env, actor, item.characterId, item.viewId, key(item))) ?? undefined,
    // Production sends the scoped R2 address, which Runware fetches; locally the
    // provider cannot reach this machine, so the bytes go as a data URI.
    upload: async item => runwareStoreMedia(apiKey, await item.inline()),
    // A copy that could not be recorded (another job recorded the same bytes
    // first, or the view went meanwhile) is nobody's to delete later, so it is
    // handed to the caller to delete when this task ends.
    record: async (item, remoteId) => {
      const kept = await recordCharacterMedia(env, actor, item.characterId, item.viewId, key(item), remoteId).catch(() => false);
      if (!kept) untracked?.push(remoteId);
    },
    forget: async (_item, remoteId) => { await forgetCharacterMedia(env, actor, [remoteId]); },
  };
}

/**
 * Submit with the cast's images replaced by cached media ids where possible.
 * `images` are what the job would otherwise send (scoped addresses, or data
 * URIs locally). The ids it sent are returned so a task that later fails on a
 * stale id can forget them (`forgetStaleCastMedia`). Ids are never deleted when
 * the task ends: keeping them is the point of the cache.
 */
export async function submitCastWithMediaCache<T>(
  env: Env, job: JobRow, r: CloudJobRequest, apiKey: string, images: readonly string[],
  submit: (images: string[]) => Promise<T>,
  /** Receives uploads this job made but could not cache; the caller deletes them when the task ends, or at once if the submit fails. */
  untracked?: string[]
): Promise<{ result: T; castMedia: string[] }> {
  if (!sendsCastById(r) || !job.connection_id || job.connection_revision === null || job.connection_revision === undefined) {
    return { result: await submit([...images]), castMedia: [] };
  }
  const items = await castItems(env, job, r, images);
  if (!items) return { result: await submit([...images]), castMedia: [] };
  const rest = images.slice(items.length);
  const sent = await submitWithCachedMedia(items, cacheIO(env, job, apiKey, untracked), values => submit([...values, ...rest]));
  const discarded = new Set(untracked ?? []);
  return { result: sent.result, castMedia: idsOf(sent.media).filter(id => !discarded.has(id)) };
}

function idsOf(media: readonly ResolvedMedia[]): string[] {
  return media.filter(item => item.via !== 'inline').map(item => item.value);
}

/** A task that failed after it was accepted, on an id the provider no longer has: forget the ids it used. */
export async function forgetStaleCastMedia(env: Env, job: JobRow, remoteIds: readonly string[]): Promise<void> {
  if (remoteIds.length) await forgetCharacterMedia(env, jobActor(job), remoteIds).catch(() => 0);
}
