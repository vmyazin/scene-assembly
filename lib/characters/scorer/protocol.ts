/**
 * The contract between the account Worker and the scorer container
 * (`cloud/containers/face-scorer/`). The Worker sends short-lived links, the
 * container answers with numbers and keeps nothing. No embedding crosses this
 * boundary in either direction.
 *
 * Both sides import this file, so a field cannot be renamed on one side only.
 */
import type { ResultMatch, UnscoredReason } from '../types';

/** The port the container listens on. */
export const SCORER_PORT = 8080;
export const SCORER_HEALTH_PATH = '/health';
export const SCORER_SCORE_PATH = '/score';
/** A scene never has more characters than the largest reference capacity in the catalog. */
export const SCORER_MAX_CAST = 10;

export interface ScoreServiceRequest {
  /** The saved result, through a scoped download link. */
  result: { url: string; kind: 'image' | 'video' };
  /** One entry per character in the scene, each with a scoped link to its master image. */
  cast: { characterId: string; masterUrl: string }[];
}

export type ScoreServiceMatch =
  | {
      characterId: string;
      status: 'scored';
      cosine: number;
      min: number;
      minAtSeconds?: number;
      framesWithFace: number;
      framesSampled: number;
    }
  | { characterId: string; status: 'unavailable'; reason: UnscoredReason };

export type ScoreServiceFailureCode = 'invalid' | 'fetch_failed' | 'too_large' | 'decode_failed' | 'failed';

export type ScoreServiceResponse =
  | { ok: true; scorer: string; matches: ScoreServiceMatch[] }
  | { ok: false; code: ScoreServiceFailureCode; detail: string };

const CHARACTER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const UNSCORED: readonly UnscoredReason[] = ['no-face', 'too-large', 'scorer-failed'];

function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Re-checked inside the container because it is reachable by port, not only
 * through the Worker's client. `allowedOrigin`, when given, is the one origin
 * every link must point at (the Worker's own media origin), so the container
 * cannot be asked to fetch anything else.
 */
export function parseScoreServiceRequest(body: unknown, allowedOrigin?: string): ScoreServiceRequest | null {
  if (!body || typeof body !== 'object') return null;
  const { result, cast } = body as { result?: unknown; cast?: unknown };
  if (!result || typeof result !== 'object' || !Array.isArray(cast)) return null;
  const { url, kind } = result as { url?: unknown; kind?: unknown };
  const resultUrl = httpUrl(url);
  if (!resultUrl || (kind !== 'image' && kind !== 'video')) return null;
  if (cast.length === 0 || cast.length > SCORER_MAX_CAST) return null;
  const members: ScoreServiceRequest['cast'] = [];
  const seen = new Set<string>();
  for (const entry of cast) {
    if (!entry || typeof entry !== 'object') return null;
    const { characterId, masterUrl } = entry as { characterId?: unknown; masterUrl?: unknown };
    const master = httpUrl(masterUrl);
    if (typeof characterId !== 'string' || !CHARACTER_ID.test(characterId) || !master || seen.has(characterId)) return null;
    seen.add(characterId);
    members.push({ characterId, masterUrl: master });
  }
  if (allowedOrigin !== undefined) {
    const origins = [resultUrl, ...members.map((member) => member.masterUrl)].map((link) => new URL(link).origin);
    if (origins.some((origin) => origin !== allowedOrigin)) return null;
  }
  return { result: { url: resultUrl, kind }, cast: members };
}

const cosineLike = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= -1 && value <= 1;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1000;

/** One match as the container (or a browser posting its own score) reports it, or null when it is malformed. */
export function parseScoreServiceMatch(value: unknown): ScoreServiceMatch | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Record<string, unknown>;
  if (typeof entry.characterId !== 'string' || !CHARACTER_ID.test(entry.characterId)) return null;
  if (entry.status === 'unavailable') {
    const reason = UNSCORED.find((known) => known === entry.reason);
    return reason ? { characterId: entry.characterId, status: 'unavailable', reason } : null;
  }
  if (entry.status !== 'scored') return null;
  const { cosine, min, minAtSeconds, framesWithFace, framesSampled } = entry;
  if (!cosineLike(cosine) || !cosineLike(min) || min > cosine + 1e-6) return null;
  if (!count(framesWithFace) || !count(framesSampled) || framesWithFace < 1 || framesWithFace > framesSampled) return null;
  if (minAtSeconds !== undefined && (typeof minAtSeconds !== 'number' || !Number.isFinite(minAtSeconds) || minAtSeconds < 0)) return null;
  return {
    characterId: entry.characterId,
    status: 'scored',
    cosine,
    min,
    ...(minAtSeconds !== undefined ? { minAtSeconds } : {}),
    framesWithFace,
    framesSampled,
  };
}

/**
 * The container's answer, checked before anything is written: one well-formed
 * entry for every character that was asked about and for no one else. Null
 * means "treat this as a failed run", which leaves the score pending.
 */
