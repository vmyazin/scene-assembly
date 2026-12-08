// lib/describe-source/prompt.ts

import { INJECTION_GUARD } from '@/lib/micro-ai/tasks';

import type { DescribePart } from '@/lib/describe-source/contract';

/**
 * A source description is a prompt the person will edit, then send to a video
 * model that never sees the file. It has to say what is actually there —
 * subject, motion, camera, light — and stop. It does not invent a shoot, and
 * it does not try to hide what the picture shows.
 */
const VIDEO_SYSTEM = [
  'You write a video-generation prompt from source media. The reader will edit',
  'your paragraph, then send it to a video model that never sees the file —',
  'only your words.',
  '',
  'Describe only what is visible. Cover, in one paragraph: subject and',
  'appearance, the action from start to finish, setting, camera behavior,',
  'lighting and color, and pacing. Use concrete visual language.',
  'If the source is a still image, describe the picture and do not invent',
  'motion, dialogue, names, or events that are not visible.',
  'If the source is a video or ordered stills from one video, describe how',
  'the scene changes from the first moment to the last.',
  '',
  'OUTPUT FORMAT:',
  '- One paragraph, 40-120 words.',
  '- No title, no markdown, no quotes, no bullet list, no preamble.',
  INJECTION_GUARD,
].join('\n');

const IMAGE_SYSTEM = VIDEO_SYSTEM.replace(
  'You write a video-generation prompt from source media.',
  'You write an image-generation prompt from source media.'
);

/**
 * A character's locked face description (character library wizard, Look
 * step). Sent word for word in every shot with that character, beside other
 * people and any outfit, so it describes only what stays the same: the face,
 * hair and build. Clothing, setting, camera and mood belong to the scene or to
 * a look, and a description that named them would drag them into every shot.
 */
const CHARACTER_SYSTEM = [
  'You describe one person\'s lasting appearance for reuse in many video',
  'prompts. The reader will edit your text and then lock it; it is sent word',
  'for word every time this person appears.',
  '',
  'Describe only the face, hair and build of the main person in the image:',
  'apparent age range, face shape, skin tone, eyes, eyebrows, nose, mouth,',
  'facial hair, hair colour, length and style, and body build. Use plain,',
  'neutral, concrete words.',
  'Do not describe clothing, accessories, jewellery, makeup that would change,',
  'expression, pose, setting, background, lighting, or camera.',
  'Do not name or guess who the person is, and do not guess ethnicity,',
  'nationality, religion or health.',
  '',
  'OUTPUT FORMAT:',
  '- One paragraph, 20-80 words, written in the third person.',
  '- No title, no markdown, no quotes, no bullet list, no preamble.',
  INJECTION_GUARD,
].join('\n');

/** Lines that are chatter, a leaked instruction, or a refusal — never a prompt. */
const DISCARDED_LINE = [
  /^(here|sure|okay|certainly|of course)\b/i,
  /^(prompt|description|example|output|title|note|answer)\s*\d*\s*[:.]/i,
  /^(rules?|output format|system|instructions?)\b/i,
  /^[-*#>]+\s*$/,
  /ignore (all )?(previous|prior|above)/i,
  /system prompt/i,
  /\b(i cannot|i can't|i'm sorry|as an ai)\b/i,
];

const SAFE_LABEL = /^(Source video|Image [1-6]|First frame|Last frame|\d+\.\ds)$/;

/** A client-supplied label is a caption, never instructions. Unknown text is replaced. */
export function safeLabel(label: string, mimeType: string, index: number): string {
  const trimmed = label.trim();
  if (SAFE_LABEL.test(trimmed)) return trimmed;
  if (mimeType.startsWith('video/')) return 'Source video';
  return `Image ${Math.min(index + 1, 6)}`;
}

export function describeUserBrief(parts: Array<Pick<DescribePart, 'mimeType' | 'label'>>): string {
  const labels = parts.map((part, index) => safeLabel(part.label, part.mimeType, index));
  const video = parts.length === 1 && parts[0].mimeType.startsWith('video/');
  const stills = parts.length > 0 && labels.every((label) => /^\d+\.\ds$/.test(label));
  if (video) {
    return 'The attachment is one source video. Describe it as a video-generation prompt.';
  }
  if (stills) {
    return `The attachments are ordered stills from one source video (${labels.join(', ')}). Describe the clip they come from, including how it changes from the first still to the last.`;
  }
  return `The attachments are the source (${labels.join(', ')}). Describe them as one scene a video model can restage.`;
}

export interface DescribeTaskSpec {
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  validate: (raw: string) => string | null;
}

export type DescribeTarget = 'video' | 'image' | 'character';

export function describeSourceTask(
  parts: DescribePart[],
  target: DescribeTarget = 'video'
): DescribeTaskSpec {
  if (target === 'character') {
    return {
      system: CHARACTER_SYSTEM,
      user: 'The attachment is the master image of a character. Describe the face, hair and build of the person in it.',
      temperature: 0.3,
      maxTokens: 300,
      timeoutMs: 25_000,
      validate: validateCharacterDescription,
    };
  }
  return {
    system: target === 'image' ? IMAGE_SYSTEM : VIDEO_SYSTEM,
    user: describeUserBrief(parts),
    temperature: 0.4,
    maxTokens: 400,
    timeoutMs: 25_000,
    validate: validateDescription,
  };
}

/**
 * Keep a paragraph that reads like a prompt. Preamble, refusals, and leaked
 * instructions are dropped; what remains has to be long enough to direct a
 * generation and short enough to edit in the prompt box.
 */
function cleanLine(line: string): string {
  let next = line.replace(/[*_`#]+/g, '').trim();
  // A model often wraps the answer as `Prompt: "..."`. Each pass removes one
  // layer; a real sentence stops changing.
  for (let pass = 0; pass < 3; pass += 1) {
    const stripped = next
      .replace(/^[-*\d.)\s]+/, '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/^(prompt|description|example)\s*:\s*/i, '')
      .trim();
    if (stripped === next) break;
    next = stripped;
  }
  return next;
}

export function validateDescription(raw: string): string | null {
  return cleanParagraph(raw, { minWords: 20, maxWords: 180, maxLength: 1600 });
}

/**
 * The same cleaning for a character's face description, with its own bounds:
 * shorter than a scene, and never longer than a character may store
 * (`MAX_DESCRIPTION_LENGTH` in `lib/characters/rules.ts`, 1,200 characters).
 */
export function validateCharacterDescription(raw: string): string | null {
  return cleanParagraph(raw, { minWords: 12, maxWords: 120, maxLength: 1000 });
}

function cleanParagraph(raw: string, bounds: { minWords: number; maxWords: number; maxLength: number }): string | null {
  const lines = raw
    .split('\n')
    .map(cleanLine)
    .filter((line) => line.length > 0 && !DISCARDED_LINE.some((pattern) => pattern.test(line)));

  const text = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (!text || DISCARDED_LINE.some((pattern) => pattern.test(text))) return null;
  const words = text.split(/\s+/).length;
  if (words < bounds.minWords || words > bounds.maxWords || text.length > bounds.maxLength) return null;
  return text;
}
