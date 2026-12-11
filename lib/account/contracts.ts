import type { EditReferencePlan } from '../providers/edit-references';
import type { ClipOrigin } from '../youtube/clip';
import type { Rating, RatingCounts } from '../results/rating';
import type { AngleSlot, CharacterLook, CharacterOrigin, CharacterView, ResultCast, ResultMatch } from '../characters/types';

/**
 * The most reference ids one account job may carry. The Worker refuses more
 * (`referenceIdCap` in cloud/src/providers.ts), and the character compiler
 * stops a cast sent by media id at the same number, so a scene the studio
 * compiles is a scene the Worker accepts.
 */
export const MAX_JOB_REFERENCE_IDS = 16;
// lib/account/contracts.ts
/** Serializable contract shared by browser and Worker; never contains provider keys. */
export type CloudProvider = 'gemini' | 'fal' | 'kie' | 'runware' | 'atlas' | 'comet' | 'piapi' | 'cloudflare' | 'pollinations' | 'local-test';
export interface CloudJobRequest {
  provider: CloudProvider;
  modelId: string;
  mediaType: 'image' | 'video';
  inputMode: 'text' | 'image' | 'frames' | 'reference' | 'edit';
  prompt: string;
  values: Record<string, string | number | boolean>;
  referenceIds: string[];
  sourceVideoId?: string;
  /** Reference videos, uploaded separately from images. Omitted when the model has none. */
  referenceVideoIds?: string[];
  /** Reference audio clips. Omitted when the model has none. */
  referenceAudioIds?: string[];
  /**
   * Which referenceIds are images, elements, keyframes, person photos or a
   * lighting sphere. Absent means every referenceId is a plain image.
   */
  editReferencePlan?: EditReferencePlan;
  /**
   * The characters in the scene and the prompt as it was written. `prompt`
   * above is the compiled one, so adapters, validators and the request digest
   * are unchanged. Optional because the browser and the Worker deploy separately.
   */
  cast?: ResultCast;
  /**
   * A connected agent's Fill with AI run (MCP `fill_character_angle`): once
   * saved, the image is compared to this character's master and joins it in
   * `slot` only at the slot's admission bar. Optional for the same reason as
   * `cast`, which a fill also carries (the one character), so it is scored.
   */
  fill?: CloudJobFill;
}
export interface CloudJobFill { characterId: string; slot: AngleSlot }
export type CloudJobState = 'queued' | 'submitting' | 'running' | 'saving' | 'saved' | 'needs_attention' | 'failed' | 'cancelled';
/** The agent that started a job, kept after it disconnects so old work stays attributed. */
export interface StartedBy { agentId: string; name: string | null }
export interface JobResultRecovery {
  links: { url: string; hostname: string }[];
  providerTaskId: string | null;
}
export interface CloudJobView {
  /** Current Worker capture policy accepts a previously blocked result. */
  canRetrySave?: boolean;
  id: string; provider: CloudProvider; state: CloudJobState; errorCode: string | null;
  /** All three are optional because the browser and the Worker deploy
   *  separately and can sit at different commits: a Worker from before this
   *  field existed simply omits it, and the row falls back to the old generic
   *  copy rather than rendering `undefined`.
   *
   *  Why it stopped, from the shared vocabulary in `lib/account/job-failure.ts`.
   *  `errorCode` names the arm of the runner that gave up, which is not what a
   *  reader needs: one `save_failed` covers an expired provider link, an
   *  oversized clip and a transient blip, and only one of those is worth
   *  resuming. Null on jobs that stopped before the Worker recorded it. */
  failureReason?: string | null;
  /** Sanitized provider refusal or app-authored capture error. Older save
   *  failures have no detail; never reconstruct evidence that was not retained. */
  failureDetail?: string | null;
  /** Resumes so far. The row says "attempt 2" with it, and stops offering a
   *  button the Worker would now refuse. */
  attempts?: number;
  /** Absent for jobs started in the browser, and from Workers that predate agents. */
  startedBy?: StartedBy;
  request: CloudJobRequest; createdAt: number; updatedAt: number;
  /** Set when the provider returned a Seedance draft id. Finalize sends it back. */
  draftId?: string;
}
export interface CloudAssetCounts {
  /** Account-wide, never page-scoped: the pills must keep saying how much sits
   *  behind each filter while you are inside a filtered, paged view. */
  all: number; image: number; video: number; temporary: number;
  /** Optional: a Worker that predates ratings sends neither of these. */
  ratings?: RatingCounts;
  /** Every model with a saved asset, most used first, for the model filter. */
  models?: CloudModelCount[];
}
export interface CloudModelCount { provider: CloudProvider; modelId: string; mediaType: 'image' | 'video'; count: number }
export interface CloudAsset {
  id: string; kind: 'image' | 'video'; mimeType: string; bytes: number; createdAt: number;
  metadata: CloudJobRequest; jobId: string | null;
  /** Lifted out of stored metadata so `metadata` stays a job request. */
  draftId?: string;
  /** A YouTube section saved at import; lifted out of stored metadata like `draftId`. */
  origin?: ClipOrigin;
  /** Present only for overflow awaiting space in the permanent library. */
  expiresAt?: number;
  /** Absent for jobs started in the browser, and from Workers that predate agents. */
  startedBy?: StartedBy;
  /** Absent when unrated, and from Workers that predate ratings. */
  rating?: Rating;
  /** One entry per character in the scene. Absent without a cast, and from Workers that predate characters. */
  match?: ResultMatch[];
}

