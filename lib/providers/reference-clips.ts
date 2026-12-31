// lib/providers/reference-clips.ts
/**
 * Reference video and reference audio, as distinct from a source clip being edited
 * and from reference images.
 *
 * Limits are the ones the vendor pages publish, except video bytes: Runware allows
 * 200 MB and this app stops at 100 MB, the same cap as an edit source, because the
 * browser upload is a data URI and account uploads share that 100 MB ceiling.
 * Atlas Seedance 2.0 Fast's own ceiling is 50 MB, which is already under that.
 *
 * Read 2026-10-12:
 * - https://runware.ai/docs/models/bytedance-seedance-2-5.md
 * - https://www.atlascloud.ai/models/bytedance/seedance-2.5/reference-to-video
 * - https://www.atlascloud.ai/models/bytedance/seedance-2.0-fast/reference-to-video/llms.txt
 */
import { sizeTier, type ProviderMode, type ProviderModel, type ReferenceClipLimit, type ReferenceClipsCapability, type VideoPromptSyntax } from './types';

export const REFERENCE_AUDIO_MIMES = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave', 'audio/x-wav'] as const;
export const REFERENCE_VIDEO_MIMES = ['video/mp4', 'video/quicktime'] as const;
/** Account and browser ceiling. Runware's page allows 200 MB. */
export const REFERENCE_VIDEO_MAX_BYTES = 100_000_000;
export const REFERENCE_AUDIO_MAX_BYTES = 15_000_000;

const VIDEO_EXTENSIONS: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime' };
const AUDIO_EXTENSIONS: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav' };

export function isReferenceAudioMime(mime: string): boolean {
  return (REFERENCE_AUDIO_MIMES as readonly string[]).includes(mime);
}

export function isReferenceVideoMime(mime: string): boolean {
  return (REFERENCE_VIDEO_MIMES as readonly string[]).includes(mime);
}

/** Browsers often leave `file.type` empty for WAV. The extension is the fallback. */
export function referenceClipMime(file: { type: string; name: string }, kind: 'video' | 'audio'): string {
  const type = file.type.toLowerCase();
  const table = kind === 'video' ? VIDEO_EXTENSIONS : AUDIO_EXTENSIONS;
  if (type && (kind === 'video' ? isReferenceVideoMime(type) : isReferenceAudioMime(type))) return type === 'audio/mp3' ? 'audio/mpeg' : type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return table[ext] ?? type;
}

/**
 * The File the upload will declare. An empty type or `audio/mp3` becomes the
 * MIME the Worker accepts; the original is kept when it already matches.
 */
export function fileWithReferenceClipType(file: File, kind: 'video' | 'audio'): File {
  const type = referenceClipMime(file, kind);
  if (!type || type === file.type) return file;
  return new File([file], file.name, { type, lastModified: file.lastModified });
}

const SEEDANCE_25_VIDEO: ReferenceClipLimit = {
  max: 10, minSeconds: 2, maxSeconds: 30, maxTotalSeconds: 30, maxBytes: REFERENCE_VIDEO_MAX_BYTES,
  accept: REFERENCE_VIDEO_MIMES, formatsLabel: 'MP4 or MOV', token: 'Video',
  minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5,
};

const SEEDANCE_25_AUDIO: ReferenceClipLimit = {
  max: 10, minSeconds: 2, maxSeconds: 30, maxTotalSeconds: 30, maxBytes: REFERENCE_AUDIO_MAX_BYTES,
  accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
};

/** Runware Seedance 2.5. Audio may be the only reference. Text and reference modes; frames and edit stay off. */
export const SEEDANCE_25_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['text', 'reference'],
  audioRequiresVisual: false,
  video: SEEDANCE_25_VIDEO,
  audio: SEEDANCE_25_AUDIO,
};

/**
 * Atlas Seedance 2.5 reference-to-video. Same counts as Runware, plus the pixel
 * and frame-rate bounds that page publishes and Runware's parameter table does not.
 * The endpoint is reference-only, so text-to-video on Atlas is a different model id.
 */
