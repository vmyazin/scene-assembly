// tests/providers/seedream-5-5.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CloudJobRequest } from '@/lib/account/contracts';
import { describeModels } from '@/lib/account/model-schema';
import { providerImageSpecs } from '@/lib/models/listbox-specs';
import { atlasGenerateImage } from '@/lib/providers/atlas';
import { DEFAULT_MODELS, defaultModel, findModel, modelsFor, PROVIDER_MODELS, resolveSize, SEEDREAM_55_LIST_USD } from '@/lib/providers/catalog';
import { ATLAS_SEEDREAM_55_EDIT_GIVEBACK_PROMOTION, ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION, withModelSale } from '@/lib/providers/model-promotions';
import { ATLAS_SEEDREAM_55_DIMENSIONS, imageDimensions } from '@/lib/providers/output-size';
import { buildAccountSpendEntry } from '@/lib/spend/account';
import { captureImageResult } from '@/lib/spend/capture';
import { resolveCatalogRate } from '@/lib/spend/resolve';
import { useAppStore } from '@/store/useAppStore';
import { useSpendStore } from '@/store/useSpendStore';

const T2I = 'bytedance/seedream-v5.5/text-to-image';
const EDIT = 'bytedance/seedream-v5.5/edit';
const PRO = 'bytedance/seedream-v5.0-pro/text-to-image';
const PRO_EDIT = 'bytedance/seedream-v5.0-pro/edit';

/**
 * The `size` enum of both 5.5 schemas, read 2026-11-12, plus the eight 3K
 * ("max") pairs read 2026-12-09. Every pair sent must be in it.
 */
const PUBLISHED_SIZES = [
  '2880*2880', '3264*2448', '2448*3264', '3840*2160', '2160*3840', '3504*2336', '2336*3504', '4368*1872',
  '2048*2048', '2368*1776', '1776*2368', '2816*1584', '1584*2816', '2496*1664', '1664*2496', '3136*1344',
  '1536*1536', '1792*1344', '1344*1792', '2048*1152', '1152*2048', '1872*1248', '1248*1872', '2352*1008',
  '1024*1024', '1152*864', '864*1152', '1424*800', '800*1424', '1248*832', '832*1248', '1568*672',
];

const noSleep = async () => {};

async function imageBody(request: Parameters<typeof atlasGenerateImage>[0]) {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: { id: 'pred-1' } }) })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'pred-1', status: 'succeeded', outputs: ['https://cdn.atlas/out.png'] }) });
  vi.stubGlobal('fetch', fetchMock);
  await atlasGenerateImage(request, noSleep);
  return JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
}

const price = (modelId: string, controls: Parameters<typeof resolveCatalogRate>[3]) =>
  resolveCatalogRate(findModel('atlas', modelId), undefined, 1, controls);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Atlas's Giveback window: 2026-12-08 to 2026-12-31 15:59 UTC. */
const { startsAt: GIVEBACK_START, endsAt: GIVEBACK_END } = ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION;

