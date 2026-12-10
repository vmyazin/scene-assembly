'use client';

import { Loader2, Sparkles } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { measureCandidate } from '@/lib/characters/add-view';
import { fillOptions, formatPrice, type FillOption } from '@/lib/characters/paid-runs';
import type { AngleSlot } from '@/lib/characters/types';
import { FILL_FILE_NAME, admittedLabel, fillAnglePrompt } from '@/lib/characters/wizard';
import { characterDeps, type PreparedImage } from '@/lib/characters/wizard-deps';
import type { ProviderId } from '@/lib/providers/types';
import { useAppStore } from '@/store/useAppStore';

import { BlobImage } from './media';

export interface FillCandidate {
  blob: Blob;
  admitted: boolean;
  /** Raw cosine to the master, when measured. */
  match: number | null;
  /** Present when admitted: what "Use this angle" adds. */
  prepared?: PreparedImage;
  /** Present when refused: the reason, in the wizard's wording. */
  rejection?: string;
}

export interface FillSlotState {
  busy: boolean;
  candidate?: FillCandidate;
  error?: string;
}

const optionKey = (option: FillOption) => `${option.provider}:${option.modelId}`;

/** Why a fill could not be measured against this master, found before anything is paid for. */
async function masterProblem(master: Blob | undefined): Promise<string | null> {
  if (!master) return 'The master image could not be read, so Fill with AI did not run. Nothing was charged.';
  try {
    const deps = characterDeps();
    const scorer = await deps.scorer();
    const faces = await scorer.detect(await deps.decode(master));
    return faces.length === 0
      ? 'No face was found in the master image, so a filled angle could not be compared to it. Fill with AI did not run. Nothing was charged.'
      : null;
  } catch {
    return 'Faces cannot be compared in this browser right now, so Fill with AI did not run. Nothing was charged.';
  }
}

/**
 * Fill with AI for empty angle slots (spec, "The creation wizard", step 3).
 *
 * One paid image run from the master and the views so far, master first, on
 * the Model chosen here: FLUX 3.1 Image on Runware by default, otherwise the
 * cheapest connected image Model that takes two or more references. The price
 * is read before the button is enabled; a Model with no published price is not
 * offered. The result is compared to the master image only and offered for
 * approval if it clears the slot's bar (`checkMeasuredAdmission`); otherwise it
 * is shown as rejected with the reason and never added. Redo costs the same.
 */
export function useAngleFill(input: {
  /**
   * Whose angles these are (the character id, or the wizard's draft). A run
   * belongs to the owner it started for: when another one is shown, the
   * slots start empty and a run still in flight is dropped when it lands, so
   * one character's generated face can never be offered for another.
   */
  owner?: string;
  /** Identity views so far, master first. Only the count is needed to price. */
  viewCount: number;
  /** The master image and then the other views, as bytes, when a run starts. */
  references: () => Promise<Blob[]>;
  description: string;
}) {
  const runwareKey = useAppStore((state) => state.runwareApiKey);
  const atlasKey = useAppStore((state) => state.atlasApiKey);
  const cometKey = useAppStore((state) => state.cometApiKey);
  const piapiKey = useAppStore((state) => state.piapiApiKey);
  const keys: Record<ProviderId, string> = useMemo(() => ({ runware: runwareKey, atlas: atlasKey, comet: cometKey, piapi: piapiKey }), [runwareKey, atlasKey, cometKey, piapiKey]);
  const connected = useMemo(() => (Object.keys(keys) as ProviderId[]).filter((provider) => keys[provider].trim().length > 0), [keys]);
  const options = useMemo(() => fillOptions(connected, Math.max(1, input.viewCount)), [connected, input.viewCount]);
  const [choice, setChoice] = useState<string | null>(null);
  const chosen = options.find((option) => optionKey(option) === choice) ?? options[0];
  const [states, setStates] = useState<Partial<Record<AngleSlot, FillSlotState>>>({});
  const [shownOwner, setShownOwner] = useState(input.owner);
  if (shownOwner !== input.owner) {
    setShownOwner(input.owner);
    setStates({});
  }
  const currentOwner = useRef(input.owner);
  useEffect(() => {
    currentOwner.current = input.owner;
  }, [input.owner]);

  const patchFor = (owner: string | undefined) => (slot: AngleSlot, next: FillSlotState) => {
    if (currentOwner.current !== owner) return;
    setStates((current) => ({ ...current, [slot]: next }));
  };

  const fill = async (slot: AngleSlot) => {
    const option = chosen;
    if (!option || states[slot]?.busy) return;
    const patch = patchFor(input.owner);
    patch(slot, { busy: true });
    try {
      const references = await input.references();
      // Checked before the paid run: a master the scorer finds no face in
      // (an illustration, say) can never admit a filled angle, and a scorer
      // that will not load could not measure one. Neither is worth paying for.
      const unready = await masterProblem(references[0]);
      if (unready) {
        patch(slot, { busy: false, error: unready });
        return;
      }
      const blob = await characterDeps().generateAngle(option, fillAnglePrompt(slot, input.description), references, keys[option.provider]);
      const measured = await measureCandidate({ master: references[0], image: blob, slot, fileName: FILL_FILE_NAME });
      patch(slot, {
        busy: false,
        candidate: measured.admitted
          ? { blob: measured.prepared.blob, admitted: true, match: measured.match, prepared: measured.prepared }
          : { blob, admitted: false, match: measured.match, rejection: measured.text },
      });
    } catch (error) {
      patch(slot, { busy: false, error: error instanceof Error && error.message ? error.message : 'The angle could not be generated.' });
    }
  };

  const discard = (slot: AngleSlot) => setStates((current) => ({ ...current, [slot]: undefined }));


  return { options, chosen, choose: setChoice, states, fill, discard };
}

