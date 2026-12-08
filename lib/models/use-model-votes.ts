'use client';

import { useEffect, useMemo } from 'react';

import { useAccountStore } from '@/store/useAccountStore';
import { useGalleryStore } from '@/store/useGalleryStore';
import { useModelVotesStore } from '@/store/useModelVotesStore';
import type { RetirementNotice } from '@/lib/models/retired';
import type { GalleryRecord } from '@/lib/gallery/storage';
import { addVote, mergeVoteMaps, sortModelsByVotes, type VoteCounts, type VoteMap } from '@/lib/models/vote-order';

const browserCache = new WeakMap<readonly GalleryRecord[], VoteMap>();

/** One pass over the browser library; memoised on the records array the store replaces on every write. */
export function browserVotes(records: readonly GalleryRecord[]): VoteMap {
  const cached = browserCache.get(records);
  if (cached) return cached;
  const map = new Map<string, VoteCounts>();
  for (const record of records) addVote(map, record.provider, record.modelId, record.rating);
  browserCache.set(records, map);
  return map;
}

/**
 * Every picker's one entry point: the models in the order of the votes this
 * person gave their results (browser library, plus the account's saved results
 * when signed in). Reads two stores that already exist; no per-row work.
 */
export function useVoteSortedModels<T extends { id: string; deprecated?: boolean; retirement?: RetirementNotice }>(
  provider: string,
  models: readonly T[]
): T[] {
  const records = useGalleryStore((state) => state.records);
  const owner = useAccountStore((state) => state.session?.account?.id ?? null);
  const epoch = useAccountStore((state) => state.epoch);
  const cloud = useModelVotesStore((state) => (state.scope === `${owner}:${epoch}` ? state.votes : undefined));
  useEffect(() => {
    if (owner) void useModelVotesStore.getState().load(owner, epoch);
  }, [owner, epoch]);
  const votes = useMemo(() => mergeVoteMaps(browserVotes(records), cloud), [records, cloud]);
  return useMemo(() => sortModelsByVotes(models, votes, provider), [models, votes, provider]);
}
