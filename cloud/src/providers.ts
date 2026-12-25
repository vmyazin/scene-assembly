// cloud/src/providers.ts
import { LOCAL_VIDEO_BASE64 } from './local-video-fixture';
import { falAdapter, kieAdapter, validateQueuedRequest } from './provider-adapters/queued';
import { aggregatorAdapter, validateAggregatorRequest } from './provider-adapters/aggregators';
import { synchronousAdapter, validateSynchronousRequest } from './provider-adapters/synchronous';
import { MAX_JOB_REFERENCE_IDS, type CloudJobFill, type CloudJobRequest } from '../../lib/account/contracts';
import { AccountError, type JobRow } from './jobs';
import { isLocal, type Env } from './security';
import { writeOutput, type ProviderResult } from './assets';
import { resolveFalVariant } from '../../lib/fal/catalog';
import { resolveKieVariant } from '../../lib/kie/catalog';
import { findModel, resolveVideoInput, retiredModelMessage } from '../../lib/providers/catalog';
import { editPromptMode, parseEditReferencePlan } from '../../lib/providers/edit-references';
import { referenceClipsFor } from '../../lib/providers/reference-clips';
import type { ProviderId } from '../../lib/providers/types';
import { inspectPrompt } from '../../lib/moderation/floors';
import { castOf } from './scoring/scores';
import { ANGLE_SLOTS, type ResultCast } from '../../lib/characters/types';

export interface ProviderHandle {
  id: string; protocol?: string; notBefore?:number; sourceMedia?:string; storedMedia?:string[];
  /** Cached character media ids the task was sent (cloud/src/character-media.ts). Never deleted when it ends. */
  castMedia?: string[];
}

/** Shared reference list. A Luma edit may carry up to 64 keyframes; everything else stays at 16. */
export function referenceIdCap(request: { provider?: string; modelId?: string; mediaType?: string; inputMode?: string }): number {
  if (request.provider !== 'fal' || request.inputMode !== 'edit' || request.mediaType !== 'video' || typeof request.modelId !== 'string') return MAX_JOB_REFERENCE_IDS;
  try {
    const max = resolveFalVariant(request.modelId, 'video', 'edit').edit?.references?.keyframes?.max;
    if (typeof max === 'number' && max > MAX_JOB_REFERENCE_IDS) return max;
  } catch { /* an unknown model keeps the shared cap */ }
  return MAX_JOB_REFERENCE_IDS;
}

function idList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10 || value.some((id) => typeof id !== 'string' || !id || id.length > 128)) {
    throw new AccountError(`Invalid ${label}.`, 400, 'invalid_request');
  }
  return value;
}
export interface GenerationAdapter {
  recover?(env: Env, job: JobRow): Promise<ProviderResult | undefined>;
  submit(env: Env, job: JobRow): Promise<{handle?:ProviderHandle; result?:ProviderResult}>;
  /** `reason` is the provider's own words for a refusal. It is the most
   *  actionable thing a stopped row can show, and it is the only string in this
   *  contract we did not write, so the runner puts it through
   *  `sanitizeProviderMessage` before it reaches D1. */
  poll(env: Env, job: JobRow, handle: ProviderHandle): Promise<{state:'running'|'failed'|'success'; result?:ProviderResult; reason?:string}>;
}
// Production providers are added only after contract verification. A local fake
// exercises the complete durable flow without calling or charging any vendor.
const localAdapter:GenerationAdapter={
  async submit(env){return {handle:{id:crypto.randomUUID(),...(env.DEV_FAKE_GENERATION==='1'?{notBefore:Date.now()+10000}:{})}};},
  async poll(env,job,handle){
    if(handle.notBefore&&Date.now()<handle.notBefore)return {state:'running'};
    if(!isLocal(env))throw new Error('Local adapter unavailable');
    const key=`accounts/${job.user_id}/jobs/${job.id}/0`;
    const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='),c=>c.charCodeAt(0));
    const edit=JSON.parse(job.request_json).inputMode==='edit';
    const bytes=edit?Uint8Array.from(atob(LOCAL_VIDEO_BASE64),c=>c.charCodeAt(0)):png;
    const mimeType=edit?'video/mp4':'image/png';
    if(!await env.ASSETS!.head(key))await writeOutput(env,key,bytes,mimeType);
    return {state:'success',result:{sources:[{objectKey:key,mimeType}]}};
  },
};
/** Every provider that can run a background job. `local-test` is excluded on
 *  purpose: it is the local fixture and is reached through its own branch below.
 *  One list, so a provider added to the union cannot be silently missing from the
 *  deployed configuration — `tests/providers-config.test.ts` compares the two. */
