// cloud/src/mcp/tools/jobs.ts
import * as z from 'zod';
import { jobInputIds, type CloudJobRequest, type CloudJobState } from '../../../../lib/account/contracts';
import { estimateCloudJob } from '../../../../lib/spend/estimate';
import { jobAssets } from '../../assets';
import { acceptJob, AccountError, assertProviderInputs, cancelQueuedJob, dismissAttentionJob, dispatchJob, getJob, jobView, resultDraftId, type JobRow } from '../../jobs';
import { enabledProviders, validateRequest } from '../../providers';
import { isSeedance25, seedanceDraftSeconds, seedanceFinalizeValuesError } from '../../../../lib/providers/seedance-draft';
import { listJobs, resumeJob } from '../../job-routes';
import { mediaAccess } from '../../media';
import { purgesForJob, type PurgedAsset } from '../../purge';
import { hash, randomToken } from '../../security';
import { discardUploads } from '../../uploads';
import { attachCharge, budgetStatus, dropCharge, reserveCharge } from '../budget';
import { ToolError } from '../errors';
import { defineTool, type ToolContext } from '../tool';
import { copyCastViews, resolveReferences, stageChainFrame } from './references';
import { describeMatches, rowMatches } from './library';
import { fillView } from '../../scoring/fill';
import { budgetRefusal, connectedProviders, requestShape } from './request';
import { planRoute, routingIntent, type RoutingPlan } from '../routing/plan';
import { parseRouting, recordSentence, recordView, routingRecord, routingSentence, routingView } from '../routing/record';

const TERMINAL: CloudJobState[] = ['saved', 'failed', 'cancelled'];
const POLL_MS = 2000;

/** Scoped to the agent, so two agents choosing the same key never collide. */
export async function agentJobToken(agentId: string, idempotencyKey?: string) {
  return idempotencyKey ? hash(`agent:${agentId}:${idempotencyKey}`) : randomToken();
}

/** The job this agent already started with this idempotencyKey, if any. */
export async function agentJobFor(ctx: ToolContext, idempotencyKey: string | undefined): Promise<JobRow | null> {
  if (!idempotencyKey) return null;
  const token = await agentJobToken(ctx.agent.id, idempotencyKey);
  return ctx.env.DB.prepare('SELECT * FROM account_jobs WHERE user_id = ? AND request_token = ?').bind(ctx.agent.user_id, token).first<JobRow>();
}

/** A retry with the same key is the same run if everything but the freshly copied reference ids matches. */
function sameRun(saved: CloudJobRequest, next: CloudJobRequest) {
  const shape = (request: CloudJobRequest) => JSON.stringify([request.provider, request.modelId, request.mediaType, request.inputMode, request.prompt,
    Object.entries(request.values).sort(([a], [b]) => a.localeCompare(b)), request.referenceIds.length, request.referenceVideoIds?.length ?? 0, request.referenceAudioIds?.length ?? 0, Boolean(request.sourceVideoId)]);
  return shape(saved) === shape(next);
}

/** "2 older library files were removed to make room …" for a tool's text line. Empty without any. */
export function describePurged(purged: readonly PurgedAsset[]): string {
  if (!purged.length) return '';
  const kept = purged.filter(item => item.keptInDrive).length;
  return ` ${purged.length} older library file${purged.length === 1 ? ' was' : 's were'} removed automatically to make room (purged)${kept ? `, ${kept === purged.length ? 'all' : kept} kept in Google Drive` : ''}.`;
}

async function started(ctx: ToolContext, job: JobRow, estimate: ReturnType<typeof estimateCloudJob>, plan?: RoutingPlan, purged: readonly PurgedAsset[] = []) {
  const budget = await budgetStatus(ctx.env, ctx.agent, ctx.now());
  // A fresh job reports the plan it was routed by; a resumed one, what it kept.
  const kept = plan ? null : parseRouting(job.routing_json);
  const routing = plan ? routingView(plan) : kept ? recordView(kept, job.provider) : undefined;
  return {
    structured: { job: jobView(job), estimate: { costUsd: estimate.costUsd, confidence: estimate.confidence }, budget, ...(routing ? { routing } : {}), ...(purged.length ? { purged } : {}) },
    text: `Job ${job.id} is ${job.state}. Call get_job with waitSeconds to follow it.${plan ? ` ${routingSentence(plan)}` : kept ? recordSentence(kept) : ''}${describePurged(purged)}`,
  };
}

