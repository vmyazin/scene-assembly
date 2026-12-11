// cloud/src/backup/drive.ts
// Google Drive OAuth & Drive v3 REST transport (drive.file scope only).
// Never log access tokens, refresh tokens, or resumable upload URIs.

import * as oauth from 'oauth4webapi';
import type { Env } from '../security';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_CALLBACK_PATH = '/api/account/backup/google-drive/callback';
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export type DriveErrorKind =
  | 'auth_revoked'
  | 'drive_full'
  | 'rate_limit'
  | 'not_found'
  | 'transient'
  | 'permanent';

export class DriveError extends Error {
  constructor(
    public readonly kind: DriveErrorKind,
    message: string,
    public readonly status?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'DriveError';
  }
}

export interface DriveAbout {
  email: string;
  quotaLimit: number | null;
  quotaUsage: number | null;
}

export interface DriveTokenResult {
  accessToken: string;
  refreshToken?: string;
}

export type ChunkUploadResult =
  | { done: true; fileId: string }
  | { done: false; nextOffset: number };

export interface DriveTransport {
  refreshAccessToken(env: Env, refreshToken: string): Promise<DriveTokenResult>;
  revokeToken(token: string): Promise<void>;
  getAbout(accessToken: string): Promise<DriveAbout>;
  getFileStatus(accessToken: string, fileId: string): Promise<'ok' | 'missing'>;
  findFolder(accessToken: string, name: string, parentId?: string): Promise<string | null>;
  createFolder(accessToken: string, name: string, parentId?: string): Promise<string>;
  startResumableUpload(
    accessToken: string,
    args: { name: string; parentId: string; mimeType: string; totalBytes: number },
  ): Promise<{ uploadUri: string }>;
  uploadChunk(
    uploadUri: string,
    chunk: Uint8Array,
    offset: number,
    totalBytes: number,
    mimeType: string,
  ): Promise<ChunkUploadResult>;
  uploadJsonFile(
    accessToken: string,
    args: { name: string; parentId: string; body: string },
  ): Promise<{ fileId: string }>;
}

export function driveRedirectUri(env: Env): string {
  return `${env.APP_ORIGIN}${DRIVE_CALLBACK_PATH}`;
}

export function driveFolderUrl(folderId: string | null): string | null {
  return folderId ? `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}` : null;
}

/**
 * Separate OAuth authorization URL for Google Drive backup.
 * Asks only for `drive.file`, requests offline access, and forces both account
 * selection and consent so users can pick any Google account and always receive
 * a refresh token on reconnect.
 */
export async function driveAuthorizationUrl(env: Env, state: string, verifier: string): Promise<string> {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: driveRedirectUri(env),
    response_type: 'code',
    scope: DRIVE_SCOPE,
    access_type: 'offline',
    prompt: 'consent select_account',
    state,
    code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  if (/^\d+$/.test(header.trim())) return Number(header.trim());
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) return Math.max(1, Math.ceil((dateMs - Date.now()) / 1000));
  return undefined;
}

async function readErrorReasons(response: Response): Promise<{ reasons: string[]; errorCode?: string }> {
  try {
    const data = await response.json() as {
      error?: string | { errors?: Array<{ reason?: string }>; status?: string; message?: string };
    };
    if (typeof data.error === 'string') return { reasons: [data.error], errorCode: data.error };
    const reasons = (data.error?.errors ?? []).map(item => item.reason).filter((r): r is string => typeof r === 'string');
    return { reasons };
  } catch {
    return { reasons: [] };
  }
}

async function classifyDriveFailure(response: Response, fallbackMessage: string): Promise<DriveError> {
  const { reasons, errorCode } = await readErrorReasons(response);
  const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
  if (response.status === 401 || errorCode === 'invalid_grant') {
    return new DriveError('auth_revoked', 'Google stopped accepting the connection.', response.status);
  }
  if (response.status === 403 && reasons.some(r => r === 'storageQuotaExceeded' || r === 'quotaExceeded')) {
    return new DriveError('drive_full', 'Google Drive is full.', response.status);
  }
  if (
    response.status === 429 ||
    (response.status === 403 && reasons.some(r => r === 'rateLimitExceeded' || r === 'userRateLimitExceeded' || r === 'sharingRateLimitExceeded'))
  ) {
    return new DriveError('rate_limit', 'Google Drive rate limit reached.', response.status, retryAfter);
  }
  if (response.status === 404 || response.status === 410) {
    return new DriveError('not_found', 'Google Drive resource not found.', response.status);
  }
  if (response.status >= 500 || response.status === 408) {
    return new DriveError('transient', `${fallbackMessage} (HTTP ${response.status}).`, response.status, retryAfter);
  }
  return new DriveError('permanent', `${fallbackMessage} (HTTP ${response.status}).`, response.status);
}

async function driveFetch(input: string, init: RequestInit, timeoutMs = 20_000): Promise<Response> {
  try {
    return await fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new DriveError('transient', 'Could not reach Google Drive.');
  }
}

