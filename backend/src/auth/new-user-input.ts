import type { AuthFailure } from './auth-failure';
import { parseDisplayName } from './display-name';
import { isAcceptablePassword } from './password-policy';
import { normalizeUsername } from './username-policy';

export { displayNameMaximum } from './display-name';

export interface NewUserInput {
  readonly username: unknown;
  readonly password: unknown;
  readonly displayName?: unknown;
}

export interface ValidNewUser {
  readonly username: string;
  readonly password: string;
  readonly displayName: string;
}

export function parseNewUser(input: NewUserInput): ValidNewUser | AuthFailure {
  const username = typeof input.username === 'string' ? normalizeUsername(input.username) : undefined;
  if (username === undefined) return 'usernameInvalid';
  if (typeof input.password !== 'string' || !isAcceptablePassword(input.password)) return 'passwordInvalid';
  const parsed = input.displayName === undefined ? { displayName: username } : parseDisplayName(input.displayName);
  if ('reason' in parsed) return parsed.reason;
  return { username, password: input.password, displayName: parsed.displayName };
}
