// lib/characters/provider-media.ts
/**
 * The provider media cache (spec: "Provider cache" and "When slots run out").
 *
 * A character view is uploaded to a provider's media store once, and later
 * scenes send the provider's id for it instead of the bytes. That is what lets
 * the compiler fill a Model's vendor `maxImages` rather than the five inline
 * images a data-URI request can practically carry.
 *
 * Only Runware has a media store wired here (`mediaStorage`, read 2026-12-08
 * from https://runware.ai/docs/models-api/media-storage.md: upload returns a
 * `mediaUUID` "you can reuse as input anywhere in the API", delete removes it
 * "permanently"; the page states no expiry and no behaviour for an unknown id).
 * Each Model's own page is what says its field takes that UUID, which the
 * catalog records as `ProviderVideoInputCapability.mediaIds`.
 *
 * An entry is keyed by the bytes' SHA-256, the provider and the Connection, so
 * an id is only ever sent for exactly the bytes it was made from, on the account
 * that holds it. `viewId` says which view the entry belongs to, so removing a
 * view or a character can remove its provider copies.
 *
 * Pure apart from `crypto.subtle`, with relative imports, so the studio and the
 * Worker share it the way they share `compile.ts`.
 */
import type { ProviderId } from '../providers/types';
import type { ProviderMediaRef } from './types';

/** Providers whose media store this app uploads character views to. */
export const MEDIA_CACHE_PROVIDERS = ['runware'] as const;
export type MediaCacheProvider = (typeof MEDIA_CACHE_PROVIDERS)[number];

export function hasMediaCache(provider: string): provider is MediaCacheProvider {
  return (MEDIA_CACHE_PROVIDERS as readonly string[]).includes(provider);
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Lower-case hex SHA-256 of the bytes. The cache key for one image. */
export async function contentHash(bytes: ArrayBuffer | Uint8Array | Blob): Promise<string> {
  // Duck-typed, not instanceof: bytes can come from another realm (a test DOM, a Worker binding).
  const buffer = ArrayBuffer.isView(bytes)
    ? bytes
    : typeof (bytes as Blob).arrayBuffer === 'function' ? await (bytes as Blob).arrayBuffer() : (bytes as ArrayBuffer);
  // A copy in this realm's Uint8Array, which WebCrypto accepts wherever the bytes came from.
  return hex(await crypto.subtle.digest('SHA-256', new Uint8Array(buffer)));
}

/**
 * A guest's Connection, as the cache names it: a hash of the provider and the
 * key held in `store/useAppStore.ts`. Never the key, and not reversible to it.
 * A different key is a different provider account, so its ids never match.
 */
export async function guestConnection(provider: ProviderId, apiKey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`scene-assembly-media\n${provider}\n${apiKey.trim()}`));
  return `key:${hex(digest).slice(0, 32)}`;
}

/**
 * A signed-in account's Connection: `account_connections.id` plus `revision`.
 * Replacing the key bumps the revision, so ids stored under the old key are
 * ignored rather than sent to an account that does not hold them.
 */
export function accountConnection(connectionId: string, revision: number): string {
  return `conn:${connectionId}@${revision}`;
}

export interface MediaKey {
  provider: ProviderMediaRef['provider'];
  connection: string;
  contentHash: string;
}

/** The cached id for exactly these bytes on this Connection, if any. */
export function findMediaRef(refs: readonly ProviderMediaRef[], key: MediaKey): ProviderMediaRef | undefined {
  return refs.find((ref) => ref.kind === 'media-uuid' && ref.provider === key.provider && ref.connection === key.connection && ref.contentHash === key.contentHash);
}

/** The list with `ref` in it, replacing any entry for the same bytes on the same Connection. */
export function withMediaRef(refs: readonly ProviderMediaRef[], ref: ProviderMediaRef): ProviderMediaRef[] {
  return [...refs.filter((item) => !(item.kind === ref.kind && item.provider === ref.provider && item.connection === ref.connection && item.contentHash === ref.contentHash)), ref];
}

