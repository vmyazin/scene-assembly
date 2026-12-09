/**
 * Everything the character wizard does that touches the outside world: the
 * face scorer, image decoding and intake, the Describe source helper, the
 * portrait run and the test shot. Behind one seam so the wizard's tests drive
 * it with a fake scorer and no network, the way `configureResultScoring`
 * does for result badges.
 *
 * Browser only. Nothing here loads the scorer until it is asked for: the
 * runtime and model files are fetched the first time a picture is checked,
 * never on the path of someone who has no characters.
 */
import { requestSourceDescription } from '@/lib/describe-source/browser';
import { prepareReferences } from '@/lib/draft/ingest';
import { fileAsDataUrl } from '@/lib/file-data-url';
import { recordFinishedJob } from '@/lib/gallery/record-job';
import { convertImageBlob, fitImageBlob } from '@/lib/image/convert';
import { remoteVideoBlob } from '@/lib/media-download';
import { RouteError } from '@/lib/providers/route-error';
import { getProviderVideoStatus, pollDelayMs, submitProviderVideo } from '@/lib/providers/browser';
import { findModel } from '@/lib/providers/catalog';
import { followProviderVideo } from '@/lib/providers/follow-video';
import type { ProviderId } from '@/lib/providers/types';
import { captureImageResult, captureProviderJob } from '@/lib/spend/capture';
import { useAccountStore } from '@/store/useAccountStore';
import { useAppStore } from '@/store/useAppStore';
import { useGalleryStore } from '@/store/useGalleryStore';
import { useProviderJobsStore } from '@/store/useProviderJobsStore';

import type { RatingTarget } from '@/lib/results/rating';
import { sampleVideoImages } from '@/lib/video-frame';

import { currentAccountScope } from './account-client';
import type { FillOption, PortraitOption, TestShotPlan } from './paid-runs';
import { configureResultScoring, scoreResultMedia, type ResultMedia } from './result-match';
import { scoreSampleTimes } from './scorer/schedule';
import { VIEW_MAX_EDGE, isViewMimeType, MAX_VIEW_BYTES } from './rules';
import { createDevFakeScorer } from './scorer/dev-fake';
import type { FaceScorer, PixelImage } from './scorer/types';
import type { ResultCast, ResultMatch } from './types';

export interface PreparedImage {
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
}

export interface TestShotRun {
  plan: TestShotPlan;
  apiKey: string;
  /** The compiled prompt. */
  prompt: string;
  /** The character's views in send order. */
  images: Blob[];
  cast: ResultCast;
  /** The master image, the only thing the result is compared to. */
  master: Blob;
  onProgress?: (label: string) => void;
}

export interface TestShotResult {
  url: string;
  match: ResultMatch | null;
  /** The gallery record that holds the clip, so its score can be stored with it. */
  recordId: string;
}

export interface CharacterDeps {
  scorer: () => Promise<FaceScorer>;
  decode: (blob: Blob) => Promise<PixelImage>;
  /** Re-encode through the reference intake, cap the long edge, and refuse what a view cannot be. Null when unreadable. */
  prepareImage: (file: File) => Promise<PreparedImage | null>;
  /** The Describe source helper with the character target: a draft of the face description. */
  describe: (master: Blob, geminiApiKey: string) => Promise<string>;
  /** One text-to-image run, filed in the library and the spend ledger like any other. */
  generatePortrait: (option: PortraitOption, prompt: string, apiKey: string) => Promise<Blob>;
  /** Submit, follow and score the test shot. */
  runTestShot: (run: TestShotRun) => Promise<TestShotResult>;
  /**
   * Fill with AI: one image run from the master and the views so far (master
   * first), filed in the library and the spend ledger like any other.
   */
  generateAngle: (option: FillOption, prompt: string, references: Blob[], apiKey: string) => Promise<Blob>;
  /** The bytes of a finished result, from the browser library or the account. Null when they are gone. */
  resultMedia: (target: RatingTarget) => Promise<ResultMedia | null>;
  /**
   * Stills of a result, in time order: the image itself, or a clip's sampled
   * frames (the scoring schedule, so the closing frame is last).
   */
  resultFrames: (media: ResultMedia) => Promise<ResultFrame[]>;
}

export interface ResultFrame {
  atSeconds?: number;
  blob: Blob;
}

async function browserDecode(blob: Blob): Promise<PixelImage> {
  return (await import('./scorer/browser')).pixelsFromBlob(blob);
}