/** Which Model Fill with AI runs, with its price, or why it cannot run. */
export function FillModelPicker({ options, chosen, onChoose, onOpenConnections }: { options: FillOption[]; chosen: FillOption | undefined; onChoose: (key: string) => void; onOpenConnections?: () => void }) {
  const id = useId();
  if (options.length === 0) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--foreground-muted)]">
        Fill with AI needs an image Model that takes two or more references. Connect Runware to use FLUX 3.1 Image.
        {onOpenConnections && <button type="button" className="btn-secondary text-xs" onClick={onOpenConnections}>Open Connections</button>}
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label htmlFor={id} className="text-[var(--foreground-muted)]">Fill with AI uses</label>
      <select id={id} className="min-h-0 py-1 text-xs" value={chosen ? optionKey(chosen) : ''} onChange={(event) => onChoose(event.target.value)}>
        {options.map((option) => (
          <option key={optionKey(option)} value={optionKey(option)}>{option.label} · {formatPrice(option.priceUsd)}</option>
        ))}
      </select>
      <span className="text-[var(--foreground-muted)]">Each fill is a paid run, compared to the master image before you can use it.</span>
    </div>
  );
}

/** The button in an empty slot, and the generated angle waiting for approval or shown as refused. */
export function FillSlot({
  label,
  state,
  option,
  disabled,
  onFill,
  onUse,
  onDiscard,
}: {
  label: string;
  state: FillSlotState | undefined;
  option: FillOption | undefined;
  disabled?: boolean;
  onFill: () => void;
  onUse: (candidate: FillCandidate) => void;
  onDiscard: () => void;
}) {
  const price = option ? formatPrice(option.priceUsd) : null;
  const candidate = state?.candidate;
  if (candidate) {
    return (
      <div className="space-y-1.5">
        <BlobImage blob={candidate.blob} alt={`Generated ${label} view`} className="aspect-[5/6] w-full rounded-lg ring-1 ring-[var(--border)]" />
        {candidate.admitted ? (
          <p className="text-xs text-[var(--foreground)]">{admittedLabel(candidate.match)}</p>
        ) : (
          <p role="alert" className="text-xs text-red-300">{candidate.rejection}</p>
        )}
        <div className="flex flex-col gap-1">
          {candidate.admitted && <button type="button" className="btn-primary justify-center text-xs" disabled={disabled} onClick={() => onUse(candidate)}>Use this angle</button>}
          <button type="button" className="btn-secondary justify-center text-xs" disabled={disabled || state?.busy || !option} onClick={onFill}>
            {state?.busy ? 'Drawing…' : `Redo · ${price ?? ''}`}
          </button>
          <button type="button" className="btn-secondary justify-center text-xs" disabled={state?.busy} onClick={onDiscard}>Discard</button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <button
        type="button"
        aria-label={price ? `Fill ${label} with AI, ${price}` : `Fill ${label} with AI`}
        className="btn-secondary w-full justify-center text-xs"
        disabled={disabled || state?.busy || !option}
        onClick={onFill}
      >
        {state?.busy ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
        {state?.busy ? 'Drawing…' : price ? `Fill with AI · ${price}` : 'Fill with AI'}
      </button>
      {state?.error && <p role="alert" className="text-xs text-red-300">{state.error}</p>}
    </div>
  );
}
