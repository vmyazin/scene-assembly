'use client';

import { Loader2, Lock, UserRound, X } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import { ModalBody, ModalHeader, ModalShell, SHEET_PANEL_CLASS } from '@/components/ModalShell';
import { characterViewBlob, type CastableCharacter } from '@/lib/characters/cast';
import { MAX_DESCRIPTION_LENGTH } from '@/lib/characters/rules';
import { checkAdmission } from '@/lib/characters/scorer/score';
import type { AngleSlot, CharacterLook } from '@/lib/characters/types';
import { ANGLE_ORDER, SLOT_LABELS, admittedLabel, angleIntakeProblem, rejectionText, strengthReading } from '@/lib/characters/wizard';
import { characterDeps, type PreparedImage } from '@/lib/characters/wizard-deps';
import { newCharacterId, useCharacterStore, type StoredView } from '@/store/useCharacterStore';

import { addViewTo, storedView } from '@/lib/characters/add-view';
import { useConnectionsDialog } from '@/store/useConnectionsDialog';

import { FillModelPicker, FillSlot, useAngleFill } from './FillWithAi';
import StrengthMeter from './StrengthMeter';
import { BlobImage, useViewBlob } from './media';
import { FilePick } from './wizard/parts';

/** Outside the component: the time a view is added, read when it is added. */
const now = () => Date.now();

const message = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

function ViewTile({ character, viewId, alt }: { character: CastableCharacter; viewId: string; alt: string }) {
  const blob = useViewBlob(character, viewId);
  return <BlobImage blob={blob} alt={alt} className="aspect-[5/6] w-full rounded-lg ring-1 ring-[var(--border)]" />;
}

/**
 * One character, opened from the library: its views with their match to the
 * master image, the face description, and the looks. Empty angle slots can be
 * filled here with the same check against the master image the wizard uses.
 * The master image itself never changes.
 */
