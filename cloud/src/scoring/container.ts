import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../security';
import { handleScore, SCORER_RUN_TIMEOUT_MS, scorerPath, toResponse, type ScorerContainer } from './container-core';

/**
 * One instance per account: scoreAgentJob addresses it by owner id, so a
 * container only ever sees one account's faces and `max_instances` is the
 * global cap. Separate from YouTubeImporter on purpose: scoring load must not
 * compete with imports or ride the importer's yt-dlp rebuild cycle. The logic
 * lives in container-core so it is testable without the Workers runtime.
 */
export class FaceScorerContainer extends DurableObject<Env> {
  private readonly state = { busy: false };

  async fetch(request: Request): Promise<Response> {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(SCORER_RUN_TIMEOUT_MS)]);
    const body = await request.json().catch(() => null);
    return toResponse(await handleScore({
      container: this.ctx.container as unknown as ScorerContainer | undefined,
      state: this.state,
      allowedOrigin: this.env.PUBLIC_WORKER_ORIGIN,
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    }, body, signal, scorerPath(request.url)));
  }
}
