import { describe, expect, test } from 'bun:test';
import type { AuthFailure } from '../../src/auth/auth-failure';
import { displayNameMaximum } from '../../src/auth/display-name';
import { type NewUserInput, parseNewUser } from '../../src/auth/new-user-input';

const password = 'correct horse battery';

describe('parseNewUser', () => {
  test('normalizes the username and defaults the display name to it', () => {
    expect(parseNewUser({ username: ' Admin ', password })).toEqual({ username: 'admin', password, displayName: 'admin' });
  });

  test('trims the display name and accepts the maximum length in characters', () => {
    const long = 'ä'.repeat(displayNameMaximum);
    expect(parseNewUser({ username: 'admin', password, displayName: '  Ada Admin  ' })).toMatchObject({ displayName: 'Ada Admin' });
    expect(parseNewUser({ username: 'admin', password, displayName: ` ${long} ` })).toMatchObject({ displayName: long });
  });

  test('keeps the password unchanged', () => {
    expect(parseNewUser({ username: 'admin', password: `  ${password}  ` })).toMatchObject({ password: `  ${password}  ` });
  });

  test.each<[string, NewUserInput, AuthFailure]>([
    ['a too short username', { username: 'ab', password }, 'usernameInvalid'],
    ['a non-string username', { username: 7, password }, 'usernameInvalid'],
    ['a too short password', { username: 'admin', password: 'short' }, 'passwordInvalid'],
    ['a non-string password', { username: 'admin', password: undefined }, 'passwordInvalid'],
    ['an empty display name', { username: 'admin', password, displayName: '' }, 'displayNameInvalid'],
    ['a blank display name', { username: 'admin', password, displayName: '   ' }, 'displayNameInvalid'],
    ['a too long display name', { username: 'admin', password, displayName: 'x'.repeat(displayNameMaximum + 1) }, 'displayNameInvalid'],
    ['a non-string display name', { username: 'admin', password, displayName: null }, 'displayNameInvalid'],
  ])('rejects %s', (_case, input, reason) => {
    expect(parseNewUser(input)).toBe(reason);
  });
});
