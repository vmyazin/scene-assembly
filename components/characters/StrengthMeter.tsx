'use client';

import { STRENGTH_ADVICE, type StrengthReading } from '@/lib/characters/wizard';

/**
 * The consistency strength meter: pinned under the wizard's step bar from the
 * first screen to the last, with the one line of advice the spec asks for and
 * what would raise it next.
 */
export default function StrengthMeter({ reading }: { reading: StrengthReading }) {
  const percent = Math.round(reading.fill * 100);
  const tone =
    reading.strength === 'best'
      ? 'bg-[var(--neon-cyan)]'
      : reading.strength === 'great'
        ? 'bg-[var(--neon-cyan)]/80'
        : 'bg-[var(--neon-cyan)]/60';
  return (
    <section aria-label="Consistency strength" className="space-y-1.5 border-b border-[var(--border)] px-3.5 py-3 sm:px-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span id="strength-label" className="font-semibold text-[var(--foreground)]">
          Consistency strength
        </span>
        <div
          role="meter"
          aria-labelledby="strength-label"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={`${reading.label}, ${reading.count}`}
          className="h-2 min-w-[8rem] flex-1 overflow-hidden rounded-full bg-[var(--background-elevated)] ring-1 ring-[var(--border)]"
        >
          <div className={`h-full rounded-full transition-[width] duration-300 ${tone}`} style={{ width: `${percent}%` }} />
        </div>
        <span data-testid="strength-word" className="font-semibold text-[var(--foreground)]">
          {reading.label}
        </span>
        <span className="text-xs text-[var(--foreground-muted)]">{reading.count}</span>
      </div>
      <p className="text-xs text-[var(--foreground-muted)]">
        {STRENGTH_ADVICE} {reading.next}
      </p>
    </section>
  );
}
