'use client';

import { Film, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { chainFromResult, type ChainOutcome } from '@/lib/characters/chain-browser';
import { secondsLabel } from '@/lib/characters/chain';
import type { ResultCast } from '@/lib/characters/types';
import type { RatingTarget } from '@/lib/results/rating';
import { useCastStore } from '@/store/useCastStore';
import { useChainStore, type ChainFrame } from '@/store/useChainStore';

import { useCastableCharacters } from './useCharacters';

/**
 * "Continue from this shot" under a finished clip with a cast (spec,
 * Consistency engine (c)). The clip's frames are compared to every
 * character's master first; only a frame where nobody drifted is handed to
 * the next shot, which then sends it with the cast. When the closing frame
 * fails, the latest sampled frame that holds is offered instead.
 *
 * Offered only while a workspace that can compile a chained shot is open.
 */
export default function ChainActions({
  target,
  cast,
  from,
  fromJobId,
  canReroll = false,
  onNoFrame,
}: {
  target: RatingTarget;
  cast: ResultCast;
  from: string;
  fromJobId?: string;
  /** Whether "Reroll this shot" can be offered for this result (ResultMatch shows it once told). */
  canReroll?: boolean;
  /** Called when no sampled frame holds, so the reroll is offered even without a drifted score. */
  onNoFrame?: () => void;
}) {
  const hosts = useChainStore((state) => state.hosts);
  const { rerollable } = useCastableCharacters();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Exclude<ChainOutcome, { kind: 'ready' }> | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (hosts === 0) return null;

  const chainInto = (frame: ChainFrame) => {
    // The next shot has exactly the characters the frame was checked against.
    const picks = useCastStore.getState();
    picks.clear();
    for (const member of frame.cast) picks.setLook(member.characterId, member.lookId);
    useChainStore.getState().setFrame(frame);
    setOutcome(null);
    toast.success(frame.atSeconds !== undefined ? `The next shot continues from ${secondsLabel(frame.atSeconds)} of this one.` : 'The next shot continues from this one.');
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const next = await chainFromResult({ target, cast, characters: rerollable, from, ...(fromJobId ? { fromJobId } : {}) });
      if (next.kind === 'ready') chainInto(next.frame);
      else {
        setOutcome(next);
        if (next.kind === 'none') onNoFrame?.();
      }
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : 'This shot could not be checked.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-full space-y-1.5">
      <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={() => void run()}>
        {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Film size={14} aria-hidden="true" />}
        {busy ? 'Checking the last frame…' : 'Continue from this shot'}
      </button>
      {outcome && (
        <div role="status" className="space-y-1.5 rounded-lg border border-[var(--brand-accent)]/40 bg-[var(--brand-accent)]/5 px-3 py-2 text-xs text-[var(--foreground)]">
          <p>{outcome.problem}</p>
          {outcome.kind === 'none' && (
            <p>{canReroll ? 'Reroll this shot, or continue without characters.' : 'This shot cannot be rerolled. Continue without characters, or make a new shot.'}</p>
          )}
          {outcome.kind === 'earlier' && outcome.frame.atSeconds !== undefined && (
            <button type="button" className="btn-secondary text-xs" onClick={() => chainInto(outcome.frame)}>
              Continue from {secondsLabel(outcome.frame.atSeconds)} instead
            </button>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      <p className="text-[0.7rem] text-[var(--foreground-muted)]">Keeps the characters. Continue from last frame starts an image-to-video clip without character references. Expect more drift.</p>
    </div>
  );
}