export const ATLAS_SEEDANCE_25_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['reference'],
  audioRequiresVisual: false,
  video: { ...SEEDANCE_25_VIDEO, minPixels: 409_600, maxPixels: 8_295_044, minFps: 24, maxFps: 60 },
  audio: SEEDANCE_25_AUDIO,
};

/**
 * Seedance 2.5 Flash takes half as many clips as 2.5: 5 videos and 5 audio.
 * Lengths, pixels and ratios are 2.5's. Read 2026-11-19 from
 * https://runware.ai/docs/models/bytedance-seedance-2-5-flash and
 * https://www.atlascloud.ai/models/bytedance/seedance-2.5-flash/reference-to-video/llms.txt
 */
export const SEEDANCE_25_FLASH_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['text', 'reference'],
  audioRequiresVisual: false,
  video: { ...SEEDANCE_25_VIDEO, max: 5 },
  audio: { ...SEEDANCE_25_AUDIO, max: 5 },
};

/**
 * Runware Seedance 2.6 Flash, read 2026-12-21 from the model's `schema.json`
 * (`inputs`, `x-constraints`, `x-modes`). Up to 5 reference videos and 5 audio
 * clips; each clip 1.8–30 s and 30 s together per list; videos 300–6000 px a
 * side, ratio 0.4–2.5, 23.8–60 fps, at most 200 MB (the app stops at 100 MB);
 * audio at most 15 MiB (the app stops at 15 MB). Every combination is an
 * `x-modes` entry, so audio may be the only reference. Flash publishes no
 * pixel-area bound; 2.6 does (below). Text and reference modes, as 2.5: frame
 * images refuse every reference list, and edit takes a source video instead.
 */
const SEEDANCE_26_VIDEO: ReferenceClipLimit = {
  max: 5, minSeconds: 1.8, maxSeconds: 30, maxTotalSeconds: 30, maxBytes: REFERENCE_VIDEO_MAX_BYTES,
  accept: REFERENCE_VIDEO_MIMES, formatsLabel: 'MP4 or MOV', token: 'Video',
  minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5, minFps: 23.8, maxFps: 60,
};

const SEEDANCE_26_AUDIO: ReferenceClipLimit = {
  max: 5, minSeconds: 1.8, maxSeconds: 30, maxTotalSeconds: 30, maxBytes: REFERENCE_AUDIO_MAX_BYTES,
  accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
};

export const SEEDANCE_26_FLASH_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['text', 'reference'],
  audioRequiresVisual: false,
  video: SEEDANCE_26_VIDEO,
  audio: SEEDANCE_26_AUDIO,
};

/**
 * Runware Seedance 2.6, same schema read: twice Flash's counts (10 videos, 10
 * audio clips) and an `area` bound of 407,696–8,847,360 pixels on each
 * reference video. Lengths, edges, ratio and frame rate are Flash's.
 */
export const SEEDANCE_26_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['text', 'reference'],
  audioRequiresVisual: false,
  video: { ...SEEDANCE_26_VIDEO, max: 10, minPixels: 407_696, maxPixels: 8_847_360 },
  audio: { ...SEEDANCE_26_AUDIO, max: 10 },
};

/** Atlas Seedance 2.5 Flash reference-to-video, with the pixel and frame-rate bounds its page publishes. */
export const ATLAS_SEEDANCE_25_FLASH_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['reference'],
  audioRequiresVisual: false,
  video: { ...SEEDANCE_25_VIDEO, max: 5, minPixels: 409_600, maxPixels: 8_295_044, minFps: 24, maxFps: 60 },
  audio: { ...SEEDANCE_25_AUDIO, max: 5 },
};

/**
 * Atlas HappyWan reference-to-video, read 2026-12-09 from
 * https://www.atlascloud.ai/models/alibaba/happywan/reference-to-video and
 * its schema. Up to 10 videos and 10 audio clips, each 2–45 s and 45 s
 * combined per list; any one list may be the only reference. Videos are MP4 or
 * MOV, 24–60 fps, each edge 240–4096 px, at most 8:1. The page allows 200 MB
 * per video; this app stops at its own 100 MB upload ceiling. No pixel-count
 * bound is published, so none is set.
 */
