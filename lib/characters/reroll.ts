/**
 * "Reroll this shot" for a drifted result (spec, Consistency engine (e)).
 *
 * A reroll resubmits the stored request unchanged: same cast, same views, same
 * compiled prompt, same settings. Nothing is recompiled, because a recompile
 * could pick different views than the shot that drifted. This file builds that
 * request from what the result remembers and says why when it no longer can.
 * Submitting it is the workspace's job (see `store/useRerollStore.ts`).
 */
import type { CloudJobRequest } from '@/lib/account/contracts';
import type { DraftValue } from '@/lib/draft/carry-over';
import type { GalleryRecord } from '@/lib/gallery/storage';

import { isDrift } from './thresholds';
import type { CharacterView, ResultCast, ResultMatch } from './types';

export type RerollRequest =
  | {
      kind: 'browser';
      recordId: string;
      mediaType: 'image' | 'video';
      provider: string;
      modelId?: string;
      inputMode?: string;
      /** The compiled prompt exactly as it was sent, not the prompt as written. */
      prompt: string;
      controlValues: Record<string, DraftValue>;
      cast: ResultCast;
    }
  /** An account result keeps its whole job request, compiled prompt and cast included. */
  | { kind: 'cloud'; assetId: string; request: CloudJobRequest & { cast: ResultCast } };

/** Whether any character in the result scored under the drift threshold. */
export function hasDrift(match: readonly ResultMatch[] | undefined): boolean {
  return (match ?? []).some((entry) => entry.status === 'scored' && isDrift(entry.cosine));
}

export function rerollFromRecord(record: GalleryRecord): RerollRequest | null {
  if (!record.cast?.members.length) return null;
  // An edit (a cast compiled to Kling elements) needs its source clip again,
  // and the browser does not keep it, so it cannot be resubmitted as it was.
  if (record.inputMode === 'edit') return null;
  // A chained shot also sent the earlier shot's frame, which is not kept with it.
  if (record.cast.chain) return null;
  return {
    kind: 'browser',
    recordId: record.id,
    mediaType: record.kind,
    provider: record.provider,
    ...(record.modelId ? { modelId: record.modelId } : {}),
    ...(record.inputMode ? { inputMode: record.inputMode } : {}),
    prompt: record.prompt,
    controlValues: record.controlValues,
    cast: record.cast,
  };
}

export function rerollFromAsset(asset: { id: string; metadata: CloudJobRequest }): RerollRequest | null {
  const { cast } = asset.metadata;
  if (!cast?.members.length) return null;
  // The studio's reroll resends the cast's views, not an edit's source clip.
  if (asset.metadata.inputMode === 'edit') return null;
  // A chained shot's frame is not a character view, so the studio's reroll cannot resend it.
  if (cast.chain) return null;
  return { kind: 'cloud', assetId: asset.id, request: { ...asset.metadata, cast } };
}

/**
 * Why this shot cannot be rerolled as it was, or null when it can. The views a
 * result was made with must all still exist: a reroll with a different set of
 * images is a different shot, and silently substituting one would hide that.
 */
export function rerollBlocker(cast: ResultCast, characters: readonly { id: string; views: readonly Pick<CharacterView, 'id'>[] }[]): string | null {
  for (const member of cast.members) {
    const character = characters.find((entry) => entry.id === member.characterId);
    if (!character) return `${member.name} has been deleted, so this shot cannot be rerolled as it was.`;
    if (member.viewIds.some((viewId) => !character.views.some((view) => view.id === viewId))) {
      return `An image of ${member.name} used in this shot has been removed, so it cannot be rerolled as it was.`;
    }
  }
  return null;
}
