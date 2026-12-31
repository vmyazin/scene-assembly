// components/ProviderVideoWorkspace.tsx
'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useCloudWorkspace } from '@/lib/account/useCloudWorkspace';
import CloudJobPanel from '@/components/account/CloudJobPanel';

import EditReferenceTray from '@/components/EditReferenceTray';
import VideoSourceInput, { type SourceVideo } from '@/components/VideoSourceInput';
import { useAccountStore } from '@/store/useAccountStore';
import { ALEPH_DATA_URI_MAX, alephDataUriLength, isAlephVideoUri } from '@/lib/providers/comet';
import { CLOUD_EDIT_REFERENCE_CAP, editPromptMode, packEditReferences, type EditReferencePlan } from '@/lib/providers/edit-references';
import { editHasControl, editPromptImageTokenError, editPromptLengthError, editPromptShortcuts, frameAnchorTimingError, framePinsFor, isRunwayEditProtocol, validateEditSource } from '@/lib/providers/video-edit';
import type { FrameAnchorChoice } from '@/components/FrameAnchorControl';
import { uploadRunwareMedia, uploadRunwareVideo } from '@/lib/providers/upload-video';
import ReferenceClipTray, { type AttachedReferenceClip } from '@/components/ReferenceClipTray';
import { clipToken, drivesWithAudio, drivingAudioLengthError, drivingAudioPricedSeconds, fileWithReferenceClipType, referenceClipSetError, referenceClipsFor } from '@/lib/providers/reference-clips';
import CastStrip from '@/components/characters/CastStrip';
import ChainChip from '@/components/characters/ChainChip';
import MentionPrompt from '@/components/characters/MentionPrompt';
import { useCastableCharacters } from '@/components/characters/useCharacters';
import { submitCastByMediaId } from '@/lib/characters/browser-media';
import { castImageFiles, storedCastOrder } from '@/lib/characters/cast';
import { castDisabledReason, compileScene, referenceSupport, resolveCast } from '@/lib/characters/compile';
import { rerollBlocker, type RerollRequest } from '@/lib/characters/reroll';
import { removeMention } from '@/lib/characters/handle';
import type { CastMember } from '@/lib/characters/types';
import { useCastStore } from '@/store/useCastStore';
import { useChainStore } from '@/store/useChainStore';
import type { ChainTier, ResultCast } from '@/lib/characters/types';
import { useRerollStore } from '@/store/useRerollStore';
import PromptPanel from '@/components/PromptPanel';
import SavedPromptsButton from '@/components/SavedPromptsButton';
import DescribeSourceButton from '@/components/DescribeSourceButton';
import type { ModelControlField } from '@/components/ModelControls';
import AspectMismatchNote from '@/components/AspectMismatchNote';
import ConnectionGate from '@/components/ConnectionGate';
import GenerateActions from '@/components/GenerateActions';
import ResultPanel from '@/components/ResultPanel';
import { ModelControlsCard, WorkspaceCard } from '@/components/WorkspaceCard';
import { trackGenerationResult, trackGenerationSubmitted, trackQueuedTerminal } from '@/lib/analytics/generation-result';
import { classifyFailure } from '@/lib/moderation/classify';
import { inspectPrompt } from '@/lib/moderation/floors';
import { useRelaxedFilter } from '@/lib/moderation/use-relaxed-filter';
import { AUTO_RETRY_DELAY_SECONDS, isRetryableFailure, useAutoRetry } from '@/lib/providers/auto-retry';
import GenerationWorkspaceLayout from '@/components/GenerationWorkspaceLayout';
import ReferenceStack from '@/components/ReferenceStack';
import { candidatesFromSizes, useAutoAspect } from '@/lib/draft/aspect-match';
import { APPROXIMATE_LEGEND, hasApproximateSize, sizeDimensions, withDimensions } from '@/lib/providers/output-size';
import { pVideoEditPromotionNote } from '@/lib/providers/p-video-edit-promo';
import { resolveCatalogRate } from '@/lib/spend/resolve';
import { recordFinishedJob } from '@/lib/gallery/record-job';
import FinalizeDraftButton from '@/components/FinalizeDraftButton';
import { runGuestFinalize } from '@/lib/providers/guest-finalize';
import { isSeedanceDraftSize, seedanceDraftSeconds, seedanceDraftSizeLabel } from '@/lib/providers/seedance-draft';
import { playGenerationChime } from '@/lib/notify/chime';
import { captureProviderJob } from '@/lib/spend/capture';
import { downloadRemoteMedia, extensionForMedia, isDownloadableMediaUrl } from '@/lib/media-download';
import { downloadFilenameBase } from '@/lib/download-name';
import { requestPromptSlug } from '@/lib/micro-ai/browser';
import { getProviderVideoStatus, pollDelayMs, releaseRunwareMedia, submitProviderVideo } from '@/lib/providers/browser';
import { followProviderVideo } from '@/lib/providers/follow-video';
import { findModel, generatedEditSeconds, modeDuration, modeSizes, modelsFor, resolveImageQuality } from '@/lib/providers/catalog';
import { withModelSale } from '@/lib/providers/model-promotions';
import { useSaleClock } from '@/lib/providers/use-sale-clock';
import ModelListbox from '@/components/ModelListbox';
import { useVoteSortedModels } from '@/lib/models/use-model-votes';
import { PROVIDER_VIDEO_COLUMNS, providerVideoSpecs } from '@/lib/models/listbox-specs';
import { frameSlotLabel, keyframeSlotLabel } from '@/lib/providers/frames';
import type { ProviderId, ProviderMode, ProviderModel } from '@/lib/providers/types';
import type { EngineId } from '@/lib/engines/registry';
import { isVideoFile } from '@/lib/video-frame';
import { useAppStore } from '@/store/useAppStore';
import { useDraftStore } from '@/store/useDraftStore';
import { useEditReferenceDraft } from '@/hooks/useEditReferenceDraft';
import { useModelControlValues } from '@/hooks/useModelControlValues';
import { removeReferenceAt, useMountedRef, usePromptScope, useReferenceLimit } from '@/hooks/useWorkspaceLifecycle';
import { hideRetiredModels, retirementBadge } from '@/lib/models/retired';
import { usePromptLibraryStore } from '@/store/usePromptLibraryStore';
import { useProviderJobsStore, type ProviderJob } from '@/store/useProviderJobsStore';
import { fileAsDataUrl } from '@/lib/file-data-url';
import WorkspaceHeader from '@/components/WorkspaceHeader';
import { GenExampleButton, PromptHeader } from '@/components/PromptHeader';
import { useExamplePrompt } from '@/hooks/useExamplePrompt';
import { ModelNote, ModelPickerCard } from '@/components/ModelPickerCard';
import { FinishedVideoActions, VideoResultStage } from '@/components/VideoResult';
import { useClaimSeedFrame, useReferenceIntake } from '@/hooks/useReferenceIntake';
import { ReferencePicker, SwapFramesButton } from '@/components/ReferencePicker';
import { browserJobTarget } from '@/lib/results/rating';

/**
 * Video for Runware, Atlas Cloud, and CometAPI, laid out the way the Kie and
 * fal workspaces already are: one header, a left column of setup inputs and a
 * right column with Prompt above Result. The shared
 * pieces are literally shared — the draft store, the drop-and-paste handling,
 * the micro-AI example and slug helpers, ModelControls, LastFrameActions — so a
 * prompt or a reference image survives switching providers.
 */
interface ProviderVideoWorkspaceProps {
  provider: ProviderId;
  label: string;
  /**
   * 'frames' is first-and-last: two images, in order. Runware's models that
   * accept two `frameImages` document exactly that reading for a pair, so it
   * needs no positioning beyond the order they are sent in.
   */
  inputMode: ProviderMode;
  onBack: () => void;
  onOpenConnections: (provider?: EngineId) => void;
  /** Switch this workspace to image-to-video, for continuing from a last frame. */
  onContinueFromFrame?: () => void;
}

const isTerminal = (state: ProviderJob['state']) => state === 'success' || state === 'error';

/**
 * The vendor's own constraints, rendered through the same control component the
 * Kie and fal workspaces use. Duration and size are per model — a length or a
 * width/height the model does not publish is rejected outright — so the options
 * come from the catalog entry rather than from a fixed list.
 */
