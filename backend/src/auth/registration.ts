import type { AuthFailure, SettingsStore, UserRecord, UserStore } from './auth-store';
import { hashPassword } from './password-hashing';
import { isAcceptablePassword } from './password-policy';
import { normalizeUsername } from './username-policy';

const displayNameMaximum = 100;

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

function displayNameOf(value: unknown, username: string): string | undefined {
  if (value === undefined) return username;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const length = [...trimmed].length;
  return length >= 1 && length <= displayNameMaximum ? trimmed : undefined;
}

export function parseNewUser(input: NewUserInput): ValidNewUser | AuthFailure {
  const username = typeof input.username === 'string' ? normalizeUsername(input.username) : undefined;
  if (username === undefined) return 'usernameInvalid';
  if (typeof input.password !== 'string' || !isAcceptablePassword(input.password)) return 'passwordInvalid';
  const displayName = displayNameOf(input.displayName, username);
  if (displayName === undefined) return 'displayNameInvalid';
  return { username, password: input.password, displayName };
}

export async function registerLocalUser(
  deps: { readonly users: UserStore; readonly settings: SettingsStore; readonly now: Date },
  input: NewUserInput,
): Promise<UserRecord | AuthFailure> {
  if (!(await deps.settings.read()).registrationOpen) return 'registrationClosed';
  const parsed = parseNewUser(input);
  if (typeof parsed === 'string') return parsed;
  const passwordHash = await hashPassword(parsed.password);
  return deps.users.create({ username: parsed.username, displayName: parsed.displayName, passwordHash, isAdmin: false }, deps.now);
}
