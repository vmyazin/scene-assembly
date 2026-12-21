// tests/fal/mischief.test.ts
/**
 * TBC Mischief 2 and Mischief 1 on fal, read 2026-12-21 from
 * https://fal.ai/models/tbc/mischief/mischief-2/image-to-video/llms.txt,
 * https://fal.ai/models/tbc/mischief/mischief-1/image-to-video/llms.txt and
 * their queue OpenAPI schemas. Nothing here reaches fal.
 */
import { describe, expect, it } from 'vitest';

import type { CloudJobRequest } from '@/lib/account/contracts';
import { describeModels } from '@/lib/account/model-schema';
import {
  FAL_VIDEO_MODELS,
  buildFalInput,
  defaultFalValues,
  falModelLabel,
  modelsForFalMode,
  resolveFalVariant,
  validateFalInput,
} from '@/lib/fal/catalog';
import { falRunCost } from '@/lib/fal/run-cost';
import { modelFileCode } from '@/lib/model-file-code';
import { estimateCloudJob } from '@/lib/spend/estimate';
import { FAL_RATES, falPromotionNote, falPublishedCost, falRateLabel } from '@/lib/spend/rates';

const M2_ENDPOINT = 'tbc/mischief/mischief-2/image-to-video';
const M1_ENDPOINT = 'tbc/mischief/mischief-1/image-to-video';
const OPEN = 'https://v3.fal.media/files/open.png';
const CLOSE = 'https://v3.fal.media/files/close.png';

describe('TBC Mischief 2 in the fal catalog', () => {
  const m2 = FAL_VIDEO_MODELS.find((model) => model.id === 'mischief-2')!;

  it('serves text, a first frame and a first and last frame from the one image-to-video endpoint', () => {
    expect(m2).toMatchObject({ label: 'TBC Mischief 2', provider: 'TBC', mediaType: 'video', fileCode: 'mischief-2' });
    expect(m2.variants.map((variant) => [variant.inputMode, variant.endpointId])).toEqual([
      ['text', M2_ENDPOINT], ['image', M2_ENDPOINT], ['frames', M2_ENDPOINT],
    ]);
    expect(resolveFalVariant('mischief-2', 'video', 'frames').frameInputKeys).toEqual({ first: 'image_url', last: 'end_image_url' });
    expect(resolveFalVariant('mischief-2', 'video', 'image')).toMatchObject({ imageInputKey: 'image_url', maxInputImages: 1 });
    for (const variant of m2.variants) expect(variant.maxPromptLength).toBe(2000);
    expect(() => resolveFalVariant('mischief-2', 'video', 'edit')).toThrow();
    expect(falModelLabel('mischief-2')).toBe('TBC Mischief 2');
    expect(modelFileCode('fal', 'mischief-2')).toBe('mischief-2');
  });

  it('defaults to the schema’s values: 5 s, 16:9, audio on, enhanced prompt, centre crop beside an image', () => {
    expect(defaultFalValues(resolveFalVariant('mischief-2', 'video', 'text'))).toEqual({ duration: 5, aspect_ratio: '16:9', audio: true, prompt_processing: 'enhanced' });
    expect(defaultFalValues(resolveFalVariant('mischief-2', 'video', 'image'))).toEqual({ duration: 5, aspect_ratio: '16:9', audio: true, prompt_processing: 'enhanced', image_transform: 'center_crop' });
    const text = resolveFalVariant('mischief-2', 'video', 'text');
    expect(text.fields.find((field) => field.key === 'duration')?.options?.map((option) => option.value)).toEqual([5, 10, 15]);
    expect(text.fields.find((field) => field.key === 'aspect_ratio')?.options?.map((option) => option.value)).toEqual(['16:9', '9:16']);
    expect(text.fields.some((field) => field.key === 'image_transform')).toBe(false);
    // No resolution control: 768p is the only size. No seed control.
    expect(text.fields.some((field) => field.key === 'resolution' || field.key === 'seed')).toBe(false);
  });

  it('builds text-to-video with no image_url and the user’s prompt, always', () => {
    const input = buildFalInput(resolveFalVariant('mischief-2', 'video', 'text'), { prompt: '  A lighthouse keeper sings  ', uploadUrls: [], values: { duration: 15, aspect_ratio: '9:16', audio: false } });
    expect(input).toEqual({ prompt: 'A lighthouse keeper sings', duration: 15, aspect_ratio: '9:16', audio: false, prompt_processing: 'enhanced' });
    expect(input).not.toHaveProperty('image_url');
    expect(input).not.toHaveProperty('end_image_url');
  });

  it('builds a first frame on image_url, and a first and last frame on image_url and end_image_url', () => {
    const image = buildFalInput(resolveFalVariant('mischief-2', 'video', 'image'), { prompt: 'Animate', uploadUrls: [OPEN], values: { image_transform: 'resize', prompt_processing: 'original' } });
    expect(image).toEqual({ prompt: 'Animate', image_url: OPEN, duration: 5, aspect_ratio: '16:9', audio: true, prompt_processing: 'original', image_transform: 'resize' });
    const frames = buildFalInput(resolveFalVariant('mischief-2', 'video', 'frames'), { prompt: 'Walk from one to the other', uploadUrls: [OPEN, CLOSE], values: { duration: 10 } });
    expect(frames).toMatchObject({ image_url: OPEN, end_image_url: CLOSE, duration: 10, image_transform: 'center_crop' });
  });

  it('refuses a missing prompt, an over-long prompt, a lone frame in frames mode and a duration off the enum', () => {
    const text = resolveFalVariant('mischief-2', 'video', 'text');
    expect(validateFalInput(text, { prompt: '  ', uploadUrls: [] })).toMatch(/Enter a prompt/);
    expect(validateFalInput(text, { prompt: 'x'.repeat(2000), uploadUrls: [] })).toBeNull();
    expect(validateFalInput(text, { prompt: 'x'.repeat(2001), uploadUrls: [] })).toMatch(/at most 2000 characters/);
    expect(validateFalInput(resolveFalVariant('mischief-2', 'video', 'frames'), { prompt: 'Go', uploadUrls: [OPEN] })).toMatch(/first frame and a last frame/);
    expect(validateFalInput(resolveFalVariant('mischief-2', 'video', 'image'), { prompt: 'Go', uploadUrls: [OPEN, CLOSE] })).toMatch(/up to 1 reference image/);
    expect(() => buildFalInput(text, { prompt: 'Go', uploadUrls: [], values: { duration: 8 } })).toThrow(/duration/);
    expect(() => buildFalInput(text, { prompt: 'Go', uploadUrls: [], values: { duration: '10' } })).toThrow(/duration/);
    expect(() => buildFalInput(text, { prompt: 'Go', uploadUrls: [], values: { aspect_ratio: '1:1' } })).toThrow(/aspect_ratio/);
  });

  it('is listed in text, image and frames racks', () => {
    for (const mode of ['text', 'image', 'frames'] as const) expect(modelsForFalMode('video', mode).map((model) => model.id)).toContain('mischief-2');
  });
});