describe('Seedream 5.5 in the catalog', () => {
  it('is the first Seedream in the Atlas image list, with 5.0 Pro and Flash still selectable', () => {
    const seedreams = modelsFor('atlas', 'image').filter((model) => model.id.startsWith('bytedance/seedream-')).map((model) => model.id);
    expect(seedreams.slice(0, 4)).toEqual([T2I, EDIT, PRO, PRO_EDIT]);
    expect(seedreams).toContain('bytedance/seedream-v5.0-flash/text-to-image');
    expect(seedreams).toContain('bytedance/seedream-v5.0-flash/edit');
    expect(findModel('atlas', PRO)?.deprecated).toBeUndefined();
    expect(findModel('atlas', PRO)?.note).toMatch(/fallback/);
    expect(findModel('atlas', T2I)?.note).toMatch(/current Seedream/);
  });

  it('does not change a provider default and is not duplicated on Runware', () => {
    expect(DEFAULT_MODELS.atlas.image).toBe('black-forest-labs/flux-schnell');
    expect(DEFAULT_MODELS.runware.image).toBe('runware:z-image@turbo');
    expect(PROVIDER_MODELS.runware.some((model) => /seedream/i.test(model.id))).toBe(false);
  });

  it('keeps file codes unique so a download says which Seedream made it', () => {
    const codes = PROVIDER_MODELS.atlas.map((model) => model.fileCode);
    expect(new Set(codes).size).toBe(codes.length);
    expect(findModel('atlas', T2I)?.fileCode).toBe('seedream-v5_5');
    expect(findModel('atlas', EDIT)?.fileCode).toBe('seedream-v5_5-edit');
  });

  it('offers 2K first, the vendor default, then 3K, 1.5K and 1K', () => {
    for (const id of [T2I, EDIT]) {
      expect(findModel('atlas', id)?.sizes?.map((size) => size.label)).toEqual(['2K', '3K', '1.5K', '1K']);
    }
    expect(resolveSize('atlas', T2I)?.preset).toBe('2k');
    expect(resolveSize('atlas', EDIT, '4K')?.preset).toBe('2k');
    expect(resolveSize('atlas', EDIT, '1.5K')?.preset).toBe('1.5k');
    expect(resolveSize('atlas', T2I, '3K')?.preset).toBe('3k');
    expect(resolveSize('atlas', EDIT, '3K')?.preset).toBe('3k');
  });

  it('tells an agent the sizes, backgrounds and reference limit', () => {
    const models = describeModels(['atlas']).filter((model) => model.modelId === T2I || model.modelId === EDIT);
    expect(models).toHaveLength(2);
    const edit = models.find((model) => model.modelId === EDIT)!;
    const mode = edit.modes[0];
    expect(mode.references).toEqual({ min: 1, max: 10 });
    expect(mode.fields.find((field) => field.key === 'resolution')).toMatchObject({ options: ['2K', '3K', '1.5K', '1K'].map((value) => ({ label: value, value })), default: '2K' });
    expect(mode.fields.find((field) => field.key === 'background')).toMatchObject({ options: ['auto', 'opaque', 'transparent'].map((value) => ({ label: value, value })), default: 'auto' });
  });
});

describe('Seedream 5.5 sizes', () => {
  it('only names pixel pairs the schema publishes', () => {
    const pairs = Object.values(ATLAS_SEEDREAM_55_DIMENSIONS).flatMap((table) => Object.values(table).map(([w, h]) => `${w}*${h}`));
    expect(pairs).toHaveLength(32);
    expect([...pairs].sort()).toEqual([...PUBLISHED_SIZES].sort());
  });

  it('keeps each tier on its side of the 2.61 MP and 4.63 MP billing lines', () => {
    const megapixels = (tier: string) => Object.values(ATLAS_SEEDREAM_55_DIMENSIONS[tier]).map(([w, h]) => (w * h) / 1e6);
    expect(Object.keys(ATLAS_SEEDREAM_55_DIMENSIONS).sort()).toEqual(['1.5k', '1k', '2k', '3k']);
    expect(Math.min(...megapixels('3k'))).toBeGreaterThan(4.63);
    // "Max" presets: each the largest of its ratio within 8,294,400 pixels.
    expect(Math.max(...Object.values(ATLAS_SEEDREAM_55_DIMENSIONS['3k']).map(([w, h]) => w * h))).toBeLessThanOrEqual(8_294_400);
    expect(Math.max(...megapixels('2k'))).toBeLessThanOrEqual(4.63);
    expect(Math.min(...megapixels('2k'))).toBeGreaterThan(2.61);
    expect(Math.max(...megapixels('1.5k'))).toBeLessThanOrEqual(2.61);
    expect(Math.max(...megapixels('1k'))).toBeLessThanOrEqual(2.61);
  });

  it('labels the pixels of the selected tier, and 2K when none is chosen', () => {
    expect(imageDimensions('atlas', T2I, '16:9', '1K')).toEqual([1424, 800]);
    expect(imageDimensions('atlas', T2I, '16:9', '1.5K')).toEqual([2048, 1152]);
    expect(imageDimensions('atlas', EDIT, '16:9', '2K')).toEqual([2816, 1584]);
    expect(imageDimensions('atlas', T2I, '21:9')).toEqual([3136, 1344]);
    expect(imageDimensions('atlas', T2I, undefined, '4K')).toEqual([2048, 2048]);
    expect(imageDimensions('atlas', T2I, '16:9', '3K')).toEqual([3840, 2160]);
    expect(imageDimensions('atlas', EDIT, '21:9', '3K')).toEqual([4368, 1872]);
    // 5.0 Pro keeps its own single 1.5K table whatever the shared size says.
    expect(imageDimensions('atlas', PRO, '4:3', '2K')).toEqual([1776, 1328]);
  });
});

