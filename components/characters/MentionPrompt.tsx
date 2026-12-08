'use client';

import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type SyntheticEvent } from 'react';

import AutoExpandingPrompt from '@/components/AutoExpandingPrompt';
import { handleKey } from '@/lib/characters/handle';

/** `@` then the start of a handle, right before the caret. `@` only counts at a word boundary, as in `MENTION_PATTERN`. */
const OPEN_MENTION = /(?<![A-Za-z0-9_@])@([A-Za-z0-9_]*)$/;
const MAX_SUGGESTIONS = 8;

type PromptProps = ComponentProps<typeof AutoExpandingPrompt>;

export interface MentionCharacter {
  id: string;
  name: string;
  handle: string;
}

/**
 * The shared prompt field with `@handle` autocomplete. With no characters it
 * is exactly `AutoExpandingPrompt`. Typing `@` lists the handles that match
 * what follows; Enter or Tab inserts one, Escape closes the list, and typing
 * on simply keeps the text.
 */
export default function MentionPrompt({
  characters,
  value,
  onValue,
  onChange,
  onKeyDown,
  fieldRef: outerRef,
  ...props
}: Omit<PromptProps, 'value'> & {
  characters: readonly MentionCharacter[];
  value: string;
  /** The new prompt after a handle was inserted. */
  onValue: (next: string) => void;
}) {
  const listId = useId();
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const fieldRef = outerRef ?? ownRef;
  const [query, setQuery] = useState<{ start: number; end: number; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const caretAfter = useRef<number | null>(null);

  const matches = query
    ? characters
        .filter((character) => {
          const text = query.text.toLowerCase();
          return handleKey(character.handle).startsWith(text) || character.name.toLowerCase().startsWith(text);
        })
        .slice(0, MAX_SUGGESTIONS)
    : [];
  const open = matches.length > 0;

  useLayoutEffect(() => {
    if (caretAfter.current === null || !fieldRef.current) return;
    fieldRef.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  });

  const read = (field: HTMLTextAreaElement) => {
    if (characters.length === 0) return setQuery(null);
    const caret = field.selectionStart ?? field.value.length;
    const found = field.value.slice(0, caret).match(OPEN_MENTION);
    setQuery(found ? { start: caret - found[0].length, end: caret, text: found[1] } : null);
    setActive(0);
  };

  const insert = (character: MentionCharacter) => {
    if (!query) return;
    const before = value.slice(0, query.start);
    const after = value.slice(query.end);
    const token = `@${character.handle}`;
    const spacer = after.startsWith(' ') ? '' : ' ';
    caretAfter.current = before.length + token.length + 1;
    onValue(`${before}${token}${spacer}${after}`);
    setQuery(null);
    fieldRef.current?.focus();
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        insert(matches[Math.min(active, matches.length - 1)]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setQuery(null);
        return;
      }
    }
    onKeyDown?.(event);
  };

  const optionId = (index: number) => `${listId}-${index}`;

  return (
    <div className="relative">
      <AutoExpandingPrompt
        {...props}
        fieldRef={fieldRef}
        value={value}
        aria-autocomplete={characters.length ? 'list' : undefined}
        aria-controls={open ? listId : undefined}
        aria-expanded={characters.length ? open : undefined}
        aria-activedescendant={open ? optionId(Math.min(active, matches.length - 1)) : undefined}
        onChange={(event) => {
          onChange?.(event);
          read(event.currentTarget);
        }}
        onKeyDown={keyDown}
        onSelect={(event: SyntheticEvent<HTMLTextAreaElement>) => {
          props.onSelect?.(event);
          if (query) read(event.currentTarget);
        }}
        onBlur={(event) => {
          props.onBlur?.(event);
          setQuery(null);
        }}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Characters"
          className="absolute left-2 top-full z-20 mt-1 w-64 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background-elevated)] p-1 shadow-lg"
        >
          {matches.map((character, index) => (
            <li
              key={character.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className={`flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm ${index === active ? 'bg-[var(--neon-cyan)]/12 text-[var(--foreground)]' : 'text-[var(--foreground-muted)]'}`}
              // Keeps focus (and the caret) in the prompt while choosing with the pointer.
              onMouseDown={(event) => {
                event.preventDefault();
                insert(character);
              }}
            >
              <span className="font-medium">@{character.handle}</span>
              <span className="truncate text-xs">{character.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
