// tests/models/retirement.test.tsx
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ModelListbox from '@/components/ModelListbox';
import { describeModels } from '@/lib/account/model-schema';
import { hasRetired, hideRetiredModels, retirementBadge } from '@/lib/models/retired';
import { PROVIDER_VIDEO_COLUMNS, providerVideoSpecs } from '@/lib/models/listbox-specs';
import { DEFAULT_MODELS, findModel, modelsFor } from '@/lib/providers/catalog';
import { withModelSale } from '@/lib/providers/model-promotions';

afterEach(() => vi.useRealTimers());

const WAN_26_FLASH = 'alibaba:wan@2.6-flash';
const WAN_30 = 'alibaba:wan@3.0';
/** Runware: "Removal on February 28, 2027 at 16:00 UTC" = Mon Feb 28 2027 00:00 UTC+8 = Sun Feb 28 13:00 in São Paulo (UTC−3, no DST). */
const REMOVED_AT = Date.parse('2027-03-01T00:00:00+08:00');

describe('Wan 2.6 Flash retirement', () => {
  const model = findModel('runware', WAN_26_FLASH)!;

  it('stores Runware’s removal instant exactly, and names Wan 3.0 as the replacement', () => {
    expect(REMOVED_AT).toBe(Date.parse('2027-02-28T16:00:00Z'));
    expect(REMOVED_AT).toBe(Date.parse('2027-02-28T13:00:00-03:00'));
    expect(model.retirement).toEqual({ at: REMOVED_AT, label: 'Feb 28', replacedBy: WAN_30 });
    expect(findModel('runware', WAN_30)?.label).toBe('Wan 3.0');
  });

  it('stays runnable and unchanged otherwise: not deprecated, same price, still image-to-video', () => {
    expect(model.deprecated).toBeUndefined();
    expect(model.modes).toEqual(['image']);
    expect(model.rate).toEqual({ usdByResolution: { '720p': 0.025 }, per: 'second' });
    expect(model.note).toMatch(/Wan 3\.0/);
    expect(withModelSale(model)).toBe(model);
    expect(modelsFor('runware', 'video').some((entry) => entry.id === WAN_26_FLASH)).toBe(true);
    expect(DEFAULT_MODELS.runware.video).not.toBe(WAN_26_FLASH);
  });

  it('reads "Retiring Feb 28" with a tooltip that names Wan 3.0, until the removal instant', () => {
    const badge = retirementBadge(model, 'Wan 3.0', REMOVED_AT - 1);
    expect(badge?.label).toBe('Retiring Feb 28');
    expect(badge?.title).toBe('The vendor removes this model on Feb 28. Use Wan 3.0 instead. It still runs until then.');
    expect(retirementBadge(model, undefined, Date.parse('2026-12-07T00:00:00Z'))?.title).toBe('The vendor removes this model on Feb 28. It still runs until then.');
    expect(retirementBadge(model, 'Wan 3.0', REMOVED_AT)).toBeNull();
    // A model with no dated removal gets no badge.
    expect(retirementBadge(findModel('runware', WAN_30)!, undefined)).toBeNull();
  });

  it('is listed to a new visitor now, and hidden from one only once removed unless selected', () => {
    const list = modelsFor('runware', 'video');
    const ids = (selected: string | undefined, at: number) => hideRetiredModels(list, selected, at).map((entry) => entry.id);
    expect(ids(undefined, Date.parse('2026-12-07T00:00:00Z'))).toContain(WAN_26_FLASH);
    expect(ids(undefined, REMOVED_AT - 1)).toContain(WAN_26_FLASH);
    expect(ids(undefined, REMOVED_AT)).not.toContain(WAN_26_FLASH);
    expect(ids(WAN_26_FLASH, REMOVED_AT + 86_400_000)).toContain(WAN_26_FLASH);
    expect(hasRetired(model, REMOVED_AT - 1)).toBe(false);
    expect(hasRetired(model, REMOVED_AT)).toBe(true);
    expect(hasRetired({}, REMOVED_AT)).toBe(false);
  });

  it('uses the real clock when none is passed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(REMOVED_AT - 1000);
    expect(hideRetiredModels(modelsFor('runware', 'video'), undefined).map((entry) => entry.id)).toContain(WAN_26_FLASH);
    expect(retirementBadge(model, 'Wan 3.0')?.label).toBe('Retiring Feb 28');
    vi.setSystemTime(REMOVED_AT);
    expect(hideRetiredModels(modelsFor('runware', 'video'), undefined).map((entry) => entry.id)).not.toContain(WAN_26_FLASH);
    expect(retirementBadge(model, 'Wan 3.0')).toBeNull();
  });

  it('is told to agents as an ISO instant with the replacement, and dropped at the instant', () => {
    const before = REMOVED_AT - 1;
    const descriptor = describeModels(['runware'], before).find((entry) => entry.modelId === WAN_26_FLASH)!;
    expect(descriptor.retiresAt).toBe('2027-02-28T16:00:00.000Z');
    expect(descriptor.replacedBy).toBe(WAN_30);
    expect(descriptor.deprecated).toBeUndefined();
    expect(describeModels(['runware'], before).find((entry) => entry.modelId === WAN_30)!.retiresAt).toBeUndefined();
    // Runware no longer serves it, so agents are not offered it.
    expect(describeModels(['runware'], REMOVED_AT).some((entry) => entry.modelId === WAN_26_FLASH)).toBe(false);
  });
});

describe('the Retiring badge in the picker', () => {
  const rowFor = (id: string, successor?: string) => {
    const entry = findModel('runware', id)!;
    return {
      id: entry.id,
      label: entry.label,
      retiring: retirementBadge(entry, successor, Date.parse('2026-12-07T00:00:00Z')),
      cells: providerVideoSpecs(entry, 'image'),
    };
  };

  it('draws “Retiring Feb 28” beside Wan 2.6 Flash only, outside its accessible name', () => {
    render(
      <ModelListbox
        label="Model"
        accent="video"
        columns={PROVIDER_VIDEO_COLUMNS}
        rows={[rowFor(WAN_26_FLASH, 'Wan 3.0'), rowFor('lightricks:ltx@2.5-fast')]}
        value={WAN_26_FLASH}
        onChange={() => {}}
      />
    );
    const option = screen.getByRole('option', { name: 'Wan 2.6 Flash' });
    expect(option).toHaveAccessibleName('Wan 2.6 Flash');
    const badge = option.querySelector('.model-listbox-badge');
    expect(badge?.textContent).toBe('Retiring Feb 28');
    expect(badge).toHaveAttribute('data-tone', 'warn');
    expect(badge).toHaveAttribute('title', expect.stringContaining('Use Wan 3.0 instead'));
    // The pointer is in the row’s spoken description, since the pill is aria-hidden.
    const described = document.getElementById(option.getAttribute('aria-describedby')!);
    expect(described?.textContent).toMatch(/Use Wan 3\.0 instead/);
    expect(screen.getByRole('option', { name: /LTX/ }).querySelector('.model-listbox-badge')).toBeNull();
    // It is not the "deprecated" badge: it stays runnable.
    expect(option.textContent).not.toContain('deprecated');
  });
});
