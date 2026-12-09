// @vitest-environment node
// Nano Banana 3 on the Gemini engine: catalog, request config, rates, and the
// defaults it must not move. No network: @google/genai is replaced.
import { afterEach, describe, expect, it, vi } from 'vitest';

const { generateContent } = vi.hoisted(() => ({ generateContent: vi.fn() }));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent };
  },
}));

import { geminiGenerate } from '@/lib/engines/gemini';
import {
  DEFAULT_GEMINI_IMAGE_MODEL,
  GEMINI_IMAGE_MODELS,
  findGeminiImageModel,
  geminiImageSize,
  geminiModelsForFeature,
} from '@/lib/engines/gemini-catalog';
import { GEMINI_IMAGE_RATES, geminiRateLabel, geminiResolutionCost } from '@/lib/spend/rates';
import { geminiImageSpecs } from '@/lib/models/listbox-specs';
import { describeModels } from '@/lib/account/model-schema';
import { modelFileCode } from '@/lib/download-name';

const NB3 = 'gemini-nano-banana-3';
const IMAGE_RESPONSE = {
  candidates: [{ content: { parts: [{ inlineData: { data: 'AAAA', mimeType: 'image/png' } }] } }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 11340 },
};

afterEach(() => generateContent.mockReset());

describe('Nano Banana 3 in the Gemini catalog', () => {
  it('copies the id, sizes, search and reference limit from Google’s page', () => {
    expect(findGeminiImageModel(NB3)).toMatchObject({
      id: NB3,
      label: 'Nano Banana 3',
      fileCode: 'nano-banana-3',
      sizes: ['1K', '2K', '4K', '8K'],
      supportsGoogleSearch: true,
      maxInputImages: 14,
    });
    expect(findGeminiImageModel(NB3)?.deprecated).toBeUndefined();
    expect(findGeminiImageModel(NB3)?.replacedBy).toBeUndefined();
    expect(geminiModelsForFeature('search-grounding').map((model) => model.id)).toContain(NB3);
  });

  it('sits directly after 2.1, which stays the default and is not retired', () => {
    expect(GEMINI_IMAGE_MODELS.map((model) => model.id).slice(0, 2)).toEqual(['gemini-nano-banana-2.1', NB3]);
    expect(DEFAULT_GEMINI_IMAGE_MODEL).toBe('gemini-nano-banana-2.1');
    expect(findGeminiImageModel('gemini-nano-banana-2.1')?.deprecated).toBeUndefined();
    // Nano Banana 2 still points at 2.1, not at 3.
    expect(findGeminiImageModel('gemini-3.1-flash-image')).toMatchObject({ deprecated: true, replacedBy: 'gemini-nano-banana-2.1' });
  });

  it('keeps 8K for NB3 and never offers it to a model that lacks it', () => {
    const nb3 = findGeminiImageModel(NB3)!;
    expect(geminiImageSize(nb3, '8K')).toBe('8K');
    for (const model of GEMINI_IMAGE_MODELS.filter((entry) => entry.id !== NB3)) {
      expect(model.sizes).not.toContain('8K');
      expect(geminiImageSize(model, '8K')).not.toBe('8K');
    }
  });

  it('names downloads with its own file code', () => {
    expect(modelFileCode('gemini', NB3)).toBe('nano-banana-3');
  });
});

describe('Nano Banana 3 request config', () => {
  it('passes imageSize 8K through and sends no temperature, topP, topK or seed', async () => {
    generateContent.mockResolvedValue(IMAGE_RESPONSE);
    await geminiGenerate({
      apiKey: 'k',
      model: NB3,
      prompt: 'A lighthouse',
      referenceImages: [{ data: 'BBBB', mimeType: 'image/png' }],
      config: { aspectRatio: '16:9', imageSize: '8K', useGoogleSearch: true },
    });
    const [request] = generateContent.mock.calls[0] as [{ model: string; config: Record<string, unknown> }];
    expect(request.model).toBe(NB3);
    expect(request.config).toEqual({
      imageConfig: { aspectRatio: '16:9', imageSize: '8K' },
      tools: [{ googleSearch: {} }],
    });
    const sent = JSON.stringify(request);
    for (const key of ['temperature', 'topP', 'topK', 'seed', 'top_p', 'top_k']) expect(sent).not.toContain(`"${key}"`);
  });

  it('narrows 8K to 2.1’s first size rather than sending a rejected enum', async () => {
    generateContent.mockResolvedValue(IMAGE_RESPONSE);
    await geminiGenerate({ apiKey: 'k', model: 'gemini-nano-banana-2.1', prompt: 'x', config: { imageSize: '8K' } });
    const [request] = generateContent.mock.calls[0] as [{ config: { imageConfig: { imageSize: string } } }];
    expect(request.config.imageConfig.imageSize).toBe('1K');
  });
});

describe('Nano Banana 3 Gemini rates', () => {
  it('prices each tier from Google’s token counts at $30/M', () => {
    expect(GEMINI_IMAGE_RATES[NB3]).toEqual({
      inputUsdPerMillionTokens: 1.5,
      outputUsdPerMillionTokens: 30,
      outputTokensByResolution: { '1K': 1120, '2K': 1680, '4K': 3780, '8K': 11340 },
    });
    expect(geminiResolutionCost(NB3, '1K', 0)).toBeCloseTo(0.0336, 8);
    expect(geminiResolutionCost(NB3, '2K', 0)).toBeCloseTo(0.0504, 8);
    expect(geminiResolutionCost(NB3, '4K', 0)).toBeCloseTo(0.1134, 8);
    expect(geminiResolutionCost(NB3, '8K', 0)).toBeCloseTo(0.3402, 8);
    // A reference adds 560 input tokens at $1.50/M.
    expect(geminiResolutionCost(NB3, '1K', 2)).toBeCloseTo(0.0336 + (2 * 560 * 1.5) / 1_000_000, 8);
  });

  it('shows From and Up to in the picker rail', () => {
    expect(geminiRateLabel(NB3)).toBe('$0.034–0.34 / image');
    const [from, upTo, search] = geminiImageSpecs(findGeminiImageModel(NB3)!);
    expect(from).toMatchObject({ kind: 'text', value: '$0.034/image' });
    expect(upTo).toMatchObject({ kind: 'text', value: '8K' });
    expect(search).toMatchObject({ kind: 'mark', on: true });
  });

  it('is described to agents with 8K, search and 14 references', () => {
    const model = describeModels(['gemini']).find((entry) => entry.modelId === NB3)!;
    expect(model.deprecated).toBeUndefined();
    const image = model.modes.find((mode) => mode.mode === 'image')!;
    expect(image.references).toEqual({ min: 1, max: 14 });
    expect(image.fields.find((field) => field.key === 'imageSize')?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K', '8K']);
    expect(image.fields.some((field) => field.key === 'useGoogleSearch')).toBe(true);
    // 2.1 is not offered 8K.
    const older = describeModels(['gemini']).find((entry) => entry.modelId === 'gemini-nano-banana-2.1')!;
    expect(older.modes[0].fields.find((field) => field.key === 'imageSize')?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K']);
  });
});
