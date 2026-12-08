import { describe, expect, it } from 'vitest';

import { GEMINI_HELPER_THINKING, GEMINI_MICRO_MODEL, GEMINI_VISION_MODEL } from '@/lib/micro-ai/models';

describe('Gemini helper models', () => {
  it('use the current Flash-Lite, not a retired or access-gated 2.5 id', () => {
    expect(GEMINI_MICRO_MODEL).toBe('gemini-3.5-flash-lite');
    expect(GEMINI_VISION_MODEL).toBe('gemini-3.5-flash-lite');
  });

  it('set thinking with Gemini 3 thinkingLevel, not 2.5 thinkingBudget', () => {
    expect(GEMINI_HELPER_THINKING).toEqual({ thinkingLevel: 'MINIMAL' });
  });
});
