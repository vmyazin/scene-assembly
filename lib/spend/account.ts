// lib/spend/account.ts
/**
 * Pure account-ledger entry construction. The Worker passes only the durable
 * job request/result snapshot; this module never reads credentials, calls a
 * provider, or assumes an output reached the library.
 */
import type { CloudJobRequest } from '../account/contracts';
import type { EngineId } from '../engines/registry';
import { resolveFalVariant } from '../fal/catalog';
import { falDurationSeconds } from '../fal/pricing';
import { findModel, generatedEditSeconds, resolveImageQuality } from '../providers/catalog';
import { withModelSale } from '../providers/model-promotions';
import { seedanceCatalogFigure } from '../providers/seedance-draft';
import type { ProviderId } from '../providers/types';
import { excerpt, type SpendEntry } from './ledger';
import {
  resolveCatalogRate,
  resolveFalRun,
  resolveGemini,
  resolveMeasuredRunwareEdit,
  resolveRunware,
  unknownFigure,
  type SpendFigure,
} from './resolve';

export type AccountSpendEntry = SpendEntry & {
  provider: EngineId;
  kind: CloudJobRequest['mediaType'];
  inputMode: CloudJobRequest['inputMode'];
};

export interface PersistedProviderResult {
  sources: Array<{ url?: string; objectKey?: string; mimeType?: string }>;
  /** Total response cost for the request, rather than a per-output rate. */
  cost?: number;
  usage?: { promptTokens: number; outputTokens: number };
}

export interface BuildAccountSpendEntryArgs {
  jobId: string;
  request: CloudJobRequest;
  result: PersistedProviderResult;
  at: number;
  /** Original submission time, retained when a completed job is reconciled later. */
  pricedAt?: number;
  /** Pass only after this asset row is known to exist. */
  firstAssetId?: string;
}

function withNote(figure: SpendFigure, note: string): SpendFigure {
  return { ...figure, note };
}

export function buildAccountSpendEntry(args: BuildAccountSpendEntryArgs): AccountSpendEntry | null {
  const { request, result } = args;
  if (request.provider === 'local-test' || !Array.isArray(result.sources) || result.sources.length === 0) return null;

  const outputs = result.sources.length;
  const base = {
    id: `${request.provider}-${args.jobId}`,
    at: args.at,
    provider: request.provider,
    modelId: request.modelId,
    kind: request.mediaType,
    inputMode: request.inputMode,
    promptExcerpt: excerpt(request.prompt),
    ...(args.firstAssetId ? { galleryRecordId: args.firstAssetId } : {}),
  } satisfies Omit<AccountSpendEntry, keyof SpendFigure>;

  if (request.provider === 'runware') {
    const resolved = resolveRunware(result.cost);
    // A reported cost stays exact. Only a Seedance draft or finalize, which
    // has a published per-second rate, is estimated when the cost is missing.
    // Every other Runware job stays unknown until the provider reports one.
    if (resolved.costUsd === null) {
      const catalog = seedanceCatalogFigure(request);
      if (catalog && catalog.costUsd !== null) return { ...base, ...catalog };
      const measured = resolveMeasuredRunwareEdit(withModelSale(findModel('runware', request.modelId), args.pricedAt ?? args.at), request.values.sourceDurationSeconds);
      if (measured) return { ...base, ...measured };
    }
    const figure = resolved.costUsd === null
      ? withNote(resolved, 'Runware did not include billing cost in the persisted response.')
      : outputs > 1
        ? withNote(resolved, `The provider response cost covers all ${outputs} outputs.`)
        : resolved;
    return { ...base, ...figure };
  }

  if (request.provider === 'gemini') {
    const resolved = resolveGemini({
      usage: result.usage,
      modelId: request.modelId,
      resolution: typeof request.values.imageSize === 'string' ? request.values.imageSize : undefined,
      inputImages: request.referenceIds.length,
      outputImages: outputs,
    });
    return {
      ...base,
      ...withNote(
        resolved,
        resolved.source === 'usage-metadata'
          ? 'Token usage is the total reported for this generation.'
          : 'Gemini did not return token usage; this uses the published resolution estimate.'
      ),
    };
  }

  if (request.provider === 'fal') {
    try {
      const endpointId = resolveFalVariant(
        request.modelId,
        request.mediaType,
        request.inputMode as 'text' | 'image' | 'frames' | 'edit'
      ).endpointId;
      const resolved = resolveFalRun({
        estimate: null,
        endpointId,
        outputImages: outputs,
        controls: {
          pricedAt: args.pricedAt ?? args.at,
          resolution: typeof request.values.resolution === 'string' ? request.values.resolution : undefined,
          audio: request.values.generate_audio !== false,
          durationSeconds: falDurationSeconds(request.values),
          webSearch: request.values.enable_web_search === true,
          thinkingLevel: typeof request.values.thinking_level === 'string' ? request.values.thinking_level : undefined,
          inputImages: request.referenceIds.length,
        },
      });
      return {
        ...base,
        ...withNote(
          resolved,
          resolved.costUsd === null
            ? 'No trustworthy published rate covers this fal job and its saved settings.'
            : 'The account service has no per-job fal invoice data; this uses fal’s published rate.'
        ),
      };
    } catch {
      return { ...base, ...unknownFigure('catalog-rate', 'No trustworthy published rate covers this fal job and its saved settings.') };
    }
  }

  if (request.provider === 'kie') {
    return { ...base, ...unknownFigure('balance-delta', 'Kie does not return trustworthy per-job billing data for account generations.') };
  }

  if (request.provider === 'pollinations' || request.provider === 'cloudflare') {
    return { ...base, ...unknownFigure('catalog-rate', 'This job used your provider credentials, but no per-job billing amount was returned.') };
  }

  return { ...base, ...catalogRateFigure(request as CloudJobRequest & { provider: ProviderId }, outputs, args.pricedAt ?? args.at) };
}