/** Shared by the up-front existing-token lookup and the reserveCharge
 *  created:false path: a job already sitting under this token is either the
 *  exact same run (resume it) or a genuine conflict (refuse either way). */
function resumeExistingJob(ctx: ToolContext, job: JobRow, request: CloudJobRequest, estimate: ReturnType<typeof estimateCloudJob>, intent?: string) {
  if (job.deleted) throw new AccountError('That idempotencyKey belongs to a job that was removed. Use a new idempotencyKey.', 409, 'token_conflict');
  if (!isSameRun(job, request, intent)) throw new AccountError('Submission token already used.', 409, 'token_conflict');
  return started(ctx, job, estimate);
}

/**
 * An auto-routed run is the same run when the agent asked for the same thing:
 * the route may differ between two calls (a sale ended) or after a fallback.
 * Otherwise the request as it was accepted, before any fallback replaced it.
 */
function isSameRun(job: JobRow, request: CloudJobRequest, intent?: string): boolean {
  const routing = parseRouting(job.routing_json);
  if (intent && routing?.intent) return routing.intent === intent;
  return sameRun(routing?.attempt?.from.request ?? JSON.parse(job.request_json), request);
}

/** True when `job`'s own saved request uses any upload id in `copiedIds` — ids
 *  only this call's resolveReferences could have produced (each copy is a
 *  fresh crypto.randomUUID()), so this can only be true when `job` is this
 *  call's own job: acceptJob's write committed and its own read-back then
 *  threw, never a sibling's independently resolved copies. */
function jobUsesAnyOf(job: JobRow, copiedIds: string[]): boolean {
  if (!copiedIds.length) return false;
  const used = new Set(jobInputIds(JSON.parse(job.request_json) as CloudJobRequest));
  return copiedIds.some(id => used.has(id));
}

interface StagedRequest {
  request: CloudJobRequest; copiedIds: string[]; ownJob?: (job: JobRow) => boolean;
  /** `account_jobs.routing_json` for a routed generate (mcp/routing/record.ts). */
  routing?: string;
}

/**
 * The reservation, accept, and failure protocol shared by generate and
 * finalize_draft.
 *
 * dropCharge (never releaseCharge) deletes a reservation whose job was never
 * made, so the same idempotency key can book a fresh charge. A staged upload
 * id is never in copiedIds. Once acceptJob has returned a job, the charge and
 * any copies belong to it.
 *
 * acceptJob can throw after its write committed. The re-read that recognizes
 * that job is guarded: if the read itself throws, the original error is
 * rethrown and nothing is dropped. finalize_draft used to skip that guard, so
 * a thrown re-read left the reservation in place.
 */