describe('TBC Mischief 1 in the fal catalog', () => {
  const m1 = FAL_VIDEO_MODELS.find((model) => model.id === 'mischief-1')!;

  it('is image-to-video only, with prompt and image required', () => {
    expect(m1).toMatchObject({ label: 'TBC Mischief 1', provider: 'TBC', mediaType: 'video', fileCode: 'mischief-1' });
    expect(m1.variants.map((variant) => [variant.inputMode, variant.endpointId])).toEqual([['image', M1_ENDPOINT]]);
    expect(modelsForFalMode('video', 'text').map((model) => model.id)).not.toContain('mischief-1');
    expect(modelsForFalMode('video', 'frames').map((model) => model.id)).not.toContain('mischief-1');
    const variant = resolveFalVariant('mischief-1', 'video', 'image');
    expect(variant).toMatchObject({ imageInputKey: 'image_url', maxInputImages: 1, maxPromptLength: 2000 });
    expect(validateFalInput(variant, { prompt: 'Go', uploadUrls: [] })).toMatch(/at least one reference image/);
    expect(validateFalInput(variant, { prompt: '', uploadUrls: [OPEN] })).toMatch(/Enter a prompt/);
    expect(validateFalInput(variant, { prompt: 'x'.repeat(2001), uploadUrls: [OPEN] })).toMatch(/at most 2000/);
    expect(validateFalInput(variant, { prompt: 'Go', uploadUrls: [OPEN] })).toBeNull();
  });

  it('sends 3 or 5 seconds at 480p or 720p, with no audio and no aspect ratio', () => {
    const variant = resolveFalVariant('mischief-1', 'video', 'image');
    expect(defaultFalValues(variant)).toEqual({ duration: 5, resolution: '720p', image_transform: 'center_crop', prompt_processing: 'enhanced' });
    const input = buildFalInput(variant, { prompt: 'A pumpkin lights up', uploadUrls: [OPEN], values: { duration: 3, resolution: '480p' } });
    expect(input).toEqual({ prompt: 'A pumpkin lights up', image_url: OPEN, duration: 3, resolution: '480p', image_transform: 'center_crop', prompt_processing: 'enhanced' });
    expect(input).not.toHaveProperty('audio');
    expect(input).not.toHaveProperty('aspect_ratio');
    expect(() => buildFalInput(variant, { prompt: 'Go', uploadUrls: [OPEN], values: { duration: 10 } })).toThrow(/duration/);
    expect(() => buildFalInput(variant, { prompt: 'Go', uploadUrls: [OPEN], values: { resolution: '1080p' } })).toThrow(/resolution/);
  });
});

