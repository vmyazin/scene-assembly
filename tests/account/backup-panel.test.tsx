import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BackupPanel from '@/components/account/BackupPanel';
import { accountRequest } from '@/lib/account/client';
import type { CloudBackupView } from '@/lib/account/contracts';

vi.mock('@/lib/account/client', () => ({ accountRequest: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

function view(overrides: Partial<CloudBackupView> = {}): CloudBackupView {
  return {
    accountId: 'owner-1',
    available: true,
    connection: null,
    ...overrides,
  };
}

function connectedView(overrides: Partial<NonNullable<CloudBackupView['connection']>> = {}): CloudBackupView {
  return view({
    connection: {
      provider: 'google-drive',
      email: 'you@gmail.com',
      status: 'active',
      folderUrl: 'https://drive.google.com/drive/folders/folder-1',
      lastError: null,
      lastCopiedAt: Date.now() - 180_000,
      nextRetryAt: null,
      counts: { total: 415, copied: 412, waiting: 3, failed: 0, skipped: 0 },
      ...overrides,
    },
  });
}

beforeEach(() => {
  vi.mocked(accountRequest).mockReset();
});

describe('BackupPanel', () => {
  it('shows Connect Google Drive when disconnected and handles local fake connect immediately', async () => {
    vi.mocked(accountRequest).mockImplementation(async (path, init) => {
      if (path === 'backup' && !init?.method) return view({ fakeBackup: true });
      if (path === 'backup/google-drive/start' && init?.method === 'POST') {
        return { connected: true, backup: connectedView({ email: 'drive-local@example.test' }) };
      }
      throw new Error(`Unexpected ${path}`);
    });

    render(<BackupPanel ownerId="owner-1" />);
    const button = await screen.findByRole('button', { name: 'Connect Google Drive' });
    expect(screen.getByRole('link', { name: /privacy policy/i })).toHaveAttribute('href', '/privacy#google-drive-backup');
    await userEvent.click(button);

    expect(await screen.findByText('drive-local@example.test')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open folder' })).toHaveAttribute('href', 'https://drive.google.com/drive/folders/folder-1');
  });

  it('shows connected counts, pause/resync/disconnect menu actions, and confirmation dialogs', async () => {
    vi.mocked(accountRequest).mockImplementation(async (path, init) => {
      if (path === 'backup' && !init?.method) return connectedView();
      if (path === 'backup/pause' && init?.method === 'POST') return connectedView({ status: 'paused' });
      if (path === 'backup/resync' && init?.method === 'POST') return connectedView({ counts: { total: 415, copied: 0, waiting: 415, failed: 0, skipped: 0 } });
      if (path === 'backup' && init?.method === 'DELETE') return view();
      throw new Error(`Unexpected ${path}`);
    });

    render(<BackupPanel ownerId="owner-1" />);
    expect(await screen.findByText('412 of 415 files backed up')).toBeInTheDocument();
    expect(screen.getByText(/3 waiting/)).toBeInTheDocument();

    // Pause from action menu
    await userEvent.click(screen.getByRole('button', { name: 'Backup actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pause backup' }));
    expect(await screen.findByText(/Paused · 412 of 415 files backed up/)).toBeInTheDocument();

    // Back up everything again requires confirmation
    await userEvent.click(screen.getByRole('button', { name: 'Backup actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Back up everything again' }));
    const resyncDialog = screen.getByRole('alertdialog', { name: 'Back up everything again?' });
    await userEvent.click(within(resyncDialog).getByRole('button', { name: 'Back up missing files' }));
    expect(await screen.findByText(/415 waiting/)).toBeInTheDocument();

    // Disconnect requires confirmation and returns to Connect state
    await userEvent.click(screen.getByRole('button', { name: 'Backup actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Disconnect' }));
    const disconnectDialog = screen.getByRole('alertdialog', { name: 'Disconnect Google Drive?' });
    await userEvent.click(within(disconnectDialog).getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('button', { name: 'Connect Google Drive' })).toBeInTheDocument();
  });

  it('renders actionable recovery UI for drive_full, auth_error, and failed items', async () => {
    vi.mocked(accountRequest).mockImplementation(async (path, init) => {
      if (path === 'backup' && !init?.method) return connectedView({ status: 'drive_full' });
      if (path === 'backup/resume' && init?.method === 'POST') {
        return connectedView({ status: 'active', counts: { total: 5, copied: 3, waiting: 0, failed: 2, skipped: 0 } });
      }
      if (path === 'backup/retry-failed' && init?.method === 'POST') {
        return connectedView({ status: 'active', counts: { total: 5, copied: 3, waiting: 2, failed: 0, skipped: 0 } });
      }
      throw new Error(`Unexpected ${path}`);
    });

    render(<BackupPanel ownerId="owner-1" />);
    expect(await screen.findByText(/Drive is full/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Check space now' }));

    expect(await screen.findByText(/2 files failed/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/2 waiting/)).toBeInTheDocument();
  });

  it('renders Reconnect button on auth_error and ignores responses for another account', async () => {
    vi.mocked(accountRequest).mockResolvedValueOnce(
      connectedView({ status: 'auth_error', folderUrl: 'https://drive.google.com/drive/folders/folder-1' }),
    );
    const { rerender } = render(<BackupPanel ownerId="owner-1" />);
    expect(await screen.findByRole('button', { name: 'Reconnect Google Drive' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open folder' })).not.toBeInTheDocument();

    // Switching ownerId ignores stale response with mismatched accountId
    vi.mocked(accountRequest).mockResolvedValueOnce(view({ accountId: 'owner-1', connection: null }));
    rerender(<BackupPanel ownerId="owner-2" />);
    expect(await screen.findByText('Google Drive')).toBeInTheDocument();
  });
});
