/**
 * Server-side scoring of results an agent started
 * (docs/codex/specs/2026-12-08-character-library-design.md, "Where MCP results
 * are scored", option A with B as the fallback).
 *
 * A job from the studio is scored by the browser that shows it, so faces never
 * leave the browser for those. A job from a connected agent has no browser, so
 * after it is saved the Worker asks the scorer container, through short-lived
 * links, and writes the numbers. Every failure leaves the score `pending`: the
 * owner's browser scores it the next time the result is opened.
 *
 * Nothing here may throw. Scoring never changes a job's `saved` state.
 */
import type { ResultMatch } from '../../../lib/characters/types';
import {
  parseChainFrameServiceResponse,
  parseScoreServiceResponse,
  SCORER_FRAME_PATH,
  SCORER_SCORE_PATH,
  toResultMatch,
  type ChainFrameServiceMatch,
  type ScoreServiceRequest,
} from '../../../lib/characters/scorer/protocol';
import { isDrift } from '../../../lib/characters/thresholds';
import { jobAssets, type AssetRow } from '../assets';
import { characterViewAccess, loadCharacter, type CharacterActor } from '../characters';
import type { JobRow } from '../jobs';
import { mediaAccess } from '../media';
import { hash, isLocal, type Env } from '../security';
import { SCORER_RUN_TIMEOUT_MS } from './container-core';
import { castOf, markPending, writeMatches } from './scores';

/** The scorer id the local fake writes, so a fake number can never be mistaken for a measured one. */
export const DEV_FAKE_SCORER_ID = 'dev-fake@1';
/** The Durable Object stops its own run at SCORER_RUN_TIMEOUT_MS; this is the caller's slightly later backstop. */
const CALL_TIMEOUT_MS = SCORER_RUN_TIMEOUT_MS + 5_000;

type ScoreJob = Pick<JobRow, 'id' | 'user_id' | 'agent_id' | 'request_json'>;

/** Only a job an agent started, with a cast. Everything else is the browser's to score. */
export function wantsServerScore(job: Pick<JobRow, 'agent_id' | 'request_json'>): boolean {
  return Boolean(job.agent_id) && castOf(job.request_json) !== null;
}

const fakeScorer = (env: Env) => isLocal(env) && env.DEV_FAKE_SCORER === '1';

/**
 * `pnpm dev` runs without containers, so local work gets a deterministic stand-in,
 * in the spirit of DEV_FAKE_GENERATION: the same asset and character always read
 * the same number, spread from 0.20 to 0.90 so both sides of each threshold show up.
 */
async function fakeMatches(asset: AssetRow, characterIds: readonly string[], now: number): Promise<ResultMatch[]> {
  const matches: ResultMatch[] = [];
  for (const characterId of characterIds) {
    const unit = parseInt((await hash(`${asset.id}:${characterId}`)).slice(0, 8), 16) / 0xffffffff;
    const cosine = Math.round((0.2 + unit * 0.7) * 1000) / 1000;
    const frames = asset.kind === 'video' ? 5 : 1;
    matches.push({
      characterId, status: 'scored', scorer: DEV_FAKE_SCORER_ID, cosine,
      min: asset.kind === 'video' ? Math.round((cosine - 0.05) * 1000) / 1000 : cosine,
      ...(asset.kind === 'video' ? { minAtSeconds: 0 } : {}),
      framesWithFace: frames, framesSampled: frames, scoredBy: 'server', scoredAt: now,
    });
  }
  return matches;
}

