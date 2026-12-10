/**
 * The creation wizard's rules, kept out of the components so they can be read
 * and tested on their own: the steps, the strength meter's reading, the
 * angle intake checks and their sentences, and the hand-over to the store.
 *
 * Pure apart from types. Thresholds come from `thresholds.ts` only.
 */
import { MASTER_CHECK_LIMITS, greyCrop } from './master-checks';
import { largestFace } from './scorer/yunet';
import type { DetectedFace, PixelImage } from './scorer/types';
import { matchDisplayScore } from './thresholds';
import {
  ANGLE_SLOTS,
  MAX_IDENTITY_VIEWS,
  consistencyStrength,
  type AngleSlot,
  type CharacterLook,
  type CharacterOrigin,
  type ConsistencyStrength,
  type ViewOrigin,
  type ViewSlot,
} from './types';

/**
 * Five steps. The spec's Voice step ships in Phase 3; until then it is absent,
 * not shown and skipped.
 */
export const WIZARD_STEPS = [
  { id: 'start', label: 'Name' },
  { id: 'master', label: 'Master photo' },
  { id: 'angles', label: 'Angles' },
  { id: 'look', label: 'Look' },
  { id: 'test', label: 'Test shot' },
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number]['id'];

export const ORIGIN_CHOICES: readonly { origin: CharacterOrigin; label: string; detail: string }[] = [
  { origin: 'photos', label: 'Photos you have', detail: 'Several photos of the same face. The strongest start.' },
  { origin: 'one-image', label: 'One image', detail: 'A single picture becomes the master image. Add angles later.' },
  { origin: 'text', label: 'A text description', detail: 'An image Model draws a portrait from your words. You approve it first.' },
];

export const SLOT_LABELS: Record<ViewSlot, string> = {
  master: 'Master image',
  'three-quarter-left': '3/4 left',
  'three-quarter-right': '3/4 right',
  profile: 'Profile',
  'full-body': 'Full body',
  look: 'Outfit',
};

/** One line under the meter, always visible. The spec's wording. */
export const STRENGTH_ADVICE = '3-5 clear views of the same face give the best results. More than that doesn\'t help.';

export interface StrengthReading {
  strength: ConsistencyStrength;
  /** "Good", "Great", "Best", or "No views yet". */
  label: string;
  /** 0 to 1, how much of the bar is filled. Master warnings take a little off. */
  fill: number;
  views: number;
  /** "1 of 5 views". */
  count: string;
  /** What would raise it next. */
  next: string;
}

const STRENGTH_LABELS: Record<ConsistencyStrength, string> = { none: 'No views yet', good: 'Good', great: 'Great', best: 'Best' };

/**
 * Good with a master, Great at three views, Best at five. A master check that
 * warns lowers the bar a little without changing the word, because the photo
 * still works: it only matches less reliably.
 */
export function strengthReading(slots: readonly ViewSlot[], masterWarnings = 0): StrengthReading {
  const views = slots.filter((slot) => slot !== 'look').length;
  const strength = consistencyStrength(slots.map((slot) => ({ slot })));
  const penalty = views > 0 ? Math.min(0.5, masterWarnings * 0.06) / MAX_IDENTITY_VIEWS : 0;
  const fill = views === 0 ? 0 : Math.max(0.06, Math.min(1, views / MAX_IDENTITY_VIEWS - penalty));
  const next =
    views === 0
      ? 'Start with a master image: one clear photo of the face, looking at the camera.'
      : masterWarnings > 0 && views < 3
        ? 'The master image has a warning. A clearer photo matches more reliably.'
        : views < 3
          ? `Add ${3 - views} more ${3 - views === 1 ? 'angle' : 'angles'} of the same face to reach Great.`
          : views < MAX_IDENTITY_VIEWS
            ? `Add ${MAX_IDENTITY_VIEWS - views} more for Best, or stop here.`
            : 'Every slot is filled.';
  return { strength, label: STRENGTH_LABELS[strength], fill, views, count: `${views} of ${MAX_IDENTITY_VIEWS} views`, next };
}

/** Why an angle was not added. The first two come from the admission check against the master. */
export type AngleRejection = 'different-person' | 'no-face' | 'too-dark' | 'front-view' | 'unreadable' | 'unmeasured' | 'several-faces';

/** The face is too dark to compare when its mean brightness is under this (0 to 255). A placeholder. */
export const TOO_DARK_BELOW = 45;
/**
 * How far the nose sits from the middle of the eyes, as a share of the eye
 * distance. Under this the head faces the camera. Only the profile slot uses
 * it, and conservatively: a three-quarter view can look nearly frontal. A placeholder.
 */
export const FRONTAL_YAW_BELOW = 0.06;

