// lib/model-file-code.ts
// Worker-safe model code lookup (relative imports only, no DOM or Next aliases).
// Shared by browser download names (`lib/download-name.ts`) and cloud Drive
// backups (`lib/account/backup-name.ts`) so both halves name models identically.

import { ENGINES } from './engines/registry';
import { findGeminiImageModel } from './engines/gemini-catalog';
import { findGeminiVideoModel, pastGeminiVideoModel } from './engines/gemini-video-catalog';
import { FAL_IMAGE_MODELS, FAL_VIDEO_MODELS } from './fal/catalog';
import { KIE_MODELS, pastKieModel } from './kie/catalog';
import { PROVIDER_MODELS, pastProviderModel } from './providers/catalog';
import type { ProviderId } from './providers/types';

/** Last resort for a model that is no longer in its catalog (retired, or renamed). */
function sanitizedCode(modelId: string): string {
  return modelId
    .toLowerCase()
    .replace(/\./g, '_')
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The filename code for a model, or undefined when nothing identifies it. */
export function modelFileCode(provider?: string, modelId?: string): string | undefined {
  // Gemini is a fixed-model engine that grew a catalog: a run says which of the
  // three made it, so its code has to come from the model before the engine's
  // own fallback answers "gemini-3-pro-image" for a Lite image.
  if (provider === 'gemini' && modelId) {
    const known = findGeminiImageModel(modelId) ?? findGeminiVideoModel(modelId) ?? pastGeminiVideoModel(modelId);
    if (known) return known.fileCode;
  }
  if (provider && modelId) {
    const catalog =
      provider === 'fal'
        ? [...FAL_IMAGE_MODELS, ...FAL_VIDEO_MODELS]
        : provider === 'kie'
          ? KIE_MODELS
          : PROVIDER_MODELS[provider as ProviderId];
    const known = catalog?.find((model) => model.id === modelId);
    if (known) return known.fileCode;
    // A model that left its catalog keeps the code its files were saved under.
    const past = provider === 'kie' ? pastKieModel(modelId) : provider === 'fal' ? undefined : pastProviderModel(provider as ProviderId, modelId);
    if (past) return past.fileCode;
  }

  // Engines that run one fixed model (Gemini, Pollinations, Cloudflare) name it
  // themselves; the aggregators leave it to the model above.
  const engineCode = ENGINES.find((engine) => engine.id === provider)?.fileCode;
  if (engineCode) return engineCode;

  return modelId ? sanitizedCode(modelId) || undefined : undefined;
}
