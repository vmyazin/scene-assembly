'use client';

import { ChevronRight, UserRound } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ModalBody, ModalHeader, ModalShell, SHEET_PANEL_CLASS } from '@/components/ModalShell';
import { CHARACTER_STORAGE_UNAVAILABLE } from '@/lib/characters/account-client';
import { compileScene } from '@/lib/characters/compile';
import { handleError, handleFromName, handleKey } from '@/lib/characters/handle';
import { masterBlocked, masterPhotoChecks, masterWarnings } from '@/lib/characters/master-checks';
import { portraitOptions, testShotPlan, type PortraitOption } from '@/lib/characters/paid-runs';
import { checkAdmission } from '@/lib/characters/scorer/score';
import type { PixelImage } from '@/lib/characters/scorer/types';
import { needsRealPersonConsent, type AngleSlot, type CharacterOrigin, type ViewOrigin, type ViewSlot } from '@/lib/characters/types';
import {
  ANGLE_ORDER,
  WIZARD_STEPS,
  angleIntakeProblem,
  portraitPrompt,
  rejectionText,
  strengthReading,
  testShotPrompt,
  type AngleRejection,
  type DraftLook,
  type DraftView,
  type WizardStep,
} from '@/lib/characters/wizard';
import { characterDeps, type PreparedImage } from '@/lib/characters/wizard-deps';
import type { ProviderId } from '@/lib/providers/types';
import { useAccountStore } from '@/store/useAccountStore';
import { useAppStore } from '@/store/useAppStore';
import { accountCharactersFor, newCharacterId, useCharacterStore, type CreatedCharacter, type NewCharacter } from '@/store/useCharacterStore';
import { useConnectionsDialog } from '@/store/useConnectionsDialog';

import { useAngleFill } from './FillWithAi';
import StrengthMeter from './StrengthMeter';
import { useStorageLocation } from './useCharacters';
import AnglesStep, { type Rejection } from './wizard/AnglesStep';
import LookStep from './wizard/LookStep';
import MasterStep, { type MasterState, type PortraitState } from './wizard/MasterStep';
import { ConsentCheckbox } from './wizard/parts';
import StartStep from './wizard/StartStep';
import TestShotStep, { type TestShotState } from './wizard/TestShotStep';

const message = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

function draftView(prepared: PreparedImage, slot: ViewSlot, origin: ViewOrigin, fileName: string, match: number | null): DraftView {
  return {
    id: newCharacterId(),
    slot,
    blob: prepared.blob,
    width: prepared.width,
    height: prepared.height,
    mimeType: prepared.mimeType,
    origin,
    match,
    fileName,
    addedAt: Date.now(),
  };
}

const EMPTY_TEST: TestShotState = { busy: false, progress: null, error: null, result: null };

/**
 * The creation wizard: one dialog, five short steps, most of them skippable,
 * with the consistency strength meter pinned under the step bar throughout
 * and the footer saying where the character will be stored.
 *
 * Nothing is saved until "Save character". Everything that reaches outside
 * the browser (the scorer download, the vision draft, the two paid runs) goes
 * through `characterDeps()`, so tests drive the whole flow with a fake.
 */
