// lib/providers/comet-gemini.ts
/**
 * CometAPI's Gemini-native image route, for the Gemini image models Comet
 * serves (Nano Banana 3). It is not the OpenAI-compatible `/v1/images/generations`
 * route the rest of Comet's image models use: the body is Gemini's
 * `generateContent` shape, the key goes in `x-goog-api-key`, and the image
 * comes back inline in `candidates[0].content.parts[]`.
 *
 * Contract read 2026-12-09 from
 * https://apidoc.cometapi.com/ (the "Gemini image API quickstart": `POST
 * https://api.cometapi.com/v1beta/models/{model}:generateContent`, auth
 * `x-goog-api-key`, `generationConfig.responseModalities` with `IMAGE`, and
 * `generationConfig.imageConfig { aspectRatio, imageSize }`), and the model
 * page https://www.cometapi.com/models/google/nano-banana-3/ (id
 * `gemini-nano-banana-3` on that route, 1K/2K/4K/8K, 14 references).
 *
 * UNVERIFIED: Comet's quickstart only shows Nano Banana 2.1. That NB3 takes
 * the same body on Comet is inferred from Google's own NB3 contract
 * (https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3), which
 * this mirrors. Reference images go as `inlineData` parts, the camelCase
 * spelling of the `inline_data` the guide names; Google's JSON accepts both.
 *
 * Never sent: `temperature`, `topP`, `topK`, `seed` (Google answers 400 on
 * NB3), and the NB3-only `background`, `task` and mask fields, which Comet's
 * route has not been seen to accept.
 *
 * Dependency-free apart from shared types, so `output-size.ts` can ask which
 * model is on this route without importing an adapter.
 */
import { ProviderError, type ImageRequest, type ImageResult, type ProviderModel } from './types';

/** Comet image models that run on the Gemini-native route. Verbatim ids. */
export const COMET_GEMINI_IMAGE_MODELS: readonly string[] = ['gemini-nano-banana-3'];

export function isCometGeminiImage(modelId: string | undefined): boolean {
  return modelId !== undefined && COMET_GEMINI_IMAGE_MODELS.includes(modelId);
}

/** Google's NB3 reference limit, used when the catalog entry is missing. */
const DEFAULT_MAX_REFERENCES = 14;

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };

/** `data:image/png;base64,…` → an inline part. A hosted URL cannot be inlined here. */
function inlinePart(reference: string): GeminiPart {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=_-]+)$/.exec(reference);
  if (!match || !match[2]) {
    throw new ProviderError('CometAPI’s Gemini route takes reference images as inline data, not links.', 400, 'comet');
  }
  return { inlineData: { mimeType: match[1], data: match[2] } };
}

/**
 * The `generateContent` body for one image. The size is the catalog label the
 * caller chose when the model lists it, else the model's first size; an
 * unknown size is never passed through to be refused after the call.
 */
export function cometGeminiImageBody(request: ImageRequest, model: ProviderModel | undefined): Record<string, unknown> {
  const references = (request.images ?? []).slice(0, model?.maxInputImages ?? DEFAULT_MAX_REFERENCES);
  const sizes = model?.sizes ?? [];
  const size = sizes.find((entry) => entry.label === request.resolution || entry.preset === request.resolution) ?? sizes[0];
  const imageConfig: Record<string, string> = {};
  if (request.aspectRatio) imageConfig.aspectRatio = request.aspectRatio;
  if (size) imageConfig.imageSize = size.preset ?? size.label;
  return {
    contents: [
      {
        role: 'user',
        parts: [{ text: request.prompt }, ...references.map(inlinePart)],
      },
    ],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      ...(Object.keys(imageConfig).length > 0 ? { imageConfig } : {}),
    },
  };
}

interface GeminiInline {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface GeminiResponsePart {
  text?: string;
  thought?: boolean;
  inlineData?: GeminiInline;
  inline_data?: GeminiInline;
}

export interface CometGeminiEnvelope {
  candidates?: Array<{ content?: { parts?: GeminiResponsePart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  error?: { message?: string } | string;
}

/**
 * The final image of a `generateContent` answer. Parts marked `thought: true`
 * are intermediate drafts the model shows while it reasons, not the result,
 * so the last non-thought image wins, as Comet's quickstart reads it.
 */
export function cometGeminiImageResult(payload: CometGeminiEnvelope): ImageResult {
  const candidate = payload.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (!part || part.thought === true) continue;
    const inline = part.inlineData ?? part.inline_data;
    if (inline?.data) {
      return { base64: inline.data, mimeType: inline.mimeType ?? inline.mime_type ?? 'image/png' };
    }
  }
  const reason = [candidate?.finishReason, payload.promptFeedback?.blockReason]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(', ');
  throw new ProviderError(
    `CometAPI accepted the request but returned no image.${reason ? ` (${reason})` : ''}`,
    502,
    'comet'
  );
}
