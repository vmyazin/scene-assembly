// tests/models/vote-order.test.ts
import { describe, expect, it } from 'vitest';

import { hideRetiredModels } from '@/lib/models/retired';
import { addVote, mergeVoteMaps, modelVoteScore, sortModelsByVotes, voteKey, type VoteCounts } from '@/lib/models/vote-order';
import { browserVotes } from '@/lib/models/use-model-votes';
import { votesFromRows } from '@/store/useModelVotesStore';
import type { GalleryRecord } from '@/lib/gallery/storage';
import type { Rating } from '@/lib/results/rating';

const NOW = Date.parse('2026-12-08T00:00:00Z');
const model = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id.toUpperCase(), ...extra });
const catalog = [model('a'), model('b'), model('c'), model('d'), model('e')];
const ids = (list: Array<{ id: string }>) => list.map((entry) => entry.id);

function votes(entries: Record<string, Partial<VoteCounts>>, provider = 'p') {
  const map = new Map<string, VoteCounts>();
  for (const [id, counts] of Object.entries(entries)) map.set(voteKey(provider, id), { down: 0, good: 0, great: 0, ...counts });
  return map;
}

describe('modelVoteScore', () => {
  it('weighs Great 2, Good 1, Miss −1 and ignores unrated', () => {
    expect(modelVoteScore({ great: 1 })).toBe(2);
    expect(modelVoteScore({ good: 1 })).toBe(1);
    expect(modelVoteScore({ down: 1 })).toBe(-1);
    expect(modelVoteScore({ great: 2, good: 3, down: 4 })).toBe(3);
    expect(modelVoteScore(undefined)).toBe(0);
    expect(modelVoteScore({})).toBe(0);
  });
});

describe('sortModelsByVotes', () => {
  it('returns catalog order, as a copy, when there are no votes', () => {
    expect(sortModelsByVotes(catalog, undefined, 'p', NOW)).toEqual(catalog);
    const same = sortModelsByVotes(catalog, new Map(), 'p', NOW);
    expect(same).not.toBe(catalog);
    expect(ids(same)).toEqual(ids(catalog));
  });

  it('puts better-voted models first: Great outranks Good outranks unvoted outranks Miss', () => {
    const result = sortModelsByVotes(catalog, votes({ a: { down: 1 }, c: { good: 1 }, e: { great: 1 } }), 'p', NOW);
    expect(ids(result)).toEqual(['e', 'c', 'b', 'd', 'a']);
  });

  it('breaks ties by catalog order, so unvoted and equal-score models never reshuffle', () => {
    const result = sortModelsByVotes(catalog, votes({ d: { good: 2 }, b: { great: 1 }, e: { good: 1 }, c: { good: 1 } }), 'p', NOW);
    // d and b tie at 2 (catalog: b before d); c and e tie at 1; a unvoted... a is 0 so it sits after.
    expect(ids(result)).toEqual(['b', 'd', 'c', 'e', 'a']);
  });

  it('sums, so ten Goods beat one Great', () => {
    expect(ids(sortModelsByVotes(catalog, votes({ a: { great: 1 }, b: { good: 10 } }), 'p', NOW))[0]).toBe('b');
  });

  it('only reads the provider asked for', () => {
    const other = votes({ e: { great: 5 } }, 'other');
    expect(ids(sortModelsByVotes(catalog, other, 'p', NOW))).toEqual(ids(catalog));
    expect(ids(sortModelsByVotes(catalog, other, 'other', NOW))[0]).toBe('e');
  });

  it('keeps retired and deprecated models in their own slots, whatever they are voted', () => {
    const list = [
      model('a'),
      model('old', { deprecated: true }),
      model('b'),
      model('gone', { retirement: { at: NOW - 1, label: 'Dec 7' } }),
      model('c'),
    ];
    const result = sortModelsByVotes(list, votes({ old: { great: 9 }, gone: { great: 9 }, c: { good: 1 } }), 'p', NOW);
    expect(ids(result)).toEqual(['c', 'old', 'a', 'gone', 'b']);
  });

  it('sorts a model that is retiring on a future date like any current one', () => {
    const list = [model('a'), model('soon', { retirement: { at: NOW + 1000, label: 'Feb 28' } })];
    expect(ids(sortModelsByVotes(list, votes({ soon: { good: 1 } }), 'p', NOW))).toEqual(['soon', 'a']);
  });

  it('composes with hideRetiredModels: a selected retired model stays where the catalog had it', () => {
    const list = [model('a'), model('old', { deprecated: true }), model('b'), model('c')];
    const sorted = sortModelsByVotes(list, votes({ c: { great: 1 } }), 'p', NOW);
    expect(ids(hideRetiredModels(sorted, 'old', NOW))).toEqual(['c', 'old', 'a', 'b']);
    expect(ids(hideRetiredModels(sorted, undefined, NOW))).toEqual(['c', 'a', 'b']);
  });

  it('is filtered by search after sorting, keeping the vote order', () => {
    const sorted = sortModelsByVotes(catalog, votes({ e: { great: 1 }, c: { good: 1 } }), 'p', NOW);
    expect(ids(sorted.filter((entry) => ['a', 'c', 'e'].includes(entry.id)))).toEqual(['e', 'c', 'a']);
  });

  it('does not mutate its input', () => {
    const copy = [...catalog];
    sortModelsByVotes(catalog, votes({ e: { great: 1 } }), 'p', NOW);
    expect(catalog).toEqual(copy);
  });
});

describe('aggregation', () => {
  const record = (id: string, provider: string, modelId: string | undefined, rating?: Rating): GalleryRecord =>
    ({ id, kind: 'video', createdAt: 1, prompt: '', provider, modelId, controlValues: {}, mimeType: 'video/mp4', bytes: 0, rating });

  it('counts browser records per provider and model in one pass, skipping unrated and model-less ones', () => {
    const records = [
      record('1', 'fal', 'x', 'great'), record('2', 'fal', 'x', 'good'), record('3', 'fal', 'x'), record('4', 'fal', 'x', 'down'),
      record('5', 'kie', 'x', 'good'), record('6', 'fal', undefined, 'great'),
    ];
    const map = browserVotes(records);
    expect(map.get(voteKey('fal', 'x'))).toEqual({ great: 1, good: 1, down: 1 });
    expect(map.get(voteKey('kie', 'x'))).toEqual({ great: 0, good: 1, down: 0 });
    expect(map.size).toBe(2);
    expect(browserVotes(records)).toBe(map);
  });

  it('turns the Worker rows into the same map and merges both sources by summing', () => {
    const cloud = votesFromRows([{ provider: 'fal', modelId: 'x', down: 0, good: 2, great: 1 }, { provider: 'fal', modelId: 'y', down: 1, good: 0, great: 0 }]);
    const browser = new Map<string, VoteCounts>();
    addVote(browser, 'fal', 'x', 'great');
    addVote(browser, 'fal', 'x', null);
    const merged = mergeVoteMaps(browser, cloud, undefined);
    expect(merged.get(voteKey('fal', 'x'))).toEqual({ great: 2, good: 2, down: 0 });
    expect(merged.get(voteKey('fal', 'y'))).toEqual({ great: 0, good: 0, down: 1 });
    expect(browser.get(voteKey('fal', 'x'))).toEqual({ great: 1, good: 0, down: 0 });
  });
});
