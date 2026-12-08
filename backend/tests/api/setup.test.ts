import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { AuthFailure } from '../../src/auth/auth-failure';
import type { FirstAdmin, SetupStore, UserRecord } from '../../src/auth/auth-store';
import type { NewUserInput } from '../../src/auth/new-user-input';
import { verifyPassword } from '../../src/auth/password-hashing';
import { runSetup } from '../../src/auth/setup';

const now = new Date('2026-12-04T10:00:00.000Z');
const password = 'correct horse battery';

function recordingStore(result: 'created' | 'setupClosed' = 'created'): { store: SetupStore; calls: FirstAdmin[] } {
  const calls: FirstAdmin[] = [];
  const store: SetupStore = {
    isNeeded: async () => result === 'created',
    createFirstAdmin: async (input: FirstAdmin, at: Date) => {
      calls.push(input);
      if (result === 'setupClosed') return 'setupClosed';
      const user: UserRecord = {
        id: 'admin-id',
        ...input,
        isAdmin: true,
        disabled: false,
        mustChangePassword: false,
        createdAt: at,
        passwordChangedAt: at,
      };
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

  test.each<[string, NewUserInput, AuthFailure]>([
    ['an invalid username', { username: 'ab', password }, 'usernameInvalid'],
    ['an invalid password', { username: 'admin', password: 'short' }, 'passwordInvalid'],
    ['an invalid display name', { username: 'admin', password, displayName: null }, 'displayNameInvalid'],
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
