import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AccountConsole from '@/components/account/AccountConsole';
import RatingFilterBar from '@/components/RatingFilterBar';
import { accountRequest } from '@/lib/account/client';
import type { CloudAsset, CloudAssetCounts, CloudJobRequest } from '@/lib/account/contracts';
import { useAccountStore } from '@/store/useAccountStore';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock('@/lib/account/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/account/client')>()),
  accountRequest: vi.fn(),
  accountAssetUrl: vi.fn(async () => 'https://fixture.test/asset'),
}));
// Rail panels with requests of their own; this test is about the library's query.
vi.mock('@/components/account/AccountConnections', () => ({ default: () => <section>Connections</section> }));
vi.mock('@/components/account/AccountDeletion', () => ({ default: () => <section>Deletion</section> }));
vi.mock('@/components/account/BackupPanel', () => ({ default: () => <section>Backup</section> }));
vi.mock('@/components/account/ConnectedAgentsPanel', () => ({ default: () => <section>Agents</section> }));

const request: CloudJobRequest = { provider: 'runware', modelId: 'model-a', mediaType: 'image', inputMode: 'text', prompt: 'A kite', values: {}, referenceIds: [] };
const asset = (id: string, bytes: number, prompt: string): CloudAsset => ({ id, kind: 'image', mimeType: 'image/png', bytes, createdAt: 1, jobId: null, metadata: { ...request, prompt } });
const ratings = { unrated: 1, down: 0, good: 1, great: 1 };
const counts: CloudAssetCounts = {
  all: 3, image: 2, video: 1, temporary: 0, ratings,
  models: [{ provider: 'runware', modelId: 'model-a', mediaType: 'image', count: 3 }],
};
const owner = { id: 'owner-1', name: 'Ada Creator', email: 'ada@example.test' };

/** Every `assets` path the console asked for, in order. */
const assetPaths = () => vi.mocked(accountRequest).mock.calls.map(([path]) => path).filter(path => path.startsWith('assets'));

describe('sorting the cloud library', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAccountStore.getState().applySession({ account: owner, googleEnabled: true, localSignIn: false, providers: [], connections: [] });
    vi.mocked(accountRequest).mockImplementation(async (path: string) => {
      if (path === 'jobs') return { jobs: [] };
      if (path === 'storage') return { storage: { limitBytes: 1_000_000_000, usedBytes: 0, reservedBytes: 0, activeJobs: 0 } };
      if (path.startsWith('assets?') && path.includes('sort=largest')) return { assets: [asset('big', 9_000_000, 'Big kite'), asset('small', 1_000, 'Small kite')], nextCursor: path.includes('cursor=') ? null : 'largest:1000:1:small', counts };
      if (path.startsWith('assets')) return { assets: [asset('small', 1_000, 'Small kite')], nextCursor: path.includes('cursor=') ? null : '1:small', counts };
      throw new Error(`Unexpected path: ${path}`);
    });
  });

  function renderConsole() {
    return render(<AccountConsole account={owner} busy={false} error={null} onSignOut={() => {}} onManageKeys={() => {}} />);
  }

  it('offers the orders in a labelled menu, newest first by default, and sends no sort for it', async () => {
    renderConsole();
    const select = await screen.findByRole('combobox', { name: 'Sort by' });
    expect(select).toHaveValue('newest');
    expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual(['Newest first', 'Oldest first', 'Largest first', 'Smallest first', 'Highest rated']);
    expect(screen.getByText('Everything saved to your private cloud account, newest first.')).toBeInTheDocument();
    await waitFor(() => expect(assetPaths()).toContain('assets'));
    expect(assetPaths().some(path => path.includes('sort='))).toBe(false);
  });

  it('asks the Worker for the chosen order and shows its page as returned', async () => {
    renderConsole();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Sort by' }), { target: { value: 'largest' } });

    await waitFor(() => expect(assetPaths()).toContain('assets?sort=largest'));
    expect(await screen.findByText('Big kite')).toBeInTheDocument();
    const prompts = screen.getAllByText(/kite$/, { selector: 'p' }).map(node => node.textContent);
    expect(prompts).toEqual(['Big kite', 'Small kite']);
    expect(screen.getByText('Everything saved to your private cloud account, largest files first.')).toBeInTheDocument();
    // Size is on the card, so "Largest" can be checked by eye.
    expect(screen.getByText(/9 MB/)).toBeInTheDocument();
  });

  it('combines the order with the kind, rating and model filters', async () => {
    renderConsole();
    fireEvent.click(await screen.findByRole('button', { name: /^Images 2/ }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Filter by rating' })).getByRole('button', { name: /^Great/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by model' }), { target: { value: JSON.stringify(['runware', 'model-a']) } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'smallest' } });

    await waitFor(() => expect(assetPaths()).toContain('assets?kind=image&rating=great&provider=runware&model=model-a&sort=smallest'));
  });

  it('starts from the first page when the order changes, and names the pages for the order', async () => {
    renderConsole();
    fireEvent.click(await screen.findByRole('button', { name: 'Older assets' }));
    await waitFor(() => expect(assetPaths()).toContain('assets?cursor=1%3Asmall'));
    expect(await screen.findByRole('button', { name: 'Latest assets' })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'largest' } });
    await waitFor(() => expect(assetPaths().at(-1)).toBe('assets?sort=largest'));
    // The newest cursor was never sent with the new order.
    expect(assetPaths().some(path => path.includes('sort=largest') && path.includes('cursor=1%3A'))).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(assetPaths()).toContain('assets?sort=largest&cursor=largest%3A1000%3A1%3Asmall'));
    expect(await screen.findByRole('button', { name: 'First page' })).toBeInTheDocument();
  });

  it('falls back to newest first when a deep link names an asset', async () => {
    renderConsole();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Sort by' }), { target: { value: 'oldest' } });
    expect(screen.getByText('Everything saved to your private cloud account, oldest first.')).toBeInTheDocument();

    // The highlighted card scrolls itself into view, which jsdom does not implement.
    Element.prototype.scrollIntoView = vi.fn();
    window.location.hash = '#asset-small';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('newest'));
    window.location.hash = '';
  });
});

describe('the filter bar without a sort handler', () => {
  it('leaves the Sort menu out, as the browser library does', () => {
    render(<RatingFilterBar counts={ratings} rating="all" onRating={() => {}} models={[]} model={null} onModel={() => {}} grouped={false} onGrouped={() => {}} />);
    expect(screen.queryByRole('combobox', { name: 'Sort by' })).toBeNull();
    expect(screen.getByRole('button', { name: /Group by prompt/ })).toBeInTheDocument();
  });
});