export const CLOUD_PROVIDERS = ['fal','kie','runware','atlas','comet','piapi','gemini','cloudflare','pollinations'] as const;
type EnabledProvider = typeof CLOUD_PROVIDERS[number];
export function enabledProviders(env:Env):CloudJobRequest['provider'][] {
  if(isLocal(env)&&env.DEV_FAKE_GENERATION==='1')return [...CLOUD_PROVIDERS];
  return (env.CLOUD_GENERATION_PROVIDERS||'').split(',').map(p=>p.trim()).filter((p):p is EnabledProvider=>(CLOUD_PROVIDERS as readonly string[]).includes(p));
}
export function adapterFor(env:Env,provider:CloudJobRequest['provider']):GenerationAdapter {
  if(provider==='local-test'&&isLocal(env))return localAdapter;
  if(enabledProviders(env).includes(provider)){
    if(isLocal(env)&&env.DEV_FAKE_GENERATION==='1')return localAdapter;
    if(provider==='fal')return falAdapter;
    if(provider==='kie')return kieAdapter;
    if(provider==='runware'||provider==='atlas'||provider==='comet'||provider==='piapi')return aggregatorAdapter;
    if(provider==='gemini'||provider==='cloudflare'||provider==='pollinations')return synchronousAdapter;
  }
  throw new AccountError('Background generation for this provider is not enabled yet. Continue with the existing browser workflow.',409,'provider_unavailable');
}

/** Relight has no prompt. Recast and Kie Wan treat it as optional. */
function editPromptMayBeEmpty(r: Partial<CloudJobRequest>): boolean {
  if (r.inputMode !== 'edit' || typeof r.modelId !== 'string') return false;
  try {
    if (r.provider === 'fal') return editPromptMode(resolveFalVariant(r.modelId, r.mediaType === 'image' ? 'image' : 'video', 'edit').edit?.references) !== 'required';
    if (r.provider === 'kie') return editPromptMode(resolveKieVariant(r.modelId, 'edit').edit?.references) !== 'required';
  } catch { return false; }
  const catalog = (['runware', 'atlas', 'comet', 'piapi'] as const).find((id) => id === r.provider);
  return catalog ? editPromptMode(findModel(catalog, r.modelId)?.videoEdit?.references) !== 'required' : false;
}

/**
 * The cast a browser sent with its job, kept so the saved result can be
 * scored and rerolled. Read through `castOf` and bounded further: it is
 * stored as given, so nothing in it may grow without limit.
 */
function requestCast(r: Partial<CloudJobRequest>): ResultCast | null {
  const cast = castOf(r);
  if (!cast) return null;
  return {
    prompt: cast.prompt.slice(0, 20000),
    members: cast.members.map((member) => ({
      ...member,
      name: member.name.slice(0, 120),
      handle: member.handle.slice(0, 64),
      ...(member.lookId !== undefined ? { lookId: member.lookId.slice(0, 64) } : {}),
      viewIds: member.viewIds.slice(0, 16).map((id) => id.slice(0, 64)),
    })),
    ...(cast.chain ? { chain: cast.chain } : {}),
  };
}

/**
 * A fill run's target (`CloudJobRequest.fill`): an image job whose cast is
 * exactly that one character, so the saved image is scored against its master.
 * Anything else is dropped, never refused: only an agent's job ever acts on it
 * (cloud/src/scoring/fill.ts), and only with that agent's permission.
 */
