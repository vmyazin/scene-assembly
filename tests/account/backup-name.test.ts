// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backupAssetFilenames, backupMonthFolder, buildBackupSidecar } from '@/lib/account/backup-name';
import { accountGateway } from '@/lib/account/gateway';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('backup filenames and sidecar', () => {
  const createdAt = Date.UTC(2026, 11, 10, 18, 30, 0);

  it('builds collision-safe UTC date + slug + model code + short id filenames', () => {
    const first = backupAssetFilenames({
      id: 'a1b2c3d4-0000-0000-0000-000000000001',
      kind: 'image',
      mimeType: 'image/png',
      bytes: 12345,
      createdAt,
      metadata: {
        provider: 'gemini',
        modelId: 'gemini-3-pro-image-preview',
        mediaType: 'image',
        inputMode: 'text',
        prompt: 'Neon tiger in rain',
        values: { aspectRatio: '16:9' },
        referenceIds: [],
      },
    });
    const second = backupAssetFilenames({
      id: 'f9e8d7c6-0000-0000-0000-000000000002',
      kind: 'image',
      mimeType: 'image/png',
      bytes: 12345,
      createdAt,
      metadata: {
        provider: 'gemini',
        modelId: 'gemini-3-pro-image-preview',
        mediaType: 'image',
        inputMode: 'text',
        prompt: 'Neon tiger in rain',
        values: { aspectRatio: '16:9' },
        referenceIds: [],
      },
    });

    expect(backupMonthFolder(createdAt)).toBe('2026-12');
    expect(first.month).toBe('2026-12');
    expect(first.media).toBe('2026-12-10_neon-tiger-in-rain-gemini-3-pro-image_a1b2c3.png');
    expect(first.sidecar).toBe('2026-12-10_neon-tiger-in-rain-gemini-3-pro-image_a1b2c3.json');
    expect(second.media).not.toBe(first.media);
  });

  it('names YouTube clips cleanly and strips internal local-test provider and referenceIds from sidecars', () => {
    const descriptor = {
      id: '99aa11bb-2222',
      kind: 'video' as const,
      mimeType: 'video/mp4',
      bytes: 555_000,
      createdAt,
      metadata: {
        provider: 'local-test' as const,
        modelId: 'youtube-clip',
        mediaType: 'video' as const,
        inputMode: 'edit' as const,
        prompt: 'Big Buck Bunny',
        values: {},
        referenceIds: ['upload-123'],
      },
      origin: { site: 'youtube' as const, videoId: 'aqz-KE-bpKQ', startSeconds: 12.4, endSeconds: 20, title: 'Big Buck Bunny' },
    };

    const names = backupAssetFilenames(descriptor);
    expect(names.media).toBe('2026-12-10_youtube-aqz-KE-bpKQ-12s_99aa11.mp4');
    expect(names.sidecar).toBe('2026-12-10_youtube-aqz-KE-bpKQ-12s_99aa11.json');

    const sidecar = buildBackupSidecar(descriptor);
    expect(sidecar.provider).toBeUndefined();
    expect(sidecar.modelId).toBeUndefined();
    expect(sidecar.origin).toEqual(descriptor.origin);
    expect('referenceIds' in sidecar).toBe(false);
    expect(sidecar.createdAt).toBe('2026-12-10T18:30:00.000Z');
  });

  it('allows every backup route through the Next account gateway and rejects unknown subpaths', async () => {
    vi.stubEnv('ACCOUNT_WORKER_ORIGIN', 'https://accounts.test');
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetcher);

    const valid: Array<[string, string]> = [
      ['backup', 'GET'],
      ['backup', 'DELETE'],
      ['backup/google-drive/start', 'POST'],
      ['backup/google-drive/callback?state=s&code=c', 'GET'],
      ['backup/pause', 'POST'],
      ['backup/resume', 'POST'],
      ['backup/resync', 'POST'],
      ['backup/retry-failed', 'POST'],
    ];
    for (const [path, method] of valid) {
      const res = await accountGateway(new Request(`https://app.test/api/account/${path}`, {
        method,
        headers: { origin: 'https://app.test', 'X-Account-Id': 'owner-1' },
      }));
      expect(res.status).toBe(200);
    }

    const unknown = await accountGateway(new Request('https://app.test/api/account/backup/dropbox/start', {
      method: 'POST',
      headers: { origin: 'https://app.test' },
    }));
    expect(unknown.status).toBe(404);
  });
});
