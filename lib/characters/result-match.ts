/**
 * Lazy in-browser scoring of a result that has a cast.
 *
 * A result shown in the studio is scored by the browser that shows it: faces
 * never leave the browser for scoring. The score is then stored on the result,
 * as `GalleryRecord.match` for a browser result or through
 * `POST /api/account/assets/:id/match` for an account one. The same path is the
 * fallback for a job an agent started when the scorer container missed it.
 *
 * Nothing here loads the runtime or a model file unless a result has a cast
 * with a score still missing, so someone without characters never pays for it.
 */
import { MAX_REMOTE_VIDEO_BYTES, remoteVideoBlob } from '@/lib/media-download';
import type { RatingTarget } from '@/lib/results/rating';
import { sampleVideoFrames } from '@/lib/video-frame';
import { useAccountStore } from '@/store/useAccountStore';
import { useCharacterStore } from '@/store/useCharacterStore';
import { useGalleryStore } from '@/store/useGalleryStore';

import { currentAccountScope, fetchAccountCharacterView, getAccountCharacter, saveAccountAssetMatch, scopeIsCurrent, type AccountScope } from './account-client';
import { SCORER_ID } from './scorer/models';
import type { ScoreServiceMatch } from './scorer/protocol';
import { SCORE_FRAME_MAX_EDGE, scoreSampleTimes } from './scorer/schedule';
import { embedMaster, scoreFrames, type CastMaster } from './scorer/score';
import type { FaceScorer, PixelImage, ScoredFrame } from './scorer/types';
import { masterView, type ResultCast, type ResultCastMember, type ResultMatch } from './types';

/** A result that can carry a match: the same two homes a rating has. */
export type MatchTarget = RatingTarget;

/** A still result larger than this is not fetched for scoring. */
const MAX_SCORED_IMAGE_BYTES = 120_000_000;

export interface ResultMedia {
  kind: 'image' | 'video';
  blob: Blob;
}

export interface ResultScoringDeps {
  /** Asked for only once there is a face to compare against. */
  scorer: () => Promise<FaceScorer>;
  decodeImage: (blob: Blob) => Promise<PixelImage>;
  videoFrames: (blob: Blob) => AsyncIterable<ScoredFrame> | Iterable<ScoredFrame>;
  now?: () => number;
}

/** The real scorer, behind a dynamic import so the worker and the runtime stay out of the studio's bundle. */
const browserDeps: ResultScoringDeps = {
  scorer: async () => (await import('./scorer/browser')).loadFaceScorer(),
  decodeImage: async (blob) => (await import('./scorer/browser')).pixelsFromBlob(blob),
  videoFrames: (blob) => sampleVideoFrames(blob, scoreSampleTimes, SCORE_FRAME_MAX_EDGE),
};
let deps: ResultScoringDeps = browserDeps;

/** Test seam: score with a fake instead of the worker. Pass nothing to restore the real one. */
export function configureResultScoring(next?: ResultScoringDeps) {
  deps = next ?? browserDeps;
  running.clear();
  failed.clear();
}

/** Whether a result has a cast with at least one character still waiting for its score. */
export function needsScoring(result: { cast?: ResultCast; match?: readonly ResultMatch[] } | null | undefined): boolean {
  const members = result?.cast?.members ?? [];
  if (members.length === 0) return false;
  return members.some((member) => {
    const entry = result?.match?.find((match) => match.characterId === member.characterId);
    return !entry || entry.status === 'pending';
  });
}

/** One entry per character, in cast order: what a result shows before its scores arrive. */
export function matchEntries(cast: ResultCast, match: readonly ResultMatch[] | undefined): ResultMatch[] {
  return cast.members.map(
    (member) => match?.find((entry) => entry.characterId === member.characterId) ?? { characterId: member.characterId, status: 'pending' }
  );
}

/**
 * Scores one result against its cast. Each character is compared to its own
 * master image and nothing else. A character whose master cannot be loaded any
 * more (it was deleted) is `unavailable`; so is everyone when the clip is too
 * large to read. Throws when the scorer or the media itself fails, which the
 * caller treats as "still pending".
 */
export async function scoreResultMedia(
  media: ResultMedia,
  cast: ResultCast,
  loadMaster: (member: ResultCastMember) => Promise<Blob | null>,
  scoring: ResultScoringDeps = deps
): Promise<ResultMatch[]> {
  if (cast.members.length === 0) return [];
  if (media.kind === 'video' ? media.blob.size > MAX_REMOTE_VIDEO_BYTES : media.blob.size > MAX_SCORED_IMAGE_BYTES) {
    return cast.members.map((member) => ({ characterId: member.characterId, status: 'unavailable', reason: 'too-large' }));
  }
  const masters = new Map<string, Blob>();
  for (const member of cast.members) {
    const blob = await loadMaster(member);
    if (blob) masters.set(member.characterId, blob);
  }
  const gone = (member: ResultCastMember): ResultMatch => ({ characterId: member.characterId, status: 'unavailable', reason: 'scorer-failed' });
  // No master left to compare against: there is nothing to load a model for.
  if (masters.size === 0) return cast.members.map(gone);

  const scorer = await scoring.scorer();
  const present: CastMaster[] = [];
  for (const member of cast.members) {
    const blob = masters.get(member.characterId);
    if (blob) present.push({ characterId: member.characterId, embedding: await embedMaster(scorer, await scoring.decodeImage(blob)) });
  }
  const frames = media.kind === 'video' ? scoring.videoFrames(media.blob) : [{ image: await scoring.decodeImage(media.blob) }];
  const scored = await scoreFrames({ scorer, frames, cast: present, scoredBy: 'browser', now: scoring.now });
  return cast.members.map((member) => scored.find((entry) => entry.characterId === member.characterId) ?? gone(member));
}

