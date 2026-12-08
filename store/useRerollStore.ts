import { create } from 'zustand';

import type { RerollRequest } from '@/lib/characters/reroll';

/**
 * The hand-off for "Reroll this shot", in the manner of `useSeedFrameStore`:
 * the result card that shows a drifted score does not know how to submit a job,
 * and the workspace that does is somewhere else on the page.
 *
 * A workspace registers the function that resubmits a stored request. The
 * button is offered only while one is registered, so it is never a button that
 * does nothing.
 */
export type RerollHandler = (request: RerollRequest) => void | Promise<void>;
/**
 * What resubmitting this request would cost, in US dollars, or null when the
 * registered workspace cannot price it. The button shows it, because a reroll
 * is paid for again (spec, Consistency engine (e)).
 */
export type RerollPricer = (request: RerollRequest) => number | null;

interface RerollState {
  handler: RerollHandler | null;
  price: RerollPricer | null;
  /** Returns the function that takes the handler away again (for an effect's cleanup). */
  register: (handler: RerollHandler, price?: RerollPricer) => () => void;
}

export const useRerollStore = create<RerollState>((set, get) => ({
  handler: null,
  price: null,
  register: (handler, price) => {
    set({ handler, price: price ?? null });
    return () => {
      if (get().handler === handler) set({ handler: null, price: null });
    };
  },
}));
