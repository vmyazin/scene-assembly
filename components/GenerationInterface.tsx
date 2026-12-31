// components/GenerationInterface.tsx
'use client';

import { useState, useRef, useEffect, useId, useMemo } from 'react';
import { useCloudWorkspace } from '@/lib/account/useCloudWorkspace';
import { SINGLE_IMAGE_MODELS, SINGLE_IMAGE_MODEL_LABELS } from '@/lib/account/models';
import { featureImagePrompt } from '@/lib/image/feature-prompt';
import { resolveMasterPrompt, useMasterPromptStore } from '@/store/useMasterPromptStore';
import MasterPromptEditor from '@/components/MasterPromptEditor';
import CloudJobPanel from '@/components/account/CloudJobPanel';
import ImageWorkspaceLayout, { ImageMainStack } from '@/components/ImageWorkspaceLayout';
import ChipPopover from '@/components/ChipPopover';
import ChoiceChip from '@/components/ChoiceChip';
import MenuChip from '@/components/MenuChip';
import { EngineField, ImageRailCard, ImageRailStrip } from '@/components/ImageRail';
import { motion } from 'framer-motion';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Feature, GenerationConfig } from '@/types';
import { metaForFeature, slugify } from '@/lib/example-prompts';
import { falPublishedCost, geminiResolutionCost } from '@/lib/spend/rates';
import { formatUsdTrimmed } from '@/lib/spend/format';
import { resolveCatalogRate } from '@/lib/spend/resolve';
import { DEFAULT_GEMINI_IMAGE_MODEL, geminiImageSize, geminiModelsForFeature, resolveGeminiImageModel } from '@/lib/engines/gemini-catalog';
import { requestExamplePrompt, requestPromptSlug } from '@/lib/micro-ai/browser';
import { extensionForMimeType } from '@/lib/media-download';
import { downloadImageResult, IMAGE_DOWNLOAD_ERROR } from '@/lib/results/download-image';
import { useImageResultFeed } from '@/lib/results/image-feed';
import { useImageResultsStore } from '@/store/useImageResultsStore';
import { runFalImage } from '@/lib/fal/browser';
import { FAL_IMAGE_MODEL, FAL_IMAGE_MODELS, MAI_IMAGE_ASPECT_RATIOS, falResolution, maiImageSize } from '@/lib/fal/catalog';
import type { FalModelDefinition } from '@/lib/fal/types';
import type { EngineUsage } from '@/lib/engines/gemini';
import { captureImageResult } from '@/lib/spend/capture';
import { downloadFilenameBase } from '@/lib/download-name';
import ConnectionGate from '@/components/ConnectionGate';
import ReplaceDeprecatedModel from '@/components/ReplaceDeprecatedModel';
import AutoExpandingPrompt from '@/components/AutoExpandingPrompt';
import PromptPanel from '@/components/PromptPanel';
import SavedPromptsButton from '@/components/SavedPromptsButton';
import { useAppStore } from '@/store/useAppStore';
import { P_IMAGE_2_MODEL, defaultModel, findModel, imageSizesForQuality, modelsFor, resolveImageQuality, resolveModel, retirementSuccessor } from '@/lib/providers/catalog';
import { pImage2SettingsError } from '@/lib/providers/p-image-2';
import { QWEN_IMAGE_35_MODEL, qwenImage35SettingsError } from '@/lib/providers/qwen-image-3-5';
import { hideRetiredModels, retirementBadge } from '@/lib/models/retired';
import { withModelSale } from '@/lib/providers/model-promotions';
import { useSaleClock } from '@/lib/providers/use-sale-clock';
import ModelListbox from '@/components/ModelListbox';
import { useVoteSortedModels } from '@/lib/models/use-model-votes';
import { GEMINI_IMAGE_COLUMNS, PROVIDER_IMAGE_COLUMNS, falImageSpecs, geminiImageSpecs, providerImageSpecs, railTags } from '@/lib/models/listbox-specs';
import type { ProviderId } from '@/lib/providers/types';
import { useDraftStore } from '@/store/useDraftStore';
import { usePromptLibraryStore } from '@/store/usePromptLibraryStore';
import { useGalleryStore } from '@/store/useGalleryStore';
import { resultBlob } from '@/lib/gallery/capture';
import { candidatesFromValues, useAutoAspect } from '@/lib/draft/aspect-match';
import { APPROXIMATE_LEGEND, formatDimensions, imageDimensions, isApproximateLabel, withDimensions, pollinationsFreeDimensions } from '@/lib/providers/output-size';
import { isValueCompatible, type CarryOverField } from '@/lib/draft/carry-over';
import { enginesForFeature, type EngineId } from '@/lib/engines/registry';
import KieGenerationWorkspace from '@/components/KieGenerationWorkspace';
import StoredImagePicker from '@/components/StoredImagePicker';
import ImageFormatControl from '@/components/ImageFormatControl';
import RelaxedFilterControl from '@/components/RelaxedFilterControl';
import { trackGenerationResult } from '@/lib/analytics/generation-result';
import { classifyFailure } from '@/lib/moderation/classify';
import { inspectPrompt } from '@/lib/moderation/floors';
import { useRelaxedFilter } from '@/lib/moderation/use-relaxed-filter';
import { playGenerationChime } from '@/lib/notify/chime';
import ResultStack, { type ResultStackItem } from '@/components/ResultStack';
import GenerateActions from '@/components/GenerateActions';
import { removeReferenceAt, usePromptScope } from '@/hooks/useWorkspaceLifecycle';
import { AUTO_RETRY_DELAY_SECONDS, isRetryableFailure, useAutoRetry } from '@/lib/providers/auto-retry';
import { RouteError, routeStatus } from '@/lib/providers/route-error';
import ReferenceStack from '@/components/ReferenceStack';
import { Wand2, Loader2, ImagePlus, Info } from 'lucide-react';
import { fileAsDataUrl } from '@/lib/file-data-url';
import { GenExampleButton } from '@/components/PromptHeader';
import { useReferenceIntake } from '@/hooks/useReferenceIntake';

interface GenerationInterfaceProps {
  feature: Feature;
  apiKey: string;
  onBack: () => void;
  onOpenConnections: (provider?: EngineId) => void;
  /** Switch to image-to-video, seeded with a finished image. */
  onUseAsFirstFrame?: () => void;
  /** Switch to image editing, seeded with a finished image. */
  onEditImage?: () => void;
}

const RESOLUTION_OPTIONS = ['1K', '2K', '4K'].map((value) => ({
  label: value,
  value,
}));

const ASPECT_RATIO_OPTIONS = [
  { value: '1:1', label: '1:1 (Square - Instagram Post)' },
  { value: '3:4', label: '3:4 (Portrait)' },
  { value: '9:16', label: '9:16 (Story/Reels)' },
  { value: '16:9', label: '16:9 (YouTube Thumbnail)' },
  { value: '21:9', label: '21:9 (Ultra Wide)' },
  { value: '3:2', label: '3:2 (Classic Photo)' },
  { value: '4:3', label: '4:3 (Standard)' },
];

/**
 * Square, because this control's first job is text-to-image — the most general
 * mode in the app — and 16:9 sent every unspecified prompt out as a YouTube
 * thumbnail, which is what the Viral Thumbnail Generator is for. A shape the
 * user did pick survives: it is remembered on the draft, and an attached
 * reference overrides it through `useAutoAspect`.
 */
const DEFAULT_ASPECT_RATIO = '1:1';

const ASPECT_RATIO_CANDIDATES = candidatesFromValues(
  ASPECT_RATIO_OPTIONS.map((option) => option.value)
);

// Named with the catalogue's keys so a choice made here reaches the video
// workspaces, and vice versa, through the same carry-over rule.
const ASPECT_RATIO_FIELD: CarryOverField = {
  key: 'aspect_ratio',
  type: 'select',
  options: ASPECT_RATIO_OPTIONS,
};
/**
 * Every tier a remembered resolution may hold, wider than the fallback control
 * above: Nano Banana 3 offers 8K and Seedream 5.5 1.5K and 3K, and checking a
 * remembered one against the 1K–4K fallback reset it to 1K on reload. Each
 * engine still narrows the remembered value to its own list before anything
 * is sent.
 */
const RESOLUTION_FIELD: CarryOverField = {
  key: 'resolution',
  type: 'select',
  options: ['1K', '1.5K', '2K', '3K', '4K', '8K'].map((value) => ({ label: value, value })),
};

function draftedConfig(): GenerationConfig {
  const remembered = useDraftStore.getState().controlValues;
  const aspectRatio = remembered.aspect_ratio;
  const imageSize = remembered.resolution;
  return {
    aspectRatio: isValueCompatible(ASPECT_RATIO_FIELD, aspectRatio)
      ? (aspectRatio as GenerationConfig['aspectRatio'])
      : DEFAULT_ASPECT_RATIO,
    imageSize: isValueCompatible(RESOLUTION_FIELD, imageSize)
      ? (imageSize as GenerationConfig['imageSize'])
      : '1K',
    useGoogleSearch: false,
    ...(remembered.thinking_level === 'minimal' || remembered.thinking_level === 'medium' || remembered.thinking_level === 'high'
      ? { thinkingLevel: remembered.thinking_level }
      : {}),
  };
}

