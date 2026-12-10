import type { AuthFailure } from './auth-failure';
import type { SessionStore, UserRecord, UserStore } from './auth-store';
import { type CurrentPasswordCheck, confirmCurrentPassword } from './current-password';
import { hashPassword } from './password-hashing';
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

function checkCurrentPassword(throttle: SignInThrottle, caller: PasswordChangeCaller, current: unknown): Promise<CurrentPasswordCheck> {
  return needsCurrentPassword(caller.user) ? confirmCurrentPassword(throttle, caller, current) : Promise.resolve('accepted');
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
