import { canRetryResultLocation, resultRecovery } from './result-recovery';
import { mediaAccess } from './media';
export { byteRange } from './range';
import { currentAccount } from './sessions';
import { json, type Env } from './security';
import { acceptJob, AccountError, cancelQueuedJob, dismissAttentionJob, dispatchJob, getJob, jobView, removeFinishedJob, type JobRow } from './jobs';
import { adapterFor, validateRequest } from './providers';
import { enforceRelaxedConsent, recordRelaxedConsent } from './relaxed-consent';
import { RELAXED_POLICY_VERSION } from '../../lib/moderation/level';
import { isRecoverable, MAX_RESUME_ATTEMPTS } from './failure';
import { assetView, deleteAsset, getAsset, setAssetRating, type AssetRow } from './assets';
import { isRating, isRatingFilter } from '../../lib/results/rating';
import { DEFAULT_ASSET_SORT, isAssetSort, type AssetSort } from '../../lib/account/library-sort';
import type { CloudJobState, CloudJobView, CloudProvider } from '../../lib/account/contracts';
import { assetMatches, recordBrowserMatches } from './scoring/scores';

export async function jobRoutes(request:Request,env:Env):Promise<Response|null>{
  const path=new URL(request.url).pathname;
  if(!/^\/api\/account\/(jobs|assets|storage|relaxed-consent|model-votes)(\/|$)/.test(path))return null;
  const account=await currentAccount(request,env);
  if(!account)return json({error:'Sign in to access your cloud workspace.'},401);
  try{
    if(path==='/api/account/storage'&&request.method==='GET'){
      const storage=await env.DB.prepare('SELECT limit_bytes AS limitBytes, used_bytes AS usedBytes, reserved_bytes AS reservedBytes, active_jobs AS activeJobs FROM account_storage WHERE user_id = ?').bind(account.id).first();
      // For the library's auto-purge line: whether removed files have a Google Drive copy to
      // be kept in. One primary-key read, so the library needs no second request for it.
      const backup=await env.DB.prepare('SELECT 1 AS connected FROM account_backups WHERE user_id = ?').bind(account.id).first();
      return json({storage:{...(storage||{limitBytes:1_000_000_000,usedBytes:0,reservedBytes:0,activeJobs:0}),backupConnected:Boolean(backup)}});
    }
    if(path==='/api/account/relaxed-consent'&&request.method==='POST'){
      const body=await request.json().catch(()=>null) as {ageConfirmed?: unknown; policyVersion?: unknown} | null;
      if(!body || body.ageConfirmed !== true || body.policyVersion !== RELAXED_POLICY_VERSION){
        return json({error:'Confirm that you are 18 or older to turn on Relaxed filter.'},400);
      }
      try {
        await recordRelaxedConsent(env, account.id, RELAXED_POLICY_VERSION);
      } catch {
        return json({error:'Relaxed filter confirmation could not be saved.'},500);
      }
      return json({ok:true, policyVersion: RELAXED_POLICY_VERSION});
    }
    if(path==='/api/account/jobs'&&request.method==='POST'){
      const text=await request.text();if(text.length>40000)return json({error:'Request is too large.'},413);
      const body=JSON.parse(text);
      if(!body||typeof body!=='object')return json({error:'Invalid request.'},400);
      const settings=await enforceRelaxedConsent(env, account.id, validateRequest(env,body.request));
      const job=await acceptJob(env,account.id,body.token,settings);
      // Acceptance is durable even when dispatch fails. Scheduled reconciliation repairs it.
      if(!job.dispatched)await dispatchJob(env,job).catch(()=>{});
      return json({job:jobView(job)},202);
    }
    if(path==='/api/account/jobs'&&request.method==='GET')return json({accountId:account.id,jobs:await listJobs(env,account.id,{states:null,limit:100})});
    const jobMatch=path.match(/^\/api\/account\/jobs\/([a-zA-Z0-9-]+)(\/(?:resume|cancel|dismiss|recovery))?$/);
    if(jobMatch){
      const job=await getJob(env,jobMatch[1],account.id);if(!job)return json({error:'Job not found.'},404);
      if(request.method==='GET'&&jobMatch[2]==='/recovery'){
        if(job.state!=='needs_attention'||job.failure_reason!=='result_location')return json({error:'This job does not need download recovery.'},409);
        return json(resultRecovery(job));
      }
      if(request.method==='GET'&&!jobMatch[2])return json({job:jobView(job)});
      // Removal is the last step of a finished job, never a way out of a live
      // one: `removeFinishedJob` rejects anything still holding a reservation.
      if(request.method==='DELETE'&&!jobMatch[2]){await removeFinishedJob(env,job.id,account.id);return json({ok:true});}
      if(request.method==='POST'&&jobMatch[2]==='/cancel'){
        const cancelled=await cancelQueuedJob(env,job.id,account.id);
        if(!cancelled)return json({error:'Job not found.'},404);
        return json({job:jobView(cancelled)});
      }
      if(request.method==='POST'&&jobMatch[2]==='/dismiss'){
        // `remove` is opt-in from the body rather than the default, so the two
        // halves of this app can deploy in either order: an older browser that
        // sends nothing still gets the two-step behaviour it knows how to
        // render, and a newer one talking to an older Worker has its flag
        // ignored rather than rejected.
        const body=await request.text().then(text=>text?JSON.parse(text):{}).catch(()=>{throw new AccountError('Invalid request.',400,'invalid_request');});
        const dismissed=await dismissAttentionJob(env,job.id,account.id,body?.remove===true);
        if(!dismissed)return json({error:'Job not found.'},404);
        return json({job:jobView(dismissed),removed:body?.remove===true});
      }
      if(request.method==='POST'&&jobMatch[2]==='/resume')return json({job:jobView(await resumeJob(env,job,account.id))},202);
    }
    if(path==='/api/account/assets'&&request.method==='GET'){
      const params=new URL(request.url).searchParams;
      const page=await listAssets(env,account.id,{kind:params.get('kind'),cursor:params.get('cursor'),temporaryOnly:params.get('temporary')==='1',rating:params.get('rating'),provider:params.get('provider'),modelId:params.get('model'),sort:params.get('sort')});
      // `match` is attached here, not inside listAssets, which the agents' list_assets
      // also returns verbatim: an agent reads scores in its own shape (agentMatches).
      return json({accountId:account.id,...page,assets:await assetMatches(env,account.id,page.assets)});
    }
    if(path==='/api/account/model-votes'&&request.method==='GET')return json({accountId:account.id,votes:await modelVotes(env,account.id)});
    const assetMatch=path.match(/^\/api\/account\/assets\/([a-zA-Z0-9-]+)(\/(?:content|access|rating|match))?$/);
    if(assetMatch){
      const asset=await getAsset(env,assetMatch[1],account.id);if(!asset)return json({error:'Asset not found.'},404);
      if(request.method==='DELETE'&&!assetMatch[2]){await deleteAsset(env,asset.id,account.id);return json({ok:true});}
      if(request.method==='POST'&&assetMatch[2]==='/rating'){
        const body=await request.json().catch(()=>{throw new AccountError('Invalid request.',400,'invalid_request');}) as {rating?:unknown};
        const rating=body?.rating===null?null:isRating(body?.rating)?body.rating:undefined;
        if(rating===undefined)throw new AccountError('Unsupported rating.',400,'invalid_request');
        await setAssetRating(env,asset.id,account.id,rating);
        return json({asset:(await assetMatches(env,account.id,[assetView({...asset,rating})]))[0]});
      }
      // The lazy in-browser scorer's write path: a result the studio started, or
      // one the scorer container missed, is scored by the browser that shows it.
      // Numbers only; a row that already has a score keeps it.
      if(request.method==='POST'&&assetMatch[2]==='/match'){
        const body=await request.json().catch(()=>{throw new AccountError('Invalid request.',400,'invalid_request');});
        await recordBrowserMatches(env,account.id,asset.id,body);
        return json({asset:(await assetMatches(env,account.id,[assetView(asset)]))[0]});
      }
      if(request.method==='POST'&&assetMatch[2]==='/access')return json(await mediaAccess(env,account.id,asset.id,'download'));
      if(request.method==='GET'&&assetMatch[2]==='/content'){
        const access=await mediaAccess(env,account.id,asset.id,'download');
        return new Response(null,{status:302,headers:{Location:access.url,'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
      }
    }
    return json({error:'Not found.'},404);
  }catch(error){if(error instanceof AccountError)return json({error:error.message,code:error.code},error.status);if(error instanceof SyntaxError)return json({error:'Invalid request.'},400);throw error;}
}

/** The resume decision, shared by the account route and the agent tool, so the
 *  refusals a person reads and the ones an agent reads are the same checks. */
export async function resumeJob(env:Env,job:JobRow,owner:string):Promise<JobRow>{
  let recovered=false;
  if(job.state==='needs_attention'&&!job.provider_task&&!job.result_json){
    const result=await adapterFor(env,job.provider).recover?.(env,job);
    if(result){
      job.result_json=JSON.stringify(result);
      recovered=true;
      await env.DB.prepare("UPDATE account_jobs SET result_json=? WHERE id=? AND state='needs_attention' AND deleted=0").bind(job.result_json,job.id).run();
    }
  }
  if(job.state!=='needs_attention'||(!job.provider_task&&!job.result_json))throw new AccountError('This submission needs provider reconciliation before it can be resumed.',409,'reconciliation_required');
  // Two refusals the account page used to make people discover by
  // clicking. A provider link that has expired answers the same way on
  // every attempt, so resuming is not a slower path to the result — it is
  // the same failure with a fresh timestamp. A recovery that just found a
  // staged output is exempt: the reason on the row describes the
  // submission that was lost, not the save that is now possible. A blocked
  // location can also recover after the capture policy has approved its host.
  if(!recovered&&!canRetryResultLocation(job)&&!isRecoverable(job.failure_reason))throw new AccountError('This result cannot be recovered by trying again. Stop tracking the job to clear it.',409,'unrecoverable');
  if(job.workflow_attempt>=MAX_RESUME_ATTEMPTS)throw new AccountError(`This job has already been resumed ${MAX_RESUME_ATTEMPTS} times without finishing. Stop tracking it to clear it.`,409,'resume_exhausted');
  const claimed=await env.DB.prepare("UPDATE account_jobs SET state = ?, workflow_attempt = workflow_attempt + 1, dispatched = 0, error_code = NULL, failure_reason = NULL, failure_detail = NULL WHERE id = ? AND state = 'needs_attention'").bind(job.result_json?'saving':'running',job.id).run();
  if(!claimed.meta.changes)throw new AccountError('This generation is no longer waiting for a tracking decision.',409,'tracking_state_changed');
  const resumed=await getJob(env,job.id,owner);
  if(resumed)await dispatchJob(env,resumed).catch(()=>{});
  return resumed!;
}

/** The job list, shared by the account route and the agent tool, so what the
 *  list hides (removed jobs) and how it names an agent-started job are one
 *  query rather than two that drift. `states: null` lists every state. The
 *  state filter runs inside SQL, before LIMIT: filtering in JS after fetching
 *  only the newest rows can miss a match older than the cutoff, e.g. a
 *  needs_attention job that has sat untouched while a hundred newer active
 *  ones were created. */
export async function listJobs(env:Env,owner:string,options:{states:CloudJobState[]|null;limit:number}):Promise<CloudJobView[]>{
  const states=options.states?JSON.stringify(options.states):null;
  const rows=await env.DB.prepare(`SELECT j.*,g.client_name AS agent_name FROM account_jobs j LEFT JOIN account_agents g ON g.id=j.agent_id
    WHERE j.user_id = ? AND j.deleted = 0 AND (? IS NULL OR j.state IN (SELECT value FROM json_each(?)))
    ORDER BY j.created_at DESC LIMIT ?`).bind(owner,states,states,options.limit).all<JobRow>();
  return rows.results.map(jobView);
}

/**
 * The owner's marks per model in one GROUP BY, for the pickers' ordering. Same
 * visibility as the library (not deleted, not an expired overflow copy) and
 * owner-scoped in SQL. Only rated rows are read, so unrated assets cost nothing.
 */
export async function modelVotes(env:Env,owner:string,now=Date.now()){
  const rows=await env.DB.prepare(`SELECT json_extract(a.metadata_json,'$.provider') AS provider, json_extract(a.metadata_json,'$.modelId') AS modelId,
      SUM(a.rating='down') AS down, SUM(a.rating='good') AS good, SUM(a.rating='great') AS great
    FROM account_assets a LEFT JOIN account_asset_retention r ON r.asset_id=a.id
    WHERE a.user_id=? AND a.deleted=0 AND a.rating IS NOT NULL AND (r.expires_at IS NULL OR r.expires_at>?)
    GROUP BY provider, modelId`).bind(owner,now).all<{provider:string|null;modelId:string|null;down:number;good:number;great:number}>();
  return rows.results.filter(row=>row.provider&&row.modelId).map(row=>({provider:row.provider as string,modelId:row.modelId as string,down:row.down,good:row.good,great:row.great}));
}
/** Rating as a number the rating sort can page on: Great, Good, unrated, then
 *  Misses. Unrated sits above a miss because a thumbs-down is a verdict and an
 *  unrated run is still undecided. */
const RATING_RANK="(CASE a.rating WHEN 'great' THEN 3 WHEN 'good' THEN 2 WHEN 'down' THEN 0 ELSE 1 END)";
/**
 * Each library order as SQL. `key` is the column sorted on before time, or
 * absent when time is the order; every order ends in created_at and id so a
 * cursor names exactly one row. Size and rating break their ties newest first.
 * Only these fixed fragments reach the query text; the values are bound.
 */
const SORT_SQL:Record<AssetSort,{key?:{expr:string;desc:boolean};timeDesc:boolean}>={
  newest:{timeDesc:true},
  oldest:{timeDesc:false},
  largest:{key:{expr:'a.bytes',desc:true},timeDesc:true},
  smallest:{key:{expr:'a.bytes',desc:false},timeDesc:true},
  rating:{key:{expr:RATING_RANK,desc:true},timeDesc:true},
};
/**
 * A page cursor is the last row's sort position. The newest order keeps the
 * `<created_at>:<id>` it has always had, so clients that send no sort page as
 * before; every other order prefixes its name (`largest:<bytes>:<created_at>:<id>`,
 * `oldest:<created_at>:<id>`), so a cursor carried over from one order is
 * refused under another instead of quietly starting from the wrong place.
 */
function parseAssetCursor(sort:AssetSort,cursor:string){
  const prefix=sort===DEFAULT_ASSET_SORT?'':`${sort}:`;
  const match=cursor.startsWith(prefix)?cursor.slice(prefix.length).match(SORT_SQL[sort].key?/^(\d+):(\d+):([a-zA-Z0-9-]+)$/:/^()(\d+):([a-zA-Z0-9-]+)$/):null;
  if(!match)throw new AccountError('Invalid page cursor.',400,'invalid_request');
  return {key:match[1]?Number(match[1]):null,createdAt:Number(match[2]),id:match[3]};
}
/** `sort_key` is the order's key expression as the query selected it, so the
 *  cursor and the ORDER BY cannot disagree about a row's position. */
function assetCursor(sort:AssetSort,row:AssetRow&{sort_key:number|null}){
  return `${sort===DEFAULT_ASSET_SORT?'':`${sort}:`}${SORT_SQL[sort].key?`${row.sort_key}:`:''}${row.created_at}:${row.id}`;
}
export async function listAssets(env:Env,owner:string,options:{kind:string|null;cursor:string|null;temporaryOnly:boolean;rating?:string|null;provider?:string|null;modelId?:string|null;sort?:string|null},now=Date.now()){
  if(options.kind!==null&&options.kind!=='image'&&options.kind!=='video')throw new AccountError('Unsupported media filter.',400,'invalid_request');
  const rating=options.rating??'all';
  if(!isRatingFilter(rating))throw new AccountError('Unsupported rating filter.',400,'invalid_request');
  // A model is named by provider and id together: two providers can host the
  // same model id, and a rating is about the run you can repeat.
  const provider=options.provider||null, modelId=provider?options.modelId||null:null;
  if(provider&&!modelId)throw new AccountError('A model filter needs both provider and model.',400,'invalid_request');
  const sort=options.sort??DEFAULT_ASSET_SORT;
  if(!isAssetSort(sort))throw new AccountError('Unsupported sort order.',400,'invalid_request');
  const order=SORT_SQL[sort], time=order.timeDesc?'DESC':'ASC', past=order.timeDesc?'<':'>';
  const orderBy=`${order.key?`${order.key.expr} ${order.key.desc?'DESC':'ASC'}, `:''}a.created_at ${time}, a.id ${time}`;
  // Keyset paging: rows strictly after the cursor's row in this order.
  const cursor=options.cursor?parseAssetCursor(sort,options.cursor):null;
  const afterTime=`(a.created_at ${past} ? OR (a.created_at = ? AND a.id ${past} ?))`;
  const after=!cursor?'1':order.key?`(${order.key.expr} ${order.key.desc?'<':'>'} ? OR (${order.key.expr} = ? AND ${afterTime}))`:afterTime;
  const afterBinds=!cursor?[]:[...(order.key?[cursor.key,cursor.key]:[]),cursor.createdAt,cursor.createdAt,cursor.id];
  const kind=options.kind;
  // Joined for the "via" name only; every WHERE column keeps its a./r. prefix.
  // Rating and model narrow inside SQL, before LIMIT, for the same reason the
  // job list's state filter does: filtering a fetched page would hide a match
  // older than the newest fifty.
  const rows=await env.DB.prepare(`SELECT a.*,r.expires_at,j.agent_id,g.client_name AS agent_name,${order.key?.expr??'NULL'} AS sort_key FROM account_assets a LEFT JOIN account_asset_retention r ON r.asset_id=a.id LEFT JOIN account_jobs j ON j.id=a.job_id LEFT JOIN account_agents g ON g.id=j.agent_id
    WHERE a.user_id = ? AND a.deleted = 0 AND (r.expires_at IS NULL OR r.expires_at>?) AND (? IS NULL OR a.kind = ?) AND (? = 0 OR r.expires_at IS NOT NULL)
    AND (? = 'all' OR (? = 'unrated' AND a.rating IS NULL) OR (? = 'good-up' AND a.rating IN ('good','great')) OR a.rating = ?)
    AND (? IS NULL OR (json_extract(a.metadata_json,'$.provider') = ? AND json_extract(a.metadata_json,'$.modelId') = ?))
    AND ${after} ORDER BY ${orderBy} LIMIT 51`)
    .bind(owner,now,kind,kind,options.temporaryOnly?1:0,rating,rating,rating,rating,provider,provider,modelId,...afterBinds).all<AssetRow&{sort_key:number|null}>();
  const page=rows.results.slice(0,50), last=page.at(-1);
  // Counts deliberately ignore both the cursor and the active filter. A
  // count that shrank as you paged, or that only described the current
  // filter, would make the pills lie about what is behind them.
  const counts=await env.DB.prepare(`SELECT COUNT(*) AS all_count,
      SUM(CASE WHEN a.kind='image' THEN 1 ELSE 0 END) AS image_count,
      SUM(CASE WHEN a.kind='video' THEN 1 ELSE 0 END) AS video_count,
      SUM(CASE WHEN r.expires_at IS NOT NULL THEN 1 ELSE 0 END) AS temporary_count,
      SUM(CASE WHEN a.rating IS NULL THEN 1 ELSE 0 END) AS unrated_count,
      SUM(CASE WHEN a.rating='down' THEN 1 ELSE 0 END) AS down_count,
      SUM(CASE WHEN a.rating='good' THEN 1 ELSE 0 END) AS good_count,
      SUM(CASE WHEN a.rating='great' THEN 1 ELSE 0 END) AS great_count
    FROM account_assets a LEFT JOIN account_asset_retention r ON r.asset_id=a.id
    WHERE a.user_id = ? AND a.deleted = 0 AND (r.expires_at IS NULL OR r.expires_at>?)`)
    .bind(owner,now).first<{all_count:number;image_count:number|null;video_count:number|null;temporary_count:number|null;unrated_count:number|null;down_count:number|null;good_count:number|null;great_count:number|null}>();
  const models=await env.DB.prepare(`SELECT json_extract(a.metadata_json,'$.provider') AS provider, json_extract(a.metadata_json,'$.modelId') AS model_id, a.kind AS media_type, COUNT(*) AS count
    FROM account_assets a LEFT JOIN account_asset_retention r ON r.asset_id=a.id
    WHERE a.user_id = ? AND a.deleted = 0 AND (r.expires_at IS NULL OR r.expires_at>?) AND json_extract(a.metadata_json,'$.modelId') IS NOT NULL
    GROUP BY provider, model_id, media_type ORDER BY count DESC, model_id LIMIT 100`)
    .bind(owner,now).all<{provider:CloudProvider;model_id:string;media_type:'image'|'video';count:number}>();
  return {assets:page.map(assetView),nextCursor:rows.results.length>50&&last?assetCursor(sort,last):null,
    counts:{all:counts?.all_count??0,image:counts?.image_count??0,video:counts?.video_count??0,temporary:counts?.temporary_count??0,
      ratings:{unrated:counts?.unrated_count??0,down:counts?.down_count??0,good:counts?.good_count??0,great:counts?.great_count??0},
      models:models.results.map(row=>({provider:row.provider,modelId:row.model_id,mediaType:row.media_type,count:row.count}))}};
}
