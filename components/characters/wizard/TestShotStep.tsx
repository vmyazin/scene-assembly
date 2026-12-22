'use client';

import { Loader2 } from 'lucide-react';

import VideoPlayer from '@/components/video/VideoPlayer';
import { formatPrice, type TestShotPlan } from '@/lib/characters/paid-runs';
import { matchBand } from '@/lib/characters/thresholds';
import type { ResultMatch } from '@/lib/characters/types';
import { SLOT_LABELS, type DraftView } from '@/lib/characters/wizard';

import { matchLabel } from '../ResultMatch';
import { BlobImage } from '../media';
import { StepIntro } from './parts';

export interface TestShotState {
  busy: boolean;
  progress: string | null;
  error: string | null;
  result: { url: string; match: ResultMatch | null } | null;
}

/** The angle that matched least, to point at when the test shot is weak. */
export function weakestAngle(angles: readonly DraftView[]): DraftView | undefined {
  return angles
    .filter((view) => view.match !== null)
    .reduce<DraftView | undefined>((low, view) => (!low || (view.match ?? 1) < (low.match ?? 1) ? view : low), undefined);
}

/**
 * Step 5: a short, cheap clip on a Model that takes the character, priced on
 * the button. Optional: the character saves without a baseline score.
 */
export default function TestShotStep({
  name,
  master,
  angles,
  plan,
  signedIn,
  state,
  onRun,
  onOpenConnections,
  onGoToAngles,
}: {
  name: string;
  master: DraftView;
  angles: DraftView[];
  plan: TestShotPlan | null;
  signedIn: boolean;
  state: TestShotState;
  onRun: () => void;
  onOpenConnections: () => void;
  onGoToAngles: () => void;
}) {
  const match = state.result?.match ?? null;
  const label = match ? matchLabel({ name }, match) : null;
  const weak = match?.status === 'scored' && matchBand(match.cosine) !== 'holds';
  const weakest = weak ? weakestAngle(angles) : undefined;

  return (
    <div className="space-y-4">
      <StepIntro title="Test shot (optional)">
        A short, cheap clip to see the face hold, scored against the master image. Skip it and save whenever you like.
      </StepIntro>

      {plan ? (
        <div className="space-y-2 rounded-lg border border-[var(--border)] p-3 text-sm">
          <p className="text-[var(--foreground)]">
            {plan.label}
            {plan.durationSeconds !== undefined ? ` · ${plan.durationSeconds} s` : ''}
            {plan.size ? ` · ${plan.size}` : ''}
            {` · ${plan.images} ${plan.images === 1 ? 'image' : 'images'} of ${name || 'the character'}`}
          </p>
          <button type="button" className="btn-primary text-sm" disabled={state.busy} onClick={onRun}>
            {state.busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : null}
            {state.busy ? state.progress ?? 'Working…' : `${state.result ? 'Run again' : 'Run test shot'} · ${formatPrice(plan.priceUsd)}`}
          </button>
          <p className="text-xs text-[var(--foreground-muted)]">Billed to your Provider account like any other generation. The clip also appears in the studio and the library.</p>
        </div>
      ) : (
        <div className="space-y-2 rounded-lg border border-[var(--border)] p-3 text-sm">
          <p className="text-[var(--foreground)]">
            A test shot needs a key saved in this browser for a Provider with a Model that takes reference images: Runware, Atlas Cloud or PiAPI.
          </p>
          {signedIn && <p className="text-[var(--foreground-muted)]">Keys saved to your account are used in the studio. Save the character and try it there.</p>}
          <button type="button" className="btn-secondary text-xs" onClick={onOpenConnections}>Open Connections</button>
        </div>
      )}

      {state.error && <p role="alert" className="text-sm text-red-300">{state.error}</p>}

      {state.result && (
        <div className="flex flex-wrap items-start gap-3">
          <figure className="space-y-1">
            <BlobImage blob={master.blob} alt="Master image" className="h-40 w-32 rounded-lg" />
            <figcaption className="text-xs text-[var(--foreground-muted)]">Master image</figcaption>
          </figure>
          <figure className="space-y-1">
            <VideoPlayer src={state.result.url} label="Test shot" className="aspect-video h-40 rounded-lg" />
            <figcaption className="text-xs text-[var(--foreground)]">{label ? label.text : `${name}: not scored`}</figcaption>
          </figure>
          {weak && (
            <div role="status" className="min-w-[12rem] flex-1 space-y-2 text-sm">
              {weakest ? (
                <>
                  <p className="text-[var(--foreground)]">The {SLOT_LABELS[weakest.slot].toLowerCase()} view matches least. Replace it?</p>
                  <button type="button" className="btn-secondary text-xs" onClick={onGoToAngles}>Go to Angles</button>
                </>
              ) : (
                <p className="text-[var(--foreground)]">The face did not hold well. Adding angles of the same face usually helps.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
