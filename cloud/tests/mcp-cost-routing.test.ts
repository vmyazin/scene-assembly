import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouteError } from '../../lib/providers/route-error';
import { writeOutput } from '../src/assets';
import { runGeneration, type DurableStep } from '../src/generation-runner';
import { getJob } from '../src/jobs';
import type { GenerationAdapter } from '../src/providers';
import type { Env } from '../src/security';
import { agentEnv, connectProvider, OWNER, seedAgent } from './agent-fixtures';
import { connectAgent, fakeTime, structured } from './mcp-harness';

/** During Atlas's Nano Banana 3 Giveback (50% off through 2026-12-31 15:59 UTC). */
const SALE = Date.parse('2026-12-16T12:00:00Z');
const AFTER_SALE = Date.parse('2027-01-02T00:00:00Z');
// Nano Banana 3 at 1K: Atlas $0.0245 on sale ($0.049 list), Comet $0.02688, Gemini $0.0336, fal ≈ $0.0395.
const ATLAS_SALE_MICROS = 24_500;
const COMET_MICROS = 26_880;

const nb3 = { modelId: 'nano-banana-3', mediaType: 'image', inputMode: 'text', prompt: 'a paper kite over a harbour' } as const;
const step: DurableStep = { do: async (_name, _config, fn) => fn(), sleep: async () => {} };

interface Route { rank?: number; provider: string; modelId: string; priceUsd: number | null; priceBasis: string; chosen?: boolean; fallback?: boolean; excluded?: { code: string }; promotion?: { note: string } }
interface Routing {
  mode: string; family: string; reason: string;
  chosen: Route; alternatives: Route[];
  fallback: { enabled: boolean; ceilingMultiplier: number; maxPriceUsd: number | null; route: Route | null; reason: string };
  fallbackOccurred: boolean;
}

/**
 * `at` is the moment for both halves of a run. The MCP tools read the harness
 * clock, but the Workflow side (`runGeneration` → `moveToFallback`, its 24-hour
 * budget window and any sale it prices) reads `Date.now()`, as it does in
 * production, where the two are the same clock. Left on the wall clock, a
 * charge stamped at `SALE` ages out of the window a day after it and a dated
 * sale ends on its real date, so these tests would judge whatever day the
 * suite happens to run on instead of the moment they describe.
 */
function setup({ providers = ['atlas', 'comet', 'gemini', 'fal'], at = SALE, agent = {} as Record<string, unknown> } = {}) {
  vi.useFakeTimers({ toFake: ['Date'], now: at });
  const create = vi.fn(async () => ({}));
  const { db, env, objects } = agentEnv({ CLOUD_GENERATION_PROVIDERS: 'atlas,comet,fal,gemini,kie,runware', GENERATION: { create, get: vi.fn() } as never });
  for (const provider of providers) connectProvider(db, provider);
  const time = fakeTime(at);
  const seeded = seedAgent(env, agent);
  return { db, env, objects, create, time, agent: seeded, connect: async () => connectAgent(env, await seeded, time.options) };
}

afterEach(() => { vi.useRealTimers(); });

const routingOf = (result: { structuredContent?: unknown }) => structured<{ routing: Routing }>(result).routing;
const charges = (db: DatabaseSync) => db.prepare('SELECT * FROM account_agent_charges').all() as Record<string, unknown>[];
const jobRow = (db: DatabaseSync) => db.prepare('SELECT * FROM account_jobs').get() as Record<string, unknown> & { id: string; provider: string; request_json: string; routing_json: string | null };

/** An adapter for every provider, as the Workflow sees it: `fail` decides per provider what submit does. */
function providerAdapter(env: Env, fail: Record<string, Error | undefined>) {
  const submitted: string[] = [];
  const adapter: GenerationAdapter = {
    async submit(_env, job) {
      submitted.push(job.provider);
      const error = fail[job.provider];
      if (error) throw error;
      return { handle: { id: `${job.provider}-task` } };
    },
    async poll(_env, job) {
      const key = `accounts/${job.user_id}/jobs/${job.id}/0`;
      await writeOutput(env, key, new Uint8Array([137, 80, 78, 71]), 'image/png');
      return { state: 'success', result: { sources: [{ objectKey: key, mimeType: 'image/png' }] } };
    },
  };
  return { adapter, submitted };
}