/** The stored shape to the wire shape the account route takes: numbers only, no scorer or timestamps per entry. */
function wireMatch(match: ResultMatch): ScoreServiceMatch | null {
  if (match.status !== 'scored') {
    return match.status === 'pending' ? null : { characterId: match.characterId, status: 'unavailable', reason: match.reason ?? 'scorer-failed' };
  }
  return {
    characterId: match.characterId,
    status: 'scored',
    cosine: match.cosine,
    min: match.min,
    ...(match.minAtSeconds !== undefined ? { minAtSeconds: match.minAtSeconds } : {}),
    framesWithFace: match.framesWithFace,
    framesSampled: match.framesSampled,
  };
}

/** The master image of a cast member, from this browser's characters first and the account's second. Null when it is gone. */
async function masterBlob(member: ResultCastMember, scope: AccountScope | null): Promise<Blob | null> {
  await useCharacterStore.getState().hydrate();
  const local = useCharacterStore.getState().browser.find((character) => character.id === member.characterId);
  const blob = local && masterView(local)?.blob;
  if (blob) return blob;
  if (!scope) return null;
  try {
    const character = await getAccountCharacter(scope, member.characterId);
    return await fetchAccountCharacterView(scope, character.id, character.masterViewId);
  } catch (error) {
    // "Not found" is an answer: the character was deleted. Anything else is a failed read, and the score stays pending.
    if ((error as { reason?: string } | null)?.reason === 'not_found') return null;
    throw error;
  }
}

async function scoreBrowserRecord(recordId: string): Promise<void> {
  const record = useGalleryStore.getState().records.find((entry) => entry.id === recordId);
  if (!record?.cast || !needsScoring(record)) return;
  let blob = record.blob;
  if (!blob && record.sourceUrl) {
    blob = record.kind === 'video' ? await remoteVideoBlob(record.sourceUrl) : await (await fetch(record.sourceUrl)).blob();
  }
  // Nothing to read (the provider link expired and the file was never kept): it stays pending.
  if (!blob) return;
  const scope = currentAccountScope();
  const scored = await scoreResultMedia({ kind: record.kind, blob }, record.cast, (member) => masterBlob(member, scope));
  // A score that already landed is final; only the missing ones are filled in.
  const merged = matchEntries(record.cast, record.match).map((entry) =>
    entry.status === 'pending' ? scored.find((next) => next.characterId === entry.characterId) ?? entry : entry
  );
  await useGalleryStore.getState().setMatch(recordId, merged);
}

async function scoreAccountAsset(assetId: string): Promise<void> {
  const asset = useAccountStore.getState().assets.find((entry) => entry.id === assetId);
  const cast = asset?.metadata.cast;
  if (!asset || !cast || !needsScoring({ cast, match: asset.match })) return;
  const scope = currentAccountScope();
  if (!scope) return;
  const url = `/api/account/assets/${asset.id}/content`;
  const blob = asset.kind === 'video' ? await remoteVideoBlob(url, scope.signal) : await (await fetch(url, { signal: scope.signal })).blob();
  // The account may have changed while the file was read; these faces belong to the one that asked.
  if (!scopeIsCurrent(scope)) return;
  const scored = await scoreResultMedia({ kind: asset.kind, blob }, cast, (member) => masterBlob(member, scope));
  const waiting = new Set(matchEntries(cast, asset.match).filter((entry) => entry.status === 'pending').map((entry) => entry.characterId));
  const matches = scored.filter((entry) => waiting.has(entry.characterId)).map(wireMatch).filter((entry): entry is ScoreServiceMatch => entry !== null);
  const scorer = scored.find((entry) => entry.status === 'scored');
  if (matches.length === 0) return;
  // Every entry of one run shares a scorer; a run with no number names the pinned scorer.
  // Never load the scorer just for its id: that downloads the runtime and models to
  // label a result whose characters are all gone or whose file is too large.
  const saved = await saveAccountAssetMatch(scope, asset.id, scorer?.status === 'scored' ? scorer.scorer : SCORER_ID, matches);
  const state = useAccountStore.getState();
  // Owner and epoch guarded, so a score that lands after a sign-out cannot write into the next account's store.
  state.applyJobs(scope.ownerId, scope.epoch, state.jobs, state.assets.map((entry) => (entry.id === saved.id ? saved : entry)));
}

const keyOf = (target: MatchTarget) => (target.kind === 'browser' ? `browser:${target.recordId}` : `cloud:${target.assetId}`);
const running = new Map<string, Promise<void>>();
/** Results whose scoring threw in this session. Not retried on every render; a reload tries again. */
const failed = new Set<string>();
let queue: Promise<void> = Promise.resolve();

/**
 * Scores a result if it has a cast and a score is still missing, and stores
 * the outcome. Safe to call on every render: a result is scored once, results
 * are scored one at a time, and a failure leaves the score pending without
 * throwing.
 */
export function ensureResultMatch(target: MatchTarget): Promise<void> {
  const key = keyOf(target);
  const existing = running.get(key);
  if (existing) return existing;
  if (failed.has(key)) return Promise.resolve();
  const run = queue.then(async () => {
    try {
      if (target.kind === 'browser') await scoreBrowserRecord(target.recordId);
      else await scoreAccountAsset(target.assetId);
    } catch {
      failed.add(key);
    } finally {
      running.delete(key);
    }
  });
  queue = run;
  running.set(key, run);
  return run;
}