describe('Seedream 5.5 request body', () => {
  it('sends the vendor default 2K size when no size is chosen, with no fields the schema does not name', async () => {
    const body = await imageBody({ apiKey: 'at-key', model: T2I, prompt: 'a lighthouse' });
    expect(body).toEqual({ model: T2I, prompt: 'a lighthouse', size: '2048*2048' });
  });

  it('sends the chosen tier and shape', async () => {
    expect((await imageBody({ apiKey: 'k', model: T2I, prompt: 'p', aspectRatio: '9:16', resolution: '1K' })).size).toBe('800*1424');
    expect((await imageBody({ apiKey: 'k', model: T2I, prompt: 'p', aspectRatio: '3:2', resolution: '1.5K' })).size).toBe('1872*1248');
    expect((await imageBody({ apiKey: 'k', model: T2I, prompt: 'p', aspectRatio: '21:9', resolution: '2K' })).size).toBe('3136*1344');
  });

  it.each([
    ['1:1', '2880*2880'],
    ['16:9', '3840*2160'],
    ['9:16', '2160*3840'],
    ['4:3', '3264*2448'],
    ['3:4', '2448*3264'],
    ['3:2', '3504*2336'],
    ['2:3', '2336*3504'],
    ['21:9', '4368*1872'],
  ])('sends 3K at %s as %s, on text-to-image and edit', async (aspectRatio, size) => {
    expect(await imageBody({ apiKey: 'k', model: T2I, prompt: 'p', aspectRatio, resolution: '3K' })).toEqual({ model: T2I, prompt: 'p', size });
    const refs = ['https://cdn.atlas/a.png'];
    expect(await imageBody({ apiKey: 'k', model: EDIT, prompt: 'p', aspectRatio, resolution: '3K', images: refs })).toEqual({ model: EDIT, prompt: 'p', size, reference_images: refs });
  });

  it('sends a transparent background as PNG on text-to-image too', async () => {
    const body = await imageBody({ apiKey: 'k', model: T2I, prompt: 'a sticker', resolution: '1K', background: 'transparent' });
    expect(body).toMatchObject({ size: '1024*1024', background: 'transparent', output_format: 'png' });
  });

  it('drops a carried-over reference on text-to-image', async () => {
    const body = await imageBody({ apiKey: 'k', model: T2I, prompt: 'p', images: ['https://cdn.atlas/a.png'] });
    expect(body.reference_images).toBeUndefined();
    expect(body.images).toBeUndefined();
  });

  it('sends edits as reference_images, not the images field 5.0 Pro uses', async () => {
    const refs = ['https://cdn.atlas/a.png', 'https://cdn.atlas/b.png'];
    const body = await imageBody({ apiKey: 'k', model: EDIT, prompt: 'swap the coat', aspectRatio: '4:3', resolution: '1.5K', images: refs });
    expect(body).toEqual({ model: EDIT, prompt: 'swap the coat', size: '1792*1344', reference_images: refs });

    const pro = await imageBody({ apiKey: 'k', model: PRO_EDIT, prompt: 'swap the coat', aspectRatio: '4:3', images: refs });
    expect(pro.images).toEqual(refs);
    expect(pro.reference_images).toBeUndefined();
    expect(pro.size).toBe('1776*1328');
  });
});

