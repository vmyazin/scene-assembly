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
import { parseScoreServiceResponse, toResultMatch, type ScoreServiceRequest } from '../../../lib/characters/scorer/protocol';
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
  const response = await env.FACE_SCORER.getByName(owner).fetch('https://face-scorer/score', {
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