function controlFieldsFor(model: ProviderModel | undefined): ModelControlField[] {
  if (!model) return [];
  const fields: ModelControlField[] = [];

  if (model.duration?.type === 'range') {
    fields.push({
      key: 'duration',
      label: 'Duration',
      type: 'number',
      description: `${model.duration.min}–${model.duration.max} whole seconds.`,
      defaultValue: model.duration.default,
      min: model.duration.min,
      max: model.duration.max,
      step: 1,
    });
  } else if (model.duration?.type === 'options') {
    fields.push({
      key: 'duration',
      label: 'Duration',
      type: 'select',
      defaultValue: model.duration.values[0],
      options: model.duration.values.map((seconds) => ({
        label: `${seconds} seconds`,
        value: seconds,
      })),
    });
  } else if (model.durations?.length) {
    fields.push({
      key: 'duration',
      label: 'Duration',
      type: 'select',
      defaultValue: model.durations[0],
      options: model.durations.map((seconds) => ({ label: `${seconds} seconds`, value: seconds })),
    });
  }
  if (model.sizes?.length) {
    fields.push({
      key: 'size',
      label: 'Output size',
      type: 'select',
      // The pixels are what the vendor returns, and some of these tables round:
      // Seedance's "480p · 9:16" is 496×864, which is not 9:16. The value stays
      // the bare label — the rate table, `resolveSize` and the carry-over rule
      // all key off it — so only what is read changes.
      description: hasApproximateSize(model.sizes)
        ? `Only the combinations this model publishes. ${APPROXIMATE_LEGEND}`
        : 'Only the combinations this model publishes.',
      defaultValue: model.sizes[0].label,
      options: model.sizes.map((size) => ({
        label: withDimensions(size.label, sizeDimensions(size)),
        value: size.label,
      })),
    });
  }
  const sizeNamesAspect = model.sizes?.some((size) => size.label.includes('·')) ?? false;
  if (model.aspectRatios?.length && !sizeNamesAspect) fields.push({ key: 'aspectRatio', label: 'Aspect ratio', type: 'select', defaultValue: model.aspectRatios[0], options: model.aspectRatios.map(value => ({ label: value, value })) });
  // FLUX 3.1 Video's Fast/Quality `settings.mode`, the same catalog block the
  // image workspace draws. Always set, so the estimate and the charge agree.
  if (model.qualities) {
    fields.push({
      key: 'quality',
      label: model.qualities.label ?? 'Quality',
      type: 'select',
      defaultValue: model.qualities.default,
      ...(model.qualities.note ? { description: model.qualities.note } : {}),
      options: model.qualities.options.map((option) => ({ label: option.label, value: option.value })),
    });
  }
  if (model.supportsAudio) {
    const silent = model.rate?.usdByResolution;
    const spoken = model.rate?.audioUsdByResolution;
    const audioMovesPrice = !silent || !spoken || Object.keys(spoken).some((key) => spoken[key] !== silent[key]);
    fields.push({
      key: 'audio',
      label: 'Generate audio',
      type: 'boolean',
      defaultValue: false,
      description: audioMovesPrice
        ? 'Audio changes the price per second.'
        : 'Optional synchronized audio. The published rate is the same either way.',
    });
  }
  return fields;
}

function defaultValuesFor(fields: ModelControlField[]): Record<string, string | number | boolean> {
  return Object.fromEntries(
    fields
      .filter((field) => field.defaultValue !== undefined)
      .map((field) => [field.key, field.defaultValue as string | number | boolean])
  );
}

/**
 * The aspect to send with a run. The control is omitted when a size label
 * already names the ratio, so a fresh Lite draft has no `values.aspectRatio`.
 * `String(undefined)` is the literal "undefined", which the guest route and
 * the account validator both reject. A chosen ratio wins; otherwise the ratio
 * is read out of the selected size (`720p · 9:16`). Nothing is sent when
 * neither is a ratio this model lists.
 */
function submittedAspectRatio(
  model: ProviderModel | undefined,
  values: Record<string, string | number | boolean>,
): string | undefined {
  const listed = model?.aspectRatios;
  if (!listed?.length) return undefined;
  const chosen = values.aspectRatio;
  if (typeof chosen === 'string' && listed.includes(chosen)) return chosen;
  const label = typeof values.size === 'string' ? values.size : '';
  const named = label.match(/(\d+)\s*:\s*(\d+)/);
  const derived = named ? `${named[1]}:${named[2]}` : undefined;
  return derived && listed.includes(derived) ? derived : undefined;
}

/** References are held as Files; every provider here wants a data URI. */
/** Whether a chained frame's characters are exactly the scene's, in any order. */
function sameCharacters(frameCast: readonly CastMember[], sceneIds: readonly string[]): boolean {
  const frameIds = new Set(frameCast.map((member) => member.characterId));
  const scene = new Set(sceneIds);
  return frameIds.size === scene.size && [...frameIds].every((id) => scene.has(id));
}