export default function CharacterWizard({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: (saved: CreatedCharacter & { name: string }) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const [id] = useState(() => newCharacterId());
  const [step, setStep] = useState<WizardStep>('start');
  const [reached, setReached] = useState<WizardStep>('start');
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [handleEdited, setHandleEdited] = useState(false);
  const [origin, setOrigin] = useState<CharacterOrigin | null>(null);
  const [consentAt, setConsentAt] = useState<number | null>(null);
  const [brief, setBrief] = useState('');
  const [master, setMaster] = useState<MasterState | null>(null);
  const masterPixels = useRef<PixelImage | null>(null);
  const masterToken = useRef(0);
  const [masterLocked, setMasterLocked] = useState(false);
  const [angles, setAngles] = useState<Partial<Record<AngleSlot, DraftView>>>({});
  const [pending, setPending] = useState<Partial<Record<AngleSlot, boolean>>>({});
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [description, setDescription] = useState('');
  const [lockDescription, setLockDescription] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [looks, setLooks] = useState<DraftLook[]>([]);
  const [scorerId, setScorerId] = useState<string | null>(null);
  const [portraitChoice, setPortraitChoice] = useState<string | null>(null);
  const [portraitBusy, setPortraitBusy] = useState(false);
  const [portraitError, setPortraitError] = useState<string | null>(null);
  const [portraitCandidate, setPortraitCandidate] = useState<Blob | null>(null);
  const [test, setTest] = useState<TestShotState>(EMPTY_TEST);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const storage = useStorageLocation();
  const openConnections = useConnectionsDialog((state) => state.openConnections);
  const runwareKey = useAppStore((state) => state.runwareApiKey);
  const atlasKey = useAppStore((state) => state.atlasApiKey);
  const cometKey = useAppStore((state) => state.cometApiKey);
  const piapiKey = useAppStore((state) => state.piapiApiKey);
  const geminiKey = useAppStore((state) => state.apiKey);
  const ownerId = useAccountStore((state) => state.session?.account?.id ?? null);
  const epoch = useAccountStore((state) => state.epoch);
  const browserCharacters = useCharacterStore((state) => state.browser);
  const accountCharacters = useCharacterStore((state) => accountCharactersFor(state, ownerId, epoch));

  const keys: Record<ProviderId, string> = useMemo(
    () => ({ runware: runwareKey, atlas: atlasKey, comet: cometKey, piapi: piapiKey }),
    [runwareKey, atlasKey, cometKey, piapiKey]
  );
  const connected = useMemo(() => (Object.keys(keys) as ProviderId[]).filter((provider) => keys[provider].trim().length > 0), [keys]);

  const takenHandles = useMemo(
    () => new Set((storage.home === 'account' ? accountCharacters : browserCharacters).map((character) => handleKey(character.handle))),
    [storage.home, accountCharacters, browserCharacters]
  );
  const handleProblem = handle ? handleError(handle) ?? (takenHandles.has(handleKey(handle)) ? `@${handle} is already another character's handle.` : null) : null;

  const angleViews = ANGLE_ORDER.flatMap((slot) => (angles[slot] ? [angles[slot]!] : []));
  // Fill with AI: drawn from the master and the angles so far, master first.
  const angleFill = useAngleFill({
    viewCount: (master ? 1 : 0) + angleViews.length,
    references: async () => (master ? [master.view.blob, ...angleViews.map((view) => view.blob)] : []),
    description,
  });
  const slots: ViewSlot[] = [...(master ? (['master'] as const) : []), ...angleViews.map((view) => view.slot)];
  const reading = strengthReading(slots, master?.checks ? masterWarnings(master.checks) : 0);

  const options = useMemo(() => (origin === 'text' ? portraitOptions(connected) : []), [origin, connected]);
  const chosenPortrait: PortraitOption | undefined = options.find((option) => `${option.provider}:${option.modelId}` === portraitChoice) ?? options[0];
  const portrait: PortraitState = {
    options,
    chosen: chosenPortrait,
    prompt: portraitPrompt(brief),
    busy: portraitBusy,
    error: portraitError,
    candidate: portraitCandidate,
  };
  const plan = useMemo(() => (step === 'test' ? testShotPlan(connected, reading.views) : null), [step, connected, reading.views]);

  const consentNeeded = origin !== null && needsRealPersonConsent(origin);
  const consentMissing = consentNeeded && consentAt === null;
  const dirty = Boolean(name || origin || master);

  const order = WIZARD_STEPS.map((entry) => entry.id);
  const goTo = (next: WizardStep) => {
    setStep(next);
    if (order.indexOf(next) > order.indexOf(reached)) setReached(next);
  };

  // ---- Start

  const changeName = (value: string) => {
    setName(value);
    if (!handleEdited) setHandle(value.trim() ? handleFromName(value) : '');
  };
  const changeHandle = (value: string) => {
    setHandleEdited(true);
    setHandle(value.trim());
  };
  const changeOrigin = (next: CharacterOrigin) => {
    if (masterLocked || next === origin) return;
    setOrigin(next);
    if (!needsRealPersonConsent(next)) setConsentAt(null);
    // A master picked under another starting point does not carry over. Otherwise a
    // photo uploaded under "Photos you have" could be saved as a text start, which
    // needs no likeness consent.
    discardMaster();
    setPortraitCandidate(null);
  };

  // ---- Master

  async function acceptMaster(prepared: PreparedImage, fileName: string, viewOrigin: ViewOrigin) {
    const token = ++masterToken.current;
    const view = draftView(prepared, 'master', viewOrigin, fileName, null);
    masterPixels.current = null;
    setMaster({ view, checks: null });
    const deps = characterDeps();
    try {
      const pixels = await deps.decode(prepared.blob);
      const scorer = await deps.scorer();
      const faces = await scorer.detect(pixels);
      if (token !== masterToken.current) return;
      masterPixels.current = pixels;
      setScorerId(scorer.id);
      setMaster({ view, checks: masterPhotoChecks(pixels, faces) });
    } catch (error) {
      if (token !== masterToken.current) return;
      setMaster({
        view,
        checks: [],
        checkError: `The photo checks could not run (${message(error, 'the face checker did not load')}). You can still continue; angles cannot be compared to this master image until it loads.`,
      });
    }
  }

  const pickMaster = async (file: File) => {
    setSaveError(null);
    const prepared = await characterDeps().prepareImage(file).catch(() => null);
    if (!prepared) {
      setMaster(null);
      toast.error('That file could not be read. Use a PNG, JPEG or WebP image.');
      return;
    }
    await acceptMaster(prepared, file.name, 'upload');
  };

  const generatePortrait = async () => {
    if (!chosenPortrait || portraitBusy) return;
    const apiKey = keys[chosenPortrait.provider];
    setPortraitBusy(true);
    setPortraitError(null);
    try {
      const blob = await characterDeps().generatePortrait(chosenPortrait, portraitPrompt(brief), apiKey);
      setPortraitCandidate(blob);
    } catch (error) {
      setPortraitError(message(error, 'The portrait could not be generated.'));
    } finally {
      setPortraitBusy(false);
    }
  };

  const approvePortrait = async () => {
    if (!portraitCandidate) return;
    const file = new File([portraitCandidate], 'portrait', { type: portraitCandidate.type || 'image/png' });
    const prepared = await characterDeps().prepareImage(file).catch(() => null);
    if (!prepared) {
      setPortraitError('The portrait could not be read. Redo it.');
      return;
    }
    setPortraitCandidate(null);
    await acceptMaster(prepared, 'portrait', 'upload');
  };

  const discardMaster = () => {
    masterToken.current += 1;
    masterPixels.current = null;
    setMaster(null);
  };

  const lockMaster = () => {
    setMasterLocked(true);
    goTo('angles');
  };

  // ---- Angles

  const reject = (fileName: string, reason: AngleRejection, match: number | null) =>
    setRejections((current) => [...current, { id: newCharacterId(), text: rejectionText(fileName, reason, match) }]);

  const addAngle = async (slot: AngleSlot, file: File) => {
    if (!master || pending[slot]) return;
    setPending((current) => ({ ...current, [slot]: true }));
    const deps = characterDeps();
    try {
      const prepared = await deps.prepareImage(file).catch(() => null);
      if (!prepared) {
        reject(file.name, 'unreadable', null);
        return;
      }
      const scorer = await deps.scorer();
      const masterImage = masterPixels.current ?? (masterPixels.current = await deps.decode(master.view.blob));
      const candidate = await deps.decode(prepared.blob);
      const problem = angleIntakeProblem(candidate, await scorer.detect(candidate), slot);
      if (problem) {
        reject(file.name, problem, null);
        return;
      }
      // Always against the master image, never against another angle.
      const outcome = await checkAdmission({ scorer, master: masterImage, candidate, slot });
      if (!outcome.admitted) {
        reject(file.name, outcome.reason, outcome.match);
        return;
      }
      setScorerId(scorer.id);
      setAngles((current) => ({ ...current, [slot]: draftView(prepared, slot, 'upload', file.name, outcome.match) }));
    } catch (error) {
      setRejections((current) => [
        ...current,
        { id: newCharacterId(), text: `Not added: ${file.name} could not be compared to the master image (${message(error, 'the face checker did not load')}). Try again.` },
      ]);
    } finally {
      setPending((current) => ({ ...current, [slot]: false }));
    }
  };

  // ---- Look

  const draftDescription = async () => {
    if (!master) return;
    setDrafting(true);
    setDraftError(null);
    try {
      setDescription(await characterDeps().describe(master.view.blob, geminiKey));
    } catch (error) {
      setDraftError(message(error, 'The description could not be drafted. Write it yourself instead.'));
    } finally {
      setDrafting(false);
    }
  };

  const addLook = async (look: { label: string; description: string; image?: File }) => {
    let image: DraftView | undefined;
    if (look.image) {
      const prepared = await characterDeps().prepareImage(look.image).catch(() => null);
      if (!prepared) {
        toast.error('That outfit image could not be read. Use a PNG, JPEG or WebP image.');
        return;
      }
      image = draftView(prepared, 'look', 'upload', look.image.name, null);
    }
    setLooks((current) => [...current, { id: newCharacterId(), label: look.label, description: look.description, ...(image ? { image } : {}) }]);
  };

  // ---- Character

  const allViews = (): DraftView[] => (master ? [master.view, ...angleViews, ...looks.flatMap((look) => (look.image ? [look.image] : []))] : []);

  const newCharacter = (): NewCharacter | null => {
    if (!master || !origin) return null;
    return {
      id,
      handle,
      name: name.trim(),
      origin,
      description: description.trim(),
      descriptionLockedAt: lockDescription && description.trim() ? Date.now() : null,
      masterViewId: master.view.id,
      realPersonConsentAt: needsRealPersonConsent(origin) ? consentAt : null,
      scorer: angleViews.some((view) => view.match !== null) ? scorerId : null,
      looks: looks.map((look) => ({ id: look.id, label: look.label, description: look.description, ...(look.image ? { viewId: look.image.id } : {}) })),
      views: allViews().map((view) => ({
        id: view.id,
        slot: view.slot,
        mimeType: view.mimeType,
        bytes: view.blob.size,
        width: view.width,
        height: view.height,
        origin: view.origin,
        match: view.match,
        addedAt: view.addedAt,
        blob: view.blob,
      })),
    };
  };

  const runTest = async () => {
    const draft = newCharacter();
    if (!plan || !draft || test.busy) return;
    const compiled = compileScene({
      provider: plan.provider,
      modelId: plan.modelId,
      prompt: testShotPrompt(draft.handle),
      characters: [{ ...draft, looks: [] }],
    });
    if (!compiled.ok) {
      setTest({ ...EMPTY_TEST, error: compiled.block.message });
      return;
    }
    const blobs = compiled.images.map((image) => draft.views.find((view) => view.id === image.viewId)!.blob);
    setTest({ busy: true, progress: 'Sending the test shot…', error: null, result: test.result });
    try {
      const result = await characterDeps().runTestShot({
        plan,
        apiKey: keys[plan.provider],
        prompt: compiled.prompt,
        images: blobs,
        cast: compiled.cast!,
        master: master!.view.blob,
        onProgress: (progress) => setTest((current) => ({ ...current, progress })),
      });
      setTest({ busy: false, progress: null, error: null, result: { url: result.url, match: result.match } });
    } catch (error) {
      setTest((current) => ({ ...current, busy: false, progress: null, error: message(error, 'The test shot could not run.') }));
    }
  };

  const save = async () => {
    const draft = newCharacter();
    // An angle still being checked would be dropped without a word.
    if (!draft || saving || consentMissing || anglesBusy) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await useCharacterStore.getState().create(draft);
      if (saved.accountUnavailable) toast.message(`${CHARACTER_STORAGE_UNAVAILABLE} ${draft.name} was saved in this browser instead.`);
      else toast.success(saved.home === 'account' ? `${draft.name} is saved to your account.` : `${draft.name} is saved in this browser.`);
      if (saved.handleChanged) toast.message(`@${saved.handleChanged.requested} was taken, so this character is @${saved.handleChanged.assigned}.`);
      onSaved?.({ ...saved, name: draft.name });
      onClose();
    } catch (error) {
      setSaveError(message(error, 'The character could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  // ---- Footer

  const anglesBusy = Object.values(pending).some(Boolean) || Object.values(angleFill.states).some((state) => state?.busy);
  const startReady = Boolean(name.trim()) && Boolean(handle) && !handleProblem && origin !== null && (origin !== 'text' || brief.trim().length > 0);
  const masterReady = Boolean(master?.checks) && !(master?.checks && masterBlocked(master.checks));
  let primary: { label: string; disabled: boolean; reason?: string; run: () => void };
  switch (step) {
    case 'start':
      primary = { label: 'Continue', disabled: !startReady, reason: startReady ? undefined : 'Name the character, choose a handle and a starting point.', run: () => goTo('master') };
      break;
    case 'master':
      primary = masterLocked
        ? { label: 'Continue', disabled: false, run: () => goTo('angles') }
        : {
            label: 'Lock master image',
            disabled: !masterReady,
            reason: !master ? 'Add a master image first.' : !master.checks ? 'Checking the photo…' : masterBlocked(master.checks) ? 'Crop the photo to one person first.' : undefined,
            run: lockMaster,
          };
      break;
    case 'angles':
      primary = { label: angleViews.length ? 'Continue' : 'Skip angles', disabled: anglesBusy, run: () => goTo('look') };
      break;
    case 'look':
      primary = { label: 'Continue', disabled: drafting, run: () => goTo('test') };
      break;
    default:
      primary = {
        label: saving ? 'Saving…' : 'Save character',
        disabled: saving || consentMissing || test.busy || anglesBusy,
        reason: consentMissing ? 'Confirm you may use this likeness to save.' : undefined,
        run: () => void save(),
      };
  }
  const back = order.indexOf(step) > 0 ? order[order.indexOf(step) - 1] : null;

  return (
    <ModalShell open={open} onClose={requestClose} labelledBy={titleId} describedBy={descriptionId} className={SHEET_PANEL_CLASS}>
      <ModalHeader
        icon={<UserRound size={20} className="mt-0.5 text-[var(--neon-cyan)]" aria-hidden="true" />}
        title="New character"
        titleId={titleId}
        description="A reusable face you can @mention in any prompt, with a match score on every result."
        descriptionId={descriptionId}
        onClose={requestClose}
      />
      <nav aria-label="Steps" className="border-b border-[var(--border)] px-3.5 py-2 sm:px-4">
        <ol className="flex flex-wrap items-center gap-1 text-sm">
          {WIZARD_STEPS.map((entry, index) => {
            const current = entry.id === step;
            const reachable = order.indexOf(entry.id) <= order.indexOf(reached) && !test.busy && !anglesBusy;
            return (
              <li key={entry.id} className="flex items-center gap-1">
                {index > 0 && <ChevronRight size={13} className="text-[var(--foreground-muted)]" aria-hidden="true" />}
                <button
                  type="button"
                  aria-current={current ? 'step' : undefined}
                  disabled={!reachable || current}
                  onClick={() => setStep(entry.id)}
                  className={`rounded-md px-1.5 py-0.5 ${current ? 'font-semibold text-[var(--neon-cyan)]' : reachable ? 'text-[var(--foreground)] hover:underline' : 'text-[var(--foreground-muted)]'}`}
                >
                  {entry.label}
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
      <StrengthMeter reading={reading} />

      <ModalBody>
        {step === 'start' && (
          <StartStep
            values={{ name, handle, handleError: handleProblem, origin, consent: consentAt !== null, brief }}
            onName={changeName}
            onHandle={changeHandle}
            onOrigin={changeOrigin}
            onConsent={(checked) => setConsentAt(checked ? Date.now() : null)}
            onBrief={setBrief}
          />
        )}
        {step === 'master' && origin && (
          <MasterStep
            origin={origin}
            master={master}
            locked={masterLocked}
            portrait={portrait}
            onFile={(file) => void pickMaster(file)}
            onChoosePortraitModel={setPortraitChoice}
            onGeneratePortrait={() => void generatePortrait()}
            onApprovePortrait={() => void approvePortrait()}
            onOpenConnections={() => openConnections()}
            onDiscardMaster={discardMaster}
          />
        )}
        {step === 'angles' && master && (
          <AnglesStep
            master={master.view}
            angles={angles}
            pending={pending}
            rejections={rejections}
            onAdd={(slot, file) => void addAngle(slot, file)}
            onRemove={(slot) => setAngles((current) => ({ ...current, [slot]: undefined }))}
            onDismiss={(rejection) => setRejections((current) => current.filter((item) => item.id !== rejection))}
            fill={{
              options: angleFill.options,
              chosen: angleFill.chosen,
              states: angleFill.states,
              onChoose: angleFill.choose,
              onFill: (slot) => void angleFill.fill(slot),
              onUse: (slot, candidate) => {
                if (!candidate.admitted || !candidate.prepared || candidate.match === null) return;
                setAngles((current) => ({ ...current, [slot]: draftView(candidate.prepared!, slot, 'ai-fill', 'AI fill', candidate.match) }));
                angleFill.discard(slot);
              },
              onDiscard: angleFill.discard,
              onOpenConnections: () => openConnections(),
            }}
          />
        )}
        {step === 'look' && (
          <LookStep
            description={description}
            locked={lockDescription}
            drafting={drafting}
            draftError={draftError}
            looks={looks}
            onDescription={setDescription}
            onLock={setLockDescription}
            onDraft={() => void draftDescription()}
            onAddLook={(look) => void addLook(look)}
            onRemoveLook={(lookId) => setLooks((current) => current.filter((look) => look.id !== lookId))}
          />
        )}
        {step === 'test' && master && (
          <div className="space-y-4">
            <TestShotStep
              name={name.trim()}
              master={master.view}
              angles={angleViews}
              plan={plan}
              signedIn={storage.home === 'account'}
              state={test}
              onRun={() => void runTest()}
              onOpenConnections={() => openConnections()}
              onGoToAngles={() => setStep('angles')}
            />
            {consentNeeded && <ConsentCheckbox checked={consentAt !== null} onChange={(checked) => setConsentAt(checked ? Date.now() : null)} />}
          </div>
        )}
      </ModalBody>

      <footer className="space-y-2 border-t border-[var(--border)] px-3.5 py-3 sm:px-4">
        {confirmDiscard && (
          <div role="alertdialog" aria-label="Discard this character?" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--brand-accent)]/40 bg-[var(--brand-accent)]/5 px-3 py-2 text-sm">
            <span className="text-[var(--foreground)]">Discard this character? Nothing has been saved.</span>
            <span className="flex gap-2">
              <button type="button" className="btn-secondary text-xs" onClick={() => setConfirmDiscard(false)}>Keep editing</button>
              <button type="button" className="btn-secondary text-xs" onClick={onClose}>Discard</button>
            </span>
          </div>
        )}
        {saveError && <p role="alert" className="text-sm text-red-300">{saveError}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p data-testid="storage-location" className="text-xs text-[var(--foreground-muted)]">{storage.text}</p>
          <div className="flex items-center gap-2">
            {primary.reason && primary.disabled && <span id={`${titleId}-reason`} className="hidden text-xs text-[var(--foreground-muted)] sm:inline">{primary.reason}</span>}
            {back && (
              <button type="button" className="btn-secondary" disabled={test.busy || saving} onClick={() => setStep(back)}>
                Back
              </button>
            )}
            <button
              type="button"
              className="btn-primary"
              disabled={primary.disabled}
              aria-describedby={primary.reason && primary.disabled ? `${titleId}-reason` : undefined}
              onClick={primary.run}
            >
              {primary.label}
            </button>
          </div>
        </div>
      </footer>
    </ModalShell>
  );
}