export default function CharacterDetail({ character, onClose }: { character: CastableCharacter | null; onClose: () => void }) {
  const titleId = useId();
  const descriptionId = useId();
  const textId = useId();
  const [pending, setPending] = useState<AngleSlot | null>(null);
  const [rejection, setRejection] = useState<string | null>(null);
  const [draft, setDraft] = useState(character?.description ?? '');
  const [saving, setSaving] = useState(false);
  const [lookLabel, setLookLabel] = useState('');
  const [lookText, setLookText] = useState('');

  // Reset only when a different character opens, not on every save of this one.
  const [shownId, setShownId] = useState(character?.id);
  if (shownId !== character?.id) {
    setShownId(character?.id);
    setDraft(character?.description ?? '');
    setRejection(null);
  }

  const openConnections = useConnectionsDialog((state) => state.openConnections);
  // Fill with AI: drawn from the master and the angles so far, master first.
  const identity = character
    ? [character.masterViewId, ...ANGLE_ORDER.flatMap((slot) => character.views.filter((view) => view.slot === slot).map((view) => view.id))]
    : [];
  const angleFill = useAngleFill({
    owner: character?.id,
    viewCount: identity.length,
    references: async () => (character ? Promise.all(identity.map((viewId) => characterViewBlob(character, viewId))) : []),
    description: character?.description ?? '',
  });
  const fillBusy = Object.values(angleFill.states).some((state) => state?.busy);

  const store = useCharacterStore.getState;
  const edit = async (change: Parameters<ReturnType<typeof store>['updateBrowser']>[1]) => {
    if (!character) return;
    setSaving(true);
    try {
      if (character.home === 'account') await store().updateAccount(character.id, change);
      else await store().updateBrowser(character.id, change);
    } catch (error) {
      toast.error(message(error, 'The change could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const addAngle = async (slot: AngleSlot, file: File) => {
    if (!character) return;
    setPending(slot);
    setRejection(null);
    const deps = characterDeps();
    try {
      const prepared = await deps.prepareImage(file).catch(() => null);
      if (!prepared) {
        setRejection(rejectionText(file.name, 'unreadable', null));
        return;
      }
      const scorer = await deps.scorer();
      const master = await deps.decode(await characterViewBlob(character, character.masterViewId));
      const candidate = await deps.decode(prepared.blob);
      const problem = angleIntakeProblem(candidate, await scorer.detect(candidate), slot);
      if (problem) {
        setRejection(rejectionText(file.name, problem, null));
        return;
      }
      const outcome = await checkAdmission({ scorer, master, candidate, slot });
      if (!outcome.admitted) {
        setRejection(rejectionText(file.name, outcome.reason, outcome.match));
        return;
      }
      const view: StoredView = {
        id: newCharacterId(),
        slot,
        mimeType: prepared.mimeType,
        bytes: prepared.blob.size,
        width: prepared.width,
        height: prepared.height,
        origin: 'upload',
        match: outcome.match,
        addedAt: now(),
        blob: prepared.blob,
      };
      if (character.home === 'account') await store().addAccountView(character.id, view);
      else await store().addBrowserView(character.id, view);
    } catch (error) {
      setRejection(`Not added: ${file.name} could not be compared to the master image (${message(error, 'the face checker did not load')}).`);
    } finally {
      setPending(null);
    }
  };

  /** An approved Fill with AI result joins the character with the match it was measured at. */
  const keepFilled = async (slot: AngleSlot, prepared: PreparedImage | undefined, match: number | null) => {
    if (!character || !prepared || match === null) return;
    setSaving(true);
    try {
      await addViewTo(character, storedView(prepared, slot, 'ai-fill', match, now()));
      angleFill.discard(slot);
    } catch (error) {
      setRejection(`Not added: ${message(error, 'the angle could not be saved.')}`);
    } finally {
      setSaving(false);
    }
  };

  const removeAngle = async (viewId: string) => {
    if (!character) return;
    try {
      if (character.home === 'account') await store().removeAccountView(character.id, viewId);
      else await store().removeBrowserView(character.id, viewId);
    } catch (error) {
      toast.error(message(error, 'The view could not be removed.'));
    }
  };

  const addLook = () => {
    if (!character || !lookLabel.trim()) return;
    const look: CharacterLook = { id: newCharacterId(), label: lookLabel.trim(), description: lookText.trim() };
    void edit({ looks: [...character.looks, look] });
    setLookLabel('');
    setLookText('');
  };

  const locked = character?.descriptionLockedAt !== null && character?.descriptionLockedAt !== undefined;

  return (
    <ModalShell open={character !== null} onClose={onClose} labelledBy={titleId} describedBy={descriptionId} className={SHEET_PANEL_CLASS}>
      {character && (
        <>
          <ModalHeader
            icon={<UserRound size={20} className="mt-0.5 text-[var(--neon-cyan)]" aria-hidden="true" />}
            title={character.name}
            titleId={titleId}
            description={`@${character.handle} · ${character.home === 'account' ? 'Saved to your account' : 'Stored in this browser only'}`}
            descriptionId={descriptionId}
            onClose={onClose}
          />
          <StrengthMeter reading={strengthReading(character.views.map((view) => view.slot))} />
          <ModalBody>
            <div className="space-y-5">
              {ANGLE_ORDER.some((slot) => !character.views.some((view) => view.slot === slot)) && (
                <FillModelPicker options={angleFill.options} chosen={angleFill.chosen} onChoose={angleFill.choose} onOpenConnections={() => openConnections()} />
              )}
              <ul aria-label="Views" className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <li className="space-y-1.5">
                  <p className="text-[0.7rem] font-medium uppercase tracking-[0.14em] text-[var(--foreground-muted)]">Master image (locked)</p>
                  <ViewTile character={character} viewId={character.masterViewId} alt="Master image" />
                </li>
                {ANGLE_ORDER.map((slot) => {
                  const view = character.views.find((item) => item.slot === slot);
                  const label = SLOT_LABELS[slot];
                  return (
                    <li key={slot} className="space-y-1.5" aria-label={label}>
                      <p className="text-[0.7rem] font-medium uppercase tracking-[0.14em] text-[var(--foreground-muted)]">{label}</p>
                      {view ? (
                        <>
                          <ViewTile character={character} viewId={view.id} alt={`${label} view`} />
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-[var(--foreground)]">{admittedLabel(view.match)}</span>
                            <button type="button" aria-label={`Remove ${label} view`} className="rounded p-1 text-[var(--foreground-muted)] hover:text-[var(--foreground)]" onClick={() => void removeAngle(view.id)}>
                              <X size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </>
                      ) : angleFill.states[slot]?.candidate ? (
                        <FillSlot
                          label={label}
                          state={angleFill.states[slot]}
                          option={angleFill.chosen}
                          disabled={saving}
                          onFill={() => void angleFill.fill(slot)}
                          onUse={(candidate) => void keepFilled(slot, candidate.prepared, candidate.match)}
                          onDiscard={() => angleFill.discard(slot)}
                        />
                      ) : (
                        <>
                          <div className="flex aspect-[5/6] w-full items-center justify-center rounded-lg border border-dashed border-[var(--border-hover)] text-xs text-[var(--foreground-muted)]">
                            {pending === slot ? <Loader2 size={18} className="animate-spin" aria-label="Comparing to the master image" /> : 'Empty'}
                          </div>
                          <FilePick label={`Add photo for ${label}`} disabled={pending !== null || fillBusy} onFile={(file) => void addAngle(slot, file)} className="btn-secondary w-full justify-center text-xs">
                            Add photo
                          </FilePick>
                          <FillSlot
                            label={label}
                            state={angleFill.states[slot]}
                            option={angleFill.chosen}
                            disabled={pending !== null}
                            onFill={() => void angleFill.fill(slot)}
                            onUse={() => undefined}
                            onDiscard={() => angleFill.discard(slot)}
                          />
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
              {rejection && (
                <p role="alert" className="flex items-center justify-between gap-2 rounded-lg border border-red-300/30 bg-red-400/5 px-3 py-2 text-sm text-[var(--foreground)]">
                  {rejection}
                  <button type="button" className="btn-secondary text-xs" onClick={() => setRejection(null)}>Dismiss</button>
                </p>
              )}

              <section className="space-y-2">
                <h3 className="flex items-center gap-1.5 text-[0.9375rem] font-semibold text-[var(--foreground)]">
                  Face description {locked && <Lock size={13} aria-label="Locked" />}
                </h3>
                {locked ? (
                  <p className="whitespace-pre-wrap text-sm text-[var(--foreground)]">{character.description}</p>
                ) : (
                  <>
                    <label htmlFor={textId} className="sr-only">Face description</label>
                    <textarea id={textId} rows={3} value={draft} maxLength={MAX_DESCRIPTION_LENGTH} onChange={(event) => setDraft(event.target.value)} className="w-full" />
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn-secondary text-xs" disabled={saving || draft === character.description} onClick={() => void edit({ description: draft })}>Save description</button>
                      <button type="button" className="btn-secondary text-xs" disabled={saving || !draft.trim()} onClick={() => void edit({ description: draft, lockDescription: true })}>Save and lock</button>
                    </div>
                    <p className="field-hint">Locked text is sent word for word in every shot and cannot be edited again.</p>
                  </>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-[0.9375rem] font-semibold text-[var(--foreground)]">Looks</h3>
                {character.looks.length > 0 ? (
                  <ul aria-label="Looks" className="space-y-1.5">
                    {character.looks.map((look) => (
                      <li key={look.id} className="flex items-start justify-between gap-2 rounded-lg border border-[var(--border)] p-2.5 text-sm">
                        <span>
                          <span className="font-medium text-[var(--foreground)]">{look.label}</span>
                          {look.description && <span className="block text-[var(--foreground-muted)]">{look.description}</span>}
                        </span>
                        <button type="button" aria-label={`Remove look ${look.label}`} className="rounded p-1 text-[var(--foreground-muted)] hover:text-[var(--foreground)]" disabled={saving} onClick={() => void edit({ looks: character.looks.filter((item) => item.id !== look.id) })}>
                          <X size={14} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-[var(--foreground-muted)]">No looks yet.</p>
                )}
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex-1 text-sm">
                    <span className="field-label">Look name</span>
                    <input value={lookLabel} maxLength={60} onChange={(event) => setLookLabel(event.target.value)} className="w-full" />
                  </label>
                  <label className="flex-[2] text-sm">
                    <span className="field-label">Outfit</span>
                    <input value={lookText} maxLength={600} onChange={(event) => setLookText(event.target.value)} className="w-full" />
                  </label>
                  <button type="button" className="btn-secondary text-xs" disabled={saving || !lookLabel.trim()} onClick={addLook}>Add look</button>
                </div>
              </section>
            </div>
          </ModalBody>
        </>
      )}
    </ModalShell>
  );
}
