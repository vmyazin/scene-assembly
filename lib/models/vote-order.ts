import { hasRetired, type RetirementNotice } from '@/lib/models/retired';
import { RATINGS, type Rating } from '@/lib/results/rating';

/**
 * Orders a provider's model picker by the marks this person gave its results,
 * best first.
 *
 * Score = 2 × Great + 1 × Good − 1 × Miss; unrated results count for nothing.
 * The app has three marks, not up/down, so Great must outrank Good, and a Miss
 * is a real signal ("this model failed at this", see `lib/results/rating.ts`)
 * rather than the absence of one. It is a sum, not an average, on purpose: ten
 * Goods say more than one Great, and an average would let a single lucky run
 * outrank a model that has served you well for months.
 *
 * Placement: positive-score models rise above unvoted ones, net-negative models
 * sink below them, and ties (including every unvoted model) keep catalog order,
 * because the catalog order is already a considered ranking and a rating tie
 * carries no information to override it.
 *
 * Retired models (`deprecated`, or past a dated `retirement`) keep the slot they
 * have today. Votes order only the current models, which fill the remaining
 * slots, so a vote can never lift a model the vendor is removing above a live one.
 */
export interface VoteCounts {
  down: number;
  good: number;
  great: number;
}

/** Votes per `voteKey(provider, modelId)`. */
export type VoteMap = ReadonlyMap<string, VoteCounts>;

export const VOTE_WEIGHTS: Record<Rating, number> = { great: 2, good: 1, down: -1 };

/** Provider and model together: two providers can host the same model id. */
export function voteKey(provider: string, modelId: string): string {
  return `${provider}\u0000${modelId}`;
}

export function modelVoteScore(counts: Partial<VoteCounts> | undefined): number {
  if (!counts) return 0;
  return RATINGS.reduce((sum, rating) => sum + VOTE_WEIGHTS[rating] * (counts[rating] ?? 0), 0);
}

/** Adds one mark to a map, creating the entry on first use. Unrated (null) is ignored. */
export function addVote(map: Map<string, VoteCounts>, provider: string, modelId: string | undefined, rating: Rating | null | undefined, count = 1): void {
  if (!modelId || !rating || count <= 0) return;
  const key = voteKey(provider, modelId);
  const entry = map.get(key) ?? { down: 0, good: 0, great: 0 };
  entry[rating] += count;
  map.set(key, entry);
}

/** Sums two vote maps (browser library + cloud library) without mutating either. */
export function mergeVoteMaps(...maps: Array<VoteMap | undefined>): Map<string, VoteCounts> {
  const merged = new Map<string, VoteCounts>();
  for (const map of maps) {
    if (!map) continue;
    for (const [key, counts] of map) {
      const entry = merged.get(key) ?? { down: 0, good: 0, great: 0 };
      for (const rating of RATINGS) entry[rating] += counts[rating];
      merged.set(key, entry);
    }
  }
  return merged;
}

type Votable = { id: string; deprecated?: boolean; retirement?: RetirementNotice };

/**
 * `models` in vote order for `provider`. Stable, pure, and never changes the
 * set of models or the input array.
 */
export function sortModelsByVotes<T extends Votable>(
  models: readonly T[],
  votes: VoteMap | undefined,
  provider: string,
  at = Date.now()
): T[] {
  if (!votes || votes.size === 0) return [...models];
  const isRetired = (model: T) => model.deprecated === true || hasRetired(model, at);
  const current = models
    .map((model, index) => ({ model, index, score: modelVoteScore(votes.get(voteKey(provider, model.id))) }))
    .filter((entry) => !isRetired(entry.model))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.model);
  let next = 0;
  return models.map((model) => (isRetired(model) ? model : current[next++]));
}
