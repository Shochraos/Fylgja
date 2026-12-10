import type { UserRecord } from './auth-store';
import { verifyPassword } from './password-hashing';
import type { SignInThrottle } from './sign-in-throttle';

export type CurrentPasswordCheck = 'accepted' | 'tooManyAttempts' | 'currentPasswordRejected';

export async function confirmCurrentPassword(
  throttle: SignInThrottle,
  { user, ip }: { readonly user: UserRecord; readonly ip: string },
  current: unknown,
): Promise<CurrentPasswordCheck> {
  if (user.passwordHash === null) return 'accepted';
  if (throttle.isBlocked(user.username, ip)) return 'tooManyAttempts';
  throttle.recordFailure(user.username, ip);
  if (typeof current !== 'string' || !(await verifyPassword(current, user.passwordHash))) return 'currentPasswordRejected';
  throttle.recordSuccess(user.username, ip);
  return 'accepted';
}
