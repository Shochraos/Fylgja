import type { AuthFailure } from './auth-failure';
import type { SettingsStore, SetupStore, UserRecord, UserStore } from './auth-store';
import { type NewUserInput, parseNewUser } from './new-user-input';
import { hashPassword } from './password-hashing';

export async function isRegistrationOpen(deps: { readonly settings: SettingsStore; readonly setup: SetupStore }): Promise<boolean> {
  return (await deps.settings.read()).registrationOpen && !(await deps.setup.isNeeded());
}

export async function registerLocalUser(
  deps: { readonly users: UserStore; readonly settings: SettingsStore; readonly setup: SetupStore; readonly now: Date },
  input: NewUserInput,
): Promise<UserRecord | AuthFailure> {
  if (!(await isRegistrationOpen(deps))) return 'registrationClosed';
  const parsed = parseNewUser(input);
  if (typeof parsed === 'string') return parsed;
  const passwordHash = await hashPassword(parsed.password);
  return deps.users.create({ username: parsed.username, displayName: parsed.displayName, passwordHash, isAdmin: false }, deps.now);
}
