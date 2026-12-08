'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';

import CharacterLibrary from '@/components/characters/CharacterLibrary';
import StudioHeader from '@/components/StudioHeader';

/**
 * The character library's own route, beside the studio like `/timeline` and
 * `/spend`. `?new=1` opens the creation wizard straight away, which is where
 * the cast strip's "New character" link lands.
 */
function CharactersView() {
  const params = useSearchParams();
  return (
    <div className="relative min-h-screen w-full overflow-x-clip">
      <StudioHeader active="characters" showChime={false} />
      <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-8 md:px-12 md:py-10 lg:px-16">
        <CharacterLibrary startNew={params.get('new') === '1'} />
      </main>
    </div>
  );
}

export default function CharactersPage() {
  // The header's command palette reads the URL, and so does `?new=1`; both need
  // a Suspense boundary or the production build fails to prerender the route.
  return (
    <Suspense fallback={null}>
      <CharactersView />
    </Suspense>
  );
}
