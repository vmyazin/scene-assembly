/**
 * Shot chaining's guard (spec, Consistency engine (c)): a frame from the
 * previous shot is chained into the next one only after it is compared to
 * every character's master image and nobody in it has drifted.
 *
 * Chaining a drifted frame is how drift compounds: each hop would copy a copy.
 * So the frame is held to the drift line against the master, the same
 * comparison a result's badge makes, and never against another frame.
 *
 * Host-independent and pure apart from the scorer it is given. The studio
 * decodes the frames and supplies the masters (`components/characters/ChainActions.tsx`).
 */
import { embedMaster, scoreFrames, type CastMaster } from './scorer/score';
import type { FaceScorer, PixelImage } from './scorer/types';
import { isDrift, matchDisplayScore } from './thresholds';
import type { ResultCastMember } from './types';

export interface ChainMember {
  characterId: string;
  name: string;
}

/** One character's comparison in a candidate frame. `cosine` is null when it could not be measured. */
export interface ChainFrameMatch {
  characterId: string;
  name: string;
  /** Raw cosine to the master, or null. */
  cosine: number | null;
  /**
   * - `holds`: found and not drifted.
   * - `not-face-checked`: the master has no detectable face (an illustrated
   *   character), so nothing can be compared; it never blocks, as with admission.
   * - `drifted`: under the drift line.
   * - `missing`: the master has a face but this frame does not show it.
   */
  status: 'holds' | 'not-face-checked' | 'drifted' | 'missing';
}

export interface ChainFrameCheck {
  /** True when no character is drifted or missing. */
  ok: boolean;
  matches: ChainFrameMatch[];
  atSeconds?: number;
}

export interface ChainMasters {
  members: readonly ChainMember[];
  /** Per member, in order: the master's embedding, null when its master has no face. */
  embeddings: readonly CastMaster[];
}

/** Embeds each master once, for checking several candidate frames. */
export async function chainMasters(
  scorer: FaceScorer,
  members: readonly (ChainMember & { master: PixelImage })[]
): Promise<ChainMasters> {
  const embeddings: CastMaster[] = [];
  for (const member of members) embeddings.push({ characterId: member.characterId, embedding: await embedMaster(scorer, member.master) });
  return { members: members.map(({ characterId, name }) => ({ characterId, name })), embeddings };
}

/** Compares one frame to every master. Each face in it is given to one character only. */
export async function checkChainFrame(scorer: FaceScorer, masters: ChainMasters, frame: { image: PixelImage; atSeconds?: number }): Promise<ChainFrameCheck> {
  const scored = await scoreFrames({ scorer, frames: [{ image: frame.image }], cast: masters.embeddings, scoredBy: 'browser' });
  const matches = masters.members.map((member, index): ChainFrameMatch => {
    if (masters.embeddings[index].embedding === null) return { ...member, cosine: null, status: 'not-face-checked' };
    const entry = scored[index];
    if (entry.status !== 'scored') return { ...member, cosine: null, status: 'missing' };
    return { ...member, cosine: entry.cosine, status: isDrift(entry.cosine) ? 'drifted' : 'holds' };
  });
  return {
    ok: matches.every((match) => match.status === 'holds' || match.status === 'not-face-checked'),
    matches,
    ...(frame.atSeconds !== undefined ? { atSeconds: frame.atSeconds } : {}),
  };
}

export type ChainFramePick =
  /** The closing frame passed: chain it. */
  | { kind: 'last'; index: number; check: ChainFrameCheck }
  /** The closing frame failed and an earlier sampled frame passed: offer that one. */
  | { kind: 'earlier'; index: number; check: ChainFrameCheck; last: ChainFrameCheck }
  /** No sampled frame passed: offer a reroll of the previous shot instead. */
  | { kind: 'none'; last: ChainFrameCheck };

/**
 * Picks the frame to chain from a shot's sampled frames, given in time order
 * with the closing frame last. The closing frame is wanted; when it fails,
 * the latest earlier frame that passes is offered instead (the spec's "last
 * sampled frame that passed"). Frames are checked from the end and the search
 * stops at the first pass, so a clip that ends well costs one comparison.
 */
export async function pickChainFrame(
  scorer: FaceScorer,
  masters: ChainMasters,
  frames: readonly { image: PixelImage; atSeconds?: number }[]
): Promise<ChainFramePick> {
  if (frames.length === 0) throw new Error('This shot has no frame to continue from.');
  const lastIndex = frames.length - 1;
  const last = await checkChainFrame(scorer, masters, frames[lastIndex]);
  if (last.ok) return { kind: 'last', index: lastIndex, check: last };
  for (let index = lastIndex - 1; index >= 0; index -= 1) {
    const check = await checkChainFrame(scorer, masters, frames[index]);
    if (check.ok) return { kind: 'earlier', index, check, last };
  }
  return { kind: 'none', last };
}

/** "0:03.2"-free, plain seconds: "3.2s". */
export function secondsLabel(seconds: number): string {
  return `${seconds.toFixed(1)}s`;
}

/** Why a frame cannot be chained, in one sentence per character that failed. */
export function chainProblemText(check: ChainFrameCheck, where = 'the last frame'): string {
  const sentences = check.matches.flatMap((match) => {
    if (match.status === 'drifted') return [`${match.name} may have drifted in ${where} (match ${matchDisplayScore(match.cosine ?? 0)}).`];
    if (match.status === 'missing') return [`${match.name} is not in ${where}, so it cannot be checked against the master image.`];
    return [];
  });
  return sentences.join(' ');
}

/** The chained shot's cast members that still exist, in the order they were cast. */
export function chainMembers(cast: { members: readonly ResultCastMember[] }, exists: (characterId: string) => boolean): ChainMember[] {
  return cast.members.filter((member) => exists(member.characterId)).map((member) => ({ characterId: member.characterId, name: member.name }));
}

/** A short, file-like label for a shot: its slug, or the start of its prompt. Never a URL. */
export function shotLabel(slug: string | undefined, prompt: string): string {
  if (slug?.trim()) return slug.trim().slice(0, 80);
  const words = prompt.replace(/@(\w+)/g, '$1').trim().split(/\s+/).slice(0, 8).join(' ');
  return (words || 'previous shot').slice(0, 80);
}
