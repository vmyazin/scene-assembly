import { describe, expect, it } from 'vitest';

import { imageSize } from '@/lib/characters/image-size';

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

describe('imageSize', () => {
  it('reads a PNG header', () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
    expect(imageSize(png)).toEqual({ mimeType: 'image/png', width: 1, height: 1 });
  });
  it('reads a JPEG past its APP segments to the frame header', () => {
    const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    expect(imageSize(jpeg)).toEqual({ mimeType: 'image/jpeg', width: 1280, height: 720 });
  });
  it('reads the three WebP forms', () => {
    const riff = (chunk: string, body: number[]) => bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'), ...ascii(chunk), 0, 0, 0, 0, ...body, ...new Array(16).fill(0));
    expect(imageSize(riff('VP8X', [0, 0, 0, 0, 0xff, 0x03, 0x00, 0xff, 0x01, 0x00]))).toEqual({ mimeType: 'image/webp', width: 1024, height: 512 });
    expect(imageSize(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x00, 0x04, 0x00, 0x02]))).toEqual({ mimeType: 'image/webp', width: 1024, height: 512 });
    // VP8L: 14-bit width-1 and height-1 packed after the 0x2f signature.
    const bits = (1023) | (511 << 14);
    expect(imageSize(riff('VP8L', [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff]))).toEqual({ mimeType: 'image/webp', width: 1024, height: 512 });
  });
  it('is null for anything else', () => {
    expect(imageSize(new Uint8Array(40))).toBeNull();
    expect(imageSize(bytes(...ascii('GIF89a'), 1, 0, 1, 0))).toBeNull();
    expect(imageSize(bytes(0xff, 0xd8, 0xff, 0xda, 0, 4))).toBeNull();
  });
});
