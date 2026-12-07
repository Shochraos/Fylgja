import { describe, expect, test } from 'bun:test';
import { parsePhoto, photoMaximumBytes } from '../src/profile/photo-data';

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d);
const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10);

function base64Of(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function pngOfLength(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set(png.subarray(0, 8));
  return bytes;
}

const invalid = { reason: 'photoInvalid' } as const;
const tooLarge = { reason: 'photoTooLarge' } as const;

describe('parsePhoto', () => {
  test('accepts a PNG declared as PNG', () => {
    expect(parsePhoto({ contentType: 'image/png', data: base64Of(png) })).toEqual({ photo: { contentType: 'image/png', bytes: png } });
  });

  test('accepts a JPEG declared as JPEG', () => {
    expect(parsePhoto({ contentType: 'image/jpeg', data: base64Of(jpeg) })).toEqual({ photo: { contentType: 'image/jpeg', bytes: jpeg } });
  });

  test('answers a plain Uint8Array', () => {
    const parsed = parsePhoto({ contentType: 'image/png', data: base64Of(png) });
    expect('photo' in parsed && parsed.photo.bytes.constructor).toBe(Uint8Array);
  });

  test('accepts exactly the maximum decoded size', () => {
    expect(photoMaximumBytes).toBe(2_097_152);
    const parsed = parsePhoto({ contentType: 'image/png', data: base64Of(pngOfLength(photoMaximumBytes)) });
    expect('photo' in parsed && parsed.photo.bytes.length).toBe(photoMaximumBytes);
  });

  test('answers photoTooLarge one byte above the maximum', () => {
    expect(parsePhoto({ contentType: 'image/png', data: base64Of(pngOfLength(photoMaximumBytes + 1)) })).toEqual(tooLarge);
  });

  test('answers photoTooLarge for a huge string without decoding it', () => {
    expect(parsePhoto({ contentType: 'image/png', data: 'A'.repeat(64 * 1024 * 1024) })).toEqual(tooLarge);
  });

  test.each<[string, unknown, unknown]>([
    ['PNG bytes declared as JPEG', 'image/jpeg', base64Of(png)],
    ['JPEG bytes declared as PNG', 'image/png', base64Of(jpeg)],
    ['GIF bytes', 'image/png', base64Of(new TextEncoder().encode('GIF89a'))],
    ['an empty image', 'image/png', ''],
    ['an unknown content type', 'image/gif', base64Of(png)],
    ['a missing content type', undefined, base64Of(png)],
    ['non-string data', 'image/png', 12],
    ['a data URL prefix', 'image/png', `data:image/png;base64,${base64Of(png)}`],
    ['a space', 'image/png', ` ${base64Of(png)}`],
    ['a newline', 'image/png', `${base64Of(png).slice(0, 8)}\n${base64Of(png).slice(8)}`],
    [
      'URL-safe characters',
      'image/png',
      base64Of(Uint8Array.of(...png, 0xfb, 0xff))
        .replaceAll('+', '-')
        .replaceAll('/', '_'),
    ],
    ['missing padding', 'image/png', base64Of(Uint8Array.of(...png, 0x01)).replace(/=+$/, '')],
    ['padding in the middle', 'image/png', `iVBO=${base64Of(png).slice(5)}`],
    ['three padding characters', 'image/png', `${base64Of(png).slice(0, -4)}A===`],
    ['non-zero bits under the padding', 'image/png', `${base64Of(Uint8Array.of(...png, 0x00)).slice(0, -3)}B==`],
  ])('answers photoInvalid for %s', (_case, contentType, data) => {
    expect(parsePhoto({ contentType, data })).toEqual(invalid);
  });
});