export async function submitPrepared(
  ctx: ToolContext,
  request: CloudJobRequest,
  estimate: ReturnType<typeof estimateCloudJob>,
  idempotencyKey: string | undefined,
  materialize: () => Promise<StagedRequest>,
  plan?: RoutingPlan,
) {
  const { env, agent } = ctx;
  const intent = plan?.intent;
  const token = await agentJobToken(agent.id, idempotencyKey);
  const existing = await env.DB.prepare('SELECT * FROM account_jobs WHERE user_id = ? AND request_token = ?').bind(agent.user_id, token).first<JobRow>();
  if (existing) return resumeExistingJob(ctx, existing, request, estimate, intent);
  const outcome = await reserveCharge(env, agent, token, estimate, ctx.now());
  if (!outcome.ok) throw budgetRefusal(outcome, estimate);
  if (!outcome.created) {
    const job = await env.DB.prepare('SELECT * FROM account_jobs WHERE user_id = ? AND request_token = ?').bind(agent.user_id, token).first<JobRow>();
    if (job) return resumeExistingJob(ctx, job, request, estimate, intent);
    throw new AccountError('A request with this idempotencyKey is still starting. Retry in a few seconds, or call list_jobs.', 425, 'request_in_progress');
  }

  let staged: StagedRequest;
  try {
    staged = await materialize();
  } catch (error) {
    if (outcome.created) await dropCharge(env, token).catch(() => {});
    throw error;
  }
  const owns = staged.ownJob ?? ((job: JobRow) => jobUsesAnyOf(job, staged.copiedIds));

  let job: JobRow;
  // Library files the intake purged to make room for this job (cloud/src/purge.ts).
  const purged: PurgedAsset[] = [];
  try {
    job = await acceptJob(env, agent.user_id, token, staged.request, agent.id, staged.routing ?? null, purged);
  } catch (error) {
    let reread: JobRow | null;
    try {
      reread = await env.DB.prepare('SELECT * FROM account_jobs WHERE user_id = ? AND request_token = ?').bind(agent.user_id, token).first<JobRow>() ?? null;
    } catch {
      throw error;
    }
    if (reread && owns(reread)) {
      await attachCharge(env, token, reread.id);
      if (!reread.dispatched) await dispatchJob(env, reread).catch(() => {});
      return started(ctx, (await getJob(env, reread.id, agent.user_id)) ?? reread, estimate, plan);
    }
    if (reread) {
      if (staged.copiedIds.length) await discardUploads(env, agent.user_id, staged.copiedIds).catch(() => {});
      if (isSameRun(reread, request, intent)) return started(ctx, reread, estimate);
      throw error;
    }
    if (outcome.created) await dropCharge(env, token).catch(() => {});
    if (staged.copiedIds.length) await discardUploads(env, agent.user_id, staged.copiedIds).catch(() => {});
    throw error;
  }

  await attachCharge(env, token, job.id);
  if (!job.dispatched) await dispatchJob(env, job).catch(() => {});
  return started(ctx, (await getJob(env, job.id, agent.user_id)) ?? job, estimate, plan, purged);
}

export const generate = defineTool({
  name: 'generate',
  title: 'Generate an image or video',
  description: 'Start a background image or video job with this account\'s connected provider key. It returns at once with a job; call get_job with waitSeconds to follow it. Settings left out take the model\'s defaults, written into the request so the price and the run match. The estimate is charged against this agent\'s 24-hour spend limit before the job starts. Pass an idempotencyKey (any string you choose, reused on retry) so a retried call cannot start and pay for a second job. To put the person\'s characters in the scene, pass characters or write @handle in the prompt, in the inputMode get_character lists for the model (reference, or edit for a model that takes characters as elements); call estimate_cost first to see the compiled prompt. To continue from an earlier shot, pass chain: { jobId } naming that saved video job: its last frame is compared to every character\'s master image and chained only if nobody has drifted (refused with chain_drifted otherwise), as the opening frame where the model takes one with references (tier first-frame), or as one more reference (tier reference). When the 1 GB library needs space, automatic removal requires a connected Google Drive backup. Only files already copied there qualify, videos first, then images. Drive copies stay intact. See purged for files removed.',
  kind: 'submit',
  // Not idempotent as such: only a call that passes an idempotencyKey is, and a
  // client trusting the hint could retry a keyless call into a second paid job.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  input: z.object({ ...requestShape, idempotencyKey: z.string().min(1).max(200).optional() }),
  async run(ctx, args) {
    // Without a provider, an auto-routed retry of a key that already started a
    // job is that job, whatever the cheapest route is now: answer before routing.
    if (!args.provider && args.idempotencyKey) {
      const existing = await agentJobFor(ctx, args.idempotencyKey);
      const kept = existing && !existing.deleted ? parseRouting(existing.routing_json) : null;
      if (existing && kept?.intent && kept.intent === await routingIntent(args)) {
        return started(ctx, existing, estimateCloudJob(JSON.parse(existing.request_json) as CloudJobRequest, ctx.now()));
      }
    }
    // The cheapest route that runs these settings, or the one the agent named.
    // Edit sources are measured inside, before any reserve; an agent-supplied length is only a check.
    const plan = await planRoute(ctx, args);
    const prepared = plan.chosen.prepared;
    const request = plan.chosen.request;
    const estimate = estimateCloudJob(request, ctx.now());
    if (request.inputMode === 'edit' && request.values.draft === true && isSeedance25(request.modelId) && estimate.costUsd === null) {
      throw new ToolError('invalid_field', 'This Seedance draft could not be priced from the source clip, so it was not reserved.', { field: 'sourceVideo' });
    }
    return submitPrepared(ctx, request, estimate, args.idempotencyKey, async () => {
      // Character views are copied first, so a job already accepted keeps its images
      // however the character changes later. If anything after fails, they are discarded.
      const castIds = await copyCastViews(ctx, prepared.scene?.images ?? []);
      let references: Awaited<ReturnType<typeof resolveReferences>>;
      // A chained shot's frame, checked against every master before it is staged.
      const frameIds: string[] = [];
      try {
        if (prepared.chain) frameIds.push(await stageChainFrame(ctx, prepared.chain));
        references = await resolveReferences(ctx, args.references, args.sourceVideo, args.referenceVideos, args.referenceAudios);
      } catch (error) {
        await discardUploads(ctx.env, ctx.agent.user_id, [...castIds, ...frameIds]);
        throw error;
      }
      const staged = (route: CloudJobRequest): CloudJobRequest => ({
        ...route,
        referenceIds: [...castIds, ...frameIds, ...references.referenceIds],
        ...(references.sourceVideoId ? { sourceVideoId: references.sourceVideoId } : {}),
        ...(references.referenceVideoIds.length ? { referenceVideoIds: references.referenceVideoIds } : {}),
        ...(references.referenceAudioIds.length ? { referenceAudioIds: references.referenceAudioIds } : {}),
      });
      return {
        request: staged(request),
        copiedIds: [...castIds, ...frameIds, ...references.copiedIds],
        routing: JSON.stringify(await stagedRouting(ctx, plan, staged)),
      };
    }, plan);
  },
});

