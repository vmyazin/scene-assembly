// tests/generation-interface.test.tsx
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GenerationInterface from '../components/GenerationInterface';
import { cancelFalJob, runFalImage } from '../lib/fal/browser';
import { falPublishedCost } from '../lib/spend/rates';
import { DEFAULT_GEMINI_IMAGE_MODEL } from '../lib/engines/gemini-catalog';
import { useAppStore } from '../store/useAppStore';
import { useDraftStore } from '../store/useDraftStore';
import { useMasterPromptStore } from '../store/useMasterPromptStore';
import { FEATURES, type Feature } from '../types';

vi.mock('@/lib/fal/browser', () => ({
  cancelFalJob: vi.fn(),
  estimateFalJobCost: vi.fn().mockResolvedValue({ costUsd: null }),
  runFalImage: vi.fn(),
}));

// Filename derivation is covered by tests/micro-ai; these tests assert that
// generation and download touch no network beyond the media URL itself.
vi.mock('@/lib/micro-ai/browser', () => ({
  requestPromptSlug: vi.fn().mockResolvedValue(null),
  requestExamplePrompt: vi.fn().mockResolvedValue('An unused example prompt'),
}));

// Archiving a result is covered in tests/gallery; here it must not add network
// traffic to assertions about what generation itself fetches.
vi.mock('@/lib/gallery/capture', async (importOriginal) => ({
  // blobFromDataUrl is a pure local decoder with no network of its own, and the
  // download path depends on it, so it keeps its real implementation.
  blobFromDataUrl: (await importOriginal<typeof import('@/lib/gallery/capture')>()).blobFromDataUrl,
  resultBlob: vi.fn().mockResolvedValue(new Blob(['png'], { type: 'image/png' })),
}));

vi.mock('@/components/KieGenerationWorkspace', () => ({
  default: ({ engineField }: { engineField?: ReactNode }) => (
    <div data-testid="kie-workspace">
      <h2>Kie page title</h2>
      {engineField}
    </div>
  ),
}));

const textToImage = FEATURES.find((feature) => feature.id === 'text-to-image')!;
const searchGrounding = FEATURES.find((feature) => feature.id === 'search-grounding')!;
const multiImageCompose = FEATURES.find((feature) => feature.id === 'multi-image-compose')!;
const socialThumbnail = FEATURES.find((feature) => feature.id === 'social-media-thumbnail')!;
const mockedRunFalImage = vi.mocked(runFalImage);
const mockedCancelFalJob = vi.mocked(cancelFalJob);

function renderInterface(
  feature: Feature = textToImage,
  options: {
    apiKey?: string;
    onBack?: () => void;
    onOpenConnections?: () => void;
  } = {}
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <GenerationInterface
        feature={feature}
        // A key by default: a Gemini press with no key now stops before the
        // request (H1), so tests of the generation path need one to reach it.
        apiKey={options.apiKey ?? 'test-gemini-key'}
        onBack={options.onBack ?? (() => undefined)}
        onOpenConnections={options.onOpenConnections ?? (() => undefined)}
      />
    </QueryClientProvider>
  );
}

/** The rail's Engine field opens a menu of engines; pick one from it. */
function chooseEngine(name: string | RegExp) {
  if (!screen.queryByRole('group', { name: 'Provider' })) {
    fireEvent.click(screen.getByRole('button', { name: /^Provider:/ }));
  }
  fireEvent.click(within(screen.getByRole('group', { name: 'Provider' })).getByRole('button', { name }));
}

/** Shape, Size and the rest fold into chips under the prompt; open one to reach its control. */
function openChip(name: RegExp) {
  const chip = screen.getByRole('button', { name });
  if (chip.getAttribute('aria-expanded') !== 'true') fireEvent.click(chip);
}

