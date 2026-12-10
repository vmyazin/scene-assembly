/**
 * The scorer Durable Object's logic, kept apart from the class in
 * ./container.ts so it is testable without the Workers runtime (the pattern of
 * youtube/importer-core.ts).
 *
 * The container is a small HTTP service (cloud/containers/face-scorer/). This
 * side starts it, waits until it answers, forwards one score request at a time
 * and lets it go idle. It never reads a pixel: the request holds short-lived
 * links and the answer holds numbers.
 */
import {
  CHAIN_FRAME_MAX_BYTES,
  parseScoreServiceRequest,
  SCORER_FRAME_PATH,
  SCORER_HEALTH_PATH,
  SCORER_PORT,
  SCORER_SCORE_PATH,
} from '../../../lib/characters/scorer/protocol';

/** The slice of `ctx.container` the scorer uses, so tests can hand it a fake. */
export interface ScorerContainer {
  readonly running: boolean;
  start(options: { enableInternet: boolean; env?: Record<string, string> }): void;
  getTcpPort(port: number): { fetch(input: string, init?: RequestInit): Promise<Response> };
  setInactivityTimeout(durationMs: number): Promise<void>;
}

export interface ScorerDeps {
  /** Undefined under plain `pnpm dev`, which disables containers. */
  container: ScorerContainer | undefined;
  /** Instance memory: one run per account at a time. */
  state: { busy: boolean };
  /** The Worker's own media origin. The container refuses a link to anywhere else. */
  allowedOrigin: string | undefined;
  sleep(ms: number): Promise<void>;
}

/** Refusals this side makes itself, before or instead of the container's own answer. */
export type ScorerGateCode = 'invalid' | 'unconfigured' | 'busy' | 'unavailable' | 'timeout' | 'failed';
export interface ScorerReply { status: number; body: unknown }

/** How long a cold instance gets to boot and load both models: one probe a second. */
export const SCORER_READY_PROBES = 30;
/** Warm for the next result of the same job, then gone. Nothing is kept between runs either way. */
export const SCORER_IDLE_MS = 120_000;
/** The whole run, cold start included. Past it the score stays pending for the browser. */
export const SCORER_RUN_TIMEOUT_MS = 90_000;
/** A score answer is a few hundred bytes; anything larger is not one. A chain answer carries one JPEG frame, base64. */
const MAX_ANSWER_BYTES: Record<ScorerPath, number> = { [SCORER_SCORE_PATH]: 16_384, [SCORER_FRAME_PATH]: Math.ceil(CHAIN_FRAME_MAX_BYTES / 3) * 4 + 16_384 };

/** What the Durable Object forwards: a score, or the frame a chained shot continues from. */
export type ScorerPath = typeof SCORER_SCORE_PATH | typeof SCORER_FRAME_PATH;
export function scorerPath(url: string): ScorerPath {
  return new URL(url).pathname === SCORER_FRAME_PATH ? SCORER_FRAME_PATH : SCORER_SCORE_PATH;
}

const refusal = (status: number, code: ScorerGateCode, detail: string): ScorerReply => ({ status, body: { ok: false, code, detail } });

/** start() returns before the service listens, so probe until it answers. Returns false when it never does or the caller gave up. */
async function ready(deps: ScorerDeps & { container: ScorerContainer; allowedOrigin: string }, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  if (!deps.container.running) {
    deps.container.start({ enableInternet: true, env: { SCORER_ALLOWED_ORIGIN: deps.allowedOrigin } });
  }
  for (let attempt = 0; attempt < SCORER_READY_PROBES; attempt++) {
    try {
      const response = await deps.container.getTcpPort(SCORER_PORT).fetch(`http://scorer${SCORER_HEALTH_PATH}`, { signal });
      await response.body?.cancel().catch(() => {});
      if (response.status === 200) return true;
    } catch { /* not listening yet */ }
    if (signal.aborted) return false;
    await deps.sleep(1000);
    if (signal.aborted) return false;
  }
  return false;
}

export async function handleScore(deps: ScorerDeps, body: unknown, signal: AbortSignal, path: ScorerPath = SCORER_SCORE_PATH): Promise<ScorerReply> {
  // Re-checked here because a Durable Object is reachable by name, not only through scoreAgentJob.
  // Without the media origin the container could be pointed at any address, so nothing runs.
  if (!deps.allowedOrigin) return refusal(503, 'unconfigured', 'No media origin is configured.');
  const request = parseScoreServiceRequest(body, deps.allowedOrigin);
  if (!request) return refusal(400, 'invalid', 'Malformed score request.');
  if (!deps.container) return refusal(503, 'unconfigured', 'No container is configured.');
  if (deps.state.busy) return refusal(429, 'busy', 'A score is already running for this account.');
  const container = deps.container;
  deps.state.busy = true;
  try {
    // start() past max_instances throws; an instance that never comes up times out the probes.
    if (!await ready({ ...deps, container, allowedOrigin: deps.allowedOrigin }, signal)) {
      return signal.aborted ? refusal(504, 'timeout', 'The scorer took too long.') : refusal(503, 'unavailable', 'The scorer did not start.');
    }
    const response = await container.getTcpPort(SCORER_PORT).fetch(`http://scorer${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), signal,
    });
    const text = await response.text();
    if (text.length > MAX_ANSWER_BYTES[path]) return refusal(502, 'failed', 'The scorer returned an unreadable answer.');
    let answer: unknown;
    try { answer = JSON.parse(text); } catch { return refusal(502, 'failed', 'The scorer returned an unreadable answer.'); }
    return { status: response.status, body: answer };
  } catch {
    // Deliberately not the error's text: a failed fetch can quote the link it was given.
    return signal.aborted ? refusal(504, 'timeout', 'The scorer took too long.') : refusal(503, 'unavailable', 'The scorer is unavailable.');
  } finally {
    deps.state.busy = false;
    await container.setInactivityTimeout(SCORER_IDLE_MS).catch(() => {});
  }
}

export function toResponse(reply: ScorerReply): Response {
  return Response.json(reply.body, { status: reply.status, headers: { 'cache-control': 'no-store' } });
}
