import { classifyFailure } from '../moderation/classify';
import { isRetryableStatus, routeStatus } from './route-error';

/**
 * Whether a failed submission is worth sending again, on the same provider or,
 * for an agent's auto-routed job, on its fallback route.
 *
 * One rule for the browser's auto-retry and the Worker's fallback, so "the
 * provider never reached a decision" means the same thing on both sides. Lives
 * outside auto-retry.ts because that module is a React hook the Worker cannot
 * import; relative imports only, for the same reason.
 */
export function isRetryableFailure(error: unknown): boolean {
  // A content filter has already decided. Sending it again spends another
  // attempt on the same refusal, so policy and floor messages are never
  // retried even when a provider wraps them in a 500.
  const message = error instanceof Error ? error.message : '';
  const kind = classifyFailure(message).kind;
  if (kind === 'policy' || kind === 'floor') return false;
  const status = routeStatus(error);
  if (status !== undefined) return isRetryableStatus(status);
  // fetch() rejects with a TypeError when the request never left the machine.
  return error instanceof TypeError;
}
