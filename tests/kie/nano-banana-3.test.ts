// Nano Banana 3 on Kie: catalog, createTask body through a stubbed fetch, and
// the published credits. Nothing reaches Kie.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKieTask } from '@/lib/kie/client';
import { KIE_MODELS, defaultKieValues, resolveKieVariant, validateKieInput } from '@/lib/kie/catalog';
import { KIE_IMAGE_CREDITS, KIE_USD_PER_CREDIT, kieImageListUsd } from '@/lib/spend/rates';
import { kieImageSpecs } from '@/lib/models/listbox-specs';
import { describeModels } from '@/lib/account/model-schema';
import { modelFileCode } from '@/lib/download-name';
import { useAppStore } from '@/store/useAppStore';

const NB3 = 'nano-banana-3';
const model = KIE_MODELS.find((entry) => entry.id === NB3)!;

afterEach(() => vi.unstubAllGlobals());

async function body(inputMode: 'text' | 'image', uploadUrls: string[], values: Record<string, string>) {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ code: 200, data: { taskId: 'task_nb3' } }), { status: 200 })
  );
  vi.stubGlobal('fetch', fetchMock);
  await expect(
    createKieTask({ apiKey: 'kie_key', variant: resolveKieVariant(NB3, inputMode), prompt: 'A paper banana', uploadUrls, values })
  ).resolves.toEqual({ taskId: 'task_nb3', protocol: 'market' });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe('https://api.kie.ai/api/v1/jobs/createTask');
  return JSON.parse(String(init.body)) as { model: string; input: Record<string, unknown> };
}

describe('Nano Banana 3 in the Kie catalog', () => {
  it('is one market model for text and image, with up to 14 image_input', () => {
    expect(model).toMatchObject({ label: 'Nano Banana 3', fileCode: 'nano-banana-3', provider: 'Google', mediaType: 'image' });
    expect(model.variants.map((variant) => [variant.modelId, variant.inputMode, variant.protocol])).toEqual([
      ['nano-banana-3', 'text', 'market'],
      ['nano-banana-3', 'image', 'market'],
    ]);
    expect(resolveKieVariant(NB3, 'image')).toMatchObject({ imageInputKey: 'image_input', imageInputMultiple: true, maxInputImages: 14 });
    expect(modelFileCode('kie', NB3)).toBe('nano-banana-3');
    // Not the separate layer-decomposition model.
    expect(KIE_MODELS.some((entry) => entry.id.includes('layer-decomposition'))).toBe(false);
  });

  it('comes after Kie’s existing Nano Banana rows and leaves the default alone', () => {
    const ids = KIE_MODELS.map((entry) => entry.id);
    expect(ids.indexOf(NB3)).toBe(ids.indexOf('nano-banana-2') + 1);
    expect(useAppStore.getState().kieImageModel).toBe('nano-banana-pro');
  });

  it('lists the documented aspect, 1K–8K and background enums, and no seed', () => {
    const fields = resolveKieVariant(NB3, 'text').fields;
    expect(fields.map((field) => field.key)).toEqual(['aspect_ratio', 'resolution', 'background']);
    expect(fields[0].options?.map((option) => option.value)).toEqual(['auto', '1:1', '2:3', '3:2', '1:4', '4:1', '3:4', '4:3', '4:5', '5:4', '1:8', '8:1', '9:16', '16:9', '21:9']);
    expect(fields[1].options?.map((option) => option.value)).toEqual(['1K', '2K', '4K', '8K']);
    expect(fields[2].options?.map((option) => option.value)).toEqual(['auto', 'transparent', 'opaque']);
    expect(defaultKieValues(resolveKieVariant(NB3, 'text'))).toEqual({ aspect_ratio: 'auto', resolution: '1K', background: 'auto' });
  });

  it('keeps 8K off the older Kie Nano Banana rows', () => {
    for (const id of ['nano-banana-pro', 'nano-banana-2']) {
      expect(resolveKieVariant(id, 'text').fields.find((field) => field.key === 'resolution')?.options?.map((option) => option.value)).not.toContain('8K');
    }
  });

  it('shows 8K and 14 references in the picker rail', () => {
    const [tier, , refs] = kieImageSpecs(model, 'text');
    expect(tier).toMatchObject({ kind: 'text', value: '8K' });
    expect(refs).toMatchObject({ kind: 'text', value: '14' });
  });

  it('is described to agents with 8K and 1–14 references', () => {
    const described = describeModels(['kie']).find((entry) => entry.modelId === NB3)!;
    expect(described.modes.map((mode) => mode.mode)).toEqual(['text', 'image']);
    expect(described.modes[1].references).toEqual({ min: 1, max: 14 });
    expect(described.modes[0].fields.some((field) => field.key === 'seed')).toBe(false);
  });
});

describe('Nano Banana 3 createTask body', () => {
  it('sends only the prompt and the controls for text-to-image, at 8K', async () => {
    const sent = await body('text', [], { aspect_ratio: '16:9', resolution: '8K', background: 'transparent' });
    expect(sent).toEqual({
      model: 'nano-banana-3',
      input: { prompt: 'A paper banana', aspect_ratio: '16:9', resolution: '8K', background: 'transparent' },
    });
    expect(JSON.stringify(sent)).not.toMatch(/seed|nsfw_checker|output_format/);
  });

  it('adds image_input for image-to-image, and refuses a 15th reference', async () => {
    const refs = Array.from({ length: 14 }, (_, index) => `https://tempfile.redpandaai.co/files/${index}.png`);
    const sent = await body('image', refs, { resolution: '2K' });
    expect(sent.model).toBe('nano-banana-3');
    expect(sent.input).toEqual({ prompt: 'A paper banana', image_input: refs, resolution: '2K' });
    expect(validateKieInput(resolveKieVariant(NB3, 'image'), { prompt: 'x', uploadUrls: [...refs, 'https://x.test/15.png'] })).toMatch(/up to 14/);
  });

  it('refuses a resolution the model does not publish before calling Kie', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      createKieTask({ apiKey: 'kie_key', variant: resolveKieVariant('nano-banana-2', 'text'), prompt: 'x', uploadUrls: [], values: { resolution: '8K' } })
    ).rejects.toThrow(/resolution/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Nano Banana 3 Kie price', () => {
  it('is 4 / 6 / 9 / 18 credits, $0.02 to $0.09', () => {
    expect(KIE_IMAGE_CREDITS[NB3]).toEqual({ '1K': 4, '2K': 6, '4K': 9, '8K': 18 });
    expect(KIE_USD_PER_CREDIT).toBe(0.005);
    expect(kieImageListUsd(NB3, '1K')).toBeCloseTo(0.02, 10);
    expect(kieImageListUsd(NB3, '2K')).toBeCloseTo(0.03, 10);
    expect(kieImageListUsd(NB3, '4K')).toBeCloseTo(0.045, 10);
    expect(kieImageListUsd(NB3, '8K')).toBeCloseTo(0.09, 10);
    expect(kieImageListUsd(NB3, undefined)).toBeCloseTo(0.02, 10);
    expect(kieImageListUsd('nano-banana-2', '1K')).toBeNull();
  });
});
