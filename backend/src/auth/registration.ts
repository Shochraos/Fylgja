import type { AuthFailure } from './auth-failure';
import type { SettingsStore, UserRecord, UserStore } from './auth-store';
import { type NewUserInput, parseNewUser } from './new-user-input';
import { hashPassword } from './password-hashing';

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