async function prepareImage(file: File): Promise<PreparedImage | null> {
  const [prepared] = await prepareReferences([{ file }], useAppStore.getState().imageFormat);
  const fitted = await fitImageBlob(prepared.file, VIEW_MAX_EDGE);
  if (!fitted) return null;
  let blob = fitted.blob;
  // HEIC, GIF and friends become WebP; a view is PNG, JPEG or WebP only.
  if (!isViewMimeType(blob.type)) blob = await convertImageBlob(blob, 'webp');
  if (!isViewMimeType(blob.type) || blob.size > MAX_VIEW_BYTES) return null;
  return { blob, width: fitted.width, height: fitted.height, mimeType: blob.type };
}

async function describe(master: Blob, geminiApiKey: string): Promise<string> {
  const file = new File([master], 'master-image', { type: master.type || 'image/png' });
  const { prompt } = await requestSourceDescription([{ file, label: 'Image 1' }], geminiApiKey, { target: 'character' });
  return prompt;
}

async function generatePortrait(option: PortraitOption, prompt: string, apiKey: string): Promise<Blob> {
  return runImage(option, prompt, [], apiKey, 'The portrait could not be generated.');
}

async function generateAngle(option: FillOption, prompt: string, references: Blob[], apiKey: string): Promise<Blob> {
  const images = await Promise.all(references.slice(0, option.references).map((blob) => fileAsDataUrl(blob, 'Could not read a character image.')));
  return runImage(option, prompt, images, apiKey, 'The angle could not be generated.');
}

/** One paid image run through the generate route, filed in the library and the ledger like every other image. */
async function runImage(
  option: { provider: ProviderId; modelId: string; size?: string; quality?: string; aspectRatio?: string },
  prompt: string,
  images: string[],
  apiKey: string,
  failure: string
): Promise<Blob> {
  const response = await fetch('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      engine: option.provider,
      prompt,
      images,
      apiKey,
      model: option.modelId,
      config: {
        ...(option.size ? { imageSize: option.size } : {}),
        ...(option.quality ? { quality: option.quality } : {}),
        ...(option.aspectRatio ? { aspectRatio: option.aspectRatio } : {}),
      },
    }),
  });
  const data = (await response.json().catch(() => ({}))) as { success?: boolean; imageData?: string; mimeType?: string; cost?: number; error?: string };
  if (!response.ok || !data.success || !data.imageData) {
    throw new RouteError(data.error || failure, response.status);
  }
  const mimeType = data.mimeType || 'image/png';
  const blob = await (await fetch(`data:${mimeType};base64,${data.imageData}`)).blob();
  // A paid run lands in the library and the ledger like every other image.
  void useGalleryStore
    .getState()
    .record({ kind: 'image', prompt, provider: option.provider, modelId: option.modelId, controlValues: { ...(option.size ? { resolution: option.size } : {}) }, mimeType, blob })
    .then((record) =>
      captureImageResult({ engine: option.provider, modelId: option.modelId, prompt, inputImages: images.length, resolution: option.size, cost: data.cost, galleryRecordId: record?.id })
    )
    .catch(() => undefined);
  return blob;
}

/**
 * The test shot as an ordinary browser job: it appears in that Provider's
 * workspace, the library and the spend ledger, then its clip is compared to
 * the master image here, in the browser.
 */
async function runTestShot(run: TestShotRun): Promise<TestShotResult> {
  const { plan, apiKey } = run;
  const provider: ProviderId = plan.provider;
  run.onProgress?.('Sending the test shot…');
  const images = await Promise.all(run.images.map((blob) => fileAsDataUrl(blob, 'Could not read a character image.')));
  const controlValues = { ...(plan.durationSeconds !== undefined ? { duration: plan.durationSeconds } : {}), ...(plan.size ? { size: plan.size } : {}) };
  const taskId = await submitProviderVideo({
    provider,
    apiKey,
    model: plan.modelId,
    prompt: run.prompt,
    inputMode: 'reference',
    images,
    ...(plan.durationSeconds !== undefined ? { durationSeconds: plan.durationSeconds } : {}),
    ...(plan.size ? { size: plan.size } : {}),
  });
  const jobs = useProviderJobsStore.getState();
  const jobId = jobs.startJob({ provider, taskId, modelId: plan.modelId, prompt: run.prompt, inputMode: 'reference', controlValues, cast: run.cast, state: 'queued', urls: [] });
  run.onProgress?.('Generating the test shot…');
  let url: string | undefined;
  const outcome = await followProviderVideo({
    delayMs: pollDelayMs,
    timeoutMessage: 'The test shot is taking longer than expected. It will appear in the studio when it finishes.',
    poll: () => getProviderVideoStatus({ provider, apiKey, taskId, model: plan.modelId }),
    onUpdate: (patch) => useProviderJobsStore.getState().patchJob(jobId, patch),
    onSuccess: (task) => {
      url = task.urls[0];
      recordFinishedJob(provider, { id: jobId, mediaType: 'video', prompt: run.prompt, modelId: plan.modelId, inputMode: 'reference', controlValues, mimeType: 'video/mp4', cast: run.cast }, url);
      const job = useProviderJobsStore.getState().jobs.find((entry) => entry.id === jobId);
      if (job) captureProviderJob(provider, job, task);
    },
  });
  if (outcome.outcome !== 'success' || !url) throw new Error(outcome.error || `${findModel(provider, plan.modelId)?.label ?? 'The Model'} could not finish the test shot.`);
  run.onProgress?.('Comparing the result to the master image…');
  const recordId = `${provider}-${jobId}`;
  let match: ResultMatch | null = null;
  try {
    const blob = await remoteVideoBlob(url);
    const [scored] = await scoreResultMedia({ kind: 'video', blob }, run.cast, async () => run.master);
    match = scored ?? null;
    if (match) await useGalleryStore.getState().setMatch(recordId, [match]);
  } catch {
    // The clip is made and kept; only its number is missing. The studio scores it later.
    match = null;
  }
  return { url, match, recordId };
}