export const ATLAS_HAPPYWAN_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['reference'],
  audioRequiresVisual: false,
  video: {
    max: 10, minSeconds: 2, maxSeconds: 45, maxTotalSeconds: 45, maxBytes: REFERENCE_VIDEO_MAX_BYTES,
    accept: REFERENCE_VIDEO_MIMES, formatsLabel: 'MP4 or MOV', token: 'Video',
    minEdge: 240, maxEdge: 4096, minRatio: 1 / 8, maxRatio: 8, minFps: 24, maxFps: 60,
  },
  audio: {
    max: 10, minSeconds: 2, maxSeconds: 45, maxTotalSeconds: 45, maxBytes: REFERENCE_AUDIO_MAX_BYTES,
    accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
  },
};

/**
 * Runware FLUX 3.1 Video, read 2026-12-10 from
 * https://runware.ai/docs/models/bfl-flux-3-1-video and its `schema.json`
 * (`x-constraints`): `inputs.referenceVideos` MP4 or MOV, each at most 50 MiB
 * (52,428,800 bytes) and 20 s; `inputs.referenceAudios` each at most 20 MiB
 * and 20 s; up to 8 per list and 8 files in total across reference images,
 * videos and audio. Any one list may be the only reference.
 *
 * Bytes are the app's own caps where those are lower (audio stays at 15 MB);
 * video is the vendor's 50 MiB because that is under the app's 100 MB. The page
 * publishes no shortest length, no combined length, and no pixel, ratio or
 * frame-rate bound, so none is invented: `minSeconds` is 1 only so a clip the
 * probe reads as a single frame is refused, and `maxTotalSeconds` is the
 * per-file cap times the count (no combined bound).
 */
export const FLUX_31_VIDEO_REFERENCE_CLIPS: ReferenceClipsCapability = {
  // Reference mode only. A clip in Text mode would turn the run into a
  // reference run, billed at the reference rate the Text estimate does not use.
  modes: ['reference'],
  audioRequiresVisual: false,
  maxFiles: 8,
  video: {
    max: 8, minSeconds: 1, maxSeconds: 20, maxTotalSeconds: 160,
    maxBytes: Math.min(REFERENCE_VIDEO_MAX_BYTES, 50 * 1024 * 1024),
    accept: REFERENCE_VIDEO_MIMES, formatsLabel: 'MP4 or MOV', token: 'Video',
  },
  audio: {
    max: 8, minSeconds: 1, maxSeconds: 20, maxTotalSeconds: 160,
    maxBytes: Math.min(REFERENCE_AUDIO_MAX_BYTES, 20 * 1024 * 1024),
    accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
  },
};

/**
 * Runware LTX-2.3 Pro audio-to-video, read 2026-12-14 from the model's
 * `schema.json` (`inputs.audio`, `x-constraints`, `x-modes`). One audio track,
 * UUID or URL, that "drives the generated video, whose length follows the
 * audio": 2–20 s at the 720p and 1080p widths, 2–10 s at 2K and 4K, at most
 * 32 MiB. It goes alone (audio-to-video), beside a first frame, or beside a
 * first and last frame, so it is offered in Text, Image and First/last frame
 * modes. With it the vendor refuses `duration` and `settings.audio`.
 *
 * Bytes are the app's 15 MB audio ceiling, under the vendor's 32 MiB. No
 * reference video: `inputs.video` on this model is a clip to extend, which is
 * not wired (docs/claude/specs/2026-12-14-ltx-2-3-pro.md).
 */
export const LTX_23_PRO_AUDIO_CLIPS: ReferenceClipsCapability = {
  modes: ['text', 'image', 'frames'],
  audioRequiresVisual: false,
  drivingAudio: { maxSecondsByTier: { '2K': 10, '4K': 10 } },
  audio: {
    max: 1, minSeconds: 2, maxSeconds: 20, maxTotalSeconds: 20,
    maxBytes: Math.min(REFERENCE_AUDIO_MAX_BYTES, 32 * 1024 * 1024),
    accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
  },
};