/**
 * The routing record, with the fallback route holding the same staged inputs
 * as the chosen one and held to acceptJob's provider checks now, so the
 * Workflow never switches to a route acceptJob would have refused. A fallback
 * that fails them is dropped, and the record says why.
 */
async function stagedRouting(ctx: ToolContext, plan: RoutingPlan, staged: (route: CloudJobRequest) => CloudJobRequest) {
  const fallback = plan.fallback.route;
  if (!fallback) return routingRecord(plan, null, plan.fallback.reason);
  const request = staged(fallback.request);
  try {
    const measured = await assertProviderInputs(ctx.env, ctx.agent.user_id, request);
    const stored = typeof measured === 'number' ? { ...request, values: { ...request.values, sourceDurationSeconds: measured } } : request;
    return routingRecord(plan, stored, plan.fallback.reason);
  } catch (error) {
    const why = error instanceof AccountError ? error.message : 'Its input checks failed.';
    return routingRecord(plan, null, `The fallback route cannot take these inputs: ${why}`);
  }
}

export const finalizeDraft = defineTool({
  name: 'finalize_draft',
  title: 'Finalize a Seedance draft',
  description: 'Render one Seedance 2.5 480p draft at 1080p. This starts a new job and a separate charge against the 24-hour limit. The estimate uses the documented 1080p rate, because Runware does not publish a finalize price. Pass the draft job\'s jobId or its draftId: the length and input mode are taken from that job, and a different durationSeconds or inputMode is refused. A draftId that matches no job on this account is reserved at the longest length and the costliest input mode. Do not resend the prompt or any media. Pass an idempotencyKey you reuse when retrying the same finalize.',
  kind: 'submit',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  input: z.object({
    jobId: z.string().min(1).max(64).optional(),
    draftId: z.string().min(1).max(256).optional(),
    durationSeconds: z.number().min(4).max(30).optional(),
    inputMode: z.enum(['text', 'image', 'frames', 'reference', 'edit']).optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  }).strict(),
  async run(ctx, args) {
    const { env, agent } = ctx;
    if (!enabledProviders(env).includes('runware')) throw new ToolError('provider_unavailable', 'Runware is not available for background generation.');
    if (!(await connectedProviders(env, agent.user_id)).includes('runware')) {
      throw new ToolError('connection_required', 'Ask the person to connect a Runware key on their Scene Assembly account page. Agents cannot add keys.');
    }
    let prompt = 'Finalize Seedance draft';
    let inputMode = args.inputMode;
    let draftId = args.draftId?.trim();
    let modelId = 'bytedance:seedance@2.5';
    let durationSeconds = args.durationSeconds;
    // A bare draftId is resolved to the account's own draft job, so its length and
    // mode come from what was saved rather than from the agent's claim: Runware's
    // finalize sends only the draftId, and a claimed 4 s would reserve a 30 s
    // render at a fraction of its price.
    let jobId = args.jobId;
    if (!jobId && draftId) {
      const match = await env.DB.prepare("SELECT id FROM account_jobs WHERE user_id = ? AND deleted = 0 AND (CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.draftId') END) = ? ORDER BY created_at DESC LIMIT 1")
        .bind(agent.user_id, draftId).first<{ id: string }>();
      jobId = match?.id;
    }
    if (jobId) {
      const savedJob = await getJob(env, jobId, agent.user_id);
      if (!savedJob) throw new ToolError('not_found', 'No job with that id on this account.');
      const saved = JSON.parse(savedJob.request_json) as CloudJobRequest;
      const fromResult = resultDraftId(savedJob.result_json);
      if (!isSeedance25(saved.modelId) || saved.provider !== 'runware' || saved.mediaType !== 'video') {
        throw new ToolError('draft_unavailable', 'Only a Seedance 2.5 draft on Runware can be finalized.');
      }
      if (!fromResult && !draftId) throw new ToolError('draft_unavailable', 'That job has no Seedance draft to finalize. Generate a 480p draft first.');
      if (draftId && fromResult && draftId !== fromResult) throw new ToolError('invalid_field', 'That draft ID does not belong to this job.', { field: 'draftId' });
      if (args.inputMode && args.inputMode !== saved.inputMode) throw new ToolError('invalid_field', 'inputMode is taken from the draft job.', { field: 'inputMode' });
      const savedSeconds = seedanceDraftSeconds(saved.values);
      if (savedSeconds === undefined) {
        throw new ToolError('draft_unavailable', 'That draft has no saved length, so it cannot be priced. Generate a new 480p draft.');
      }
      if (args.durationSeconds !== undefined && Math.abs(args.durationSeconds - savedSeconds) > 1) {
        throw new ToolError('invalid_field', `That draft is ${savedSeconds} seconds. Finalize is priced from the saved length, not ${args.durationSeconds}.`, { field: 'durationSeconds' });
      }
      durationSeconds = savedSeconds;
      draftId = fromResult ?? draftId;
      inputMode = saved.inputMode;
      modelId = saved.modelId;
      if (saved.prompt.trim()) prompt = saved.prompt.trim();
    }
    if (!draftId) throw new ToolError('invalid_field', 'Pass the draft jobId, or the draftId from that job.', { field: 'draftId' });
    if (!jobId) {
      // No saved draft to read (one made outside this account): reserve the most
      // it could cost. A reported provider cost still settles the charge.
      durationSeconds = SEEDANCE_MAX_SECONDS;
      inputMode = costliestFinalizeMode(modelId, draftId);
    }
    if (!inputMode || durationSeconds === undefined) throw new ToolError('invalid_field', 'Pass the draft jobId, or the draftId from that job.', { field: 'draftId' });
    const valuesError = seedanceFinalizeValuesError({ finalize: true, draftId, durationSeconds });
    if (valuesError) throw new ToolError('invalid_field', valuesError, { field: 'durationSeconds' });
    const request: CloudJobRequest = {
      provider: 'runware', modelId, mediaType: 'video', inputMode, prompt,
      values: { finalize: true, draftId, durationSeconds },
      referenceIds: [],
    };
    validateRequest(env, request);
    const estimate = estimateCloudJob(request);
    return submitPrepared(ctx, request, estimate, args.idempotencyKey, async () => ({
      request, copiedIds: [], ownJob: (job) => sameRun(JSON.parse(job.request_json), request),
    }));
  },
});