async function resultMedia(target: RatingTarget): Promise<ResultMedia | null> {
  if (target.kind === 'browser') {
    const record = useGalleryStore.getState().records.find((entry) => entry.id === target.recordId);
    if (!record) return null;
    if (record.blob) return { kind: record.kind, blob: record.blob };
    if (!record.sourceUrl) return null;
    const blob = record.kind === 'video' ? await remoteVideoBlob(record.sourceUrl) : await (await fetch(record.sourceUrl)).blob();
    return { kind: record.kind, blob };
  }
  const scope = currentAccountScope();
  const asset = useAccountStore.getState().assets.find((entry) => entry.id === target.assetId);
  if (!scope || !asset) return null;
  const url = `/api/account/assets/${asset.id}/content`;
  const blob = asset.kind === 'video' ? await remoteVideoBlob(url, scope.signal) : await (await fetch(url, { signal: scope.signal })).blob();
  return { kind: asset.kind, blob };
}

async function resultFrames(media: ResultMedia): Promise<ResultFrame[]> {
  if (media.kind === 'image') return [{ blob: media.blob }];
  return sampleVideoImages(media.blob, scoreSampleTimes);
}

async function browserScorer(): Promise<FaceScorer> {
  if (devFakeScorerEnabled()) return createDevFakeScorer();
  return (await import('./scorer/browser')).loadFaceScorer();
}

const browserDeps: CharacterDeps = {
  scorer: browserScorer,
  decode: browserDecode,
  prepareImage,
  describe,
  generatePortrait,
  runTestShot,
  generateAngle,
  resultMedia,
  resultFrames,
};

let deps: CharacterDeps = browserDeps;

export function characterDeps(): CharacterDeps {
  return deps;
}

/** Test seam: replace any part. Pass nothing to restore the browser's own. */
export function configureCharacterDeps(next?: Partial<CharacterDeps>) {
  deps = next ? { ...browserDeps, ...next } : browserDeps;
}

const DEV_FLAG_KEY = 'scene-assembly-dev-fake-scorer';

/**
 * `?fakeScorer=1` on any page of a development build swaps the face scorer for
 * `createDevFakeScorer`, for this tab, until `?fakeScorer=0`. For trying the
 * wizard and the match badges on a machine that cannot download the model
 * files. Never true in a production build: the check is on `NODE_ENV`, which
 * Next fixes at build time.
 */
export function devFakeScorerEnabled(): boolean {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return false;
  try {
    const flag = new URLSearchParams(window.location.search).get('fakeScorer');
    if (flag === '1') window.sessionStorage.setItem(DEV_FLAG_KEY, '1');
    if (flag === '0') window.sessionStorage.removeItem(DEV_FLAG_KEY);
    return window.sessionStorage.getItem(DEV_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

let devScoringInstalled = false;

/** Points result scoring at the dev fake too, when the flag is on. Called by the pages that show characters. */
export function installDevFakeScorer() {
  if (devScoringInstalled || !devFakeScorerEnabled()) return;
  devScoringInstalled = true;
  const fake = createDevFakeScorer();
  configureResultScoring({
    scorer: async () => fake,
    decodeImage: browserDecode,
    videoFrames: (blob) => {
      const frames = import('@/lib/video-frame').then(({ sampleVideoFrames }) => import('./scorer/schedule').then(({ SCORE_FRAME_MAX_EDGE, scoreSampleTimes }) => sampleVideoFrames(blob, scoreSampleTimes, SCORE_FRAME_MAX_EDGE)));
      return (async function* () {
        yield* await frames;
      })();
    },
  });
}
