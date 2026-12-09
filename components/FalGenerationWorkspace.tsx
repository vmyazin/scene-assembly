// components/FalGenerationWorkspace.tsx
'use client';

import { useCloudWorkspace } from '@/lib/account/useCloudWorkspace';
import CloudJobPanel from '@/components/account/CloudJobPanel';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Video } from 'lucide-react';

import PromptPanel from '@/components/PromptPanel';
import SavedPromptsButton from '@/components/SavedPromptsButton';
import AspectMismatchNote from '@/components/AspectMismatchNote';
import GenerationWorkspaceLayout from '@/components/GenerationWorkspaceLayout';
import GenerateActions from '@/components/GenerateActions';
import ResultPanel from '@/components/ResultPanel';
import { ModelControlsCard, WorkspaceCard } from '@/components/WorkspaceCard';
import ConnectionGate from '@/components/ConnectionGate';
import { trackGenerationResult, trackGenerationSubmitted } from '@/lib/analytics/generation-result';
import { classifyFailure } from '@/lib/moderation/classify';
import { inspectPrompt } from '@/lib/moderation/floors';
import { useRelaxedFilter } from '@/lib/moderation/use-relaxed-filter';
import { isRetryableFailure, useAutoRetry } from '@/lib/providers/auto-retry';
import ReferenceStack from '@/components/ReferenceStack';
import { requestPromptSlug } from '@/lib/micro-ai/browser';
import EditReferenceTray from '@/components/EditReferenceTray';
import { CLOUD_EDIT_REFERENCE_CAP, editPromptMode } from '@/lib/providers/edit-references';
import { prepareSubmissionMedia } from '@/lib/providers/edit-submission';
import { cancelFalJob, submitFalJob, uploadFalFiles } from '@/lib/fal/browser';
import { buildFalInput, defaultFalValues, falModelLabel, modelsForFalMode, resolveFalVariant, validateFalInput } from '@/lib/fal/catalog';
import { isFalJobTerminal } from '@/lib/fal/queue';
import type { FalFieldDefinition, FalInputMode, FalJob, FalTaskState, FalValue } from '@/lib/fal/types';
import { downloadRemoteMedia, extensionForMedia } from '@/lib/media-download';
import { downloadFilenameBase } from '@/lib/download-name';
import { useAccountStore } from '@/store/useAccountStore';
import { useAppStore } from '@/store/useAppStore';
import { useFalJobsStore } from '@/store/useFalJobsStore';
import { frameSlotLabel } from '@/lib/providers/frames';
import { useDraftStore } from '@/store/useDraftStore';
import { usePromptLibraryStore } from '@/store/usePromptLibraryStore';
import { candidatesFromValues, useAutoAspect } from '@/lib/draft/aspect-match';
import ModelListbox from '@/components/ModelListbox';
import { useVoteSortedModels } from '@/lib/models/use-model-votes';
import { FAL_VIDEO_COLUMNS, falVideoSpecs } from '@/lib/models/listbox-specs';
import FalRunCost from '@/components/FalRunCost';
import { falRunPromotion } from '@/lib/fal/run-cost';
import { isVideoFile } from '@/lib/video-frame';
import type { EngineId } from '@/lib/engines/registry';
import VideoSourceInput, { type SourceVideo } from '@/components/VideoSourceInput';
import VideoPlayer from '@/components/video/VideoPlayer';
import { FinishedVideoActions } from '@/components/VideoResult';
import { JobStatusPill } from '@/components/StatusPill';
import WorkspaceHeader from '@/components/WorkspaceHeader';
import { GenExampleButton, PromptHeader } from '@/components/PromptHeader';
import { useExamplePrompt } from '@/hooks/useExamplePrompt';
import { useEditReferenceDraft } from '@/hooks/useEditReferenceDraft';
import { useModelControlValues } from '@/hooks/useModelControlValues';
import { removeReferenceAt, useMountedRef, usePromptScope, useReferenceLimit } from '@/hooks/useWorkspaceLifecycle';
import { hideRetiredModels } from '@/lib/models/retired';
import { ModelNote, ModelPickerCard } from '@/components/ModelPickerCard';
import { useClaimSeedFrame, useReferenceIntake } from '@/hooks/useReferenceIntake';
import { ReferencePicker, SwapFramesButton } from '@/components/ReferencePicker';
import { browserJobTarget } from '@/lib/results/rating';
import CastStrip from '@/components/characters/CastStrip';
import MentionPrompt from '@/components/characters/MentionPrompt';
import { useCastableCharacters } from '@/components/characters/useCharacters';
import { editDraftFileCount } from '@/components/EditReferenceTray';
import { castImageFiles } from '@/lib/characters/cast';
import { castEditMedia, castTrayShare } from '@/lib/characters/cast-edit';
import { castDisabledReason, compileScene, elementSupport, resolveCast } from '@/lib/characters/compile';
import { removeMention } from '@/lib/characters/handle';
import type { CastMember } from '@/lib/characters/types';
import { useCastStore } from '@/store/useCastStore';

