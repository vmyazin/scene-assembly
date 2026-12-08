'use client';

import { CloudUpload, Plus, Trash2, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import ConfirmDialog from '@/components/ConfirmDialog';
import type { CloudCharacter } from '@/lib/account/contracts';
import {
  accountCopyStatus,
  addCharacterCopyToAccount,
  characterFromAccount,
  currentAccountScope,
  replaceAccountCopy,
  type AccountCopyStatus,
} from '@/lib/characters/account-client';
import type { CastableCharacter } from '@/lib/characters/cast';
import { consistencyStrength, identityViews, type Character } from '@/lib/characters/types';
import { useAccountStore } from '@/store/useAccountStore';
import { accountCharactersFor, useCharacterStore } from '@/store/useCharacterStore';
import { useCastStore } from '@/store/useCastStore';

import CharacterDetail from './CharacterDetail';
import CharacterWizard from './CharacterWizard';
import { MasterThumb } from './media';
import { useCastableCharacters, useStorageLocation } from './useCharacters';

const STRENGTH_WORD = { none: 'No views', good: 'Good', great: 'Great', best: 'Best' } as const;
const message = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/** The studio link that opens Character references with this character already in the cast. */
export const SCENE_HREF = '/?workspace=video&videoMode=reference';

interface Entry {
  character: CastableCharacter;
  /** An account character whose master image is still uploading. */
  uploading?: boolean;
  copy?: AccountCopyStatus;
}

function CharacterCard({
  entry,
  signedIn,
  busy,
  onOpen,
  onDelete,
  onAdd,
  onReplace,
  onKeepBoth,
}: {
  entry: Entry;
  signedIn: boolean;
  busy: boolean;
  onOpen: () => void;
  onDelete: () => void;
  onAdd: () => void;
  onReplace: () => void;
  onKeepBoth: () => void;
}) {
  const { character } = entry;
  const views = identityViews(character.views).length;
  const strength = consistencyStrength(character.views);
  return (
    <li className="glass-card flex flex-col gap-3 p-3.5" aria-label={character.name}>
      <div className="flex items-start gap-3">
        <MasterThumb character={character} className="h-16 w-14 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-[var(--foreground)]">{character.name}</p>
          <p className="truncate text-sm text-[var(--foreground-muted)]">@{character.handle}</p>
          <p className="mt-1 text-xs text-[var(--foreground-muted)]">
            {STRENGTH_WORD[strength]} · {views} of 5 views
            {character.looks.length ? ` · ${character.looks.length} ${character.looks.length === 1 ? 'look' : 'looks'}` : ''}
            {entry.uploading ? ' · uploading' : ''}
          </p>
        </div>
      </div>
      <div className="mt-auto flex flex-wrap gap-2">
        <button type="button" className="btn-secondary text-xs" onClick={onOpen}>Open</button>
        {!entry.uploading && (
          <Link
            href={SCENE_HREF}
            className="btn-secondary text-xs"
            onClick={() => useCastStore.getState().add(character.id)}
          >
            Use in a scene
          </Link>
        )}
        {signedIn && character.home === 'browser' && entry.copy?.state === 'not-added' && (
          <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={onAdd}>
            <CloudUpload size={14} aria-hidden="true" /> Add to account
          </button>
        )}
        {signedIn && character.home === 'browser' && entry.copy?.state === 'added' && (
          <span className="self-center text-xs text-[var(--foreground-muted)]">In your account</span>
        )}
        {signedIn && character.home === 'browser' && entry.copy?.state === 'changed' && (
          <>
            {!entry.copy.masterDiffers && (
              <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={onReplace}>Replace the account copy</button>
            )}
            <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={onKeepBoth}>Keep both</button>
          </>
        )}
        <button type="button" aria-label={`Delete ${character.name}`} className="btn-secondary ml-auto text-xs" disabled={busy} onClick={onDelete}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      {signedIn && character.home === 'browser' && entry.copy?.state === 'changed' && (
        <p className="text-xs text-[var(--foreground-muted)]">
          This browser&apos;s copy changed after it was added to your account.
        </p>
      )}
    </li>
  );
}

/**
 * The character library: every character this person has, where each one is
 * stored, and the explicit one-way "Add to account" for characters made in
 * this browser before signing in. Nothing is uploaded without that click.
 */
export default function CharacterLibrary({ startNew = false }: { startNew?: boolean }) {
  const { hydrated } = useCastableCharacters();
  const browser = useCharacterStore((state) => state.browser);
  const persisted = useCharacterStore((state) => state.persisted);
  const storageError = useCharacterStore((state) => state.storageError);
  const accountError = useCharacterStore((state) => state.accountError);
  const ownerId = useAccountStore((state) => state.session?.account?.id ?? null);
  const epoch = useAccountStore((state) => state.epoch);
  const account = useCharacterStore((state) => accountCharactersFor(state, ownerId, epoch));
  const accountLoaded = useCharacterStore((state) => state.account !== undefined);
  const storage = useStorageLocation();
  const signedIn = storage.home === 'account';

  const [wizardKey, setWizardKey] = useState(0);
  const [wizardOpen, setWizardOpen] = useState(startNew);
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<CastableCharacter | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // `?new=1` arriving after the first render (a client navigation) opens the wizard too.
  const [askedNew, setAskedNew] = useState(startNew);
  if (askedNew !== startNew) {
    setAskedNew(startNew);
    if (startNew) setWizardOpen(true);
  }

  const accountEntries: Entry[] = useMemo(
    () =>
      account.map((cloud: CloudCharacter) => ({
        character: { ...characterFromAccount({ ...cloud, views: cloud.views.filter((view) => view.state === 'ready') }), home: 'account' as const },
        uploading: !cloud.ready,
      })),
    [account]
  );
  const browserEntries: Entry[] = useMemo(
    () => browser.map((character: Character) => ({ character: { ...character, home: 'browser' as const }, copy: accountCopyStatus(character, account) })),
    [browser, account]
  );
  const all = [...accountEntries, ...browserEntries];
  const opened = all.find((entry) => entry.character.id === openId)?.character ?? null;

  const run = async (id: string, work: () => Promise<void>) => {
    setBusyId(id);
    try {
      await work();
    } catch (error) {
      toast.error(message(error, 'That did not work. Please try again.'));
    } finally {
      setBusyId(null);
    }
  };

  const refreshAccount = () => (ownerId ? useCharacterStore.getState().loadAccount(ownerId, epoch, true) : Promise.resolve());

  const addToAccount = (character: CastableCharacter) =>
    run(character.id, async () => {
      const added = await useCharacterStore.getState().addToAccount(character.id);
      toast.success(`${character.name} is in your account. The copy in this browser stays as it is.`);
      if (added.handleChanged) toast.message(`@${added.handleChanged.requested} was already used, so the account copy is @${added.handleChanged.assigned}.`);
    });

  const replace = (entry: Entry) =>
    run(entry.character.id, async () => {
      if (entry.copy?.state !== 'changed') return;
      const scope = currentAccountScope();
      if (!scope) throw new Error('Sign in again to change your account.');
      await replaceAccountCopy(scope, entry.character, entry.copy.character);
      await refreshAccount();
      toast.success(`The account copy of ${entry.character.name} now matches this browser.`);
    });

  const keepBoth = (entry: Entry) =>
    run(entry.character.id, async () => {
      const scope = currentAccountScope();
      if (!scope) throw new Error('Sign in again to change your account.');
      const added = await addCharacterCopyToAccount(entry.character, scope);
      await refreshAccount();
      toast.success(`A second copy of ${entry.character.name} is in your account as @${added.character.handle}.`);
    });

  const confirmDelete = (character: CastableCharacter) =>
    run(character.id, async () => {
      if (character.home === 'account') await useCharacterStore.getState().removeAccount(character.id);
      else await useCharacterStore.getState().removeBrowser(character.id);
      useCastStore.getState().remove(character.id);
      if (openId === character.id) setOpenId(null);
      toast.success(`${character.name} is deleted.`);
    });

  const list = (entries: Entry[]) => (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {entries.map((entry) => (
        <CharacterCard
          key={`${entry.character.home}:${entry.character.id}`}
          entry={entry}
          signedIn={signedIn}
          busy={busyId === entry.character.id}
          onOpen={() => setOpenId(entry.character.id)}
          onDelete={() => setDeleting(entry.character)}
          onAdd={() => void addToAccount(entry.character)}
          onReplace={() => void replace(entry)}
          onKeepBoth={() => void keepBoth(entry)}
        />
      ))}
    </ul>
  );

  const loading = !hydrated || (signedIn && !accountLoaded && !accountError);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-semibold text-[var(--foreground)]">Characters</h1>
          <p className="mt-1 text-sm text-[var(--foreground-muted)]">
            Reusable faces for your prompts. Type @ and a handle, or add a character to the cast above the prompt. Every result with a character gets a match score against its master image.
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={() => { setWizardKey((key) => key + 1); setWizardOpen(true); }}>
          <Plus size={16} aria-hidden="true" /> New character
        </button>
      </div>

      {storageError && <p role="alert" className="text-sm text-red-300">{storageError}</p>}
      {accountError && <p role="alert" className="text-sm text-red-300">{accountError}</p>}

      {loading ? (
        <div className="flex justify-center py-12"><div className="loading-spinner" /></div>
      ) : all.length === 0 ? (
        <div className="glass-card flex flex-col items-center gap-3 p-8 text-center">
          <UserRound size={28} className="text-[var(--neon-cyan)]" aria-hidden="true" />
          <p className="font-medium text-[var(--foreground)]">No characters yet</p>
          <p className="max-w-md text-sm text-[var(--foreground-muted)]">
            Start from photos, one image or a text description. It takes a minute, and you can skip most steps.
          </p>
          <button type="button" className="btn-primary" onClick={() => { setWizardKey((key) => key + 1); setWizardOpen(true); }}>
            Create a character
          </button>
        </div>
      ) : signedIn ? (
        <>
          <section aria-labelledby="account-characters" className="space-y-3">
            <h2 id="account-characters" className="text-base font-semibold text-[var(--foreground)]">Your account</h2>
            {accountEntries.length ? list(accountEntries) : <p className="text-sm text-[var(--foreground-muted)]">No characters in your account yet.</p>}
          </section>
          {browserEntries.length > 0 && (
            <section aria-labelledby="browser-characters" className="space-y-3">
              <h2 id="browser-characters" className="text-base font-semibold text-[var(--foreground)]">On this browser only</h2>
              <p className="text-sm text-[var(--foreground-muted)]">
                Made here before you signed in. Add one to your account to use it on other devices and with connected agents. The copy here stays as it is.
              </p>
              {list(browserEntries)}
            </section>
          )}
        </>
      ) : (
        list(browserEntries)
      )}

      <footer data-testid="library-storage" className="border-t border-[var(--border)] pt-3 text-sm text-[var(--foreground-muted)]">
        {signedIn ? (
          <p>Saved to your account. Characters under &ldquo;On this browser only&rdquo; stay in this browser until you add them.</p>
        ) : (
          <p>
            Stored in this browser only.
            {persisted === false ? ' This browser may clear them when it runs low on storage.' : ''} Sign in to keep characters in an account.
          </p>
        )}
      </footer>

      <CharacterWizard key={wizardKey} open={wizardOpen} onClose={() => setWizardOpen(false)} onSaved={(saved) => setOpenId(saved.id)} />
      <CharacterDetail character={opened} onClose={() => setOpenId(null)} />
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete ${deleting?.name ?? 'this character'}?`}
        description={
          deleting?.home === 'account'
            ? 'It is removed from your account and its images are deleted. Results you already made keep their scores.'
            : 'It is removed from this browser. Results you already made keep their scores.'
        }
        confirmLabel="Delete character"
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) void confirmDelete(target);
        }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
