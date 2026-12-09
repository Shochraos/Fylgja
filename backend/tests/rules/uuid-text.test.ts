import { describe, expect, test } from 'bun:test';
import { isUuid } from '../../src/storage/uuid-text';

describe('isUuid', () => {
  test('accepts a uuid in either case', () => {
    expect(isUuid('00000000-0000-4000-8000-000000000000')).toBe(true);
    expect(isUuid('ABCDEF00-0000-4000-8000-00000000000A')).toBe(true);
  });

  test.each([
    '',
    'not-a-uuid',
    '00000000-0000-4000-8000-00000000000',
    '00000000-0000-4000-8000-0000000000000',
    '00000000000040008000000000000000',
  ])('rejects %p', (text) => {
    expect(isUuid(text)).toBe(false);
  });
});
