// tests/fal/mai-image-2-7.test.ts
import { describe, expect, it } from 'vitest';

import { describeModels } from '@/lib/account/model-schema';
import {
  buildFalInput,
  FAL_IMAGE_MODEL,
  FAL_IMAGE_MODELS,
  MAI_IMAGE_ASPECT_RATIOS,
  MAI_IMAGE_SIZES,
  maiImageSize,
  resolveFalVariant,
  validateFalInput,
} from '@/lib/fal/catalog';
import { falImageSpecs } from '@/lib/models/listbox-specs';
import { falPublishedCost, falRateLabel } from '@/lib/spend/rates';

const model = FAL_IMAGE_MODELS.find((entry) => entry.id === 'mai-image-2.7')!;
const text = resolveFalVariant('mai-image-2.7', 'image', 'text');
const edit = resolveFalVariant('mai-image-2.7', 'image', 'image');

describe('MAI-Image-2.7 on fal', () => {
  it('is in the fal image list after Nano Banana 2.1 and 3 and is not the default or deprecated', () => {
    expect(model).toMatchObject({ label: 'MAI-Image-2.7', fileCode: 'mai-image-2_7', provider: 'Microsoft', mediaType: 'image' });
    expect(model.deprecated).toBeUndefined();
    expect(FAL_IMAGE_MODEL.id).toBe('nano-banana-2.1');
    expect(FAL_IMAGE_MODELS[2]).toBe(model);
  });

  it('uses fal’s endpoint ids verbatim, with image_urls for the edit', () => {
    expect(text.endpointId).toBe('fal-ai/mai-image-2.7');
    expect(edit).toMatchObject({ endpointId: 'fal-ai/mai-image-2.7/edit', imageInputKey: 'image_urls', imageInputMultiple: true, maxInputImages: 5 });
    expect(text.maxPromptLength).toBe(20_000);
  });

  it('builds a text request from image_size and resolution only', () => {
    expect(buildFalInput(text, { prompt: ' A ceramic teapot ', uploadUrls: [], values: {} })).toEqual({
      prompt: 'A ceramic teapot', image_size: 'square_hd', resolution: '1K',
    });
    expect(buildFalInput(text, { prompt: 'A teapot', uploadUrls: [], values: { image_size: 'landscape_16_9', resolution: '2K' } })).toEqual({
      prompt: 'A teapot', image_size: 'landscape_16_9', resolution: '2K',
    });
  });

  it('builds an edit request with image_urls', () => {
    expect(buildFalInput(edit, { prompt: 'Make it blue', uploadUrls: ['https://f/a.png', 'https://f/b.png'], values: { image_size: 'portrait_4_3', resolution: '1K' } })).toEqual({
      prompt: 'Make it blue', image_urls: ['https://f/a.png', 'https://f/b.png'], image_size: 'portrait_4_3', resolution: '1K',
    });
    expect(validateFalInput(edit, { prompt: 'x', uploadUrls: [] })).toMatch(/at least one reference/);
    expect(validateFalInput(edit, { prompt: 'x', uploadUrls: Array(5).fill('https://f/a.png') })).toBeNull();
    expect(validateFalInput(edit, { prompt: 'x', uploadUrls: Array(6).fill('https://f/a.png') })).toMatch(/up to 5 reference images/);
  });

  it('refuses a size, a resolution or a prompt fal does not take', () => {
    expect(() => buildFalInput(text, { prompt: 'x', uploadUrls: [], values: { resolution: '4K' } })).toThrow(/Invalid fal setting "resolution"/);
    expect(() => buildFalInput(text, { prompt: 'x', uploadUrls: [], values: { image_size: 'ultrawide' } })).toThrow(/Invalid fal setting "image_size"/);
    expect(validateFalInput(text, { prompt: 'x'.repeat(20_001), uploadUrls: [] })).toMatch(/at most 20000 characters/);
  });

  it('maps the studio’s shapes to the enum, and snaps the ones it lacks', () => {
    expect(MAI_IMAGE_ASPECT_RATIOS).toEqual(['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16']);
    expect(MAI_IMAGE_SIZES['3:4']).toBe('portrait_4_3');
    expect(maiImageSize('16:9')).toBe('landscape_16_9');
    expect(maiImageSize('21:9')).toBe('landscape_16_9');
    expect(maiImageSize(undefined)).toBe('square_hd');
    expect(maiImageSize('auto')).toBe('square_hd');
    for (const size of Object.values(MAI_IMAGE_SIZES)) {
      expect(() => buildFalInput(text, { prompt: 'x', uploadUrls: [], values: { image_size: size } })).not.toThrow();
    }
  });
});

describe('MAI-Image-2.7 pricing', () => {
  it('prices a 1K text image at fal’s published $0.034816 rounded up to $0.0001', () => {
    expect(falPublishedCost('fal-ai/mai-image-2.7', { resolution: '1K' })?.costUsd).toBeCloseTo(0.0349, 6);
    expect(0.034816 * 1e4).toBeGreaterThan(348);
    expect(Math.ceil(0.034816 * 1e4) / 1e4).toBe(0.0349);
  });

  it('prices an edit as the output plus 1,024 input-image tokens per reference ($0.043008 for one)', () => {
    const one = falPublishedCost('fal-ai/mai-image-2.7/edit', { resolution: '1K', inputImages: 1 })!.costUsd;
    expect(one).toBeCloseTo(0.0349 + 0.008192, 6);
    expect(one).toBeGreaterThanOrEqual(0.043008);
    expect(one).toBeLessThan(0.0432);
    const three = falPublishedCost('fal-ai/mai-image-2.7/edit', { resolution: '1K', inputImages: 3 })!.costUsd;
    expect(three).toBeCloseTo(0.0349 + 3 * 0.008192, 6);
  });

  it('estimates 2K at four times the pixels, and has no 4K', () => {
    expect(falPublishedCost('fal-ai/mai-image-2.7', { resolution: '2K' })?.costUsd).toBeCloseTo(0.1396, 6);
    expect(falPublishedCost('fal-ai/mai-image-2.7', { resolution: '4K' })).toBeNull();
  });

  it('shows the range in the picker, and the entry says the 2K figure is an estimate', () => {
    expect(falRateLabel('fal-ai/mai-image-2.7')).toBe('$0.035–0.14 / image');
    expect(model.description).toMatch(/2K is an estimate/);
    const cells = falImageSpecs(model);
    expect(cells.some((cell) => cell.kind === 'text' && cell.value.includes('0.035'))).toBe(true);
  });

  it('is described to agents with its image_size, resolution and 5 references', () => {
    const descriptor = describeModels(['fal']).find((entry) => entry.modelId === 'mai-image-2.7')!;
    expect(descriptor.mediaType).toBe('image');
    expect(descriptor.modes.find((mode) => mode.mode === 'text')!.fields.map((field) => field.key)).toEqual(['image_size', 'resolution']);
    expect(descriptor.modes.find((mode) => mode.mode === 'image')!.references.max).toBe(5);
  });
});
