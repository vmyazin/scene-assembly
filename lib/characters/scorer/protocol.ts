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
