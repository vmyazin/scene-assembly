'use client';

import { Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';

import type { CastableCharacter } from '@/lib/characters/cast';
import type { CompileResult, ResolvedCastMember } from '@/lib/characters/compile';
import { identityViews } from '@/lib/characters/types';

import { MasterThumb } from './media';

/**
 * The cast strip above the prompt: one chip per character in the scene, with
 * its master thumbnail, the chosen look and how many of its views this Model
 * will be sent ("3 of 5"). Adding a chip and typing `@handle` give the same
 * scene; the compiler reads both.
 */
export default function CastStrip({
  characters,
  members,
  compiled,
  onAdd,
  onRemove,
  onLook,
  disabled = false,
}: {
  characters: readonly CastableCharacter[];
  members: readonly ResolvedCastMember[];
  /** The scene compiled for the selected Model, for the counts, warnings and any block. */
  compiled: CompileResult | null;
  onAdd: (characterId: string) => void;
  onRemove: (characterId: string) => void;
  onLook: (characterId: string, lookId: string | undefined) => void;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const pickerId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const inCast = new Set(members.map((member) => member.character.id));
  const available = characters.filter((character) => !inCast.has(character.id));

  useEffect(() => {
    if (adding) listRef.current?.querySelector<HTMLElement>('button, a')?.focus();
  }, [adding]);

  const sent = (characterId: string) => (compiled?.ok ? compiled.members.find((member) => member.characterId === characterId) : undefined);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Cast">
        <span className="mr-0.5 text-[0.7rem] font-medium uppercase tracking-[0.16em] text-[var(--foreground-muted)]">Cast</span>
        {members.map(({ character: resolved, lookId }) => {
          const character = characters.find((item) => item.id === resolved.id);
          if (!character) return null;
          const member = sent(character.id);
          const available = member?.viewsAvailable ?? identityViews(character.views).length;
          const count = member ? `${member.viewsSent} of ${available}` : `${available} ${available === 1 ? 'view' : 'views'}`;
          return (
            <span
              key={character.id}
              data-testid="cast-chip"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--neon-cyan)]/35 bg-[var(--neon-cyan)]/8 py-0.5 pl-0.5 pr-1.5 text-xs text-[var(--foreground)]"
            >
              <MasterThumb character={character} className="h-6 w-6 rounded-full" />
              <span className="font-medium">{character.name}</span>
              {character.looks.length > 0 && (
                <select
                  aria-label={`Look for ${character.name}`}
                  className="min-h-0 rounded-md border-0 bg-transparent py-0 pl-1 pr-5 text-xs"
                  value={lookId ?? ''}
                  disabled={disabled}
                  onChange={(event) => onLook(character.id, event.target.value || undefined)}
                >
                  <option value="">No look</option>
                  {character.looks.map((look) => (
                    <option key={look.id} value={look.id}>{look.label}</option>
                  ))}
                </select>
              )}
              <span className="text-[var(--foreground-muted)]" title="Views this Model will be sent">· {count}</span>
              <button
                type="button"
                aria-label={`Remove ${character.name} from the scene`}
                disabled={disabled}
                className="rounded-full p-0.5 text-[var(--foreground-muted)] hover:text-[var(--foreground)]"
                onClick={() => onRemove(character.id)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          );
        })}
        <span className="relative">
          <button
            ref={triggerRef}
            type="button"
            aria-expanded={adding}
            aria-controls={pickerId}
            disabled={disabled}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--border-hover)] px-2 py-0.5 text-xs text-[var(--foreground-muted)] hover:text-[var(--foreground)]"
            onClick={() => setAdding((open) => !open)}
          >
            <Plus size={12} aria-hidden="true" /> Add character
          </button>
          {adding && (
            <ul
              id={pickerId}
              ref={listRef}
              aria-label="Characters"
              className="absolute left-0 top-full z-20 mt-1 max-h-64 w-56 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--background-elevated)] p-1 shadow-lg"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setAdding(false);
                  triggerRef.current?.focus();
                }
              }}
            >
              {available.map((character) => (
                <li key={character.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-[var(--surface-hover)]"
                    onClick={() => {
                      onAdd(character.id);
                      setAdding(false);
                      triggerRef.current?.focus();
                    }}
                  >
                    <MasterThumb character={character} className="h-6 w-6 rounded-full" />
                    <span className="min-w-0 flex-1 truncate">{character.name}</span>
                    <span className="text-xs text-[var(--foreground-muted)]">@{character.handle}</span>
                  </button>
                </li>
              ))}
              {available.length === 0 && <li className="px-2 py-1.5 text-xs text-[var(--foreground-muted)]">Every character is in the scene.</li>}
              <li className="mt-1 border-t border-[var(--border)] pt-1">
                <Link href="/characters?new=1" className="block rounded-md px-2 py-1.5 text-sm text-[var(--neon-cyan)] hover:bg-[var(--surface-hover)]">
                  New character…
                </Link>
              </li>
            </ul>
          )}
        </span>
      </div>
      {compiled && !compiled.ok && (
        <p role="alert" className="text-xs text-red-300">{compiled.block.message}</p>
      )}
      {compiled?.ok && compiled.warnings.length > 0 && (
        <ul aria-label="Cast notes" className="space-y-0.5 text-xs text-[var(--foreground-muted)]">
          {compiled.warnings.map((warning) => (
            <li key={warning.code === 'views-dropped' ? warning.characterId : warning.code}>{warning.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