/** Split entries into those to keep and those whose provider copies should go. */
export function partitionMediaRefs(
  refs: readonly ProviderMediaRef[],
  remove: (ref: ProviderMediaRef) => boolean
): { kept: ProviderMediaRef[]; removed: ProviderMediaRef[] } {
  const kept: ProviderMediaRef[] = [];
  const removed: ProviderMediaRef[] = [];
  for (const ref of refs) (remove(ref) ? removed : kept).push(ref);
  return { kept, removed };
}

/** Entries for views the character no longer has: a removed angle, a dropped outfit image. */
export function orphanedMediaRefs(character: { views: readonly { id: string }[]; providerMedia: readonly ProviderMediaRef[] }) {
  const live = new Set(character.views.map((view) => view.id));
  return partitionMediaRefs(character.providerMedia, (ref) => !live.has(ref.viewId));
}

/** Runware's ids are UUIDs; anything else in a cache entry is not sent. */
export const MEDIA_UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;

/**
 * Whether a failed request blamed a stored media id: the provider no longer has
 * it (deleted elsewhere, expired, another account). The cached id is then
 * dropped and the image itself is sent.
 *
 * Runware's documentation states no error for an unknown `mediaUUID`, so this
 * reads what it does document: `errors[].parameter` names the field at fault,
 * and a 4xx that names an image input field, or says media or UUID, is treated
 * as stale. Credentials, credit and rate refusals never are.
 */
export function isStaleMediaError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  if (typeof status !== 'number' || (status !== 400 && status !== 404 && status !== 410 && status !== 422)) return false;
  const parameter = (error as { parameter?: unknown }).parameter;
  // Only the field cached ids travel in. A refused first frame, reference video
  // or other input is not about a cached id, and treating it as one would
  // delete good copies and resend for a refusal that comes back anyway.
  if (typeof parameter === 'string') {
    if (/referenceImages|media\s*uuid/i.test(parameter)) return true;
    if (/frameImages|referenceVideos|referenceAudios|\bvideo\b|\baudio\b/i.test(parameter)) return false;
  }
  const message = error instanceof Error ? error.message : String((error as { message?: unknown }).message ?? '');
  return isStaleMediaMessage(message);
}

/**
 * The position of the refused image, when the provider's `parameter` names one
 * (`inputs.referenceImages[2]` or `inputs.referenceImages.2`). Runware does not
 * document an indexed form, so usually there is none, and every cached id in
 * the request is then treated as suspect.
 */
export function staleMediaIndex(error: unknown): number | undefined {
  const parameter = error !== null && typeof error === 'object' ? (error as { parameter?: unknown }).parameter : undefined;
  const match = typeof parameter === 'string' ? parameter.match(/referenceImages(?:\[(\d+)\]|\.(\d+))/) : null;
  return match ? Number(match[1] ?? match[2]) : undefined;
}

/** The same judgement on a failure reason alone, as a refused submit reports it. */
export function isStaleMediaMessage(message: string | undefined): boolean {
  if (!message) return false;
  return isStaleMediaTaskError(message) || /(?:image|media)[^.]{0,40}(?:not found|does not exist|expired|no longer)/i.test(message);
}

/**
 * The stricter reading for a task that already failed. Forgetting there also
 * deletes the copies other running jobs may still be sending, and nothing is
 * resent, so only a reason that names a media id explicitly counts.
 */
export function isStaleMediaTaskError(message: string | undefined): boolean {
  if (!message) return false;
  return /media\s*uuid|mediauuid|\buuid\b|media (?:was )?not found|unknown media/i.test(message);
}

/** One cast image, as the cache resolves it. */
export interface CachedMediaItem {
  characterId: string;
  viewId: string;
  contentHash: string;
  /** What is sent when no id can be: a data URI or an address the provider can fetch. */
  inline: () => Promise<string>;
}

/** Where the cache lives and how the provider is reached. The studio and the Worker each supply one. */
export interface MediaCacheIO {
  lookup: (item: CachedMediaItem) => Promise<string | undefined>;
  /** Store the image at the provider and return its id. */
  upload: (item: CachedMediaItem) => Promise<string>;
  record: (item: CachedMediaItem, remoteId: string) => Promise<void>;
  /**
   * Drop an entry the provider refused, and delete its copy best effort: when
   * the provider does not say which id failed, the ones that were fine would
   * otherwise stay in the person's storage with nothing pointing at them.
   */
  forget: (item: CachedMediaItem, remoteId: string) => Promise<void>;
}