const SEEDANCE_MAX_SECONDS = 30;
const FINALIZE_MODES = ['text', 'image', 'frames', 'reference', 'edit'] as const;

/** The input mode whose 1080p finalize rate is highest, for a draft with no saved job. */
function costliestFinalizeMode(modelId: string, draftId: string): CloudJobRequest['inputMode'] {
  let costliest: { mode: CloudJobRequest['inputMode']; cost: number } | undefined;
  for (const mode of FINALIZE_MODES) {
    const cost = estimateCloudJob({
      provider: 'runware', modelId, mediaType: 'video', inputMode: mode, prompt: 'Finalize Seedance draft',
      values: { finalize: true, draftId, durationSeconds: SEEDANCE_MAX_SECONDS }, referenceIds: [],
    }).costUsd;
    if (cost !== null && (!costliest || cost > costliest.cost)) costliest = { mode, cost };
  }
  return costliest?.mode ?? 'edit';
}

export const getJobTool = defineTool({
  name: 'get_job',
  title: 'Get a job',
  description: 'A job\'s state and, once it is saved, its outputs with download links that expire in a few minutes. A job generate routed has routing: the route it was given, its fallback, and fallbackOccurred with why when the first provider could not accept it. An output made with characters has match: per character a 0 to 100 score, drifted, and status scored, pending or unavailable. A fill_character_angle job also has fill: whether the image was added to the character (added, pending, refused, not_added or removed) and why. When older library files were removed automatically to make room for this job, purged lists them (assetId, bytes, purgedAt, keptInDrive). Pass waitSeconds (up to 25) to hold the call until the state changes, instead of polling; for a job already saved with a pending score, until the score arrives.',
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ jobId: z.string().min(1).max(64), waitSeconds: z.number().int().min(0).max(25).optional() }),
  async run(ctx, { jobId, waitSeconds = 0 }) {
    const owner = ctx.agent.user_id;
    const notFound = () => new ToolError('not_found', 'No job with that id on this account.');
    let job = await getJob(ctx.env, jobId, owner);
    if (!job) throw notFound();
    const from = job.state;
    const deadline = ctx.now() + waitSeconds * 1000;
    while (!TERMINAL.includes(job.state) && job.state === from && ctx.now() < deadline) {
      await ctx.sleep(Math.min(POLL_MS, deadline - ctx.now()));
      const refreshed = await getJob(ctx.env, jobId, owner);
      // A job removed mid-wait is gone, not merely unchanged: report that
      // rather than keep returning its last state as if the wait continued.
      if (!refreshed) throw notFound();
      job = refreshed;
    }
    const assets = job.state === 'saved' ? await jobAssets(ctx.env, owner, job.id) : [];
    let matches = await rowMatches(ctx.env, owner, assets);
    // A job that was already saved when the call began has nothing left to change but its
    // match scores, so a pending score resolving is what the wait is for.
    if (from === 'saved' && matches.some(match => match?.some(entry => entry.status === 'pending'))) {
      const before = JSON.stringify(matches);
      while (ctx.now() < deadline) {
        await ctx.sleep(Math.min(POLL_MS, deadline - ctx.now()));
        matches = await rowMatches(ctx.env, owner, assets);
        if (JSON.stringify(matches) !== before) break;
      }
    }
    const outputs = await Promise.all(assets.map(async (asset, index) => {
      const access = await mediaAccess(ctx.env, owner, asset.id, 'download');
      const match = matches[index];
      return { assetId: asset.id, kind: asset.kind, mimeType: asset.mime_type, bytes: asset.bytes, ...(match ? { match } : {}), downloadUrl: access.url, expiresAt: access.expiresAt };
    }));
    const fill = await fillView(ctx.env, job, assets);
    // How an agent's job chose its provider, and whether it moved to its fallback.
    const kept = parseRouting(job.routing_json);
    // Older library files removed to make room for this job's reservation or results.
    const purged = await purgesForJob(ctx.env, owner, job.id);
    return {
      structured: { job: jobView(job), outputs, ...(fill ? { fill } : {}), ...(kept ? { routing: recordView(kept, job.provider) } : {}), ...(purged.length ? { purged } : {}) },
      text: `${kept?.attempt ? `${recordSentence(kept).trim()} ` : ''}${fill ? `${fill.message} ` : ''}${job.state === 'saved' ? `Job ${job.id} is saved with ${outputs.length} output${outputs.length === 1 ? '' : 's'}. Call view_asset to look at one.` : `Job ${job.id} is ${job.state}.`}${jobView(job).draftId ? ` draftId is ${jobView(job).draftId}. Call finalize_draft to render it at 1080p; that is a separate charge.` : ''}${outputs.map(output => describeMatches(output.match)).join('')}${describePurged(purged)}`,
      content: outputs.map(output => ({ type: 'resource_link' as const, uri: output.downloadUrl, name: output.assetId, mimeType: output.mimeType })),
    };
  },
});

