/**
 * Fill with AI for connected agents (spec, "Can agents create or change
 * characters?"; Simon's Phase 2 rule: a fill joins only at the slot's
 * admission bar, against the master only).
 *
 * `fill_character_angle` starts an ordinary image job carrying `fill` and a
 * one-character `cast`. Once it is saved, `scoreAgentJob` scores the image
 * against that master like any agent result, and `admitAgentFill` then adds it
 * as the angle only when that score clears the bar, the slot is still empty
 * and the agent may still change characters. Whatever happens, the image stays
 * in the library: a fill the scorer could not reach is scored later by the
 * owner's browser, and the agent can then add it with `add_character_view`.
 *
 * Nothing here throws. Admission never changes the job's `saved` state.
 */
import type { CloudJobFill, CloudJobRequest } from '../../../lib/account/contracts';
import { admissionThreshold, admitsView, matchDisplayScore } from '../../../lib/characters/thresholds';
import { jobAssets, type AssetRow } from '../assets';
import { addAgentView, characterViewState, type CharacterActor } from '../characters';
import type { JobRow } from '../jobs';
import { activeAgent } from '../mcp/agents';
import type { Env } from '../security';

/**
 * The view id an agent's angle from this library file gets. One per file and
 * per character, kept after the view is removed, so the same image can never
 * join twice and a removed one cannot be put back by an agent.
 */
export function agentViewId(assetId: string): string {
  return `a-${assetId}`.slice(0, 64);
}

/** The request's fill, read defensively: validateRequest kept it only when well-formed. */
export function fillOf(requestJson: string): CloudJobFill | null {
  try {
    const fill = (JSON.parse(requestJson) as Partial<CloudJobRequest>).fill;
    return fill && typeof fill.characterId === 'string' && typeof fill.slot === 'string' ? fill : null;
  } catch {
    return null;
  }
}

/** The stored score of one result against one character, owner-scoped. */
export async function storedScore(env: Env, owner: string, assetId: string, characterId: string) {
  return env.DB.prepare('SELECT status, reason, cosine FROM account_asset_scores WHERE user_id=? AND asset_id=? AND character_id=?')
    .bind(owner, assetId, characterId).first<{ status: 'pending' | 'scored' | 'unavailable'; reason: string | null; cosine: number | null }>();
}

/** The image a fill made: its first image output. */
function fillImage(assets: readonly AssetRow[]): AssetRow | undefined {
  return assets.find(asset => asset.kind === 'image');
}

type FillJob = Pick<JobRow, 'id' | 'user_id' | 'agent_id' | 'request_json'>;

/**
 * Adds a saved fill to its character when its stored score clears the slot's
 * bar. Only for a job an agent started, and only while that agent is still
 * connected with "Allow changing characters" on: the person may have turned it
 * off while the image was being made.
 */
export async function admitAgentFill(env: Env, job: FillJob): Promise<void> {
  try {
    const fill = fillOf(job.request_json);
    if (!fill || !job.agent_id) return;
    const agent = await activeAgent(env, job.agent_id, job.user_id);
    if (!agent || agent.allow_character_edits !== 1) return;
    const asset = fillImage(await jobAssets(env, job.user_id, job.id));
    if (!asset) return;
    const score = await storedScore(env, job.user_id, asset.id, fill.characterId);
    if (score?.status !== 'scored' || score.cosine === null || !admitsView(score.cosine, fill.slot)) return;
    const actor: CharacterActor = { userId: job.user_id, via: 'agent', characterEdits: true };
    await addAgentView(env, actor, fill.characterId, {
      viewId: agentViewId(asset.id), slot: fill.slot, origin: 'ai-fill', match: score.cosine,
      source: { objectKey: asset.object_key, bytes: asset.bytes },
    });
  } catch {
    // Left in the library, unadded. Not logged with the error's text.
    console.warn('agent fill left unadded', job.id);
  }
}

export type FillStatus = 'added' | 'removed' | 'pending' | 'refused' | 'not_added';
export interface FillView {
  characterId: string;
  slot: CloudJobFill['slot'];
  status: FillStatus;
  assetId?: string;
  viewId?: string;
  /** 0 to 100, once scored. */
  score?: number | null;
  /** The score the slot needs, on the same 0 to 100 scale. */
  needs: number;
  message: string;
}

/**
 * What became of a saved fill, as `get_job` reports it. Read from what is
 * stored (the view, the score), so it is right however the admission went.
 * Null for a job that is not a fill or not saved.
 */
export async function fillView(env: Env, job: Pick<JobRow, 'id' | 'user_id' | 'state' | 'request_json'>, assets: readonly AssetRow[]): Promise<FillView | null> {
  const fill = fillOf(job.request_json);
  if (!fill || job.state !== 'saved') return null;
  const needs = matchDisplayScore(admissionThreshold(fill.slot));
  const base = { characterId: fill.characterId, slot: fill.slot, needs };
  const asset = fillImage(assets);
  if (!asset) return { ...base, status: 'refused', message: 'The run saved no image, so there is nothing to add.' };
  const viewId = agentViewId(asset.id);
  // Through the one access check, like every other character read.
  const view = await characterViewState(env, { userId: job.user_id, via: 'agent' }, fill.characterId, viewId);
  const score = await storedScore(env, job.user_id, asset.id, fill.characterId);
  const shown = score?.status === 'scored' && score.cosine !== null ? matchDisplayScore(score.cosine) : null;
  const withAsset = { ...base, assetId: asset.id, score: shown };
  if (view === 'live') return { ...withAsset, status: 'added', viewId, message: `Added as the ${fill.slot} angle (match ${shown ?? 'measured'}).` };
  if (view === 'removed') return { ...withAsset, status: 'removed', viewId, message: 'It was added, and the person has since removed it.' };
  if (view === 'gone') return { ...withAsset, status: 'refused', message: 'Not added: the character is no longer available. The image stays in the library.' };
  if (!score || score.status === 'pending') {
    return { ...withAsset, status: 'pending', message: 'Waiting for the match score against the master image. get_job with waitSeconds waits for it; if it stays pending, call add_character_view with this assetId later.' };
  }
  if (score.status === 'unavailable' || score.cosine === null) {
    return { ...withAsset, status: 'refused', message: score.reason === 'no-face' ? 'Not added: no face was found in the generated angle.' : 'Not added: the generated angle could not be compared to the master image.' };
  }
  if (!admitsView(score.cosine, fill.slot)) {
    return { ...withAsset, status: 'refused', message: `Not added: the generated angle looks like a different person (match ${shown}, needs ${needs}). It stays in the library.` };
  }
  return { ...withAsset, status: 'not_added', message: `It matches (${shown}) but was not added: the slot already has an image, or this agent may no longer change characters. Call add_character_view with this assetId to try again.` };
}
