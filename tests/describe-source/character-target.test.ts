// tests/describe-source/character-target.test.ts
/**
 * The Describe-source helper with a character target: the wizard's Look step
 * drafts a face description from the master image (spec, "Look").
 */
import { describe, expect, it } from 'vitest';

import { parseDescribeRequest } from '@/lib/describe-source/contract';
import { describeSourceTask, validateCharacterDescription } from '@/lib/describe-source/prompt';

const part = { mimeType: 'image/png', data: 'AQIDBA==', label: 'Master image' };

describe('describe-source character target', () => {
  it('is accepted by the request contract', () => {
    const parsed = parseDescribeRequest({ target: 'character', parts: [part] });
    expect(parsed.ok && parsed.request.target).toBe('character');
    // An unknown target still falls back to video.
    const other = parseDescribeRequest({ target: 'portrait', parts: [part] });
    expect(other.ok && other.request.target).toBe('video');
  });

  it('asks for face, hair and build only, and not for clothing, setting or who it is', () => {
    const task = describeSourceTask([part], 'character');
    expect(task.user).toMatch(/face, hair and build/);
    expect(task.system).toMatch(/clothing/i);
    expect(task.system).toMatch(/identi|name/i);
    expect(task.validate).toBe(validateCharacterDescription);
    expect(describeSourceTask([part], 'video').system).not.toBe(task.system);
  });

  it('keeps a description of a plausible length and drops what is not one', () => {
    const good = 'A woman in her early thirties with short, dark, wavy hair, a narrow face, high cheekbones, brown eyes and a slight build.';
    expect(validateCharacterDescription(`Description: "${good}"`)).toBe(good);
    expect(validateCharacterDescription('A woman with dark hair.')).toBeNull();
    expect(validateCharacterDescription(Array.from({ length: 140 }, () => 'word').join(' '))).toBeNull();
  });
});
