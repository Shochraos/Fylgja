import type { UserAdminStore, UserRecord } from './auth-store';
import { hashPassword } from './password-hashing';

export type AdminFailure = 'notFound' | 'lastAdmin' | 'selfAction' | 'syncRunning' | 'invalidRequest';

export interface AdminDeps {
  readonly store: UserAdminStore;
  readonly now: Date;
}

export interface AdminState {
  readonly id: string;
  readonly isAdmin: boolean;
  readonly active: boolean;
}

const temporaryPasswordBytes = 15;

export function generateTemporaryPassword(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(temporaryPasswordBytes))).toString('base64url');
}

export function leavesNoActiveAdmin(admins: readonly AdminState[], target: AdminState, after: AdminState | null): boolean {
  const wasActiveAdmin = target.isAdmin && target.active;
  const staysActiveAdmin = after?.isAdmin === true && after.active;
  if (!wasActiveAdmin || staysActiveAdmin) return false;
  return !admins.some((admin) => admin.id !== target.id && admin.isAdmin && admin.active);
}

function isSelf(actor: UserRecord, targetId: string): boolean {
  return actor.id.toLowerCase() === targetId.toLowerCase();
}

export async function setAdmin(deps: AdminDeps, targetId: string, admin: unknown): Promise<'done' | AdminFailure> {
  if (typeof admin !== 'boolean') return 'invalidRequest';
  return deps.store.setAdmin(targetId, admin, deps.now);
}

export async function setDisabled(deps: AdminDeps, actor: UserRecord, targetId: string, disabled: boolean): Promise<'done' | AdminFailure> {
  if (disabled && isSelf(actor, targetId)) return 'selfAction';
  return deps.store.setDisabled(targetId, disabled, deps.now);
}

export async function resetPassword(deps: AdminDeps, targetId: string): Promise<{ readonly temporaryPassword: string } | 'notFound'> {
  const temporaryPassword = generateTemporaryPassword();
  const result = await deps.store.resetPassword(targetId, await hashPassword(temporaryPassword), deps.now);
  return result === 'done' ? { temporaryPassword } : result;
}

export async function deleteUser(deps: AdminDeps, actor: UserRecord, targetId: string): Promise<'done' | AdminFailure> {
  if (isSelf(actor, targetId)) return 'selfAction';
  return deps.store.deleteUser(targetId, deps.now);
}