describe('Seedream 5.5 rates', () => {
  it('prices the output from the tier that is sent, at list', () => {
    expect(price(T2I, { size: '1K' }).costUsd).toBeCloseTo(0.02, 8);
    expect(price(T2I, { size: '1.5K' }).costUsd).toBeCloseTo(0.02, 8);
    expect(price(T2I, { size: '2K' }).costUsd).toBeCloseTo(0.035, 8);
    expect(price(T2I, { size: '3K' }).costUsd).toBeCloseTo(0.079, 8);
    expect(price(T2I, { size: '3k' }).costUsd).toBeCloseTo(0.079, 8);
    expect(price(T2I, { size: '2K' })).toMatchObject({ confidence: 'estimated', source: 'catalog-rate', quantity: { unit: 'image', value: 1 } });
  });

  it('stores the list price: the SKU table Atlas publishes, which is the calculator’s origin quote', () => {
    const t2i = findModel('atlas', T2I)!.rate!;
    const edit = findModel('atlas', EDIT)!.rate!;
    expect(SEEDREAM_55_LIST_USD).toEqual({ '3k': 0.079, '2k': 0.035, '1.5k': 0.02, '1k': 0.02, inputImage: 0.008 });
    for (const tier of ['3k', '2k', '1.5k', '1k'] as const) {
      expect(t2i.usdByResolution![tier]).toBe(SEEDREAM_55_LIST_USD[tier]);
      expect(edit.usdByResolution![tier]).toBe(SEEDREAM_55_LIST_USD[tier]);
    }
    expect(edit.inputImageUsd).toBe(SEEDREAM_55_LIST_USD.inputImage);
    expect(t2i.inputImageUsd).toBeUndefined();
  });

  it('no longer quotes the old 20% discount in its price or note', () => {
    for (const id of [T2I, EDIT]) {
      const model = findModel('atlas', id)!;
      expect(`${model.price} ${model.note}`).not.toMatch(/0\.016|0\.028|0\.0064|20% under/);
    }
    expect(findModel('atlas', T2I)!.price).toBe('$0.02 / image @ 1K–1.5K · $0.035 @ 2K · $0.079 @ 3K');
    expect(findModel('atlas', EDIT)!.price).toBe('$0.02 / image @ 1K–1.5K · $0.035 @ 2K · $0.079 @ 3K + $0.008 / input image');
  });

  // Atlas calculator `origin_price`, 2026-12-08: 2048² + 1 input 0.043,
  // 2048² + 3 inputs 0.059. The others follow from the same table.
  it.each([
    ['1K', 1, 0.028],
    ['1.5K', 3, 0.044],
    ['2K', 1, 0.043],
    ['2K', 3, 0.059],
    ['2K', 10, 0.115],
    // The page's worked examples for 3K: 2880² with 1 input, 3840×2160 with 10.
    ['3K', 1, 0.087],
    ['3K', 10, 0.159],
  ])('charges every input image on an edit: %s with %s', (size, inputImages, expected) => {
    expect(price(EDIT, { size, inputImages, inputMode: 'image' }).costUsd).toBeCloseTo(expected, 8);
  });

  it('charges the first input, where 5.0 Pro includes it', () => {
    const oneInput55 = price(EDIT, { size: '1.5K', inputImages: 1 }).costUsd!;
    const noInput55 = price(EDIT, { size: '1.5K', inputImages: 0 }).costUsd!;
    expect(oneInput55 - noInput55).toBeCloseTo(0.008, 8);

    const oneInputPro = price(PRO_EDIT, { inputImages: 1 }).costUsd!;
    const twoInputsPro = price(PRO_EDIT, { inputImages: 2 }).costUsd!;
    expect(oneInputPro).toBeCloseTo(0.036, 8);
    expect(twoInputsPro - oneInputPro).toBeCloseTo(0.003, 8);
    expect(findModel('atlas', PRO_EDIT)?.rate).toEqual({ usd: 0.036, per: 'image', extraInputImageUsd: 0.003 });
    expect(findModel('atlas', EDIT)?.rate?.extraInputImageUsd).toBeUndefined();
  });

  it('stays unknown without a size or a reference count, never the cheapest tier', () => {
    expect(price(T2I, {})).toMatchObject({ costUsd: null, confidence: 'unknown' });
    expect(price(T2I, { size: '4K' })).toMatchObject({ costUsd: null, confidence: 'unknown' });
    expect(price(EDIT, { size: '2K' })).toMatchObject({ costUsd: null, confidence: 'unknown', note: expect.stringContaining('reference count') });
  });

  it('starts the picker row at the cheapest run that can exist', () => {
    const textOf = (cell: ReturnType<typeof providerImageSpecs>[number]) => (cell.kind === 'text' ? cell.value : cell.kind === 'mark' ? cell.on : null);
    expect(providerImageSpecs(findModel('atlas', T2I)!).map(textOf)).toEqual(['$0.02/img', '—', false]);
    // An edit cannot run without one billed input: 0.02 + 0.008.
    expect(providerImageSpecs(findModel('atlas', EDIT)!).map(textOf)).toEqual(['$0.028/img', '10', true]);
    // During Atlas's Giveback: 0.014, and 0.014 + 0.0056.
    expect(providerImageSpecs(withModelSale(findModel('atlas', T2I)!, GIVEBACK_START)).map(textOf)).toEqual(['$0.014/img', '—', false]);
    expect(providerImageSpecs(withModelSale(findModel('atlas', EDIT)!, GIVEBACK_START)).map(textOf)).toEqual(['$0.0196/img', '10', true]);
    expect(providerImageSpecs(findModel('atlas', PRO_EDIT)!).map(textOf)).toEqual(['$0.036/img', '10', true]);
  });
});