describe('auto routing by price', () => {
  it('runs the cheapest connected route and ranks every alternative by price', async () => {
    const { connect } = setup();
    const result = await (await connect()).callTool({ name: 'estimate_cost', arguments: nb3 });
    expect(result.isError).toBeFalsy();
    const out = structured<{ provider: string; modelId: string; costUsd: number; values: Record<string, unknown> }>(result);
    expect(out).toMatchObject({ provider: 'atlas', modelId: 'google/nano-banana-3/text-to-image', costUsd: 0.0245, values: { resolution: '1K' } });
    const routing = routingOf(result);
    expect(routing).toMatchObject({ mode: 'auto', family: 'nano-banana-3', chosen: { provider: 'atlas', rank: 1, priceUsd: 0.0245, priceBasis: 'estimate', chosen: true } });
    expect(routing.alternatives.map(route => [route.rank, route.provider])).toEqual([[1, 'atlas'], [2, 'comet'], [3, 'gemini'], [4, 'fal'], [undefined, 'kie'], [undefined, 'runware']]);
    const prices = routing.alternatives.filter(route => route.rank).map(route => route.priceUsd!);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    // Not connected: still priced, so the agent can tell the person what a key would save.
    expect(routing.alternatives.find(route => route.provider === 'kie')).toMatchObject({ excluded: { code: 'connection_required' }, priceUsd: 0.02, priceBasis: 'list' });
  });

  it('lets a dated sale change the winner, and stops when the sale ends', async () => {
    const during = setup({ at: Date.parse('2026-12-31T15:58:00Z') });
    const onSale = routingOf(await (await during.connect()).callTool({ name: 'estimate_cost', arguments: nb3 }));
    expect(onSale.chosen).toMatchObject({ provider: 'atlas', priceUsd: 0.0245, promotion: { note: expect.stringMatching(/Giveback/) } });

    const after = setup({ at: AFTER_SALE });
    const listPrice = routingOf(await (await after.connect()).callTool({ name: 'estimate_cost', arguments: nb3 }));
    expect(listPrice.chosen).toMatchObject({ provider: 'comet', priceUsd: 0.02688 });
    const atlas = listPrice.alternatives.find(route => route.provider === 'atlas')!;
    expect(atlas).toMatchObject({ rank: 4, priceUsd: 0.049 });
    expect(atlas.promotion).toBeUndefined();
  });

  it('accepts a provider\'s model id without provider, and a family id', async () => {
    const { connect } = setup();
    const client = await connect();
    const byId = routingOf(await client.callTool({ name: 'estimate_cost', arguments: { ...nb3, modelId: 'gemini-nano-banana-3' } }));
    expect(byId.chosen.provider).toBe('atlas');
    const unknown = await client.callTool({ name: 'estimate_cost', arguments: { ...nb3, modelId: 'no-such-model' } });
    expect(structured(unknown)).toMatchObject({ code: 'invalid_field', field: 'modelId' });
  });

  it('compares only routes that support the settings, references and mode', async () => {
    const { connect } = setup();
    const client = await connect();
    // Only fal has a thinking level: every other route is left out, and named why.
    const thinking = routingOf(await client.callTool({ name: 'estimate_cost', arguments: { ...nb3, values: { thinking_level: 'high' } } }));
    expect(thinking.chosen.provider).toBe('fal');
    expect(thinking.alternatives.find(route => route.provider === 'atlas')).toMatchObject({ excluded: { code: 'unsupported_settings' } });
    // Comet's Nano Banana 3 has no background setting.
    const transparent = routingOf(await client.callTool({ name: 'estimate_cost', arguments: { ...nb3, values: { background: 'transparent' } } }));
    expect(transparent.alternatives.find(route => route.provider === 'comet')).toMatchObject({ excluded: { code: 'unsupported_settings' } });
    expect(transparent.fallback.route?.provider).not.toBe('comet');
    // Atlas's image mode is its "Nano Banana 3 Edit" model; its 2K price is still the sale's.
    const edit = await client.callTool({ name: 'estimate_cost', arguments: { ...nb3, inputMode: 'image', values: { resolution: '2K', aspectRatio: '16:9' }, references: [{ uploadId: 'u-1' }] } });
    expect(structured(edit)).toMatchObject({ provider: 'atlas', modelId: 'google/nano-banana-3/edit' });
    expect(structured<{ values: Record<string, unknown> }>(edit).values).toMatchObject({ resolution: '2K', aspectRatio: '16:9' });
  });

  it('prices video routes for the same length and size', async () => {
    const { connect } = setup({ providers: ['atlas', 'runware', 'comet'], agent: { allowUnknownCost: true, budgetUsd: 50 } });
    const client = await connect();
    const seedance = { modelId: 'seedance-2-5', mediaType: 'video', inputMode: 'text', prompt: 'waves at dusk' } as const;
    const seven = routingOf(await client.callTool({ name: 'estimate_cost', arguments: { ...seedance, values: { durationSeconds: 7, size: '720p', aspectRatio: '16:9' } } }));
    expect(seven.alternatives.find(route => route.provider === 'comet')).toMatchObject({ excluded: { code: 'unsupported_settings' } });
    const runware = seven.alternatives.find(route => route.provider === 'runware')!;
    expect(runware.excluded).toBeUndefined();
  });
});

