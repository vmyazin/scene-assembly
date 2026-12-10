// tests/providers/runware-first-frame.test.ts
/**
 * Shot chaining tier 2 on the wire: a first frame beside the character
 * references, only on a Model whose catalog entry `combinesWithFrames`.
 * Mocked fetch; no request leaves the test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/providers/video/route';
import { runwareCreateVideo } from '@/lib/providers/runware';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const FRAME = 'data:image/png;base64,RlJBTUU=';

function post(body: unknown) {
  return POST(new Request('http://localhost/api/providers/video', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as never);
}

function mockFetch() {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ taskUUID: 'task-1' }] }) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const sentTask = (fetchMock: ReturnType<typeof vi.fn>) => JSON.parse(fetchMock.mock.calls[0][1].body as string)[0] as { inputs: Record<string, unknown> };

afterEach(() => vi.unstubAllGlobals());

describe('runwareCreateVideo with a first frame', () => {
  it('sends the frame as frameImages beside referenceImages', async () => {
    const fetchMock = mockFetch();
    await runwareCreateVideo({ apiKey: 'k', model: 'klingai:kling-video@4.0-flash', prompt: 'p', images: [PNG, PNG], firstFrame: FRAME, inputMode: 'reference', inputField: 'referenceImages' });
    expect(sentTask(fetchMock).inputs).toEqual({ referenceImages: [PNG, PNG], frameImages: [FRAME] });
  });

  it('refuses a first frame without references', async () => {
    mockFetch();
    await expect(runwareCreateVideo({ apiKey: 'k', model: 'klingai:kling-video@4.0-flash', prompt: 'p', images: [PNG], firstFrame: FRAME, inputMode: 'image', inputField: 'frameImages' })).rejects.toThrow(/beside character references/);
  });
});

describe('the browser video route', () => {
  const base = { operation: 'create', provider: 'runware', apiKey: 'k', prompt: 'Mara turns.', inputMode: 'reference', images: [PNG, PNG] };

  it('passes a first frame through for Kling VIDEO 4.0 Flash', async () => {
    const fetchMock = mockFetch();
    const response = await post({ ...base, model: 'klingai:kling-video@4.0-flash', firstFrame: FRAME });
    expect(response.status).toBe(200);
    expect(sentTask(fetchMock).inputs).toMatchObject({ referenceImages: [PNG, PNG], frameImages: [FRAME] });
  });

  it('refuses one on a Model whose page says the two cannot be combined', async () => {
    const fetchMock = mockFetch();
    const response = await post({ ...base, model: 'alibaba:wan@3.0', firstFrame: FRAME });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/cannot open on a frame/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts the frame against the Model\'s image budget', async () => {
    mockFetch();
    const response = await post({ ...base, model: 'klingai:kling-video@4.0-flash', images: Array.from({ length: 10 }, () => PNG), firstFrame: FRAME });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/at most 10 images, the first frame included/);
  });
});