function falImageValues(
  model: FalModelDefinition,
  config: GenerationConfig,
  thinkingLevel: string | undefined,
  extra: Record<string, string | number | boolean>
): Record<string, string | number | boolean> {
  // MAI-Image-2.7 names its shape with an `image_size` preset, not an
  // `aspect_ratio`, and has no web search or thinking. Its resolution stops at
  // 2K, so a 4K left over from Nano Banana is sent as 2K rather than refused.
  if (model.variants[0]?.fields.some((field) => field.key === 'image_size')) {
    return {
      image_size: maiImageSize(config.aspectRatio),
      resolution: falResolution(model, config.imageSize),
      ...extra,
    };
  }
  // Only a model whose catalog lists `background` (Nano Banana 3) gets one.
  const background = model.variants[0]?.fields
    .find((field) => field.key === 'background')
    ?.options?.some((option) => option.value === config.background)
    ? config.background
    : undefined;
  return {
    aspect_ratio: config.aspectRatio ?? 'auto',
    resolution: falResolution(model, config.imageSize),
    enable_web_search: Boolean(config.useGoogleSearch),
    ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
    ...(background ? { background } : {}),
    ...extra,
  };
}

const FAL_GENERATION_ERROR = 'Unable to generate this image with fal. Please try again.';

/**
 * Policy and floor text survive only while Relaxed is offered. Anything else,
 * a message that still holds the key, or a build where the toggle is hidden,
 * stays the generic sentence so a key never reaches the toast and the hidden
 * control is not advertised.
 */
function falDisplayedFailure(caught: unknown, apiKey: string, offered: boolean): string {
  if (!offered) return FAL_GENERATION_ERROR;
  const raw = caught instanceof Error ? caught.message : '';
  const kind = classifyFailure(raw).kind;
  if (kind !== 'policy' && kind !== 'floor') return FAL_GENERATION_ERROR;
  if (!raw || raw.length > 512) return FAL_GENERATION_ERROR;
  if (apiKey && raw.toLowerCase().includes(apiKey.toLowerCase())) return FAL_GENERATION_ERROR;
  return raw;
}
const MAX_FAL_REFERENCE_BYTES = 20 * 1024 * 1024;

/**
 * At module scope because the purity lint reads the component body as render
 * scope and rejects a `Date.now()` there, even inside a mutation callback.
 */
const now = () => Date.now();