const LIST_STATES: Record<'active' | 'needs_attention' | 'finished', CloudJobState[]> = {
  // The same four isActiveJob (lib/account/job-status.ts) calls active.
  active: ['queued', 'submitting', 'running', 'saving'],
  needs_attention: ['needs_attention'],
  finished: ['saved', 'failed', 'cancelled'],
};

export const listJobsTool = defineTool({
  name: 'list_jobs',
  title: 'List jobs',
  description: 'This account\'s most recent jobs, newest first, including ones started in the browser. Filter by state: active (still running), needs_attention (stopped and waiting on a decision), finished, or all.',
  kind: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ state: z.enum(['active', 'needs_attention', 'finished', 'all']).optional(), limit: z.number().int().min(1).max(100).optional() }),
  async run(ctx, { state = 'all', limit = 20 }) {
    const jobs = await listJobs(ctx.env, ctx.agent.user_id, { states: state === 'all' ? null : LIST_STATES[state], limit });
    return { structured: { jobs }, text: `${jobs.length} job${jobs.length === 1 ? '' : 's'}.` };
  },
});

const jobId = z.object({ jobId: z.string().min(1).max(64) });

/** Ownership is checked before any state change, so another account's job
 *  always reads not_found rather than leaking a state-conflict refusal. */
async function ownJob(ctx: ToolContext, id: string) {
  const job = await getJob(ctx.env, id, ctx.agent.user_id);
  if (!job) throw new ToolError('not_found', 'No job with that id on this account.');
  return job;
}

