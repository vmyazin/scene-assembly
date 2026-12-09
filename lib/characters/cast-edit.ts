// lib/characters/cast-edit.ts
/**
 * A cast on an edit: the compiled scene's elements and images go in front of
 * the person's own references, in the one reference list an edit uploads.
 *
 * Pure and built on relative imports. The studio's fal.ai workspace calls it
 * with the person's packed tray; the MCP tools build the same plan through
 * `castEditPlan` with an agent's references as plain images.
 */
import { materializeEditReferences, type EditReferenceInput, type EditReferencePlan } from '../providers/edit-references';
import type { EditReferenceSpec } from '../providers/types';

import { castEditPlan, type CompiledScene } from './compile';

const SOURCE_PLACEHOLDER = 'https://source.invalid/video';

export interface CastEditMedia<F> {
  /** Cast files first, in the compiler's send order, then the person's own. */
  files: F[];
  plan: EditReferencePlan;
  /** Placeholder upload list for the catalog validator; the source is last. */
  uploadUrls: string[];
  references: EditReferenceInput;
}

/**
 * The person's packed edit references with the cast in front.
 * `castFiles` are the bytes of `scene.images`, in that order.
 */
export function castEditMedia<F>(
  scene: Pick<CompiledScene, 'images' | 'grouping'>,
  castFiles: readonly F[],
  own: { files: readonly F[]; plan?: EditReferencePlan },
  spec: EditReferenceSpec
): CastEditMedia<F> {
  if (castFiles.length !== scene.images.length) throw new Error('A character image is missing from this edit.');
  const files = [...castFiles, ...own.files];
  const plan = castEditPlan(scene, own.plan, own.files.length);
  const referenceUrls = files.map((_, index) => `https://reference.invalid/${index}`);
  return {
    files,
    plan,
    uploadUrls: [...referenceUrls, SOURCE_PLACEHOLDER],
    references: { ...materializeEditReferences(spec, referenceUrls, plan), video: SOURCE_PLACEHOLDER },
  };
}

/** How much of the edit tray the cast takes, for its labels and slot count. */
export function castTrayShare(scene: Pick<CompiledScene, 'images' | 'grouping'> | null | undefined): { elements: number; images: number; files: number } {
  if (!scene?.grouping) return { elements: 0, images: 0, files: 0 };
  return { elements: scene.grouping.elements.length, images: scene.grouping.images.length, files: scene.images.length };
}