/**
 * The published catalog rate for an aggregator job (Atlas, PiAPI, Comet, and
 * Runware's list price), as the ledger files it for the first three.
 *
 * Split out of `buildAccountSpendEntry` so the agent router can read Runware's
 * list price through the same resolver instead of a second price table. The
 * ledger itself never sends Runware here: Runware's ledger figure waits for the
 * cost the provider reports. Runware images read `values.resolution` the way
 * Atlas does, which only the list price path can reach.
 */
export function catalogRateFigure(request: CloudJobRequest & { provider: ProviderId }, outputs = 1, pricedAt = Date.now()): SpendFigure {
  const model = findModel(request.provider, request.modelId);
  const edit = request.inputMode === 'edit';
  const sourceDuration = typeof request.values.sourceDurationSeconds === 'number' ? request.values.sourceDurationSeconds : undefined;
  const outputDuration = typeof request.values.outputDuration === 'number' && request.values.outputDuration > 0
    ? request.values.outputDuration
    : undefined;
  // A requested output longer than the file is not what Wan or Kling renders.
  // Bill the shorter of the two so a 3s source with "10 seconds" selected is
  // not a 10s charge. Luma Ray restyle generates the selected length, and when
  // that length is missing it still generates the catalog default. Billing the
  // source there would not match the body.
  const generatedSeconds = generatedEditSeconds(model, outputDuration);
  const clippedOutput = generatedSeconds !== undefined
    ? generatedSeconds
    : outputDuration !== undefined && sourceDuration !== undefined
      ? Math.min(outputDuration, sourceDuration)
      : outputDuration;
  const duration = clippedOutput
    ?? (edit && sourceDuration !== undefined
      ? sourceDuration
      : typeof request.values.durationSeconds === 'number' ? request.values.durationSeconds : undefined);
  // Atlas renders its first published size when a tiered request omits one,
  // the same way PiAPI renders 1K. Leaving the size blank prices that render
  // as unknown.
  // Comet's Nano Banana 3 lists tiers the same way; its other image models
  // list none and keep their unpriced `metered` entry. Runware's tiered image
  // models (list price only; see above) read their tier the same way.
  const tieredComet = (request.provider === 'comet' || request.provider === 'runware') && Boolean(model?.sizes?.length);
  // P-Image-2's precise edit returns the image at its own size: it names no
  // tier, so the rate's pixel tiers price it (the dearest, 2K, unmeasured).
  const sizeFollowsImage = request.mediaType === 'image' && request.inputMode !== 'text' && request.values.referenceUse === 'precise';
  const imageResolution = request.mediaType === 'image' && (request.provider === 'piapi' || request.provider === 'atlas' || tieredComet) && !sizeFollowsImage
    ? (typeof request.values.resolution === 'string'
      ? request.values.resolution
      : request.provider === 'piapi' ? '1K' : model?.sizes?.[0]?.label)
    : undefined;
  // The quality (or mode) the request will send, the default when none is
  // named, so a Cost-mode P-Image-2 or a Fast FLUX run reads its own table.
  const quality = resolveImageQuality(model, request.values.quality);
  const resolved = resolveCatalogRate(withModelSale(model, pricedAt), duration, outputs, {
    audio: request.values.audio === true,
    ...(quality ? { quality } : {}),
    size: imageResolution ?? (typeof request.values.size === 'string' ? request.values.size : undefined),
    inputImages: request.referenceIds.length,
    inputMode: request.inputMode,
    draft: request.values.draft === true,
    pricedAt,
  });
  if (resolved.costUsd !== null) return resolved;
  const perSecond = (edit ? model?.videoEdit?.rate : model?.rate)?.per === 'second';
  return withNote(
    resolved,
    resolved.note ?? (perSecond
      ? 'The published per-second rate cannot be applied without a saved duration.'
      : 'The provider catalog does not publish a rate for this model.')
  );
}
