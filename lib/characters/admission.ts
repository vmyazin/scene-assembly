/**
 * Admission for views that did not come from the person's own camera: an
 * angle drawn by Fill with AI, and a frame of a result promoted to an angle.
 *
 * The same checks an uploaded angle gets (`angleIntakeProblem`, then
 * `checkAdmission` against the master only, at the slot's bar from
 * `thresholds.ts`), with two more rules: the image shows exactly one face, and
 * the view joins only with a measured score. An upload may be accepted "not face-checked" (an illustrated master,
 * a full-body outfit shot); a generated or promoted view may not, because the
 * score is the only guard against drift creep it has. Pure apart from the scorer.
 */
import { checkAdmission } from './scorer/score';
import type { FaceScorer, PixelImage } from './scorer/types';
import type { AngleSlot } from './types';
import { angleIntakeProblem, type AngleRejection } from './wizard';

export type MeasuredAdmission =
  | { admitted: true; match: number }
  | { admitted: false; reason: AngleRejection; match: number | null };

export async function checkMeasuredAdmission(input: { scorer: FaceScorer; master: PixelImage; candidate: PixelImage; slot: AngleSlot }): Promise<MeasuredAdmission> {
  const { scorer, candidate, slot } = input;
  const faces = await scorer.detect(candidate);
  // A frame of a two-character shot would pass on its largest face and then
  // send the other person's face as this character in every later scene.
  if (faces.length > 1) return { admitted: false, reason: 'several-faces', match: null };
  const problem = angleIntakeProblem(candidate, faces, slot);
  if (problem) return { admitted: false, reason: problem, match: null };
  const outcome = await checkAdmission({ scorer, master: input.master, candidate, slot });
  if (!outcome.admitted) return { admitted: false, reason: outcome.reason, match: outcome.match };
  if (outcome.match === null) return { admitted: false, reason: 'unmeasured', match: null };
  return { admitted: true, match: outcome.match };
}
