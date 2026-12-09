/**
 * Face-match scores on saved results (`account_asset_scores`).
 * docs/codex/specs/2026-12-08-character-library-design.md, "Match scores on
 * results" and "Where MCP results are scored".
 *
 * Two writers, one table: the scorer container for jobs an agent started
 * (`scoreAgentJob` in ./client.ts) and the owner's browser for everything else
 * and for whatever the container missed (`POST /api/account/assets/:id/match`).
 * Only numbers are stored. No embedding ever reaches this Worker.
 */
import type { CloudAsset, CloudJobRequest } from '../../../lib/account/contracts';
import { isDrift, matchDisplayScore } from '../../../lib/characters/thresholds';
import { CHAIN_TIERS, type MatchStatus, type ResultCast, type ResultCastMember, type ResultChain, type ResultMatch, type UnscoredReason } from '../../../lib/characters/types';
import { parseScoreServiceMatch, SCORER_MAX_CAST, toResultMatch } from '../../../lib/characters/scorer/protocol';
import { AccountError } from '../jobs';
import type { Env } from '../security';

const CHARACTER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SCORER = /^[\w.@-]{1,64}$/;
const REASONS: readonly UnscoredReason[] = ['no-face', 'too-large', 'scorer-failed'];

interface ScoreRow {
  asset_id: string; character_id: string; user_id: string; status: MatchStatus; reason: string | null; scorer: string | null;
  cosine: number | null; min_cosine: number | null; min_at_seconds: number | null;
  frames_with_face: number | null; frames_sampled: number | null;
  scored_by: 'browser' | 'server' | null; scored_at: number | null; created_at: number;
}

/**
 * The cast a job request or an asset's stored metadata carries, or null.
 * Read defensively: the field is optional, older rows have none, and the JSON
 * is something a client once sent. Members are capped and de-duplicated, so a
 * malformed cast can never fan out into unbounded rows or scorer calls.
 */
export function castOf(source: string | Pick<CloudJobRequest, 'cast'> | null | undefined): ResultCast | null {
  let value: unknown = source;
  if (typeof source === 'string') {
    try { value = JSON.parse(source); } catch { return null; }
  }
  const cast = (value as { cast?: unknown } | null | undefined)?.cast;
  if (!cast || typeof cast !== 'object') return null;
  const { prompt, members } = cast as { prompt?: unknown; members?: unknown };
  if (!Array.isArray(members)) return null;
  const seen = new Set<string>();
  const kept: ResultCastMember[] = [];
  for (const entry of members) {
    if (!entry || typeof entry !== 'object') continue;
    const { characterId, name, handle, lookId, viewIds } = entry as Record<string, unknown>;
    if (typeof characterId !== 'string' || !CHARACTER_ID.test(characterId) || seen.has(characterId)) continue;
    seen.add(characterId);
    kept.push({
      characterId,
      name: typeof name === 'string' ? name : '',
      handle: typeof handle === 'string' ? handle : '',
      ...(typeof lookId === 'string' ? { lookId } : {}),
      viewIds: Array.isArray(viewIds) ? viewIds.filter((id): id is string => typeof id === 'string') : [],
    });
    if (kept.length === SCORER_MAX_CAST) break;
  }
  if (!kept.length) return null;
  const chain = chainOf((cast as { chain?: unknown }).chain);
  return { prompt: typeof prompt === 'string' ? prompt : '', members: kept, ...(chain ? { chain } : {}) };
}

/** A chained shot's note (`ResultCast.chain`), read as defensively as the rest of the cast. */
function chainOf(value: unknown): ResultChain | null {
  if (!value || typeof value !== 'object') return null;
  const { tier, from, fromJobId } = value as Record<string, unknown>;
  if (!(CHAIN_TIERS as readonly unknown[]).includes(tier)) return null;
  return {
    tier: tier as ResultChain['tier'],
    ...(typeof from === 'string' && from ? { from: from.slice(0, 120) } : {}),
    ...(typeof fromJobId === 'string' && /^[\w-]{1,64}$/.test(fromJobId) ? { fromJobId } : {}),
  };
}