/** Returns false when the scorer could not be used at all, so the caller stops trying the job's other results. */
async function scoreAsset(env: Env, owner: string, asset: AssetRow, now: number): Promise<boolean> {
  const cast = castOf(asset.metadata_json);
  if (!cast) return true;
  const characterIds = cast.members.map(member => member.characterId);
  if (fakeScorer(env)) {
    await writeMatches(env, owner, asset.id, await fakeMatches(asset, characterIds, now), now);
    return true;
  }
  if (!env.FACE_SCORER) return false;
  // The master is read through the character functions, so canAccessCharacter decides here
  // too: the job ran as an agent of this account, which may reference its characters.
  const actor: CharacterActor = { userId: owner, via: 'agent' };
  const members: ScoreServiceRequest['cast'] = [];
  const gone: ResultMatch[] = [];
  for (const characterId of characterIds) {
    const character = await loadCharacter(env, actor, characterId, 'reference');
    const link = character ? await characterViewAccess(env, actor, characterId, character.master_view_id, 'reference').catch(() => null) : null;
    if (link) members.push({ characterId, masterUrl: link.url });
    // Deleted since the job was accepted, or no longer this account's. Nothing can ever
    // compare against a master that is gone, the browser included, so this is final.
    else gone.push({ characterId, status: 'unavailable', reason: 'scorer-failed' });
  }
  if (gone.length) await writeMatches(env, owner, asset.id, gone, now);
  if (!members.length) return true;
  const result = await mediaAccess(env, owner, asset.id, 'download');
  const request: ScoreServiceRequest = { result: { url: result.url, kind: asset.kind }, cast: members };
  const response = await env.FACE_SCORER.getByName(owner).fetch(`https://face-scorer${SCORER_SCORE_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  if (response.status !== 200) { await response.body?.cancel().catch(() => {}); return false; }
  const answer = parseScoreServiceResponse(await response.json().catch(() => null), members.map(member => member.characterId));
  if (!answer) return false;
  // "No face" is a finding and is written. "Too large" and "the scorer failed" are the
  // container's own trouble, so those stay pending for the browser to try.
  const matches = answer.matches.filter(match => match.status === 'scored' || match.reason === 'no-face')
    .map(match => toResultMatch(match, answer.scorer, 'server', now));
  await writeMatches(env, owner, asset.id, matches, now);
  return true;
}

/**
 * Scores every result of a saved job an agent started. Marks all of them
 * `pending` first, so an agent polling the job sees the state at once.
 */
export async function scoreAgentJob(env: Env, job: ScoreJob, now = Date.now()): Promise<void> {
  try {
    if (!wantsServerScore(job)) return;
    const assets = await jobAssets(env, job.user_id, job.id);
    for (const asset of assets) {
      const cast = castOf(asset.metadata_json);
      if (cast) await markPending(env, job.user_id, asset.id, cast.members.map(member => member.characterId), now);
    }
    for (const asset of assets) {
      // A scorer that is busy, down or over its instance cap will answer the same way for
      // the next result, so stop at the first refusal and leave the rest to the browser.
      if (!await scoreAsset(env, job.user_id, asset, now)) return;
    }
  } catch {
    // Left pending. Not logged with the error's text: a failed fetch can quote a media link.
    console.warn('face scoring left pending', job.id);
  }
}

// ---------------------------------------------------------------------------
// For an agent changing a character, and for an agent's chained shot. Both
// answer `unavailable` rather than throw, and nothing here writes a score row:
// the caller decides what a number means.

/** The masters of these characters as scorer links, through `canAccessCharacter` (`reference`). Null when one is gone. */
async function masterLinks(env: Env, actor: CharacterActor, characterIds: readonly string[]): Promise<ScoreServiceRequest['cast'] | null> {
  const cast: ScoreServiceRequest['cast'] = [];
  for (const characterId of characterIds) {
    const character = await loadCharacter(env, actor, characterId, 'reference');
    const link = character ? await characterViewAccess(env, actor, characterId, character.master_view_id, 'reference').catch(() => null) : null;
    if (!link) return null;
    cast.push({ characterId, masterUrl: link.url });
  }
  return cast;
}

async function callScorer(env: Env, owner: string, path: string, request: ScoreServiceRequest): Promise<unknown> {
  const response = await env.FACE_SCORER!.getByName(owner).fetch(`https://face-scorer${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  if (response.status !== 200) { await response.body?.cancel().catch(() => {}); return null; }
  return response.json().catch(() => null);
}

export type ViewMeasure =
  | { status: 'scored'; cosine: number; scorer: string }
  | { status: 'no-face' }
  /** No container, a busy or failed one, or a master that is gone. */
  | { status: 'unavailable' };

/**
 * One library image against one character's master only, as an angle's
 * admission needs (never against a view added later). The container's own
 * comparison, so a server admission and a server result score agree.
 */
export async function measureAgainstMaster(env: Env, actor: CharacterActor, asset: Pick<AssetRow, 'id' | 'kind'>, characterId: string, now = Date.now()): Promise<ViewMeasure> {
  try {
    if (fakeScorer(env)) {
      const [match] = await fakeMatches(asset as AssetRow, [characterId], now);
      return match.status === 'scored' ? { status: 'scored', cosine: match.cosine, scorer: match.scorer } : { status: 'unavailable' };
    }
    if (!env.FACE_SCORER) return { status: 'unavailable' };
    const cast = await masterLinks(env, actor, [characterId]);
    if (!cast) return { status: 'unavailable' };
    const result = await mediaAccess(env, actor.userId, asset.id, 'download');
    const answer = parseScoreServiceResponse(await callScorer(env, actor.userId, SCORER_SCORE_PATH, { result: { url: result.url, kind: asset.kind }, cast }), [characterId]);
    const match = answer?.matches[0];
    if (!answer || !match) return { status: 'unavailable' };
    if (match.status === 'scored') return { status: 'scored', cosine: match.cosine, scorer: answer.scorer };
    return match.reason === 'no-face' ? { status: 'no-face' } : { status: 'unavailable' };
  } catch {
    console.warn('view measure unavailable', asset.id);
    return { status: 'unavailable' };
  }
}

export type ChainFrameOutcome =
  | { status: 'unavailable' }
  | {
      status: 'checked';
      pick: 'last' | 'earlier' | 'none';
      atSeconds?: number;
      matches: ChainFrameServiceMatch[];
      last?: ChainFrameServiceMatch[];
      frame?: { mimeType: 'image/jpeg'; bytes: Uint8Array };
    };

/** A 1×1 JPEG for the local fake: the fake generator does not make video, so any still stands in for its last frame. */
const FAKE_FRAME = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='), (char) => char.charCodeAt(0));

/**
 * The frame an agent's chained shot continues from: the previous shot's
 * closing frame, or the latest sampled frame that still holds, each compared
 * to every master of the previous shot's cast first. A frame is never handed
 * back unchecked: no scorer means `unavailable`.
 */
export async function chainFrameFromAsset(env: Env, actor: CharacterActor, asset: Pick<AssetRow, 'id' | 'kind'>, characterIds: readonly string[], now = Date.now()): Promise<ChainFrameOutcome> {
  try {
    if (fakeScorer(env)) {
      const matches = (await fakeMatches(asset as AssetRow, characterIds, now)).map((match): ChainFrameServiceMatch => match.status === 'scored'
        ? { characterId: match.characterId, cosine: match.cosine, status: isDrift(match.cosine) ? 'drifted' : 'holds' }
        : { characterId: match.characterId, cosine: null, status: 'missing' });
      const holds = matches.every(match => match.status === 'holds');
      return { status: 'checked', pick: holds ? 'last' : 'none', matches, ...(holds ? { frame: { mimeType: 'image/jpeg' as const, bytes: FAKE_FRAME } } : {}) };
    }
    if (!env.FACE_SCORER) return { status: 'unavailable' };
    const cast = await masterLinks(env, actor, characterIds);
    if (!cast) return { status: 'unavailable' };
    const result = await mediaAccess(env, actor.userId, asset.id, 'download');
    const answer = parseChainFrameServiceResponse(await callScorer(env, actor.userId, SCORER_FRAME_PATH, { result: { url: result.url, kind: asset.kind }, cast }), characterIds);
    if (!answer) return { status: 'unavailable' };
    return {
      status: 'checked', pick: answer.pick, matches: answer.matches,
      ...(answer.atSeconds !== undefined ? { atSeconds: answer.atSeconds } : {}),
      ...(answer.last ? { last: answer.last } : {}),
      ...(answer.frame ? { frame: { mimeType: answer.frame.mimeType, bytes: Uint8Array.from(atob(answer.frame.base64), (char) => char.charCodeAt(0)) } } : {}),
    };
  } catch {
    console.warn('chain frame unavailable', asset.id);
    return { status: 'unavailable' };
  }
}
