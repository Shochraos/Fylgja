import { describe, expect, test } from 'bun:test';
import { photoFormatOf } from '../../src/profile/photo-format';

describe('photoFormatOf', () => {
  test('detects PNG by its signature', () => {
    expect(photoFormatOf(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00))).toBe('image/png');
  });

  test('detects JPEG by its signature', () => {
    expect(photoFormatOf(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(photoFormatOf(Uint8Array.of(0xff, 0xd8, 0xff))).toBe('image/jpeg');
  });

  test.each<[string, Uint8Array]>([
    ['GIF', new TextEncoder().encode('GIF89a')],
    ['a truncated PNG signature', Uint8Array.of(0x89, 0x50, 0x4e)],
    ['a truncated JPEG signature', Uint8Array.of(0xff, 0xd8)],
    ['no bytes', new Uint8Array()],
  ])('answers undefined for %s', (_case, bytes) => {
    expect(photoFormatOf(bytes)).toBeUndefined();
  });
});