export const cancelJob = defineTool({
  name: 'cancel_job',
  title: 'Cancel a job',
  description: 'Cancel a job that is still queued, before the provider has it. Its charge against this agent\'s limit is released. A job the provider already started cannot be cancelled and stays tracked.',
  kind: 'write',
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  input: jobId,
  async run(ctx, args) {
    await ownJob(ctx, args.jobId);
    const job = await cancelQueuedJob(ctx.env, args.jobId, ctx.agent.user_id);
    if (!job) throw new ToolError('not_found', 'No job with that id on this account.');
    return { structured: { job: jobView(job) }, text: `Job ${job.id} is cancelled.` };
  },
});

export const resumeJobTool = defineTool({
  name: 'resume_job',
  title: 'Resume a job',
  description: 'Try again on a job that needs attention, when the reason it stopped can be fixed by trying again (the job\'s failureReason says). Refused for results that cannot be recovered and after three attempts; dismiss_job clears those.',
  // 'submit', not 'write': a successful resume dispatches the provider again,
  // the same paid work generate starts, so it shares generate's 10/minute
  // submission budget rather than the looser 60/minute write bucket.
  kind: 'submit',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  input: jobId,
  async run(ctx, args) {
    const job = await resumeJob(ctx.env, await ownJob(ctx, args.jobId), ctx.agent.user_id);
    return { structured: { job: jobView(job) }, text: `Job ${job.id} is ${job.state} again.` };
  },
});

export const dismissJob = defineTool({
  name: 'dismiss_job',
  title: 'Stop tracking a job',
  description: 'Stop tracking a job that needs attention. The provider may still finish it and charge for it. Pass remove: true to take it off the list as well.',
  kind: 'write',
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({ jobId: z.string().min(1).max(64), remove: z.boolean().optional() }),
  async run(ctx, args) {
    await ownJob(ctx, args.jobId);
    const job = await dismissAttentionJob(ctx.env, args.jobId, ctx.agent.user_id, args.remove === true);
    if (!job) throw new ToolError('not_found', 'No job with that id on this account.');
    return { structured: { job: jobView(job), removed: args.remove === true }, text: `Job ${job.id} is no longer tracked.` };
  },
});