describe('Seedream 5.5 in the ledgers', () => {
  const request = (patch: Partial<CloudJobRequest>): CloudJobRequest => ({
    provider: 'atlas', modelId: T2I, mediaType: 'image', inputMode: 'text', prompt: 'p', values: {}, referenceIds: [], ...patch,
  });
  // `at: 1` is 1970, long before any sale: these price at list.
  const account = (patch: Partial<CloudJobRequest>, at = 1, pricedAt?: number) =>
    buildAccountSpendEntry({ jobId: 'job', at, ...(pricedAt === undefined ? {} : { pricedAt }), result: { sources: [{}] }, request: request(patch) });

  beforeEach(() => useSpendStore.setState({ entries: [] }));

  it('prices a background job with no size at the 2K the adapter sends', () => {
    expect(account({})?.costUsd).toBeCloseTo(0.035, 8);
    expect(account({ values: { resolution: '1K' } })?.costUsd).toBeCloseTo(0.02, 8);
    expect(account({ values: { resolution: '3K' } })?.costUsd).toBeCloseTo(0.079, 8);
    expect(account({ modelId: EDIT, inputMode: 'image', referenceIds: ['a', 'b'], values: { resolution: '3K' } })?.costUsd).toBeCloseTo(0.079 + 2 * 0.008, 8);
  });

  it('files a browser 3K run at list outside the sale and at the sale price inside it', () => {
    vi.spyOn(Date, 'now').mockReturnValue(GIVEBACK_END);
    captureImageResult({ engine: 'atlas', modelId: T2I, prompt: 'p', inputImages: 0, resolution: '3K' });
    expect(useSpendStore.getState().entries.at(-1)?.costUsd).toBeCloseTo(0.079, 8);
    vi.spyOn(Date, 'now').mockReturnValue(GIVEBACK_END - 1);
    captureImageResult({ engine: 'atlas', modelId: EDIT, prompt: 'p', inputImages: 1, resolution: '3K' });
    const costs = useSpendStore.getState().entries.map((entry) => entry.costUsd);
    expect(costs).toHaveLength(2);
    expect(costs.some((cost) => Math.abs((cost ?? 0) - (0.0553 + 0.0056)) < 1e-8)).toBe(true);
  });

  it('prices a background edit from its size and every reference', () => {
    const entry = account({ modelId: EDIT, inputMode: 'image', referenceIds: ['a', 'b', 'c'], values: { resolution: '1.5K' } });
    expect(entry?.costUsd).toBeCloseTo(0.044, 8);
    expect(entry?.confidence).toBe('estimated');
    expect(account({ modelId: EDIT, inputMode: 'image', referenceIds: ['a'] })?.costUsd).toBeCloseTo(0.043, 8);
  });

  it('prices a background edit submitted during the Giveback at the sale rate, even when it finishes after', () => {
    const edit = { modelId: EDIT, inputMode: 'image' as const, referenceIds: ['a', 'b', 'c'] };
    // The calculator, 2026-12-08: 2048² with 3 references is $0.0413 (origin $0.059).
    expect(account(edit, GIVEBACK_END + 60_000, GIVEBACK_END - 1)?.costUsd).toBeCloseTo(0.0413, 8);
    expect(account(edit, GIVEBACK_END + 60_000, GIVEBACK_END)?.costUsd).toBeCloseTo(0.059, 8);
    expect(account(edit, GIVEBACK_END + 60_000)?.costUsd).toBeCloseTo(0.059, 8);
    expect(account({}, GIVEBACK_START)?.costUsd).toBeCloseTo(0.0245, 8);
  });

  it('files a browser edit from the size on screen and every reference, at list outside the sale', () => {
    vi.spyOn(Date, 'now').mockReturnValue(GIVEBACK_END);
    captureImageResult({ engine: 'atlas', modelId: EDIT, prompt: 'p', inputImages: 2, resolution: '2K' });
    captureImageResult({ engine: 'atlas', modelId: T2I, prompt: 'p', inputImages: 0, resolution: '1.5K' });
    const [first, second] = [...useSpendStore.getState().entries].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0));
    expect(first.costUsd).toBeCloseTo(0.035 + 2 * 0.008, 8);
    expect(second.costUsd).toBeCloseTo(0.02, 8);
  });

  it('files a browser run during the Giveback at the sale price, input images included', () => {
    vi.spyOn(Date, 'now').mockReturnValue(GIVEBACK_END - 1);
    captureImageResult({ engine: 'atlas', modelId: EDIT, prompt: 'p', inputImages: 1, resolution: '2K' });
    captureImageResult({ engine: 'atlas', modelId: T2I, prompt: 'p', inputImages: 0, resolution: '1K' });
    const [first, second] = [...useSpendStore.getState().entries].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0));
    // The calculator, 2026-12-08: 2048² with 1 reference is $0.0301 (origin $0.043).
    expect(first.costUsd).toBeCloseTo(0.0301, 8);
    expect(second.costUsd).toBeCloseTo(0.014, 8);
  });
});

