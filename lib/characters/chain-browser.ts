/**
 * "Continue from this shot" in the studio: read a finished result, compare
 * its frames to every character's master, and hand the frame that holds to
 * the next shot (`store/useChainStore.ts`). Faces are compared here, in the
 * browser, like every score shown in the studio.
 *
 * Browser only: the bytes and the scorer come through `characterDeps()`, so
 * tests drive it with a fake scorer and synthetic frames.
 */
import type { RatingTarget } from '@/lib/results/rating';
import type { ChainFrame } from '@/store/useChainStore';

import { characterViewBlob, type CastableCharacter } from './cast';
import { chainMasters, chainProblemText, pickChainFrame, secondsLabel } from './chain';
import type { ResultCast } from './types';
import { characterDeps } from './wizard-deps';

export type ChainOutcome =
  /** The closing frame holds. */
  | { kind: 'ready'; frame: ChainFrame }
  /** The closing frame does not; an earlier sampled frame does, and is offered. */
  | { kind: 'earlier'; frame: ChainFrame; problem: string }
  /** No sampled frame holds: offer a reroll of this shot instead. */
  | { kind: 'none'; problem: string };

/** A short, file-like label for a shot: its slug, or the start of its prompt. */
export function shotLabel(slug: string | undefined, prompt: string): string {
  if (slug?.trim()) return slug.trim().slice(0, 80);
  const words = prompt.replace(/@(\w+)/g, '$1').trim().split(/\s+/).slice(0, 8).join(' ');
  return (words || 'previous shot').slice(0, 80);
}

const fileSlug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'shot';

export async function chainFromResult(input: {
  target: RatingTarget;
  cast: ResultCast;
  characters: readonly CastableCharacter[];
  from: string;
  fromJobId?: string;
}): Promise<ChainOutcome> {
  const { cast, characters } = input;
  const members = cast.members.map((member) => {
    const character = characters.find((entry) => entry.id === member.characterId);
    if (!character) throw new Error(`${member.name} has been deleted, so this shot cannot be checked before continuing.`);
    return { member, character };
  });
  const deps = characterDeps();
  const media = await deps.resultMedia(input.target);
  if (!media) throw new Error('This result is no longer available in this browser.');
  if (media.kind !== 'video') throw new Error('Only a clip can be continued from.');
  const stills = await deps.resultFrames(media);
  const scorer = await deps.scorer();
  const masters = await chainMasters(
    scorer,
    await Promise.all(
      members.map(async ({ member, character }) => ({
        characterId: member.characterId,
        name: character.name,
        master: await deps.decode(await characterViewBlob(character, character.masterViewId)),
      }))
    )
  );
  const frames = await Promise.all(stills.map(async (still) => ({ image: await deps.decode(still.blob), ...(still.atSeconds !== undefined ? { atSeconds: still.atSeconds } : {}) })));
  const pick = await pickChainFrame(scorer, masters, frames);
  if (pick.kind === 'none') {
    return { kind: 'none', problem: `${chainProblemText(pick.last)} No sampled frame of this shot holds every character, so it is not chained. Reroll this shot, or continue without characters.` };
  }
  const still = stills[pick.index];
  const earlier = pick.kind === 'earlier';
  const at = earlier && still.atSeconds !== undefined ? secondsLabel(still.atSeconds) : null;
  const frame: ChainFrame = {
    file: new File([still.blob], `${fileSlug(input.from)}-${at ? `frame-${at}` : 'last-frame'}.png`, { type: still.blob.type || 'image/png' }),
    from: input.from,
    ...(input.fromJobId ? { fromJobId: input.fromJobId } : {}),
    ...(earlier && still.atSeconds !== undefined ? { atSeconds: still.atSeconds } : {}),
    matches: pick.check.matches,
    cast: members.map(({ member }) => ({ characterId: member.characterId, ...(member.lookId ? { lookId: member.lookId } : {}) })),
  };
  if (!earlier) return { kind: 'ready', frame };
  return { kind: 'earlier', frame, problem: chainProblemText(pick.last) };
}