/**
 * Runware PixVerse V7, read 2026-12-17 from the model's `schema.json`
 * (`inputs`, `x-constraints`, `x-modes`). `inputs.referenceVideos` up to 5,
 * each at most 50 MiB, at least 3 s, at most 3839 px on either side, 30 s
 * together; `inputs.referenceAudios` up to 5, each at most 15 MiB and at
 * least 3 s, 30 s together. Every combination of reference images, videos and
 * audio is an `x-modes` entry, so any one list may be the only reference.
 * Each item is sent as `{video, tag}` / `{audio, tag}` (lib/providers/runware.ts).
 *
 * Bytes are the vendor's where they are under the app's caps (video 50 MiB,
 * under 100 MB) and the app's where they are not (audio 15 MB, under the
 * vendor's 15 MiB). No single-clip ceiling is published beyond the 30 s total,
 * so `maxSeconds` is that total. No combined file count, no pixel floor, ratio
 * or frame-rate bound is published, so none is invented (the `minEdge` of 1
 * only lets `maxEdge` be checked; the probe needs both).
 */
export const PIXVERSE_V7_REFERENCE_CLIPS: ReferenceClipsCapability = {
  // Reference mode only: "frameImages cannot be combined with" any reference
  // list, and a clip in Text mode would be a reference run the Text tray hides.
  modes: ['reference'],
  audioRequiresVisual: false,
  video: {
    max: 5, minSeconds: 3, maxSeconds: 30, maxTotalSeconds: 30,
    maxBytes: Math.min(REFERENCE_VIDEO_MAX_BYTES, 50 * 1024 * 1024),
    accept: REFERENCE_VIDEO_MIMES, formatsLabel: 'MP4 or MOV', token: 'Video',
    minEdge: 1, maxEdge: 3839,
  },
  audio: {
    max: 5, minSeconds: 3, maxSeconds: 30, maxTotalSeconds: 30,
    maxBytes: Math.min(REFERENCE_AUDIO_MAX_BYTES, 15 * 1024 * 1024),
    accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
  },
};

/**
 * Runware Vidu Q4 Preview, read 2026-12-31 from the model's `schema.json`
 * (`inputs.referenceAudios`, `x-constraints`, `x-modes`, `allOf`). Up to 3
 * voice clips, UUID or URL, each 3–12 s and at most 50 MB; "each one is a
 * voice sample for the reference image in the same position", so audio needs
 * reference images, and 2 or 3 clips need at least as many images. No
 * reference video. Sent as plain strings, not tagged objects
 * (lib/providers/runware.ts, `applyViduQ4Task`).
 *
 * Bytes are the app's 15 MB audio ceiling, under the vendor's 50 MB. No total
 * length is published, so `maxTotalSeconds` is the per-clip cap times three.
 */
export const VIDU_Q4_REFERENCE_CLIPS: ReferenceClipsCapability = {
  // Reference mode only: "frameImages cannot be used with referenceImages or
  // referenceAudios", and a voice needs a reference image to belong to.
  modes: ['reference'],
  audioRequiresVisual: true,
  voicesForImages: true,
  audio: {
    max: 3, minSeconds: 3, maxSeconds: 12, maxTotalSeconds: 36,
    maxBytes: Math.min(REFERENCE_AUDIO_MAX_BYTES, 50 * 1024 * 1024),
    accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
  },
};

/** Atlas Seedance 2.0 reference-to-video. Audio is refused unless an image or video is attached. */
export const SEEDANCE_20_REFERENCE_CLIPS: ReferenceClipsCapability = {
  modes: ['reference'],
  audioRequiresVisual: true,
  video: {
    max: 3, minSeconds: 2, maxSeconds: 15, maxTotalSeconds: 15, maxBytes: 50_000_000,
    accept: REFERENCE_VIDEO_MIMES, formatsLabel: 'MP4 or MOV', token: 'Video',
    minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5,
    minPixels: 409_600, maxPixels: 2_086_876, minFps: 24, maxFps: 60,
  },
  audio: {
    max: 3, minSeconds: 2, maxSeconds: 15, maxTotalSeconds: 15, maxBytes: REFERENCE_AUDIO_MAX_BYTES,
    accept: REFERENCE_AUDIO_MIMES, formatsLabel: 'MP3 or WAV', token: 'Audio',
  },
};

