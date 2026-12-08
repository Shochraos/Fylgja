import { expect, test } from 'bun:test';
import { usernameInput } from '../../src/http/username-input';

test('a typed username is trimmed and takes 1 to 64 characters', () => {
  expect(usernameInput.safeParse('  Bob ').data).toBe('Bob');
  expect(usernameInput.safeParse('b'.repeat(64)).success).toBe(true);
  for (const value of ['', '   ', 'b'.repeat(65), 7, null]) expect(usernameInput.safeParse(value).success).toBe(false);
});