/** The Shape chip's menu: one row per ratio, named by its full label. */
function shapeMenu() {
  openChip(/^Shape/);
  return screen.getByRole('group', { name: 'Aspect ratio' });
}
function shapeChoices() {
  return within(shapeMenu()).getAllByRole('button').map((row) => row.getAttribute('aria-label') ?? '');
}
function selectedShape() {
  return within(shapeMenu()).getByRole('button', { pressed: true }).getAttribute('aria-label');
}
function pickShape(ratio: string) {
  fireEvent.click(within(shapeMenu()).getByRole('button', { name: new RegExp(`^≈?${ratio}( |$)`) }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const SOCIAL_THUMBNAIL_PROMPT = (prompt: string) => `Create a VIRAL YouTube/Social Media thumbnail with these elements:
- DRAMATIC, eye-catching scene with shocked/surprised facial expression
- BIG, BOLD text overlays with key phrases (use vibrant colors like yellow, red, white)
- Arrows, circles, or highlighting elements pointing to important parts
- High contrast and saturated colors for maximum impact
- Professional editing style that screams "CLICK ME!"
- Energy and urgency in the composition

Reference image:
- Image 1 is the main subject. Keep their face and identity recognizable; expression, pose and lighting may change to fit the thumbnail.

User's custom requirements: ${prompt}

Style: Photorealistic, professional thumbnail editing, viral content aesthetics`;

const STYLE_TRANSFER_PROMPT = 'Apply the artistic style and aesthetic from the first image to the content and composition of the second image. Preserve the subject matter of the second image while adopting the color palette, brushstrokes, texture, and artistic techniques of the first image.';

describe('GenerationInterface engine selection', () => {
  beforeEach(() => {
    useDraftStore.getState().reset();
    useAppStore.setState({
      engine: 'kie',
      geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL,
      apiKey: 'gemini_test_key',
      cfAccountId: 'cf_account',
      cfToken: 'cf_token',
      kieApiKey: 'kie_test_key',
    });
  });

  it('keeps Gemini and Cloudflare selectable while the Kie workspace is active', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <GenerationInterface
          feature={textToImage}
          apiKey="gemini_test_key"
          onBack={() => undefined}
          onOpenConnections={() => undefined}
        />
      </QueryClientProvider>
    );

    expect(screen.getByTestId('kie-workspace')).toBeTruthy();
    // Kie's rail carries the same engine menu as every other image engine.
    fireEvent.click(screen.getByRole('button', { name: /^Provider:\s*Kie\.ai$/ }));
    expect(screen.getByRole('button', { name: /Cloudflare/i })).toBeTruthy();

    chooseEngine('Google Gemini');

    expect(useAppStore.getState().engine).toBe('gemini');
    expect(screen.queryByTestId('kie-workspace')).toBeNull();
    expect(screen.getByRole('region', { name: 'Provider and model' })).toBeTruthy();
  });

  it('lists every engine in the rail’s Engine menu, outside any heading', () => {
    useAppStore.setState({ engine: 'gemini' });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <GenerationInterface
          feature={textToImage}
          apiKey="gemini_test_key"
          onBack={() => undefined}
          onOpenConnections={() => undefined}
        />
      </QueryClientProvider>
    );

    const rail = screen.getByRole('region', { name: 'Provider and model' });
    expect(rail.className).toContain('glass-card');
    // The field names the engine it is set to; the rail says how many there are.
    expect(within(rail).getByText(/^\d+ providers · \d+ free$/)).toBeTruthy();
    fireEvent.click(within(rail).getByRole('button', { name: /^Provider:\s*Google Gemini$/ }));
    const picker = screen.getByRole('group', { name: 'Provider' });

    expect(
      within(picker).getByRole('button', { name: 'Google Gemini' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(picker).getByRole('button', { name: /Cloudflare/i })
    ).toBeTruthy();
    expect(within(picker).queryByRole('heading')).toBeNull();
  });

  it('places the engine picker below the Kie page title', () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <GenerationInterface
          feature={textToImage}
          apiKey="gemini_test_key"
          onBack={() => undefined}
          onOpenConnections={() => undefined}
        />
      </QueryClientProvider>
    );

    const title = screen.getByRole('heading', { name: 'Kie page title' });
    const picker = screen.getByRole('button', { name: /^Provider:/ });

    expect(title.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it('places the engine picker below non-Kie page titles', () => {
    useAppStore.setState({ engine: 'gemini' });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <GenerationInterface
          feature={textToImage}
          apiKey="gemini_test_key"
          onBack={() => undefined}
          onOpenConnections={() => undefined}
        />
      </QueryClientProvider>
    );

    const title = screen.getByRole('heading', { name: /Text to Image Generation/ });
    const picker = screen.getByRole('region', { name: 'Provider and model' });

    expect(title.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it('offers the shared stored-image picker for image-reference features', () => {
    useAppStore.setState({ engine: 'gemini' });

    renderInterface(multiImageCompose);

    expect(screen.getByRole('button', { name: 'From library' })).toBeInTheDocument();
  });

  it('takes up to four thumbnail references and says the first is the subject', () => {
    useAppStore.setState({ engine: 'gemini' });
    renderInterface(socialThumbnail);

    expect(screen.getByText('Drop or click to upload (max 4)')).toBeInTheDocument();
    expect(screen.getByText(/The first image is the subject/)).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toHaveProperty('multiple', true);
  });

  it('holds the tray to the active model’s reference cap', async () => {
    // Qwen-Image-Edit-Plus takes three; Runware drops anything past its cap unannounced.
    useAppStore.setState({ engine: 'runware', runwareApiKey: 'rw_test_key', runwareImageModel: 'runware:108@22' });
    renderInterface(socialThumbnail);

    expect(screen.getByText('Drop or click to upload (max 3)')).toBeInTheDocument();
    const files = Array.from({ length: 4 }, (_, index) =>
      new File([`ref-${index}`], `ref-${index}.png`, { type: 'image/png' })
    );
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });

    await waitFor(() =>
      expect(screen.getByText('This model accepts up to 3 reference images.')).toBeInTheDocument()
    );
    expect(useDraftStore.getState().references).toHaveLength(0);
  });

  it('starts the image-generation prompt at two rows with the shared expansion cap', () => {
    useAppStore.setState({ engine: 'gemini' });
    renderInterface(textToImage);
    const prompt = screen.getByRole('textbox') as HTMLTextAreaElement;

    expect(prompt.rows).toBe(2);
    expect(prompt).toHaveClass('max-h-[16.25rem]', 'overflow-y-auto', 'resize-none');
  });

  it('offers every Gemini image model with its price, and prices the press', () => {
    // One Google AI Studio key runs Nano Banana 2.1, 3, Pro and Lite. The rack
    // is the same one every aggregator engine has.
    useAppStore.setState({ engine: 'gemini', geminiImageModel: 'gemini-3-pro-image-preview' });
    renderInterface(textToImage);

    const rack = screen.getByRole('listbox', { name: 'Model' });
    expect(within(rack).getAllByRole('option').map((row) => row.textContent)).toEqual([
      expect.stringContaining('Nano Banana 2.1'),
      expect.stringContaining('Nano Banana 3'),
      expect.stringContaining('Gemini 3 Pro Image'),
      expect.stringContaining('Gemini 3.1 Flash Lite Image'),
    ]);
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2.1' }).textContent).toContain('$0.034');
    expect(within(rack).getByRole('option', { name: 'Gemini 3.1 Flash Lite Image' }).textContent).toContain('$0.034');
    expect(within(rack).getByRole('option', { name: 'Nano Banana 3' }).textContent).toContain('8K');
    expect(screen.getByText(/Est\. ≈ \$0\.134 \/ image · Gemini 3 Pro Image/)).toBeTruthy();

    fireEvent.click(within(rack).getByRole('option', { name: 'Gemini 3.1 Flash Lite Image' }));

    expect(useAppStore.getState().geminiImageModel).toBe('gemini-3.1-flash-lite-image');
    // Persisted, or the choice is lost the moment the workspace is left: the
    // store writes only the fields `partialize` names.
    expect(useAppStore.persist.getOptions().partialize?.(useAppStore.getState())).toMatchObject({
      geminiImageModel: 'gemini-3.1-flash-lite-image',
    });
  });

  it('keeps a retired Gemini model listed and priced while it is the selection', () => {
    useAppStore.setState({ engine: 'gemini', geminiImageModel: 'gemini-3.1-flash-image' });
    renderInterface(textToImage);

    const rack = screen.getByRole('listbox', { name: 'Model' });
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2' }).getAttribute('aria-selected')).toBe('true');
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2' }).textContent).toContain('Retired · use 2.1');
    expect(screen.getByText(/Est\. ≈ \$0\.067 \/ image · Nano Banana 2$/)).toBeTruthy();
  });

  it('defaults Gemini to Nano Banana 2.1 and hides the retired model', () => {
    useAppStore.setState({ engine: 'gemini', geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL });
    renderInterface(textToImage);

    const rack = screen.getByRole('listbox', { name: 'Model' });
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2.1' }).getAttribute('aria-selected')).toBe('true');
    expect(within(rack).queryByRole('option', { name: 'Nano Banana 2' })).toBeNull();
    expect(screen.getByText(/Gemini Nano Banana 2\.1/)).toBeTruthy();
    expect(screen.getByText(/Est\. ≈ \$0\.034 \/ image · Nano Banana 2\.1/)).toBeTruthy();
  });

  it('narrows the resolution control to what the chosen Gemini model publishes', () => {
    // Lite publishes 1K alone, so a 4K carried over from Pro has to land on 1K
    // rather than sit in the control as a setting the API would reject.
    useAppStore.setState({ engine: 'gemini', geminiImageModel: 'gemini-3-pro-image-preview' });
    renderInterface(textToImage);

    openChip(/^Size/);
    fireEvent.click(screen.getByRole('radio', { name: '4K' }));
    expect(screen.getByRole('radio', { name: '4K' }).getAttribute('aria-checked')).toBe('true');

    fireEvent.click(within(screen.getByRole('listbox', { name: 'Model' })).getByRole('option', { name: 'Gemini 3.1 Flash Lite Image' }));

    // One resolution is not a choice: the chip states it as plain text.
    expect(screen.queryByRole('button', { name: /^Size/ })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Resolution' })).toBeNull();
    expect(screen.getByText('Size').parentElement?.textContent).toBe('Size 1K');
    expect(screen.getByText(/Est\. ≈ \$0\.034 \/ image · Gemini 3.1 Flash Lite Image/)).toBeTruthy();
  });

  it('hides the Gemini models that cannot ground a search-grounded generation', () => {
    // Lite refuses the Google Search tool, and a mode whose whole point is
    // grounding must not list a model that would silently drop it.
    useAppStore.setState({ engine: 'gemini', geminiImageModel: 'gemini-3.1-flash-lite-image' });
    renderInterface(searchGrounding);

    const rack = screen.getByRole('listbox', { name: 'Model' });
    expect(within(rack).queryByRole('option', { name: 'Gemini 3.1 Flash Lite Image' })).toBeNull();
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2.1' }).getAttribute('aria-selected')).toBe('true');
  });

  it('renders Gemini resolution choices as concise horizontal toggles', () => {
    useAppStore.setState({ engine: 'gemini' });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <GenerationInterface
          feature={textToImage}
          apiKey="gemini_test_key"
          onBack={() => undefined}
          onOpenConnections={() => undefined}
        />
      </QueryClientProvider>
    );

    openChip(/^Size/);
    const resolution = screen.getByRole('radiogroup', { name: 'Resolution' });
    const choices = within(resolution).getAllByRole('radio');

    expect(resolution.className).toContain('flex');
    expect(choices.map((choice) => choice.textContent)).toEqual(['1K', '2K', '4K']);
    expect(screen.queryByText(/Fast Generation|Balanced Quality|Maximum Quality/)).toBeNull();
    expect(screen.getByRole('radio', { name: '1K' }).getAttribute('aria-checked')).toBe('true');

    openChip(/^Size/);
    fireEvent.click(screen.getByRole('radio', { name: '2K' }));

    expect(screen.getByRole('radio', { name: '2K' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('GenerationInterface fal image generation', () => {
  beforeEach(() => {
    useDraftStore.getState().reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mockedRunFalImage.mockReset();
    mockedCancelFalJob.mockReset();
    useAppStore.setState({
      engine: 'fal',
      geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL,
      apiKey: 'gemini_test_key',
      cfAccountId: 'cf_account',
      cfToken: 'cf_token',
      kieApiKey: 'kie_test_key',
      falApiKey: 'fal_id:fal_secret',
      falImageModel: 'nano-banana-2.1',
    });
  });

  it('offers the fal engine for every image feature', () => {
    for (const feature of FEATURES) {
      const view = renderInterface(feature);
      fireEvent.click(screen.getByRole('button', { name: /^Provider:/ }));

      expect(
        screen.getByRole('button', { name: /^fal\.ai$/i })
      ).toBeTruthy();

      view.unmount();
    }
  });

  it.each(FEATURES)(
    'runs $id through fal with its feature prompt, references, and exact options',
    async (feature) => {
      const prompt = `Matrix prompt for ${feature.id}`;
      const referenceCount = feature.id === 'multi-image-compose' || feature.id === 'style-transfer'
        ? 2
        : feature.requiresImage
          ? 1
          : 0;
      const expectedPrompt = feature.id === 'social-media-thumbnail'
        ? SOCIAL_THUMBNAIL_PROMPT(prompt)
        : feature.id === 'style-transfer'
          ? STYLE_TRANSFER_PROMPT
          : prompt;
      useAppStore.setState({ engine: 'gemini' });
      mockedRunFalImage.mockResolvedValue({
        url: `https://v3.fal.media/files/${feature.id}.png`,
        mimeType: 'image/png',
      });
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      renderInterface(feature);

      chooseEngine(/^fal\.ai$/i);
      const files = Array.from({ length: referenceCount }, (_, index) =>
        new File([`${feature.id}-${index}`], `${feature.id}-${index}.png`, {
          type: 'image/png',
        })
      );
      if (files.length > 0) {
        fireEvent.change(document.querySelector('input[type="file"]')!, {
          target: { files },
        });
        await waitFor(() =>
          expect(screen.getByAltText(`Upload ${files.length}`)).toBeTruthy()
        );
      }
      if (feature.id !== 'style-transfer') {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: prompt } });
      }
      pickShape('3:4');
      openChip(/^Size/);
      fireEvent.click(screen.getByRole('radio', { name: '2K' }));
      if (feature.id === 'search-grounding') {
        fireEvent.click(screen.getByRole('checkbox'));
      }
      const expectedDataUrls = files.map((_, index) =>
        screen.getByAltText(`Upload ${index + 1}`).getAttribute('src')
      );

      fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

      await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
      expect(mockedRunFalImage).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: 'fal_id:fal_secret',
          modelId: 'nano-banana-2.1',
          prompt: expectedPrompt,
          dataUrls: expectedDataUrls,
          values: {
            aspect_ratio: '3:4',
            resolution: '2K',
            enable_web_search: feature.id === 'search-grounding',
            thinking_level: 'medium',
          },
          signal: expect.any(AbortSignal),
        }),
        {}
      );
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('sends a session-edited master prompt around the typed text', async () => {
    useMasterPromptStore.setState({ overrides: {} });
    useAppStore.setState({ engine: 'gemini' });
    mockedRunFalImage.mockResolvedValue({
      url: 'https://v3.fal.media/files/fox.webp',
      mimeType: 'image/webp',
    });
    vi.stubGlobal('fetch', vi.fn());
    renderInterface(textToImage);

    chooseEngine(/^fal\.ai$/i);
    fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
      target: { value: 'a red fox' },
    });
    fireEvent.click(screen.getByText('Master prompt'));
    const template = await screen.findByRole('textbox', { name: 'Template' });
    expect(template).toHaveValue('{prompt}');
    fireEvent.change(template, { target: { value: 'Studio lighting. {prompt}' } });
    expect(screen.getByText('Edited for this session')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
    expect(mockedRunFalImage).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'Studio lighting. a red fox' }),
      expect.anything(),
    );
    useMasterPromptStore.setState({ overrides: {} });
  });

  it('routes text-only generation through fal with the exact mapped values', async () => {
    useAppStore.setState({ engine: 'gemini' });
    mockedRunFalImage.mockResolvedValue({
      url: 'https://v3.fal.media/files/editorial-still-life.webp',
      mimeType: 'image/webp',
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderInterface(searchGrounding);

    chooseEngine(/^fal\.ai$/i);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'A bright editorial still life' },
    });
    openChip(/^Size/);
    fireEvent.click(screen.getByRole('radio', { name: '2K' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
    expect(mockedRunFalImage).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'fal_id:fal_secret',
        modelId: 'nano-banana-2.1',
        prompt: 'A bright editorial still life',
        dataUrls: [],
        values: {
          aspect_ratio: '1:1',
          resolution: '2K',
          enable_web_search: true,
          thinking_level: 'medium',
        },
        signal: expect.any(AbortSignal),
      }),
      {}
    );
    expect(fetchMock).not.toHaveBeenCalledWith('/api/generate', expect.anything());
    expect(screen.getByAltText('Generated').getAttribute('src')).toBe(
      'https://v3.fal.media/files/editorial-still-life.webp'
    );
  });

  it('passes multiple uploaded reference data URLs unchanged', async () => {
    mockedRunFalImage.mockResolvedValue({
      url: 'https://v3.fal.media/files/composite.png',
      mimeType: 'image/png',
    });
    renderInterface(multiImageCompose);
    const first = new File(['first'], 'first.png', { type: 'image/png' });
    const second = new File(['second'], 'second.webp', { type: 'image/webp' });

    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [first, second] },
    });
    await waitFor(() => expect(screen.getByAltText('Upload 2')).toBeTruthy());
    const expectedDataUrls = [
      screen.getByAltText('Upload 1').getAttribute('src'),
      screen.getByAltText('Upload 2').getAttribute('src'),
    ];
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Blend both references naturally' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
    expect(mockedRunFalImage.mock.calls[0][0].dataUrls).toEqual(expectedDataUrls);
    expect(expectedDataUrls).toEqual([
      'data:image/png;base64,Zmlyc3Q=',
      'data:image/webp;base64,c2Vjb25k',
    ]);
  });

  it('counts a transient image failure down and generates again, cancel and all', async () => {
    vi.useFakeTimers();
    try {
      mockedRunFalImage.mockRejectedValue(
        Object.assign(new Error('fal is temporarily unavailable.'), { status: 503 })
      );
      renderInterface();

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Glowing canyon' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

      await vi.waitFor(() =>
        expect(screen.getByText(/Retrying in 10s · attempt 1 of 5/)).toBeInTheDocument()
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await vi.waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(2));

      await vi.waitFor(() => expect(screen.getByText(/attempt 2 of 5/)).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: 'Cancel automatic retry' }));

      expect(screen.queryByText(/Retrying in/)).not.toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(mockedRunFalImage).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never retries a generation the provider settled against', async () => {
    vi.useFakeTimers();
    try {
      mockedRunFalImage.mockRejectedValue(
        Object.assign(new Error('Your fal key is invalid.'), { status: 401 })
      );
      renderInterface();

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Glowing canyon' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

      await vi.waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
      expect(screen.queryByText(/Retrying in/)).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(mockedRunFalImage).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects an oversized fal reference before FileReader converts it to a data URL', async () => {
    const readAsDataUrl = vi.spyOn(FileReader.prototype, 'readAsDataURL');
    renderInterface(multiImageCompose);
    const oversized = new File(
      [new Uint8Array(20 * 1024 * 1024 + 1)],
      'oversized.png',
      { type: 'image/png' }
    );

    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [oversized] },
    });

    await waitFor(() =>
      expect(screen.getByText('Reference image 1 is larger than 20 MiB.')).toBeTruthy()
    );
    expect(readAsDataUrl).not.toHaveBeenCalled();
    expect(screen.queryByAltText('Upload 1')).toBeNull();
    expect(mockedRunFalImage).not.toHaveBeenCalled();
  });

  it.each([
    ['image/jpeg', 'jpg'],
    ['image/png', 'png'],
    ['image/webp', 'webp'],
    ['image/avif', 'avif'],
  ])('downloads a remote %s result using a safe .%s filename', async (mimeType, extension) => {
    const resultUrl = `https://v3.fal.media/files/result-${extension}`;
    mockedRunFalImage.mockResolvedValue({ url: resultUrl, mimeType });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Blob(['image'], { type: mimeType }), {
        status: 200,
        headers: { 'Content-Type': mimeType },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const createObjectURL = vi.fn(() => 'blob:download-image');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Glowing canyon' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Download Image' }));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const link = clickSpy.mock.instances[0] as HTMLAnchorElement;
    expect(fetchMock).toHaveBeenCalledWith(resultUrl, expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(link.href).toBe('blob:download-image');
    expect(link.download).toBe(`glowing-canyon-nano-banana-2_1.${extension}`);
    expect(link.download).not.toContain('fal_id:fal_secret');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:download-image');
  });

  it('opens API connections instead of submitting when the fal key is missing', () => {
    useAppStore.setState({ falApiKey: '' });
    const onOpenConnections = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderInterface(textToImage, { onOpenConnections });

    expect(screen.getByText('Generating needs your own fal.ai API key')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A paper city' } });
    const generate = screen.getByRole('button', { name: 'Generate Image' }) as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    fireEvent.click(generate);
    expect(onOpenConnections).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Connect key' }));
    expect(onOpenConnections).toHaveBeenCalledWith('fal');
    expect(mockedRunFalImage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders a safe fal error without falling back or exposing the key', async () => {
    mockedRunFalImage.mockRejectedValue(
      new Error('Provider rejected fal_id:fal_secret at https://queue.fal.run?key=fal_id:fal_secret')
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A quiet harbor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    await waitFor(() =>
      expect(screen.getByText('Unable to generate this image with fal. Please try again.')).toBeTruthy()
    );
    expect(mockedRunFalImage).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('fal_id:fal_secret');
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('fal_id:fal_secret');
    expect(JSON.stringify(consoleLog.mock.calls)).not.toContain('fal_id:fal_secret');
  });

  it('keeps a fal content-policy refusal and offers Relaxed when the filter is on', async () => {
    process.env.NEXT_PUBLIC_RELAXED_FILTER = 'all';
    mockedRunFalImage.mockRejectedValue(new Error('IMAGE_SAFETY'));
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A red kite over a green field' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Try with Relaxed' })).toBeTruthy()
    );
    expect(screen.getByText(/blocked this under its content filter/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('NSFW');
    expect(document.body.textContent).not.toContain('uncensored');
    delete process.env.NEXT_PUBLIC_RELAXED_FILTER;
  });

  it('still hides a policy message that contains the fal key', async () => {
    process.env.NEXT_PUBLIC_RELAXED_FILTER = 'all';
    mockedRunFalImage.mockRejectedValue(new Error('IMAGE_SAFETY fal_id:fal_secret'));
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A quiet harbor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    await waitFor(() =>
      expect(screen.getByText('Unable to generate this image with fal. Please try again.')).toBeTruthy()
    );
    expect(screen.queryByRole('button', { name: 'Try with Relaxed' })).toBeNull();
    expect(document.body.textContent).not.toContain('fal_id:fal_secret');
    delete process.env.NEXT_PUBLIC_RELAXED_FILTER;
  });

  it.each(['resolve', 'reject'] as const)(
    'silently ignores a stale generation that %s after a newer run starts',
    async (staleOutcome) => {
      const firstRun = deferred<{ url: string; mimeType?: string }>();
      const secondRun = deferred<{ url: string; mimeType?: string }>();
      mockedRunFalImage
        .mockImplementationOnce(() => firstRun.promise)
        .mockImplementationOnce(() => secondRun.promise);
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const toastError = vi.spyOn(toast, 'error');
      const toastSuccess = vi.spyOn(toast, 'success');
      renderInterface();

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Two queued scenes' } });
      const generateButton = screen.getByRole('button', { name: 'Generate Image' });
      act(() => {
        generateButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        generateButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });

      await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(2));
      const firstSignal = mockedRunFalImage.mock.calls[0][0].signal!;
      const secondSignal = mockedRunFalImage.mock.calls[1][0].signal!;
      expect(firstSignal.aborted).toBe(true);
      expect(secondSignal.aborted).toBe(false);

      await act(async () => {
        if (staleOutcome === 'resolve') {
          firstRun.resolve({
            url: 'https://v3.fal.media/files/stale.png',
            mimeType: 'image/png',
          });
        } else {
          firstRun.reject(new Error('stale fal_id:fal_secret failure'));
        }
        await Promise.resolve();
      });

      expect(screen.queryByAltText('Generated')).toBeNull();
      expect(screen.queryByText('Unable to generate this image with fal. Please try again.')).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Generating Magic...' }).hasAttribute('disabled')).toBe(true);
      expect(mockedCancelFalJob).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockedRunFalImage).toHaveBeenCalledTimes(2);

      await act(async () => {
        secondRun.resolve({
          url: 'https://v3.fal.media/files/current.png',
          mimeType: 'image/png',
        });
      });

      await waitFor(() =>
        expect(screen.getByAltText('Generated').getAttribute('src')).toBe(
          'https://v3.fal.media/files/current.png'
        )
      );
      expect(toastError).not.toHaveBeenCalled();
      expect(toastSuccess).toHaveBeenCalledTimes(1);
      expect(mockedCancelFalJob).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['Google Gemini', 'gemini', 'resolve'],
    ['Google Gemini', 'gemini', 'reject'],
    ['Kie.ai', 'kie', 'resolve'],
    ['Kie.ai', 'kie', 'reject'],
  ] as const)(
    'aborts fal when switching to %s (%s) and ignores a late %s',
    async (engineLabel, engineId, lateOutcome) => {
      const run = deferred<{ url: string; mimeType?: string }>();
      mockedRunFalImage.mockImplementation(() => run.promise);
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const toastError = vi.spyOn(toast, 'error');
      const toastSuccess = vi.spyOn(toast, 'success');
      renderInterface();

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Old fal scene' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
      await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
      const signal = mockedRunFalImage.mock.calls[0][0].signal!;

      chooseEngine(engineLabel);

      expect(signal.aborted).toBe(true);
      expect(useAppStore.getState().engine).toBe(engineId);
      if (engineId === 'kie') expect(screen.getByTestId('kie-workspace')).toBeTruthy();

      await act(async () => {
        if (lateOutcome === 'resolve') {
          run.resolve({
            url: 'https://v3.fal.media/files/old-provider.png',
            mimeType: 'image/png',
          });
        } else {
          run.reject(new Error('old provider failure fal_id:fal_secret'));
        }
        await Promise.resolve();
      });

      expect(useAppStore.getState().engine).toBe(engineId);
      expect(screen.queryByAltText('Generated')).toBeNull();
      expect(screen.queryByText('Unable to generate this image with fal. Please try again.')).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(mockedCancelFalJob).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockedRunFalImage).toHaveBeenCalledTimes(1);
    }
  );

  it('allows the newly selected provider to generate after aborting stale fal work', async () => {
    const falRun = deferred<{ url: string; mimeType?: string }>();
    mockedRunFalImage.mockImplementation(() => falRun.promise);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        imageData: 'bmV3LXByb3ZpZGVy',
        mimeType: 'image/png',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const toastError = vi.spyOn(toast, 'error');
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Provider handoff' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
    const falSignal = mockedRunFalImage.mock.calls[0][0].signal!;
    chooseEngine('Google Gemini');
    expect(falSignal.aborted).toBe(true);

    await act(async () => {
      falRun.resolve({
        url: 'https://v3.fal.media/files/stale-handoff.png',
        mimeType: 'image/png',
      });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate Image' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    await waitFor(() =>
      expect(screen.getByAltText('Generated').getAttribute('src')).toBe(
        'data:image/png;base64,bmV3LXByb3ZpZGVy'
      )
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/generate', expect.anything());
    expect(toastError).not.toHaveBeenCalled();
    expect(mockedCancelFalJob).not.toHaveBeenCalled();
  });

  it.each([
    ['back navigation', 'resolve'],
    ['back navigation', 'reject'],
    ['component unmount', 'resolve'],
    ['component unmount', 'reject'],
  ] as const)(
    'silently ignores a fal run that completes after %s via %s',
    async (exitMode, lateOutcome) => {
      const run = deferred<{ url: string; mimeType?: string }>();
      mockedRunFalImage.mockImplementation(() => run.promise);
      const onBack = vi.fn();
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const toastError = vi.spyOn(toast, 'error');
      const toastSuccess = vi.spyOn(toast, 'success');
      const view = renderInterface(textToImage, { onBack });

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A distant lighthouse' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
      await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalledTimes(1));
      const signal = mockedRunFalImage.mock.calls[0][0].signal!;

      if (exitMode === 'back navigation') {
        fireEvent.click(screen.getByRole('button', { name: '← Back' }));
        expect(onBack).toHaveBeenCalledTimes(1);
      } else {
        view.unmount();
      }
      expect(signal.aborted).toBe(true);

      await act(async () => {
        if (lateOutcome === 'resolve') {
          run.resolve({
            url: 'https://v3.fal.media/files/stale.png',
            mimeType: 'image/png',
          });
        } else {
          run.reject(new Error('late fal_id:fal_secret failure'));
        }
        await Promise.resolve();
      });

      expect(screen.queryByAltText('Generated')).toBeNull();
      expect(screen.queryByText('Unable to generate this image with fal. Please try again.')).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(mockedCancelFalJob).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockedRunFalImage).toHaveBeenCalledTimes(1);
    }
  );

  it('prices the fal line from the published rate rather than a literal', () => {
    // This line used to read "fal usage rates apply", on the principle that the
    // app should not invent a figure. It no longer has to invent one: the rate
    // table it prices the finished run with is the same table read here, so the
    // expectation is derived from that source rather than typed in - which is
    // what the original test was protecting.
    useAppStore.setState({ falImageModel: 'nano-banana-2.1' });
    const published = falPublishedCost('google/nano-banana-2.1', { resolution: '1K', webSearch: false });
    expect(published).not.toBeNull();

    renderInterface();

    const rack = screen.getByRole('listbox', { name: 'Model' });
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2.1' }).getAttribute('aria-selected')).toBe('true');
    expect(within(rack).queryByRole('option', { name: 'Nano Banana 2' })).toBeNull();
    expect(screen.getByText(`Est. ≈ $${published!.costUsd.toFixed(3)} / image · Nano Banana 2.1`)).toBeTruthy();
    expect(screen.queryByText(/usage rates apply/)).toBeNull();
  });

  it('keeps a retired fal model listed and priced while it is the selection', () => {
    useAppStore.setState({ falImageModel: 'nano-banana-2' });
    const deprecated = falPublishedCost('fal-ai/nano-banana-2', { resolution: '1K', webSearch: false });

    renderInterface();

    const rack = screen.getByRole('listbox', { name: 'Model' });
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(`Est. ≈ $${deprecated!.costUsd.toFixed(3)} / image · Nano Banana 2`)).toBeTruthy();
  });

  it('prices high thinking at the level the form sends', () => {
    useAppStore.setState({ falImageModel: 'nano-banana-2.1' });
    renderInterface();
    openChip(/^More settings/);
    const thinking = screen.getByRole('combobox', { name: 'Thinking' });
    expect(thinking).toHaveValue('medium');
    fireEvent.change(thinking, { target: { value: 'high' } });
    const high = falPublishedCost('google/nano-banana-2.1', {
      resolution: '1K',
      webSearch: false,
      thinkingLevel: 'high',
      inputImages: 0,
    });
    expect(screen.getByText(`Est. ≈ $${high!.costUsd.toFixed(3)} / image · Nano Banana 2.1`)).toBeTruthy();
  });

  it('rejects a remote image whose declared size exceeds 20 MiB', async () => {
    mockedRunFalImage.mockResolvedValue({
      url: 'https://v3.fal.media/files/declared-too-large.png',
      mimeType: 'image/png',
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response('small body', {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(20 * 1024 * 1024 + 1),
      },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const createObjectURL = vi.fn();
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Large declared image' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Download Image' }));

    await waitFor(() =>
      expect(screen.getByText('Unable to download this image. Please try again.')).toBeTruthy()
    );
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    expect(signal.aborted).toBe(true);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(String(20 * 1024 * 1024 + 1));
    expect(document.body.textContent).not.toContain('declared-too-large');
  });

  it('cancels a streamed remote image when chunks exceed 20 MiB', async () => {
    mockedRunFalImage.mockResolvedValue({
      url: 'https://v3.fal.media/files/stream-too-large.png',
      mimeType: 'image/png',
    });
    const cancelStream = vi.fn();
    const chunks = [
      new Uint8Array(20 * 1024 * 1024),
      new Uint8Array([1]),
    ];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk) controller.enqueue(chunk);
      },
      cancel: cancelStream,
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'image/png' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const createObjectURL = vi.fn();
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Large streamed image' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Download Image' }));

    await waitFor(() =>
      expect(screen.getByText('Unable to download this image. Please try again.')).toBeTruthy()
    );
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    expect(signal.aborted).toBe(true);
    expect(cancelStream).toHaveBeenCalledTimes(1);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('stream-too-large');
  });

  it('uses the verified remote response MIME for the download extension', async () => {
    mockedRunFalImage.mockResolvedValue({
      url: 'https://v3.fal.media/files/mime-mismatch.jpg',
      mimeType: 'image/jpeg',
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(new Blob(['webp'], { type: 'image/webp' }), {
        status: 200,
        headers: { 'Content-Type': 'image/webp' },
      })
    ));
    const createObjectURL = vi.fn(() => 'blob:verified-mime');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Verified MIME' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Download Image' }));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const link = clickSpy.mock.instances[0] as HTMLAnchorElement;
    expect(link.download).toBe('verified-mime-nano-banana-2_1.webp');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it.each(['resolve', 'reject'] as const)(
    'silently discards an older remote download that %s after a newer download starts',
    async (staleOutcome) => {
      mockedRunFalImage.mockResolvedValue({
        url: 'https://v3.fal.media/files/download-race.png',
        mimeType: 'image/png',
      });
      const firstDownload = deferred<Response>();
      const secondDownload = deferred<Response>();
      const fetchMock = vi.fn()
        .mockImplementationOnce(() => firstDownload.promise)
        .mockImplementationOnce(() => secondDownload.promise);
      vi.stubGlobal('fetch', fetchMock);
      const createObjectURL = vi.fn(() => 'blob:current-download');
      const revokeObjectURL = vi.fn();
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      const toastError = vi.spyOn(toast, 'error');
      renderInterface();

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Download race' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
      await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
      const downloadButton = screen.getByRole('button', { name: 'Download Image' });
      fireEvent.click(downloadButton);
      fireEvent.click(downloadButton);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      const firstSignal = fetchMock.mock.calls[0][1].signal as AbortSignal;
      const secondSignal = fetchMock.mock.calls[1][1].signal as AbortSignal;
      expect(firstSignal.aborted).toBe(true);
      expect(secondSignal.aborted).toBe(false);

      await act(async () => {
        if (staleOutcome === 'resolve') {
          firstDownload.resolve(new Response(new Blob(['stale'], { type: 'image/png' }), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          }));
        } else {
          firstDownload.reject(new Error('stale download fal_id:fal_secret failure'));
        }
        await Promise.resolve();
      });

      expect(createObjectURL).not.toHaveBeenCalled();
      expect(revokeObjectURL).not.toHaveBeenCalled();
      expect(clickSpy).not.toHaveBeenCalled();
      expect(screen.queryByText('Unable to download this image. Please try again.')).toBeNull();
      expect(toastError).not.toHaveBeenCalled();

      await act(async () => {
        secondDownload.resolve(new Response(new Blob(['current'], { type: 'image/png' }), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        }));
      });

      await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:current-download');
      expect(screen.queryByText('Unable to download this image. Please try again.')).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['back navigation', 'resolve'],
    ['back navigation', 'reject'],
    ['component unmount', 'resolve'],
    ['component unmount', 'reject'],
  ] as const)(
    'silently discards a remote download that finishes after %s via %s',
    async (exitMode, lateOutcome) => {
      mockedRunFalImage.mockResolvedValue({
        url: 'https://v3.fal.media/files/late-download.png',
        mimeType: 'image/png',
      });
      const download = deferred<Response>();
      const fetchMock = vi.fn<
        (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
      >().mockImplementation(() => download.promise);
      vi.stubGlobal('fetch', fetchMock);
      const createObjectURL = vi.fn(() => 'blob:late-download');
      const revokeObjectURL = vi.fn();
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      const toastError = vi.spyOn(toast, 'error');
      const onBack = vi.fn();
      const view = renderInterface(textToImage, { onBack });

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Late download' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
      await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'Download Image' }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const signal = fetchMock.mock.calls[0]![1]!.signal as AbortSignal;

      if (exitMode === 'back navigation') {
        fireEvent.click(screen.getByRole('button', { name: '← Back' }));
        expect(onBack).toHaveBeenCalledTimes(1);
      } else {
        view.unmount();
      }
      expect(signal.aborted).toBe(true);

      await act(async () => {
        if (lateOutcome === 'resolve') {
          download.resolve(new Response(new Blob(['late'], { type: 'image/png' }), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          }));
        } else {
          download.reject(new Error('late download failure fal_id:fal_secret'));
        }
        await Promise.resolve();
      });

      expect(createObjectURL).not.toHaveBeenCalled();
      expect(revokeObjectURL).not.toHaveBeenCalled();
      expect(clickSpy).not.toHaveBeenCalled();
      expect(screen.queryByText('Unable to download this image. Please try again.')).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['HTTP failure', () => Promise.resolve(new Response('', { status: 503 }))],
    ['network failure', () => Promise.reject(new Error('network includes fal_id:fal_secret'))],
    [
      'invalid MIME',
      () => Promise.resolve(new Response('not an image', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })),
    ],
  ])('reports a stable safe download error for %s', async (_name, downloadResponse) => {
    mockedRunFalImage.mockResolvedValue({
      url: 'https://v3.fal.media/files/download.png',
      mimeType: 'image/png',
    });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(downloadResponse));
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A clean poster' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Download Image' }));

    await waitFor(() =>
      expect(screen.getByText('Unable to download this image. Please try again.')).toBeTruthy()
    );
    expect(clickSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('fal_id:fal_secret');
  });

  it('downloads a data-URL result without a second network round trip', async () => {
    // The result now goes through the format conversion, so the anchor gets a
    // locally-decoded blob rather than the data URL itself. What must not change
    // is that a data URL is never re-fetched over the network to save it.
    useAppStore.setState({ engine: 'gemini' });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        imageData: 'cG5n',
        mimeType: 'image/png',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const createObjectURL = vi.fn(() => 'blob:data-url-download');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderInterface();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Existing provider image' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(screen.getByAltText('Generated')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Download Image' }));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const link = clickSpy.mock.instances[0] as HTMLAnchorElement;
    expect(link.href).toBe('blob:data-url-download');
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    // jsdom has no canvas encoder, so conversion falls back to the original PNG
    // — and the filename follows the bytes that were actually saved.
    expect(link.download).toBe('existing-provider-image-nano-banana-2_1.png');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/generate', expect.anything());
  });
});

