'use client';

import { useId } from 'react';

import type { CharacterOrigin } from '@/lib/characters/types';
import { ORIGIN_CHOICES } from '@/lib/characters/wizard';

import { ConsentCheckbox, StepIntro } from './parts';

export interface StartValues {
  name: string;
  handle: string;
  handleError: string | null;
  origin: CharacterOrigin | null;
  consent: boolean;
  brief: string;
}

/** Step 1: name, handle, where the character starts, and the consent checkbox for a real likeness. */
export default function StartStep({
  values,
  onName,
  onHandle,
  onOrigin,
  onConsent,
  onBrief,
}: {
  values: StartValues;
  onName: (name: string) => void;
  onHandle: (handle: string) => void;
  onOrigin: (origin: CharacterOrigin) => void;
  onConsent: (checked: boolean) => void;
  onBrief: (brief: string) => void;
}) {
  const nameId = useId();
  const handleId = useId();
  const handleHint = useId();
  const briefId = useId();
  const needsConsent = values.origin === 'photos' || values.origin === 'one-image';
  return (
    <div className="space-y-4">
      <StepIntro title="Name the character">
        The handle is what you type after @ in a prompt.
      </StepIntro>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={nameId} className="field-label">Name</label>
          <input id={nameId} value={values.name} maxLength={80} onChange={(event) => onName(event.target.value)} placeholder="Mara Okafor" className="w-full" />
        </div>
        <div>
          <label htmlFor={handleId} className="field-label">Handle</label>
          <div className="flex items-center gap-1">
            <span aria-hidden="true" className="text-[var(--foreground-muted)]">@</span>
            <input
              id={handleId}
              value={values.handle}
              maxLength={32}
              onChange={(event) => onHandle(event.target.value)}
              aria-invalid={values.handleError ? true : undefined}
              aria-describedby={handleHint}
              className="w-full"
            />
          </div>
          <p id={handleHint} className={`field-hint mt-1 ${values.handleError ? 'text-red-300' : ''}`}>
            {values.handleError ?? `Type @${values.handle || 'handle'} in a prompt to cast this character.`}
          </p>
        </div>
      </div>

      <details className="rounded-lg border border-[var(--border)] bg-[var(--background-elevated)]/40 p-3 text-sm" open>
        <summary className="cursor-pointer font-medium text-[var(--foreground)]">How a character stays consistent</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[var(--foreground-muted)]">
          <li>One master image of the face is locked and always sent first.</li>
          <li>Every other view is compared to the master image before it joins, so the face cannot drift away from it.</li>
          <li>A short face description is locked and sent word for word in every shot.</li>
          <li>Every result with the character gets a match score against the master image, and a shot that drifted is flagged so you can reroll it.</li>
        </ol>
        <p className="mt-2 text-xs text-[var(--foreground-muted)]">
          Photos are checked in this browser. Nothing is uploaded until you generate, except when you ask for a drafted description.
        </p>
      </details>

      <fieldset>
        <legend className="field-label">Start from</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {ORIGIN_CHOICES.map((choice) => (
            <label
              key={choice.origin}
              className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-sm transition-colors ${
                values.origin === choice.origin
                  ? 'border-[var(--neon-cyan)]/60 bg-[var(--neon-cyan)]/10'
                  : 'border-[var(--border)] hover:border-[var(--border-hover)]'
              }`}
            >
              <span className="flex items-center gap-2 font-medium text-[var(--foreground)]">
                <input type="radio" name="character-origin" value={choice.origin} checked={values.origin === choice.origin} onChange={() => onOrigin(choice.origin)} />
                {choice.label}
              </span>
              <span className="text-xs text-[var(--foreground-muted)]">{choice.detail}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {values.origin === 'text' && (
        <div>
          <label htmlFor={briefId} className="field-label">Describe the person</label>
          <textarea
            id={briefId}
            rows={3}
            value={values.brief}
            maxLength={600}
            onChange={(event) => onBrief(event.target.value)}
            placeholder="A woman in her thirties with short dark curly hair, a narrow face and freckles"
            className="w-full"
          />
          <p className="field-hint mt-1">An image Model draws a portrait from this on the next step. You see the price first and approve the portrait or redo it.</p>
        </div>
      )}

      {needsConsent && <ConsentCheckbox checked={values.consent} onChange={onConsent} />}
    </div>
  );
}
