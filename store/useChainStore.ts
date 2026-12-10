import { create } from 'zustand';

import type { ChainFrameMatch } from '@/lib/characters/chain';
import type { CastMember } from '@/lib/characters/types';

/**
 * A frame checked against the cast's masters and waiting to be chained into
 * the next shot (spec, Consistency engine (c)).
 */
export interface ChainFrame {
  /** PNG still of the previous shot. */
  file: File;
  /** The clip it came from, for the label. Never a URL. */
  from: string;
  /** The account job that made the previous shot, when there was one. */
  fromJobId?: string;
  /** When the frame is not the closing one: the sampled time that passed instead. */
  atSeconds?: number;
  /** What the check found per character. Every entry holds or could not be face-checked. */
  matches: ChainFrameMatch[];
  /** The previous shot's cast, so the next shot starts with the same people and looks. */
  cast: CastMember[];
}

interface ChainState {
  /**
   * Hand-off slot, like `useSeedFrameStore`: the result that is continued
   * from and the workspace that compiles the next shot are in different parts
   * of the page. Not consumed on read: the frame stays on the cast strip until
   * the shot is submitted or the person removes it.
   */
  frame: ChainFrame | null;
  /** Workspaces that can compile a chained shot. "Continue from this shot" is offered only while one is open. */
  hosts: number;
  setFrame: (frame: ChainFrame) => void;
  clear: () => void;
  /** Returns the function that unregisters again (for an effect's cleanup). */
  register: () => () => void;
}

export const useChainStore = create<ChainState>((set) => ({
  frame: null,
  hosts: 0,
  setFrame: (frame) => set({ frame }),
  clear: () => set({ frame: null }),
  register: () => {
    set((state) => ({ hosts: state.hosts + 1 }));
    let done = false;
    return () => {
      if (done) return;
      done = true;
      set((state) => ({ hosts: Math.max(0, state.hosts - 1) }));
    };
  },
}));
