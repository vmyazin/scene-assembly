'use client';

import { UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';

import { characterViewBlob, type CastableCharacter } from '@/lib/characters/cast';

/**
 * An object URL for a Blob, revoked when the Blob changes or the component
 * goes. Null where the environment cannot make one (tests, server render).
 */
export function useObjectUrl(blob: Blob | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob || typeof URL.createObjectURL !== 'function') {
      // Synchronises an external browser resource, so the state follows it here
      // (as in lib/media/use-object-url.ts, which has no fallback for jsdom).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

/** One view's bytes: held by a browser character, fetched for an account one. */
export function useViewBlob(character: CastableCharacter | undefined, viewId: string | undefined): Blob | null {
  // Keyed, so a different view never shows the last one's bytes while its own load.
  const key = character && viewId ? `${character.home}:${character.id}:${viewId}` : null;
  const [loaded, setLoaded] = useState<{ key: string; blob: Blob | null } | null>(null);
  useEffect(() => {
    if (!character || !viewId || !key) return;
    let live = true;
    characterViewBlob(character, viewId).then(
      (blob) => {
        if (live) setLoaded({ key, blob });
      },
      () => {
        if (live) setLoaded({ key, blob: null });
      }
    );
    return () => {
      live = false;
    };
  }, [character, viewId, key]);
  return loaded && loaded.key === key ? loaded.blob : null;
}

/** A square picture of a Blob, with a quiet placeholder while there is none. */
export function BlobImage({ blob, alt, className = '' }: { blob: Blob | null | undefined; alt: string; className?: string }) {
  const url = useObjectUrl(blob);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable asset
    <img src={url} alt={alt} className={`object-cover ${className}`} />
  ) : (
    <span role="img" aria-label={alt} className={`flex items-center justify-center bg-[var(--background-elevated)] text-[var(--foreground-subtle,var(--foreground-muted))] ${className}`}>
      <UserRound size={18} aria-hidden="true" />
    </span>
  );
}

/** A character's master image as a thumbnail. */
export function MasterThumb({ character, className = '' }: { character: CastableCharacter; className?: string }) {
  const blob = useViewBlob(character, character.masterViewId);
  return <BlobImage blob={blob} alt={`${character.name}, master image`} className={className} />;
}
