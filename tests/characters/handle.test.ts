// tests/characters/handle.test.ts
import { describe, expect, it } from 'vitest';

import { handleError, handleFromName, handleKey, isReservedHandle, isValidHandle, promptMentions, uniqueHandle } from '@/lib/characters/handle';

describe('handles', () => {
  it('accepts letters, digits and underscores', () => {
    for (const handle of ['Mara', 'mara_2', 'M', 'the_3rd_man', 'Imagery', 'image', 'actor', 'Video_Store']) expect(handleError(handle)).toBeNull();
  });

  it('refuses anything else, with a sentence to show', () => {
    expect(handleError('')).toMatch(/Add a handle/);
    expect(handleError('mara okafor')).toBe('A handle can use letters, digits and underscores only.');
    expect(handleError('mara-o')).toBe('A handle can use letters, digits and underscores only.');
    expect(handleError('@mara')).toBe('A handle can use letters, digits and underscores only.');
    expect(handleError('x'.repeat(33))).toBe('Use at most 32 characters for the handle.');
  });

  it('refuses handles that collide with vendor tokens, with any number and in any case', () => {
    for (const handle of ['Image1', 'image_1', 'Video1', 'Audio1', 'Element1', 'actor1', 'Image12', 'image_30', 'VIDEO_2', 'audio_9', 'element_3', 'Actor_7', 'IMAGE1']) {
      expect(isReservedHandle(handle)).toBe(true);
      expect(isValidHandle(handle)).toBe(false);
      expect(handleError(handle)).toBe(`@${handle} already means something to a Model. Choose a different handle.`);
    }
  });

  it('compares handles without regard to case', () => {
    expect(handleKey('Mara')).toBe(handleKey('mARA'));
  });

  it('suggests a handle from a name and steps aside from a vendor token', () => {
    expect(handleFromName('Mara Okafor')).toBe('Mara_Okafor');
    expect(handleFromName('  Zoë  ')).toBe('Zoe');
    expect(handleFromName('!!!')).toBe('character');
    expect(isValidHandle(handleFromName('Image 1'))).toBe(true);
    expect(isValidHandle(handleFromName('x'.repeat(80)))).toBe(true);
  });

  it('keeps both characters when a handle is taken, by adding a suffix', () => {
    expect(uniqueHandle('mara', [])).toBe('mara');
    expect(uniqueHandle('mara', ['Mara'])).toBe('mara_2');
    expect(uniqueHandle('Mara', ['mara', 'MARA_2'])).toBe('Mara_3');
    // `image_2` is a vendor token, so the suffix skips it.
    expect(uniqueHandle('image', ['image'])).toBe('image_x_2');
    expect(uniqueHandle('Actor', ['actor', 'actor_x_2'])).toBe('Actor_x_3');
    expect(uniqueHandle('x'.repeat(32), ['x'.repeat(32)])).toHaveLength(32);
  });

  it('reads @mentions at word boundaries only', () => {
    expect(promptMentions('@Mara meets @tomas_2, mail a@b.test, @@x, (@Anna)')).toEqual(['Mara', 'tomas_2', 'Anna']);
  });
});
