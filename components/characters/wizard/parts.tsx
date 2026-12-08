'use client';

import type { ChangeEvent, ReactNode } from 'react';

/**
 * A file picker that reads as a button. The input stays in the document (only
 * visually hidden) so a keyboard, a screen reader and a test can all reach it
 * by its label.
 */
export function FilePick({
  label,
  children,
  onFile,
  disabled = false,
  className = 'btn-secondary text-xs',
}: {
  /** Accessible name of the input: "Add photo for profile". */
  label: string;
  children: ReactNode;
  onFile: (file: File) => void;
  disabled?: boolean;
  className?: string;
}) {
  const change = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onFile(file);
  };
  return (
    <label className={`${className} cursor-pointer ${disabled ? 'pointer-events-none opacity-50' : ''}`}>
      <input type="file" accept="image/png,image/jpeg,image/webp,image/*" className="sr-only" aria-label={label} disabled={disabled} onChange={change} />
      {children}
    </label>
  );
}

/**
 * The real-person consent checkbox (decided 2026-12-08). Required to save a
 * character that starts from photos or one image, and stored as
 * `realPersonConsentAt`. Voice gets its own checkbox in Phase 3.
 */
export function ConsentCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--background-elevated)]/60 p-3 text-sm text-[var(--foreground)]">
      <input type="checkbox" className="mt-0.5" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>
        This is me, or I have permission to use this person&apos;s likeness.
        <span className="mt-0.5 block text-xs text-[var(--foreground-muted)]">
          Required to save a character made from a photo. It is recorded with the character.
        </span>
      </span>
    </label>
  );
}

/** A short heading and supporting line at the top of a step. */
export function StepIntro({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-3 space-y-1">
      <h3 className="text-[0.9375rem] font-semibold text-[var(--foreground)]">{title}</h3>
      {children && <p className="text-sm text-[var(--foreground-muted)]">{children}</p>}
    </div>
  );
}
