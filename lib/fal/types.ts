// lib/fal/types.ts
import type { ResultCast } from '../characters/types';
import type { VideoEditCapability } from '../providers/video-edit';

export type FalMediaType = 'image' | 'video';
/** `frames` is first-and-last-frame to video: two ordered source images. */
export type FalInputMode = 'text' | 'image' | 'frames' | 'edit';
export type FalValue = string | number | boolean;
export type FalFieldType = 'text' | 'number' | 'boolean' | 'select';

export interface FalFieldOption {
  label: string;
  value: string | number;
}

export interface FalFieldDefinition {
  key: string;
  label: string;
  type: FalFieldType;
  description?: string;
  defaultValue?: FalValue;
  options?: FalFieldOption[];
  min?: number;
  max?: number;
  step?: number;
}

export interface FalModelVariant {
  id: string;
  endpointId: string;
  inputMode: FalInputMode;
  imageInputKey?: 'image_url' | 'image_urls' | 'start_image_url';
  imageInputMultiple?: boolean;
  maxInputImages?: number;
  /**
   * Where the opening and closing stills go on a `frames` variant. The two keys
   * differ per model — Veo takes `first_frame_url`/`last_frame_url` on its own
   * endpoint, while the rest hang `end_image_url` off image-to-video.
   */
  frameInputKeys?: { first: string; last: string };
  /**
   * Video-to-video edit. The last upload URL is `video_url`; any URLs before
   * it are `image_urls`. `edit` is the same limit block the source picker and
   * the Worker use for Runware and Comet.
   */
  edit?: VideoEditCapability;
  /** Vendor prompt ceiling. The queue route may be stricter still. */
  maxPromptLength?: number;
  fields: FalFieldDefinition[];
}

export interface FalModelDefinition {
  id: string;
  label: string;
  /**
   * Still runnable. The picker draws a badge; `label` stays the name a saved
   * job and `list_models` already use.
   */
  deprecated?: boolean;
  /** The model that took over, offered as a one-click switch while this one is selected. */
  replacedBy?: string;
  /** Short code appended to download filenames — see FAL_FILE_CODES. */
  fileCode: string;
  provider: string;
  description: string;
  mediaType: FalMediaType;
  variants: FalModelVariant[];
}

export type FalTaskState = 'queued' | 'running' | 'success' | 'fail' | 'timed_out' | 'cancelled';

export interface FalTask {
  requestId: string;
  state: FalTaskState;
  logs: string[];
  resultUrl?: string;
  mimeType?: string;
  error?: string;
}

export interface FalJob extends FalTask {
  id: string;
  modelId: string;
  mediaType: FalMediaType;
  inputMode: FalInputMode;
  prompt: string;
  /** LLM-derived filename slug for downloads; absent until the model answers. */
  slug?: string;
  /** Controls this ran with, snapshotted so a past run can be restored. */
  controlValues?: Record<string, string | number | boolean>;
  /**
   * The scene's characters, when it had any (an edit with elements). `prompt`
   * is then the compiled prompt, and the finished result files this with it so
   * it can be scored.
   */
  cast?: ResultCast;
  createdAt: number;
  updatedAt: number;
  pollAttempt: number;
}