function requestFill(r: Partial<CloudJobRequest>, cast: ResultCast | null): CloudJobFill | null {
  const fill = r.fill as Partial<CloudJobFill> | undefined;
  if (!fill || typeof fill !== 'object' || r.mediaType !== 'image') return null;
  if (typeof fill.characterId !== 'string' || !(ANGLE_SLOTS as readonly unknown[]).includes(fill.slot)) return null;
  if (cast?.members.length !== 1 || cast.members[0].characterId !== fill.characterId) return null;
  return { characterId: fill.characterId, slot: fill.slot as CloudJobFill['slot'] };
}

/**
 * A chained shot keeps the earlier shot's frame right after the cast's images
 * (`ResultChain`). Refused when there is no image there, and for tier 2 unless
 * the Model's catalog entry `combinesWithFrames`: the vendor pages for the
 * other Models say a first frame "cannot be used with" reference images.
 */
function chainError(request: CloudJobRequest): string | null {
  const chain = request.cast?.chain;
  if (!chain) return null;
  const castImages = request.cast!.members.reduce((total, member) => total + member.viewIds.length, 0);
  if (request.inputMode !== 'reference' || request.mediaType !== 'video' || request.referenceIds.length <= castImages) return 'A chained shot needs the frame it continues from after the character images.';
  if (chain.tier === 'first-frame') {
    const catalog = (['runware', 'atlas', 'comet', 'piapi'] as const).find((id) => id === request.provider);
    if (catalog !== 'runware' || resolveVideoInput(catalog, request.modelId, 'reference')?.combinesWithFrames !== true) {
      return 'This model cannot open on a frame and take character references in one request.';
    }
  }
  return null;
}

/**
 * Checks a new job before anything is reserved. Only at acceptance: a job
 * already submitted is polled and settled from its stored request and never
 * comes back here, so a FLUX.1 [schnell] job accepted before its removal
 * instant still finishes and is billed as FLUX.1 [schnell]. `at` is the time
 * the request is judged for (the MCP tool's clock, or now).
 */
