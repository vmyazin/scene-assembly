// lib/characters/thresholds.ts
/**
 * Every number that decides whether a face "matches", in one module, so the
 * wizard, the result badge, the Worker and the MCP tools cannot disagree.
 *
 * All thresholds are raw cosine similarity for SFace. Only the raw cosine and
 * the scorer id are stored on a result, so changing a number here never needs
 * rescoring. The values are the placeholders Simon kept on 2026-12-08; the
 * paid manual comparison in the spec's test plan replaces them.
 */
import type { ViewSlot } from './types';

/** A result scoring below this is flagged as drift. OpenCV's published same-person threshold on LFW is 0.363. */
export const DRIFT_BELOW = 0.36;

/** A new view joins the character at or above this. Deliberately stricter than drift. */
export const ADMIT_AT = 0.45;

/**
 * The lower bar for the profile and full-body slots, where face models are
 * weaker (full profile, small faces). The spec asks for "a lower bar" without
 * naming a number, so this starts at the drift threshold: never below the
 * published same-person line, and replaced by the same manual comparison.
 */
export const ADMIT_AT_WEAK_SLOT = DRIFT_BELOW;

/** The admission bar for a slot. The master and an outfit image are never admitted by score. */
export function admissionThreshold(slot: ViewSlot): number {
  return slot === 'profile' || slot === 'full-body' ? ADMIT_AT_WEAK_SLOT : ADMIT_AT;
}

/**
 * Whether a view may join the character. The cosine is always against the
 * master, never against a view that was added later: that is what stops each
 * accepted image from walking a little further from the original.
 */
export function admitsView(cosineToMaster: number, slot: ViewSlot): boolean {
  return Number.isFinite(cosineToMaster) && cosineToMaster >= admissionThreshold(slot);
}

export function isDrift(cosine: number): boolean {
  return cosine < DRIFT_BELOW;
}

/**
 * Raw cosine to the 0 to 100 number people see. Piecewise linear through fixed
 * anchors, so the two thresholds always land on the same displayed values (50
 * and 60) however the raw numbers are retuned. A starting calibration, like
 * the thresholds.
 */
const DISPLAY_ANCHORS: readonly (readonly [cosine: number, shown: number])[] = [
  [0, 0],
  [DRIFT_BELOW, 50],
  [ADMIT_AT, 60],
  [0.75, 90],
  [1, 100],
];

export function matchDisplayScore(cosine: number): number {
  if (!Number.isFinite(cosine) || cosine <= 0) return 0;
  if (cosine >= 1) return 100;
  for (let index = 1; index < DISPLAY_ANCHORS.length; index += 1) {
    const [x1, y1] = DISPLAY_ANCHORS[index];
    if (cosine > x1) continue;
    const [x0, y0] = DISPLAY_ANCHORS[index - 1];
    return Math.round(y0 + ((cosine - x0) / (x1 - x0)) * (y1 - y0));
  }
  return 100;
}

/** Green (holds), amber (check), red (drifted). The wording says "check" before it says "drifted". */
export type MatchBand = 'holds' | 'check' | 'drifted';

export function matchBand(cosine: number): MatchBand {
  if (isDrift(cosine)) return 'drifted';
  return cosine < ADMIT_AT ? 'check' : 'holds';
}

/**
 * Detector settings. They decide whether a face is "found" at all, which is
 * what separates a number from "not scored", so they live with the other
 * numbers. 0.9 is the confidence OpenCV's own YuNet sample uses and suits a
 * photograph; generated and stylised faces score lower, so this starts a
 * little under it. A face the detector is unsure about becomes "not scored",
 * never a low match. Placeholder, tuned by the same manual comparison.
 */
export const FACE_DETECT_MIN_SCORE = 0.8;
/** Overlap above which two detections are the same face (OpenCV's default). */
export const FACE_NMS_IOU = 0.3;
