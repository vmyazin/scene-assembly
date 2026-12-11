// lib/account/backup-name.ts
// Worker-safe naming and sidecar builder for Google Drive backups (relative imports only).

import { slugify } from '../example-prompts';
import { modelFileCode } from '../model-file-code';
import type { Rating } from '../results/rating';
import type { ClipOrigin } from '../youtube/clip';
import type { CloudJobRequest, StartedBy } from './contracts';

export interface BackupAssetDescriptor {
  id: string;
  kind: 'image' | 'video';
  mimeType: string;
  bytes: number;
  createdAt: number;
  metadata: CloudJobRequest;
  origin?: ClipOrigin;
  startedBy?: StartedBy;
  rating?: Rating;
}

export interface BackupFilenames {
  /** UTC YYYY-MM subfolder name under `Scene Assembly/`. */
  month: string;
  /** Media filename (e.g. `2026-12-10_neon-tiger-nano-banana-3_a1b2c3.png`). */
  media: string;
  /** Companion JSON metadata filename with the same base. */
  sidecar: string;
}

export interface BackupSidecar {
  version: 1;
  assetId: string;
  createdAt: string;
  kind: 'image' | 'video';
  mimeType: string;
  bytes: number;
  prompt: string;
  provider?: string;
  modelId?: string;
  inputMode?: CloudJobRequest['inputMode'];
  values?: CloudJobRequest['values'];
  origin?: ClipOrigin;
  startedBy?: StartedBy;
  rating?: Rating;
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

const VIDEO_EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
};

function backupExtension(kind: 'image' | 'video', mimeType: string): string {
  const normalized = mimeType.split(';', 1)[0].trim().toLowerCase();
  if (kind === 'image') return IMAGE_EXTENSIONS[normalized] ?? 'png';
  return VIDEO_EXTENSIONS[normalized] ?? 'mp4';
}

function utcParts(createdAt: number): { month: string; day: string } {
  const iso = new Date(Number.isFinite(createdAt) ? createdAt : 0).toISOString();
  return { month: iso.slice(0, 7), day: iso.slice(0, 10) };
}

function shortAssetId(id: string): string {
  const cleaned = id.toLowerCase().replace(/[^a-z0-9]/g, '');
  return cleaned.slice(0, 6) || 'asset';
}

/** UTC `YYYY-MM` folder name for an asset timestamp. */
export function backupMonthFolder(createdAt: number): string {
  return utcParts(createdAt).month;
}

/**
 * Deterministic, collision-safe Drive filenames derived from the shared model
 * code and prompt slugifier, with a UTC date prefix and 6-char asset id suffix
 * so repeated runs of the same prompt never collide in Google Drive.
 */
export function backupAssetFilenames(asset: BackupAssetDescriptor): BackupFilenames {
  const { month, day } = utcParts(asset.createdAt);
  const ext = backupExtension(asset.kind, asset.mimeType);
  const suffix = shortAssetId(asset.id);

  let stem: string;
  if (asset.origin) {
    stem = `youtube-${asset.origin.videoId}-${Math.floor(asset.origin.startSeconds)}s`;
  } else {
    const slug = slugify(asset.metadata.prompt ?? '') || `generated-${asset.kind}`;
    const isUploadedPlaceholder = asset.metadata.provider === 'local-test';
    const code = isUploadedPlaceholder
      ? undefined
      : modelFileCode(asset.metadata.provider, asset.metadata.modelId);
    stem = code ? `${slug}-${code}` : slug;
  }

  const base = `${day}_${stem}_${suffix}`;
  return {
    month,
    media: `${base}.${ext}`,
    sidecar: `${base}.json`,
  };
}

/**
 * Self-contained metadata written next to each backed-up media file.
 * Strips internal app IDs (`referenceIds`, `draftId`, `sourceVideoId`, `fill`)
 * and hides the `local-test` placeholder used internally for uploads/clips.
 */
export function buildBackupSidecar(asset: BackupAssetDescriptor): BackupSidecar {
  const isLocalPlaceholder = asset.metadata.provider === 'local-test';
  const values = asset.metadata.values && Object.keys(asset.metadata.values).length > 0
    ? asset.metadata.values
    : undefined;

  const sidecar: BackupSidecar = {
    version: 1,
    assetId: asset.id,
    createdAt: new Date(Number.isFinite(asset.createdAt) ? asset.createdAt : 0).toISOString(),
    kind: asset.kind,
    mimeType: asset.mimeType,
    bytes: asset.bytes,
    prompt: asset.metadata.prompt ?? '',
  };

  if (!isLocalPlaceholder) {
    sidecar.provider = asset.metadata.provider;
    if (asset.metadata.modelId) sidecar.modelId = asset.metadata.modelId;
    sidecar.inputMode = asset.metadata.inputMode;
  }
  if (values) sidecar.values = values;
  if (asset.origin) sidecar.origin = asset.origin;
  if (asset.startedBy) sidecar.startedBy = asset.startedBy;
  if (asset.rating) sidecar.rating = asset.rating;

  return sidecar;
}
