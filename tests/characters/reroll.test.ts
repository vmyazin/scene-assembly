import { describe, expect, it, vi } from 'vitest';

import type { CloudJobRequest } from '@/lib/account/contracts';
import { hasDrift, rerollBlocker, rerollFromAsset, rerollFromRecord } from '@/lib/characters/reroll';
import { ADMIT_AT, DRIFT_BELOW } from '@/lib/characters/thresholds';
import type { ResultCast, ResultMatch } from '@/lib/characters/types';
import type { GalleryRecord } from '@/lib/gallery/storage';
import { useRerollStore } from '@/store/useRerollStore';

import { MARA } from './fixtures';

const CAST: ResultCast = { prompt: '@Mara walks through a market', members: [{ characterId: 'mara', name: 'Mara', handle: 'Mara', lookId: 'look-rain', viewIds: ['mara-master', 'mara-left'] }] };
const scored = (cosine: number): ResultMatch => ({ characterId: 'mara', status: 'scored', scorer: 's@1', cosine, min: cosine, framesWithFace: 1, framesSampled: 1, scoredBy: 'browser', scoredAt: 1 });

describe('hasDrift', () => {
  it('flags only a number under the drift threshold', () => {
    expect(hasDrift(undefined)).toBe(false);
    expect(hasDrift([{ characterId: 'mara', status: 'pending' }, { characterId: 'tomas', status: 'unavailable', reason: 'no-face' }])).toBe(false);
    expect(hasDrift([scored(ADMIT_AT)])).toBe(false);
    expect(hasDrift([scored(DRIFT_BELOW)])).toBe(false);
    expect(hasDrift([scored(0.9), scored(DRIFT_BELOW - 0.01)])).toBe(true);
  });
});

describe('reroll requests', () => {
  const record: GalleryRecord = {
    id: 'runware-job1', kind: 'video', createdAt: 1, prompt: 'Mara is the person in Image 1. Mara (Image 1) walks through a market',
    provider: 'runware', modelId: 'alibaba:wan@3.0', inputMode: 'reference', controlValues: { duration: 6, resolution: '720p' },
    mimeType: 'video/mp4', bytes: 0, cast: CAST, rating: 'down',
  };

  it('resubmits a browser result unchanged: compiled prompt, cast, exact views, settings', () => {
    expect(rerollFromRecord(record)).toEqual({
      kind: 'browser', recordId: 'runware-job1', mediaType: 'video', provider: 'runware', modelId: 'alibaba:wan@3.0', inputMode: 'reference',
      prompt: record.prompt, controlValues: { duration: 6, resolution: '720p' }, cast: CAST,
    });
    // The compiled prompt is what goes out again, not the prompt as written.
    expect(rerollFromRecord(record)).not.toMatchObject({ prompt: CAST.prompt });
  });

  it('resubmits an account result as its stored job request', () => {
    const metadata = { provider: 'runware', modelId: 'alibaba:wan@3.0', mediaType: 'video', inputMode: 'reference', prompt: record.prompt, cast: CAST, settings: { duration: 6 } } as unknown as CloudJobRequest;
    expect(rerollFromAsset({ id: 'job-1-0', metadata })).toEqual({ kind: 'cloud', assetId: 'job-1-0', request: metadata });
  });

  it('has nothing to reroll without a cast', () => {
    expect(rerollFromRecord({ ...record, cast: undefined })).toBeNull();
    expect(rerollFromRecord({ ...record, cast: { prompt: '', members: [] } })).toBeNull();
    expect(rerollFromAsset({ id: 'a', metadata: { provider: 'runware' } as unknown as CloudJobRequest })).toBeNull();
  });

  it('refuses when a character or one of the views it was made with is gone', () => {
    expect(rerollBlocker(CAST, [MARA])).toBeNull();
    expect(rerollBlocker(CAST, [])).toBe('Mara has been deleted, so this shot cannot be rerolled as it was.');
    const withoutAngle = { ...MARA, views: MARA.views.filter((entry) => entry.id !== 'mara-left') };
    expect(rerollBlocker(CAST, [withoutAngle])).toBe('An image of Mara used in this shot has been removed, so it cannot be rerolled as it was.');
  });
});

describe('useRerollStore', () => {
  it('holds the workspace\'s handler until that workspace lets go of it', () => {
    const first = vi.fn();
    const second = vi.fn();
    const releaseFirst = useRerollStore.getState().register(first);
    expect(useRerollStore.getState().handler).toBe(first);
    const releaseSecond = useRerollStore.getState().register(second);
    // An unmounting workspace must not take away the handler of the one that replaced it.
    releaseFirst();
    expect(useRerollStore.getState().handler).toBe(second);
    releaseSecond();
    expect(useRerollStore.getState().handler).toBeNull();
  });
});
