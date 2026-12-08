import { create } from 'zustand';

import { accountRequest } from '@/lib/account/client';
import { addVote, type VoteCounts } from '@/lib/models/vote-order';
import { RATINGS } from '@/lib/results/rating';
import { useAccountStore } from '@/store/useAccountStore';

export interface CloudVoteRow { provider: string; modelId: string; down: number; good: number; great: number }

/**
 * The signed-in account's ratings per model, from ONE aggregate read
 * (`GET /api/account/model-votes`), shared by every picker. Memory only and
 * scoped to owner + epoch like every account read, so another account's votes
 * can never order this account's list.
 */
interface ModelVotesState {
  scope: string | null;
  votes: ReadonlyMap<string, VoteCounts> | undefined;
  load: (owner: string, epoch: number, force?: boolean) => Promise<void>;
}

let inflight: { scope: string; promise: Promise<void> } | null = null;

export function votesFromRows(rows: readonly CloudVoteRow[]): Map<string, VoteCounts> {
  const map = new Map<string, VoteCounts>();
  for (const row of rows) {
    if (typeof row?.provider !== 'string' || typeof row.modelId !== 'string') continue;
    for (const rating of RATINGS) addVote(map, row.provider, row.modelId, rating, Number(row[rating]) || 0);
  }
  return map;
}

export const useModelVotesStore = create<ModelVotesState>((set, get) => ({
  scope: null,
  votes: undefined,
  load: async (owner, epoch, force = false) => {
    const scope = `${owner}:${epoch}`;
    if (!force && get().scope === scope) return;
    if (inflight?.scope === scope) return inflight.promise;
    const promise = accountRequest<{ accountId: string; votes: CloudVoteRow[] }>('model-votes', { headers: { 'X-Account-Id': owner } })
      .then((response) => {
        if (response.accountId !== owner) return;
        set({ scope, votes: votesFromRows(response.votes ?? []) });
      })
      // A failed read leaves catalog order (plus browser votes); never blocks the picker.
      .catch(() => { if (get().scope !== scope) set({ scope, votes: undefined }); })
      .finally(() => { if (inflight?.scope === scope) inflight = null; });
    inflight = { scope, promise };
    return promise;
  },
}));

/** Called after a cloud rating changes so the order follows it. */
export function refreshCloudVotes(owner: string) {
  return useModelVotesStore.getState().load(owner, useAccountStore.getState().epoch, true);
}