describe('Seedream 5.5 in Atlas’s Giveback', () => {
  const cost = (modelId: string, at: number, size: string, inputImages: number) =>
    resolveCatalogRate(withModelSale(findModel('atlas', modelId), at), undefined, 1, { size, inputImages, inputMode: inputImages ? 'image' : 'text' }).costUsd;

  it('runs from the first day it was read to 23:59 on Dec 31 in UTC+8', () => {
    for (const promotion of [ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION, ATLAS_SEEDREAM_55_EDIT_GIVEBACK_PROMOTION]) {
      expect(new Date(promotion.startsAt).toISOString()).toBe('2026-12-08T00:00:00.000Z');
      expect(new Date(promotion.endsAt).toISOString()).toBe('2026-12-31T15:59:00.000Z');
    }
    expect(ATLAS_SEEDREAM_55_GIVEBACK_PROMOTION.modelIds).toEqual([T2I]);
    expect(ATLAS_SEEDREAM_55_EDIT_GIVEBACK_PROMOTION.modelIds).toEqual([EDIT]);
  });

  it.each([
    ['1K', 0.02, 0.014],
    ['1.5K', 0.02, 0.014],
    ['2K', 0.035, 0.0245],
    ['3K', 0.079, 0.0553],
  ])('prices text-to-image at %s: list before and after, 30%% off inside', (size, list, sale) => {
    expect(cost(T2I, GIVEBACK_START - 1, size, 0)).toBeCloseTo(list, 8);
    expect(cost(T2I, GIVEBACK_START, size, 0)).toBeCloseTo(sale, 8);
    expect(cost(T2I, GIVEBACK_END - 1, size, 0)).toBeCloseTo(sale, 8);
    expect(cost(T2I, GIVEBACK_END, size, 0)).toBeCloseTo(list, 8);
  });

  // The calculator, 2026-12-08, 2048²: 1 reference $0.0301 on $0.043, 3
  // references $0.0413 on $0.059. The sale copy replaces the rate wholesale,
  // so it must carry its own input-image price: none would drop them, and the
  // list $0.008 would overprice them.
  it.each([
    ['2K', 1, 0.043, 0.0301],
    ['2K', 3, 0.059, 0.0413],
    ['1K', 1, 0.028, 0.0196],
    ['1.5K', 10, 0.1, 0.07],
    ['3K', 1, 0.087, 0.0609],
    ['3K', 10, 0.159, 0.1113],
  ])('prices an edit at %s with %s input images on sale, every input included', (size, inputImages, list, sale) => {
    expect(cost(EDIT, GIVEBACK_START - 1, size, inputImages)).toBeCloseTo(list, 8);
    expect(cost(EDIT, GIVEBACK_START, size, inputImages)).toBeCloseTo(sale, 8);
    expect(cost(EDIT, GIVEBACK_END - 1, size, inputImages)).toBeCloseTo(sale, 8);
    expect(cost(EDIT, GIVEBACK_END, size, inputImages)).toBeCloseTo(list, 8);
  });

  it('carries the sale input-image price on the edit only, and shows the sale in price and note', () => {
    const edit = withModelSale(findModel('atlas', EDIT)!, GIVEBACK_START);
    const t2i = withModelSale(findModel('atlas', T2I)!, GIVEBACK_START);
    expect(edit.rate).toEqual({ usdByResolution: { '3k': 0.0553, '2k': 0.0245, '1.5k': 0.014, '1k': 0.014 }, per: 'image', inputImageUsd: 0.0056 });
    expect(t2i.rate).toEqual({ usdByResolution: { '3k': 0.0553, '2k': 0.0245, '1.5k': 0.014, '1k': 0.014 }, per: 'image' });
    expect(edit.price).toBe('$0.014 / image @ 1K–1.5K · $0.0245 @ 2K · $0.0553 @ 3K + $0.0056 / input image');
    expect(t2i.price).toBe('$0.014 / image @ 1K–1.5K · $0.0245 @ 2K · $0.0553 @ 3K');
    expect(t2i.note).toMatch(/\$0\.0553 at 3K/);
    expect(edit.note).toMatch(/Giveback, 30% off through Dec 31/);
    expect(withModelSale(findModel('atlas', EDIT)!, GIVEBACK_END).note).not.toMatch(/Giveback/);
    // The sale is 70% of list, as the calculator's `discount: "70"` says.
    for (const tier of ['3k', '2k', '1.5k', '1k'] as const) {
      expect(edit.rate!.usdByResolution![tier]).toBeCloseTo(SEEDREAM_55_LIST_USD[tier] * 0.7, 8);
    }
    expect(edit.rate!.inputImageUsd).toBeCloseTo(SEEDREAM_55_LIST_USD.inputImage * 0.7, 8);
  });
});