describe('TBC Mischief pricing (fal list, per requested second)', () => {
  it('bills Mischief 2 at $0.02 a second, with or without audio, in every mode', () => {
    for (const audio of [true, false]) {
      expect(falPublishedCost(M2_ENDPOINT, { durationSeconds: 5, audio })).toEqual({ costUsd: 0.1, unit: 'second', quantity: 5 });
      expect(falPublishedCost(M2_ENDPOINT, { durationSeconds: 15, audio })?.costUsd).toBeCloseTo(0.3, 10);
    }
    expect(falPublishedCost(M2_ENDPOINT, { durationSeconds: 10 })?.costUsd).toBeCloseTo(0.2, 10);
    for (const mode of ['text', 'image', 'frames'] as const) expect(falRunCost('mischief-2', 'video', mode, undefined, true, 10)?.costUsd).toBeCloseTo(0.2, 10);
    expect(falRateLabel(M2_ENDPOINT)).toBe('$0.02 / s');
    expect(falPromotionNote(M2_ENDPOINT)).toBeNull();
  });

  it('bills Mischief 1 at $0.005 a second at 480p and $0.01 at 720p', () => {
    expect(falPublishedCost(M1_ENDPOINT, { resolution: '480p', durationSeconds: 5 })?.costUsd).toBeCloseTo(0.025, 10);
    expect(falPublishedCost(M1_ENDPOINT, { resolution: '720p', durationSeconds: 5 })?.costUsd).toBeCloseTo(0.05, 10);
    expect(falPublishedCost(M1_ENDPOINT, { resolution: '720p', durationSeconds: 3 })?.costUsd).toBeCloseTo(0.03, 10);
    // An unpublished tier never borrows another's figure.
    expect(falPublishedCost(M1_ENDPOINT, { resolution: '1080p', durationSeconds: 5 })).toBeNull();
    expect(falRunCost('mischief-1', 'video', 'image', '480p', undefined, 3)?.costUsd).toBeCloseTo(0.015, 10);
    expect(falRunCost('mischief-1', 'video', 'text', '480p', undefined, 3)).toBeNull();
    expect(falRateLabel(M1_ENDPOINT)).toBe('$0.005–0.01 / s');
    expect(FAL_RATES[M1_ENDPOINT]).toEqual({ unit: 'second', usdPerSecond: { '480p': { audioOff: 0.005, audioOn: 0.005 }, '720p': { audioOff: 0.01, audioOn: 0.01 } } });
  });

  it('prices account jobs from the saved controls', () => {
    const base: CloudJobRequest = { provider: 'fal', modelId: 'mischief-2', mediaType: 'video', inputMode: 'text', prompt: 'p', values: { duration: 15, audio: true }, referenceIds: [] };
    expect(estimateCloudJob(base).costUsd).toBeCloseTo(0.3, 10);
    expect(estimateCloudJob({ ...base, inputMode: 'frames', referenceIds: ['a', 'b'], values: { duration: 5, audio: false } }).costUsd).toBeCloseTo(0.1, 10);
    expect(estimateCloudJob({ ...base, modelId: 'mischief-1', inputMode: 'image', referenceIds: ['a'], values: { duration: 3, resolution: '720p' } }).costUsd).toBeCloseTo(0.03, 10);
  });
});

describe('TBC Mischief for agents', () => {
  const descriptors = describeModels(['fal']);

  it('describes Mischief 2’s three modes and Mischief 1’s one', () => {
    const m2 = descriptors.find((entry) => entry.modelId === 'mischief-2')!;
    expect(m2).toMatchObject({ provider: 'fal', label: 'TBC Mischief 2', mediaType: 'video' });
    expect(m2.modes.map((mode) => [mode.mode, mode.references])).toEqual([
      ['text', { min: 0, max: 0 }], ['image', { min: 1, max: 1 }], ['frames', { min: 2, max: 2 }],
    ]);
    const text = m2.modes.find((mode) => mode.mode === 'text')!;
    expect(text.fields.find((field) => field.key === 'duration')).toMatchObject({ type: 'select', default: 5 });
    expect(text.fields.find((field) => field.key === 'duration')?.options?.map((option) => option.value)).toEqual([5, 10, 15]);
    expect(text.fields.find((field) => field.key === 'audio')).toMatchObject({ type: 'boolean', default: true });
    const m1 = descriptors.find((entry) => entry.modelId === 'mischief-1')!;
    expect(m1.modes.map((mode) => [mode.mode, mode.references])).toEqual([['image', { min: 1, max: 1 }]]);
    expect(m1.modes[0].fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).toEqual(['480p', '720p']);
  });
});
