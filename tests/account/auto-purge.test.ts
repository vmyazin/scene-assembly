import { describe, expect, it } from 'vitest';
import { autoPurgeNote } from '@/lib/account/auto-purge';

describe('autoPurgeNote', () => {
  it('explains which files go first and where the copies stay when connected', () => {
    expect(autoPurgeNote({ backupConnected: true })).toBe('When the 1 GB fills up, we automatically remove older backed-up videos from Cloudflare first, then images. Copies stay in Google Drive.');
  });

  it('says how to enable auto-purge when disconnected', () => {
    expect(autoPurgeNote({ backupConnected: false })).toBe('Auto-purge is off. Connect Google Drive backup to enable it.');
  });

  it('states the rule without assuming a connection on an older Worker', () => {
    expect(autoPurgeNote({})).toBe('Auto-purge requires Google Drive backup. Only backed-up files are removed from Cloudflare, videos first, then images.');
  });
});
