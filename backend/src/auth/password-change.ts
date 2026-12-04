import type { AuthFailure } from './auth-failure';
import type { SessionStore, UserRecord, UserStore } from './auth-store';
import { hashPassword, verifyPassword } from './password-hashing';
import { isAcceptablePassword } from './password-policy';
import type { SignInThrottle } from './sign-in-throttle';

export interface PasswordChangeInput {
  readonly current?: unknown;
  readonly next: unknown;
}

export interface PasswordChangeDeps {
  readonly users: UserStore;
  readonly sessions: SessionStore;
  readonly throttle: SignInThrottle;
  readonly now: Date;
}

export interface PasswordChangeCaller {
  readonly user: UserRecord;
  readonly sessionId: string;
  readonly ip: string;
}

function needsCurrentPassword(user: UserRecord): boolean {
  return !user.mustChangePassword && user.passwordHash !== null;
}

async function checkCurrentPassword(
  throttle: SignInThrottle,
  { user, ip }: PasswordChangeCaller,
  current: unknown,
): Promise<'accepted' | AuthFailure> {
  if (!needsCurrentPassword(user)) return 'accepted';
  if (throttle.isBlocked(user.username, ip)) return 'tooManyAttempts';
  throttle.recordFailure(user.username, ip);
  if (typeof current !== 'string' || !(await verifyPassword(current, user.passwordHash))) return 'currentPasswordRejected';
  throttle.recordSuccess(user.username, ip);
  return 'accepted';
}

export async function changePassword(
  deps: PasswordChangeDeps,
  caller: PasswordChangeCaller,
  input: PasswordChangeInput,
): Promise<'changed' | AuthFailure> {
  const checked = await checkCurrentPassword(deps.throttle, caller, input.current);
  if (checked !== 'accepted') return checked;
  if (typeof input.next !== 'string' || !isAcceptablePassword(input.next)) return 'passwordInvalid';
  await deps.users.setPassword(caller.user.id, await hashPassword(input.next), false, deps.now);
  await deps.sessions.removeAllForUser(caller.user.id, caller.sessionId);
  return 'changed';
}
