'use client';

import { Loader2, Plus, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';

import { MAX_DESCRIPTION_LENGTH, MAX_LOOK_DESCRIPTION_LENGTH, MAX_LOOK_LABEL_LENGTH, MAX_LOOKS } from '@/lib/characters/rules';
import type { DraftLook } from '@/lib/characters/wizard';

import { BlobImage } from '../media';
import { FilePick, StepIntro } from './parts';

/**
 * Step 4: the locked face description and the outfits.
 *
 * The description can be drafted by the Describe source helper, which sends
 * the master image to a vision model. That is the one place the face leaves
 * the browser before a generation, so the step says so beside the button and
 * offers writing it by hand instead.
 */
export default function LookStep({
  description,
  locked,
  drafting,
  draftError,
  looks,
  onDescription,
  onLock,
  onDraft,
  onAddLook,
  onRemoveLook,
}: {
  description: string;
  locked: boolean;
  drafting: boolean;
  draftError: string | null;
  looks: DraftLook[];
  onDescription: (text: string) => void;
  onLock: (locked: boolean) => void;
  onDraft: () => void;
  onAddLook: (look: { label: string; description: string; image?: File }) => void;
  onRemoveLook: (id: string) => void;
}) {
  const descriptionId = useId();
  const disclosureId = useId();
  const labelId = useId();
  const outfitId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [label, setLabel] = useState('');
  const [outfit, setOutfit] = useState('');
  const [image, setImage] = useState<File | undefined>(undefined);

  const add = () => {
    if (!label.trim()) return;
    onAddLook({ label: label.trim(), description: outfit.trim(), ...(image ? { image } : {}) });
    setLabel('');
    setOutfit('');
    setImage(undefined);
  };

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <StepIntro title="Face description">
          One short paragraph about the face, hair and build. Once locked it is sent word for word in every shot. Leave clothing out: outfits are looks, below.
        </StepIntro>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-secondary text-xs" disabled={drafting || locked} aria-describedby={disclosureId} onClick={onDraft}>
            {drafting ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
            {drafting ? 'Drafting…' : 'Draft from the master image'}
          </button>
          <button type="button" className="btn-secondary text-xs" disabled={locked} onClick={() => field.current?.focus()}>
            Write it myself
          </button>
        </div>
        <p id={disclosureId} className="text-xs text-[var(--foreground-muted)]">
          Drafting sends the master image to a vision model. It is the one step where the face leaves this browser before you generate. Skip it and write the text yourself if you prefer.
        </p>
        {draftError && <p role="alert" className="text-sm text-red-300">{draftError}</p>}
        <label htmlFor={descriptionId} className="sr-only">Face description</label>
        <textarea
          id={descriptionId}
          ref={field}
          rows={4}
          value={description}
          maxLength={MAX_DESCRIPTION_LENGTH}
          readOnly={locked}
          onChange={(event) => onDescription(event.target.value)}
          placeholder="In her thirties, short dark curly hair, a narrow face with freckles, brown eyes, slight build."
          className="w-full"
        />
        <label className="flex items-start gap-2 text-sm text-[var(--foreground)]">
          <input type="checkbox" className="mt-0.5" checked={locked} disabled={!description.trim()} onChange={(event) => onLock(event.target.checked)} />
          <span>
            Lock this description
            <span className="block text-xs text-[var(--foreground-muted)]">Locked text is sent word for word and cannot be edited after saving. You can save without locking and lock it later.</span>
          </span>
        </label>
      </section>

      <section className="space-y-2">
        <StepIntro title="Looks (optional)">
          Outfits you can switch between per shot. A look never changes the face description.
        </StepIntro>
        {looks.length > 0 && (
          <ul aria-label="Looks" className="space-y-2">
            {looks.map((look) => (
              <li key={look.id} className="flex items-start gap-3 rounded-lg border border-[var(--border)] p-2.5">
                {look.image && <BlobImage blob={look.image.blob} alt={`${look.label} outfit`} className="h-14 w-12 rounded" />}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium text-[var(--foreground)]">{look.label}</p>
                  {look.description && <p className="text-[var(--foreground-muted)]">{look.description}</p>}
                </div>
                <button type="button" aria-label={`Remove look ${look.label}`} className="rounded p-1 text-[var(--foreground-muted)] hover:text-[var(--foreground)]" onClick={() => onRemoveLook(look.id)}>
                  <X size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {looks.length < MAX_LOOKS && (
          <div className="grid gap-2 rounded-lg border border-dashed border-[var(--border-hover)] p-3 sm:grid-cols-[1fr_2fr]">
            <div>
              <label htmlFor={labelId} className="field-label">Look name</label>
              <input id={labelId} value={label} maxLength={MAX_LOOK_LABEL_LENGTH} onChange={(event) => setLabel(event.target.value)} placeholder="Rain coat" className="w-full" />
            </div>
            <div>
              <label htmlFor={outfitId} className="field-label">Outfit</label>
              <input id={outfitId} value={outfit} maxLength={MAX_LOOK_DESCRIPTION_LENGTH} onChange={(event) => setOutfit(event.target.value)} placeholder="A long yellow rain coat over a grey sweater." className="w-full" />
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <FilePick label="Outfit image (optional)" onFile={setImage}>{image ? `Image: ${image.name}` : 'Add outfit image'}</FilePick>
              <button type="button" className="btn-secondary text-xs" disabled={!label.trim()} onClick={add}>
                <Plus size={14} aria-hidden="true" /> Add look
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