describe('explicit provider', () => {
  it('runs the named route even when another is cheaper, and says so', async () => {
    const { connect } = setup();
    const result = await (await connect()).callTool({ name: 'estimate_cost', arguments: { ...nb3, provider: 'fal' } });
    expect(structured(result)).toMatchObject({ provider: 'fal', modelId: 'nano-banana-3' });
    const routing = routingOf(result);
    expect(routing).toMatchObject({ mode: 'explicit', chosen: { provider: 'fal' }, fallback: { enabled: false, route: null } });
    expect(JSON.stringify(result.content)).toMatch(/Atlas Cloud runs it for about \$0\.0245/);
  });

  it('allows one fallback only with allowFallback, within the ceiling of the named route', async () => {
    const { connect } = setup();
    const client = await connect();
    const named = routingOf(await client.callTool({ name: 'estimate_cost', arguments: { ...nb3, provider: 'comet', modelId: 'gemini-nano-banana-3', allowFallback: true } }));
    expect(named).toMatchObject({ mode: 'explicit', chosen: { provider: 'comet' }, fallback: { enabled: true, route: { provider: 'atlas' } } });
    // fal is "high" reliability, so no standard route may stand in for it.
    const fal = routingOf(await client.callTool({ name: 'estimate_cost', arguments: { ...nb3, provider: 'fal', allowFallback: true } }));
    expect(fal.fallback).toMatchObject({ enabled: true, route: null, reason: expect.stringMatching(/less reliable/) });
  });

  it('keeps an explicit job where it is when the provider fails', async () => {
    const { db, env, connect } = setup();
    await (await connect()).callTool({ name: 'generate', arguments: { ...nb3, provider: 'atlas', modelId: 'google/nano-banana-3/text-to-image', idempotencyKey: 'explicit-1' } });
    const { adapter, submitted } = providerAdapter(env, { atlas: new RouteError('Service unavailable', 503) });
    await runGeneration(env, jobRow(db).id, step, adapter);
    expect(submitted).toEqual(['atlas']);
    expect(jobRow(db)).toMatchObject({ provider: 'atlas', state: 'needs_attention' });
  });
});

describe('the price ceiling', () => {
  it('offers no fallback when every other route costs more than 1.5x', async () => {
    const { connect } = setup({ providers: ['atlas', 'fal'] });
    const routing = routingOf(await (await connect()).callTool({ name: 'estimate_cost', arguments: nb3 }));
    expect(routing.chosen.provider).toBe('atlas');
    expect(routing.fallback).toMatchObject({ enabled: true, ceilingMultiplier: 1.5, maxPriceUsd: expect.closeTo(0.03675, 6), route: null });
    expect(routing.fallback.reason).toMatch(/more than 1.5×/);
  });
});