export function parseScoreServiceResponse(body: unknown, characterIds: readonly string[]): Extract<ScoreServiceResponse, { ok: true }> | null {
  if (!body || typeof body !== 'object') return null;
  const { ok, scorer, matches } = body as { ok?: unknown; scorer?: unknown; matches?: unknown };
  if (ok !== true || typeof scorer !== 'string' || !/^[\w.@-]{1,64}$/.test(scorer) || !Array.isArray(matches)) return null;
  if (matches.length !== characterIds.length) return null;
  const parsed: ScoreServiceMatch[] = [];
  for (const characterId of characterIds) {
    const match = parseScoreServiceMatch(matches.find((entry) => (entry as { characterId?: unknown } | null)?.characterId === characterId));
    if (!match) return null;
    parsed.push(match);
  }
  return { ok: true, scorer, matches: parsed };
}

/** A match from the wire to the stored shape, stamped with who scored it and when. */
export function toResultMatch(match: ScoreServiceMatch, scorer: string, scoredBy: 'browser' | 'server', scoredAt: number): ResultMatch {
  if (match.status === 'unavailable') return match;
  return { ...match, scorer, scoredBy, scoredAt };
}

// ---------------------------------------------------------------------------
// Shot chaining (spec, Consistency engine (c)): the frame an agent's chained
// shot continues from. The Worker cannot decode video, so the container picks
// the frame, checks it against every master with the same rules the studio
// uses (`pickChainFrame` in ../chain.ts) and returns that one frame as a JPEG,
// with the numbers. Still no embedding crosses the boundary; the frame is a
// still of a result the account already holds.

export const SCORER_FRAME_PATH = '/frame';
/** A JPEG of one frame at most `CHAIN_FRAME_MAX_EDGE` on its long side is far smaller than this. */
export const CHAIN_FRAME_MAX_BYTES = 6_000_000;
/** The chained frame is sent to a video Model as a reference or a first frame, so it keeps more pixels than a scored frame. */
export const CHAIN_FRAME_MAX_EDGE = 2048;

/** The same request as a score: the previous shot through a scoped link, and the masters of its cast. */
export type ChainFrameServiceRequest = ScoreServiceRequest;

export interface ChainFrameServiceMatch {
  characterId: string;
  /** Raw cosine to the master, null when nothing could be measured. */
  cosine: number | null;
  status: 'holds' | 'not-face-checked' | 'drifted' | 'missing';
}

export type ChainFrameServiceResponse =
  | {
      ok: true;
      scorer: string;
      /** `last`: the closing frame holds. `earlier`: it does not, and `atSeconds` is the latest sampled frame that does. `none`: no sampled frame holds. */
      pick: 'last' | 'earlier' | 'none';
      atSeconds?: number;
      /** The picked frame's checks, or the closing frame's when nothing holds. */
      matches: ChainFrameServiceMatch[];
      /** For `earlier`: why the closing frame was passed over. */
      last?: ChainFrameServiceMatch[];
      /** The picked frame, base64. Absent for `none`. */
      frame?: { mimeType: 'image/jpeg'; base64: string };
    }
  | { ok: false; code: ScoreServiceFailureCode; detail: string };

const CHAIN_STATUSES = ['holds', 'not-face-checked', 'drifted', 'missing'] as const;

function chainMatches(value: unknown, characterIds: readonly string[]): ChainFrameServiceMatch[] | null {
  if (!Array.isArray(value) || value.length !== characterIds.length) return null;
  const parsed: ChainFrameServiceMatch[] = [];
  for (const characterId of characterIds) {
    const entry = value.find((item) => (item as { characterId?: unknown } | null)?.characterId === characterId) as Record<string, unknown> | undefined;
    if (!entry || !(CHAIN_STATUSES as readonly unknown[]).includes(entry.status)) return null;
    if (entry.cosine !== null && !cosineLike(entry.cosine)) return null;
    parsed.push({ characterId, cosine: entry.cosine as number | null, status: entry.status as ChainFrameServiceMatch['status'] });
  }
  return parsed;
}

/** The container's chain answer, checked before anything is staged. Null means "treat it as a failed run". */
export function parseChainFrameServiceResponse(body: unknown, characterIds: readonly string[]): Extract<ChainFrameServiceResponse, { ok: true }> | null {
  if (!body || typeof body !== 'object') return null;
  const { ok, scorer, pick, atSeconds, matches, last, frame } = body as Record<string, unknown>;
  if (ok !== true || typeof scorer !== 'string' || !/^[\w.@-]{1,64}$/.test(scorer)) return null;
  if (pick !== 'last' && pick !== 'earlier' && pick !== 'none') return null;
  if (atSeconds !== undefined && (typeof atSeconds !== 'number' || !Number.isFinite(atSeconds) || atSeconds < 0)) return null;
  const picked = chainMatches(matches, characterIds);
  if (!picked) return null;
  const closing = last === undefined ? undefined : chainMatches(last, characterIds);
  if (closing === null) return null;
  let image: { mimeType: 'image/jpeg'; base64: string } | undefined;
  if (pick !== 'none') {
    const { mimeType, base64 } = (frame ?? {}) as Record<string, unknown>;
    if (mimeType !== 'image/jpeg' || typeof base64 !== 'string' || !base64 || base64.length > Math.ceil(CHAIN_FRAME_MAX_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
    image = { mimeType, base64 };
  }
  return {
    ok: true, scorer, pick,
    ...(typeof atSeconds === 'number' ? { atSeconds } : {}),
    matches: picked,
    ...(closing ? { last: closing } : {}),
    ...(image ? { frame: image } : {}),
  };
}
