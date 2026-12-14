// lib/providers/browser.ts
import { RouteError } from './route-error';
import type { ProviderId, ProviderMode, ProviderTask } from './types';

/**
 * Client half of the aggregator video path. Talks only to our own route, so the
 * user's key travels one hop and no vendor origin is contacted from the page.
 */

interface VideoRouteResponse {
  success?: boolean;
  error?: string;
  /** The request field the provider blamed, when it named one. */
  parameter?: string;
  taskId?: string;
  task?: ProviderTask;
}

async function post(body: Record<string, unknown>): Promise<VideoRouteResponse> {
  const response = await fetch('/api/providers/video', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as VideoRouteResponse;
  if (!response.ok || !data.success) {
    throw new RouteError(
      data.error || 'That provider could not complete the request.',
      response.status,
      typeof data.parameter === 'string' ? data.parameter : undefined
    );
  }
  return data;
}

export async function submitProviderVideo(args: {
  provider: ProviderId;
  apiKey: string;
  model: string;
  prompt: string;
  inputMode: ProviderMode;
  images?: string[];
  sourceVideo?: string;
  referenceVideos?: string[];
  /**
   * Stored ids. On a model whose clips are `drivingAudio` (LTX-2.3 Pro) the
   * one audio is the soundtrack: send no `durationSeconds` and no `audio`
   * with it, the route refuses both.
   */
  referenceAudios?: string[];
  durationSeconds?: number;
  /** Label of the model's documented size, resolved to pixels on the server. */
  size?: string;
  audio?: boolean;
  draft?: boolean;
  /** A quality the model's catalog entry lists (FLUX 3.1 Video: `fast` | `quality`). */
  quality?: string;
  aspectRatio?: string;
  /** Comma-separated pins, one per reference image. Omitted when every pin is automatic. */
  frameAnchors?: string;
  keepOriginalSound?: boolean;
  sourceDurationSeconds?: number;
  /**
   * Shot chaining tier 2: a data URI sent as the first frame of a reference
   * run, beside `images`. Only Models whose catalog entry `combinesWithFrames`.
   */
  firstFrame?: string;
}): Promise<string> {
  const data = await post({ operation: 'create', ...args });
  if (!data.taskId) throw new Error('The provider did not return a task ID.');
  return data.taskId;
}

/** Finalize sends the draft id only. Prompt and media stay on the draft. */
export async function finalizeProviderDraft(args: {
  provider: ProviderId;
  apiKey: string;
  model: string;
  draftId: string;
}): Promise<string> {
  const data = await post({ operation: 'finalize', provider: args.provider, apiKey: args.apiKey, model: args.model, draftId: args.draftId });
  if (!data.taskId) throw new Error('The provider did not return a task ID.');
  return data.taskId;
}

export async function getProviderVideoStatus(args: {
  provider: ProviderId;
  apiKey: string;
  taskId: string;
  /** Selects the poll route when one provider has more than one. */
  model?: string;
  sourceVideo?: string;
  referenceVideos?: string[];
  referenceAudios?: string[];
}): Promise<ProviderTask> {
  const data = await post({ operation: 'status', ...args });
  if (!data.task) throw new Error('The provider did not return the task status.');
  return data.task;
}

/** Deletes media-storage ids when a browser submit never received a task. */
export async function releaseRunwareMedia(args: {
  apiKey: string;
  referenceVideos?: string[];
  referenceAudios?: string[];
  /** Cached character views (lib/characters/provider-media.ts) whose view or character is gone. */
  media?: string[];
}): Promise<void> {
  await post({ operation: 'discard', provider: 'runware', ...args });
}

/**
 * Poll delay, growing with the attempt count. Runware's docs ask for
 * exponential backoff from 1–2s; Comet's ask for 10–20s. Starting at 3s and
 * easing to 15s respects both without making a 20-second clip feel stalled.
 */
export function pollDelayMs(attempt: number): number {
  return Math.min(15_000, 3_000 + attempt * 1_500);
}
