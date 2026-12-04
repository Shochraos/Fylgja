import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { AuthFailure, FirstAdmin, SetupStore, UserRecord } from '../src/auth/auth-store';
import { verifyPassword } from '../src/auth/password-hashing';
import type { NewUserInput } from '../src/auth/registration';
import { runSetup } from '../src/auth/setup';

const now = new Date('2026-12-04T10:00:00.000Z');
const password = 'correct horse battery';

function recordingStore(result: 'created' | 'setupClosed' = 'created'): { store: SetupStore; calls: FirstAdmin[] } {
  const calls: FirstAdmin[] = [];
  const store: SetupStore = {
    isNeeded: async () => result === 'created',
    createFirstAdmin: async (input: FirstAdmin, at: Date) => {
      calls.push(input);
      if (result === 'setupClosed') return 'setupClosed';
      const user: UserRecord = { id: 'admin-id', ...input, isAdmin: true, disabled: false, mustChangePassword: false, createdAt: at };
      return user;
    },
  };
  return { store, calls };
}

let hashSpy: ReturnType<typeof spyOn<typeof Bun.password, 'hash'>> | undefined;

afterEach(() => {
  hashSpy?.mockRestore();
  hashSpy = undefined;
});

describe('runSetup', () => {
  test('creates the first admin with a hashed password and the username as default display name', async () => {
    const { store, calls } = recordingStore();
    const user = await runSetup({ setup: store, now }, { username: ' Admin ', password });
    expect(user).toMatchObject({ username: 'admin', displayName: 'admin', isAdmin: true, createdAt: now });
    const [call] = calls;
    expect(calls).toHaveLength(1);
    expect(call?.passwordHash).not.toBe(password);
    expect(await verifyPassword(password, call?.passwordHash ?? null)).toBe(true);
  });

  test('trims the display name and accepts 100 characters', async () => {
    const { store, calls } = recordingStore();
    const long = 'ä'.repeat(100);
    expect(await runSetup({ setup: store, now }, { username: 'admin', password, displayName: '  Ada Admin  ' })).toMatchObject({
      displayName: 'Ada Admin',
    });
    expect(await runSetup({ setup: store, now }, { username: 'admin', password, displayName: ` ${long} ` })).toMatchObject({
      displayName: long,
    });
    expect(calls).toHaveLength(2);
  });

  test.each<[string, NewUserInput, AuthFailure]>([
    ['a too short username', { username: 'ab', password }, 'usernameInvalid'],
    ['a non-string username', { username: 7, password }, 'usernameInvalid'],
    ['a too short password', { username: 'admin', password: 'short' }, 'passwordInvalid'],
    ['a non-string password', { username: 'admin', password: undefined }, 'passwordInvalid'],
    ['an empty display name', { username: 'admin', password, displayName: '   ' }, 'displayNameInvalid'],
    ['a too long display name', { username: 'admin', password, displayName: 'x'.repeat(101) }, 'displayNameInvalid'],
    ['a non-string display name', { username: 'admin', password, displayName: null }, 'displayNameInvalid'],
  ])('rejects %s before hashing', async (_case, input, reason) => {
    const { store, calls } = recordingStore();
    hashSpy = spyOn(Bun.password, 'hash');
    expect(await runSetup({ setup: store, now }, input)).toBe(reason);
    expect(hashSpy).toHaveBeenCalledTimes(0);
    expect(calls).toHaveLength(0);
  });

  test('passes setupClosed through', async () => {
    const { store } = recordingStore('setupClosed');
    expect(await runSetup({ setup: store, now }, { username: 'admin', password })).toBe('setupClosed');
  });
});