export async function exchangeDriveCode(env: Env, code: string, verifier: string): Promise<{ accessToken: string; refreshToken: string }> {
  const response = await driveFetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: driveRedirectUri(env),
    }),
  }, 15_000);
  if (!response.ok) throw await classifyDriveFailure(response, 'Google token exchange failed');
  const data = await response.json() as { access_token?: unknown; refresh_token?: unknown };
  if (typeof data.access_token !== 'string' || !data.access_token || typeof data.refresh_token !== 'string' || !data.refresh_token) {
    throw new DriveError('permanent', 'Google did not grant offline Drive access.');
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token };
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function parseOptionalBytes(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export const googleDriveTransport: DriveTransport = {
  async refreshAccessToken(env, refreshToken) {
    const response = await driveFetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID!,
        client_secret: env.GOOGLE_CLIENT_SECRET!,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    }, 15_000);
    if (!response.ok) throw await classifyDriveFailure(response, 'Could not refresh Google Drive access');
    const data = await response.json() as { access_token?: unknown; refresh_token?: unknown };
    if (typeof data.access_token !== 'string' || !data.access_token) {
      throw new DriveError('auth_revoked', 'Google did not return a Drive access token.');
    }
    return {
      accessToken: data.access_token,
      ...(typeof data.refresh_token === 'string' && data.refresh_token ? { refreshToken: data.refresh_token } : {}),
    };
  },

  async revokeToken(token) {
    try {
      await fetch(GOOGLE_REVOKE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // Best-effort: disconnecting or deleting an account must never hang on Google.
    }
  },

  async getAbout(accessToken) {
    const response = await driveFetch(
      `${DRIVE_API_BASE}/about?fields=${encodeURIComponent('user(emailAddress),storageQuota(limit,usage)')}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!response.ok) throw await classifyDriveFailure(response, 'Could not read Google Drive account details');
    const data = await response.json() as {
      user?: { emailAddress?: unknown };
      storageQuota?: { limit?: unknown; usage?: unknown };
    };
    const email = typeof data.user?.emailAddress === 'string' && data.user.emailAddress.trim()
      ? data.user.emailAddress.trim()
      : 'Google Drive';
    return {
      email,
      quotaLimit: parseOptionalBytes(data.storageQuota?.limit),
      quotaUsage: parseOptionalBytes(data.storageQuota?.usage),
    };
  },

  async getFileStatus(accessToken, fileId) {
    const response = await driveFetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,trashed`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (response.status === 404) return 'missing';
    if (!response.ok) throw await classifyDriveFailure(response, 'Could not verify file in Google Drive');
    const data = await response.json() as { id?: unknown; trashed?: unknown };
    if (typeof data.id !== 'string' || !data.id || data.trashed === true) return 'missing';
    return 'ok';
  },

  async findFolder(accessToken, name, parentId) {
    const clauses = [
      `name = '${escapeDriveQueryValue(name)}'`,
      `mimeType = '${DRIVE_FOLDER_MIME}'`,
      'trashed = false',
      parentId ? `'${escapeDriveQueryValue(parentId)}' in parents` : `'root' in parents`,
    ];
    const params = new URLSearchParams({
      q: clauses.join(' and '),
      fields: 'files(id)',
      pageSize: '1',
      spaces: 'drive',
    });
    const response = await driveFetch(`${DRIVE_API_BASE}/files?${params}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw await classifyDriveFailure(response, 'Could not list Google Drive folders');
    const data = await response.json() as { files?: Array<{ id?: unknown }> };
    const id = data.files?.[0]?.id;
    return typeof id === 'string' && id ? id : null;
  },

  async createFolder(accessToken, name, parentId) {
    const metadata: Record<string, unknown> = { name, mimeType: DRIVE_FOLDER_MIME };
    if (parentId) metadata.parents = [parentId];
    const response = await driveFetch(`${DRIVE_API_BASE}/files?fields=id`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(metadata),
    });
    if (!response.ok) throw await classifyDriveFailure(response, 'Could not create Google Drive folder');
    const data = await response.json() as { id?: unknown };
    if (typeof data.id !== 'string' || !data.id) {
      throw new DriveError('transient', 'Google Drive did not return a folder id.');
    }
    return data.id;
  },

  async startResumableUpload(accessToken, { name, parentId, mimeType, totalBytes }) {
    const response = await driveFetch(`${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(totalBytes),
      },
      body: JSON.stringify({ name, parents: [parentId] }),
    });
    if (!response.ok) throw await classifyDriveFailure(response, 'Could not start Google Drive upload');
    const uploadUri = response.headers.get('location');
    if (!uploadUri) throw new DriveError('transient', 'Google Drive did not return a resumable upload location.');
    return { uploadUri };
  },

  async uploadChunk(uploadUri, chunk, offset, totalBytes, mimeType) {
    const end = offset + chunk.byteLength - 1;
    const response = await driveFetch(uploadUri, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(chunk.byteLength),
        'Content-Range': `bytes ${offset}-${end}/${totalBytes}`,
      },
      body: chunk,
    }, 30_000);
    if (response.status === 308) {
      const range = response.headers.get('range');
      const match = range ? /^bytes=0-(\d+)$/.exec(range.trim()) : null;
      return { done: false, nextOffset: match ? Number(match[1]) + 1 : 0 };
    }
    if (response.status === 200 || response.status === 201) {
      const data = await response.json() as { id?: unknown };
      if (typeof data.id !== 'string' || !data.id) {
        throw new DriveError('transient', 'Google Drive upload completed without a file id.');
      }
      return { done: true, fileId: data.id };
    }
    throw await classifyDriveFailure(response, 'Google Drive chunk upload failed');
  },

  async uploadJsonFile(accessToken, { name, parentId, body }) {
    const boundary = `sa-backup-${crypto.randomUUID().replace(/-/g, '')}`;
    const metadata = JSON.stringify({ name, parents: [parentId] });
    const multipart = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      metadata,
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      body,
      `--${boundary}--`,
      '',
    ].join('\r\n');
    const response = await driveFetch(`${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipart,
    });
    if (!response.ok) throw await classifyDriveFailure(response, 'Could not upload backup metadata to Google Drive');
    const data = await response.json() as { id?: unknown };
    if (typeof data.id !== 'string' || !data.id) {
      throw new DriveError('transient', 'Google Drive metadata upload returned no file id.');
    }
    return { fileId: data.id };
  },
};
