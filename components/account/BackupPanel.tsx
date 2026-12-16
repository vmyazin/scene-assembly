'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Unplug,
} from 'lucide-react';
import { toast } from 'sonner';
import ActionMenu, { type ActionMenuItem } from '@/components/ActionMenu';
import ConfirmDialog from '@/components/ConfirmDialog';
import { accountRequest } from '@/lib/account/client';
import type { CloudBackupView } from '@/lib/account/contracts';
import { useElapsedSeconds } from '@/lib/jobs/use-elapsed';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/results/meta';

const POLL_MS = 10_000;

interface StartBackupResponse {
  url?: string;
  connected?: boolean;
  backup?: CloudBackupView;
}

/**
 * Automatic Google Drive backup controls for the ~300px Account settings rail.
 * Add-only: deleting in the app or disconnecting never removes files in Drive.
 */
export default function BackupPanel({ ownerId }: { ownerId: string }) {
  const [data, setData] = useState<CloudBackupView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'disconnect' | 'resync' | null>(null);

  // Initial load scoped to ownerId so account switches never leak status across owners.
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const response = await accountRequest<CloudBackupView>('backup', {
          signal: controller.signal,
          headers: { 'X-Account-Id': ownerId },
        });
        if (response.accountId === ownerId) {
          setData(response);
          setError(null);
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Backup status could not be loaded.');
        }
      }
    })();
    return () => controller.abort();
  }, [ownerId]);

  const shouldPoll = Boolean(
    data?.connection &&
    data.connection.status === 'active' &&
    data.connection.counts.waiting > 0,
  );

  // Poll only while files are actively waiting to be copied.
  useEffect(() => {
    if (!shouldPoll) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const response = await accountRequest<CloudBackupView>('backup', {
          headers: { 'X-Account-Id': ownerId },
        });
        if (active && response.accountId === ownerId) setData(response);
      } catch {
        // Keep current status on a transient poll blip.
      }
    }, POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [ownerId, shouldPoll]);

  async function runAction<T>(fn: () => Promise<T>): Promise<T | null> {
    if (busy) return null;
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Please try again.';
      toast.error(message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    await runAction(async () => {
      const result = await accountRequest<StartBackupResponse>('backup/google-drive/start', {
        method: 'POST',
        headers: { 'X-Account-Id': ownerId },
      });
      if (result.connected && result.backup?.accountId === ownerId) {
        setData(result.backup);
        toast.success('Google Drive connected. Existing files will back up automatically.');
        return;
      }
      if (result.url) {
        window.location.assign(result.url);
      }
    });
  }

  async function postControl(path: 'backup/pause' | 'backup/resume' | 'backup/resync' | 'backup/retry-failed', message: string) {
    await runAction(async () => {
      const next = await accountRequest<CloudBackupView>(path, {
        method: 'POST',
        headers: { 'X-Account-Id': ownerId },
      });
      if (next.accountId === ownerId) setData(next);
      toast.success(message);
    });
  }

  async function disconnect() {
    setConfirmAction(null);
    await runAction(async () => {
      const next = await accountRequest<CloudBackupView>('backup', {
        method: 'DELETE',
        headers: { 'X-Account-Id': ownerId },
      });
      if (next.accountId === ownerId) setData(next);
      toast.success('Google Drive disconnected. Your files in Drive were left untouched.');
    });
  }

  const connection = data?.connection ?? null;
  const menuSections: ActionMenuItem[][] = [];
  if (connection) {
    const primary: ActionMenuItem[] = [];
    if (connection.status === 'active') {
      primary.push({
        id: 'pause',
        label: 'Pause backup',
        description: 'Stop copying new files until you resume.',
        icon: Pause,
        onSelect: () => void postControl('backup/pause', 'Google Drive backup paused.'),
      });
    } else if (connection.status === 'paused') {
      primary.push({
        id: 'resume',
        label: 'Resume backup',
        description: 'Continue copying waiting files to Drive.',
        icon: Play,
        onSelect: () => void postControl('backup/resume', 'Google Drive backup resumed.'),
      });
    } else if (connection.status === 'drive_full') {
      primary.push({
        id: 'check-space',
        label: 'Check space now',
        description: 'Retry now if you freed space in Drive.',
        icon: RefreshCw,
        onSelect: () => void postControl('backup/resume', 'Queued a Drive space check.'),
      });
    }
    if (connection.status !== 'auth_error') {
      primary.push({
        id: 'resync',
        label: 'Back up everything again',
        description: 'Check Drive and copy any missing or deleted files.',
        icon: RotateCcw,
        onSelect: () => setConfirmAction('resync'),
      });
      if (connection.counts.failed > 0) {
        primary.push({
          id: 'retry-failed',
          label: `Retry ${connection.counts.failed} failed ${connection.counts.failed === 1 ? 'file' : 'files'}`,
          description: 'Put failed items back in the queue.',
          icon: RefreshCw,
          onSelect: () => void postControl('backup/retry-failed', 'Queued failed files for retry.'),
        });
      }
    }
    menuSections.push(primary);
    menuSections.push([
      {
        id: 'disconnect',
        label: 'Disconnect',
        description: 'Stop backup and request revocation. Drive copies stay in place.',
        icon: Unplug,
        danger: true,
        onSelect: () => setConfirmAction('disconnect'),
      },
    ]);
  }

  return (
    <section aria-label="Backup">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--foreground-subtle)]">Backup</span>
        {connection ? (
          <ActionMenu label="Backup actions" sections={menuSections} disabled={busy} busy={busy} />
        ) : data?.fakeBackup ? (
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--foreground-subtle)]">Local test</span>
        ) : null}
      </div>

      {!data && !error && (
        <p className="mt-2 text-xs text-[var(--foreground-muted)]">Checking backup…</p>
      )}

      {error && (
        <p role="alert" className="mt-2 text-xs text-[var(--neon-pink)]">{error}</p>
      )}

      {data && !connection && (
        data.available ? (
          <>
            <div className="mt-2.5 flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-white/[0.04]">
                <GoogleDriveLogo size={24} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--foreground)]">Google Drive</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--foreground-subtle)]">
                  Automatically copy your cloud library and prompt metadata to your own Drive. Deleting here leaves Drive copies intact.
                </p>
              </div>
            </div>
            <button type="button" disabled={busy} onClick={() => void connect()} className="btn-secondary mt-3 w-full">
              <GoogleDriveLogo size={16} />
              {busy ? 'Connecting…' : 'Connect Google Drive'}
            </button>
          </>
        ) : (
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--foreground-subtle)]">
            Google Drive backup is not configured on this server.
          </p>
        )
      )}

      {connection && (
        <div className="mt-2.5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-white/[0.04]">
              <GoogleDriveLogo size={24} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium leading-tight text-[var(--foreground)]">Google Drive</p>
              <p className="mt-0.5 truncate text-xs text-[var(--foreground-muted)]" title={connection.email}>
                {connection.email}
              </p>
            </div>
          </div>

          {connection.status === 'auth_error' && (
            <div role="alert" className="mt-2.5 rounded-lg border border-amber-400/30 bg-amber-400/10 p-2.5 text-xs text-amber-200">
              <p className="flex items-start gap-1.5 leading-relaxed">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>Google stopped accepting the connection. Reconnect to resume automatic backup.</span>
              </p>
              <button type="button" disabled={busy} onClick={() => void connect()} className="btn-secondary mt-2.5 w-full">
                {busy ? 'Reconnecting…' : 'Reconnect Google Drive'}
              </button>
            </div>
          )}

          {connection.status === 'drive_full' && (
            <div role="alert" className="mt-2.5 rounded-lg border border-amber-400/30 bg-amber-400/10 p-2.5 text-xs text-amber-200">
              <p className="flex items-start gap-1.5 leading-relaxed">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>Drive is full. Free space and backup will resume automatically.</span>
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void postControl('backup/resume', 'Queued a Drive space check.')}
                className="btn-secondary mt-2.5 w-full"
              >
                <RefreshCw size={14} aria-hidden="true" />Check space now
              </button>
            </div>
          )}

          {connection.status === 'paused' && (
            <div className="mt-2 space-y-1.5 text-xs text-[var(--foreground-muted)]">
              <p>
                Paused · {connection.counts.copied} of {connection.counts.total} {connection.counts.total === 1 ? 'file' : 'files'} backed up
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void postControl('backup/resume', 'Google Drive backup resumed.')}
                className="btn-secondary mt-1.5 w-full"
              >
                <Play size={14} aria-hidden="true" />Resume backup
              </button>
            </div>
          )}

          {connection.status === 'active' && (
            <div className="mt-2 space-y-1 text-xs">
              <p className="flex items-center gap-1.5 text-[var(--foreground)]">
                {connection.counts.waiting === 0 && connection.counts.failed === 0 && (
                  <CheckCircle2 size={14} className="shrink-0 text-emerald-400" aria-hidden="true" />
                )}
                <span>
                  {connection.counts.total === 0
                    ? 'Ready for new files'
                    : `${connection.counts.copied} of ${connection.counts.total} ${connection.counts.total === 1 ? 'file' : 'files'} backed up`}
                </span>
              </p>
              {connection.lastCopiedAt !== null && <LastCopiedLine lastCopiedAt={connection.lastCopiedAt} />}
              {connection.counts.waiting > 0 && (
                <p className="text-[11px] text-[var(--foreground-subtle)]">
                  {connection.counts.waiting} waiting · {connection.nextRetryAt !== null ? 'retrying shortly' : 'backing up in background'}
                </p>
              )}
              {connection.counts.failed > 0 && (
                <p role="alert" className="text-[11px] text-amber-300">
                  {connection.counts.failed} {connection.counts.failed === 1 ? 'file' : 'files'} failed.{' '}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void postControl('backup/retry-failed', 'Queued failed files for retry.')}
                    className="underline underline-offset-2 hover:text-amber-200 disabled:opacity-50"
                  >
                    Retry
                  </button>
                </p>
              )}
              {connection.counts.skipped > 0 && (
                <p className="text-[11px] text-[var(--foreground-subtle)]">
                  {connection.counts.skipped} removed before backup
                </p>
              )}
            </div>
          )}

          {connection.folderUrl && connection.status !== 'auth_error' && (
            <a
              href={connection.folderUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary mt-3 w-full"
            >
              <ExternalLink size={14} aria-hidden="true" />Open folder
            </a>
          )}
        </div>
      )}

      {data?.available && (
        <a href="/privacy#google-drive-backup" className="mt-2 inline-block text-xs text-[var(--neon-cyan)] underline underline-offset-2">
          Google Drive backup privacy policy
        </a>
      )}

      <ConfirmDialog
        open={confirmAction === 'resync'}
        title="Back up everything again?"
        description="Scene Assembly will check your Drive folder and upload any missing or deleted files. Files that are still in Drive will not be duplicated."
        confirmLabel="Back up missing files"
        onConfirm={() => {
          setConfirmAction(null);
          void postControl('backup/resync', 'Checking Drive and queuing any missing files.');
        }}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction === 'disconnect'}
        title="Disconnect Google Drive?"
        description="Automatic backup will stop. We’ll remove the connection and ask Google to revoke access. Every file already copied to your Google Drive stays there."
        confirmLabel="Disconnect"
        onConfirm={() => void disconnect()}
        onCancel={() => setConfirmAction(null)}
      />
    </section>
  );
}

