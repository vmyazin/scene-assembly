'use client';

import { ImagePlus, Loader2 } from 'lucide-react';
import { useId, useState } from 'react';

import { addViewTo, masterBlobOf, measureCandidate, storedView } from '@/lib/characters/add-view';
import { secondsLabel } from '@/lib/characters/chain';
import { ANGLE_SLOTS, type AngleSlot, type ResultCast } from '@/lib/characters/types';
import { SLOT_LABELS, admittedLabel } from '@/lib/characters/wizard';
import { characterDeps, type ResultFrame } from '@/lib/characters/wizard-deps';
import type { RatingTarget } from '@/lib/results/rating';

import { BlobImage } from './media';
import { useCastableCharacters } from './useCharacters';

const frameName = (frame: ResultFrame) => (frame.atSeconds !== undefined ? `the frame at ${secondsLabel(frame.atSeconds)}` : 'this image');

/**
 * "Add this frame to Mara" on a result rated Great (spec, Consistency engine
 * (f)). The person picks the frame and an empty angle slot; the frame joins
 * only if it also clears that slot's admission bar against the master image.
 * Both are required: the rating is the human saying it looks right, and the
 * score is the guard against drift creep. The master is never replaced.
 */
export default function PromoteFrame({ target, cast }: { target: RatingTarget; cast: ResultCast }) {
  const { characters } = useCastableCharacters();
  const characterField = useId();
  const slotField = useId();
  const [open, setOpen] = useState(false);
  const [frames, setFrames] = useState<ResultFrame[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [frameIndex, setFrameIndex] = useState(0);
  const [characterId, setCharacterId] = useState<string | null>(null);
  const [slot, setSlot] = useState<AngleSlot | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Characters in this shot that are still the person's own and have an empty angle slot.
  const eligible = cast.members.flatMap((member) => {
    const character = characters.find((entry) => entry.id === member.characterId);
    if (!character) return [];
    const empty = ANGLE_SLOTS.filter((angle) => !character.views.some((view) => view.slot === angle));
    return empty.length ? [{ character, empty }] : [];
  });
  if (eligible.length === 0) {
    // The add that filled the last empty slot still says so.
    return notice ? <p role={notice.ok ? 'status' : 'alert'} className={`w-full text-xs ${notice.ok ? 'text-[var(--foreground)]' : 'text-red-300'}`}>{notice.text}</p> : null;
  }
  const chosen = eligible.find((entry) => entry.character.id === characterId) ?? eligible[0];
  const chosenSlot = slot && chosen.empty.includes(slot) ? slot : chosen.empty[0];

  const start = async () => {
    setOpen(true);
    setNotice(null);
    if (frames) return;
    setLoading(true);
    try {
      const deps = characterDeps();
      const media = await deps.resultMedia(target);
      if (!media) throw new Error('This result is no longer available in this browser.');
      const read = await deps.resultFrames(media);
      setFrames(read);
      setFrameIndex(Math.max(0, read.length - 1));
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error && error.message ? error.message : 'The frames could not be read.' });
    } finally {
      setLoading(false);
    }
  };

  const add = async () => {
    const frame = frames?.[frameIndex];
    if (!frame || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const { character } = chosen;
      const measured = await measureCandidate({ master: await masterBlobOf(character), image: frame.blob, slot: chosenSlot, fileName: frameName(frame) });
      if (!measured.admitted) {
        setNotice({ ok: false, text: measured.text });
        return;
      }
      await addViewTo(character, storedView(measured.prepared, chosenSlot, 'result-frame', measured.match));
      setNotice({ ok: true, text: `Added to ${character.name} as ${SLOT_LABELS[chosenSlot]} (${admittedLabel(measured.match).toLowerCase()}).` });
      setOpen(false);
    } catch (error) {
      setNotice({ ok: false, text: `Not added: ${error instanceof Error && error.message ? error.message : 'the frame could not be compared to the master image.'}` });
    } finally {
      setBusy(false);
    }
  };

  const title = eligible.length === 1 ? `Add a frame to ${eligible[0].character.name}` : 'Add a frame to a character';

  return (
    <div className="w-full space-y-2">
      {!open && (
        <button type="button" className="btn-secondary text-xs" onClick={() => void start()}>
          <ImagePlus size={14} aria-hidden="true" />
          {title}
        </button>
      )}
      {open && (
        <section aria-label={title} className="space-y-2 rounded-lg border border-[var(--border)] p-2.5 text-sm">
          <p className="text-xs text-[var(--foreground-muted)]">
            You rated this Great. Pick a frame and an empty angle. It is compared to the master image and joins only if it matches.
          </p>
          {loading && (
            <p role="status" className="flex items-center gap-2 text-xs text-[var(--foreground-muted)]">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Reading frames…
            </p>
          )}
          {frames && (
            <fieldset>
              <legend className="field-label">Frame</legend>
              <div className="flex flex-wrap gap-1.5">
                {frames.map((frame, index) => (
                  <label key={index} className={`cursor-pointer rounded-md p-0.5 ring-1 ${index === frameIndex ? 'ring-[var(--neon-cyan)]' : 'ring-[var(--border)]'}`}>
                    <input type="radio" className="sr-only" name={`${slotField}-frame`} checked={index === frameIndex} onChange={() => setFrameIndex(index)} aria-label={frame.atSeconds !== undefined ? `Frame at ${secondsLabel(frame.atSeconds)}` : 'This image'} />
                    <BlobImage blob={frame.blob} alt="" className="h-14 w-20 rounded object-cover" />
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="flex flex-wrap items-end gap-2">
            {eligible.length > 1 && (
              <div>
                <label htmlFor={characterField} className="field-label">Character</label>
                <select id={characterField} value={chosen.character.id} onChange={(event) => setCharacterId(event.target.value)}>
                  {eligible.map((entry) => <option key={entry.character.id} value={entry.character.id}>{entry.character.name}</option>)}
                </select>
              </div>
            )}
            <div>
              <label htmlFor={slotField} className="field-label">Angle</label>
              <select id={slotField} value={chosenSlot} onChange={(event) => setSlot(event.target.value as AngleSlot)}>
                {chosen.empty.map((angle) => <option key={angle} value={angle}>{SLOT_LABELS[angle]}</option>)}
              </select>
            </div>
            <button type="button" className="btn-primary text-xs" disabled={!frames?.length || busy} onClick={() => void add()}>
              {busy ? 'Comparing…' : `Add to ${chosen.character.name}`}
            </button>
            <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </section>
      )}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={`text-xs ${notice.ok ? 'text-[var(--foreground)]' : 'text-red-300'}`}>{notice.text}</p>}
    </div>
  );
}
