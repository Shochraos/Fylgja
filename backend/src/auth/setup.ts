import type { AuthFailure } from './auth-failure';
import type { SetupStore, UserRecord } from './auth-store';
import { type NewUserInput, parseNewUser } from './new-user-input';
import { hashPassword } from './password-hashing';

export async function runSetup(
  deps: { readonly setup: SetupStore; readonly now: Date },
  input: NewUserInput,
): Promise<UserRecord | AuthFailure> {
  const parsed = parseNewUser(input);
  if (typeof parsed === 'string') return parsed;
  const passwordHash = await hashPassword(parsed.password);
  return deps.setup.createFirstAdmin({ username: parsed.username, displayName: parsed.displayName, passwordHash }, deps.now);
}
