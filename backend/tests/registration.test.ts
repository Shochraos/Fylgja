import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { AuthFailure } from '../src/auth/auth-failure';
import type { UserRecord } from '../src/auth/auth-store';
import type { NewUserInput } from '../src/auth/new-user-input';
import { verifyPassword } from '../src/auth/password-hashing';
import { registerLocalUser } from '../src/auth/registration';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { PostgresAppSettingsStore } from '../src/storage/postgres-app-settings';
import { PostgresUserStore } from '../src/storage/postgres-users';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const password = 'correct horse battery';

interface Deps {
  readonly users: PostgresUserStore;
  readonly settings: PostgresAppSettingsStore;
  readonly now: Date;
}

async function withRegistration(run: (deps: Deps) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await run({ users: new PostgresUserStore(db), settings: new PostgresAppSettingsStore(db), now });
    } finally {
      await closeDatabase(db);
    }
  });
}

async function opened(run: (deps: Deps) => Promise<void>): Promise<void> {
  await withRegistration(async (deps) => {
    await deps.settings.setRegistrationOpen(true, now);
    await run(deps);
  });
}

let hashSpy: ReturnType<typeof spyOn<typeof Bun.password, 'hash'>> | undefined;

afterEach(() => {
  hashSpy?.mockRestore();
  hashSpy = undefined;
});

describe.skipIf(!databaseAvailable)('registerLocalUser', () => {
  test('registration closed by default', async () => {
    await withRegistration(async (deps) => {
      hashSpy = spyOn(Bun.password, 'hash');
      expect(await registerLocalUser(deps, { username: 'bob', password })).toBe('registrationClosed');
      expect(hashSpy).toHaveBeenCalledTimes(0);
      expect(await deps.users.findByUsername('bob')).toBeUndefined();
    });
  });

  test('registrationClosed is checked before input validation', async () => {
    await withRegistration(async (deps) => {
      expect(await registerLocalUser(deps, { username: 1, password: 2 })).toBe('registrationClosed');
    });
  });

  test('registration open creates a non-admin', async () => {
    await opened(async (deps) => {
      const user = (await registerLocalUser(deps, { username: ' Bob ', password, displayName: ' Bob B. ' })) as UserRecord;
      expect(user).toMatchObject({ username: 'bob', displayName: 'Bob B.', isAdmin: false, disabled: false, mustChangePassword: false });
      expect(await verifyPassword(password, user.passwordHash)).toBe(true);
      expect(await deps.users.findByUsername('bob')).toEqual(user);
    });
  });

  test('defaults the display name to the username', async () => {
    await opened(async (deps) => {
      expect(await registerLocalUser(deps, { username: 'carol', password })).toMatchObject({ displayName: 'carol' });
    });
  });

  test('refuses a taken username', async () => {
    await opened(async (deps) => {
      expect(await registerLocalUser(deps, { username: 'bob', password })).toMatchObject({ username: 'bob' });
      expect(await registerLocalUser(deps, { username: 'BOB', password })).toBe('usernameTaken');
    });
  });

  test.each<[string, NewUserInput, AuthFailure]>([
    ['an invalid username', { username: 'b', password }, 'usernameInvalid'],
    ['an invalid password', { username: 'bob', password: 'short' }, 'passwordInvalid'],
    ['an invalid display name', { username: 'bob', password, displayName: '' }, 'displayNameInvalid'],
  ])('rejects %s before hashing', async (_case, input, reason) => {
    await opened(async (deps) => {
      hashSpy = spyOn(Bun.password, 'hash');
      expect(await registerLocalUser(deps, input)).toBe(reason);
      expect(hashSpy).toHaveBeenCalledTimes(0);
    });
  });
});
