import type { AuthFailure, SessionStore, UserRecord, UserStore } from './auth-store';
import { hashPassword, verifyPassword } from './password-hashing';
import { isAcceptablePassword } from './password-policy';

export interface PasswordChangeInput {
  readonly current?: unknown;
  readonly next: unknown;
}

function needsCurrentPassword(user: UserRecord): boolean {
  return !user.mustChangePassword && user.passwordHash !== null;
}

async function currentPasswordAccepted(user: UserRecord, current: unknown): Promise<boolean> {
  if (!needsCurrentPassword(user)) return true;
  if (typeof current !== 'string') return false;
  return verifyPassword(current, user.passwordHash);
}

export async function changePassword(
  deps: { readonly users: UserStore; readonly sessions: SessionStore; readonly now: Date },
  user: UserRecord,
  sessionId: string,
  input: PasswordChangeInput,
): Promise<'changed' | AuthFailure> {
  if (!(await currentPasswordAccepted(user, input.current))) return 'currentPasswordRejected';
  if (typeof input.next !== 'string' || !isAcceptablePassword(input.next)) return 'passwordInvalid';
  await deps.users.setPassword(user.id, await hashPassword(input.next), false, deps.now);
  await deps.sessions.removeAllForUser(user.id, sessionId);
  return 'changed';
}
