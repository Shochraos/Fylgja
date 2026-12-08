import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { NewUser, UserRecord, UserStore } from '../../src/auth/auth-store';
import { signInLocally } from '../../src/auth/local-sign-in';
import { hashPassword } from '../../src/auth/password-hashing';
import { SignInThrottle } from '../../src/auth/sign-in-throttle';

const password = 'correct horse battery';
const ip = '192.0.2.1';
const createdAt = new Date('2026-12-04T10:00:00.000Z');

let passwordHash = '';

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

function user(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    username: 'alice',
    displayName: 'Alice',
    passwordHash,
    isAdmin: false,
    disabled: false,
    mustChangePassword: false,
    createdAt,
    passwordChangedAt: null,
    ...overrides,
  };
}

function usersWith(...records: UserRecord[]): UserStore {
  return {
    findByUsername: async (username: string) => records.find((record) => record.username === username),
    findById: async (id: string) => records.find((record) => record.id === id),
    create: async (_input: NewUser) => 'usernameTaken',
    setPassword: async () => undefined,
    setDisplayName: async () => undefined,
  };
}

function freshThrottle(): SignInThrottle {
  return new SignInThrottle(() => 0);
}

let verify: ReturnType<typeof spyOn<typeof Bun.password, 'verify'>> | undefined;

function countVerifies() {
  verify = spyOn(Bun.password, 'verify');
  return verify;
}

afterEach(() => {
  verify?.mockRestore();
  verify = undefined;
});

describe('signInLocally', () => {
  test('signs in with the right password and normalises the username', async () => {
    const alice = user();
    expect(await signInLocally({ users: usersWith(alice), throttle: freshThrottle() }, { username: ' Alice ', password }, ip)).toEqual(
      alice,
    );
  });

  test('rejects a wrong password and records the failure', async () => {
    const throttle = freshThrottle();
    const deps = { users: usersWith(user()), throttle };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await signInLocally(deps, { username: 'alice', password: 'wrong password!' }, ip)).toBe('credentialsRejected');
    }
    expect(throttle.isBlocked('alice', ip)).toBe(true);
  });

  test('blocks the pair after five failures without verifying, and another IP still signs in', async () => {
    const throttle = freshThrottle();
    const alice = user();
    const deps = { users: usersWith(alice), throttle };
    for (let attempt = 0; attempt < 5; attempt += 1) throttle.recordFailure('alice', ip);
    const verifies = countVerifies();
    expect(await signInLocally(deps, { username: 'alice', password }, ip)).toBe('tooManyAttempts');
    expect(verifies).toHaveBeenCalledTimes(0);
    expect(await signInLocally(deps, { username: 'alice', password }, '192.0.2.2')).toEqual(alice);
  });

  test('a success clears earlier failures for the pair', async () => {
    const throttle = freshThrottle();
    const deps = { users: usersWith(user()), throttle };
    for (let attempt = 0; attempt < 4; attempt += 1) throttle.recordFailure('alice', ip);
    expect(await signInLocally(deps, { username: 'alice', password }, ip)).toMatchObject({ username: 'alice' });
    for (let attempt = 0; attempt < 4; attempt += 1) throttle.recordFailure('alice', ip);
    expect(throttle.isBlocked('alice', ip)).toBe(false);
  });

  test('twenty parallel wrong guesses for one pair verify at most five times', async () => {
    const deps = { users: usersWith(user()), throttle: freshThrottle() };
    const verifies = countVerifies();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => signInLocally(deps, { username: 'alice', password: 'wrong password!' }, ip)),
    );
    expect(results.filter((result) => result === 'credentialsRejected')).toHaveLength(5);
    expect(results.filter((result) => result === 'tooManyAttempts')).toHaveLength(15);
    expect(verifies).toHaveBeenCalledTimes(5);
  });

  test('a correct password after four failed sign-ins succeeds and clears the key', async () => {
    const throttle = freshThrottle();
    const deps = { users: usersWith(user()), throttle };
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(await signInLocally(deps, { username: 'alice', password: 'wrong password!' }, ip)).toBe('credentialsRejected');
    }
    expect(await signInLocally(deps, { username: 'alice', password }, ip)).toMatchObject({ username: 'alice' });
    expect(throttle.size).toBe(0);
  });

  test('a disabled user with the right password clears the key', async () => {
    const throttle = freshThrottle();
    const deps = { users: usersWith(user({ disabled: true })), throttle };
    expect(await signInLocally(deps, { username: 'alice', password: 'wrong password!' }, ip)).toBe('credentialsRejected');
    expect(throttle.size).toBe(1);
    expect(await signInLocally(deps, { username: 'alice', password }, ip)).toBe('accountDisabled');
    expect(throttle.size).toBe(0);
  });

  test('disabled user with the right password gets accountDisabled, with a wrong one credentialsRejected', async () => {
    const deps = { users: usersWith(user({ disabled: true })), throttle: freshThrottle() };
    expect(await signInLocally(deps, { username: 'alice', password }, ip)).toBe('accountDisabled');
    expect(await signInLocally(deps, { username: 'alice', password: 'wrong password!' }, ip)).toBe('credentialsRejected');
  });

  test('a user without a password is rejected', async () => {
    const deps = { users: usersWith(user({ passwordHash: null })), throttle: freshThrottle() };
    expect(await signInLocally(deps, { username: 'alice', password }, ip)).toBe('credentialsRejected');
  });

  test.each([
    ['an invalid username', { username: 'x', password }],
    ['a non-string username', { username: 42, password }],
    ['an unknown username', { username: 'nobody', password }],
    ['a non-string password', { username: 'alice', password: null }],
    ['a user without a password', { username: 'nopass', password }],
    ['a wrong password', { username: 'alice', password: 'wrong password!' }],
  ])('verifies exactly once for %s', async (_case, input) => {
    const deps = {
      users: usersWith(user(), user({ id: '00000000-0000-4000-8000-000000000002', username: 'nopass', passwordHash: null })),
      throttle: freshThrottle(),
    };
    const verifies = countVerifies();
    expect(await signInLocally(deps, input, ip)).toBe('credentialsRejected');
    expect(verifies).toHaveBeenCalledTimes(1);
  });

  test('verifies exactly once on success and for a disabled user', async () => {
    const deps = {
      users: usersWith(user(), user({ id: '00000000-0000-4000-8000-000000000003', username: 'off', disabled: true })),
      throttle: freshThrottle(),
    };
    const verifies = countVerifies();
    expect(await signInLocally(deps, { username: 'alice', password }, ip)).toMatchObject({ username: 'alice' });
    expect(await signInLocally(deps, { username: 'off', password }, ip)).toBe('accountDisabled');
    expect(verifies).toHaveBeenCalledTimes(2);
  });

  test('does not record failures for an invalid username', async () => {
    const throttle = freshThrottle();
    const deps = { users: usersWith(user()), throttle };
    for (let attempt = 0; attempt < 6; attempt += 1) {
      expect(await signInLocally(deps, { username: '!', password }, ip)).toBe('credentialsRejected');
    }
    expect(throttle.isBlocked('!', ip)).toBe(false);
  });
});
