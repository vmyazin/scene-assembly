'use client';

import { AlertTriangle, Check, Loader2, Minus, XCircle } from 'lucide-react';
import { useId } from 'react';

import type { MasterCheck } from '@/lib/characters/master-checks';
import { formatPrice, type PortraitOption } from '@/lib/characters/paid-runs';
import type { CharacterOrigin } from '@/lib/characters/types';
import type { DraftView } from '@/lib/characters/wizard';

import { BlobImage } from '../media';
import { FilePick, StepIntro } from './parts';

export interface MasterState {
  view: DraftView;
  /** Null while the checks run. */
  checks: MasterCheck[] | null;
  /** Set when the checks could not run at all (the scorer did not load). */
  checkError?: string;
}

export interface PortraitState {
  options: PortraitOption[];
  chosen: PortraitOption | undefined;
  /** The prompt the portrait run sends, shown before it is paid for. */
  prompt: string;
  busy: boolean;
  error: string | null;
  /** A generated portrait waiting for approval. */
  candidate: Blob | null;
}

const MARK = {
  ok: <Check size={15} className="text-emerald-400" aria-hidden="true" />,
  warn: <AlertTriangle size={15} className="text-[var(--brand-accent)]" aria-hidden="true" />,
  block: <XCircle size={15} className="text-red-300" aria-hidden="true" />,
  skipped: <Minus size={15} className="text-[var(--foreground-muted)]" aria-hidden="true" />,
};
const STATUS_WORD = { ok: 'Passed', warn: 'Warning', block: 'Blocks saving', skipped: 'Not checked' };

export function MasterChecks({ master }: { master: MasterState }) {
  if (master.checkError) {
    return (
      <p role="status" className="text-sm text-[var(--foreground-muted)]">
        {master.checkError}
      </p>
    );
  }
  if (!master.checks) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-[var(--foreground-muted)]">
        <Loader2 size={15} className="animate-spin" aria-hidden="true" /> Checking the photo…
      </p>
    );
  }
  return (
    <ul aria-label="Master photo checks" className="space-y-1.5 text-sm">
      {master.checks.map((check) => (
        <li key={check.id} className="flex items-start gap-2">
          <span className="mt-0.5">{MARK[check.status]}</span>
          <span>
            <span className="sr-only">{STATUS_WORD[check.status]}: </span>
            <span className={check.hint ? 'text-[var(--foreground)]' : 'text-[var(--foreground-muted)]'}>{check.hint ?? check.label}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Step 2: the master image, with its checks. From photos or one image the
 * person drops it here; from a text description an image Model draws it,
 * priced before the button is enabled, and the person approves it or redoes it.
 */
export default function MasterStep({
  origin,
  master,
  locked,
  portrait,
  onFile,
  onChoosePortraitModel,
  onGeneratePortrait,
  onApprovePortrait,
  onOpenConnections,
  onDiscardMaster,
}: {
  origin: CharacterOrigin;
  master: MasterState | null;
  locked: boolean;
  portrait: PortraitState;
  onFile: (file: File) => void;
  onChoosePortraitModel: (key: string) => void;
  onGeneratePortrait: () => void;
  onApprovePortrait: () => void;
  onOpenConnections: () => void;
  /** A text start's portrait, put back so another can be drawn. */
  onDiscardMaster: () => void;
}) {
  const modelId = useId();
  const optionKey = (option: PortraitOption) => `${option.provider}:${option.modelId}`;

  return (
    <div className="space-y-4">
      <StepIntro title={locked ? 'Master image (locked)' : 'Master photo'}>
        {locked
          ? 'The master image is locked. A different face is a different character.'
          : origin === 'text'
            ? 'An image Model draws a front-facing portrait from your description. Approve it to make it the master image.'
            : origin === 'photos'
              ? 'Pick the clearest photo of the face, looking at the camera. Your other photos become angles next.'
              : 'Drop the image this character starts from.'}
      </StepIntro>

      {origin === 'text' && !locked && !master && (
        <div className="space-y-3 rounded-lg border border-[var(--border)] p-3">
          {portrait.options.length === 0 ? (
            <div className="space-y-2 text-sm">
              <p className="text-[var(--foreground)]">A portrait needs an image Model, and no Provider with one is connected in this browser.</p>
              <p className="text-[var(--foreground-muted)]">Connect Runware, Atlas Cloud, CometAPI or PiAPI to draw one, or go back and start from an image instead.</p>
              <button type="button" className="btn-secondary text-xs" onClick={onOpenConnections}>Open Connections</button>
            </div>
          ) : (
            <>
              <div>
                <label htmlFor={modelId} className="field-label">Image Model</label>
                <select
                  id={modelId}
                  className="w-full"
                  value={portrait.chosen ? optionKey(portrait.chosen) : ''}
                  onChange={(event) => onChoosePortraitModel(event.target.value)}
                >
                  {portrait.options.map((option) => (
                    <option key={optionKey(option)} value={optionKey(option)}>
                      {option.label} · {formatPrice(option.priceUsd)}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-xs text-[var(--foreground-muted)]">
                <span className="font-medium text-[var(--foreground)]">Prompt sent:</span> {portrait.prompt}
              </p>
              {portrait.candidate ? (
                <div className="flex flex-wrap items-start gap-3">
                  <BlobImage blob={portrait.candidate} alt="Generated portrait" className="h-40 w-32 rounded-lg" />
                  <div className="flex flex-col gap-2">
                    <button type="button" className="btn-primary text-sm" onClick={onApprovePortrait}>Use this portrait</button>
                    <button type="button" className="btn-secondary text-sm" disabled={portrait.busy || !portrait.chosen} onClick={onGeneratePortrait}>
                      {portrait.busy ? 'Generating…' : `Redo · ${portrait.chosen ? formatPrice(portrait.chosen.priceUsd) : ''}`}
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className="btn-primary text-sm" disabled={portrait.busy || !portrait.chosen} onClick={onGeneratePortrait}>
                  {portrait.busy ? 'Generating…' : `Generate portrait · ${portrait.chosen ? formatPrice(portrait.chosen.priceUsd) : ''}`}
                </button>
              )}
              {portrait.error && <p role="alert" className="text-sm text-red-300">{portrait.error}</p>}
            </>
          )}
        </div>
      )}

      {(origin !== 'text' || master) && (
        <div className="flex flex-wrap items-start gap-4">
          <div className="space-y-2">
            {master ? (
              <BlobImage blob={master.view.blob} alt="Master image" className="h-48 w-40 rounded-lg ring-1 ring-[var(--border)]" />
            ) : (
              <div className="flex h-48 w-40 items-center justify-center rounded-lg border border-dashed border-[var(--border-hover)] p-3 text-center text-xs text-[var(--foreground-muted)]">
                Front view, one face, even light
              </div>
            )}
            {!locked && origin === 'text' && master && (
              <button type="button" className="btn-secondary text-xs" onClick={onDiscardMaster}>Draw another portrait</button>
            )}
            {!locked && origin !== 'text' && (
              <FilePick label={master ? 'Replace photo' : 'Add the master photo'} onFile={onFile}>
                {master ? 'Replace photo' : 'Add photo'}
              </FilePick>
            )}
          </div>
          {master && (
            <div className="min-w-[14rem] flex-1 space-y-2">
              <p className="text-sm font-medium text-[var(--foreground)]">Master photo checks</p>
              <MasterChecks master={master} />
            </div>
          )}
        </div>
      )}

      {!locked && master && (
        <p className="text-sm text-[var(--foreground-muted)]">
          This becomes the master image. It is locked when you continue and is always sent first.
        </p>
      )}
    </div>
  );
}
