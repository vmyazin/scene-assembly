// cloud/src/assets.ts
import type { CloudAsset, CloudJobRequest } from '../../lib/account/contracts';
import { cleanTitle, type ClipOrigin } from '../../lib/youtube/clip';
import { AccountError, type JobRow } from './jobs';
import type { Env } from './security';
import { AVAILABLE_CAPACITY, OVERFLOW_TTL_MS, promoteTemporaryAsset } from './retention';
import { deleteQueuedObject } from './cleanup';
import { assetDeletionStatements } from './asset-deletion';
import { freeRoomForResult } from './purge';
import { peekMediaType } from './media-type';
import { acceptedResultUrl, providerBrowserUrl } from '../../lib/account/result-location';
import { isStageableInputMime } from '../../lib/providers/input-mimes';
import { isRating, type Rating } from '../../lib/results/rating';

export const MAX_OUTPUT_BYTES = 1_000_000_000;
export const MAX_JOB_OUTPUTS = 8;
export const MAX_JOB_OUTPUT_BYTES = 1_000_000_000;
export interface AssetRow { id: string; user_id: string; job_id: string | null; object_key: string; kind: 'image'|'video'; mime_type: string; bytes: number; metadata_json: string; created_at: number; deleted: number; expires_at?:number|null; agent_id?: string | null; agent_name?: string | null; rating?: string | null }
export interface ResultSource { url?: string; objectKey?: string; mimeType?: string }
export interface ProviderResult { sources: ResultSource[]; cost?: number; usage?: { promptTokens: number; outputTokens: number }; draftId?: string }
export const isSupportedOutputMime = (mimeType:string) => /^(image\/(png|jpeg|webp|avif)|video\/(mp4|webm))$/.test(mimeType);
/** Uploads use the shared stageable list. Results stay on `isSupportedOutputMime`, which rejects audio and QuickTime. */
export const isSupportedInputMime = isStageableInputMime;
/** `draftId` is stored beside the request and lifted off so metadata stays a CloudJobRequest. */
/** Only a well-formed origin reaches the browser: it is shown as text and as a link. */
function clipOrigin(value: unknown): ClipOrigin | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { site, videoId, startSeconds, endSeconds, title } = value as Record<string, unknown>;
  if (site !== 'youtube' || typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) || typeof startSeconds !== 'number' || typeof endSeconds !== 'number') return undefined;
  return { site, videoId, startSeconds, endSeconds, title: cleanTitle(title) };
}
export function assetView(row: AssetRow): CloudAsset {
  const stored = JSON.parse(row.metadata_json) as CloudJobRequest & { draftId?: unknown; origin?: unknown };
  const draftId = typeof stored.draftId === 'string' && stored.draftId ? stored.draftId : undefined;
  if (draftId) delete stored.draftId;
  const origin = clipOrigin(stored.origin);
  delete stored.origin;
  return { id:row.id, jobId:row.job_id, kind:row.kind, mimeType:row.mime_type, bytes:row.bytes, createdAt:row.created_at, metadata:stored, ...(draftId ? { draftId } : {}), ...(origin ? { origin } : {}), ...(row.expires_at?{expiresAt:row.expires_at}:{}), ...(row.agent_id?{startedBy:{agentId:row.agent_id,name:row.agent_name??null}}:{}), ...(isRating(row.rating)?{rating:row.rating}:{}) };
}
export async function getAsset(env:Env,id:string,owner:string) { return env.DB.prepare('SELECT a.*,r.expires_at FROM account_assets a LEFT JOIN account_asset_retention r ON r.asset_id=a.id WHERE a.id = ? AND a.user_id = ? AND a.deleted = 0 AND (r.expires_at IS NULL OR r.expires_at>?)').bind(id,owner,Date.now()).first<AssetRow>(); }
/** What a saved job produced, in the order it was written. */
export async function jobAssets(env:Env,owner:string,jobId:string) {
  return (await env.DB.prepare('SELECT a.*,r.expires_at FROM account_assets a LEFT JOIN account_asset_retention r ON r.asset_id=a.id WHERE a.user_id=? AND a.job_id=? AND a.deleted=0 AND (r.expires_at IS NULL OR r.expires_at>?) ORDER BY a.created_at,a.id').bind(owner,jobId,Date.now()).all<AssetRow>()).results;
}

