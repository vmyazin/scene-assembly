import type { Metadata } from 'next';

/**
 * See `app/spend/layout.tsx` for why these shells are noindexed rather than
 * disallowed. Every character on this page belongs to one browser or one
 * signed-in account, so a crawler would only ever see an empty library.
 */
export const metadata: Metadata = {
  title: 'Characters · Scene Assembly',
  robots: { index: false, follow: true },
};

export default function CharactersLayout({ children }: { children: React.ReactNode }) {
  return children;
}
