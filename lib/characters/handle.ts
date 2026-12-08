// lib/characters/handle.ts
/**
 * Handle rules. The handle is what `@` matches in a prompt: letters, digits and
 * underscores, unique per owner without regard to case.
 */

export const MAX_HANDLE_LENGTH = 32;
const HANDLE_PATTERN = /^[A-Za-z0-9_]+$/;

/**
 * Strings a vendor already reads as a prompt token: `Image1`, `image_1`,
 * `Video1`, `Audio1`, `Element1`, `actor1`, and the same with any number.
 * A character with one of these as its handle would make `@Image1` ambiguous,
 * so they are refused, in any letter case.
 */
const RESERVED_HANDLE = /^(?:image|video|audio|element|actor)_?\d+$/i;

export function isReservedHandle(handle: string): boolean {
  return RESERVED_HANDLE.test(handle);
}

/** The form uniqueness is checked in. */
export function handleKey(handle: string): string {
  return handle.toLowerCase();
}

/** Null when the handle is usable, otherwise the sentence to show beside the field. */
export function handleError(handle: string): string | null {
  if (!handle) return 'Add a handle, so you can type @ and the handle in a prompt.';
  if (handle.length > MAX_HANDLE_LENGTH) return `Use at most ${MAX_HANDLE_LENGTH} characters for the handle.`;
  if (!HANDLE_PATTERN.test(handle)) return 'A handle can use letters, digits and underscores only.';
  if (isReservedHandle(handle)) return `@${handle} already means something to a Model. Choose a different handle.`;
  return null;
}

export function isValidHandle(handle: string): boolean {
  return handleError(handle) === null;
}

/**
 * A handle suggested from a name: "Mara Okafor" becomes `Mara_Okafor`. Falls
 * back to `character` when nothing usable is left, and steps aside from a
 * reserved token by adding a suffix letter rather than a digit.
 */
export function handleFromName(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_HANDLE_LENGTH);
  const handle = base || 'character';
  return isReservedHandle(handle) ? `${handle.slice(0, MAX_HANDLE_LENGTH - 2)}_x` : handle;
}

/**
 * The handle to use when `wanted` may already be taken: `mara`, then `mara_2`,
 * `mara_3`. Never overwrites and never merges; both characters are kept.
 */
export function uniqueHandle(wanted: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(handleKey));
  if (!used.has(handleKey(wanted))) return wanted;
  // `image_2` is a vendor token, so a handle like `image` takes a letter before its number.
  const stem = isReservedHandle(`${wanted}_2`) ? `${wanted}_x` : wanted;
  for (let n = 2; n < 10_000; n += 1) {
    const suffix = `_${n}`;
    const candidate = `${stem.slice(0, MAX_HANDLE_LENGTH - suffix.length)}${suffix}`;
    if (!used.has(handleKey(candidate)) && !isReservedHandle(candidate)) return candidate;
  }
  throw new Error('No free handle is left for this name.');
}

/**
 * `@word` tokens in a prompt, in order. `@` only starts a handle at a word
 * boundary, so an email address is left alone.
 */
export const MENTION_PATTERN = /(?<![A-Za-z0-9_@])@([A-Za-z0-9_]+)/g;

export function promptMentions(prompt: string): string[] {
  return [...prompt.matchAll(MENTION_PATTERN)].map((match) => match[1]);
}

/**
 * The prompt with every `@handle` for this character replaced by `replacement`
 * (its name, so the sentence still reads). Used when a character is taken out
 * of the scene: a typed handle left behind would put it straight back.
 */
export function removeMention(prompt: string, handle: string, replacement: string): string {
  const key = handleKey(handle);
  return prompt.replace(MENTION_PATTERN, (token, word: string) => (handleKey(word) === key ? replacement : token));
}
