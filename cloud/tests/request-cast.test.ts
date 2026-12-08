// cloud/tests/request-cast.test.ts
/**
 * A browser-started job carries its cast (spec, "Using characters in a
 * scene"): `validateRequest` keeps it, bounded, so the saved result can be
 * scored and rerolled. A malformed cast is dropped, never an error.
 */
import { describe, expect, it } from 'vitest';
import { validateRequest } from '../src/providers';
import type { Env } from '../src/security';
import type { CloudJobRequest } from '../../lib/account/contracts';

const env = { APP_ORIGIN: 'http://localhost:3097', CLOUD_GENERATION_PROVIDERS: 'runware' } as unknown as Env;
const base: CloudJobRequest = {
  provider: 'runware', modelId: 'alibaba:wan@3.0', mediaType: 'video', inputMode: 'reference',
  prompt: 'Mara is the person in Image 1. Mara walks through the rain', values: { durationSeconds: 5 }, referenceIds: ['a', 'b'],
};

describe('validateRequest keeps the cast', () => {
  it('passes a well-formed cast through', () => {
    const cast = { prompt: '@Mara walks through the rain', members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['m1', 'm2'] }] };
    expect(validateRequest(env, { ...base, cast }).cast).toEqual(cast);
  });

  it('has no cast when none was sent, or when it is malformed', () => {
    expect(validateRequest(env, base).cast).toBeUndefined();
    expect(validateRequest(env, { ...base, cast: 'nope' } as unknown as CloudJobRequest).cast).toBeUndefined();
    expect(validateRequest(env, { ...base, cast: { prompt: 'x', members: [{ characterId: 'bad id!' }] } } as unknown as CloudJobRequest).cast).toBeUndefined();
  });

  it('bounds what it stores', () => {
    const cast = {
      prompt: 'p'.repeat(30000),
      members: [{ characterId: 'mara', name: 'n'.repeat(500), handle: 'Mara', viewIds: Array.from({ length: 40 }, (_, i) => `v${i}`) }],
    };
    const kept = validateRequest(env, { ...base, cast }).cast!;
    expect(kept.prompt).toHaveLength(20000);
    expect(kept.members[0].name).toHaveLength(120);
    expect(kept.members[0].viewIds).toHaveLength(16);
  });
});
