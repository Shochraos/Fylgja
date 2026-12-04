import type { AuthFailure } from './auth-failure';
import type { UserRecord, UserStore } from './auth-store';
import { verifyPassword } from './password-hashing';
import type { SignInThrottle } from './sign-in-throttle';
import { normalizeUsername } from './username-policy';

export interface LocalSignInInput {
  readonly username: unknown;
  readonly password: unknown;
}

export async function signInLocally(
  deps: { readonly users: UserStore; readonly throttle: SignInThrottle },
  input: LocalSignInInput,
  ip: string,
): Promise<UserRecord | AuthFailure> {
  const password = typeof input.password === 'string' ? input.password : '';
  const username = typeof input.username === 'string' ? normalizeUsername(input.username) : undefined;
  if (username === undefined) {
    await verifyPassword(password, null);
    return 'credentialsRejected';
  }
  if (deps.throttle.isBlocked(username, ip)) return 'tooManyAttempts';
  deps.throttle.recordFailure(username, ip);
  const user = await deps.users.findByUsername(username);
  const verified = await verifyPassword(password, user?.passwordHash ?? null);
  if (user === undefined || !verified || typeof input.password !== 'string') return 'credentialsRejected';
  deps.throttle.recordSuccess(username, ip);
  return user.disabled ? 'accountDisabled' : user;
}