describe('GenerationInterface prompt validation', () => {
  beforeEach(() => {
    useDraftStore.getState().reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mockedRunFalImage.mockReset();
    useAppStore.setState({
      engine: 'fal',
      geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL,
      apiKey: 'gemini_test_key',
      cfAccountId: 'cf_account',
      cfToken: 'cf_token',
      kieApiKey: 'kie_test_key',
      falApiKey: 'fal_id:fal_secret',
    });
  });

  it('marks the empty field, puts the cursor in it, and says so next to it', () => {
    renderInterface();
    const prompt = screen.getByLabelText('Prompt');

    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Please enter a prompt');
    expect(prompt.getAttribute('aria-invalid')).toBe('true');
    expect(prompt.getAttribute('aria-describedby')).toBe(alert.id);
    expect(document.activeElement).toBe(prompt);
    // Named by the field, not stranded below the button.
    expect(prompt.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(mockedRunFalImage).not.toHaveBeenCalled();
  });

  it('clears the complaint as soon as the reader types', () => {
    renderInterface();
    const prompt = screen.getByLabelText('Prompt');

    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    expect(screen.getByRole('alert').textContent).toBe('Please enter a prompt');

    fireEvent.change(prompt, { target: { value: 'A' } });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(prompt.getAttribute('aria-invalid')).toBeNull();
  });

  it('drops the complaint when the engine changes underneath it', () => {
    renderInterface();

    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    expect(screen.getByRole('alert').textContent).toBe('Please enter a prompt');

    chooseEngine('Google Gemini');

    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('GenerationInterface aspect ratio default', () => {
  beforeEach(() => {
    useDraftStore.getState().reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useAppStore.setState({
      engine: 'gemini',
      geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL,
      apiKey: 'gemini_test_key',
      cfAccountId: 'cf_account',
      cfToken: 'cf_token',
      kieApiKey: 'kie_test_key',
    });
  });

  it('starts square rather than as a YouTube thumbnail', () => {
    renderInterface();

    // The thumbnail shape is the Viral Thumbnail Generator's job, not the
    // default for the most general mode in the app. The chip states it folded.
    expect(screen.getByRole('button', { name: /^Shape 1:1/ })).toBeTruthy();
    expect(selectedShape()).toMatch(/^1:1 /);
  });

  it('keeps a shape the user already chose', () => {
    useDraftStore.getState().rememberControlValues({ aspect_ratio: '16:9', resolution: '1K' });

    renderInterface();

    expect(screen.getByRole('button', { name: /^Shape 16:9/ })).toBeTruthy();
    expect(selectedShape()).toMatch(/^16:9 /);
  });
});

describe('GenerationInterface result stack', () => {
  /** Runs one generation that resolves to a distinct one-pixel data URL. */
  const generateOnce = async (body: string) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, imageData: body, mimeType: 'image/png' }),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() =>
      expect(screen.getAllByAltText(/^Generated/).some((el) => el.getAttribute('src')?.endsWith(body))).toBe(true)
    );
  };

  beforeEach(() => {
    useAppStore.setState({ engine: 'gemini', geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL });
  });

  it('keeps earlier results on screen, newest first', async () => {
    renderInterface();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A quiet ocean' } });

    await generateOnce('Zmlyc3Q=');
    await generateOnce('c2Vjb25k');

    const shown = screen.getAllByAltText(/^Generated/).map((el) => el.getAttribute('src'));
    expect(shown).toHaveLength(2);
    // Newest on top — the second generation must not have replaced the first.
    expect(shown[0]).toBe('data:image/png;base64,c2Vjb25k');
    expect(shown[1]).toBe('data:image/png;base64,Zmlyc3Q=');
  });

  it('drops the oldest once a fifth result arrives', async () => {
    renderInterface();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A quiet ocean' } });

    for (const body of ['YQ==', 'Yg==', 'Yw==', 'ZA==', 'ZQ==']) {
      await generateOnce(body);
    }

    // The dropped card stays mounted through its exit animation, so settle first.
    await waitFor(() => expect(screen.getAllByAltText(/^Generated/)).toHaveLength(4));

    const shown = screen.getAllByAltText(/^Generated/).map((el) => el.getAttribute('src'));
    // Four on screen; the first is still in the library, which is what makes
    // discarding it here safe.
    expect(shown[0]).toBe('data:image/png;base64,ZQ==');
    expect(shown[3]).toBe('data:image/png;base64,Yg==');
    expect(shown).not.toContain('data:image/png;base64,YQ==');
  });

  it('lays results two up, the newest labelled as such, with the format behind More settings', async () => {
    renderInterface();
    // Nothing to save yet, so no format to choose.
    expect(screen.queryByRole('button', { name: /^More settings/ })).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A quiet ocean' } });

    await generateOnce('Zmlyc3Q=');
    await generateOnce('c2Vjb25k');

    expect(screen.getByText('Newest')).toBeTruthy();
    expect(screen.getByText('Earlier')).toBeTruthy();
    openChip(/^More settings/);
    expect(screen.getByRole('radiogroup', { name: /format/i })).toBeTruthy();
  });

  it('downloads the card that was clicked, not the newest', async () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:older-card');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    renderInterface();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A quiet ocean' } });
    await generateOnce('Zmlyc3Q=');
    await generateOnce('c2Vjb25k');

    // Every download path here was written against a single ambient result, so
    // this is the regression that matters most.
    const downloads = screen.getAllByRole('button', { name: 'Download Image' });
    fireEvent.click(downloads[1]);

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    // The bytes handed to the anchor are the older card's, not the newest.
    const blob = createObjectURL.mock.calls[0][0];
    expect(await blob.text()).toBe('first');
  });

  it('shows the in-progress slot above existing results', async () => {
    renderInterface();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A quiet ocean' } });
    await generateOnce('Zmlyc3Q=');

    const pending = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(pending.promise));
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));

    // The earlier result stays visible while the next one runs.
    await waitFor(() => expect(screen.getByText('Creating your masterpiece...')).toBeTruthy());
    expect(screen.getAllByAltText(/^Generated/)).toHaveLength(1);

    await act(async () => {
      pending.resolve({
        ok: true,
        json: async () => ({ success: true, imageData: 'c2Vjb25k', mimeType: 'image/png' }),
      });
    });
    await waitFor(() => expect(screen.getAllByAltText(/^Generated/)).toHaveLength(2));
  });
});