export default function ProviderVideoWorkspace({
  provider,
  label,
  inputMode,
  onBack,
  onOpenConnections,
  onContinueFromFrame,
}: ProviderVideoWorkspaceProps) {
  const cloudWorkspace = useCloudWorkspace(provider);
  const geminiApiKey = useAppStore((state) => state.apiKey);
  const runwareApiKey = useAppStore((state) => state.runwareApiKey);
  const atlasApiKey = useAppStore((state) => state.atlasApiKey);
  const piapiApiKey = useAppStore((state) => state.piapiApiKey);
  const cometApiKey = useAppStore((state) => state.cometApiKey);
  const runwareVideoModel = useAppStore((state) => state.runwareVideoModel);
  const atlasVideoModel = useAppStore((state) => state.atlasVideoModel);
  const piapiVideoModel = useAppStore((state) => state.piapiVideoModel);
  const cometVideoModel = useAppStore((state) => state.cometVideoModel);
  const setProviderModel = useAppStore((state) => state.setProviderModel);

  const apiKey =
    provider === 'runware' ? runwareApiKey : provider === 'atlas' ? atlasApiKey : provider === 'piapi' ? piapiApiKey : cometApiKey;
  const preference =
    provider === 'runware'
      ? runwareVideoModel
      : provider === 'atlas'
        ? atlasVideoModel
        : provider === 'piapi' ? piapiVideoModel : cometVideoModel;

  // Characters (spec, "Using characters in a scene"). Text to video and
  // Character references take a cast; a scene with one runs as a reference job
  // whatever the Mode says, because the views are reference images.
  const { characters: castCharacters, rerollable: rerollCharacters } = useCastableCharacters();
  const castPicks = useCastStore((state) => state.picks);
  const castPrompt = useDraftStore((state) => state.prompt);
  const castEnabled = (inputMode === 'text' || inputMode === 'reference') && castCharacters.length > 0;
  // Picks of characters since deleted, or of looks since removed, fall away
  // here rather than blocking every run with a message about something gone.
  const livePicks = useMemo<CastMember[]>(() => castPicks.flatMap((pick) => {
    const character = castCharacters.find((entry) => entry.id === pick.characterId);
    if (!character) return [];
    return [pick.lookId && character.looks.some((look) => look.id === pick.lookId) ? pick : { characterId: pick.characterId }];
  }), [castPicks, castCharacters]);
  const castMembers = useMemo(() => {
    if (!castEnabled) return [];
    const resolved = resolveCast(castPrompt, livePicks, castCharacters);
    return resolved.ok ? resolved.members : [];
  }, [castEnabled, castPrompt, livePicks, castCharacters]);
  const hasCast = castMembers.length > 0;
  const castNames = useMemo(() => castMembers.map((member) => member.character.name), [castMembers]);
  /** The mode the provider is asked for: `reference` whenever characters are in the scene. */
  const runMode: ProviderMode = hasCast ? 'reference' : inputMode;

  // Shot chaining (spec, Consistency engine (c)): a frame of an earlier shot,
  // already checked against every master, continues into this one with the cast.
  const chainFrame = useChainStore((state) => state.frame);
  const [opensOnFrame, setOpensOnFrame] = useState(true);
  const chainHost = inputMode === 'text' || inputMode === 'reference';
  useEffect(() => (chainHost ? useChainStore.getState().register() : undefined), [chainHost]);

  // Models that cannot take the current input mode are filtered out rather than
  // failing at the vendor — Runware's Wan 2.6 Flash, for one, is image-only.
  // With a cast in Text to video, the reference Models join the list: some
  // (Wan 3.0) only take references, and the cast is what they need.
  const models = useMemo(
    () => modelsFor(provider, 'video').filter((model) =>
      model.modes.includes(inputMode) || (hasCast && inputMode === 'text' && model.modes.includes('reference'))),
    [inputMode, provider, hasCast]
  );
  // Draws again when a dated sale opens or closes, so a tab left open across
  // the end of one stops showing the sale price without waiting for a press.
  useSaleClock();
  const castUsable = (model: ProviderModel) => !hasCast || referenceSupport(provider, model.id) !== null;
  // A saved Model that cannot take the cast is passed over, not overwritten:
  // remove the cast and it is selected again.
  const fallbackModel = models.find((model) => model.id === preference && castUsable(model)) ?? models.find(castUsable) ?? models[0];
  // Same object until the sale closes, so effects keyed on it do not re-run.
  const selectedModel = withModelSale(fallbackModel);
  const modelKey = `${provider}:${inputMode}:${selectedModel?.id ?? 'none'}`;
  const isEdit = inputMode === 'edit';
  const fields = useMemo(() => {
    const draftField = {key: 'draftPreview', label: 'Draft', type: 'boolean' as const, defaultValue: false, description: '480p preview. Finalize the one you like at 1080p.'};
    if (!isEdit || !selectedModel?.videoEdit) {
      // A mode can carry a tighter length ceiling than the model (HeyGen references: 15s).
      // Vidu Q4 Preview's reference run reads its own pixels for the same labels.
      const next = controlFieldsFor(selectedModel && { ...selectedModel, duration: modeDuration(selectedModel, runMode), sizes: modeSizes(selectedModel, runMode) });
      if (selectedModel?.draftPreview) next.push(draftField);
      return next;
    }
    const fields = controlFieldsFor({...selectedModel, duration: undefined, durations: undefined, sizes: selectedModel.videoEdit.sizes, aspectRatios: undefined, supportsAudio: false, qualities: undefined});
    if (selectedModel.videoEdit.aspectRatios?.length) {
      const required = selectedModel.videoEdit.requireAspectRatio === true;
      fields.push({
        key: 'aspectRatio', label: 'Target aspect ratio', type: 'select',
        defaultValue: required ? selectedModel.videoEdit.aspectRatios[0] : '',
        description: required
          ? 'This model always reframes. Pick the shape the clip should become.'
          : 'Letterboxes the source. Leave this on “Keep source frame” to send the clip unchanged.',
        options: [
          ...(required ? [] : [{ label: 'Keep source frame', value: '' }]),
          ...selectedModel.videoEdit.aspectRatios.map(value => ({ label: value, value })),
        ],
      });
    }
    if (selectedModel.videoEdit.draftRate) fields.push({key: 'draft', label: 'Draft mode', type: 'boolean', defaultValue: false, description: 'Faster, lower-quality preview at a lower price. Turn off for Standard quality.'});
    else if (selectedModel.videoEdit.draftPreview) fields.push(draftField);
    for (const control of selectedModel.videoEdit.controls ?? []) {
      if (control.surface === 'tray') continue;
      fields.push({
        key: control.key,
        label: control.label,
        type: control.kind,
        description: control.description,
        defaultValue: control.defaultValue,
        options: control.options ? [...control.options] : undefined,
        min: control.min,
        max: control.max,
      });
    }
    return fields;
  }, [selectedModel, isEdit, runMode]);
  const epoch = useAccountStore(state => state.epoch);
  const [selectedSource, setSelectedSource] = useState<SourceVideo | null>(null);
  const [anchorById, setAnchorById] = useState<Record<string, { choice: FrameAnchorChoice; timestamp: string }>>({});
  const [editDraft, setEditDraft] = useEditReferenceDraft(selectedModel?.id);
  const editSpec = isEdit ? selectedModel?.videoEdit?.references : undefined;
  const source = selectedSource?.epoch === epoch ? selectedSource : null;
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadKind, setUploadKind] = useState<'source' | 'video' | 'audio' | null>(null);
  const [clipVideos, setClipVideos] = useState<AttachedReferenceClip[]>([]);
  const [clipAudios, setClipAudios] = useState<AttachedReferenceClip[]>([]);
  const uploadedSource = useRef<{file: File; key: string; id: string} | null>(null);
  const uploadedClips = useRef<Map<File, { key: string; id: string }>>(new Map());
  const submitFlight = useRef(false);
  const clipEpoch = useRef(0);
  const clipScopeKey = `${modelKey}:${epoch}`;
  const [clipScope, setClipScope] = useState(clipScopeKey);
  if (clipScope !== clipScopeKey) {
    setClipScope(clipScopeKey);
    setClipVideos([]);
    setClipAudios([]);
  }
  // A ref write during render is rejected, and a passive effect can lose to the
  // probe's microtask. Layout runs before the browser delivers the next media
  // event, so an in-flight add sees the new epoch and does not write the old
  // clips back. The upload cache goes with them: those ids belonged to the
  // previous model.
  useLayoutEffect(() => {
    clipEpoch.current += 1;
    uploadedClips.current.clear();
  }, [clipScopeKey]);

  const prompt = useDraftStore((state) => state.prompt);
  const setPrompt = useDraftStore((state) => state.setPrompt);
  usePromptScope('video');
  const references = useDraftStore((state) => state.references);
  const { values: storedValues, update } = useModelControlValues(modelKey, fields, defaultValuesFor(fields));
  const seedancePreview = Boolean(isEdit ? selectedModel?.videoEdit?.draftPreview : selectedModel?.draftPreview);
  const draftSizeLabel = seedanceDraftSizeLabel(
    isEdit ? selectedModel?.videoEdit?.sizes : selectedModel?.sizes,
    typeof storedValues.size === 'string' ? storedValues.size : undefined,
  );
  // Read the 480p size while Draft is on. Writing it from an effect fought the
  // control's own render, and a stale 720p would be what the request sent.
  // Seedance remembers `draftPreview`. P-Video-Edit remembers `draft`. One key
  // turned the other model's cheaper mode on when the selection changed.
  const seedanceDraftOn = storedValues.draftPreview === true && seedancePreview;
  const values = seedanceDraftOn && draftSizeLabel
    ? { ...storedValues, size: draftSizeLabel }
    : storedValues;
  // LTX-2.3 Pro made to a soundtrack: the audio sets the length and is the
  // sound, and the vendor refuses `duration` and `settings.audio` beside it,
  // so neither control is drawn, priced or sent while one is attached.
  const audioDriven = !isEdit && drivesWithAudio(referenceClipsFor(selectedModel, inputMode), clipAudios.length);
  const shownFields = useMemo(() => {
    const visible = audioDriven ? fields.filter((field) => field.key !== 'duration' && field.key !== 'audio') : fields;
    if (!seedanceDraftOn) return visible;
    return visible.map((field) => {
      if (field.key !== 'size' || !field.options) return field;
      const options = field.options.filter((option) => isSeedanceDraftSize(String(option.value)));
      return options.length ? { ...field, options } : field;
    });
  }, [fields, seedanceDraftOn, audioDriven]);
  const relaxed = useRelaxedFilter({
    workspaceKey: 'provider-video',
    provider,
    modelId: selectedModel?.id ?? '',
    prompt,
    hasReferences: hasCast || references.length > 0 || Boolean(source) || clipVideos.length > 0 || clipAudios.length > 0,
  });

  const [modelSearch, setModelSearch] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [isDescribing, setIsDescribing] = useState(false);
  const [describeError, setDescribeError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const autoRetry = useAutoRetry();
  // Latest submit, so a queued retry re-runs the button's own path with the
  // prompt and settings on screen now, not the ones from the failed render.
  const submitRef = useRef<() => void>(() => {});
  const [isDownloading, setIsDownloading] = useState(false);
  const mountedRef = useMountedRef();
  const isFrames = inputMode === 'frames';
  const inputCapability = inputMode === 'text' ? undefined : selectedModel?.videoInputs?.[inputMode];
  const orderedFrames = isFrames && inputCapability?.orderedKeyframes === true;
  const isKeyframes = (inputMode === 'image' && inputCapability?.orderedKeyframes === true) || orderedFrames;
  const describeSources = useMemo(() => {
    // Text mode submits no media. A reference left in the draft from Image
    // mode would otherwise be described and then ignored by the run.
    if (inputMode === 'text') return [];
    const items: { file: File; label: string }[] = [];
    if (source) items.push({ file: source.file, label: 'Source video' });
    references.forEach((reference, index) => {
      items.push({
        file: reference.file,
        label: isKeyframes ? keyframeSlotLabel(index, references.length) : isFrames ? frameSlotLabel(index) : `Image ${index + 1}`,
      });
    });
    return items;
  }, [inputMode, source, references, isFrames, isKeyframes]);
  const isReference = inputMode === 'reference';
  const clipCapability = referenceClipsFor(selectedModel, inputMode);
  const clipSyntax = selectedModel?.videoInputs?.reference?.promptSyntax;
  const imageReferencesOnly = isReference || isEdit;
  // Reference arrays can be larger at the provider, but data-URI requests stay
  // practical at five views. The server still enforces the documented hard max.
  // Ordered frames (Kling 4) keep the catalog cap: first, up to eight middle, last.
  const maxInputImages = isEdit ? (selectedModel?.videoEdit?.maxImages ?? 0) : isFrames
    ? (orderedFrames ? (inputCapability?.maxImages ?? 2) : 2)
    : imageReferencesOnly
      ? (inputCapability?.clientMaxImages ?? Math.min(inputCapability?.maxImages ?? 5, 5))
      : (inputCapability?.maxImages ?? selectedModel?.maxInputImages ?? 1);
  // The person's own references follow the cast's images, and are named after them.
  const looseReferences = inputMode === 'reference' ? references.length : 0;
  const castSupportHere = hasCast && selectedModel ? referenceSupport(provider, selectedModel.id) : null;
  // The frame was checked against exactly the previous shot's characters. With
  // anyone added or removed since, it would go out unchecked against a master
  // (or showing someone no longer in the scene), so it is held back until the
  // scene has the same characters again.
  const chainCastMatches = Boolean(chainFrame) && sameCharacters(chainFrame?.cast ?? [], castMembers.map((member) => member.character.id));
  const chainTier: ChainTier | undefined = chainFrame && chainHost && castSupportHere && chainCastMatches
    ? (opensOnFrame && castSupportHere.combinesWithFrames ? 'first-frame' : 'reference')
    : undefined;
  const compiled = useMemo(
    () => hasCast && selectedModel
      ? compileScene({ provider, modelId: selectedModel.id, prompt, cast: livePicks, characters: castCharacters, looseReferences, ...(chainTier ? { chain: chainTier } : {}) })
      : null,
    [hasCast, selectedModel, provider, prompt, livePicks, castCharacters, looseReferences, chainTier]
  );
  const looseOffset = compiled?.ok ? compiled.looseReferenceOffset : 0;
  const referenceToken = (index: number) => clipToken(
    isEdit ? (selectedModel?.videoEdit?.plainReferences ? 'image-index' : selectedModel?.videoEdit?.promptSyntax ?? 'at-image-index') : inputCapability?.promptSyntax,
    'Image', index,
  );
  // Best-voted first; the search below filters this order.
  const votedModels = useVoteSortedModels(provider, models);
  const matchingModels = votedModels.filter((model) =>
    `${model.label} ${model.id}`.toLowerCase().includes(modelSearch.toLowerCase())
  );

  const allJobs = useProviderJobsStore((state) => state.jobs);
  const needsKey = cloudWorkspace.cloud ? !cloudWorkspace.connected : !apiKey.trim();
  const patchJob = useProviderJobsStore((state) => state.patchJob);
  const latestJob = allJobs.find(
    (job) =>
      job.provider === provider && job.inputMode === runMode
  );
  const resultUrl = latestJob?.state === 'success' ? latestJob.urls[0] : undefined;

  useReferenceLimit(maxInputImages);

  const updateValues = (key: string, value: string | number | boolean) => {
    const next = { ...values, [key]: value };
    if (key === 'draftPreview' && value === true) {
      const label = seedanceDraftSizeLabel(isEdit ? selectedModel?.videoEdit?.sizes : selectedModel?.sizes, typeof next.size === 'string' ? next.size : undefined);
      if (label) next.size = label;
    }
    // Remembered globally so the next model inherits whatever it can express.
    update(next, key === 'draftPreview' && next.size !== values.size ? { draftPreview: value, size: next.size } : { [key]: value });
  };

  // Adding a reference (or the first frame) snaps "Output size" to the entry
  // in this model's whitelist closest to that image's shape.
  const sizeCandidates = useMemo(() => {
    const sizes = selectedModel?.sizes ?? [];
    const usable = seedanceDraftOn ? sizes.filter((size) => isSeedanceDraftSize(size.label)) : sizes;
    return candidatesFromSizes(usable.length ? usable : sizes);
  }, [selectedModel, seedanceDraftOn]);
  /**
   * What this press will cost, at the settings on screen.
   *
   * The rate and the duration were both already here, and the reader was left
   * to multiply them — once per clip, without mixing up which tier they had
   * selected. Priced through the same resolver the spend ledger uses, so the
   * figure on the button and the figure in the ledger cannot disagree. A
   * requested output longer than the source is not what Atlas renders, so
   * both use the shorter of the two. A generated-length edit bills its
   * selected length, or the catalog default when the request omits one.
   * Null whenever the vendor never published a rate for this size, which
   * is a silence rather than a guess.
   */
  const pricedSize = typeof values.size === 'string' ? values.size : undefined;
  const requestedOutput = typeof values.outputDuration === 'number' && values.outputDuration > 0 ? values.outputDuration : undefined;
  const sourceSeconds = source?.durationSeconds;
  const generatedSeconds = isEdit ? generatedEditSeconds(selectedModel, requestedOutput) : undefined;
  const pricedSeconds = isEdit
    ? (generatedSeconds !== undefined
      ? generatedSeconds
      : requestedOutput !== undefined && sourceSeconds !== undefined
        ? Math.min(requestedOutput, sourceSeconds)
        : sourceSeconds ?? requestedOutput)
    : audioDriven
      // The audio's own length, rounded up: it is the clip's length.
      ? drivingAudioPricedSeconds(clipAudios[0]?.durationSeconds)
      : (typeof values.duration === 'number' ? values.duration : undefined);
  // The mode the request will name (the default when nothing valid is stored).
  const selectedQuality = isEdit ? undefined : resolveImageQuality(selectedModel, values.quality);
  const estimate = resolveCatalogRate(
    selectedModel,
    pricedSeconds,
    1,
    { inputMode: runMode, draft: values.draft === true || values.draftPreview === true, size: pricedSize, audio: !audioDriven && values.audio === true, ...(audioDriven ? { audioToVideo: true } : {}), ...(selectedQuality ? { quality: selectedQuality } : {}), inputImages: (compiled?.ok ? compiled.images.length + (compiled.chain ? 1 : 0) : 0) + (hasCast && inputMode === 'text' ? 0 : references.length) }
  );
  // Same clock as the button figure. Null after the sale, and for every other model.
  const editSaleNote = isEdit ? pVideoEditPromotionNote(selectedModel?.id) : null;

  useAutoAspect(isEdit ? undefined : references[0], sizeCandidates, (value) => {
    if (value !== values.size) updateValues('size', value);
  }, typeof values.size === 'string' ? values.size : undefined);

  const isPickerFull = references.length >= maxInputImages;
  useClaimSeedFrame(inputMode !== 'text' && !isReference && !isEdit, 1, inputMode);
  const { addFiles: addReferences, isReadingFrame, isDragging, isFetching, dropProps } = useReferenceIntake({
    referenceCount: references.length,
    maxImages: maxInputImages,
    accept: (file) =>
      imageReferencesOnly ? file.type.startsWith('image/') : file.type.startsWith('image/') || isVideoFile(file),
    unusableMessage: isReference
      ? 'Choose an image for this character reference.'
      : 'Choose an image, or a video to continue from its last frame.',
    tooManyMessage: isReference
      ? `Add up to ${maxInputImages} character views for this generation.`
      : `This model accepts up to ${maxInputImages} reference image${maxInputImages === 1 ? '' : 's'}.`,
    pasteEnabled: inputMode !== 'text',
    dropDisabled: isPickerFull,
    onError: setError,
  });

  const example = useExamplePrompt({
    featureId: inputMode === 'text' ? 'text-to-video' : 'image-to-video',
    apiKey: geminiApiKey,
    onStart: () => setError(null),
    onPrompt: setPrompt,
    onError: (message) => {
      setError(message);
      toast.error(message);
    },
  });

  // Ask flash-lite for a short evocative filename slug and pin it to the job, so
  // the download is named after the prompt rather than the provider's task ID.
  const attachSlug = async (jobId: string, jobPrompt: string) => {
    const slug = await requestPromptSlug(jobPrompt, geminiApiKey);
    if (slug) patchJob(jobId, { slug });
  };

  const pollJob = async (job: ProviderJob) => {
    const reportTerminal = (succeeded: boolean, error?: string) => {
      trackQueuedTerminal({
        engine: provider,
        route: job.modelId,
        model: findModel(provider, job.modelId)?.label ?? job.modelId,
        media: 'video',
        controlValues: job.controlValues,
        succeeded,
        error,
      });
    };
    try {
      const result = await followProviderVideo({
        startedAttempt: job.pollAttempt,
        delayMs: pollDelayMs,
        timeoutMessage: `${label} is taking longer than expected. Check your provider dashboard for this task.`,
        poll: () => getProviderVideoStatus({
          provider,
          apiKey,
          taskId: job.taskId as string,
          model: job.modelId,
          sourceVideo: job.sourceVideoId,
          ...(job.referenceVideoIds?.length ? { referenceVideos: job.referenceVideoIds } : {}),
          ...(job.referenceAudioIds?.length ? { referenceAudios: job.referenceAudioIds } : {}),
        }),
        onUpdate: (patch) => patchJob(job.id, patch),
        onSuccess: (task) => {
          reportTerminal(true);
          const current = useProviderJobsStore.getState().jobs.find((entry) => entry.id === job.id);
          recordFinishedJob(
            provider,
            {
              id: job.id,
              mediaType: 'video',
              prompt: job.prompt,
              slug: current?.slug,
              modelId: job.modelId,
              inputMode: job.inputMode,
              controlValues: job.controlValues,
              mimeType: 'video/mp4',
              ...(job.cast ? { cast: job.cast } : {}),
              ...(task.draftId ? { draftId: task.draftId } : {}),
            },
            task.urls[0]
          );
          captureProviderJob(provider, job, task);
          toast.success('Video ready');
          playGenerationChime();
        },
      });
      if (result.outcome === 'error') {
        reportTerminal(false, result.error);
        toast.error(result.error || `${label} could not finish this video.`);
      } else if (result.outcome === 'timeout') {
        reportTerminal(false, result.error);
      }
    } catch (cause) {
      const current = useProviderJobsStore.getState().jobs.find((entry) => entry.id === job.id);
      if (current?.state === 'success' && current.urls.length > 0) return;
      const message = cause instanceof Error ? cause.message : 'Polling failed.';
      reportTerminal(false, message);
      patchJob(job.id, { state: 'error', error: message });
    }
  };

  /**
   * "Reroll this shot" for a drifted result (spec, Consistency engine (e)).
   * The stored request goes again unchanged: the same compiled prompt, the
   * same settings and the same views in the same order. Nothing is
   * recompiled, because that could send different views than the shot had.
   */
  const rerollModel = (request: RerollRequest) => {
    const from = request.kind === 'browser' ? request.provider : request.request.provider;
    const modelId = request.kind === 'browser' ? request.modelId : request.request.modelId;
    return from === provider && modelId ? withModelSale(findModel(provider, modelId)) : undefined;
  };
  const rerollPrice = (request: RerollRequest): number | null => {
    const model = rerollModel(request);
    if (!model) return null;
    const stored = request.kind === 'browser' ? request.controlValues : request.request.values;
    const seconds = request.kind === 'browser' ? stored.duration : stored.durationSeconds;
    return resolveCatalogRate(model, typeof seconds === 'number' ? seconds : undefined, 1, {
      inputMode: (request.kind === 'browser' ? request.inputMode : request.request.inputMode) ?? 'reference',
      draft: stored.draft === true || stored.draftPreview === true,
      size: typeof stored.size === 'string' ? stored.size : undefined,
      audio: stored.audio === true,
      quality: resolveImageQuality(model, stored.quality),
      inputImages: request.kind === 'browser'
        ? request.cast.members.reduce((total, member) => total + member.viewIds.length, 0)
        : request.request.referenceIds.length,
    }).costUsd;
  };
  const rerollShot = async (request: RerollRequest) => {
    const model = rerollModel(request);
    if (!model) throw new Error(`This shot was made with a Model ${label} no longer offers here, so it cannot be rerolled as it was.`);
    if (submitFlight.current) throw new Error('A generation is starting. Try again in a moment.');
    const cast = request.kind === 'browser' ? request.cast : request.request.cast;
    const blocker = rerollBlocker(cast, rerollCharacters);
    if (blocker) throw new Error(blocker);
    const order = storedCastOrder(cast, rerollCharacters);
    const files = await castImageFiles(order, rerollCharacters);

    if (request.kind === 'cloud') {
      const stored = request.request;
      if (!cloudWorkspace.cloud) throw new Error('Sign in to reroll a shot saved to your account.');
      // The account keeps the cast's views, but not the person's own files.
      if (stored.referenceIds.length !== files.length || stored.sourceVideoId || stored.referenceVideoIds?.length || stored.referenceAudioIds?.length || stored.editReferencePlan) {
        throw new Error('This shot also used your own reference files, which are not kept for a reroll. Run it again from the workspace.');
      }
      const again = { modelId: stored.modelId, mediaType: stored.mediaType, inputMode: stored.inputMode, prompt: stored.prompt, values: stored.values, cast: stored.cast };
      await cloudWorkspace.submit(again, files, stored.cast.prompt || stored.prompt);
      toast.success('Reroll queued.');
      return;
    }

    if (!apiKey.trim()) {
      onOpenConnections(provider);
      throw new Error(`Connect your ${label} key in this browser to reroll this shot.`);
    }
    const stored = request.controlValues;
    const mode = (request.inputMode ?? 'reference') as ProviderMode;
    const ratio = submittedAspectRatio(model, stored);
    const rerollImages = (images: string[]) => submitProviderVideo({
      provider,
      apiKey,
      model: model.id,
      prompt: request.prompt,
      inputMode: mode,
      images,
      durationSeconds: typeof stored.duration === 'number' ? stored.duration : undefined,
      size: typeof stored.size === 'string' && stored.size ? stored.size : undefined,
      ...(stored.draft === true ? { draft: true } : {}),
      ...(model.supportsAudio ? { audio: stored.audio === true } : {}),
      ...(model.qualities ? { quality: resolveImageQuality(model, stored.quality) } : {}),
      ...(ratio ? { aspectRatio: ratio } : {}),
    });
    // Same views, same order; by cached id where the shot's Model takes ids.
    const support = mode === 'reference' ? referenceSupport(provider, model.id) : null;
    const taskId = support?.sendsById
      ? (await submitCastByMediaId({
        apiKey,
        characters: rerollCharacters,
        cast: order.map((image, index) => ({ characterId: image.characterId, viewId: image.viewId, file: files[index] })),
        loose: [],
        inlineCapacity: support.inlineCapacity,
        submit: rerollImages,
      })).result
      : await rerollImages(await Promise.all(files.map((file) => fileAsDataUrl(file, 'Could not read a character view.'))));
    const jobId = useProviderJobsStore.getState().startJob({
      provider,
      taskId,
      modelId: model.id,
      prompt: request.prompt,
      inputMode: mode,
      cast,
      controlValues: stored,
      state: 'queued',
      urls: [],
    });
    void attachSlug(jobId, cast.prompt || request.prompt);
    const started = useProviderJobsStore.getState().jobs.find((job) => job.id === jobId);
    if (started) void pollJob(started);
    trackGenerationSubmitted({ engine: provider, route: model.id, model: model.label, level: 'standard', media: 'video' });
    toast.success('Reroll queued.');
  };
  const rerollRef = useRef(rerollShot);
  const rerollPriceRef = useRef(rerollPrice);
  useEffect(() => {
    rerollRef.current = rerollShot;
    rerollPriceRef.current = rerollPrice;
  });
  // Registered once; the refs keep it reading this render's keys and characters.
  useEffect(() => useRerollStore.getState().register(
    (request) => rerollRef.current(request),
    (request) => rerollPriceRef.current(request),
  ), []);

  const filenameBase = latestJob
    ? downloadFilenameBase({
        prompt: latestJob.prompt,
        mediaType: 'video',
        slug: latestJob.slug,
        provider,
        modelId: latestJob.modelId,
      })
    : '';

  const downloadResult = async () => {
    if (!latestJob || !resultUrl) return;
    if (!isDownloadableMediaUrl(resultUrl)) {
      setError(`This ${label} result URL has expired and can no longer be downloaded.`);
      return;
    }

    setError(null);
    setIsDownloading(true);
    try {
      await downloadRemoteMedia({
        url: resultUrl,
        mediaType: 'video',
        filenameBase,
      });
    } finally {
      if (mountedRef.current) setIsDownloading(false);
    }
  };

  const submit = async () => {
    if (submitFlight.current) return;
    // Says why, as the fal and Kie workspaces already do. This was the only
    // submit guard here that could return without a word, and a press that
    // produces nothing at all reads as a broken button rather than a wait.
    if (cloudWorkspace.checking) {
      setError('Still checking your account. Try again in a moment.');
      return;
    }
    if (needsKey) {
      setError(`Connect your ${label} key before starting a generation.`);
      onOpenConnections(provider);
      return;
    }
    if (!selectedModel) {
      setError(`${label} has no model for this mode.`);
      return;
    }
    const promptMode = isEdit ? editPromptMode(selectedModel?.videoEdit?.references) : 'required';
    if (promptMode === 'required' && !prompt.trim()) {
      setError('Describe the clip you want before generating.');
      return;
    }
    const floor = inspectPrompt(prompt, relaxed.levelRef.current);
    if (floor.blocked && floor.message) {
      setError(floor.message);
      return;
    }
    if (selectedModel.maxPromptLength && prompt.trim().length > selectedModel.maxPromptLength) {
      setError(`Use at most ${selectedModel.maxPromptLength.toLocaleString()} characters for ${selectedModel.label}.`);
      return;
    }
    if (!isEdit && selectedModel.minPromptLength && prompt.trim().length < selectedModel.minPromptLength) {
      setError(`Use at least ${selectedModel.minPromptLength} characters for ${selectedModel.label}.`);
      return;
    }
    if (inputMode === 'image' && references.length === 0) {
      setError('Add the image this clip should start from.');
      return;
    }
    if (isEdit && !source) { setError('Choose a source video to edit.'); return; }
    if (isEdit && provider === 'atlas' && !cloudWorkspace.cloud) {
      setError('Atlas video edits need a background job, so the source clip has a hosted address.');
      return;
    }
    const editCapability = isEdit ? selectedModel.videoEdit : undefined;
    const anchorStills = editSpec && editCapability?.frameAnchors ? editDraft.images : references;
    const encodedAnchors = (() => {
      if (!editCapability?.frameAnchors || anchorStills.length === 0) return undefined;
      const tokens = anchorStills.map((reference) => {
        const pin = anchorById[reference.id];
        if (!pin || pin.choice === 'auto') return 'auto';
        if (pin.choice === 'timestamp') return `t:${pin.timestamp.trim()}`;
        return pin.choice;
      });
      return tokens.every((token) => token === 'auto') ? undefined : tokens.join(',');
    })();
    if (editCapability) {
      const lengthError = editPromptLengthError(editCapability, prompt.trim());
      if (lengthError) { setError(lengthError); return; }
      const pins = framePinsFor(encodedAnchors, anchorStills.length, editCapability);
      if (typeof pins === 'string') { setError(pins); return; }
      const timing = frameAnchorTimingError(pins, source?.durationSeconds);
      if (timing) { setError(timing); return; }
    }
    let packedPlan: EditReferencePlan | undefined;
    let packedFiles = inputMode === 'text' || editSpec ? [] : references.map((reference) => reference.file);
    let packedAudio: File | undefined;
    if (editSpec) {
      const packed = packEditReferences(editDraft, editSpec);
      if (!packed.ok) { setError(packed.error); return; }
      if (packed.packed.files.length > CLOUD_EDIT_REFERENCE_CAP) {
        setError(`A background job can attach ${CLOUD_EDIT_REFERENCE_CAP} reference images.`);
        return;
      }
      packedPlan = packed.packed.plan;
      packedFiles = packed.packed.files;
      packedAudio = packed.packed.audio;
    }
    const imageTokenError = isEdit && selectedModel.videoEdit ? editPromptImageTokenError(selectedModel.videoEdit, prompt) : undefined;
    if (imageTokenError) { setError(imageTokenError); return; }
    // The scene compiled for this Model, from what is on screen now. A block
    // (too many characters, a prompt too long once the cast lines are added)
    // stops the press with its reason.
    const scene = hasCast
      ? compileScene({ provider, modelId: selectedModel.id, prompt, cast: livePicks, characters: castCharacters, looseReferences, ...(chainTier ? { chain: chainTier } : {}) })
      : null;
    if (scene && !scene.ok) {
      setError(scene.block.message);
      return;
    }
    // The checked frame and what the result remembers about it.
    const chained = scene?.chain && chainFrame ? { file: chainFrame.file, tier: scene.chain.tier } : null;
    const resultCast: ResultCast | undefined = scene?.cast
      ? { ...scene.cast, ...(chained && chainFrame ? { chain: { tier: chained.tier, from: chainFrame.from, ...(chainFrame.fromJobId ? { fromJobId: chainFrame.fromJobId } : {}) } } : {}) }
      : undefined;
    if (isReference && references.length === 0 && !scene) {
      const clipsStandIn = clipVideos.length > 0 || (clipAudios.length > 0 && Boolean(clipCapability && !clipCapability.audioRequiresVisual));
      if (!clipsStandIn) {
        setError(clipCapability ? 'Add a character view, a reference video, or reference audio.' : 'Add at least one character view.');
        return;
      }
    }
    if (clipCapability) {
      const clipSet = referenceClipSetError(clipCapability, {
        // The cast's views travel as reference images too, so they count
        // against a total like FLUX 3.1 Video's eight.
        images: (scene?.ok ? scene.images.length + (scene.chain?.tier === 'reference' ? 1 : 0) : 0) + (inputMode === 'text' ? 0 : references.length),
        videos: clipVideos.length,
        audios: clipAudios.length,
      });
      if (clipSet) {
        setError(clipSet);
        return;
      }
      // Checked when the file was attached against the size then; the size
      // may have changed since (LTX-2.3 Pro: 20 s at 1080p, 10 s at 4K).
      const soundtrack = audioDriven ? drivingAudioLengthError(clipCapability, typeof values.size === 'string' ? values.size : selectedModel.sizes?.[0]?.label, clipAudios[0].durationSeconds) : null;
      if (soundtrack) {
        setError(soundtrack);
        return;
      }
    }
    if ((clipVideos.length > 0 || clipAudios.length > 0) && provider === 'atlas' && !cloudWorkspace.cloud) {
      setError('Atlas reference video and audio need a background job, so the files have a hosted address.');
      return;
    }
    if (isFrames && references.length < 2) {
      setError('Add both frames — the first, then the last.');
      return;
    }

    setError(null);
    setIsSubmitting(true);
    submitFlight.current = true;
    const referenceVideos: string[] = [];
    const referenceAudios: string[] = [];
    let taskStarted = false;
    const listedEditRatio = typeof values.aspectRatio === 'string' && selectedModel?.videoEdit?.aspectRatios?.includes(values.aspectRatio) ? values.aspectRatio : undefined;
    const aspectRatio = isEdit ? listedEditRatio : submittedAspectRatio(selectedModel, values);
    try {
      if (isEdit && source && selectedModel.videoEdit) validateEditSource(source, selectedModel.videoEdit);
      // Cast images first, then the person's own references (the compiler numbered them that way).
      const castFiles = scene ? await castImageFiles(scene.images, castCharacters) : [];
      const sentPrompt = scene ? scene.prompt.trim() : prompt.trim();
      const looseFiles = inputMode === 'text' ? [] : references.map((reference) => reference.file);
      if (cloudWorkspace.cloud) {
        const submittedSize = typeof values.size === 'string' ? values.size : undefined;
        const libraryPrompt = prompt.trim() || (promptMode === 'absent' ? selectedModel.label : '');
        // The provider gets the compiled prompt; the library keeps what was typed.
        const requestPrompt = scene ? sentPrompt : libraryPrompt;
        const editControls = Object.fromEntries((selectedModel.videoEdit?.controls ?? []).flatMap((control) => {
          const value = values[control.key];
          return value === undefined || value === '' ? [] : [[control.key, value]];
        }));
        const audios = [...(clipCapability ? clipAudios.map((clip) => clip.file) : []), ...(packedAudio ? [packedAudio] : [])];
        await cloudWorkspace.submit({modelId:selectedModel.id, mediaType:'video', inputMode: runMode, prompt:requestPrompt, ...(resultCast ? { cast: resultCast } : {}), ...(packedPlan ? { editReferencePlan: packedPlan } : {}), values:{
          ...(!isEdit && !audioDriven && typeof values.duration === 'number' ? {durationSeconds:values.duration} : {}),
          ...((!isEdit || selectedModel.videoEdit?.sizes.length) && submittedSize ? {size:submittedSize} : {}),
          ...(isEdit && selectedModel.videoEdit?.draftRate ? {draft:values.draft === true} : {}),
          ...(seedanceDraftOn ? {draft: true} : {}),
          ...(isEdit && source?.durationSeconds && (selectedModel.videoEdit?.draftPreview || selectedModel.videoEdit?.measureForPrice || selectedModel.videoEdit?.rate?.per === 'second') ? {sourceDurationSeconds: source.durationSeconds} : {}),
          ...(encodedAnchors ? { frameAnchors: encodedAnchors } : {}),
          ...(!isEdit && !audioDriven && selectedModel?.supportsAudio ? {audio:values.audio === true} : {}),
          ...(selectedQuality ? { quality: selectedQuality } : {}),
          ...(aspectRatio ? { aspectRatio } : {}),
          ...editControls,
          ...relaxed.attach(),
        }}, editSpec ? packedFiles : [...castFiles, ...(chained ? [chained.file] : []), ...looseFiles], libraryPrompt, isEdit ? source?.file : undefined, (clipCapability || packedAudio) ? { videos: clipVideos.map((clip) => clip.file), audios } : undefined);
        // The frame belonged to this shot; the next one continues from whatever is chosen next.
        if (chained) useChainStore.getState().clear();
        autoRetry.reset();
        return;
      }
      const liveApiKey = () => {
        const state = useAppStore.getState();
        return provider === 'runware' ? state.runwareApiKey : provider === 'atlas' ? state.atlasApiKey : provider === 'piapi' ? state.piapiApiKey : state.cometApiKey;
      };
      let sourceVideo: string | undefined;
      if (isEdit && source) {
        if (provider === 'comet' && isRunwayEditProtocol(selectedModel.videoEdit)) {
          // Length before any bytes are read. Encoding a 100 MB clip and then
          // rejecting the data URI freezes the tab for a check the size already answers.
          if (alephDataUriLength(source.file.size, source.file.type) > ALEPH_DATA_URI_MAX) {
            throw new Error('This clip is too large for a browser Aleph 2 edit. The provider accepts a data URI of at most 5 MB. Sign in and run it as a background job where the file has an https address, or use a smaller clip.');
          }
          sourceVideo = await fileAsDataUrl(source.file, 'Could not read that video.');
          if (!isAlephVideoUri(sourceVideo)) throw new Error('This clip is too large for a browser Aleph 2 edit. The provider accepts a data URI of at most 5 MB. Sign in and run it as a background job where the file has an https address, or use a smaller clip.');
        } else {
          if (uploadedSource.current?.file !== source.file || uploadedSource.current.key !== apiKey) {
            setUploadKind('source');
            setUploadProgress(0);
            const id = await uploadRunwareVideo(source.file, apiKey, setUploadProgress);
            uploadedSource.current = {file: source.file, key: apiKey, id};
          }
          sourceVideo = uploadedSource.current.id;
          setUploadProgress(null);
        }
        if (!mountedRef.current || useAccountStore.getState().epoch !== epoch) throw new Error('Your session changed. Review the edit before submitting.');
      }
      const uploadClip = async (file: File, kind: 'video' | 'audio') => {
        const cached = uploadedClips.current.get(file);
        if (cached?.key === apiKey) return cached.id;
        setUploadKind(kind);
        setUploadProgress(0);
        const id = await uploadRunwareMedia(fileWithReferenceClipType(file, kind), apiKey, setUploadProgress);
        uploadedClips.current.set(file, { key: apiKey, id });
        return id;
      };
      for (const clip of clipVideos) referenceVideos.push(await uploadClip(clip.file, 'video'));
      for (const clip of clipAudios) referenceAudios.push(await uploadClip(clip.file, 'audio'));
      if (referenceVideos.length > 0 || referenceAudios.length > 0) {
        setUploadProgress(null);
        if (!mountedRef.current || useAccountStore.getState().epoch !== epoch || liveApiKey() !== apiKey) throw new Error('Your session changed. Review the generation before submitting.');
      }
      // A Runware scene whose Model takes stored-media ids sends its cast by id
      // (the provider media cache), which is what let it compile past five images.
      const castById = Boolean(scene?.ok && scene.sendsById && scene.images.length > 0 && provider === 'runware' && !editSpec);
      // Tier 1 sends the frame as the next reference after the cast; tier 2 as the first frame.
      const chainReference = chained?.tier === 'reference' ? [chained.file] : [];
      const imageFiles = editSpec ? packedFiles : castById ? [...chainReference, ...looseFiles] : [...castFiles, ...chainReference, ...looseFiles];
      const images = provider === 'piapi' && runMode === 'text' ? [] : await Promise.all(imageFiles.map((file) => fileAsDataUrl(file, 'Could not read that image.')));
      const firstFrame = chained?.tier === 'first-frame' ? await fileAsDataUrl(chained.file, 'Could not read the frame this shot continues from.') : undefined;
      if (isEdit && (!mountedRef.current || useAccountStore.getState().epoch !== epoch || liveApiKey() !== apiKey)) throw new Error('Your session changed. Review the edit before submitting.');
      const submittedPrompt = sentPrompt;
      const submitImages = (sent: string[]) => {
        if (castById && (!mountedRef.current || useAccountStore.getState().epoch !== epoch || liveApiKey() !== apiKey)) {
          throw new Error('Your session changed. Review the generation before submitting.');
        }
        return submitProviderVideo({
          provider,
          apiKey,
          model: selectedModel.id,
          prompt: submittedPrompt,
          inputMode: runMode,
          images: sent,
          ...(firstFrame ? { firstFrame } : {}),
          sourceVideo,
          ...(referenceVideos.length > 0 ? { referenceVideos } : {}),
          ...(referenceAudios.length > 0 ? { referenceAudios } : {}),
          durationSeconds: isEdit || audioDriven ? undefined : typeof values.duration === 'number' ? values.duration : undefined,
          size: ((!isEdit || selectedModel.videoEdit?.sizes.length) && typeof values.size === 'string' ? values.size : undefined) || undefined,
          ...(isEdit && selectedModel.videoEdit?.draftRate ? {draft:values.draft === true} : {}),
          ...(seedanceDraftOn ? {draft: true} : {}),
          ...(encodedAnchors ? { frameAnchors: encodedAnchors } : {}),
          ...(editHasControl(selectedModel.videoEdit, 'keepOriginalSound') ? { keepOriginalSound: values.keepOriginalSound !== false } : {}),
          ...(isEdit && source?.durationSeconds && (selectedModel.videoEdit?.measureForPrice || selectedModel.videoEdit?.draftPreview || selectedModel.videoEdit?.rate?.per === 'second') ? { sourceDurationSeconds: source.durationSeconds } : {}),
          ...(!isEdit && !audioDriven && selectedModel?.supportsAudio ? {audio:values.audio === true} : {}),
          ...(selectedQuality ? { quality: selectedQuality } : {}),
          ...(aspectRatio ? { aspectRatio } : {}),
          ...relaxed.attach(),
        });
      };
      const taskId = castById && scene?.ok
        ? (await submitCastByMediaId({
          apiKey,
          characters: castCharacters,
          cast: scene.images.map((image, index) => ({ characterId: image.characterId, viewId: image.viewId, file: castFiles[index] })),
          loose: images,
          inlineCapacity: scene.inlineCapacity,
          extraInline: firstFrame ? 1 : 0,
          submit: submitImages,
        })).result
        : await submitImages(images);
      usePromptLibraryStore.getState().remember(prompt.trim());
      taskStarted = true;
      uploadedClips.current.clear();
      const jobId = useProviderJobsStore.getState().startJob({
        provider,
        taskId,
        modelId: selectedModel.id,
        ...(sourceVideo ? {sourceVideoId: sourceVideo} : {}),
        ...(referenceVideos.length > 0 ? { referenceVideoIds: referenceVideos } : {}),
        ...(referenceAudios.length > 0 ? { referenceAudioIds: referenceAudios } : {}),
        prompt: submittedPrompt,
        inputMode: runMode,
        ...(resultCast ? { cast: resultCast } : {}),
        controlValues: {
          ...values,
          ...relaxed.attach(),
          ...(seedanceDraftOn ? { draft: true } : {}),
          ...(isEdit && source?.durationSeconds ? { sourceDurationSeconds: source.durationSeconds } : {}),
          ...(encodedAnchors ? { frameAnchors: encodedAnchors } : {}),
        },
        state: 'queued',
        urls: [],
      });
      if (isEdit) uploadedSource.current = null;
      if (chained) useChainStore.getState().clear();
      // Runs alongside the generation so the name is ready before the result is.
      void attachSlug(jobId, prompt.trim());
      const started = useProviderJobsStore.getState().jobs.find((job) => job.id === jobId);
      if (started) void pollJob(started);
      autoRetry.reset();
      trackGenerationSubmitted({ engine: provider, route: selectedModel.id, model: selectedModel.label, level: relaxed.levelRef.current, media: 'video' });
      toast.success('Task queued.');
    } catch (submissionError) {
      if (!taskStarted && provider === 'runware' && (referenceVideos.length > 0 || referenceAudios.length > 0)) {
        const videos = referenceVideos;
        const audios = referenceAudios;
        uploadedClips.current.clear();
        void releaseRunwareMedia({ apiKey, referenceVideos: videos, referenceAudios: audios }).catch(() => {});
      }
      const message =
        submissionError instanceof Error
          ? submissionError.message
          : `${label} could not start this task.`;
      trackGenerationResult({ engine: provider, route: selectedModel?.id ?? provider, model: selectedModel?.label ?? provider, level: relaxed.levelRef.current, outcome: classifyFailure(message).kind, media: 'video' });
      setError(message);
      // Sent again only when the request never reached a decision — a bad key or
      // an empty balance would fail identically five more times, and the retry
      // would only bury the sentence explaining why.
      const retrying = !isEdit && !cloudWorkspace.cloud && isRetryableFailure(submissionError) && autoRetry.schedule(() => submitRef.current());
      toast.error(retrying ? `${message} Retrying in ${AUTO_RETRY_DELAY_SECONDS}s.` : message);
    } finally {
      submitFlight.current = false;
      if (mountedRef.current) { setIsSubmitting(false); setUploadProgress(null); }
    }
  };

  useEffect(() => {
    submitRef.current = () => void submit();
  });

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-3.5 sm:space-y-4">
      <WorkspaceHeader
        provider={provider}
        label={label}
        title={
          isEdit
            ? 'Edit video'
            : isFrames
              ? 'First & last frame to video'
              : isReference
                ? 'Character references'
                : `${inputMode === 'text' ? 'Text' : 'Image'} to video`
        }
        needsKey={needsKey}
        onBack={onBack}
        onOpenConnections={onOpenConnections}
      />

      <ConnectionGate
        storage={cloudWorkspace.cloud ? 'account' : 'browser'}
        provider={provider}
        label={label}
        needsKey={needsKey}
        onConnect={() => onOpenConnections(provider)}
      >
      <GenerationWorkspaceLayout
        setup={
          <>
          <ModelPickerCard searchLabel="Search compatible models" search={modelSearch} onSearch={setModelSearch}>
            <ModelListbox
              label="Model"
              accent="video"
              columns={PROVIDER_VIDEO_COLUMNS}
              rows={hideRetiredModels(matchingModels.length > 0 ? matchingModels : votedModels, selectedModel?.id).map((model) => ({
                id: model.id,
                label: model.label,
                deprecated: model.deprecated,
                retiring: retirementBadge(model, model.retirement?.replacedBy ? findModel(provider, model.retirement.replacedBy)?.label : undefined),
                cells: providerVideoSpecs(withModelSale(model), model.modes.includes(inputMode) ? inputMode : runMode),
                // The tag says which Models take characters, once there are characters to take.
                characters: castCharacters.length > 0 && referenceSupport(provider, model.id) !== null,
                disabledReason: castDisabledReason(provider, model.id, castNames),
              }))}
              value={selectedModel?.id}
              onChange={(id) => {
                setError(null);
                setProviderModel(provider, 'video', id);
              }}
            />
            {selectedModel && (
              <ModelNote label={selectedModel.label}>
                {isEdit ? <>{selectedModel.videoEdit?.note ?? 'Edit the source clip with optional reference images. Duration and aspect ratio follow the source; changes are guided by your prompt.'}{editSaleNote ? ` ${editSaleNote}` : ''}</> : selectedModel.note ??
                  `Billed to your ${label} account at ${selectedModel.price && selectedModel.price !== 'metered' ? selectedModel.price : 'the vendor’s rates'}.`}
              </ModelNote>
            )}
          </ModelPickerCard>

          {isEdit && <VideoSourceInput capability={selectedModel!.videoEdit!} source={source} onChange={setSelectedSource} disabled={isSubmitting}
            youtube={cloudWorkspace.cloud ? {provider, modelId: selectedModel!.id, modelLabel: selectedModel!.label} : undefined} />}
          {editSpec && (
            <EditReferenceTray
              key={selectedModel?.id}
              spec={editSpec}
              draft={editDraft}
              onChange={setEditDraft}
              disabled={isSubmitting}
              fileCap={Math.min(CLOUD_EDIT_REFERENCE_CAP, editSpec.keyframes?.max ?? CLOUD_EDIT_REFERENCE_CAP)}
              promptSyntax={selectedModel?.videoEdit?.promptSyntax ?? (selectedModel?.videoEdit?.plainReferences ? 'image-index' : undefined)}
              frameAnchorLimits={selectedModel?.videoEdit?.frameAnchors?.timestamp}
              anchors={anchorById}
              onAnchorChange={(id, next) => setAnchorById((current) => ({ ...current, [id]: next }))}
            />
          )}
          {isEdit && maxInputImages === 0 && !editSpec && (
            <WorkspaceCard
              title="Character images"
              description={`${selectedModel?.label} cannot take character or reference images. Describe the new look in the prompt. To swap in a character from a photo, use Seedance 2.5 on Runware or Kling O1 or O3 on fal.`}
            />
          )}
          {inputMode !== 'text' && maxInputImages > 0 && !editSpec && (
            <WorkspaceCard
              title={isEdit ? 'Replacement images (optional)' : isFrames
                ? (orderedFrames ? 'First, middle, and last frames' : 'First and last frame')
                : isKeyframes ? 'Keyframes in order' : isReference
                  ? 'Add character views'
                  : `Reference image${maxInputImages === 1 ? '' : 's'}`}
              description={isEdit ? `Add up to ${maxInputImages} character, product, or setting images to guide the edit. Address images as ${referenceToken(0)}, ${referenceToken(1)}, and so on.` : isFrames
                ? (orderedFrames
                  ? 'Add the opening frame first and the closing frame last, with up to eight middle frames between them. Two images are the first and the last.'
                  : 'Two images, in order: the frame the clip opens on, then the one it ends on. The model builds the motion between them.')
                : isKeyframes
                  ? 'Add the opening frame first and the closing frame last, with up to eight middle frames between them. One image supplies only the opening frame.'
                  : isReference
                  ? `Add up to ${maxInputImages} front, three-quarter, or profile views. Their order becomes ${referenceToken(0)}, ${referenceToken(1)}, and so on in your prompt.`
                  : `Upload up to ${maxInputImages}; files are forwarded to ${label} only for this task. Pick a saved clip and its last frame is used.`}
            >
              {!isPickerFull && (
                <ReferencePicker
                  accept={imageReferencesOnly ? 'image/*' : 'image/*,video/*'}
                  multiple={maxInputImages > 1}
                  accent="purple"
                  idleLabel={imageReferencesOnly ? 'Drop, upload, or paste reference images' : 'Drop, upload, or paste an image or video'}
                  referenceCount={references.length}
                  referenceLimit={maxInputImages}
                  intake={{ addFiles: addReferences, isReadingFrame, isFetching, isDragging, dropProps }}
                />
              )}
              <ReferenceStack
                layout="grid"
                replaceLimit={maxInputImages}
                captionClassName="text-[0.65rem] font-medium text-[var(--neon-purple)]"
                items={references.map((reference, index) => ({
                  id: reference.id,
                  src: reference.previewUrl,
                  caption: isKeyframes ? keyframeSlotLabel(index, references.length) : isFrames ? frameSlotLabel(index) : isEdit ? referenceToken(index) : isReference ? referenceToken(index + looseOffset) : undefined,
                  alt: isKeyframes
                    ? keyframeSlotLabel(index, references.length)
                    : isFrames
                    ? frameSlotLabel(index)
                    : isReference
                      ? `Image ${index + 1} character reference`
                      : `Reference ${index + 1}`,
                  removeLabel: isKeyframes
                    ? `Remove ${keyframeSlotLabel(index, references.length).toLowerCase()}`
                    : isFrames
                    ? `Remove ${frameSlotLabel(index).toLowerCase()}`
                    : isReference
                      ? `Remove Image ${index + 1}`
                      : `Remove reference ${index + 1}`,
                  sourceLabel: reference.sourceLabel,
                }))}
                onRemove={removeReferenceAt}
              />
              {isFrames && references.length === 2 && <SwapFramesButton />}
            </WorkspaceCard>
          )}

          {clipCapability && (
            <ReferenceClipTray
              key={clipScopeKey}
              epoch={clipEpoch}
              capability={clipCapability}
              syntax={clipSyntax}
              videos={clipVideos}
              audios={clipAudios}
              onVideos={setClipVideos}
              onAudios={setClipAudios}
              disabled={isSubmitting}
              hostedOnly={provider === 'atlas' && !cloudWorkspace.cloud}
            />
          )}

          {(fields.length > 0 || relaxed.offered) && (
            <ModelControlsCard
              description={isEdit
                ? selectedModel?.videoEdit?.requireAspectRatio
                  ? 'Pick the output shape. Duration matches the source video.'
                  : editHasControl(selectedModel?.videoEdit, 'outputDuration')
                    ? 'Choose the output duration; aspect ratio follows the source video.'
                    : 'Duration and aspect ratio match the source video.'
                : audioDriven
                  ? `The audio track sets the length and the sound. Only the sizes ${selectedModel?.label} publishes are offered.`
                  : `Only the lengths and sizes ${selectedModel?.label} publishes are offered.`}
              namespace={`provider-${modelKey}`}
              fields={shownFields}
              values={values}
              onChange={updateValues}
              relaxed={relaxed}
            >
              <AspectMismatchNote reference={isEdit ? undefined : references[0]} candidates={sizeCandidates} current={values.size} />
            </ModelControlsCard>
          )}
          </>
        }
        prompt={
          <PromptPanel hasPrompt={prompt.trim().length > 0}>
            <PromptHeader htmlFor="provider-video-prompt">
              {isEdit && (
                <select
                  aria-label="Prompt template"
                  className="min-h-0 rounded-lg py-1.5 pl-2.5 text-xs"
                  value=""
                  onChange={(event) => {
                    const text = editPromptShortcuts(selectedModel?.videoEdit).find(([label]) => label === event.target.value)?.[1];
                    if (text) setPrompt(text);
                  }}
                >
                  <option value="" disabled>Templates</option>
                  {editPromptShortcuts(selectedModel?.videoEdit).map(([label]) => <option key={label} value={label}>{label}</option>)}
                </select>
              )}
              <SavedPromptsButton />
              <DescribeSourceButton
                sources={describeSources}
                apiKey={geminiApiKey}
                prompt={prompt}
                disabled={example.generating}
                onPrompt={(next) => {
                  setDescribeError(null);
                  setPrompt(next);
                }}
                onError={(message) => {
                  setDescribeError(message);
                  toast.error(message);
                }}
                onNotice={(message) => {
                  toast.message(message);
                }}
                onBusyChange={(busy) => {
                  setIsDescribing(busy);
                  if (busy) setDescribeError(null);
                }}
              />
              {!isEdit && (
                <GenExampleButton
                  busy={example.generating}
                  disabled={isDescribing}
                  onClick={() => void example.generate()}
                />
              )}
            </PromptHeader>
            {describeError && (
              <p role="alert" className="text-xs text-red-300">{describeError}</p>
            )}
            {castEnabled && (
              <CastStrip
                characters={castCharacters}
                members={castMembers}
                compiled={compiled}
                disabled={isSubmitting}
                onAdd={(id) => useCastStore.getState().add(id)}
                onRemove={(id) => {
                  const member = castMembers.find((entry) => entry.character.id === id);
                  useCastStore.getState().remove(id);
                  // A typed handle would bring the character straight back, so it goes too.
                  if (member) setPrompt(removeMention(prompt, member.character.handle, member.character.name));
                }}
                onLook={(id, lookId) => useCastStore.getState().setLook(id, lookId)}
              />
            )}
            {chainHost && chainFrame && (
              <ChainChip
                frame={chainFrame}
                compiled={compiled?.ok ? compiled.chain : undefined}
                hasCast={hasCast}
                castMatches={chainCastMatches}
                combinesWithFrames={castSupportHere?.combinesWithFrames === true}
                opensOnFrame={opensOnFrame}
                onOpensOnFrame={setOpensOnFrame}
                onRemove={() => useChainStore.getState().clear()}
                disabled={isSubmitting}
              />
            )}
            <MentionPrompt
              id="provider-video-prompt"
              characters={castEnabled ? castCharacters : []}
              value={prompt}
              onValue={setPrompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={isEdit ? (selectedModel?.videoEdit?.namesSource ? `Describe what to change in ${clipToken(selectedModel.videoEdit.promptSyntax ?? 'at-image-index', 'Video', 0)} and what to keep…` : 'Describe what to change in the source video and what to keep…') : clipCapability?.voicesForImages ? `Describe the scene. Name each reference as ${clipToken(clipSyntax, 'Image', 0)} followed by a space; voice clip 1 speaks for ${clipToken(clipSyntax, 'Image', 0)}.` : clipCapability && !clipCapability.drivingAudio ? `Describe the motion. Address clips as ${clipToken(clipSyntax, 'Video', 0)} and ${clipToken(clipSyntax, 'Audio', 0)}.` : "Describe the motion, camera, mood, and scene…"}
            />
          </PromptPanel>
        }
        actions={
          <GenerateActions
            workspace={cloudWorkspace}
            mediaType="video"
            label={isEdit ? 'Generate edit' : 'Generate video'}
            needsKey={needsKey}
            cost={estimate.costUsd !== null && <span className="font-normal opacity-80">{` · ~$${estimate.costUsd.toFixed(2)}`}</span>}
            busy={isSubmitting}
            busyLabel={uploadProgress !== null ? `Uploading ${uploadKind === 'audio' ? 'reference audio' : uploadKind === 'video' ? 'reference video' : 'source'}… ${uploadProgress}%` : 'Starting…'}
            onSubmit={() => void submit()}
            error={error}
            refusal={{
              providerLabel: label,
              modelLabel: selectedModel?.label ?? provider,
              route: { provider, modelId: selectedModel?.id ?? '' },
              hasReferences: hasCast || references.length > 0 || Boolean(source) || clipVideos.length > 0 || clipAudios.length > 0,
            }}
            relaxed={relaxed}
            autoRetry={autoRetry}
          />
        }
        results={<>
          {cloudWorkspace.cloud ? <CloudJobPanel provider={provider} mediaType="video" inputMode={runMode} onContinueFromFrame={onContinueFromFrame} /> :
          <ResultPanel
            modelLabel={latestJob ? findModel(latestJob.provider, latestJob.modelId)?.label ?? latestJob.modelId : undefined}
            status={latestJob && {
              tone: latestJob.state === 'error' ? 'danger' : latestJob.state === 'success' ? 'success' : 'warning',
              label: latestJob.state === 'queued'
                ? 'Queued'
                : latestJob.state === 'running'
                  ? 'Generating'
                  : latestJob.state === 'success'
                    ? `Done${latestJob.cost !== undefined ? ` · $${latestJob.cost.toFixed(3)}` : ''}`
                    : 'Failed',
              startedAt: latestJob.createdAt,
              finishedAt: isTerminal(latestJob.state) ? latestJob.updatedAt : undefined,
            }}
          >
          <VideoResultStage
            resultUrl={resultUrl}
            accent="purple"
            working={
              latestJob && !isTerminal(latestJob.state)
                ? { label: `${label} is working on your video.`, startedAt: latestJob.createdAt, progress: latestJob.progress }
                : undefined
            }
            error={
              latestJob?.state === 'error' ? (
                <>
                  {latestJob.error || `${label} could not complete this task. It was not resubmitted.`}
                  {latestJob.taskId && <span className="mt-2 block break-all font-mono text-xs">Provider task: {latestJob.taskId}</span>}
                </>
              ) : undefined
            }
          />
          {resultUrl && latestJob && (
            <FinishedVideoActions
              url={resultUrl}
              filenameBase={filenameBase}
              extension={extensionForMedia('video')}
              busy={isDownloading}
              onDownload={() => void downloadResult()}
              onContinueFromFrame={onContinueFromFrame}
              rating={browserJobTarget(provider, latestJob.id)}
            >
            {latestJob.draftId && (
              <FinalizeDraftButton
                inputMode={latestJob.inputMode}
                durationSeconds={seedanceDraftSeconds(latestJob.controlValues)}
                busy={isSubmitting}
                onApprove={async () => {
                  const seconds = seedanceDraftSeconds(latestJob.controlValues);
                  if (!latestJob.draftId || seconds === undefined) throw new Error('This draft has no saved length, so it cannot be priced.');
                  setIsSubmitting(true);
                  try {
                    await runGuestFinalize({
                      apiKey, modelId: latestJob.modelId, prompt: latestJob.prompt, inputMode: latestJob.inputMode,
                      draftId: latestJob.draftId, durationSeconds: seconds,
                    });
                    toast.success('1080p video ready.');
                  } finally {
                    if (mountedRef.current) setIsSubmitting(false);
                  }
                }}
              />
            )}
            </FinishedVideoActions>
          )}
          </ResultPanel>}
          </>
        }
      />
      </ConnectionGate>
    </div>
  );
}
