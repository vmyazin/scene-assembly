// lib/account/auto-purge.ts
import type { AccountStorage } from './use-library';

/**
 * The one sentence both cloud storage meters show about automatic purging
 * (cloud/src/purge.ts). `backupConnected` comes from the storage route; a Worker that
 * predates it leaves it undefined, so the sentence then states the rule instead of
 * claiming either way.
 */
export function autoPurgeNote(storage: Pick<AccountStorage, 'backupConnected'>): string {
  const rule = 'When the 1 GB fills up, the oldest files are removed automatically.';
  if (storage.backupConnected === true) return `${rule} Copies already in your Google Drive backup stay there.`;
  if (storage.backupConnected === false) return `${rule} Connect Google Drive backup to keep copies.`;
  return `${rule} They are kept in Google Drive if backup is connected.`;
}
