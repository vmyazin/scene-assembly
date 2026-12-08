// tests/models/model-votes-store.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { voteKey } from '@/lib/models/vote-order';

const { accountRequest } = vi.hoisted(() => ({ accountRequest: vi.fn() }));
vi.mock('@/lib/account/client', () => ({ accountRequest }));

import { refreshCloudVotes, useModelVotesStore } from '@/store/useModelVotesStore';
import { useAccountStore } from '@/store/useAccountStore';

beforeEach(() => {
  accountRequest.mockReset();
  useModelVotesStore.setState({ scope: null, votes: undefined });
  useAccountStore.setState({ epoch: 3 });
});

describe('cloud votes store', () => {
  it('reads once per owner and epoch, however many pickers ask', async () => {
    accountRequest.mockResolvedValue({ accountId: 'me', votes: [{ provider: 'fal', modelId: 'x', down: 0, good: 1, great: 2 }] });
    const store = useModelVotesStore.getState();
    await Promise.all([store.load('me', 3), store.load('me', 3), store.load('me', 3)]);
    await store.load('me', 3);
    expect(accountRequest).toHaveBeenCalledTimes(1);
    expect(accountRequest).toHaveBeenCalledWith('model-votes', { headers: { 'X-Account-Id': 'me' } });
    expect(useModelVotesStore.getState().votes?.get(voteKey('fal', 'x'))).toEqual({ down: 0, good: 1, great: 2 });
  });

  it('re-reads after a rating changes and for a new epoch, and ignores another account\'s answer', async () => {
    accountRequest.mockResolvedValue({ accountId: 'me', votes: [] });
    await useModelVotesStore.getState().load('me', 3);
    await refreshCloudVotes('me');
    expect(accountRequest).toHaveBeenCalledTimes(2);
    await useModelVotesStore.getState().load('me', 4);
    expect(accountRequest).toHaveBeenCalledTimes(3);
    accountRequest.mockResolvedValue({ accountId: 'someone-else', votes: [{ provider: 'fal', modelId: 'x', down: 0, good: 0, great: 9 }] });
    useModelVotesStore.setState({ scope: null, votes: undefined });
    await useModelVotesStore.getState().load('me', 4);
    expect(useModelVotesStore.getState().votes).toBeUndefined();
  });

  it('leaves catalog order when the read fails', async () => {
    accountRequest.mockRejectedValue(new Error('offline'));
    await useModelVotesStore.getState().load('me', 3);
    expect(useModelVotesStore.getState().votes).toBeUndefined();
  });
});
