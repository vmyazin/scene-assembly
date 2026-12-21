// lib/account/auto-purge.ts
import type { AccountStorage } from './use-library';

/** Both storage meters state the rule without assuming a connection on older Workers. */
export function autoPurgeNote(storage: Pick<AccountStorage, 'backupConnected'>): string {
  if (storage.backupConnected === false) return 'Auto-purge is off. Connect Google Drive backup to enable it.';
  if (storage.backupConnected === true) {
    return 'When the 1 GB fills up, we automatically remove older backed-up videos from Cloudflare first, then images. Copies stay in Google Drive.';
  }
  return 'Auto-purge requires Google Drive backup. Only backed-up files are removed from Cloudflare, videos first, then images.';
}
