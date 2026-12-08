import { create } from 'zustand';

import type { CastMember } from '@/lib/characters/types';

/**
 * The characters picked in the cast strip. Memory only, like the draft's
 * references: it follows the person between Providers and Modes in one visit
 * and is gone after a reload, while `@handle` in the saved prompt brings a
 * typed character back on its own.
 *
 * Characters named only by `@handle` are not stored here; the compiler finds
 * them in the prompt. A pick is what carries a chosen look.
 */
interface CastState {
  picks: CastMember[];
  add: (characterId: string) => void;
  remove: (characterId: string) => void;
  /** Chooses an outfit, or clears it with `undefined`. Adds the character as a pick if it was only typed. */
  setLook: (characterId: string, lookId: string | undefined) => void;
  clear: () => void;
}

export const useCastStore = create<CastState>((set) => ({
  picks: [],
  add: (characterId) =>
    set((state) => (state.picks.some((pick) => pick.characterId === characterId) ? state : { picks: [...state.picks, { characterId }] })),
  remove: (characterId) => set((state) => ({ picks: state.picks.filter((pick) => pick.characterId !== characterId) })),
  setLook: (characterId, lookId) =>
    set((state) => {
      const next = { characterId, ...(lookId ? { lookId } : {}) };
      const exists = state.picks.some((pick) => pick.characterId === characterId);
      return { picks: exists ? state.picks.map((pick) => (pick.characterId === characterId ? next : pick)) : [...state.picks, next] };
    }),
  clear: () => set({ picks: [] }),
}));
