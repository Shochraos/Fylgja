import { expect, test } from 'bun:test';
import type { AdminChange, UserAdminStore, UserDeletion, UserRecord } from '../../src/auth/auth-store';
import { verifyPassword } from '../../src/auth/password-hashing';
import { isAcceptablePassword } from '../../src/auth/password-policy';
import {
  type AdminState,
  deleteUser,
  generateTemporaryPassword,
  leavesNoActiveAdmin,
  resetPassword,
  setAdmin,
  setDisabled,
} from '../../src/auth/user-administration';

const now = new Date('2026-12-04T10:00:00.000Z');
const actorId = '00000000-0000-4000-8000-000000000001';
const targetId = '00000000-0000-4000-8000-000000000002';

const actor: UserRecord = {
  id: actorId,
  username: 'root',
  displayName: 'Root',
  passwordHash: null,
  isAdmin: true,
  disabled: false,
  mustChangePassword: false,
  createdAt: now,
  passwordChangedAt: null,
};

class RecordingStore implements UserAdminStore {
  readonly calls: string[] = [];
  hashes: string[] = [];
  change: AdminChange = 'done';
  deletion: UserDeletion = 'done';
  reset: 'done' | 'notFound' = 'done';

  list() {
    return Promise.resolve([]);
  }

  setAdmin(id: string, admin: boolean) {
    this.calls.push(`admin ${id} ${admin}`);
    return Promise.resolve(this.change);
  }

  setDisabled(id: string, disabled: boolean) {
    this.calls.push(`disabled ${id} ${disabled}`);
    return Promise.resolve(this.change);
  }

  resetPassword(id: string, hash: string) {
    this.calls.push(`reset ${id}`);
    this.hashes.push(hash);
    return Promise.resolve(this.reset);
  }

  deleteUser(id: string) {
    this.calls.push(`delete ${id}`);
    return Promise.resolve(this.deletion);
  }
}

function admin(id: string, active = true): AdminState {
  return { id, isAdmin: true, active };
}

test('generates a 20 character base64url temporary password that the policy accepts', () => {
  const seen = new Set<string>();
  for (let round = 0; round < 50; round += 1) {
    const password = generateTemporaryPassword();
    expect(password).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(isAcceptablePassword(password)).toBe(true);
    seen.add(password);
  }
  expect(seen.size).toBe(50);
});

test('leavesNoActiveAdmin counts the other active admins', () => {
  const target = admin(targetId);
  expect(leavesNoActiveAdmin([target], target, { ...target, isAdmin: false })).toBe(true);
  expect(leavesNoActiveAdmin([target], target, { ...target, active: false })).toBe(true);
  expect(leavesNoActiveAdmin([target], target, null)).toBe(true);
  expect(leavesNoActiveAdmin([target, admin(actorId, false)], target, null)).toBe(true);
  expect(leavesNoActiveAdmin([target, admin(actorId)], target, null)).toBe(false);
  expect(leavesNoActiveAdmin([target], target, target)).toBe(false);
  const user = { id: targetId, isAdmin: false, active: true };
  expect(leavesNoActiveAdmin([], user, null)).toBe(false);
  expect(leavesNoActiveAdmin([], admin(targetId, false), null)).toBe(false);
});

test('refuses self disable and self delete before the store', async () => {
  const store = new RecordingStore();
  const deps = { store, now };
  expect(await setDisabled(deps, actor, actorId, true)).toBe('selfAction');
  expect(await deleteUser(deps, actor, actorId)).toBe('selfAction');
  const lettered = { ...actor, id: '0000000a-0000-4000-8000-00000000000b' };
  expect(await setDisabled(deps, lettered, lettered.id.toUpperCase(), true)).toBe('selfAction');
  expect(await deleteUser(deps, lettered, lettered.id.toUpperCase())).toBe('selfAction');
  expect(store.calls).toEqual([]);
  expect(await setDisabled(deps, actor, actorId, false)).toBe('done');
  expect(await setAdmin(deps, actorId, false)).toBe('done');
  expect(store.calls).toEqual([`disabled ${actorId} false`, `admin ${actorId} false`]);
});

test('passes store outcomes through', async () => {
  const store = new RecordingStore();
  const deps = { store, now };
  store.change = 'lastAdmin';
  store.deletion = 'syncRunning';
  expect(await setAdmin(deps, targetId, false)).toBe('lastAdmin');
  expect(await setDisabled(deps, actor, targetId, true)).toBe('lastAdmin');
  expect(await deleteUser(deps, actor, targetId)).toBe('syncRunning');
  store.change = 'notFound';
  expect(await setAdmin(deps, targetId, true)).toBe('notFound');
});

test('refuses a non-boolean admin flag', async () => {
  const store = new RecordingStore();
  for (const value of [undefined, 'true', 1, null]) expect(await setAdmin({ store, now }, targetId, value)).toBe('invalidRequest');
  expect(store.calls).toEqual([]);
});

test('resets a password to a fresh temporary password stored only as a hash', async () => {
  const store = new RecordingStore();
  const result = await resetPassword({ store, now }, targetId);
  if (typeof result === 'string') throw new Error(result);
  const [hash] = store.hashes;
  expect(hash).toStartWith('$argon2id$');
  expect(hash).not.toContain(result.temporaryPassword);
  expect(await verifyPassword(result.temporaryPassword, hash ?? null)).toBe(true);
  store.reset = 'notFound';
  expect(await resetPassword({ store, now }, targetId)).toBe('notFound');
});
