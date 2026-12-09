import { describe, expect, it, vi } from 'vitest';
import { SCORER_FRAME_PATH, SCORER_HEALTH_PATH, SCORER_PORT, SCORER_SCORE_PATH } from '../../lib/characters/scorer/protocol';
import { handleScore, SCORER_IDLE_MS, SCORER_READY_PROBES, scorerPath, toResponse, type ScorerContainer, type ScorerDeps } from '../src/scoring/container-core';

const ORIGIN = 'https://accounts.example';
const body = { result: { url: `${ORIGIN}/media/download/abc`, kind: 'video' }, cast: [{ characterId: 'mara-1', masterUrl: `${ORIGIN}/character-media/def` }] };
const answer = { ok: true, scorer: 'sface-2021dec-int8@1', matches: [{ characterId: 'mara-1', status: 'scored', cosine: 0.6, min: 0.5, minAtSeconds: 2, framesWithFace: 4, framesSampled: 5 }] };
const signal = () => new AbortController().signal;

/** A container whose service starts answering /health after `bootProbes` refused connections. */
function fakeContainer(options: { bootProbes?: number; score?: (init: RequestInit) => Response | Promise<Response>; startThrows?: boolean; health?: number } = {}) {
  const calls: { port: number; path: string; method: string; body?: string }[] = [];
  const starts: { enableInternet: boolean; env?: Record<string, string> }[] = [];
  const idle: number[] = [];
  let running = false;
  let probes = 0;
  const container: ScorerContainer = {
    get running() { return running; },
    start: startOptions => { if (options.startThrows) throw new Error('max instances reached'); starts.push(startOptions); running = true; },
    setInactivityTimeout: async ms => { idle.push(ms); },
    getTcpPort: port => ({
      fetch: async (input, init = {}) => {
        const path = new URL(input).pathname;
        calls.push({ port, path, method: init.method ?? 'GET', ...(typeof init.body === 'string' ? { body: init.body } : {}) });
        if (path === SCORER_HEALTH_PATH) {
          probes += 1;
          if (probes <= (options.bootProbes ?? 0)) throw new Error('connection refused');
          return new Response('ok', { status: options.health ?? 200 });
        }
        return options.score ? options.score(init) : Response.json(answer);
      },
    }),
  };
  return { container, calls, starts, idle };
}
const deps = (container: ScorerContainer | undefined, patch: Partial<ScorerDeps> = {}): ScorerDeps =>
  ({ container, state: { busy: false }, allowedOrigin: ORIGIN, sleep: async () => {}, ...patch });

