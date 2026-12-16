import { describe, expect, it } from 'vitest';
import { autoPurgeNote } from '@/lib/account/auto-purge';

describe('autoPurgeNote', () => {
  it('says where removed files are kept, and states the rule when the Worker does not report backup', () => {
    expect(autoPurgeNote({ backupConnected: true })).toBe('When the 1 GB fills up, the oldest files are removed automatically. Copies already in your Google Drive backup stay there.');
    expect(autoPurgeNote({ backupConnected: false })).toBe('When the 1 GB fills up, the oldest files are removed automatically. Connect Google Drive backup to keep copies.');
    expect(autoPurgeNote({})).toBe('When the 1 GB fills up, the oldest files are removed automatically. They are kept in Google Drive if backup is connected.');
  });
});
