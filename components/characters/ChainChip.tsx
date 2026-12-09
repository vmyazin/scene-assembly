'use client';

import { Link2, X } from 'lucide-react';
import { useId } from 'react';

import { secondsLabel } from '@/lib/characters/chain';
import type { CompiledChain } from '@/lib/characters/compile';
import { matchDisplayScore } from '@/lib/characters/thresholds';
import type { ChainFrame } from '@/store/useChainStore';

import { BlobImage } from './media';

/**
 * The frame the next shot continues from, under the cast strip: where it came
 * from, what it matched, which tier it compiles to, and a way to drop it.
 */
export default function ChainChip({
  frame,
  compiled,
  hasCast,
  castMatches,
  combinesWithFrames,
  opensOnFrame,
  onOpensOnFrame,
  onRemove,
  disabled,
}: {
  frame: ChainFrame;
  /** The compiled chain, when the scene compiled with it. */
  compiled: CompiledChain | undefined;
  hasCast: boolean;
  /** The scene has exactly the characters the frame was checked against. */
  castMatches: boolean;
  combinesWithFrames: boolean;
  opensOnFrame: boolean;
  onOpensOnFrame: (value: boolean) => void;
  onRemove: () => void;
  disabled?: boolean;
}) {
  const toggleId = useId();
  const where = frame.atSeconds !== undefined ? `${secondsLabel(frame.atSeconds)} of ${frame.from}` : `the last frame of ${frame.from}`;
  const checked = frame.matches
    .map((match) => (match.cosine === null ? `${match.name}: not face-checked` : `${match.name}: match ${matchDisplayScore(match.cosine)}`))
    .join(', ');
  return (
    <section aria-label="Continues from" className="flex flex-wrap items-start gap-2.5 rounded-lg border border-[var(--neon-cyan)]/30 bg-[var(--neon-cyan)]/5 p-2 text-xs">
      <BlobImage blob={frame.file} alt={`Frame from ${frame.from}`} className="h-12 w-16 rounded object-cover" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
          <Link2 size={13} aria-hidden="true" /> Continues from {where}
          {compiled && <span className="font-normal text-[var(--foreground-muted)]">· {compiled.tier === 'first-frame' ? `opening frame ${compiled.token}` : `reference ${compiled.token}`}</span>}
        </p>
        <p className="text-[var(--foreground-muted)]">Checked against the master image: {checked}.</p>
        {!hasCast && <p className="text-[var(--foreground-muted)]">Add the characters back to the scene to use this frame.</p>}
        {hasCast && !castMatches && (
          <p className="text-[var(--foreground-muted)]">
            Not sent: this frame was checked against {frame.matches.map((match) => match.name).join(', ')} only. Use the same characters as that shot to continue from it.
          </p>
        )}
        {hasCast && castMatches && combinesWithFrames && (
          <label htmlFor={toggleId} className="flex items-center gap-1.5 text-[var(--foreground)]">
            <input id={toggleId} type="checkbox" checked={opensOnFrame} disabled={disabled} onChange={(event) => onOpensOnFrame(event.target.checked)} />
            Open the shot on this frame, and still send the characters
          </label>
        )}
        {hasCast && castMatches && !combinesWithFrames && <p className="text-[var(--foreground-muted)]">Sent as one more reference image. It carries the look forward, not exact frame continuity.</p>}
      </div>
      <button type="button" aria-label="Stop continuing from this frame" disabled={disabled} className="rounded p-1 text-[var(--foreground-muted)] hover:text-[var(--foreground)]" onClick={onRemove}>
        <X size={14} aria-hidden="true" />
      </button>
    </section>
  );
}