/** The asset's cast, read from its own row and scoped to its owner. Null when it has none or is not this owner's. */
async function assetCast(env: Env, owner: string, assetId: string): Promise<ResultCast | null> {
  const row = await env.DB.prepare('SELECT metadata_json FROM account_assets WHERE id=? AND user_id=? AND deleted=0').bind(assetId, owner).first<{ metadata_json: string }>();
  return row ? castOf(row.metadata_json) : null;
}

/**
 * "The scorer has not finished yet, or the fallback has not run." Inserted
 * before the container is called, so an agent polling the job sees `pending`
 * rather than nothing. A row that already exists is left alone.
 */
export async function markPending(env: Env, owner: string, assetId: string, characterIds: readonly string[], now = Date.now()): Promise<void> {
  const cast = await assetCast(env, owner, assetId);
  const allowed = new Set(cast?.members.map(member => member.characterId));
  const ids = [...new Set(characterIds)].filter(id => allowed.has(id));
  if (!ids.length) return;
  await env.DB.batch(ids.map(id => env.DB.prepare("INSERT OR IGNORE INTO account_asset_scores (asset_id,character_id,user_id,status,created_at) VALUES (?,?,?,'pending',?)").bind(assetId, id, owner, now)));
}

/**
 * Stores scores for one asset. The rules, in one place:
 * - Owner-scoped, and only for characters in that asset's own cast.
 * - A `scored` row is final: the first number wins, so a browser post can
 *   never replace a server score or the other way round.
 * - `unavailable` replaces `pending`, and a later number replaces `unavailable`.
 * - `pending` never replaces anything (that is `markPending`).
 * Returns how many rows were written.
 */
export async function writeMatches(env: Env, owner: string, assetId: string, matches: readonly ResultMatch[], now = Date.now()): Promise<number> {
  const cast = await assetCast(env, owner, assetId);
  if (!cast) return 0;
  const allowed = new Set(cast.members.map(member => member.characterId));
  const statements: D1PreparedStatement[] = [];
  const seen = new Set<string>();
  for (const match of matches) {
    if (!allowed.has(match.characterId) || seen.has(match.characterId) || match.status === 'pending') continue;
    seen.add(match.characterId);
    const scored = match.status === 'scored' ? match : null;
    const reason = match.status === 'unavailable' ? REASONS.find(known => known === match.reason) ?? 'scorer-failed' : null;
    statements.push(env.DB.prepare(`INSERT INTO account_asset_scores (asset_id,character_id,user_id,status,reason,scorer,cosine,min_cosine,min_at_seconds,frames_with_face,frames_sampled,scored_by,scored_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(asset_id,character_id) DO UPDATE SET status=excluded.status,reason=excluded.reason,scorer=excluded.scorer,cosine=excluded.cosine,min_cosine=excluded.min_cosine,
        min_at_seconds=excluded.min_at_seconds,frames_with_face=excluded.frames_with_face,frames_sampled=excluded.frames_sampled,scored_by=excluded.scored_by,scored_at=excluded.scored_at
      WHERE account_asset_scores.user_id=excluded.user_id AND account_asset_scores.status!='scored'`)
      .bind(assetId, match.characterId, owner, match.status, reason, scored?.scorer ?? null, scored?.cosine ?? null, scored?.min ?? null, scored?.minAtSeconds ?? null,
        scored?.framesWithFace ?? null, scored?.framesSampled ?? null, scored?.scoredBy ?? null, scored?.scoredAt ?? null, now));
  }
  if (!statements.length) return 0;
  const results = await env.DB.batch(statements);
  return results.reduce((sum, result) => sum + (result.meta?.changes ?? 0), 0);
}

function matchOf(row: ScoreRow): ResultMatch {
  if (row.status === 'scored' && row.scorer && row.cosine !== null && row.scored_by) {
    return {
      characterId: row.character_id, status: 'scored', scorer: row.scorer, cosine: row.cosine, min: row.min_cosine ?? row.cosine,
      ...(row.min_at_seconds !== null ? { minAtSeconds: row.min_at_seconds } : {}),
      framesWithFace: row.frames_with_face ?? 1, framesSampled: row.frames_sampled ?? 1,
      scoredBy: row.scored_by, scoredAt: row.scored_at ?? row.created_at,
    };
  }
  if (row.status === 'unavailable') {
    const reason = REASONS.find(known => known === row.reason);
    return { characterId: row.character_id, status: 'unavailable', ...(reason ? { reason } : {}) };
  }
  return { characterId: row.character_id, status: 'pending' };
}

