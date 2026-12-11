// lib/download-name.ts
import { fallbackFilenameBase, type DownloadMediaType } from '@/lib/media-download';
import { modelFileCode } from '@/lib/model-file-code';

/**
 * Naming a download after the model that made it.
 *
 * Every catalog carries a `fileCode` beside its model definition — `wan-2_7`,
 * `kling-3-pro` — and `lib/model-file-code.ts` is the one place that reads them,
 * so browser downloads and Google Drive backups name models identically.
 */
export { modelFileCode };

/**
 * Download filename without its extension: the prompt slug the app already used,
 * with the model's code appended.
 */
export function downloadFilenameBase(args: {
  prompt: string;
  mediaType: DownloadMediaType;
  slug?: string;
  provider?: string;
  modelId?: string;
}): string {
  const base = args.slug || fallbackFilenameBase(args.prompt, args.mediaType);
  const code = modelFileCode(args.provider, args.modelId);
  return code ? `${base}-${code}` : base;
}