interface FalGenerationWorkspaceProps {
  inputMode: FalInputMode;
  onBack: () => void;
  onOpenConnections: (provider?: EngineId) => void;
  /** Switch this workspace to image-to-video, for continuing from a last frame. */
  onContinueFromFrame?: () => void;
}

interface SubmissionOperation {
  controller: AbortController;
  phase: 'uploading' | 'submitting';
  stale: boolean;
  reconciled: boolean;
  token: symbol;
}

const statusCopy: Record<FalTaskState, string> = {
  queued: 'Queued',
  running: 'Running',
  success: 'Completed',
  fail: 'Failed',
  timed_out: 'Timed out',
  cancelled: 'Cancelled',
};

const modeTitles: Record<FalInputMode, string> = {
  text: 'Text to video',
  image: 'Image to video',
  frames: 'First & last frame to video',
  edit: 'Edit video',
};

const submissionError = 'fal could not start this job. Please try again.';
const cancellationError = 'fal could not cancel this job. Please try again.';
const allowedImageMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif']);

function isSafeFalVideoUrl(value: string | undefined, mimeType: string | undefined): value is string {
  const hasInvalidMimeType = mimeType !== undefined
    && !/^video\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(mimeType);
  if (!value || hasInvalidMimeType || value !== value.trim() || /\s/.test(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    const isFalCdn = url.hostname === 'fal.media' || url.hostname.endsWith('.fal.media');
    return url.protocol === 'https:' && !url.username && !url.password && isFalCdn;
  } catch {
    return false;
  }
}

function safeProviderText(value: string | undefined, apiKey: string, fallback: string): string {
  const text = value?.trim();
  let encodedKey = '';
  try {
    encodedKey = encodeURIComponent(apiKey);
  } catch {
    encodedKey = '';
  }
  const jsonKey = JSON.stringify(apiKey);
  const credentialVariants = [apiKey, encodedKey, jsonKey, jsonKey.slice(1, -1)].filter(Boolean);
  const normalizedText = text?.toLowerCase() ?? '';
  if (
    !text ||
    text.length > 512 ||
    credentialVariants.some((credential) => normalizedText.includes(credential.toLowerCase()))
  ) {
    return fallback;
  }
  return text;
}

/**
 * Surface why a request failed rather than a generic retry prompt: the upload and
 * queue routes already return actionable copy ("The source file must be a supported
 * raster image."), and safeProviderText keeps a credential or a runaway string from
 * reaching the alert.
 */
function safeFailureText(error: unknown, apiKey: string, fallback: string): string {
  return safeProviderText(error instanceof Error ? error.message : undefined, apiKey, fallback);
}

function JobCard({
  job,
  apiKey,
  cancelling,
  cancelError,
  onCancel,
  onContinueFromFrame,
}: {
  job: FalJob;
  apiKey: string;
  cancelling: boolean;
  cancelError?: string;
  onCancel: (job: FalJob) => void;
  onContinueFromFrame?: () => void;
}) {
  const resultUrl = isSafeFalVideoUrl(job.resultUrl, job.mimeType) ? job.resultUrl : undefined;
  const error = safeProviderText(job.error, apiKey, 'fal could not complete this job.');
  const logs = job.logs.slice(-20).map((log) => safeProviderText(log, apiKey, 'fal reported an update.'));
  const filenameBase = downloadFilenameBase({
    prompt: job.prompt,
    mediaType: 'video',
    slug: job.slug,
    provider: 'fal',
    modelId: job.modelId,
  });
  const [isDownloading, setIsDownloading] = useState(false);
  const mountedRef = useMountedRef();

  const download = async (url: string) => {
    setIsDownloading(true);
    try {
      await downloadRemoteMedia({
        url,
        mediaType: 'video',
        filenameBase,
        mimeType: job.mimeType,
      });
    } finally {
      if (mountedRef.current) setIsDownloading(false);
    }
  };

  return (
    <article className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--background-elevated)]/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* A queued or running job has nothing else moving on the card until the
            video lands, so the spinner is the only sign polling is still alive. */}
        <JobStatusPill
          tone={job.state === 'success' ? 'success' : job.state === 'fail' || job.state === 'timed_out' ? 'danger' : job.state === 'cancelled' ? 'neutral' : 'warning'}
          label={statusCopy[job.state]}
          spinner={!isFalJobTerminal(job.state)}
          startedAt={job.createdAt}
          finishedAt={isFalJobTerminal(job.state) ? job.updatedAt : undefined}
        />
        {/* The model, not the request ID: it is what tells two jobs apart at a
            glance, and it stays true after the picker has moved on. The ID is
            still there on hover for anything that needs quoting to fal. */}
        <span className="text-xs text-[var(--foreground-muted)]" title={job.requestId}>
          {falModelLabel(job.modelId)}
        </span>
      </div>

      <p className="line-clamp-3 text-sm text-[var(--foreground-muted)]">{job.prompt}</p>

      {resultUrl && (
        <div className="space-y-3">
          <VideoPlayer src={resultUrl} label="Generated video" className="max-h-[520px] w-full rounded-lg" />
          <FinishedVideoActions
            url={resultUrl}
            filenameBase={filenameBase}
            extension={extensionForMedia('video', job.mimeType)}
            busy={isDownloading}
            onDownload={() => void download(resultUrl)}
            onContinueFromFrame={onContinueFromFrame}
            rating={browserJobTarget('fal', job.id)}
          />
        </div>
      )}

      {(job.state === 'fail' || job.state === 'timed_out') && (
        <p className="text-sm text-red-300">
          {job.state === 'timed_out'
            ? 'Stopped checking. The job may still finish at fal.'
            : error}
        </p>
      )}
      {job.state === 'cancelled' && (
        <p className="text-sm text-[var(--foreground-muted)]">This job was cancelled.</p>
      )}

      {logs.length > 0 && (
        <ul aria-label={`Logs for ${job.requestId}`} className="max-h-32 space-y-1 overflow-auto font-mono text-xs text-[var(--foreground-subtle)]">
          {logs.map((log, index) => <li key={`${index}-${log}`}>{log}</li>)}
        </ul>
      )}

      {!isFalJobTerminal(job.state) && (
        <button
          type="button"
          aria-label={`Cancel request ${job.requestId}`}
          disabled={cancelling}
          onClick={() => onCancel(job)}
          className="btn-secondary w-full"
        >
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </button>
      )}
      {cancelError && <p role="alert" className="text-sm text-red-300">{cancelError}</p>}
    </article>
  );
}