/**
 * Adds `match` to every asset whose metadata has a cast: one entry per
 * character, in cast order. A character with no row reads `pending`, which is
 * how a job started in the studio looks until the browser that shows it has
 * scored it. An asset without a cast gets no `match` field at all.
 *
 * One query for the whole page, owner-scoped.
 */
export async function assetMatches<T extends CloudAsset>(env: Env, owner: string, assets: readonly T[]): Promise<T[]> {
  const casts = new Map<string, ResultCast>();
  for (const asset of assets) {
    const cast = castOf(asset.metadata);
    if (cast) casts.set(asset.id, cast);
  }
  if (!casts.size) return [...assets];
  const rows = (await env.DB.prepare('SELECT * FROM account_asset_scores WHERE user_id=? AND asset_id IN (SELECT value FROM json_each(?))')
    .bind(owner, JSON.stringify([...casts.keys()])).all<ScoreRow>()).results;
  const stored = new Map(rows.map(row => [`${row.asset_id}\n${row.character_id}`, row]));
  return assets.map(asset => {
    const cast = casts.get(asset.id);
    if (!cast) return asset;
    const match = cast.members.map((member): ResultMatch => {
      const row = stored.get(`${asset.id}\n${member.characterId}`);
      return row ? matchOf(row) : { characterId: member.characterId, status: 'pending' };
    });
    return { ...asset, match };
  });
}

/**
 * What the browser's lazy scorer posts: `{ scorer, matches }`, the same match
 * shape the container answers with. Refused as a whole when anything is
 * malformed, when the asset has no cast, or when a character is not in it.
 */
export async function recordBrowserMatches(env: Env, owner: string, assetId: string, body: unknown, now = Date.now()): Promise<void> {
  const invalid = () => new AccountError('Invalid match score.', 400, 'invalid_request');
  if (!body || typeof body !== 'object') throw invalid();
  const { scorer, matches } = body as { scorer?: unknown; matches?: unknown };
  if (typeof scorer !== 'string' || !SCORER.test(scorer) || !Array.isArray(matches) || matches.length === 0 || matches.length > SCORER_MAX_CAST) throw invalid();
  const cast = await assetCast(env, owner, assetId);
  if (!cast) throw invalid();
  const allowed = new Set(cast.members.map(member => member.characterId));
  const seen = new Set<string>();
  const parsed: ResultMatch[] = [];
  for (const entry of matches) {
    const match = parseScoreServiceMatch(entry);
    if (!match || !allowed.has(match.characterId) || seen.has(match.characterId)) throw invalid();
    seen.add(match.characterId);
    parsed.push(toResultMatch(match, scorer, 'browser', now));
  }
  await writeMatches(env, owner, assetId, parsed, now);
}

/** One character's score as a connected agent reads it (`get_job`, `list_assets`, `view_asset`). */
export interface AgentMatchView {
  characterId: string;
  /** The name the result was made with, kept after the character is deleted. */
  name: string;
  /** 0 to 100. Null until there is a number. */
  score: number | null;
  drifted: boolean;
  status: MatchStatus;
  /** Video only: where the weakest sampled frame was. */
  weakestAtSeconds?: number;
}

/** Thresholds come from lib/characters/thresholds.ts only, so the agent and the studio agree on "drifted". */
export function agentMatchView(match: ResultMatch, member: Pick<ResultCastMember, 'name'> | undefined): AgentMatchView {
  const name = member?.name ?? '';
  if (match.status !== 'scored') return { characterId: match.characterId, name, score: null, drifted: false, status: match.status };
  return {
    characterId: match.characterId, name, score: matchDisplayScore(match.cosine), drifted: isDrift(match.cosine), status: 'scored',
    ...(match.minAtSeconds !== undefined ? { weakestAtSeconds: match.minAtSeconds } : {}),
  };
}

/** Every character of an asset in the agent's shape, or undefined when the asset has no cast. */
export function agentMatches(asset: Pick<CloudAsset, 'metadata' | 'match'>): AgentMatchView[] | undefined {
  const cast = castOf(asset.metadata);
  if (!cast || !asset.match) return undefined;
  return asset.match.map(match => agentMatchView(match, cast.members.find(member => member.characterId === match.characterId)));
}
