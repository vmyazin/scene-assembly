'use client';

import { Loader2, X } from 'lucide-react';

import type { AngleSlot } from '@/lib/characters/types';
import { ANGLE_ORDER, SLOT_LABELS, admittedLabel, type DraftView } from '@/lib/characters/wizard';

import { FillModelPicker, FillSlot, type FillCandidate, type FillSlotState } from '../FillWithAi';
import type { FillOption } from '@/lib/characters/paid-runs';
import { BlobImage } from '../media';
import { FilePick, StepIntro } from './parts';

export interface Rejection {
  id: string;
  text: string;
}

/** Fill with AI for the empty slots (components/characters/FillWithAi.tsx). */
export interface AngleFillProps {
  options: FillOption[];
  chosen: FillOption | undefined;
  states: Partial<Record<AngleSlot, FillSlotState>>;
  onChoose: (key: string) => void;
  onFill: (slot: AngleSlot) => void;
  onUse: (slot: AngleSlot, candidate: FillCandidate) => void;
  onDiscard: (slot: AngleSlot) => void;
  onOpenConnections?: () => void;
}

/** A dashed outline of the pose a slot wants. Decorative; the slot's name is the text. */
function Silhouette({ slot }: { slot: AngleSlot }) {
  const turn = slot === 'three-quarter-left' ? -6 : slot === 'three-quarter-right' ? 6 : 0;
  return (
    <svg viewBox="0 0 60 72" className="h-16 w-14 text-[var(--foreground-muted)]/60" aria-hidden="true">
      {slot === 'full-body' ? (
        <g fill="none" stroke="currentColor" strokeDasharray="3 3" strokeWidth="1.5">
          <circle cx="30" cy="10" r="7" />
          <path d="M20 22h20l3 24h-6l-1 24h-12l-1-24h-6z" />
        </g>
      ) : slot === 'profile' ? (
        <path d="M24 10c10-3 18 4 18 14 0 3 4 6 4 8l-4 2c0 6-2 10-8 10l-2 8H16l2-14c-6-6-6-24 6-28z" fill="none" stroke="currentColor" strokeDasharray="3 3" strokeWidth="1.5" />
      ) : (
        <g fill="none" stroke="currentColor" strokeDasharray="3 3" strokeWidth="1.5">
          <ellipse cx={30 + turn / 2} cy="26" rx="14" ry="17" />
          <path d="M10 70c2-14 10-20 20-20s18 6 20 20" />
        </g>
      )}
    </svg>
  );
}

/**
 * Step 3: the four angle slots. Each image is compared to the master image
 * before it joins, never to another angle. A refused image is not added and
 * says why.
 */
export default function AnglesStep({
  master,
  angles,
  pending,
  rejections,
  onAdd,
  onRemove,
  onDismiss,
  fill,
}: {
  fill?: AngleFillProps;
  master: DraftView;
  angles: Partial<Record<AngleSlot, DraftView>>;
  pending: Partial<Record<AngleSlot, boolean>>;
  rejections: Rejection[];
  onAdd: (slot: AngleSlot, file: File) => void;
  onRemove: (slot: AngleSlot) => void;
  onDismiss: (id: string) => void;
}) {
  return (
    <div className="space-y-4">
      <StepIntro title="Angles">
        Add photos of the same face from other sides, or fill a slot with AI. Each one is compared to the master image before it joins. Profile and full body accept a slightly lower match, because face models are weaker there. All four are optional.
      </StepIntro>
      {fill && ANGLE_ORDER.some((slot) => !angles[slot]) && (
        <FillModelPicker options={fill.options} chosen={fill.chosen} onChoose={fill.onChoose} onOpenConnections={fill.onOpenConnections} />
      )}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="Views">
        <li className="space-y-1.5">
          <p className="text-[0.7rem] font-medium uppercase tracking-[0.14em] text-[var(--foreground-muted)]">Master image (locked)</p>
          <BlobImage blob={master.blob} alt="Master image" className="aspect-[5/6] w-full rounded-lg ring-1 ring-[var(--neon-cyan)]/40" />
          <p className="text-xs text-[var(--foreground-muted)]">Front</p>
        </li>
        {ANGLE_ORDER.map((slot) => {
          const view = angles[slot];
          const label = SLOT_LABELS[slot];
          return (
            <li key={slot} className="space-y-1.5" aria-label={label}>
              <p className="text-[0.7rem] font-medium uppercase tracking-[0.14em] text-[var(--foreground-muted)]">{label}</p>
              {view ? (
                <>
                  <BlobImage blob={view.blob} alt={`${label} view`} className="aspect-[5/6] w-full rounded-lg ring-1 ring-[var(--border)]" />
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs text-[var(--foreground)]">{admittedLabel(view.match)}</span>
                    <button type="button" aria-label={`Remove ${label} view`} className="rounded p-1 text-[var(--foreground-muted)] hover:text-[var(--foreground)]" onClick={() => onRemove(slot)}>
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>
                </>
              ) : fill?.states[slot]?.candidate ? (
                <FillSlot
                  label={label}
                  state={fill.states[slot]}
                  option={fill.chosen}
                  onFill={() => fill.onFill(slot)}
                  onUse={(candidate) => fill.onUse(slot, candidate)}
                  onDiscard={() => fill.onDiscard(slot)}
                />
              ) : (
                <>
                  <div className="flex aspect-[5/6] w-full items-center justify-center rounded-lg border border-dashed border-[var(--border-hover)]">
                    {pending[slot] ? <Loader2 size={18} className="animate-spin text-[var(--foreground-muted)]" aria-label="Comparing to the master image" /> : <Silhouette slot={slot} />}
                  </div>
                  <FilePick label={`Add photo for ${label}`} disabled={pending[slot] || fill?.states[slot]?.busy} onFile={(file) => onAdd(slot, file)} className="btn-secondary w-full justify-center text-xs">
                    Add photo
                  </FilePick>
                  {fill && (
                    <FillSlot
                      label={label}
                      state={fill.states[slot]}
                      option={fill.chosen}
                      disabled={pending[slot]}
                      onFill={() => fill.onFill(slot)}
                      onUse={(candidate) => fill.onUse(slot, candidate)}
                      onDiscard={() => fill.onDiscard(slot)}
                    />
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {rejections.length > 0 && (
        <ul aria-label="Not added" className="space-y-1.5">
          {rejections.map((rejection) => (
            <li key={rejection.id} role="alert" className="flex items-center justify-between gap-2 rounded-lg border border-red-300/30 bg-red-400/5 px-3 py-2 text-sm text-[var(--foreground)]">
              <span>{rejection.text}</span>
              <button type="button" className="btn-secondary text-xs" onClick={() => onDismiss(rejection.id)}>Dismiss</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