export interface ResolvedMedia {
  /** The id or the inline image, as it goes in the request. */
  value: string;
  via: 'cached' | 'uploaded' | 'inline';
}

export class MediaCacheError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaCacheError';
  }
}

export interface MediaSendOptions {
  /**
   * The most images that may go inline. The studio's browser path posts data
   * URIs through its own route, so a cast sent by id cannot fall back to more
   * inline images than the Model's `clientMaxImages`; past that, the fallback
   * uploads the image again instead.
   */
  maxInline?: number;
}

function inlineCount(media: readonly ResolvedMedia[]) {
  return media.filter((item) => item.via === 'inline').length;
}

const TOO_MANY_INLINE = 'The provider could not store this scene\'s character images, and that many cannot be sent directly. Try again in a moment, or remove a character.';

async function uploadOrInline(item: CachedMediaItem, io: MediaCacheIO): Promise<ResolvedMedia> {
  let id: string;
  try {
    id = await io.upload(item);
  } catch {
    return { value: await item.inline(), via: 'inline' };
  }
  // A cache that cannot be written only costs the next scene an upload.
  await io.record(item, id).catch(() => undefined);
  return { value: id, via: 'uploaded' };
}

/**
 * Each image as an id where possible: a cached id for these bytes on this
 * Connection, else a fresh upload (recorded for next time), else the image
 * itself when the upload fails.
 */
export async function resolveCachedMedia(items: readonly CachedMediaItem[], io: MediaCacheIO, options: MediaSendOptions = {}): Promise<ResolvedMedia[]> {
  const media: ResolvedMedia[] = [];
  for (const item of items) {
    const cached = await io.lookup(item).catch(() => undefined);
    media.push(cached && MEDIA_UUID.test(cached) ? { value: cached, via: 'cached' } : await uploadOrInline(item, io));
  }
  if (options.maxInline !== undefined && inlineCount(media) > options.maxInline) throw new MediaCacheError(TOO_MANY_INLINE);
  return media;
}

/**
 * Resolve the images, submit, and if the provider refuses a cached id as stale,
 * forget it and submit once more with that image sent instead (inline while the
 * inline budget allows, otherwise uploaded again). Without an index naming the
 * refused image, every cached id in the request is forgotten and resent. Ids
 * uploaded for this request are fresh and are not second-guessed. Any other
 * failure is the caller's.
 */
export async function submitWithCachedMedia<T>(
  items: readonly CachedMediaItem[],
  io: MediaCacheIO,
  submit: (values: string[]) => Promise<T>,
  options: MediaSendOptions = {}
): Promise<{ result: T; media: ResolvedMedia[] }> {
  const media = await resolveCachedMedia(items, io, options);
  try {
    return { result: await submit(media.map((item) => item.value)), media };
  } catch (error) {
    const cached = media.flatMap((item, index) => (item.via === 'cached' ? [index] : []));
    if (!cached.length || !isStaleMediaError(error)) throw error;
    const named = staleMediaIndex(error);
    // The vendor blamed an image that is not a cached id (the person's own, a fresh upload): not ours to fix.
    if (named !== undefined && !cached.includes(named)) throw error;
    const stale = named !== undefined ? [named] : cached;
    const retried = [...media];
    for (const index of stale) {
      await io.forget(items[index], media[index].value).catch(() => undefined);
      const room = options.maxInline === undefined || inlineCount(retried) < options.maxInline;
      if (room) retried[index] = { value: await items[index].inline(), via: 'inline' };
      else {
        const id = await io.upload(items[index]).catch(() => {
          throw new MediaCacheError(TOO_MANY_INLINE);
        });
        await io.record(items[index], id).catch(() => undefined);
        retried[index] = { value: id, via: 'uploaded' };
      }
    }
    return { result: await submit(retried.map((item) => item.value)), media: retried };
  }
}