describe('the scorer Durable Object', () => {
  it('starts the container with internet and the one allowed origin, waits for health, then forwards the request', async () => {
    const fake = fakeContainer({ bootProbes: 2 });
    const sleep = vi.fn(async () => {});
    const reply = await handleScore(deps(fake.container, { sleep }), body, signal());
    expect(reply).toEqual({ status: 200, body: answer });
    expect(fake.starts).toEqual([{ enableInternet: true, env: { SCORER_ALLOWED_ORIGIN: ORIGIN } }]);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(fake.calls.map(call => `${call.method} ${call.port}${call.path}`)).toEqual([
      `GET ${SCORER_PORT}${SCORER_HEALTH_PATH}`, `GET ${SCORER_PORT}${SCORER_HEALTH_PATH}`, `GET ${SCORER_PORT}${SCORER_HEALTH_PATH}`, `POST ${SCORER_PORT}${SCORER_SCORE_PATH}`,
    ]);
    // What is forwarded is the re-parsed request, never the caller's raw body.
    expect(JSON.parse(fake.calls.at(-1)!.body!)).toEqual(body);
    expect(fake.idle).toEqual([SCORER_IDLE_MS]);
    const response = toResponse(reply);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(answer);
  });

  it('does not restart a running container', async () => {
    const fake = fakeContainer();
    await handleScore(deps(fake.container), body, signal());
    await handleScore(deps(fake.container), body, signal());
    expect(fake.starts).toHaveLength(1);
  });

  it('refuses a malformed request, and a link to anywhere but the Worker\'s own media origin, before starting anything', async () => {
    const fake = fakeContainer();
    const elsewhere = { ...body, cast: [{ characterId: 'mara-1', masterUrl: 'https://169.254.169.254/latest/meta-data' }] };
    for (const bad of [null, {}, { ...body, cast: [] }, { ...body, result: { url: 'file:///etc/passwd', kind: 'image' } }, elsewhere]) {
      expect(await handleScore(deps(fake.container), bad, signal())).toMatchObject({ status: 400, body: { ok: false, code: 'invalid' } });
    }
    expect(fake.starts).toHaveLength(0);
    expect(fake.calls).toHaveLength(0);
  });

  it('answers "unconfigured" without a container (plain pnpm dev) or without a media origin', async () => {
    expect(await handleScore(deps(undefined), body, signal())).toMatchObject({ status: 503, body: { ok: false, code: 'unconfigured' } });
    const fake = fakeContainer();
    expect(await handleScore(deps(fake.container, { allowedOrigin: undefined }), body, signal())).toMatchObject({ status: 503, body: { code: 'unconfigured' } });
    expect(fake.starts).toHaveLength(0);
  });

  it('runs one score at a time per account and frees the slot afterwards', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const fake = fakeContainer({ score: async () => { await held; return Response.json(answer); } });
    const shared = deps(fake.container);
    const first = handleScore(shared, body, signal());
    await vi.waitFor(() => expect(fake.calls.some(call => call.path === SCORER_SCORE_PATH)).toBe(true));
    expect(await handleScore(shared, body, signal())).toMatchObject({ status: 429, body: { ok: false, code: 'busy' } });
    release();
    expect((await first).status).toBe(200);
    expect(shared.state.busy).toBe(false);
    expect((await handleScore(shared, body, signal())).status).toBe(200);
  });

  it('gives up when the instance never comes up, or cannot start at all, and frees the slot', async () => {
    const never = fakeContainer({ bootProbes: Number.POSITIVE_INFINITY });
    const shared = deps(never.container);
    expect(await handleScore(shared, body, signal())).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(never.calls).toHaveLength(SCORER_READY_PROBES);
    expect(shared.state.busy).toBe(false);

    const unhealthy = fakeContainer({ health: 500 });
    expect(await handleScore(deps(unhealthy.container), body, signal())).toMatchObject({ status: 503, body: { code: 'unavailable' } });

    const capped = fakeContainer({ startThrows: true });
    const cappedDeps = deps(capped.container);
    expect(await handleScore(cappedDeps, body, signal())).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(cappedDeps.state.busy).toBe(false);
    expect(capped.idle).toEqual([SCORER_IDLE_MS]);
  });

  it('reports a timeout when the caller\'s signal fires, during boot or during the run', async () => {
    const booting = new AbortController();
    const slowBoot = fakeContainer({ bootProbes: Number.POSITIVE_INFINITY });
    const reply = await handleScore(deps(slowBoot.container, { sleep: async () => { booting.abort(); } }), body, booting.signal);
    expect(reply).toMatchObject({ status: 504, body: { code: 'timeout' } });
    expect(slowBoot.calls).toHaveLength(1);

    const running = new AbortController();
    const slowRun = fakeContainer({ score: async () => { running.abort(); throw new Error('aborted https://accounts.example/media/download/abc'); } });
    const timedOut = await handleScore(deps(slowRun.container), body, running.signal);
    expect(timedOut).toMatchObject({ status: 504, body: { code: 'timeout' } });
    // The failure never quotes a media link.
    expect(JSON.stringify(timedOut)).not.toContain('media/');

    const already = new AbortController(); already.abort();
    const idle = fakeContainer();
    expect(await handleScore(deps(idle.container), body, already.signal)).toMatchObject({ status: 504 });
    expect(idle.starts).toHaveLength(0);
  });

  it('passes the service\'s own refusal through with its status, and rejects an answer that is not JSON', async () => {
    const refused = fakeContainer({ score: () => Response.json({ ok: false, code: 'fetch_failed', detail: 'The result could not be read.' }, { status: 502 }) });
    expect(await handleScore(deps(refused.container), body, signal())).toEqual({ status: 502, body: { ok: false, code: 'fetch_failed', detail: 'The result could not be read.' } });
    const garbled = fakeContainer({ score: () => new Response('<html>oops</html>') });
    expect(await handleScore(deps(garbled.container), body, signal())).toMatchObject({ status: 502, body: { ok: false, code: 'failed' } });
    const huge = fakeContainer({ score: () => new Response(JSON.stringify({ ok: true, padding: 'x'.repeat(20_000) })) });
    expect(await handleScore(deps(huge.container), body, signal())).toMatchObject({ status: 502, body: { ok: false, code: 'failed' } });
  });
});

describe('the chain frame path', () => {
  it('routes /frame to the container\'s /frame, everything else to /score', () => {
    expect(scorerPath(`https://face-scorer${SCORER_FRAME_PATH}`)).toBe(SCORER_FRAME_PATH);
    expect(scorerPath('https://face-scorer/score')).toBe(SCORER_SCORE_PATH);
    expect(scorerPath('https://face-scorer/anything')).toBe(SCORER_SCORE_PATH);
  });

  it('forwards a frame request and lets a JPEG-sized answer through that a score answer could never be', async () => {
    const frameAnswer = { ok: true, scorer: 'sface@1', pick: 'last', matches: [], frame: { mimeType: 'image/jpeg', base64: 'A'.repeat(200_000) } };
    const fake = fakeContainer({ score: () => Response.json(frameAnswer) });
    expect(await handleScore(deps(fake.container), body, signal(), SCORER_FRAME_PATH)).toEqual({ status: 200, body: frameAnswer });
    expect(fake.calls.at(-1)!.path).toBe(SCORER_FRAME_PATH);
    expect(await handleScore(deps(fake.container), body, signal())).toMatchObject({ status: 502, body: { ok: false, code: 'failed' } });
  });
});
