// lib/providers/use-sale-clock.ts
import { useEffect, useState } from 'react';

import { PROVIDER_MODELS } from './catalog';
import { nextPromotionBoundary } from './model-promotions';

/** `setTimeout` takes a signed 32-bit delay; a longer wait is re-armed when it fires. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * The next instant a dated price or a dated retirement changes what a picker
 * shows. A model's "Retiring" badge turns into "retired" at its removal
 * instant, which no price window marks.
 */
function nextBoundary(at = Date.now()): number | undefined {
  const instants = [
    nextPromotionBoundary(at),
    ...Object.values(PROVIDER_MODELS).flatMap((models) => models.map((model) => model.retirement?.at)),
  ].filter((instant): instant is number => instant !== undefined && instant > at);
  return instants.length ? Math.min(...instants) : undefined;
}

/**
 * Re-renders the caller at the instant a dated sale opens or closes, or a model's announced removal arrives.
 *
 * `withModelSale` answers for the time it is asked, so a price is right on
 * every render. A tab left open across the end of a sale does not render: the
 * picker and the estimate kept the sale price until something else changed
 * state, and the first press after the sale was made looking at it. This arms
 * one timer for the next boundary and bumps a counter when it passes.
 *
 * Returns the counter, which a caller may ignore. The render is the point.
 */
export function useSaleClock(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const boundary = nextBoundary();
    if (boundary === undefined) return;
    const timer = setTimeout(() => setTick((value) => value + 1), Math.min(MAX_TIMEOUT_MS, Math.max(0, boundary - Date.now())));
    return () => clearTimeout(timer);
  }, [tick]);
  return tick;
}
