/**
 * Scoring a result against its cast, and admitting a view to a character.
 * Host-independent: it sees decoded pixels and a `FaceScorer`, nothing else.
 *
 * Every comparison here is against a character's master image and only that.
 * Comparing to views added later is how a character walks away from itself
 * (each accepted image a little further out than the last), so nothing in this
 * file accepts a second reference for a character.
 */
import { admitsView } from '../thresholds';
import type { CharacterView, ResultMatch, ViewSlot } from '../types';
import { assignFaces } from './assign';
import { median } from './embedding';
import type { FaceEmbedding, FaceScorer, PixelImage, ScoredFrame } from './types';
import { largestFace } from './yunet';

/** Faces embedded per frame, most confident first. A crowd shot does not get to stall the run. */
export const MAX_FACES_PER_FRAME = 8;

/**
 * The identity of the person in a master image: the largest face in it. Null
 * when the detector finds none (an illustrated character, a creature), which
 * makes every result for that character "not scored" and never a low number.
 */
export async function embedMaster(scorer: FaceScorer, master: PixelImage): Promise<FaceEmbedding | null> {
  const face = largestFace(await scorer.detect(master));
  return face ? scorer.embed(master, face) : null;
}

export interface CastMaster {
  characterId: string;
  /** From `embedMaster`. Null when the master has no detectable face. */
  embedding: FaceEmbedding | null;
}

export interface FrameCosine {
  cosine: number;
  atSeconds?: number;
}

/** One character's frames to its stored numbers: the median, and the weakest frame with its time. */
export function summarizeFrames(found: readonly FrameCosine[], framesSampled: number) {
  const cosine = median(found.map((frame) => frame.cosine));
  if (cosine === null) return null;
  const weakest = found.reduce((low, frame) => (frame.cosine < low.cosine ? frame : low));
  return {
    cosine,
    min: weakest.cosine,
    ...(weakest.atSeconds !== undefined ? { minAtSeconds: weakest.atSeconds } : {}),
    framesWithFace: found.length,
    framesSampled,
  };
}

export interface ScoreFramesInput {
  scorer: FaceScorer;
  /** The sampled frames in order. A still image is one frame. Consumed lazily, so frames are never all in memory. */
  frames: Iterable<ScoredFrame> | AsyncIterable<ScoredFrame>;
  /** The cast in scene order, each with its master's embedding. */
  cast: readonly CastMaster[];
  scoredBy: 'browser' | 'server';
  now?: () => number;
}

/**
 * One entry per character, in cast order. A character whose face shows in at
 * least one frame is `scored` with the median over those frames; one that
 * never shows, or whose master has no face, is `unavailable` with `no-face`.
 * In a frame with several faces each face is given to one character only.
 */
export async function scoreFrames(input: ScoreFramesInput): Promise<ResultMatch[]> {
  const { scorer, cast } = input;
  const scorable = cast.map((member, index) => ({ member, index })).filter((entry) => entry.member.embedding !== null);
  const found: FrameCosine[][] = cast.map(() => []);
  let framesSampled = 0;
  for await (const frame of input.frames) {
    framesSampled += 1;
    if (scorable.length === 0) continue;
    const faces = (await scorer.detect(frame.image)).slice(0, MAX_FACES_PER_FRAME);
    if (faces.length === 0) continue;
    const embeddings: FaceEmbedding[] = [];
    for (const face of faces) embeddings.push(await scorer.embed(frame.image, face));
    const similarity = scorable.map((entry) => embeddings.map((embedding) => scorer.compare(entry.member.embedding!, embedding)));
    for (const assignment of assignFaces(similarity)) {
      found[scorable[assignment.member].index].push({
        cosine: assignment.cosine,
        ...(frame.atSeconds !== undefined ? { atSeconds: frame.atSeconds } : {}),
      });
    }
  }
  const scoredAt = (input.now ?? Date.now)();
  return cast.map((member, index): ResultMatch => {
    const summary = summarizeFrames(found[index], framesSampled);
    if (!summary) return { characterId: member.characterId, status: 'unavailable', reason: 'no-face' };
    return { characterId: member.characterId, status: 'scored', scorer: scorer.id, ...summary, scoredBy: input.scoredBy, scoredAt };
  });
}

export type AdmissionOutcome =
  /** `match` is the raw cosine to the master, or null when the view was accepted without a face check. */
  | { admitted: true; match: number | null; faceChecked: boolean }
  | { admitted: false; reason: 'different-person' | 'no-face'; match: number | null };

/**
 * Whether a new image may join a character, judged against the master image.
 *
 * - The master has no detectable face (an illustrated character): accepted,
 *   not face-checked. The character works; only the number is missing.
 * - The candidate has no face: accepted for the full-body slot as an outfit
 *   reference, "not face-checked"; refused for every other slot.
 * - Otherwise the candidate's largest face must clear the slot's admission
 *   threshold (`admitsView`, lower for profile and full body).
 */
export async function checkAdmission(input: { scorer: FaceScorer; master: PixelImage; candidate: PixelImage; slot: ViewSlot }): Promise<AdmissionOutcome> {
  const { scorer, slot } = input;
  const master = await embedMaster(scorer, input.master);
  if (!master) return { admitted: true, match: null, faceChecked: false };
  const face = largestFace(await scorer.detect(input.candidate));
  if (!face) {
    return slot === 'full-body' ? { admitted: true, match: null, faceChecked: false } : { admitted: false, reason: 'no-face', match: null };
  }
  const match = scorer.compare(master, await scorer.embed(input.candidate, face));
  return admitsView(match, slot) ? { admitted: true, match, faceChecked: true } : { admitted: false, reason: 'different-person', match };
}

/**
 * `checkAdmission` for a stored character. It loads exactly one image, the
 * master, however many views the character already has: an earlier angle is
 * never the yardstick for the next one.
 */
export async function checkViewAdmission(input: {
  scorer: FaceScorer;
  character: { masterViewId: string; views: readonly Pick<CharacterView, 'id' | 'slot'>[] };
  loadView: (viewId: string) => Promise<PixelImage>;
  candidate: PixelImage;
  slot: ViewSlot;
}): Promise<AdmissionOutcome> {
  const master = await input.loadView(input.character.masterViewId);
  return checkAdmission({ scorer: input.scorer, master, candidate: input.candidate, slot: input.slot });
}