export function referenceClipsFor(model: ProviderModel | undefined, mode: ProviderMode): ReferenceClipsCapability | undefined {
  const clips = model?.referenceClips;
  if (!clips?.modes.includes(mode)) return undefined;
  return clips;
}

/**
 * Whether this run is made to an audio track (`drivingAudio`): the capability
 * treats audio that way and one is attached. Such a run sends no duration and
 * no audio switch, and is priced at `audioToVideoRate`.
 */
export function drivesWithAudio(capability: ReferenceClipsCapability | undefined, audios: number): boolean {
  return Boolean(capability?.drivingAudio) && audios > 0;
}

/** The longest driving audio at this size: the tier's own cap, else the clip limit's. */
export function drivingAudioMaxSeconds(capability: ReferenceClipsCapability, sizeLabel: string | undefined): number {
  const base = capability.audio?.maxSeconds ?? 0;
  const tier = sizeLabel ? sizeTier(sizeLabel) : undefined;
  const capped = tier ? capability.drivingAudio?.maxSecondsByTier?.[tier] : undefined;
  return capped !== undefined ? Math.min(base, capped) : base;
}

/**
 * The tier rule a single file cannot see when it is attached, because the
 * size can change afterwards: LTX-2.3 Pro takes 20 s of audio at 1080p and
 * 10 s at 4K. Checked again at submit by the workspace and by the Worker.
 */
export function drivingAudioLengthError(capability: ReferenceClipsCapability, sizeLabel: string | undefined, seconds: number): string | null {
  if (!capability.drivingAudio || !capability.audio) return null;
  const min = capability.audio.minSeconds;
  const max = drivingAudioMaxSeconds(capability, sizeLabel);
  if (!Number.isFinite(seconds) || seconds < min - 0.05 || seconds > max + 0.05) {
    const tier = sizeLabel ? sizeTier(sizeLabel) : undefined;
    return `The audio must be ${min}–${max} seconds${tier ? ` at ${tier}` : ''}. This one is ${Number.isFinite(seconds) ? seconds.toFixed(1) : '?'}s.`;
  }
  return null;
}

/**
 * The seconds an audio-driven run is estimated at: the audio's length, rounded
 * up to a whole second so the figure is never under a charge billed in whole
 * seconds. Runware's reported cost replaces it once the run ends.
 */
export function drivingAudioPricedSeconds(seconds: number | undefined): number | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.ceil(seconds - 1e-6);
}

export function clipToken(syntax: VideoPromptSyntax | undefined, token: 'Video' | 'Audio' | 'Image', index: number): string {
  const n = index + 1;
  if (syntax === 'at-image-underscore-index') return `@${token.toLowerCase()}_${n}`;
  if (syntax === 'at-image-index') return `@${token}${n}`;
  if (syntax === 'triple-angle') return `<<<${token.toLowerCase()}_${n}>>>`;
  return `${token} ${n}`;
}

export interface ProbedClip {
  durationSeconds: number;
  width?: number;
  height?: number;
  fps?: number;
}