/** An account character's view. Never carries bytes or an object key: the browser asks for a short-lived link. */
export interface CloudCharacterView extends Omit<CharacterView, 'blob'> {
  /** `pending` until its bytes have arrived. Only `ready` views are sent to a Model. */
  state: 'pending' | 'ready';
}
/** A character in account storage, as the account routes return it. */
export interface CloudCharacter {
  id: string;
  /** The browser character this was added from, or the id the creating browser chose. Makes a retry idempotent. */
  clientId: string;
  /** The browser copy's revision when it was added or last replaced. Null when it was created in the account. */
  clientRevision: number | null;
  ownerId: string;
  handle: string; name: string; origin: CharacterOrigin;
  description: string; descriptionLockedAt: number | null;
  masterViewId: string; masterLockedAt: number;
  views: CloudCharacterView[]; looks: CharacterLook[];
  realPersonConsentAt: number | null; voiceConsentAt: number | null;
  /** Always 'private' for now. */
  visibility: 'private';
  scorer: string | null;
  /** False while the master image is still uploading. Such a character is not offered to agents. */
  ready: boolean;
  revision: number; createdAt: number; updatedAt: number;
}
/** POST /api/account/characters. Repeating it with the same `clientId` resumes, never duplicates. */
export interface CloudCharacterIntent {
  clientId: string; clientRevision?: number | null;
  handle: string; name: string; origin: CharacterOrigin;
  description: string; descriptionLockedAt: number | null;
  masterViewId: string; masterLockedAt?: number;
  views: Omit<CharacterView, 'blob'>[]; looks: CharacterLook[];
  realPersonConsentAt: number | null; scorer: string | null;
}
/** Where to PUT one view's bytes. Short-lived; ask again by repeating the request. */
export interface CloudCharacterUpload { viewId: string; url: string; expiresAt: number }
export interface CloudCharacterSaved {
  character: CloudCharacter; uploads: CloudCharacterUpload[];
  /** Set when the handle was already used in the account and both were kept. */
  handleChanged?: { requested: string; assigned: string };
}
/** POST /api/account/characters/:id. `revision` is the one the editor loaded; a stale write is refused. */
export interface CloudCharacterEdit {
  revision: number; name?: string; handle?: string; description?: string; lockDescription?: boolean;
  looks?: CharacterLook[]; clientRevision?: number;
}

/** Every temporary input must share the same ownership and retention lifecycle. */
export function jobInputIds(request: Pick<CloudJobRequest, 'referenceIds' | 'sourceVideoId' | 'referenceVideoIds' | 'referenceAudioIds'>): string[] {
  return [...request.referenceIds, ...(request.referenceVideoIds ?? []), ...(request.referenceAudioIds ?? []), ...(request.sourceVideoId ? [request.sourceVideoId] : [])];
}

/** One connected MCP client, as the account page's panel shows it. */
/** `allowCharacterEdits` is optional: a Worker that predates the switch does not send it, which reads as off. */
export interface ConnectedAgent { id: string; name: string; connectedAt: number; lastUsedAt: number | null; budgetUsd: number; usedUsd: number; allowUnknownCost: boolean; allowDelete: boolean; allowCharacterEdits?: boolean }

/** A pending agent connection, as the consent page shows it. */
export interface AgentAuthorizationView {
  id: string; clientName: string; clientDomain: string | null; redirectHost: string; redirectIsLoopback: boolean; expiresAt: number;
  unknownPriceProviders: { label: string; scope: 'all' | 'some' }[];
  defaults: { budgetUsd: number; allowUnknownCost: boolean; allowDelete: boolean; allowCharacterEdits?: boolean };
  limits: { minUsd: number; maxUsd: number };
}

/** Automatic Google Drive backup state reported to the Account page rail. */
export type CloudBackupState = 'active' | 'paused' | 'drive_full' | 'auth_error';
export interface CloudBackupCounts {
  /** Live library assets (`deleted = 0`). */
  total: number;
  /** Live assets backed up on the current connection and not awaiting verification. */
  copied: number;
  /** Live assets queued, mid-upload, or awaiting re-verification. */
  waiting: number;
  /** Live assets whose backup exhausted retries. */
  failed: number;
  /** Items deleted or expired from R2 before backup could copy them. */
  skipped: number;
}
export interface CloudBackupConnection {
  provider: 'google-drive';
  email: string;
  status: CloudBackupState;
  folderUrl: string | null;
  lastError: string | null;
  lastCopiedAt: number | null;
  nextRetryAt: number | null;
  counts: CloudBackupCounts;
}
export interface CloudBackupView {
  accountId: string;
  available: boolean;
  fakeBackup?: boolean;
  connection: CloudBackupConnection | null;
}