/** Every redirect passes the same policy as the original provider result. */
export function safeResultUrl(value:string): URL {
  const url=acceptedResultUrl(value);
  if(!url){
    const host=providerBrowserUrl(value)?.hostname;
    throw new AccountError(host?`Automatic saving does not support the download host ${host}.`:'The provider download address did not pass HTTPS and public-host checks.',502,'result_location');
  }
  return url;
}
async function fetchOutput(url:string):Promise<Response> {
  let target=safeResultUrl(url);
  for(let i=0;i<4;i++) {
    const response=await fetch(target,{redirect:'manual',signal:AbortSignal.timeout(120_000)});
    if([301,302,303,307,308].includes(response.status)) { const next=response.headers.get('location'); await response.body?.cancel(); if(!next)break; target=safeResultUrl(new URL(next,target).href); continue; }
    // Split on purpose: a link the provider has already expired answers the
    // same way on every resume, so it is not the retryable "transfer broke"
    // case the single `save_failed` code used to lump it in with.
    if(!response.ok || !response.body)throw new AccountError(`Provider download returned HTTP ${response.status}${!response.body?' with no file body':''}.`,502,[403,404,410].includes(response.status)?'result_link_expired':'save_failed');
    return response;
  }
  throw new AccountError('Provider returned too many redirects.',502,'result_location');
}
export async function writeOutput(env:Env,key:string,body:ReadableStream<Uint8Array>|Uint8Array,mimeType:string,maxBytes=MAX_OUTPUT_BYTES,role:'output'|'input'='output') {
  if(!env.ASSETS)throw new Error('Asset storage is unavailable');
  // Results stay on the output allowlist. Widening that list would let a
  // reference WAV through result capture, which has no audio asset kind.
  if(role==='input'? !isSupportedInputMime(mimeType) : !isSupportedOutputMime(mimeType))throw new AccountError('Unsupported generated file type.',502,'result_type');
  let length=0;
  const input=body instanceof Uint8Array ? new ReadableStream<Uint8Array>({start(controller){controller.enqueue(body);controller.close();}}) : body;
  const bounded=input.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({transform(chunk,controller){length+=chunk.byteLength;if(length>maxBytes)throw new AccountError('Generated file exceeds the supported transfer limit.',502,'result_size');controller.enqueue(chunk);}}));
  // R2.put needs known length for a stream. Multipart keeps memory bounded and
  // leaves the object invisible until all parts have been uploaded.
  const upload=await env.ASSETS.createMultipartUpload(key,{httpMetadata:{contentType:mimeType}});
  const reader=bounded.getReader();
  const parts:R2UploadedPart[]=[];
  const partSize=8*1024*1024;
  let pending=new Uint8Array(partSize), used=0;
  try {
    while(true){
      const {value,done}=await reader.read();if(done)break;
      let offset=0;
      while(offset<value.length){const count=Math.min(partSize-used,value.length-offset);pending.set(value.subarray(offset,offset+count),used);used+=count;offset+=count;if(used===partSize){parts.push(await upload.uploadPart(parts.length+1,pending));pending=new Uint8Array(partSize);used=0;}}
    }
    if(length===0)throw new Error('Empty result');
    if(used)parts.push(await upload.uploadPart(parts.length+1,pending.slice(0,used)));
    return await upload.complete(parts);
  }catch(error){await reader.cancel().catch(()=>{});await upload.abort().catch(()=>{});throw error;}
}
export async function captureResult(env:Env,job:JobRow,result:ProviderResult) {
  if(!env.ASSETS)throw new Error('Asset storage is unavailable');
  if(result.sources.length===0||result.sources.length>MAX_JOB_OUTPUTS)throw new AccountError('Unsupported number of results.',502,'result_count');
  const request=JSON.parse(job.request_json) as CloudJobRequest;
  const metadataJson = result.draftId ? JSON.stringify({ ...request, draftId: result.draftId }) : job.request_json;
  let totalBytes=0;
  for(let i=0;i<result.sources.length;i++){
    const id=`${job.id}-${i}`, source=result.sources[i], key=`accounts/${job.user_id}/jobs/${job.id}/${i}`;
    const existing=await env.DB.prepare('SELECT a.bytes,a.deleted,r.expires_at FROM account_assets a LEFT JOIN account_asset_retention r ON r.asset_id=a.id WHERE a.id=?').bind(id).first<{bytes:number;deleted:number;expires_at:number|null}>();
    if(existing){
      totalBytes+=existing.bytes;
      // A resumed save of a temporary result: make its room from the oldest files first.
      if(!existing.deleted&&existing.expires_at){await freeRoomForResult(env,job.id,existing.bytes);await promoteTemporaryAsset(env,job,id,existing.bytes);}
      continue; // Includes tombstones: never resurrect a deleted asset.
    }
    let object=await env.ASSETS.head(key);
    let storedMime=object?.httpMetadata?.contentType||source.mimeType;
    if(!object){
      if(source.objectKey){
        if(source.objectKey!==key)throw new AccountError('Invalid staged result.',502,'staged_missing');
        throw new AccountError('The staged result is no longer in storage.',502,'staged_missing');
      }
      if(!source.url)throw new AccountError('The provider reported success without a result to fetch.',502,'result_missing');
      const response=await fetchOutput(source.url);
      let mime=(response.headers.get('content-type')||source.mimeType||'').split(';')[0].trim().toLowerCase();
      let body=response.body!;
      // A label that does not name the job's kind of file is not trusted either
      // way: some storage serves finished files as application/octet-stream
      // (Atlas's bucket did, 2026-09-29), so the bytes decide.
      if(!mime.startsWith(`${request.mediaType}/`)){
        const peeked=await peekMediaType(body.getReader());
        body=peeked.body;
        if(!peeked.mimeType?.startsWith(`${request.mediaType}/`)){await body.cancel().catch(()=>{});throw new AccountError('The provider returned a different kind of file than this job asked for.',502,'result_type');}
        mime=peeked.mimeType;
      }
      // Multipart completion can omit httpMetadata even though R2 stored it.
      // Keep the MIME that passed writeOutput validation for the D1 asset row.
      storedMime=mime;
      object=await writeOutput(env,key,body,mime,MAX_JOB_OUTPUT_BYTES-totalBytes);
    }
    if(object.size<=0)throw new AccountError('The stored result is empty.',502,'result_empty');
    totalBytes+=object.size;
    if(totalBytes>MAX_JOB_OUTPUT_BYTES)throw new AccountError('This job exceeds the supported total output size.',502,'result_size');
    // A result that would not fit takes its room from the oldest library files first
    // (cloud/src/purge.ts), so it lands in the library instead of temporary overflow.
    // Never this job's own outputs; when the room cannot be made, nothing is purged and
    // the batch below keeps it temporary exactly as before.
    await freeRoomForResult(env,job.id,object.size);
    // The marker is the insert itself. Replays cannot count the same object twice.
    // If deletion raced the transfer, this inserts nothing; cleanup removes the orphan.
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO account_asset_retention (asset_id,expires_at) SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM account_assets WHERE id=?) AND EXISTS (SELECT 1 FROM account_jobs WHERE id=? AND deleted=0 AND state NOT IN ('failed','cancelled')) AND NOT EXISTS (${AVAILABLE_CAPACITY})`).bind(id,Date.now()+OVERFLOW_TTL_MS,id,job.id,job.id,object.size),
      env.DB.prepare(`UPDATE account_storage SET used_bytes = used_bytes + ? WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM account_assets WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM account_asset_retention WHERE asset_id=?) AND EXISTS (SELECT 1 FROM account_jobs WHERE id = ? AND deleted = 0 AND state NOT IN ('failed','cancelled'))`).bind(object.size,job.user_id,id,id,job.id),
      env.DB.prepare(`INSERT OR IGNORE INTO account_assets (id,user_id,job_id,object_key,kind,mime_type,bytes,metadata_json,created_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM account_jobs WHERE id = ? AND deleted = 0 AND state NOT IN ('failed','cancelled'))`)
        .bind(id,job.user_id,job.id,key,request.mediaType,storedMime||object.httpMetadata?.contentType||'application/octet-stream',object.size,metadataJson,Date.now(),job.id),
    ]);
    // A concurrent deletion can win after this transfer started. Queue the
    // newly finished object too, even if an earlier delete already drained.
    const visible=await env.DB.prepare('SELECT id FROM account_assets WHERE id=? AND deleted=0').bind(id).first();
    if(!visible){
      await env.DB.prepare('INSERT OR IGNORE INTO account_object_deletions (object_key,created_at) VALUES (?,?)').bind(key,Date.now()).run();
    }
  }
  const temporary=await env.DB.prepare('SELECT 1 FROM account_asset_retention r JOIN account_assets a ON a.id=r.asset_id WHERE a.job_id=? AND a.deleted=0 LIMIT 1').bind(job.id).first();
  if(temporary)throw new AccountError('Free space and resume saving. These results are temporarily downloadable for 24 hours.',409,'storage_full');
}
/** Owner-scoped, so one account can never rate another's asset. `null` clears it. */
export async function setAssetRating(env:Env,id:string,owner:string,rating:Rating|null) {
  await env.DB.prepare('UPDATE account_assets SET rating=? WHERE id=? AND user_id=? AND deleted=0').bind(rating,id,owner).run();
}
export async function deleteAsset(env:Env,id:string,owner:string) {
  await env.DB.batch(assetDeletionStatements(env.DB,id,owner,Date.now()));
  const row=await env.DB.prepare('SELECT object_key FROM account_assets WHERE id = ? AND user_id = ? AND deleted = 1').bind(id,owner).first<{object_key:string}>();
  if(row)await deleteQueuedObject(env,row.object_key);
}