class LocalFalCancellation extends Error {
  constructor() {
    super('Local fal operation cancelled');
    this.name = 'LocalFalCancellation';
  }
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

export default function GenerationInterface({ feature, apiKey, onBack, onOpenConnections, onUseAsFirstFrame, onEditImage }: GenerationInterfaceProps) {
  // Only a mode with no reference slot hands results on to editing; a mode
  // that takes references keeps "Use as reference", whose tray is on screen.
  const editResult = feature.requiresImage ? undefined : onEditImage;
  const prompt = useDraftStore((state) => state.prompt);
  const setPrompt = useDraftStore((state) => state.setPrompt);

  // Declared ahead of every other mount effect here so a stale prompt cannot
  // outlive this line and block what those effects set.
  usePromptScope('image');
  const references = useDraftStore((state) => state.references);
  const masterOverride = useMasterPromptStore((state) => state.overrides[feature.id]);
  // The id travels with the bytes rather than living in a parallel array: the
  // read is async, so for one render after a removal a bare `string[]` would
  // be longer than `references` and item i would pair the wrong reference's
  // id with the previous reference's data URL — which is exactly the id the
  // reference lightbox keys its "which one is open" state on.
  const [images, setImages] = useState<Array<{ id: string; dataUrl: string }>>([]);
  const [config, setConfig] = useState<GenerationConfig>(draftedConfig);

  // Mirrored into the draft so the video workspaces inherit the same choice.
  const applyConfig = (next: GenerationConfig) => {
    setConfig(next);
    useDraftStore.getState().rememberControlValues({
      aspect_ratio: next.aspectRatio ?? DEFAULT_ASPECT_RATIO,
      resolution: next.imageSize ?? '1K',
      ...(next.thinkingLevel ? { thinking_level: next.thinkingLevel } : {}),
    });
  };

  // Adding a reference snaps the aspect ratio to that image's shape.
  useAutoAspect(references[0], ASPECT_RATIO_CANDIDATES, (value) => {
    if (value === config.aspectRatio) return;
    applyConfig({ ...config, aspectRatio: value as NonNullable<GenerationConfig['aspectRatio']> });
  });

  // Engines that can run this feature; fall back to the first (Gemini) if the
  // persisted choice can't (e.g. picked Pollinations then opened an editing mode).
  const storeEngine = useAppStore((s) => s.engine);
  const imageFormat = useAppStore((s) => s.imageFormat);
  const setImageFormat = useAppStore((s) => s.setImageFormat);
  const setEngine = useAppStore((s) => s.setEngine);
  const cfAccountId = useAppStore((s) => s.cfAccountId);
  const cfToken = useAppStore((s) => s.cfToken);
  const falApiKey = useAppStore((s) => s.falApiKey);
  const runwareApiKey = useAppStore((s) => s.runwareApiKey);
  const atlasApiKey = useAppStore((s) => s.atlasApiKey);
  const piapiApiKey = useAppStore((s) => s.piapiApiKey);
  const cometApiKey = useAppStore((s) => s.cometApiKey);
  const runwareImageModel = useAppStore((s) => s.runwareImageModel);
  const atlasImageModel = useAppStore((s) => s.atlasImageModel);
  const piapiImageModel = useAppStore((s) => s.piapiImageModel);
  const cometImageModel = useAppStore((s) => s.cometImageModel);
  const setProviderModel = useAppStore((s) => s.setProviderModel);
  const geminiImageModel = useAppStore((s) => s.geminiImageModel);
  const setGeminiImageModel = useAppStore((s) => s.setGeminiImageModel);
  const falImageModel = useAppStore((s) => s.falImageModel);
  const setFalImageModel = useAppStore((s) => s.setFalImageModel);
  const railCollapsed = useAppStore((s) => s.imageRailCollapsed);
  const setRailCollapsed = useAppStore((s) => s.setImageRailCollapsed);
  const hasCfCreds = !!cfAccountId && !!cfToken;
  const availableEngines = enginesForFeature(feature);
  const activeEngine =
    availableEngines.find((e) => e.id === storeEngine) ?? availableEngines[0];
  // The id alone, so helpers below take a primitive: passing anything aliased
  // to activeEngine into an imported helper makes the React compiler treat the
  // object as possibly-mutated and skip optimizing this component.
  const activeEngineId = activeEngine.id;

  // Aggregator credentials and model choices, keyed by engine id so the gating,
  // the model select, and the cost line stay one branch instead of three.
  const providerKeys: Record<ProviderId, string> = {
    runware: runwareApiKey,
    atlas: atlasApiKey,
    piapi: piapiApiKey,
    comet: cometApiKey,
  };
  const providerImageModels: Record<ProviderId, string> = {
    runware: runwareImageModel,
    atlas: atlasImageModel,
    piapi: piapiImageModel,
    comet: cometImageModel,
  };
  // Derived from the persisted engine id rather than from activeEngine: passing
  // anything aliased to activeEngine into an imported helper makes the React
  // compiler treat the object as possibly-mutated, and it then skips optimizing
  // this component entirely. The membership check keeps it in step with the
  // fallback above (persisted engine that can't run this feature → not active).
  const isAggregator =
    storeEngine === 'runware' || storeEngine === 'atlas' || storeEngine === 'comet' || storeEngine === 'piapi';
  const activeProvider: ProviderId | null =
    isAggregator && availableEngines.some((engine) => engine.id === storeEngine)
      ? storeEngine
      : null;
  // Resolved on every render, never at import: `useSaleClock` below redraws at
  // a dated retirement, so a stored FLUX.1 [schnell] on Atlas becomes Z-Image
  // Turbo at 2026-12-30T08:00Z in a tab left open across it.
  const activeProviderModel = activeProvider
    ? resolveModel(activeProvider, 'image', providerImageModels[activeProvider])
    : null;
  /** The stored choice this render handed to its successor, when its vendor removed it. */
  const retiredProviderModel = activeProvider && retirementSuccessor(activeProvider, providerImageModels[activeProvider])?.id === activeProviderModel
    ? findModel(activeProvider, providerImageModels[activeProvider])
    : undefined;
  /**
   * Which Gemini model this press would run. The list is filtered by feature
   * first — search grounding is the one mode a model can be unable to serve —
   * so a saved choice of Lite in that mode resolves to a model that can ground
   * rather than silently dropping the tool at submission.
   */
  const geminiModels = useMemo(() => geminiModelsForFeature(feature.id), [feature.id]);
  const activeGeminiModel = useMemo(
    () =>
      geminiModels.find((model) => model.id === geminiImageModel) ??
      geminiModels[0] ??
      resolveGeminiImageModel(undefined),
    [geminiModels, geminiImageModel]
  );
  // Each rack lists its models best-voted first (`lib/models/vote-order.ts`);
  // hooks stay unconditional, so an inactive engine just sorts an empty list.
  const votedGeminiModels = useVoteSortedModels('gemini', geminiModels);
  const votedFalImageModels = useVoteSortedModels('fal', FAL_IMAGE_MODELS);
  const activeProviderCatalog = useMemo(() => (activeProvider ? modelsFor(activeProvider, 'image') : []), [activeProvider]);
  const votedProviderModels = useVoteSortedModels(activeProvider ?? 'none', activeProviderCatalog);
  const isGemini = activeEngineId === 'gemini';
  /**
   * Which fal image model this press would run. Nano Banana 2.1 is the default;
   * a saved id that has left the catalog falls back to it rather than submitting
   * a model the queue route does not know.
   */
  const activeFalImageModel = useMemo(
    () => FAL_IMAGE_MODELS.find((model) => model.id === falImageModel) ?? FAL_IMAGE_MODEL,
    [falImageModel]
  );
  const falThinkingField = activeFalImageModel.variants[0]?.fields.find((field) => field.key === 'thinking_level');
  const falThinkingLevel = falThinkingField
    ? config.thinkingLevel ?? (typeof falThinkingField.defaultValue === 'string' ? falThinkingField.defaultValue : 'medium')
    : undefined;
  // Aggregator prices are the vendors' published rates, carried on the catalog
  // entry — the units differ per provider, so they are shown as written rather
  // than folded into one estimate. The resolution control reads the same entry,
  // so the price on the card and the tier on the wire cannot disagree.
  // Draws again when a dated sale ends, so a tab left open across it stops
  // showing the sale price without waiting for a press. The sale copy is cached
  // per model, so effects keyed on the model's identity do not re-run.
  useSaleClock();
  const activeProviderCatalogModel = withModelSale(
    activeProvider && activeProviderModel
      ? modelsFor(activeProvider, 'image').find((model) => model.id === activeProviderModel)
      : undefined
  );
  /**
   * Atlas publishes a resolution tier per *model*, not per engine: Nano Banana 2
   * takes 1K/2K/4K at one flat price, its Lite tier publishes 1K alone, and the
   * FLUX, Seedream 5.0 and GPT Image models take no tier at all, and Seedream
   * 5.5 takes 2K/1.5K/1K at two prices. So the control
   * follows the catalog entry there rather than `supportsImageSize`, which can
   * only answer for a whole engine.
   */
  // Ideogram 4.6 prices by rendering quality. The control follows the catalog
  // entry, and a quality that stops short of the largest size (very low is
  // 2K at most) takes that size off the list while it is selected.
  const qualities = activeProviderCatalogModel?.qualities;
  const selectedQuality = resolveImageQuality(activeProviderCatalogModel, config.quality);
  // fal Nano Banana 3 lists `background` as a catalog field rather than on a
  // provider entry; the chip and the request read the same options either way.
  const falBackgroundField = activeEngineId === 'fal'
    ? activeFalImageModel.variants[0]?.fields.find((field) => field.key === 'background')
    : undefined;
  const backgrounds = activeProviderCatalogModel?.backgrounds
    ?? falBackgroundField?.options?.map((option) => ({
      label: String(option.label).charAt(0).toUpperCase() + String(option.label).slice(1),
      value: option.value as NonNullable<GenerationConfig['background']>,
    }));
  // An empty list means the model ignores a ratio. MAI-Image-2.6 edit sends
  // `size: 'default'`, so a shape chip would label pixels the request never sends.
  const offersAspectRatio = activeProviderCatalogModel?.aspectRatios?.length !== 0;
  const selectedBackground = backgrounds?.find((option) => option.value === config.background)?.value
    ?? backgrounds?.[0]?.value;
  // What an attached image is for, where the model gives it more than one
  // role (P-Image-2: references, a precise edit, a style). Image modes only.
  const referenceUses = feature.requiresImage ? activeProviderCatalogModel?.referenceUses : undefined;
  const selectedReferenceUse = referenceUses
    ? (referenceUses.options.some((option) => option.value === config.referenceUse) ? config.referenceUse! : referenceUses.default)
    : undefined;
  // A precise edit returns the image at its own size, so it names none.
  const sizeFollowsImage = selectedReferenceUse === 'precise';
  // P-Image-2's sizes depend on the run: a text pair stops at 2K, references
  // reach 2.5K, a transparent background stops at 2K.
  const providerImageSizes = imageSizesForQuality(activeProviderCatalogModel, selectedQuality, {
    references: feature.requiresImage ? Math.max(1, references.length) : 0,
    referenceUse: selectedReferenceUse,
    background: selectedBackground,
  });
  // What the download filename is tagged with. Cloudflare and Pollinations still
  // name themselves from the engine registry; Gemini, fal and the aggregators
  // each answer with the model that actually ran.
  const activeModelId = activeProviderModel
    ?? (activeEngineId === 'fal' ? activeFalImageModel.id : isGemini ? activeGeminiModel.id : undefined);
  /**
   * The resolutions the engine on screen really offers. Only Gemini varies by
   * model — Nano Banana 2 Lite publishes 1K alone — and a control that offered
   * 4K there would be promising a rejected request.
   */
  // fal publishes a resolution list per model: Nano Banana 2.1 takes 1K, 2K and
  // 4K, Nano Banana 3 adds 8K, MAI-Image-2.7 only 1K and 2K.
  const falResolutionOptions = activeEngineId === 'fal'
    ? activeFalImageModel.variants[0]?.fields.find((field) => field.key === 'resolution')?.options?.map((option) => ({ label: String(option.label), value: String(option.value) }))
    : undefined;
  const resolutionOptions = isGemini
    ? activeGeminiModel.sizes.map((value) => ({ label: value, value }))
    : providerImageSizes
      ? providerImageSizes.map((size) => ({ label: size.label, value: size.label }))
      : falResolutionOptions ?? RESOLUTION_OPTIONS;
  const selectedImageSize = isGemini
    ? geminiImageSize(activeGeminiModel, config.imageSize)
    : providerImageSizes
      ? (providerImageSizes.find((size) => size.label === config.imageSize) ?? providerImageSizes[0]).label
      // Seedream 5.5's 1.5K is not a size any other engine takes. Left in the
      // shared setting after a switch, it would be sent to PiAPI or fal as written.
      : activeEngineId === 'fal'
        ? falResolution(activeFalImageModel, config.imageSize)
        : RESOLUTION_OPTIONS.some((option) => option.value === config.imageSize) ? config.imageSize! : '1K';

  /**
   * The ratio list, told what each ratio actually resolves to.
   *
   * A ratio is nominal until an engine turns it into pixels, and the engines
   * disagree: Runware renders 9:16 at 768×1344 while Pollinations renders it at
   * 720×1280, and only the second is really 9:16. Engines whose table we do not
   * publish (Gemini, fal, Kie, PiAPI, Cloudflare) keep the plain label rather
   * than being shown a number this app invented.
   */
  const cloudWorkspace = useCloudWorkspace(activeEngine.id);
  // In the browser Pollinations runs keyless, and its free tier renders smaller
  // than requested (see `pollinationsFreeDimensions`), so the labels name what
  // comes back rather than what was asked for.
  const pollinationsFree = activeEngineId === 'pollinations' && !cloudWorkspace.cloud;
  const optionDimensions = (ratio: string) =>
    pollinationsFree
      ? pollinationsFreeDimensions(ratio)
      : imageDimensions(activeEngineId, activeProviderModel ?? undefined, ratio, providerImageSizes ? selectedImageSize : undefined);
  // Ten options and a table lookup: cheap enough to derive each render.
  // A fal model that names its shape with `image_size` offers only the ratios its enum has.
  const falShapes = activeEngineId === 'fal' && activeFalImageModel.variants[0]?.fields.some((field) => field.key === 'image_size')
    ? MAI_IMAGE_ASPECT_RATIOS
    : undefined;
  const aspectRatioOptions = ASPECT_RATIO_OPTIONS.filter((option) => !falShapes || falShapes.includes(option.value)).map((option) => ({
    value: option.value,
    label: withDimensions(option.label, optionDimensions(option.value)),
  }));
  const aspectRatioApproximates = ASPECT_RATIO_OPTIONS.some((option) =>
    isApproximateLabel(option.label, optionDimensions(option.value))
  );
  const cloudModelId = activeProviderModel ?? (activeEngine.id === 'fal' ? activeFalImageModel.id : activeEngine.id === 'gemini' ? activeGeminiModel.id : activeEngine.id === 'cloudflare' || activeEngine.id === 'pollinations' ? SINGLE_IMAGE_MODELS[activeEngine.id] : activeEngine.id);
  const relaxed = useRelaxedFilter({
    workspaceKey: 'image',
    provider: activeEngine.id,
    modelId: String(cloudModelId),
    prompt,
    hasReferences: images.length > 0,
  });
  const cloudInputMode = feature.requiresImage ? 'image' : 'text';
  const [cloudSubmitting, setCloudSubmitting] = useState(false);
  /**
   * Kept apart from `error`, which is about a request that failed. This one is
   * about the field, and belongs on it: it used to render below the button, the
   * cost line and the background-generation note, in the least prominent type
   * on the panel, while the field it described was left untouched.
   */
  const [promptError, setPromptError] = useState<string | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const promptErrorId = useId();
  const [error, setError] = useState<string | null>(null);
  /**
   * Every image finished this session, from any engine — not just the one on
   * screen, so switching engine or feature never hides an earlier result.
   */
  const results = useImageResultFeed();
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  // Pre-rendered, AI-summarized download filename for the current prompt.
  const [filenameSlug, setFilenameSlug] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const generationAbortRef = useRef<AbortController | null>(null);
  const generationOperationRef = useRef(0);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const downloadOperationRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationOperationRef.current += 1;
      generationAbortRef.current?.abort();
      generationAbortRef.current = null;
      downloadOperationRef.current += 1;
      downloadAbortRef.current?.abort();
      downloadAbortRef.current = null;
    };
  }, []);

  // Ask flash-lite for a short evocative filename slug for `p` and stash it.
  // Fire-and-forget — download falls back to a client-side slug if it's not ready.
  const prerenderSlug = async (p: string) => {
    // Returns null when the key is missing or the model is unavailable —
    // downloadImage() then falls back to slugify(prompt).
    const slug = await requestPromptSlug(p, apiKey);
    if (slug) setFilenameSlug(slug);
  };

  /**
   * The tray holds what the feature asks for, but never more than the model on
   * screen accepts: Runware trims anything past its cap without a word, so a
   * fifth reference would be paid for and ignored. Absent means the catalog
   * documents no cap, and the feature's own limit stands.
   */
  const modelMaxImages = isGemini
    ? activeGeminiModel.maxInputImages
    : activeEngineId === 'fal'
      ? activeFalImageModel.variants.find((variant) => variant.inputMode === 'image')?.maxInputImages
      : activeProviderCatalogModel?.maxInputImages;
  const featureMaxImages = feature.maxImages || 1;
  const maxImages = Math.min(featureMaxImages, modelMaxImages ?? featureMaxImages);
  const { addFiles: addImageFiles, isDragging, isFetching, dropProps } = useReferenceIntake({
    referenceCount: references.length,
    maxImages,
    accept: (file) => file.type.startsWith('image/'),
    // A drop can carry anything at all, and a dead zone reads as a broken one.
    unusableMessage: 'Drop an image file, or an image dragged from a web page.',
    tooManyMessage: maxImages < featureMaxImages
      ? `This model accepts up to ${maxImages} reference image${maxImages === 1 ? '' : 's'}.`
      : `Maximum ${maxImages} images allowed`,
    pasteEnabled: feature.requiresImage,
    dropDisabled: !feature.requiresImage,
    // fal refuses a reference over 20 MiB. Judged on the re-encoded file, which
    // is what gets sent: checking the original refused images it would shrink.
    checkPrepared: (prepared) => {
      if (activeEngine.id !== 'fal') return null;
      const oversized = prepared.findIndex((entry) => entry.file.size > MAX_FAL_REFERENCE_BYTES);
      return oversized === -1 ? null : `Reference image ${oversized + 1} is larger than 20 MiB.`;
    },
    onError: setError,
  });

  // Gemini and fal both want data URLs; the draft holds the Files, so they are
  // re-read whenever the reference list changes.
  useEffect(() => {
    let cancelled = false;
    Promise.all(
      references.map(async (reference) => ({
        id: reference.id,
        dataUrl: await fileAsDataUrl(reference.file, 'Image could not be read'),
      }))
    )
      .then((next) => {
        if (!cancelled) setImages(next);
      })
      .catch(() => {
        if (!cancelled) setError('Unable to read one or more images');
      });
    return () => {
      cancelled = true;
    };
  }, [references]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    void addImageFiles(Array.from(e.target.files || []));
    e.target.value = '';
  };

  const autoRetry = useAutoRetry();
  // Latest generate call, so a queued retry re-runs the button's own path.
  const generateRef = useRef<() => void>(() => {});

  /**
   * When the run that is about to produce a result began.
   *
   * A ref set in `onMutate` rather than a duration measured inside
   * `mutationFn`, so an auto-retry restamps it and the card reports the attempt
   * that actually succeeded instead of the whole retry sequence. Unlike the two
   * job panels there is nothing persisted to derive this from: a direct
   * generation is one request, and the elapsed time is only knowable here.
   */
  const startedAtRef = useRef<number | undefined>(undefined);

  const generateMutation = useMutation({
    onMutate: () => {
      startedAtRef.current = now();
    },
    mutationFn: async (): Promise<{ dataUrl: string; ext: string; mimeType: string; usage?: EngineUsage; cost?: number }> => {
      const finalPrompt = featureImagePrompt(feature.id, prompt, images.length, resolveMasterPrompt(feature.id, images.length, masterOverride));

      if (activeEngine.id === 'fal') {
        generationAbortRef.current?.abort();
        const operationId = generationOperationRef.current + 1;
        generationOperationRef.current = operationId;
        const controller = new AbortController();
        generationAbortRef.current = controller;

        try {
          const result = await runFalImage({
            apiKey: falApiKey,
            modelId: activeFalImageModel.id,
            prompt: finalPrompt,
            dataUrls: images.map((image) => image.dataUrl),
            values: falImageValues(activeFalImageModel, config, falThinkingLevel, relaxed.attach()),
            signal: controller.signal,
          }, {});

          if (
            controller.signal.aborted ||
            !mountedRef.current ||
            generationOperationRef.current !== operationId ||
            generationAbortRef.current !== controller
          ) {
            throw new LocalFalCancellation();
          }

          return {
            dataUrl: result.url,
            ext: extensionForMimeType(result.mimeType),
            mimeType: result.mimeType ?? 'image/png',
          };
        } catch (caught) {
          if (
            caught instanceof LocalFalCancellation ||
            isAbortError(caught) ||
            controller.signal.aborted ||
            !mountedRef.current ||
            generationOperationRef.current !== operationId ||
            generationAbortRef.current !== controller
          ) {
            throw new LocalFalCancellation();
          }
          // The generic sentence stays for everything else: fal errors used to
          // arrive with the key still in them, and this is the last gate before
          // the toast. A filter decision has to keep its own words, or the
          // Relaxed offer never appears.
          throw new RouteError(falDisplayedFailure(caught, falApiKey, relaxed.offered), routeStatus(caught) ?? -1);
        } finally {
          if (
            generationOperationRef.current === operationId &&
            generationAbortRef.current === controller
          ) {
            generationAbortRef.current = null;
          }
        }
      }

      const response = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: activeEngine.id,
          prompt: finalPrompt,
          ...relaxed.attach(),
          images: images.map((image) => image.dataUrl.split(',')[1]), // strip data: prefix
          config: {
            ...config,
            ...(selectedBackground ? { background: selectedBackground } : {}),
            ...(selectedQuality ? { quality: selectedQuality } : {}),
            ...(selectedReferenceUse ? { referenceUse: selectedReferenceUse } : {}),
          },
          featureId: feature.id,
          apiKey: activeProvider ? providerKeys[activeProvider] : apiKey,
          model: activeProviderModel ?? (isGemini ? activeGeminiModel.id : undefined),
          cfAccountId,
          cfToken,
        }),
      });

      const data = await response.json();

      if (data.success && data.imageData) {
        const mime: string = data.mimeType || 'image/png';
        const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'png';
        return {
          dataUrl: `data:${mime};base64,${data.imageData}`,
          ext,
          mimeType: mime,
          usage: data.usage,
          cost: typeof data.cost === 'number' ? data.cost : undefined,
        };
      }

      const debugInfo = data.debug ? ` (${data.debug})` : '';
      const detailsInfo = data.details ? `\n\nDetails: ${data.details}` : '';
      throw new RouteError(
        (data.error || 'Failed to generate image') + debugInfo + detailsInfo,
        response.status
      );
    },
    onSuccess: (result) => {
      autoRetry.reset();
      trackGenerationResult({
        engine: activeEngine.id,
        route: String(cloudModelId),
        model: String(activeModelId),
        level: relaxed.levelRef.current,
        outcome: 'ok',
        media: 'image',
      });
      toast.success('Image generated');
      playGenerationChime();
      // Kept whole rather than sliced here: ResultStack owns the display cap,
      // and the library holds everything regardless.
      const resultId = useImageResultsStore.getState().add({
        src: result.dataUrl,
        mimeType: result.mimeType,
        relaxed: relaxed.levelRef.current === 'relaxed',
        provider: activeEngine.id,
        modelId: activeModelId,
        prompt,
        slug: filenameSlug ?? undefined,
        cost: result.cost,
        startedAt: startedAtRef.current,
      });
      // Images are small enough to keep every time. The provider URL fal hands
      // back expires in a week, so the bytes are what make this durable.
      void captureImage(result.dataUrl).then((galleryRecordId) => {
        if (galleryRecordId) useImageResultsStore.getState().linkRecord(resultId, galleryRecordId);
        return captureImageResult({
          engine: activeEngine.id,
          modelId: activeModelId,
          prompt,
          inputImages: images.length,
          resolution: selectedImageSize,
          usage: result.usage,
          cost: result.cost,
          galleryRecordId,
          falApiKey,
          webSearch: Boolean(config.useGoogleSearch),
          thinkingLevel: falThinkingLevel,
        });
      });
    },
    onError: (e) => {
      if (e instanceof LocalFalCancellation) return;
      const message = e instanceof Error ? e.message : 'Generation failed';
      trackGenerationResult({
        engine: activeEngine.id,
        route: String(cloudModelId),
        model: String(activeModelId),
        level: relaxed.levelRef.current,
        outcome: classifyFailure(message).kind,
        media: 'image',
      });
      // Sent again only when the request never reached a decision — a bad key,
      // an empty balance, or a content-policy refusal would fail identically
      // five more times, and the retry would only bury the reason.
      const retrying = isRetryableFailure(e) && autoRetry.schedule(() => generateRef.current());
      toast.error(retrying ? `${message} Retrying in ${AUTO_RETRY_DELAY_SECONDS}s.` : message);
    },
  });

  const captureImage = async (result: string): Promise<string | undefined> => {
    try {
      const blob = await resultBlob(result, 'image');
      const record = await useGalleryStore.getState().record({
        kind: 'image',
        prompt,
        slug: filenameSlug ?? undefined,
        provider: activeEngine.id,
        modelId: activeModelId,
        controlValues: {
          aspect_ratio: config.aspectRatio ?? DEFAULT_ASPECT_RATIO,
          resolution: selectedImageSize,
          ...relaxed.attach(),
        },
        mimeType: blob.type || 'image/png',
        sourceUrl: result.startsWith('data:') ? undefined : result,
        blob,
      });
      return record?.id;
    } catch {
      // A result that cannot be filed is still on screen and downloadable;
      // failing to archive it must not read as a failed generation.
      return undefined;
    }
  };

  // Generate a fresh, feature-tailored example prompt via gemini-3.5-flash-lite.
  const exampleMutation = useMutation({
    mutationFn: () => requestExamplePrompt(feature.id, apiKey),
    onSuccess: (p) => {
      setPrompt(p);
      setFilenameSlug(null);
      void prerenderSlug(p); // pre-render the download filename for this example
    },
    onError: (e) => {
      toast.error(e instanceof Error ? e.message : 'Could not generate example');
      if (feature.examplePrompt) setPrompt(feature.examplePrompt); // graceful fallback
    },
  });

  const handleUseExample = () => {
    // Served by the shared micro-AI tier or the user's own key; onError falls
    // back to the static example, so the button always leaves a usable prompt.
    exampleMutation.mutate();
  };

  /**
   * Drops what the last press said. Called whenever engine or model changes:
   * the message described a request to the old selection, so keeping it (say,
   * "API key is required" after switching to keyless Pollinations) blames the
   * new choice for the old one's failure. The mutation keeps its own error, so
   * it is reset too, not just the local message. A queued automatic retry goes
   * with it: it re-runs the request straight through the mutation, past the
   * key check, so after a switch it would send the old attempt to the new engine.
   */
  const clearSubmissionFeedback = () => {
    autoRetry.reset();
    setError(null);
    setPromptError(null);
    generateMutation.reset();
  };

  // Same not-connected state the video workspaces show. Pollinations runs in
  // the browser with no key; everything else needs one (a background job needs
  // the saved connection, whatever the engine).
  const localKeyMissing =
    activeEngineId === 'gemini' ? !apiKey.trim()
      : activeEngineId === 'cloudflare' ? !hasCfCreds
        : activeEngineId === 'fal' ? !falApiKey.trim()
          : activeProvider ? !providerKeys[activeProvider].trim()
            : false;
  const needsKey = !cloudWorkspace.checking && (cloudWorkspace.cloud ? !cloudWorkspace.connected : localKeyMissing);

  // A retired model's successor, offered while the retired one is selected.
  const geminiSuccessor = activeGeminiModel.replacedBy
    ? geminiModels.find((model) => model.id === activeGeminiModel.replacedBy)
    : undefined;
  const falSuccessor = activeFalImageModel.replacedBy
    ? FAL_IMAGE_MODELS.find((model) => model.id === activeFalImageModel.replacedBy)
    : undefined;

  // Derived view state from the mutation.
  const isGenerating = generateMutation.isPending || cloudSubmitting;
  const newestResult = results[0] ?? null;
  // Feeds the format control's "Auto → …" hint, so it names the real outcome
  // for these bytes rather than assuming a PNG source.
  const generatedMimeType = newestResult?.mimeType ?? 'image/png';

  // What the rail says under the model list, and what its folded strip names.
  const modelNote = isGemini
    ? activeGeminiModel.note
    : activeEngineId === 'fal'
      ? activeFalImageModel.description
      : activeProviderCatalogModel
        ? activeProviderCatalogModel.note ??
          `Billed to your ${activeEngine.label} account at ${activeProviderCatalogModel.price && activeProviderCatalogModel.price !== 'metered' ? activeProviderCatalogModel.price : 'the vendor’s rates'}.`
        : null;
  const activeModelLabel = isGemini
    ? activeGeminiModel.label
    : activeEngineId === 'fal'
      ? activeFalImageModel.label
      : activeEngineId === 'cloudflare' || activeEngineId === 'pollinations'
        ? SINGLE_IMAGE_MODEL_LABELS[activeEngineId]
        : activeProviderCatalogModel?.label ?? activeEngine.label;
  // The chip states the pixels too, where this app publishes the engine's table.
  const shapeDimensions = optionDimensions(config.aspectRatio ?? DEFAULT_ASPECT_RATIO);
  const shapeChipValue = shapeDimensions
    ? `${config.aspectRatio} · ${formatDimensions(shapeDimensions)}`
    : config.aspectRatio;
  // The format applies to a browser download; a background job's results are
  // saved by the Worker and have their own download path.
  const showFormatControl = !cloudWorkspace.cloud && Boolean(newestResult);
  const hasMoreSettings = relaxed.offered || (activeEngineId === 'fal' && Boolean(falThinkingField)) || showFormatControl;
  const rawDisplayError =
    error ||
    (!cloudWorkspace.cloud && generateMutation.error instanceof Error &&
    !(generateMutation.error instanceof LocalFalCancellation)
      ? generateMutation.error.message
      : null);

  // Cost line, per engine. Gemini's rate is the single table in lib/spend/rates.ts —
  // that file names the vendor page it was read from. Pollinations is free.
  const estCost = geminiResolutionCost(activeGeminiModel.id, selectedImageSize, images.length);
  // Keyed by endpoint, not by model: the two nano-banana variants are priced
  // the same, but the rate table has never known this catalogue's model ids.
  const falImageCost = falPublishedCost(
    (feature.requiresImage
      ? activeFalImageModel.variants.find(candidate => candidate.inputMode === 'image')
      : activeFalImageModel.variants.find(candidate => candidate.inputMode === 'text')
    )?.endpointId ?? '',
    {
      resolution: selectedImageSize,
      webSearch: Boolean(config.useGoogleSearch),
      ...(falThinkingLevel ? { thinkingLevel: falThinkingLevel } : {}),
      inputImages: images.length,
    }
  );
  const firstReference = feature.requiresImage ? references[0] : undefined;
  const sourcePixels = firstReference?.width && firstReference.height ? firstReference.width * firstReference.height : undefined;
  // A size that follows the image (P-Image-2's precise edit) is not named, so
  // the rate's pixel tiers price it from the first image.
  const namesSize = Boolean(providerImageSizes) && !sizeFollowsImage;
  const tieredProviderEstimate = activeProviderCatalogModel?.rate?.usdByResolution
    ? resolveCatalogRate(activeProviderCatalogModel, undefined, 1, {
        inputMode: cloudInputMode,
        inputImages: images.length,
        ...(namesSize ? { size: selectedImageSize } : {}),
        ...(selectedQuality ? { quality: selectedQuality } : {}),
        ...(sourcePixels ? { outputPixels: sourcePixels } : {}),
      })
    : undefined;
  // Precise Edit bills by the first image's size. Until that image is measured
  // the figure is the dearest tier, so it reads as a ceiling, not an estimate.
  const estimateIsCeiling = Boolean(activeProviderCatalogModel?.rate?.pixelTiers) && !namesSize && !sourcePixels;
  const costLine =
    activeEngine.id === 'pollinations'
      ? cloudWorkspace.cloud ? 'Provider usage rates apply · Pollinations (FLUX)' : 'Free · Pollinations (FLUX)'
      : activeEngine.id === 'cloudflare'
        ? 'Free daily tier · FLUX.1 [schnell]'
        : activeEngine.id === 'fal'
          // The exact figure, not "usage rates apply": the resolution and the
          // web-search toggle are both known here, which is everything the
          // published rate needs, and the ledger prices the run this way after
          // the fact anyway.
          ? `${falImageCost ? `Est. ≈ $${falImageCost.costUsd.toFixed(3)} / image` : 'fal usage rates apply'} · ${activeFalImageModel.label}`
          : activeProviderCatalogModel
            ? `${tieredProviderEstimate?.costUsd != null ? `${estimateIsCeiling ? 'Up to' : 'Est. ≈'} $${formatUsdTrimmed(tieredProviderEstimate.costUsd)} / image` : activeProviderCatalogModel.price ?? 'Usage rates apply'} · ${activeProviderCatalogModel.label}`
            // Three decimals, not two: Lite is $0.034 an image and "$0.03"
            // rounds away the very difference the picker exists to show.
            : `Est. ≈ $${estCost.toFixed(3)} / image · ${activeGeminiModel.label}`;

  /**
   * Switching model carries the resolution across where it survives and lands
   * on the model's own floor where it does not: picking Lite at 4K must leave
   * the control reading 1K, not a size that would be rejected or silently
   * downgraded at submission.
   */
  const handleGeminiModelSelect = (modelId: string) => {
    clearSubmissionFeedback();
    setGeminiImageModel(modelId);
    const next = geminiModels.find((model) => model.id === modelId);
    if (!next) return;
    const size = geminiImageSize(next, config.imageSize);
    if (size !== config.imageSize) {
      applyConfig({ ...config, imageSize: size as NonNullable<GenerationConfig['imageSize']> });
    }
  };

  useEffect(() => {
    generateRef.current = () => generateMutation.mutate();
  });

  const handleGenerate = async () => {
    if (cloudWorkspace.checking || cloudSubmitting) return;
    const floor = inspectPrompt(prompt, relaxed.levelRef.current);
    if (floor.blocked && floor.message) {
      setError(floor.message);
      return;
    }
    const hasFeatureDefaultPrompt =
      feature.id === 'image-editing' || feature.id === 'style-transfer';
    if (!prompt.trim() && !hasFeatureDefaultPrompt) {
      setPromptError('Please enter a prompt');
      promptRef.current?.focus();
      return;
    }
    if (feature.requiresImage && images.length === 0) {
      setError('Please upload at least one image');
      return;
    }
    // A stored FLUX.1 [schnell] past its removal runs on Z-Image Turbo, which
    // takes no image. Refused here, not sent: the reference would be dropped
    // at the vendor and the image billed anyway.
    if (retiredProviderModel && activeProviderCatalogModel && !activeProviderCatalogModel.modes.includes('image') && feature.requiresImage && images.length > 0) {
      setError(`${retiredProviderModel.label} has been retired, and ${activeProviderCatalogModel.label} makes images from text only. Remove the reference image or pick a model that takes one.`);
      return;
    }
    // P-Image-2 refuses some combinations of mode, background, size and image
    // use outright. Said here, before a job is reserved or a key is spent.
    if (activeProviderCatalogModel?.id === P_IMAGE_2_MODEL) {
      const comboError = pImage2SettingsError({
        references: feature.requiresImage ? references.length : 0,
        referenceUse: selectedReferenceUse,
        quality: selectedQuality,
        background: selectedBackground,
        ...(namesSize ? { size: selectedImageSize } : {}),
      });
      if (comboError) {
        setError(comboError);
        return;
      }
    }
    // Qwen-Image-3.5 refuses a consistent edit beside a transparent background.
    if (activeProviderCatalogModel?.id === QWEN_IMAGE_35_MODEL) {
      const comboError = qwenImage35SettingsError({
        references: feature.requiresImage ? references.length : 0,
        ...(feature.requiresImage ? { referenceUse: selectedReferenceUse } : {}),
        background: selectedBackground,
      });
      if (comboError) {
        setError(comboError);
        return;
      }
    }
    if (cloudWorkspace.cloud) {
      if (!cloudWorkspace.connected) {
        setError(`Save your ${activeEngine.label} connection in your account first.`);
        onOpenConnections(activeEngine.id);
        return;
      }
      const operation = generationOperationRef.current;
      setError(null);
      setCloudSubmitting(true);
      try {
        const cloudPrompt = featureImagePrompt(feature.id, prompt, references.length, resolveMasterPrompt(feature.id, references.length, masterOverride)) || 'Edit this image while preserving its subject and composition.';
        const values: Record<string,string|number|boolean> = activeEngine.id === 'fal'
          ? falImageValues(activeFalImageModel, config, falThinkingLevel, relaxed.attach())
          : activeProvider || activeEngine.id === 'pollinations'
            ? {...(offersAspectRatio ? {aspectRatio:config.aspectRatio ?? DEFAULT_ASPECT_RATIO} : {}), ...((activeProvider === 'piapi' || providerImageSizes) && !sizeFollowsImage ? {resolution:selectedImageSize} : {}), ...(selectedBackground ? {background:selectedBackground} : {}), ...(selectedQuality ? {quality:selectedQuality} : {}), ...(selectedReferenceUse ? {referenceUse:selectedReferenceUse} : {}), ...relaxed.attach()}
            : activeEngine.id === 'cloudflare' ? {}
              : {aspectRatio:config.aspectRatio ?? DEFAULT_ASPECT_RATIO,imageSize:selectedImageSize,useGoogleSearch:Boolean(config.useGoogleSearch) && activeGeminiModel.supportsGoogleSearch};
        await cloudWorkspace.submit({modelId:cloudModelId,mediaType:'image',inputMode:cloudInputMode,prompt:cloudPrompt,values},feature.requiresImage ? references.map(reference => reference.file) : [],prompt);
      } catch (caught) {
        if (mountedRef.current && generationOperationRef.current === operation) setError(caught instanceof Error ? caught.message : 'Could not confirm this background job.');
      } finally {
        if (mountedRef.current) setCloudSubmitting(false);
      }
      return;
    }
    if (activeEngine.id === 'gemini' && !apiKey.trim()) {
      // Checked here like every other keyed engine. Without it the press went
      // to the server, came back 400, and said "API key is required" twice
      // (toast and inline) with no way to add one.
      setError('Connect your Google Gemini key first in Connections.');
      onOpenConnections('gemini');
      return;
    }
    if (activeEngine.id === 'cloudflare' && !hasCfCreds) {
      setError('Connect your Cloudflare account first — add your Account ID and API token in Connections.');
      onOpenConnections('cloudflare');
      return;
    }
    if (activeEngine.id === 'fal' && !falApiKey.trim()) {
      setError('Connect your fal API key first in Connections.');
      onOpenConnections('fal');
      return;
    }
    if (activeProvider && !providerKeys[activeProvider].trim()) {
      setError(`Connect your ${activeEngine.label} key first in Connections.`);
      onOpenConnections(activeProvider);
      return;
    }
    setError(null);
    // Manual / edited prompt with no pre-rendered slug → generate one in
    // parallel with the image so the download has a meaningful name.
    if (prompt.trim() && !filenameSlug) {
      void prerenderSlug(prompt);
    }
    usePromptLibraryStore.getState().remember(prompt);
    generateMutation.mutate();
  };

  const abortActiveGeneration = () => {
    generationOperationRef.current += 1;
    generationAbortRef.current?.abort();
    generationAbortRef.current = null;
  };

  const abortActiveDownload = () => {
    downloadOperationRef.current += 1;
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
  };

  const handleEngineSelect = (engineId: EngineId) => {
    abortActiveGeneration();
    abortActiveDownload();
    clearSubmissionFeedback();
    setEngine(engineId);
  };

  const handleBack = () => {
    abortActiveGeneration();
    abortActiveDownload();
    onBack();
  };

  /**
   * Saves the card that was clicked, not whatever is newest.
   *
   * The abort bookkeeping stays one-at-a-time: a second click supersedes the
   * first regardless of which card it came from.
   */
  const downloadImage = async (item: ResultStackItem | null) => {
    if (!item?.src) return;

    downloadAbortRef.current?.abort();
    const operationId = downloadOperationRef.current + 1;
    downloadOperationRef.current = operationId;
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setError(null);
    setDownloadingId(item.id);
    const isCurrentOperation = () =>
      mountedRef.current &&
      !controller.signal.aborted &&
      downloadOperationRef.current === operationId &&
      downloadAbortRef.current === controller;

    // Named after the run that made the card, not the panel on screen: the
    // feed is shared, so the newest card may come from another engine or an
    // earlier prompt. The pre-rendered slug is used only while it still
    // describes that prompt.
    const itemPrompt = item.prompt ?? prompt;
    const slug = item.slug || (itemPrompt === prompt ? filenameSlug : null);
    const base = downloadFilenameBase({
      prompt: itemPrompt,
      mediaType: 'image',
      slug: slug || slugify(itemPrompt) || `scene-assembly-${feature.id}`,
      provider: item.provider ?? activeEngine.id,
      modelId: item.modelId ?? activeModelId,
    });

    try {
      await downloadImageResult(item, {
        filenameBase: base,
        imageFormat,
        signal: controller.signal,
        fallbackMimeType: generatedMimeType,
      });
    } catch (caught) {
      if (!isCurrentOperation() || isAbortError(caught)) return;
      setError(caught instanceof Error ? caught.message : IMAGE_DOWNLOAD_ERROR);
      controller.abort();
    } finally {
      if (
        downloadOperationRef.current === operationId &&
        downloadAbortRef.current === controller
      ) {
        downloadAbortRef.current = null;
      }
      if (mountedRef.current) setDownloadingId((current) => (current === item.id ? null : current));
    }
  };

  // Shared with the Kie workspace, so picking Kie leaves the menu where it was.
  const engineField = (
    <EngineField
      engines={availableEngines}
      activeEngineId={activeEngineId}
      accountMode={cloudWorkspace.cloud}
      onSelect={handleEngineSelect}
    />
  );

  if (activeEngine.id === 'kie') {
    return (
      <KieGenerationWorkspace
        mediaType="image"
        inputMode={feature.requiresImage ? 'image' : 'text'}
        title={feature.name}
        initialPrompt={feature.examplePrompt}
        exampleFeatureId={feature.id}
        engineField={engineField}
        onBack={handleBack}
        onOpenConnections={onOpenConnections}
        onUseAsFirstFrame={onUseAsFirstFrame}
        onEditImage={editResult}
      />
    );
  }

  // Special prompt templates for social media
  return (
    <div className="w-full max-w-[1400px] mx-auto space-y-3 sm:space-y-4">
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        className="glass-card p-3.5 md:p-4 space-y-3"
      >
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
            <button
              onClick={handleBack}
              className="btn-secondary flex-shrink-0"
            >
              ← Back
            </button>
            {/* Title only: the feature's card copy sells the mode on the landing
                page, and repeating it over the controls of a mode already chosen
                is noise. The emoji goes with it — decoration at 36px. */}
            <div className="min-w-0">
              <h2 className="display truncate text-base font-semibold sm:text-lg md:text-xl">
                {feature.name}
              </h2>
            </div>
          </div>
        </div>
      </motion.div>

      {/* Engine and model in a narrow rail, the prompt over the results in
          the main column (UX audit L1, variant G). The rail stays outside the
          gate so a person without a key can still switch to an engine that
          needs none, and compare models and prices before connecting one. */}
      <ImageWorkspaceLayout
        collapsed={railCollapsed}
        rail={
          <ImageRailCard engineField={engineField} onCollapse={() => setRailCollapsed(true)}>
              {/* One Google AI Studio key runs every Nano Banana model, so Gemini
                  gets the same rack every other paid engine has rather than a
                  fixed model nobody chose. Nano Banana 2.1 is the default. */}
              {isGemini && (
                <ModelListbox
                  label="Model"
                  accent="image"
                  layout="rail"
                  columns={GEMINI_IMAGE_COLUMNS}
                  rows={hideRetiredModels(votedGeminiModels, activeGeminiModel.id).map((model) => {
                    const cells = geminiImageSpecs(model);
                    return {
                      id: model.id,
                      label: model.label,
                      deprecated: model.deprecated,
                      cells,
                      tags: railTags({
                        cells,
                        columns: GEMINI_IMAGE_COLUMNS,
                        isDefault: model.id === DEFAULT_GEMINI_IMAGE_MODEL,
                        deprecated: model.deprecated,
                        successorLabel: geminiModels.find((candidate) => candidate.id === model.replacedBy)?.label,
                        currentLabel: model.label,
                      }),
                    };
                  })}
                  value={activeGeminiModel.id}
                  onChange={handleGeminiModelSelect}
                />
              )}

              {activeEngineId === 'fal' && (
                <ModelListbox
                  label="Model"
                  accent="image"
                  layout="rail"
                  columns={PROVIDER_IMAGE_COLUMNS}
                  rows={hideRetiredModels(votedFalImageModels, activeFalImageModel.id).map((model) => {
                    const cells = falImageSpecs(model);
                    return {
                      id: model.id,
                      label: model.label,
                      deprecated: model.deprecated,
                      cells,
                      tags: railTags({
                        cells,
                        columns: PROVIDER_IMAGE_COLUMNS,
                        isDefault: model.id === FAL_IMAGE_MODEL.id,
                        deprecated: model.deprecated,
                        successorLabel: FAL_IMAGE_MODELS.find((candidate) => candidate.id === model.replacedBy)?.label,
                        currentLabel: model.label,
                      }),
                    };
                  })}
                  value={activeFalImageModel.id}
                  onChange={(id) => { clearSubmissionFeedback(); setFalImageModel(id); }}
                />
              )}

              {activeProvider && (
                <ModelListbox
                  label="Model"
                  accent="image"
                  layout="rail"
                  columns={PROVIDER_IMAGE_COLUMNS}
                  rows={hideRetiredModels(votedProviderModels, activeProviderModel ?? undefined).map((model) => {
                    const cells = providerImageSpecs(withModelSale(model));
                    return {
                      id: model.id,
                      label: model.label,
                      deprecated: model.deprecated,
                      cells,
                      // "Retiring Dec 30" until the vendor's removal instant, as on the video picker.
                      retiring: retirementBadge(model, model.retirement?.replacedBy ? findModel(activeProvider, model.retirement.replacedBy)?.label : undefined),
                      tags: railTags({
                        cells,
                        columns: PROVIDER_IMAGE_COLUMNS,
                        isDefault: model.id === defaultModel(activeProvider, 'image'),
                        deprecated: model.deprecated,
                      }),
                    };
                  })}
                  value={activeProviderModel ?? undefined}
                  onChange={(id) => { clearSubmissionFeedback(); setProviderModel(activeProvider, 'image', id); }}
                />
              )}

              {/* Cloudflare and Pollinations each serve one model here, so the
                  rail names it instead of drawing a list of one. */}
              {(activeEngineId === 'cloudflare' || activeEngineId === 'pollinations') && (
                <p className="rounded-lg border border-[var(--border)] px-3 py-2.5 text-sm">
                  <span className="font-medium text-[var(--foreground)]">{SINGLE_IMAGE_MODEL_LABELS[activeEngineId]}</span>
                  <span className="block text-xs text-[var(--foreground-subtle)]">The one model {activeEngine.label} runs here.</span>
                </p>
              )}

              {modelNote && (
                <p className="px-0.5 text-xs leading-relaxed text-[var(--foreground-muted)]">{modelNote}</p>
              )}
              {geminiSuccessor && isGemini && (
                <ReplaceDeprecatedModel
                  replacementLabel={geminiSuccessor.label}
                  onSwitch={() => handleGeminiModelSelect(geminiSuccessor.id)}
                />
              )}
              {falSuccessor && activeEngineId === 'fal' && (
                <ReplaceDeprecatedModel
                  replacementLabel={falSuccessor.label}
                  onSwitch={() => { clearSubmissionFeedback(); setFalImageModel(falSuccessor.id); }}
                />
              )}
              {retiredProviderModel && activeProviderCatalogModel && (
                <p role="note" className="px-0.5 text-xs leading-relaxed text-[var(--foreground-muted)]">
                  {retiredProviderModel.label} was retired by the vendor on {retiredProviderModel.retirement?.label}, so {activeProviderCatalogModel.label} runs in its place.
                </p>
              )}
          </ImageRailCard>
        }
        collapsedRail={
          <ImageRailStrip engineId={activeEngineId} modelLabel={activeModelLabel} onExpand={() => setRailCollapsed(false)} />
        }
      >
      <ConnectionGate
        provider={activeEngine.id}
        label={activeEngine.label}
        storage={cloudWorkspace.cloud ? 'account' : 'browser'}
        needsKey={needsKey}
        // No "use the free engine instead" button: the rail's engine menu,
        // outside the gate, lists the free engines with their Free tag.
        onConnect={() => onOpenConnections(activeEngine.id)}
      >
      <ImageMainStack
        references={
          feature.requiresImage && (
              <div className="glass-card p-3.5 md:p-4 space-y-3">
                <h3 className="display text-base font-semibold">
                  Upload Image{maxImages > 1 ? 's' : ''}
                </h3>
                {feature.id === 'social-media-thumbnail' && maxImages > 1 && (
                  <p className="text-xs text-[var(--foreground-subtle)]">
                    The first image is the subject. Add a product, logo or style reference after it.
                  </p>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple={maxImages > 1}
                  onChange={handleImageUpload}
                  className="hidden"
                />

                <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    {...dropProps}
                    className={`flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed py-3 transition-all sm:flex-1 ${isDragging ? 'border-[var(--neon-cyan)] bg-[var(--neon-cyan)]/10 text-[var(--neon-cyan)]' : 'border-[var(--neon-cyan)]/30 text-[var(--foreground-muted)] hover:border-[var(--neon-cyan)] hover:bg-[var(--neon-cyan)]/5 hover:text-[var(--neon-cyan)]'}`}
                  >
                    {isFetching ? <Loader2 size={32} className="animate-spin" /> : <ImagePlus size={32} />}
                    <span className="font-medium">
                      {isFetching
                        ? 'Fetching dropped image…'
                        : isDragging
                          ? 'Drop to use as a source'
                          : `Drop or click to upload${maxImages > 1 ? ` (max ${maxImages})` : ''}`}
                    </span>
                    <span className="text-xs text-[var(--foreground-subtle)]">
                      or paste with ⌘V / Ctrl+V
                    </span>
                  </button>
                  {references.length < maxImages && (
                    <StoredImagePicker referenceLimit={maxImages} />
                  )}
                </div>

                {images.length > 0 && (
                  <ReferenceStack
                    replaceLimit={maxImages}
                    items={images.map((image, index) => ({
                      id: image.id,
                      src: image.dataUrl,
                      alt: `Upload ${index + 1}`,
                      removeLabel: `Remove upload ${index + 1}`,
                    }))}
                    onRemove={removeReferenceAt}
                  />
                )}
              </div>
          )
        }
        prompt={
          <PromptPanel hasPrompt={prompt.trim().length > 0}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="display text-base sm:text-lg font-semibold">
                Prompt
              </h3>
              <div className="flex items-center gap-1.5">
                <SavedPromptsButton className="px-2 py-1" />
                {feature.examplePrompt && (
                  <GenExampleButton busy={exampleMutation.isPending} onClick={handleUseExample} />
                )}

                {/* Reveal the exact instruction Gemini is given */}
                <div className="relative inline-flex group/tip">
                  <button
                    type="button"
                    aria-label="What Gemini is asked to produce"
                    className="text-[var(--foreground-subtle)] hover:text-[var(--foreground-muted)] cursor-help p-1"
                  >
                    <Info size={14} />
                  </button>
                  <div className="pointer-events-none absolute right-0 top-full mt-2 w-72 sm:w-80 z-30 opacity-0 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100 transition-opacity duration-150 rounded-xl border border-[var(--border)] bg-[var(--background-elevated)] p-3 text-left shadow-[var(--shadow-md)]">
                    <p className="eyebrow mb-1.5">Gemini is asked</p>
                    <p className="text-xs leading-relaxed text-[var(--foreground-muted)]">
                      {metaForFeature(feature.id)}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <AutoExpandingPrompt
              aria-label="Prompt"
              fieldRef={promptRef}
              aria-invalid={promptError ? true : undefined}
              aria-describedby={promptError ? promptErrorId : undefined}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                setPromptError(null); // typing is the fix; the complaint goes with it
                setFilenameSlug(null); // manual edit invalidates the pre-rendered name
              }}
              placeholder={
                feature.id === 'social-media-thumbnail'
                  ? 'Describe the subject, emotion, and action'
                  : 'Describe the image'
              }
            />

            {promptError && (
              <p id={promptErrorId} role="alert" className="text-sm text-[var(--brand-accent)]">
                {promptError}
              </p>
            )}

            {feature.id === 'social-media-thumbnail' && (
              <div className="p-3 rounded-lg bg-[var(--brand-accent)]/10 border border-[var(--brand-accent)]/30 text-sm">
                <p className="text-[var(--brand-accent)] font-semibold mb-1">💡 Pro Tip:</p>
                <p className="text-[var(--foreground-muted)]">
                  Describe the emotion and action you want! The AI will automatically add dramatic effects,
                  bold text, and viral thumbnail styling.
                </p>
              </div>
            )}

            <MasterPromptEditor featureId={feature.id} imageCount={images.length} />
          </PromptPanel>
        }
        actions={
          <>
            <GenerateActions
              workspace={cloudWorkspace}
              mediaType="image"
              label="Generate Image"
              needsKey={needsKey}
              busy={isGenerating}
              busyLabel="Generating Magic..."
              onSubmit={() => void handleGenerate()}
              note={
                <p className="text-center text-xs text-[var(--foreground-subtle)]">
                  {costLine}
                </p>
              }
              error={rawDisplayError}
              refusal={{
                providerLabel: activeEngine.label,
                modelLabel: String(activeModelId),
                route: { provider: activeEngine.id, modelId: String(cloudModelId) },
                hasReferences: images.length > 0,
              }}
              relaxed={relaxed}
              autoRetry={autoRetry}
            />
          </>
        }
        chips={
          <>
            {activeEngine.supportsAspectRatio && offersAspectRatio && (
              <MenuChip
                label="Shape"
                panelLabel="Aspect ratio"
                value={config.aspectRatio}
                chipValue={shapeChipValue}
                options={aspectRatioOptions.map((option) => {
                  // The label carries the ratio, its name and what it resolves
                  // to; the pixels sit apart on the right of the row.
                  const [name, ...rest] = option.label.split(' · ');
                  return { value: option.value, label: name, detail: rest.join(' · ') || undefined, ratio: option.value };
                })}
                onChange={(value) => applyConfig({ ...config, aspectRatio: value as NonNullable<GenerationConfig['aspectRatio']> })}
                footer={(aspectRatioApproximates || pollinationsFree) && (
                  <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5 text-xs text-[var(--foreground-subtle)]">
                    {aspectRatioApproximates && <p>{APPROXIMATE_LEGEND}</p>}
                    {pollinationsFree && (
                      <p>The free tier returns about 0.6 MP (768 × 768 for a square) and adds a small pollinations.ai mark.</p>
                    )}
                  </div>
                )}
              />
            )}

            {backgrounds && selectedBackground && (
              <ChoiceChip
                label="Background"
                panelLabel="Background"
                options={backgrounds.map((option) => ({ label: option.label, value: option.value }))}
                value={selectedBackground}
                onChange={(value) => applyConfig({
                  ...config,
                  background: value as NonNullable<GenerationConfig['background']>,
                })}
                note="Transparent backgrounds are saved as PNG."
              />
            )}

            {qualities && selectedQuality && (
              <ChoiceChip
                label={qualities.label ?? 'Quality'}
                panelLabel={qualities.label ?? 'Quality'}
                options={qualities.options.map((option) => ({ label: option.label, value: option.value }))}
                value={selectedQuality}
                onChange={(value) => applyConfig({ ...config, quality: String(value) })}
                note={qualities.note ?? (activeProviderCatalogModel?.sizes?.length
                  ? 'The price follows the quality and the size. Very low renders up to 2K.'
                  : 'The price follows the quality and the size of the first image. Very low returns at most 4.19 MP.')}
              />
            )}

            {referenceUses && selectedReferenceUse && (
              <ChoiceChip
                label={referenceUses.label ?? 'Use images as'}
                panelLabel={referenceUses.label ?? 'Use images as'}
                options={referenceUses.options.map((option) => ({ label: option.label, value: option.value }))}
                value={selectedReferenceUse}
                onChange={(value) => applyConfig({ ...config, referenceUse: String(value) })}
                {...(referenceUses.note ? { note: referenceUses.note } : {})}
              />
            )}

            {(activeEngine.supportsImageSize || providerImageSizes) && !sizeFollowsImage && (
              <ChoiceChip
                label="Size"
                panelLabel="Resolution"
                options={resolutionOptions}
                value={selectedImageSize}
                onChange={(value) => applyConfig({
                  ...config,
                  imageSize: value as NonNullable<GenerationConfig['imageSize']>,
                })}
              />
            )}

            {/* A switch rather than a menu: it is on or off, and the chip
                saying which is the whole control. */}
            {feature.id === 'search-grounding' && (
              <label
                className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-xs transition-colors ${
                  config.useGoogleSearch
                    ? 'border-[var(--neon-cyan)]/55 text-[var(--neon-cyan)]'
                    : 'border-[var(--border-hover)] text-[var(--foreground-muted)] hover:text-[var(--foreground)]'
                }`}
                title="Ground generation with real-time data"
              >
                <input
                  type="checkbox"
                  checked={config.useGoogleSearch}
                  onChange={(e) => applyConfig({ ...config, useGoogleSearch: e.target.checked })}
                  className="h-3.5 w-3.5"
                />
                Use Google Search
              </label>
            )}

            {hasMoreSettings && (
              <ChipPopover label="More settings" wide>
                <RelaxedFilterControl filter={relaxed} />

                {activeEngine.id === 'fal' && falThinkingField && (
                <div>
                  <label htmlFor="fal-thinking-level" className="block text-sm font-medium mb-2 text-[var(--foreground)]">
                    Thinking
                  </label>
                  <select
                    id="fal-thinking-level"
                    value={falThinkingLevel}
                    onChange={(e) => applyConfig({
                      ...config,
                      thinkingLevel: e.target.value as NonNullable<GenerationConfig['thinkingLevel']>,
                    })}
                    className="w-full"
                  >
                    {falThinkingField.options?.map((option) => (
                      <option key={String(option.value)} value={String(option.value)}>{option.label}</option>
                    ))}
                  </select>
                  <span className="mt-1.5 block text-xs text-[var(--foreground-subtle)]">
                    Medium is fal’s default. High uses more thinking tokens.
                  </span>
                </div>
                )}

                {showFormatControl && (
                  <ImageFormatControl
                    value={imageFormat}
                    onChange={setImageFormat}
                    sourceMimeType={generatedMimeType}
                  />
                )}
              </ChipPopover>
            )}
          </>
        }
        results={
          cloudWorkspace.cloud ? (
            <CloudJobPanel provider={activeEngine.id} mediaType="image" inputMode={cloudInputMode} onEditImage={editResult} resultLayout="grid" />
          ) : (
            <ResultStack
              layout="grid"
              items={results}
              isGenerating={isGenerating}
              onDownload={(item) => downloadImage(item)}
              downloadingId={downloadingId}
              downloadLabel="Download Image"
              filenameBase={(item) => item.slug || (item.prompt === prompt && filenameSlug) || 'generated-image'}
              onUseAsFirstFrame={onUseAsFirstFrame}
              onEditImage={editResult}
              emptyState={
                <div className="p-5 text-center text-[var(--foreground-muted)]">
                  <Wand2 size={48} className="mx-auto mb-4 opacity-30" />
                  <p>Your generated image will appear here</p>
                </div>
              }
            />
          )
        }
      />
      </ConnectionGate>
      </ImageWorkspaceLayout>
    </div>
  );
}