/**
 * The bug: "9:16 (Story/Reels)" was one label for four different results.
 * Runware renders it at 768 × 1344 and Pollinations at 720 × 1280, and only the
 * second is really 9:16 — so the control has to say which engine's answer it is
 * currently offering, per engine and per model.
 */
describe('what the image aspect control promises for the active engine', () => {
  const LEGEND = '“≈” marks a ratio the pixels come close to without being exactly it.';

  const optionsOf = shapeChoices;

  beforeEach(() => {
    useDraftStore.getState().reset();
    useAppStore.setState({
      engine: 'gemini',
      geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL,
      apiKey: 'gemini_test_key',
      runwareApiKey: 'rw_test_key',
      atlasApiKey: 'at_test_key',
      cometApiKey: 'cm_test_key',
    });
  });

  it('names Runware’s pixels and marks the ratios they only round to', () => {
    useAppStore.setState({ engine: 'runware' });
    renderInterface();

    expect(optionsOf()).toContain('1:1 (Square - Instagram Post) · 1024 × 1024');
    expect(optionsOf()).toContain('≈9:16 (Story/Reels) · 768 × 1344');
    expect(optionsOf()).toContain('≈16:9 (YouTube Thumbnail) · 1344 × 768');
    expect(shapeMenu()).toHaveTextContent(LEGEND);
  });

  it('names what keyless Pollinations really returns, and why (M6)', () => {
    // The browser calls the anonymous endpoint, which renders at most 768²
    // pixels at the requested ratio: 1024 × 1024 came back 768 × 768.
    useAppStore.setState({ engine: 'pollinations' });
    renderInterface();

    expect(optionsOf()).toContain('1:1 (Square - Instagram Post) · 768 × 768');
    expect(optionsOf()).toContain('9:16 (Story/Reels) · 576 × 1024');
    expect(optionsOf()).toContain('16:9 (YouTube Thumbnail) · 1024 × 576');
    expect(optionsOf()).toContain('≈3:2 (Classic Photo) · 941 × 627');
    expect(optionsOf().find((label) => label.includes('21:9'))).toMatch(/1174 × 503$/);
    expect(screen.getByText(/free tier returns about 0\.6 MP/)).toBeInTheDocument();
  });

  it('says what Seedream substitutes rather than calling a 16:9 frame nearly 21:9', () => {
    useAppStore.setState({
      engine: 'atlas',
      atlasImageModel: 'bytedance/seedream-v5.0-pro/text-to-image',
    });
    renderInterface();

    expect(optionsOf()).toContain('21:9 (Ultra Wide) · delivers 16:9 · 2048 × 1152');
    expect(optionsOf()).toContain('3:2 (Classic Photo) · delivers ≈4:3 · 1776 × 1328');
    expect(optionsOf()).toContain('9:16 (Story/Reels) · 1152 × 2048');
    expect(optionsOf()).not.toContain('≈21:9 (Ultra Wide) · 2048 × 1152');
  });

  it('gives Atlas’s other models the table those models actually use', () => {
    useAppStore.setState({ engine: 'atlas', atlasImageModel: 'black-forest-labs/flux-schnell' });
    renderInterface();

    expect(optionsOf()).toContain('≈9:16 (Story/Reels) · 768 × 1344');
    expect(optionsOf()).not.toContain('9:16 (Story/Reels) · 1152 × 2048');
  });

  it('names Comet’s pixels, which are exact on 16:9 and a rounding on 4:3', () => {
    useAppStore.setState({ engine: 'comet' });
    renderInterface();

    expect(optionsOf()).toContain('16:9 (YouTube Thumbnail) · 1536 × 864');
    expect(optionsOf()).toContain('9:16 (Story/Reels) · 864 × 1536');
    expect(optionsOf()).toContain('≈4:3 (Standard) · 1152 × 896');
  });

  it('leaves an engine that picks its own dimensions exactly as it was', () => {
    renderInterface();

    expect(optionsOf()).toContain('9:16 (Story/Reels)');
    expect(optionsOf()).toContain('21:9 (Ultra Wide)');
    expect(screen.queryByText(LEGEND)).toBeNull();
  });
});