/** Official full-color Google Drive triangle mark (2020+ Workspace geometry). */
function GoogleDriveLogo({ size = 24 }: { size?: number }) {
  const height = Math.round((size * 78) / 87.3);
  return (
    <svg
      width={size}
      height={height}
      viewBox="0 0 87.3 78"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        d="M6.6 66.85l3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8H0c0 1.55.4 3.1 1.2 4.5l5.4 9.35z"
        fill="#0066da"
      />
      <path
        d="M43.65 25L29.9 1.2c-1.35.8-2.5 1.9-3.3 3.3L1.2 48.5A9.06 9.06 0 0 0 0 53h27.5l16.15-28z"
        fill="#00ac47"
      />
      <path
        d="M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5H59.8l5.85 11.5 7.9 12.3z"
        fill="#ea4335"
      />
      <path
        d="M43.65 25L57.4 1.2C56.05.4 54.5 0 52.9 0H34.4c-1.6 0-3.15.45-4.5 1.2L43.65 25z"
        fill="#00832d"
      />
      <path
        d="M59.8 53H27.5L13.75 76.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2L59.8 53z"
        fill="#2684fc"
      />
      <path
        d="M73.4 26.5L60.7 4.5c-.8-1.4-1.95-2.5-3.3-3.3L43.65 25 59.8 53h27.45c0-1.55-.4-3.1-1.2-4.5L73.4 26.5z"
        fill="#ffba00"
      />
    </svg>
  );
}

/** Isolated so the relative-time clock repaints only this line. */
function LastCopiedLine({ lastCopiedAt }: { lastCopiedAt: number }) {
  const secondsAgo = useElapsedSeconds(lastCopiedAt);
  return (
    <p className="text-[11px] text-[var(--foreground-subtle)]">
      Last copy{' '}
      <time dateTime={new Date(lastCopiedAt).toISOString()} title={formatAbsoluteTime(lastCopiedAt)}>
        {formatRelativeTime(secondsAgo)}
      </time>
    </p>
  );
}
