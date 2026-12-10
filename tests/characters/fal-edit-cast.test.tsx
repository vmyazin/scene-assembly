// tests/characters/fal-edit-cast.test.tsx
/**
 * A cast on a fal.ai edit (spec, Phase 2 "Multi-character with Kling
 * Elements"): the strip appears in Edit video, Models without character
 * elements are disabled with the reason, the saved one is passed over, the
 * tray numbers the person's own elements after the cast's, and the submit
 * uploads the cast first with a plan that makes each character one element.
 *
 * No network: fal's client, the video probe and the slug model are mocked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fal = vi.hoisted(() => ({ submitFalJob: vi.fn(), uploadFalFiles: vi.fn(), cancelFalJob: vi.fn() }));
vi.mock('@/lib/fal/browser', () => fal);
vi.mock('@/lib/media/trim-video', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/media/trim-video')>();
  return { ...actual, trimVideoToLimit: vi.fn(async (file, dimensions) => ({ file, ...dimensions })) };
});
vi.mock('@/lib/timeline/probe', () => ({ probeDimensions: vi.fn().mockResolvedValue({ width: 1280, height: 720, durationSeconds: 5 }) }));
vi.mock('@/lib/micro-ai/browser', () => ({ requestPromptSlug: vi.fn().mockResolvedValue(null), requestExamplePrompt: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }) }));

import FalGenerationWorkspace from '@/components/FalGenerationWorkspace';
import { createMemoryCharacterStorage } from '@/lib/characters/memory-storage';
import type { Character } from '@/lib/characters/types';
import { useAccountStore } from '@/store/useAccountStore';
import { useAppStore } from '@/store/useAppStore';
import { useCastStore } from '@/store/useCastStore';
import { configureCharacterStorage, useCharacterStore } from '@/store/useCharacterStore';
import { useDraftStore } from '@/store/useDraftStore';
import { useFalJobsStore } from '@/store/useFalJobsStore';

import { MARA, TOMAS, character, view } from './fixtures';

vi.setConfig({ testTimeout: 20_000 });

function withBlobs(item: Character): Character {
  return { ...item, views: item.views.map((entry) => ({ ...entry, blob: new Blob([entry.id], { type: 'image/webp' }) })) };
}

const row = (label: string) => screen.getAllByRole('option').find((option) => option.textContent?.includes(label)) as HTMLElement;

function renderEdit() {
  return render(<FalGenerationWorkspace inputMode="edit" onBack={() => undefined} onOpenConnections={() => undefined} />);
}

beforeEach(() => {
  configureCharacterStorage(createMemoryCharacterStorage());
  useCharacterStore.setState({ browser: [MARA, TOMAS].map(withBlobs), hydrated: true, storageError: null, persisted: null, accountScope: null, account: undefined, accountError: null });
  useCastStore.getState().clear();
  useAccountStore.setState({ status: 'ready', session: null, epoch: 0, jobs: [], assets: [] });
  // A saved Model without character elements: a cast passes it over without overwriting it.
  useAppStore.setState({ falApiKey: 'fal-key', falVideoModel: 'kling-o3-standard-edit' });
  useDraftStore.setState({ prompt: '@Mara hands @tomas the umbrella.', references: [], controlValues: {} });
  useFalJobsStore.getState().clearJobs();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }));
  fal.uploadFalFiles.mockImplementation(async (_key: string, files: File[]) => files.map((_, index) => `https://v3.fal.media/files/up/${index}`));
  fal.submitFalJob.mockResolvedValue({ requestId: 'req-1' });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  useCastStore.getState().clear();
  useDraftStore.setState({ prompt: '', references: [], controlValues: {} });
  useFalJobsStore.getState().clearJobs();
});

describe('a cast on a fal.ai edit', () => {
  it('disables edits without character elements, with the reason, and selects one that has them', () => {
    renderEdit();

    expect(screen.getAllByTestId('cast-chip').map((chip) => chip.textContent)).toEqual([expect.stringContaining('Mara'), expect.stringContaining('Tomas')]);
    const standard = row('Kling O3 Standard Edit');
    expect(standard).toHaveAttribute('aria-disabled', 'true');
    expect(within(standard).getByText('No character elements. Remove Mara and Tomas from the scene to use this Model.')).toBeVisible();
    const pro = row('Kling O3 Pro Edit');
    expect(pro).not.toHaveAttribute('aria-disabled');
    expect(pro).toHaveAttribute('aria-selected', 'true');
    expect(within(pro).getByText('Characters')).toBeInTheDocument();
    // The saved choice is kept for when the cast is gone.
    expect(useAppStore.getState().falVideoModel).toBe('kling-o3-standard-edit');
  });

  it('numbers the person\'s own elements after the characters\', in the shared slot count', () => {
    renderEdit();
    const tray = screen.getByTestId('edit-elements');

    expect(within(tray).getByText(/@Element1 to @Element2 are the scene's characters\./)).toBeInTheDocument();
    expect(within(tray).getByText(/Address an element as @Element3\./)).toBeInTheDocument();
    expect(within(tray).getByText('2 of 4 reference slots used, 2 by characters.')).toBeInTheDocument();
    // Mara's outfit is not picked, so no image slot is taken; the person's own first image is @Image1.
    expect(screen.getByText(/Address them as @Image1/)).toBeInTheDocument();
  });

  it('says what a character with no angle becomes', () => {
    useCharacterStore.setState({ browser: [withBlobs(character({ id: 'anna', name: 'Anna', handle: 'anna', views: [view('anna-master', 'master')] }))] });
    useDraftStore.setState({ prompt: '@anna waves.' });
    renderEdit();

    expect(screen.getByRole('list', { name: 'Cast notes' })).toHaveTextContent('Anna has no angle views, so Anna goes as one reference image (@Image1), not an element.');
  });

  it('uploads the cast first and submits one element per character with the compiled prompt', async () => {
    renderEdit();
    fireEvent.change(screen.getByLabelText('Upload source video'), { target: { files: [new File(['clip'], 'source.mp4', { type: 'video/mp4' })] } });
    await screen.findByText(/source.mp4/);
    fireEvent.click(screen.getByRole('button', { name: /Generate edit/ }));

    await waitFor(() => expect(fal.submitFalJob).toHaveBeenCalledTimes(1));
    const uploaded = (fal.uploadFalFiles.mock.calls[0][1] as File[]).map((file) => file.name);
    expect(uploaded).toEqual([
      'Mara-master.webp', 'tomas-master.webp', 'Mara-three-quarter-left.webp', 'tomas-profile.webp',
      'Mara-three-quarter-right.webp', 'tomas-full-body.webp', 'Mara-profile.webp', 'source.mp4',
    ]);
    const sent = fal.submitFalJob.mock.calls[0][0];
    expect(sent).toMatchObject({
      modelId: 'kling-o3-pro-edit',
      inputMode: 'edit',
      editReferencePlan: { elements: [{ frontal: 0, angles: [2, 4, 6] }, { frontal: 1, angles: [3, 5] }] },
    });
    expect(sent.editReferencePlan.images).toBeUndefined();
    expect(sent.prompt).toBe([
      `Mara is @Element1. ${MARA.description}`,
      `Tomas is @Element2. ${TOMAS.description}`,
      'Mara (@Element1) hands Tomas (@Element2) the umbrella.',
    ].join('\n'));

    await waitFor(() => expect(useFalJobsStore.getState().jobs).toHaveLength(1));
    const job = useFalJobsStore.getState().jobs[0];
    // The job remembers what was typed and each character's views, so the result can be scored.
    expect(job.prompt).toBe(sent.prompt);
    expect(job.cast).toEqual({
      prompt: '@Mara hands @tomas the umbrella.',
      members: [
        { characterId: 'mara', name: 'Mara', handle: 'Mara', viewIds: ['mara-master', 'mara-left', 'mara-right', 'mara-profile'] },
        { characterId: 'tomas', name: 'Tomas', handle: 'tomas', viewIds: ['tomas-master', 'tomas-profile', 'tomas-body'] },
      ],
    });
  });

  it('starts one edit when Generate is pressed again while the characters\' images are read', async () => {
    renderEdit();
    fireEvent.change(screen.getByLabelText('Upload source video'), { target: { files: [new File(['clip'], 'source.mp4', { type: 'video/mp4' })] } });
    await screen.findByText(/source.mp4/);
    const generate = screen.getByRole('button', { name: /Generate edit/ });
    fireEvent.click(generate);
    fireEvent.click(generate);
    await waitFor(() => expect(fal.submitFalJob).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fal.submitFalJob).toHaveBeenCalledTimes(1);
    expect(fal.uploadFalFiles).toHaveBeenCalledTimes(1);
  });

  it('blocks a scene with more characters than the Model takes, before any upload', async () => {
    const extra = ['a', 'b', 'c'].map((id) => withBlobs(character({ id, name: id.toUpperCase(), handle: id, views: [view(`${id}-master`, 'master'), view(`${id}-left`, 'three-quarter-left')] })));
    useCharacterStore.setState({ browser: [MARA, TOMAS].map(withBlobs).concat(extra) });
    useDraftStore.setState({ prompt: '@Mara @tomas @a @b @c on a bench.' });
    renderEdit();

    expect(screen.getByRole('alert')).toHaveTextContent('This Model takes 4 elements and reference images together and the scene has 5 characters.');
    expect(within(row('Kling O3 Pro Edit')).getByText('Takes up to 4 characters. Remove 1 from the scene to use this Model.')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Upload source video'), { target: { files: [new File(['clip'], 'source.mp4', { type: 'video/mp4' })] } });
    await screen.findByText(/source.mp4/);
    fireEvent.click(screen.getByRole('button', { name: /Generate edit/ }));
    await waitFor(() => expect(screen.getAllByText(/the scene has 5 characters/).length).toBeGreaterThan(1));
    expect(fal.uploadFalFiles).not.toHaveBeenCalled();
  });

  it('shows no cast strip outside Edit video', () => {
    render(<FalGenerationWorkspace inputMode="text" onBack={() => undefined} onOpenConnections={() => undefined} />);
    expect(screen.queryByRole('group', { name: 'Cast' })).not.toBeInTheDocument();
  });
});