/**
 * UX audit H1 and H2: a guest's first Generate on the default engine reached
 * the server with no key, came back "API key is required" twice with no way
 * forward, and the message then outlived a switch to keyless Pollinations.
 */
describe('GenerationInterface without a key', () => {
  beforeEach(() => {
    useAppStore.setState({ engine: 'gemini', geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL });
    useDraftStore.setState({ prompt: '' });
  });

  it('shows the not-connected card and stops a Gemini press before the request', () => {
    const onOpenConnections = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderInterface(textToImage, { apiKey: '', onOpenConnections });

    expect(screen.getByText('Generating needs your own Google Gemini API key')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A paper city' } });
    const generate = screen.getByRole('button', { name: 'Generate Image' }) as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    expect(generate.getAttribute('aria-describedby')).toBe(screen.getByRole('heading', { name: 'Generating needs your own Google Gemini API key' }).id);
    fireEvent.click(generate);

    expect(onOpenConnections).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/generate'), expect.anything());
  });

  it('enables Generate for an engine that needs no key', () => {
    renderInterface(textToImage, { apiKey: '' });

    chooseEngine(/Pollinations/);

    expect((screen.getByRole('button', { name: 'Generate Image' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps the rail and the prompt usable before a key exists (H1, SA-05)', () => {
    renderInterface(textToImage, { apiKey: '' });

    const rail = screen.getByRole('region', { name: 'Provider and model' });
    expect(rail.closest('[inert]')).toBeNull();
    expect(screen.getByRole('textbox').closest('[inert]')).toBeNull();

    fireEvent.click(within(rail).getByRole('option', { name: 'Gemini 3 Pro Image' }));
    expect(useAppStore.getState().geminiImageModel).toBe('gemini-3-pro-image-preview');

    chooseEngine(/Pollinations/);
    expect(useAppStore.getState().engine).toBe('pollinations');
  });

  it('says what the Create image gate needs and links Google\'s key page (SA-01)', () => {
    const onOpenConnections = vi.fn();
    renderInterface(textToImage, { apiKey: '', onOpenConnections });

    expect(screen.getByRole('heading', { name: 'Generating needs your own Google Gemini API key' })).toBeTruthy();
    expect(screen.getByText(/run on your Google Gemini account and are billed there/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /aistudio\.google\.com\/apikey/ }).getAttribute('href')).toBe('https://aistudio.google.com/apikey');

    fireEvent.click(screen.getByRole('button', { name: 'Connect key' }));
    expect(onOpenConnections).toHaveBeenCalledWith('gemini');
  });

  it('leaves the free engines to the rail rather than the key card', () => {
    renderInterface(textToImage, { apiKey: '' });

    expect(screen.queryByRole('button', { name: /Use Pollinations instead/ })).toBeNull();

    chooseEngine(/Pollinations/);

    expect(useAppStore.getState().engine).toBe('pollinations');
    expect(screen.queryByText('Generating needs your own Google Gemini API key')).toBeNull();
  });

  it('drops the last press\'s error when the engine changes', async () => {
    renderInterface(textToImage);
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    expect(screen.getByText('Please enter a prompt')).toBeTruthy();

    chooseEngine(/Pollinations/);

    // Waited on, not asserted at once: the message leaves with an exit animation.
    await waitFor(() => expect(screen.queryByText('Please enter a prompt')).toBeNull());
  });

  it('drops a failed request\'s error when the engine changes', async () => {
    // The original H2 path: the message came from the request itself, which
    // the mutation holds on to until reset, not from local state.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ success: false, error: 'The provider refused this key' }),
    }));
    renderInterface(textToImage);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A paper city' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(screen.getAllByText(/The provider refused this key/).length).toBeGreaterThan(0));

    act(() => useAppStore.setState({ engine: 'gemini' }));
    chooseEngine(/Pollinations/);

    await waitFor(() => expect(screen.queryByText(/The provider refused this key/)).toBeNull());
  });
});

/** UX audit M7: a remembered deprecated model stayed selected with only a badge. */
describe('GenerationInterface on a retired model', () => {
  it('offers its successor and switches with one click', () => {
    useAppStore.setState({ engine: 'gemini', geminiImageModel: 'gemini-3.1-flash-image' });
    renderInterface();

    fireEvent.click(screen.getByRole('button', { name: /Switch to Nano Banana 2\.1/ }));

    expect(useAppStore.getState().geminiImageModel).toBe('gemini-nano-banana-2.1');
    expect(screen.queryByRole('button', { name: /Switch to Nano Banana 2\.1/ })).toBeNull();
  });

  it('offers nothing on a current model', () => {
    useAppStore.setState({ engine: 'gemini', geminiImageModel: 'gemini-nano-banana-2.1' });
    renderInterface();

    expect(screen.queryByRole('button', { name: /^Switch to/ })).toBeNull();
  });
});


describe('GenerationInterface rail collapse', () => {
  beforeEach(() => {
    useAppStore.setState({ engine: 'gemini', geminiImageModel: DEFAULT_GEMINI_IMAGE_MODEL, imageRailCollapsed: false });
  });

  it('folds the rail to a strip that still names the engine and model, and remembers it', () => {
    renderInterface();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse rail' }));

    expect(useAppStore.getState().imageRailCollapsed).toBe(true);
    expect(useAppStore.persist.getOptions().partialize?.(useAppStore.getState())).toMatchObject({
      imageRailCollapsed: true,
    });
    // jsdom has no breakpoints: the full rail stays in the DOM for narrow
    // screens, hidden from lg up, and the strip is added beside it.
    expect(screen.getByText('Nano Banana 2.1', { selector: 'span.truncate' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Expand provider and model rail' }));
    expect(useAppStore.getState().imageRailCollapsed).toBe(false);
    expect(screen.queryByRole('button', { name: 'Expand provider and model rail' })).toBeNull();
  });
});


/**
 * Ideogram 4.6 on Runware prices by rendering quality and by size tier, so the
 * rail, the chips and the cost line all have to follow the same two choices.
 */
describe('MAI-Image-2.7 on fal', () => {
  beforeEach(() => {
    useDraftStore.getState().reset();
    mockedRunFalImage.mockReset();
    mockedRunFalImage.mockResolvedValue({ url: 'https://v3b.fal.media/files/a.png', mimeType: 'image/png' });
    useAppStore.setState({ engine: 'fal', falApiKey: 'fal_id:fal_secret', falImageModel: 'mai-image-2.7' });
  });

  it('lists it beside Nano Banana 2.1, with 1K and 2K only and the shapes its enum has', () => {
    renderInterface(textToImage);
    const rack = screen.getByRole('listbox', { name: 'Model' });
    expect(within(rack).getByRole('option', { name: 'MAI-Image-2.7' })).toHaveAttribute('aria-selected', 'true');
    expect(within(rack).getByRole('option', { name: 'MAI-Image-2.7' }).textContent).toContain('$0.035');
    expect(within(rack).getByRole('option', { name: 'Nano Banana 2.1' })).toBeInTheDocument();
    openChip(/^Size/);
    expect(within(screen.getByRole('radiogroup', { name: 'Resolution' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['1K', '2K']);
    expect(screen.getByText('Est. ≈ $0.035 / image · MAI-Image-2.7')).toBeInTheDocument();
    expect(shapeChoices().some((label) => label.startsWith('21:9'))).toBe(false);
  });

  it('sends image_size and resolution, not aspect_ratio or web search', async () => {
    renderInterface(textToImage);
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'A ceramic teapot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalled());
    const [args] = mockedRunFalImage.mock.calls[0];
    expect(args.modelId).toBe('mai-image-2.7');
    expect(args.values).toEqual({ image_size: 'square_hd', resolution: '1K' });
  });
});

describe('Nano Banana 3 on fal', () => {
  beforeEach(() => {
    useDraftStore.getState().reset();
    mockedRunFalImage.mockReset();
    mockedRunFalImage.mockResolvedValue({ url: 'https://v3b.fal.media/files/a.png', mimeType: 'image/png' });
    useAppStore.setState({ engine: 'fal', falApiKey: 'fal_id:fal_secret', falImageModel: 'nano-banana-3' });
  });

  it('offers 8K and a background, and sends both with no seed', async () => {
    renderInterface(textToImage);
    openChip(/^Size/);
    expect(within(screen.getByRole('radiogroup', { name: 'Resolution' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['1K', '2K', '4K', '8K']);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Resolution' })).getByRole('radio', { name: '8K' }));
    expect(screen.getByText('Est. ≈ $0.400 / image · Nano Banana 3')).toBeInTheDocument();
    openChip(/^Background/);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Background' })).getByRole('radio', { name: 'Transparent' }));
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'A glass banana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalled());
    const [args] = mockedRunFalImage.mock.calls[0];
    expect(args.modelId).toBe('nano-banana-3');
    expect(args.values).toMatchObject({ resolution: '8K', background: 'transparent' });
    expect(args.values).not.toHaveProperty('seed');
  });

  it('narrows a leftover 8K to 4K on Nano Banana 2.1 and shows no background there', async () => {
    useDraftStore.getState().rememberControlValues({ resolution: '8K' });
    useAppStore.setState({ falImageModel: 'nano-banana-2.1' });
    renderInterface(textToImage);
    expect(screen.queryByRole('button', { name: /^Background/ })).toBeNull();
    openChip(/^Size/);
    expect(within(screen.getByRole('radiogroup', { name: 'Resolution' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['1K', '2K', '4K']);
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'A glass banana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    await waitFor(() => expect(mockedRunFalImage).toHaveBeenCalled());
    const [args] = mockedRunFalImage.mock.calls[0];
    expect(args.values.resolution).toBe('4K');
    expect(args.values).not.toHaveProperty('background');
  });
});

describe('FLUX 3.1 Image on Runware', () => {
  const DURING = Date.parse('2026-12-10T12:00:00Z');
  const SALE_END = Date.parse('2026-12-17T16:00:00Z');
  const modeRadios = () => {
    openChip(/^Mode/);
    return within(screen.getByRole('radiogroup', { name: 'Mode' })).getAllByRole('radio');
  };

  beforeEach(() => {
    useDraftStore.getState().reset();
    useAppStore.setState({ engine: 'runware', runwareApiKey: 'rw_test_key', runwareImageModel: 'bfl:flux@3.1-image' });
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  it('lists FLUX 3.1 Image with the sale price from fast 1K while the sale runs, and list after', () => {
    vi.setSystemTime(DURING);
    const during = renderInterface(textToImage);
    const row = () => within(screen.getByRole('listbox', { name: 'Model' })).getByRole('option', { name: 'FLUX 3.1 Image' });
    expect(row()).toHaveAttribute('aria-selected', 'true');
    expect(row().textContent).toContain('$0.0075');
    during.unmount();
    vi.setSystemTime(SALE_END);
    renderInterface(textToImage);
    expect(row().textContent).toContain('$0.015');
    expect(row().textContent).not.toContain('$0.0075');
  });

  it('offers a Fast/Quality toggle that opens on Quality and prices the press at 1K', () => {
    vi.setSystemTime(DURING);
    renderInterface(textToImage);
    expect(screen.getByRole('button', { name: /^Mode/ })).toHaveTextContent('Quality');
    expect(screen.queryByRole('button', { name: /^Quality/ })).toBeNull();
    expect(screen.getByText('Est. ≈ $0.015 / image · FLUX 3.1 Image')).toBeInTheDocument();
    expect(modeRadios().map((radio) => radio.textContent)).toEqual(['Fast', 'Quality']);
    fireEvent.click(modeRadios()[0]);
    expect(screen.getByText('Est. ≈ $0.0075 / image · FLUX 3.1 Image')).toBeInTheDocument();
  });

  it('offers the six size tiers', () => {
    vi.setSystemTime(DURING);
    renderInterface(textToImage);
    openChip(/^Size/);
    expect(within(screen.getByRole('radiogroup', { name: 'Resolution' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['1K', '1.5K', '2K', '2.5K', '3.5K', '4K']);
  });
});

describe('Ideogram 4.6 on Runware', () => {
  const imageEditing = FEATURES.find((feature) => feature.id === 'image-editing')!;
  // One chip is open at a time, so every read opens the chip it needs first.
  const CHIP: Record<string, RegExp> = { Quality: /^Quality/, Resolution: /^Size/ };
  const group = (name: string) => {
    openChip(CHIP[name]);
    return screen.getByRole('radiogroup', { name });
  };
  const radios = (name: string) => within(group(name)).getAllByRole('radio').map((radio) => radio.textContent);
  const pick = (name: string, option: string) => fireEvent.click(within(group(name)).getByRole('radio', { name: option }));
  const shapes = shapeChoices;

  beforeEach(() => {
    useDraftStore.getState().reset();
    useAppStore.setState({ engine: 'runware', runwareApiKey: 'rw_test_key', runwareImageModel: 'ideogram:4.6@0' });
  });

  it('lists both models in the Runware image picker, from their cheapest price', () => {
    renderInterface(textToImage);

    const rack = screen.getByRole('listbox', { name: 'Model' });
    const rows = within(rack).getAllByRole('option').map((row) => row.textContent);
    // Eight earlier image models plus P-Image-2, Muse Image 2 and Qwen-Image-3.5.
    expect(rows).toHaveLength(11);
    expect(within(rack).getByRole('option', { name: 'Ideogram 4.6' }).textContent).toContain('$0.008');
    expect(within(rack).getByRole('option', { name: 'Ideogram 4.6 Precise Edit' }).textContent).toContain('$0.008');
    expect(within(rack).getByRole('option', { name: 'Ideogram 4.6' })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens on medium at 2K and prices the press from the quality and the size', () => {
    renderInterface(textToImage);

    expect(screen.getByRole('button', { name: /^Quality/ })).toHaveTextContent('Medium');
    expect(screen.getByRole('button', { name: /^Size/ })).toHaveTextContent('2K');
    expect(screen.getByText('Est. ≈ $0.06 / image · Ideogram 4.6')).toBeInTheDocument();

    expect(radios('Quality')).toEqual(['Very low', 'Low', 'Medium', 'High']);
    pick('Quality', 'High');
    expect(screen.getByText('Est. ≈ $0.1 / image · Ideogram 4.6')).toBeInTheDocument();

    expect(radios('Resolution')).toEqual(['2K', '4K']);
    pick('Resolution', '4K');
    expect(screen.getByText('Est. ≈ $0.2 / image · Ideogram 4.6')).toBeInTheDocument();
  });

  it('names the pixels each tier sends, exact on every shape', () => {
    renderInterface(textToImage);

    expect(shapes()).toContain('16:9 (YouTube Thumbnail) · 2560 × 1440');
    expect(shapes()).toContain('1:1 (Square - Instagram Post) · 2048 × 2048');
    expect(shapes().some((label) => label?.includes('≈'))).toBe(false);

    pick('Resolution', '4K');
    expect(shapes()).toContain('16:9 (YouTube Thumbnail) · 4096 × 2304');
  });

  it('takes 4K away while very low is selected, and brings the size back to 2K', () => {
    renderInterface(textToImage);

    pick('Resolution', '4K');
    pick('Quality', 'Very low');

    expect(screen.getByText(/Very low renders up to 2K/)).toBeInTheDocument();
    expect(screen.getByText('Est. ≈ $0.008 / image · Ideogram 4.6')).toBeInTheDocument();
    // 2K is the only size left, so the chip states it rather than offering it.
    expect(screen.queryByRole('button', { name: /^Size/ })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Resolution' })).toBeNull();
    expect(screen.getByText('Size').parentElement?.textContent).toBe('Size 2K');
  });

  it('gives Precise Edit a quality and no shape or size, and prices an unmeasured source as a ceiling', () => {
    useAppStore.setState({ runwareImageModel: 'ideogram:4.6@precise-edit' });
    renderInterface(imageEditing);

    expect(screen.getByRole('button', { name: /^Quality/ })).toHaveTextContent('Medium');
    expect(screen.queryByRole('button', { name: /^Shape/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Size/ })).toBeNull();
    expect(screen.getByText('Up to $0.2 / image · Ideogram 4.6 Precise Edit')).toBeInTheDocument();

    pick('Quality', 'Very low');
    expect(screen.getByText('Up to $0.008 / image · Ideogram 4.6 Precise Edit')).toBeInTheDocument();
  });

  it('prices Precise Edit from the first image once its size is known', () => {
    useAppStore.setState({ runwareImageModel: 'ideogram:4.6@precise-edit' });
    const reference = (width: number, height: number) => ({
      id: `ref-${width}`, file: new File(['x'], 'source.png', { type: 'image/png' }), previewUrl: 'blob:source', width, height,
    });
    useDraftStore.setState({ references: [reference(1600, 1200)] });
    const view = renderInterface(imageEditing);
    expect(screen.getByText('Est. ≈ $0.06 / image · Ideogram 4.6 Precise Edit')).toBeInTheDocument();
    view.unmount();

    useDraftStore.setState({ references: [reference(4000, 3000)] });
    renderInterface(imageEditing);
    expect(screen.getByText('Est. ≈ $0.2 / image · Ideogram 4.6 Precise Edit')).toBeInTheDocument();
  });

  it('shows no quality control for a model that publishes none', () => {
    useAppStore.setState({ runwareImageModel: 'runware:z-image@turbo' });
    renderInterface(textToImage);

    expect(screen.queryByRole('button', { name: /^Quality/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Size/ })).toBeNull();
  });
});

describe('P-Image-2 on Runware', () => {
  const DURING = Date.parse('2026-12-20T12:00:00Z');
  const AFTER = Date.parse('2026-12-30T17:00:00Z');
  const imageEditing = FEATURES.find((feature) => feature.id === 'image-editing')!;
  const CHIP: Record<string, RegExp> = { Mode: /^Mode/, Resolution: /^Size/, Background: /^Background/, 'Use images as': /^Use images as/ };
  const group = (name: string) => {
    openChip(CHIP[name]);
    return screen.getByRole('radiogroup', { name });
  };
  const radios = (name: string) => within(group(name)).getAllByRole('radio').map((radio) => radio.textContent);
  const pick = (name: string, option: string) => fireEvent.click(within(group(name)).getByRole('radio', { name: option }));
  const reference = (width: number, height: number) => ({
    id: `ref-${width}`, file: new File(['x'], 'source.png', { type: 'image/png' }), previewUrl: 'blob:source', width, height,
  });

  beforeEach(() => {
    useDraftStore.getState().reset();
    useAppStore.setState({ engine: 'runware', runwareApiKey: 'rw_test_key', runwareImageModel: 'prunaai:p-image@2' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(DURING);
  });
  afterEach(() => vi.useRealTimers());

  it('opens on Quality at 1K for half price while the sale runs, and list after', () => {
    const during = renderInterface(textToImage);
    expect(screen.getByRole('button', { name: /^Mode/ })).toHaveTextContent('Quality');
    expect(screen.getByRole('button', { name: /^Size/ })).toHaveTextContent('1K');
    expect(screen.getByText('Est. ≈ $0.004 / image · P-Image-2')).toBeInTheDocument();
    expect(radios('Mode')).toEqual(['Cost', 'Speed', 'Quality', 'Max']);
    pick('Mode', 'Cost');
    expect(screen.getByText('Est. ≈ $0.0015 / image · P-Image-2')).toBeInTheDocument();
    during.unmount();

    useDraftStore.getState().reset();
    vi.setSystemTime(AFTER);
    renderInterface(textToImage);
    expect(screen.getByText('Est. ≈ $0.008 / image · P-Image-2')).toBeInTheDocument();
  });

  it('offers the text sizes from 0.5K to 2K and no image-use control without images', () => {
    renderInterface(textToImage);
    expect(radios('Resolution')).toEqual(['1K', '0.5K', '0.75K', '1.5K', '2K']);
    expect(screen.queryByRole('button', { name: /^Use images as/ })).toBeNull();
  });

  it('offers references, a precise edit or a style for attached images, with the reference sizes', () => {
    renderInterface(imageEditing);
    expect(screen.getByRole('button', { name: /^Use images as/ })).toHaveTextContent('References');
    expect(radios('Use images as')).toEqual(['References', 'Precise edit', 'Style']);
    expect(radios('Resolution')).toEqual(['1K', '1.5K', '2K', '2.5K']);
    pick('Use images as', 'Style');
    expect(radios('Resolution')).toEqual(['1K', '1.5K', '2K']);
  });

  it('hides the size for a precise edit and prices it from the image', () => {
    useDraftStore.setState({ references: [reference(1600, 1200)] });
    renderInterface(imageEditing);
    pick('Use images as', 'Precise edit');
    expect(screen.queryByRole('button', { name: /^Size/ })).toBeNull();
    expect(screen.getByText('Est. ≈ $0.007 / image · P-Image-2')).toBeInTheDocument();
  });

  it('refuses Max with a transparent background before anything is sent', async () => {
    renderInterface(textToImage);
    pick('Mode', 'Max');
    pick('Background', 'Transparent');
    fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'a glass bottle' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    expect(await screen.findByText('A transparent background runs in Cost, Speed or Quality mode, not Max.')).toBeInTheDocument();
  });
});

describe('Qwen-Image-3.5 on Runware', () => {
  const imageEditing = FEATURES.find((feature) => feature.id === 'image-editing')!;
  const CHIP: Record<string, RegExp> = { Resolution: /^Size/, Background: /^Background/, 'Use images as': /^Use images as/ };
  const group = (name: string) => {
    openChip(CHIP[name]);
    return screen.getByRole('radiogroup', { name });
  };
  const radios = (name: string) => within(group(name)).getAllByRole('radio').map((radio) => radio.textContent);
  const pick = (name: string, option: string) => fireEvent.click(within(group(name)).getByRole('radio', { name: option }));
  const reference = (n: number) => ({
    id: `ref-${n}`, file: new File([`x${n}`], `source-${n}.png`, { type: 'image/png' }), previewUrl: `blob:source-${n}`, width: 1600, height: 1200,
  });

  beforeEach(() => {
    useDraftStore.getState().reset();
    useAppStore.setState({ engine: 'runware', runwareApiKey: 'rw_test_key', runwareImageModel: 'alibaba:qwen-image@3.5' });
  });

  it('opens on 1K with an opaque background at $0.012, and 2K reads $0.024', () => {
    renderInterface(textToImage);
    expect(screen.getByRole('button', { name: /^Size/ })).toHaveTextContent('1K');
    expect(screen.getByRole('button', { name: /^Background/ })).toHaveTextContent('Opaque');
    expect(screen.getByText('Est. ≈ $0.012 / image · Qwen-Image-3.5')).toBeInTheDocument();
    expect(radios('Resolution')).toEqual(['1K', '2K']);
    expect(radios('Background')).toEqual(['Opaque', 'Transparent']);
    expect(screen.queryByRole('button', { name: /^Use images as/ })).toBeNull();
    pick('Resolution', '2K');
    expect(screen.getByText('Est. ≈ $0.024 / image · Qwen-Image-3.5')).toBeInTheDocument();
  });

  it('adds $0.008 for the attached image, and offers references or a consistent edit', async () => {
    // Image editing holds one image: 1K at $0.012 plus $0.008, the page's own $0.02 edit example.
    useDraftStore.setState({ references: [reference(1)] });
    renderInterface(imageEditing);
    expect(await screen.findByText('Est. ≈ $0.02 / image · Qwen-Image-3.5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Use images as/ })).toHaveTextContent('References');
    expect(radios('Use images as')).toEqual(['References', 'Consistent edit']);
    pick('Resolution', '2K');
    expect(screen.getByText('Est. ≈ $0.032 / image · Qwen-Image-3.5')).toBeInTheDocument();
  });

  it('refuses a consistent edit with a transparent background before anything is sent', async () => {
    useDraftStore.setState({ references: [reference(1)] });
    renderInterface(imageEditing);
    // The image is read before the press, as it would be after an upload.
    await screen.findByText('Est. ≈ $0.02 / image · Qwen-Image-3.5');
    pick('Use images as', 'Consistent edit');
    pick('Background', 'Transparent');
    fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'paint the bollard orange' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Image' }));
    expect(await screen.findByText(/A consistent edit keeps the image’s own background/)).toBeInTheDocument();
  });
});