describe('fallback at submission', () => {
  async function started(options: Parameters<typeof setup>[0] = {}) {
    const made = setup(options);
    const result = await (await made.connect()).callTool({ name: 'generate', arguments: { ...nb3, idempotencyKey: 'kite-auto' } });
    expect(result.isError).toBeFalsy();
    return { ...made, result };
  }

  it('reports the route, its price, the alternatives and the planned fallback', async () => {
    const { db, result } = await started();
    const out = structured<{ job: { id: string; provider: string }; estimate: { costUsd: number } }>(result);
    expect(out.job.provider).toBe('atlas');
    expect(out.estimate.costUsd).toBe(0.0245);
    expect(routingOf(result)).toMatchObject({
      chosen: { provider: 'atlas', priceUsd: 0.0245 }, fallbackOccurred: false,
      fallback: { enabled: true, route: { provider: 'comet', priceUsd: 0.02688 } },
    });
    expect(JSON.stringify(result.content)).toMatch(/Routed to Atlas Cloud .* moves once to CometAPI/);
    const kept = JSON.parse(jobRow(db).routing_json!);
    expect(kept).toMatchObject({ v: 1, mode: 'auto', chosen: { provider: 'atlas' }, fallback: { provider: 'comet', estimate: { costUsd: 0.02688 } } });
    expect(kept.fallback.request).toMatchObject({ provider: 'comet', modelId: 'gemini-nano-banana-3', values: { resolution: '1K' } });
  });

  it('moves once to the fallback on a retryable failure, and the budget holds only the route that ran', async () => {
    const { db, env, connect } = await started();
    expect(charges(db)).toEqual([expect.objectContaining({ estimate_micros: ATLAS_SALE_MICROS, released: 0 })]);
    const { adapter, submitted } = providerAdapter(env, { atlas: new RouteError('Service unavailable', 503) });
    await runGeneration(env, jobRow(db).id, step, adapter);
    expect(submitted).toEqual(['atlas', 'comet']);
    const job = jobRow(db);
    expect(job).toMatchObject({ provider: 'comet', state: 'saved', connection_id: `connection-comet-${OWNER}` });
    expect(JSON.parse(job.request_json)).toMatchObject({ provider: 'comet', modelId: 'gemini-nano-banana-3' });
    // One charge: moved to the fallback's price, then settled from the ledger for the route that ran.
    expect(charges(db)).toEqual([expect.objectContaining({ job_id: job.id, estimate_micros: COMET_MICROS, actual_micros: COMET_MICROS, released: 0 })]);
    const spend = db.prepare('SELECT entry_json FROM account_spend').all() as { entry_json: string }[];
    expect(spend).toHaveLength(1);
    expect(JSON.parse(spend[0].entry_json)).toMatchObject({ provider: 'comet', costUsd: 0.02688 });
    const spent = structured<{ budget: { usedUsd: number } }>(await (await connect()).callTool({ name: 'get_spend', arguments: {} }));
    expect(spent.budget.usedUsd).toBeCloseTo(0.02688, 6);

    const fetched = await (await connect()).callTool({ name: 'get_job', arguments: { jobId: job.id } });
    expect(structured(fetched)).toMatchObject({
      job: { provider: 'comet' },
      routing: { fallbackOccurred: true, runningOn: 'comet', fallbackDetail: { from: { provider: 'atlas' }, to: { provider: 'comet' }, reason: 'provider_error', status: 503 } },
    });
    expect(JSON.stringify(fetched.content)).toMatch(/Atlas Cloud could not accept it \(provider_error, HTTP 503\), so it moved to CometAPI/);
  });

  it('falls back on rate limits and unreachable providers', async () => {
    for (const error of [new RouteError('Too many requests', 429), new TypeError('fetch failed')]) {
      const { db, env } = await started();
      const { adapter, submitted } = providerAdapter(env, { atlas: error });
      await runGeneration(env, jobRow(db).id, step, adapter);
      expect(submitted).toEqual(['atlas', 'comet']);
      expect(jobRow(db).provider).toBe('comet');
    }
  });

  it('does not fall back on a validation or content-policy refusal, or an unclassified error', async () => {
    for (const error of [new RouteError('aspect_ratio is invalid', 400), new RouteError('The prompt violates our content policy', 500), new Error('Connection unavailable')]) {
      const { db, env } = await started();
      const { adapter, submitted } = providerAdapter(env, { atlas: error });
      await runGeneration(env, jobRow(db).id, step, adapter);
      expect(submitted).toEqual(['atlas']);
      const job = jobRow(db);
      expect(job.provider).toBe('atlas');
      expect(JSON.parse(job.routing_json!).attempt).toBeUndefined();
      expect(charges(db)).toEqual([expect.objectContaining({ estimate_micros: ATLAS_SALE_MICROS })]);
    }
  });

  it('falls back once at most: a failing fallback stops the job as before', async () => {
    const { db, env } = await started();
    const { adapter, submitted } = providerAdapter(env, { atlas: new RouteError('busy', 503), comet: new RouteError('busy', 503) });
    await runGeneration(env, jobRow(db).id, step, adapter);
    await runGeneration(env, jobRow(db).id, step, adapter);
    expect(submitted).toEqual(['atlas', 'comet']);
    expect(jobRow(db)).toMatchObject({ provider: 'comet', state: 'needs_attention', error_code: 'submission_ambiguous' });
    expect(charges(db)).toEqual([expect.objectContaining({ estimate_micros: COMET_MICROS })]);
  });

  it('does not move when the fallback no longer fits the agent\'s limit', async () => {
    const made = setup({ agent: { budgetUsd: 0.5 } });
    // Earlier charges leave room for the $0.0245 route but not for the $0.02688 one.
    const agent = await made.agent;
    made.db.prepare("INSERT INTO account_agent_charges (id,agent_id,job_id,estimate_micros,actual_micros,confidence,released,at) VALUES ('earlier',?,NULL,475000,NULL,'estimated',0,?)").run(agent.id, SALE);
    const result = await (await made.connect()).callTool({ name: 'generate', arguments: { ...nb3, idempotencyKey: 'tight' } });
    expect(result.isError).toBeFalsy();
    const { adapter, submitted } = providerAdapter(made.env, { atlas: new RouteError('busy', 503) });
    await runGeneration(made.env, jobRow(made.db).id, step, adapter);
    expect(submitted).toEqual(['atlas']);
    expect(jobRow(made.db).provider).toBe('atlas');
    expect(charges(made.db).find(charge => charge.job_id)).toMatchObject({ estimate_micros: ATLAS_SALE_MICROS });
  });

  it('does not move when the fallback key was removed after the job started', async () => {
    const { db, env } = await started();
    db.prepare("DELETE FROM account_connections WHERE provider = 'comet'").run();
    const { adapter, submitted } = providerAdapter(env, { atlas: new RouteError('busy', 503) });
    await runGeneration(env, jobRow(db).id, step, adapter);
    expect(submitted).toEqual(['atlas']);
    expect((await getJob(env, jobRow(db).id))?.provider).toBe('atlas');
  });

  it('turns fallback off with allowFallback: false', async () => {
    const made = setup();
    const result = await (await made.connect()).callTool({ name: 'generate', arguments: { ...nb3, allowFallback: false, idempotencyKey: 'no-fallback' } });
    expect(routingOf(result).fallback).toMatchObject({ enabled: false, route: null });
    expect(JSON.parse(jobRow(made.db).routing_json!).fallback).toBeNull();
  });

  it('is the same run on retry with the same key, even after the cheapest route changed', async () => {
    const made = setup();
    const client = await made.connect();
    const first = structured<{ job: { id: string } }>(await client.callTool({ name: 'generate', arguments: { ...nb3, idempotencyKey: 'kite-again' } }));
    made.time.advance(AFTER_SALE - SALE); // the sale is over: Comet is now cheapest
    const again = await client.callTool({ name: 'generate', arguments: { ...nb3, idempotencyKey: 'kite-again' } });
    expect(structured<{ job: { id: string } }>(again).job.id).toBe(first.job.id);
    expect(charges(made.db)).toHaveLength(1);
    expect(made.create).toHaveBeenCalledTimes(1);
    const conflict = await client.callTool({ name: 'generate', arguments: { ...nb3, prompt: 'a different kite', idempotencyKey: 'kite-again' } });
    expect(structured(conflict)).toMatchObject({ code: 'token_conflict' });
  });

  it('is still the same run on retry after the job moved to its fallback', async () => {
    const made = setup();
    const client = await made.connect();
    const first = structured<{ job: { id: string } }>(await client.callTool({ name: 'generate', arguments: { ...nb3, provider: 'atlas', modelId: 'google/nano-banana-3/text-to-image', allowFallback: true, idempotencyKey: 'explicit-moved' } }));
    const { adapter } = providerAdapter(made.env, { atlas: new RouteError('busy', 503) });
    await runGeneration(made.env, first.job.id, step, adapter);
    expect(jobRow(made.db).provider).toBe('comet');
    const again = await client.callTool({ name: 'generate', arguments: { ...nb3, provider: 'atlas', modelId: 'google/nano-banana-3/text-to-image', allowFallback: true, idempotencyKey: 'explicit-moved' } });
    expect(again.isError).toBeFalsy();
    expect(structured(again)).toMatchObject({ job: { id: first.job.id, provider: 'comet' }, routing: { fallbackOccurred: true } });
    expect(charges(made.db)).toHaveLength(1);
  });
});