function bytesLabel(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

/** Type and size, before the file is opened. */
export function referenceClipFileError(spec: ReferenceClipLimit, file: { type: string; size: number; name: string }): string | null {
  const mime = referenceClipMime(file, spec.token === 'Video' ? 'video' : 'audio');
  const accepted = spec.accept.map((item) => (item === 'audio/mp3' ? 'audio/mpeg' : item));
  if (!accepted.includes(mime) || file.size <= 0 || file.size > spec.maxBytes) {
    return spec.token === 'Video'
      ? `Choose an ${spec.formatsLabel} video up to ${bytesLabel(spec.maxBytes)}.`
      : `Choose an ${spec.formatsLabel} file up to ${bytesLabel(spec.maxBytes)}.`;
  }
  return null;
}

/** Duration, dimensions and frame rate once the file has been read. */
export function referenceClipProbeError(spec: ReferenceClipLimit, probed: ProbedClip, existingSeconds = 0): string | null {
  const seconds = probed.durationSeconds;
  if (!Number.isFinite(seconds) || seconds <= 0) return `Could not read that ${spec.token === 'Video' ? 'video' : 'audio'}'s length.`;
  if (seconds < spec.minSeconds - 0.05 || seconds > spec.maxSeconds + 0.05) {
    return `Each reference ${spec.token === 'Video' ? 'video' : 'audio clip'} must be ${spec.minSeconds}–${spec.maxSeconds} seconds. This one is ${seconds.toFixed(1)}s.`;
  }
  if (existingSeconds + seconds > spec.maxTotalSeconds + 0.05) {
    return `Reference ${spec.token === 'Video' ? 'videos' : 'audio'} together must be ${spec.maxTotalSeconds} seconds or shorter.`;
  }
  if (spec.token === 'Video' && spec.minEdge !== undefined && spec.maxEdge !== undefined) {
    const { width = 0, height = 0 } = probed;
    if (!width || !height) return 'Could not read that video\'s dimensions.';
    if (width < spec.minEdge || height < spec.minEdge || width > spec.maxEdge || height > spec.maxEdge) {
      return `Reference video width and height must be between ${spec.minEdge} and ${spec.maxEdge} pixels.`;
    }
    if (spec.minRatio !== undefined && spec.maxRatio !== undefined && (width / height < spec.minRatio || width / height > spec.maxRatio)) {
      // From the limit, not a fixed 2.5:1: HappyWan allows 8:1.
      const side = (ratio: number) => String(Math.round(ratio * 100) / 100);
      return `Choose a reference video between 1:${side(1 / spec.minRatio)} and ${side(spec.maxRatio)}:1.`;
    }
    const pixels = width * height;
    if (spec.minPixels !== undefined && pixels < spec.minPixels) return `This model needs at least ${spec.minPixels.toLocaleString('en-US')} reference-video pixels.`;
    if (spec.maxPixels !== undefined && pixels > spec.maxPixels) return `This model accepts at most ${spec.maxPixels.toLocaleString('en-US')} reference-video pixels.`;
    if (probed.fps !== undefined && spec.minFps !== undefined && spec.maxFps !== undefined && (probed.fps < spec.minFps || probed.fps > spec.maxFps)) {
      return `This clip is ${probed.fps} fps. Reference videos for this model need ${spec.minFps}–${spec.maxFps} fps.`;
    }
  }
  return null;
}

export function referenceClipCountError(spec: ReferenceClipLimit, count: number): string | null {
  if (count > spec.max) {
    return `Add up to ${spec.max} reference ${spec.token === 'Video' ? `video${spec.max === 1 ? '' : 's'}` : `audio clip${spec.max === 1 ? '' : 's'}`}.`;
  }
  return null;
}

/**
 * Whole-set rules that a single file cannot see: 2.0 audio needs a picture or
 * a video, and FLUX 3.1 Video takes 8 files in total across all three lists.
 */
export function referenceClipSetError(
  capability: ReferenceClipsCapability,
  counts: { images: number; videos: number; audios: number },
): string | null {
  const total = counts.images + counts.videos + counts.audios;
  if (capability.maxFiles !== undefined && total > capability.maxFiles) {
    return `This model takes up to ${capability.maxFiles} references in total across images, videos and audio. Remove ${total - capability.maxFiles}.`;
  }
  // Vidu Q4 Preview: each clip is the voice of the image in its position.
  if (capability.voicesForImages && counts.audios > counts.images) {
    return counts.images === 0
      ? 'Add a reference image. Each voice clip speaks for the reference image in the same position.'
      : `Each voice clip speaks for the reference image in the same position, so ${counts.audios} voice clips need ${counts.audios} reference images. Add ${counts.audios - counts.images} more, or remove a clip.`;
  }
  if (counts.audios > 0 && capability.audioRequiresVisual && counts.images === 0 && counts.videos === 0) {
    return 'Add a reference image or reference video. This model cannot use audio on its own.';
  }
  return null;
}

/** `Voice of @Image1` for a model whose audio clips are the voices of its images, else the clip's own token. */
export function audioClipLabel(capability: Pick<ReferenceClipsCapability, 'voicesForImages'> | undefined, syntax: VideoPromptSyntax | undefined, index: number): string {
  return capability?.voicesForImages ? `Voice of ${clipToken(syntax, 'Image', index)}` : clipToken(syntax, 'Audio', index);
}