export function validateRequest(env:Env,value:unknown,at=Date.now()):CloudJobRequest {
  if(!value||typeof value!=='object')throw new AccountError('Invalid generation request.',400,'invalid_request');
  const r=value as Partial<CloudJobRequest>;
  if(typeof r.prompt!=='string'||(!r.prompt.trim()&&!editPromptMayBeEmpty(r))||r.prompt.length>20000||typeof r.modelId!=='string'||r.modelId.length>256||!['image','video'].includes(r.mediaType||'')||!['text','image','frames','reference','edit'].includes(r.inputMode||'')||!Array.isArray(r.referenceIds)||r.referenceIds.length>referenceIdCap(r)||r.referenceIds.some(id=>typeof id!=='string'||id.length>128)||!r.values||typeof r.values!=='object'||Array.isArray(r.values)||Object.keys(r.values).length>64||Object.values(r.values).some(v=>!['string','boolean','number'].includes(typeof v)||typeof v==='number'&&!Number.isFinite(v)||typeof v==='string'&&v.length>2048))throw new AccountError('Invalid generation settings.',400,'invalid_request');
  if(isLocal(env)&&env.DEV_FAKE_GENERATION==='1'&&r.mediaType!=='image'&&r.inputMode!=='edit')throw new AccountError('The local fixture currently supports image generation only.',409,'local_fixture_mode');
  if(r.sourceVideoId!==undefined&&(typeof r.sourceVideoId!=='string'||!r.sourceVideoId||r.sourceVideoId.length>128||r.inputMode!=='edit'))throw new AccountError('Invalid source video.',400,'invalid_request');
  const referenceVideoIds = idList(r.referenceVideoIds, 'reference video');
  const referenceAudioIds = idList(r.referenceAudioIds, 'reference audio');
  // Finalize keeps the draft prompt as a library label and does not send it.
  // The block does not depend on moderation level (a minor mention alone is
  // allowed; a minor plus a suggestive term is blocked at every level), so a
  // draft that was accepted can still be finalized, and a disallowed label
  // is still refused.
  const floor = inspectPrompt(r.prompt!, r.values!.moderation);
  if (floor.blocked) throw new AccountError(floor.message ?? 'This request is not allowed.', 400, 'content_floor');
  // References and a minor mention keep the provider payload on Standard.
  // The key stays only when the route accepts it; validators reject it elsewhere.
  const hasReferences = r.referenceIds!.length > 0 || Boolean(r.sourceVideoId) || referenceVideoIds.length > 0 || referenceAudioIds.length > 0;
  const values = (floor.forceStandard || hasReferences) && r.values!.moderation === 'relaxed'
    ? { ...r.values!, moderation: 'standard' as const }
    : r.values!;
  let editReferencePlan;
  if (r.editReferencePlan !== undefined) {
    if (r.inputMode !== 'edit') throw new AccountError('Invalid edit references.', 400, 'invalid_request');
    try { editReferencePlan = parseEditReferencePlan(r.editReferencePlan, r.referenceIds!.length); }
    catch (error) { throw new AccountError(error instanceof Error ? error.message : 'Invalid edit references.', 400, 'invalid_request'); }
  }
  const request: CloudJobRequest = {provider:r.provider!,modelId:r.modelId!,mediaType:r.mediaType as 'image'|'video',inputMode:r.inputMode as CloudJobRequest['inputMode'],prompt:r.prompt!.trim(),values,referenceIds:r.referenceIds!,...(r.sourceVideoId?{sourceVideoId:r.sourceVideoId}:{}),...(referenceVideoIds.length?{referenceVideoIds}:{}),...(referenceAudioIds.length?{referenceAudioIds}:{}),...(editReferencePlan?{editReferencePlan}:{})};
  const cast = requestCast(r);
  if (cast) request.cast = cast;
  const fill = requestFill(r, cast);
  if (fill) request.fill = fill;
  const chained = chainError(request);
  if (chained) throw new AccountError(chained, 400, 'invalid_settings');
  // fal, Kie and the synchronous adapters never look at these ids. inputUrls
  // would then hand a clip to them as another image on a paid run. Only a
  // catalog model that declares referenceClips for this mode may carry them.
  // Atlas Wan edit is the exception: one driving audio clip, no reference video.
  const atlasDrivingAudio = request.provider === 'atlas' && request.inputMode === 'edit' && referenceVideoIds.length === 0 && referenceAudioIds.length === 1 && Boolean(findModel('atlas', request.modelId)?.videoEdit?.references?.audio);
  if ((referenceVideoIds.length > 0 || referenceAudioIds.length > 0) && !atlasDrivingAudio) {
    const catalogProvider = (['runware', 'atlas', 'comet', 'piapi'] as const satisfies readonly ProviderId[]).find((id) => id === request.provider);
    const model = catalogProvider ? findModel(catalogProvider, request.modelId) : undefined;
    if (!referenceClipsFor(model, request.inputMode)) {
      throw new AccountError(model ? `${model.label} does not take reference video or audio.` : 'This model does not take reference video or audio.', 400, 'invalid_settings');
    }
  }
  adapterFor(env,request.provider);
  if(request.provider==='fal'||request.provider==='kie')validateQueuedRequest(request);
  if(request.provider==='runware'||request.provider==='atlas'||request.provider==='comet'||request.provider==='piapi'){
    // Past its dated retirement the vendor no longer serves the model, so the
    // job would be reserved and then fail. A stale tab or an agent gets the
    // successor's name instead. Not a remap: the person priced the old model.
    const retired=retiredModelMessage(request.provider,request.modelId,at);
    if(retired)throw new AccountError(retired,400,'invalid_settings');
    validateAggregatorRequest(request);
  }
  if(request.provider==='gemini'||request.provider==='cloudflare'||request.provider==='pollinations')validateSynchronousRequest(request);
  return request;
}