function FalGenerationWorkspaceSession({
  inputMode,
  onBack,
  onOpenConnections,
  onContinueFromFrame,
}: FalGenerationWorkspaceProps) {
  const apiKey = useAppStore((state) => state.falApiKey);
  const geminiApiKey = useAppStore((state) => state.apiKey);
  const falVideoModel = useAppStore((state) => state.falVideoModel);
  const setFalVideoModel = useAppStore((state) => state.setFalVideoModel);
  const jobs = useFalJobsStore((state) => state.jobs);
  const cloudWorkspace=useCloudWorkspace('fal');
  const needsKey = cloudWorkspace.cloud ? !cloudWorkspace.connected : !apiKey.trim();
  const upsertJob = useFalJobsStore((state) => state.upsertJob);
  const models = useMemo(() => modelsForFalMode('video', inputMode), [inputMode]);
  const prompt = useDraftStore((state) => state.prompt);
  const setPrompt = useDraftStore((state) => state.setPrompt);

  // Characters (spec, "Multi-character"). Only an edit on a Model whose
  // elements are characters takes a cast here: each character becomes one
  // element (lib/characters/compile.ts), so several people stay apart.
  const { characters: castCharacters } = useCastableCharacters();
  const castPicks = useCastStore((state) => state.picks);
  const castEnabled = inputMode === 'edit' && castCharacters.length > 0;
  // Picks of characters since deleted, or of looks since removed, fall away.
  const livePicks = useMemo<CastMember[]>(() => castPicks.flatMap((pick) => {
    const character = castCharacters.find((entry) => entry.id === pick.characterId);
    if (!character) return [];
    return [pick.lookId && character.looks.some((look) => look.id === pick.lookId) ? pick : { characterId: pick.characterId }];
  }), [castPicks, castCharacters]);
  const castMembers = useMemo(() => {
    if (!castEnabled) return [];
    const resolved = resolveCast(prompt, livePicks, castCharacters);
    return resolved.ok ? resolved.members : [];
  }, [castEnabled, prompt, livePicks, castCharacters]);
  const hasCast = castMembers.length > 0;
  const castNames = useMemo(() => castMembers.map((member) => member.character.name), [castMembers]);
  // A saved Model that cannot take the cast is passed over, not overwritten:
  // remove the cast and it is selected again.
  const castUsable = (modelId: string) => !hasCast || elementSupport('fal', modelId) !== null;
  const selectedModel = models.find((model) => model.id === falVideoModel && castUsable(model.id))
    ?? models.find((model) => castUsable(model.id))
    ?? models.find((model) => model.id === falVideoModel)
    ?? models[0];
  const variant = resolveFalVariant(selectedModel.id, 'video', inputMode);
  usePromptScope('video');
  const references = useDraftStore((state) => state.references);
  const { values, update, controlValues } = useModelControlValues(variant.id, variant.fields, defaultFalValues(variant));
  const relaxed = useRelaxedFilter({
    workspaceKey: 'fal-video',
    provider: 'fal',
    modelId: selectedModel.id,
    endpointId: variant.endpointId,
    prompt,
    // A cast is face references: a scene with characters stays on Standard.
    hasReferences: references.length > 0 || hasCast,
  });
  const [modelSearch, setModelSearch] = useState('');

  const epoch = useAccountStore((state) => state.epoch);
  const [selectedSource, setSelectedSource] = useState<SourceVideo | null>(null);
  const [editDraft, setEditDraft] = useEditReferenceDraft(variant.id);
  const source = selectedSource?.epoch === epoch ? selectedSource : null;
  const [error, setError] = useState<string | null>(null);
  const [submittingVariantId, setSubmittingVariantId] = useState<string | null>(null);
  const autoRetry = useAutoRetry();
  // Latest submit, so a queued retry re-runs the button's own path — validation,
  // uploads, and all — rather than a stale copy of it.
  const submitRef = useRef<() => void>(() => {});
  const [cancellingIds, setCancellingIds] = useState<Set<string>>(() => new Set());
  const [cancelErrors, setCancelErrors] = useState<Record<string, string>>({});
  const submissionRef = useRef<SubmissionOperation | null>(null);
  /** True while a cast's images are read, before a submission exists: a second press then does nothing. */
  const readingCastRef = useRef(false);
  const cancellingRef = useRef(new Set<string>());
  const mountedRef = useMountedRef();
  const maxInputImages = variant.maxInputImages ?? 1;
  const isFramesMode = inputMode === 'frames';
  const isEdit = inputMode === 'edit';
  const editSpec = isEdit ? variant.edit?.references : undefined;
  const promptAbsent = editPromptMode(editSpec) === 'absent';
  const pickerLabel = !isFramesMode
    ? 'Choose an image, or a video to use its last frame'
    : references.length === 0
      ? 'Choose the first frame — an image, or a video to use its last frame'
      : references.length === 1
        ? 'Choose the last frame — an image, or a video to use its last frame'
        : 'Both frames chosen';
  const normalizedSearch = modelSearch.trim().toLowerCase();
  // Best-voted first; the search below filters this order.
  const votedModels = useVoteSortedModels('fal', models);
  const matchingModels = votedModels.filter((model) =>
    `${model.label} ${model.provider} ${model.description}`.toLowerCase().includes(normalizedSearch)
  );
  const videoJobs = jobs.filter((job) => job.mediaType === 'video');
  const isSubmitting = submittingVariantId === variant.id;

  // The scene compiled for this Model, for the strip's counts and the tray's
  // labels. Submit compiles again from what is on screen then.
  const compileCast = () => hasCast
    ? compileScene({
      provider: 'fal',
      modelId: selectedModel.id,
      prompt,
      cast: livePicks,
      characters: castCharacters,
      looseReferences: editDraft.images.length + editDraft.elements.length,
      looseFiles: editDraftFileCount(editDraft),
    })
    : null;
  const compiled = compileCast();
  const castShare = castTrayShare(compiled?.ok ? compiled : null);

  useEffect(() => {
    return () => {
      const operation = submissionRef.current;
      if (operation) {
        operation.stale = true;
        if (operation.phase === 'uploading') operation.controller.abort();
        submissionRef.current = null;
      }
    };
  }, [variant.id]);

  useEffect(() => () => {
    const operation = submissionRef.current;
    if (operation) {
      operation.stale = true;
      if (operation.phase === 'uploading') operation.controller.abort();
    }
    submissionRef.current = null;
  }, []);

  useReferenceLimit(maxInputImages);

  const abortSubmission = () => {
    const operation = submissionRef.current;
    if (operation) {
      operation.stale = true;
      if (operation.phase === 'uploading') operation.controller.abort();
    }
    submissionRef.current = null;
    setSubmittingVariantId(null);
  };

  const updateValue = (key: string, value: FalValue) => update({ [key]: value });

  // Adding a reference (or the first frame) snaps the aspect ratio to the
  // closest one this variant publishes.
  const aspectField = variant.fields.find(
    (field) => field.key === 'aspect_ratio' && field.type === 'select'
  );
  const aspectCandidates = useMemo(
    () => candidatesFromValues((aspectField?.options ?? []).map((option) => option.value)),
    [aspectField]
  );
  useAutoAspect(references[0], aspectCandidates, (value) => {
    if (value !== values.aspect_ratio) updateValue('aspect_ratio', value);
  });

  const setModel = (modelId: string) => {
    abortSubmission();
    setError(null);
    setFalVideoModel(modelId);
  };

  const isPickerFull = (isFramesMode || isEdit) && references.length >= maxInputImages;
  // Runs on mount because switching into image mode remounts this session.
  useClaimSeedFrame(inputMode === 'image', 1, inputMode);
  const { addFiles: addReferences, isReadingFrame, isDragging, isFetching, dropProps } = useReferenceIntake({
    referenceCount: references.length,
    maxImages: maxInputImages,
    accept: (file) => {
      const image = allowedImageMimeTypes.has(file.type.toLowerCase());
      return isEdit ? image : image || isVideoFile(file);
    },
    rejectAnyUnusable: true,
    unusableMessage: isEdit
      ? 'Choose a PNG, JPEG, WebP, or AVIF image.'
      : 'Choose a PNG, JPEG, WebP, or AVIF image, or a video to continue from its last frame.',
    tooManyMessage: isFramesMode
      ? 'This flow takes exactly two frames. Remove one before choosing another.'
      : `This fal model accepts up to ${maxInputImages} reference image${maxInputImages === 1 ? '' : 's'}.`,
    pasteEnabled: inputMode !== 'text' && (!isEdit || maxInputImages > 0) && !isPickerFull,
    dropDisabled: isPickerFull,
    onError: setError,
  });

  const example = useExamplePrompt({
    featureId: `${inputMode}-to-video`,
    apiKey: geminiApiKey,
    onStart: () => setError(null),
    onPrompt: setPrompt,
    onError: setError,
  });

  // Ask flash-lite for a short evocative filename slug and pin it to the job, so
  // the download is named after the prompt rather than the fal request ID.
  // Fire-and-forget — the download falls back to a client-side slug.
  const attachSlug = async (jobId: string, jobPrompt: string) => {
    const slug = await requestPromptSlug(jobPrompt, geminiApiKey);
    if (!slug) return;
    const latest = useFalJobsStore.getState().jobs.find((job) => job.id === jobId);
    if (!latest || latest.slug) return;
    upsertJob({ ...latest, slug });
  };

  const submit = async () => {
    if (submissionRef.current || readingCastRef.current) return;
    if(cloudWorkspace.checking){setError('Checking your account…');return;}
    if (needsKey) {
      setError('Connect your fal API key before starting a generation.');
      onOpenConnections('fal');
      return;
    }

    const floor = inspectPrompt(prompt, relaxed.levelRef.current);
    if (floor.blocked && floor.message) {
      setError(floor.message);
      return;
    }
    const media = prepareSubmissionMedia({
      inputMode,
      references,
      edit: variant.edit,
      source,
      editDraft,
      cloudCap: cloudWorkspace.cloud ? (editSpec?.keyframes?.max ?? CLOUD_EDIT_REFERENCE_CAP) : undefined,
    });
    if (!media.ok) { setError(media.error); return; }
    let { files: packedFiles, plan: packedPlan, uploadUrls: checkUrls, references: checkReferences } = media;
    // A cast goes in front of the person's own elements and images, and the
    // provider gets the compiled prompt; the library keeps what was typed.
    const scene = compileCast();
    if (scene && !scene.ok) { setError(scene.block.message); return; }
    const castScene = scene?.ok && scene.members.length > 0 ? scene : null;
    const requestPrompt = castScene ? castScene.prompt : prompt;
    if (castScene && editSpec) {
      let castFiles: File[];
      // Account characters' images come over the network: the press is
      // already taken, so a second one cannot start (and pay for) a second edit.
      readingCastRef.current = true;
      setSubmittingVariantId(variant.id);
      try {
        castFiles = await castImageFiles(castScene.images, castCharacters);
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'Could not read the characters\' images.');
        return;
      } finally {
        readingCastRef.current = false;
        if (mountedRef.current) setSubmittingVariantId(null);
      }
      if (!mountedRef.current) return;
      const merged = castEditMedia(castScene, castFiles, { files: packedFiles, plan: packedPlan }, editSpec);
      packedFiles = merged.files;
      packedPlan = merged.plan;
      checkUrls = merged.uploadUrls;
      checkReferences = merged.references;
    }
    const libraryPrompt = prompt.trim() || (promptAbsent ? selectedModel.label : '');
    const submittedValues = {
      ...values,
      ...relaxed.attach(),
      ...(isEdit && source ? { sourceDurationSeconds: source.durationSeconds } : {}),
    };
    const validationError = validateFalInput(variant, { prompt: requestPrompt, uploadUrls: checkUrls, references: checkReferences });
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      buildFalInput(variant, { prompt: requestPrompt, uploadUrls: checkUrls, values: submittedValues, references: checkReferences });
    } catch {
      setError('Review the selected fal model controls and try again.');
      return;
    }

    if(cloudWorkspace.cloud){
      setError(null);setSubmittingVariantId(variant.id);
      try{await cloudWorkspace.submit({modelId:selectedModel.id,mediaType:'video',inputMode,prompt:castScene?castScene.prompt:libraryPrompt,values:submittedValues,...(castScene?.cast?{cast:castScene.cast}:{}),...(packedPlan?{editReferencePlan:packedPlan}:{})},packedFiles,libraryPrompt,isEdit?source?.file:undefined);autoRetry.reset();}
      catch(error){if(mountedRef.current)setError(error instanceof Error?error.message:'Could not confirm this background job.');}
      finally{if(mountedRef.current)setSubmittingVariantId(null);}
      return;
    }
    const operation: SubmissionOperation = {
      controller: new AbortController(),
      phase: 'uploading',
      stale: false,
      reconciled: false,
      token: Symbol('fal-submit'),
    };
    submissionRef.current = operation;
    setError(null);
    setSubmittingVariantId(variant.id);
    const isCurrent = () => mountedRef.current
      && !operation.stale
      && submissionRef.current?.token === operation.token;

    try {
      const uploadUrls = await uploadFalFiles(
        apiKey.trim(),
        isEdit && source ? [...packedFiles, source.file] : packedFiles,
        { signal: operation.controller.signal }
      );
      if (!isCurrent()) return;
      operation.phase = 'submitting';
      const { requestId } = await submitFalJob({
        apiKey: apiKey.trim(),
        modelId: selectedModel.id,
        mediaType: 'video',
        inputMode,
        prompt: castScene ? castScene.prompt : libraryPrompt,
        uploadUrls,
        values: submittedValues,
        ...(packedPlan ? { editReferencePlan: packedPlan } : {}),
      }, { signal: operation.controller.signal });
      if (!isCurrent()) {
        if (!operation.reconciled) {
          operation.reconciled = true;
          try {
            await cancelFalJob({
              apiKey: apiKey.trim(),
              modelId: selectedModel.id,
              mediaType: 'video',
              inputMode,
              requestId,
            });
          } catch {
            // Best effort only: the stale operation must never surface provider details or stale UI.
          }
        }
        return;
      }
      const now = Date.now();
      const typedPrompt = prompt.trim();
      usePromptLibraryStore.getState().remember(typedPrompt);
      // With a cast the job keeps the compiled prompt it ran with, and the cast
      // keeps what was typed, so the result can be scored (as aggregator jobs do).
      const submittedPrompt = castScene ? castScene.prompt : typedPrompt;
      upsertJob({
        id: requestId,
        requestId,
        state: 'queued',
        logs: [],
        modelId: selectedModel.id,
        mediaType: 'video',
        inputMode,
        prompt: submittedPrompt,
        controlValues: submittedValues,
        ...(castScene?.cast ? { cast: castScene.cast } : {}),
        createdAt: now,
        updatedAt: now,
        pollAttempt: 0,
      });
      // Runs alongside the generation so the name is ready before the video is.
      void attachSlug(requestId, typedPrompt);
      autoRetry.reset();
      trackGenerationSubmitted({ engine: 'fal', route: selectedModel.id, model: selectedModel.label, level: relaxed.levelRef.current, media: 'video' });
    } catch (submitFailure) {
      if (isCurrent() && !operation.controller.signal.aborted) {
        const message = safeFailureText(submitFailure, apiKey.trim(), submissionError);
        trackGenerationResult({ engine: 'fal', route: selectedModel.id, model: selectedModel.label, level: relaxed.levelRef.current, outcome: classifyFailure(message).kind, media: 'video' });
        setError(message);
        // Only failures that never reached a decision are sent again: a rejected
        // key or an empty balance would fail identically five more times. A
        // failed submit still has no request ID to reconcile against, so a
        // retried 5xx that fal did accept can bill twice — the tradeoff taken
        // deliberately, because the alternative is a person re-pressing the
        // button through an outage.
        if (isRetryableFailure(submitFailure)) autoRetry.schedule(() => submitRef.current());
      }
    } finally {
      if (isCurrent()) {
        submissionRef.current = null;
        setSubmittingVariantId(null);
      }
    }
  };

  useEffect(() => {
    submitRef.current = () => void submit();
  });

  const cancel = async (job: FalJob) => {
    if (cancellingRef.current.has(job.id) || isFalJobTerminal(job.state)) return;
    cancellingRef.current.add(job.id);
    setCancellingIds(new Set(cancellingRef.current));
    setCancelErrors((current) => ({ ...current, [job.id]: '' }));
    const controller = new AbortController();
    try {
      await cancelFalJob({
        apiKey: apiKey.trim(),
        modelId: job.modelId,
        mediaType: job.mediaType,
        inputMode: job.inputMode,
        requestId: job.requestId,
      }, { signal: controller.signal });
      const current = useFalJobsStore.getState().jobs.find((candidate) => candidate.id === job.id);
      if (current && !isFalJobTerminal(current.state)) {
        upsertJob({ ...current, state: 'cancelled', updatedAt: Date.now() });
      }
    } catch (cancelFailure) {
      if (mountedRef.current) {
        const message = safeFailureText(cancelFailure, apiKey.trim(), cancellationError);
        setCancelErrors((current) => ({ ...current, [job.id]: message }));
      }
    } finally {
      cancellingRef.current.delete(job.id);
      if (mountedRef.current) setCancellingIds(new Set(cancellingRef.current));
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-3.5 sm:space-y-4">
      <WorkspaceHeader
        provider="fal"
        label="fal.ai"
        title={modeTitles[inputMode]}
        needsKey={needsKey}
        onBack={() => { abortSubmission(); onBack(); }}
        onOpenConnections={onOpenConnections}
      />

      <ConnectionGate
        storage={cloudWorkspace.cloud ? 'account' : 'browser'}
        provider="fal"
        label="fal.ai"
        needsKey={needsKey}
        onConnect={() => onOpenConnections('fal')}
      >
      <GenerationWorkspaceLayout
        setup={
          <>
          <ModelPickerCard searchLabel="Search fal video models" search={modelSearch} onSearch={setModelSearch}>
            {/* The rate rides along in its own column, as the aggregator
                pickers' does. Without it this list named Veo 3.1 and Kling 3
                Pro and nothing else, and staying inside a budget meant leaving
                the app to look the numbers up. It is read for the variant this
                mode would actually submit to, since a model publishes one rate
                per endpoint. */}
            <ModelListbox
              label="Model"
              accent="video"
              columns={FAL_VIDEO_COLUMNS}
              rows={hideRetiredModels(matchingModels, selectedModel.id).map((model) => ({
                id: model.id,
                label: model.label,
                deprecated: model.deprecated,
                cells: falVideoSpecs(model, inputMode, controlValues),
                // The tag says which Models take characters, once there are characters to take.
                characters: castEnabled && elementSupport('fal', model.id) !== null,
                disabledReason: castEnabled ? castDisabledReason('fal', model.id, castNames) : null,
              }))}
              value={matchingModels.some((model) => model.id === selectedModel.id) ? selectedModel.id : undefined}
              onChange={setModel}
            />
            {matchingModels.length === 0 ? (
              <p role="status" className="text-sm text-[var(--foreground-muted)]">No fal video models match your search.</p>
            ) : (
              <ModelNote label={selectedModel.label}>
                {selectedModel.description} {falRunPromotion(selectedModel.id, 'video', inputMode)}
              </ModelNote>
            )}
          </ModelPickerCard>

          {isEdit && variant.edit && (
            <VideoSourceInput capability={variant.edit} source={source} onChange={setSelectedSource} disabled={isSubmitting}
              youtube={cloudWorkspace.cloud ? { provider: 'fal', modelId: selectedModel.id, modelLabel: selectedModel.label } : undefined} />
          )}
          {editSpec && (
            <EditReferenceTray
              key={variant.id}
              spec={editSpec}
              draft={editDraft}
              onChange={setEditDraft}
              disabled={isSubmitting}
              fileCap={editSpec.keyframes?.max ?? (cloudWorkspace.cloud ? CLOUD_EDIT_REFERENCE_CAP : 64)}
              promptSyntax={variant.edit?.promptSyntax}
              cast={castShare}
            />
          )}
          {inputMode !== 'text' && !editSpec && (!isEdit || maxInputImages > 0) && (
            <WorkspaceCard
              title={isEdit ? 'Reference images (optional)' : isFramesMode ? 'First and last frame' : 'Reference image'}
              description={isEdit
                ? `Add up to ${maxInputImages} images. Address them as @Image1, @Image2, and so on.`
                : isFramesMode
                ? `Two stills, in order: the frame the clip opens on and the one it lands on. ${selectedModel.label} generates the motion between them.`
                : 'This video flow accepts exactly one image. Pick a saved clip instead and its last frame is used.'}
            >
              {!isPickerFull && (
                <ReferencePicker
                  accept={isEdit ? 'image/png,image/jpeg,image/webp,image/avif' : 'image/png,image/jpeg,image/webp,image/avif,video/*'}
                  multiple={isFramesMode || isEdit}
                  inputLabel={isFramesMode ? 'Frame image file' : 'Reference image file'}
                  accent="cyan"
                  idleLabel={isEdit ? 'Choose an image' : pickerLabel}
                  draggingLabel={isEdit ? 'Drop to add a reference' : 'Drop to use as a source'}
                  referenceCount={references.length}
                  referenceLimit={maxInputImages}
                  intake={{ addFiles: addReferences, isReadingFrame, isFetching, isDragging, dropProps }}
                />
              )}
              <ReferenceStack
                layout="stack"
                replaceLimit={maxInputImages}
                items={references.map((reference, index) => ({
                  id: reference.id,
                  src: reference.previewUrl,
                  caption: isEdit ? `@Image${index + 1}` : isFramesMode ? frameSlotLabel(index) : undefined,
                  alt: isEdit ? `@Image${index + 1}` : isFramesMode ? frameSlotLabel(index) : `Reference ${index + 1}`,
                  removeLabel: isFramesMode
                    ? `Remove ${frameSlotLabel(index).toLowerCase()}`
                    : `Remove reference ${index + 1}`,
                  sourceLabel: reference.sourceLabel,
                }))}
                onRemove={removeReferenceAt}
              />
              {isFramesMode && references.length === 2 && <SwapFramesButton />}
            </WorkspaceCard>
          )}

          <ModelControlsCard
            description={`Only controls supported by ${selectedModel.label} are shown.`}
            namespace={`fal-${variant.id}`}
            fields={variant.fields as FalFieldDefinition[]}
            values={values}
            onChange={updateValue}
            relaxed={relaxed}
          >
            <AspectMismatchNote reference={references[0]} candidates={aspectCandidates} current={values.aspect_ratio} />
          </ModelControlsCard>
          </>
        }
        prompt={
          <PromptPanel hasPrompt={!promptAbsent && prompt.trim().length > 0}>
            {promptAbsent ? (
              <p className="text-sm text-[var(--foreground-muted)]">This model does not take a prompt. The lighting sphere is the only reference.</p>
            ) : (
              <>
                <PromptHeader htmlFor="fal-video-prompt">
                  <SavedPromptsButton />
                  <GenExampleButton busy={example.generating} onClick={() => void example.generate()} />
                </PromptHeader>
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
                <MentionPrompt
                  id="fal-video-prompt"
                  aria-required="true"
                  required
                  characters={castEnabled ? castCharacters : []}
                  value={prompt}
                  onValue={setPrompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={isEdit ? (variant.edit?.namesSource ? 'Describe what to change in @Video1 and what to keep…' : 'Describe what to change, and address reference images as @Image1…') : 'Describe the motion, camera, mood, and scene…'}
                />
              </>
            )}
          </PromptPanel>
        }
        actions={
          <GenerateActions
            workspace={cloudWorkspace}
            mediaType="video"
            label={isEdit ? 'Generate edit' : 'Generate video'}
            needsKey={needsKey}
            cost={<FalRunCost modelId={selectedModel.id} mediaType="video" inputMode={inputMode} resolution={values.resolution} audio={isEdit ? values.keep_audio : values.generate_audio} duration={isEdit ? source?.durationSeconds : values.duration} outputDuration={isEdit ? values.duration : undefined} />}
            busy={isSubmitting}
            busyLabel="Uploading & starting…"
            onSubmit={() => void submit()}
            error={error}
            refusal={{ providerLabel: 'fal', modelLabel: selectedModel.label, route: { provider: 'fal', modelId: selectedModel.id, endpointId: variant.endpointId }, hasReferences: references.length > 0 || hasCast }}
            relaxed={relaxed}
            autoRetry={autoRetry}
          />
        }
        results={cloudWorkspace.cloud ? <CloudJobPanel provider="fal" mediaType="video" inputMode={inputMode} onContinueFromFrame={onContinueFromFrame} /> :
          <ResultPanel title="Jobs" description="Recent jobs remain visible while you change models and providers.">
            {videoJobs.length === 0 ? (
              <div className="rounded-xl border border-[var(--border)] p-5 text-center text-[var(--foreground-muted)]">
                <Video className="mx-auto mb-3 opacity-35" size={46} />
                <p>Your jobs will appear here.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {videoJobs.map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    apiKey={apiKey}
                    cancelling={cancellingIds.has(job.id)}
                    cancelError={cancelErrors[job.id]}
                    onCancel={(activeJob) => void cancel(activeJob)}
                    onContinueFromFrame={onContinueFromFrame}
                  />
                ))}
              </div>
            )}
            <p className="text-center text-xs text-[var(--foreground-subtle)]">Inputs and outputs use public, temporary URLs.</p>
          </ResultPanel>
        }
      />
      </ConnectionGate>
    </div>
  );
}

export default function FalGenerationWorkspace(props: FalGenerationWorkspaceProps) {
  return <FalGenerationWorkspaceSession key={props.inputMode} {...props} />;
}