describe('reliability', () => {
  it('passes over a provider failing on its side for this account, within the ceiling', async () => {
    const made = setup();
    for (const [index, reason] of ['provider_unreachable', 'submit_unconfirmed'].entries()) {
      made.db.prepare("INSERT INTO account_jobs (id,user_id,request_token,request_digest,provider,request_json,state,failure_reason,reservation_bytes,created_at,updated_at) VALUES (?,?,?,'d','atlas','{}','needs_attention',?,0,?,?)")
        .run(`failed-${index}`, OWNER, `failed-token-${index}-000000`, reason, SALE - 60_000, SALE - 60_000);
    }
    const routing = routingOf(await (await made.connect()).callTool({ name: 'estimate_cost', arguments: nb3 }));
    expect(routing.chosen.provider).toBe('comet');
    expect(routing.reason).toMatch(/Atlas Cloud was cheaper but 2 of this account's last 2 jobs/);
    expect(routing.alternatives.find(route => route.provider === 'atlas')).toMatchObject({ degraded: true });
    expect(routing.fallback.route?.provider).toBe('gemini');
  });
});

describe('list_models', () => {
  it('names each model\'s family and ranks the routes of shared models, cheapest first', async () => {
    const { connect } = setup({ providers: ['atlas', 'comet', 'gemini', 'kie'] });
    const result = structured<{ models: { provider: string; family: string }[]; families: { family: string; cheapest: Route; routes: Route[]; pricedAt: Record<string, unknown> }[] }>(
      await (await connect()).callTool({ name: 'list_models', arguments: { mediaType: 'image' } }));
    expect(result.models.find(model => model.provider === 'comet' && model.family === 'nano-banana-3')).toBeTruthy();
    const nano = result.families.find(family => family.family === 'nano-banana-3')!;
    expect(nano.pricedAt).toEqual({ resolution: '1K' });
    // Kie's list price is lower, but this agent may not run unpriced routes, so it is listed and not ranked.
    expect(nano.cheapest).toMatchObject({ provider: 'atlas', priceUsd: 0.0245 });
    expect(nano.routes.map(route => [route.rank, route.provider])).toEqual([[1, 'atlas'], [2, 'comet'], [3, 'gemini'], [undefined, 'kie']]);
    expect(nano.routes.find(route => route.provider === 'kie')).toMatchObject({ priceUsd: 0.02, priceBasis: 'list', excluded: { code: 'cost_unknown' } });
  });

  it('ranks an unpriced route by its list price when the agent may run it', async () => {
    const { connect } = setup({ providers: ['atlas', 'kie'], agent: { allowUnknownCost: true } });
    const client = await connect();
    const result = structured<{ families: { family: string; cheapest: Route }[] }>(await client.callTool({ name: 'list_models', arguments: { mediaType: 'image' } }));
    expect(result.families.find(family => family.family === 'nano-banana-3')!.cheapest).toMatchObject({ provider: 'kie', priceUsd: 0.02, priceBasis: 'list' });
    // generate agrees: the run books $0 up front and settles when the provider reports, as any unpriced run does.
    const estimate = await client.callTool({ name: 'estimate_cost', arguments: nb3 });
    expect(structured(estimate)).toMatchObject({ provider: 'kie', costUsd: null, allowed: true });
  });

  it('lists every route of a family when given its id', async () => {
    const { connect } = setup();
    const result = structured<{ models: { provider: string; modelId: string }[]; families: { family: string; routes: Route[] }[] }>(await (await connect()).callTool({ name: 'list_models', arguments: { modelId: 'nano-banana-3' } }));
    // "nano-banana-3" is also fal's own id: an exact id wins, as before...
    expect(result.models.map(model => model.provider)).toEqual(['fal']);
    // ...but families still ranks every route generate would weigh for it without a provider.
    expect(result.families.map(family => family.family)).toEqual(['nano-banana-3']);
    expect(result.families[0].routes.filter(route => route.rank).map(route => route.provider)).toEqual(['atlas', 'comet', 'gemini', 'fal']);
    const family = structured<{ models: { provider: string }[] }>(await (await connect()).callTool({ name: 'list_models', arguments: { modelId: 'gpt-image-2-6-flare' } }));
    expect(new Set(family.models.map(model => model.provider))).toEqual(new Set(['atlas', 'comet']));
  });
});
