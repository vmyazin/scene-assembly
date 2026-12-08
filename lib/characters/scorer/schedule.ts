/**
 * Which instants of a clip are scored. A few frames, not every frame: five for
 * a clip up to 15 seconds (first, quarter, half, three-quarter, last), one per
 * three seconds beyond that, at most ten.
 *
 * A pure function like `descriptionSampleTimes` in `lib/video-frame.ts`, so the
 * browser and the scorer container sample the same instants and their scores
 * stay comparable.
 */

/** Clips up to this long get the five fixed frames. */
export const SCORE_SHORT_CLIP_SECONDS = 15;
export const SCORE_MIN_FRAMES = 5;
export const SCORE_MAX_FRAMES = 10;
/** Beyond a short clip, one frame for every this many seconds. */
export const SCORE_SECONDS_PER_FRAME = 3;
/** How far before the end the last sample sits. Shorter than one frame at any common rate, as in `lib/video-frame.ts`. */
const END_EPSILON_SECONDS = 0.01;
/** Samples closer than this are the same frame on a very short clip. */
const MIN_GAP_SECONDS = 0.05;

/** How many frames a clip of this length is sampled at, before near-duplicates are dropped. */
export function scoreFrameCount(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 1;
  if (durationSeconds <= SCORE_SHORT_CLIP_SECONDS) return SCORE_MIN_FRAMES;
  return Math.min(SCORE_MAX_FRAMES, Math.max(SCORE_MIN_FRAMES, Math.ceil(durationSeconds / SCORE_SECONDS_PER_FRAME)));
}

/**
 * The sample times in seconds, ascending, evenly spread from the first frame to
 * just before the end. A single instant when the duration is unknown or the
 * clip is too short to have a middle.
 */
export function scoreSampleTimes(durationSeconds: number, epsilonSeconds = END_EPSILON_SECONDS): number[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [0];
  const last = Math.max(0, durationSeconds - epsilonSeconds);
  if (last < MIN_GAP_SECONDS) return [0];
  const count = scoreFrameCount(durationSeconds);
  const times: number[] = [];
  for (let index = 0; index < count; index += 1) {
    // The final sample is `last` exactly, not a rounded neighbour of it.
    const time = index === count - 1 ? last : (durationSeconds * index) / (count - 1);
    if (times.every((kept) => Math.abs(kept - time) >= MIN_GAP_SECONDS)) times.push(Math.min(time, last));
  }
  return times;
}

/**
 * The long edge a frame is scaled down to before it is scored, on every host.
 * Enough pixels for a face that fills a tenth of the frame to still cover the
 * embedding model's 112 pixel crop, and small enough that ten frames are light.
 */
export const SCORE_FRAME_MAX_EDGE = 1280;
