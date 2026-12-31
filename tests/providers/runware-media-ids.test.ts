// tests/providers/runware-media-ids.test.ts
/**
 * Character views sent as Runware media ids through the studio's own route
 * (lib/characters/provider-media.ts): a Model whose page documents a UUID in
 * `inputs.referenceImages` takes one, every other Model still takes only data
 * URIs, a stale-id refusal keeps the field Runware blamed, and `discard`
 * deletes cached copies. Runware is a mocked fetch.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/providers/video/route';
import { PROVIDER_MODELS } from '@/lib/providers/catalog';

const UUID = '00000000-0000-4000-8000-000000000001';
const DATA = 'data:image/webp;base64,AAAA';

function post(body: unknown) {
  return POST(new Request('http://localhost/api/providers/video', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as never);
}
function mockFetch(payload: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => payload });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const sent = (fetchMock: ReturnType<typeof vi.fn>, call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body as string) as Record<string, unknown>[];

afterEach(() => vi.unstubAllGlobals());

describe('media ids in the catalog', () => {
  it('are declared only on Runware reference inputs, each with its page cited in the catalog', () => {
    const declared = Object.entries(PROVIDER_MODELS).flatMap(([provider, models]) =>
      models.flatMap((model) => Object.entries(model.videoInputs ?? {}).filter(([, input]) => input?.mediaIds).map(([mode]) => `${provider}/${model.id}/${mode}`)));
    expect(declared.sort()).toEqual([
      'runware/alibaba:wan@3.0/reference',
      'runware/bfl:flux@3.1-video/reference',
      'runware/bytedance:seedance@2.5-flash/reference',
      'runware/bytedance:seedance@2.5/reference',
      'runware/bytedance:seedance@2.6-flash/reference',
      'runware/bytedance:seedance@2.6/reference',
      'runware/heygen:video@1.0/reference',
      'runware/klingai:kling-video@4.0-flash/reference',
      'runware/pixverse:pixverse@7/reference',
      'runware/vidu:q4@preview/reference',
    ]);
  });
});

describe('the video route', () => {
  it('sends a character view by id, ahead of an inline image, to a Model that takes ids', async () => {
    const fetchMock = mockFetch({ data: [] });
    const response = await post({ provider: 'runware', apiKey: 'k', model: 'alibaba:wan@3.0', prompt: 'Mara walks', inputMode: 'reference', images: [UUID, DATA] });
    expect(response.status).toBe(200);
    expect((sent(fetchMock)[0].inputs as { referenceImages: string[] }).referenceImages).toEqual([UUID, DATA]);
  });

  it('drops an id sent to a Model whose page does not document one', async () => {
    const fetchMock = mockFetch({ data: [] });
    // Outside reference mode an id is not an image; the run is refused before Runware is called.
    await post({ provider: 'runware', apiKey: 'k', model: 'alibaba:wan@3.0', prompt: 'Mara walks', inputMode: 'image', images: [UUID] });
    expect(fetchMock).not.toHaveBeenCalled();
    const atlas = await post({ provider: 'atlas', apiKey: 'k', model: 'bytedance/seedance-2.5/reference-to-video', prompt: 'Mara walks', inputMode: 'reference', images: [UUID] });
    expect(atlas.status).toBe(400);
    expect(await atlas.json()).toMatchObject({ error: 'At least one image is required' });
  });

  it('passes on the field Runware blamed, so the studio can tell a stale id', async () => {
    mockFetch({ errors: [{ code: 'invalidMediaUUID', message: 'Invalid media UUID.', parameter: 'inputs.referenceImages' }] }, 400);
    const response = await post({ provider: 'runware', apiKey: 'k', model: 'alibaba:wan@3.0', prompt: 'Mara walks', inputMode: 'reference', images: [UUID] });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false, error: 'Invalid media UUID.', parameter: 'inputs.referenceImages' });
  });

  it('deletes cached copies on discard, and refuses anything that is not an id', async () => {
    const fetchMock = mockFetch({ data: [{ mediaUUID: UUID }] });
    expect((await post({ operation: 'discard', provider: 'runware', apiKey: 'k', media: [UUID] })).status).toBe(200);
    expect(sent(fetchMock)[0]).toMatchObject({ taskType: 'mediaStorage', operation: 'delete', media: UUID });
    expect((await post({ operation: 'discard', provider: 'runware', apiKey: 'k', media: ['https://example.test/x.png'] })).status).toBe(400);
  });
});