/**
 * No saved selection is moved to 5.5. Atlas's default image model has always
 * been FLUX schnell, so a stored 5.0 Pro id can only be a choice somebody made,
 * and it has to keep working as the fallback.
 */
describe('a saved Seedream 5.0 Pro selection', () => {
  const STORAGE_KEY = 'scene-assembly-store';

  beforeEach(() => {
    localStorage.clear();
    useAppStore.setState(useAppStore.getInitialState(), true);
  });

  it.each([PRO, PRO_EDIT, 'bytedance/seedream-v5.0-flash/text-to-image'])('survives rehydration: %s', async (modelId) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { atlasImageModel: modelId, engine: 'atlas' }, version: 4 }));
    await useAppStore.persist.rehydrate();
    expect(useAppStore.getState().atlasImageModel).toBe(modelId);
  });

  it('survives rehydration from an older blob that still runs migrate', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { atlasImageModel: PRO, engine: 'atlas' }, version: 1 }));
    await useAppStore.persist.rehydrate();
    expect(useAppStore.getState().atlasImageModel).toBe(PRO);
  });

  it('leaves the store version alone, because nothing is migrated', () => {
    expect(useAppStore.persist.getOptions().version).toBe(4);
  });

  it('does not make 5.5 anyone’s model without a choice', () => {
    // The store's default is whatever Atlas's default was when it was created:
    // FLUX.1 [schnell] before 2026-12-30T08:00Z, Z-Image Turbo after. Never Seedream.
    expect(useAppStore.getInitialState().atlasImageModel).toBe(defaultModel('atlas', 'image'));
    expect(useAppStore.getInitialState().atlasImageModel).not.toMatch(/seedream/);
  });
});
