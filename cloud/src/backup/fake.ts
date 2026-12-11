// cloud/src/backup/fake.ts
// Compile-time local fake Google Drive transport (`DEV_FAKE_BACKUP=1`).
// Keeps `pnpm dev` full-fidelity and credential-free, matching DEV_FAKE_GENERATION.

import { isLocal, type Env } from '../security';
import { DriveError, type DriveTransport } from './drive';

interface FakeNode {
  id: string;
  name: string;
  parentId: string;
  kind: 'folder' | 'file';
  mimeType: string;
  trashed: boolean;
  bytes: Uint8Array;
}

interface FakeSession {
  name: string;
  parentId: string;
  mimeType: string;
  totalBytes: number;
  received: Uint8Array;
  offset: number;
}

const nodes = new Map<string, FakeNode>();
const sessions = new Map<string, FakeSession>();
let seq = 1;

export function isFakeBackupEnabled(env: Env): boolean {
  return isLocal(env) && env.DEV_FAKE_BACKUP === '1';
}

export function resetFakeDrive() {
  nodes.clear();
  sessions.clear();
  seq = 1;
}

export function listFakeDriveNodes() {
  return [...nodes.values()];
}

export const fakeDriveTransport: DriveTransport = {
  async refreshAccessToken(_env, refreshToken) {
    if (!refreshToken.startsWith('fake-refresh:')) {
      throw new DriveError('auth_revoked', 'Fake Drive token was revoked.', 401);
    }
    return { accessToken: `fake-access:${refreshToken.slice('fake-refresh:'.length)}` };
  },

  async revokeToken() {
    // Local fake revocation is a no-op; Drive files remain intact.
  },

  async getAbout(accessToken) {
    const email = accessToken.startsWith('fake-access:')
      ? accessToken.slice('fake-access:'.length)
      : 'drive-local@example.test';
    return { email, quotaLimit: 15 * 1024 * 1024 * 1024, quotaUsage: 1024 * 1024 };
  },

  async getFileStatus(_accessToken, fileId) {
    let cursor: FakeNode | undefined = nodes.get(fileId);
    if (!cursor) return 'missing';
    const seen = new Set<string>();
    while (cursor) {
      if (cursor.trashed) return 'missing';
      if (cursor.parentId === 'root' || seen.has(cursor.parentId)) break;
      seen.add(cursor.parentId);
      cursor = nodes.get(cursor.parentId);
    }
    return 'ok';
  },

  async findFolder(_accessToken, name, parentId = 'root') {
    for (const node of nodes.values()) {
      if (node.kind === 'folder' && !node.trashed && node.name === name && node.parentId === parentId) {
        return node.id;
      }
    }
    return null;
  },

  async createFolder(_accessToken, name, parentId = 'root') {
    const id = `fake-folder-${seq++}`;
    nodes.set(id, { id, name, parentId, kind: 'folder', mimeType: 'application/vnd.google-apps.folder', trashed: false, bytes: new Uint8Array() });
    return id;
  },

  async startResumableUpload(_accessToken, { name, parentId, mimeType, totalBytes }) {
    const uploadUri = `fake-upload://${seq++}`;
    sessions.set(uploadUri, { name, parentId, mimeType, totalBytes, received: new Uint8Array(totalBytes), offset: 0 });
    return { uploadUri };
  },

  async uploadChunk(uploadUri, chunk, offset, totalBytes) {
    const session = sessions.get(uploadUri);
    if (!session || session.totalBytes !== totalBytes) {
      throw new DriveError('not_found', 'Upload session expired.', 404);
    }
    session.received.set(chunk, offset);
    session.offset = offset + chunk.byteLength;
    if (session.offset >= session.totalBytes) {
      sessions.delete(uploadUri);
      const id = `fake-file-${seq++}`;
      nodes.set(id, {
        id,
        name: session.name,
        parentId: session.parentId,
        kind: 'file',
        mimeType: session.mimeType,
        trashed: false,
        bytes: session.received,
      });
      return { done: true, fileId: id };
    }
    return { done: false, nextOffset: session.offset };
  },

  async uploadJsonFile(_accessToken, { name, parentId, body }) {
    const id = `fake-json-${seq++}`;
    nodes.set(id, {
      id,
      name,
      parentId,
      kind: 'file',
      mimeType: 'application/json',
      trashed: false,
      bytes: new TextEncoder().encode(body),
    });
    return { fileId: id };
  },
};