/** Left-right turn of a face from its landmarks: 0 is straight on, larger is more turned. */
export function faceYaw(face: DetectedFace): number {
  const [rightEye, leftEye, nose] = face.landmarks;
  const eyeDistance = Math.hypot(leftEye.x - rightEye.x, leftEye.y - rightEye.y);
  if (eyeDistance === 0) return 1;
  const middle = (rightEye.x + leftEye.x) / 2;
  return Math.abs(nose.x - middle) / eyeDistance;
}

/**
 * Checks an angle must pass before it is compared to the master: light enough
 * to read, and for the profile slot, not a front view. Null when it may go on
 * to the admission check.
 */
export function angleIntakeProblem(image: PixelImage, faces: readonly DetectedFace[], slot: AngleSlot): AngleRejection | null {
  const face = largestFace(faces);
  if (!face) return null;
  const crop = greyCrop(image, face.box, MASTER_CHECK_LIMITS.sampleEdge);
  if (crop.values.length > 0) {
    let sum = 0;
    for (let index = 0; index < crop.values.length; index += 1) sum += crop.values[index];
    if (sum / crop.values.length < TOO_DARK_BELOW) return 'too-dark';
  }
  if (slot === 'profile' && faces.length === 1 && faceYaw(face) < FRONTAL_YAW_BELOW) return 'front-view';
  return null;
}

/** "Not added: IMG_2291.jpg looks like a different person (match 38)." */
export function rejectionText(fileName: string, reason: AngleRejection, match: number | null): string {
  switch (reason) {
    case 'different-person':
      return `Not added: ${fileName} looks like a different person${match === null ? '' : ` (match ${matchDisplayScore(match)})`}.`;
    case 'no-face':
      return `Not added: no face found in ${fileName}.`;
    case 'too-dark':
      return `Not added: ${fileName} is too dark to compare.`;
    case 'front-view':
      return `Not added: ${fileName} is a front view, not a profile.`;
    case 'unreadable':
      return `Not added: ${fileName} could not be read. Use a PNG, JPEG or WebP image.`;
    case 'several-faces':
      return `Not added: ${fileName} shows more than one face, and an angle must show only this character.`;
    case 'unmeasured':
      return `Not added: ${fileName} could not be compared to the master image, and a generated or promoted view joins only with a match score.`;
  }
}

/** The pose each angle slot asks an image Model for. */
const FILL_POSES: Record<AngleSlot, string> = {
  'three-quarter-left': 'head and shoulders, head turned three-quarters to the left',
  'three-quarter-right': 'head and shoulders, head turned three-quarters to the right',
  profile: 'head and shoulders in full side profile',
  'full-body': 'full body from head to feet, standing, facing the camera',
};

/**
 * The prompt Fill with AI sends with the master and the views so far. The
 * master goes first and the prompt names it, because only the master decides
 * whether the result is admitted.
 */
export function fillAnglePrompt(slot: AngleSlot, description: string): string {
  const described = description.trim().replace(/\s+/g, ' ');
  return [
    `Photograph of the same person as in the first reference image, ${FILL_POSES[slot]}.`,
    'Keep the exact face, hair, skin tone and build of the first reference image; the other references show the same person.',
    ...(described ? [described] : []),
    'Neutral expression, even soft light, plain light-grey background, sharp focus.',
  ].join(' ');
}

/** What a generated angle is called in the sentences above. */
export const FILL_FILE_NAME = 'the generated angle';

/** The label under an admitted angle. */
export function admittedLabel(match: number | null): string {
  return match === null ? 'Not face-checked' : `Match ${matchDisplayScore(match)}`;
}

/** One image held by the wizard before the character is saved. */
export interface DraftView {
  id: string;
  slot: ViewSlot;
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
  origin: ViewOrigin;
  /** Raw cosine to the master. Null for the master and for an angle that was not face-checked. */
  match: number | null;
  fileName: string;
  addedAt: number;
}

export interface DraftLook extends Omit<CharacterLook, 'viewId'> {
  image?: DraftView;
}

export const ANGLE_ORDER: readonly AngleSlot[] = ANGLE_SLOTS;

/** Where a text start's portrait comes from: the prompt sent to the image Model. */
export function portraitPrompt(description: string): string {
  const subject = description.trim().replace(/\.+$/, '');
  return `Head-and-shoulders portrait photograph of ${subject}. Looking straight at the camera, neutral expression, even soft light, plain light-grey background, sharp focus on the face.`;
}

/** The prompt the test shot runs. Short and still, so the face stays large and readable. */
export function testShotPrompt(handle: string): string {
  return `@${handle} turns slowly toward the camera and smiles. Medium close-up, soft daylight, plain background.`;
}
