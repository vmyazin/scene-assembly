// tests/models/vote-pickers.test.tsx
// Every ModelListbox usage lists its models best-voted first.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import FalGenerationWorkspace from '@/components/FalGenerationWorkspace';
import GenerationInterface from '@/components/GenerationInterface';
import KieGenerationWorkspace from '@/components/KieGenerationWorkspace';
import ProviderVideoWorkspace from '@/components/ProviderVideoWorkspace';
import { FAL_IMAGE_MODELS, modelsForFalMode } from '@/lib/fal/catalog';
import { modelsForKieMode } from '@/lib/kie/catalog';
import { modelsFor } from '@/lib/providers/catalog';
import type { GalleryRecord } from '@/lib/gallery/storage';
import type { Rating } from '@/lib/results/rating';
import { useAccountStore } from '@/store/useAccountStore';
import { useAppStore } from '@/store/useAppStore';
import { useDraftStore } from '@/store/useDraftStore';
import { useGalleryStore } from '@/store/useGalleryStore';
import { FEATURES } from '@/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/micro-ai/browser', () => ({ requestPromptSlug: vi.fn().mockResolvedValue(null), requestExamplePrompt: vi.fn() }));

const names = () => within(screen.getByRole('listbox', { name: 'Model' })).getAllByRole('option').map((o) => o.querySelector('.model-listbox-name-text')?.textContent);
const rec = (provider: string, modelId: string, rating: Rating, n = 0): GalleryRecord =>
  ({ id: `${provider}-${modelId}-${n}`, kind: 'video', createdAt: n, prompt: '', provider, modelId, controlValues: {}, mimeType: 'video/mp4', bytes: 0, rating });
const vote = (records: GalleryRecord[]) => act(() => { useGalleryStore.setState({ records, hydrated: true }); });

beforeEach(() => {
  useAccountStore.setState({ status: 'ready', session: null, epoch: 0, jobs: [], assets: [] });
  useGalleryStore.setState({ records: [], hydrated: true, storageError: null });
  useDraftStore.getState().reset();
  useAppStore.setState({ kieApiKey: 'k', falApiKey: 'id:secret', runwareApiKey: 'rw', apiKey: 'g' });
});
afterEach(() => vi.clearAllMocks());

describe('provider video picker (edit mode, like the Runware edit workspace)', () => {
  const renderIt = () => render(<ProviderVideoWorkspace provider="runware" label="Runware" inputMode="edit" onBack={() => {}} onOpenConnections={() => {}} />);
  const catalog = modelsFor('runware', 'video').filter((m) => m.modes.includes('edit'));

  it('moves the voted model to the top and live-updates when a rating changes', () => {
    renderIt();
    const before = names();
    expect(before).toEqual(catalog.filter((m) => !m.deprecated).map((m) => m.label).filter((l) => before.includes(l)));
    const last = catalog.filter((m) => before.includes(m.label)).at(-1)!;
    vote([rec('runware', last.id, 'great')]);
    expect(names()[0]).toBe(last.label);
    expect(names().slice(1)).toEqual(before.filter((l) => l !== last.label));
    vote([rec('runware', last.id, 'down')]);
    expect(names().at(-1)).toBe(last.label);
    // A vote under another provider with the same id changes nothing here.
    vote([rec('comet', last.id, 'great')]);
    expect(names()).toEqual(before);
  });

  it('filters the sorted list when searching', () => {
    renderIt();
    const before = names();
    const last = catalog.filter((m) => before.includes(m.label)).at(-1)!;
    vote([rec('runware', last.id, 'great')]);
    const term = last.label.slice(0, 4).toLowerCase();
    fireEvent.change(screen.getByRole('searchbox', { name: /search/i }), { target: { value: term } });
    expect(names()[0]).toBe(last.label);
    expect(names().every((n) => `${n}`.toLowerCase().includes(term))).toBe(true);
  });
});

describe('fal video picker', () => {
  it('sorts by votes', () => {
    render(<FalGenerationWorkspace inputMode="text" onBack={() => {}} onOpenConnections={() => {}} />);
    const before = names();
    const target = modelsForFalMode('video', 'text').find((m) => m.label === before.at(-1))!;
    vote([rec('fal', target.id, 'good')]);
    expect(names()).toEqual([target.label, ...before.slice(0, -1)]);
  });
});

describe('Kie picker', () => {
  it('sorts by votes', () => {
    render(<KieGenerationWorkspace mediaType="video" inputMode="text" onBack={() => {}} onOpenConnections={() => {}} />);
    const before = names();
    const target = modelsForKieMode('video', 'text').find((m) => m.label === before.at(-1))!;
    vote([rec('kie', target.id, 'great')]);
    expect(names()).toEqual([target.label, ...before.slice(0, -1)]);
  });
});

describe('image rails', () => {
  const feature = FEATURES.find((f) => f.id === 'text-to-image')!;
  const renderIt = () => render(
    <QueryClientProvider client={new QueryClient()}>
      <GenerationInterface feature={feature} apiKey="g" onBack={() => {}} onOpenConnections={() => {}} />
    </QueryClientProvider>
  );

  it('orders the fal image rack by votes', () => {
    useAppStore.setState({ engine: 'fal', falApiKey: 'id:secret' });
    renderIt();
    const before = names();
    const target = FAL_IMAGE_MODELS.find((m) => m.label === before.at(-1))!;
    vote([{ ...rec('fal', target.id, 'great'), kind: 'image' }]);
    expect(names()[0]).toBe(target.label);
  });

  it('orders an aggregator image rack by votes', () => {
    useAppStore.setState({ engine: 'runware', runwareApiKey: 'rw' });
    renderIt();
    const before = names();
    const target = modelsFor('runware', 'image').find((m) => m.label === before.at(-1))!;
    vote([{ ...rec('runware', target.id, 'great'), kind: 'image' }]);
    expect(names()[0]).toBe(target.label);
  });
});
